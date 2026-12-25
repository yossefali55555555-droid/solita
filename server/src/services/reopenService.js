import { Order, User } from '../models/index.js';
import { SYSTEM_ACTOR, recordEvent, userActor } from './auditService.js';
import { orderLabelNumber } from './labelService.js';
import { stopCourier } from './notificationService.js';

/**
 * Reopening a cancelled or returned order (feature 1b, fixes order 75).
 *
 * The reopen first asks EasyOrders for "confirmed" (orderService.adminChangeStatus).
 * The order goes back to "new" only when EasyOrders accepts: the sync queue
 * calls completeReopen() from markSucceeded, now or on a later retry. A
 * permanent refusal calls failReopen() and the order stays cancelled. So
 * Vercel and EasyOrders never end up half-changed.
 *
 * Kept apart from orderService so syncService can call it without an import cycle.
 */
export const REOPENABLE_FROM_CANCEL = Object.freeze(['cancelled', 'returned']);

/** EasyOrders accepted the reopen: move the order back to "new". Safe to call twice. */
export async function completeReopen(op) {
  const order = await Order.findById(op.order).lean();
  if (!order || !REOPENABLE_FROM_CANCEL.includes(order.deliveryStatus)) {
    // Already reopened (or moved on): only drop a leftover marker.
    if (order?.reopenPending?.at) await Order.updateOne({ _id: order._id }, { $unset: { reopenPending: 1 } });
    return null;
  }
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, deliveryStatus: order.deliveryStatus },
    {
      $set: { deliveryStatus: 'new', assignedTo: null, assignedBy: null, assignedAt: null },
      $unset: { reopenPending: 1, stockCheck: 1, ...(order.deliveryStatus === 'returned' ? { returnInfo: 1 } : {}) },
    },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) return null;
  const byId = order.reopenPending?.by || op.requestedBy;
  const by = byId ? await User.findById(byId).select('name role').lean() : null;
  await recordEvent({
    order: order._id,
    type: 'order_reopened',
    actor: by ? userActor(by) : SYSTEM_ACTOR,
    previous: { deliveryStatus: order.deliveryStatus, assignedTo: order.assignedTo ?? null },
    next: { deliveryStatus: 'new', assignedTo: null, sourceStatus: op.targetStatus },
    reason: order.reopenPending?.reason || undefined,
    metadata: { operation: op._id },
  });
  await stopCourier(order, { number: orderLabelNumber(order), message: `تم سحب الطلب (${order.easyOrdersId}) منك` });
  return updated;
}

/** EasyOrders refused for good: the order stays as it was; the admin sees why. */
export async function failReopen(op, message) {
  const res = await Order.updateOne({ _id: op.order, 'reopenPending.at': { $exists: true } }, { $unset: { reopenPending: 1 } });
  if (!res.modifiedCount) return;
  await recordEvent({
    order: op.order,
    type: 'order_reopen_failed',
    actor: SYSTEM_ACTOR,
    next: { targetStatus: op.targetStatus },
    reason: message,
    metadata: { operation: op._id },
  });
}
