import mongoose from 'mongoose';
import { CHOICE_KEYS, DEFAULT_NEW_ORDERS, LEVELS, NEW_ORDER_MODES } from '../constants/notifications.js';

/** What one person chose for himself. An event that is missing follows its default. */
const notificationPrefSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    newOrders: { type: String, enum: NEW_ORDER_MODES, default: DEFAULT_NEW_ORDERS },
    events: Object.fromEntries(CHOICE_KEYS.map((k) => [k, { type: String, enum: LEVELS }])),
  },
  { timestamps: true },
);

notificationPrefSchema.index({ user: 1 }, { unique: true });

export const NotificationPref = mongoose.models.NotificationPref || mongoose.model('NotificationPref', notificationPrefSchema);
