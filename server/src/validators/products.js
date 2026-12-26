import { z } from 'zod';
import { MAX_PRODUCT_IMAGES } from '../constants/products.js';
import { moneyInput, objectId, trimmed } from './common.js';

const price = moneyInput.refine((v) => v > 0 && v <= 10_000_000, 'اكتب سعر صحيح');
const minor = z.number().int().min(0);
const sku = trimmed(100).regex(/^[A-Za-z0-9._-]+$/, 'الكود حروف إنجليزي وأرقام ونقطة وشرطة بس');
const size = trimmed(20).min(1, 'اكتب المقاس');

export const productParams = z.object({ id: z.string().regex(/^[A-Za-z0-9-]{1,100}$/, 'المنتج غير صالح') });

/** `from` = what the screen showed for each changed field; `to` = the new value. Amounts: `from` in piasters, `to` as typed. */
export const saveProductBody = z
  .strictObject({
    key: z.string().regex(/^[A-Za-z0-9-]{16,50}$/, 'المفتاح غير صالح'),
    from: z.strictObject({ name: z.string().max(500), price: minor, sale: minor.nullable(), sku: z.string().max(200), hidden: z.boolean() }).partial(),
    to: z
      .strictObject({ name: trimmed(200).min(3, 'اكتب اسم المنتج'), price, sale: price.nullable(), sku, hidden: z.boolean(), addSizes: z.array(size).min(1).max(10) })
      .partial(),
  })
  .superRefine(({ from, to }, ctx) => {
    const fields = Object.keys(to);
    if (!fields.length) ctx.addIssue({ code: 'custom', path: ['to'], message: 'مفيش حاجة اتغيّرت' });
    for (const f of fields) if (f !== 'addSizes' && from[f] === undefined) ctx.addIssue({ code: 'custom', path: ['from', f], message: 'القيمة القديمة ناقصة' });
  });

const units = z.number().int().min(0).max(500);
export const createProductBody = z
  .strictObject({
    key: z.string().regex(/^[A-Za-z0-9-]{16,50}$/, 'المفتاح غير صالح'),
    name: trimmed(200).min(3, 'اكتب اسم المنتج'),
    slug: trimmed(100).regex(/^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/, 'اللينك حروف إنجليزي وأرقام وشرطة بس'),
    sku,
    price,
    sale: price.nullable().default(null),
    cost: price.nullable().default(null),
    description: trimmed(5000).default(''),
    metaDescription: trimmed(300).default(''),
    categories: z.array(z.string().regex(/^[A-Za-z0-9-]{1,100}$/)).max(10).default([]),
    images: z.array(objectId).min(1, 'لازم صورة واحدة على الأقل').max(MAX_PRODUCT_IMAGES),
    sizes: z.array(z.strictObject({ size, quantity: units })).max(20).default([]),
    quantity: units.default(0), // a product without sizes
  })
  .superRefine((p, ctx) => {
    if (p.sale && p.sale >= p.price) ctx.addIssue({ code: 'custom', path: ['sale'], message: 'سعر العرض لازم يكون أقل من السعر' });
    if (new Set(p.sizes.map((s) => s.size)).size !== p.sizes.length) ctx.addIssue({ code: 'custom', path: ['sizes'], message: 'فيه مقاس مكتوب مرتين' });
    if (new Set(p.images).size !== p.images.length) ctx.addIssue({ code: 'custom', path: ['images'], message: 'فيه صورة مكررة' });
  });
