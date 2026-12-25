import { COMPLAINT_PROMISE_MS, COMPLAINT_REMIND_MS, COURIER_ACK_MS, QUIET, SYNC_STOPPED_MS, UNCONFIRMED_ADMIN_MS, UNCONFIRMED_MS } from '../constants/notifications.js';
import { REPLY_TARGET_MS } from '../constants/complaints.js';
import { isEasyOrdersConfigured } from '../integrations/easyorders/client.js';
import { Complaint, Exchange, IntegrationState, Notification, Order } from '../models/index.js';
import { NOT_TEST } from '../models/Order.js';
import { inBackground } from '../utils/background.js';
import { cairoHourOn } from '../utils/cairoTime.js';
import { logger } from '../utils/logger.js';
import { canSeeComplaint } from './complaintAccess.js';
import { EXCHANGE_REFUNDS_OPEN } from './exchangeService.js';
import { orderLabelNumber } from './labelService.js';
import { admins, closeMatter, isQuiet, noticesStart, sendDue, staffWith, tell } from './notificationService.js';
import { REFUNDS_OPEN } from './orderMoneyService.js';
import { WORK_STEPS } from './workNoticeService.js';

/**
 * Runs with the cron, every five minutes: what must be done is read from the
 * orders themselves, so a notice opens and closes with the real state, whoever
 * changed it and from wherever. Then the escalations, the reminders, and
 * whatever is due to ring.
 */

const NUMBER = 'easyOrdersShortId easyOrdersId';
const orderUrl = (id) => `/admin/orders/${id}`;

/** The open matters of one kind: tell whoever does not know yet, and close the ones that are done. */
async function keepInStep(type, matters, now) {
  for (const m of matters) await tell({ type, now, ...m });
  await closeMatter({ type, key: { $nin: matters.map((m) => m.key) } });
}

export const cancelRequestMatter = (order, users) => ({
  users,
  data: { number: orderLabelNumber(order) },
  key: `cancel_request:${order._id}:${new Date(order.cancelRequest.at).getTime()}`,
  order: order._id,
  url: orderUrl(order._id),
});

async function cancelRequests(now) {
  const open = await Order.find({ 'cancelRequest.at': { $ne: null }, 'cancelRequest.resolvedAt': null, deliveryStatus: { $nin: ['cancelled', 'delivered', 'returned'] }, ...NOT_TEST }).select(`${NUMBER} cancelRequest`).lean();
  const users = await admins();
  await keepInStep('cancel_request', open.map((o) => cancelRequestMatter(o, users)), now);
}

async function refunds(now) {
  const [orders, exchanges, users] = await Promise.all([
    Order.find(REFUNDS_OPEN).select(NUMBER).lean(),
    Exchange.find(EXCHANGE_REFUNDS_OPEN).select('order').populate('order', NUMBER).lean(),
    staffWith('cash'),
  ]);
  const matters = [
    ...orders.map((o) => ({ id: o._id, order: o, url: orderUrl(o._id) })),
    ...exchanges.filter((x) => x.order).map((x) => ({ id: x._id, order: x.order, url: `/admin/exchanges/${x._id}` })),
  ];
  // The order's page belongs to the orders section, which every employee may open.
  await keepInStep('refund_due', matters.map((m) => ({ users, data: { number: orderLabelNumber(m.order) }, key: `refund_due:${m.id}`, order: m.order._id, url: m.url })), now);
}

/** Two hours without a confirmation: whoever follows it, and an hour later the administrator. Nobody follows it: the administrator at once. */
async function unconfirmed(now) {
  const since = await noticesStart(now);
  const open = await Order.find({ sourceStatus: 'pending', deliveryStatus: { $in: ['new', 'assigned'] }, dashboardHiddenAt: null, isDemo: { $ne: true }, ...NOT_TEST, createdAt: { $gte: since, $lte: new Date(now - UNCONFIRMED_MS) } })
    .select(`${NUMBER} createdAt +followUp`)
    .lean();
  const [bosses, staff] = await Promise.all([admins(), staffWith('orders')]);
  const matters = open.map((o) => {
    const owner = staff.find((u) => String(u._id) === String(o.followUp?.owner));
    const users = !owner ? bosses : now - o.createdAt >= UNCONFIRMED_ADMIN_MS ? [owner, ...bosses.filter((b) => String(b._id) !== String(owner._id))] : [owner];
    return { users, data: { number: orderLabelNumber(o) }, key: `unconfirmed:${o._id}`, order: o._id, url: orderUrl(o._id) };
  });
  await keepInStep('order_unconfirmed', matters, now);
}

/** A courier who did not press «تمام، شفت» within ten minutes. */
async function unseenStops(now) {
  const late = await Notification.find({ type: { $in: ['courier_stop', 'courier_edit'] }, must: true, resolvedAt: null, createdAt: { $lte: new Date(now - COURIER_ACK_MS) } }).select('order push type').populate('order', `${NUMBER} deliveryStatus`).lean();
  const users = await admins();
  const matters = late.filter((n) => n.order).map((n) => ({
    users,
    data: { number: orderLabelNumber(n.order), edited: n.type === 'courier_edit', cancelled: n.order.deliveryStatus === 'cancelled' },
    key: `unseen:${n._id}`,
    order: n.order._id,
    url: orderUrl(n.order._id),
  }));
  await keepInStep('courier_unseen', matters, now);
}

/** When to remind about an answer promised for `deadline`: six hours before, moved ahead of the quiet hours if it falls in them. */
export function remindAt(deadline) {
  const at = new Date(deadline.getTime() - COMPLAINT_REMIND_MS);
  return isQuiet(at) ? new Date(cairoHourOn(at, QUIET.from).getTime() - 30 * 60_000) : at;
}

async function complaintsDue(now) {
  // `replyDue` is our own target (24 h); the customer was told 48.
  const extra = COMPLAINT_PROMISE_MS - REPLY_TARGET_MS;
  const waiting = await Complaint.find({ kind: 'complaint', isTest: false, status: { $in: ['received', 'reviewing'] }, replyDue: { $gt: new Date(now - extra) } }).select('number kind type assignee replyDue').lean();
  const due = waiting.filter((c) => now >= remindAt(new Date(c.replyDue.getTime() + extra)));
  if (!due.length) return;
  const staff = await staffWith('complaints');
  for (const c of due) {
    const users = staff.filter((u) => u.role === 'admin' || (String(u._id) === String(c.assignee) && canSeeComplaint(u, c)));
    await tell({ users, type: 'complaint_due', data: { number: c.number }, key: `complaint_due:${c._id}:${c.replyDue.getTime()}`, url: `/admin/complaints/${c._id}`, now });
  }
}

const lastOk = (s) => s?.lastOkAt || (s?.lastResult?.status === 'ok' ? s.lastRunAt : null);
const syncState = () => IntegrationState.findOne({ key: 'easyorders_poll' }).select('lastOkAt lastRunAt lastResult.status').lean();

async function syncStopped(now) {
  const ok = isEasyOrdersConfigured() ? lastOk(await syncState()) : null;
  const matters = ok && now - ok > SYNC_STOPPED_MS ? [{ users: await admins(), key: `sync_stopped:${new Date(ok).getTime()}`, url: '/admin/sync' }] : [];
  await keepInStep('sync_stopped', matters, now);
}

/**
 * Called when the administrator uses the dashboard: if the cron itself died,
 * nothing else would ever say so.
 */
export function watchSync(now = new Date()) {
  inBackground(() => syncStopped(now));
}

/**
 * Called by the cron before it reads EasyOrders: a long silence means the
 * outside service did not call us, even though this run will succeed.
 */
export async function noticeSyncGap(now = new Date()) {
  if (!isEasyOrdersConfigured()) return;
  const last = (await syncState())?.lastRunAt;
  if (!last || now - last <= SYNC_STOPPED_MS || (await Notification.exists({ type: 'sync_stopped', createdAt: { $gte: last } }))) return;
  await tell({ users: await admins(), type: 'sync_gap', key: `sync_gap:${new Date(last).getTime()}`, url: '/admin/sync', now });
}

const STEPS = { cancelRequests, refunds, unconfirmed, unseenStops, complaintsDue, syncStopped, ...WORK_STEPS };

export async function runNoticeUpkeep(now = new Date()) {
  const failed = [];
  for (const [name, step] of Object.entries(STEPS)) {
    try {
      await step(now);
    } catch (err) {
      failed.push(name);
      logger.error(`Notice step "${name}" failed`, { error: err.message });
    }
  }
  return { ...(await sendDue({ now })), ...(failed.length ? { failed } : {}) };
}
