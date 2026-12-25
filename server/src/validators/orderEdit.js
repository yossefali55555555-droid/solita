import { z } from 'zod';
import { CHANNEL_KEYS, EDIT_REQUEST_KEYS, GOVERNMENTS, MAX_LINES, MAX_QUANTITY } from '../constants/orderEdit.js';
import { egyptianMobile, moneyInput, trimmed } from './common.js';
import { orderUuid } from './storefront.js';

const storeId = z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9-]+$/, 'المنتج غير صالح');
const key = z.string().regex(/^[A-Za-z0-9-]{16,50}$/, 'المفتاح غير صالح');
const optionalMobile = z.union([z.literal(''), egyptianMobile]);
const email = z.union([z.literal(''), z.string().trim().toLowerCase().email('الإيميل مش مظبوط').max(200)]);
const items = z.array(z.strictObject({ productId: storeId, variantId: z.union([z.literal(''), storeId]).optional(), quantity: z.number().int().min(1).max(MAX_QUANTITY) })).min(1, 'لازم منتج واحد على الأقل').max(MAX_LINES);
const manualDiscount = z.strictObject({ amount: moneyInput, reason: trimmed(300).default('') }).refine((v) => v.amount === 0 || v.reason, { message: 'اكتب سبب الخصم', path: ['reason'] });
const payment = z.enum(['cod', 'transfer']);

const name = trimmed(200).min(2, 'اكتب اسم العميل');
const address = trimmed(1000).min(5, 'اكتب العنوان');
const government = trimmed(120).min(2, 'اختار المحافظة');

const editFields = {
  rev: z.number().int().min(0),
  customer: z
    .strictObject({ name: name.optional(), phone: egyptianMobile.optional(), alternativePhone: optionalMobile.optional(), email: email.optional(), government: government.optional(), area: trimmed(200).optional(), address: address.optional(), notes: trimmed(1000).optional() })
    .optional(),
  shipping: moneyInput.optional(),
  manualDiscount: manualDiscount.optional(),
  payment: payment.optional(),
};
export const previewEditBody = z.strictObject({ ...editFields, items: items.optional() });
export const editOrderBody = z.strictObject({ ...editFields, key });
export const replaceOrderBody = z.strictObject({ ...editFields, items, key });

export const customerCheckBody = z.strictObject({ phone: egyptianMobile });
export const createOrderBody = z.strictObject({
  key,
  channel: z.enum(CHANNEL_KEYS, { message: 'اختار المصدر' }),
  customer: z.strictObject({ name, phone: egyptianMobile, alternativePhone: optionalMobile.default(''), email: email.default(''), government: z.enum(GOVERNMENTS, { message: 'اختار المحافظة' }), area: trimmed(200).default(''), address, notes: trimmed(1000).default('') }),
  items,
  shipping: moneyInput.optional(),
  manualDiscount: manualDiscount.optional(),
  payment,
  confirmWarnings: z.boolean().default(false),
});

export const rejectEditRequestBody = z.strictObject({ answer: trimmed(300).min(3, 'اكتب السبب، هيوصل للعميل') });
export const shippingFeesBody = z.strictObject({ fees: z.array(z.strictObject({ government: trimmed(120).min(2), fee: moneyInput.nullable() })).min(1).max(60) });

// Tracking page.
export const customerEditBody = z.discriminatedUnion('act', [
  z.strictObject({ act: z.literal('state'), id: orderUuid }),
  z.strictObject({ act: z.literal('send'), id: orderUuid, kind: z.enum(EDIT_REQUEST_KEYS), text: trimmed(500).min(3, 'اكتب التعديل المطلوب') }),
]);
