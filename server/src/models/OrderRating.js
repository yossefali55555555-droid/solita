import mongoose from 'mongoose';
import { COURIER_REASONS, RATING_CHOICES } from '../constants/ratings.js';
import { correctionFields, starsField } from './ratingParts.js';

const { ObjectId } = mongoose.Schema.Types;

const choice = (key) => ({ type: String, enum: RATING_CHOICES[key] });
const note = { type: String, maxlength: 300 };

/**
 * Feature 3: the customer's rating of one delivered order (one per order).
 * The row is created when the link is sent, or by the first answer; it counts
 * as a rating only once `answeredAt` is set, and the customer cannot change it.
 */
const orderRatingSchema = new mongoose.Schema(
  {
    order: { type: ObjectId, ref: 'Order', required: true },
    /** Copy of the order's test flag (kept in step by setTestFlag). */
    isTest: { type: Boolean, default: false },
    sentAt: { type: Date, default: null }, // the WhatsApp button was pressed
    sentBy: { type: ObjectId, ref: 'User', default: null },
    emailedAt: { type: Date, default: null },

    answeredAt: { type: Date, default: null },
    lang: { type: String, enum: ['ar', 'en'] },
    courier: { type: ObjectId, ref: 'User', default: null }, // who delivered, when he answered
    overall: starsField,
    shoe: choice('shoe'),
    size: choice('size'),
    packaging: choice('packaging'),
    ordering: choice('ordering'),
    again: choice('again'),
    notes: { overall: note, shoe: note, size: note, packaging: note, ordering: note, again: note },
    note: { type: String, maxlength: 500 },

    /** About the courier. The corrections below apply to these four only. */
    courierPart: {
      stars: starsField,
      reasons: [{ type: String, enum: [...new Set([...COURIER_REASONS.bad, ...COURIER_REASONS.good])] }],
      called: choice('called'),
      onTime: choice('onTime'),
    },
    courierNotes: { courier: note, called: note, onTime: note },
    ...correctionFields,
  },
  { timestamps: true },
);

orderRatingSchema.index({ order: 1 }, { unique: true });
orderRatingSchema.index({ answeredAt: -1 });
orderRatingSchema.index({ courier: 1, answeredAt: -1 });

export const OrderRating = mongoose.models.OrderRating || mongoose.model('OrderRating', orderRatingSchema);
