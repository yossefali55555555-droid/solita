import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

export const starsField = { type: Number, min: 1, max: 5, validate: { validator: Number.isInteger, message: 'Stars must be whole' } };

/** The administrator may correct or cancel a rating: the first values are kept, and every change has its reason. */
export const correctionFields = {
  voided: { type: Boolean, default: false },
  original: { type: Mixed, default: null },
  changes: [
    {
      _id: false,
      action: { type: String, enum: ['edit', 'void', 'restore'], required: true },
      reason: { type: String, required: true, maxlength: 300 },
      by: { type: ObjectId, ref: 'User', required: true },
      at: { type: Date, required: true },
    },
  ],
};
