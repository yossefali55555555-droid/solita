import mongoose from 'mongoose';
import { LINK_TYPES, MAX_TITLE, TICKET_PRIORITIES, TICKET_STATUSES } from '../constants/tickets.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * A ticket between staff (SPEC (و)). Small text-only document: images live in
 * Vercel Blob, only a tiny descriptor row (TicketImage) is kept here. Closed
 * tickets stay (a few KB each).
 */
const linkSchema = new mongoose.Schema(
  {
    type: { type: String, enum: LINK_TYPES, required: true },
    // Only an id (order, courier) or the opaque customer key: never a phone number.
    ref: { type: String, required: true, maxlength: 700 },
    // «طلب 1042» / «عميل أحمد» / «مندوب أحمد»: a number or a name, nothing else.
    label: { type: String, maxlength: 120 },
  },
  { _id: false },
);

const ticketSchema = new mongoose.Schema(
  {
    number: { type: Number, required: true },
    title: { type: String, required: true, trim: true, maxlength: MAX_TITLE },
    status: { type: String, enum: TICKET_STATUSES, default: 'open' },
    priority: { type: String, enum: TICKET_PRIORITIES, default: 'normal' },
    creator: { type: ObjectId, ref: 'User', required: true },
    assignee: { type: ObjectId, ref: 'User', required: true },
    // Who may see it besides the administrator: the creator and the assignee (and the admin once he replies).
    participants: { type: [ObjectId], default: [] },
    link: { type: linkSchema, default: undefined },
    // Feature 4: a discount or permission asked for inside a complaint (`item` = its row in `approvals`).
    approval: { type: new mongoose.Schema({ complaint: { type: ObjectId, ref: 'Complaint', required: true }, item: { type: ObjectId, required: true } }, { _id: false }), default: undefined },
    reopenCount: { type: Number, default: 0 },
    messageCount: { type: Number, default: 0 },
    lastActivityAt: { type: Date, default: Date.now },
    lastActivityBy: { type: ObjectId, ref: 'User', default: null },
    // userId -> last time that user opened the ticket (unread = activity newer than this).
    reads: { type: Map, of: Date, default: undefined },
    closedAt: { type: Date, default: null },
    imagesDeletedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

ticketSchema.index({ number: 1 }, { unique: true });
ticketSchema.index({ participants: 1, lastActivityAt: -1 });
ticketSchema.index({ status: 1, lastActivityAt: -1 });
ticketSchema.index({ creator: 1, status: 1 });
ticketSchema.index({ assignee: 1, status: 1 });

export const Ticket = mongoose.models.Ticket || mongoose.model('Ticket', ticketSchema);
