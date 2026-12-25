/**
 * Phase 4: orders written by the staff, and editing an order.
 * Labels are Arabic (screens, activity lines, notes to EasyOrders); keys are stored.
 */

/** Where an order came from when it did not come from the store. No value = the store itself. */
export const CHANNELS = Object.freeze({ instagram: 'انستجرام', whatsapp: 'واتساب', facebook: 'فيسبوك', phone: 'تليفون', other: 'غيره' });
export const CHANNEL_KEYS = Object.freeze(Object.keys(CHANNELS));

/** EasyOrders `payment_method` sent for each choice. «transfer» = the money already reached us. */
export const PAY_METHODS = Object.freeze({ cod: 'cod', transfer: 'transfer_receipt' });
export const PAY_LABELS = Object.freeze({ cod: 'كاش عند الاستلام', transfer: 'مدفوع تحويل', online: 'أونلاين' });

/** An order may be edited until the courier's report or the end of its life. */
export const EDITABLE_DELIVERY = Object.freeze(['new', 'assigned', 'out_for_delivery', 'failed']);

export const EDIT_FIELDS = Object.freeze({
  name: 'الاسم',
  phone: 'التليفون',
  alternativePhone: 'تليفون تاني',
  email: 'الإيميل',
  government: 'المحافظة',
  area: 'المنطقة',
  address: 'العنوان',
  notes: 'ملحوظة المندوب',
  items: 'المنتجات',
  shipping: 'الشحن',
  discount: 'خصم يدوي',
  payment: 'الدفع',
  total: 'الإجمالي',
});
export const CUSTOMER_FIELDS = Object.freeze(['name', 'phone', 'alternativePhone', 'email', 'government', 'area', 'address', 'notes']);
/** What the customer is told was changed (the tracking page and emails are in formal Arabic). A courier's note is ours. */
export const CUSTOMER_WORDS = Object.freeze({
  name: 'الاسم', phone: 'رقم الهاتف', alternativePhone: 'رقم الهاتف البديل', email: 'البريد الإلكتروني', government: 'المحافظة', area: 'المنطقة', address: 'العنوان',
  items: 'المنتجات', shipping: 'رسوم الشحن', discount: 'الخصم', payment: 'طريقة الدفع',
});

/** What the customer may ask for on the tracking page. */
export const EDIT_REQUESTS = Object.freeze({ size: 'المقاس', contact: 'العنوان أو رقم الهاتف', products: 'إضافة منتج أو حذفه', other: 'أمر آخر' });
export const EDIT_REQUEST_KEYS = Object.freeze(Object.keys(EDIT_REQUESTS));

/** `ref` of every order this system creates in EasyOrders. */
export const OUR_REF = 'V-';

export const MAX_LINES = 20;
export const MAX_QUANTITY = 20;

/** Every governorate, spelled as in the EasyOrders checkout. The fee of each one is the owner's (shipping fees page). */
export const GOVERNMENTS = Object.freeze([
  'القاهرة', 'الجيزة', 'الإسكندرية', 'القليوبية', 'الشرقية', 'الدقهلية', 'الغربية', 'المنوفية', 'البحيرة', 'كفر الشيخ', 'دمياط', 'بورسعيد', 'الإسماعيلية', 'السويس',
  'الفيوم', 'بني سويف', 'المنيا', 'أسيوط', 'سوهاج', 'قنا', 'الأقصر', 'أسوان', 'البحر الأحمر', 'مطروح', 'الوادي الجديد', 'شمال سيناء', 'جنوب سيناء',
]);

/** Spelling differences that do not make another governorate (أ/ا، ة/ه، ى/ي، «محافظة»). */
export const governmentKey = (v) =>
  String(v || '').replace(/محافظة/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[^\u0621-\u064Aa-z]/gi, '').replace(/^ال/, '').toLowerCase();
