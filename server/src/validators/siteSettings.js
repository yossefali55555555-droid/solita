import { z } from 'zod';

/**
 * Storefront settings: one schema used for admin writes, for merging stored
 * data with defaults, and for the public /api/public/site-config output.
 *
 * Texts shown on the website are Modern Standard Arabic with an English
 * version for the site's English mode. The defaults equal what the live site
 * shows today, so publishing these settings changes nothing until the owner
 * edits them. The prefilled WhatsApp messages are kept exactly as the live
 * site writes them.
 *
 * `admin` and `exchangeMessages` hold dashboard-only settings and are never sent to the storefront.
 */

const text = (max) => z.string().trim().max(max);
const localized = (max) => z.strictObject({ ar: text(max), en: text(max) });

// EasyOrders SKUs as used by the storefront (letters, digits, . _ -).
const sku = z
  .string()
  .trim()
  .max(100)
  .regex(/^[A-Za-z0-9._-]*$/, 'رمز المنتج (SKU) يحتوي على أحرف غير مسموحة');

// Relative site path or an https URL. Never javascript:, data:, etc.
const link = z
  .string()
  .trim()
  .max(500)
  .regex(/^(\/[^\s]*|https:\/\/[^\s]+)?$/, 'الرابط يجب أن يبدأ بـ / أو https://');

export const SHELF_LINES = 6;
export const CARD_SPEEDS = ['slow', 'normal', 'fast'];
export const SUGGESTION_ORDERS = ['random', 'easyorders'];
// The links in the store's header, in the order the store shows them until the owner changes it.
// They are EasyOrders collections and pages; showing or hiding one is done there. A link that is not here stays last.
// The policies are not here: the owner keeps them in the side menu and the footer only.
export const HEADER_TABS = ['/collections/sneakers-for-men', '/pages/size-guide', '/pages/exchange', '/pages/my-orders', '/pages/complaints'];

const feature = z.strictObject({ title: localized(60), text: localized(200) });

/**
 * Ready-made WhatsApp messages for exchanges and returns (feature 2-4), in formal Arabic.
 * A section of its own, dashboard only: never part of the public configuration.
 * Placeholders: {name} {num} {kind} {old} {new} {money} {fee} {refund} {reason} {store}.
 */
const HELLO = 'مرحبًا {name}، معك فريق سوليتا.\n';
export const DEFAULT_EXCHANGE_MESSAGES = Object.freeze({
  received: `${HELLO}وصلنا طلب {kind} لطلبك رقم {num}، ويراجعه فريقنا الآن. سنتابع معك هنا عبر واتساب.`,
  photo: `${HELLO}لنكمل مراجعة طلب {kind} لطلبك رقم {num}، نحتاج إلى صور أوضح: صورة للمشكلة إن وُجدت، وصورة لنعل الحذاء. يمكنك إرسالها هنا.`,
  details: `${HELLO}نودّ التأكد من بعض التفاصيل في طلب {kind} لطلبك رقم {num}:\n- ما المشكلة التي واجهتك بالتحديد؟\n- هل استُخدم الحذاء خارج المنزل؟`,
  fee: `${HELLO}بخصوص طلب {kind} لطلبك رقم {num}: يتم دفع قيمة التوصيل، وهي {fee}، لأن السبب ليس المقاس أو عيبًا في الحذاء.\nهل نكمل الطلب؟`,
  unavailable: `${HELLO}نعتذر، الحذاء أو المقاس الذي اخترته في طلب {kind} لطلبك رقم {num} لم يعد متوفرًا.\nيمكنك اختيار بديل من موقعنا: {store}\nأو تحويل الطلب إلى استرجاع. ما الأنسب لك؟`,
  approved: `${HELLO}تمت الموافقة على طلب {kind} لطلبك رقم {num}.\n{money}\nسيتواصل معك المندوب لتحديد الموعد. يُرجى تجهيز الحذاء.`,
  appointment: `${HELLO}نودّ تحديد موعد زيارة المندوب بخصوص {kind} لطلبك رقم {num}.\nما اليوم والوقت المناسبان لك من الأحد إلى الخميس؟ ويُرجى تأكيد العنوان.`,
  missed: `${HELLO}حاول المندوب الوصول إليك بخصوص {kind} لطلبك رقم {num} ولم يتمكن من ذلك.\nما الموعد المناسب لك لزيارة أخرى؟`,
  transfer: `${HELLO}لنحوّل إليك {refund} الخاصة بطلبك رقم {num}، يُرجى إرسال رقم المحفظة أو عنوان إنستا باي واسم صاحب الحساب.`,
  refunded: `${HELLO}حوّلنا إليك {refund} الخاصة بطلبك رقم {num}.\nيُرجى تأكيد وصول المبلغ. شكرًا لثقتك في سوليتا.`,
  refund_refused: `${HELLO}عاينّا الحذاء الخاص بطلبك رقم {num}، ونعتذر لعدم إمكانية رد المبلغ.\nالسبب: {reason}`,
  rejected: `${HELLO}راجعنا طلب {kind} لطلبك رقم {num}، ونعتذر لعدم إمكانية قبوله.\nالسبب: {reason}`,
});
export const exchangeMessagesSchema = z.strictObject(Object.fromEntries(Object.keys(DEFAULT_EXCHANGE_MESSAGES).map((k) => [k, text(1000).min(1, 'النص مطلوب')])));

export const siteSettingsSchema = z.strictObject({
  toggles: z.strictObject({
    shelf: z.boolean(),
    cards: z.boolean(),
    sounds: z.boolean(),
    trackingBubble: z.boolean(),
  }),
  shelf: z.strictObject({
    lines: z
      .array(
        z.strictObject({
          sku,
          fallbacks: z.array(sku.min(1)).max(10, 'عشرة بدائل كحد أقصى لكل رف'),
        }),
      )
      .length(SHELF_LINES, `يجب أن تكون الرفوف ${SHELF_LINES} بالضبط`),
  }),
  headerTabs: z.array(z.enum(HEADER_TABS)).max(HEADER_TABS.length).refine((v) => new Set(v).size === v.length, 'كل تاب مرة واحدة بس'),
  cards: z.strictObject({ speed: z.enum(CARD_SPEEDS) }),
  suggestions: z.strictObject({
    count: z.number().int().min(0).max(24),
    order: z.enum(SUGGESTION_ORDERS),
  }),
  cartReminder: z.strictObject({
    enabled: z.boolean(),
    messages: z.array(localized(300)).max(10, 'عشر رسائل كحد أقصى'),
  }),
  announcement: z.strictObject({
    enabled: z.boolean(),
    text: localized(200),
    link,
  }),
  features: z.strictObject({
    shipping: feature,
    customerCare: feature,
    warranty: feature,
    payment: feature,
  }),
  gift: z.strictObject({ title: localized(80), text: localized(200) }),
  whatsapp: z.strictObject({
    account: text(60),
    productMessage: localized(500),
    generalMessage: localized(500),
  }),
  delivery: z.strictObject({ text: localized(200) }),
  founders: z.strictObject({
    enabled: z.boolean(),
    cap: z.number().int().min(1).max(500),
    // The remaining-count is shown on the site only after this many founders.
    showCounterAfter: z.number().int().min(0).max(500),
  }),
  admin: z.strictObject({
    cartWhatsappTemplate: text(1000),
    couponWhatsappTemplate: text(1500),
    confirmWhatsappTemplate: text(1500),
    ratingWhatsappTemplate: text(1500),
  }),
  exchangeMessages: exchangeMessagesSchema,
});

export const DEFAULT_SITE_SETTINGS = Object.freeze({
  toggles: { shelf: true, cards: true, sounds: true, trackingBubble: true },
  headerTabs: HEADER_TABS,
  shelf: {
    lines: [
      { sku: 'alex333-BBGoldtext', fallbacks: [] },
      { sku: 'nikeairSB-GreyBabyBlue', fallbacks: [] },
      { sku: 'samba-WB', fallbacks: [] },
      { sku: 'morebaiA-BW', fallbacks: [] },
      { sku: 'SALX-W', fallbacks: [] },
      { sku: 'AJEK-WW-AM', fallbacks: [] },
    ],
  },
  cards: { speed: 'normal' },
  suggestions: { count: 8, order: 'random' },
  cartReminder: {
    enabled: true,
    messages: [
      {
        ar: 'ما زال حذاؤك في السلة بانتظارك. أكمل طلبك في خطوة واحدة.',
        en: 'Your pair is still waiting in your cart. Finish your order in one step.',
      },
      {
        ar: 'المقاسات تنفد بسرعة، ومقاسك ما زال متوفرًا الآن.',
        en: 'Sizes sell out fast, and yours is still available right now.',
      },
      {
        ar: 'هل لديك سؤال قبل إتمام الطلب؟ راسلنا عبر واتساب وسنرد عليك سريعًا.',
        en: 'Got a question before you order? Message us on WhatsApp and we will reply quickly.',
      },
    ],
  },
  announcement: { enabled: false, text: { ar: '', en: '' }, link: '' },
  features: {
    shipping: {
      title: { ar: 'شحن مجاني', en: 'Free shipping' },
      text: { ar: 'على الطلبات التي تتجاوز 1499 ج.م', en: 'On orders over 1499 EGP' },
    },
    customerCare: {
      title: { ar: 'خدمة العملاء', en: 'Customer care' },
      text: { ar: 'متاحون طوال الأسبوع للإجابة عن أسئلتكم', en: 'Here all week to answer your questions' },
    },
    warranty: {
      title: { ar: 'ضمان 45 يومًا', en: '45-day warranty' },
      text: { ar: 'إذا ظهرت أي مشكلة في التصنيع أو الخامات', en: 'If any manufacturing or material issue shows up' },
    },
    payment: {
      title: { ar: 'دفع آمن', en: 'Secure payment' },
      text: { ar: 'تتم معالجة بيانات الدفع بشكل آمن', en: 'Your payment details are handled safely' },
    },
  },
  gift: {
    title: { ar: 'هدية مع كل حذاء', en: 'A gift with every pair' },
    text: { ar: 'شرابات بلون يناسب الحذاء.', en: 'A pair of matching socks.' },
  },
  whatsapp: {
    account: '@solita.917',
    productMessage: {
      ar: 'أهلًا سوليتا، كنت بتفرج على كوتش «{product}» وعجبني، وعندي سؤال صغير عنه.',
      en: 'Hi Solita, I was looking at the {product} sneakers and loved them. I have a quick question about them.',
    },
    generalMessage: {
      ar: 'أهلًا سوليتا، كنت بتفرج على الموقع وعندي سؤال صغير.',
      en: 'Hi Solita, I was browsing your site and have a quick question.',
    },
  },
  delivery: {
    text: {
      ar: 'يستغرق التوصيل عادةً من 1 إلى 3 أيام عمل (أيام العمل من الأحد إلى الخميس).',
      en: 'Delivery usually takes 1 to 3 working days (Sunday to Thursday).',
    },
  },
  founders: { enabled: true, cap: 50, showCounterAfter: 10 },
  admin: {
    cartWhatsappTemplate:
      'مرحبًا {name}، معك فريق سوليتا.\nلاحظنا أنك أضفت إلى سلتك: {items}\nالإجمالي: {total}.\nهل يمكننا مساعدتك في إتمام طلبك أو الإجابة عن أي سؤال؟',
    couponWhatsappTemplate:
      'أهلاً {name}،\nمعاك فريق سوليتا. شكراً إنك اخترتنا، ويسعدنا إن أوردرك وصلك بالسلامة.\nجهّزنالك هدية: خصم 15% على أي أوردر تطلبه خلال 12 شهر.\nكود الخصم بتاعك: {code}\nبيشتغل من {start} لحد {end}، وتقدر تستخدمه أكتر من مرة خلال المدة دي.\nاكتبه في خانة الكوبون وانت بتكمّل طلبك على {store}\nالكود مخصوص لرقمك انت بس.\nWalk with character.',
    confirmWhatsappTemplate:
      'أهلاً {name}، معاك فريق سوليتا.\nوصلنا طلبك رقم {num}:\n{items}\nالإجمالي: {total} شامل الشحن.\n{payment}\nالعنوان: {address}\nممكن تأكدلنا إن البيانات دي صح؟ ولو في أي تعديل ابعتهولنا هنا.\nقيس الكوتش وامشي بيه خطوتين قبل ما تستلمه، لأن راحتك تهمنا وده حقك.',
    ratingWhatsappTemplate:
      'مرحبًا {name}،\nشكرًا لاختياركم سوليتا. نتمنى أن ينال طلبكم رقم {num} إعجابكم.\nرأيكم يساعدنا على تحسين تجربتكم القادمة، ولن يستغرق التقييم أكثر من دقيقة:\n{link}\nفريق سوليتا',
  },
  exchangeMessages: DEFAULT_EXCHANGE_MESSAGES,
});

const clone = (v) => JSON.parse(JSON.stringify(v));

/**
 * Stored settings → complete, valid settings. Each top-level section is
 * validated on its own; a missing or invalid section falls back to its
 * default, so one bad section never breaks the whole site configuration.
 */
export function mergeWithDefaults(stored) {
  const out = clone(DEFAULT_SITE_SETTINGS);
  if (!stored || typeof stored !== 'object') return out;
  for (const [key, schema] of Object.entries(siteSettingsSchema.shape)) {
    if (stored[key] === undefined) continue;
    const merged = deepMerge(out[key], stored[key]);
    const parsed = schema.safeParse(merged);
    if (parsed.success) out[key] = parsed.data;
  }
  return out;
}

function deepMerge(base, value) {
  if (Array.isArray(value) || typeof value !== 'object' || value === null) return value;
  const result = { ...(base && typeof base === 'object' && !Array.isArray(base) ? base : {}) };
  for (const [k, v] of Object.entries(value)) result[k] = deepMerge(result[k], v);
  return result;
}

/** The part of the settings the storefront may read. */
export function publicSiteConfig(settings) {
  const rest = { ...settings };
  delete rest.admin;
  delete rest.exchangeMessages;
  return rest;
}
