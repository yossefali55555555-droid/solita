import mongoose from 'mongoose';
import { Complaint, CustomerScore, DeliveryReview, Exchange, ExchangeRequest, Order, OrderRating, SyncOperation, User } from '../models/index.js';
import { PREP_STAGES, STAGE_EDITABLE_DELIVERY, STAGES_AFTER_PAID, canTransition, stageRank } from '../constants/statuses.js';
import { conflict, notFound, unprocessable } from '../utils/errors.js';
import { escapeRegex } from '../utils/sanitize.js';
import { normalizePhone } from '../utils/phone.js';
import { assertCanSearch, FULL_VIEWER } from './visibilityService.js';
import { scrubSentence } from './activityService.js';
import { recordEvent, userActor } from './auditService.js';
import { closeMatter, notify, stopCourier } from './notificationService.js';
import { enqueueStatusSync, processOperation, refreshOrderSyncSummary } from './syncService.js';
import { REOPENABLE_FROM_CANCEL } from './reopenService.js';
import { listCustomerEmails } from './customerEmailService.js';
import { orderLabelNumber, parcelsAfterAssignment } from './labelService.js';
import { attachCoupons } from './couponService.js';
import { attachCustomerHistory } from './customerRiskService.js';
import { blacklistEntryForOrder } from './orderMoneyService.js';
import { addOrderNote, EasyOrdersError } from '../integrations/easyorders/client.js';
import { assertNotReplacing, listEdits, onTheRoad } from './orderEditService.js';
import { FOLLOW_UP_FIELDS, FOLLOW_UP_POPULATE, applyFollowUpFilters, setFollowUp, setOrderTags } from './followUpService.js';
import { logger } from '../utils/logger.js';

const ASSIGNABLE = ['new', 'assigned', 'out_for_delivery', 'failed'];
const COURIER_FIELDS = 'name phone isActive';
// Customer contact fields a viewer without the phone grant never loads (projection layer).
// The customer's email follows the phone permission (same kind of contact data).
const HIDE_CUSTOMER_PHONES = '-customer.phone -customer.alternativePhone -customer.email';

/** attachCoupons / attachCustomerHistory need the normalized phone; drop it right after. */
function dropNormalizedPhone(orders, viewer) {
  if (viewer.phone) return;
  for (const o of orders) if (o.customer) delete o.customer.phoneNormalized;
}

/** Customers waiting for an answer to «طلب تعديل». */
export const EDIT_REQUESTS_OPEN = { 'editRequest.at': { $ne: null }, 'editRequest.resolvedAt': null, deliveryStatus: { $in: ['new', 'assigned', 'out_for_delivery', 'failed'] } };

// ---------------------------------------------------------------- queries

/** The orders page's filters as one query. The Excel file uses it too, so it holds what the page shows. */
export function ordersQuery(filters, viewer) {
  assertCanSearch(viewer, filters.q);
  const query = {};
  // Cleared orders are hidden from the dashboard list unless asked for.
  if (filters.cleared === 'only') query.dashboardHiddenAt = { $ne: null };
  else if (filters.cleared !== 'include') query.dashboardHiddenAt = null;
  // Orders an admin marked as test are hidden by default.
  if (filters.test === 'only') query.isTest = true;
  else if (filters.test !== 'include') query.isTest = { $ne: true };
  if (filters.q) {
    const q = filters.q.trim();
    const rx = new RegExp(escapeRegex(q), 'i');
    const or = [{ easyOrdersId: rx }, { 'customer.name': rx }];
    // Searching by number is only for viewers who may see numbers (otherwise it confirms them).
    if (viewer.phone) {
      or.push({ 'customer.phone': rx });
      const phone = normalizePhone(q);
      if (phone.length >= 4) or.push({ 'customer.phoneNormalized': new RegExp(escapeRegex(phone)) });
    }
    if (mongoose.isValidObjectId(q)) or.push({ _id: q });
    const number = q.replace(/^#/, '');
    if (/^\d{1,12}$/.test(number)) or.push({ easyOrdersShortId: Number(number) });
    query.$or = or;
  }
  if (filters.sourceStatus) query.sourceStatus = filters.sourceStatus;
  if (filters.deliveryStatus) query.deliveryStatus = filters.deliveryStatus;
  if (filters.courier === 'unassigned') query.assignedTo = null;
  else if (filters.courier) query.assignedTo = filters.courier;
  if (filters.channel) query.channel = filters.channel === 'site' ? null : filters.channel;
  if (filters.editRequest) Object.assign(query, EDIT_REQUESTS_OPEN);
  applyFollowUpFilters(query, filters, viewer.user);
  if (filters.syncState) query['sync.state'] = filters.syncState;
  if (filters.unconfirmed) query.sourceStatus = 'pending';
  if (filters.couponFlagged) query['couponFlag.active'] = true;
  if (filters.from || filters.to) {
    query.createdAt = {};
    if (filters.from) query.createdAt.$gte = filters.from;
    if (filters.to) query.createdAt.$lte = filters.to;
  }
  return query;
}

export async function listOrders(filters, { skip, limit }, viewer = FULL_VIEWER) {
  const query = ordersQuery(filters, viewer);
  const [items, total] = await Promise.all([
    Order.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .select(`-deliveryAttempts ${FOLLOW_UP_FIELDS}${viewer.phone ? '' : ` ${HIDE_CUSTOMER_PHONES}`}`)
      .populate('assignedTo', COURIER_FIELDS)
      .populate(FOLLOW_UP_POPULATE)
      .lean(),
    Order.countDocuments(query),
  ]);
  await attachCoupons(items);
  await attachCustomerHistory(items);
  dropNormalizedPhone(items, viewer);
  return { items, total };
}

export async function getOrderForAdmin(orderId, viewer = FULL_VIEWER) {
  const base = Order.findById(orderId).select(FOLLOW_UP_FIELDS).populate(FOLLOW_UP_POPULATE);
  if (!viewer.phone) base.select(HIDE_CUSTOMER_PHONES);
  const order = await base
    .populate('assignedTo', COURIER_FIELDS)
    .populate('assignedBy', 'name')
    .populate('deliveryAttempts.courier', 'name')
    .populate('cancellation.by', 'name')
    .populate('replaces replacedBy', 'easyOrdersId easyOrdersShortId')
    .lean();
  if (!order) throw notFound('الطلب غير موجود');
  await attachCoupons([order]);
  await attachCustomerHistory([order]);
  const blacklist = await blacklistEntryForOrder(order);
  dropNormalizedPhone([order], viewer);
  const [reviews, syncOperations] = await Promise.all([
    DeliveryReview.find({ order: orderId })
      .sort({ submittedAt: -1 })
      .populate('courier', 'name phone')
      .populate('reviewer', 'name')
      .lean(),
    SyncOperation.find({ order: orderId }).sort({ createdAt: -1 }).limit(50).lean(),
  ]);
  const [customerEmails, edits] = await Promise.all([listCustomerEmails(orderId), listEdits(orderId, viewer)]);
  if (order.editRequest?.text && !viewer.phone) order.editRequest.text = scrubSentence(order.editRequest.text);
  // Phase 4: whether the parcel is out, for what an edit will say it does.
  order.onTheRoad = onTheRoad(order);
  return { edits, order, reviews, syncOperations, customerEmails, blacklist };
}

/** Phase 4: edited on the road, so the paper label still says the old words. Whoever takes it next gets a new one. */
const oldLabel = (order) => ({ $set: order.courierEdit?.at ? { 'labels.needsReprint': true, 'labels.reprintReason': 'اتعدّلت بيانات الطلب بعد الطباعة' } : {} });

// ---------------------------------------------------------------- assignment

/**
 * Manually assign, reassign or unassign a courier. Never changes the
 * EasyOrders status.
 */
export async function assignOrder(admin, orderId, { courierId, note }) {
  const order = await Order.findById(orderId).lean();
  if (!order) throw notFound('الطلب غير موجود');
  assertNotReplacing(order);
  if (!ASSIGNABLE.includes(order.deliveryStatus)) {
    throw unprocessable('لا يمكن تغيير مندوب طلب في هذه الحالة', 'ASSIGNMENT_NOT_ALLOWED');
  }

  let courier = null;
  if (courierId) {
    courier = await User.findOne({ _id: courierId, role: 'courier' }).lean();
    if (!courier) throw notFound('المندوب غير موجود');
    if (!courier.isActive) throw unprocessable('لا يمكن التعيين لمندوب غير مفعل', 'COURIER_INACTIVE');
  }

  const previousCourierId = order.assignedTo ? String(order.assignedTo) : null;
  if (courierId && previousCourierId === String(courierId) && order.deliveryStatus === 'assigned') {
    return Order.findById(orderId).populate('assignedTo', COURIER_FIELDS).lean();
  }
  if (!courierId && !previousCourierId) throw unprocessable('الطلب غير معيّن لأي مندوب', 'NOT_ASSIGNED');

  const nextStatus = courierId ? 'assigned' : 'new';
  if (!canTransition(order.deliveryStatus, nextStatus)) {
    throw unprocessable('انتقال حالة غير مسموح', 'INVALID_TRANSITION');
  }

  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    { _id: orderId, deliveryStatus: order.deliveryStatus, assignedTo: order.assignedTo ?? null },
    {
      $set: {
        assignedTo: courierId || null,
        assignedBy: courierId ? admin._id : null,
        assignedAt: courierId ? now : null,
        deliveryStatus: nextStatus,
        parcels: parcelsAfterAssignment(order, courierId),
        ...oldLabel(order).$set,
      },
      $unset: { courierEdit: 1 },
    },
    { returnDocument: 'after' },
  )
    .populate('assignedTo', COURIER_FIELDS)
    .lean();
  if (!updated) throw conflict('تم تعديل الطلب بواسطة مستخدم آخر، حدّث الصفحة وحاول مرة أخرى');

  const type = !courierId ? 'unassigned' : previousCourierId ? 'reassigned' : 'assigned';
  await recordEvent({
    order: order._id,
    type,
    actor: userActor(admin),
    previous: { assignedTo: previousCourierId, deliveryStatus: order.deliveryStatus },
    next: { assignedTo: courierId || null, courierName: courier?.name, deliveryStatus: nextStatus },
    reason: note,
  });

  if (courierId && previousCourierId !== String(courierId)) {
    await closeMatter({ type: 'courier_stop', user: courierId, order: order._id }); // it is his again
    await notify(courierId, 'order_assigned', `تم تعيين طلب جديد لك (${order.easyOrdersId})`, order._id);
  }
  if (previousCourierId && previousCourierId !== String(courierId || '')) {
    await stopCourier(order, { number: orderLabelNumber(order), message: `تم سحب الطلب (${order.easyOrdersId}) منك` });
  }
  return updated;
}

// ---------------------------------------------------------------- admin status

/**
 * Administrative internal status changes:
 *  - cancelled: separate cancellation workflow (reason required). Pushes
 *    `canceled` to EasyOrders only when explicitly requested.
 *  - new: reopen a failed/cancelled order (removes the assignment).
 */
export async function adminChangeStatus(admin, orderId, body) {
  const order = await Order.findById(orderId).lean();
  if (!order) throw notFound('الطلب غير موجود');
  assertNotReplacing(order);
  if (order.replacedBy) throw unprocessable('الطلب ده اتعمل بداله طلب جديد. كمّل على الجديد.', 'ORDER_REPLACED');
  const now = new Date();

  if (body.status === 'cancelled') {
    if (order.deliveryStatus === 'pending_delivery_review') {
      throw unprocessable('يوجد تقرير تسليم بانتظار المراجعة. ارفضه أولاً قبل إلغاء الطلب.', 'REVIEW_PENDING');
    }
    if (!canTransition(order.deliveryStatus, 'cancelled')) {
      throw unprocessable('لا يمكن إلغاء الطلب في حالته الحالية', 'INVALID_TRANSITION');
    }
    const updated = await Order.findOneAndUpdate(
      { _id: orderId, deliveryStatus: order.deliveryStatus },
      {
        $set: {
          deliveryStatus: 'cancelled',
          cancellation: { reason: body.reason, by: admin._id, at: now, source: 'admin' },
          ...(order.cancelRequest?.at && !order.cancelRequest?.resolvedAt
            ? { 'cancelRequest.resolvedAt': now, 'cancelRequest.resolvedBy': admin._id, 'cancelRequest.resolution': 'cancelled' }
            : {}),
        },
      },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) throw conflict();
    const event = await recordEvent({
      order: order._id,
      type: 'order_cancelled',
      actor: userActor(admin),
      previous: { deliveryStatus: order.deliveryStatus },
      next: { deliveryStatus: 'cancelled' },
      reason: body.reason,
      metadata: { syncToEasyOrders: body.syncToEasyOrders },
    });
    await closeMatter({ type: 'cancel_request', order: order._id });
    await stopCourier(order, { cancelled: true, number: orderLabelNumber(order), message: `تم إلغاء الطلب (${order.easyOrdersId}). لا تقم بتسليمه.` });
    let syncOperation = null;
    if (body.syncToEasyOrders && order.sourceStatus !== 'canceled') {
      const op = await enqueueStatusSync({
        order,
        targetStatus: 'canceled',
        trigger: 'order_cancelled',
        requestedBy: admin,
        idempotencyKey: `canceled:${order._id}:${event._id}`,
      });
      syncOperation = await processOperation(op._id);
    }
    return { order: await Order.findById(orderId).lean(), syncOperation };
  }

  // Reopen
  if (!['failed', 'cancelled', 'returned'].includes(order.deliveryStatus)) {
    throw unprocessable('يمكن إعادة فتح الطلبات الفاشلة أو الملغاة أو المرتجعة فقط', 'INVALID_TRANSITION');
  }
  // Reopen at once only when EasyOrders is already open AND nothing is still on its way there
  // (a "canceled" push still queued would land after the reopen: the order 75 mismatch again).
  const easyOrdersOpen = REOPEN_KEEPS_SOURCE.includes(order.sourceStatus) && order.sync?.state !== 'pending';
  if (REOPENABLE_FROM_CANCEL.includes(order.deliveryStatus) && !easyOrdersOpen) {
    return reopenThroughEasyOrders(admin, order, body.reason);
  }
  const updated = await Order.findOneAndUpdate(
    { _id: orderId, deliveryStatus: order.deliveryStatus },
    {
      $set: { deliveryStatus: 'new', assignedTo: null, assignedBy: null, assignedAt: null, ...oldLabel(order).$set },
      $unset: { courierEdit: 1, ...(order.deliveryStatus === 'returned' ? { returnInfo: 1 } : {}) },
    },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) throw conflict();
  const event = await recordEvent({
    order: order._id,
    type: 'order_reopened',
    actor: userActor(admin),
    previous: { deliveryStatus: order.deliveryStatus, assignedTo: order.assignedTo },
    next: { deliveryStatus: 'new', assignedTo: null },
    reason: body.reason,
  });
  await stopCourier(order, { number: orderLabelNumber(order), message: `تم سحب الطلب (${order.easyOrdersId}) منك` });
  // After a failed attempt the order is "ready to ship" again (no customer email).
  let syncOperation = null;
  if (order.deliveryStatus === 'failed' && REOPEN_FAILED_PUSH_FROM.includes(order.sourceStatus)) {
    try {
      const op = await enqueueStatusSync({
        order,
        targetStatus: 'waiting_for_pickup',
        trigger: 'order_reopened_after_failure',
        requestedBy: admin,
        idempotencyKey: `reopen_failed:${order._id}:${event._id}`,
        emailKind: 'none',
      });
      syncOperation = await processOperation(op._id);
    } catch (err) {
      logger.warn('Could not start reopen sync', { order: String(order._id), error: err.message });
    }
  }
  return { order: await Order.findById(orderId).lean(), syncOperation, reopen: 'done' };
}

// A cancelled/returned order whose EasyOrders status is already one of these reopens at once (nothing to send).
const REOPEN_KEEPS_SOURCE = ['confirmed', 'processing', 'waiting_for_pickup'];
// After a failed attempt, these EasyOrders statuses move to "ready to ship" on reopen.
// Not "pending": an order never confirmed keeps its stage, and the owner confirms it (with its email).
const REOPEN_FAILED_PUSH_FROM = ['confirmed', 'processing', 'in_delivery'];

/**
 * Reopen a cancelled/returned order (owner decision 2026-12-16: a reopened
 * order is "confirmed", since we only reopen after checking the customer's
 * details). EasyOrders is asked first; the order reopens only once EasyOrders
 * accepts (see reopenService). The customer gets one "reactivated" email.
 */
async function reopenThroughEasyOrders(admin, order, reason) {
  const now = new Date();
  const claimed = await Order.findOneAndUpdate(
    {
      _id: order._id,
      deliveryStatus: order.deliveryStatus,
      sourceStatus: order.sourceStatus,
      'reopenPending.at': { $exists: false },
    },
    { $set: { reopenPending: { at: now, by: admin._id, reason } } },
    { returnDocument: 'after' },
  ).lean();
  if (!claimed) throw conflict('إعادة فتح الطلب قيد التنفيذ بالفعل، أو تغيّر الطلب. حدّث الصفحة.', 'REOPEN_IN_PROGRESS');

  const event = await recordEvent({
    order: order._id,
    type: 'order_reopen_requested',
    actor: userActor(admin),
    previous: { deliveryStatus: order.deliveryStatus, sourceStatus: order.sourceStatus },
    next: { sourceStatus: 'confirmed' },
    reason,
  });
  let op;
  try {
    op = await enqueueStatusSync({
      order,
      targetStatus: 'confirmed',
      trigger: 'order_reopened',
      requestedBy: admin,
      idempotencyKey: `reopen:${order._id}:${event._id}`,
      emailKind: 'reopened',
    });
  } catch (err) {
    await Order.updateOne({ _id: order._id }, { $unset: { reopenPending: 1 } });
    await refreshOrderSyncSummary(order._id);
    throw err;
  }
  const syncOperation = await processOperation(op._id);
  const fresh = await Order.findById(order._id).lean();
  let reopen = 'pending';
  if (fresh.deliveryStatus === 'new') reopen = 'done';
  else if (syncOperation?.state === 'failed') reopen = 'failed';
  return { order: fresh, syncOperation, reopen };
}

/**
 * Change the order's stage before the courier (feature 1b): pending →
 * confirmed → processing → waiting_for_pickup. The stage IS the EasyOrders
 * status, pushed through the sync queue; nothing changes here until
 * EasyOrders accepts. A step forward emails the customer, a step back does not.
 *
 * Also repairs an order that is open here but cancelled in EasyOrders (order
 * 75): only "confirmed" is allowed then, with the "reactivated" email.
 *
 * `expected` is the EasyOrders status the admin saw: a stale page gets a conflict.
 */
export async function adminSetStage(admin, orderId, { stage, expected }) {
  const order = await Order.findById(orderId).lean();
  if (!order) throw notFound('الطلب غير موجود');
  assertNotReplacing(order);
  if (order.replacedBy) throw unprocessable('الطلب ده اتعمل بداله طلب جديد. كمّل على الجديد.', 'ORDER_REPLACED');
  if (order.sourceStatus !== expected) throw conflict('تغيّرت حالة الطلب، حدّث الصفحة وحاول مرة أخرى');
  if (!STAGE_EDITABLE_DELIVERY.includes(order.deliveryStatus)) {
    throw unprocessable('لا يمكن تغيير مرحلة الطلب بعد خروجه للتوصيل أو إغلاقه', 'INVALID_TRANSITION');
  }
  const current = order.sourceStatus;
  const repair = current === 'canceled' && order.deliveryStatus === 'new';
  if (stage === current) throw unprocessable('الطلب في هذه المرحلة بالفعل', 'SAME_STAGE');
  if (repair) {
    if (stage !== 'confirmed') throw unprocessable('الطلب ملغي في EasyOrders: يمكن إرجاعه إلى «تم التأكيد» فقط', 'INVALID_TRANSITION');
  } else if (current === 'paid') {
    if (!STAGES_AFTER_PAID.includes(stage)) throw unprocessable('الطلب المدفوع ينتقل إلى «قيد التجهيز» أو «جاهز للشحن» فقط', 'INVALID_TRANSITION');
  } else if (!PREP_STAGES.includes(current)) {
    throw unprocessable('لا يمكن تغيير المرحلة من حالة EasyOrders الحالية', 'INVALID_TRANSITION');
  }
  const back = !repair && current !== 'paid' && stageRank(stage) < stageRank(current);

  // One change at a time: claim the order while nothing else is being sent for it.
  const claimed = await Order.findOneAndUpdate(
    { _id: orderId, sourceStatus: current, deliveryStatus: order.deliveryStatus, 'sync.state': { $ne: 'pending' } },
    { $set: { 'sync.state': 'pending' } },
    { returnDocument: 'after' },
  ).lean();
  if (!claimed) throw conflict('يوجد تحديث آخر لهذا الطلب قيد الإرسال إلى EasyOrders. انتظر قليلاً ثم حدّث الصفحة.', 'SYNC_IN_PROGRESS');

  const event = await recordEvent({
    order: order._id,
    type: 'order_stage_changed',
    actor: userActor(admin),
    previous: { sourceStatus: current },
    next: { sourceStatus: stage },
    metadata: { back, repair },
  });
  let op;
  try {
    op = await enqueueStatusSync({
      order,
      targetStatus: stage,
      trigger: 'stage_changed',
      requestedBy: admin,
      idempotencyKey: `stage:${order._id}:${event._id}`,
      emailKind: repair ? 'reopened' : back ? 'none' : 'status',
    });
  } catch (err) {
    await refreshOrderSyncSummary(order._id);
    throw err;
  }
  const syncOperation = await processOperation(op._id);
  return { order: await Order.findById(orderId).lean(), syncOperation };
}

export async function clearSourceConflict(admin, orderId) {
  const order = await Order.findOneAndUpdate(
    { _id: orderId, 'sourceConflict.active': true },
    { $set: { 'sourceConflict.active': false } },
    { returnDocument: 'after' },
  ).lean();
  if (!order) throw notFound('لا يوجد تعارض نشط لهذا الطلب');
  await recordEvent({ order: order._id, type: 'source_conflict_acknowledged', actor: userActor(admin) });
  return order;
}

// ---------------------------------------------------------------- notes

async function pushNote(order, note) {
  if (!order.storeId) return { sync: 'failed', syncError: 'لا يوجد store_id للطلب، حدّث الطلب من EasyOrders أولاً' };
  try {
    await addOrderNote({ orderId: order.easyOrdersId, storeId: order.storeId, note: note.text, type: note.type });
    return { sync: 'synced', syncError: '' };
  } catch (err) {
    const msg = err instanceof EasyOrdersError ? err.message : 'تعذر الإرسال إلى EasyOrders';
    return { sync: 'failed', syncError: String(msg).slice(0, 300) };
  }
}

/**
 * Add a note to an order. It is saved here first, then sent to EasyOrders
 * (public notes show on the customer's tracking page). A failed send keeps
 * the note and can be retried.
 */
export async function addNote(admin, orderId, { text, type }) {
  const order = await Order.findById(orderId).lean();
  if (!order) throw notFound('الطلب غير موجود');
  const note = { text, type, by: admin._id, byName: admin.name || '', at: new Date() };
  const result = await pushNote(order, note);
  const updated = await Order.findOneAndUpdate(
    { _id: orderId },
    { $push: { notes: { ...note, ...result } } },
    { returnDocument: 'after' },
  ).lean();
  await recordEvent({ order: order._id, type: 'order_note_added', actor: userActor(admin), next: { noteType: type, sync: result.sync } });
  return { order: updated, sync: result.sync, syncError: result.syncError };
}

export async function retryNote(admin, orderId, noteId) {
  const order = await Order.findById(orderId).lean();
  const note = order?.notes?.find((n) => String(n._id) === String(noteId));
  if (!note) throw notFound('الملاحظة غير موجودة');
  if (note.sync === 'synced') return { order, sync: 'synced', syncError: '' };
  const result = await pushNote(order, note);
  const updated = await Order.findOneAndUpdate(
    { _id: orderId, 'notes._id': noteId },
    { $set: { 'notes.$.sync': result.sync, 'notes.$.syncError': result.syncError } },
    { returnDocument: 'after' },
  ).lean();
  return { order: updated, sync: result.sync, syncError: result.syncError };
}

// ---------------------------------------------------------------- test flag + bulk

/**
 * Mark (or unmark) orders as test orders. The orders stay in the database
 * but every list, number, cash/profit figure and label queue ignores them.
 * Reversible at any time from the "test orders" filter.
 */
export async function setTestFlag(admin, orderId, isTest) {
  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    { _id: orderId },
    isTest
      ? { $set: { isTest: true, testMarkedAt: now, testMarkedBy: admin._id } }
      : { $set: { isTest: false, testMarkedAt: null, testMarkedBy: null } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) throw notFound('الطلب غير موجود');
  // Features 2-3, 2-4, 3 and 4: same rule for its exchanges, the customer's requests, the ratings and the complaints.
  await Promise.all([Exchange, ExchangeRequest, OrderRating, CustomerScore, Complaint].map((Model) => Model.updateMany({ order: updated._id }, { $set: { isTest } })));
  await recordEvent({
    order: updated._id,
    type: isTest ? 'order_marked_test' : 'order_unmarked_test',
    actor: userActor(admin),
    next: { isTest },
  });
  return updated;
}

/**
 * Apply one action to many orders. Each order goes through the same service
 * function (and the same checks) as the single-order action; failures are
 * reported per order and never stop the rest.
 */
export async function bulkAction(admin, { ids, action, courierId, reason, syncToEasyOrders, tagId, ownerId }) {
  const unique = [...new Set(ids.map(String))];
  const done = [];
  const failed = [];
  let pending = 0; // reopens still waiting for EasyOrders (they finish from the queue)
  for (const id of unique) {
    try {
      if (action === 'mark_test') await setTestFlag(admin, id, true);
      else if (action === 'unmark_test') await setTestFlag(admin, id, false);
      else if (action === 'assign') await assignOrder(admin, id, { courierId });
      else if (action === 'unassign') await assignOrder(admin, id, { courierId: null });
      else if (action === 'cancel') await adminChangeStatus(admin, id, { status: 'cancelled', reason, syncToEasyOrders: Boolean(syncToEasyOrders) });
      else if (action === 'reopen') {
        const r = await adminChangeStatus(admin, id, { status: 'new', reason });
        if (r.reopen === 'failed') throw new Error('رفض EasyOrders إعادة الطلب إلى «تم التأكيد»، فبقي ملغيًا');
        if (r.reopen === 'pending') pending += 1;
      }
      else if (action === 'hide') await hideOrder(admin, id);
      else if (action === 'tag') await setOrderTags(id, { add: [tagId] });
      else if (action === 'untag') await setOrderTags(id, { remove: [tagId] });
      else if (action === 'follow') await setFollowUp(admin, id, { owner: ownerId });
      done.push(id);
    } catch (err) {
      failed.push({ id, message: err?.message || 'تعذر تنفيذ العملية' });
    }
  }
  return { done: done.length, doneIds: done, pending, failed };
}

async function hideOrder(admin, orderId) {
  const res = await Order.updateOne({ _id: orderId }, { $set: { dashboardHiddenAt: new Date(), dashboardHiddenBy: admin._id } });
  if (!res.matchedCount) throw notFound('الطلب غير موجود');
  await recordEvent({ order: orderId, type: 'order_hidden_from_dashboard', actor: userActor(admin) });
}

// ---------------------------------------------------------------- dashboard clear

/**
 * Clear every currently listed order from the admin dashboard. Nothing is
 * deleted: the orders only get a `dashboardHiddenAt` flag, which EasyOrders
 * webhooks and polling never touch, so they do not come back on their own.
 * Orders imported after this call are listed normally.
 */
export async function clearOrdersFromDashboard(admin) {
  const now = new Date();
  const res = await Order.updateMany(
    { dashboardHiddenAt: null },
    { $set: { dashboardHiddenAt: now, dashboardHiddenBy: admin._id } },
  );
  await recordEvent({
    type: 'orders_cleared_from_dashboard',
    actor: userActor(admin),
    next: { count: res.modifiedCount, at: now },
  });
  return { cleared: res.modifiedCount, at: now };
}

/** Undo: show every cleared order on the dashboard again. */
export async function restoreClearedOrders(admin) {
  const res = await Order.updateMany(
    { dashboardHiddenAt: { $ne: null } },
    { $set: { dashboardHiddenAt: null, dashboardHiddenBy: null } },
  );
  await recordEvent({
    type: 'orders_restored_to_dashboard',
    actor: userActor(admin),
    next: { count: res.modifiedCount },
  });
  return { restored: res.modifiedCount };
}

export async function countClearedOrders() {
  return Order.countDocuments({ dashboardHiddenAt: { $ne: null } });
}
