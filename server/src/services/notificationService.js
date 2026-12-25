import { Notification, User } from '../models/index.js';
import { logger } from '../utils/logger.js';

/** Create an in-app notification. Never fails the calling workflow. */
export async function notify(userId, type, message, orderId = null) {
  if (!userId) return null;
  try {
    return await Notification.create({ user: userId, type, message, order: orderId });
  } catch (err) {
    logger.warn('Failed to create notification', { type, error: err.message });
    return null;
  }
}

export async function listNotifications(userId, { unreadOnly = false, limit = 30, type } = {}) {
  const filter = { user: userId, ...(type ? { type } : {}) };
  if (unreadOnly) filter.readAt = null;
  const [items, unread] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).limit(limit).lean(),
    Notification.countDocuments({ ...filter, readAt: null }),
  ]);
  return { items, unread };
}

export async function markAllRead(userId, { type } = {}) {
  await Notification.updateMany({ user: userId, readAt: null, ...(type ? { type } : {}) }, { $set: { readAt: new Date() } });
}

/** Unread notices on the staff bell (for now: edits of an order a colleague follows). */
export const STAFF_BELL_TYPE = 'colleague_edit';
export const countUnread = (userId, type = STAFF_BELL_TYPE) => Notification.countDocuments({ user: userId, type, readAt: null });

/**
 * An employee edited orders that colleagues follow: each of them is told about
 * his own orders, and the administrator about all of them (unless the edit is
 * the administrator's own). `what` never carries a customer's name or number.
 */
export async function notifyColleagueEdit({ actor, orders, what }) {
  const numbers = (list) => `${list.slice(0, 10).map((o) => o.number).join('، ')}${list.length > 10 ? ` و${list.length - 10} غيرها` : ''}`;
  const one = (list) => (list.length === 1 ? list[0].id : null);
  const owners = new Map();
  for (const o of orders) owners.set(o.owner.id, [...(owners.get(o.owner.id) || []), o]);
  const text = (list, whose) => `تعديل من ${actor.name} في ${list.length === 1 ? 'طلب' : 'طلبات'} ${numbers(list)} (${whose}): ${what}`.slice(0, 500);
  const jobs = [...owners].map(([id, list]) => notify(id, STAFF_BELL_TYPE, text(list, 'معاك'), one(list)));
  if (actor.role !== 'admin') {
    const admins = await User.find({ role: 'admin', isActive: { $ne: false } }).select('_id').lean();
    const names = [...new Set(orders.map((o) => o.owner.name))].join('، ');
    for (const a of admins) if (!owners.has(String(a._id))) jobs.push(notify(a._id, STAFF_BELL_TYPE, text(orders, `مع ${names}`), one(orders)));
  }
  await Promise.all(jobs);
}
