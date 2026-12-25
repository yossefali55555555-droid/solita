import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * One edit of an order, or one order written by the staff (phase 4).
 *
 * It is the log («قبل وبعد») and, when EasyOrders has to create an order, also
 * the progress of that work: every step is saved before the next one, so a
 * request that dies half way is finished by the cron and never sent twice.
 *
 *   edit     changed here only (customer, address, price, payment)
 *   replace  products changed: a new EasyOrders order takes the place of this one
 *   create   a manual order
 */
const orderEditSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['edit', 'replace', 'create'], required: true },
    /** Made by the screen for one press of «حفظ»: pressing twice does the work once. Also the EasyOrders `ref`. */
    key: { type: String, required: true, maxlength: 60 },
    /** The order that shows this row (create: null until it exists). */
    order: { type: ObjectId, ref: 'Order', default: null },
    newOrder: { type: ObjectId, ref: 'Order', default: null },
    by: { type: ObjectId, ref: 'User', default: null },
    byName: { type: String, maxlength: 120 },
    changes: { type: [new mongoose.Schema({ field: { type: String, maxlength: 40 }, from: { type: String, maxlength: 1200 }, to: { type: String, maxlength: 1200 } }, { _id: false })], default: [] },
    /** The private note to EasyOrders. */
    note: { type: String, enum: ['synced', 'failed'] },

    state: { type: String, enum: ['running', 'done', 'failed'], default: 'done' },
    /** What is sent to EasyOrders and what the new order gets; dropped when the work is finished. */
    plan: { type: Mixed, default: undefined },
    oldStatus: { type: String, maxlength: 60 },
    cancelledFirst: { type: Boolean, default: false },
    triedAt: { type: Date, default: null },
    easyOrdersId: { type: String, maxlength: 100 },
    error: { type: String, maxlength: 500 },
    lockedUntil: { type: Date, default: null },
  },
  { timestamps: true },
);

orderEditSchema.index({ key: 1 }, { unique: true });
orderEditSchema.index({ order: 1, createdAt: -1 });
orderEditSchema.index({ newOrder: 1 });
orderEditSchema.index({ state: 1, lockedUntil: 1 });

export const OrderEdit = mongoose.models.OrderEdit || mongoose.model('OrderEdit', orderEditSchema);
