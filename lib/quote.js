// Full price for a cart: items, discounts, loyalty points, and either delivery (area check + Lalamove
// fee for Standard / Priority / Saver) or self pickup (branch + time slot).
const db = require('./db');
const store = require('./store');
const lalamove = require('./lalamove');
const members = require('./members');
const activity = require('./activity');
const { priceCart, pointsRedemption, pointsEarned, stockErrors, canServe } = require('./pricing');
const { toSen, normalizePhone, usableBranches, distanceKm, pickupSlots, deliverySlots, shopOpen, fmtWhen, closedAt } = require('./util');

async function deliveryQuote(branch, loc, serviceType, specialRequests, tier = '1') {
  const key = `q:${branch.id}:${serviceType}:${tier}:${specialRequests || ''}:${loc.lat.toFixed(4)}:${loc.lng.toFixed(4)}`;
  const cached = await db.get(key);
  if (cached) return cached;
  const q = await lalamove.quote({
    pickup: { lat: branch.lat, lng: branch.lng, address: branch.address },
    dropoff: { lat: loc.lat, lng: loc.lng, address: loc.address || 'Customer address' },
    serviceType, specialRequests, tier,
  });
  const out = { totalRM: q.totalRM, distanceM: q.distanceM };
  await db.set(key, out, { ex: 240 });
  return out;
}

// Nearest active branch whose delivery radius covers the address. With `prefer` (e.g. "has the stock"),
// the nearest branch in range that passes it wins; otherwise the nearest one.
function pickBranch(settings, loc, prefer) {
  const list = usableBranches(settings).map((b) => ({ b, km: distanceKm({ lat: parseFloat(b.lat), lng: parseFloat(b.lng) }, loc) }));
  if (!list.length) return { none: true };
  const inRange = list.filter((x) => x.km <= store.branchRadiusKm(x.b)).sort((a, b) => a.km - b.km);
  const best = prefer ? inRange.find((x) => prefer(x.b)) : null;
  if (best) return { branch: best.b, km: best.km, skipped: inRange[0].b.id !== best.b.id ? inRange[0].b : null };
  if (inRange.length) return { branch: inRange[0].b, km: inRange[0].km };
  const nearest = list.sort((a, b) => a.km - b.km)[0];
  return { outside: true, branch: nearest.b, km: nearest.km };
}

// Every active branch whose delivery radius covers the address, nearest first
function branchesInRange(settings, loc) {
  return usableBranches(settings).map((b) => ({ b, km: distanceKm({ lat: parseFloat(b.lat), lng: parseFloat(b.lng) }, loc) }))
    .filter((x) => x.km <= store.branchRadiusKm(x.b)).sort((a, b) => a.km - b.km);
}

const pickupBranches = (settings) => settings.branches.filter((b) => b.active && b.address);

async function buildQuote({ items, phone, couponCode, location, member, fulfilment, deliveryOption, pickupBranchId, pickupAt, deliverAt, branchId, usePoints }) {
  const [settings, rawProducts, coupons, customers] = await Promise.all([store.getSettings(), store.getProducts(), store.getCoupons(), store.getCustomers()]);
  const products = await store.withStock(rawProducts, settings.branches);
  // stock is checked per branch below, once we know which shop prepares the order
  const noStock = products.map((p) => ({ ...p, stock: null }));
  const e164 = member ? member.phone : normalizePhone(phone);
  const welcome = await members.welcomeStatus(settings, member || null);
  const cart = priceCart({ items, phone: e164, couponCode, products: noStock, coupons, customers, settings, welcome });
  const pickupOn = !!settings.pickup?.enabled && pickupBranches(settings).length > 0;
  const mode = fulfilment === 'pickup' && pickupOn ? 'pickup' : 'delivery';
  const result = {
    fulfilment: mode, pickupAvailable: pickupOn,
    lines: cart.lines, subtotalSen: cart.subtotalSen, discounts: cart.discounts, discountSen: cart.discountSen,
    couponCode: cart.couponCode, couponError: cart.couponError || '', couponMessage: cart.couponMessage || '',
    welcomeApplied: cart.welcomeApplied, welcomeMessage: cart.welcomeMessage || '',
    errors: cart.errors, weightKg: cart.weightKg, deliverySen: null, deliveryError: '', branch: null,
    deliveryOptions: [], deliveryOption: 'regular',
  };
  // ---- small order fee: items under a set amount pay a small fee (delivery and pickup) ----
  const so = settings.smallOrder || {};
  const soFee = so.enabled ? toSen(so.feeRM) : 0; const soBelow = toSen(so.belowRM);
  result.smallOrderBelowSen = soFee > 0 && soBelow > 0 ? soBelow : 0;
  result.smallOrderSen = result.smallOrderBelowSen && cart.lines.length && cart.subtotalSen < soBelow ? soFee : 0;
  // ---- ordering ahead while the shop is closed ----
  const status = shopOpen(settings);
  result.preorder = !!status.preorder;

  // ---- loyalty points (members) ----
  const afterDiscount = cart.subtotalSen - cart.discountSen;
  const L = settings.loyalty || {};
  result.points = { enabled: !!L.enabled, available: member?.points || 0, used: 0, sen: 0, earned: 0, redeemPoints: Number(L.redeemPoints) || 100, redeemValue: Number(L.redeemValue) || 0 };
  if (member && L.enabled) {
    const r = pointsRedemption(L, member.points || 0, afterDiscount);
    result.points.canUse = r.pointsUsed;
    result.points.canUseSen = r.sen;
    if (usePoints && r.pointsUsed) { result.points.used = r.pointsUsed; result.points.sen = r.sen; }
    result.points.earned = pointsEarned(L, afterDiscount - result.points.sen);
  }

  const serviceType = cart.weightKg > Number(settings.heavyOrderKg || Infinity) ? settings.heavyServiceType : settings.serviceType;
  result.serviceType = serviceType;

  if (mode === 'pickup') {
    // ---- self pickup ----
    const branches = pickupBranches(settings);
    result.pickupBranches = branches.map((b) => ({ id: b.id, name: b.name, address: b.address, lat: b.lat, lng: b.lng, mapsUrl: b.mapsUrl || '' }));
    const branch = branches.find((b) => b.id === pickupBranchId) || branches[0];
    result.branch = { id: branch.id, name: branch.name };
    result.errors.push(...stockErrors(cart.lines, products, branch));
    result.pickupSlots = pickupSlots(settings).filter((x) => !closedAt(branch, Date.parse(x.at))); // closed for today: tomorrow's times only
    const slot = result.pickupSlots.find((s) => s.at === pickupAt);
    if (slot) result.pickupAt = slot.at;
    else result.pickupError = result.pickupSlots.length ? 'Choose a pickup time.' : 'No pickup times available right now.';
    result.deliverySen = 0;
  } else {
    // ---- delivery ----
    const lat = parseFloat(location?.lat), lng = parseFloat(location?.lng);
    if (isFinite(lat) && isFinite(lng)) {
      const loc = { lat, lng, address: location.address };
      // a shop closed for today only sends orders for after it opens again; until then the next open shop in range does
      const forAt = deliverAt ? Date.parse(deliverAt) : status.preorder ? status.nextOpenAt : Date.now();
      const openShops = { ...settings, branches: settings.branches.filter((b) => !closedAt(b, forAt)) };
      const pick = pickBranch(openShops, loc, (br) => canServe(cart.lines, products, br));
      if (pick.none) result.deliveryError = usableBranches(settings).length ? 'Our shops are closed for today. Please choose a delivery time after we open again.' : 'Delivery is not available yet. Please WhatsApp us to order.';
      else if (pick.outside) {
        result.outOfArea = true;
        result.deliveryError = `Sorry, this address is outside our delivery area. ${settings.deliveryAreaNote || ''} (about ${Math.round(pick.km)} km from our ${pick.branch.name} shop)${pickupOn ? ' You can choose Self pickup instead.' : ''}`.replace(/\s+/g, ' ').trim();
      } else {
        // The system suggests the nearest shop that has everything; the customer may choose another shop that
        // delivers to this address (branchId). Stock is then checked at the shop they chose.
        const inRange = branchesInRange(openShops, loc);
        const own = branchId ? inRange.find((x) => x.b.id === branchId) : null;
        const branch = own ? own.b : pick.branch;
        if (own) pick.skipped = null;
        result.branchSuggested = pick.branch.id;
        result.branch = { id: branch.id, name: branch.name };
        result.errors.push(...stockErrors(cart.lines, products, branch));
        if (pick.skipped) result.branchNote = `Sent from our ${branch.name} shop (${pick.skipped.name} has run out of something in your order).`;
        const buffer = Number(settings.deliveryMarkup || 0);
        try {
          const q = await deliveryQuote(branch, loc, serviceType, settings.specialRequests);
          result.deliveryQuoteRM = q.totalRM;
          result.distanceKm = Math.round(q.distanceM / 100) / 10;
          const prep = Number(settings.prepMinutes) || 0;
          // a later day/time chosen by the customer (advance order)
          result.deliverySlots = deliverySlots(settings).filter((x) => usableBranches(settings).some((b) => !closedAt(b, Date.parse(x.at))));
          const later = deliverAt ? result.deliverySlots.find((x) => x.at === deliverAt) : null;
          if (deliverAt && !later) result.deliverAtError = 'That delivery time is no longer available. Please choose another.';
          if (later) {
            result.deliverAt = later.at; result.scheduledFor = later.at; result.scheduledText = fmtWhen(Date.parse(later.at));
          } else if (status.preorder) { // closed now: the driver is booked for when the shop opens (+ prep time)
            const at = status.nextOpenAt + prep * 60000;
            result.scheduledFor = new Date(at).toISOString(); result.scheduledText = fmtWhen(at);
          }
          // Same three choices as the Lalamove app. Prices come straight from Lalamove (+ the delivery buffer).
          const [prio, pool] = result.scheduledFor ? [null, null] : await Promise.all([
            settings.priority?.enabled ? deliveryQuote(branch, loc, serviceType, settings.specialRequests, '2').catch((e) => { console.warn('priority quote failed', e.code || e.message); return null; }) : null,
            settings.saver?.enabled && settings.saver.serviceType ? deliveryQuote(branch, loc, settings.saver.serviceType, settings.saver.specialRequests || settings.specialRequests).catch((e) => { console.warn('pooling quote failed', e.message); return null; }) : null,
          ]);
          if (prio && prio.totalRM > q.totalRM) result.deliveryOptions.push({ id: 'priority', label: 'Priority', desc: 'Match faster for quick deliveries', feeSen: toSen(prio.totalRM + buffer), quoteRM: prio.totalRM });
          result.deliveryOptions.push({ id: 'regular', label: 'Regular', desc: result.scheduledText ? `Driver collects around ${result.scheduledText}` : prep ? `Driver collects about ${prep} min after you pay` : 'Driver comes right after you pay', feeSen: toSen(q.totalRM + buffer), quoteRM: q.totalRM });
          if (pool) result.deliveryOptions.push({ id: 'saver', label: 'Pooling', desc: 'Save more. Delivered in 4–6 hours', feeSen: toSen(pool.totalRM + buffer), quoteRM: pool.totalRM });
          // more than one shop delivers here: show each with its delivery fee so the customer can choose
          if (inRange.length > 1) {
            result.branchChoices = await Promise.all(inRange.map(async (x) => {
              const fee = x.b.id === branch.id ? q : await deliveryQuote(x.b, loc, serviceType, settings.specialRequests).catch(() => null);
              const short = stockErrors(cart.lines, products, x.b);
              return { id: x.b.id, name: x.b.name, km: Math.round(x.km * 10) / 10, feeSen: fee ? toSen(fee.totalRM + buffer) : null, hasAll: short.length === 0, suggested: x.b.id === pick.branch.id };
            }));
          }
          const chosen = result.deliveryOptions.find((o) => o.id === deliveryOption) || result.deliveryOptions.find((o) => o.id === 'regular');
          result.deliveryOption = chosen.id;
          result.deliverySen = chosen.feeSen;
          result.deliveryQuoteRM = chosen.quoteRM;
        } catch (e) {
          console.error('quote failed', e.code, e.message);
          // record why a customer could not get a delivery price (once per address per half hour) so staff can see it in Activity
          db.set(`qfail:${lat.toFixed(4)}:${lng.toFixed(4)}`, 1, { nx: true, ex: 1800 }).then((first) => first && activity.log('error', `Customer could not get a delivery price from ${branch.name} to "${String(location.address || `${lat.toFixed(5)}, ${lng.toFixed(5)}`).slice(0, 120)}": ${e.code || ''} ${e.message || ''}`.replace(/\s+/g, ' ').trim())).catch(() => {});
          result.deliveryError = e.code === 'ERR_OUT_OF_SERVICE_AREA' ? e.message : 'Could not get a delivery price for this address. Please check the address or WhatsApp us.';
        }
      }
    }
  }
  result.totalSen = result.subtotalSen - result.discountSen - result.points.sen + result.smallOrderSen + (result.deliverySen || 0);
  return { result, settings, phone: e164, status };
}

module.exports = { buildQuote, pickBranch, branchesInRange };
