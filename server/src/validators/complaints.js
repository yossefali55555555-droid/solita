import { z } from 'zod';
import { APPROVAL_KINDS, COMPLAINT_KINDS, COMPLAINT_TYPES, MAX_COMPLAINT_TEXT, STAFF_SOURCES, TYPE_KEYS } from '../constants/complaints.js';
import { COMPLAINT_TABS } from '../services/complaintService.js';
import { toAsciiDigits } from '../utils/phone.js';
import { egyptianMobile, objectId, pageQuery, trimmed } from './common.js';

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
