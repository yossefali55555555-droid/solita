/**
 * Feature 4: complaints and suggestions (owner's rules, 2026-12-24).
 *
 * received   nobody answered yet
 * reviewing  we are working on it
 * waiting    we asked the customer something; our clock stops
 * solved     we say it is solved; closes by itself after SOLVED_CLOSE_DAYS
 * closed     finished
 * A suggestion only goes from received to closed («تمت المراجعة»).
 */
export const COMPLAINT_KINDS = Object.freeze(['complaint', 'idea']);

export const COMPLAINT_TYPES = Object.freeze({
  complaint: Object.freeze({ product: 'المنتج', delivery: 'التوصيل', courier: 'تعامل المندوب', service: 'خدمة العملاء', payment: 'الدفع والمبلغ', exchange: 'الاستبدال والاسترجاع', site: 'الموقع', other: 'أخرى' }),
  idea: Object.freeze({ site: 'شكل الموقع', product: 'منتج جديد', delivery: 'التوصيل', service: 'خدمة العملاء', other: 'أخرى' }),
});
export const TYPE_KEYS = Object.freeze([...new Set(Object.values(COMPLAINT_TYPES).flatMap((t) => Object.keys(t)))]);

export const COMPLAINT_STATUS_AR = Object.freeze({ received: 'تم الاستلام', reviewing: 'قيد المراجعة', waiting: 'بانتظار رد العميل', solved: 'تم الحل', closed: 'مغلقة' });
export const COMPLAINT_STATUSES = Object.freeze(Object.keys(COMPLAINT_STATUS_AR));
export const OPEN_STATUSES = Object.freeze(['received', 'reviewing', 'waiting']);

/** «site» = the customer's own page; the others are typed in by our staff. */
export const COMPLAINT_SOURCES = Object.freeze({ site: 'الموقع', call: 'مكالمة', whatsapp: 'واتساب', instagram: 'إنستجرام', facebook: 'فيسبوك', other: 'أخرى' });
export const STAFF_SOURCES = Object.freeze(Object.keys(COMPLAINT_SOURCES).filter((k) => k !== 'site'));

/** customer and reply are what the customer sees; note and system stay with us. */
export const COMPLAINT_MESSAGE_KINDS = Object.freeze(['customer', 'reply', 'note', 'system']);

export const APPROVAL_KINDS = Object.freeze({ discount: 'خصم', free_delivery: 'توصيل مجاني', late_exchange: 'استبدال بعد المدة', refund: 'رد مبلغ', other: 'إذن آخر' });
export const APPROVAL_STATES = Object.freeze(['waiting', 'approved', 'rejected']);

const HOUR_MS = 60 * 60 * 1000;
export const REPLY_TARGET_MS = 24 * HOUR_MS; // ours; the customer is told 48 hours
export const SOLVE_TARGET_DAYS = 3; // working days, Sunday to Thursday
export const SOLVED_CLOSE_MS = 7 * 24 * HOUR_MS;
export const COMPLAINT_KEEP_MS = 2 * 365 * 24 * HOUR_MS; // after closing

export const MAX_COMPLAINT_TEXT = 2000;
export const MAX_MESSAGE_PHOTOS = 3;

/** The customer's page. Real use is a few a day; these only stop floods and guessing. */
export const COMPLAINT_LIMITS = Object.freeze({ perContactDay: 5, perHour: 20, writesPerHour: 10, triesPerNumber: 12, triesPerContact: 12, missesPerHour: 300 });
export const MAX_COMPLAINT_MESSAGES = 200;
