/** Feature 3: the texts of the ratings (all in formal Arabic, by the owner's rule). The codes come from server/src/constants/ratings.js. */

export const BAD_STARS = 2;

/** What the courier picks about the customer. */
export const SCORE_REASONS = {
  bad: {
    attitude: 'أسلوب غير لائق',
    pickup_delay: 'تأخير طويل في الاستلام',
    price_argument: 'جدال في السعر',
    hard_address: 'عنوان صعب دون مساعدة في الوصول',
    long_fitting: 'وقت طويل في القياس',
    money_not_ready: 'المبلغ لم يكن جاهزًا',
    other: 'سبب آخر',
  },
  good: { respectful: 'محترم ومتعاون', answers_phone: 'سرعة الرد على الهاتف', clear_address: 'عنوان واضح', money_ready: 'المبلغ كان جاهزًا' },
};

/** What the customer picks about the courier. */
export const COURIER_REASONS = {
  bad: { attitude: 'أسلوب التعامل', rushed: 'الاستعجال أثناء التسليم', money: 'مشكلة في المبلغ أو الباقي', parcel: 'حالة الطرد عند الاستلام', other: 'سبب آخر' },
  good: { respectful: 'محترم ومتعاون', punctual: 'الالتزام بالموعد', clear_contact: 'التواصل قبل الوصول', parcel_care: 'الحرص على سلامة الطلب' },
};

/** The customer's questions: short title, and the answers with the tone of each one. */
export const QUESTIONS = {
  called: { title: 'الاتصال قبل الوصول', options: { yes: ['نعم', 'success'], no: ['لا', 'danger'] } },
  onTime: { title: 'الوصول في الموعد', options: { yes: ['نعم', 'success'], late: ['تأخر قليلًا', 'warning'], very_late: ['تأخر كثيرًا', 'danger'] } },
  shoe: { title: 'الحذاء مقارنةً بالصور', options: { better: ['أفضل من الصور', 'success'], same: ['مطابق للصور', 'success'], worse: ['أقل من المتوقع', 'danger'] } },
  size: { title: 'المقاس', options: { fit: ['مناسب', 'success'], small: ['أصغر من المتوقع', 'warning'], large: ['أكبر من المتوقع', 'warning'] } },
  packaging: { title: 'التغليف', options: { excellent: ['ممتاز', 'success'], good: ['جيد', 'success'], poor: ['يحتاج إلى تحسين', 'warning'] } },
  ordering: { title: 'الطلب من الموقع', options: { easy: ['سهل', 'success'], ok: ['مقبول', 'warning'], hard: ['صعب', 'danger'] } },
  again: { title: 'الشراء مرة أخرى', options: { yes: ['نعم', 'success'], maybe: ['ربما', 'warning'], no: ['لا', 'danger'] } },
};

const side = (stars) => (stars <= BAD_STARS ? 'bad' : 'good');
export const reasonsFor = (lists, stars) => lists[side(stars)];
export const reasonText = (lists, reasons = []) => reasons.map((r) => lists.bad[r] || lists.good[r] || r).join('، ');

export const starsTone = (stars) => (stars <= BAD_STARS ? 'danger' : stars === 3 ? 'warning' : 'success');

/** What stops the courier from sending, or ''. The server checks the same. */
export function scoreProblem({ stars, reasons, note }) {
  if (!stars) return 'اختر عدد النجوم أولًا';
  if (stars <= BAD_STARS && !reasons.length) return 'يُرجى اختيار سبب واحد على الأقل';
  if (reasons.includes('other') && note.trim().length < 3) return 'يُرجى كتابة السبب في الملاحظة';
  return '';
}

/** The state of the customer's rating on the order page. */
export function linkState({ rating, sentAt, emailedAt }) {
  if (rating) return { text: 'تم التقييم ✓', tone: 'success', at: rating.answeredAt };
  if (sentAt || emailedAt) return { text: 'أُرسل، ولم يُقيّم بعد', tone: 'info', at: sentAt || emailedAt };
  return { text: 'لم يُرسل', tone: 'neutral', at: null };
}
