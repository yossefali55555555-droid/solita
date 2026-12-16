import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

const int = { type: Number, default: 0, validate: { validator: Number.isInteger, message: 'Money must be integer piasters' } };

/**
 * A closed courier week (Friday 00:00 → Thursday 23:59 Cairo), written once
 * by the background job and never deleted (the courier's history).
 *
 * Balance sign, from the courier's side (owner decision 2026-12-16):
 *   positive = Solita owes the courier (his visit fees),
 *   negative = the courier owes Solita (cash he collected).
 * `payable` = the positive closing balance, owed until the owner records a
 * payout; any negative movement before that payout eats into it.
 */
const courierWeekSchema = new mongoose.Schema(
  {
    courier: { type: ObjectId, ref: 'User', required: true },
    label: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // the Friday it starts (Cairo day)
    start: { type: Date, required: true },
    end: { type: Date, required: true },
    visits: { type: Number, default: 0 },
    fees: int,
    collected: int,
    handedOver: int,
    payouts: int,
    openingBalance: int,
    closingBalance: int,
    payable: int,
    paidAt: { type: Date, default: null },
    payout: { type: ObjectId, ref: 'CourierPayout', default: null },
  },
  { timestamps: true },
);

courierWeekSchema.index({ courier: 1, end: 1 }, { unique: true, name: 'one_week_per_courier' });
courierWeekSchema.index({ courier: 1, end: -1 });

export const CourierWeek = mongoose.models.CourierWeek || mongoose.model('CourierWeek', courierWeekSchema);
