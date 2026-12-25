import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Outbox of customer status emails (phase 1a feature 1).
 *
 * One document per order + EasyOrders status: `dedupeKey` is unique, so the
 * same status never produces a second email, whichever path (poll, webhook,
 * our own push) saw the change first. No address or name is stored here:
 * they are read from the order at send time.
 *
 * States: pending → sending → sent | skipped | failed | expired | unknown.
 * "unknown" = a send was claimed and its run died; it is never retried, so a
 * customer can never get the same email twice. Kept 90 days (TTL).
 */
export const CUSTOMER_EMAIL_STATES = Object.freeze(['pending', 'sending', 'sent', 'skipped', 'failed', 'expired', 'unknown']);
export const CUSTOMER_EMAIL_RETENTION_DAYS = 90;

const customerEmailSchema = new mongoose.Schema(
  {
    order: { type: ObjectId, ref: 'Order', default: null, required: [function needsOrder() { return !this.complaint; }, 'order is required'] },
    /** Feature 4: about a complaint; `message` = the answer it carries. Goes to the email left in the complaint. */
    complaint: { type: ObjectId, ref: 'Complaint', default: null },
    message: { type: ObjectId, ref: 'ComplaintMessage', default: null },
    status: { type: String, required: true, maxlength: 60 },
    /** Feature 2-4: an answer to an exchange request goes to the email written in it. */
    request: { type: ObjectId, ref: 'ExchangeRequest', default: null },
    /** Phase 4: what this edit changed. */
    edit: { type: ObjectId, ref: 'OrderEdit', default: null },
    dedupeKey: { type: String, required: true, maxlength: 200 },
    state: { type: String, enum: CUSTOMER_EMAIL_STATES, default: 'pending' },
    // Mode at send time (test = sent to the test inbox only).
    mode: { type: String, enum: ['test', 'live'] },
    reason: { type: String, maxlength: 60 },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: () => new Date() },
    lockedUntil: { type: Date, default: null },
    sentAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

customerEmailSchema.index({ dedupeKey: 1 }, { unique: true });
customerEmailSchema.index({ state: 1, nextAttemptAt: 1 });
customerEmailSchema.index({ order: 1, createdAt: -1 });
customerEmailSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const CustomerEmail = mongoose.models.CustomerEmail || mongoose.model('CustomerEmail', customerEmailSchema);
