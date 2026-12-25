import { Order } from '../models/index.js';
import { EasyOrdersError, getOrder, isEasyOrdersConfigured } from '../integrations/easyorders/client.js';
import { normalizeEasyOrdersOrder } from '../integrations/easyorders/normalize.js';
import { getConfig } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { SYSTEM_ACTOR, recordEvent } from './auditService.js';
import { adminAlertEmail, raiseAlert } from './alertService.js';
import { bumpCounter } from './counterService.js';
import { sendMail } from './mailService.js';
import { cancelRequestMatter } from './noticeUpkeepService.js';
import { admins, closeMatter, notify, tell } from './notificationService.js';
import { upsertOrderFromSource } from './sourceOrderService.js';
import { orderLabelNumber } from './labelService.js';
import { enqueueStatusSync, processOperation } from './syncService.js';

/**
 * Customer cancellation from the storefront tracking page (phase 1a feature 1;
 * the Apps Script "cancelOrder" / "cancelRequest" actions are the spec).
 *
 * Who calls it: anyone on the storefront origin who holds the order UUID
 * (EasyOrders' own tracking link carries it; it cannot be guessed).
 *
 *  - Direct cancel ({act:'cancelOrder'}): only before shipping. The order is
 *    re-read from EasyOrders (the site is never trusted), then cancelled here
 *    (compare-and-set) and pushed to EasyOrders through the sync queue.
 *  - Request ({api:'cancelRequest'}): when it cannot be cancelled at once
 *    (paid online, label printed, courier assigned…), the request is stored
 *    on the order and the administrator is told; the administrator decides.
 *
 * Answers are the shapes the live site already understands, and never say
 * whether an order exists: an unknown UUID gets the same answer as an order
 * that needs a request ({mode:'request'} / {ok:true}). Nothing personal is
 * returned or logged.
 */

// EasyOrders statuses that may be cancelled directly (owner: before shipping, cash on delivery only).
export const CANCEL_NOW = Object.freeze(['pending', 'confirmed', 'pending_payment', 'processing']);
// EasyOrders statuses for which a cancel request is still accepted.
export const CANCEL_REQUEST_OK = Object.freeze(['pending', 'confirmed', 'pending_payment', 'paid', 'paid_failed', 'processing']);
// Internal states past the point of no return (with the courier or later).
const LATE_DELIVERY = ['out_for_delivery', 'pending_delivery_review', 'delivered', 'failed', 'returned'];

// Global hourly caps. Only orders we know count against direct / request (random ids cannot use them up);
// reading EasyOrders for an order we do not know yet (placed minutes ago) has its own small cap.
export const CANCEL_LIMITS = Object.freeze({ directPerHour: 60, requestsPerHour: 40, unknownLookupsPerHour: 20, adminMailsPerHour: 10 });
const HOUR_MS = 60 * 60 * 1000;

const UNKNOWN = Symbol('unknown');

/**
 * Pure decision for a direct cancel.
 * remote = { status, paymentMethod } from EasyOrders; local = the order.
 * → { done: true } already cancelled | { mode: 'late' | 'request' } | {} cancel now.
 */
export function cancelDecision(remote, local) {
  if (!remote?.status || !local) return { mode: 'request' };
  if (remote.status === 'canceled') return { done: true };
  // Already cancelled by the customer here, EasyOrders not updated yet (the sync queue finishes it).
  if (local.deliveryStatus === 'cancelled' && local.cancellation?.source === 'customer') return { done: true };
  if (remote.status === 'paid' || remote.status === 'paid_failed') return { mode: 'request' };
  if (!CANCEL_NOW.includes(remote.status)) return { mode: 'late' };
  if (String(remote.paymentMethod || '').toLowerCase() !== 'cod') return { mode: 'request' };
  if (LATE_DELIVERY.includes(local.deliveryStatus)) return { mode: 'late' };
  if (local.replacing) return { mode: 'request' };
  // Cancelled here but not in EasyOrders, a courier assigned, or a label printed: a person decides.
  if (local.deliveryStatus !== 'new' || local.labels?.printedAt) return { mode: 'request' };
  return {};
}

/** Fresh copy from EasyOrders, stored locally. UNKNOWN when it does not exist; null when it cannot be read now. */
async function readFromSource(easyOrdersId) {
  if (!isEasyOrdersConfigured()) return null;
  try {
    const raw = await getOrder(easyOrdersId);
    const n = normalizeEasyOrdersOrder(raw);
    if (n.easyOrdersId !== easyOrdersId) return null;
    const { order } = await upsertOrderFromSource(n, { via: 'customer_cancel' });
    return { remote: { status: n.sourceStatus, paymentMethod: n.paymentMethod }, order };
  } catch (err) {
    if (err instanceof EasyOrdersError && err.kind === 'client' && (err.status === 404 || err.status === 400)) return UNKNOWN;
    logger.warn('Customer cancel: EasyOrders read failed', { kind: err?.kind, status: err?.status });
    return null;
  }
}

function trackLink(easyOrdersId) {
  const origin = getConfig().storefrontOrigins[0] || 'https://solita.myeasyorders.com';
  return `${origin}/track/${encodeURIComponent(easyOrdersId)}`;
}

function adminOrderLink(order) {
  const origin = getConfig().clientOrigins[0];
  return origin ? `${origin}/admin/orders/${order._id}` : '';
}

/** Owner notice: an in-app alert (and the end-of-day email) + an immediate email, capped per hour. Never throws. */
async function tellAdmin(order, line) {
  const no = order.easyOrdersShortId ? `#${order.easyOrdersShortId}` : '';
  await raiseAlert({ type: 'customer_cancel', message: `${line} ${no}`.trim(), key: `customer_cancel:${order._id}` });
  try {
    if ((await bumpCounter('cancelmail:hour', HOUR_MS)) > CANCEL_LIMITS.adminMailsPerHour) return;
    const to = await adminAlertEmail();
    if (!to) return;
    await sendMail({
      to,
      subject: `Solita – ${line} ${no}`.trim(),
      text: [`${line} ${no}`.trim(), adminOrderLink(order) && `افتح الطلب: ${adminOrderLink(order)}`, `صفحة التتبع: ${trackLink(order.easyOrdersId)}`]
        .filter(Boolean)
        .join('\n'),
    });
  } catch (err) {
    logger.warn('Customer cancel: admin email failed', { error: err.message });
  }
}

/** Direct cancel. Answers { ok: true } | { ok: false, mode: 'late' | 'request' }. */
export async function customerCancelOrder(easyOrdersId) {
  // Not imported yet (or not an order): the site falls back to a request, which can read EasyOrders once.
  if (!(await Order.exists({ easyOrdersId }))) return { ok: false, mode: 'request' };
  if ((await bumpCounter('custcancel:direct', HOUR_MS)) > CANCEL_LIMITS.directPerHour) return { ok: false, mode: 'request' };

  const fresh = await readFromSource(easyOrdersId);
  if (fresh === UNKNOWN || !fresh) return { ok: false, mode: 'request' };
  const order = fresh.order;
  if (!order) return { ok: false, mode: 'request' };

  const decision = cancelDecision(fresh.remote, order);
  if (decision.done) return { ok: true };
  if (decision.mode) return { ok: false, mode: decision.mode };

  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, deliveryStatus: 'new', 'labels.printedAt': null, replacing: null },
    {
      $set: {
        deliveryStatus: 'cancelled',
        cancellation: { reason: 'ألغاه العميل من صفحة التتبع', at: now, source: 'customer' },
        ...(order.cancelRequest?.at && !order.cancelRequest?.resolvedAt
          ? { 'cancelRequest.resolvedAt': now, 'cancelRequest.resolution': 'cancelled' }
          : {}),
      },
    },
    { returnDocument: 'after' },
  ).lean();
  // Something changed between the read and the write (a courier was assigned…): a person decides.
  if (!updated) return { ok: false, mode: 'request' };

  const event = await recordEvent({
    order: order._id,
    type: 'order_cancelled',
    actor: SYSTEM_ACTOR,
    previous: { deliveryStatus: 'new' },
    next: { deliveryStatus: 'cancelled' },
    reason: 'ألغاه العميل من صفحة التتبع',
    metadata: { by: 'customer', sourceStatus: fresh.remote.status },
  });
  if (order.assignedTo) await notify(order.assignedTo, 'order_cancelled', 'تم إلغاء أحد طلباتك. لا تقم بتسليمه.', order._id);

  try {
    const op = await enqueueStatusSync({
      order: updated,
      targetStatus: 'canceled',
      trigger: 'customer_cancel',
      idempotencyKey: `canceled:customer:${order._id}:${event._id}`,
    });
    await processOperation(op._id);
  } catch (err) {
    // The order is cancelled here; the queue (or the sync problems page) finishes the EasyOrders side.
    logger.warn('Customer cancel: EasyOrders push not finished', { error: err.message });
  }
  if (!updated.isTest) await tell({ users: await admins(), type: 'customer_cancelled', data: { number: orderLabelNumber(updated) }, key: `customer_cancelled:${updated._id}:${now.getTime()}`, order: updated._id, url: `/admin/orders/${updated._id}` });
  await closeMatter({ type: { $in: ['cancel_request', 'order_unconfirmed'] }, order: updated._id });
  await tellAdmin(updated, 'العميل لغى طلبه بنفسه من صفحة التتبع');
  return { ok: true };
}

/** Cancel request. Answers { ok: true } | { ok: false, late: true }. */
export async function customerCancelRequest(easyOrdersId) {
  let order = await Order.findOne({ easyOrdersId }).lean();
  if (!order) {
    // Maybe placed minutes ago and not imported yet: one EasyOrders read, under its own cap.
    // Unknown order (or cap reached): the same answer as a stored request, and nothing is stored.
    if ((await bumpCounter('custcancel:lookup', HOUR_MS)) > CANCEL_LIMITS.unknownLookupsPerHour) return { ok: true };
  } else if ((await bumpCounter('custcancel:request', HOUR_MS)) > CANCEL_LIMITS.requestsPerHour) {
    return { ok: false, error: 'حاول بعد قليل' };
  }
  // The status the decision uses comes from EasyOrders now; the stored one only when EasyOrders cannot be read.
  let sourceStatus = order?.sourceStatus;
  const fresh = await readFromSource(easyOrdersId);
  if (fresh && fresh !== UNKNOWN && fresh.order) {
    order = fresh.order.toObject ? fresh.order.toObject() : fresh.order;
    sourceStatus = fresh.remote.status;
  }
  if (!order) return { ok: true };

  if (sourceStatus === 'canceled' || order.deliveryStatus === 'cancelled') return { ok: true };
  if ((sourceStatus && !CANCEL_REQUEST_OK.includes(sourceStatus)) || LATE_DELIVERY.includes(order.deliveryStatus)) {
    return { ok: false, late: true };
  }
  // One open request per order.
  const now = new Date();
  const stored = await Order.findOneAndUpdate(
    {
      _id: order._id,
      $or: [{ 'cancelRequest.at': null }, { 'cancelRequest.resolvedAt': { $ne: null } }],
    },
    { $set: { cancelRequest: { at: now, sourceStatus: sourceStatus || null } } },
    { returnDocument: 'after' },
  ).lean();
  if (!stored) return { ok: true };

  await recordEvent({
    order: order._id,
    type: 'cancel_requested',
    actor: SYSTEM_ACTOR,
    metadata: { by: 'customer', sourceStatus: sourceStatus || null },
  });
  if (!stored.isTest) await tell({ type: 'cancel_request', ...cancelRequestMatter(stored, await admins()) });
  const paid = sourceStatus === 'paid';
  await tellAdmin(stored, paid ? 'طلب إلغاء من العميل (مدفوع أونلاين: محتاج استرداد)' : 'طلب إلغاء من العميل');
  return { ok: true };
}

/** Administrator: close an open request without cancelling (the customer changed their mind, or it was refused). */
export async function dismissCancelRequest(admin, orderId) {
  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    { _id: orderId, 'cancelRequest.at': { $ne: null }, 'cancelRequest.resolvedAt': null },
    { $set: { 'cancelRequest.resolvedAt': now, 'cancelRequest.resolvedBy': admin._id, 'cancelRequest.resolution': 'dismissed' } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) return null;
  await closeMatter({ type: 'cancel_request', order: updated._id });
  await recordEvent({
    order: updated._id,
    type: 'cancel_request_dismissed',
    actor: { kind: 'user', user: admin._id, role: admin.role, name: admin.name },
  });
  return updated;
}
