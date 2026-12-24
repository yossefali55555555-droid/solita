import { CARE_WINDOW_DAYS, EXCHANGE_FEE_REASONS, EXCHANGE_WINDOW_DAYS, isCareProduct, MAX_EXCHANGE_PAIRS, SHIPPING_REFUND_REASONS } from '../constants/exchanges.js';
import { Exchange, Order } from '../models/index.js';
import { badRequest, notFound, unprocessable } from '../utils/errors.js';
import { cairoDay } from '../utils/cairoTime.js';
import { findProduct } from './catalogService.js';
import { extraShippingFee, getCourierFees } from './courierLedgerService.js';
import { couponKind } from './partialDeliveryService.js';

/**
 * Feature 2-3: which shoes a customer still holds, and what an exchange or a
 * return is worth. Everything here is worked out on the server; the screens
 * only show it. Owner's rules (2026-12-16 / 2026-12-24):
 *  - size, defect, wrong item: Solita pays the delivery; other reasons: the
 *    customer pays the order's shipping (65 EGP when it was free);
 *  - same model in another size: no price difference, even if the price on the
 *    site changed; another model: the difference between the two prices, and a
 *    percentage coupon applies to it (a fixed one does not);
 *  - the customer adds → the courier collects; he gets money back → the
 *    courier pays him in cash, or Solita sends it when he paid online;
 *  - a return is refunded by transfer after the inspection. The original
 *    shipping is given back only when the whole order comes back because of a
 *    defect or a wrong item;
 *  - foam and spray only for a defect or a wrong item (14 days), and only for the same product;
 *  - 14 days for size and changed mind, 45 for a defect or a wrong item.
 */

const isPrepaid = (order) => !order.cod?.isCod || ['paid', 'refunded'].includes(order.paymentStatus);

const sizeOfItem = (item) => {
  const opts = item.options || [];
  const size = opts.find((o) => /size|مقاس/i.test(o.name || ''));
  return String(size?.value || opts.map((o) => o.value).filter(Boolean).join(' / ')).slice(0, 100);
};

const sum = (list) => list.reduce((a, b) => a + (Number(b) || 0), 0);

/** Share of the list price the customer really paid: applies to a percentage (or unknown) coupon only. */
function couponRatio(order, kind) {
  if (kind === 'none' || kind === 'fixed') return null;
  const all = sum((order.items || []).map((i) => (Number(i.price) || 0) * (Number(i.quantity) || 0)));
  const discount = order.discount || order.couponDiscount || 0;
  return all > 0 && discount > 0 ? { all, kept: Math.max(0, all - discount) } : null;
}
const applyRatio = (amount, ratio) => (ratio ? Math.round((amount * ratio.kept) / ratio.all) : amount);

/**
 * Shoes the customer holds now: the order's parcels, minus what came back,
 * plus the replacements of confirmed exchanges. `since` = when he got it.
 */
export function heldUnits(order, exchanges, kind) {
  const ratio = couponRatio(order, kind);
  const units = new Map();
  let n = 0;
  for (const item of order.items || []) {
    const qty = Math.max(0, Math.floor(Number(item.quantity) || 0));
    for (let i = 0; i < qty; i += 1) {
      n += 1;
      const parcel = (order.parcels || []).find((p) => p.n === n);
      if (parcel?.returnedAt) continue; // handed back at the door (partial delivery)
      if (isCareProduct(item) && !(Number(item.price) > 0)) continue; // the packs' discount line; still counted above: n is the parcel's number
      const price = Math.max(0, Number(item.price) || 0);
      units.set(`P${n}`, {
        ref: `P${n}`,
        productId: String(item.productId || ''),
        variantId: String(item.variantId || ''),
        name: String(item.name || '').slice(0, 300),
        size: sizeOfItem(item),
        price,
        paid: applyRatio(price, ratio),
        since: order.deliveredAt || order.updatedAt,
        ...(isCareProduct(item) ? { care: true } : {}),
      });
    }
  }
  for (const x of [...exchanges].sort((a, b) => a.seq - b.seq)) {
    if (x.outcome !== 'done') continue;
    for (const p of x.pairs) {
      const care = units.get(p.ref)?.care; // a care product is only ever swapped for itself
      units.delete(p.ref);
      if (x.kind === 'exchange') {
        units.set(`E${p.n}`, { ref: `E${p.n}`, productId: p.fresh.productId, variantId: p.fresh.variantId, name: p.fresh.name, size: p.fresh.size, price: p.fresh.price, paid: p.fresh.paid, since: x.completedAt, ...(care ? { care } : {}) });
      }
    }
  }
  return [...units.values()];
}

/** Days allowed for each reason. */
const windowsOf = (unit) => (unit.care ? CARE_WINDOW_DAYS : EXCHANGE_WINDOW_DAYS);

/** What is left of the money the customer paid for the shoes themselves (a refund never exceeds it). */
function paidLeft(order, exchanges) {
  const all = sum((order.items || []).map((i) => (Number(i.price) || 0) * (Number(i.quantity) || 0)));
  const changes = exchanges.filter((x) => x.outcome === 'done').map((x) => (x.kind === 'exchange' ? x.difference : -x.returnValue));
  return Math.max(0, all - (order.discount || order.couponDiscount || 0) - (order.partialDelivery?.value || 0) + sum(changes));
}

/** Whole Cairo calendar days between two moments. */
export function daysSince(date, now = new Date()) {
  const at = (d) => Date.parse(`${cairoDay(d)}T12:00:00Z`);
  return Math.round((at(now) - at(date)) / 86_400_000);
}

export async function loadOrderForExchange(orderId) {
  const order = await Order.findById(orderId).lean();
  if (!order) throw notFound('الطلب غير موجود');
  const exchanges = await Exchange.find({ order: orderId }).sort({ seq: 1 }).lean();
  return { order, exchanges };
}

/**
 * Work out an exchange or a return without saving anything.
 * input: { kind, reason, pairs: [{ ref, productId?, variantId? }] }
 */
export async function planExchange(order, exchanges, { kind, reason, pairs }, now = new Date()) {
  if (order.deliveryStatus !== 'delivered') throw unprocessable('الاستبدال والاسترجاع لطلب اتسلّم بس', 'NOT_DELIVERED');
  if (exchanges.some((x) => x.open)) throw unprocessable('فيه استبدال أو استرجاع شغال على الطلب ده', 'EXCHANGE_OPEN');
  if (!pairs.length || pairs.length > MAX_EXCHANGE_PAIRS) throw badRequest(`اختار من 1 لـ ${MAX_EXCHANGE_PAIRS} أحذية`);
  if (new Set(pairs.map((p) => p.ref)).size !== pairs.length) throw badRequest('نفس الحذاء متكرر');

  const coupon = await couponKind(order);
  const ratio = couponRatio(order, coupon);
  const units = heldUnits(order, exchanges, coupon);
  const wanted = pairs.map((p) => {
    const old = units.find((u) => u.ref === p.ref);
    if (!old) throw unprocessable('الحذاء ده مش مع العميل (رجع قبل كده أو مش في الطلب)', 'UNIT_NOT_HELD');
    const limit = windowsOf(old)[reason];
    if (!limit) throw unprocessable(`«${old.name}» من منتجات العناية: بيرجع أو يتبدل بس لو فيه عيب أو وصل منتج غلط`, 'CARE_DEFECT_ONLY');
    if (daysSince(old.since, now) > limit) {
      throw unprocessable(`عدّت مدة ${limit} يوم على استلام «${old.name}» للسبب ده`, 'WINDOW_PASSED', { days: daysSince(old.since, now), limit });
    }
    return { ...p, old };
  });

  let nextN = Math.max(0, ...exchanges.flatMap((x) => x.pairs.map((p) => p.n)));
  const out = [];
  for (const { old, productId, variantId } of wanted) {
    nextN += 1;
    const pair = { n: nextN, ref: old.ref, old: { productId: old.productId, variantId: old.variantId, name: old.name, size: old.size, price: old.price, paid: old.paid }, difference: 0 };
    if (kind === 'exchange') {
      if (old.care && String(productId) !== old.productId) throw unprocessable('منتج العناية بيتبدل بنفس المنتج بس', 'PRODUCT_NOT_FOUND');
      const fresh = await findProduct(productId, old.care ? old.variantId : variantId, { care: Boolean(old.care) });
      if (!fresh) throw unprocessable('الحذاء البديل أو المقاس مش موجود على الموقع', 'PRODUCT_NOT_FOUND');
      if (!fresh.available) throw unprocessable(`المقاس ${fresh.size || ''} من «${fresh.name}» خلص`, 'OUT_OF_STOCK');
      const sameModel = Boolean(old.productId) && fresh.productId === old.productId;
      const difference = sameModel ? 0 : applyRatio(fresh.price - old.price, ratio);
      pair.difference = difference;
      pair.fresh = {
        productId: fresh.productId,
        variantId: fresh.variantId,
        name: fresh.name,
        size: fresh.size,
        price: sameModel ? old.price : fresh.price, // the price he bought this model at
        paid: Math.max(0, old.paid + difference),
      };
    }
    out.push(pair);
  }

  const prepaid = isPrepaid(order);
  const fee = EXCHANGE_FEE_REASONS.includes(reason) ? extraShippingFee(order, await getCourierFees()) : 0;
  const plan = { kind, reason, pairs: out, prepaid, couponType: coupon, fee, difference: 0, returnValue: 0, shippingRefund: 0, amount: 0, refundAmount: 0 };
  if (kind === 'exchange') {
    plan.difference = sum(out.map((p) => p.difference));
    const net = plan.difference + fee;
    if (net < 0 && prepaid) plan.refundAmount = -net;
    else plan.amount = net;
  } else {
    plan.returnValue = Math.min(sum(out.map((p) => p.old.paid)), paidLeft(order, exchanges));
    // «The whole order»: every shoe. A foam that is fine stays with him and changes nothing here.
    const shoes = units.filter((u) => !u.care);
    const whole = (shoes.length ? shoes : units).every((u) => wanted.some((w) => w.ref === u.ref));
    plan.shippingRefund = whole && SHIPPING_REFUND_REASONS.includes(reason) ? order.shippingFee || 0 : 0;
    plan.refundAmount = Math.max(0, plan.returnValue + plan.shippingRefund - fee);
  }
  return plan;
}

/** For the order page: what can be exchanged now, and until when for each reason. */
export async function exchangeOptions(order, exchanges, now = new Date()) {
  const units = order.deliveryStatus === 'delivered' ? heldUnits(order, exchanges, await couponKind(order)) : [];
  return {
    canCreate: order.deliveryStatus === 'delivered' && !exchanges.some((x) => x.open) && units.length > 0,
    windows: EXCHANGE_WINDOW_DAYS,
    units: units.map((u) => ({ ref: u.ref, productId: u.productId, name: u.name, size: u.size, price: u.price, days: daysSince(u.since, now), ...(u.care ? { care: true, windows: CARE_WINDOW_DAYS } : {}) })),
  };
}
