import { NOT_TEST, Order } from '../models/Order.js';
import { BlacklistEntry } from '../models/BlacklistEntry.js';
import { CustomerScore } from '../models/CustomerScore.js';
import { BAD_STARS } from '../constants/ratings.js';

/**
 * Delivery record of a customer (by normalized phone) built from Solita's own
 * orders: how many earlier orders were delivered, returned or refused, and a
 * risk level for the order being looked at. Test orders never count.
 *
 *   level: 'new'      no earlier orders
 *          'unknown'  earlier orders exist but none has a final outcome yet
 *          'good'     delivered before, never refused
 *          'moderate' at least one refusal / return, rate still decent
 *          'high'     repeated refusals or a poor rate
 *
 * Feature 3: what couriers said about him counts too. One bad rating is at
 * least 'moderate'; two or more with an average of 2.5 or less is 'high'.
 * Good ratings never erase a refusal, and nothing here blacklists anyone.
 */

const REFUSED = ['returned', 'failed'];

/** Pure: turn counters (excluding the current order) into a verdict. */
export function classifyCustomer({ delivered = 0, refused = 0, cancelled = 0, open = 0 }, scores = { bad: 0, average: null }) {
  const previous = delivered + refused + cancelled + open;
  const decided = delivered + refused;
  const rate = decided > 0 ? delivered / decided : null;
  let level;
  if (previous === 0) level = 'new';
  else if (decided === 0) level = 'unknown';
  else if (refused >= 3 || (refused >= 2 && rate < 0.6) || (decided >= 3 && rate < 0.5)) level = 'high';
  else if (refused >= 1) level = 'moderate';
  else level = 'good';
  if (scores.bad >= 2 && scores.average <= 2.5) level = 'high';
  else if (scores.bad >= 1 && level !== 'high') level = 'moderate';
  return { level, previous, delivered, refused, cancelled, open, decided, rate: rate === null ? null : Math.round(rate * 100) };
}

/** Pure: the ratings that count for this order: other orders' ones, and test ratings only for a test order. */
export function scoresFor(order, rows) {
  const own = rows.filter((s) => String(s.order) !== String(order._id) && (order.isTest || !s.isTest));
  if (!own.length) return { count: 0, bad: 0, average: null, last: null };
  const stars = own.map((s) => s.score.stars);
  const { score, note, scoredAt } = own[0]; // newest first
  return {
    count: own.length,
    bad: stars.filter((n) => n <= BAD_STARS).length,
    average: Math.round((stars.reduce((a, b) => a + b, 0) / own.length) * 10) / 10,
    last: { stars: score.stars, reasons: score.reasons || [], note: note || '', at: scoredAt },
  };
}

function bucketOf(deliveryStatus) {
  if (deliveryStatus === 'delivered') return 'delivered';
  if (REFUSED.includes(deliveryStatus)) return 'refused';
  if (deliveryStatus === 'cancelled') return 'cancelled';
  return 'open';
}

/**
 * Adds `customerHistory` to each order (plain objects). One aggregate for all
 * phones on the page; the order itself is subtracted from its own phone.
 */
export async function attachCustomerHistory(orders) {
  const phones = [...new Set(orders.map((o) => o.customer?.phoneNormalized).filter(Boolean))];
  const byPhone = new Map();
  if (phones.length) {
    const rows = await Order.aggregate([
      { $match: { ...NOT_TEST, replacedBy: null, 'customer.phoneNormalized': { $in: phones } } },
      { $group: { _id: { phone: '$customer.phoneNormalized', status: '$deliveryStatus' }, n: { $sum: 1 } } },
    ]);
    for (const r of rows) {
      const c = byPhone.get(r._id.phone) || { delivered: 0, refused: 0, cancelled: 0, open: 0 };
      c[bucketOf(r._id.status)] += r.n;
      byPhone.set(r._id.phone, c);
    }
  }
  const blacklisted = new Set(
    phones.length ? (await BlacklistEntry.find({ active: true, phoneNormalized: { $in: phones } }).select('phoneNormalized').lean()).map((r) => r.phoneNormalized) : [],
  );
  const scores = new Map();
  if (phones.length) {
    const rows = await CustomerScore.find({ phoneNormalized: { $in: phones }, scoredAt: { $ne: null }, voided: { $ne: true } }).sort({ scoredAt: -1 }).select('order phoneNormalized isTest score note scoredAt').lean();
    for (const r of rows) scores.set(r.phoneNormalized, [...(scores.get(r.phoneNormalized) || []), r]);
  }
  for (const o of orders) {
    const phone = o.customer?.phoneNormalized;
    const all = (phone && byPhone.get(phone)) || { delivered: 0, refused: 0, cancelled: 0, open: 0 };
    const c = { ...all };
    if (!o.isTest && !o.replacedBy && phone) c[bucketOf(o.deliveryStatus)] = Math.max(0, c[bucketOf(o.deliveryStatus)] - 1);
    const courierScores = scoresFor(o, scores.get(phone) || []);
    o.customerHistory = classifyCustomer(c, courierScores);
    o.customerHistory.courierScores = courierScores;
    // Feature 2: the phone is on the blacklist (unjustified refusal before): a red warning, never a block.
    o.customerHistory.blacklisted = Boolean(phone && blacklisted.has(phone));
  }
  return orders;
}
