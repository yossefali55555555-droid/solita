import mongoose from 'mongoose';
import { APPROVAL_KINDS, APPROVAL_STATES, COMPLAINT_KINDS, COMPLAINT_SOURCES, COMPLAINT_STATUSES, TYPE_KEYS } from '../constants/complaints.js';

const { ObjectId } = mongoose.Schema.Types;
const date = { type: Date, default: null };
const user = { type: ObjectId, ref: 'User', default: null };

/**
 * A discount or a permission the employee asked the administrator for. The
 * decision lives here (closed tickets are deleted after six months); the
 * ticket only carries the question to him.
 */
const approvalSchema = new mongoose.Schema({
  kind: { type: String, enum: Object.keys(APPROVAL_KINDS), required: true },
  value: { type: String, maxlength: 60, default: '' }, // asked for
  reason: { type: String, maxlength: 500, default: '' },
  state: { type: String, enum: APPROVAL_STATES, default: 'waiting' },
  ticket: { type: ObjectId, ref: 'Ticket', default: null }, // null: the administrator gave it himself
  ticketNumber: { type: Number, default: null },
  by: user,
  at: { type: Date, default: Date.now },
  approvedValue: { type: String, maxlength: 60, default: '' },
  code: { type: String, maxlength: 60, default: '' },
  rejection: { type: String, maxlength: 500, default: '' },
  decidedAt: date,
  toldAt: date, // the customer was told
  toldBy: user,
});

/** Feature 4: a complaint or a suggestion, from anyone. The conversation is in ComplaintMessage. */
const complaintSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, maxlength: 12 }, // ST-48271, random
    kind: { type: String, enum: COMPLAINT_KINDS, required: true },
    type: { type: String, enum: TYPE_KEYS, required: true },
    name: { type: String, maxlength: 80, default: '' },
    phoneNormalized: { type: String, maxlength: 20, default: null },
    email: { type: String, maxlength: 160, default: null },
    /** The order it is about. A number that matched nothing stays as typed. */
    order: { type: ObjectId, ref: 'Order', default: null },
    typedOrder: { type: String, maxlength: 20, default: '' },
    courier: user, // complaints about how the courier behaved; shown to the administrator only
    isTest: { type: Boolean, default: false },

    source: { type: String, enum: Object.keys(COMPLAINT_SOURCES), required: true },
    createdBy: user, // the employee who took it, null from the site
    status: { type: String, enum: COMPLAINT_STATUSES, default: 'received' },
    assignee: user,

    messageCount: { type: Number, default: 0 },
    lastActivityAt: { type: Date, default: Date.now },
    firstReplyAt: date,
    replyDue: date, // set while the customer waits for an answer from us
    solveDue: date,
    waitingSince: date,
    waitedMs: { type: Number, default: 0 },
    lateAlertedAt: date,
    solvedAt: date,
    closedAt: date,
    reopenCount: { type: Number, default: 0 },
    stars: { type: Number, min: 1, max: 5, default: null }, // the customer's rating of the solution
    approvals: { type: [approvalSchema], default: [] },
  },
  // Two employees on the same complaint: the second save fails instead of undoing the first.
  { timestamps: true, optimisticConcurrency: true },
);

complaintSchema.index({ number: 1 }, { unique: true });
complaintSchema.index({ status: 1, lastActivityAt: -1 });
complaintSchema.index({ assignee: 1, status: 1 });
complaintSchema.index({ order: 1 });
complaintSchema.index({ phoneNormalized: 1 });
complaintSchema.index({ courier: 1, createdAt: -1 });
complaintSchema.index({ createdAt: -1 });

export const Complaint = mongoose.models.Complaint || mongoose.model('Complaint', complaintSchema);
