import { processDueOperations } from '../services/syncService.js';
import { processPendingWebhooks } from '../services/webhookService.js';
import { pollEasyOrders } from '../services/pollService.js';
import { expireStaleCarts } from '../services/storefrontService.js';
import { sendDueCustomerEmails } from '../services/customerEmailService.js';
import { closeDueWeeks } from '../services/courierLedgerService.js';
import { flagPaidCancellations } from '../services/orderMoneyService.js';
import { resumeEdits } from '../services/orderReplaceService.js';
import { runComplaintUpkeep } from '../services/complaintUpkeepService.js';
import { noticeSyncGap, runNoticeUpkeep } from '../services/noticeUpkeepService.js';
import { runStockUpkeep } from '../services/stockService.js';
import { logger } from '../utils/logger.js';

/** Run one stage; a failure is logged and reported, never stops the stages after it. */
async function stage(name, fn) {
  try {
    return await fn();
  } catch (err) {
    logger.error(`Background stage "${name}" failed`, { error: err.message });
    return { error: true };
  }
}

/**
 * Serverless-compatible background processing. Invoked by:
 *  - Vercel Cron  → GET /api/cron/process (protected by CRON_SECRET)
 *  - Admin button → POST /api/admin/sync/process-due
 *  - External cron (e.g. every 3 minutes) → GET /api/cron/process
 *  - CLI          → npm run sync:run
 * All state lives in MongoDB, so any invocation can pick up where another
 * left off; leases prevent double processing. The stages are independent:
 * a failing poll must not block queued status pushes or webhook retries.
 */
export async function processBackgroundWork({ timeBudgetMs = 20_000 } = {}) {
  const started = Date.now();
  await stage('syncGap', () => noticeSyncGap());
  // Pull new orders first: it is the fallback when webhooks do not arrive.
  const poll = await stage('poll', () => pollEasyOrders());
  const webhooks = await stage('webhooks', () => processPendingWebhooks({ timeBudgetMs: Math.floor(timeBudgetMs / 3) }));
  // Phase 4: edits a request left half way. After the poll, which finds an order whose answer never came.
  const edits = await stage('edits', () => resumeEdits());
  // Phase 5: returned and exchanged shoes, on the stock of the store.
  const stock = await stage('stock', () => runStockUpkeep());
  const remaining = Math.max(1000, timeBudgetMs - (Date.now() - started));
  const operations = await stage('operations', () => processDueOperations({ timeBudgetMs: remaining }));
  const storefront = await stage('storefront', () => expireStaleCarts());
  // Feature 2: close finished courier weeks (Thursday 23:59 Cairo) and flag paid orders that were cancelled.
  const courierWeeks = await stage('courierWeeks', () => closeDueWeeks());
  const refunds = await stage('refunds', () => flagPaidCancellations());
  // Feature 4: alerts for late complaints; solved ones close after a week.
  const complaints = await stage('complaints', () => runComplaintUpkeep());
  // Phase 3: what must be done, escalations and reminders, and whatever is due to ring.
  const notices = await stage('notices', () => runNoticeUpkeep());
  // Customer status emails last: they are queued by the stages above.
  const emailBudget = Math.max(1000, timeBudgetMs - (Date.now() - started));
  const customerEmails = await stage('customerEmails', () => sendDueCustomerEmails({ timeBudgetMs: emailBudget }));
  return { poll, webhooks, edits, stock, operations, storefront, courierWeeks, refunds, complaints, notices, customerEmails, durationMs: Date.now() - started };
}
