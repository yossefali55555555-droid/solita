/** Feature 2-2: the partial-delivery part of the delivery form (state, labels, what is sent). */
export const PARTIAL_REASONS = Object.freeze({ size: 'مشكلة في المقاس', defect: 'عيب صناعة', other: 'سبب آخر' });
export const emptyPartial = () => ({ on: false, parcels: [], reason: '', note: '', photoId: '' });

/** What the form sends, or an error sentence. */
export function partialPayload(value) {
  if (!value.on) return { partial: undefined };
  if (!value.parcels.length) return { error: 'اختار الطرود اللي رجعت' };
  if (!value.reason) return { error: 'اختار سبب الرجوع' };
  if (value.reason === 'defect' && !value.photoId) return { error: 'صوّر العيب الأول' };
  if (value.reason === 'other' && value.note.trim().length < 3) return { error: 'اكتب السبب' };
  return {
    partial: {
      parcels: value.parcels,
      reason: value.reason,
      note: value.note.trim() || undefined,
      photoId: value.reason === 'defect' ? value.photoId : undefined,
    },
  };
}
