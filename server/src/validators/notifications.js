import { z } from 'zod';
import { CHOICE_KEYS, LEVELS, NEW_ORDER_MODES } from '../constants/notifications.js';

const key = (max) => z.string().min(10).max(max).regex(/^[\w-]+=*$/);
const endpoint = z.string().max(1000);

export const endpointBody = z.strictObject({ endpoint });
export const deviceBody = z.strictObject({ endpoint, keys: z.strictObject({ p256dh: key(200), auth: key(100) }) });

export const prefsBody = z.strictObject({
  newOrders: z.enum(NEW_ORDER_MODES).optional(),
  events: z.strictObject(Object.fromEntries(CHOICE_KEYS.map((k) => [k, z.enum(LEVELS).optional()]))).optional(),
  bigOrder: z.number().int().min(100_00).max(1_000_000_00).optional(), // piasters
});
