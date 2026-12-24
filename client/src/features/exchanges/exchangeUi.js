import { formatMoney } from '../../utils/format.js';

/** Feature 2-3: words and small rules shared by the exchange screens. Amounts always come from the server. */

export const KIND_LABELS = { exchange: 'استبدال', return: 'استرجاع' };
export const REASON_LABELS = {
  size: 'المقاس مش مناسب',
  defect: 'عيب صناعة أو تلف',
  wrong_item: 'وصله منتج غلط',
  changed_mind: 'غيّر رأيه',
  other: 'سبب آخر',
};
/** For these the customer pays the delivery. */
export const FEE_REASONS = ['changed_mind', 'other'];
export const FAILURE_LABELS = {
  no_answer: 'العميل ما ردش',
  reschedule_requested: 'طلب ميعاد تاني',
  address_not_found: 'العنوان مش موجود',
  other: 'سبب آخر',
};
export const STATUS_LABELS = {
  open: 'لسه ماتحركش',
  out: 'مع المندوب في الطريق',
  review: 'بانتظار مراجعة المشرف',
  returning: 'راجع للمخزن',
  inspection: 'محتاج معاينة',
  done: 'خلص',
  failed: 'المحاولة ماتمتش',
  refused: 'العميل رفض',
  cancelled: 'اتلغى',
};
export const STATUS_TONES = {
  open: 'info', out: 'indigo', review: 'warning', returning: 'info', inspection: 'warning',
  done: 'success', failed: 'danger', refused: 'muted', cancelled: 'muted',
};
/** Feature 2-4: a request the customer sent from the site. */
export const REQUEST_STATUS_LABELS = { pending: 'مستني ردك', approved: 'اتوافق عليه', rejected: 'اترفض' };
export const REQUEST_STATUS_TONES = { pending: 'warning', approved: 'success', rejected: 'danger' };
export const OUTCOME_LABELS = { done: 'تم', refused: 'العميل رفض' };
export const CONDITION_LABELS = { good: 'سليم', damaged: 'تالف أو ملبوس' };

export const shoeText = (shoe) => (shoe ? `${shoe.name}${shoe.size ? ` — مقاس ${shoe.size}` : ''}` : '');

/** Signed courier amount → what he does with the customer. */
export function courierMoney(amount) {
  if (amount > 0) return `حصّل ${formatMoney(amount)}`;
  if (amount < 0) return `ادفع للعميل ${formatMoney(-amount)}`;
  return 'مفيش فلوس';
}

/** What an exchange or a return costs, in one sentence for the staff: the plan before the visit, what really happened after it. */
export function moneySentence({ amount = 0, refundAmount = 0, kind, status, outcome, settledAmount = 0, refund, inspection }) {
  if (status === 'cancelled' || outcome === 'refused') return 'ماحصلش: مفيش فلوس اتدفعت ولا اتحصّلت';
  if (refund?.resolvedAt) return `اترد للعميل ${formatMoney(refund.amount)}`;
  if (kind === 'return' && refundAmount > 0 && inspection?.refundApproved === false) return 'مفيش فلوس رجعت للعميل (المعاينة رفضت)';
  if (outcome === 'done' && settledAmount > 0) return `المندوب حصّل ${formatMoney(settledAmount)} من العميل`;
  if (outcome === 'done' && settledAmount < 0) return `المندوب دفع ${formatMoney(-settledAmount)} كاش للعميل`;
  if (refundAmount > 0) {
    return kind === 'return'
      ? `يترد للعميل ${formatMoney(refundAmount)} بتحويل بعد معاينة المخزن`
      : `مطلوب تحويل ${formatMoney(refundAmount)} للعميل (كان دافع أونلاين)`;
  }
  if (amount > 0) return `المندوب يحصّل ${formatMoney(amount)} من العميل`;
  if (amount < 0) return `المندوب يدفع ${formatMoney(-amount)} كاش للعميل`;
  return 'مفيش فلوس على العميل ولا ليه';
}

/** Price difference in words: a minus sign is easy to miss in Arabic text. */
export function differenceText(minor) {
  if (!minor) return 'مفيش';
  return minor > 0 ? `أغلى بـ ${formatMoney(minor)}` : `أرخص بـ ${formatMoney(-minor)}`;
}

/** Days allowed. Shoe-care units carry their own list: only a defect or a wrong item. */
const daysFor = (unit, reason, windows) => (unit.windows || windows || {})[reason];
export const reasonFits = (unit, reason, windows) => !reason || !unit.windows || daysFor(unit, reason, windows) > 0;
export const windowPassed = (unit, reason, windows) => Boolean(reason && windows && !(unit.days <= daysFor(unit, reason, windows)));

/**
 * The form → what the server is asked. null while something is still missing.
 * form: { kind, reason, picks: { [ref]: { productId, variantId } } }
 */
export function exchangePairs({ kind, reason, picks }, products = []) {
  const rows = Object.entries(picks);
  if (!reason || !rows.length) return null;
  if (kind === 'return') return rows.map(([ref]) => ({ ref }));
  const pairs = [];
  for (const [ref, pick] of rows) {
    if (pick.care) {
      pairs.push({ ref, productId: pick.productId }); // the same product again
      continue;
    }
    const product = products.find((p) => p.id === pick.productId);
    if (!product || (product.sizes.length && !pick.variantId)) return null;
    pairs.push({ ref, productId: product.id, ...(pick.variantId ? { variantId: pick.variantId } : {}) });
  }
  return pairs;
}

export const pairsQuery = (pairs) => pairs.map((p) => [p.ref, p.productId || '', p.variantId || ''].join('~')).join(',');
