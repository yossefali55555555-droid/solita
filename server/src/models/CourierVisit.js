import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

export const VISIT_KINDS = Object.freeze(['delivered', 'partial', 'failed', 'exchange', 'exchange_refused', 'exchange_failed']);
/** Replaces `one_visit_per_order_courier_day` (feature 2-2); db:init drops the old one once this exists. */
export const VISIT_INDEX = 'one_visit_per_order_exchange_courier_day';

/**
 * One courier visit to a customer (feature 2): the courier earns the visit
 * fee (65 EGP by default, AppSetting "courier_fees") whatever the outcome.
 * A visit = an action at the door, after "start delivery" and a parcel scan.
 *
 * At most one visit per order (or exchange), courier and Cairo day (unique index), so a
 * rejected report sent again the same day never pays twice. The fee is a
 * snapshot: changing the setting later never changes old visits. Visits are
 * never deleted; an administrator may void one (with a reason).
 */
const courierVisitSchema = new mongoose.Schema(
  {
    courier: { type: ObjectId, ref: 'User', required: true },
    order: { type: ObjectId, ref: 'Order', required: true },
    // Feature 2-3: an exchange or return visit is its own paid visit, even on the day the order was delivered.
    exchange: { type: ObjectId, ref: 'Exchange', default: null },
    kind: { type: String, enum: VISIT_KINDS, required: true },
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // Cairo calendar day
    fee: { type: Number, required: true, min: 0, validate: { validator: Number.isInteger, message: 'Money must be integer piasters' } },
    at: { type: Date, required: true },
    voidedAt: { type: Date, default: null },
    voidedBy: { type: ObjectId, ref: 'User', default: null },
    voidReason: { type: String, maxlength: 500 },
  },
  { timestamps: true },
);

courierVisitSchema.index({ order: 1, courier: 1, day: 1, exchange: 1 }, { unique: true, name: VISIT_INDEX });
courierVisitSchema.index({ courier: 1, at: -1 });

export const CourierVisit = mongoose.models.CourierVisit || mongoose.model('CourierVisit', courierVisitSchema);
