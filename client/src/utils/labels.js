// Arabic labels for raw status values. Raw values stay in the database;
// unknown values fall back to the raw string, so new statuses never break the UI.

export const SOURCE_STATUS_LABELS = {
  // Feature 1b: the four stages before the courier carry our own names (owner 2026-12-16).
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

/** Our stages before the courier (= the EasyOrders status each one sends), in order. */
export const PREP_STAGES = ['pending', 'confirmed', 'processing', 'waiting_for_pickup'];

export const DELIVERY_STATUS_LABELS = {
  new: 'جديد',
  assigned: 'معيّن لمندوب',
  out_for_delivery: 'خرج للتوصيل',
  pending_delivery_review: 'بانتظار مراجعة التسليم',
  delivered: 'تم التسليم (معتمد)',
  failed: 'محاولة فاشلة',
  cancelled: 'ملغي',
  returned: 'مرتجع (معتمد)',
};

export const REVIEW_STATUS_LABELS = {
  pending: 'بانتظار المراجعة',
  approved: 'تمت الموافقة',
  rejected: 'مرفوض',
};

export const REVIEW_SYNC_LABELS = {
  not_started: 'لم تبدأ',
  pending: 'جاري المزامنة',
  synced: 'تمت المزامنة',
  failed: 'فشلت المزامنة',
};

export const ORDER_SYNC_LABELS = {
  none: 'لا توجد مزامنة',
  pending: 'جاري المزامنة',
  synced: 'متزامن',
  failed: 'فشلت المزامنة',
};

export const SYNC_OP_LABELS = {
  pending: 'بانتظار التنفيذ',
  in_progress: 'جاري التنفيذ',
  retry_scheduled: 'إعادة محاولة مجدولة',
  needs_reconciliation: 'يحتاج تحقق من EasyOrders',
  succeeded: 'نجحت',
  failed: 'فشلت',
};

export const FAILURE_REASON_LABELS = {
  no_answer: 'العميل لم يرد',
  reschedule_requested: 'العميل طلب تأجيل الموعد',
  address_not_found: 'تعذر الوصول للعنوان',
  customer_refused: 'العميل رفض الاستلام',
  refused_no_reason: 'رفض الاستلام دون سبب',
  no_show_after_confirmation: 'العميل غير متواجد رغم تأكيد الموعد',
  payment_refused: 'العميل لم يدفع / رفض الدفع',
  other: 'سبب آخر',
};

export const REMITTANCE_STATUS_LABELS = {
  declared: 'أعلنه المندوب',
  received: 'تم الاستلام (بانتظار التحقق)',
  reconciled: 'تمت التسوية',
  discrepancy: 'يوجد فرق',
  cancelled: 'ملغاة',
};

export const RESOLUTION_LABELS = {
  settled: 'سُدّد',
  deducted: 'يُخصم من تسوية قادمة',
  waived: 'تم التسامح فيه',
};

export const PAYMENT_STATUS_LABELS = {
  unpaid: 'غير مدفوع',
  paid: 'مدفوع',
  failed: 'فشل الدفع',
  refunded: 'مسترد',
};

export const EVENT_LABELS = {
  order_imported: 'تم استيراد الطلب من EasyOrders',
  source_updated: 'تحديث بيانات من EasyOrders',
  source_status_changed: 'تغيرت حالة EasyOrders',
  source_status_echo: 'تأكيد حالة من EasyOrders',
  stale_source_update_ignored: 'تم تجاهل تحديث قديم من EasyOrders',
  assigned: 'تعيين مندوب',
  reassigned: 'إعادة تعيين مندوب',
  unassigned: 'إلغاء تعيين المندوب',
  delivery_started: 'بدأ المندوب التوصيل',
  delivery_failed: 'محاولة توصيل فاشلة',
  delivery_submitted: 'أرسل المندوب تأكيد التسليم للمراجعة',
  review_approved: 'وافق المشرف على التسليم',
  review_rejected: 'رفض المشرف تأكيد التسليم',
  sync_requested: 'طلب مزامنة مع EasyOrders',
  sync_succeeded: 'نجحت المزامنة مع EasyOrders',
  sync_failed: 'فشلت محاولة المزامنة',
  sync_retry_requested: 'إعادة محاولة المزامنة يدوياً',
  order_cancelled: 'إلغاء الطلب',
  order_reopened: 'إعادة فتح الطلب',
  order_reopen_requested: 'طلب إعادة فتح (بانتظار موافقة EasyOrders)',
  order_reopen_failed: 'رفض EasyOrders إعادة فتح الطلب',
  order_stage_changed: 'تغيير مرحلة الطلب',
  return_confirmed: 'اعتمد المشرف الطلب كمرتجع',
  source_conflict_acknowledged: 'تم الاطلاع على التعارض',
  remittance_linked: 'إضافة الطلب لتسوية نقدية',
  remittance_released: 'إزالة الطلب من تسوية ملغاة',
  remittance_created: 'إنشاء تسوية نقدية',
  remittance_received: 'استلام النقدية',
  remittance_verified: 'التحقق من النقدية',
  remittance_cancelled: 'إلغاء التسوية',
  remittance_reopened: 'إعادة فتح التسوية للمراجعة',
  remittance_resolved: 'حسم فرق التسوية',
  courier_created: 'إنشاء حساب المندوب',
  courier_updated: 'تعديل بيانات المندوب',
  courier_activated: 'تفعيل الحساب',
  courier_deactivated: 'إيقاف الحساب',
  courier_password_reset: 'إعادة تعيين كلمة المرور',
  password_changed: 'تغيير كلمة المرور',
  labels_printed: 'طباعة البوليصة',
  labels_reprinted: 'إعادة طباعة البوليصة',
  labels_need_reprint: 'البوليصة تحتاج إعادة طباعة',
  parcel_picked_up: 'مسح المندوب طرداً عند الاستلام',
  parcel_returned_to_warehouse: 'وصل طرد مرتجع للمخزن',
  // Phase 1a feature 2
  no_show_fee_applied: 'رسوم شحن إضافية (غياب بعد تأكيد الموعد)',
  refund_due: 'مطلوب رد فلوس للعميل',
  refund_done: 'تم رد الفلوس للعميل',
  customer_blacklisted: 'رقم العميل اتحط في القائمة السودا',
  partial_delivery_applied: 'تسليم جزء: اتشال تمن الطرود اللي رجعت',
  wrong_item_checked: 'اتراجع «منتج غلط» (غلطة تجهيز)',
  // Phase 1a feature 2-3
  exchange_requested: 'العميل طلب استبدال أو استرجاع من الموقع',
  exchange_request_rejected: 'اترفض طلب العميل للاستبدال أو الاسترجاع',
  exchange_created: 'اتسجل استبدال أو استرجاع',
  exchange_assigned: 'اتعيّن مندوب للاستبدال',
  exchange_unassigned: 'اتشال مندوب الاستبدال',
  exchange_cancelled: 'اتلغى الاستبدال أو الاسترجاع',
  exchange_labels_printed: 'اتطبعت ملصقات الاستبدال',
  exchange_picked_up: 'المندوب استلم شحنة الاستبدال',
  exchange_started: 'المندوب اتحرك للاستبدال',
  exchange_failed: 'محاولة استبدال ماتمتش',
  exchange_reported: 'المندوب بعت تقرير الاستبدال',
  exchange_approved: 'المشرف وافق على تقرير الاستبدال',
  exchange_rejected: 'المشرف رفض تقرير الاستبدال',
  exchange_in_warehouse: 'شحنة الاستبدال وصلت المخزن',
  exchange_inspected: 'المخزن عاين الحذاء اللي رجع',
  exchange_stock_done: 'اتعدّل المخزون على الموقع',
  customer_rated: 'قيّم العميل تجربته',
  customer_email_sent: 'رسالة بريد للعميل بالحالة',
  cancel_requested: 'العميل طلب إلغاء الطلب',
  cancel_request_dismissed: 'إغلاق طلب الإلغاء دون إلغاء الطلب',
  // Phase 4
  order_written: 'اتكتب الطلب من اللوحة',
  order_edited: 'اتعدّل الطلب',
  order_replaced: 'اتعمل الطلب بدل طلب قديم (تعديل منتجات)',
  order_edit_seen: 'المندوب أكّد إنه شاف التعديل',
  edit_requested: 'العميل طلب تعديل الطلب',
  edit_request_rejected: 'اترفض طلب التعديل من العميل',
  order_marked_test: 'تحديد الطلب كتجريبي',
  order_unmarked_test: 'إلغاء علامة التجريبي',
};

export const label = (map, value) => (value ? map[value] || value : '—');

// Badge tones per status.
export const DELIVERY_TONES = {
  new: 'neutral',
  assigned: 'info',
  out_for_delivery: 'indigo',
  pending_delivery_review: 'warning',
  delivered: 'success',
  failed: 'danger',
  cancelled: 'muted',
  returned: 'warning',
};

export const SOURCE_TONES = {
  pending: 'neutral',
  confirmed: 'info',
  pending_payment: 'warning',
  paid: 'success',
  paid_failed: 'danger',
  processing: 'info',
  waiting_for_pickup: 'indigo',
  in_delivery: 'indigo',
  delivered: 'success',
  canceled: 'muted',
  returning_from_delivery: 'warning',
  request_refund: 'warning',
  refund_in_progress: 'warning',
  refunded: 'muted',
};

export const REVIEW_TONES = { pending: 'warning', approved: 'success', rejected: 'danger' };
export const SYNC_TONES = {
  none: 'muted',
  not_started: 'muted',
  pending: 'warning',
  in_progress: 'warning',
  retry_scheduled: 'warning',
  needs_reconciliation: 'warning',
  synced: 'success',
  succeeded: 'success',
  failed: 'danger',
};
export const REMITTANCE_TONES = {
  declared: 'info',
  received: 'warning',
  reconciled: 'success',
  discrepancy: 'danger',
  cancelled: 'muted',
};

// Statuses an administrator can push to EasyOrders after confirming a return.
export const RETURN_SYNC_OPTIONS = [
  { value: 'returning_from_delivery', label: 'مرتجع من التوصيل (returning_from_delivery)' },
  { value: 'canceled', label: 'ملغي (canceled)' },
  { value: 'none', label: 'لا تغيّر حالة EasyOrders' },
];

export const EXPENSE_CATEGORY_LABELS = {
  purchases: 'بضاعة / مشتريات',
  shipping: 'شحن',
  ads: 'إعلانات',
  salaries: 'رواتب',
  rent: 'إيجار',
  packaging: 'تغليف',
  utilities: 'كهرباء / إنترنت / مرافق',
  other: 'أخرى',
};
