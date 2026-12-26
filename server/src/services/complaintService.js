import crypto from 'node:crypto';
import {
  COMPLAINT_SOURCES,
  COMPLAINT_STATUS_AR,
  COMPLAINT_TYPES,
  MAX_COMPLAINT_MESSAGES,
  OPEN_STATUSES,
  REPLY_TARGET_MS,
  SOLVE_TARGET_DAYS,
} from '../constants/complaints.js';
import { Complaint, ComplaintMessage, Order, User } from '../models/index.js';
import { addWorkingDays } from '../utils/cairoTime.js';
import { badRequest, conflict, forbidden, isDuplicateKeyError, notFound, unprocessable } from '../utils/errors.js';
import { escapeRegex } from '../utils/sanitize.js';
import { scrubSentence } from './activityService.js';
import { raiseAlert } from './alertService.js';
import { canSeeComplaint, complaintActions, hasWaitingApproval, loadComplaintFor, visibleTo } from './complaintAccess.js';
import { followLink } from './complaintSettings.js';
import { EMAIL_RE, queueComplaintEmail } from './customerEmailService.js';
import { staffWith, tell } from './notificationService.js';
import { reopenFollowUp } from './followUpService.js';
import { orderLabelNumber } from './labelService.js';
import { complaintPhotos, streamOrderPhoto } from './orderPhotoService.js';
import { hasSection, isAdmin } from './permissionService.js';
import { assertCanSearch, decodeCustomerKey } from './visibilityService.js';

/**
 * Feature 4: complaints and suggestions.
 *  - Clock: `replyDue` runs while the customer waits for us (24 h), `solveDue`
 *    is three working days and stops while we wait for him.
 *  - What an employee may do is in complaintAccess.js.
 *  - Nothing here is ever written on the order or shown to a courier.
 */

export const typeLabel = (c) => COMPLAINT_TYPES[c.kind][c.type];
export const statusLabel = (c) => (c.kind === 'idea' && c.status === 'closed' ? 'تمت المراجعة' : COMPLAINT_STATUS_AR[c.status]);
export const isLate = (c, now = new Date()) => ['received', 'reviewing'].includes(c.status) && ((c.replyDue && c.replyDue < now) || (c.solveDue && c.solveDue < now)) || false;

// ---------------------------------------------------------------- writing

/** The new lines and the complaint together: when someone else changed it first, the lines are taken back. */
export async function commit(c, lines, now = new Date()) {
  if (c.messageCount + lines.length > MAX_COMPLAINT_MESSAGES) throw unprocessable('وصلت الشكوى إلى الحد الأقصى من الرسائل');
  const saved = await ComplaintMessage.create(lines.map((l) => ({ complaint: c._id, ...l })), { ordered: true });
  c.messageCount += lines.length;
  c.lastActivityAt = now;
  try {
    await c.save();
  } catch (err) {
    await ComplaintMessage.deleteMany({ _id: { $in: saved.map((m) => m._id) } });
    if (err?.name === 'VersionError') throw conflict();
    throw err;
  }
  return saved;
}

export const line = (user, kind, text) => ({ kind, text, author: user?._id || null, authorName: user?.name || '' });

/** The customer waits for us again (he wrote, or it was reopened). */
function startReplyClock(c, now) {
  if (c.kind === 'complaint' && !c.replyDue) c.replyDue = new Date(now.getTime() + REPLY_TARGET_MS);
}

/** Back from waiting: the time we spent waiting for him is not counted on us. */
function stopWaiting(c, now) {
  if (!c.waitingSince) return;
  const ms = now - c.waitingSince;
  c.waitedMs += ms;
  if (c.solveDue) c.solveDue = new Date(c.solveDue.getTime() + ms);
  c.waitingSince = null;
}

/** The customer said something, here or to one of us. */
export function heard(c, now) {
  stopWaiting(c, now);
  if (c.status === 'waiting') c.status = 'reviewing';
  startReplyClock(c, now);
}

/** We answered: his wait is over and he may be reminded about the next deadline separately. */
export function markReplied(c, user, now) {
  c.firstReplyAt ||= now;
  c.replyDue = null;
  c.lateAlertedAt = null;
  c.markModified('lateAlertedAt'); // written even when it was empty as we read it: an alert may have just gone out
  if (!c.assignee) c.assignee = user._id;
  if (c.kind === 'complaint' && c.status === 'received') c.status = 'reviewing';
}

async function freeNumber() {
  for (let i = 0; i < 20; i += 1) {
    const number = `ST-${crypto.randomInt(10_000, 100_000)}`;
    if (!(await Complaint.exists({ number }))) return number;
  }
  throw conflict();
}

/** Save a new complaint under a random number. `data` was already checked by the caller. */
export async function openComplaint(data, text, author = null) {
  const now = new Date();
  const complaint = data.kind === 'complaint';
  for (let attempt = 0; ; attempt += 1) {
    const c = new Complaint({
      ...data,
      number: await freeNumber(),
      createdBy: author?._id || null,
      lastActivityAt: now,
      ...(complaint ? { replyDue: new Date(now.getTime() + REPLY_TARGET_MS), solveDue: addWorkingDays(now, SOLVE_TARGET_DAYS) } : {}),
    });
    try {
      await commit(c, [line(author, 'customer', text)], now);
    } catch (err) {
      if (isDuplicateKeyError(err) && attempt < 4) continue;
      throw err;
    }
    await queueComplaintEmail(c, 'received');
    // A complaint about our own staff stays between the customer and the administrator.
    if (c.order && c.type !== 'service') await reopenFollowUp(c.order, author?._id || null);
    if (complaint && !c.isTest) {
      const users = (await staffWith('complaints')).filter((u) => canSeeComplaint(u, c) && String(u._id) !== String(author?._id));
      await tell({ users, type: 'complaint_new', data: { number: c.number }, key: `complaint_new:${c._id}`, url: `/admin/complaints/${c._id}` });
    }
    if (complaint && c.type === 'service' && !c.isTest) {
      await raiseAlert({ type: 'complaint_service', key: `complaint_service:${c._id}`, message: `شكوى من خدمة العملاء رقم ${c.number}. تظهر لك وحدك حتى تحوّلها إلى موظف.` });
    }
    return c;
  }
}

// ---------------------------------------------------------------- our staff, on behalf of a customer

const ORDER_FIELDS = 'easyOrdersShortId easyOrdersId customer.name customer.phoneNormalized customer.email assignedTo isTest';

/** The order it is about. From its page by id, or typed; both need the orders section. */
async function orderFor(user, { orderId, orderNumber }) {
  if (orderId) {
    if (!hasSection(user, 'orders', 'view')) throw forbidden();
    const order = await Order.findById(orderId).select(ORDER_FIELDS).lean();
    if (!order) throw notFound('الطلب غير موجود');
    return order;
  }
  if (!orderNumber || !hasSection(user, 'orders', 'view')) return null;
  const order = await Order.findOne({ easyOrdersShortId: Number(orderNumber) }).sort({ createdAt: -1 }).select(ORDER_FIELDS).lean();
  if (!order) throw badRequest('لا يوجد طلب بهذا الرقم', 'ORDER_NOT_FOUND');
  return order;
}

/** An employee writes down what a customer told him. The contact may come from the order or the customer's page. */
export async function createForCustomer(user, input) {
  const order = await orderFor(user, input);
  let fromKey = null;
  if (input.customerKey) {
    if (!hasSection(user, 'customers', 'view')) throw forbidden();
    fromKey = decodeCustomerKey(input.customerKey);
    if (!fromKey) throw badRequest('مفتاح العميل غير صالح');
    if (fromKey.startsWith('name:')) fromKey = null; // a customer without a phone
  }
  // The order's own contact is only taken when the complaint was opened from its page.
  const own = input.orderId ? order.customer || {} : {};
  const phoneNormalized = (input.phone || fromKey || own.phoneNormalized || '').slice(0, 20) || null;
  const ownEmail = String(own.email || '').trim().toLowerCase();
  const email = input.email || (EMAIL_RE.test(ownEmail) ? ownEmail : null);
  if (!phoneNormalized && !email) throw badRequest('اكتب رقم هاتف العميل أو بريده الإلكتروني', 'CONTACT_MISSING');
  return openComplaint(
    {
      kind: input.kind,
      type: input.type,
      name: (input.name || own.name || '').trim().slice(0, 80),
      phoneNormalized,
      email,
      order: order?._id || null,
      typedOrder: order ? '' : input.orderNumber || '',
      courier: input.kind === 'complaint' && input.type === 'courier' ? order?.assignedTo || null : null,
      isTest: Boolean(order?.isTest) || (isAdmin(user) && input.isTest),
      source: input.source,
    },
    input.text,
    user,
  );
}

// ---------------------------------------------------------------- reading

const PEOPLE = [
  { path: 'assignee', select: 'name' },
  { path: 'createdBy', select: 'name' },
  { path: 'courier', select: 'name' },
  { path: 'order', select: 'easyOrdersShortId easyOrdersId' },
];
const person = (p) => (p ? { id: String(p._id), name: p.name } : null);

export function shapeComplaint(c, viewer, now = new Date()) {
  return {
    id: String(c._id),
    number: c.number,
    kind: c.kind,
    type: c.type,
    typeLabel: typeLabel(c),
    status: c.status,
    statusLabel: statusLabel(c),
    name: c.name,
    phone: c.phoneNormalized, // removed by the response guard without the phone grant
    email: viewer.phone ? c.email : null, // his contact, like the number
    hasEmail: Boolean(c.email),
    order: c.order && viewer.can('orders') ? { id: String(c.order._id), number: orderLabelNumber(c.order) } : null,
    typedOrder: c.typedOrder || null,
    courier: viewer.admin ? person(c.courier) : null,
    source: c.source,
    sourceLabel: COMPLAINT_SOURCES[c.source],
    createdBy: person(c.createdBy),
    assignee: person(c.assignee),
    isTest: c.isTest,
    late: isLate(c, now),
    replyDue: c.replyDue,
    solveDue: c.status === 'waiting' ? null : c.solveDue,
    waitingApproval: hasWaitingApproval(c),
    reopenCount: c.reopenCount,
    stars: c.stars,
    messageCount: c.messageCount,
    createdAt: c.createdAt,
    lastActivityAt: c.lastActivityAt,
    solvedAt: c.solvedAt,
    closedAt: c.closedAt,
  };
}

const complaintsOnly = { kind: 'complaint' };
const working = { ...complaintsOnly, status: { $in: ['received', 'reviewing'] } };
const TABS = {
  open: () => ({ ...complaintsOnly, status: { $in: OPEN_STATUSES } }),
  new: () => ({ ...working, assignee: null }),
  mine: (user) => ({ status: { $in: OPEN_STATUSES }, assignee: user._id }),
  waiting: () => ({ ...complaintsOnly, status: 'waiting' }),
  late: (_user, now) => ({ ...working, $or: [{ replyDue: { $lt: now } }, { solveDue: { $lt: now } }] }),
  closed: () => ({ ...complaintsOnly, status: { $in: ['solved', 'closed'] } }),
  ideas: () => ({ kind: 'idea' }),
  all: () => ({}),
};
export const COMPLAINT_TABS = Object.freeze(Object.keys(TABS));
const COUNTED_TABS = ['open', 'new', 'mine', 'waiting', 'late'];

function searchFilter(viewer, q) {
  assertCanSearch(viewer, q);
  const digits = /^(?:st-?)?(\d{3,5})$/i.exec(q);
  if (digits) return { number: new RegExp(`^ST-${digits[1]}`) };
  const rx = new RegExp(escapeRegex(q), 'i');
  return { $or: [{ name: rx }, ...(viewer.phone ? [{ phoneNormalized: rx }, { email: rx }] : [])] };
}

export async function listComplaints(user, { tab = 'open', type, q, order, customerKey, courier }, { skip, limit }, viewer) {
  const now = new Date();
  const and = [visibleTo(user), TABS[tab](user, now)];
  if (type) and.push({ type });
  if (q) and.push(searchFilter(viewer, q));
  if (order) and.push({ order });
  if (customerKey) and.push({ phoneNormalized: decodeCustomerKey(customerKey) || 'none' });
  if (courier) {
    if (!viewer.admin) throw forbidden(); // the owner's rule: complaints about a courier are for him
    and.push({ courier });
  }
  const filter = { $and: and };
  const [rows, total, ...counts] = await Promise.all([
    Complaint.find(filter).sort({ lastActivityAt: -1 }).skip(skip).limit(limit).populate(PEOPLE).lean(),
    Complaint.countDocuments(filter),
    ...COUNTED_TABS.map((t) => Complaint.countDocuments({ $and: [visibleTo(user), TABS[t](user, now)] })),
  ]);
  return { items: rows.map((c) => shapeComplaint(c, viewer, now)), total, counts: Object.fromEntries(COUNTED_TABS.map((t, i) => [t, counts[i]])) };
}

/** Customers waiting for an answer, for the number on the tab. */
export const countWaitingForUs = (user) => Complaint.countDocuments({ $and: [visibleTo(user), { ...working, replyDue: { $ne: null }, isTest: false }] });

export async function getComplaint(user, id, viewer) {
  const c = await loadComplaintFor(user, id);
  const messages = await ComplaintMessage.find({ complaint: c._id }).sort({ createdAt: 1, _id: 1 }).lean();
  const photosOf = await complaintPhotos(c._id);
  await c.populate([...PEOPLE, { path: 'approvals.by', select: 'name' }]);
  // Free text may hold a number: hide it from whoever may not see the customer's own.
  const clean = (text) => (viewer.phone ? text : text.split('\n').map((l) => scrubSentence(l, 3000)).join('\n'));
  return {
    complaint: { ...shapeComplaint(c, viewer), followLink: await followLink(c) },
    actions: complaintActions(user, c, hasSection(user, 'complaints', 'edit')),
    messages: messages.map((m) => ({ id: String(m._id), kind: m.kind, text: clean(m.text), author: m.authorName || null, photos: photosOf(m._id), createdAt: m.createdAt })),
    approvals: c.approvals.map((a) => ({
      id: String(a._id),
      kind: a.kind,
      value: a.value,
      reason: clean(a.reason),
      state: a.state,
      by: a.by?.name || null,
      at: a.at,
      // The ticket opens for whoever asked and for the administrator.
      ticket: a.ticket && a.state === 'waiting' && (viewer.admin || String(a.by?._id) === String(user._id)) ? { id: String(a.ticket), number: a.ticketNumber } : null,
      approvedValue: a.approvedValue,
      code: a.code,
      rejection: clean(a.rejection),
      toldAt: a.toldAt,
    })),
  };
}

/** One photo of a complaint he may see. */
export async function showPhoto(user, id, photoId, res) {
  const c = await loadComplaintFor(user, id);
  await streamOrderPhoto(photoId, res, { complaint: c._id });
}

// ---------------------------------------------------------------- what our staff do

export async function loadAllowed(user, id, action) {
  const c = await loadComplaintFor(user, id);
  if (!complaintActions(user, c, true)[action]) throw unprocessable('هذا الإجراء غير متاح في الحالة الحالية', 'NOT_ALLOWED_NOW');
  return c;
}

/** reply = to the customer; customer = what he told us elsewhere; note = between us. */
export async function addMessage(user, id, { kind, text, wait }) {
  const c = await loadAllowed(user, id, kind === 'note' ? 'note' : 'write');
  const now = new Date();
  if (kind === 'reply') {
    stopWaiting(c, now);
    markReplied(c, user, now);
    if (c.kind === 'complaint') c.status = 'reviewing';
    if (wait && c.kind === 'complaint') {
      c.status = 'waiting';
      c.waitingSince = now;
    }
  } else if (kind === 'customer') {
    heard(c, now);
  }
  const [message] = await commit(c, [line(user, kind, text)], now);
  if (kind === 'reply') await queueComplaintEmail(c, 'reply', message);
  return c;
}

const handlers = (user) => user.role === 'admin' || hasSection(user, 'complaints', 'edit');

/** Who can be given a complaint: the administrator and active employees with the section. */
export async function listHandlers() {
  const users = await User.find({ role: { $in: ['admin', 'moderator'] }, isActive: true }).select('name role status permissions').sort({ role: 1, name: 1 }).lean();
  return users.filter((u) => (u.status || 'active') === 'active' && handlers(u)).map((u) => ({ id: String(u._id), name: u.name }));
}

export async function assignComplaint(user, id, { userId }) {
  const c = await loadAllowed(user, id, 'assign');
  const to = (await listHandlers()).find((h) => h.id === userId);
  if (!to) throw badRequest('الموظف غير موجود أو لا يملك صلاحية الشكاوى');
  if (String(c.assignee) === userId) throw conflict('الشكوى مسندة إليه بالفعل', 'ALREADY_ASSIGNED');
  c.assignee = userId;
  await commit(c, [line(user, 'system', userId === String(user._id) ? 'استلم الشكوى' : `حوّل الشكوى إلى ${to.name}`)]);
  return c;
}

/** «تم الحل», with the message the customer gets. */
async function solve(user, c, text, now) {
  stopWaiting(c, now);
  markReplied(c, user, now);
  Object.assign(c, { status: 'solved', solvedAt: now });
  const [message] = await commit(c, [line(user, 'reply', text)], now);
  await queueComplaintEmail(c, 'solved', message);
}

/** Not solved after all: `lines` say who reopened it and why. */
export async function reopen(c, lines, now) {
  Object.assign(c, { status: 'reviewing', solvedAt: null, closedAt: null, stars: null, reopenCount: c.reopenCount + 1, solveDue: addWorkingDays(now, SOLVE_TARGET_DAYS), lateAlertedAt: null });
  startReplyClock(c, now);
  return commit(c, lines, now);
}

async function close(user, c, now) {
  Object.assign(c, { status: 'closed', closedAt: now });
  await commit(c, [line(user, 'system', 'أغلق الشكوى بعد تأكيد العميل')], now);
}

/** A suggestion was read. No email: nothing was promised. */
async function review(user, c, now) {
  Object.assign(c, { status: 'closed', closedAt: now, assignee: c.assignee || user._id });
  await commit(c, [line(user, 'system', 'راجع الاقتراح')], now);
}

const STEPS = { solve, reopen: (u, c, text, now) => reopen(c, [line(u, 'system', `أعاد فتح الشكوى: ${text}`)], now), close: (u, c, _t, now) => close(u, c, now), review: (u, c, _t, now) => review(u, c, now) };

export async function moveComplaint(user, id, { action, text }) {
  const c = await loadAllowed(user, id, action);
  await STEPS[action](user, c, text, new Date());
  return c;
}
