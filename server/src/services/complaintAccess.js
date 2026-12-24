import mongoose from 'mongoose';
import { OPEN_STATUSES } from '../constants/complaints.js';
import { Complaint } from '../models/index.js';
import { notFound } from '../utils/errors.js';
import { isAdmin } from './permissionService.js';

/**
 * Who may see a complaint. Everyone with the section sees them all, except a
 * complaint about our own customer service: only the administrator, until he
 * hands it to someone, so nobody ends up answering a complaint about himself.
 */
const PRIVATE = { kind: 'complaint', type: 'service' };
const isPrivate = (c) => c.kind === PRIVATE.kind && c.type === PRIVATE.type;

export const visibleTo = (user) => (isAdmin(user) ? {} : { $or: [{ kind: { $ne: PRIVATE.kind } }, { type: { $ne: PRIVATE.type } }, { assignee: user._id }] });
export const canSeeComplaint = (user, c) => isAdmin(user) || !isPrivate(c) || String(c.assignee?._id || c.assignee) === String(user._id);

/** The complaint, or the same 404 whether it does not exist or is not his to see. */
export async function loadComplaintFor(user, id) {
  const c = mongoose.isValidObjectId(id) ? await Complaint.findById(id) : null;
  if (!c || !canSeeComplaint(user, c)) throw notFound('الشكوى غير موجودة');
  return c;
}

export const hasWaitingApproval = (c) => c.approvals.some((a) => a.state === 'waiting');

/** What this person may do right now; the screen shows exactly these. `edit` = he holds the section with edit. */
export function complaintActions(user, c, edit) {
  const open = edit && OPEN_STATUSES.includes(c.status);
  const complaint = c.kind === 'complaint';
  return {
    write: open,
    note: edit,
    assign: open && (isAdmin(user) || !isPrivate(c)),
    solve: open && complaint && !hasWaitingApproval(c),
    review: open && !complaint,
    askApproval: open && complaint && !hasWaitingApproval(c),
    close: edit && c.status === 'solved',
    reopen: edit && complaint && (c.status === 'solved' || (c.status === 'closed' && isAdmin(user))),
  };
}
