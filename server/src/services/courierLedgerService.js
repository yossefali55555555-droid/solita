import mongoose from 'mongoose';
import { notify } from './notificationService.js';
import { AppSetting, CashRemittance, CourierPayout, CourierVisit, CourierWeek, DeliveryReview, Exchange, User } from '../models/index.js';
import { conflict, isDuplicateKeyError, notFound, unprocessable } from '../utils/errors.js';
import { cairoDay, cairoMidnight, courierWeekOf } from '../utils/cairoTime.js';
import { logger } from '../utils/logger.js';
import { getCashResetAt } from './cashService.js';

/**
 * Courier fees and balances (feature 2, owner decisions 2026-12-16).
 *
 *  - Every visit at the customer's door earns the courier the visit fee
 *    (65 EGP by default), whatever the outcome. One visit per order,
 *    courier and Cairo day.
 *  - One running balance per courier, seen from the courier's side:
 *        balance = fees − cash collected + cash handed over − payouts
 *    positive = Solita owes him, negative = he owes Solita.
 *  - The week closes Thursday 23:59 Cairo. A positive closing balance is
 *    "owed, not paid" until the owner records a payout; negative movement
 *    before that payout eats into it. The new week is shown from zero.
 *
 * Test orders never count. Everything before the ledger start (the first
 * time the ledger was read) or before a cash-page reset is ignored.
 */

const SETTINGS_KEY = 'courier_fees';
const WEEKS_KEY = 'courier_weeks';
export const DEFAULT_VISIT_FEE = 6500; // 65 EGP
export const MAX_FEE = 100_000; // 1,000 EGP: a typo guard
const HANDED_STATUSES = ['received', 'reconciled', 'discrepancy'];
const MAX_WEEKS_PER_RUN = 8;

const asId = (v) => new mongoose.Types.ObjectId(String(v));

// ---------------------------------------------------------------- settings

function startOfToday() {
  const [y, m, d] = cairoDay().split('-').map(Number);
  return cairoMidnight(y, m, d);
}

/** db:init: the courier ledger starts now (the deploy), unless it already started. */
export async function ensureLedgerStart(now = new Date()) {
  await AppSetting.updateOne({ key: SETTINGS_KEY, ledgerStartAt: null }, { $set: { ledgerStartAt: now } }, { upsert: true }).catch((err) => {
    if (!isDuplicateKeyError(err)) throw err;
  });
}

/**
 * { visitFee, freeShippingFee, ledgerStartAt } in piasters. `npm run db:init` creates the row (ledger start =
 * that moment); if it is missing, it is created here with the start of today (Cairo), so the first visits
 * of the day are never left out.
 */
export async function getCourierFees() {
  let doc = await AppSetting.findOne({ key: SETTINGS_KEY }).lean();
  if (!doc?.ledgerStartAt) {
    try {
      doc = await AppSetting.findOneAndUpdate(
        { key: SETTINGS_KEY, ledgerStartAt: null },
        { $set: { ledgerStartAt: startOfToday() } },
        { upsert: true, returnDocument: 'after' },
      ).lean();
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
    }
    doc = await AppSetting.findOne({ key: SETTINGS_KEY }).lean();
  }
  return {
    visitFee: Number.isInteger(doc?.visitFee) ? doc.visitFee : DEFAULT_VISIT_FEE,
    freeShippingFee: Number.isInteger(doc?.freeShippingFee) ? doc.freeShippingFee : DEFAULT_VISIT_FEE,
    ledgerStartAt: doc?.ledgerStartAt || new Date(),
  };
}

export async function updateCourierFees({ visitFee, freeShippingFee }) {
  const set = {};
  if (visitFee !== undefined) set.visitFee = visitFee;
  if (freeShippingFee !== undefined) set.freeShippingFee = freeShippingFee;
  for (const v of Object.values(set)) {
    if (!Number.isInteger(v) || v < 0 || v > MAX_FEE) throw unprocessable('المبلغ غير صالح', 'INVALID_FEE');
  }
  await getCourierFees(); // the row (and the ledger start) exists first
  await AppSetting.updateOne({ key: SETTINGS_KEY }, { $set: set });
  return getCourierFees();
}

/**
 * The extra delivery fee charged to a customer (exchange for another reason, double
 * shipping after a no-show): the order's own shipping, or the free-shipping fee.
 */
export function extraShippingFee(order, fees) {
  return order.shippingFee > 0 ? order.shippingFee : fees.freeShippingFee;
}

// ---------------------------------------------------------------- visits

/**
 * Record a visit (idempotent per order or exchange + courier + Cairo day). Never throws:
 * the courier's action already happened, a ledger problem must not undo it.
 * Returns the visit, or null when this visit was already counted today.
 */
export async function recordVisit({ courier, order, kind, exchange = null, at = new Date() }) {
  try {
    const { visitFee } = await getCourierFees();
    return await CourierVisit.create({ courier: courier._id, order: order._id, exchange, kind, day: cairoDay(at), fee: visitFee, at });
  } catch (err) {
    if (!isDuplicateKeyError(err)) logger.error('Could not record a courier visit', { order: String(order._id), error: err.message });
    return null;
  }
}

export async function voidVisit(admin, visitId, reason) {
  const visit = await CourierVisit.findById(visitId).lean();
  if (!visit) throw notFound('الزيارة غير موجودة');
  const res = await CourierVisit.updateOne({ _id: visitId, voidedAt: null }, { $set: { voidedAt: new Date(), voidedBy: admin._id, voidReason: reason } });
  if (!res.modifiedCount) throw conflict('أُلغي أجر هذه الزيارة بالفعل', 'ALREADY_VOIDED');
  return CourierVisit.findById(visitId).lean();
}

// ---------------------------------------------------------------- ledger sums

async function ledgerStart() {
  const [{ ledgerStartAt }, resetAt] = await Promise.all([getCourierFees(), getCashResetAt()]);
  return resetAt && resetAt > ledgerStartAt ? resetAt : ledgerStartAt;
}

const notTestOrder = [
  { $lookup: { from: 'orders', localField: 'order', foreignField: '_id', as: 'o', pipeline: [{ $project: { isTest: 1 } }] } },
  { $match: { 'o.isTest': { $ne: true } } },
];

/** Totals for one courier inside [from, to]. */
export async function ledgerSums(courierId, from, to) {
  const courier = asId(courierId);
  const range = { $gte: from, $lte: to };
  const [visits, collected, handed, payouts, exchanged] = await Promise.all([
    CourierVisit.aggregate([
      { $match: { courier, voidedAt: null, at: range } },
      // The order's payment decides who holds the visit fee: on an online-paid order the customer paid us, so the fee is «معانا».
      { $lookup: { from: 'orders', localField: 'order', foreignField: '_id', as: 'o', pipeline: [{ $project: { isTest: 1, 'cod.isCod': 1, paymentStatus: 1 } }] } },
      { $match: { 'o.isTest': { $ne: true } } },
      { $unwind: { path: '$o', preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: null,
          fees: { $sum: '$fee' },
          n: { $sum: 1 },
          feesOnline: { $sum: { $cond: [{ $or: [{ $ne: ['$o.cod.isCod', true] }, { $in: ['$o.paymentStatus', ['paid', 'refunded']] }] }, '$fee', 0] } },
        },
      },
    ]),
    DeliveryReview.aggregate([
      { $match: { courier, status: { $in: ['pending', 'approved'] }, submittedAt: range, collectedAmount: { $gt: 0 } } },
      ...notTestOrder,
      { $group: { _id: null, amount: { $sum: '$collectedAmount' } } },
    ]),
    CashRemittance.aggregate([
      { $match: { courier, status: { $in: HANDED_STATUSES }, receivedAt: range } },
      {
        $project: {
          // A difference the owner settled or waived counts as handed over; a "deducted" one stays in the balance.
          amount: {
            $subtract: [
              { $ifNull: ['$verifiedAmount', { $ifNull: ['$handedOverAmount', 0] }] },
              { $cond: [{ $in: ['$resolution.kind', ['settled', 'waived']] }, { $ifNull: ['$difference', 0] }, 0] },
            ],
          },
        },
      },
      { $group: { _id: null, amount: { $sum: '$amount' } } },
    ]),
    CourierPayout.aggregate([{ $match: { courier, at: range } }, { $group: { _id: null, amount: { $sum: '$amount' } } }]),
    // Feature 2-3: cash at an exchange, signed (negative = he paid the customer). A rejected report counts for nothing.
    Exchange.aggregate([
      { $match: { isTest: { $ne: true }, 'reports.courier': courier } },
      { $unwind: '$reports' },
      { $match: { 'reports.courier': courier, 'reports.status': { $in: ['pending', 'approved'] }, 'reports.at': range, 'reports.amount': { $ne: 0 } } },
      {
        $group: {
          _id: null,
          net: { $sum: '$reports.amount' },
          paid: { $sum: { $cond: [{ $lt: ['$reports.amount', 0] }, { $multiply: ['$reports.amount', -1] }, 0] } },
        },
      },
    ]),
  ]);
  const out = {
    visits: visits[0]?.n || 0,
    fees: visits[0]?.fees || 0,
    feesOnline: visits[0]?.feesOnline || 0,
    collected: (collected[0]?.amount || 0) + (exchanged[0]?.net || 0), // cash from customers minus cash paid to them
    paidToCustomers: exchanged[0]?.paid || 0,
    handedOver: handed[0]?.amount || 0,
    payouts: payouts[0]?.amount || 0,
  };
  out.movement = out.fees - out.collected + out.handedOver - out.payouts;
  return out;
}

async function balanceUntil(courierId, until, start) {
  if (until < start) return 0;
  return (await ledgerSums(courierId, start, until)).movement;
}

// ---------------------------------------------------------------- position (screens)

function weekStatus(week, unpaidNow) {
  if (week.paidAt) return 'paid';
  if (week.payable <= 0) return 'none';
  return unpaidNow > 0 ? 'unpaid' : 'offset';
}

/**
 * Everything the courier's «رصيدي» page and the owner's courier page show:
 *   balance  the running balance (positive = owed to the courier)
 *   unpaid   owed from closed weeks and not paid yet (what «دفعت له» pays)
 *   week     the current week as shown from zero (balance − unpaid)
 */
export async function courierPosition(courierId, now = new Date()) {
  const start = await ledgerStart();
  const current = courierWeekOf(now);
  const [all, thisWeek, lastWeek, weeks, recentPayouts] = await Promise.all([
    ledgerSums(courierId, start, now),
    ledgerSums(courierId, current.start > start ? current.start : start, now),
    CourierWeek.findOne({ courier: courierId, end: { $gte: start } }).sort({ end: -1 }).lean(),
    CourierWeek.find({ courier: courierId, end: { $gte: start } }).sort({ end: -1 }).limit(26).lean(),
    CourierPayout.find({ courier: courierId, at: { $gte: start } }).sort({ at: -1 }).limit(20).populate('by', 'name').lean(),
  ]);
  const balance = all.movement;
  let owedAtClose = 0;
  if (lastWeek && lastWeek.closingBalance > 0) {
    const paidSince = recentPayouts.filter((p) => p.at > lastWeek.end).reduce((a, p) => a + p.amount, 0);
    owedAtClose = Math.max(0, lastWeek.closingBalance - paidSince);
  }
  const unpaid = Math.min(owedAtClose, Math.max(0, balance));
  return {
    balance,
    // Where the balance comes from (owner, 2026-12-16): the cash in his hand vs. what we hold for him.
    parts: {
      inHand: all.collected - all.handedOver, // collected from customers, not handed over yet
      owed: all.fees - all.payouts, // his visit fees we have not paid yet
      feesOnline: all.feesOnline, // part of his fees from online-paid orders (that money is with us)
      fees: all.fees,
      collected: all.collected,
      paidToCustomers: all.paidToCustomers, // already taken off `collected`
      handedOver: all.handedOver,
      payouts: all.payouts,
    },
    unpaid,
    week: { label: current.label, start: current.start, end: current.end, shown: balance - unpaid, ...thisWeek },
    weeks: weeks.map((w) => ({ ...w, status: weekStatus(w, unpaid) })),
    payouts: recentPayouts.map((p) => ({ _id: p._id, amount: p.amount, note: p.note, at: p.at, by: p.by?.name || '' })),
    since: start,
  };
}

/** One line per courier for the cash page. */
export async function allCourierPositions(now = new Date()) {
  const couriers = await User.find({ role: 'courier' }).select('name isActive').sort({ name: 1 }).lean();
  const out = [];
  for (const c of couriers) {
    const p = await courierPosition(c._id, now);
    if (!c.isActive && !p.balance && !p.week.visits) continue;
    out.push({ courier: { _id: c._id, name: c.name, isActive: c.isActive }, balance: p.balance, unpaid: p.unpaid, week: p.week });
  }
  return out;
}

export async function listVisits(courierId, { limit = 100 } = {}) {
  const start = await ledgerStart();
  return CourierVisit.find({ courier: courierId, at: { $gte: start } })
    .sort({ at: -1 })
    .limit(Math.min(limit, 200))
    .populate('order', 'easyOrdersShortId easyOrdersId isTest')
    .populate('exchange', 'kind seq settledAmount')
    .populate('voidedBy', 'name')
    .lean();
}

// ---------------------------------------------------------------- payouts

/**
 * «دفعت له»: the owner paid the courier. `expectBalance` is the balance the
 * screen showed (compare-and-set: refused if anything moved meanwhile).
 * The amount may not exceed what Solita owes him right now.
 */
export async function recordPayout(admin, courierId, { amount, note, expectBalance }) {
  const courier = await User.findOne({ _id: courierId, role: 'courier' }).select('name').lean();
  if (!courier) throw notFound('المندوب غير موجود');
  const position = await courierPosition(courierId);
  if (expectBalance !== undefined && expectBalance !== position.balance) {
    throw conflict('تغيّر رصيد المندوب منذ فتح الصفحة. حدّث الصفحة وراجع المبلغ.', 'BALANCE_CHANGED', { balance: position.balance });
  }
  if (!Number.isInteger(amount) || amount < 1) throw unprocessable('اكتب المبلغ المدفوع', 'INVALID_AMOUNT');
  if (amount > Math.max(0, position.balance)) {
    throw unprocessable('المبلغ أكبر من المستحق للمندوب الآن', 'PAYOUT_TOO_LARGE', { owed: Math.max(0, position.balance) });
  }
  const count = await CourierPayout.countDocuments({ courier: courierId });
  const now = new Date();
  let payout;
  try {
    // Two clicks at once compute the same key: the unique index lets only one through.
    payout = await CourierPayout.create({ courier: courierId, amount, note, by: admin._id, at: now, key: `payout:${courierId}:${count + 1}` });
  } catch (err) {
    if (isDuplicateKeyError(err)) throw conflict('سُجّل دفع لهذا المندوب للتو. حدّث الصفحة.', 'DUPLICATE_PAYOUT');
    throw err;
  }
  await CourierWeek.updateMany({ courier: courierId, payable: { $gt: 0 }, paidAt: null, end: { $lt: now } }, { $set: { paidAt: now, payout: payout._id } });
  await notify(courierId, 'courier_paid', `دفعنا لك ${(amount / 100).toLocaleString('en-US')} ج.م من مستحقاتك`);
  return { payout: payout.toObject(), courier, position: await courierPosition(courierId) };
}

// ---------------------------------------------------------------- weekly close (background job)

/** Close every courier week that ended (Thursday 23:59 Cairo) and is not closed yet. Safe to run often. */
export async function closeDueWeeks(now = new Date()) {
  const target = new Date(courierWeekOf(now).start.getTime() - 1); // end of the last finished week
  const state = await AppSetting.findOne({ key: WEEKS_KEY }).lean();
  if (state?.lastWeekEnd && state.lastWeekEnd >= target) return { closed: 0 };
  const start = await ledgerStart();
  if (start > target) {
    await AppSetting.updateOne({ key: WEEKS_KEY }, { $set: { lastWeekEnd: target } }, { upsert: true });
    return { closed: 0 };
  }
  const couriers = await User.find({ role: 'courier' }).select('_id').lean();
  let closed = 0;
  let behind = false;
  for (const { _id } of couriers) {
    const last = await CourierWeek.findOne({ courier: _id }).sort({ end: -1 }).lean();
    let from = last && last.end >= start ? new Date(last.end.getTime() + 1) : start;
    for (let i = 0; i < MAX_WEEKS_PER_RUN && from <= target; i += 1) {
      const w = courierWeekOf(from);
      const opening = await balanceUntil(_id, new Date(w.start.getTime() - 1), start);
      const sums = await ledgerSums(_id, w.start > start ? w.start : start, w.end);
      from = new Date(w.end.getTime() + 1);
      if (!opening && !sums.visits && !sums.collected && !sums.handedOver && !sums.payouts) continue;
      const closingBalance = opening + sums.movement;
      try {
        await CourierWeek.create({
          courier: _id,
          label: w.label,
          start: w.start,
          end: w.end,
          visits: sums.visits,
          fees: sums.fees,
          collected: sums.collected,
          handedOver: sums.handedOver,
          payouts: sums.payouts,
          openingBalance: opening,
          closingBalance,
          payable: Math.max(0, closingBalance),
        });
        closed += 1;
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err; // another run closed it first
      }
    }
    if (from <= target) behind = true; // more than MAX_WEEKS_PER_RUN to close: the next run goes on
  }
  if (!behind) await AppSetting.updateOne({ key: WEEKS_KEY }, { $set: { lastWeekEnd: target } }, { upsert: true });
  return { closed };
}
