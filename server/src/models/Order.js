import mongoose from 'mongoose';
import { CHANNEL_KEYS, EDIT_REQUEST_KEYS } from '../constants/orderEdit.js';
import { DELIVERY_STATUSES, FAILURE_REASONS, PARTIAL_REASONS } from '../constants/statuses.js';

const { ObjectId } = mongoose.Schema.Types;

const moneyField = {
  type: Number,
  default: 0,
  validate: { validator: Number.isInteger, message: 'Money must be stored as integer piasters' },
};

const customerSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, maxlength: 200, default: '' },
    phone: { type: String, trim: true, maxlength: 40, default: '' },
    phoneNormalized: { type: String, maxlength: 40, default: '' },
    government: { type: String, trim: true, maxlength: 120, default: '' },
    address: { type: String, trim: true, maxlength: 1000, default: '' },
    email: { type: String, trim: true, maxlength: 200 },
    alternativePhone: { type: String, trim: true, maxlength: 40 },
    area: { type: String, trim: true, maxlength: 200 },
    notes: { type: String, trim: true, maxlength: 2000 },
  },
  { _id: false },
);

const itemOptionSchema = new mongoose.Schema(
  { name: { type: String, maxlength: 100 }, value: { type: String, maxlength: 200 } },
  { _id: false },
);

const itemSchema = new mongoose.Schema(
  {
    externalId: { type: String, maxlength: 100 },
    productId: { type: String, maxlength: 100 },
    variantId: { type: String, maxlength: 100 },
    name: { type: String, required: true, maxlength: 300 },
    sku: { type: String, maxlength: 120 },
    quantity: { type: Number, required: true, min: 0 },
    price: moneyField, // unit price, piasters
    options: { type: [itemOptionSchema], default: undefined },
  },
  { _id: false },
);

const deliveryAttemptSchema = new mongoose.Schema(
  {
    courier: { type: ObjectId, ref: 'User', required: true },
    outcome: { type: String, enum: ['failed'], default: 'failed' },
    reason: { type: String, enum: FAILURE_REASONS, required: true },
    note: { type: String, maxlength: 1000 },
    at: { type: Date, default: Date.now },
  },
  { _id: true },
);

// One parcel (bag) per pair of shoes. Each parcel carries a printed label
// with a QR code "SOL:<order number>-<n>/<total>" that is scanned when the
// courier picks it up, before every delivery action, and when a returned
// parcel arrives back at the warehouse.
const parcelSchema = new mongoose.Schema(
  {
    n: { type: Number, required: true, min: 1 },
    content: { type: String, maxlength: 400, default: '' },
    pickedUpAt: { type: Date, default: null },
    pickedUpBy: { type: ObjectId, ref: 'User', default: null },
    warehouseAt: { type: Date, default: null },
    warehouseBy: { type: ObjectId, ref: 'User', default: null },
    // Feature 2-2: the customer handed this parcel back at the door (partial delivery, approved).
    returnedAt: { type: Date, default: undefined },
    returnedBy: { type: ObjectId, ref: 'User', default: undefined },
  },
  { _id: false },
);

const orderSchema = new mongoose.Schema(
  {
    easyOrdersId: { type: String, required: true, trim: true, maxlength: 100 },
    // EasyOrders `short_id`: the numeric order number shown to the merchant.
    easyOrdersShortId: { type: Number, default: null },
    storeId: { type: String, maxlength: 100 },

    customer: { type: customerSchema, default: () => ({}) },
    items: { type: [itemSchema], default: [] },

    // All money values are integer piasters (1 EGP = 100).
    subtotal: moneyField,
    shippingFee: moneyField,
    discount: moneyField,
    totalAmount: moneyField,
    currency: { type: String, default: 'EGP', maxlength: 3 },
    paymentMethod: { type: String, maxlength: 60 },
    paymentStatus: { type: String, enum: ['unpaid', 'paid', 'failed', 'refunded'], default: 'unpaid' },
    paymentRefId: { type: String, maxlength: 200 },
    // EasyOrders `coupon_code` / `coupon_discount` (lowercase; EO matches codes case-insensitively).
    couponCode: { type: String, maxlength: 60, lowercase: true, trim: true },
    couponDiscount: moneyField,
    // Set when a customer-bound coupon arrives on an order from another phone (or already used).
    couponFlag: {
      active: { type: Boolean, default: false },
      reason: { type: String, enum: ['wrong_phone', 'unassigned', 'already_used', 'expired'] },
      at: { type: Date },
    },
    // The data-confirmation WhatsApp message was sent from the dashboard.
    confirmationSentAt: { type: Date, default: null },
    confirmationSentBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },

    // ---- Source (EasyOrders) controlled ----
    sourceStatus: { type: String, maxlength: 60 },
    sourceStatusUpdatedAt: { type: Date },
    sourceStatusNeedsVerification: { type: Boolean, default: false },
    sourceCreatedAt: { type: Date },
    sourceUpdatedAt: { type: Date },
    lastSyncedFromSourceAt: { type: Date },

    // ---- Internal (Solita) controlled; never overwritten by source updates ----
    deliveryStatus: { type: String, enum: DELIVERY_STATUSES, default: 'new', required: true },
    assignedTo: { type: ObjectId, ref: 'User', default: null },
    assignedBy: { type: ObjectId, ref: 'User', default: null },
    assignedAt: { type: Date, default: null },
    deliveryAttempts: { type: [deliveryAttemptSchema], default: [] },
    currentReview: { type: ObjectId, ref: 'DeliveryReview', default: null },
    deliveredAt: { type: Date },
    cancellation: {
      reason: { type: String, maxlength: 1000 },
      by: { type: ObjectId, ref: 'User' },
      at: { type: Date },
      source: { type: String, enum: ['admin', 'easyorders', 'customer'] },
    },
    // The customer asked to cancel from the tracking page and the order could not be cancelled at once
    // (paid online, already with a courier, …). The administrator decides; resolvedAt closes the request.
    cancelRequest: {
      at: { type: Date },
      sourceStatus: { type: String, maxlength: 60 },
      resolvedAt: { type: Date },
      resolvedBy: { type: ObjectId, ref: 'User' },
      resolution: { type: String, enum: ['cancelled', 'dismissed'] },
    },
    // A reopen of a cancelled/returned order waiting for EasyOrders to accept "confirmed"
    // (feature 1b). The order reopens only once EasyOrders confirms; cleared then or on refusal.
    reopenPending: {
      at: { type: Date },
      by: { type: ObjectId, ref: 'User' },
      reason: { type: String, maxlength: 1000 },
    },
    // Set when an administrator confirms a failed delivery as a return.
    /** Phase 5: the warehouse said which of the returned shoes are fit to sell again. */
    stockCheck: { at: { type: Date }, by: { type: ObjectId, ref: 'User' }, damaged: { type: Number } },
    returnInfo: {
      at: { type: Date },
      by: { type: ObjectId, ref: 'User' },
      reason: { type: String, maxlength: 1000 },
      easyOrdersStatus: { type: String, maxlength: 60 },
    },
    // Feature 2: changes to the amount the courier collects, kept apart from the EasyOrders total
    // (which every poll copies again). Collected = total + sum(amount), never below zero; on a
    // prepaid order only the collectible extras (no-show fee) are collected. `key` = idempotency.
    amountAdjustments: {
      type: [
        new mongoose.Schema(
          {
            kind: { type: String, enum: ['no_show_fee', 'partial_return', 'partial_shipping_fee'], required: true },
            amount: { type: Number, required: true, validate: { validator: Number.isInteger, message: 'Money must be integer piasters' } },
            reason: { type: String, maxlength: 500 },
            by: { type: ObjectId, ref: 'User' },
            at: { type: Date, default: Date.now },
            key: { type: String, required: true, maxlength: 120 },
          },
          { _id: true },
        ),
      ],
      default: undefined,
    },
    // Feature 2: the customer paid online and money must go back (order cancelled, or part returned).
    // Set by the background job (cancelled) or by a partial delivery; closed by «تم الرد».
    refundDue: {
      amount: { type: Number, validate: { validator: (v) => v === undefined || v === null || Number.isInteger(v), message: 'Money must be integer piasters' } },
      reason: { type: String, enum: ['cancelled_paid', 'partial_return', 'edited_paid'] },
      at: { type: Date },
      alertedAt: { type: Date },
      resolvedAt: { type: Date },
      resolvedBy: { type: ObjectId, ref: 'User' },
      note: { type: String, maxlength: 500 },
    },
    // Feature 2-2: the customer kept part of the order (approved partial delivery).
    partialDelivery: {
      parcels: { type: [Number], default: undefined },
      reason: { type: String, enum: PARTIAL_REASONS },
      note: { type: String, maxlength: 500 },
      value: { type: Number }, // piasters taken off the order for the returned parcels
      shippingFeeAdded: { type: Number }, // piasters, only when the owner chose to charge it (reason «other»)
      shippingFeeByHand: { type: Boolean }, // cash order: the fee is owed by the customer, collected by hand
      photo: { type: ObjectId, ref: 'OrderPhoto' },
      review: { type: ObjectId, ref: 'DeliveryReview' },
      at: { type: Date },
      // «منتج غلط»: the administrator checked how it happened («اتراجعت»); until then it shows in «محتاجك».
      checkedAt: { type: Date },
      checkedBy: { type: ObjectId, ref: 'User' },
    },
    sourceConflict: {
      active: { type: Boolean, default: false },
      message: { type: String, maxlength: 500 },
      at: { type: Date },
    },

    // ---- Outbound synchronization summary ----
    sync: {
      state: { type: String, enum: ['none', 'pending', 'synced', 'failed'], default: 'none' },
      lastPushedStatus: { type: String, maxlength: 60 },
      lastPushedAt: { type: Date },
      lastError: { type: String, maxlength: 500 },
    },
    lastSyncedToSourceAt: { type: Date },

    // ---- Cash on delivery ----
    cod: {
      isCod: { type: Boolean, default: false },
      expectedAmount: moneyField,
      declaredAmount: { type: Number, default: null },
      declaredAt: { type: Date },
      declaredBy: { type: ObjectId, ref: 'User' },
      remittance: { type: ObjectId, ref: 'CashRemittance', default: null },
    },

    // ---- Shipping labels (البوليصة) and parcels ----
    labels: {
      printedAt: { type: Date, default: null },
      printedBy: { type: ObjectId, ref: 'User', default: null },
      printCount: { type: Number, default: 0 },
      total: { type: Number, default: 0 },
      amount: { type: Number, default: null }, // piasters shown on the label
      signature: { type: String, maxlength: 2000 },
      needsReprint: { type: Boolean, default: false },
      reprintReason: { type: String, maxlength: 300 },
    },
    parcels: { type: [parcelSchema], default: [] },

    // Set when an administrator clears the order from the dashboard lists.
    // The order stays in the database and EasyOrders updates never reset it.
    dashboardHiddenAt: { type: Date, default: null },
    dashboardHiddenBy: { type: ObjectId, ref: 'User', default: null },

    // ---- Visit session (EasyOrders `metadata.tracking`, refreshed on every source update) ----
    session: {
      firstVisitAt: { type: Date },
      firstOrderAt: { type: Date },
      ordersCount: { type: Number },
      sessionsCount: { type: Number },
      visitDurationSeconds: { type: Number },
      pagesVisited: { type: [String], default: undefined },
      referrer: { type: String, maxlength: 300 },
      ipCountry: { type: String, maxlength: 10 },
      utmSource: { type: String, maxlength: 200 },
      utmCampaign: { type: String, maxlength: 200 },
      // Any other `metadata` keys EasyOrders sends, kept (size-limited) so nothing is lost.
      extra: { type: mongoose.Schema.Types.Mixed },
    },

    // ---- Order notes (public = shown to the customer on the tracking page, private = team only) ----
    notes: {
      type: [
        new mongoose.Schema(
          {
            text: { type: String, required: true, maxlength: 1000 },
            type: { type: String, enum: ['public', 'private'], required: true },
            by: { type: ObjectId, ref: 'User' },
            byName: { type: String, maxlength: 120 },
            at: { type: Date, default: Date.now },
            sync: { type: String, enum: ['synced', 'failed', 'local'], default: 'local' },
            syncError: { type: String, maxlength: 300 },
          },
          { _id: true },
        ),
      ],
      default: [],
    },

    // ---- Follow-up by the staff (internal). `select: false`: only the staff screens that ask for
    // these two fields get them; couriers, customers and EasyOrders never do. ----
    followUp: {
      type: new mongoose.Schema(
        {
          owner: { type: ObjectId, ref: 'User', default: null }, // «مسؤول المتابعة», not the courier
          since: { type: Date, default: null },
          by: { type: ObjectId, ref: 'User' },
          done: { type: Boolean, default: false }, // «خلص»
        },
        { _id: false },
      ),
      default: undefined,
      select: false,
    },
    tags: { type: [{ type: ObjectId, ref: 'OrderTag' }], default: undefined, select: false },

    // ---- Phase 4: written by the staff, or edited here ----
    /** Where a manual order came from; empty = the store. */
    channel: { type: String, enum: CHANNEL_KEYS },
    /** EasyOrders `ref`: the key of the OrderEdit that created this order. */
    sourceRef: { type: String, maxlength: 120 },
    /** Products changed: this order was cancelled and written again with a new number. */
    replaces: { type: ObjectId, ref: 'Order' },
    replacedBy: { type: ObjectId, ref: 'Order' },
    /** The OrderEdit that is replacing this order now; EasyOrders showing it cancelled is then our own work. */
    replacing: { type: ObjectId, ref: 'OrderEdit' },
    /** Source fields edited here (paths). EasyOrders has no edit, so its copy is old: a poll never writes over them. */
    localFields: { type: [String], default: undefined },
    editRev: { type: Number, default: 0 },
    manualDiscount: { type: Number, validate: { validator: (v) => v === undefined || v === null || Number.isInteger(v), message: 'Money must be integer piasters' } },
    manualDiscountReason: { type: String, maxlength: 300 },
    /** What the customer already paid (transfer or online), once an edit may have moved the total away from it. */
    prepaidAmount: { type: Number, validate: { validator: (v) => v === undefined || v === null || Number.isInteger(v), message: 'Money must be integer piasters' } },
    /** Edited while with the courier: he confirms he saw it before he can record a delivery. */
    courierEdit: { edit: { type: ObjectId, ref: 'OrderEdit' }, at: { type: Date }, seenAt: { type: Date } },
    /** «طلب تعديل» from the tracking page. */
    editRequest: {
      at: { type: Date },
      kind: { type: String, enum: EDIT_REQUEST_KEYS },
      text: { type: String, maxlength: 500 },
      resolvedAt: { type: Date },
      resolvedBy: { type: ObjectId, ref: 'User' },
      resolution: { type: String, enum: ['done', 'rejected'] },
      answer: { type: String, maxlength: 300 },
    },

    // Marked as a test order by an admin: every number, list and queue ignores it.
    isTest: { type: Boolean, default: false },
    testMarkedAt: { type: Date, default: null },
    testMarkedBy: { type: ObjectId, ref: 'User', default: null },

    // Demo records (MOCK_MODE only) are flagged so they are never mistaken for real data.
    isDemo: { type: Boolean, default: false },
  },
  { timestamps: true },
);

orderSchema.index({ easyOrdersId: 1 }, { unique: true });
orderSchema.index({ easyOrdersShortId: -1 });
orderSchema.index({ deliveryStatus: 1, createdAt: -1 });
orderSchema.index({ sourceStatus: 1, createdAt: -1 });
orderSchema.index({ assignedTo: 1, deliveryStatus: 1 });
orderSchema.index({ 'customer.phoneNormalized': 1 });
orderSchema.index({ couponCode: 1 }, { sparse: true });
orderSchema.index({ 'couponFlag.active': 1 }, { sparse: true });
orderSchema.index({ deliveryStatus: 1, deliveredAt: -1 });
orderSchema.index({ sourceCreatedAt: -1 });
orderSchema.index({ 'cod.remittance': 1, assignedTo: 1 });
orderSchema.index({ dashboardHiddenAt: 1, createdAt: -1 });
orderSchema.index({ 'labels.printedAt': 1, deliveryStatus: 1 });
orderSchema.index({ 'labels.needsReprint': 1, deliveryStatus: 1 });
orderSchema.index({ 'refundDue.resolvedAt': 1, 'refundDue.at': 1 }, { sparse: true });
orderSchema.index({ 'followUp.owner': 1, 'followUp.done': 1, createdAt: -1 });
orderSchema.index({ tags: 1, createdAt: -1 });
orderSchema.index({ sourceRef: 1 }, { sparse: true });

/** Spread into any query/$match that must ignore admin-marked test orders. */
export const NOT_TEST = { isTest: { $ne: true } };

export const Order = mongoose.models.Order || mongoose.model('Order', orderSchema);
