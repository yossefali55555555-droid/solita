import crypto from 'node:crypto';
import { CARE_WINDOW_DAYS, EXCHANGE_WINDOW_DAYS, isCareProduct } from '../constants/exchanges.js';
import { BAD_STARS, COURIER_QUESTIONS, COURIER_REASONS, RATING_CHOICES, RATING_LINK_DAYS } from '../constants/ratings.js';
import { DEFAULT_STOREFRONT_ORIGIN, getConfig } from '../config/env.js';
import { Order, OrderRating } from '../models/index.js';
import { AppError, badRequest, conflict, notFound, unprocessable } from '../utils/errors.js';
import { SYSTEM_ACTOR, recordEvent } from './auditService.js';
import { complaintsPage } from './complaintSettings.js';
import { bumpCounter } from './counterService.js';
import { getRatingSettings, listScores, notifyAdmins, scoreWaiting, testScope } from './customerScoreService.js';
import { daysSince } from './exchangePlanService.js';
import { orderLabelNumber } from './labelService.js';
import { correctRating } from './ratingCorrectionService.js';
import { getSiteSettings } from './siteSettingsService.js';

/**
 * Feature 3: the customer rates his delivered order.
 *
 * The link is the order id signed with the server's secret, so it cannot be
 * guessed or made for another order, and nothing is stored for it. Whoever
 * opens it learns the order number and nothing else: not a word about the
 * courier either, neither his name nor what others said of him (owner's rule).
 * A wrong, old or undelivered link always gets the same answer.
 * One rating per order; the customer cannot change it afterwards.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
export const RATING_TRIES_PER_ORDER = 20;
const MAX_ROWS = 5000;

// ---------------------------------------------------------------- the link

const sign = (id) => crypto.createHmac('sha256', getConfig().sessionSecret).update(`solita.order-rating.v1|${id}`).digest('base64url').slice(0, 22);

export const ratingKeyOf = (orderId) => `${orderId}${sign(String(orderId))}`;

/** The order id inside a key we signed, or null. */
export function readRatingKey(key) {
  const m = /^([a-f\d]{24})([\w-]{22})$/.exec(String(key || ''));
  return m && crypto.timingSafeEqual(Buffer.from(m[2]), Buffer.from(sign(m[1]))) ? m[1] : null;
}

const linkEnd = (order) => (order.deliveredAt ? new Date(new Date(order.deliveredAt).getTime() + RATING_LINK_DAYS * DAY_MS) : null);
const isRateable = (order) => order.deliveryStatus === 'delivered' && Boolean(order.deliveredAt) && linkEnd(order) > new Date();
const hasShoe = (order) => (order.items || []).some((i) => !isCareProduct(i));

const RATE_FIELDS = 'easyOrdersId easyOrdersShortId deliveryStatus deliveredAt assignedTo items.name items.sku items.price isTest';

async function orderOfKey(key) {
  const id = readRatingKey(key);
  const order = id && (await Order.findById(id).select(RATE_FIELDS).lean());
  if (!order || !isRateable(order)) throw notFound('الرابط غير صحيح أو انتهت مدته', 'RATING_LINK_INVALID');
  return order;
}

const answered = (orderId) => OrderRating.exists({ order: orderId, answeredAt: { $ne: null } });

// ---------------------------------------------------------------- the customer

/** What the page may offer when an answer points at a problem: the shop's own periods, its pages and its WhatsApp. */
async function helpOf(order) {
  const days = daysSince(order.deliveredAt);
  const shoe = hasShoe(order);
  const { settings } = await getSiteSettings();
  return {
    sizeOpen: shoe && days <= EXCHANGE_WINDOW_DAYS.size,
    defectOpen: days <= (shoe ? EXCHANGE_WINDOW_DAYS : CARE_WINDOW_DAYS).defect,
    store: getConfig().storefrontOrigins[0] || DEFAULT_STOREFRONT_ORIGIN,
    complaint: await complaintsPage(order.isTest),
    whatsapp: `https://wa.me/${settings.whatsapp.account.replace(/[^\w.@-]/g, '')}`,
  };
}

export async function openRating({ key }) {
  const order = await orderOfKey(key);
  return {
    number: orderLabelNumber(order),
    courier: Boolean(order.assignedTo), // only whether to ask about him
    shoe: hasShoe(order),
    done: Boolean(await answered(order._id)),
    help: await helpOf(order),
  };
}

const filled = (notes, keys) => Object.fromEntries(keys.filter((k) => notes[k]).map((k) => [k, notes[k]]));

export async function saveRating(input) {
  const order = await orderOfKey(input.key);
  if ((await bumpCounter(`rating:${order._id}`, HOUR_MS)) > RATING_TRIES_PER_ORDER) throw new AppError(429, 'TRY_LATER', 'محاولات كثيرة. يُرجى المحاولة لاحقًا.');
  const shoe = hasShoe(order);
  const courier = order.assignedTo; // his id
  const missing = [courier && !input.courier && 'courier', courier && !input.called && 'called', shoe && !input.shoe && 'shoe', shoe && !input.size && 'size'].filter(Boolean);
  if (missing.length) throw badRequest('يُرجى الإجابة عن كل الأسئلة', 'ANSWERS_MISSING', missing.map((path) => ({ path })));

  const set = {
    answeredAt: new Date(),
    lang: input.lang,
    courier: courier || null,
    overall: input.overall,
    ...(shoe ? { shoe: input.shoe, size: input.size } : {}),
    packaging: input.packaging,
    ordering: input.ordering,
    again: input.again,
    notes: filled(input.notes, ['overall', ...(shoe ? ['shoe', 'size'] : []), 'packaging', 'ordering', 'again']),
    note: input.note || undefined,
    courierPart: { ...(courier ? { stars: input.courier, reasons: input.courierReasons, called: input.called } : {}), onTime: input.onTime },
    courierNotes: filled(input.notes, courier ? COURIER_QUESTIONS : ['onTime']),
  };
  // The row first (it may exist since the link was sent), then the answer: only one answer can win.
  await OrderRating.updateOne({ order: order._id }, { $setOnInsert: { isTest: Boolean(order.isTest) } }, { upsert: true });
  const saved = await OrderRating.updateOne({ order: order._id, answeredAt: null }, { $set: set });
  if (!saved.modifiedCount) throw conflict('وصلنا تقييمكم من قبل، شكرًا لكم', 'ALREADY_RATED');

  await recordEvent({ order: order._id, type: 'customer_rated', actor: SYSTEM_ACTOR, metadata: { by: 'customer' } });
  const worst = Math.min(input.overall, input.courier || 5);
  const notes = Object.values(input.notes).filter(Boolean).length + (input.note ? 1 : 0);
  if (worst <= BAD_STARS || notes) {
    await notifyAdmins(`تقييم جديد من عميل الطلب رقم ${orderLabelNumber(order)}: التجربة ${input.overall} من 5${input.courier ? `، والمندوب ${input.courier} من 5` : ''}${notes ? `، ومعه ${notes === 1 ? 'ملاحظة' : `ملاحظات (${notes})`}` : ''}`, order, { stars: worst });
  }
}

// ---------------------------------------------------------------- sending the link

const isOn = async (order) => order.isTest || (await getRatingSettings()).customerRatings;

/** «إرسال التقييم عبر واتساب»: gives the link and marks it as sent. */
export async function sendRatingLink(user, orderId) {
  const order = await Order.findById(orderId).select(RATE_FIELDS).lean();
  if (!order) throw notFound('الطلب غير موجود');
  if (!isRateable(order)) throw unprocessable(`يُرسل التقييم بعد «تم التسليم»، وخلال ${RATING_LINK_DAYS} يومًا منه`, 'NOT_RATEABLE');
  if (!(await isOn(order))) throw unprocessable('تقييم العملاء متوقف الآن من صفحة «التقييمات»', 'RATINGS_OFF');
  if (await answered(order._id)) throw conflict('قيّم العميل هذا الطلب بالفعل', 'ALREADY_RATED');
  const now = new Date();
  await OrderRating.updateOne({ order: order._id }, { $set: { sentAt: now, sentBy: user._id }, $setOnInsert: { isTest: Boolean(order.isTest) } }, { upsert: true });
  return { path: `/rate/${ratingKeyOf(order._id)}`, sentAt: now };
}

/** The link for the «تم التسليم» email, or null. */
export async function ratingLinkForEmail(orderId) {
  const order = await Order.findById(orderId).select(RATE_FIELDS).lean();
  const origin = getConfig().clientOrigins[0];
  if (!order || !origin || !isRateable(order) || !(await isOn(order)) || (await answered(orderId))) return null;
  return `${origin}/rate/${ratingKeyOf(orderId)}`;
}

export async function markRatingEmailed(orderId, isTest) {
  await OrderRating.updateOne({ order: orderId }, { $set: { emailedAt: new Date() }, $setOnInsert: { isTest: Boolean(isTest) } }, { upsert: true });
}

// ---------------------------------------------------------------- staff

/** The courier's part (and its notes) is for whoever may open the couriers' pages. */
function ratingView(r, viewer) {
  const { order, answeredAt, overall, shoe, size, packaging, ordering, again, notes, note, isTest } = r;
  const base = { _id: r._id, order, answeredAt, overall, shoe, size, packaging, ordering, again, notes: notes || {}, note: note || '', isTest: Boolean(isTest) };
  if (!viewer.can('couriers')) return base;
  return {
    ...base,
    notes: { ...base.notes, ...r.courierNotes },
    courier: r.courier ? { _id: r.courier._id, name: r.courier.name } : null,
    courierPart: r.courierPart || {},
    voided: Boolean(r.voided),
    original: r.original,
    changes: (r.changes || []).map((c) => ({ action: c.action, reason: c.reason, at: c.at, by: c.by?.name || '' })),
  };
}

const withNames = (query) => query.populate('courier', 'name').populate('changes.by', 'name');

/** Everything about ratings on one order's page: sent or not, the answers, and the courier's side. */
export async function ratingsOfOrder(orderId, viewer) {
  const order = await Order.findById(orderId).select(RATE_FIELDS).lean();
  if (!order) throw notFound('الطلب غير موجود');
  const [doc, scores, waiting, on] = await Promise.all([withNames(OrderRating.findOne({ order: orderId })).lean(), listScores({ order: order._id }), scoreWaiting(order._id), isOn(order)]);
  const done = Boolean(doc?.answeredAt);
  return {
    delivered: order.deliveryStatus === 'delivered',
    on,
    canSend: on && !done && isRateable(order),
    sentAt: doc?.sentAt || null,
    emailedAt: doc?.emailedAt || null,
    rating: done ? ratingView(doc, viewer) : null,
    scores,
    scoreWaiting: waiting,
  };
}

const share = (n, total) => (total ? Math.round((n / total) * 100) : null);
const average = (list) => (list.length ? Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10 : null);
const tally = (keys, values) => Object.fromEntries(keys.map((k) => [k, values.filter((v) => v === k).length]));

/** Pure: the figures of the ratings page. A cancelled courier part counts for nothing. */
export function summarize(rows) {
  const parts = rows.filter((r) => !r.voided).map((r) => r.courierPart || {});
  const of = (list, key) => list.map((r) => r[key]).filter((v) => v !== undefined && v !== null);
  const called = of(parts, 'called');
  const onTime = of(parts, 'onTime');
  const reasons = parts.flatMap((p) => p.reasons || []);
  const stars = (list) => ({ average: average(list), count: list.length, spread: Object.fromEntries([5, 4, 3, 2, 1].map((n) => [n, list.filter((v) => v === n).length])) });
  return {
    count: rows.length,
    overall: stars(of(rows, 'overall')),
    courier: stars(of(parts, 'stars')),
    calledRate: share(called.filter((v) => v === 'yes').length, called.length),
    onTimeRate: share(onTime.filter((v) => v === 'yes').length, onTime.length),
    choices: Object.fromEntries(Object.entries(RATING_CHOICES).map(([key, options]) => [key, tally(options, of(COURIER_QUESTIONS.includes(key) ? parts : rows, key))])),
    reasons: tally([...new Set([...COURIER_REASONS.bad, ...COURIER_REASONS.good])], reasons),
  };
}

/** The «التقييمات» page, and one courier's figures on his page. */
export async function ratingsPage({ days, courier, test }, { skip, limit }, viewer) {
  const from = new Date(Date.now() - days * DAY_MS);
  const scope = test === 'only' ? { isTest: true } : { isTest: { $ne: true } };
  const query = { ...scope, answeredAt: { $gte: from }, ...(courier ? { courier } : {}) };
  const deliveredQuery = { ...scope, deliveryStatus: 'delivered', deliveredAt: { $gte: from }, ...(courier ? { assignedTo: courier } : {}) };
  const [rows, items, total, delivered, scores, settings] = await Promise.all([
    OrderRating.find(query).sort({ answeredAt: -1 }).limit(MAX_ROWS).select('order overall shoe size packaging ordering again courierPart voided').lean(),
    withNames(OrderRating.find(query)).sort({ answeredAt: -1 }).skip(skip).limit(limit).populate('order', 'easyOrdersShortId easyOrdersId customer.name').lean(),
    OrderRating.countDocuments(query),
    Order.find(deliveredQuery).sort({ deliveredAt: -1 }).limit(MAX_ROWS).select('easyOrdersShortId easyOrdersId customer.name deliveredAt').lean(),
    viewer.can('orders') ? listScores({ ...scope, scoredAt: { $gte: from }, ...(courier ? { courier } : {}) }) : null,
    getRatingSettings(),
  ]);

  // Delivered in the period and not rated yet, with the state of the link.
  const links = new Map((await OrderRating.find({ order: { $in: delivered.map((o) => o._id) } }).select('order sentAt emailedAt answeredAt').lean()).map((r) => [String(r.order), r]));
  const unrated = delivered.filter((o) => !links.get(String(o._id))?.answeredAt);

  // Both sides rated each other badly on the same order: the owner should hear both.
  const bad = scores ? await listScores({ order: { $in: items.map((r) => r.order?._id) }, 'score.stars': { $lte: BAD_STARS }, voided: { $ne: true } }) : [];
  const badOrders = new Set(bad.map((s) => String(s.order?._id)));
  const both = (r) => !r.voided && r.courierPart?.stars <= BAD_STARS && badOrders.has(String(r.order?._id));

  return {
    settings,
    summary: summarize(rows),
    items: items.map((r) => ({ ...ratingView(r, viewer), bothBad: both(r) })),
    total,
    scores,
    unrated: {
      count: unrated.length,
      items: unrated.slice(0, 50).map((o) => ({ ...o, sentAt: links.get(String(o._id))?.sentAt || null, emailedAt: links.get(String(o._id))?.emailedAt || null })),
    },
  };
}

/** The couriers' ratings of one customer, for his page. */
export const scoresOfCustomer = (phoneNormalized) => (phoneNormalized ? listScores({ phoneNormalized, ...testScope(null) }) : []);

export async function correctCourierPart(admin, id, change) {
  await correctRating({ Model: OrderRating, part: 'courierPart', fields: ['stars', 'reasons', 'called', 'onTime'], answeredField: 'answeredAt', admin, id, change });
}
