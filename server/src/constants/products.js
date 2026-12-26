/**
 * Phase 5, last part: editing and hiding products of the store (owner's rules, 2026-12-26).
 * EasyOrders stays the source. Deleting a product is not here, on purpose.
 */

/** writing = being saved now (one save at a time for each product); unsure = EasyOrders did not answer. */
export const EDIT_STATUSES = Object.freeze(['writing', 'done', 'unsure', 'failed']);

/** A save that never reported back is treated as «no answer» after this long. */
export const SAVE_STALE_MS = 2 * 60_000;
/** EasyOrders makes the size buttons again on every save, sometimes in another order: save again, up to this many times. */
export const MAX_SAVES = 3;

export const MAX_PRODUCT_IMAGES = 6;
export const MAX_PENDING_IMAGES = 18;

/** How a product page looks and behaves; a new product takes these from the first product of the store. */
export const SHOW_SETTINGS = Object.freeze([
  'buy_now_text', 'is_fixed_bottom_buy', 'is_reviews_enabled', 'fake_visitors_min', 'fake_visitors_max', 'fake_timer_hours', 'is_quantity_hidden', 'is_header_hidden',
  'is_free_shipping', 'custom_currency', 'is_checkout_before_description', 'hide_related_products', 'show_landing_in_same_page',
]);

export const PRODUCT_PROBLEMS = Object.freeze({
  NO_PERMISSION: 'مفتاح ايزي اوردرز مالوش صلاحية تعديل المنتجات',
  NOT_FOUND: 'المنتج مش موجود على ايزي اوردرز',
  REFUSED: 'ايزي اوردرز رفض التعديل، والمنتج زي ما هو',
  UNREACHABLE: 'ايزي اوردرز مش بيرد دلوقتي، والمنتج زي ما هو. جرّب بعد دقيقة',
  NO_ANSWER: 'ايزي اوردرز ماردّش، ومش متأكدين التعديل اتحفظ ولا لأ. افتح المنتج تاني وبص عليه',
  NOT_APPLIED: 'ايزي اوردرز قال تمام، بس التعديل مش ظاهر كله على المنتج. راجعه هناك',
  OTHER_CHANGED: 'التعديل اتحفظ، بس فيه حاجة تانية في المنتج اتغيّرت في نفس اللحظة. راجع المنتج والكميات',
  MAYBE_MADE: 'ايزي اوردرز ماردّش، ومش متأكدين المنتج اتعمل ولا لأ. دوّر عليه في ايزي اوردرز قبل ما تعمله تاني',
  NOT_COMPLETE: 'المنتج اتعمل مخفي، بس فيه حاجة فيه مش زي ما كتبتها. راجعه كله قبل ما تظهره',
  SIZE_ORDER: 'التعديل اتحفظ، بس ترتيب المقاسات اتلخبط على الموقع. احفظ تاني أو رتّبها من ايزي اوردرز',
});
