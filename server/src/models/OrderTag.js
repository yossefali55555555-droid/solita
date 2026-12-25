import mongoose from 'mongoose';
import { TAG_COLORS, TAG_NAME_MAX } from '../constants/followUp.js';

/** A coloured label the staff put on orders. Archived, never deleted: old orders keep it. */
const orderTagSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: TAG_NAME_MAX },
    color: { type: String, enum: TAG_COLORS, required: true },
    archivedAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

orderTagSchema.index({ name: 1 }, { unique: true });

export const OrderTag = mongoose.models.OrderTag || mongoose.model('OrderTag', orderTagSchema);
