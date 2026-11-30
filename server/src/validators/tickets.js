import { z } from 'zod';
import { LINK_TYPES, MAX_IMAGES_PER_MESSAGE, MAX_TEXT, MAX_TITLE, TICKET_PRIORITIES, TICKET_STATUSES } from '../constants/tickets.js';
import { objectId, pageQuery, trimmed } from './common.js';

const body = (min = 1, max = MAX_TEXT) => trimmed(max).min(min, 'النص مطلوب');

export const createTicketBody = z.strictObject({
  title: trimmed(MAX_TITLE).min(3, 'اكتب عنوانًا للتذكرة'),
  text: body(1),
  assigneeId: objectId,
  priority: z.enum(TICKET_PRIORITIES).default('normal'),
  link: z.strictObject({ type: z.enum(LINK_TYPES), ref: z.string().trim().min(1).max(700) }).optional(),
});

const imageIds = z.array(objectId).max(MAX_IMAGES_PER_MESSAGE).default([]);

export const messageBody = z.strictObject({ text: body(0), imageIds });
export const solutionBody = z.strictObject({ text: body(1), imageIds });
export const closeRequestBody = z.strictObject({ text: trimmed(MAX_TEXT).optional(), imageIds });
export const closeBody = z.strictObject({ note: trimmed(300).optional() });
export const rejectBody = z.strictObject({ reason: body(3, 500) });
export const reassignBody = z.strictObject({ assigneeId: objectId });
export const reopenBody = z.strictObject({ reason: trimmed(300).optional() });

const flag = z.enum(['true', '1', 'false', '0']).transform((v) => v === 'true' || v === '1');

export const listTicketsQuery = z.object({
  status: z.enum([...TICKET_STATUSES, 'active']).optional(),
  creator: objectId.optional(),
  assignee: objectId.optional(),
  overdue: flag.optional(),
  scope: z.enum(['mine', 'all']).optional(),
  q: trimmed(60).optional(),
  ...pageQuery,
});

export const imageParams = z.object({ id: objectId, imageId: objectId });
export const deleteOlderBody = z.strictObject({ days: z.union([z.literal(7), z.literal(14), z.literal(30)]) });
