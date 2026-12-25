import { Order } from '../models/index.js';
import { SYSTEM_ACTOR, recordEvent } from './auditService.js';
import { bumpCounter } from './counterService.js';
import { orderLabelNumber } from './labelService.js';
import { staffWith, tell } from './notificationService.js';
import { onTheRoad, openRequest } from './orderEditService.js';

/**
 * «طلب تعديل» on the tracking page (phase 4). Whoever holds the order's own
 * link may ask; nothing changes until the staff agree. An order we do not know
 * gets the same answer as one that can no longer be edited, and nothing
 * personal is returned.
 */
const HOUR_MS = 60 * 60 * 1000;
export const EDIT_REQUEST_LIMITS = Object.freeze({ perHour: 40 });
const SOURCE_OK = ['pending', 'confirmed', 'pending_payment', 'paid', 'paid_failed', 'processing', 'waiting_for_pickup'];
const FIELDS = 'easyOrdersId easyOrdersShortId deliveryStatus sourceStatus parcels.pickedUpAt parcels.warehouseAt replacing replacedBy editRequest isTest';

const canAsk = (order) => ['new', 'assigned'].includes(order.deliveryStatus) && SOURCE_OK.includes(order.sourceStatus) && !onTheRoad(order) && !order.replacing;

export async function editState(easyOrdersId) {
  const order = await Order.findOne({ easyOrdersId }).select(FIELDS).populate('replacedBy', 'easyOrdersId easyOrdersShortId').lean();
  if (!order) return { ok: true, can: false };
  // The old link of an order that was made again: show the customer the new one.
  if (order.replacedBy) return { ok: true, can: false, movedTo: order.replacedBy.easyOrdersId, number: orderLabelNumber(order.replacedBy) };
  const r = order.editRequest;
  return {
    ok: true,
    can: canAsk(order) && !openRequest(order),
    waiting: openRequest(order) && canAsk(order),
    ...(r?.resolvedAt ? { result: r.resolution, ...(r.answer ? { answer: r.answer } : {}) } : {}),
  };
}

export async function askForEdit(easyOrdersId, { kind, text }) {
  const order = await Order.findOne({ easyOrdersId }).select(FIELDS).lean();
  if (!order || !canAsk(order)) return { ok: false, late: true };
  if (openRequest(order)) return { ok: true };
  if ((await bumpCounter('custedit:request', HOUR_MS)) > EDIT_REQUEST_LIMITS.perHour) return { ok: false, busy: true };
  const at = new Date();
  const stored = await Order.findOneAndUpdate(
    { _id: order._id, deliveryStatus: order.deliveryStatus, $or: [{ 'editRequest.at': null }, { 'editRequest.resolvedAt': { $ne: null } }] },
    { $set: { editRequest: { at, kind, text } } },
    { returnDocument: 'after' },
  ).lean();
  if (!stored) return { ok: true };
  await recordEvent({ order: order._id, type: 'edit_requested', actor: SYSTEM_ACTOR, metadata: { by: 'customer', kind } });
  if (!order.isTest) {
    await tell({ users: await staffWith('orders'), type: 'edit_request', data: { number: orderLabelNumber(order) }, key: `edit_request:${order._id}:${at.getTime()}`, order: order._id, url: `/admin/orders/${order._id}` });
  }
  return { ok: true };
}
