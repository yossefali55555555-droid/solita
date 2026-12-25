import { logger } from './logger.js';

/**
 * Work that must not hold up the reply (ringing phones). On Vercel the function
 * may freeze right after replying, so the platform is asked to wait for it:
 * this is what `waitUntil` of @vercel/functions does. Whoever uses this must
 * survive the work never finishing; here the cron rings what is still due.
 */
const running = new Set();

export function inBackground(task) {
  const work = Promise.resolve()
    .then(task)
    .catch((err) => logger.warn('Background work failed', { error: err.message }))
    .finally(() => running.delete(work));
  running.add(work);
  globalThis[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(work);
}

/** Tests: wait until everything started so far has finished. */
export async function settled() {
  while (running.size) await Promise.all(running);
}
