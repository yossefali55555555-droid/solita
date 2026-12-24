import mongoose from 'mongoose';
import { COMPLAINT_MESSAGE_KINDS, MAX_COMPLAINT_TEXT } from '../constants/complaints.js';

const { ObjectId } = mongoose.Schema.Types;

/** One line of a complaint's conversation. `author` is empty when the customer wrote it himself. */
const complaintMessageSchema = new mongoose.Schema(
  {
    complaint: { type: ObjectId, ref: 'Complaint', required: true },
    kind: { type: String, enum: COMPLAINT_MESSAGE_KINDS, required: true },
    text: { type: String, required: true, maxlength: MAX_COMPLAINT_TEXT },
    author: { type: ObjectId, ref: 'User', default: null },
    authorName: { type: String, maxlength: 120, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

complaintMessageSchema.index({ complaint: 1, createdAt: 1 });

export const ComplaintMessage = mongoose.models.ComplaintMessage || mongoose.model('ComplaintMessage', complaintMessageSchema);
