import { PARTIAL_FEE_REASONS } from '../constants/statuses.js';
import { CouponAssignment, Order } from '../models/index.js';
import { badRequest, conflict, notFound, unprocessable } from '../utils/errors.js';
import { recordEvent, userActor } from './auditService.js';
import { extraShippingFee, getCourierFees } from './courierLedgerService.js';
import { flagPartialRefund } from './orderMoneyService.js';
import { refreshCodExpectation } from './sourceOrderService.js';

/**
 * Feature 2-2: partial delivery. The customer keeps some parcels and hands
 * the others back at the door. Owner's rules (2026-12-16):
 *  - a returned parcel is worth its unit price minus its share of the
 *    discount for a percentage coupon (the discount only applies to what the
 *    customer kept); with a fixed-amount coupon the discount stays whole, so
 *    the full price comes off; the original shipping is never given back;
 *  - size or factory defect: no extra charge (defect needs a photo);
 *    «other»: no automatic charge, the owner decides at the review;
 *  - a prepaid order collects nothing more: the returned value is owed back
 *    (minus the shipping fee when the owner charged it);
 *  - a charged fee on a cash order is not added to the courier's amount (he has
 *    left the door): it is shown on the order as owed, collected by hand (the
 *    old system's «تُحصَّل يدويًا» rule).
 */

const isPrepaid = (order) => !order.cod?.isCod || ['paid', 'refunded'].includes(order.paymentStatus);

/** Unit price of each parcel, parcel n = index + 1 (same order as the label plan). */
export function parcelPrices(order) {
  const out = [];
  for (const item of order.items || []) {
    const qty = Math.max(0, Math.floor(Number(item.quantity) || 0));
    for (let i = 0; i < qty; i += 1) out.push(Math.max(0, Number(item.price) || 0));
  }
  return out;
}

/** none | percentage | fixed | unknown (an unknown code is flagged at the review). */
export async function couponKind(order) {
  const discount = order.discount || order.couponDiscount || 0;
  if (!discount) return 'none';
  if (!order.couponCode) return 'unknown';
  const row = await CouponAssignment.findOne({ code: String(order.couponCode).toLowerCase() }).select('eo.value_type').lean();
  const type = String(row?.eo?.value_type || '').toLowerCase();
  if (/percent/.test(type)) return 'percentage';
  if (/fix|amount|flat/.test(type)) return 'fixed';
  return 'unknown';
}

/** Value of the returned parcels, in piasters. */
export function returnedValue(order, parcels, kind) {
  const prices = parcelPrices(order);
  const returned = parcels.reduce((s, n) => s + (prices[n - 1] || 0), 0);
  if (kind === 'fixed' || kind === 'none') return returned;
  // Percentage (or unknown, treated the same and flagged): the returned parcels take their share of the discount with them.
  const all = prices.reduce((s, p) => s + p, 0);
  const discount = order.discount || order.couponDiscount || 0;
  if (!all || !discount) return returned;
  return Math.max(0, returned - Math.round((discount * returned) / all));
}

/** Check the parcels the courier picked and work out the new amount. */
export async function planPartial(order, parcels) {
  const total = order.parcels?.length || 0;
  if (total < 2) throw unprocessable('تسليم جزء متاح فقط للطلب اللي فيه أكتر من طرد', 'PARTIAL_NOT_POSSIBLE');
  const list = [...new Set((parcels || []).map(Number))].sort((a, b) => a - b);
  if (!list.length) throw badRequest('اختار الطرود اللي العميل رجّعها');
  if (list.some((n) => !order.parcels.some((p) => p.n === n))) throw badRequest('طرد غير موجود في الطلب');
  if (list.length >= total) throw unprocessable('العميل رجّع كل الطرود: سجّلها «لم يتم التسليم» مش تسليم جزء', 'ALL_PARCELS_RETURNED');
  const kind = await couponKind(order);
  const value = returnedValue(order, list, kind);
  const before = order.cod?.expectedAmount || 0;
  const expectedAfter = isPrepaid(order) ? before : Math.max(0, before - value);
  return { parcels: list, value, couponType: kind, expectedBefore: before, expectedAfter, prepaid: isPrepaid(order) };
}

/**
 * On approval of a partial report (the order is already «delivered»): record the
 * returned parcels, take their value off the amount, optionally charge shipping
 * (reason «other», owner's choice), and flag a refund on a prepaid order.
 */
export async function applyApprovedPartial(admin, review, order, { addShippingFee = false } = {}) {
  if (addShippingFee && !PARTIAL_FEE_REASONS.includes(review.partialReason)) {
    throw unprocessable('رسوم الشحن تتضاف بس لما سبب الرجوع من العميل', 'FEE_NOT_ALLOWED');
  }
  const now = new Date();
  const fee = addShippingFee ? extraShippingFee(order, await getCourierFees()) : 0;
  const adjustments = [
    { kind: 'partial_return', amount: -review.returnedValue, reason: `رجوع ${review.returnedParcels.length} طرد عند التسليم`, by: admin._id, at: now, key: `partial:${review._id}` },
  ];
  // A prepaid order: the fee comes off the refund, so it is part of the order's money. Cash on delivery: the courier
  // already left, so the fee is not added to what he collects; it is shown as owed by the customer (collected by hand).
  const prepaid = isPrepaid(order);
  if (fee && prepaid) adjustments.push({ kind: 'partial_shipping_fee', amount: fee, reason: 'رسوم شحن على العميل (تسليم جزء، سبب آخر)', by: admin._id, at: now, key: `partial_fee:${review._id}` });
  const res = await Order.updateOne(
    { _id: order._id, 'amountAdjustments.key': { $ne: `partial:${review._id}` } },
    {
      $push: { amountAdjustments: { $each: adjustments } },
      $set: {
        partialDelivery: {
          parcels: review.returnedParcels,
          reason: review.partialReason,
          note: review.partialNote,
          value: review.returnedValue,
          shippingFeeAdded: fee || undefined,
          shippingFeeByHand: fee && !prepaid ? true : undefined,
          photo: review.photo || undefined,
          review: review._id,
          at: now,
        },
        'parcels.$[p].returnedAt': now,
        'parcels.$[p].returnedBy': review.courier,
      },
    },
    { arrayFilters: [{ 'p.n': { $in: review.returnedParcels } }] },
  );
  if (!res.modifiedCount) return null; // already applied
  const fresh = await Order.findById(order._id).lean();
  await refreshCodExpectation(fresh);
  if (prepaid) await flagPartialRefund(fresh, Math.max(0, review.returnedValue - fee));
  await recordEvent({
    order: order._id,
    type: 'partial_delivery_applied',
    actor: userActor(admin),
    next: { returnedParcels: review.returnedParcels, value: review.returnedValue, shippingFee: fee },
    metadata: { review: review._id, reason: review.partialReason },
  });
  return { fee };
}

// ---------------------------------------------------------------- «منتج غلط» (wrong item sent)

/** Approved partial deliveries where we sent the wrong item and nobody checked yet (test orders left out). */
export const WRONG_ITEMS_OPEN = { 'partialDelivery.reason': 'wrong_item', 'partialDelivery.checkedAt': null, isTest: { $ne: true } };

/** For the returns page: no customer details, only what is needed to trace the mistake. */
export async function listWrongItems() {
  const rows = await Order.find(WRONG_ITEMS_OPEN)
    .sort({ 'partialDelivery.at': -1 })
    .limit(50)
    .select('easyOrdersId easyOrdersShortId parcels.n parcels.content parcels.returnedAt parcels.warehouseAt partialDelivery assignedTo')
    .populate('assignedTo', 'name')
    .lean();
  return rows.map((o) => ({
    _id: o._id,
    number: o.easyOrdersShortId ? String(o.easyOrdersShortId) : String(o.easyOrdersId),
    at: o.partialDelivery.at,
    note: o.partialDelivery.note || '',
    photo: o.partialDelivery.photo || null,
    courier: o.assignedTo?.name || '',
    parcels: (o.parcels || []).filter((p) => p.returnedAt).map((p) => ({ n: p.n, content: p.content, inWarehouse: Boolean(p.warehouseAt) })),
    total: o.parcels?.length || 0,
  }));
}

/** «اتراجعت»: the administrator looked into how the wrong item went out. */
export async function markWrongItemChecked(admin, orderId) {
  const res = await Order.updateOne(
    { _id: orderId, 'partialDelivery.reason': 'wrong_item', 'partialDelivery.checkedAt': null },
    { $set: { 'partialDelivery.checkedAt': new Date(), 'partialDelivery.checkedBy': admin._id } },
  );
  if (!res.modifiedCount) {
    const exists = await Order.exists({ _id: orderId, 'partialDelivery.reason': 'wrong_item' });
    throw exists ? conflict('اتعلّم عليه قبل كده') : notFound('مفيش منتج غلط على الطلب ده');
  }
  await recordEvent({ order: orderId, type: 'wrong_item_checked', actor: userActor(admin) });
  return { ok: true };
}
