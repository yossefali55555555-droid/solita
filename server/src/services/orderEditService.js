import {
  CHANNELS,
  CUSTOMER_FIELDS,
  EDITABLE_DELIVERY,
  EDIT_FIELDS,
  PAY_LABELS,
  PAY_METHODS,
  governmentKey,
} from '../constants/orderEdit.js';
import { addOrderNote } from '../integrations/easyorders/client.js';
import { Order, OrderEdit } from '../models/index.js';
import { conflict, forbidden, isDuplicateKeyError, notFound, unprocessable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { fromMinor } from '../utils/money.js';
import { normalizePhone } from '../utils/phone.js';
import { recordEvent, userActor } from './auditService.js';
import { liveProduct } from './catalogService.js';
import { flagCouponMisuse } from './couponService.js';
import { queueEditEmail } from './customerEmailService.js';
import { attachCustomerHistory } from './customerRiskService.js';
import { labelSignature, orderLabelNumber } from './labelService.js';
import { closeMatter, tell } from './notificationService.js';
import { hasDangerous, hasField, isAdmin } from './permissionService.js';
import { feeFor } from './shippingFeeService.js';
import { refreshCodExpectation } from './sourceOrderService.js';
import { enqueueStatusSync, processOperation } from './syncService.js';

/**
 * Editing an order (phase 4). EasyOrders has no way to change an order, so:
 *  - customer, address, price and payment are changed here only; the number and
 *    the tracking link stay, and EasyOrders gets a private note.
 *  - products need a new EasyOrders order (orderReplaceService.js).
 * This file reads the request, says what will happen, and does the first kind.
 */

export const egp = (minor) => `${fromMinor(minor).replace(/\.00$/, '')} ج.م`;
const text = (v) => String(v ?? '').trim();

// ---------------------------------------------------------------- reading an order

/** cod | transfer (paid) | online (paid) | waiting (not cash, and not paid yet) */
export function payOf(order) {
  if (order.paymentStatus === 'paid') return order.cod?.isCod || order.paymentMethod === PAY_METHODS.transfer ? 'transfer' : 'online';
  return order.cod?.isCod ? 'cod' : 'waiting';
}
const PAY_TEXT = { ...PAY_LABELS, waiting: 'لسه ما اتدفعش' };

const sizeText = (i) => i.size ?? (i.options || []).map((o) => o.value).filter(Boolean).join(' / ');
export const itemsText = (items) => items.map((i) => `${i.name}${sizeText(i) ? ` مقاس ${sizeText(i)}` : ''} × ${i.quantity}`).join('، ').slice(0, 1200);

export const onTheRoad = (order) => order.deliveryStatus === 'out_for_delivery' || (order.parcels || []).some((p) => p.pickedUpAt && !p.warehouseAt);

/** What the customer has already paid. */
export const paidAmount = (order) => (order.paymentStatus === 'paid' ? order.prepaidAmount ?? order.totalAmount : 0);

/** Why this order cannot be edited, or null. */
function editProblem(order) {
  if (order.replacing) return ['الطلب بيتعدل دلوقتي. استنى دقيقة وحدّث الصفحة.', 'EDIT_IN_PROGRESS'];
  if (order.deliveryStatus === 'delivered') return ['الطلب اتسلم، فمابيتعدلش. استخدم الاستبدال أو الاسترجاع.', 'EDIT_DELIVERED'];
  if (order.deliveryStatus === 'pending_delivery_review') return ['المندوب بعت تقرير التسليم. راجع التقرير الأول.', 'REVIEW_PENDING'];
  if (order.sourceStatus === 'canceled' || !EDITABLE_DELIVERY.includes(order.deliveryStatus)) return ['الطلب ملغي أو مقفول. افتحه من جديد الأول لو عايز تعدله.', 'EDIT_CLOSED'];
  if (order.reopenPending?.at) return ['إعادة فتح الطلب لسه مستنية ايزي اوردرز.', 'REOPEN_IN_PROGRESS'];
  if (order.cod?.remittance) return ['فلوس الطلب داخلة في تسوية.', 'IN_REMITTANCE'];
  return null;
}

/** Other actions on the order wait while its replacement is being made. */
export function assertNotReplacing(order) {
  if (order.replacing) throw conflict('الطلب بيتعدل دلوقتي. استنى دقيقة وحدّث الصفحة.', 'EDIT_IN_PROGRESS');
}

/** With the courier and edited: he sees the edit before he records anything. */
export function assertEditSeen(order) {
  assertNotReplacing(order);
  if (order.courierEdit?.at && !order.courierEdit.seenAt) throw unprocessable('الطلب اتعدّل وهو معاك. افتحه واضغط «شفت التعديل» الأول.', 'EDIT_NOT_SEEN');
}

// ---------------------------------------------------------------- products

const lineKey = (i) => `${i.productId}|${i.variantId || ''}`;

/**
 * The wanted lines with their names, prices and the units left now.
 * A product that is already in the order keeps the price the customer agreed on.
 */
export async function resolveLines(lines, old = null) {
  const wanted = new Map();
  for (const l of lines) wanted.set(lineKey(l), { ...l, variantId: l.variantId || '', quantity: (wanted.get(lineKey(l))?.quantity || 0) + l.quantity });
  const ids = [...new Set([...wanted.values()].map((l) => l.productId))];
  const live = new Map(await Promise.all(ids.map(async (id) => [id, await liveProduct(id)])));
  const oldItems = old?.items || [];
  let cancelFirst = false;
  const out = [...wanted.values()].map((l) => {
    const same = oldItems.filter((i) => lineKey(i) === lineKey(l));
    const held = same.reduce((s, i) => s + i.quantity, 0);
    const product = live.get(l.productId);
    const size = product?.sizes.find((s) => s.variantId === l.variantId);
    if (!product || (product.sizes.length > 0) !== Boolean(l.variantId) || (l.variantId && !size)) {
      if (same.length && l.quantity <= held) return { productId: l.productId, variantId: l.variantId, name: same[0].name, size: sizeText(same[0]), price: same[0].price, quantity: l.quantity };
      throw unprocessable('فيه منتج أو مقاس مش موجود على الموقع دلوقتي. حدّث الصفحة واختاره تاني.', 'PRODUCT_NOT_FOUND');
    }
    const left = size ? size.left : product.left;
    if (left !== null && l.quantity > left + held) {
      throw unprocessable(`المتاح من ${product.name}${size ? ` مقاس ${size.size}` : ''}: ${left + held} بس`, 'OUT_OF_STOCK');
    }
    // The units this order already holds come back only when it is cancelled.
    if (left !== null && l.quantity > left) cancelFirst = true;
    const agreed = oldItems.find((i) => lineKey(i) === lineKey(l)) || oldItems.find((i) => String(i.productId) === l.productId);
    return { productId: l.productId, variantId: l.variantId, name: product.name, size: size?.size || '', price: agreed ? agreed.price : size ? size.price : product.price, quantity: l.quantity };
  });
  return { lines: out, cancelFirst };
}

export const linesTotal = (lines) => lines.reduce((s, l) => s + l.price * l.quantity, 0);

const sameLines = (items, lines) => {
  const count = (list) => {
    const m = new Map();
    for (const i of list) m.set(lineKey(i), (m.get(lineKey(i)) || 0) + i.quantity);
    return JSON.stringify([...m].sort());
  };
  return count(items) === count(lines);
};

export async function shippingFor(government) {
  const fee = await feeFor(government);
  if (fee === null) throw unprocessable(`شحن «${government}» مش متسجل. المدير يسجله من صفحة «أسعار الشحن».`, 'SHIPPING_FEE_MISSING');
  return fee;
}

// ---------------------------------------------------------------- the plan

/**
 * What the request changes. Only what is sent and different counts.
 * → { changes, replace, cancelFirst, next: { customer, lines, shipping, manual, reason, pay, total } , couponEstimated }
 */
export async function planEdit(user, order, input) {
  const customer = {};
  for (const f of CUSTOMER_FIELDS) {
    const v = input.customer?.[f];
    if (v !== undefined && text(v) !== text(order.customer?.[f])) customer[f] = text(v);
  }
  if (customer.phone && normalizePhone(customer.phone) === order.customer?.phoneNormalized) delete customer.phone;

  let lines = null;
  let cancelFirst = false;
  if (input.items && !sameLines(order.items, input.items)) {
    if (!hasDangerous(user, 'editOrderProducts')) throw forbidden('تعديل المنتجات محتاج صلاحية «تعديل منتجات الطلب».');
    ({ lines, cancelFirst } = await resolveLines(input.items, order));
  }

  const oldManual = order.manualDiscount || 0;
  const manual = input.manualDiscount ? input.manualDiscount.amount : oldManual;
  const reason = input.manualDiscount ? input.manualDiscount.reason || '' : order.manualDiscountReason || '';
  if ((manual !== oldManual || (manual > 0 && reason !== (order.manualDiscountReason || ''))) && !isAdmin(user)) throw forbidden('الخصم اليدوي للمدير بس.');

  let shipping = order.shippingFee;
  if (input.shipping !== undefined && input.shipping !== order.shippingFee) {
    if (!isAdmin(user)) throw forbidden('تغيير قيمة الشحن للمدير بس.');
    shipping = input.shipping;
  } else if (customer.government && order.shippingFee > 0 && governmentKey(customer.government) !== governmentKey(order.customer?.government)) {
    shipping = await shippingFor(customer.government);
  }

  const oldPay = payOf(order);
  let pay = oldPay;
  if (input.payment && input.payment !== oldPay) {
    if (oldPay === 'online') throw unprocessable('الطلب مدفوع أونلاين، فطريقة الدفع مابتتغيرش.', 'PAID_ONLINE');
    if (order.refundDue?.at && !order.refundDue.resolvedAt) throw unprocessable('فيه مبلغ مطلوب رده على الطلب ده. اقفله الأول.', 'REFUND_OPEN');
    pay = input.payment;
  }

  const oldCoupon = order.couponDiscount || 0;
  let subtotal = order.subtotal;
  let otherDiscount = order.discount - oldManual; // the coupon, and whatever else the store took off
  if (lines) {
    subtotal = linesTotal(lines);
    // EasyOrders works the coupon out again; until it does, the same share of the products.
    otherDiscount = order.couponCode && order.subtotal > 0 ? Math.round((oldCoupon * subtotal) / order.subtotal) : 0;
  }
  if (manual > subtotal + shipping - otherDiscount) throw unprocessable('الخصم أكبر من قيمة الطلب.', 'DISCOUNT_TOO_BIG');
  const total = Math.max(0, subtotal + shipping - otherDiscount - manual);

  const changes = CUSTOMER_FIELDS.filter((f) => f in customer).map((f) => ({ field: f, from: text(order.customer?.[f]), to: customer[f] }));
  if (lines) changes.push({ field: 'items', from: itemsText(order.items), to: itemsText(lines) });
  if (shipping !== order.shippingFee) changes.push({ field: 'shipping', from: egp(order.shippingFee), to: egp(shipping) });
  if (manual !== oldManual) changes.push({ field: 'discount', from: egp(oldManual), to: `${egp(manual)}${manual && reason ? ` (${reason})` : ''}` });
  if (pay !== oldPay) changes.push({ field: 'payment', from: PAY_TEXT[oldPay], to: PAY_TEXT[pay] });
  if (total !== order.totalAmount) changes.push({ field: 'total', from: egp(order.totalAmount), to: egp(total) });

  return {
    changes,
    replace: Boolean(lines),
    cancelFirst,
    lostDiscount: lines ? Math.max(0, order.discount - oldManual - oldCoupon) : 0,
    next: { customer, lines, subtotal, shipping, coupon: lines ? otherDiscount : oldCoupon, manual, reason, pay, total, otherDiscount },
  };
}

/** «اللي هيحصل», before anything is saved. */
function stepsOf(order, plan) {
  const number = orderLabelNumber(order);
  const { next } = plan;
  const steps = plan.replace
    ? [`هيتعمل طلب جديد بالتعديل، ورقمه هيبقى جديد بدل ${number}`, `طلب ${number} يتلغي ويتربط بالجديد`]
    : ['الرقم ورابط التتبع زي ما هما', 'تتبعت ملحوظة لايزي اوردرز بالتعديل'];
  if (plan.replace && order.couponCode) steps.push('الكوبون يتراجع في ايزي اوردرز، والخصم ممكن يفرق جنيهات');
  if (plan.lostDiscount) steps.push(`خصم الموقع (${egp(plan.lostDiscount)}) مش بيتنقل للطلب الجديد`);
  if (onTheRoad(order)) steps.push(plan.replace ? 'المندوب يوصله إشعار لازم يأكده، ويرجّع الطرد القديم للمخزن' : 'المندوب يوصله إشعار لازم يأكده قبل التسليم');
  else if (order.labels?.printedAt) steps.push(plan.replace ? 'البوليصة القديمة تترفض، والطلب الجديد محتاج بوليصة' : 'لازم تطبع البوليصة من جديد');
  if (plan.replace && order.assignedTo) steps.push('الطلب الجديد محتاج يتعيّن له مندوب');
  if (order.paymentStatus === 'paid' && next.pay !== 'cod') {
    const diff = next.total - paidAmount(order);
    if (diff < 0) steps.push(`يتسجل ${egp(-diff)} مطلوب ترجع للعميل`);
    if (diff > 0) steps.push(`المندوب يحصّل الفرق ${egp(diff)} كاش`);
  }
  if (order.paymentStatus === 'paid' && next.pay === 'cod') steps.push(`يتسجل إن التحويل ما وصلش، والمندوب يحصّل ${egp(next.total)}`);
  if (tellsCustomer(plan.changes)) steps.push('العميل يوصله إيميل بالتعديل (لو كتب إيميله)');
  return steps;
}

/** Notes for the courier are ours. */
export const tellsCustomer = (changes) => changes.some((c) => c.field !== 'notes');

async function loadForEdit(orderId) {
  const order = await Order.findById(orderId).select('+followUp +tags').lean();
  if (!order) throw notFound('الطلب غير موجود');
  const problem = editProblem(order);
  if (problem) throw unprocessable(...problem);
  return order;
}

export async function previewEdit(user, orderId, input) {
  const order = await loadForEdit(orderId);
  const plan = await planEdit(user, order, input);
  return { changes: plan.changes, replace: plan.replace, steps: plan.changes.length ? stepsOf(order, plan) : [], total: plan.next.total, rev: order.editRev || 0 };
}

// ---------------------------------------------------------------- saving

export const revIs = (rev) => ({ editRev: rev ? rev : { $in: [0, null] } });
const LEASE_MS = 60_000;

/** Every edit starts with its row: the same key again is the same press of the button. */
export async function openEdit(user, doc) {
  try {
    return { edit: (await OrderEdit.create({ ...doc, by: user._id, byName: user.name || '', state: 'running', lockedUntil: new Date(Date.now() + LEASE_MS) })).toObject(), repeated: false };
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    return { edit: await OrderEdit.findOne({ key: doc.key }).lean(), repeated: true };
  }
}

/**
 * Save an edit. `replaceOrder` is orderReplaceService's (passed in, so the two files do not import each other).
 * → { state: 'done' | 'running' | 'failed', order (the one to show), changes, error }
 */
export async function saveEdit(user, orderId, input, { replaceOrder }) {
  const before = await OrderEdit.findOne({ key: input.key }).lean();
  if (before) return outcome(before);
  const order = await loadForEdit(orderId);
  if ((order.editRev || 0) !== input.rev) throw conflict('الطلب اتعدّل من مكان تاني. حدّث الصفحة وراجع تاني.', 'EDIT_STALE');
  const plan = await planEdit(user, order, input);
  if (!plan.changes.length) throw unprocessable('مفيش حاجة اتغيرت', 'NOTHING_CHANGED');
  if (plan.replace && !replaceOrder) throw forbidden('تعديل المنتجات محتاج صلاحية «تعديل منتجات الطلب».');
  const { edit, repeated } = await openEdit(user, { kind: plan.replace ? 'replace' : 'edit', key: input.key, order: order._id, changes: plan.changes, oldStatus: order.sourceStatus });
  if (repeated) return outcome(edit);
  const done = plan.replace ? await replaceOrder(user, order, plan, edit) : await editInPlace(user, order, plan, edit);
  if (done.state !== 'failed') await resolveRequest(user, order, 'done');
  return outcome(done);
}

export async function outcome(edit) {
  const id = edit.state === 'done' && edit.newOrder ? edit.newOrder : edit.order;
  const order = id ? await Order.findById(id).select('easyOrdersId easyOrdersShortId').lean() : null;
  const old = edit.kind === 'replace' ? await Order.findById(edit.order).select('easyOrdersId easyOrdersShortId').lean() : null;
  return {
    state: edit.state,
    kind: edit.kind,
    orderId: id,
    number: order ? orderLabelNumber(order) : null,
    ...(old ? { oldNumber: orderLabelNumber(old) } : {}),
    changes: edit.changes.map(({ field, from, to }) => ({ field, from, to })),
    ...(edit.error ? { error: edit.error } : {}),
  };
}

const LABEL_FIELDS = ['name', 'phone', 'alternativePhone', 'government', 'area', 'address', 'notes'];

async function editInPlace(user, order, plan, edit) {
  const { next, changes } = plan;
  const set = {};
  const unset = {};
  const local = new Set(order.localFields || []);
  const put = (path, value) => {
    set[path] = value;
    local.add(path);
  };
  for (const [k, v] of Object.entries(next.customer)) put(`customer.${k}`, v);
  if ('phone' in next.customer) put('customer.phoneNormalized', normalizePhone(next.customer.phone));

  const has = (f) => changes.some((c) => c.field === f);
  if (has('shipping') || has('discount') || has('total')) {
    put('shippingFee', next.shipping);
    put('discount', next.otherDiscount + next.manual);
    put('totalAmount', next.total);
    if (order.paymentStatus === 'paid') set.prepaidAmount = paidAmount(order);
  }
  if (has('discount')) Object.assign(set, { manualDiscount: next.manual, manualDiscountReason: next.manual ? next.reason : '' });
  let push = null;
  if (has('payment')) {
    put('paymentMethod', PAY_METHODS[next.pay]);
    put('cod.isCod', next.pay === 'cod');
    if (next.pay === 'cod') {
      Object.assign(set, { paymentStatus: 'unpaid' });
      unset.prepaidAmount = 1;
      push = order.sourceStatus === 'paid' ? 'confirmed' : ['pending_payment', 'paid_failed'].includes(order.sourceStatus) ? 'pending' : null;
    } else {
      Object.assign(set, { paymentStatus: 'paid', prepaidAmount: next.total });
      push = ['pending', 'confirmed', 'pending_payment', 'paid_failed'].includes(order.sourceStatus) ? 'paid' : null;
    }
  }

  const road = onTheRoad(order);
  const onLabel = changes.some((c) => LABEL_FIELDS.includes(c.field) || c.field === 'total' || c.field === 'payment');
  if (onLabel && order.labels?.printedAt && !road) Object.assign(set, { 'labels.needsReprint': true, 'labels.reprintReason': 'اتعدّلت بيانات الطلب بعد الطباعة' });
  const tellCourier = onLabel && road && Boolean(order.assignedTo);
  if (tellCourier) set.courierEdit = { edit: edit._id, at: order.courierEdit?.at && !order.courierEdit.seenAt ? order.courierEdit.at : new Date() };

  const updated = await Order.findOneAndUpdate(
    { _id: order._id, deliveryStatus: order.deliveryStatus, assignedTo: order.assignedTo ?? null, sourceStatus: order.sourceStatus, 'cod.remittance': null, replacing: null, ...revIs(order.editRev || 0) },
    { $set: { ...set, localFields: [...local] }, $inc: { editRev: 1 }, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
    { returnDocument: 'after', runValidators: true },
  ).lean();
  if (!updated) {
    await OrderEdit.deleteOne({ _id: edit._id });
    throw conflict('الطلب اتغيّر وإنت بتعدله. حدّث الصفحة وراجع تاني.', 'EDIT_STALE');
  }
  await OrderEdit.updateOne({ _id: edit._id }, { $set: { state: 'done', lockedUntil: null } });

  await refreshCodExpectation(updated);
  // The parcel is with him and its label stays; the new amount is the one on record.
  if (road && order.labels?.printedAt) {
    const now = await Order.findById(order._id).lean();
    await Order.updateOne({ _id: order._id }, { $set: { 'labels.signature': labelSignature(now), 'labels.amount': now.cod?.expectedAmount || 0 } });
  }
  await settleEditedMoney(order._id);
  // Names of the fields only: the values are on the order's own log, under its own rules of who sees numbers.
  await recordEvent({ order: order._id, type: 'order_edited', actor: userActor(user), metadata: { edit: edit._id, fields: changes.map((c) => c.field) } });
  if (tellCourier && !order.isTest) {
    await closeMatter({ type: 'courier_edit', order: order._id });
    await tell({ users: [{ _id: order.assignedTo }], type: 'courier_edit', data: { number: orderLabelNumber(order) }, key: `courier_edit:${edit._id}`, order: order._id, url: `/courier/orders/${order._id}` });
  }
  if ('phone' in next.customer) await flagCouponMisuse(await Order.findById(order._id).lean());
  if (push) await pushStatus(order, push, `edit:${edit._id}:${push}`, user);
  await noteToSource(updated, edit);
  if (tellsCustomer(changes)) await queueEditEmail(updated, edit);
  return OrderEdit.findById(edit._id).lean();
}

/** Tell EasyOrders the new status, without an email; the queue goes on trying when it cannot now. */
export async function pushStatus(order, targetStatus, idempotencyKey, user = null, emailKind = 'none') {
  const op = await enqueueStatusSync({ order, targetStatus, trigger: 'order_edited', requestedBy: user, idempotencyKey, emailKind });
  return processOperation(op._id);
}

/** A private note in EasyOrders, so whoever looks there sees the edit too. Never fails the edit. */
async function noteToSource(order, edit) {
  let note = 'failed';
  try {
    if (order.storeId) {
      const lines = edit.changes.map((c) => `${EDIT_FIELDS[c.field]}: ${c.from || '—'} ← ${c.to || '—'}`);
      await addOrderNote({ orderId: order.easyOrdersId, storeId: order.storeId, type: 'private', note: `اتعدّل في نظام سوليتا (القديم ← الجديد)\n${lines.join('\n')}`.slice(0, 1000) });
      note = 'synced';
    }
  } catch (err) {
    logger.warn('Edit note was not sent to EasyOrders', { edit: String(edit._id), error: err.message });
  }
  await OrderEdit.updateOne({ _id: edit._id }, { $set: { note } });
}

/** Paid more than the new total: the difference is owed to the customer («مطلوب رده»). Followed until «تم الرد». */
export async function settleEditedMoney(orderId) {
  const order = await Order.findById(orderId).lean();
  if (order.prepaidAmount === undefined || order.prepaidAmount === null) return;
  const open = Boolean(order.refundDue?.at) && !order.refundDue.resolvedAt;
  const ours = open && order.refundDue.reason === 'edited_paid';
  if (open && !ours) return;
  const amount = Math.max(0, order.prepaidAmount - order.totalAmount);
  if (ours && order.refundDue.amount === amount) return;
  if (!amount) {
    if (!ours) return;
    await Order.updateOne({ _id: orderId }, { $unset: { refundDue: 1 } });
    await closeMatter({ key: `refund_due:${orderId}` });
    return;
  }
  await Order.updateOne({ _id: orderId }, { $set: { refundDue: { amount, reason: 'edited_paid', at: ours ? order.refundDue.at : new Date() } } });
  await recordEvent({ order: orderId, type: 'refund_due', actor: { kind: 'system' }, next: { amount, reason: 'edited_paid' } });
}

// ---------------------------------------------------------------- the courier saw it

export async function courierSawEdit(courier, orderId) {
  const order = await Order.findOneAndUpdate(
    { _id: orderId, assignedTo: courier._id, 'courierEdit.at': { $ne: null } },
    { $set: { 'courierEdit.seenAt': new Date() } },
    { returnDocument: 'after' },
  ).lean();
  if (!order) throw notFound('الطلب غير موجود');
  await closeMatter({ type: { $in: ['courier_edit', 'courier_unseen'] }, order: order._id });
  await recordEvent({ order: order._id, type: 'order_edit_seen', actor: userActor(courier) });
  return { ok: true };
}

/** Not his: the email, and the discount with its reason. The new total is what he collects by. */
const NOT_FOR_COURIER = ['email', 'discount', 'shipping'];

/** What changed since he last confirmed, for his cards. */
export async function attachCourierEdits(orders) {
  const waiting = orders.filter((o) => o.courierEdit?.at && !o.courierEdit.seenAt);
  if (!waiting.length) return;
  const edits = await OrderEdit.find({ order: { $in: waiting.map((o) => o._id) }, kind: 'edit', state: 'done' }).sort({ createdAt: 1 }).select('order changes createdAt').lean();
  for (const o of waiting) {
    // A minute of slack: the row is written just before the order is stamped.
    const since = new Date(o.courierEdit.at).getTime() - 60_000;
    const byField = new Map();
    for (const e of edits) {
      if (String(e.order) !== String(o._id) || e.createdAt.getTime() < since) continue;
      for (const c of e.changes) if (!NOT_FOR_COURIER.includes(c.field)) byField.set(c.field, { field: c.field, from: byField.get(c.field)?.from ?? c.from, to: c.to });
    }
    o.courierEdit.changes = [...byField.values()];
  }
}

// ---------------------------------------------------------------- the log, and requests from customers

const CONTACT = ['phone', 'alternativePhone', 'email'];
export async function listEdits(orderId, viewer) {
  const rows = await OrderEdit.find({ $or: [{ order: orderId }, { newOrder: orderId }] }).sort({ createdAt: -1 }).limit(50).select('kind byName changes state note error createdAt').lean();
  return rows.map((r) => ({ ...r, changes: r.changes.map((c) => (viewer.phone || !CONTACT.includes(c.field) ? c : { field: c.field, hidden: true })) }));
}

export const openRequest = (order) => Boolean(order.editRequest?.at) && !order.editRequest.resolvedAt;

export async function resolveRequest(user, order, resolution, answer = '') {
  const res = await Order.findOneAndUpdate(
    { _id: order._id, 'editRequest.at': { $ne: null }, 'editRequest.resolvedAt': null },
    { $set: { 'editRequest.resolvedAt': new Date(), 'editRequest.resolvedBy': user._id, 'editRequest.resolution': resolution, 'editRequest.answer': answer } },
    { returnDocument: 'after' },
  ).lean();
  if (res) await closeMatter({ type: 'edit_request', order: order._id });
  return res;
}

export async function rejectRequest(user, orderId, { answer }) {
  const order = await resolveRequest(user, { _id: orderId }, 'rejected', answer);
  if (!order) throw conflict('الطلب ده اترد عليه قبل كده. حدّث الصفحة.', 'ALREADY_RESOLVED');
  await recordEvent({ order: order._id, type: 'edit_request_rejected', actor: userActor(user), reason: answer });
  await queueEditEmail(order, null, `edit_rejected:${new Date(order.editRequest.at).getTime()}`);
  return { ok: true };
}

// ---------------------------------------------------------------- before a manual order

/** The number's record and its open orders: a warning, never a refusal. */
export async function customerCheck(phone) {
  const phoneNormalized = normalizePhone(phone);
  const probe = { isTest: true, customer: { phoneNormalized } };
  const [open] = await Promise.all([
    Order.find({ 'customer.phoneNormalized': phoneNormalized, isTest: { $ne: true }, replacedBy: null, deliveryStatus: { $in: ['new', 'assigned', 'out_for_delivery', 'failed'] }, sourceStatus: { $ne: 'canceled' } })
      .sort({ createdAt: -1 })
      .limit(5)
      .select('easyOrdersId easyOrdersShortId totalAmount createdAt')
      .lean(),
    attachCustomerHistory([probe]),
  ]);
  const { blacklisted, level, previous, delivered, refused } = probe.customerHistory;
  return { blacklisted, level, previous, delivered, refused, open: open.map((o) => ({ id: o._id, number: orderLabelNumber(o), total: o.totalAmount, at: o.createdAt })) };
}

export const channelLabel = (c) => CHANNELS[c] || '';
export const seesContact = (user) => hasField(user, 'customerPhone');
