import { Order } from '../models/index.js';
import { paymentStatusFromSource } from '../constants/statuses.js';
import { isDuplicateKeyError } from '../utils/errors.js';
import { EASYORDERS_ACTOR, recordEvent } from './auditService.js';
import { closeMatter, stopCourier } from './notificationService.js';
import { tellNewOrder } from './orderNoticeService.js';
import { flagReprintIfChanged, orderLabelNumber } from './labelService.js';
import { convertCartsForOrder } from './storefrontService.js';
import { flagCouponMisuse } from './couponService.js';
import { queueCustomerEmail } from './customerEmailService.js';
import { getConfig } from '../config/env.js';

/**
 * EasyOrders → Solita: apply source data to orders.
 *
 * Only source-controlled fields are written. Internal fields (assignment,
 * delivery status, delivery attempts, reviews, cash/remittance links) are
 * never overwritten, except for the documented cancellation rule in
 * applySourceStatusChange().
 */

const CANCELLABLE_INTERNAL = ['new', 'assigned', 'out_for_delivery', 'failed'];

/**
 * What the courier collects, in piasters. Feature 2: the EasyOrders total plus
 * the order's own amount changes (partial return, no-show fee), never below
 * zero. On a prepaid (or non cash) order only the extra fees are collected.
 */
export function codExpected(order) {
  const adjustments = order.amountAdjustments || [];
  const extras = adjustments.filter((a) => a.kind === 'no_show_fee').reduce((s, a) => s + a.amount, 0);
  if (order.paymentStatus === 'paid' && Number.isInteger(order.prepaidAmount)) return Math.max(0, Math.max(0, (order.totalAmount || 0) - order.prepaidAmount) + extras); // phase 4: edited after it was paid
  if (!order.cod?.isCod || ['paid', 'refunded'].includes(order.paymentStatus)) return Math.max(0, extras);
  const all = adjustments.reduce((s, a) => s + a.amount, 0);
  return Math.max(0, (order.totalAmount || 0) + all);
}

function buildSourceSet(n, now) {
  const set = { lastSyncedFromSourceAt: now };
  const assign = (key, value) => {
    if (value !== undefined) set[key] = value;
  };
  assign('storeId', n.storeId);
  assign('sourceRef', n.sourceRef);
  assign('easyOrdersShortId', n.shortId);
  for (const [k, v] of Object.entries(n.customer || {})) assign(`customer.${k}`, v);
  assign('items', n.items);
  assign('subtotal', n.subtotal);
  assign('shippingFee', n.shippingFee);
  assign('discount', n.discount);
  assign('totalAmount', n.totalAmount);
  assign('paymentMethod', n.paymentMethod);
  assign('couponCode', n.couponCode);
  assign('couponDiscount', n.couponDiscount);
  assign('cod.isCod', n.isCod);
  for (const [k, v] of Object.entries(n.session || {})) assign(`session.${k}`, v);
  assign('sourceCreatedAt', n.sourceCreatedAt);
  assign('sourceUpdatedAt', n.sourceUpdatedAt);
  return set;
}

/**
 * Comparable form of a stored or incoming value: dates as ISO strings, ids as
 * strings, object keys sorted, and null / undefined / [] / {} all "empty", so
 * a value Mongo stored after casting equals the same value from a payload.
 */
function comparable(value) {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Array.isArray(value)) return value.length ? value.map(comparable) : null;
  if (typeof value === 'object') {
    if (typeof value.toHexString === 'function') return value.toHexString();
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const v = comparable(value[key]);
      if (v !== null) out[key] = v;
    }
    return Object.keys(out).length ? out : null;
  }
  return value;
}

function valueAt(doc, path) {
  return path.split('.').reduce((acc, key) => (acc === null || acc === undefined ? undefined : acc[key]), doc);
}

/** Source fields whose value differs from what the order held before (bookkeeping fields excluded). */
export function changedSourceFields(previous, set) {
  return Object.keys(set).filter(
    (key) =>
      key !== 'lastSyncedFromSourceAt' &&
      JSON.stringify(comparable(valueAt(previous, key))) !== JSON.stringify(comparable(set[key])),
  );
}

/**
 * Upsert an order by easyOrdersId from normalized source data.
 * Out-of-order protection: when the payload carries updated_at, it is only
 * applied if it is not older than the stored sourceUpdatedAt.
 *
 * Returns { order, outcome: 'created' | 'updated' | 'stale' }.
 */
export async function upsertOrderFromSource(n, { via = 'webhook', isDemo = false } = {}) {
  const now = new Date();
  const filter = { easyOrdersId: n.easyOrdersId };
  if (n.sourceUpdatedAt) {
    filter.$or = [{ sourceUpdatedAt: null }, { sourceUpdatedAt: { $lte: n.sourceUpdatedAt } }];
  }
  const set = buildSourceSet(n, now);
  // Phase 4: what was edited here stays; EasyOrders has no edit, so its copy of these is the old one.
  for (const path of (await Order.findOne({ easyOrdersId: n.easyOrdersId }).select('localFields').lean())?.localFields || []) delete set[path];
  const insertOnly = { deliveryStatus: 'new', isDemo };

  let previous;
  for (let attempt = 0; ; attempt += 1) {
    try {
      previous = await Order.findOneAndUpdate(
        filter,
        { $set: set, $setOnInsert: insertOnly },
        { upsert: true, returnDocument: 'before', runValidators: true, setDefaultsOnInsert: true },
      ).lean();
      break;
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      // The filter did not match an existing order, so the upsert tried to
      // insert a duplicate: either the payload is stale, or a concurrent
      // insert won the race. Retry once to tell them apart.
      if (attempt >= 1) {
        const existing = await Order.findOne({ easyOrdersId: n.easyOrdersId });
        await recordEvent({
          order: existing?._id,
          type: 'stale_source_update_ignored',
          actor: EASYORDERS_ACTOR,
          metadata: { via, payloadUpdatedAt: n.sourceUpdatedAt, storedUpdatedAt: existing?.sourceUpdatedAt },
        });
        return { order: existing, outcome: 'stale' };
      }
    }
  }

  const order = await Order.findOne({ easyOrdersId: n.easyOrdersId });
  const created = !previous;

  if (created) {
    await recordEvent({
      order: order._id,
      type: 'order_imported',
      actor: EASYORDERS_ACTOR,
      next: { sourceStatus: n.sourceStatus, totalAmount: order.totalAmount },
      metadata: { via },
    });
    await markTestCouponOrder(order);
  } else {
    // Polling re-reads open orders every few minutes; only a real change is worth an event
    // (an event per read filled the log with thousands of identical entries).
    const changed = changedSourceFields(previous, set);
    if (changed.length) {
      await recordEvent({
        order: order._id,
        type: 'source_updated',
        actor: EASYORDERS_ACTOR,
        metadata: { via, fields: changed },
      });
    }
  }

  const previousStatus = created ? null : previous.sourceStatus;
  if (n.sourceStatus !== undefined && n.sourceStatus !== previousStatus) {
    await applySourceStatusChange(order, n.sourceStatus, { via, created });
  } else {
    await refreshCodExpectation(order);
  }
  if (!created) await flagReprintIfChanged(order._id);
  // Storefront abandoned carts: link / convert. Never throws, never changes the order.
  await convertCartsForOrder(order, { phoneMatch: created });
  // Customer-bound coupons: flag an order that used a code from another phone. Never throws.
  if (order.couponCode) await flagCouponMisuse(order);

  const saved = await Order.findById(order._id);
  if (created) await tellNewOrder(saved, { via });
  return { order: saved, outcome: created ? 'created' : 'updated' };
}

/**
 * An order placed with the owner's test coupon (TEST_COUPON_CODE) is a test
 * order from the start: ignored by numbers, couriers and customer emails.
 * Only on import, so an administrator who unmarks it keeps the last word.
 */
async function markTestCouponOrder(order) {
  const code = getConfig().testCouponCode;
  if (!code || order.isTest || String(order.couponCode || '').toLowerCase() !== code) return;
  const res = await Order.updateOne(
    { _id: order._id, isTest: { $ne: true } },
    { $set: { isTest: true, testMarkedAt: new Date(), testMarkedBy: null } },
  );
  if (res.modifiedCount) {
    order.isTest = true;
    await recordEvent({ order: order._id, type: 'order_marked_test', actor: EASYORDERS_ACTOR, next: { isTest: true }, metadata: { via: 'test_coupon' } });
  }
}

export async function refreshCodExpectation(order) {
  if (order.cod?.remittance) return; // already part of a cash remittance: frozen
  const expected = codExpected(order);
  if (expected !== order.cod?.expectedAmount) {
    await Order.updateOne({ _id: order._id, 'cod.remittance': null }, { $set: { 'cod.expectedAmount': expected } });
  }
}

/**
 * Apply a new EasyOrders status to an order and its derived values.
 *
 * Rules:
 *  - The raw status is stored as-is (unknown values are accepted).
 *  - paymentStatus is derived from the source status.
 *  - `canceled` cancels the internal workflow only while the order has not
 *    reached supervisor review; otherwise a visible conflict flag is raised.
 *  - `delivered` set directly in EasyOrders never marks the internal order
 *    delivered (supervisor approval is mandatory); a conflict flag is raised.
 *  - Nothing here triggers an outbound sync, which rules out sync loops.
 */
export async function applySourceStatusChange(
  orderDoc,
  newStatus,
  { via = 'webhook', created = false, paymentRefId, needsVerification = false, echo = false } = {},
) {
  const now = new Date();
  const order = orderDoc.toObject ? orderDoc.toObject() : orderDoc;
  // Phase 4: cancelled by us while its replacement is being made. The edit itself closes it, or brings it back.
  if (newStatus === 'canceled' && order.replacing) return;
  const previousStatus = created ? null : order.sourceStatus ?? null;
  const paymentStatus = paymentStatusFromSource(newStatus, order.paymentStatus);

  const set = {
    sourceStatus: newStatus,
    sourceStatusUpdatedAt: now,
    sourceStatusNeedsVerification: needsVerification,
    paymentStatus,
  };
  if (paymentRefId) set.paymentRefId = String(paymentRefId).slice(0, 200);
  if (!order.cod?.remittance) set['cod.expectedAmount'] = codExpected({ ...order, paymentStatus });

  let cancelled = false;
  if (newStatus === 'canceled' && CANCELLABLE_INTERNAL.includes(order.deliveryStatus)) {
    const res = await Order.updateOne(
      { _id: order._id, deliveryStatus: order.deliveryStatus },
      {
        $set: {
          ...set,
          deliveryStatus: 'cancelled',
          cancellation: { reason: 'تم إلغاء الطلب من EasyOrders', at: now, source: 'easyorders' },
        },
      },
    );
    cancelled = res.modifiedCount === 1;
  }
  if (!cancelled) {
    if (newStatus === 'canceled' && ['pending_delivery_review', 'delivered'].includes(order.deliveryStatus)) {
      set.sourceConflict = {
        active: true,
        message: 'تم إلغاء الطلب في EasyOrders بعد تسليمه أو أثناء مراجعة التسليم',
        at: now,
      };
    } else if (newStatus === 'delivered' && order.deliveryStatus !== 'delivered' && !echo) {
      set.sourceConflict = {
        active: true,
        message: 'تم تعيين الطلب كمُسلَّم في EasyOrders دون موافقة المشرف في النظام',
        at: now,
      };
    }
    await Order.updateOne({ _id: order._id }, { $set: set });
  }

  await recordEvent({
    order: order._id,
    type: echo ? 'source_status_echo' : 'source_status_changed',
    actor: EASYORDERS_ACTOR,
    previous: { sourceStatus: previousStatus },
    next: { sourceStatus: newStatus },
    metadata: { via, needsVerification, ...(set.sourceConflict ? { conflict: set.sourceConflict.message } : {}) },
  });

  // Customer status email for a real change of an order we already knew (never on import).
  // Not for a status that arrived out of order and is not verified yet, nor for one that conflicts with our workflow.
  if (!created && previousStatus !== null && previousStatus !== newStatus && !needsVerification && !set.sourceConflict) {
    await queueCustomerEmail(order, newStatus);
  }

  if (newStatus !== 'pending') await closeMatter({ key: `unconfirmed:${order._id}` });

  if (cancelled) {
    await recordEvent({
      order: order._id,
      type: 'order_cancelled',
      actor: EASYORDERS_ACTOR,
      previous: { deliveryStatus: order.deliveryStatus },
      next: { deliveryStatus: 'cancelled' },
      reason: 'تم إلغاء الطلب من EasyOrders',
    });
    await stopCourier(order, { cancelled: true, number: orderLabelNumber(order), message: 'تم إلغاء أحد طلباتك من المتجر. لا تقم بتسليمه.' });
  }
}
