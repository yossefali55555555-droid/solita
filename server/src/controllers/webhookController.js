import { sendDailyDigest } from '../services/alertService.js';
import { sweepImages } from '../services/ticketImageService.js';
import { sweepOrderPhotos } from '../services/orderPhotoService.js';
import { sweepProductImages } from '../services/productImageService.js';
import { purgeOldClosedTickets } from '../services/ticketRetention.js';
import { purgeOldComplaints } from '../services/complaintUpkeepService.js';
import { runNoticeUpkeep } from '../services/noticeUpkeepService.js';
import { getConfig } from '../config/env.js';
import { receiveWebhook } from '../services/webhookService.js';
import { processBackgroundWork } from '../jobs/processBackgroundWork.js';
import { safeEqual } from '../utils/sanitize.js';
import { logger } from '../utils/logger.js';

/**
 * Webhook authentication uses the documented `secret` header that EasyOrders
 * sends with every webhook request. No signature scheme is invented.
 */
function authenticate(req, kind) {
  const { webhookSecret, statusWebhookSecret } = getConfig().easyOrders;
  const expected = kind === 'status' ? [statusWebhookSecret, webhookSecret] : [webhookSecret, statusWebhookSecret];
  const configured = expected.filter(Boolean);
  if (!configured.length) return { ok: false, status: 503, code: 'WEBHOOK_NOT_CONFIGURED' };
  const provided = req.get('secret');
  if (!provided || !configured.some((s) => safeEqual(provided, s))) {
    return { ok: false, status: 401, code: 'INVALID_WEBHOOK_SECRET' };
  }
  return { ok: true };
}

function handler(kind) {
  return async (req, res) => {
    const auth = authenticate(req, kind);
    if (!auth.ok) {
      logger.warn('Rejected webhook', { route: req.path, status: auth.status, code: auth.code, secretHeaderPresent: Boolean(req.get('secret')) });
      return res.status(auth.status).json({ error: { code: auth.code, message: 'Unauthorized webhook' } });
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'Expected a JSON object' } });
    }
    // Both endpoints accept both documented payload shapes, so a single
    // EasyOrders webhook URL also works; the payload decides the handler.
    const result = await receiveWebhook(req.body);
    // Visible in Vercel → Logs. Only top-level key names are logged, never values.
    logger.info('Webhook received', {
      route: req.path,
      orderId: req.body.order_id ?? req.body.id,
      httpStatus: result.httpStatus,
      outcome: result.body.outcome || (result.body.ignored ? 'ignored_unrecognized_payload' : result.body.duplicate ? 'duplicate' : undefined),
      payloadKeys: result.body.ignored ? Object.keys(req.body).slice(0, 30) : undefined,
    });
    res.status(result.httpStatus).json(result.body);
  };
}

export const ordersWebhook = handler('orders');
export const statusWebhook = handler('status');

/** Vercel Cron entry point (Authorization: Bearer <CRON_SECRET>). */
function cronAuthorized(req, res) {
  const secret = getConfig().cronSecret;
  if (!secret) {
    res.status(503).json({ error: { code: 'CRON_NOT_CONFIGURED', message: 'CRON_SECRET is not set' } });
    return false;
  }
  const header = req.get('authorization') || '';
  if (!safeEqual(header, `Bearer ${secret}`)) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } });
    return false;
  }
  return true;
}

export async function cronProcess(req, res) {
  if (!cronAuthorized(req, res)) return;
  res.json(await processBackgroundWork({ timeBudgetMs: 22_000 }));
}

/** Daily alert digest for the administrator (SPEC (ح)); sends nothing when nothing is new. */
export async function cronDigest(req, res) {
  if (!cronAuthorized(req, res)) return;
  const digest = await sendDailyDigest();
  // Vercel's own daily call: it still notices a stopped sync when the outside cron is dead.
  await runNoticeUpkeep().catch((err) => logger.error('Notice upkeep failed', { error: err.message }));
  // The same daily run also sweeps ticket pictures (closed tickets, older than 30 days, never attached); a failure never hides the digest.
  const images = await sweepImages().catch((err) => ({ error: err.message }));
  // Feature 2-2: defect photos older than 90 days, or never put in a report.
  const orderPhotos = await sweepOrderPhotos().catch((err) => ({ error: err.message }));
  await sweepProductImages().catch((err) => logger.warn('The product picture sweep failed', { error: err.message }));
  // Then closed tickets older than six months go (after their pictures, so no file is left without a record).
  const purged = await purgeOldClosedTickets().catch((err) => ({ error: err.message }));
  const complaints = await purgeOldComplaints().catch((err) => ({ error: err.message }));
  res.json({ ...digest, images, orderPhotos, purged, complaints });
}
