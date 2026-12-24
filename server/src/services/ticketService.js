import mongoose from 'mongoose';
import {
  MAX_MESSAGES_PER_TICKET,
  MAX_OPEN_PER_CREATOR,
  OVERDUE_MS,
  TICKET_PRIORITY_AR,
  TICKET_STATUS_AR,
  UNREAD_WINDOW_MS,
} from '../constants/tickets.js';
import { Order, Ticket, TicketMessage, User } from '../models/index.js';
import { badRequest, conflict, forbidden, isDuplicateKeyError, unprocessable } from '../utils/errors.js';
import { isAdmin, hasSection } from './permissionService.js';
import { ACTIVE_STATUSES, actionsFor, isParticipant, loadTicketFor as loadTicket, oid, same } from './ticketAccess.js';
import { attachImages, deleteTicketImages, imageStates, imagesEnabled, takePending } from './ticketImageService.js';
import { decodeCustomerKey, encodeCustomerKey } from './visibilityService.js';
import { recordActivitySafely } from './activityService.js';
import { loadComplaintFor } from './complaintAccess.js';
import { emailAssigned, emailSolution } from './ticketMail.js';

/**
 * Tickets between staff (phase 6, SPEC (و)); the rules live here:
 *  - Visibility: a moderator sees only tickets where he is the creator or the
 *    assignee (a stranger gets 404, never a hint that it exists). The
 *    administrator sees every ticket; nobody is told about it.
 *  - Only the administrator closes, rejects, reassigns or reopens.
 *  - The assignee sends «تم تقديم الحل», the creator asks for closing; both
 *    enter the same review queue (awaiting_review).
 *  - Every change writes one line to StaffActivity (never the message text).
 */

const cut = (s, n = 60) => (String(s || '').length > n ? `${String(s).slice(0, n)}…` : String(s || ''));
const q = (x) => `«${x}»`;

// ---------------------------------------------------------------- side effects (never change the ticket)

/** Email and image clean-up run after the ticket is saved; a failure is only logged by them. */
const after = {
  assigned: (ticket, sender, recipient) => emailAssigned(ticket, sender, recipient).catch(() => null),
  solution: (ticket, sender) => emailSolution(ticket, sender).catch(() => null),
  closed: (ticket, actor) => deleteTicketImages(ticket, actor).catch(() => null),
};

// ---------------------------------------------------------------- shaping

const isOverdue = (t, now) => t.status !== 'closed' && now - new Date(t.lastActivityAt) > OVERDUE_MS;

function readAt(ticket, user) {
  const r = ticket.reads;
  if (!r) return null;
  const v = typeof r.get === 'function' ? r.get(String(user._id)) : r[String(user._id)];
  return v ? new Date(v) : null;
}

/** Unread for this user: somebody else touched it after he last opened it. */
function isUnread(ticket, user) {
  if (!isParticipant(ticket, user)) return false;
  if (same(ticket.lastActivityBy, user._id)) return false;
  const seen = readAt(ticket, user);
  return !seen || new Date(ticket.lastActivityAt) > seen;
}

const LINK_PATHS = { order: (r) => `/admin/orders/${r}`, courier: (r) => `/admin/couriers/${r}`, customer: (r) => `/admin/customers/${r}`, complaint: (r) => `/admin/complaints/${r}` };

function person(doc, fallback = 'محذوف') {
  if (!doc) return { id: null, name: fallback, role: null };
  return { id: String(doc._id), name: doc.name, role: doc.role };
}

function shapeTicket(t, user, now = new Date()) {
  return {
    id: String(t._id),
    number: t.number,
    title: t.title,
    status: t.status,
    statusLabel: TICKET_STATUS_AR[t.status],
    priority: t.priority,
    priorityLabel: TICKET_PRIORITY_AR[t.priority],
    creator: person(t.creator),
    assignee: person(t.assignee),
    link: t.link ? { type: t.link.type, label: t.link.label || null, to: LINK_PATHS[t.link.type]?.(t.link.ref) || null } : null,
    reopenCount: t.reopenCount || 0,
    messageCount: t.messageCount || 0,
    createdAt: t.createdAt,
    lastActivityAt: t.lastActivityAt,
    closedAt: t.closedAt || null,
    overdue: isOverdue(t, now),
    unread: isUnread(t, user),
    mine: { creator: same(t.creator?._id || t.creator, user._id), assignee: same(t.assignee?._id || t.assignee, user._id) },
    actions: actionsFor(user, { ...t, creator: t.creator?._id || t.creator, assignee: t.assignee?._id || t.assignee }),
  };
}

const POPULATE = [
  { path: 'creator', select: 'name role' },
  { path: 'assignee', select: 'name role' },
];

// ---------------------------------------------------------------- recipients and links

const activeModerator = (u) => u.role === 'moderator' && (u.status || 'active') === 'active';

/** People the user may open a ticket for: the administrator and active moderators, except himself. */
export async function listRecipients(actor) {
  const users = await User.find({ role: { $in: ['admin', 'moderator'] }, _id: { $ne: actor._id } }).select('name role status').sort({ role: 1, name: 1 }).lean();
  return users.filter((u) => u.role === 'admin' || activeModerator(u)).map((u) => ({ id: String(u._id), name: u.name, role: u.role }));
}

async function recipientOrThrow(actor, id) {
  const v = oid(id);
  const user = v && (await User.findById(v).select('name role status email'));
  if (!user || !(user.role === 'admin' || activeModerator(user))) throw badRequest('المستلم غير موجود أو حسابه موقوف');
  if (same(user._id, actor._id)) throw badRequest('لا يمكن إسناد التذكرة لنفسك');
  return user;
}

const orderNumber = (o) => (o ? String(o.easyOrdersShortId ?? o.easyOrdersId ?? '؟') : '؟');

/**
 * Validate a link and keep only a number or a name for display. The staff member
 * needs the matching section himself, so a ticket can never be used to read
 * what he could not open (opening the link still goes through the normal checks).
 */
async function resolveLink(actor, link, viewerPhone) {
  if (!link) return undefined;
  const needs = { order: 'orders', customer: 'customers', courier: 'couriers', complaint: 'complaints' }[link.type];
  if (!isAdmin(actor) && !hasSection(actor, needs, 'view')) throw forbidden('لا تملك صلاحية ربط هذا النوع');
  if (link.type === 'order') {
    const id = oid(link.ref);
    const order = id && (await Order.findById(id).select('easyOrdersShortId easyOrdersId').lean());
    if (!order) throw badRequest('الطلب غير موجود');
    return { type: 'order', ref: String(order._id), label: `طلب ${orderNumber(order)}` };
  }
  if (link.type === 'courier') {
    const id = oid(link.ref);
    const courier = id && (await User.findOne({ _id: id, role: 'courier' }).select('name').lean());
    if (!courier) throw badRequest('المندوب غير موجود');
    return { type: 'courier', ref: String(courier._id), label: `مندوب ${courier.name}` };
  }
  if (link.type === 'complaint') {
    const complaint = await loadComplaintFor(actor, link.ref);
    return { type: 'complaint', ref: String(complaint._id), label: `شكوى ${complaint.number}` };
  }
  // Customer: the key is the phone itself for those who may see numbers, else already opaque. Only the opaque key is kept.
  const raw = String(link.ref).startsWith('c_') ? decodeCustomerKey(link.ref) : viewerPhone ? String(link.ref) : null;
  if (!raw) throw badRequest('مفتاح العميل غير صالح');
  const order = await Order.findOne({ 'customer.phoneNormalized': raw }).select('customer.name').lean();
  if (!order) throw badRequest('العميل غير موجود');
  return { type: 'customer', ref: encodeCustomerKey(raw), label: `عميل ${order.customer?.name || ''}`.trim() };
}

// ---------------------------------------------------------------- writing helpers

async function nextNumber() {
  const last = await Ticket.findOne().sort({ number: -1 }).select('number').lean();
  return (last?.number || 0) + 1;
}

const ticketTarget = (t) => ({ type: 'ticket', id: t._id, label: `تذكرة ${t.number}` });

async function addMessage(ticket, actor, { kind = 'comment', text = '', images = [] }, now = new Date()) {
  const [message] = await TicketMessage.create([
    { ticket: ticket._id, author: actor?._id || null, authorName: actor?.name || 'النظام', authorRole: actor?.role || 'system', kind, text, images },
  ]);
  ticket.messageCount = (ticket.messageCount || 0) + 1;
  ticket.lastActivityAt = now;
  ticket.lastActivityBy = actor?._id || null;
  return message;
}

function markRead(ticket, user, now = new Date()) {
  if (!ticket.reads) ticket.reads = new Map();
  ticket.reads.set(String(user._id), now);
}

const picturesNote = (images) => (images.length ? ` (مع ${images.length} صور)` : '');

function assertRoom(ticket) {
  if ((ticket.messageCount || 0) >= MAX_MESSAGES_PER_TICKET) throw unprocessable('وصلت التذكرة إلى الحد الأقصى من الرسائل');
}

// ---------------------------------------------------------------- create

export async function createTicket(actor, { title, text, assigneeId, priority = 'normal', link }, { viewerPhone = false, approval } = {}) {
  const assignee = await recipientOrThrow(actor, assigneeId);
  const open = await Ticket.countDocuments({ creator: actor._id, status: { $in: ACTIVE_STATUSES } });
  if (open >= MAX_OPEN_PER_CREATOR) throw unprocessable('لديك عدد كبير من التذاكر المفتوحة، أغلق بعضها أولًا');
  const resolved = await resolveLink(actor, link, viewerPhone);
  const now = new Date();
  let ticket = null;
  for (let attempt = 0; attempt < 5 && !ticket; attempt += 1) {
    try {
      ticket = new Ticket({
        number: await nextNumber(),
        title,
        priority,
        creator: actor._id,
        assignee: assignee._id,
        participants: [actor._id, assignee._id],
        link: resolved,
        approval,
        lastActivityAt: now,
        lastActivityBy: actor._id,
        reads: { [String(actor._id)]: now },
      });
      await ticket.save();
    } catch (err) {
      ticket = null;
      if (!isDuplicateKeyError(err) || attempt === 4) throw err;
    }
  }
  await addMessage(ticket, actor, { text }, now);
  await ticket.save();
  await recordActivitySafely({
    actor,
    action: 'ticket.created',
    sentence: `فتح التذكرة رقم ${ticket.number} ${q(cut(title))} إلى ${assignee.name}${priority === 'urgent' ? ' (عاجل)' : ''}`,
    targets: [ticketTarget(ticket)],
  });
  await after.assigned(ticket, actor, assignee);
  return getTicketForResponse(actor, ticket._id);
}

// ---------------------------------------------------------------- read

export async function listTickets(actor, { status, creator, assignee, overdue, scope, q: search, page = 1, limit = 30 } = {}) {
  const now = new Date();
  const filter = {};
  const admin = isAdmin(actor);
  // The administrator sees everything by default (scope "mine" narrows to his own); a moderator only ever sees his own.
  if (!admin || scope === 'mine') filter.participants = actor._id;
  if (status === 'active') filter.status = { $in: ACTIVE_STATUSES };
  else if (status) filter.status = status;
  if (admin) {
    if (creator && oid(creator)) filter.creator = oid(creator);
    if (assignee && oid(assignee)) filter.assignee = oid(assignee);
  }
  if (overdue) {
    filter.status = { $in: ACTIVE_STATUSES };
    filter.lastActivityAt = { $lt: new Date(now - OVERDUE_MS) };
  }
  if (search) {
    const s = String(search).trim().slice(0, 60);
    if (/^\d{1,9}$/.test(s)) filter.number = Number(s);
    else filter.title = { $regex: s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  }
  const size = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const skip = (Math.max(Number(page) || 1, 1) - 1) * size;
  const base = !admin || scope === 'mine' ? { participants: actor._id } : {};
  const [rows, total, summary] = await Promise.all([
    Ticket.find(filter).sort({ lastActivityAt: -1 }).skip(skip).limit(size).populate(POPULATE).lean(),
    Ticket.countDocuments(filter),
    summaryFor(base, now),
  ]);
  return { items: rows.map((r) => shapeTicket(r, actor, now)), total, page: Math.max(Number(page) || 1, 1), limit: size, summary };
}

async function summaryFor(base, now) {
  const [rows, late] = await Promise.all([
    Ticket.aggregate([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Ticket.countDocuments({ ...base, status: { $in: ACTIVE_STATUSES }, lastActivityAt: { $lt: new Date(now - OVERDUE_MS) } }),
  ]);
  const by = Object.fromEntries(rows.map((r) => [r._id, r.n]));
  const active = ACTIVE_STATUSES.reduce((sum, s) => sum + (by[s] || 0), 0);
  return { active, awaitingReview: by.awaiting_review || 0, closed: by.closed || 0, overdue: late };
}

async function getTicketForResponse(actor, id) {
  const t = await Ticket.findById(id).populate(POPULATE).lean();
  return shapeTicket(t, actor);
}

/** One ticket with its messages. Opening it marks it read for the person who opened it. */
export async function getTicket(actor, id) {
  const ticket = await loadTicket(actor, id);
  const now = new Date();
  const [messages, pictures] = await Promise.all([
    TicketMessage.find({ ticket: ticket._id }).sort({ createdAt: 1 }).limit(MAX_MESSAGES_PER_TICKET + 5).lean(),
    imageStates(ticket._id, now),
  ]);
  const shaped = await getTicketForResponse(actor, ticket._id);
  await Ticket.updateOne({ _id: ticket._id }, { $set: { [`reads.${String(actor._id)}`]: now } });
  return {
    ticket: shaped,
    imagesEnabled: imagesEnabled(),
    messages: messages.map((m) => ({
      id: String(m._id),
      kind: m.kind,
      text: m.text,
      author: { id: m.author ? String(m.author) : null, name: m.authorName || 'النظام', role: m.authorRole || 'system' },
      // A picture that was deleted (ticket closed, 30 days, by hand) shows as «available: false».
      images: (m.images || []).map((id) => pictures.get(String(id)) || { id: String(id), bytes: 0, available: false }),
      createdAt: m.createdAt,
      mine: m.author ? same(m.author, actor._id) : false,
    })),
  };
}

// ---------------------------------------------------------------- unread counter (attached to /auth/me)

/**
 * How many tickets need this person: the administrator counts every ticket
 * awaiting his review; everyone counts tickets he takes part in where the
 * other side moved after he last opened it. One indexed query, no new collection.
 */
export async function unreadCount(user, now = new Date()) {
  if (!user || !['admin', 'moderator'].includes(user.role)) return 0;
  const since = new Date(now - UNREAD_WINDOW_MS);
  const or = [{ participants: user._id, lastActivityAt: { $gte: since } }];
  if (isAdmin(user)) or.push({ status: 'awaiting_review' });
  const rows = await Ticket.find({ $or: or }).select('status participants creator assignee lastActivityAt lastActivityBy reads').limit(500).lean();
  return rows.filter((t) => (isAdmin(user) && t.status === 'awaiting_review') || isUnread(t, user)).length;
}

// ---------------------------------------------------------------- actions

function textRequired(text, message = 'اكتب نص الرسالة') {
  if (!String(text || '').trim()) throw badRequest(message);
}

/** A reply in the chat (participants and the administrator). The assignee's first reply moves the ticket to «قيد التنفيذ». */
export async function postMessage(actor, id, { text = '', imageIds = [] }) {
  const ticket = await loadTicket(actor, id);
  if (!actionsFor(actor, ticket).comment) throw unprocessable('التذكرة مغلقة، لا يمكن الرد عليها');
  const images = await takePending(actor, ticket, imageIds);
  if (!images.length) textRequired(text);
  assertRoom(ticket);
  const now = new Date();
  if (isAdmin(actor) && !isParticipant(ticket, actor)) ticket.participants.push(actor._id);
  if (same(ticket.assignee, actor._id) && ['open', 'reopened'].includes(ticket.status)) ticket.status = 'in_progress';
  const message = await addMessage(ticket, actor, { text, images }, now);
  await attachImages(images, message._id);
  markRead(ticket, actor, now);
  await ticket.save();
  await recordActivitySafely({ actor, action: 'ticket.replied', sentence: `رد على التذكرة رقم ${ticket.number}${picturesNote(images)}`, targets: [ticketTarget(ticket)] });
  return getTicket(actor, ticket._id);
}

/** «تم تقديم الحل»: the assignee only. The ticket waits for the administrator. */
export async function submitSolution(actor, id, { text = '', imageIds = [] }) {
  const ticket = await loadTicket(actor, id);
  if (!actionsFor(actor, ticket).solve) throw forbidden('تقديم الحل للمسند إليه فقط وأثناء العمل على التذكرة');
  textRequired(text, 'اكتب الحل');
  const images = await takePending(actor, ticket, imageIds);
  assertRoom(ticket);
  const now = new Date();
  ticket.status = 'awaiting_review';
  const message = await addMessage(ticket, actor, { kind: 'solution', text, images }, now);
  await attachImages(images, message._id);
  markRead(ticket, actor, now);
  await ticket.save();
  await recordActivitySafely({ actor, action: 'ticket.solution_sent', sentence: `تقديم الحل للتذكرة رقم ${ticket.number}${picturesNote(images)}`, targets: [ticketTarget(ticket)] });
  await after.solution(ticket, actor);
  return getTicket(actor, ticket._id);
}

/** The creator cannot close: he asks, and the request waits for the administrator like a solution. */
export async function requestClose(actor, id, { text = '', imageIds = [] } = {}) {
  const ticket = await loadTicket(actor, id);
  if (!actionsFor(actor, ticket).requestClose) throw forbidden('طلب الإغلاق لمنشئ التذكرة فقط وأثناء العمل عليها');
  const images = await takePending(actor, ticket, imageIds);
  assertRoom(ticket);
  const now = new Date();
  ticket.status = 'awaiting_review';
  const message = await addMessage(ticket, actor, { kind: 'close_request', text: text || 'طلب إغلاق التذكرة', images }, now);
  await attachImages(images, message._id);
  markRead(ticket, actor, now);
  await ticket.save();
  await recordActivitySafely({ actor, action: 'ticket.close_requested', sentence: `طلب إغلاق التذكرة رقم ${ticket.number}`, targets: [ticketTarget(ticket)] });
  await after.solution(ticket, actor);
  return getTicket(actor, ticket._id);
}

/** Administrator only. Closes at any stage (usually after a solution) and removes the images. */
export async function closeTicket(actor, id, { note = '' } = {}) {
  const ticket = await loadTicket(actor, id);
  if (!actionsFor(actor, ticket).close) throw forbidden('إغلاق التذكرة للأدمن فقط');
  const now = new Date();
  ticket.status = 'closed';
  ticket.closedAt = now;
  if (!isParticipant(ticket, actor)) ticket.participants.push(actor._id);
  await addMessage(ticket, actor, { kind: 'system', text: note ? `أُغلقت التذكرة: ${note}` : 'أُغلقت التذكرة' }, now);
  markRead(ticket, actor, now);
  await ticket.save();
  await recordActivitySafely({ actor, action: 'ticket.closed', sentence: `إغلاق التذكرة رقم ${ticket.number}`, targets: [ticketTarget(ticket)] });
  await after.closed(ticket, actor);
  return getTicket(actor, ticket._id);
}

/** Feature 4: the administrator decided a request for approval, so its ticket is finished. */
export async function closeApprovalTicket(ticket, admin, text) {
  const now = new Date();
  ticket.status = 'closed';
  ticket.closedAt = now;
  await addMessage(ticket, admin, { kind: 'system', text }, now);
  markRead(ticket, admin, now);
  await ticket.save();
  await recordActivitySafely({ actor: admin, action: 'ticket.approval_decided', sentence: `القرار في طلب الموافقة بالتذكرة رقم ${ticket.number}: ${text}`, targets: [ticketTarget(ticket)] });
  await after.closed(ticket, admin);
}

/** Administrator only: not accepted, so it goes back to work with a reason. */
export async function rejectSolution(actor, id, { reason }) {
  const ticket = await loadTicket(actor, id);
  if (!actionsFor(actor, ticket).reject) throw forbidden('الرفض متاح فقط للتذكرة بانتظار المراجعة');
  textRequired(reason, 'اكتب سبب الرفض');
  assertRoom(ticket);
  const now = new Date();
  ticket.status = 'reopened';
  ticket.reopenCount = (ticket.reopenCount || 0) + 1;
  if (!isParticipant(ticket, actor)) ticket.participants.push(actor._id);
  await addMessage(ticket, actor, { kind: 'rejection', text: reason }, now);
  markRead(ticket, actor, now);
  await ticket.save();
  await recordActivitySafely({ actor, action: 'ticket.rejected', sentence: `رفض الحل في التذكرة رقم ${ticket.number} وإعادة فتحها`, targets: [ticketTarget(ticket)] });
  return getTicket(actor, ticket._id);
}

/** Administrator only: hand the ticket to someone else. The old assignee stops seeing it. */
export async function reassignTicket(actor, id, { assigneeId }) {
  const ticket = await loadTicket(actor, id);
  if (!actionsFor(actor, ticket).reassign) throw forbidden('إعادة الإسناد للأدمن فقط');
  const assignee = await recipientOrThrow(actor, assigneeId);
  if (same(assignee._id, ticket.assignee)) throw conflict('التذكرة مسندة إليه بالفعل');
  if (same(assignee._id, ticket.creator)) throw badRequest('لا يمكن إسناد التذكرة لمن فتحها');
  const now = new Date();
  ticket.assignee = assignee._id;
  ticket.participants = [...new Set([String(ticket.creator), String(assignee._id), String(actor._id)])].map((x) => new mongoose.Types.ObjectId(x));
  ticket.status = 'open';
  await addMessage(ticket, actor, { kind: 'system', text: `أُسندت التذكرة إلى ${assignee.name}` }, now);
  markRead(ticket, actor, now);
  await ticket.save();
  await recordActivitySafely({ actor, action: 'ticket.reassigned', sentence: `إعادة إسناد التذكرة رقم ${ticket.number} إلى ${assignee.name}`, targets: [ticketTarget(ticket)] });
  await after.assigned(ticket, actor, assignee);
  return getTicket(actor, ticket._id);
}

/** Administrator only: bring a closed ticket back. */
export async function reopenTicket(actor, id, { reason = '' } = {}) {
  const ticket = await loadTicket(actor, id);
  if (!actionsFor(actor, ticket).reopen) throw forbidden('إعادة الفتح للأدمن فقط وللتذكرة المغلقة');
  const now = new Date();
  ticket.status = 'reopened';
  ticket.closedAt = null;
  ticket.reopenCount = (ticket.reopenCount || 0) + 1;
  await addMessage(ticket, actor, { kind: 'system', text: reason ? `أُعيد فتح التذكرة: ${reason}` : 'أُعيد فتح التذكرة' }, now);
  markRead(ticket, actor, now);
  await ticket.save();
  await recordActivitySafely({ actor, action: 'ticket.reopened', sentence: `إعادة فتح التذكرة رقم ${ticket.number}`, targets: [ticketTarget(ticket)] });
  return getTicket(actor, ticket._id);
}

/**
 * Activity descriptors, one per state-changing ticket route. The coverage test
 * fails when a route is added to the tickets router without an entry here.
 */
export const TICKET_ACTIVITY = Object.freeze({
  'POST /': 'ticket.created',
  'POST /:id/messages': 'ticket.replied',
  'POST /:id/solution': 'ticket.solution_sent',
  'POST /:id/close-request': 'ticket.close_requested',
  'POST /:id/close': 'ticket.closed',
  'POST /:id/decision': 'ticket.approval_decided',
  'POST /:id/reject': 'ticket.rejected',
  'POST /:id/reassign': 'ticket.reassigned',
  'POST /:id/reopen': 'ticket.reopened',
  // Pictures are written to the log together with the message that carries them.
  'POST /:id/images': 'ticket.replied',
  'POST /:id/images/delete': 'ticket.images_deleted',
  'POST /storage/delete-closed': 'ticket.images_deleted',
  'POST /storage/delete-older': 'ticket.images_deleted',
});
