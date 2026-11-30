import mongoose from 'mongoose';
import { MAX_TEXT, MESSAGE_KINDS } from '../constants/tickets.js';

const { ObjectId } = mongoose.Schema.Types;

/** One message in a ticket's chat. `images` only lists ids; the files are in Blob. */
const ticketMessageSchema = new mongoose.Schema(
  {
    ticket: { type: ObjectId, ref: 'Ticket', required: true },
    author: { type: ObjectId, ref: 'User', default: null },
    authorName: { type: String, maxlength: 120 },
    authorRole: { type: String, maxlength: 20 },
    kind: { type: String, enum: MESSAGE_KINDS, default: 'comment' },
    text: { type: String, trim: true, maxlength: MAX_TEXT, default: '' },
    images: { type: [ObjectId], default: [] },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

ticketMessageSchema.index({ ticket: 1, createdAt: 1 });

export const TicketMessage = mongoose.models.TicketMessage || mongoose.model('TicketMessage', ticketMessageSchema);
