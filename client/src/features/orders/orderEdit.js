import { toAsciiDigits } from '../../utils/format.js';

/** Phase 4: words and sums of a manual order and of an edit. The server works everything out again. */

export const CHANNELS = { instagram: 'انستجرام', whatsapp: 'واتساب', facebook: 'فيسبوك', phone: 'تليفون', other: 'غيره' };
export const PAY_CHOICES = { cod: 'كاش عند الاستلام', transfer: 'اتدفع تحويل' };
export const EDIT_FIELDS = {
  name: 'الاسم', phone: 'التليفون', alternativePhone: 'تليفون تاني', email: 'الإيميل', government: 'المحافظة', area: 'المنطقة', address: 'العنوان', notes: 'ملحوظة المندوب',
  items: 'المنتجات', shipping: 'الشحن', discount: 'خصم يدوي', payment: 'الدفع', total: 'الإجمالي',
};
export const EDIT_REQUEST_KINDS = { size: 'المقاس', contact: 'العنوان أو رقم الهاتف', products: 'إضافة منتج أو حذفه', other: 'أمر آخر' };
export const EDITABLE = ['new', 'assigned', 'out_for_delivery', 'failed'];
export const CUSTOMER_KEYS = ['name', 'phone', 'alternativePhone', 'email', 'government', 'area', 'address', 'notes'];
export const CONTACT_KEYS = ['phone', 'alternativePhone', 'email'];
export const MAX_QUANTITY = 20;

const clean = (v) => String(v ?? '').trim();
export const lineKey = (l) => `${l.productId}|${l.variantId || ''}`;
export const isMobile = (v) => /^(\+?20|0020|0)?1[0125]\d{8}$/.test(toAsciiDigits(v).replace(/[\s-]/g, ''));

/** Same rule as the server: an edit is allowed until the courier's report. */
export const canEditOrder = (o) => EDITABLE.includes(o.deliveryStatus) && o.sourceStatus !== 'canceled' && !o.replacing && !o.reopenPending?.at && !o.cod?.remittance;
export const requestOpen = (o) => Boolean(o.editRequest?.at) && !o.editRequest.resolvedAt && EDITABLE.includes(o.deliveryStatus);

/** cod | transfer | online (paid by card, never changed) | '' (not cash, not paid yet) */
export function payOf(o) {
  if (o.paymentStatus === 'paid') return o.cod?.isCod || o.paymentMethod === 'transfer_receipt' ? 'transfer' : 'online';
  return o.cod?.isCod ? 'cod' : '';
}

export const blankCustomer = () => Object.fromEntries(CUSTOMER_KEYS.map((k) => [k, '']));

export function draftOf(order) {
  return {
    customer: Object.fromEntries(CUSTOMER_KEYS.map((k) => [k, order.customer?.[k] || ''])),
    items: order.items.map((i) => ({ productId: String(i.productId || ''), variantId: String(i.variantId || ''), quantity: i.quantity })),
    discount: order.manualDiscount ? String(order.manualDiscount / 100) : '',
    reason: order.manualDiscountReason || '',
    payment: payOf(order),
  };
}

const sameItems = (a, b) => {
  const sum = (list) => {
    const m = {};
    for (const l of list) m[lineKey(l)] = (m[lineKey(l)] || 0) + l.quantity;
    return JSON.stringify(Object.entries(m).sort());
  };
  return sum(a) === sum(b);
};
const minor = (v) => Math.round((Number(v) || 0) * 100);

/** Only what differs is sent. `hidden`: the viewer does not see the numbers, so an empty box means «as it was». */
export function editBody(order, draft, { hidden = false } = {}) {
  const was = draftOf(order);
  const body = { rev: order.editRev || 0 };
  const customer = {};
  for (const k of CUSTOMER_KEYS) {
    const v = clean(draft.customer[k]);
    if (v === clean(was.customer[k]) || (hidden && CONTACT_KEYS.includes(k) && !v)) continue;
    customer[k] = v;
  }
  if (Object.keys(customer).length) body.customer = customer;
  if (!sameItems(was.items, draft.items)) body.items = draft.items.map((l) => ({ ...l, variantId: l.variantId || '' }));
  if (minor(draft.discount) !== minor(was.discount) || (minor(draft.discount) > 0 && clean(draft.reason) !== clean(was.reason))) {
    body.manualDiscount = { amount: draft.discount || '0', reason: clean(draft.reason) };
  }
  if (draft.payment && draft.payment !== was.payment && draft.payment !== 'online') body.payment = draft.payment;
  return body;
}

/** The figures under the form. `products`: id → live product. Null while a price is still being read. */
export function sumsOf({ items, government, discount }, { products, fees, order = null }) {
  let goods = 0;
  for (const l of items) {
    const agreed = order?.items.find((i) => lineKey(i) === lineKey(l)) || order?.items.find((i) => String(i.productId) === l.productId);
    const product = products[l.productId];
    const price = agreed ? agreed.price : product?.sizes.find((s) => s.variantId === l.variantId)?.price ?? product?.price;
    if (price === undefined) return null;
    goods += price * l.quantity;
  }
  const manual = minor(discount);
  const oldManual = order?.manualDiscount || 0;
  let shipping = fees.find((f) => f.government === government)?.fee ?? null;
  let other = 0;
  if (order) {
    if (order.customer?.government === government || !order.shippingFee) shipping = order.shippingFee;
    other = (order.discount || 0) - oldManual;
    if (!sameItems(draftOf(order).items, items)) other = order.couponCode && order.subtotal > 0 ? Math.round(((order.couponDiscount || 0) * goods) / order.subtotal) : 0;
    else goods = order.subtotal;
  }
  return { goods, shipping, other, manual, total: shipping === null ? null : Math.max(0, goods + shipping - other - manual) };
}
