import crypto from 'node:crypto';
import { EXCHANGE_WINDOW_DAYS, MAX_REQUESTS_PER_ORDER, MAX_REQUEST_PHOTOS } from '../constants/exchanges.js';
import { getConfig } from '../config/env.js';
import { Exchange, ExchangeRequest, Order } from '../models/index.js';
import { AppError, conflict, isDuplicateKeyError, notFound, serviceUnavailable, unauthorized, unprocessable } from '../utils/errors.js';
import { normalizePhone } from '../utils/phone.js';
import { raiseAlert } from './alertService.js';
import { SYSTEM_ACTOR, recordEvent } from './auditService.js';
import { blobConfigured } from './blobService.js';
import { listShoes } from './catalogService.js';
import { bumpCounter, readCounter } from './counterService.js';
import { extraShippingFee, getCourierFees } from './courierLedgerService.js';
import { queueRequestEmail } from './customerEmailService.js';
import { exchangeOptions, planExchange } from './exchangePlanService.js';
import { orderLabelNumber } from './labelService.js';
import { attachCustomerPhotos, checkCustomerPhotos, uploadCustomerPhoto } from './orderPhotoService.js';

/**
 * Feature 2-4: exchange and return requests from the storefront.
 *
 * Who is asking: someone who knows the order number AND its phone, or who
 * holds the order's secret link (the UUID of the tracking page). He then gets
 * a signed pass for that one order, valid for an hour; nothing else is
 * accepted afterwards.
 *
 * Guessing: a wrong number, a wrong phone and a missing order all get the
 * same answer, and the tries are counted per IP (route), per order number,
 * per phone and for the whole site.
 *
 * What he learns: his own shoes, prices and requests. Never a name, phone,
 * address or email. Messages are formal Arabic: customers read them.
 */

const HOUR_MS = 60 * 60 * 1000;
const PASS_MS = HOUR_MS;
export const REQUEST_LIMITS = Object.freeze({ triesPerNumber: 12, triesPerPhone: 12, missesPerHour: 300, requestsPerHour: 40 });

const CUSTOMER_TEXT = {
  NOT_FOUND: 'لم نجد طلبًا بهذه البيانات. يُرجى مراجعة رقم الطلب ورقم الهاتف المسجّل فيه.',
  TRY_LATER: 'محاولات كثيرة. يُرجى المحاولة بعد ساعة أو التواصل معنا عبر واتساب.',
  PASS_EXPIRED: 'انتهت مدة الصفحة. يُرجى إدخال رقم الطلب مرة أخرى.',
  NOT_DELIVERED: 'يمكن طلب الاستبدال أو الاسترجاع بعد تسجيل تسليم الطلب.',
  EXCHANGE_OPEN: 'يوجد استبدال أو استرجاع جارٍ لهذا الطلب.',
  REQUEST_PENDING: 'وصلنا طلبكم من قبل وهو قيد المراجعة.',
  TOO_MANY_REQUESTS: 'وصل هذا الطلب إلى الحد الأقصى من الطلبات. يُرجى التواصل معنا عبر واتساب.',
  WINDOW_PASSED: 'انتهت المدة المتاحة لهذا السبب.',
  NOTHING_HELD: 'لا توجد أحذية متاحة للاستبدال أو الاسترجاع في هذا الطلب.',
  UNIT_NOT_HELD: 'هذا الحذاء غير متاح للاستبدال أو الاسترجاع.',
  CARE_DEFECT_ONLY: 'منتجات العناية لا تُستبدل ولا تُسترجع، إلا إذا وصلت وبها عيب أو وصل منتج مختلف.',
  PRODUCT_NOT_FOUND: 'المنتج البديل أو المقاس لم يعد متاحًا على الموقع.',
  OUT_OF_STOCK: 'نفد المنتج أو المقاس المختار. يُرجى اختيار بديل آخر أو الاسترجاع.',
  CATALOG_UNAVAILABLE: 'تعذّر تحميل المنتجات الآن. يُرجى المحاولة بعد دقيقة.',
  IMAGES_UNAVAILABLE: 'تعذّر رفع الصور الآن. يُرجى المحاولة لاحقًا أو التواصل معنا عبر واتساب.',
  PHOTO_INVALID: 'تعذّر قبول الصورة. يُرجى إضافة صورة أخرى.',
  PHOTO_LIMIT: 'وصلتم إلى الحد الأقصى من الصور لهذا الطلب.',
  AMOUNT_CHANGED: 'تغيّر المبلغ. يُرجى مراجعته ثم الإرسال مرة أخرى.',
};
const say = (make, code, details) => {
  const err = make(CUSTOMER_TEXT[code], code);
  if (details) err.details = details;
  return err;
};

/** The planning code speaks to our staff; customers get the same code with their own sentence. */
async function forCustomer(work) {
  try {
    return await work();
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    if (CUSTOMER_TEXT[err.code]) throw new AppError(err.status, err.code, CUSTOMER_TEXT[err.code], err.details);
    throw new AppError(err.status, 'NOT_POSSIBLE', 'تعذّر تنفيذ الطلب. يُرجى مراجعة الاختيارات أو التواصل معنا.');
  }
}

// ---------------------------------------------------------------- the pass

const sign = (payload) => crypto.createHmac('sha256', getConfig().sessionSecret).update(`solita.exchange-request.v1|${payload}`).digest('base64url');

export function issuePass(orderId, now = Date.now()) {
  const payload = `${orderId}.${(now + PASS_MS).toString(36)}`;
  return `${payload}.${sign(payload)}`;
}

/** The order id inside a pass we signed and that is still valid, or null. */
export function readPass(pass, now = Date.now()) {
  const m = /^([a-f\d]{24})\.([a-z\d]{1,12})\.([\w-]{43})$/.exec(String(pass || ''));
  if (!m) return null;
  const given = Buffer.from(m[3]);
  const wanted = Buffer.from(sign(`${m[1]}.${m[2]}`));
  if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return null;
  return parseInt(m[2], 36) > now ? m[1] : null;
}

async function orderOfPass(pass) {
  const id = readPass(pass);
  const order = id && (await Order.findById(id).lean());
  if (!order) throw say(unauthorized, 'PASS_EXPIRED');
  return order;
}

// ---------------------------------------------------------------- finding the order

const secretKey = (kind, value) => `xreq:${kind}:${crypto.createHmac('sha256', getConfig().sessionSecret).update(`${kind}|${value}`).digest('hex').slice(0, 32)}`;

const orderPhones = (o) => [o.customer?.phone, o.customer?.alternativePhone].filter(Boolean).map(normalizePhone);

async function findOrder({ id, number, phone }) {
  if (id) return Order.findOne({ easyOrdersId: id }).lean();
  // Counted before looking, so the answer never tells whether the order exists.
  const [byNumber, byPhone, misses] = await Promise.all([
    bumpCounter(secretKey('number', number), HOUR_MS),
    bumpCounter(secretKey('phone', phone), HOUR_MS),
    readCounter('xreq:misses', HOUR_MS),
  ]);
  if (byNumber > REQUEST_LIMITS.triesPerNumber || byPhone > REQUEST_LIMITS.triesPerPhone || misses >= REQUEST_LIMITS.missesPerHour) {
    throw new AppError(429, 'TRY_LATER', CUSTOMER_TEXT.TRY_LATER);
  }
  const candidates = await Order.find({ easyOrdersShortId: number }).limit(5).lean();
  return candidates.find((o) => orderPhones(o).includes(phone)) || null;
}

/** Where a request or an exchange stands, in words the storefront can translate. */
function stageOf(request, x) {
  if (!x) return request.status; // pending | approved | rejected
  if (x.status === 'cancelled') return 'cancelled';
  if (x.outcome === 'refused' || x.status === 'refused') return 'refused';
  if (x.status === 'out') return 'on_the_way';
  if (x.status === 'review') return 'visited';
  if (['open', 'failed'].includes(x.status)) return 'approved';
  if (x.kind === 'exchange') return x.refund?.at && !x.refund.resolvedAt ? 'refund_due' : 'done';
  if (x.status !== 'done') return 'checking'; // a return: the shoe is on its way to the warehouse, or being checked
  if (x.inspection?.refundApproved === false) return 'refund_refused';
  return x.refund?.at && !x.refund.resolvedAt ? 'refund_due' : 'done';
}

const shoes = (pairs) => pairs.map((p) => ({ old: { name: p.old?.name || '', size: p.old?.size || '' }, fresh: p.fresh?.name ? { name: p.fresh.name, size: p.fresh.size || '' } : null }));

function historyOf(requests, exchanges) {
  const byId = new Map(exchanges.map((x) => [String(x._id), x]));
  const linked = new Set(requests.map((r) => String(r.exchange || '')));
  const rows = [
    ...requests.map((r) => {
      const x = r.exchange ? byId.get(String(r.exchange)) : null;
      const money = x || r.shown;
      return { kind: r.kind, at: r.createdAt, stage: stageOf(r, x), pairs: shoes((x || r).pairs), amount: money.amount, refundAmount: money.refundAmount, rejectionReason: r.status === 'rejected' ? r.rejectionReason : undefined };
    }),
    // Started by our staff on the phone, without a request.
    ...exchanges.filter((x) => !linked.has(String(x._id))).map((x) => ({ kind: x.kind, at: x.createdAt, stage: stageOf(null, x), pairs: shoes(x.pairs), amount: x.amount, refundAmount: x.refundAmount })),
  ];
  return rows.sort((a, b) => b.at - a.at).slice(0, 10);
}

/** Why a new request cannot be sent now (a code), or null. */
function blockedBy(order, exchanges, requests, options) {
  if (order.deliveryStatus !== 'delivered') return 'NOT_DELIVERED';
  if (requests.some((r) => r.open)) return 'REQUEST_PENDING';
  if (exchanges.some((x) => x.open)) return 'EXCHANGE_OPEN';
  if (!options.units.length) return 'NOTHING_HELD';
  if (requests.length >= MAX_REQUESTS_PER_ORDER) return 'TOO_MANY_REQUESTS';
  if (options.units.every((u) => u.days > Math.max(...Object.values(u.windows || EXCHANGE_WINDOW_DAYS)))) return 'WINDOW_PASSED';
  return null;
}

async function loadAll(order) {
  const [exchanges, requests] = await Promise.all([Exchange.find({ order: order._id }).sort({ seq: 1 }).lean(), ExchangeRequest.find({ order: order._id }).sort({ createdAt: 1 }).lean()]);
  const options = await exchangeOptions(order, exchanges);
  return { exchanges, requests, options, blocked: blockedBy(order, exchanges, requests, options) };
}

export async function lookupOrder(input) {
  const order = await findOrder(input);
  if (!order) {
    await bumpCounter('xreq:misses', HOUR_MS);
    throw say(notFound, 'NOT_FOUND');
  }
  const { exchanges, requests, options, blocked } = await loadAll(order);
  return {
    pass: issuePass(order._id),
    order: { number: orderLabelNumber(order), units: options.units, windows: options.windows, deliveryFee: extraShippingFee(order, await getCourierFees()) },
    canRequest: !blocked,
    blocked: blocked ? { code: blocked, message: CUSTOMER_TEXT[blocked] } : null,
    photos: { available: blobConfigured(), max: MAX_REQUEST_PHOTOS },
    history: historyOf(requests, exchanges),
  };
}

export const publicProducts = () => forCustomer(() => listShoes());

// ---------------------------------------------------------------- plan, photos, send

const customerPlan = ({ kind, reason, prepaid, difference, fee, returnValue, shippingRefund, amount, refundAmount }) => ({ kind, reason, prepaid, difference, fee, returnValue, shippingRefund, amount, refundAmount });

/** Loads everything for the order of a pass and refuses when a request is not possible now. */
async function ready(pass) {
  const order = await orderOfPass(pass);
  const all = await loadAll(order);
  if (all.blocked) throw say(unprocessable, all.blocked);
  return { order, ...all };
}

export async function previewRequest({ pass, ...input }) {
  const { order, exchanges } = await ready(pass);
  return customerPlan(await forCustomer(() => planExchange(order, exchanges, input)));
}

export async function addRequestPhoto(pass, buffer) {
  const { order } = await ready(pass);
  return forCustomer(() => uploadCustomerPhoto(order, buffer));
}

export async function sendRequest({ pass, photos, email, phone, note, shown, ...input }) {
  const { order, exchanges } = await ready(pass);
  const plan = await forCustomer(() => planExchange(order, exchanges, input));
  if (shown.amount !== plan.amount || shown.refundAmount !== plan.refundAmount) throw say(conflict, 'AMOUNT_CHANGED', { plan: customerPlan(plan) });
  const photoIds = await forCustomer(() => checkCustomerPhotos(order._id, photos));
  if ((await bumpCounter('xreq:sent', HOUR_MS)) > REQUEST_LIMITS.requestsPerHour) throw say(serviceUnavailable, 'TRY_LATER');

  const { difference, fee, returnValue, shippingRefund, amount, refundAmount } = plan;
  let request;
  try {
    request = await ExchangeRequest.create({
      order: order._id,
      kind: plan.kind,
      reason: plan.reason,
      note,
      email,
      phone,
      phoneDiffers: !orderPhones(order).includes(phone),
      emailDiffers: email !== String(order.customer?.email || '').trim().toLowerCase(),
      pairs: plan.pairs.map((p) => ({ ref: p.ref, productId: p.fresh?.productId, variantId: p.fresh?.variantId, old: p.old, fresh: p.fresh, difference: p.difference })),
      shown: { difference, fee, returnValue, shippingRefund, amount, refundAmount },
      photos: photoIds,
      isTest: Boolean(order.isTest),
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) throw say(conflict, 'REQUEST_PENDING');
    throw err;
  }
  await attachCustomerPhotos(photoIds, request._id);
  await recordEvent({ order: order._id, type: 'exchange_requested', actor: SYSTEM_ACTOR, metadata: { by: 'customer', request: request._id, kind: plan.kind, reason: plan.reason } });
  await queueRequestEmail(request, 'received');
  if (!order.isTest) {
    await raiseAlert({ type: 'exchange_request', message: `العميل طلب ${plan.kind === 'return' ? 'استرجاع' : 'استبدال'} للطلب ${orderLabelNumber(order)}`, key: `exchange_request:${request._id}` });
  }
  return { stage: 'pending', kind: plan.kind, at: request.createdAt };
}
