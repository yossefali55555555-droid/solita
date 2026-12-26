import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import mongoose from 'mongoose';
import { getConfig } from '../config/env.js';
import { MAX_PENDING_IMAGES } from '../constants/products.js';
import { BLOB_FREE_BYTES } from '../constants/tickets.js';
import { ProductImage } from '../models/index.js';
import { badRequest, notFound, serviceUnavailable, unprocessable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { IMAGES_UNAVAILABLE, blobConfigured, deleteImages, getImage, putImage } from './blobService.js';
import { checkImage } from './orderPhotoService.js';
import { usedBlobBytes } from './blobFiles.js';

/**
 * Pictures of new products. EasyOrders has no upload in its API: a product only
 * holds the address of each picture, and the store shows that address as it is
 * (seen 2026-12-26). So the file is kept in our free store and shown to anyone.
 */

const ORPHAN_MS = 24 * 60 * 60 * 1000;
/** The address ends like a picture file (.webp), as the store's own pictures do. */
export const imageUrl = (row) => `${getConfig().clientOrigins[0]}/api/public/product-images/${row._id}${row.pathname.slice(row.pathname.lastIndexOf('.'))}`;

export async function uploadProductImage(user, buffer) {
  if (!blobConfigured()) throw serviceUnavailable(IMAGES_UNAVAILABLE, 'IMAGES_UNAVAILABLE');
  const kind = checkImage(buffer);
  const [pending, used] = await Promise.all([ProductImage.countDocuments({ uploader: user._id, edit: null }), usedBlobBytes()]);
  if (pending >= MAX_PENDING_IMAGES) throw unprocessable('رفعت صور كتير من غير ما تحفظ منتج. احفظ المنتج، أو استنى لبكرة', 'PHOTO_LIMIT');
  if (used + buffer.length > BLOB_FREE_BYTES * 0.97) throw serviceUnavailable(IMAGES_UNAVAILABLE, 'IMAGES_UNAVAILABLE');
  const pathname = `products/${crypto.randomUUID()}.${kind.ext}`;
  await putImage(pathname, buffer, kind.type);
  const row = await ProductImage.create({ pathname, bytes: buffer.length, contentType: kind.type, uploader: user._id });
  return { id: String(row._id), url: imageUrl(row) };
}

/** The pictures of one new product, in the order he chose. Taken before they are sent, so the sweep leaves them. */
export async function takeImages(user, ids, editId) {
  const res = await ProductImage.updateMany({ _id: { $in: ids }, uploader: user._id, edit: null }, { $set: { edit: editId } });
  if (res.modifiedCount !== ids.length) {
    await giveImagesBack(editId);
    throw badRequest('الصور غير صالحة أو مستخدمة من قبل، ارفعها تاني', 'PHOTO_INVALID');
  }
  const rows = new Map((await ProductImage.find({ edit: editId }).select('pathname').lean()).map((r) => [String(r._id), r]));
  return ids.map((id) => imageUrl(rows.get(String(id))));
}
export const giveImagesBack = (editId) => ProductImage.updateMany({ edit: editId }, { $set: { edit: null } });

/** Public: anyone who opens the store sees it. An address never changes its picture, so it may be kept for good. */
export async function streamProductImage(name, res) {
  const id = String(name).split('.')[0];
  const row = mongoose.isValidObjectId(id) ? await ProductImage.findById(id).lean() : null;
  const file = row && (await getImage(row.pathname));
  if (!file) throw notFound('الصورة غير موجودة');
  res.set({
    'Content-Type': row.contentType,
    'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  });
  const body = Readable.fromWeb(file.stream);
  body.on('error', (err) => {
    logger.warn('Product picture stream failed', { error: err.message });
    res.destroy();
  });
  body.pipe(res);
}

/** Daily cron: only pictures that were uploaded and never sent with a product. */
export async function sweepProductImages(now = new Date()) {
  const rows = await ProductImage.find({ edit: null, createdAt: { $lt: new Date(now - ORPHAN_MS) } }).select('pathname').limit(500).lean();
  if (!rows.length) return { removed: 0 };
  if (!(await deleteImages(rows.map((r) => r.pathname)))) return { removed: 0, failed: rows.length };
  await ProductImage.deleteMany({ _id: { $in: rows.map((r) => r._id) } });
  return { removed: rows.length };
}
