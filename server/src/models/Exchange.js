import mongoose from 'mongoose';
import { EXCHANGE_FAILURE_REASONS, EXCHANGE_KINDS, EXCHANGE_REASONS, EXCHANGE_STATUSES } from '../constants/exchanges.js';

const { ObjectId } = mongoose.Schema.Types;

const isInt = { validator: Number.isInteger, message: 'Money must be integer piasters' };
const money = { type: Number, default: 0, validate: isInt };

/** One old shoe coming back and, for an exchange, the new shoe going out. All prices are snapshots. */
const pairSchema = new mongoose.Schema(
  {
    n: { type: Number, required: true, min: 1 }, // number on the labels (E1 / R1), continues across the order's exchanges
    ref: { type: String, required: true, match: /^[PE]\d{1,3}$/ }, // which shoe comes back: P2 = parcel 2 of the order, E1 = an earlier replacement
    old: {
      productId: String,
      variantId: String,
      name: { type: String, maxlength: 300 },
      size: { type: String, maxlength: 100 },
      price: money, // list price when it was bought
      paid: money, // what the customer paid for it (after a percentage coupon)
    },
    fresh: {
      productId: String,
      variantId: String,
      name: { type: String, maxlength: 300 },
      size: { type: String, maxlength: 100 },
      price: money,
      paid: money, // old.paid + difference: used if this shoe is exchanged or returned later
    },
    difference: money, // positive = the customer adds, negative = he gets it back
    condition: { type: String, enum: ['good', 'damaged', null], default: null }, // the old shoe, at the inspection
  },
  { _id: false },
);

const parcelSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['E', 'R'], required: true }, // E = the new shoe, R = the bag for the old one
    n: { type: Number, required: true },
    content: { type: String, maxlength: 500 },
    pickedUpAt: { type: Date, default: null },
    pickedUpBy: { type: ObjectId, ref: 'User', default: null },
    warehouseAt: { type: Date, default: null },
    warehouseBy: { type: ObjectId, ref: 'User', default: null },
  },
  { _id: false },
);

/** What the courier reported at the door. A rejected report stays in the list and counts for nothing. */
const reportSchema = new mongoose.Schema({
  outcome: { type: String, enum: ['done', 'refused'], required: true },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  courier: { type: ObjectId, ref: 'User', required: true },
  at: { type: Date, required: true },
  expected: money,
  amount: money, // signed: positive = collected from the customer, negative = paid to him
  note: { type: String, maxlength: 1000 },
  reviewer: { type: ObjectId, ref: 'User', default: null },
  reviewedAt: { type: Date, default: null },
  rejectionReason: { type: String, maxlength: 1000 },
});

const exchangeSchema = new mongoose.Schema(
  {
    order: { type: ObjectId, ref: 'Order', required: true },
    seq: { type: Number, required: true, min: 1 },
    kind: { type: String, enum: EXCHANGE_KINDS, required: true },
    reason: { type: String, enum: EXCHANGE_REASONS, required: true },
    note: { type: String, maxlength: 1000 },
    status: { type: String, enum: EXCHANGE_STATUSES, default: 'open' },
    /** True until a supervisor confirms the visit (or it is cancelled): one open exchange per order. */
    open: { type: Boolean, default: true },
    outcome: { type: String, enum: ['done', 'refused', null], default: null },
    /** Copy of the order's test flag (kept in step by setTestFlag): test exchanges never enter the accounts. */
    isTest: { type: Boolean, default: false },

    pairs: { type: [pairSchema], validate: { validator: (v) => v.length >= 1, message: 'At least one pair' } },
    parcels: [parcelSchema],

    // Money, worked out on the server when the exchange is created.
    prepaid: { type: Boolean, default: false },
    couponType: { type: String, maxlength: 20 },
    difference: money, // sum of the pairs' differences (exchange)
    returnValue: money, // what the customer paid for the shoes coming back (return)
    shippingRefund: money,
    fee: money, // delivery charged to the customer
    amount: money, // courier: positive = collect, negative = pay the customer
    refundAmount: money, // to be sent to the customer by Solita (never by the courier)

    labels: {
      printedAt: { type: Date, default: null },
      printedBy: { type: ObjectId, ref: 'User', default: null },
      printCount: { type: Number, default: 0 },
    },
    courier: { type: ObjectId, ref: 'User', default: null },
    assignedAt: { type: Date, default: null },
    assignedBy: { type: ObjectId, ref: 'User', default: null },
    attempts: [
      {
        _id: false,
        courier: { type: ObjectId, ref: 'User' },
        reason: { type: String, enum: EXCHANGE_FAILURE_REASONS },
        note: { type: String, maxlength: 1000 },
        at: Date,
      },
    ],
    reports: [reportSchema],

    // Set once, when the visit is confirmed.
    completedAt: { type: Date, default: null },
    settledAmount: money, // the cash that really changed hands (signed)
    remittance: { type: ObjectId, ref: 'CashRemittance', default: null },
    // Effect on net sales and the date it counts from.
    salesEffect: money,
    salesAt: { type: Date, default: null },

    refund: {
      amount: money,
      at: { type: Date, default: null },
      alertedAt: { type: Date, default: null },
      resolvedAt: { type: Date, default: null },
      resolvedBy: { type: ObjectId, ref: 'User', default: null },
      note: { type: String, maxlength: 500 },
    },
    inspection: {
      at: { type: Date, default: null },
      by: { type: ObjectId, ref: 'User', default: null },
      note: { type: String, maxlength: 1000 },
      refundApproved: { type: Boolean, default: null },
    },
    /** Changes to the stock on EasyOrders this exchange needs. */
    stockTasks: [
      {
        kind: { type: String, enum: ['decrease', 'increase'], required: true },
        text: { type: String, maxlength: 500 },
        // Phase 5: with a product the change is written on EasyOrders by itself (see StockMove).
        productId: String,
        variantId: String,
        doneAt: { type: Date, default: null },
        doneBy: { type: ObjectId, ref: 'User', default: null },
      },
    ],
    cancellation: {
      reason: { type: String, maxlength: 1000 },
      at: { type: Date, default: null },
      by: { type: ObjectId, ref: 'User', default: null },
    },
    /** Feature 2-4: the customer's request it came from, if any. */
    request: { type: ObjectId, ref: 'ExchangeRequest', default: null },
    createdBy: { type: ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

exchangeSchema.index({ order: 1, seq: 1 }, { unique: true, name: 'exchange_number_per_order' });
exchangeSchema.index({ order: 1 }, { unique: true, partialFilterExpression: { open: true }, name: 'one_open_exchange_per_order' });
exchangeSchema.index({ status: 1, createdAt: 1 });
exchangeSchema.index({ courier: 1, status: 1 });
exchangeSchema.index({ remittance: 1 });
exchangeSchema.index({ salesAt: 1 });

export const Exchange = mongoose.models.Exchange || mongoose.model('Exchange', exchangeSchema);
