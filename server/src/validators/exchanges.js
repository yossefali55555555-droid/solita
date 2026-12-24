import { z } from 'zod';
import { EXCHANGE_FAILURE_REASONS, EXCHANGE_KINDS, EXCHANGE_REASONS, EXCHANGE_STATUSES, MAX_EXCHANGE_PAIRS, MAX_REQUEST_PHOTOS } from '../constants/exchanges.js';
import { toAsciiDigits } from '../utils/phone.js';
import { egyptianMobile, moneyInput, objectId, pageQuery, trimmed } from './common.js';
import { orderUuid } from './storefront.js';

// Feature 2-3. Bodies are strict; queries are not (Vercel's rewrite adds its own `path` to every /api query).

const unitRef = z.string().regex(/^[PE]\d{1,3}$/, 'الحذاء غير صالح');
const storeId = z.string().trim().max(100).regex(/^[A-Za-z0-9-]*$/, 'المنتج غير صالح');
const kind = z.enum(EXCHANGE_KINDS);
const reason = z.enum(EXCHANGE_REASONS, { message: 'اختار السبب' });
const pairs = z
  .array(z.strictObject({ ref: unitRef, productId: storeId.optional(), variantId: storeId.optional() }))
  .min(1, 'اختار الحذاء اللي هيرجع')
  .max(MAX_EXCHANGE_PAIRS);
const needsProducts = [(v) => v.kind !== 'exchange' || !Array.isArray(v.pairs) || v.pairs.every((p) => p?.productId), { message: 'اختار الحذاء البديل', path: ['pairs'] }];

/** GET: «?kind=exchange&reason=size&pairs=P1~<product>~<variant>,P2~…». */
export const exchangePreviewQuery = z
  .object({
    kind,
    reason,
    pairs: z
      .string()
      .max(1500)
      .regex(/^[PE]\d{1,3}(~[A-Za-z0-9-]{0,100}){0,2}(,[PE]\d{1,3}(~[A-Za-z0-9-]{0,100}){0,2})*$/, 'اختار الحذاء اللي هيرجع')
      .transform((v) =>
        v.split(',').map((row) => {
          const [ref, productId, variantId] = row.split('~');
          return { ref, ...(productId ? { productId } : {}), ...(variantId ? { variantId } : {}) };
        }),
      )
      .pipe(pairs),
  })
  .refine(...needsProducts);

const minor = z.number().int().min(-100_000_000).max(100_000_000);
const shown = z.strictObject({ amount: minor, refundAmount: minor }); // what the screen showed, in piasters
export const createExchangeBody = z
  .strictObject({ kind, reason, pairs, note: trimmed(1000).optional(), shown })
  .refine(...needsProducts)
  .refine((v) => v.reason !== 'other' || (v.note && v.note.length >= 3), { message: 'اكتب السبب', path: ['note'] });

export const listExchangesQuery = z.object({
  tab: z.enum(['active', 'inspection', 'finished', 'review', 'print']).default('active'),
  status: z.enum(EXCHANGE_STATUSES).optional(),
  ...pageQuery,
});
export const assignExchangeBody = z.strictObject({ courierId: objectId.nullable() });
export const exchangeReasonBody = z.strictObject({ reason: trimmed(1000).min(3, 'اكتب السبب') });
export const printExchangesBody = z.strictObject({ ids: z.array(objectId).min(1).max(40) });
export const inspectExchangeBody = z.strictObject({
  pairs: z.array(z.strictObject({ n: z.number().int().min(1).max(999), condition: z.enum(['good', 'damaged']) })).min(1).max(MAX_EXCHANGE_PAIRS),
  note: trimmed(1000).optional(),
  refundApproved: z.boolean().optional(),
});
export const stockTaskBody = z.strictObject({ taskId: objectId });

export const courierExchangesQuery = z.object({ scope: z.enum(['active', 'review', 'completed']).default('active') });
export const exchangeReportBody = z.strictObject({
  outcome: z.enum(['done', 'refused', 'failed']),
  codes: z.array(z.string().trim().min(1).max(200)).max(MAX_EXCHANGE_PAIRS * 2).default([]),
  amount: moneyInput.optional(),
  reason: z.enum(EXCHANGE_FAILURE_REASONS).optional(),
  note: trimmed(1000).optional(),
});

// ---------------------------------------------------------------- feature 2-4: customers' requests (staff side)
export const listRequestsQuery = z.object({ status: z.enum(['pending', 'answered']).default('pending'), ...pageQuery });
export const requestPreviewQuery = z.object({ reason });
export const requestPhotoParams = z.object({ id: objectId, photoId: objectId });
export const approveRequestBody = z.strictObject({ reason, note: trimmed(1000).optional(), shown });

// ---------------------------------------------------------------- feature 2-4: the storefront (public)
const pass = z.string().min(20).max(120);
export const exchangeLookupBody = z.union([
  z.strictObject({ id: orderUuid }),
  z.strictObject({
    number: z
      .union([z.string().max(20), z.number().int().nonnegative()])
      .transform((v) => toAsciiDigits(v).replace(/^\s*#?\s*|\s+$/g, ''))
      .refine((v) => /^\d{1,9}$/.test(v) && Number(v) > 0, 'رقم الطلب غير صحيح')
      .transform(Number),
    phone: egyptianMobile,
  }),
]);
export const requestPlanBody = z.strictObject({ pass, kind, reason, pairs }).refine(...needsProducts);
export const sendRequestBody = z
  .strictObject({
    pass,
    kind,
    reason,
    pairs,
    shown,
    photos: z.array(objectId).min(1, 'الصور مطلوبة').max(MAX_REQUEST_PHOTOS),
    email: z.string().trim().toLowerCase().max(254).regex(/^[^@\s<>"',;]+@[^@\s<>"',;]+\.[^@\s<>"',;]{2,}$/, 'البريد الإلكتروني غير صحيح'),
    phone: egyptianMobile,
    note: trimmed(500).optional(),
  })
  .refine(...needsProducts)
  .refine((v) => v.reason !== 'other' || (v.note && v.note.length >= 3), { message: 'اكتب السبب', path: ['note'] });
