import { z } from 'zod';
import { LINK_TYPES, MAX_TEXT, MAX_TITLE, TICKET_PRIORITIES, TICKET_STATUSES } from '../constants/tickets.js';
import { objectId, pageQuery, trimmed } from './common.js';

const body = (min = 1, max = MAX_TEXT) => trimmed(max).min(min, 'النص مطلوب');

export const createTicketBody = z.strictObject({
  title: trimmed(MAX_TITLE).min(3, 'اكتب عنوانًا للتذكرة'),
  text: body(1),
  assigneeId: objectId,
  priority: z.enum(TICKET_PRIORITIES).default('normal'),
  link: z.strictObject({ type: z.enum(LINK_TYPES), ref: z.string().trim().min(1).max(700) }).optional(),
});

export const messageBody = z.strictObject({ text: body(0) });
export const solutionBody = z.strictObject({ text: body(1) });
export const closeRequestBody = z.strictObject({ text: trimmed(MAX_TEXT).optional() });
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
