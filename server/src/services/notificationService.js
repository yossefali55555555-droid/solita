import {
  CHOICES,
  CHOICE_KEYS,
  DAILY_SUMMARY_HOUR,
  DEFAULT_BIG_ORDER,
  DEFAULT_NEW_ORDERS,
  EVENTS,
  LOCKED,
  NEW_ORDER_WINDOW_MS,
  NOTICE_KEEP_MS,
  QUIET,
} from '../constants/notifications.js';
import { AppSetting, Notification, NotificationPref, Order, User } from '../models/index.js';
import { inBackground } from '../utils/background.js';
import { cairoHour, cairoHourOn } from '../utils/cairoTime.js';
import { isDuplicateKeyError, notFound, unprocessable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { hasSection, isAdmin, isStaff } from './permissionService.js';
import { ring } from './pushService.js';

/**
 * Notices: a line on the person's bell, and for the kinds in
 * constants/notifications.js also a message to his devices.
 *
 * A notice is saved first with `pushDue`, then sent in the background. If the
 * sending never happens (the function was stopped), the cron sends what is
 * still due, so nothing is lost and nothing is sent twice.
 */

/**
 * A line on a courier's list; the kinds marked `courier` also reach his phone.
 * `message` may hold what somebody typed, so the phone shows the event's own
 * text only. A test order stays on the list. Never fails the calling workflow.
 */
export async function notify(userId, type, message, orderId = null) {
  if (!userId) return null;
  try {
    const now = new Date();
    const event = EVENTS[type]?.courier ? EVENTS[type] : null;
    const rings = event && !(orderId && (await Order.exists({ _id: orderId, isTest: true })));
    const [title, body] = event ? event.text({}) : [];
    const row = await Notification.create({
      user: userId,
      type,
      message,
      order: orderId,
      expiresAt: new Date(now.getTime() + NOTICE_KEEP_MS),
      ...(rings ? { push: { title, body, silent: Boolean(event.quiet) }, pushDue: new Date(now.getTime() + (event.wait || 0)), url: type.startsWith('remittance') || type === 'courier_paid' ? '/courier/cash' : orderId && !['order_unassigned', 'order_cancelled'].includes(type) ? `/courier/orders/${orderId}` : '/courier' } : {}),
    });
    if (rings && !event.wait) inBackground(() => sendDue({ ids: [row._id] }));
    return row;
  } catch (err) {
    logger.warn('Failed to create notification', { type, error: err.message });
    return null;
  }
}

// ---------------------------------------------------------------- time

export const isQuiet = (now) => cairoHour(now) >= QUIET.from && cairoHour(now) < QUIET.to;
/** The same moment, or 9 in the morning when it falls in the quiet hours. */
export const afterQuiet = (at) => (isQuiet(at) ? cairoHourOn(at, QUIET.to) : at);

// ---------------------------------------------------------------- who

/** Staff who hold a section (the administrator holds them all). */
export async function staffWith(section, level = 'edit') {
  const users = await User.find({ role: { $in: ['admin', 'moderator'] }, isActive: { $ne: false } }).select('name role status isActive permissions').lean();
  return users.filter((u) => (u.status || 'active') === 'active' && hasSection(u, section, level));
}
export const admins = () => User.find({ role: 'admin', isActive: { $ne: false } }).select('name role').lean();

// ---------------------------------------------------------------- telling

/**
 * Tell people about one thing.
 *   data     numbers for the text on the phone (see EVENTS)
 *   message  the line on the bell; the phone's text when missing
 *   key      the matter: a person is told once about each
 *   silent   a test order: on the bell, never on a phone
 *   hold     the caller runs sendDue itself, so several matters go out as one message
 */
export async function tell({ users, type, data = {}, message, key, url, order = null, silent = false, hold = false, now = new Date() }) {
  try {
    const event = EVENTS[type];
    const known = key ? await Notification.find({ key, user: { $in: users.map((u) => u._id) } }).distinct('user') : [];
    const people = users.filter((u) => !known.some((id) => String(id) === String(u._id)));
    if (!people.length) return;
    const chosen = event.level ? await prefsOf(people) : null;
    const [title, body] = event.text(data);
    const rows = people.map((u) => {
      const level = silent ? 'bell' : event.level ? chosen(u).events?.[type] || event.level : 'ring';
      return {
        user: u._id,
        type,
        order,
        message: message || title,
        key,
        url,
        must: Boolean(event.must),
        push: { title, body, silent: level === 'quiet' },
        pushDue: level === 'bell' ? null : now,
        expiresAt: new Date(now.getTime() + NOTICE_KEEP_MS),
      };
    });
    const saved = [];
    for (const row of rows) {
      try {
        saved.push(await Notification.create(row));
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err; // told a moment ago by another request
      }
    }
    const due = saved.filter((n) => n.pushDue).map((n) => n._id);
    if (due.length && !hold) inBackground(() => sendDue({ now, ids: due }));
  } catch (err) {
    logger.warn('Failed to notify', { type, error: err.message });
  }
}

/** The matter is done: it leaves the top of every bell and stops ringing. */
export const closeMatter = (match) =>
  Notification.updateMany({ ...match, must: true, resolvedAt: null }, { $set: { resolvedAt: new Date(), readAt: new Date(), pushDue: null } }).catch((err) => logger.warn('Could not close a notice', { error: err.message }));

const withCourier = (order) => order.deliveryStatus === 'out_for_delivery' || (order.parcels || []).some((p) => p.pickedUpAt && !p.warehouseAt);

/**
 * An order was cancelled or taken from its courier. `order` = as it was before.
 * If it is on the road with him he must answer «تمام، شفت»; otherwise it is an ordinary line.
 */
export async function stopCourier(order, { cancelled, number, message }) {
  if (!order.assignedTo) return;
  const type = cancelled ? 'order_cancelled' : 'order_unassigned';
  if (order.isTest || !withCourier(order)) return void (await notify(order.assignedTo, type, message, order._id));
  await tell({
    users: [{ _id: order.assignedTo }],
    type: 'courier_stop',
    data: { number, cancelled },
    key: `stop:${order._id}:${Date.now()}`,
    order: order._id,
    url: '/courier',
  });
}

/** New orders of one window are one notice that counts up. */
export async function countNewOrder(users, number, now = new Date()) {
  const chosen = await prefsOf(users);
  const due = [];
  for (const u of users) {
    const mode = chosen(u).newOrders;
    const text = (count) => {
      const [title, body] = EVENTS.new_order.text({ count, number });
      return { message: `${title}${count > 1 ? `، ${body}` : ''}`, 'push.title': title, 'push.body': body };
    };
    const open = await Notification.findOneAndUpdate(
      { user: u._id, type: 'new_order', readAt: null, windowEnds: { $gt: now } },
      { $inc: { count: 1 }, $set: mode === 'each' ? { pushDue: now } : {} },
      { returnDocument: 'after' },
    ).lean();
    if (open) {
      await Notification.updateOne({ _id: open._id }, { $set: text(open.count) });
      if (mode === 'each') due.push(open._id);
      continue;
    }
    const windowEnds = mode === 'daily' ? nextSummary(now) : afterQuiet(new Date(now.getTime() + NEW_ORDER_WINDOW_MS[mode]));
    const row = await Notification.create({
      user: u._id,
      type: 'new_order',
      count: 1,
      windowEnds,
      ...text(1),
      url: '/admin/orders',
      pushDue: mode === 'each' ? now : windowEnds,
      expiresAt: new Date(now.getTime() + NOTICE_KEEP_MS),
    });
    if (mode === 'each') due.push(row._id);
  }
  if (due.length) inBackground(() => sendDue({ now, ids: due }));
}

function nextSummary(now) {
  const today = cairoHourOn(now, DAILY_SUMMARY_HOUR);
  return today > now ? today : cairoHourOn(now, DAILY_SUMMARY_HOUR, 1);
}

// ---------------------------------------------------------------- ringing

const TOGETHER = 3; // this many at once become one message
const payloadOf = (n) => ({
  title: n.push.title,
  body: n.push.body,
  url: n.url || '/',
  tag: n.type === 'new_order' ? `new_order:${n._id}` : n.key || String(n._id),
  silent: Boolean(n.push.silent),
  ...(n.type === 'courier_stop' ? { seen: String(n._id) } : {}),
});

function together(list, courier) {
  const loud = list.some((n) => !n.push.silent);
  return { title: `${list.length} ${list.length > 10 ? 'تنبيهًا' : 'تنبيهات'} في انتظارك`, body: list.slice(0, 3).map((n) => n.push.title).join(' · '), url: courier ? '/courier/notifications' : '/admin?bell=1', tag: 'together', silent: !loud };
}

/** Ring what is due now. Each notice is claimed first, so the cron and a request never both send it. */
export async function sendDue({ now = new Date(), ids } = {}) {
  const due = await Notification.find({ pushDue: { $type: 'date', $lte: now }, ...(ids ? { _id: { $in: ids } } : {}) }).sort({ pushDue: 1 }).limit(500).lean();
  const perUser = new Map();
  for (const n of due) {
    const event = EVENTS[n.type];
    let next = null;
    let send = true;
    if (!event || !n.push?.title || (!n.must && n.readAt)) send = false; // he saw it already
    else if (!event.urgent && isQuiet(now)) {
      send = false;
      next = afterQuiet(now);
    } else if (event.must && event.every) next = new Date(now.getTime() + event.every);
    const claim = await Notification.updateOne({ _id: n._id, pushDue: n.pushDue, resolvedAt: null }, { $set: { pushDue: next, ...(send ? { pushedAt: now } : {}) } });
    if (send && claim.modifiedCount) perUser.set(String(n.user), [...(perUser.get(String(n.user)) || []), n]);
  }
  if (!perUser.size) return { sent: 0 };
  const people = new Map((await User.find({ _id: { $in: [...perUser.keys()] } }).select('role status isActive').lean()).map((u) => [String(u._id), u]));
  let sent = 0;
  await Promise.all(
    [...perUser].map(async ([id, list]) => {
      const user = people.get(id);
      if (!user || user.isActive === false || (user.status || 'active') !== 'active') return;
      // What cannot wait is never folded into a summary.
      const alone = list.filter((n) => EVENTS[n.type].urgent);
      const rest = list.filter((n) => !EVENTS[n.type].urgent);
      const messages = [...alone.map((n) => [payloadOf(n), true]), ...(rest.length >= TOGETHER ? [[together(rest, user.role === 'courier'), false]] : rest.map((n) => [payloadOf(n), false]))];
      let taken = 0;
      for (const [payload, urgent] of messages) taken += await ring(id, payload, { urgent });
      sent += taken;
      if (!taken && isAdmin(user)) await mailInstead(list.filter((n) => EVENTS[n.type].mail && !n.pushedAt));
    }),
  );
  return { sent };
}

let mailer = null;
/** Set by alertService (it knows the administrator's address, and it imports this file). */
export const setNoticeMailer = (fn) => {
  mailer = fn;
};
async function mailInstead(list) {
  if (list.length && mailer) await mailer(list.map((n) => `${n.push.title}. ${n.push.body}.`));
}

// ---------------------------------------------------------------- the bell

/** On the staff bell. The rest of the stored kinds belong to a couriers' list or to another page. */
const STAFF_TYPES = [...Object.keys(EVENTS).filter((k) => !EVENTS[k].courier), 'rating_received'];
const mine = (user) => ({ user: user._id, ...(isStaff(user) ? { type: { $in: STAFF_TYPES } } : {}) });
const OPEN_MUST = { must: true, resolvedAt: null };
const SHOWN = 'type order message url must readAt createdAt';

export async function listNotifications(user, { limit = 30 } = {}) {
  const [must, items, unread] = await Promise.all([
    Notification.find({ ...mine(user), ...OPEN_MUST }).sort({ createdAt: -1 }).limit(100).select(SHOWN).lean(),
    Notification.find({ ...mine(user), $nor: [OPEN_MUST] }).sort({ createdAt: -1 }).limit(limit).select(SHOWN).lean(),
    countUnread(user),
  ]);
  return { must: must.map((n) => ({ ...n, every: EVENTS[n.type]?.every || null, canClose: n.type === 'courier_stop' || n.type === 'courier_unseen' })), items, unread };
}

export const countUnread = (user) => Notification.countDocuments({ ...mine(user), resolvedAt: null, $or: [{ readAt: null }, { must: true }] });

/** Opening the bell reads the ordinary lines; what must be done stays. */
export async function markAllRead(user) {
  await Notification.updateMany({ ...mine(user), readAt: null, must: { $ne: true } }, { $set: { readAt: new Date() } });
}

/** «تمام، شفت» from the courier, or the administrator reached him himself. Both sides close together. */
export async function markSeen(user, id) {
  const n = await Notification.findOne({ _id: id, user: user._id }).select('type key resolvedAt').lean();
  if (!n) throw notFound('التنبيه غير موجود');
  if (!['courier_stop', 'courier_unseen'].includes(n.type)) throw unprocessable('ينتهي هذا التنبيه وحده بعد تنفيذ المطلوب', 'NOT_CLOSABLE');
  const stop = n.type === 'courier_stop' ? String(n._id) : n.key.split(':')[1];
  await closeMatter({ $or: [{ _id: stop }, { key: `unseen:${stop}` }] });
}

// ---------------------------------------------------------------- choices

async function prefsOf(users) {
  const rows = await NotificationPref.find({ user: { $in: users.map((u) => u._id) } }).lean();
  const byUser = new Map(rows.map((r) => [String(r.user), r]));
  return (u) => ({ newOrders: DEFAULT_NEW_ORDERS, events: {}, ...byUser.get(String(u._id)) });
}

const allowed = (user) => (c) => (c.staff ? isStaff(user) : c.admin ? isAdmin(user) : hasSection(user, c.section, c.need));

const SETTINGS_KEY = 'notifications';
export async function bigOrderValue() {
  return (await AppSetting.findOne({ key: SETTINGS_KEY }).select('bigOrder').lean())?.bigOrder ?? DEFAULT_BIG_ORDER;
}
export const setBigOrderValue = (bigOrder) => AppSetting.updateOne({ key: SETTINGS_KEY }, { $set: { bigOrder } }, { upsert: true });

/** Orders that came before this feature are not chased for a confirmation. */
export async function noticesStart(now = new Date()) {
  const read = () => AppSetting.findOne({ key: SETTINGS_KEY }).select('startedAt').lean();
  const doc = await read();
  if (doc?.startedAt) return doc.startedAt;
  await AppSetting.updateOne({ key: SETTINGS_KEY, startedAt: null }, { $set: { startedAt: now } }, { upsert: true }).catch((err) => {
    if (!isDuplicateKeyError(err)) throw err;
  });
  return (await read()).startedAt;
}

/** What this person may set, with his answers, and what is locked. */
export async function getPrefs(user) {
  const pref = (await prefsOf([user]))(user);
  return {
    newOrders: hasSection(user, 'orders', 'edit') ? pref.newOrders : null,
    events: CHOICES.filter(allowed(user)).map(({ key, label, hint }) => ({ key, label, hint, level: pref.events?.[key] || EVENTS[key].level })),
    locked: LOCKED.filter(allowed(user)).map(({ label, hint }) => ({ label, hint })),
    ...(isAdmin(user) ? { bigOrder: await bigOrderValue() } : {}),
  };
}

export async function setPrefs(user, { newOrders, events = {} }) {
  const set = Object.fromEntries(CHOICE_KEYS.filter((k) => events[k]).map((k) => [`events.${k}`, events[k]]));
  if (newOrders) set.newOrders = newOrders;
  if (Object.keys(set).length) await NotificationPref.updateOne({ user: user._id }, { $set: set }, { upsert: true });
  return getPrefs(user);
}

// ---------------------------------------------------------------- a colleague's order

/**
 * An employee edited orders that colleagues follow: each of them is told about
 * his own orders, and the administrator about all of them (unless the edit is
 * the administrator's own). `what` never carries a customer's name or number;
 * the phone shows the order number only.
 */
export async function notifyColleagueEdit({ actor, orders, what }) {
  const numbers = (list) => `${list.slice(0, 10).map((o) => o.number).join('، ')}${list.length > 10 ? ` و${list.length - 10} غيرها` : ''}`;
  const owners = new Map();
  for (const o of orders) owners.set(o.owner.id, [...(owners.get(o.owner.id) || []), o]);
  const send = (user, list, whose) => {
    const order = list.length === 1 ? list[0].id : null;
    return tell({
      users: [user],
      type: 'colleague_edit',
      data: { number: list[0].number, count: list.length },
      message: `تعديل من ${actor.name} في ${list.length === 1 ? 'طلب' : 'طلبات'} ${numbers(list)} (${whose}): ${what}`.slice(0, 500),
      order,
      url: order ? `/admin/orders/${order}` : '/admin?bell=1',
      silent: list.every((o) => o.isTest),
    });
  };
  const jobs = [...owners].map(([id, list]) => send({ _id: id }, list, 'معاك'));
  if (actor.role !== 'admin') {
    const names = [...new Set(orders.map((o) => o.owner.name))].join('، ');
    for (const a of await admins()) if (!owners.has(String(a._id))) jobs.push(send(a, orders, `مع ${names}`));
  }
  await Promise.all(jobs);
}
