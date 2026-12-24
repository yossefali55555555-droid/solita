/**
 * Feature 3: ratings. The customer rates his experience from a link that
 * belongs to one order; the courier rates the customer after a visit.
 * Codes only: the screens hold the texts.
 */

/** The customer's link works this long after the delivery. */
export const RATING_LINK_DAYS = 30;
/** This many stars or fewer is a bad rating. */
export const BAD_STARS = 2;

/** What a courier may pick about a customer (several at once). A bad rating needs at least one. */
export const SCORE_REASONS = Object.freeze({
  bad: ['attitude', 'pickup_delay', 'price_argument', 'hard_address', 'long_fitting', 'money_not_ready', 'other'],
  good: ['respectful', 'answers_phone', 'clear_address', 'money_ready'],
});

/** What a customer may pick about the courier (several at once, never required). */
export const COURIER_REASONS = Object.freeze({
  bad: ['attitude', 'rushed', 'money', 'parcel', 'other'],
  good: ['respectful', 'punctual', 'clear_contact', 'parcel_care'],
});

/** The customer's questions with ready answers. */
export const RATING_CHOICES = Object.freeze({
  called: ['yes', 'no'],
  onTime: ['yes', 'late', 'very_late'],
  shoe: ['better', 'same', 'worse'],
  size: ['fit', 'small', 'large'],
  packaging: ['excellent', 'good', 'poor'],
  ordering: ['easy', 'ok', 'hard'],
  again: ['yes', 'maybe', 'no'],
});

/** Every question; each one has its own optional note. */
export const RATING_QUESTIONS = Object.freeze(['overall', 'courier', ...Object.keys(RATING_CHOICES)]);
/** The part about the courier: only the administrator may correct or cancel it. */
export const COURIER_QUESTIONS = Object.freeze(['courier', 'called', 'onTime']);

/** Failed visits where the courier did meet the customer. */
export const MET_FAILURES = Object.freeze(['customer_refused', 'payment_refused', 'refused_no_reason']);

/** The courier's advice on his weakest point. The order is the priority on a tie. */
export const COURIER_TIPS = Object.freeze({
  not_called: 'اتصل بالعميل قبل الوصول بنصف ساعة، وأكّد معه الموعد والمبلغ.',
  late: 'إذا كنت ستتأخر عن الموعد، فاتصل بالعميل وأبلغه مسبقًا.',
  attitude: 'ابدأ بالتحية وعرّف بنفسك مندوبًا من سوليتا، وأجب عن أسئلة العميل بهدوء.',
  rushed: 'امنح العميل وقتًا كافيًا لمعاينة طلبه قبل المغادرة.',
  money: 'أبلغ العميل بالمبلغ قبل الوصول، واحتفظ بفكة كافية.',
  parcel: 'حافظ على العلبة نظيفة وسليمة حتى تسليمها.',
});
export const TIP_RULES = Object.freeze({ days: 30, minRatings: 5, minTimes: 2 });

/** Neutral advice before visiting a customer who once got a bad rating. It never says he was rated. */
const CONFIRM_FIRST = 'يُفضَّل تأكيد الموعد والمبلغ هاتفيًا قبل الوصول.';
const READY_FIRST = 'اتصل قبل الوصول بوقت كافٍ ليكون العميل جاهزًا بالمبلغ.';
export const VISIT_TIPS = Object.freeze({
  hard_address: 'العنوان يحتاج إلى وصف: اتصل واسأل عن علامة مميزة.',
  price_argument: 'ذكّر العميل بالمبلغ المطلوب هاتفيًا قبل الوصول.',
  long_fitting: 'خصّص وقتًا كافيًا للقياس عند التسليم.',
  pickup_delay: READY_FIRST,
  money_not_ready: READY_FIRST,
  attitude: CONFIRM_FIRST,
  other: CONFIRM_FIRST,
});
