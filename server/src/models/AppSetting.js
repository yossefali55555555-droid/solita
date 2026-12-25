import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Small application-wide settings documents, one per `key`.
 *
 * key "cash": `resetAt` is the cash-page reset marker. Cash figures on the
 * admin cash page only count deliveries and remittances after it. Nothing is
 * deleted, so clearing the marker brings the old figures back.
 *
 * key "finance": the same kind of marker for the profits & expenses page.
 */
const appSettingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, maxlength: 100 },
    resetAt: { type: Date, default: null },
    resetBy: { type: ObjectId, ref: 'User', default: null },
    // key "ticket_digest": the Cairo day (YYYY-MM-DD) of the last end-of-day ticket email, so a retried cron never sends it twice.
    lastDigestDate: { type: String, default: null },
    // key "courier_fees" (feature 2): the courier's visit fee and the extra-shipping fee used when an
    // order had free shipping, both integer piasters (null = the 65 EGP default). `ledgerStartAt` = the
    // moment courier balances start counting (set once, the first time the ledger is read).
    visitFee: { type: Number, default: null },
    freeShippingFee: { type: Number, default: null },
    ledgerStartAt: { type: Date, default: null },
    // key "courier_weeks": the end of the last courier week the background job closed.
    lastWeekEnd: { type: Date, default: null },
    // key "ratings" (feature 3): the owner's two switches. Off = only test orders use the feature.
    customerRatings: { type: Boolean, default: false },
    courierScores: { type: Boolean, default: false },
    // key "complaints" (feature 4): the customer's page on the store. Off = only a test order can send one.
    customerPage: { type: Boolean, default: false },
    // key "notifications" (phase 3): an order of this value (piasters) or more rings on its own; only orders after `startedAt` are chased for a confirmation.
    bigOrder: { type: Number, default: null },
    startedAt: { type: Date, default: null },
    // key "stock" (phase 5): returns before `startedAt` are not asked about. `outOfStock` = the sizes that were at zero at the last look.
    // key "work_notices" (phase 6): only what happened after `startedAt` rings.
    outOfStock: { type: [String], default: undefined },
    checkedAt: { type: Date, default: null },
    // key "shipping_fees" (phase 4): the delivery fee of each governorate, integer piasters.
    fees: { type: [new mongoose.Schema({ government: { type: String, maxlength: 120 }, fee: { type: Number } }, { _id: false })], default: undefined },
  },
  { timestamps: true },
);

appSettingSchema.index({ key: 1 }, { unique: true });

export const AppSetting = mongoose.models.AppSetting || mongoose.model('AppSetting', appSettingSchema);
