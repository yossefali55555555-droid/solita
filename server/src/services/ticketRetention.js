import { CLOSED_RETENTION_DAYS } from '../constants/tickets.js';
import { Ticket, TicketImage, TicketMessage } from '../models/index.js';
import { logger } from '../utils/logger.js';
import { recordActivitySafely } from './activityService.js';

/**
 * Closed tickets stay as small text for six months after they were closed,
 * then they and their messages are deleted (owner decision 2026-11-30).
 * Run from the daily cron after the picture sweep. A ticket that still has a
 * picture row (a failed Blob delete) is kept until the next run, so no file
 * is ever left without its record. A reopened ticket has no `closedAt` and is
 * never touched.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 200;

export async function purgeOldClosedTickets(now = new Date()) {
  const cutoff = new Date(now - CLOSED_RETENTION_DAYS * DAY_MS);
  const old = await Ticket.find({ status: 'closed', closedAt: { $ne: null, $lt: cutoff } }).select('_id').limit(BATCH).lean();
  if (!old.length) return { purged: 0 };
  const ids = old.map((t) => t._id);
  const withPictures = new Set((await TicketImage.distinct('ticket', { ticket: { $in: ids } })).map(String));
  const purge = ids.filter((id) => !withPictures.has(String(id)));
  if (!purge.length) return { purged: 0, kept: ids.length };
  await TicketMessage.deleteMany({ ticket: { $in: purge } });
  const { deletedCount } = await Ticket.deleteMany({ _id: { $in: purge }, status: 'closed' });
  if (deletedCount) {
    logger.info('Old closed tickets deleted', { count: deletedCount });
    await recordActivitySafely({ actor: null, action: 'ticket.purged', sentence: `الحذف التلقائي: حُذفت ${deletedCount} تذكرة مغلقة منذ أكثر من 6 شهور` });
  }
  return { purged: deletedCount, kept: ids.length - purge.length };
}
