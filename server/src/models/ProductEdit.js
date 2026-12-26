import mongoose from 'mongoose';
import { EDIT_STATUSES, PRODUCT_PROBLEMS } from '../constants/products.js';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/** One save of a product on EasyOrders. `key` = one press of «حفظ», so pressing twice saves once. */
const productEditSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, maxlength: 120 },
    productId: { type: String, required: true, maxlength: 100 },
    status: { type: String, enum: EDIT_STATUSES, default: 'writing' },
    problem: { type: String, enum: [...Object.keys(PRODUCT_PROBLEMS), null], default: null },
    from: { type: Mixed, default: {} },
    to: { type: Mixed, default: {} },
    /** The whole product as EasyOrders had it before the save, to put it back by hand. Holds the cost: never sent to a browser. */
    backup: { type: Mixed, default: undefined, select: false },
    /** How the list shows the product after the save. */
    result: { type: Mixed, default: null },
    startedAt: { type: Date, default: Date.now },
    doneAt: { type: Date, default: null },
    by: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, minimize: false },
);

productEditSchema.index({ key: 1 }, { unique: true });
// A save replaces the whole product, so one at a time.
productEditSchema.index({ productId: 1 }, { unique: true, partialFilterExpression: { status: 'writing' }, name: 'one_save_per_product' });
productEditSchema.index({ status: 1, doneAt: -1 });

export const ProductEdit = mongoose.models.ProductEdit || mongoose.model('ProductEdit', productEditSchema);
