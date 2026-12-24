import { z } from 'zod';
import { BAD_STARS, COURIER_REASONS, RATING_CHOICES, RATING_QUESTIONS, SCORE_REASONS } from '../constants/ratings.js';
import { objectId, pageQuery, trimmed } from './common.js';

// Feature 3. Every body is strict; queries are not (the Vercel rewrite adds `path` to them).

const stars = z.number().int().min(1).max(5);
const choice = (key) => z.enum(RATING_CHOICES[key]);
const side = (n) => (n <= BAD_STARS ? 'bad' : 'good');
/** Several ready answers, each once. */
const reasonsOf = (lists) => z.array(z.enum([...new Set([...lists.bad, ...lists.good])])).max(8).transform((v) => [...new Set(v)]).default([]);
const fits = (lists, n, reasons) => reasons.every((r) => lists[side(n)].includes(r));

/** The signed key of the customer's link: the order id and 22 characters of signature. */
const ratingKey = z.string().regex(/^[a-f\d]{24}[\w-]{22}$/);

export const openRatingBody = z.strictObject({ key: ratingKey });

export const sendRatingBody = z
  .strictObject({
    key: ratingKey,
    lang: z.enum(['ar', 'en']).default('ar'),
    overall: stars,
    courier: stars.optional(), // asked only when a courier delivered the order
    courierReasons: reasonsOf(COURIER_REASONS),
    called: choice('called').optional(),
    onTime: choice('onTime'),
    shoe: choice('shoe').optional(), // these two only when the order has a shoe
    size: choice('size').optional(),
    packaging: choice('packaging'),
    ordering: choice('ordering'),
    again: choice('again'),
    notes: z.strictObject(Object.fromEntries(RATING_QUESTIONS.map((q) => [q, trimmed(300).optional()]))).default({}),
    note: trimmed(500).default(''),
  })
  .refine((v) => (v.courier ? fits(COURIER_REASONS, v.courier, v.courierReasons) : !v.courierReasons.length), { message: 'سبب غير صالح', path: ['courierReasons'] });

export const courierScoreBody = z
  .strictObject({ stars, reasons: reasonsOf(SCORE_REASONS), note: trimmed(300).default('') })
  .superRefine((v, ctx) => {
    const issue = (path, message) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (!fits(SCORE_REASONS, v.stars, v.reasons)) issue('reasons', 'سبب غير صالح');
    else if (v.stars <= BAD_STARS && !v.reasons.length) issue('reasons', 'يُرجى اختيار سبب واحد على الأقل');
    else if (v.reasons.includes('other') && v.note.length < 3) issue('note', 'يُرجى كتابة السبب في الملاحظة');
  });

// ---------------------------------------------------------------- staff

export const ratingsQuery = z.object({
  ...pageQuery,
  days: z.coerce.number().int().min(1).max(730).default(30),
  courier: objectId.optional(),
  /** `only` shows the test orders instead (they never mix with the real figures). */
  test: z.enum(['only']).optional(),
});

export const ratingSettingsBody = z.strictObject({ customerRatings: z.boolean().optional(), courierScores: z.boolean().optional() });

const why = trimmed(300).min(3, 'اكتب سبب التعديل');
const correction = (fields, lists) =>
  z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('edit'), reason: why, stars, reasons: reasonsOf(lists), ...fields }).refine((v) => fits(lists, v.stars, v.reasons), { message: 'السبب المختار لا يناسب عدد النجوم', path: ['reasons'] }),
    z.strictObject({ action: z.literal('void'), reason: why }),
    z.strictObject({ action: z.literal('restore'), reason: why }),
  ]);
export const correctRatingBody = correction({ called: choice('called').optional(), onTime: choice('onTime').optional() }, COURIER_REASONS);
export const correctScoreBody = correction({}, SCORE_REASONS);
