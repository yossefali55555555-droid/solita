import mongoose from 'mongoose';
import { REMITTANCE_STATUSES } from '../constants/statuses.js';

const { ObjectId } = mongoose.Schema.Types;

const intMoney = {
  type: Number,
  validate: { validator: (v) => v === null || v === undefined || Number.isInteger(v), message: 'Money must be integer piasters' },
};

/**
 * Cash handed over by a courier for a set of delivered COD orders.
 * Delivery completion alone never marks cash as handed over.
 */
const cashRemittanceSchema = new mongoose.Schema(
  {
    courier: { type: ObjectId, ref: 'User', required: true },
    orders: [{ type: ObjectId, ref: 'Order', required: true }],
    // Feature 2-3: exchanges settled here too, with their signed amounts (negative = he paid the customer).
    exchanges: [{ type: ObjectId, ref: 'Exchange' }],
    exchangeAmounts: [{ type: Number }],
    expectedAmount: { ...intMoney, required: true },
    declaredAmount: { ...intMoney, default: null }, // courier declaration
    handedOverAmount: { ...intMoney, default: null }, // actual cash received by admin
    verifiedAmount: { ...intMoney, default: null },
    difference: { ...intMoney, default: null }, // verified (or handed over) - expected
    status: { type: String, enum: REMITTANCE_STATUSES, default: 'declared' },
    createdBy: { type: ObjectId, ref: 'User', required: true },
    receivedBy: { type: ObjectId, ref: 'User', default: null },
    receivedAt: { type: Date, default: null },
    verifiedBy: { type: ObjectId, ref: 'User', default: null },
    reconciledAt: { type: Date, default: null },
    cancelledBy: { type: ObjectId, ref: 'User', default: null },
    cancelledAt: { type: Date, default: null },
    // How a difference found in the final review was closed. Cleared when the review is redone or reopened.
    resolution: {
      kind: { type: String, enum: ['settled', 'deducted', 'waived'], default: null },
      note: { type: String, maxlength: 500 },
      by: { type: ObjectId, ref: 'User', default: null },
      at: { type: Date, default: null },
    },
    // Each order's expected amount when the settlement was made (same order as `orders`), to spot later changes.
    orderAmounts: [{ type: Number }],
    notes: { type: String, maxlength: 2000 },
  },
  { timestamps: true },
);

cashRemittanceSchema.index({ courier: 1, createdAt: -1 });
cashRemittanceSchema.index({ status: 1, createdAt: -1 });
cashRemittanceSchema.index({ orders: 1 });

export const CashRemittance =
  mongoose.models.CashRemittance || mongoose.model('CashRemittance', cashRemittanceSchema);
