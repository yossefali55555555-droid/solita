import mongoose from 'mongoose';
import { Ticket } from '../models/index.js';
import { notFound } from '../utils/errors.js';
import { isAdmin } from './permissionService.js';

/**
 * Who may see a ticket and what each person may do with it right now.
 * Kept apart from ticketService so the image service can use it too.
 */

export const ACTIVE_STATUSES = ['open', 'in_progress', 'awaiting_review', 'reopened'];
export const WORKING_STATUSES = ['open', 'in_progress', 'reopened'];

export const same = (a, b) => String(a) === String(b);
export const oid = (v) => (v && mongoose.isValidObjectId(v) ? String(v) : null);

export const isParticipant = (ticket, user) =>
  (ticket.participants || []).some((p) => same(p, user._id)) || same(ticket.creator, user._id) || same(ticket.assignee, user._id);

/** The administrator sees every ticket; anyone else only his own (creator or assignee). */
export const canSeeTicket = (user, ticket) => isAdmin(user) || isParticipant(ticket, user);

/** The ticket, or 404 (never a hint that a ticket one may not see exists). */
export async function loadTicketFor(actor, id) {
  const v = oid(id);
  if (!v) throw notFound('التذكرة غير موجودة');
  const ticket = await Ticket.findById(v);
  if (!ticket || !canSeeTicket(actor, ticket)) throw notFound('التذكرة غير موجودة');
  return ticket;
}

/** Everything a viewer may do with this ticket right now (the screen shows exactly these buttons). */
export function actionsFor(user, ticket) {
  const admin = isAdmin(user);
  const closed = ticket.status === 'closed';
  const isCreator = same(ticket.creator, user._id);
  const isAssignee = same(ticket.assignee, user._id);
  const working = WORKING_STATUSES.includes(ticket.status);
  // Feature 4: a request for approval ends with the administrator's decision, nothing else.
  const approval = Boolean(ticket.approval);
  return {
    comment: !closed && (admin || isCreator || isAssignee),
    solve: !admin && isAssignee && working,
    requestClose: !admin && isCreator && working && !approval,
    close: admin && !closed && !approval,
    reject: admin && ticket.status === 'awaiting_review',
    reassign: admin && !closed && !approval,
    reopen: admin && closed && !approval,
    decide: admin && !closed && approval,
    deleteImages: admin,
  };
}
