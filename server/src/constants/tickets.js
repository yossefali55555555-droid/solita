/**
 * Tickets (phase 6, SPEC (و)). One short internal thread between staff.
 *
 * Status machine:
 *   open ──(first reply by the assignee)──> in_progress ──(solution sent)──> awaiting_review
 *   awaiting_review ──(admin accepts)──> closed          (images deleted)
 *   awaiting_review ──(admin rejects with a reason)──> reopened (reopenCount + 1)
 *   closed ──(admin reopens)──> reopened
 * Only the administrator closes, rejects, reassigns or reopens. The creator
 * never closes: he asks for closing, which enters the same review queue.
 */

export const TICKET_STATUSES = Object.freeze(['open', 'in_progress', 'awaiting_review', 'reopened', 'closed']);
export const TICKET_STATUS_AR = Object.freeze({
  open: 'مفتوحة',
  in_progress: 'قيد التنفيذ',
  awaiting_review: 'بانتظار المراجعة',
  reopened: 'مُعاد فتحها',
  closed: 'مغلقة',
});
export const TICKET_PRIORITIES = Object.freeze(['normal', 'urgent']);
export const TICKET_PRIORITY_AR = Object.freeze({ normal: 'عادي', urgent: 'عاجل' });

export const MESSAGE_KINDS = Object.freeze(['comment', 'solution', 'close_request', 'rejection', 'system']);
export const LINK_TYPES = Object.freeze(['order', 'customer', 'courier', 'complaint']);

/** A ticket with no activity for this long (and not closed) is shown as late. */
export const OVERDUE_MS = 48 * 60 * 60 * 1000;
/** Unread counter only looks at tickets touched within this window. */
export const UNREAD_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** A closed ticket (text only) is deleted this long after it was closed: about six months. */
export const CLOSED_RETENTION_DAYS = 183;

export const MAX_TITLE = 120;
export const MAX_TEXT = 2000;
export const MAX_MESSAGES_PER_TICKET = 200;
/** Cap on tickets that are not closed per creator (keeps Atlas small and stops spam). */
export const MAX_OPEN_PER_CREATOR = 50;

// Images (part C)
export const MAX_IMAGES_PER_MESSAGE = 3;
export const MAX_IMAGE_BYTES = 400 * 1024; // the browser sends WebP <= 1280px, about 150KB
export const IMAGE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // hard limit even if the ticket stays open
export const ORPHAN_IMAGE_MS = 60 * 60 * 1000; // uploaded but never attached to a message
export const BLOB_FREE_BYTES = 1024 * 1024 * 1024; // 1GB free store
