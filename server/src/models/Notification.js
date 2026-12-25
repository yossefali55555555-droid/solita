import mongoose from 'mongoose';
import { EVENTS } from '../constants/notifications.js';

const { ObjectId } = mongoose.Schema.Types;

/** Notices that only ever live inside the application (a courier's list, or the staff bell). */
const BELL_ONLY = ['order_assigned', 'order_unassigned', 'review_rejected', 'review_approved', 'order_cancelled', 'return_confirmed', 'coupon_attempt', 'remittance_received', 'remittance_verified', 'remittance_cancelled', 'remittance_reopened', 'remittance_resolved', 'labels_need_reprint', 'rating_received'];

/** One notice of one person. The kinds in constants/notifications.js may also ring his devices. */
const notificationSchema = new mongoose.Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    type: { type: String, enum: [...new Set([...BELL_ONLY, ...Object.keys(EVENTS)])], required: true },
    order: { type: ObjectId, ref: 'Order', default: null },
    message: { type: String, required: true, maxlength: 500 },
    readAt: { type: Date, default: null },

    /** Same matter, same person: one notice. */
    key: { type: String, maxlength: 160, default: undefined },
    url: { type: String, maxlength: 200, default: undefined },
    must: { type: Boolean, default: false },
    resolvedAt: { type: Date, default: null }, // a `must` notice: the thing was done
    /** What a locked phone may show (see EVENTS). */
    push: { title: { type: String, maxlength: 120 }, body: { type: String, maxlength: 160 }, silent: { type: Boolean } },
    pushDue: { type: Date, default: null }, // when to ring next; null = never again
    pushedAt: { type: Date, default: null },
    // new_order: the orders that came inside one window are one notice.
    count: { type: Number, default: undefined },
    windowEnds: { type: Date, default: undefined },
    expiresAt: { type: Date, default: undefined },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

notificationSchema.index({ user: 1, readAt: 1, createdAt: -1 });
notificationSchema.index({ user: 1, key: 1 }, { unique: true, partialFilterExpression: { key: { $type: 'string' } } });
notificationSchema.index({ pushDue: 1 }, { partialFilterExpression: { pushDue: { $type: 'date' } } });
notificationSchema.index({ type: 1, resolvedAt: 1 }, { partialFilterExpression: { must: true } });
notificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Notification =
  mongoose.models.Notification || mongoose.model('Notification', notificationSchema);
