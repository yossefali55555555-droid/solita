import * as customer from '../services/customerExchangeService.js';
import * as requests from '../services/exchangeRequestService.js';
import { streamOrderPhoto } from '../services/orderPhotoService.js';
import { unauthorized } from '../utils/errors.js';
import { paginated, paginationParams } from '../utils/pagination.js';

// Feature 2-4: exchange and return requests from the storefront.

// ---------------------------------------------------------------- public

const answer = (res, status, body) => {
  res.set('Cache-Control', 'no-store');
  res.status(status).json({ ok: true, ...body });
};

export async function publicProducts(_req, res) {
  const products = await customer.publicProducts();
  res.set('Cache-Control', 'public, max-age=60, s-maxage=60');
  res.json({ ok: true, products });
}

export async function publicLookup(req, res) {
  answer(res, 200, await customer.lookupOrder(req.valid.body));
}

export async function publicPlan(req, res) {
  answer(res, 200, { plan: await customer.previewRequest(req.valid.body) });
}

/** Before the body is read: no valid pass, no upload. */
export function requirePass(req, _res, next) {
  if (customer.readPass(req.get('x-exchange-pass'))) return next();
  next(unauthorized('انتهت مدة الصفحة. يُرجى إدخال رقم الطلب مرة أخرى.', 'PASS_EXPIRED'));
}

export async function publicPhoto(req, res) {
  answer(res, 201, { photo: await customer.addRequestPhoto(req.get('x-exchange-pass'), Buffer.isBuffer(req.body) ? req.body : null) });
}

export async function publicSend(req, res) {
  answer(res, 201, { request: await customer.sendRequest(req.valid.body) });
}

// ---------------------------------------------------------------- staff

export async function list(req, res) {
  const page = paginationParams(req.valid.query);
  const { items, total } = await requests.listRequests(req.valid.query, page, req.viewer);
  res.json(paginated(items, total, page));
}

export async function get(req, res) {
  res.json({ request: await requests.getRequest(req.valid.params.id, req.viewer) });
}

export async function photo(req, res) {
  await streamOrderPhoto(req.valid.params.photoId, res, { request: req.valid.params.id });
}

export async function preview(req, res) {
  res.json({ plan: await requests.previewRequest(req.valid.params.id, req.valid.query) });
}

export async function approve(req, res) {
  const { exchange } = await requests.approveRequest(req.user, req.valid.params.id, req.valid.body);
  res.status(201).json({ exchange });
}

export async function reject(req, res) {
  await requests.rejectRequest(req.user, req.valid.params.id, req.valid.body);
  res.json({ ok: true });
}
