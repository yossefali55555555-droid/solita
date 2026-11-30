/**
 * Shrink a picture in the browser before it is sent (SPEC (و)): WebP, longest
 * side at most 1280px, about 150KB. The server accepts only what it can read
 * from the bytes, so this is for saving the free Blob space, not for safety.
 */
export const MAX_SIDE = 1280;
export const MAX_FILES = 3;
export const MAX_UPLOAD_BYTES = 400 * 1024;

/** Size after scaling down so the longest side is at most `max` (never scales up). */
export function fitWithin(width, height, max = MAX_SIDE) {
  const longest = Math.max(width, height);
  if (!longest || longest <= max) return { width: Math.round(width), height: Math.round(height) };
  const k = max / longest;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

function canvasBlob(canvas, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
}

/** A WebP Blob (<= 1280px, under the upload limit) for an image file, or throws a readable error. */
export async function compressToWebp(file) {
  if (!file?.type?.startsWith('image/')) throw new Error('اختر ملف صورة');
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('تعذر قراءة هذه الصورة');
  }
  const { width, height } = fitWithin(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  for (const quality of [0.8, 0.65, 0.5, 0.35]) {
    const blob = await canvasBlob(canvas, quality);
    if (blob && blob.type === 'image/webp' && blob.size <= MAX_UPLOAD_BYTES) return blob;
  }
  throw new Error('الصورة كبيرة جدًا حتى بعد التصغير');
}

/** The image files in a clipboard or drag-and-drop payload (anything else is ignored). */
export function imagesFrom(transfer) {
  return [...(transfer?.files || [])].filter((f) => f?.type?.startsWith('image/'));
}
