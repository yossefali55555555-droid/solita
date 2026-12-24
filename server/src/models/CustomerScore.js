import mongoose from 'mongoose';
import { SCORE_REASONS } from '../constants/ratings.js';
import { correctionFields, starsField } from './ratingParts.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Feature 3: the courier's rating of the customer after a visit. The row is
 * created with the visit and waits (`scoredAt` null) until the courier rates;
 * he cannot start or report anything else before that.
 */
const customerScoreSchema = new mongoose.Schema(
  {
    courier: { type: ObjectId, ref: 'User', required: true },
    order: { type: ObjectId, ref: 'Order', required: true },
    exchange: { type: ObjectId, ref: 'Exchange', default: null },
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // Cairo day of the visit
    at: { type: Date, required: true },
    /** The customer this is about, across his orders. Never sent to a screen. */
    phoneNormalized: { type: String, maxlength: 40, default: '' },
    isTest: { type: Boolean, default: false },

    scoredAt: { type: Date, default: null },
    score: {
      stars: starsField,
      reasons: [{ type: String, enum: [...SCORE_REASONS.bad, ...SCORE_REASONS.good] }],
    },
    note: { type: String, maxlength: 300 },
    ...correctionFields,
  },
  { timestamps: true },
);

customerScoreSchema.index({ order: 1, courier: 1, day: 1, exchange: 1 }, { unique: true });
customerScoreSchema.index({ courier: 1, scoredAt: 1 });
customerScoreSchema.index({ phoneNormalized: 1, scoredAt: -1 });

export const CustomerScore = mongoose.models.CustomerScore || mongoose.model('CustomerScore', customerScoreSchema);
