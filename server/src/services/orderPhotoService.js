import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import mongoose from 'mongoose';
import { BLOB_FREE_BYTES, MAX_IMAGE_BYTES } from '../constants/tickets.js';
import { OrderPhoto, TicketImage } from '../models/index.js';
import { AppError, badRequest, notFound, serviceUnavailable, unprocessable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { recordActivitySafely } from './activityService.js';
import { IMAGES_UNAVAILABLE, blobConfigured, deleteImages, getImage, putImage } from './blobService.js';
import { sniffImage } from './ticketImageService.js';

/**
 * Feature 2-2: defect photos for partial deliveries. Same rules as ticket
 * pictures (private Blob store, type read from the bytes, <= 400KB, shown
 * only through the server), kept 90 days (owner, 2026-12-16). Photos never
 * attached to a report are removed after a day.
 */
export const PHOTO_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const ORPHAN_MS = 24 * 60 * 60 * 1000;
const MAX_PENDING_PER_ORDER = 3; // uploaded by this courier, not yet in a report
const MAX_PENDING_PER_COURIER = 10; // across all his orders (unused ones go after a day)
const MAX_PHOTOS_PER_ORDER = 10;
const SAFETY_BYTES = BLOB_FREE_BYTES * 0.97;

const expired = (row, now = new Date()) => now - new Date(row.createdAt) > PHOTO_MAX_AGE_MS;

/** Ticket pictures and defect photos share the one free store. */
export async function usedBlobBytes() {
  const sum = (Model) => Model.aggregate([{ $group: { _id: null, bytes: { $sum: '$bytes' } } }]).then((r) => r[0]?.bytes || 0);
  const [a, b] = await Promise.all([sum(TicketImage), sum(OrderPhoto)]);
  return a + b;
}

/** The courier (already checked to own the order) uploads one photo before sending the report. */
export async function uploadOrderPhoto(courier, order, buffer) {
  if (!blobConfigured()) throw serviceUnavailable(IMAGES_UNAVAILABLE, 'IMAGES_UNAVAILABLE');
  if (order.deliveryStatus !== 'out_for_delivery') throw unprocessable('الصورة تُرفع أثناء التوصيل فقط');
  if (!buffer?.length) throw badRequest('لم تصل صورة');
  if (buffer.length > MAX_IMAGE_BYTES) throw badRequest('الصورة كبيرة جدًا');
  const kind = sniffImage(buffer);
  if (!kind) throw badRequest('الملف ليس صورة مدعومة (WebP أو JPEG أو PNG)');
  const [pending, pendingAll, total, used] = await Promise.all([
    OrderPhoto.countDocuments({ order: order._id, uploader: courier._id, review: null }),
    OrderPhoto.countDocuments({ uploader: courier._id, review: null }),
    OrderPhoto.countDocuments({ order: order._id }),
    usedBlobBytes(),
  ]);
  if (pending >= MAX_PENDING_PER_ORDER || pendingAll >= MAX_PENDING_PER_COURIER) throw unprocessable('أرسل التقرير بالصورة اللي رفعتها قبل ما ترفع غيرها');
  if (total >= MAX_PHOTOS_PER_ORDER) throw unprocessable('وصل الطلب للحد الأقصى من الصور');
  if (used + buffer.length > SAFETY_BYTES) throw serviceUnavailable(IMAGES_UNAVAILABLE, 'IMAGES_UNAVAILABLE');
  const pathname = `orders/${order._id}/${crypto.randomUUID()}.${kind.ext}`;
  await putImage(pathname, buffer, kind.type);
  const row = await OrderPhoto.create({ order: order._id, uploader: courier._id, pathname, bytes: buffer.length, contentType: kind.type });
  return { id: String(row._id), bytes: row.bytes };
}

/** A report may carry one photo: this courier's, on this order, not used by another report. */
export async function claimPhoto(courier, orderId, photoId) {
  if (!photoId) return null;
  if (!mongoose.isValidObjectId(photoId)) throw badRequest('الصورة غير صالحة');
  const row = await OrderPhoto.findOne({ _id: photoId, order: orderId, uploader: courier._id, review: null }).select('_id').lean();
  if (!row) throw badRequest('الصورة غير صالحة أو مستخدمة من قبل', 'PHOTO_INVALID');
  return row._id;
}

export async function attachPhoto(photoId, reviewId) {
  if (photoId) await OrderPhoto.updateOne({ _id: photoId, review: null }, { $set: { review: reviewId } });
}

/** Staff with the reviews (or orders) section, through the server only. */
export async function streamOrderPhoto(photoId, res) {
  if (!mongoose.isValidObjectId(photoId)) throw notFound('الصورة غير موجودة');
  const row = await OrderPhoto.findById(photoId).lean();
  if (!row || !row.review) throw notFound('الصورة غير موجودة أو حُذفت');
  if (expired(row)) throw new AppError(410, 'IMAGE_EXPIRED', 'انتهت مدة الاحتفاظ بالصورة (90 يوم) وحُذفت');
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
  body.on('error', (err) => {
    logger.warn('Order photo stream failed', { error: err.message });
    res.destroy();
  });
  body.pipe(res);
}

async function removeWhere(filter) {
  const rows = await OrderPhoto.find(filter).select('_id pathname').limit(500).lean();
  if (!rows.length) return { removed: 0 };
  if (!(await deleteImages(rows.map((r) => r.pathname)))) return { removed: 0, failed: rows.length };
  await OrderPhoto.deleteMany({ _id: { $in: rows.map((r) => r._id) } });
  return { removed: rows.length };
}

/** Administrator: delete one photo now. */
export async function deleteOrderPhoto(_actor, photoId) {
  if (!mongoose.isValidObjectId(photoId)) throw notFound('الصورة غير موجودة');
  if (!blobConfigured()) throw serviceUnavailable(IMAGES_UNAVAILABLE, 'IMAGES_UNAVAILABLE');
  const row = await OrderPhoto.findById(photoId).select('_id').lean();
  if (!row) throw notFound('الصورة غير موجودة أو حُذفت');
  const { removed } = await removeWhere({ _id: row._id });
  if (!removed) throw new AppError(409, 'CONFLICT', 'تعذر حذف الصورة الآن، حاول لاحقًا');
  return { removed };
}

/** Administrator (storage page): delete defect photos older than N days. */
export async function deleteOlderOrderPhotos(_actor, days) {
  if (![30, 60, 90].includes(days)) throw badRequest('المدة غير صالحة');
  const { removed } = await removeWhere({ createdAt: { $lt: new Date(Date.now() - days * 24 * 60 * 60 * 1000) } });
  return { removed };
}

export async function orderPhotoSummary(now = new Date()) {
  const group = (match) => OrderPhoto.aggregate([{ $match: match }, { $group: { _id: null, n: { $sum: 1 }, bytes: { $sum: '$bytes' } } }]);
  const before = (days) => ({ createdAt: { $lt: new Date(now - days * 24 * 60 * 60 * 1000) } });
  const [all, o30, o60] = await Promise.all([group({}), group(before(30)), group(before(60))]);
  const pick = (r) => ({ count: r[0]?.n || 0, bytes: r[0]?.bytes || 0 });
  return { ...pick(all), keepDays: 90, olderThan: { 30: pick(o30), 60: pick(o60) } };
}

/** Daily cron: photos older than 90 days, and photos never put in a report. */
export async function sweepOrderPhotos(now = new Date()) {
  const out = { removed: 0, failed: 0 };
  for (const filter of [
    { createdAt: { $lt: new Date(now - PHOTO_MAX_AGE_MS) } },
    { review: null, createdAt: { $lt: new Date(now - ORPHAN_MS) } },
  ]) {
    const r = await removeWhere(filter);
    out.removed += r.removed;
    out.failed += r.failed || 0;
  }
  if (out.removed) await recordActivitySafely({ actor: null, action: 'order.photos_deleted', sentence: `الحذف التلقائي: حُذفت ${out.removed} صور عيوب (أقدم من 90 يوم أو غير مرفقة)` });
  if (out.failed) logger.warn('Some order photos could not be deleted; the next sweep retries', { failed: out.failed });
  return out;
}
