/** Follow-up of orders by the staff (internal: never sent to EasyOrders, couriers or customers). */

/** Colours a tag may have (readable on white, tinted by the interface). */
export const TAG_COLORS = Object.freeze(['#a65f45', '#b42318', '#a35a00', '#15803d', '#0f766e', '#1d4ed8', '#7c2d92', '#69635a']);

export const TAG_NAME_MAX = 30;
/** Tags one order may carry. */
export const MAX_TAGS_PER_ORDER = 10;

/** Orders that no longer need someone to pick them up («محدش مسكها» leaves them out). */
export const FINISHED_DELIVERY = Object.freeze(['delivered', 'cancelled', 'returned']);

/** Something new on an order whose follow-up was closed: it opens again (a new complaint does the same). */
export const REOPENS_FOLLOW_UP = Object.freeze(new Set([
  'cancel_requested',
  'order_cancelled',
  'order_reopened',
  'delivery_failed',
  'return_confirmed',
  'partial_delivery_applied',
  'exchange_requested',
  'refund_due',
]));

/** Sent by the interface after the employee answered «الطلب ده مع (الاسم)، تكمل؟». */
export const COLLEAGUE_HEADER = 'x-colleague-confirmed';
