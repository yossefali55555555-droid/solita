import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * القائمة السودا (feature 2). A phone is added when a courier reports
 * «رفض الاستلام دون سبب»; a later order from the same phone shows a red
 * warning so the owner can call the customer. It never blocks an order.
 * Removing keeps the row (removedAt); one active row per phone.
 */
const blacklistEntrySchema = new mongoose.Schema(
  {
    phoneNormalized: { type: String, required: true, maxlength: 40 },
    reason: { type: String, maxlength: 300 },
    order: { type: ObjectId, ref: 'Order', default: null },
    addedBy: { type: ObjectId, ref: 'User', default: null },
    addedAt: { type: Date, required: true },
    active: { type: Boolean, default: true },
    removedAt: { type: Date, default: null },
    removedBy: { type: ObjectId, ref: 'User', default: null },
    removeReason: { type: String, maxlength: 500 },
  },
  { timestamps: true },
);

blacklistEntrySchema.index({ phoneNormalized: 1 }, { unique: true, partialFilterExpression: { active: true }, name: 'one_active_per_phone' });
blacklistEntrySchema.index({ active: 1, addedAt: -1 });

export const BlacklistEntry = mongoose.models.BlacklistEntry || mongoose.model('BlacklistEntry', blacklistEntrySchema);
