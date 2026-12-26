import { Readable } from 'node:stream';
import { OrderPhoto, ProductImage, TicketImage } from '../models/index.js';
import { notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { getImage } from './blobService.js';

/** Shared by the ticket pictures, the order photos and the product pictures. */

/** They all live in the one free store. */
export async function usedBlobBytes() {
  const sum = (Model) => Model.aggregate([{ $group: { _id: null, bytes: { $sum: '$bytes' } } }]).then((r) => r[0]?.bytes || 0);
  const sums = await Promise.all([sum(TicketImage), sum(OrderPhoto), sum(ProductImage)]);
  return sums.reduce((a, b) => a + b, 0);
}

/** Send one stored picture. The caller has already checked who may see it and that it is not too old. */
export async function sendImage(row, res) {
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
    logger.warn('Picture stream failed', { error: err.message });
    res.destroy();
  });
  body.pipe(res);
}
