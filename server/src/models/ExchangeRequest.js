import mongoose from 'mongoose';
import { EXCHANGE_KINDS, EXCHANGE_REASONS, EXCHANGE_REQUEST_STATUSES } from '../constants/exchanges.js';

const { ObjectId } = mongoose.Schema.Types;

const isInt = { validator: Number.isInteger, message: 'Money must be integer piasters' };
const money = { type: Number, default: 0, validate: isInt };
const shoe = { name: { type: String, maxlength: 300 }, size: { type: String, maxlength: 100 }, price: money };

/**
 * Feature 2-4: an exchange or a return the customer asked for on the
 * storefront. It changes nothing by itself: a supervisor approves it (which
 * creates the Exchange) or rejects it. `shown` is the money the customer saw;
 * the server works it out again at the approval.
 */
const exchangeRequestSchema = new mongoose.Schema(
  {
    order: { type: ObjectId, ref: 'Order', required: true },
    kind: { type: String, enum: EXCHANGE_KINDS, required: true },
    reason: { type: String, enum: EXCHANGE_REASONS, required: true },
    note: { type: String, maxlength: 500 },
    /** Where we answer him. May differ from the order's email; the supervisor is told. */
    email: { type: String, required: true, maxlength: 254 },
    emailDiffers: { type: Boolean, default: false },
    /** The WhatsApp number we follow up on. May differ from the order's too. */
    phone: { type: String, required: true, maxlength: 20 },
    phoneDiffers: { type: Boolean, default: false },
    pairs: [{ _id: false, ref: { type: String, required: true, match: /^[PE]\d{1,3}$/ }, productId: String, variantId: String, old: shoe, fresh: shoe, difference: money }],
    shown: { difference: money, fee: money, returnValue: money, shippingRefund: money, amount: money, refundAmount: money },
    photos: [{ type: ObjectId, ref: 'OrderPhoto' }],

    status: { type: String, enum: EXCHANGE_REQUEST_STATUSES, default: 'pending' },
    /** True while it waits for an answer: one per order. */
    open: { type: Boolean, default: true },
    /** Copy of the order's test flag (kept in step by setTestFlag). */
    isTest: { type: Boolean, default: false },
    lockedUntil: { type: Date, default: null }, // an approval is being saved
    decidedBy: { type: ObjectId, ref: 'User', default: null },
    decidedAt: { type: Date, default: null },
    rejectionReason: { type: String, maxlength: 1000 }, // the customer reads it
    exchange: { type: ObjectId, ref: 'Exchange', default: null },
  },
  { timestamps: true },
);

exchangeRequestSchema.index({ order: 1, createdAt: -1 });
exchangeRequestSchema.index({ order: 1 }, { unique: true, partialFilterExpression: { open: true }, name: 'one_open_request_per_order' });
exchangeRequestSchema.index({ status: 1, createdAt: 1 });

export const ExchangeRequest = mongoose.models.ExchangeRequest || mongoose.model('ExchangeRequest', exchangeRequestSchema);
