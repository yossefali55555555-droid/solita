/** Feature 2-2: the partial-delivery part of the delivery form (state, labels, what is sent). */
export const PARTIAL_REASONS = Object.freeze({
  size: 'مشكلة في المقاس',
  defect: 'عيب صناعة أو تلف',
  wrong_item: 'جاله منتج غلط (لون أو موديل أو مقاس غير اللي طلبه)',
  changed_mind: 'غيّر رأيه أو الشكل ماعجبوش',
  cant_pay: 'فلوسه مش مكفية أو عايز ياخد جزء بس',
  other: 'سبب آخر',
});
/** Our fault: a photo taken at the door is required. */
export const PHOTO_REASONS = Object.freeze(['defect', 'wrong_item']);
/** The customer's choice: the reviewer may charge the shipping. */
export const FEE_REASONS = Object.freeze(['changed_mind', 'cant_pay', 'other']);
/** The new amount is not known yet (being worked out, or the request failed): the form must not be sent. */
export const AMOUNT_PENDING = 'pending';
export const emptyPartial = () => ({ on: false, parcels: [], reason: '', note: '', photoId: '' });

/** What the form sends, or an error sentence. */
export function partialPayload(value) {
  if (!value.on) return { partial: undefined };
  if (!value.parcels.length) return { error: 'اختار الطرود اللي رجعت' };
  if (!value.reason) return { error: 'اختار سبب الرجوع' };
  const photo = PHOTO_REASONS.includes(value.reason);
  if (photo && !value.photoId) return { error: 'صوّر المشكلة الأول' };
  if (value.reason === 'other' && value.note.trim().length < 3) return { error: 'اكتب السبب' };
  return {
    partial: {
      parcels: value.parcels,
      reason: value.reason,
      note: value.note.trim() || undefined,
      photoId: photo ? value.photoId : undefined,
    },
  };
}
