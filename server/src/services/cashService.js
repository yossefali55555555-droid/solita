import { NOT_TEST } from '../models/Order.js';
import mongoose from 'mongoose';
import { AppSetting, CashRemittance, Exchange, Order, User } from '../models/index.js';
import { conflict, notFound, unprocessable } from '../utils/errors.js';
import { sumMinor } from '../utils/money.js';
import { recordEvent, userActor } from './auditService.js';
import { notify } from './notificationService.js';
import { RESOLUTION_KINDS } from '../constants/statuses.js';

/**
 * Cash-on-delivery reconciliation.
 *
 *  delivered (approved) COD order ──► included in a remittance
 *     declared   : courier declares cash handed over (or admin creates directly)
 *     received   : admin records the actual handed-over amount
 *     reconciled : admin verified amount == expected
 *     discrepancy: admin verified amount != expected
 *     cancelled  : voided before reconciliation; orders are released
 *
 * An order can belong to at most one non-cancelled remittance; this is
 * enforced with a conditional claim on order.cod.remittance.
 */

/** A difference counts until someone settles, deducts or waives it. */
const UNRESOLVED_DIFFERENCE = { $sum: { $cond: [{ $ifNull: ['$resolution.kind', false] }, 0, { $ifNull: ['$difference', 0] }] } };

const ELIGIBLE = (courierId) => ({
  ...NOT_TEST,
  assignedTo: new mongoose.Types.ObjectId(String(courierId)),
  deliveryStatus: 'delivered',
  'cod.expectedAmount': { $gt: 0 },
  'cod.remittance': null,
});

export async function listEligibleOrders(courierId) {
  return Order.find(ELIGIBLE(courierId))
    .sort({ deliveredAt: 1 })
    .select('easyOrdersId easyOrdersShortId customer.name totalAmount cod deliveredAt isDemo')
    .lean();
}

/**
 * Feature 2-3: confirmed exchanges whose cash is not in a settlement yet. The amount is what really
 * changed hands (approved by the supervisor), signed: negative = the courier paid the customer.
 */
const ELIGIBLE_EXCHANGES = (courierId) => ({
  isTest: { $ne: true },
  courier: new mongoose.Types.ObjectId(String(courierId)),
  outcome: 'done',
  settledAmount: { $ne: 0 },
  remittance: null,
});

export async function listEligibleExchanges(courierId) {
  return Exchange.find(ELIGIBLE_EXCHANGES(courierId))
    .sort({ completedAt: 1 })
    .select('order kind settledAmount completedAt')
    .populate('order', 'easyOrdersId easyOrdersShortId customer.name')
    .lean();
}

async function loadCourier(courierId) {
  const courier = await User.findOne({ _id: courierId, role: 'courier' }).lean();
  if (!courier) throw notFound('المندوب غير موجود');
  return courier;
}

async function createRemittance({ courierId, orderIds = [], exchangeIds = [], actor, declaredAmount = null, handedOverAmount = null, notes, confirmDifference = false }) {
  await loadCourier(courierId);
  const ids = [...new Set(orderIds.map(String))];
  const orders = await Order.find({ ...ELIGIBLE(courierId), _id: { $in: ids } }).lean();
  if (orders.length !== ids.length) {
    throw unprocessable('بعض الطلبات المختارة غير مؤهلة أو مضافة لتسوية أخرى بالفعل', 'ORDERS_NOT_ELIGIBLE');
  }
  const xIds = [...new Set(exchangeIds.map(String))];
  if (!ids.length && !xIds.length) throw unprocessable('اختر طلباً واحداً على الأقل', 'NOTHING_SELECTED');
  const exchanges = xIds.length ? await Exchange.find({ ...ELIGIBLE_EXCHANGES(courierId), _id: { $in: xIds } }).lean() : [];
  if (exchanges.length !== xIds.length) {
    throw unprocessable('بعض الاستبدالات المختارة غير مؤهلة أو مضافة لتسوية أخرى بالفعل', 'EXCHANGES_NOT_ELIGIBLE');
  }
  const expectedAmount = sumMinor(orders.map((o) => o.cod.expectedAmount)) + sumMinor(exchanges.map((x) => x.settledAmount));
  if (expectedAmount < 0) {
    throw unprocessable('المجموع بالسالب لأن المندوب دفع للعملاء أكتر من اللي معاه. ضيف طلبات تانية للتسوية، أو سيبها في رصيده.', 'TOTAL_NEGATIVE', { expectedAmount });
  }
  // A courier who types a different amount than expected must say it is on purpose (a slip of a zero is the usual cause).
  if (declaredAmount !== null && declaredAmount !== expectedAmount && !confirmDifference) {
    throw unprocessable(
      'المبلغ الذي كتبته يختلف عن المتوقع. راجع المبلغ، وإن كان صحيحًا فأكّد الإرسال.',
      'DECLARED_AMOUNT_DIFFERS',
      { expectedAmount, declaredAmount },
    );
  }
  const now = new Date();
  const received = handedOverAmount !== null;

  const remittance = await CashRemittance.create({
    courier: courierId,
    orders: ids,
    expectedAmount,
    exchanges: xIds,
    exchangeAmounts: xIds.map((id) => exchanges.find((x) => String(x._id) === id)?.settledAmount ?? 0),
    orderAmounts: ids.map((id) => orders.find((o) => String(o._id) === id)?.cod?.expectedAmount ?? 0),
    declaredAmount,
    handedOverAmount,
    difference: received ? handedOverAmount - expectedAmount : null,
    status: received ? 'received' : 'declared',
    createdBy: actor._id,
    receivedBy: received ? actor._id : null,
    receivedAt: received ? now : null,
    notes,
  });

  // Claim the orders atomically; roll back if any was claimed concurrently.
  const claim = await Order.updateMany(
    { ...ELIGIBLE(courierId), _id: { $in: ids } },
    { $set: { 'cod.remittance': remittance._id } },
  );
  const claimX = xIds.length ? await Exchange.updateMany({ ...ELIGIBLE_EXCHANGES(courierId), _id: { $in: xIds } }, { $set: { remittance: remittance._id } }) : { modifiedCount: 0 };
  if (claim.modifiedCount !== ids.length || claimX.modifiedCount !== xIds.length) {
    await Order.updateMany({ 'cod.remittance': remittance._id }, { $set: { 'cod.remittance': null } });
    await Exchange.updateMany({ remittance: remittance._id }, { $set: { remittance: null } });
    await CashRemittance.deleteOne({ _id: remittance._id });
    throw conflict('تمت إضافة بعض الطلبات لتسوية أخرى في نفس الوقت. حدّث الصفحة وحاول مرة أخرى.', 'DUPLICATE_REMITTANCE');
  }

  await recordEvent({
    remittance: remittance._id,
    subjectUser: courierId,
    type: 'remittance_created',
    actor: userActor(actor),
    next: { status: remittance.status, expectedAmount, declaredAmount, handedOverAmount, orders: ids.length, exchanges: xIds.length },
    reason: notes,
  });
  await Promise.all(
    ids.map((id) =>
      recordEvent({ order: id, type: 'remittance_linked', actor: userActor(actor), metadata: { remittance: remittance._id } }),
    ),
  );
  return remittance.toObject();
}

export function courierDeclareRemittance(courier, { orderIds, exchangeIds, declaredAmount, notes, confirmDifference }) {
  return createRemittance({ courierId: courier._id, orderIds, exchangeIds, actor: courier, declaredAmount, notes, confirmDifference });
}

export function adminCreateRemittance(admin, { courierId, orderIds, exchangeIds, handedOverAmount, notes }) {
  return createRemittance({ courierId, orderIds, exchangeIds, actor: admin, handedOverAmount, notes });
}

async function transition(remittanceId, fromStates, set, { admin, type, reason }) {
  const before = await CashRemittance.findById(remittanceId).lean();
  if (!before) throw notFound('سجل التسوية غير موجود');
  if (!fromStates.includes(before.status)) {
    throw unprocessable('لا يمكن تنفيذ هذا الإجراء على التسوية في حالتها الحالية', 'INVALID_TRANSITION');
  }
  const computed = typeof set === 'function' ? set(before) : set;
  const after = await CashRemittance.findOneAndUpdate(
    { _id: remittanceId, status: before.status, updatedAt: before.updatedAt },
    { $set: computed },
    { returnDocument: 'after' },
  ).lean();
  if (!after) throw conflict();
  await recordEvent({
    remittance: after._id,
    subjectUser: after.courier,
    type,
    actor: userActor(admin),
    previous: {
      status: before.status,
      handedOverAmount: before.handedOverAmount,
      verifiedAmount: before.verifiedAmount,
      difference: before.difference,
    },
    next: {
      status: after.status,
      handedOverAmount: after.handedOverAmount,
      verifiedAmount: after.verifiedAmount,
      difference: after.difference,
    },
    reason,
  });
  return after;
}

export async function receiveRemittance(admin, id, { handedOverAmount, notes }) {
  const after = await transition(
    id,
    ['declared'],
    (r) => ({
      status: 'received',
      handedOverAmount,
      difference: handedOverAmount - r.expectedAmount,
      receivedBy: admin._id,
      receivedAt: new Date(),
      ...(notes ? { notes } : {}),
    }),
    { admin, type: 'remittance_received', reason: notes },
  );
  await notify(after.courier, 'remittance_received', 'استلمت الإدارة تسوية النقدية التي أعلنتها وهي الآن قيد المراجعة');
  return after;
}

/** Verification (also used to correct a previous discrepancy; audited). */
export async function verifyRemittance(admin, id, { verifiedAmount, notes }) {
  const after = await transition(
    id,
    ['received', 'discrepancy'],
    (r) => ({
      status: verifiedAmount === r.expectedAmount ? 'reconciled' : 'discrepancy',
      verifiedAmount,
      difference: verifiedAmount - r.expectedAmount,
      verifiedBy: admin._id,
      reconciledAt: new Date(),
      'resolution.kind': null,
      'resolution.note': null,
      'resolution.by': null,
      'resolution.at': null,
      ...(notes ? { notes } : {}),
    }),
    { admin, type: 'remittance_verified', reason: notes },
  );
  await notify(
    after.courier,
    'remittance_verified',
    after.status === 'reconciled' ? 'تمت مراجعة تسوية النقدية وتطابق المبلغ' : 'تمت مراجعة تسوية النقدية وظهر فرق في المبلغ، تواصل مع الإدارة',
  );
  return after;
}

/**
 * Take a reviewed settlement (reconciled or with a difference) back to «received» so the administrator can
 * review it again. Nothing is deleted: the earlier review stays in the event log. A reason is required.
 */
export async function reopenRemittance(admin, id, { reason }) {
  const after = await transition(
    id,
    ['reconciled', 'discrepancy'],
    (r) => ({
      status: 'received',
      verifiedAmount: null,
      verifiedBy: null,
      reconciledAt: null,
      'resolution.kind': null,
      'resolution.note': null,
      'resolution.by': null,
      'resolution.at': null,
      difference: (r.handedOverAmount ?? 0) - r.expectedAmount,
    }),
    { admin, type: 'remittance_reopened', reason },
  );
  await notify(after.courier, 'remittance_reopened', 'أعادت الإدارة فتح مراجعة إحدى تسويات النقدية، وستصلك النتيجة بعد المراجعة');
  return after;
}

const RESOLUTION_MESSAGES = {
  settled: 'سُدّد الفرق الذي ظهر في تسوية النقدية',
  deducted: 'سيُخصم الفرق الذي ظهر في تسوية النقدية من تسوية قادمة',
  waived: 'تم التسامح في الفرق الذي ظهر في تسوية النقدية',
};

/**
 * Close the difference found in the final review: paid later (settled), taken off a coming settlement
 * (deducted) or forgiven (waived). The status stays «discrepancy» so the review can still be redone;
 * a resolved difference leaves the unresolved totals. A note is required.
 */
export async function resolveDifference(admin, id, { kind, note }) {
  if (!RESOLUTION_KINDS.includes(kind)) throw unprocessable('اختر طريقة حسم الفرق', 'INVALID_RESOLUTION');
  const after = await transition(
    id,
    ['discrepancy'],
    (r) => {
      if (!r.difference) throw unprocessable('لا يوجد فرق في هذه التسوية', 'NO_DIFFERENCE');
      if (r.resolution?.kind) throw unprocessable('تم حسم هذا الفرق من قبل. أعد فتح المراجعة لتغييره', 'ALREADY_RESOLVED');
      return { 'resolution.kind': kind, 'resolution.note': note, 'resolution.by': admin._id, 'resolution.at': new Date() };
    },
    { admin, type: 'remittance_resolved', reason: `${kind}: ${note}` },
  );
  await notify(after.courier, 'remittance_resolved', RESOLUTION_MESSAGES[kind]);
  return after;
}

export async function cancelRemittance(admin, id, { reason }) {
  const after = await transition(
    id,
    ['declared', 'received'],
    { status: 'cancelled', cancelledBy: admin._id, cancelledAt: new Date() },
    { admin, type: 'remittance_cancelled', reason },
  );
  await Order.updateMany({ 'cod.remittance': after._id }, { $set: { 'cod.remittance': null } });
  await Exchange.updateMany({ remittance: after._id }, { $set: { remittance: null } });
  await notify(after.courier, 'remittance_cancelled', 'أُلغيت تسوية النقدية وعادت طلباتها إلى القائمة، يمكنك إعلان تسوية جديدة');
  await Promise.all(
    after.orders.map((orderId) =>
      recordEvent({ order: orderId, type: 'remittance_released', actor: userActor(admin), reason, metadata: { remittance: after._id } }),
    ),
  );
  return after;
}

export async function listRemittances({ status, courier, beforeReset }, { skip, limit }) {
  const query = {};
  if (status) query.status = status;
  if (courier) query.courier = courier;
  if (beforeReset !== 'true') {
    const resetAt = await getCashResetAt();
    if (resetAt) query.$or = afterResetOrLive(resetAt);
  }
  const [items, total] = await Promise.all([
    CashRemittance.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('courier', 'name phone')
      .populate('createdBy receivedBy verifiedBy', 'name role')
      .lean(),
    CashRemittance.countDocuments(query),
  ]);
  return { items, total };
}

export async function getRemittance(id, { courierId } = {}) {
  const query = { _id: id };
  if (courierId) query.courier = courierId;
  const remittance = await CashRemittance.findOne(query)
    .populate('courier', 'name phone')
    .populate('createdBy receivedBy verifiedBy cancelledBy', 'name role')
    .populate('orders', 'easyOrdersId easyOrdersShortId customer.name totalAmount cod.expectedAmount cod.declaredAmount deliveredAt deliveryStatus')
    .populate({ path: 'exchanges', select: 'order kind settledAmount', populate: { path: 'order', select: 'easyOrdersId easyOrdersShortId' } })
    .lean();
  if (!remittance) throw notFound('سجل التسوية غير موجود');
  // The administrator is warned about orders that changed after the settlement was made. The courier does not see this.
  return courierId ? remittance : { ...remittance, warnings: changedOrderWarnings(remittance) };
}

/**
 * Orders inside a settlement whose amount changed, or that are no longer «delivered» (returned, failed...),
 * since the settlement froze its expected amount. Older settlements have no per-order amounts, so for them
 * only the total can be compared.
 */
export function changedOrderWarnings(remittance) {
  const amounts = remittance.orderAmounts || [];
  const changed = [];
  remittance.orders.forEach((o, i) => {
    if (!o || o.deliveryStatus === undefined) return;
    const was = amounts.length === remittance.orders.length ? amounts[i] : null;
    const now = o.cod?.expectedAmount ?? 0;
    const notDelivered = o.deliveryStatus !== 'delivered';
    if (notDelivered || (was !== null && was !== now)) {
      changed.push({ order: o._id, label: o.easyOrdersShortId || o.easyOrdersId, was, now, deliveryStatus: o.deliveryStatus });
    }
  });
  // An exchange's settled amount never changes after the approval, so the stored amounts stand.
  const totalNow = remittance.orders.reduce((sum, o) => sum + (o?.cod?.expectedAmount ?? 0), 0) + sumMinor(remittance.exchangeAmounts || []);
  const totalDiffers = totalNow !== remittance.expectedAmount;
  return { changed, totalNow, totalDiffers, any: changed.length > 0 || totalDiffers };
}

/** Per-courier cash position. */
export async function courierCashSummary(courierId) {
  const cid = new mongoose.Types.ObjectId(String(courierId));
  const [unremitted, inProgress, remittanceTotals, exchanged] = await Promise.all([
    Order.aggregate([
      { $match: ELIGIBLE(cid) },
      { $group: { _id: null, expected: { $sum: '$cod.expectedAmount' }, declared: { $sum: { $ifNull: ['$cod.declaredAmount', 0] } }, count: { $sum: 1 } } },
    ]),
    Order.aggregate([
      { $match: { ...NOT_TEST, assignedTo: cid, 'cod.expectedAmount': { $gt: 0 }, deliveryStatus: { $in: ['out_for_delivery', 'pending_delivery_review'] } } },
      { $group: { _id: null, expected: { $sum: '$cod.expectedAmount' }, count: { $sum: 1 } } },
    ]),
    CashRemittance.aggregate([
      { $match: { courier: cid, status: { $ne: 'cancelled' } } },
      {
        $group: {
          _id: '$status',
          expected: { $sum: '$expectedAmount' },
          handedOver: { $sum: { $ifNull: ['$handedOverAmount', 0] } },
          verified: { $sum: { $ifNull: ['$verifiedAmount', 0] } },
          difference: { $sum: { $ifNull: ['$difference', 0] } },
          unresolvedDifference: UNRESOLVED_DIFFERENCE,
          count: { $sum: 1 },
        },
      },
    ]),
    Exchange.aggregate([{ $match: ELIGIBLE_EXCHANGES(cid) }, { $group: { _id: null, net: { $sum: '$settledAmount' }, count: { $sum: 1 } } }]),
  ]);
  const exchangeNet = exchanged[0]?.net || 0;
  const byStatus = Object.fromEntries(remittanceTotals.map((r) => [r._id, r]));
  const pick = (s, f) => byStatus[s]?.[f] || 0;
  const awaitingVerification = pick('declared', 'expected') + pick('received', 'expected');
  return {
    unremittedExpected: (unremitted[0]?.expected || 0) + exchangeNet,
    unremittedDeclared: (unremitted[0]?.declared || 0) + exchangeNet,
    unremittedCount: (unremitted[0]?.count || 0) + (exchanged[0]?.count || 0),
    inTransitExpected: inProgress[0]?.expected || 0,
    inTransitCount: inProgress[0]?.count || 0,
    awaitingVerification,
    handedOver: pick('received', 'handedOver') + pick('reconciled', 'handedOver') + pick('discrepancy', 'handedOver'),
    verified: pick('reconciled', 'verified') + pick('discrepancy', 'verified'),
    discrepancy: pick('discrepancy', 'unresolvedDifference'), // differences nobody has settled yet
    outstanding: (unremitted[0]?.expected || 0) + exchangeNet + awaitingVerification,
  };
}

// ---------------------------------------------------------------- cash reset

const CASH_KEY = 'cash';

/**
 * After a cash reset the lists hide what happened before it, except settlements that are still waiting on
 * someone (declared or received): their orders are locked in them and the money is not settled yet.
 */
export const afterResetOrLive = (resetAt) => [{ createdAt: { $gt: resetAt } }, { status: { $in: ['declared', 'received'] } }];

export async function getCashResetAt() {
  const setting = await AppSetting.findOne({ key: CASH_KEY }).lean();
  return setting?.resetAt || null;
}

/**
 * Zero the admin cash page. Nothing is deleted: a reset marker is stored and
 * the cash totals only count deliveries and remittances after it. Couriers'
 * own cash and the remittance workflow are not changed.
 */
export async function resetCash(admin) {
  const previousResetAt = await getCashResetAt();
  const before = await cashOverview();
  const now = new Date();
  await AppSetting.findOneAndUpdate(
    { key: CASH_KEY },
    { $set: { resetAt: now, resetBy: admin._id } },
    { upsert: true, setDefaultsOnInsert: true },
  );
  await recordEvent({
    type: 'cash_reset',
    actor: userActor(admin),
    previous: {
      resetAt: previousResetAt,
      expectedDelivered: before.expectedDelivered,
      handedOver: before.handedOver,
      verified: before.verified,
      outstanding: before.outstanding,
    },
    next: { resetAt: now },
  });
  return { resetAt: now };
}

/** Undo the last reset: the cash page counts everything again. */
export async function undoCashReset(admin) {
  const previousResetAt = await getCashResetAt();
  await AppSetting.updateOne({ key: CASH_KEY }, { $set: { resetAt: null, resetBy: null } });
  await recordEvent({
    type: 'cash_reset_undone',
    actor: userActor(admin),
    previous: { resetAt: previousResetAt },
    next: { resetAt: null },
  });
  return { resetAt: null };
}

/**
 * Totals for all couriers (admin overview / cash page). After a cash reset
 * only deliveries and remittances later than the reset are counted.
 */
export async function cashOverview() {
  const resetAt = await getCashResetAt();
  const deliveredAfter = resetAt ? { deliveredAt: { $gt: resetAt } } : {};
  const createdAfter = resetAt ? { $or: afterResetOrLive(resetAt) } : {};
  const completedAfter = resetAt ? { completedAt: { $gt: resetAt } } : {};
  const [expected, unremitted, remittances, perCourier, exchanged] = await Promise.all([
    Order.aggregate([
      { $match: { ...NOT_TEST, deliveryStatus: 'delivered', 'cod.expectedAmount': { $gt: 0 }, ...deliveredAfter } },
      { $group: { _id: null, total: { $sum: '$cod.expectedAmount' } } },
    ]),
    Order.aggregate([
      { $match: { ...NOT_TEST, deliveryStatus: 'delivered', 'cod.expectedAmount': { $gt: 0 }, 'cod.remittance': null, ...deliveredAfter } },
      { $group: { _id: null, total: { $sum: '$cod.expectedAmount' } } },
    ]),
    CashRemittance.aggregate([
      { $match: { status: { $ne: 'cancelled' }, ...createdAfter } },
      {
        $group: {
          _id: '$status',
          expected: { $sum: '$expectedAmount' },
          declared: { $sum: { $ifNull: ['$declaredAmount', 0] } },
          handedOver: { $sum: { $ifNull: ['$handedOverAmount', 0] } },
          verified: { $sum: { $ifNull: ['$verifiedAmount', 0] } },
          difference: { $sum: { $ifNull: ['$difference', 0] } },
          unresolvedDifference: UNRESOLVED_DIFFERENCE,
        },
      },
    ]),
    Order.aggregate([
      { $match: { ...NOT_TEST, deliveryStatus: 'delivered', 'cod.expectedAmount': { $gt: 0 }, 'cod.remittance': null, assignedTo: { $ne: null }, ...deliveredAfter } },
      { $group: { _id: '$assignedTo', expected: { $sum: '$cod.expectedAmount' }, count: { $sum: 1 } } },
      { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'courier' } },
      { $unwind: '$courier' },
      { $project: { expected: 1, count: 1, 'courier._id': 1, 'courier.name': 1, 'courier.phone': 1 } },
      { $sort: { expected: -1 } },
    ]),
    // Feature 2-3: exchange cash, per courier, all of it and the part not settled yet.
    Exchange.aggregate([
      { $match: { isTest: { $ne: true }, outcome: 'done', settledAmount: { $ne: 0 }, ...completedAfter } },
      {
        $group: {
          _id: '$courier',
          total: { $sum: '$settledAmount' },
          open: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$remittance', null] }, null] }, '$settledAmount', 0] } },
          count: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$remittance', null] }, null] }, 1, 0] } },
        },
      },
      { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'courier' } },
      { $unwind: '$courier' },
      { $project: { total: 1, open: 1, count: 1, 'courier._id': 1, 'courier.name': 1, 'courier.phone': 1 } },
    ]),
  ]);
  const exchangeTotal = sumMinor(exchanged.map((x) => x.total));
  const unremittedTotal = (unremitted[0]?.total || 0) + sumMinor(exchanged.map((x) => x.open));
  for (const x of exchanged.filter((row) => row.count)) {
    const row = perCourier.find((c) => String(c._id) === String(x._id));
    if (row) {
      row.expected += x.open;
      row.count += x.count;
    } else perCourier.push({ _id: x._id, courier: x.courier, expected: x.open, count: x.count });
  }
  perCourier.sort((a, b) => b.expected - a.expected);
  const byStatus = Object.fromEntries(remittances.map((r) => [r._id, r]));
  const sumOf = (field, statuses) => statuses.reduce((acc, s) => acc + (byStatus[s]?.[field] || 0), 0);
  const awaitingVerification = sumOf('expected', ['declared', 'received']);
  return {
    expectedDelivered: (expected[0]?.total || 0) + exchangeTotal,
    unremitted: unremittedTotal,
    declared: sumOf('declared', ['declared', 'received', 'reconciled', 'discrepancy']),
    handedOver: sumOf('handedOver', ['received', 'reconciled', 'discrepancy']),
    verified: sumOf('verified', ['reconciled', 'discrepancy']),
    discrepancy: sumOf('unresolvedDifference', ['discrepancy']), // differences nobody has settled yet
    resolvedDiscrepancy: sumOf('difference', ['discrepancy']) - sumOf('unresolvedDifference', ['discrepancy']),
    awaitingVerification,
    outstanding: unremittedTotal + awaitingVerification,
    perCourier,
    resetAt,
  };
}
