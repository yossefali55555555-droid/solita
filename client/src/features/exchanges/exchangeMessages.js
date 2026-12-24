import { formatMoney, orderNumber } from '../../utils/format.js';
import { STORE_URL } from '../whatsapp/orderMessages.js';
import { shoeText } from './exchangeUi.js';

/** 65 and not 65.00, as the website writes it. */
const money = (piasters) => formatMoney(piasters).replace('.00', '');

/** The ready WhatsApp messages of exchanges and returns. Texts come from the server (editable by the admin). */
export const EXCHANGE_MESSAGES = [
  ['received', 'وصلنا الطلب'],
  ['photo', 'محتاجين صور أوضح'],
  ['details', 'أسئلة عن المشكلة'],
  ['fee', 'قيمة التوصيل على العميل', (c) => c.feeMinor > 0],
  ['unavailable', 'المقاس أو الموديل خلص', (c) => c.kind === 'exchange'],
  ['approved', 'اتوافق على الطلب'],
  ['appointment', 'تحديد ميعاد المندوب'],
  ['missed', 'المندوب ماوصلش للعميل'],
  ['transfer', 'محتاجين بيانات التحويل', (c) => c.refundMinor > 0],
  ['refunded', 'الفلوس اتحوّلت', (c) => c.refundMinor > 0],
  ['refund_refused', 'المعاينة رفضت رد المبلغ', (c) => c.stage === 'refund_refused'],
  ['rejected', 'رفض الطلب', (c) => c.stage === 'rejected'],
];

export const MESSAGE_PLACEHOLDERS = '{name} الاسم · {num} رقم الطلب · {kind} الاستبدال أو الاسترجاع · {old} الحذاء الحالي · {new} الحذاء الجديد · {money} جملة الفلوس · {fee} قيمة التوصيل · {refund} المبلغ اللي هيترد · {reason} سبب الرفض · {store} رابط الموقع';

const THE_KIND = { exchange: 'الاستبدال', return: 'الاسترجاع' };

export function moneyForCustomer({ kind, amount = 0, refundAmount = 0 }) {
  if (kind === 'return') return refundAmount > 0 ? `سنحوّل إليك ${money(refundAmount)} بعد استلام الحذاء ومعاينته.` : '';
  if (refundAmount > 0) return `سنحوّل إليك ${money(refundAmount)} فرق السعر بعد إتمام الاستبدال.`;
  if (amount > 0) return `المبلغ المطلوب سداده للمندوب: ${money(amount)}.`;
  if (amount < 0) return `سيسلّمك المندوب ${money(-amount)} نقدًا.`;
  return 'لا توجد أي مبالغ مطلوبة منك.';
}

const context = (row, sums, stage, reason) => ({
  kind: row.kind, stage, reason: reason || '', order: row.order, pairs: row.pairs,
  money: moneyForCustomer({ ...sums, kind: row.kind }), feeMinor: sums.fee || 0, refundMinor: sums.refund?.amount || sums.refundAmount || 0,
});

/** What a customer's request (2-4) fills into the texts. */
export const requestContext = (r) => context(r, r.exchange || r.shown, r.status, r.rejectionReason);

/** What an exchange (2-3) fills into the texts. */
export function exchangeContext(x) {
  const refused = x.kind === 'return' && x.inspection?.refundApproved === false;
  const stage = refused ? 'refund_refused' : x.refund?.resolvedAt ? 'refunded' : x.refund?.at ? 'transfer' : x.status === 'failed' ? 'missed' : 'approved';
  return context(x, x, stage, refused ? x.inspection.note : '');
}

/** The messages that make sense now, the likeliest one first in `start`. */
export function messageChoices(ctx) {
  const list = EXCHANGE_MESSAGES.filter(([, , fits]) => !fits || fits(ctx));
  const start = ctx.stage === 'pending' ? 'received' : ctx.stage;
  return { list, start: list.some(([key]) => key === start) ? start : list[0][0] };
}

export function fillMessage(template, ctx) {
  const shoes = (side) => ctx.pairs.map((p) => p[side]).filter((s) => s?.name).map(shoeText).join('، ');
  const values = {
    name: (ctx.order?.customer?.name || '').trim().split(/\s+/)[0] || '', num: orderNumber(ctx.order), kind: THE_KIND[ctx.kind], old: shoes('old'), new: shoes('fresh'),
    money: ctx.money, fee: money(ctx.feeMinor), refund: money(ctx.refundMinor), reason: ctx.reason, store: STORE_URL,
  };
  return String(template || '')
    .replace(/\{(\w+)\}/g, (all, key) => (key in values ? values[key] : all)) // one pass: a customer's name is never read as a placeholder
    .replace(/ +([،.])/g, '$1')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
