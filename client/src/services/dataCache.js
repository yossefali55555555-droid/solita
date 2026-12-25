/**
 * Last answers of the main lists, kept in memory only (gone on reload), so a page
 * that is opened again shows them at once while a fresh copy loads.
 *
 * Any change the user makes empties it (see api.js), and so do signing in, signing
 * out and an expired session. An answer that was already on its way when the cache
 * was emptied is not stored: `putCached` needs the version read before the request.
 */
const MAX_ENTRIES = 50;
const entries = new Map();
let version = 0;

export const cacheVersion = () => version;
export const getCached = (key) => (key ? entries.get(key) : undefined);

export function putCached(key, data, sinceVersion) {
  if (!key || sinceVersion !== version) return;
  entries.delete(key);
  entries.set(key, data);
  if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
}

export function clearCached() {
  version += 1;
  entries.clear();
}
