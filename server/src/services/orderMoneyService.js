import { BlacklistEntry, Order } from '../models/index.js';
import { conflict, isDuplicateKeyError, notFound, unprocessable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { recordEvent, userActor, SYSTEM_ACTOR } from './auditService.js';
import { adminAlertEmail } from './alertService.js';
import { sendMail } from './mailService.js';
import { extraShippingFee, getCourierFees } from './courierLedgerService.js';
import { closeMatter } from './notificationService.js';
import { flagReprintIfChanged } from './labelService.js';
import { refreshCodExpectation } from './sourceOrderService.js';
import { getConfig } from '../config/env.js';

/**
 * Feature 2: money around an order that is not the EasyOrders total.
 *  - no-show fee (owner approved, from the returns page),
 *  - refunds owed to a customer who paid online,
 *  - the blacklist (unjustified refusal at the door).
 * Customer names and phones never appear in a log line or an email here.
 */

const num = (o) => String(o.easyOrdersShortId ?? o.easyOrdersId ?? '');
const egp = (minor) => `${(Number(minor || 0) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })} ج.م`;

// ---------------------------------------------------------------- no-show fee

/**
 * «تطبيق رسوم الغياب»: the customer confirmed the appointment and was not
 * there, so the next attempt costs the order's shipping once more (or the
 * free-shipping fee). Only for the latest failed attempt with that reason,
 * once per attempt, and while the cash is not in a settlement.
 */
export async function applyNoShowFee(admin, orderId) {
  const order = await Order.findById(orderId).lean();
  if (!order) throw notFound('الطلب غير موجود');
  const attempt = order.deliveryAttempts?.at(-1);
  if (order.deliveryStatus !== 'failed' || attempt?.reason !== 'no_show_after_confirmation') {
    throw unprocessable('رسوم الغياب تكون لطلب آخر محاولة فيه «العميل غير متواجد رغم تأكيد الموعد»', 'NO_SHOW_NOT_APPLICABLE');
  }
  if (order.cod?.remittance) throw unprocessable('نقدية هذا الطلب داخل تسوية بالفعل', 'IN_REMITTANCE');
  const fee = extraShippingFee(order, await getCourierFees());
  const key = `no_show:${attempt._id}`;
  const adjustment = { kind: 'no_show_fee', amount: fee, reason: 'رسوم شحن إضافية: غياب العميل بعد تأكيد الموعد', by: admin._id, at: new Date(), key };
  const res = await Order.updateOne(
    { _id: orderId, deliveryStatus: 'failed', 'cod.remittance': null, 'amountAdjustments.key': { $ne: key } },
    { $push: { amountAdjustments: adjustment } },
  );
  if (!res.modifiedCount) throw conflict('طُبّقت رسوم الغياب على هذه المحاولة بالفعل', 'ALREADY_APPLIED');
  const before = order.cod?.expectedAmount || 0;
  await refreshCodExpectation(await Order.findById(orderId).lean());
  await flagReprintIfChanged(orderId);
  const updated = await Order.findById(orderId).lean();
  await recordEvent({
    order: order._id,
    type: 'no_show_fee_applied',
    actor: userActor(admin),
    previous: { expectedAmount: before },
    next: { expectedAmount: updated.cod?.expectedAmount || 0 },
    metadata: { fee, attempt: attempt._id },
  });
  return { order: updated, fee };
}

// ---------------------------------------------------------------- refunds owed

/** Nothing owed yet, or only the difference of an edit (then the whole of what he paid is owed). */
const NOT_FLAGGED = { $or: [{ 'refundDue.at': null }, { 'refundDue.reason': 'edited_paid' }] };

/**
 * Background job: a paid online order that is now cancelled must get its
 * money back. Flag it once (conditional update) and email the owner.
 */
export async function flagPaidCancellations({ limit = 20 } = {}) {
  // Only orders cancelled since feature 2 went live (the first db:init after the deploy):
  // older cancellations were handled by hand and must not send a burst of emails.
  const { ledgerStartAt } = await getCourierFees();
  const due = await Order.find({
    deliveryStatus: 'cancelled',
    $or: [{ 'cancellation.at': { $gte: ledgerStartAt } }, { 'cancellation.at': null, updatedAt: { $gte: ledgerStartAt } }],
    paymentStatus: 'paid',
    isTest: { $ne: true },
    replacedBy: null, // phase 4: the money moved to the order that took its place
    $and: [NOT_FLAGGED],
  })
    .limit(limit)
    .select('easyOrdersShortId easyOrdersId totalAmount prepaidAmount')
    .lean();
  let flagged = 0;
  for (const o of due) {
    const amount = o.prepaidAmount ?? o.totalAmount ?? 0;
    const res = await Order.updateOne(
      { _id: o._id, ...NOT_FLAGGED },
      { $set: { refundDue: { amount, reason: 'cancelled_paid', at: new Date() } } },
    );
    if (!res.modifiedCount) continue;
    flagged += 1;
    await recordEvent({ order: o._id, type: 'refund_due', actor: SYSTEM_ACTOR, next: { amount, reason: 'cancelled_paid' } });
    await alertRefund(o, amount, 'طلب مدفوع أونلاين وأُلغي: لا يُشحن شيء، ويُرَدّ المبلغ للعميل.');
  }
  return { flagged };
}

/** Partial delivery of a prepaid order (feature 2-2): what came back is owed to the customer. */
export async function flagPartialRefund(order, amount) {
  if (order.isTest || amount <= 0) return false;
  // The difference of an earlier edit, if nobody returned it yet, is owed on top.
  const { refundDue } = (await Order.findById(order._id).select('refundDue').lean()) || {};
  if (refundDue?.reason === 'edited_paid' && !refundDue.resolvedAt) amount += refundDue.amount;
  const res = await Order.updateOne(
    { _id: order._id, ...NOT_FLAGGED },
    { $set: { refundDue: { amount, reason: 'partial_return', at: new Date() } } },
  );
  if (!res.modifiedCount) return false;
  await recordEvent({ order: order._id, type: 'refund_due', actor: SYSTEM_ACTOR, next: { amount, reason: 'partial_return' } });
  await alertRefund(order, amount, 'طلب مدفوع أونلاين وأعاد العميل جزءًا منه عند التسليم.');
  return true;
}

/** Email the owner that a customer must get money back. Returns true when it was sent; never throws. */
export async function sendRefundAlert(order, amount, why) {
  try {
    const to = await adminAlertEmail();
    if (!to) return false;
    const origin = getConfig().clientOrigins[0];
    const link = origin ? `\n\nصفحة الطلب: ${origin}/admin/orders/${order._id}` : '';
    const result = await sendMail({
      to,
      subject: `مطلوب رد ${egp(amount)} لعميل (طلب ${num(order)})`,
      text: `${why}\n\nالطلب: ${num(order)}\nالمبلغ المطلوب رده: ${egp(amount)}\n\nبعد الرد اضغط «تم الرد» في صفحة الطلب.${link}`,
    });
    return result?.ok !== false;
  } catch (err) {
    logger.warn('Refund alert email failed', { order: String(order._id), error: err.message });
    return false;
  }
}

async function alertRefund(order, amount, why) {
  if (await sendRefundAlert(order, amount, why)) await Order.updateOne({ _id: order._id }, { $set: { 'refundDue.alertedAt': new Date() } });
}

/** «تم الرد»: the owner sent the money back. */
export async function resolveRefund(admin, orderId, { note }) {
  const order = await Order.findById(orderId).select('refundDue easyOrdersShortId easyOrdersId').lean();
  if (!order) throw notFound('الطلب غير موجود');
  if (!order.refundDue?.at) throw unprocessable('لا يوجد مبلغ مطلوب رده لهذا الطلب', 'NO_REFUND_DUE');
  const res = await Order.updateOne(
    { _id: orderId, 'refundDue.at': { $ne: null }, 'refundDue.resolvedAt': null },
    { $set: { 'refundDue.resolvedAt': new Date(), 'refundDue.resolvedBy': admin._id, 'refundDue.note': note }, ...(order.refundDue.reason === 'edited_paid' ? { $inc: { prepaidAmount: -order.refundDue.amount } } : {}) },
  );
  if (!res.modifiedCount) throw conflict('سُجّل الرد على هذا الطلب بالفعل', 'ALREADY_RESOLVED');
  await closeMatter({ key: `refund_due:${order._id}` });
  await recordEvent({ order: order._id, type: 'refund_done', actor: userActor(admin), reason: note, metadata: { amount: order.refundDue.amount } });
  return { order: await Order.findById(orderId).lean() };
}

export const REFUNDS_OPEN = { 'refundDue.at': { $ne: null }, 'refundDue.resolvedAt': null, isTest: { $ne: true } };

// ---------------------------------------------------------------- blacklist

/** A courier reported «رفض الاستلام دون سبب». Never for a test order; one active row per phone. */
export async function blacklistFromRefusal(order, courier) {
  const phone = order.customer?.phoneNormalized;
  if (order.isTest || !phone) return false;
  try {
    await BlacklistEntry.create({ phoneNormalized: phone, reason: 'رفض الاستلام دون سبب', order: order._id, addedBy: courier._id, addedAt: new Date() });
    await recordEvent({ order: order._id, type: 'customer_blacklisted', actor: userActor(courier), reason: 'رفض الاستلام دون سبب' });
    return true;
  } catch (err) {
    if (!isDuplicateKeyError(err)) logger.warn('Could not add to the blacklist', { order: String(order._id), error: err.message });
    return false;
  }
}

/** Set of blacklisted phones among `phones`. */
export async function blacklistedPhones(phones) {
  const list = [...new Set(phones.filter(Boolean))];
  if (!list.length) return new Set();
  const rows = await BlacklistEntry.find({ active: true, phoneNormalized: { $in: list } }).select('phoneNormalized').lean();
  return new Set(rows.map((r) => r.phoneNormalized));
}

/** The active entry for an order's phone (order page), without the phone itself. */
export async function blacklistEntryForOrder(order) {
  const phone = order.customer?.phoneNormalized;
  if (!phone) return null;
  const row = await BlacklistEntry.findOne({ active: true, phoneNormalized: phone })
    .select('reason order addedAt addedBy')
    .populate('order', 'easyOrdersShortId easyOrdersId')
    .populate('addedBy', 'name')
    .lean();
  if (!row) return null;
  return { _id: row._id, reason: row.reason, addedAt: row.addedAt, addedBy: row.addedBy?.name || '', order: row.order ? num(row.order) : '' };
}

export async function removeFromBlacklist(admin, entryId, { reason }) {
  const res = await BlacklistEntry.updateOne(
    { _id: entryId, active: true },
    { $set: { active: false, removedAt: new Date(), removedBy: admin._id, removeReason: reason } },
  );
  if (!res.matchedCount) throw notFound('الرقم غير موجود في القائمة السودا');
  return { ok: true };
}
