import { z } from 'zod';
import { TAG_COLORS, TAG_NAME_MAX } from '../constants/followUp.js';
import { objectId, trimmed } from './common.js';

const tagName = trimmed(TAG_NAME_MAX).min(1, 'اكتب اسم العلامة');
const tagIds = z.array(objectId).max(20).default([]);

export const listTagsQuery = z.object({ all: z.enum(['true']).optional() });
export const createTagBody = z.strictObject({ name: tagName, color: z.enum(TAG_COLORS) });
export const updateTagBody = z
  .strictObject({ name: tagName.optional(), color: z.enum(TAG_COLORS).optional(), archived: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0, 'لا توجد بيانات للتحديث');
export const orderTagsBody = z.strictObject({ add: tagIds, remove: tagIds }).refine((v) => v.add.length + v.remove.length > 0, 'اختر علامة');
export const followUpBody = z
  .strictObject({ owner: objectId.nullable().optional(), done: z.boolean().optional() })
  .refine((v) => v.owner !== undefined || v.done !== undefined, 'لا توجد بيانات للتحديث');
