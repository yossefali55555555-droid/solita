import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/** A picture of a product made here. The file is in the Blob store; the store page shows it through `/api/public/product-images`. */
const productImageSchema = new mongoose.Schema(
  {
    pathname: { type: String, required: true, maxlength: 300 },
    bytes: { type: Number, required: true },
    contentType: { type: String, required: true, maxlength: 40 },
    uploader: { type: ObjectId, ref: 'User', required: true },
    /** The save that sent it to EasyOrders. From then on it is never deleted by itself: a product may be showing it. */
    edit: { type: ObjectId, ref: 'ProductEdit', default: null },
  },
  { timestamps: true },
);

productImageSchema.index({ edit: 1, createdAt: 1 });

export const ProductImage = mongoose.models.ProductImage || mongoose.model('ProductImage', productImageSchema);
