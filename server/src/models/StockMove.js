import mongoose from 'mongoose';
import { HAND_REASONS, MANUAL_REASON_KEYS, MOVE_KINDS, MOVE_STATUSES } from '../constants/stock.js';

const { ObjectId } = mongoose.Schema.Types;
const int = { validator: Number.isInteger, message: 'Units must be whole' };

/** One change to the stock on EasyOrders. `key` = the matter, so the same shoe is never counted twice. */
const stockMoveSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, maxlength: 160 },
    kind: { type: String, enum: Object.keys(MOVE_KINDS), required: true },
    productId: { type: String, required: true, maxlength: 100 },
    variantId: { type: String, default: '', maxlength: 100 },
    text: { type: String, required: true, maxlength: 500 }, // product and size, as they were
    delta: { type: Number, required: true, validate: int },
    status: { type: String, enum: MOVE_STATUSES, default: 'pending' },
    problem: { type: String, enum: [...Object.keys(HAND_REASONS), null], default: null },
    before: { type: Number, default: null },
    after: { type: Number, default: null },
    tries: { type: Number, default: 0 },
    dueAt: { type: Date, default: Date.now },
    startedAt: { type: Date, default: null },
    doneAt: { type: Date, default: null },
    byHand: { type: Boolean, default: false },
    settledBy: { type: ObjectId, ref: 'User', default: null },
    reason: { type: String, enum: [...MANUAL_REASON_KEYS, null], default: null },
    note: { type: String, maxlength: 300 },
    order: { type: ObjectId, ref: 'Order', default: null },
    exchange: { type: ObjectId, ref: 'Exchange', default: null },
    task: { type: ObjectId, default: null }, // the exchange's stock line it belongs to
    takenBack: { type: Boolean, default: false },
    createdBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

stockMoveSchema.index({ key: 1 }, { unique: true });
// The number is read, changed and written back, so one write at a time for each size.
stockMoveSchema.index({ productId: 1, variantId: 1 }, { unique: true, partialFilterExpression: { status: 'writing' }, name: 'one_write_per_size' });
stockMoveSchema.index({ status: 1, dueAt: 1 });
stockMoveSchema.index({ createdAt: -1 });
stockMoveSchema.index({ order: 1 });

export const StockMove = mongoose.models.StockMove || mongoose.model('StockMove', stockMoveSchema);
