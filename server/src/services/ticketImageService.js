import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import mongoose from 'mongoose';
import { BLOB_FREE_BYTES, IMAGE_MAX_AGE_MS, MAX_IMAGES_PER_MESSAGE, MAX_IMAGE_BYTES, ORPHAN_IMAGE_MS } from '../constants/tickets.js';
import { OrderPhoto, ProductImage, Ticket, TicketImage } from '../models/index.js';
import { AppError, badRequest, conflict, forbidden, notFound, serviceUnavailable, unprocessable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { recordActivitySafely } from './activityService.js';
import { IMAGES_UNAVAILABLE, blobConfigured, deleteImages, getImage, putImage } from './blobService.js';
import { actionsFor, loadTicketFor } from './ticketAccess.js';

/**
 * Ticket pictures (part C). The files live in Vercel Blob (private store);
 * the database only keeps a ~200 byte row per picture. Rules (SPEC (و)):
 *  - at most 3 per message; the type is read from the bytes (WebP, JPEG or
 *    PNG), never from what the browser says; at most 400KB (the browser
 *    shrinks to WebP <= 1280px first);
 *  - shown only through `streamImage`, which checks the ticket permission,
 *    refuses anything older than 30 days (even if the sweep did not run) and
 *    sends it `private`, `nosniff`;
 *  - deleted when the ticket closes, after 30 days at the latest, orphans
 *    after an hour, or by the administrator by hand;
 *  - if Blob is missing, full or failing, tickets keep working as text.
 */

const MAX_PENDING_PER_USER = 6; // uploaded, not yet attached to a message, on one ticket
// Across all tickets: pending pictures are only swept once a day, so without this a person could park
// 6 pictures on each of his 50 open tickets and fill the free store with files that no message carries.
const MAX_PENDING_TOTAL = 10;
const MAX_IMAGES_PER_TICKET = 40;
const SAFETY_BYTES = BLOB_FREE_BYTES * 0.97; // stop a little before the free limit

/** Type and extension from the first bytes. Null when it is not one of the three formats. */
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return null;
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return { type: 'image/webp', ext: 'webp' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { type: 'image/png', ext: 'png' };
  return null;
}

const asId = (v) => new mongoose.Types.ObjectId(String(v));
const expired = (row, now = new Date()) => now - new Date(row.createdAt) > IMAGE_MAX_AGE_MS;

/** Are pictures available right now (the owner created the store)? Shown to the screens so they hide the button. */
export const imagesEnabled = () => blobConfigured();

// ---------------------------------------------------------------- upload and attach

export async function uploadImage(actor, ticketId, buffer) {
  if (!blobConfigured()) throw serviceUnavailable(IMAGES_UNAVAILABLE, 'IMAGES_UNAVAILABLE');
  const ticket = await loadTicketFor(actor, ticketId);
  if (!actionsFor(actor, ticket).comment) throw unprocessable('التذكرة مغلقة، لا يمكن إرفاق صور');
  if (!buffer?.length) throw badRequest('لم تصل صورة');
  if (buffer.length > MAX_IMAGE_BYTES) throw badRequest('الصورة كبيرة جدًا');
  const kind = sniffImage(buffer);
  if (!kind) throw badRequest('الملف ليس صورة مدعومة (WebP أو JPEG أو PNG)');
  const [pending, pendingAll, total, used] = await Promise.all([
    TicketImage.countDocuments({ ticket: ticket._id, uploader: actor._id, message: null }),
    TicketImage.countDocuments({ uploader: actor._id, message: null }),
    TicketImage.countDocuments({ ticket: ticket._id }),
    usedBytes(),
  ]);
  if (pending >= MAX_PENDING_PER_USER || pendingAll >= MAX_PENDING_TOTAL) throw unprocessable('أرسل الرسالة الحالية أولًا قبل رفع المزيد من الصور');
  if (total >= MAX_IMAGES_PER_TICKET) throw unprocessable('وصلت التذكرة إلى الحد الأقصى من الصور');
  if (used + buffer.length > SAFETY_BYTES) throw serviceUnavailable(IMAGES_UNAVAILABLE, 'IMAGES_UNAVAILABLE'); // the free store is nearly full
  const pathname = `tickets/${ticket._id}/${crypto.randomUUID()}.${kind.ext}`;
  await putImage(pathname, buffer, kind.type); // throws «الصور غير متاحة حاليًا»
  const row = await TicketImage.create({ ticket: ticket._id, uploader: actor._id, pathname, bytes: buffer.length, contentType: kind.type });
  return { id: String(row._id), bytes: row.bytes };
}

/** Check the pictures a message wants to carry: yours, pending, on this ticket, at most three. */
export async function takePending(actor, ticket, imageIds = []) {
  const ids = [...new Set((imageIds || []).map(String))];
  if (!ids.length) return [];
  if (ids.length > MAX_IMAGES_PER_MESSAGE) throw badRequest(`الحد الأقصى ${MAX_IMAGES_PER_MESSAGE} صور لكل رسالة`);
  const rows = await TicketImage.find({ _id: { $in: ids.map(asId) }, ticket: ticket._id, uploader: actor._id, message: null }).select('_id').lean();
  if (rows.length !== ids.length) throw badRequest('إحدى الصور غير صالحة أو أُرفقت من قبل');
  return ids.map(asId);
}

export async function attachImages(imageIds, messageId) {
  if (imageIds.length) await TicketImage.updateMany({ _id: { $in: imageIds }, message: null }, { $set: { message: messageId } });
}

// ---------------------------------------------------------------- show

/** What a message needs to draw its pictures: id, size and whether the file is still available. */
export async function imageStates(ticketId, now = new Date()) {
  const rows = await TicketImage.find({ ticket: ticketId }).select('_id bytes createdAt').lean();
  return new Map(rows.map((r) => [String(r._id), { id: String(r._id), bytes: r.bytes, available: !expired(r, now) }]));
}

/** Send one picture to a person allowed to see the ticket. */
export async function streamImage(actor, ticketId, imageId, res) {
  const ticket = await loadTicketFor(actor, ticketId);
  if (!mongoose.isValidObjectId(imageId)) throw notFound('الصورة غير موجودة');
  const row = await TicketImage.findOne({ _id: imageId, ticket: ticket._id }).lean();
  if (!row || !row.message) throw notFound('الصورة غير موجودة أو حُذفت');
  // 30 days at most, whether or not the sweep has run yet.
  if (expired(row)) throw new AppError(410, 'IMAGE_EXPIRED', 'انتهت مدة الاحتفاظ بالصورة وحُذفت');
  const file = await getImage(row.pathname);
  if (!file) throw notFound('الصورة غير موجودة أو حُذفت');
  res.set({
    'Content-Type': file.contentType || row.contentType,
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  const body = Readable.fromWeb(file.stream);
  // A broken download must end this one request, never crash the function.
  body.on('error', (err) => {
    logger.warn('Ticket picture stream failed', { error: err.message });
    res.destroy();
  });
  body.pipe(res);
}

// ---------------------------------------------------------------- delete

/**
 * Delete the pictures matching `filter`: the files first, then their rows.
 * When Blob refuses, the rows stay and the daily sweep tries again.
 * Returns how many pictures are gone.
 */
async function removeWhere(filter) {
  const rows = await TicketImage.find(filter).select('_id pathname ticket').limit(500).lean();
  if (!rows.length) return { removed: 0, ticketIds: [] };
  if (!(await deleteImages(rows.map((r) => r.pathname)))) return { removed: 0, ticketIds: [], failed: rows.length };
  await TicketImage.deleteMany({ _id: { $in: rows.map((r) => r._id) } });
  return { removed: rows.length, ticketIds: [...new Set(rows.map((r) => String(r.ticket)))] };
}

/** On closing a ticket: its pictures go (a failure is retried by the sweep). */
export async function deleteTicketImages(ticket, actor, { reason = 'close' } = {}) {
  const { removed } = await removeWhere({ ticket: ticket._id });
  if (removed) {
    await Ticket.updateOne({ _id: ticket._id }, { $set: { imagesDeletedAt: new Date() } });
    await recordActivitySafely({
      actor,
      action: 'ticket.images_deleted',
      sentence: `حذف ${removed} صور من التذكرة رقم ${ticket.number}${reason === 'close' ? ' عند إغلاقها' : ''}`,
      targets: [{ type: 'ticket', id: ticket._id, label: `تذكرة ${ticket.number}` }],
    });
  }
  return removed;
}

/** Administrator button inside a ticket: delete its pictures now, even while it is open. */
export async function deleteImagesByHand(actor, ticketId) {
  const ticket = await loadTicketFor(actor, ticketId);
  if (!actionsFor(actor, ticket).deleteImages) throw forbidden('حذف الصور للأدمن فقط');
  if (!blobConfigured()) throw serviceUnavailable(IMAGES_UNAVAILABLE, 'IMAGES_UNAVAILABLE');
  const count = await TicketImage.countDocuments({ ticket: ticket._id });
  if (!count) return { removed: 0 };
  const removed = await deleteTicketImages(ticket, actor, { reason: 'hand' });
  if (!removed) throw conflict('تعذر حذف الصور الآن، حاول لاحقًا');
  return { removed };
}

// ---------------------------------------------------------------- storage page (administrator)

async function usedBytes() {
  // Feature 2-2: defect photos (and, since phase 5, product pictures) share the same free store.
  const sum = (Model) => Model.aggregate([{ $group: { _id: null, bytes: { $sum: '$bytes' } } }]).then((r) => r[0]?.bytes || 0);
  const sums = await Promise.all([sum(TicketImage), sum(OrderPhoto), sum(ProductImage)]);
  return sums.reduce((a, b) => a + b, 0);
}

export async function storageSummary(now = new Date()) {
  const cut = (days) => new Date(now - days * 24 * 60 * 60 * 1000);
  const closedIds = (await Ticket.find({ status: 'closed' }).select('_id').lean()).map((t) => t._id);
  const group = (match) => TicketImage.aggregate([{ $match: match }, { $group: { _id: null, n: { $sum: 1 }, bytes: { $sum: '$bytes' } } }]);
  const [all, closed, o7, o14, o30] = await Promise.all([
    group({}),
    group({ ticket: { $in: closedIds } }),
    group({ createdAt: { $lt: cut(7) } }),
    group({ createdAt: { $lt: cut(14) } }),
    group({ createdAt: { $lt: cut(30) } }),
  ]);
  const pick = (r) => ({ count: r[0]?.n || 0, bytes: r[0]?.bytes || 0 });
  return { enabled: blobConfigured(), limitBytes: BLOB_FREE_BYTES, ...pick(all), closed: pick(closed), olderThan: { 7: pick(o7), 14: pick(o14), 30: pick(o30) } };
}

/** «حذف صور التذاكر المغلقة». */
export async function deleteClosedImages(actor) {
  const closedIds = (await Ticket.find({ status: 'closed' }).select('_id').lean()).map((t) => t._id);
  const { removed } = await removeWhere({ ticket: { $in: closedIds } });
  await logBulk(actor, removed, 'حذف صور التذاكر المغلقة');
  return { removed };
}

/** «حذف الأقدم من 7/14/30 يومًا». */
export async function deleteOlderImages(actor, days) {
  if (![7, 14, 30].includes(days)) throw badRequest('المدة غير صالحة');
  const { removed } = await removeWhere({ createdAt: { $lt: new Date(Date.now() - days * 24 * 60 * 60 * 1000) } });
  await logBulk(actor, removed, `حذف الصور الأقدم من ${days} يومًا`);
  return { removed };
}

async function logBulk(actor, removed, what) {
  if (!removed) return;
  await recordActivitySafely({ actor, action: 'ticket.images_deleted', sentence: `${what}: حُذفت ${removed} صور` });
}

// ---------------------------------------------------------------- daily sweep (cron)

/**
 * Run from the daily cron: pictures of closed tickets (a failed delete is retried here),
 * pictures older than 30 days, and pictures never attached to a message.
 */
export async function sweepImages(now = new Date()) {
  const closedIds = (await Ticket.find({ status: 'closed' }).select('_id').lean()).map((t) => t._id);
  const parts = [
    ['closed', { ticket: { $in: closedIds } }],
    ['old', { createdAt: { $lt: new Date(now - IMAGE_MAX_AGE_MS) } }],
    ['orphans', { message: null, createdAt: { $lt: new Date(now - ORPHAN_IMAGE_MS) } }],
  ];
  const out = { removed: 0, failed: 0 };
  for (const [, filter] of parts) {
    const r = await removeWhere(filter);
    out.removed += r.removed;
    out.failed += r.failed || 0;
  }
  if (out.removed) await recordActivitySafely({ actor: null, action: 'ticket.images_deleted', sentence: `الحذف التلقائي: حُذفت ${out.removed} صور (تذاكر مغلقة أو أقدم من 30 يومًا)` });
  if (out.failed) logger.warn('Some ticket images could not be deleted; the next sweep retries', { failed: out.failed });
  return out;
}
