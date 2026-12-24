import { z } from 'zod';
import { APPROVAL_KINDS, COMPLAINT_KINDS, COMPLAINT_TYPES, MAX_COMPLAINT_TEXT, STAFF_SOURCES, TYPE_KEYS } from '../constants/complaints.js';
import { COMPLAINT_TABS } from '../services/complaintService.js';
import { EMAIL_RE } from '../services/customerEmailService.js';
import { toAsciiDigits } from '../utils/phone.js';
import { egyptianMobile, objectId, pageQuery, trimmed, typedOrderNumber } from './common.js';

// Feature 4. Queries are z.object: Vercel's rewrite adds `path` to them.

const text = trimmed(MAX_COMPLAINT_TEXT).min(2, 'اكتب النص');
const optional = (schema) => z.preprocess((v) => (typeof v === 'string' && !v.trim() ? undefined : v), schema.optional());

export const createComplaintBody = z
  .strictObject({
    kind: z.enum(COMPLAINT_KINDS),
    type: z.enum(TYPE_KEYS),
    source: z.enum(STAFF_SOURCES),
    text,
    name: optional(trimmed(80)),
    phone: optional(egyptianMobile),
    email: optional(z.string().trim().toLowerCase().max(160).pipe(z.email('البريد الإلكتروني غير صحيح'))),
    orderId: objectId.optional(),
    orderNumber: optional(z.string().trim().transform(toAsciiDigits).pipe(z.string().regex(/^\d{1,12}$/, 'رقم الطلب غير صحيح'))),
    customerKey: z.string().trim().max(700).optional(),
    isTest: z.boolean().default(false),
  })
  .refine((v) => Object.hasOwn(COMPLAINT_TYPES[v.kind], v.type), { path: ['type'], message: 'اختر النوع' });

export const listComplaintsQuery = z.object({
  tab: z.enum(COMPLAINT_TABS).default('open'),
  type: z.enum(TYPE_KEYS).optional(),
  q: optional(trimmed(60)),
  order: objectId.optional(),
  customerKey: z.string().max(700).optional(),
  courier: objectId.optional(),
  ...pageQuery,
});
export const complaintStatsQuery = z.object({ days: z.enum(['7', '30', '90', '365']).default('30').transform(Number) });

export const complaintMessageBody = z.strictObject({ kind: z.enum(['reply', 'customer', 'note']), text, wait: z.boolean().default(false) });
export const assignComplaintBody = z.strictObject({ userId: objectId });
export const moveComplaintBody = z
  .strictObject({ action: z.enum(['solve', 'close', 'reopen', 'review']), text: trimmed(MAX_COMPLAINT_TEXT).default('') })
  .refine((v) => !['solve', 'reopen'].includes(v.action) || v.text.length >= 2, { path: ['text'], message: 'اكتب النص' });

const value = trimmed(60).default('');
export const askApprovalBody = z.strictObject({ kind: z.enum(Object.keys(APPROVAL_KINDS)), value, reason: trimmed(500).min(2, 'اكتب السبب'), code: value });
export const approvalParams = z.object({ id: objectId, approvalId: objectId });
export const tellCustomerBody = z.strictObject({ text });
export const decideApprovalBody = z
  .strictObject({ approve: z.boolean(), value, code: value, reason: trimmed(500).default('') })
  .refine((v) => v.approve || v.reason.length >= 2, { path: ['reason'], message: 'اكتب سبب الرفض ليعرفه الموظف' });
export const complaintSettingsBody = z.strictObject({ customerPage: z.boolean() });
export const complaintPhotoParams = z.object({ id: objectId, photoId: objectId });

// ---------------------------------------------------------------- the customer's page (public)

const EMAIL = z.string().trim().toLowerCase().max(160).regex(EMAIL_RE, 'البريد الإلكتروني غير صحيح');
/** It goes into an email we send: letters only, so a stranger cannot put a link or a message in it. */
const plainName = z.string().max(80).transform((v) => v.replace(/[^\p{L}\p{M}' -]+/gu, ' ').replace(/\s+/g, ' ').trim());
const pass = z.string().min(20).max(120);
const ownText = trimmed(MAX_COMPLAINT_TEXT).min(5, 'اكتب التفاصيل');

export const sendComplaintBody = z
  .strictObject({
    kind: z.enum(COMPLAINT_KINDS),
    type: z.enum(TYPE_KEYS),
    text: ownText,
    name: optional(plainName),
    phone: optional(egyptianMobile),
    email: optional(EMAIL),
    orderNumber: optional(typedOrderNumber),
    extra: z.literal('').optional(), // a field people do not see: only robots fill it
  })
  .refine((v) => Object.hasOwn(COMPLAINT_TYPES[v.kind], v.type), { path: ['type'], message: 'اختر النوع' })
  .refine((v) => v.phone || v.email, { path: ['phone'], message: 'اكتب رقم الهاتف أو البريد الإلكتروني' });

export const trackComplaintBody = z.strictObject({
  number: z.string().max(20).transform((v) => toAsciiDigits(v).replace(/[\s#-]|^\s*st/gi, '')).pipe(z.string().regex(/^\d{5}$/, 'رقم الشكوى غير صحيح')).transform((v) => `ST-${v}`),
  contact: z.union([EMAIL, egyptianMobile]),
});
export const passBody = z.strictObject({ pass });
export const customerReplyBody = z.strictObject({ pass, text: trimmed(MAX_COMPLAINT_TEXT).min(2, 'اكتب النص') });
export const answerSolutionBody = z
  .strictObject({ pass, solved: z.boolean(), stars: z.number().int().min(1).max(5).optional(), text: trimmed(MAX_COMPLAINT_TEXT).default('') })
  .refine((v) => v.solved || v.text.length >= 5, { path: ['text'], message: 'اكتب ما لم يُحل' });
