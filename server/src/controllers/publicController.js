import { ingestEvents } from '../services/storefrontService.js';
import { getPublicSiteConfig } from '../services/siteSettingsService.js';
import { getSizeGuide } from '../services/sizeGuideService.js';
import { customerCancelOrder, customerCancelRequest } from '../services/customerCancelService.js';

// POST /api/public/events
export async function postEvents(req, res) {
  const result = await ingestEvents(req.valid.body);
  res.status(202).json({ ok: true, ...result });
}

// GET /api/public/size-guide
export async function getPublicSizeGuide(_req, res) {
  const { guide, revision } = await getSizeGuide();
  res.set('Cache-Control', 'public, max-age=60, s-maxage=60');
  res.json({ revision, guide });
}

// GET /api/public/site-config
export async function getSiteConfig(_req, res) {
  const config = await getPublicSiteConfig();
  res.set('Cache-Control', 'public, max-age=60, s-maxage=60');
  res.json(config);
}

// POST /api/public/order-cancel (tracking page): direct cancel or cancel request, same answers as the old Apps Script.
export async function postOrderCancel(req, res) {
  res.set('Cache-Control', 'no-store');
  const body = req.valid.body;
  res.json(body.act === 'cancelOrder' ? await customerCancelOrder(body.id) : await customerCancelRequest(body.id));
}
