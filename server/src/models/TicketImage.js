import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Descriptor of one image kept in Vercel Blob (private store). The database
 * never holds the picture, only this ~200-byte row. The row is removed as
 * soon as the file is gone from Blob.
 */
const ticketImageSchema = new mongoose.Schema(
  {
    ticket: { type: ObjectId, ref: 'Ticket', required: true },
    message: { type: ObjectId, ref: 'TicketMessage', default: null },
    uploader: { type: ObjectId, ref: 'User', required: true },
    pathname: { type: String, required: true, maxlength: 200 },
    bytes: { type: Number, required: true },
    contentType: { type: String, maxlength: 40, default: 'image/webp' },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

ticketImageSchema.index({ ticket: 1 });
ticketImageSchema.index({ createdAt: 1 });
ticketImageSchema.index({ message: 1 });

export const TicketImage = mongoose.models.TicketImage || mongoose.model('TicketImage', ticketImageSchema);
