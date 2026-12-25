/**
 * Phase 5: changes this system makes to the stock on EasyOrders (owner's rules, 2026-12-25).
 *
 * EasyOrders stays the only source of the numbers. Measured 2026-12-25: it takes
 * a unit when an order is created and gives it back only when the order is
 * cancelled. So we add only what it never does: a returned shoe that is fit to
 * sell, the parcels of a partial delivery, the shoes of an exchange, and the
 * changes the staff type themselves.
 */
export const MOVE_KINDS = Object.freeze({
  manual: 'تعديل من اللوحة',
  return: 'مرتجع وصل المخزن سليم',
  partial: 'تسليم جزء: رجع المخزن سليم',
  exchange_out: 'استبدال: حذاء خرج للعميل',
  exchange_in: 'استبدال أو استرجاع: حذاء رجع',
  take_back: 'إلغاء زيادة سابقة: الطلب اتلغى أو اتفتح من جديد',
});
/** A unit of the original order: EasyOrders gives it back itself if the order is cancelled later. */
export const OWN_UNIT_KINDS = Object.freeze(['return', 'partial']);

/**
 * pending  waits for its turn (or for EasyOrders to answer again)
 * writing  being written now: one at a time for each size
 * done     the number on the store was changed (or a person says he changed it)
 * hand     certainly NOT written, a person has to do it
 * unsure   EasyOrders did not answer: a person looks at the number before anything else
 * dropped  no longer needed, never written
 */
export const MOVE_STATUSES = Object.freeze(['pending', 'writing', 'done', 'hand', 'unsure', 'dropped']);
export const NEEDS_HAND = Object.freeze(['hand', 'unsure']);

export const MANUAL_REASONS = Object.freeze({ new_goods: 'بضاعة جديدة', count: 'جرد', damaged: 'تالف', other: 'سبب آخر' });
export const MANUAL_REASON_KEYS = Object.freeze(Object.keys(MANUAL_REASONS));
export const MAX_DELTA = 500;

export const HAND_REASONS = Object.freeze({
  NO_CODE: 'المقاس مالوش كود على ايزي اوردرز، فالتعديل من هنا مش ممكن',
  NO_PERMISSION: 'مفتاح ايزي اوردرز مالوش صلاحية تعديل المنتجات',
  NOT_FOUND: 'المنتج أو المقاس مش موجود على ايزي اوردرز',
  BELOW_ZERO: 'الكمية على الموقع أقل من المطلوب خصمه',
  REFUSED: 'ايزي اوردرز رفض التعديل',
  NO_ANSWER: 'ايزي اوردرز ماردّش، ومش متأكدين الكمية اتغيّرت ولا لأ',
});

/** A write that never reported back is treated as «no answer» after this long. */
export const WRITING_STALE_MS = 2 * 60_000;
export const MAX_TRIES = 20;
export const MOVES_PER_RUN = 5;
export const STOCK_WATCH_MS = 30 * 60_000;
