import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Feature 2-2: a defect photo taken by the courier at the door (partial
 * delivery, reason «عيب صناعة»). The picture lives in the private Vercel Blob
 * store; the database keeps only this ~200-byte row. Kept 90 days (owner,
 * 2026-12-16), or deleted earlier by the administrator.
 * Feature 2-4: also the photos a customer sends with an exchange request
 * (`customer: true`, no uploader).
 * Feature 4: also the photos he adds to a complaint (`complaint`, no order).
 */
const orderPhotoSchema = new mongoose.Schema(
  {
    order: { type: ObjectId, ref: 'Order', default: null, required: [function needsOrder() { return !this.complaint; }, 'order is required'] },
    uploader: { type: ObjectId, ref: 'User', required: [function needsUploader() { return !this.customer; }, 'uploader is required'] },
    customer: { type: Boolean, default: false },
    request: { type: ObjectId, ref: 'ExchangeRequest', default: null }, // set when a customer's request carries it
    review: { type: ObjectId, ref: 'DeliveryReview', default: null }, // set when a report carries it
    complaint: { type: ObjectId, ref: 'Complaint', default: null },
    message: { type: ObjectId, ref: 'ComplaintMessage', default: null }, // the line of the complaint it came with
    pathname: { type: String, required: true, maxlength: 200 },
    bytes: { type: Number, required: true },
    contentType: { type: String, maxlength: 40, default: 'image/webp' },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

orderPhotoSchema.index({ order: 1 });
orderPhotoSchema.index({ createdAt: 1 });
orderPhotoSchema.index({ review: 1 });

export const OrderPhoto = mongoose.models.OrderPhoto || mongoose.model('OrderPhoto', orderPhotoSchema);
