// Repeats the new-order phone alert until someone opens the order on the dashboard (Settings → Phone alerts).
// Each reminder replaces the last one on the phone and rings and vibrates again. Reminders stop when the order is
// opened, packed or cancelled, or after the set number of times. Kept in memory: a server restart only stops the
// reminders, never the first alert.
const store = require('./store');
const push = require('./push');

const pending = new Map(); // orderId → { payload, branchId, sent, times, every, next }
let timer = null; let busy = false;

function start(order, payload, settings) {
  const r = settings?.alertRepeat || {};
  const times = Math.max(0, Math.min(30, Math.round(Number(r.times) || 0)));
  if (!r.enabled || !times) return;
  const every = Math.max(30, Number(r.everySec) || 60) * 1000;
  pending.set(order.id, { payload, branchId: order.branchId, sent: 0, times, every, next: Date.now() + every });
  if (!timer) { timer = setInterval(() => tick().catch(() => {}), 10000); timer.unref?.(); }
}

const ack = (id) => pending.delete(id);

async function tick(force = false) {
  if (busy) return 0;
  if (!pending.size) { clearInterval(timer); timer = null; return 0; }
  busy = true; let sent = 0;
  try {
    const now = Date.now();
    for (const [id, p] of pending) {
      if (!force && now < p.next) continue;
      p.next = now + p.every;
      let o; try { o = await store.getOrder(id); } catch { continue; }
      if (!o || o.seenAt || o.cancelledAt || o.deletedAt || o.payment?.status !== 'paid' || o.prep?.readyAt) { pending.delete(id); continue; }
      p.sent++; sent++;
      await push.notifyStaff({ ...p.payload, title: `🔔 ${p.payload.title}`, body: `NOT OPENED YET (reminder ${p.sent} of ${p.times}). ${p.payload.body}` }, p.branchId).catch(() => {});
      if (p.sent >= p.times) pending.delete(id);
    }
  } finally { busy = false; }
  return sent;
}

module.exports = { start, ack, tick, pending };
