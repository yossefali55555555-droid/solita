import { AppSetting, CustomerScore, Order, OrderRating } from '../models/index.js';
import { BAD_STARS, COURIER_TIPS, TIP_RULES, VISIT_TIPS } from '../constants/ratings.js';
import { conflict, notFound } from '../utils/errors.js';
import { cairoDay } from '../utils/cairoTime.js';
import { logger } from '../utils/logger.js';
import { orderLabelNumber } from './labelService.js';
import { admins, notify, tell } from './notificationService.js';
import { correctRating } from './ratingCorrectionService.js';

/**
 * Feature 3: the courier rates the customer after a visit where they met.
 * The visit itself never waits; the next order does. The courier never sees
 * a rating, neither his own nor a customer's: only short ready-made advice.
 */

const SETTINGS_KEY = 'ratings';
const DAY_MS = 86_400_000;
const NOT_VOID = { voided: { $ne: true } };

/** The owner's switches. While one is off, only test orders use that side. */
export async function getRatingSettings() {
  const doc = await AppSetting.findOne({ key: SETTINGS_KEY }).lean();
  return { customerRatings: Boolean(doc?.customerRatings), courierScores: Boolean(doc?.courierScores) };
}

export async function updateRatingSettings(changes) {
  await AppSetting.updateOne({ key: SETTINGS_KEY }, { $set: changes }, { upsert: true });
  return getRatingSettings();
}

/** Tell the administrator that a rating needs his eye. `stars` = a customer's rating; a bad one rings. */
export async function notifyAdmins(message, order, { stars, now } = {}) {
  const users = await admins();
  if (stars <= BAD_STARS) {
    await tell({ users, type: 'bad_rating', data: { number: orderLabelNumber(order), stars }, message: message.slice(0, 500), key: `bad_rating:${order._id}`, order: order._id, url: `/admin/orders/${order._id}`, silent: Boolean(order.isTest), now });
  } else await Promise.all(users.map((a) => notify(a._id, 'rating_received', message.slice(0, 500), order?._id)));
}

// ---------------------------------------------------------------- the courier

/**
 * After a visit where he met the customer: a rating now waits for him. Once
 * per order (or exchange), courier and Cairo day. Never throws: the visit is
 * already saved, and a problem here must not undo it.
 */
export async function askForScore({ courier, orderId, exchange = null, at = new Date() }) {
  try {
    const order = await Order.findById(orderId).select('customer.phoneNormalized isTest').lean();
    if (!order.isTest && !(await getRatingSettings()).courierScores) return;
    await CustomerScore.updateOne(
      { order: orderId, courier: courier._id, day: cairoDay(at), exchange },
      { $setOnInsert: { at, isTest: Boolean(order.isTest), phoneNormalized: order.customer?.phoneNormalized || '' } },
      { upsert: true },
    );
  } catch (err) {
    logger.warn('Could not ask the courier for a rating', { order: String(orderId), error: err.message });
  }
}

/** The oldest rating he still owes, or null. */
export async function pendingScore(courier) {
  const query = { courier: courier._id, scoredAt: null };
  let doc = await CustomerScore.findOne(query).sort({ at: 1 }).lean();
  // Switched off again: only a test order may still wait.
  if (doc && !doc.isTest && !(await getRatingSettings()).courierScores) doc = await CustomerScore.findOne({ ...query, isTest: true }).sort({ at: 1 }).lean();
  if (!doc) return null;
  const order = await Order.findById(doc.order).select('easyOrdersShortId easyOrdersId customer.name').lean();
  return { id: doc._id, number: order ? orderLabelNumber(order) : '', customer: order?.customer?.name || '', at: doc.at };
}

/** Called before he starts or reports anything. */
export async function assertNothingToRate(courier) {
  const waiting = await pendingScore(courier);
  if (waiting) throw conflict(`يُرجى تقييم العميل في الطلب رقم ${waiting.number} أولًا`, 'RATING_PENDING');
}

export async function submitScore(courier, id, { stars, reasons, note }) {
  const doc = await CustomerScore.findOneAndUpdate(
    { _id: id, courier: courier._id, scoredAt: null },
    { $set: { scoredAt: new Date(), score: { stars, reasons }, note: note || undefined } },
    { returnDocument: 'after' },
  ).lean();
  if (!doc) {
    if (await CustomerScore.exists({ _id: id, courier: courier._id })) throw conflict('تم تسجيل هذا التقييم من قبل', 'ALREADY_RATED');
    throw notFound('التقييم غير موجود');
  }
  if (stars <= BAD_STARS || note) {
    const order = await Order.findById(doc.order).select('easyOrdersShortId easyOrdersId').lean();
    await notifyAdmins(`تقييم من المندوب ${courier.name} للعميل في الطلب رقم ${order ? orderLabelNumber(order) : '؟'}: ${stars} من 5${note ? `. الملاحظة: ${note}` : ''}`, order);
  }
}

// ---------------------------------------------------------------- advice

/** One piece of advice on his weakest point, or null. It needs enough ratings that no customer can be told apart. */
export async function courierTip(courierId, now = Date.now()) {
  const rows = await OrderRating.find({ courier: courierId, answeredAt: { $gte: new Date(now - TIP_RULES.days * DAY_MS) }, isTest: { $ne: true }, ...NOT_VOID }).select('courierPart').limit(500).lean();
  if (rows.length < TIP_RULES.minRatings) return null;
  const times = Object.fromEntries(Object.keys(COURIER_TIPS).map((k) => [k, 0]));
  for (const { courierPart: p = {} } of rows) {
    if (p.called === 'no') times.not_called += 1;
    if (['late', 'very_late'].includes(p.onTime)) times.late += 1;
    if (p.stars <= BAD_STARS) for (const r of p.reasons || []) if (r in times) times[r] += 1;
  }
  const [worst] = Object.keys(times).sort((a, b) => times[b] - times[a]); // a stable sort keeps the priority order
  return times[worst] >= TIP_RULES.minTimes ? COURIER_TIPS[worst] : null;
}

/** Advice before a visit to a customer who once got a bad rating, or null. */
export async function visitTip(orderId) {
  const order = await Order.findById(orderId).select('customer.phoneNormalized isTest').lean();
  const phone = order?.customer?.phoneNormalized;
  if (!phone) return null;
  const last = await CustomerScore.findOne({ phoneNormalized: phone, 'score.stars': { $lte: BAD_STARS }, ...testScope(order), ...NOT_VOID }).sort({ scoredAt: -1 }).select('score').lean();
  if (!last) return null;
  const reason = Object.keys(VISIT_TIPS).find((r) => last.score.reasons.includes(r)) || 'other';
  return VISIT_TIPS[reason];
}

// ---------------------------------------------------------------- staff

/** Real orders never see a test rating; a test order sees both, so the owner can try the feature. */
export const testScope = (order) => (order?.isTest ? {} : { isTest: { $ne: true } });

const SCORE_FIELDS = 'order exchange courier at scoredAt score note voided original changes isTest';

/** Shape for staff screens: who, when, what, and what the administrator changed. */
export function scoreView(s) {
  return {
    _id: s._id,
    order: s.order,
    exchange: s.exchange,
    courier: s.courier ? { _id: s.courier._id, name: s.courier.name } : null,
    at: s.at,
    scoredAt: s.scoredAt,
    stars: s.score?.stars ?? null,
    reasons: s.score?.reasons || [],
    note: s.note || '',
    voided: Boolean(s.voided),
    original: s.original,
    changes: (s.changes || []).map((c) => ({ action: c.action, reason: c.reason, at: c.at, by: c.by?.name || '' })),
    isTest: Boolean(s.isTest),
  };
}

export async function listScores(query, { limit = 50 } = {}) {
  const rows = await CustomerScore.find({ ...query, scoredAt: query.scoredAt || { $ne: null } })
    .sort({ scoredAt: -1 })
    .limit(limit)
    .select(SCORE_FIELDS)
    .populate('courier', 'name')
    .populate('order', 'easyOrdersShortId easyOrdersId customer.name')
    .populate('changes.by', 'name')
    .lean();
  return rows.map(scoreView);
}

/** Has a courier not rated yet for this order? (shown on the order page) */
export const scoreWaiting = (orderId) => CustomerScore.exists({ order: orderId, scoredAt: null }).then(Boolean);

export async function correctScore(admin, id, change) {
  await correctRating({ Model: CustomerScore, part: 'score', fields: ['stars', 'reasons'], answeredField: 'scoredAt', admin, id, change });
}
