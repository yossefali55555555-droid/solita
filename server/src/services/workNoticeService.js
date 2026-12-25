import { DAILY_SUMMARY_HOUR, LATE_REMINDER_HOUR, LATE_WITH_COURIER_MS, TO_PACK_GAP_MS } from '../constants/notifications.js';
import { NEEDS_HAND, STOCK_WATCH_MS } from '../constants/stock.js';
import { AppSetting, CashRemittance, DeliveryReview, Exchange, Notification, Order, StockMove, Ticket, User } from '../models/index.js';
import { NOT_TEST } from '../models/Order.js';
import { cairoDay, cairoHour } from '../utils/cairoTime.js';
import { isDuplicateKeyError } from '../utils/errors.js';
import { listStock } from './catalogService.js';
import { summaryFor, summaryLine } from './dailySummaryService.js';
import { orderLabelNumber, QUEUE_QUERIES } from './labelService.js';
import { admins, closeMatter, staffWith, tell } from './notificationService.js';
import { WRONG_ITEMS_OPEN } from './partialDeliveryService.js';
import { listStockChecks } from './stockCheckService.js';

/**
 * Phase 6: the daily work of each team, read from the records themselves every
 * five minutes. Each matter has a key, so it is announced once, and the cron
 * sends what gathered as one message. Nothing older than the first run rings.
 * Texts carry numbers and product names, never a customer's details.
 */

const LOOK_BACK_MS = 3 * 24 * 60 * 60_000;
const NUMBER = 'easyOrdersShortId easyOrdersId';
const orderUrl = (id) => `/admin/orders/${id}`;

async function since(now) {
  const read = () => AppSetting.findOne({ key: 'work_notices' }).select('startedAt').lean();
  let doc = await read();
  if (!doc?.startedAt) {
    await AppSetting.updateOne({ key: 'work_notices', startedAt: null }, { $set: { startedAt: now } }, { upsert: true }).catch((err) => {
      if (!isDuplicateKeyError(err)) throw err;
    });
    doc = await read();
  }
  return new Date(Math.max(doc.startedAt, now - LOOK_BACK_MS));
}

/** Tell `users` about the matters nobody was told about yet. */
async function tellNew(type, matters, users, now) {
  if (!matters.length || !users.length) return;
  const known = new Set(await Notification.find({ key: { $in: matters.map((m) => m.key) } }).distinct('key'));
  for (const m of matters) if (!known.has(m.key)) await tell({ type, users, now, hold: true, ...m });
}

async function reviews(now) {
  const from = await since(now);
  const [rows, exchanges, users] = await Promise.all([
    DeliveryReview.find({ status: 'pending', submittedAt: { $gte: from } }).select('order kind').populate('order', `${NUMBER} isTest`).lean(),
    Exchange.find({ status: 'review', isTest: { $ne: true }, updatedAt: { $gte: from } }).select('order reports').populate('order', NUMBER).lean(),
    staffWith('reviews'),
  ]);
  await tellNew(
    'review_waiting',
    [
      ...rows.filter((r) => r.order && !r.order.isTest).map((r) => ({ data: { number: orderLabelNumber(r.order), partial: r.kind === 'partial' }, key: `review:${r._id}`, url: `/admin/reviews/${r._id}` })),
      ...exchanges.filter((x) => x.order && x.reports.length).map((x) => ({ data: { number: orderLabelNumber(x.order) }, key: `review:${x.reports.at(-1)._id}`, url: `/admin/exchanges/${x._id}` })),
    ],
    users,
    now,
  );
}

async function cash(now) {
  const from = await since(now);
  const [rows, users] = await Promise.all([
    CashRemittance.find({ status: { $in: ['declared', 'discrepancy'] }, updatedAt: { $gte: from } }).select('status createdAt verifiedAmount resolution.kind').lean(),
    staffWith('cash'),
  ]);
  await tellNew('cash_waiting', rows.filter((r) => r.status === 'declared' && r.createdAt >= from).map((r) => ({ key: `cash:${r._id}`, url: '/admin/cash' })), users, now);
  await tellNew('cash_difference', rows.filter((r) => r.status === 'discrepancy' && !r.resolution?.kind).map((r) => ({ key: `cash_diff:${r._id}:${r.verifiedAmount}`, url: '/admin/cash' })), users, now);
}

async function payments(now) {
  const changed = { sourceStatusUpdatedAt: { $gte: await since(now) }, isDemo: { $ne: true }, ...NOT_TEST };
  const [paid, failed, staff, bosses] = await Promise.all([
    Order.find({ ...changed, sourceStatus: 'paid' }).select(NUMBER).limit(200).lean(),
    Order.find({ ...changed, sourceStatus: 'paid_failed' }).select(NUMBER).limit(200).lean(),
    staffWith('orders'),
    admins(),
  ]);
  const matter = (what) => (o) => ({ data: { number: orderLabelNumber(o) }, key: `${what}:${o._id}`, order: o._id, url: orderUrl(o._id) });
  await tellNew('paid_online', paid.map(matter('paid')), bosses, now);
  await tellNew('payment_failed', failed.map(matter('pay_failed')), staff, now);
}

async function warehouse(now) {
  const from = await since(now);
  const users = await staffWith('warehouse');
  if (!users.length) return;
  const [reprint, wrong, checks, inspections] = await Promise.all([
    Order.find({ ...QUEUE_QUERIES.reprint, updatedAt: { $gte: from } }).select(`${NUMBER} labels.printedAt`).limit(200).lean(),
    Order.find({ ...WRONG_ITEMS_OPEN, 'partialDelivery.at': { $gte: from } }).select(NUMBER).limit(200).lean(),
    listStockChecks(),
    Exchange.find({ status: 'inspection', isTest: { $ne: true }, updatedAt: { $gte: from } }).select('order').populate('order', NUMBER).lean(),
  ]);
  await tellNew('reprint', reprint.map((o) => ({ data: { number: orderLabelNumber(o) }, key: `reprint:${o._id}:${new Date(o.labels.printedAt).getTime()}`, order: o._id, url: '/admin/labels' })), users, now);
  await tellNew('wrong_item', wrong.map((o) => ({ data: { number: orderLabelNumber(o) }, key: `wrong_item:${o._id}`, order: o._id, url: '/admin/returns' })), users, now);
  const back = [
    ...checks.filter((c) => c.ready).map((c) => ({ data: { number: c.number }, key: `check:${c._id}:${new Date(c.at).getTime()}`, url: '/admin/returns' })),
    ...inspections.filter((x) => x.order).map((x) => ({ data: { number: orderLabelNumber(x.order) }, key: `check:${x._id}`, url: `/admin/exchanges/${x._id}` })),
  ];
  await tellNew('return_waiting', back, users, now);
  await toPack(users, from, now);
}

/** Orders the customer confirmed and nobody printed yet: one notice for all, half an hour apart at least. */
async function toPack(users, from, now) {
  const last = await Notification.findOne({ type: 'to_pack' }).sort({ createdAt: -1 }).select('createdAt').lean();
  if (last && now - last.createdAt < TO_PACK_GAP_MS) return;
  const start = last?.createdAt > from ? last.createdAt : from;
  const ready = await Order.find({ ...QUEUE_QUERIES.pending, isDemo: { $ne: true }, sourceStatus: { $in: ['confirmed', 'paid', 'processing', 'waiting_for_pickup'] }, sourceStatusUpdatedAt: { $gt: start } })
    .sort({ sourceStatusUpdatedAt: -1 })
    .select(NUMBER)
    .limit(200)
    .lean();
  if (ready.length) await tell({ users, type: 'to_pack', data: { count: ready.length, number: orderLabelNumber(ready[0]) }, key: `to_pack:${ready[0]._id}:${start.getTime()}`, url: '/admin/labels', now, hold: true });
}

/** A ticket somebody else moved and this person has not opened since. */
async function tickets(now) {
  const rows = await Ticket.find({ status: { $ne: 'closed' }, lastActivityAt: { $gte: await since(now) } }).select('number status participants assignee lastActivityAt lastActivityBy reads').limit(200).lean();
  const bosses = (await admins()).map((b) => String(b._id));
  for (const t of rows) {
    const people = new Set([...t.participants.map(String), ...(t.status === 'awaiting_review' ? bosses : [])]);
    const waiting = [...people].filter((id) => id !== String(t.lastActivityBy) && !(t.reads?.[id] && new Date(t.reads[id]) >= t.lastActivityAt));
    const matter = { key: `ticket:${t._id}:${t.lastActivityAt.getTime()}`, url: `/admin/tickets/${t._id}` };
    // `tell` skips whoever already has this key, so each person is told once.
    for (const id of waiting) await tell({ type: 'ticket', users: [{ _id: id }], data: { number: t.number, fresh: t.status === 'open' && id === String(t.assignee) }, now, hold: true, ...matter });
  }
}

/** Sizes that reached zero since the last look. The first look only remembers what is at zero already. */
async function stockOut(now) {
  const claimed = await AppSetting.findOneAndUpdate({ key: 'stock', $or: [{ checkedAt: null }, { checkedAt: { $lte: new Date(now - STOCK_WATCH_MS) } }] }, { $set: { checkedAt: now } }).select('outOfStock').lean();
  if (!claimed) return;
  const empty = (await listStock())
    .filter((p) => p.tracked)
    .flatMap((p) => p.sizes.filter((s) => s.left <= 0).map((s) => ({ id: `${p.id}|${s.variantId}`, what: `${p.name}${s.size ? `، مقاس ${s.size}` : ''}` })));
  await AppSetting.updateOne({ key: 'stock' }, { $set: { outOfStock: empty.map((e) => e.id) } });
  if (!claimed.outOfStock) return;
  const before = new Set(claimed.outOfStock);
  const fresh = empty.filter((e) => !before.has(e.id));
  await tellNew('stock_out', fresh.map((e) => ({ data: { what: e.what.slice(0, 150) }, message: `نفد من الموقع: ${e.what}`, key: `stock_out:${e.id}:${now.getTime()}`, url: '/admin/stock?show=out' })), await staffWith('products'), now);
}

async function stockByHand(now) {
  const [rows, users] = await Promise.all([StockMove.find({ status: { $in: NEEDS_HAND } }).select('status text delta').limit(100).lean(), staffWith('products')]);
  const matters = rows.map((m) => ({
    data: { unsure: m.status === 'unsure' },
    message: `المخزون محتاج إيدك: ${m.delta > 0 ? 'زيادة' : 'نقص'} ${Math.abs(m.delta)} في ${m.text}`.slice(0, 500),
    key: `stock_hand:${m._id}`,
    url: '/admin/stock-moves?show=hand',
  }));
  for (const m of matters) await tell({ type: 'stock_hand', users, now, hold: true, ...m });
  await closeMatter({ type: 'stock_hand', key: { $nin: matters.map((m) => m.key) } });
}

/** Ten in the morning: orders that are with a courier for two days without a result. */
async function lateCouriers(now) {
  if (cairoHour(now) < LATE_REMINDER_HOUR) return;
  const late = await Order.aggregate([
    { $match: { deliveryStatus: { $in: ['assigned', 'out_for_delivery'] }, assignedTo: { $ne: null }, assignedAt: { $lte: new Date(now - LATE_WITH_COURIER_MS) }, dashboardHiddenAt: null, isDemo: { $ne: true }, ...NOT_TEST } },
    { $group: { _id: '$assignedTo', count: { $sum: 1 } } },
  ]);
  for (const { _id, count } of late) {
    const message = count === 1 ? 'طلب معاك من يومين من غير نتيجة' : `${count} طلبات معاك من يومين من غير نتيجة`;
    await tell({ type: 'courier_late', users: [{ _id }], data: { count }, message, key: `late:${_id}:${cairoDay(now)}`, url: '/courier', now, hold: true });
  }
}

/** Nine in the evening: each employee, the figures of the sections he holds. */
async function daily(now) {
  if (cairoHour(now) < DAILY_SUMMARY_HOUR) return;
  const key = `daily:${cairoDay(now)}`;
  const [people, told] = await Promise.all([
    User.find({ role: { $in: ['admin', 'moderator'] }, isActive: { $ne: false } }).select('name role status isActive permissions').lean(),
    Notification.find({ key }).distinct('user'),
  ]);
  const done = new Set(told.map(String));
  for (const u of people) {
    if (done.has(String(u._id)) || (u.status || 'active') !== 'active') continue;
    const line = summaryLine(await summaryFor(u, now));
    if (line) await tell({ users: [u], type: 'daily_summary', data: { line }, message: `ملخص اليوم: ${line}`, key, url: '/admin/summary', now, hold: true });
  }
}

export const WORK_STEPS = { reviews, cash, payments, warehouse, tickets, stockOut, stockByHand, lateCouriers, daily };
