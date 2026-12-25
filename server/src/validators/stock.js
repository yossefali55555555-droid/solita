import { z } from 'zod';
import { MANUAL_REASON_KEYS, MAX_DELTA } from '../constants/stock.js';
import { trimmed } from './common.js';

const storeId = z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9-]+$/, 'المنتج غير صالح');

export const adjustStockBody = z.strictObject({
  key: z.string().regex(/^[A-Za-z0-9-]{16,50}$/, 'المفتاح غير صالح'),
  productId: storeId,
  variantId: z.union([z.literal(''), storeId]).default(''),
  delta: z.number().int().min(-MAX_DELTA).max(MAX_DELTA).refine((n) => n !== 0, 'اكتب العدد'),
  reason: z.enum(MANUAL_REASON_KEYS, { message: 'اختار السبب' }),
  note: trimmed(300).default(''),
});
export const listMovesQuery = z.object({ show: z.enum(['all', 'hand']).default('all'), page: z.coerce.number().int().min(1).optional(), limit: z.coerce.number().int().min(1).max(100).optional() });
export const settleMoveBody = z.strictObject({ done: z.boolean() });
export const stockCheckBody = z.strictObject({ good: z.array(z.number().int().min(1).max(500)).max(500) });
