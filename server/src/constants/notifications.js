/**
 * Phase 3: what may ring, for whom and how (owner's rules, 2026-12-24).
 *
 *   must    stays on top of the bell until the thing is done; nobody can switch it off
 *   every   a `must` notice rings again after this long while it is still open
 *   urgent  also rings between midnight and 9 in the morning
 *   always  rings once, whatever the person chose
 *   level   the default when the person may choose: ring | quiet | bell (inside the dashboard only)
 *   courier one of a courier's own lines (`notify`): rings, or arrives without a sound when `quiet`;
 *           `wait` = hold it this long, so ten orders handed over together are one message
 *   mail    the administrator gets an email when none of his devices took it
 *
 * `text` is what a locked phone shows: an order or complaint number and what
 * happened. Never a name, a phone, an address or anything somebody typed.
 */
const MIN = 60_000;
const HOUR = 60 * MIN;

const order = (n, tail) => `الطلب ${n} ${tail}`;

export const EVENTS = Object.freeze({
  // ---- must
  courier_stop: { must: true, urgent: true, text: (d) => [`توقف: ${order(d.number, d.cancelled ? 'أُلغي' : 'سُحب منك')}`, 'لا تسلّمه للعميل'] },
  courier_unseen: { must: true, urgent: true, mail: true, text: (d) => [`المندوب لم يؤكد ${d.edited ? 'تعديل' : d.cancelled ? 'إلغاء' : 'سحب'} الطلب ${d.number}`, 'اتصل به قبل أن يسلّمه'] },
  courier_edit: { must: true, urgent: true, text: (d) => [`${order(d.number, 'اتعدّل')} وهو معك`, 'افتحه وأكّد أنك رأيت التعديل'] },
  cancel_request: { must: true, every: 30 * MIN, text: (d) => [`عميل طلب إلغاء الطلب ${d.number}`, 'مطلوب إلغاؤه أو رفض طلب الإلغاء'] },
  refund_due: { must: true, every: 24 * HOUR, text: (d) => [`مبلغ مطلوب رده لعميل الطلب ${d.number}`, 'ينتهي التنبيه بعد «تم الرد»'] },
  sync_stopped: { must: true, every: HOUR, mail: true, text: () => ['المزامنة مع EasyOrders متوقفة', 'الطلبات الجديدة لا تصل الآن'] },
  security: { must: true, urgent: true, text: () => ['تنبيه أمني', 'افتح صفحة «الأمان والتنبيهات»'] },
  order_unconfirmed: { must: true, mail: true, text: (d) => [order(d.number, 'بدون تأكيد من ساعتين'), 'أكّده مع العميل أو ألغِه'] },
  stock_hand: { must: true, every: 24 * HOUR, text: (d) => ['حركة مخزون محتاجة إيدك', d.unsure ? 'ايزي اوردرز ماردّش، راجع الكمية' : 'عدّل الكمية على ايزي اوردرز'] },
  // ---- always
  customer_cancelled: { always: true, text: (d) => [`العميل ألغى الطلب ${d.number}`, 'ألغاه من صفحة التتبع'] },
  risky_order: { always: true, text: (d) => [`طلب من عميل خطر: ${d.number}`, 'راجع سجل العميل قبل التأكيد'] },
  manual_order: { always: true, text: (d) => [`طلب يدوي جديد رقم ${d.number}`, 'كتبه واحد من الفريق'] },
  big_order: { always: true, text: (d) => [`طلب كبير رقم ${d.number}`, 'قيمته وصلت الحد المحدد'] },
  edit_failed: { always: true, text: (d) => [d.number ? `تعديل الطلب ${d.number} لم يكتمل` : 'الطلب الجديد لم يُحفظ', 'افتحه وحاول مرة أخرى'] },
  sync_gap: { always: true, text: () => ['المزامنة التلقائية كانت متوقفة', 'راجع صفحة المزامنة وخدمة الـ cron'] },
  // ---- the person chooses
  new_order: { level: 'ring', text: (d) => (d.count > 1 ? [`${d.count} ${d.count > 10 ? 'طلبًا جديدًا' : 'طلبات جديدة'}`, `آخرها رقم ${d.number}`] : [`طلب جديد رقم ${d.number}`, 'افتح الطلبات']) },
  exchange_request: { level: 'ring', text: (d) => [`عميل طلب ${d.isReturn ? 'استرجاع' : 'استبدال'} للطلب ${d.number}`, 'راجع الطلب ورد على العميل'] },
  edit_request: { level: 'ring', text: (d) => [`عميل طلب تعديل الطلب ${d.number}`, 'راجع التعديل قبل الشحن'] },
  complaint_new: { level: 'ring', text: (d) => [`شكوى جديدة رقم ${d.number}`, 'العميل ينتظر الرد'] },
  complaint_due: { level: 'ring', text: (d) => [`الشكوى ${d.number}: مهلة الرد تقترب`, 'موعد العميل 48 ساعة ولم نرد بعد'] },
  bad_rating: { level: 'ring', text: (d) => [`تقييم سيئ في الطلب ${d.number}`, `${d.stars} من 5`] },
  colleague_edit: { level: 'quiet', text: (d) => (d.count > 1 ? [`تعديل في ${d.count} طلبات يتابعها زميل`, 'التفاصيل في الجرس'] : [`تعديل في الطلب ${d.number}`, 'الطلب يتابعه موظف آخر']) },
  // phase 6: daily work. Several at once become one message (see sendDue).
  review_waiting: { level: 'ring', text: (d) => [`تقرير تسليم للطلب ${d.number}`, d.partial ? 'تسليم جزء، راجع الصور والسبب' : 'مستني موافقتك'] },
  cash_waiting: { level: 'ring', text: () => ['مندوب سلّم كاش', 'مستني الاستلام والمراجعة'] },
  cash_difference: { level: 'ring', text: () => ['فرق في كاش مندوب', 'افتح نقدية المناديب'] },
  stock_out: { level: 'ring', text: (d) => ['مقاس نفد من الموقع', d.what || 'افتح المخزون'] },
  paid_online: { level: 'quiet', text: (d) => [`الطلب ${d.number} اتدفع أونلاين`, 'الدفع وصل على EasyOrders'] },
  payment_failed: { level: 'quiet', text: (d) => [`فشل دفع الطلب ${d.number}`, 'كلّم العميل يكمّله'] },
  coupon_attempt: { level: 'quiet', text: () => ['محاولة كوبون غير سليمة', 'التفاصيل في الجرس'] },
  to_pack: { level: 'quiet', text: (d) => [d.count === 1 ? `الطلب ${d.number} جاهز للتغليف` : `${d.count} طلبات جديدة جاهزة للتغليف`, 'اطبع البوالص وغلّف'] },
  reprint: { level: 'ring', text: (d) => [`الطلب ${d.number} محتاج بوليصة جديدة`, 'اتعدّل بعد الطباعة'] },
  return_waiting: { level: 'quiet', text: (d) => [`مرتجع الطلب ${d.number} مستني الفحص`, 'سليم ولا تالف؟'] },
  wrong_item: { level: 'ring', text: (d) => [`منتج غلط راح في الطلب ${d.number}`, 'راجع حصل إزاي'] },
  ticket: { level: 'ring', text: (d) => [d.fresh ? `تذكرة جديدة ليك رقم ${d.number}` : `جديد في التذكرة ${d.number}`, 'افتحها وشوف المطلوب'] },
  daily_summary: { level: 'ring', text: (d) => ['ملخص اليوم', d.line] },
  // couriers. They choose nothing; `quiet` ones make no sound.
  order_assigned: { courier: true, wait: MIN, text: () => ['طلب جديد معاك', 'افتح طلباتك'] },
  order_unassigned: { courier: true, text: () => ['طلب اتسحب منك', 'افتح طلباتك قبل ما تتحرك'] },
  order_cancelled: { courier: true, text: () => ['طلب من طلباتك اتلغى', 'لا تسلّمه للعميل'] },
  review_rejected: { courier: true, text: () => ['تقرير التسليم اترفض', 'افتح التطبيق وشوف السبب'] },
  review_approved: { courier: true, quiet: true, text: () => ['تقرير التسليم اتقبل', 'تمت مراجعة تسليمك'] },
  labels_need_reprint: { courier: true, quiet: true, text: () => ['طلب معاك محتاج بوليصة جديدة', 'اطلبها من المشرف'] },
  remittance_received: { courier: true, quiet: true, text: () => ['الكاش اتستلم', 'التسوية تحت المراجعة'] },
  remittance_verified: { courier: true, quiet: true, text: () => ['الكاش اتراجع', 'افتح النقدية وشوف النتيجة'] },
  remittance_reopened: { courier: true, quiet: true, text: () => ['تسوية كاش اتفتحت من جديد', 'هتوصلك النتيجة بعد المراجعة'] },
  remittance_resolved: { courier: true, quiet: true, text: () => ['فرق الكاش اتقفل', 'افتح النقدية وشوف التفاصيل'] },
  remittance_cancelled: { courier: true, quiet: true, text: () => ['تسوية كاش اتلغت', 'تقدر تسجل واحدة جديدة'] },
  courier_paid: { courier: true, text: () => ['دفعنا لك مستحقاتك', 'افتح النقدية وشوف الرصيد'] },
  courier_late: { courier: true, text: (d) => [d.count === 1 ? 'طلب معاك من يومين' : `${d.count} طلبات معاك من يومين`, 'سجّل نتيجتها أو كلّم المشرف'] },
});

export const LEVELS = Object.freeze(['ring', 'quiet', 'bell']);

/** The events a person sets for himself. `section`: only for whoever holds it; `level` = needed level; `admin`: the administrator only. */
export const CHOICES = Object.freeze([
  { key: 'exchange_request', label: 'طلب استبدال أو استرجاع من عميل', section: 'orders', need: 'edit' },
  { key: 'edit_request', label: 'طلب تعديل من عميل', section: 'orders', need: 'edit' },
  { key: 'complaint_new', label: 'شكوى جديدة', section: 'complaints', need: 'edit' },
  { key: 'complaint_due', label: 'شكوى تقترب من مهلة الـ48 ساعة', section: 'complaints', need: 'edit', hint: 'قبل المهلة بـ6 ساعات، للمسؤول عنها وللمدير' },
  { key: 'bad_rating', label: 'تقييم سيئ (نجمتان أو أقل)', admin: true },
  { key: 'colleague_edit', label: 'تعديل طلب يتابعه موظف آخر', section: 'orders', need: 'edit' },
  { key: 'review_waiting', label: 'تقرير تسليم مستني مراجعة', section: 'reviews', need: 'edit' },
  { key: 'cash_waiting', label: 'مندوب سلّم كاش', section: 'cash', need: 'edit' },
  { key: 'cash_difference', label: 'فرق في كاش مندوب', section: 'cash', need: 'edit' },
  { key: 'to_pack', label: 'طلبات جاهزة للتغليف', section: 'warehouse', need: 'edit', hint: 'إشعار واحد مجمّع كل 30 دقيقة على الأكثر' },
  { key: 'reprint', label: 'طلب محتاج بوليصة جديدة', section: 'warehouse', need: 'edit' },
  { key: 'return_waiting', label: 'مرتجع مستني الفحص', section: 'warehouse', need: 'edit' },
  { key: 'wrong_item', label: 'منتج غلط راح لعميل', section: 'warehouse', need: 'edit' },
  { key: 'stock_out', label: 'مقاس نفد من الموقع', section: 'products', need: 'edit' },
  { key: 'payment_failed', label: 'طلب فشل دفعه', section: 'orders', need: 'edit' },
  { key: 'paid_online', label: 'دفع أونلاين وصل', admin: true },
  { key: 'coupon_attempt', label: 'محاولة كوبون غير سليمة', admin: true },
  { key: 'ticket', label: 'تذكرة ليك أو رد عليها', staff: true },
  { key: 'daily_summary', label: 'ملخص اليوم', staff: true, hint: 'الساعة 9 مساءً، بأرقام الأقسام اللي معاك' },
]);
export const CHOICE_KEYS = Object.freeze(CHOICES.map((c) => c.key));

/** Shown locked under the choices, so nobody wonders why the phone rang. */
export const LOCKED = Object.freeze([
  { label: 'عميل ألغى أو طلب الإلغاء', hint: 'كل 30 دقيقة حتى يُلغى الطلب أو يُرفض الإلغاء', admin: true },
  { label: 'المندوب لم يؤكد إلغاء طلب معه أو سحبه أو تعديله', hint: 'بعد 10 دقائق، في أي وقت', admin: true },
  { label: 'استرداد مستحق لعميل', hint: 'كل يوم حتى «تم الرد»', section: 'cash', need: 'edit' },
  { label: 'المزامنة متوقفة', hint: 'كل ساعة حتى ترجع', admin: true },
  { label: 'تنبيه أمني', hint: 'مع إيميل، في أي وقت', admin: true },
  { label: 'طلب ساعتين بدون تأكيد', hint: 'لمسؤول المتابعة، ثم للمدير بعد ساعة', section: 'orders', need: 'edit' },
  { label: 'حركة مخزون محتاجة إيدك', hint: 'كل يوم حتى تتقفل', section: 'products', need: 'edit' },
  { label: 'عميل خطر أو طلب كبير', hint: 'يرن وحده فور وصوله', section: 'orders', need: 'edit' },
]);

export const NEW_ORDER_MODES = Object.freeze(['each', 'half', 'daily']);
export const DEFAULT_NEW_ORDERS = 'half';
export const NEW_ORDER_WINDOW_MS = Object.freeze({ each: 15 * MIN, half: 30 * MIN });
export const DAILY_SUMMARY_HOUR = 21;

export const QUIET = Object.freeze({ from: 0, to: 9 }); // Cairo hours
export const COURIER_ACK_MS = 10 * MIN;
export const UNCONFIRMED_MS = 2 * HOUR;
export const UNCONFIRMED_ADMIN_MS = 3 * HOUR;
export const SYNC_STOPPED_MS = 20 * MIN;
export const COMPLAINT_PROMISE_MS = 48 * HOUR; // what the customer is told
export const COMPLAINT_REMIND_MS = 6 * HOUR; // before the promise ends
export const DEFAULT_BIG_ORDER = 3000_00; // piasters
export const NOTICE_KEEP_MS = 90 * 24 * HOUR;
export const MAX_DEVICES = 10;
/** Older orders than this are an import, not news. */
export const FRESH_ORDER_MS = 48 * HOUR;
// phase 6
export const LATE_WITH_COURIER_MS = 48 * HOUR;
export const LATE_REMINDER_HOUR = 10;
export const TO_PACK_GAP_MS = 30 * MIN;
