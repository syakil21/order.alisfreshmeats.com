// Core checks: Billplz X Signature against Billplz's published samples, Lalamove signing, pricing and coupons.
const assert = require('assert');
const crypto = require('crypto');
const billplz = require('../lib/billplz');
const { priceCart } = require('../lib/pricing');
const { SEED_PRODUCTS } = require('../lib/store');
const { normalizePhone, shopOpen } = require('../lib/util');

const KEY = 'S-s7b4yWpp9h7rrkNM1i3Z_g';
// Billplz docs sample callback → expected signature
const cb = { amount: '100', collection_id: 'yhx5t1pp', due_at: '2018-9-27', email: 'tester@test.com', id: 'zq0tm2wc', mobile: '', name: 'TESTER',
  paid_amount: '100', paid_at: '2018-09-27 15:15:09 +0800', paid: 'true', state: 'paid', url: 'http://www.billplz-sandbox.com/bills/zq0tm2wc' };
assert.strictEqual(billplz.sourceString(cb), 'amount100|collection_idyhx5t1pp|due_at2018-9-27|emailtester@test.com|idzq0tm2wc|mobile|nameTESTER|paid_amount100|paid_at2018-09-27 15:15:09 +0800|paidtrue|statepaid|urlhttp://www.billplz-sandbox.com/bills/zq0tm2wc');
assert.strictEqual(billplz.sign(cb, KEY), '0fe0a20b8d557eeae570377783d062a3816a9ea80f368860bacfa7ec3ca4d00e');
assert.ok(billplz.verify({ ...cb, x_signature: '0fe0a20b8d557eeae570377783d062a3816a9ea80f368860bacfa7ec3ca4d00e' }, KEY));
assert.ok(!billplz.verify({ ...cb, amount: '1', x_signature: '0fe0a20b8d557eeae570377783d062a3816a9ea80f368860bacfa7ec3ca4d00e' }, KEY));
// Billplz docs sample redirect
const rd = { 'billplz[id]': 'zq0tm2wc', 'billplz[paid]': 'true', 'billplz[paid_at]': '2018-09-27 15:15:09 +0800' };
assert.strictEqual(billplz.sourceString(rd), 'billplzidzq0tm2wc|billplzpaid_at2018-09-27 15:15:09 +0800|billplzpaidtrue');
assert.strictEqual(billplz.sign(rd, KEY), '4aab095fe5a39b1d534500988f9a0cb085cd1b6d5bbb55dd4e02ea6fa102b47b');
console.log('✓ Billplz X Signature matches Billplz sample callback + redirect');

// Lalamove signature format (doc example string)
const raw = `1546222219293\r\nPOST\r\n/v3/quotations\r\n\r\n{}`;
assert.strictEqual(crypto.createHmac('sha256', 'sk_test_x').update(raw).digest('hex').length, 64);

// phones
assert.strictEqual(normalizePhone('016-2053786'), '+60162053786');
assert.strictEqual(normalizePhone('+60 12-345 6789'), '+60123456789');
assert.strictEqual(normalizePhone('0312345678'), '+60312345678');
assert.strictEqual(normalizePhone('12345'), '');
console.log('✓ Phone numbers');

// pricing
const settings = { minOrder: 0, stackDiscounts: false };
const items = [{ productId: 'boneless-meat', qty: 1.5 }, { productId: 'head', qty: 1 }];
let r = priceCart({ items, phone: '+60123456789', products: SEED_PRODUCTS, coupons: {}, customers: {}, settings });
assert.strictEqual(r.subtotalSen, 12750 + 3000);
assert.deepStrictEqual(r.errors, []);
r = priceCart({ items: [{ productId: 'boneless-meat', qty: 0.3 }], products: SEED_PRODUCTS, coupons: {}, customers: {}, settings });
assert.ok(r.errors.length, 'rejects 0.3kg');
const coupons = { RAYA10: { code: 'RAYA10', type: 'percent', value: 10, active: true, minSpend: 100 }, FIVE: { code: 'FIVE', type: 'fixed', value: 5, active: true } };
r = priceCart({ items, phone: '+60123456789', couponCode: 'raya10', products: SEED_PRODUCTS, coupons, customers: {}, settings });
assert.strictEqual(r.discountSen, 1575); assert.strictEqual(r.couponCode, 'RAYA10');
r = priceCart({ items: [{ productId: 'brain', qty: 1 }], couponCode: 'RAYA10', products: SEED_PRODUCTS, coupons, customers: {}, settings });
assert.ok(/at least/.test(r.couponError));
const customers = { '+60123456789': { discountPct: 5 } };
r = priceCart({ items, phone: '+60123456789', couponCode: 'RAYA10', products: SEED_PRODUCTS, coupons, customers, settings });
assert.strictEqual(r.discountSen, 1575, 'better of member 5% vs coupon 10%');
r = priceCart({ items, phone: '+60123456789', couponCode: 'FIVE', products: SEED_PRODUCTS, coupons, customers, settings });
assert.strictEqual(r.discountSen, 787); assert.ok(r.couponMessage);
r = priceCart({ items, phone: '+60123456789', couponCode: 'FIVE', products: SEED_PRODUCTS, coupons, customers, settings: { stackDiscounts: true } });
assert.strictEqual(r.discountSen, 787 + 500);
console.log('✓ Pricing, coupons, member discounts');

// opening hours (Malaysia time)
const s = { acceptingOrders: true, hours: { open: '09:00', close: '18:00', closedDays: [] } };
assert.ok(shopOpen(s, Date.parse('2026-11-04T02:00:00Z')).open); // 10am MYT
assert.ok(!shopOpen(s, Date.parse('2026-11-04T12:00:00Z')).open); // 8pm MYT
console.log('✓ Opening hours');

// ---- cutting preferences ----
const { DEFAULT_SETTINGS, branchRadiusKm } = require('../lib/store');
const S = { ...DEFAULT_SETTINGS };
const cutItems = (cut) => [{ productId: 'boneless-meat', qty: 1, cut }];
r = priceCart({ items: cutItems({ by: 'size', size: '2 inch', cooking: 'curry cut', note: '  remove   fat ' }), products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.deepStrictEqual(r.errors, []);
assert.strictEqual(r.lines[0].cutText, '2 inch pieces · Curry cut · "remove fat"');
r = priceCart({ items: cutItems({ by: 'size', size: 'small cubes' }), products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.strictEqual(r.lines[0].cutText, 'small cubes', 'custom size kept as typed');
r = priceCart({ items: cutItems({ by: 'size', size: '1.5 inch' }), products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.strictEqual(r.lines[0].cutText, '1.5 inch pieces');
r = priceCart({ items: cutItems({ by: 'weight', weight: '75' }), products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.strictEqual(r.lines[0].cutText, '75 g per piece');
r = priceCart({ items: cutItems({ by: 'weight', weight: '3' }), products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.ok(/between 5 g and 2000 g/.test(r.errors[0]));
r = priceCart({ items: cutItems({ by: 'size', size: '' }), products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.ok(/piece size/.test(r.errors[0]));
r = priceCart({ items: cutItems({ cooking: 'Rendang' }), products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.ok(/cooking style/.test(r.errors[0]), 'cooking must be from the list');
r = priceCart({ items: [{ productId: 'brain', qty: 1, cut: { by: 'size', size: '2 inch' } }], products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.ok(!r.lines[0].cut, 'cuts ignored on products without cutting options');
r = priceCart({ items: cutItems({ by: '', cooking: '', note: '' }), products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.ok(!r.lines[0].cut, 'empty preference = no cut');
console.log('✓ Cutting preferences');

// ---- new member offer ----
const W = { eligible: true, amountSen: 1500, minSpendSen: 0 };
const two = [{ productId: 'boneless-meat', qty: 1 }]; // RM85
r = priceCart({ items: two, phone: '+60123456789', products: SEED_PRODUCTS, coupons, customers: {}, settings: S, welcome: W });
assert.strictEqual(r.discountSen, 1500); assert.ok(r.welcomeApplied);
r = priceCart({ items: two, phone: '+60123456789', couponCode: 'FIVE', products: SEED_PRODUCTS, coupons, customers: {}, settings: S, welcome: W });
assert.strictEqual(r.discountSen, 1500); assert.ok(/new member offer is better/.test(r.couponMessage));
r = priceCart({ items: two, phone: '+60123456789', couponCode: 'FIVE', products: SEED_PRODUCTS, coupons, customers: {}, settings: { ...S, stackDiscounts: true }, welcome: W });
assert.strictEqual(r.discountSen, 2000, 'stacked offer + coupon');
r = priceCart({ items: [{ productId: 'spleen', qty: 1 }], products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S, welcome: W });
assert.strictEqual(r.discountSen, 800, 'offer never more than the items');
r = priceCart({ items: two, products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S, welcome: { ...W, minSpendSen: 10000 } });
assert.strictEqual(r.discountSen, 0); assert.ok(/Spend at least RM100.00/.test(r.welcomeMessage));
r = priceCart({ items: two, products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S, welcome: { eligible: false } });
assert.strictEqual(r.discountSen, 0); assert.ok(!r.welcomeApplied);
console.log('✓ New member offer');

// ---- delivery radius ----
const { pickBranch } = require('../lib/quote');
const RS = { branches: [
  { id: 'selayang', name: 'Selayang', address: 'x', lat: '3.2490', lng: '101.6480', active: true, radiusKm: 48 },
  { id: 'brickfields', name: 'Brickfields', address: 'x', lat: '3.1290', lng: '101.6857', active: true, radiusKm: 55 },
] };
const at = (lat, lng) => pickBranch(RS, { lat, lng });
assert.strictEqual(at(3.5660, 101.6560).branch.id, 'selayang', 'Kuala Kubu Bharu');
assert.strictEqual(at(3.3417, 101.2500).branch.id, 'selayang', 'Kuala Selangor');
assert.strictEqual(at(2.7259, 101.9378).branch.id, 'brickfields', 'Seremban');
assert.ok(!at(3.5660, 101.6560).outside && !at(3.3417, 101.2500).outside && !at(2.7259, 101.9378).outside);
assert.ok(at(2.5220, 101.7960).outside, 'Port Dickson outside');
assert.ok(at(3.6850, 101.5180).outside, 'Tanjung Malim outside');
assert.ok(at(3.6800, 100.9870).outside, 'Sabak Bernam outside');
assert.strictEqual(branchRadiusKm({ id: 'selayang' }), 48); assert.strictEqual(branchRadiusKm({ id: 'brickfields' }), 55);
console.log('✓ Delivery radius (KKB, Kuala Selangor, Seremban in; Port Dickson, Tanjung Malim out)');
// ---- stock per branch ----
const { stockErrors, canServe } = require('../lib/pricing');
const stk = SEED_PRODUCTS.map((p) => (p.id === 'head' ? { ...p, stockBy: { selayang: 0, brickfields: 2 } } : { ...p, stockBy: { selayang: null, brickfields: null } }));
const SEL = { id: 'selayang', name: 'Selayang' }; const BRK = { id: 'brickfields', name: 'Brickfields' };
const headLine = [{ productId: 'head', qty: 2 }, { productId: 'boneless-meat', qty: 5 }];
assert.deepStrictEqual(stockErrors(headLine, stk, SEL), ['Head is sold out at our Selayang shop.']);
assert.deepStrictEqual(stockErrors(headLine, stk, BRK), []);
assert.deepStrictEqual(stockErrors([{ productId: 'head', qty: 3 }], stk, BRK), ['Head: only 2 sets left at our Brickfields shop.']);
const both = { lat: 3.208, lng: 101.637 }; // Kepong: both shops deliver here, Selayang is nearer
assert.strictEqual(pickBranch(RS, both).branch.id, 'selayang');
const pb = pickBranch(RS, both, (br) => canServe(headLine, stk, br));
assert.strictEqual(pb.branch.id, 'brickfields'); assert.strictEqual(pb.skipped.id, 'selayang');
assert.strictEqual(pickBranch(RS, both, () => false).branch.id, 'selayang', 'nobody has it: nearest shop, error shown');
console.log('✓ Stock per branch (sold out at one shop → the other in-range shop delivers)');

// ---- cut modes per product + max per order ----
r = priceCart({ items: [{ productId: 'mutton-leg-bones-marrow', qty: 1, cut: { by: 'split', split: '3 pcs' } }], products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.deepStrictEqual(r.errors, []); assert.strictEqual(r.lines[0].cutText, 'Cut each into 3 pcs');
r = priceCart({ items: [{ productId: 'mutton-leg-bones-marrow', qty: 1, cut: { by: 'size', size: '2 inch' } }], products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.ok(/isn't available/.test(r.errors[0]), 'marrow: only 2/3 pcs');
r = priceCart({ items: [{ productId: 'mutton-leg-bones-marrow', qty: 1, cut: { by: 'split', split: '3 pcs', cooking: 'Kurma' } }], products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.ok(/Cooking styles aren't offered/.test(r.errors[0]));
r = priceCart({ items: [{ productId: 'lamb-chop-shoulder-slices', qty: 1, cut: { by: 'count', count: '12' } }, { productId: 'lamb-chop-shoulder-slices', qty: 1, cut: { by: 'thickness', thickness: '1 inch', cooking: 'Chukka' } }], products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.deepStrictEqual(r.errors, []);
assert.strictEqual(r.lines[0].cutText, '12 pieces'); assert.strictEqual(r.lines[1].cutText, '1 inch thick · Chukka');
r = priceCart({ items: [{ productId: 'lamb-chop-shoulder-slices', qty: 1, cut: { by: 'count', count: '0' } }], products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.ok(/how many pieces/.test(r.errors[0]));
r = priceCart({ items: [{ productId: 'head', qty: 5 }, { productId: 'lamb-shank', qty: 10 }], products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.deepStrictEqual(r.errors, [], 'no per-order limit when stock is not counted');
// stock is checked per shop (stockErrors), after the cart is priced
const withStock = (id, left) => SEED_PRODUCTS.map((p) => (p.id === id ? { ...p, stockBy: { selayang: left } } : p));
assert.deepStrictEqual(stockErrors([{ productId: 'lamb-shank', qty: 2 }, { productId: 'lamb-shank', qty: 2 }], withStock('lamb-shank', 3.5), SEL), ['Lamb Shank: only 3.5 kg left at our Selayang shop.'], 'stock counts all lines of a product');
assert.deepStrictEqual(stockErrors([{ productId: 'brain', qty: 4 }], withStock('brain', 4), SEL), [], 'exactly the stock is fine');
r = priceCart({ items: [{ productId: 'head', qty: 1 }, { productId: 'mutton-chops', qty: 1 }, { productId: 'lamb-shank', qty: 1 }], products: SEED_PRODUCTS, coupons: {}, customers: {}, settings: S });
assert.deepStrictEqual(r.lines.map((l) => l.category), ['Local Fresh Meat', 'Imported Mutton', 'Lamb Selection'], 'meat type saved on each line');
console.log('✓ Marrow 2/3 pcs, slices by count or thickness, stock limits');

// ---- loyalty points ----
const { pointsRedemption, pointsEarned } = require('../lib/pricing');
const L = { enabled: true, earnPerRM: 1, redeemPoints: 100, redeemValue: 5, maxPct: 50 };
assert.deepStrictEqual(pointsRedemption(L, 250, 8500), { pointsUsed: 200, sen: 1000 }, 'whole blocks only');
assert.deepStrictEqual(pointsRedemption(L, 1000, 3000), { pointsUsed: 300, sen: 1500 }, 'max 50% of RM30');
assert.deepStrictEqual(pointsRedemption(L, 90, 8500), { pointsUsed: 0, sen: 0 });
assert.deepStrictEqual(pointsRedemption({ ...L, enabled: false }, 500, 8500), { pointsUsed: 0, sen: 0 });
assert.strictEqual(pointsEarned(L, 8599), 85);
console.log('✓ Loyalty points');

// ---- self pickup time slots (Malaysia time) ----
const { pickupSlots } = require('../lib/util');
const PS = { prepMinutes: 30, hours: { open: '09:00', close: '18:00', closedDays: [0] }, pickup: { enabled: true, slotMinutes: 30, days: 2 } };
let slots = pickupSlots(PS, Date.parse('2026-11-10T08:10:00+08:00')); // Tue 8:10am
assert.strictEqual(slots[0].label, 'Today 9:00am'); assert.strictEqual(slots.filter((x) => x.day === 'Today').length, 19);
assert.strictEqual(new Set(slots.map((x) => x.day)).size, 2);
slots = pickupSlots(PS, Date.parse('2026-11-10T14:05:00+08:00'));
assert.strictEqual(slots[0].label, 'Today 3:00pm', 'now + 30 min prep, next slot');
slots = pickupSlots(PS, Date.parse('2026-11-14T17:50:00+08:00')); // Sat after last slot; Sunday closed
assert.deepStrictEqual([...new Set(slots.map((x) => x.day))], ['Mon 16 Nov', 'Tue 17 Nov'], 'skips closed Sunday');
console.log('✓ Pickup time slots');

// ---- order stages + insights ----
const { stage } = require('../lib/stage');
const paidO = { payment: { status: 'paid' }, delivery: {}, fulfilment: 'pickup', pickup: { at: '2026-11-10T07:00:00Z' } };
assert.strictEqual(stage(paidO).board, 'preparing');
assert.strictEqual(stage({ ...paidO, prep: { readyAt: 1 } }).key, 'ready');
assert.strictEqual(stage({ ...paidO, prep: { readyAt: 1, collectedAt: 2 } }).board, 'done');
assert.strictEqual(stage({ payment: { status: 'paid' }, delivery: { status: 'EXPIRED' } }).problem, 'Lalamove expired: rebook');
assert.strictEqual(stage({ payment: { status: 'paid' }, delivery: { status: 'NOT_FOUND' } }).problem, 'Lalamove booking not found: rebook');
const { summarize } = require('../lib/insights');
const sum = summarize([
  { payment: { status: 'paid' }, totalSen: 10000, subtotalSen: 9000, discountSen: 500, deliverySen: 1500, fulfilment: 'delivery', deliveryOption: 'priority', delivery: { lalamoveOrderId: '1', feeRM: 12, priorityFeeRM: 5, attempts: 2 }, items: [{ unit: 'kg', qty: 1.5 }], customer: { phone: 'a' } },
  { payment: { status: 'paid' }, totalSen: 5000, subtotalSen: 5000, discountSen: 0, deliverySen: 0, fulfilment: 'pickup', items: [{ unit: 'set', qty: 1 }], customer: { phone: 'b' } },
  { payment: { status: 'pending' }, totalSen: 999, items: [], customer: {} },
  { payment: { status: 'paid' }, cancelledAt: 1, totalSen: 777, items: [], customer: {} },
]);
assert.strictEqual(sum.salesSen, 13500, 'sales leave out the RM15 delivery fee'); assert.strictEqual(sum.collectedSen, 15000); assert.strictEqual(sum.orders, 2); assert.strictEqual(sum.aovSen, 6750);
assert.strictEqual(sum.lalamoveSen, 1700); assert.strictEqual(sum.deliveryDiffSen, -200); assert.strictEqual(sum.rebooked, 1);
assert.strictEqual(sum.pickup, 1); assert.strictEqual(sum.priority, 1); assert.strictEqual(sum.unpaid, 1); assert.strictEqual(sum.cancelled, 1); assert.strictEqual(sum.kg, 1.5);
console.log('✓ Order stages and insights');

// ---- landscape label turned for the printer ----
const { buildLabel } = require('../lib/label');
const { PDFDocument } = require('pdf-lib');
(async () => {
  const order = { no: 'AFM-1', customer: { name: 'A', phone: '+60123456789' }, branchName: 'Selayang', address: {}, delivery: {}, items: [{ name: 'Boneless Meat', qty: 1, unit: 'kg', cutText: '2 inch pieces · Curry cut' }] };
  const size = async (o) => { const d = await PDFDocument.load(await buildLabel(order, o)); const [w, h] = [d.getPage(0).getWidth(), d.getPage(0).getHeight()]; return [Math.round(w / 2.835), Math.round(h / 2.835)]; };
  assert.deepStrictEqual(await size({ widthMm: 50, heightMm: 30 }), [50, 30]);
  assert.deepStrictEqual(await size({ widthMm: 50, heightMm: 30, rotate90: true }), [30, 50], 'rotated page is portrait');
  assert.deepStrictEqual(await size({ widthMm: 50, heightMm: 30, rotate90: true, preview: true }), [50, 30], 'preview stays landscape');
  console.log('✓ Label page turned 90° for the printer');
  // self-pickup and priority labels build
  for (const o of [{ ...order, fulfilment: 'pickup', pickup: { at: '2026-11-10T07:30:00Z' } }, { ...order, deliveryOption: 'priority', delivery: { scheduleAt: '2026-11-10T07:30:00Z' } }]) {
    const pdf = await buildLabel(o, { widthMm: 80, heightMm: 50, rotate90: true, qrUrl: 'HTTPS://ORDER.ALISFRESHMEATS.COM/S/AFM-1' });
    assert.ok(pdf.length > 1000);
  }
  console.log('✓ Self-pickup and priority labels');
  // ---- ordering ahead while closed ----
  {
    const { nextOpenAt, fmtWhen } = require('../lib/util');
    const st = { ...DEFAULT_SETTINGS, hours: { open: '09:00', close: '18:00', closedDays: [0] }, preorder: { enabled: true } };
    const fri8pm = Date.parse('2026-11-13T20:00:00+08:00'); const sat8pm = Date.parse('2026-11-14T20:00:00+08:00'); const sat8am = Date.parse('2026-11-14T08:00:00+08:00');
    let o = shopOpen(st, fri8pm);
    assert.strictEqual(o.open, false); assert.strictEqual(o.preorder, true);
    assert.strictEqual(o.nextOpenAt, Date.parse('2026-11-14T09:00:00+08:00'));
    assert.strictEqual(fmtWhen(o.nextOpenAt, fri8pm), 'Tomorrow 9:00am');
    assert.strictEqual(nextOpenAt(st, sat8pm), Date.parse('2026-11-16T09:00:00+08:00'), 'Sunday is closed, so Monday');
    assert.strictEqual(fmtWhen(nextOpenAt(st, sat8am), sat8am), 'Today 9:00am');
    assert.strictEqual(shopOpen({ ...st, preorder: { enabled: false } }, fri8pm).preorder, undefined, 'switched off: just closed');
    assert.strictEqual(shopOpen({ ...st, acceptingOrders: false }, fri8pm).preorder, undefined, 'ordering turned off: no pre-orders');
    assert.strictEqual(shopOpen({ ...st, pausedUntil: fri8pm + 3600000 }, fri8pm).preorder, undefined, 'paused: no pre-orders');
    assert.strictEqual(shopOpen(st, Date.parse('2026-11-13T10:00:00+08:00')).open, true);
    console.log('✓ Ordering ahead while closed (next opening time)');
  }

  // ---- coordinates sent to Lalamove (at most 15 decimals; a dragged map pin can give 16) ----
  {
    const { coord } = require('../lib/lalamove');
    assert.strictEqual(coord(3.2505349887199704), '3.250535'); assert.strictEqual(coord('101.68691234567891'), '101.686912');
    assert.strictEqual(coord(3.2), '3.2'); assert.strictEqual(coord('3.15'), '3.15');
    console.log('✓ Coordinates rounded to 6 decimals for Lalamove');
  }

  // ---- advance delivery times ----
  {
    const { deliverySlots } = require('../lib/util');
    const st = { ...DEFAULT_SETTINGS, prepMinutes: 30, hours: { open: '09:00', close: '18:00', closedDays: [0] }, advance: { enabled: true, days: 7 } };
    const fri10 = Date.parse('2026-11-13T10:10:00+08:00');
    const s = deliverySlots(st, fri10);
    assert.strictEqual(s[0].label, 'Today 12:00pm', 'first choice is at least prep + 1 hour away, on the hour');
    assert.strictEqual(s.filter((x) => x.day === 'Today').pop().time, '6:00pm');
    assert.strictEqual(s.find((x) => x.day === 'Tomorrow').time, '10:00am', 'a day starts after opening + prep time');
    const days = [...new Set(s.map((x) => x.day))];
    assert.strictEqual(days.length, 7); assert.ok(!days.some((d) => /^Sun/.test(d)), 'closed days are skipped');
    assert.deepStrictEqual(deliverySlots({ ...st, advance: { enabled: false, days: 7 } }, fri10), []);
    const pk = require('../lib/util').pickupSlots({ ...st, pickup: { enabled: true, slotMinutes: 30, days: 2 } }, fri10);
    assert.strictEqual(pk[0].label, 'Today 11:00am', 'pickup times are unchanged');
    console.log('✓ Advance delivery times (hourly, up to 7 days, closed days skipped)');
  }

  // ---- a day with its own hours (short Sunday) ----
  {
    const { dayHours, pickupSlots, deliverySlots, nextOpenAt } = require('../lib/util');
    const st = { ...DEFAULT_SETTINGS, prepMinutes: 30, preorder: { enabled: true }, advance: { enabled: true, days: 7 }, pickup: { enabled: true, slotMinutes: 30, days: 7 }, hours: { open: '09:00', close: '18:00', closedDays: [], days: { 0: { open: '09:00', close: '13:00' } } } };
    const at = (s) => Date.parse(`${s}+08:00`); // 15 Nov 2026 is a Sunday
    assert.deepStrictEqual([dayHours(st, 0).close, dayHours(st, 1).close, dayHours(st, 0).own, dayHours(st, 1).own], ['13:00', '18:00', true, false]);
    assert.strictEqual(shopOpen(st, at('2026-11-15T12:30:00')).message, 'Open for orders until 1:00pm');
    const sunPm = shopOpen(st, at('2026-11-15T14:00:00'));
    assert.strictEqual(sunPm.open, false, 'Sunday 2pm is closed'); assert.strictEqual(sunPm.nextOpenAt, at('2026-11-16T09:00:00'));
    assert.strictEqual(shopOpen(st, at('2026-11-16T14:00:00')).open, true, 'Monday 2pm is open');
    const sat = at('2026-11-14T10:00:00');
    const pk = pickupSlots(st, sat); const tomorrow = pk.filter((x) => x.day === 'Tomorrow');
    assert.strictEqual(tomorrow[0].time, '9:00am'); assert.strictEqual(tomorrow.pop().time, '1:00pm', 'Sunday pickup ends at 1pm');
    assert.strictEqual(pk.filter((x) => x.day === 'Today').pop().time, '6:00pm');
    assert.strictEqual(deliverySlots(st, sat).filter((x) => x.day === 'Tomorrow').pop().time, '1:00pm', 'Sunday delivery ends at 1pm');
    assert.strictEqual(nextOpenAt({ ...st, hours: { ...st.hours, days: { 1: { open: '11:00', close: '18:00' } } } }, at('2026-11-15T20:00:00')), at('2026-11-16T11:00:00'), 'a late-opening Monday');
    console.log('✓ A day with its own hours (Sunday 9am to 1pm)');
  }

  // ---- the owner's own choices on an item (chicken: skin on / off) ----
  {
    const { normalizeCut, cutSummary } = require('../lib/cuts');
    const { cleanOptions } = require('../lib/store');
    const options = cleanOptions([{ name: ' Skin ', choices: 'Skin on, Skin off, skin off', required: true }, { name: 'Bad', choices: 'only one' }, { name: 'Pieces', choices: ['Whole', 'Cut 8', 'Cut 12'] }]);
    assert.deepStrictEqual(options, [{ name: 'Skin', choices: ['Skin on', 'Skin off'], required: true }, { name: 'Pieces', choices: ['Whole', 'Cut 8', 'Cut 12'], required: false }], 'tidied: trimmed, repeats and one-choice groups dropped');
    const chicken = { name: 'Whole Chicken', cuts: true, cutModes: [], cooking: false, options };
    const st = DEFAULT_SETTINGS;
    assert.ok(/Please choose skin \(Skin on or Skin off/.test(normalizeCut(null, chicken, st).error), 'a required choice cannot be skipped');
    assert.ok(/from the list/.test(normalizeCut({ opts: { Skin: 'Half skin' } }, chicken, st).error));
    const c = normalizeCut({ opts: { Skin: 'skin OFF', Pieces: 'Cut 8', Hacked: 'x' }, note: 'clean well' }, chicken, st).cut;
    assert.deepStrictEqual(c.opts, { Skin: 'Skin off', Pieces: 'Cut 8' });
    assert.strictEqual(cutSummary(c), 'Skin off · Cut 8 · "clean well"');
    assert.strictEqual(normalizeCut({ opts: { Skin: 'Skin on' } }, { name: 'Lamb', cuts: true, cutModes: ['size'], cooking: true, options: [] }, st).cut, null, 'items without the choice ignore it');
    console.log('✓ Own choices on an item (Skin on / Skin off), required and optional');
  }

  // ---- small order fee (uses the in-memory database) ----
  {
    process.env.ALLOW_MEMORY_DB = '1';
    const store = require('../lib/store');
    const { buildQuote } = require('../lib/quote');
    const base = { ...DEFAULT_SETTINGS, hours: { open: '00:00', close: '23:59', closedDays: [] }, branches: [{ id: 'selayang', name: 'Selayang', address: 'x', lat: '3.25', lng: '101.65', phone: '+60162053786', active: true }] };
    await store.saveSettings(base);
    const quote = async (items) => (await buildQuote({ items, fulfilment: 'pickup', pickupBranchId: 'selayang' })).result;
    let q = await quote([{ productId: 'feet', qty: 1 }]); // RM24
    assert.strictEqual(q.smallOrderSen, 125); assert.strictEqual(q.smallOrderBelowSen, 5000);
    assert.strictEqual(q.totalSen, 2400 + 125, 'fee is added to the total');
    q = await quote([{ productId: 'feet', qty: 2 }]); // RM48
    assert.strictEqual(q.smallOrderSen, 125);
    q = await quote([{ productId: 'mutton-chops', qty: 1 }, { productId: 'brain', qty: 1 }]); // RM50 exactly
    assert.strictEqual(q.subtotalSen, 5000); assert.strictEqual(q.smallOrderSen, 0, 'RM50 and above: no fee');
    await store.saveSettings({ ...base, smallOrder: { enabled: false, belowRM: 50, feeRM: 1.25 } });
    q = await quote([{ productId: 'feet', qty: 1 }]);
    assert.strictEqual(q.smallOrderSen, 0); assert.strictEqual(q.totalSen, 2400);
    console.log('✓ Small order fee (RM1.25 under RM50, off at RM50, can be switched off)');

    // ---- end-of-day summary text ----
    const { text } = require('../lib/daily');
    const t = text({ orders: 3, delivery: 2, pickup: 1, salesSen: 45050, unpaid: 1, prev: { salesSen: 40000 }, branches: [{ name: 'Selayang', salesSen: 30050 }, { name: 'Brickfields', salesSen: 15000 }] }, "Today's");
    assert.strictEqual(t.title, "Today's sales: RM450.50");
    assert.strictEqual(t.body, '3 orders (2 delivery, 1 pickup) · Selayang RM300.50 · Brickfields RM150.00 · ▲ 13% vs the day before · 1 checkout not paid');
    console.log('✓ End-of-day summary');

    // ---- staff sessions and which phones get staff alerts ----
    const db = require('../lib/db'); const staff = require('../lib/staff');
    process.env.ADMIN_PASSCODE = 'owner-pass-123';
    const ali = await staff.save({ name: 'Ali', password: 'alipass99', role: 'staff', branches: ['selayang'] });
    await staff.save({ name: 'Mira', password: 'mirapass99', role: 'super' });
    const sess = await staff.login('ali', 'alipass99');
    assert.ok(sess.fp && (await staff.current(sess)).name === 'Ali' && !('fp' in (await staff.current(sess))));
    await staff.save({ id: ali.id, name: 'Ali', role: 'staff', branches: ['selayang'] });
    assert.ok(await staff.current(sess), 'editing without a new password keeps the session');
    await staff.save({ id: ali.id, name: 'Ali', password: 'alipass100', role: 'staff', branches: ['selayang'] });
    assert.strictEqual(await staff.current(sess), null, 'a new password ends old sessions');
    const owner = await staff.login('Syakil', 'owner-pass-123');
    assert.deepStrictEqual(await staff.current(owner), { id: 'owner', name: 'Syakil', role: 'super', branches: [] });
    process.env.ADMIN_PASSCODE = 'changed-pass-456';
    assert.strictEqual(await staff.current(owner), null, 'a new owner passcode ends owner sessions');
    assert.strictEqual(await staff.current({ id: ali.id, role: 'staff' }), null, 'sessions from before fingerprints are logged out');

    const webpush = require('web-push'); const push = require('../lib/push');
    let got = []; webpush.sendNotification = async (sub) => { got.push(sub.endpoint.split('/').pop()); };
    const sub = (n) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: 'k', auth: 'a' } });
    const mira = (await staff.list()).find((u) => u.name === 'Mira');
    await push.save(sub('ali'), { staff: true, branches: ['selayang'], staffId: ali.id });
    await push.save(sub('mira'), { staff: true, isSuper: true, staffId: mira.id });
    await push.save(sub('owner'), { staff: true, isSuper: true, staffId: 'owner' });
    await push.save(sub('legacy'), { staff: true, branches: ['brickfields'] });
    const legacyOld = await push.save(sub('legacy-old'), { staff: true });
    await db.set(`psub:${legacyOld}`, { ...(await db.get(`psub:${legacyOld}`)), updatedAt: Date.now() - 15 * 86400000 });
    const to = async (...a) => { got = []; await push.notifyStaff({ title: 't' }, ...a); return got.sort().join(','); };
    assert.strictEqual(await to('selayang'), 'ali,mira,owner');
    assert.strictEqual(await to('brickfields'), 'legacy,mira,owner');
    assert.strictEqual(await to(null, { superOnly: true }), 'mira,owner');
    await staff.save({ id: ali.id, name: 'Ali', role: 'staff', active: false, branches: ['selayang'] });
    await staff.save({ id: mira.id, name: 'Mira', role: 'staff', branches: ['brickfields'] });
    assert.strictEqual(await to('selayang'), 'owner', 'turned-off account and changed branch apply at once');
    assert.strictEqual(await to(null, { superOnly: true }), 'owner', 'no longer super: no sales summary');
    console.log('✓ Staff sessions end on password change; alerts follow the live staff accounts');

    // ---- a slow background save does not undo what staff saved meanwhile ----
    await store.saveOrder({ id: 'mergetest', no: 'AFM-T1', log: [], delivery: {}, payment: {} });
    const slow = await store.getOrder('mergetest'); // read before a slow Lalamove call
    const staffCopy = await store.getOrder('mergetest'); staffCopy.seenAt = 1; store.addLog(staffCopy, 'Opened'); await store.saveOrder(staffCopy);
    slow.delivery = { status: 'ON_GOING' }; store.addLog(slow, 'Delivery status: ON_GOING');
    await store.saveLatest(slow, (f) => { f.delivery = slow.delivery; });
    const back = await store.getOrder('mergetest');
    assert.ok(back.seenAt === 1 && back.delivery.status === 'ON_GOING', 'both changes kept');
    assert.strictEqual(back.log.map((l) => l.msg).join(' | '), 'Opened | Delivery status: ON_GOING');
    console.log('✓ Background saves keep what staff saved meanwhile');

    // ---- discounts when staff edit an order ----
    const { rediscount } = require('../lib/pricing');
    const sens = (ds, sub) => rediscount(ds, sub).map((d) => d.sen);
    assert.deepStrictEqual(sens([{ kind: 'member', sen: 1000, pct: 10 }], 6000), [600], '10% stays 10% of the new subtotal');
    assert.deepStrictEqual(sens([{ kind: 'welcome', sen: 1000 }], 6000), [1000], 'fixed amounts stay');
    assert.deepStrictEqual(sens([{ kind: 'welcome', sen: 1000 }], 600), [600], 'never more than what is left');
    assert.deepStrictEqual(sens([{ kind: 'coupon', sen: 1000, pct: 10, capSen: 1000 }], 15000), [1000], 'a capped coupon stays at its cap');
    assert.deepStrictEqual(sens([{ kind: 'member', sen: 1000, pct: 10 }, { kind: 'coupon', sen: 900, pct: 10 }], 5000), [500, 450], 'stacked: each on what is left');
    const pc = priceCart({ items: [{ productId: 'feet', qty: 1 }], phone: '+60121234567', products: SEED_PRODUCTS, coupons: {}, customers: { '+60121234567': { discountPct: 10 } }, settings: {} });
    assert.strictEqual(pc.discounts[0].pct, 10, 'the percent is kept on the order');
    console.log('✓ Editing an order: percent discounts follow the new subtotal');

    // ---- a new member password logs out their other phones ----
    const members = require('../lib/members');
    const mm = await members.create({ name: 'Nurul', phone: '0129998888', password: 'secret12' });
    const t1 = await members.startSession(mm); const t2 = await members.startSession(mm);
    const rq = (t) => ({ headers: { authorization: 'Bearer ' + t } });
    await db.set('msess:legacytoken0000000000', mm.id); // a session from before (just the member id)
    assert.ok((await members.fromRequest(rq(t2))) && (await members.fromRequest(rq('legacytoken0000000000'))), 'sessions work before');
    await members.setPassword(await members.get(mm.id), 'newsecret12', rq(t1));
    assert.ok(await members.fromRequest(rq(t1)), 'the phone that changed it stays logged in');
    assert.strictEqual(await members.fromRequest(rq(t2)), null, 'other phones are logged out');
    assert.strictEqual(await members.fromRequest(rq('legacytoken0000000000')), null, 'old-style sessions too');
    console.log('✓ A new member password logs out their other phones');
  }
  console.log('All core tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
