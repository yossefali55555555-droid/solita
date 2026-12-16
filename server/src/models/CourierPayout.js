import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Money the owner paid a courier («دفعت له»): it lowers the courier's
 * positive balance. Never deleted. `key` makes a double click harmless.
 */
const courierPayoutSchema = new mongoose.Schema(
  {
    courier: { type: ObjectId, ref: 'User', required: true },
    amount: { type: Number, required: true, min: 1, validate: { validator: Number.isInteger, message: 'Money must be integer piasters' } },
    note: { type: String, maxlength: 500 },
    by: { type: ObjectId, ref: 'User', required: true },
    at: { type: Date, required: true },
    key: { type: String, required: true, maxlength: 100 },
  },
  { timestamps: true },
);

courierPayoutSchema.index({ key: 1 }, { unique: true });
courierPayoutSchema.index({ courier: 1, at: -1 });

export const CourierPayout = mongoose.models.CourierPayout || mongoose.model('CourierPayout', courierPayoutSchema);
