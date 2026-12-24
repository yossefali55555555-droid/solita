import { getConfig } from '../config/env.js';
import { serviceUnavailable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

/**
 * Ticket image storage on Vercel Blob (private store, free Hobby tier:
 * 1GB; over the limit Vercel blocks, it never bills). The token
 * (BLOB_READ_WRITE_TOKEN) is added by the owner in Vercel; this code only
 * reads it from the environment. Nothing here talks to the database.
 *
 * Every call goes through an adapter so tests (and a local run without a
 * token) never reach the network.
 */

export const IMAGES_UNAVAILABLE = 'الصور غير متاحة حاليًا';

let override = null;
/** Tests install an in-memory adapter: { put, get, del }. Pass null to restore the real one. */
export function setBlobAdapter(adapter) {
  override = adapter;
}

/** `npm run dev:mock`: pictures stay in this process's memory, nothing is uploaded anywhere. */
const memory = new Map();
const memoryAdapter = {
  put: async (pathname, body, contentType) => void memory.set(pathname, { body, contentType }),
  get: async (pathname) => {
    const file = memory.get(pathname);
    return file ? { stream: new Blob([file.body]).stream(), contentType: file.contentType, size: file.body.length } : null;
  },
  del: async (pathnames) => pathnames.forEach((p) => memory.delete(p)),
};

export const blobConfigured = () => Boolean(override) || getConfig().mockMode || getConfig().blob.configured;

let sdk = null;
async function vercelBlob() {
  sdk ||= await import('@vercel/blob');
  return sdk;
}

const realAdapter = {
  async put(pathname, body, contentType) {
    const { put } = await vercelBlob();
    await put(pathname, body, { access: 'private', contentType, addRandomSuffix: false, allowOverwrite: false, cacheControlMaxAge: 60 });
  },
  async get(pathname) {
    const { get } = await vercelBlob();
    const result = await get(pathname, { access: 'private' });
    if (!result || result.statusCode !== 200) return null;
    return { stream: result.stream, contentType: result.blob.contentType, size: result.blob.size };
  },
  async del(pathnames) {
    const { del } = await vercelBlob();
    await del(pathnames);
  },
};

const adapter = () => override || (getConfig().mockMode ? memoryAdapter : realAdapter);

function unavailable(err, what) {
  logger.warn(`Blob ${what} failed`, { error: err?.message, name: err?.name });
  return serviceUnavailable(IMAGES_UNAVAILABLE, 'IMAGES_UNAVAILABLE');
}

/** Store one image. A missing token, a full store or any Blob error becomes «الصور غير متاحة حاليًا». */
export async function putImage(pathname, buffer, contentType) {
  if (!blobConfigured()) throw serviceUnavailable(IMAGES_UNAVAILABLE, 'IMAGES_UNAVAILABLE');
  try {
    await adapter().put(pathname, buffer, contentType);
  } catch (err) {
    throw unavailable(err, 'put');
  }
}

/** A readable stream and its type, or null when the file is gone. */
export async function getImage(pathname) {
  if (!blobConfigured()) throw serviceUnavailable(IMAGES_UNAVAILABLE, 'IMAGES_UNAVAILABLE');
  try {
    return await adapter().get(pathname);
  } catch (err) {
    throw unavailable(err, 'get');
  }
}

/** Delete files (free on Blob). Returns true when they are gone; false means "retry later". */
export async function deleteImages(pathnames) {
  if (!pathnames.length) return true;
  if (!blobConfigured()) return false;
  try {
    await adapter().del(pathnames);
    return true;
  } catch (err) {
    logger.warn('Blob delete failed', { error: err?.message, count: pathnames.length });
    return false;
  }
}
