import { CHANNELS, PAY_LABELS } from '../constants/orderEdit.js';
import { Order } from '../models/index.js';
import { unprocessable } from '../utils/errors.js';
import { buildXlsx } from '../utils/xlsx.js';
import { orderLabelNumber } from './labelService.js';
import { ordersQuery } from './orderService.js';

/**
 * «تصدير إكسل» on the orders page (phase 7): the orders its filters show, as one
 * Excel file. Sheet «الطلبات» has one row per order, sheet «المنتجات» one row per
 * product and size. Who the customer is goes in only when asked for.
 */

export const MAX_EXPORT_ORDERS = 5000; // one answer of the server has to stay under 4.5 MB

// Same words as the screens (client utils/labels.js).
const SOURCE = {
  pending: 'بانتظار التأكيد',
  confirmed: 'تم التأكيد',
  pending_payment: 'بانتظار الدفع',
  paid: 'مدفوع',
  paid_failed: 'فشل الدفع',
  processing: 'قيد التجهيز',
  waiting_for_pickup: 'جاهز للشحن',
  in_delivery: 'جاري التوصيل',
  delivered: 'تم التسليم',
  canceled: 'ملغي',
  returning_from_delivery: 'مرتجع من التوصيل',
  request_refund: 'طلب استرداد',
  refund_in_progress: 'جاري الاسترداد',
  refunded: 'تم الاسترداد',
};
const DELIVERY = {
  new: 'جديد',
  assigned: 'معيّن لمندوب',
  out_for_delivery: 'خرج للتوصيل',
  pending_delivery_review: 'بانتظار مراجعة التسليم',
  delivered: 'تم التسليم (معتمد)',
  failed: 'محاولة فاشلة',
  cancelled: 'ملغي',
  returned: 'مرتجع (معتمد)',
};
const PAYMENT = { unpaid: 'غير مدفوع', paid: 'مدفوع', failed: 'فشل الدفع', refunded: 'مسترد' };

const CAIRO = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
/** «2026-12-20 14:10»: sorts as text, and reads the same whatever the language of Excel. */
const time = (d) => (d ? CAIRO.format(d) : '');
const egp = (piasters) => (piasters ? piasters / 100 : 0);
const word = (map, key) => map[key] || key || '';

const sizeOf = (i) => (i.options || []).map((o) => o.value).filter(Boolean).join(' / ');
const itemText = (i) => [i.name, sizeOf(i)].filter(Boolean).join('، ');
const number = (o) => o.easyOrdersShortId ?? orderLabelNumber(o);
const ordered = (o) => time(o.sourceCreatedAt || o.createdAt);

function payMethod(o) {
  if (o.paymentMethod === 'transfer_receipt') return PAY_LABELS.transfer;
  if (o.cod?.isCod) return PAY_LABELS.cod;
  return o.paymentMethod ? PAY_LABELS.online : '';
}
/** Cash of a delivered order is with us, although the order itself stays «unpaid». */
const payState = (o) => (o.cod?.isCod && o.paymentStatus === 'unpaid' && o.deliveryStatus === 'delivered' ? 'اتحصّل كاش' : word(PAYMENT, o.paymentStatus));

function endReason(o) {
  if (o.deliveryStatus === 'returned') return o.returnInfo?.reason;
  return o.deliveryStatus === 'cancelled' ? o.cancellation?.reason : '';
}

/** [title, width, value, about the customer?] */
const ORDER_COLUMNS = [
  ['رقم الطلب', 11, number],
  ['التاريخ', 17, ordered],
  ['المصدر', 11, (o) => (o.channel ? word(CHANNELS, o.channel) : 'الموقع')],
  ['اسم العميل', 22, (o) => o.customer?.name, true],
  ['التليفون', 15, (o) => o.customer?.phone, true],
  ['تليفون تاني', 15, (o) => o.customer?.alternativePhone, true],
  ['المحافظة', 13, (o) => o.customer?.government],
  ['المنطقة', 15, (o) => o.customer?.area],
  ['العنوان', 36, (o) => o.customer?.address, true],
  ['المنتجات', 40, (o) => o.items.map((i) => `${itemText(i)} × ${i.quantity}`).join(' + ')],
  ['عدد القطع', 10, (o) => o.items.reduce((n, i) => n + i.quantity, 0)],
  ['سعر المنتجات', 13, (o) => egp(o.subtotal)],
  ['الشحن', 9, (o) => egp(o.shippingFee)],
  ['الخصم', 9, (o) => egp(o.discount)],
  ['كود الخصم', 14, (o) => o.couponCode],
  ['الإجمالي', 11, (o) => egp(o.totalAmount)],
  ['طريقة الدفع', 17, payMethod],
  ['حالة الدفع', 13, payState],
  ['حالة ايزي اوردرز', 17, (o) => word(SOURCE, o.sourceStatus)],
  ['حالة التوصيل', 19, (o) => word(DELIVERY, o.deliveryStatus)],
  ['المندوب', 18, (o) => o.assignedTo?.name],
  ['تاريخ التسليم', 17, (o) => time(o.deliveredAt)],
  ['سبب الإلغاء أو المرتجع', 28, endReason],
  ['مبلغ الاسترداد المستحق', 20, (o) => (o.refundDue?.at && !o.refundDue.resolvedAt ? egp(o.refundDue.amount) : '')],
  ['مصدر الزيارة', 14, (o) => o.session?.utmSource],
  ['الحملة', 20, (o) => o.session?.utmCampaign],
  ['ملاحظة العميل', 30, (o) => o.customer?.notes, true],
];

const ITEM_COLUMNS = [
  ['رقم الطلب', 11, number],
  ['التاريخ', 17, ordered],
  ['حالة التوصيل', 19, (o) => word(DELIVERY, o.deliveryStatus)],
  ['المنتج', 34, (_, i) => i.name],
  ['المقاس', 14, (_, i) => sizeOf(i)],
  ['الكود (SKU)', 20, (_, i) => i.sku],
  ['الكمية', 9, (_, i) => i.quantity],
  ['سعر القطعة', 11, (_, i) => egp(i.price)],
  ['إجمالي السطر', 13, (_, i) => egp(i.price * i.quantity)],
];

const sheet = (name, columns, rows) => ({ name, columns: columns.map(([title, width]) => ({ title, width })), rows: rows.map((args) => columns.map(([, , value]) => value(...args))) });

/** @returns {{ count: number, file: Buffer }} */
export async function exportOrders(filters, { customers }, viewer) {
  const query = ordersQuery(filters, viewer);
  const orders = await Order.find(query)
    .sort({ createdAt: -1, _id: -1 })
    .limit(MAX_EXPORT_ORDERS + 1) // one more says that there are too many: never a file that is cut without a word
    .select(`easyOrdersId easyOrdersShortId createdAt sourceCreatedAt channel items subtotal shippingFee discount couponCode totalAmount paymentMethod paymentStatus cod.isCod sourceStatus deliveryStatus assignedTo deliveredAt cancellation.reason returnInfo.reason refundDue session.utmSource session.utmCampaign customer.government customer.area${customers ? ' customer.name customer.phone customer.alternativePhone customer.address customer.notes' : ''}`)
    .populate('assignedTo', 'name')
    .maxTimeMS(20_000)
    .lean();
  if (orders.length > MAX_EXPORT_ORDERS) throw unprocessable(`الطلبات أكتر من ${MAX_EXPORT_ORDERS}. اختار فترة أقصر بالتاريخ وصدّر كل فترة لوحدها.`, 'EXPORT_TOO_BIG');
  return {
    count: orders.length,
    file: buildXlsx([
      sheet('الطلبات', ORDER_COLUMNS.filter(([, , , customer]) => customers || !customer), orders.map((o) => [o])),
      sheet('المنتجات', ITEM_COLUMNS, orders.flatMap((o) => o.items.map((i) => [o, i]))),
    ]),
  };
}
