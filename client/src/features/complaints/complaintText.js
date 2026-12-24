/** Feature 4: the words of the complaint screens. Keys match the server's constants/complaints.js. */
export const TYPES = {
  complaint: { product: 'المنتج', delivery: 'التوصيل', courier: 'تعامل المندوب', service: 'خدمة العملاء', payment: 'الدفع والمبلغ', exchange: 'الاستبدال والاسترجاع', site: 'الموقع', other: 'أخرى' },
  idea: { site: 'شكل الموقع', product: 'منتج جديد', delivery: 'التوصيل', service: 'خدمة العملاء', other: 'أخرى' },
};
export const SOURCES = { call: 'مكالمة', whatsapp: 'واتساب', instagram: 'إنستجرام', facebook: 'فيسبوك', other: 'أخرى' };
export const APPROVALS = { discount: 'خصم', free_delivery: 'توصيل مجاني', late_exchange: 'استبدال بعد المدة', refund: 'رد مبلغ', other: 'إذن آخر' };

const hello = (name) => `مرحبًا${name ? ` ${name.trim().split(' ')[0]}` : ''}،`;
const about = (c) => (c.kind === 'idea' ? 'اقتراحكم' : 'شكواكم');

/** `followLink` comes from the server, only while the customer's page is open. */
const follow = (c) => (c.followLink ? `\nللمتابعة: ${c.followLink}` : '');

/** Texts the customer gets on WhatsApp (formal Arabic). */
export const receivedText = (c) =>
  `${hello(c.name)}\n${c.kind === 'idea' ? `شكرًا لكم، سجلنا اقتراحكم برقم ${c.number}.` : `سجلنا شكواكم برقم ${c.number}، وسنرد عليكم خلال 48 ساعة.`}${follow(c)}\nفريق سوليتا`;
export const replyText = (c, text) => `${hello(c.name)}\nبخصوص ${about(c)} رقم ${c.number}:\n${text}${follow(c)}\nفريق سوليتا`;

/** What the employee sends once the administrator said yes; he may edit it first. */
export function approvedText({ kind, approvedValue: v, code }) {
  return {
    discount: `نعتذر عمّا حدث، ويسعدنا أن نقدم لكم خصمًا${v ? ` ${v}` : ''} على طلبكم القادم.\nكود الخصم: ${code}`,
    free_delivery: 'نعتذر عمّا حدث، وتوصيل طلبكم القادم مجاني.',
    late_exchange: 'وافقنا على استبدال طلبكم استثناءً رغم انتهاء المدة، وسنتواصل معكم لترتيب الموعد.',
    refund: `وافقنا على رد مبلغ${v ? ` ${v}` : ''} لكم، وسنتواصل معكم لترتيب استلامه.`,
    other: `وافقنا على طلبكم${v ? `: ${v}` : ''}.`,
  }[kind];
}
