// What happens after payment: book Lalamove (delivery orders), print the label at the branch,
// and notify the customer and staff.
const db = require('./db');
const store = require('./store');
const lalamove = require('./lalamove');
const printnode = require('./printnode');
const members = require('./members');
const push = require('./push');
const alerts = require('./alerts');
const { buildLabel } = require('./label');
const billplz = require('./billplz');
const { rm, fmtDateTime, fmtQty, fmtWhen } = require('./util');

// QR = short upper-case link (smaller, easier-to-scan code): /S/AFM-1006 opens that order in the staff dashboard
function labelOptions(settings, order, site, products) {
  const categoryOrder = products ? [...new Set(products.map((p) => p.category))] : undefined;
  return { ...settings.label, categoryOrder, qrUrl: site && settings.label.qr !== false ? `${site}/s/${order.no}`.toUpperCase() : undefined };
}
// Orders placed before categories were saved on each line get them from the menu
function withCategories(order, products) {
  const byId = Object.fromEntries((products || []).map((p) => [p.id, p.category]));
  return { ...order, items: order.items.map((it) => ({ ...it, category: it.category || byId[it.productId] || '' })) };
}

async function markPaid(order, info = {}) {
  if (order.payment.status === 'paid') return order;
  order.payment.status = 'paid';
  order.payment.paidAt = Date.now();
  if (info.paidAmountSen) order.payment.paidSen = info.paidAmountSen;
  store.addLog(order, `Paid RM${rm(info.paidAmountSen || order.totalSen)} via Billplz (${info.source || 'callback'})`);
  if (order.couponCode) {
    const coupons = await store.getCoupons();
    const c = coupons[order.couponCode];
    if (c) {
      c.used = (c.used || 0) + 1;
      if (order.customer.phone && !(c.usedBy || []).includes(order.customer.phone)) (c.usedBy ||= []).push(order.customer.phone);
      await store.saveCoupons(coupons);
    }
  }
  try { await members.recordPaidOrder(order); } catch (e) { console.error('member update failed', e); }
  try { await moveStock(order, -1); } catch (e) { console.error('stock update failed', e); }
  if (order.welcome) store.addLog(order, 'New member offer used');
  if (order.pointsUsed) store.addLog(order, `${order.pointsUsed} points used (−RM${rm(order.pointsSen)})`);
  if (order.pointsEarned) store.addLog(order, `${order.pointsEarned} points earned`);
  await store.saveOrder(order);
  return order;
}

// Take sold items off stock (sign -1) or put them back (sign +1). Only counted items change.
async function moveStock(order, sign) {
  if (sign < 0 && order.stockApplied) return;
  if (sign > 0 && !order.stockApplied) return;
  const qty = {};
  for (const it of order.items) if (it.productId) qty[it.productId] = (qty[it.productId] || 0) + it.qty;
  const parts = [];
  for (const [id, q] of Object.entries(qty)) {
    const r = await store.changeStock(order.branchId, id, sign * q);
    if (!r) continue;
    const it = order.items.find((x) => x.productId === id);
    parts.push(`${it.name} ${sign < 0 ? '−' : '+'}${fmtQty(q, it.unit)} → ${fmtQty(r.left, it.unit)} left${r.short ? ` (oversold by ${fmtQty(r.short, it.unit)})` : ''}`);
  }
  order.stockApplied = sign < 0;
  if (parts.length) store.addLog(order, `Stock ${sign < 0 ? 'sold' : 'returned'} (${order.branchName}): ${parts.join('; ')}`, 'stock');
}

// Undo the effects of a paid order (cancel / delete): stock, points, new member offer, coupon use. Runs once.
async function reverseOrder(order) {
  if (order.payment?.status !== 'paid' || order.reversedAt) return;
  await moveStock(order, +1);
  try { await members.reversePaidOrder(order); } catch (e) { console.error('member reverse failed', e); }
  if (order.couponCode) {
    const coupons = await store.getCoupons(); const c = coupons[order.couponCode];
    if (c) { c.used = Math.max(0, (c.used || 0) - 1); c.usedBy = (c.usedBy || []).filter((p) => p !== order.customer.phone); await store.saveCoupons(coupons); }
  }
  order.reversedAt = Date.now();
}

async function printLabel(order, settings, site, { reason = 'auto' } = {}) {
  const branch = settings.branches.find((b) => b.id === order.branchId);
  order.print ||= {};
  if (!printnode.configured() || !branch?.printerId) {
    order.print = { ...order.print, status: 'not_configured', error: !printnode.configured() ? 'PrintNode API key missing' : `No printer chosen for ${order.branchName}`, at: Date.now() };
    store.addLog(order, 'Label not printed: printer not set up');
    return order;
  }
  try {
    const products = await store.getProducts();
    const pdf = await buildLabel(withCategories(order, products), labelOptions(settings, order, site, products));
    const jobId = await printnode.printPdf({ printerId: branch.printerId, title: `${order.no} label`, pdf });
    order.print = { status: 'sent', jobId, at: Date.now(), count: (order.print.count || 0) + 1 };
    store.addLog(order, `Label sent to printer (${reason}, job ${jobId})`);
  } catch (e) {
    order.print = { ...order.print, status: 'failed', error: e.message, at: Date.now() };
    store.addLog(order, `Label print failed: ${e.message}`);
  }
  return order;
}

function deliveryRemarks(order) {
  // The driver sees this in the Lalamove app: the order number comes first so they can tell staff which bag to take
  const lines = [`ORDER NO: ${order.no} (tell the shop this number)`];
  if (order.address.unit) lines.push(`Unit/Floor: ${order.address.unit}`);
  if (order.address.notes) lines.push(`Note: ${order.address.notes}`);
  lines.push('Fresh meat - please deliver promptly.');
  if (order.address.lat && order.address.lng) lines.push(`Pin: https://maps.google.com/?q=${order.address.lat},${order.address.lng}`);
  return lines.join('\r\n');
}

async function bookDelivery(order, settings) {
  const branch = settings.branches.find((b) => b.id === order.branchId);
  const prep = Math.max(0, Number(settings.prepMinutes) || 0);
  // orders placed ahead while closed are collected when the shop opens, never earlier than now + prep time
  const want = Math.max(Date.now() + prep * 60000, Date.parse(order.scheduledFor || '') || 0);
  const scheduleAt = want > Date.now() + 30000 ? new Date(want).toISOString() : undefined;
  const prev = order.delivery || {};
  const saver = order.deliveryOption === 'saver' && settings.saver?.serviceType;
  try {
    const q = await lalamove.quote({
      pickup: { lat: branch.lat, lng: branch.lng, address: branch.address },
      dropoff: { lat: order.address.lat, lng: order.address.lng, address: order.address.text },
      serviceType: saver ? settings.saver.serviceType : order.serviceType,
      specialRequests: saver ? settings.saver.specialRequests || settings.specialRequests : settings.specialRequests, scheduleAt,
      tier: order.deliveryOption === 'priority' ? '2' : '1',
    });
    const placed = await lalamove.placeOrder({
      quote: q,
      sender: { name: `Ali's Fresh Meats ${branch.name} - ${order.no}`, phone: branch.phone },
      recipient: { name: order.customer.name, phone: order.customer.phone, remarks: deliveryRemarks(order) },
      metadata: { orderNo: order.no, orderId: order.id },
    });
    const history = [...(prev.history || [])];
    if (prev.lalamoveOrderId) history.push({ id: prev.lalamoveOrderId, status: prev.status, feeRM: prev.feeRM, priorityFeeRM: prev.priorityFeeRM || 0, at: prev.bookedAt });
    order.delivery = {
      status: placed.status || 'ASSIGNING_DRIVER',
      lalamoveOrderId: String(placed.orderId),
      shareLink: placed.shareLink || '',
      feeRM: Number(placed.priceBreakdown?.total ?? q.totalRM),
      priorityFeeRM: 0,
      scheduleAt: scheduleAt || new Date().toISOString(),
      bookedAt: Date.now(),
      attempts: (prev.attempts || 0) + 1,
      history,
      previous: history.map((h) => h.id),
    };
    await db.set(`llm:${order.delivery.lalamoveOrderId}`, order.id);
    const diff = order.delivery.feeRM - order.deliveryQuoteRM;
    store.addLog(order, `Lalamove booked #${order.delivery.lalamoveOrderId}${q.tier === '2' ? ' (Priority)' : ''}, fee RM${order.delivery.feeRM.toFixed(2)}${Math.abs(diff) >= 0.05 ? ` (quoted RM${Number(order.deliveryQuoteRM).toFixed(2)} at checkout)` : ''}`);
  } catch (e) {
    order.delivery = { ...prev, status: 'BOOKING_FAILED', error: e.message, attempts: (prev.attempts || 0) + 1, failedAt: Date.now() };
    store.addLog(order, `Lalamove booking failed: ${e.message}`);
  }
  return order;
}

// Priority fee / tip on the current Lalamove booking. `totalRM` replaces any earlier priority fee.
async function addTip(order, totalRM, why = 'staff') {
  const d = order.delivery || {};
  try {
    await lalamove.addPriorityFee(d.lalamoveOrderId, totalRM);
    d.priorityFeeRM = Number(totalRM);
    store.addLog(order, `Priority fee RM${Number(totalRM).toFixed(2)} added on Lalamove (${why})`);
    return true;
  } catch (e) {
    store.addLog(order, `Priority fee not added: ${e.message}`);
    if (why === 'staff') throw e;
    return false;
  }
}

function confirmText(order) {
  if (order.fulfilment === 'pickup') return `We're preparing ${order.no}. Collect it at our ${order.branchName} shop, ${fmtDateTime(Date.parse(order.pickup.at))}.`;
  const at = Date.parse(order.scheduledFor || '');
  if (order.advance && at > Date.now()) return `Thank you! ${order.no} is booked. A Lalamove driver collects it from our ${order.branchName} shop around ${fmtWhen(at)}.`;
  if (order.preorder && at > Date.now()) return `Thank you! ${order.no} is booked. We prepare it when we open, and a Lalamove driver collects it around ${fmtWhen(at)}.`;
  return `We're preparing ${order.no}. A Lalamove driver will collect it from our ${order.branchName} shop.`;
}

// The customer paid an order staff had already cancelled or deleted (only possible if its link could not be closed):
// put stock, points and coupon back, book and print nothing, and tell staff to refund.
async function paidAfterStop(order) {
  const what = order.deletedAt ? 'deleted' : 'cancelled';
  await reverseOrder(order);
  store.addLog(order, `Paid after it was ${what}. Nothing was booked or printed. Refund RM${rm(order.payment.paidSen || order.totalSen)} to the customer.`, 'payment');
  await store.saveOrder(order);
  await push.notifyStaff({ title: `⚠ ${order.no} was paid after it was ${what}`, body: `Nothing was booked or printed. Refund RM${rm(order.payment.paidSen || order.totalSen)} to ${order.customer.name}.`, url: `/admin.html#order=${order.id}`, tag: `staff-${order.no}-paidlate` }, order.branchId);
  return order;
}

// Close an unpaid order's Billplz link so it can no longer be paid.
// 'closed' (or there was none), 'paid' (Billplz refused: it was paid, so check the payment), 'failed' (try again later).
async function closeBill(order) {
  if (!order.payment?.billId) return 'closed';
  try { await billplz.deleteBill(order.payment.billId); return 'closed'; } catch (e) {
    console.warn('could not close bill', order.no, e.message);
    const bill = await billplz.getBill(order.payment.billId).catch(() => null);
    if (bill?.state === 'deleted') return 'closed';
    return bill && (bill.paid === true || bill.state === 'paid') ? 'paid' : 'failed';
  }
}

// Marks the order paid and fulfils it. Runs once per order even though Billplz sends both a
// server callback and a browser redirect (and may retry the callback).
async function fulfil(orderId, site, paidInfo) {
  const gotLock = await db.set(`lock:fulfil:${orderId}`, '1', { nx: true, ex: 90 });
  if (!gotLock) return store.getOrder(orderId);
  try {
    let order = await store.getOrder(orderId);
    if (!order) return null;
    if (paidInfo && order.payment.status !== 'paid') {
      order = await markPaid(order, paidInfo);
      if (order.cancelledAt || order.deletedAt) return paidAfterStop(order);
    }
    if (order.payment.status !== 'paid' || order.fulfilledAt || order.cancelledAt || order.deletedAt) return order;
    const settings = await store.getSettings();
    // Booking first gives the scheduled pickup time to print on the label.
    if (order.fulfilment !== 'pickup') order = await bookDelivery(order, settings);
    order = await printLabel(order, settings, site);
    order.fulfilledAt = Date.now();
    const done = order;
    order = await store.saveLatest(order, (f) => Object.assign(f, { delivery: done.delivery, print: done.print, fulfilledAt: done.fulfilledAt }));
    const link = { url: `/admin.html#order=${order.id}` };
    const ahead = order.preorder && order.scheduledFor ? ` for ${fmtWhen(Date.parse(order.scheduledFor))}` : '';
    const newOrder = {
      title: `New order ${order.no} · RM${rm(order.totalSen)}`,
      body: `${order.fulfilment === 'pickup' ? `Self pickup ${fmtDateTime(Date.parse(order.pickup.at))}` : `Delivery${order.deliveryOption === 'priority' ? ' (PRIORITY)' : ''}${ahead}`} · ${order.customer.name} · ${order.branchName}`,
      ...link, tag: `staff-${order.no}`,
    };
    alerts.start(order, newOrder, settings); // rings again every minute until someone opens the order
    await Promise.all([
      push.notifyOrder(order, { title: 'Order confirmed ✅', body: confirmText(order) }),
      push.notifyStaff(newOrder, order.branchId),
      // problems staff must act on get their own alert (a different tag, so it is not replaced by the new-order alert)
      order.delivery?.status === 'BOOKING_FAILED' && push.notifyStaff({ title: `⚠ ${order.no}: Lalamove was NOT booked`, body: `${order.delivery.error || 'Booking failed'}. Open the order and rebook.`, ...link, tag: `staff-${order.no}-delivery` }, order.branchId),
      order.print?.status === 'failed' && push.notifyStaff({ title: `⚠ ${order.no}: sticker did not print`, body: `${order.print.error || 'Print failed'}. Check the printer, then open the order and reprint.`, ...link, tag: `staff-${order.no}-print` }, order.branchId),
    ]);
    return order;
  } finally {
    await db.del(`lock:fulfil:${orderId}`);
  }
}

// Ask Billplz directly whether an unpaid order's bill has been paid (backup for a missed or rejected
// Billplz callback, e.g. a wrong X Signature key or SITE_URL). At most once every 20 s per order.
async function syncPayment(order, site, { force = false } = {}) {
  if (!order || !['pending', 'replaced', 'expired'].includes(order.payment?.status) || !order.payment.billId || !billplz.configured()) return order;
  if (!force && !(await db.set(`billchk:${order.id}`, 1, { nx: true, ex: 20 }))) return order;
  const bill = await billplz.getBill(order.payment.billId);
  if (bill.paid === true || bill.state === 'paid') {
    return fulfil(order.id, site, { paidAmountSen: Number(bill.paid_amount) || undefined, source: 'checked with Billplz' });
  }
  order.payment.billState = bill.state;
  return order;
}

// An unpaid checkout is not an order. Once the time to pay has passed: ask Billplz one last time, and if it
// really is unpaid, close the bill (so it cannot be paid days later for a pickup time that has gone) and mark
// the checkout "not paid: cancelled automatically". Returns the order (now paid, expired, or unchanged).
async function expireIfUnpaid(order, site, settings) {
  if (!order || order.payment?.status !== 'pending' || order.deletedAt) return order;
  const limit = Math.max(10, Number(settings?.payMinutes) || 30) * 60000;
  if (Date.now() - order.createdAt < limit) return order;
  if (!(await db.set(`lock:expire:${order.id}`, 1, { nx: true, ex: 60 }))) return order;
  let closed = false;
  if (order.payment.billId && billplz.configured()) {
    try {
      const done = await syncPayment(order, site, { force: true });
      if (done?.payment?.status === 'paid') return done;
    } catch (e) { console.warn('expiry: payment check failed', order.no, e.message); return order; } // can't be sure: leave it for the next round
    const r = await closeBill(order);
    if (r === 'paid') return syncPayment(order, site, { force: true }); // paid in this very moment
    if (r === 'failed') return order; // still payable: try again next round rather than call it cancelled
    closed = true;
  }
  order = (await store.getOrder(order.id)) || order;
  if (order.payment.status !== 'pending') return order;
  order.payment.status = 'expired'; order.payment.expiredAt = Date.now();
  store.addLog(order, `Not paid within ${Math.round(limit / 60000)} minutes: checkout cancelled automatically${closed ? ', payment link closed' : ''}. Nothing was prepared, booked or printed.`);
  await store.saveOrder(order);
  return order;
}
// Sweep recent checkouts (runs from the server's timer)
async function expireUnpaid(site) {
  const settings = await store.getSettings();
  const limit = Math.max(10, Number(settings.payMinutes) || 30) * 60000;
  const due = (await store.ordersBetween(Date.now() - 86400000, Date.now() - limit)).filter((o) => o.payment?.status === 'pending');
  for (const o of due) { try { await expireIfUnpaid(o, site, settings); } catch (e) { console.warn('expiry failed', o.no, e.message); } }
  return due.length;
}

const STATUS_PUSH = {
  ON_GOING: (o) => ({ title: 'Driver on the way to our shop 🛵', body: `${o.delivery.driver?.name || 'Your Lalamove driver'} is collecting ${o.no}.` }),
  PICKED_UP: (o) => ({ title: 'Your order is on the way 🚚', body: `${o.no} has left our ${o.branchName} shop.` }),
  COMPLETED: (o) => ({ title: 'Delivered. Enjoy! 🍖', body: `${o.no} has been delivered. Thank you for ordering with Ali's Fresh Meats.` }),
};

// Pull the latest delivery status + driver from Lalamove.
async function refreshDelivery(order) {
  const id = order.delivery?.lalamoveOrderId;
  if (!id || !lalamove.configured()) return order;
  // saving: write this delivery's news only if the latest copy still has this delivery (or one it replaced)
  const mine = (f) => { const cur = f.delivery?.lalamoveOrderId; if (cur === id || (order.delivery.previous || []).includes(cur)) f.delivery = order.delivery; };
  let d;
  try { d = await lalamove.getOrder(id); }
  catch (e) {
    if (!lalamove.isGone(e)) throw e;
    if (order.delivery.status !== 'NOT_FOUND') {
      order.delivery.status = 'NOT_FOUND'; order.delivery.checkedAt = Date.now();
      store.addLog(order, `Lalamove #${id} not found on this Lalamove account (made with test keys, or removed). Rebook if it still needs delivering.`);
      return store.saveLatest(order, mine);
    }
    return order;
  }
  const before = order.delivery.status; const was = JSON.stringify([order.delivery.driver?.id, order.delivery.feeRM, order.delivery.pod?.status]);
  order.delivery.status = d.status || before;
  order.delivery.shareLink = d.shareLink || order.delivery.shareLink;
  if (d.priceBreakdown?.total) order.delivery.feeRM = Number(d.priceBreakdown.total);
  const pod = d.stops?.[1]?.POD;
  if (pod) order.delivery.pod = { status: pod.status, image: pod.image, at: pod.deliveredAt };
  if (d.driverId && d.driverId !== order.delivery.driver?.id) {
    try {
      const drv = await lalamove.getDriver(id, d.driverId);
      order.delivery.driver = { id: d.driverId, name: drv.name, phone: drv.phone, plate: drv.plateNumber, matchedAt: Date.now() };
    } catch { order.delivery.driver = { id: d.driverId, matchedAt: Date.now() }; }
  }
  order.delivery.checkedAt = Date.now();
  if (before !== order.delivery.status) {
    store.addLog(order, `Delivery status: ${order.delivery.status}`);
    if (STATUS_PUSH[order.delivery.status]) push.notifyOrder(order, STATUS_PUSH[order.delivery.status](order));
    if (lalamove.FINAL_FAIL.includes(order.delivery.status)) push.notifyStaff({ title: `⚠ ${order.no}: Lalamove ${order.delivery.status.toLowerCase()}`, body: 'Open the order to rebook.', url: `/admin.html#order=${order.id}`, tag: `staff-${order.no}` }, order.branchId);
  }
  // only this delivery's news is written: a rebook, packing or cancel saved meanwhile stays
  return store.saveLatest(order, mine,
    { quiet: before === order.delivery.status && was === JSON.stringify([order.delivery.driver?.id, order.delivery.feeRM, order.delivery.pod?.status]) });
}

module.exports = { closeBill, expireIfUnpaid, expireUnpaid, syncPayment, markPaid, fulfil, printLabel, bookDelivery, refreshDelivery, labelOptions, withCategories, addTip, moveStock, reverseOrder };
