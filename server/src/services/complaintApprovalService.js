import { APPROVAL_KINDS } from '../constants/complaints.js';
import { Complaint, ComplaintMessage, CouponAssignment, User } from '../models/index.js';
import { badRequest, conflict, notFound, serviceUnavailable, unprocessable } from '../utils/errors.js';
import { commit, line, loadAllowed, markReplied } from './complaintService.js';
import { assignManually, markCouponSent, normalizeCode } from './couponService.js';
import { queueComplaintEmail } from './customerEmailService.js';
import { isAdmin } from './permissionService.js';
import { closeApprovalTicket, createTicket } from './ticketService.js';
import { loadTicketFor } from './ticketAccess.js';

/**
 * Discounts and permissions inside a complaint (owner's rule, 2026-12-24):
 * the employee asks, the administrator gets it as a ticket and decides, and
 * only then can the employee tell the customer. An approval is a permission:
 * refunds and exchanges are still done from their own screens.
 */

const what = (a) => `${APPROVAL_KINDS[a.kind]}${a.value ? ` (${a.value})` : ''}`;

// ---------------------------------------------------------------- the discount code

const discountOf = (row) => (Number(row.eo?.value) > 0 ? `${row.eo.value}${row.eo.value_type === 'percentage' ? '%' : ' ج.م'}` : null);

/** For the administrator while he decides: the customer's code if he has one, and the next free ones. */
async function couponChoices(c) {
  const select = 'code eo.value eo.value_type';
  const [own, free] = await Promise.all([
    c.phoneNormalized ? CouponAssignment.findOne({ phoneNormalized: c.phoneNormalized }).select(select).lean() : null,
    CouponAssignment.find({ phoneNormalized: null, bound: { $ne: false } }).sort({ seq: 1 }).limit(10).select(select).lean(),
  ]);
  const shape = (row) => ({ code: row.code, discount: discountOf(row) });
  return { own: own && shape(own), free: free.map(shape) };
}

/** Check a code and tie it to the customer when it is one of ours. A code we do not know is one he made in EasyOrders. */
async function giveCode(admin, c, typed) {
  const code = normalizeCode(typed);
  if (c.isTest) return code; // a trial never uses up a real code
  const row = await CouponAssignment.findOne({ code }).lean();
  if (!row || row.bound === false) return code;
  if (!c.phoneNormalized) throw unprocessable('هذا الكود يرتبط برقم هاتف، والعميل ترك بريدًا إلكترونيًا فقط. اكتب كودًا غير مرتبط من EasyOrders.', 'CODE_NEEDS_PHONE');
  if (row.phoneNormalized === c.phoneNormalized) return code;
  if (row.phoneNormalized) throw conflict('هذا الكود مخصص لعميل آخر', 'CODE_TAKEN');
  const own = await CouponAssignment.findOne({ phoneNormalized: c.phoneNormalized }).select('code').lean();
  if (own) throw conflict(`العميل لديه كود بالفعل: ${own.code}. استخدمه أو اكتب كودًا غير مرتبط من EasyOrders.`, 'HAS_CODE');
  await assignManually(row._id, { phone: c.phoneNormalized, name: c.name }, admin);
  return code;
}

// ---------------------------------------------------------------- asking

export async function askApproval(user, id, { kind, value, reason, code }) {
  const c = await loadAllowed(user, id, 'askApproval');
  const ask = c.approvals.create({ kind, value, reason, by: user._id });
  if (isAdmin(user)) {
    // His own decision: nobody to ask.
    if (kind === 'discount' && !code) throw badRequest('اكتب كود الخصم', 'CODE_MISSING');
    ask.set({ state: 'approved', approvedValue: value, decidedAt: new Date(), code: kind === 'discount' ? await giveCode(user, c, code) : '' });
    c.approvals.push(ask);
    await commit(c, [line(user, 'system', `وافق على: ${what(ask)}`)]);
    return c;
  }
  const admin = await User.findOne({ role: 'admin', isActive: true }).select('_id').lean();
  if (!admin) throw serviceUnavailable();
  c.approvals.push(ask);
  if (!c.assignee) c.assignee = user._id;
  const [note] = await commit(c, [line(user, 'system', `طلب موافقة الإدارة على: ${what(ask)}. السبب: ${reason}`)]);
  try {
    const ticket = await createTicket(
      user,
      { title: `طلب موافقة: ${what(ask)} للشكوى ${c.number}`, text: reason, assigneeId: admin._id, link: { type: 'complaint', ref: String(c._id) } },
      { approval: { complaint: c._id, item: ask._id } },
    );
    await Complaint.updateOne({ _id: c._id, 'approvals._id': ask._id }, { $set: { 'approvals.$.ticket': ticket.id, 'approvals.$.ticketNumber': ticket.number } });
  } catch (err) {
    // Without its ticket nobody would ever decide it.
    await Complaint.updateOne({ _id: c._id }, { $pull: { approvals: { _id: ask._id } }, $inc: { __v: 1, messageCount: -1 } });
    await ComplaintMessage.deleteOne({ _id: note._id });
    throw err;
  }
  return c;
}

// ---------------------------------------------------------------- deciding (from the ticket)

/** What the ticket page shows about the request, or null for an ordinary ticket. */
export async function approvalOfTicket(user, id) {
  const ticket = await loadTicketFor(user, id);
  if (!ticket.approval) return null;
  const c = await Complaint.findById(ticket.approval.complaint).lean();
  const a = c?.approvals.find((x) => String(x._id) === String(ticket.approval.item));
  if (!a) return null;
  const deciding = isAdmin(user) && a.state === 'waiting';
  return {
    complaint: { id: String(c._id), number: c.number },
    kind: a.kind,
    value: a.value,
    state: a.state,
    approvedValue: a.approvedValue,
    code: a.code,
    rejection: a.rejection,
    coupons: deciding && a.kind === 'discount' ? await couponChoices(c) : null,
  };
}

export async function decideApproval(admin, ticketId, { approve, value, code, reason }) {
  const ticket = await loadTicketFor(admin, ticketId);
  if (!ticket.approval) throw notFound('لا يوجد طلب موافقة في هذه التذكرة');
  const { complaint, item } = ticket.approval;
  const waiting = { _id: complaint, approvals: { $elemMatch: { _id: item, state: 'waiting' } } };
  const now = new Date();
  const set = (fields) => ({ $set: Object.fromEntries(Object.entries(fields).map(([k, v]) => [`approvals.$.${k}`, v])), $inc: { __v: 1 } });

  // Taking the decision first means two clicks can never give two codes.
  const c = await Complaint.findOneAndUpdate(waiting, set(approve ? { state: 'approved', decidedAt: now } : { state: 'rejected', decidedAt: now, rejection: reason }), { returnDocument: 'after' });
  if (!c) throw conflict('اتُّخذ القرار في هذا الطلب من قبل', 'ALREADY_DECIDED');
  const a = c.approvals.id(item);
  const given = `${APPROVAL_KINDS[a.kind]}${value || a.value ? ` (${value || a.value})` : ''}`;
  if (approve) {
    try {
      if (a.kind === 'discount' && !code) throw badRequest('اكتب كود الخصم', 'CODE_MISSING');
      const tied = a.kind === 'discount' ? await giveCode(admin, c, code) : '';
      await Complaint.updateOne({ _id: complaint, 'approvals._id': item }, set({ code: tied, approvedValue: value || a.value }));
    } catch (err) {
      await Complaint.updateOne({ _id: complaint, 'approvals._id': item }, set({ state: 'waiting', decidedAt: null }));
      throw err;
    }
  }
  const text = approve ? `وافق على: ${given}` : `رفض طلب: ${what(a)}. السبب: ${reason}`;
  await ComplaintMessage.create({ complaint, ...line(admin, 'system', text) });
  await Complaint.updateOne({ _id: complaint }, { $set: { lastActivityAt: now }, $inc: { messageCount: 1 } });
  await closeApprovalTicket(ticket, admin, approve ? `تمت الموافقة: ${given}. يمكنك إبلاغ العميل من صفحة الشكوى.` : `رُفض الطلب: ${reason}`);
  return approvalOfTicket(admin, ticketId);
}

// ---------------------------------------------------------------- telling the customer

export async function tellCustomer(user, id, approvalId, { text }) {
  const c = await loadAllowed(user, id, 'write');
  const a = c.approvals.id(approvalId);
  if (!a) throw notFound('الطلب غير موجود');
  if (a.state !== 'approved') throw unprocessable('لا يمكن إبلاغ العميل قبل موافقة الإدارة', 'NOT_APPROVED');
  if (a.toldAt) throw conflict('أُبلغ العميل من قبل', 'ALREADY_TOLD');
  const now = new Date();
  a.toldAt = now;
  a.toldBy = user._id;
  if (c.status !== 'waiting') markReplied(c, user, now);
  const [message] = await commit(c, [line(user, 'reply', text)], now);
  await queueComplaintEmail(c, 'reply', message);
  if (a.code && !c.isTest) {
    // The code's year starts the day the customer gets it.
    const row = await CouponAssignment.findOne({ code: a.code, phoneNormalized: { $ne: null } }).select('_id').lean();
    if (row) await markCouponSent(row._id, user);
  }
  return c;
}
