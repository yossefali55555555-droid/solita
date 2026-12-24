import { paginated, paginationParams } from '../utils/pagination.js';
import * as delivery from '../services/deliveryService.js';
import * as cash from '../services/cashService.js';
import * as labels from '../services/labelService.js';
import * as exchanges from '../services/exchangeService.js';
import { courierPosition } from '../services/courierLedgerService.js';
import { planPartial } from '../services/partialDeliveryService.js';
import { uploadOrderPhoto } from '../services/orderPhotoService.js';
import * as scores from '../services/customerScoreService.js';

// All handlers use req.user (from the session) as the courier identity.

export async function listOrders(req, res) {
  const page = paginationParams({ limit: 50, ...req.valid.query });
  const { items, total, counts } = await delivery.listCourierOrders(req.user, { scope: req.valid.query.scope, ...page });
  res.json({ ...paginated(items, total, page), counts });
}

export async function getOrder(req, res) {
  res.json(await delivery.getCourierOrder(req.user, req.valid.params.id));
}

export async function updateStatus(req, res) {
  const { status, reason, note, parcelCode } = req.valid.body;
  if (status === 'out_for_delivery') {
    return res.json(await delivery.startDelivery(req.user, req.valid.params.id));
  }
  res.json(await delivery.reportFailedAttempt(req.user, req.valid.params.id, { reason, note, parcelCode }));
}

export async function deliveryReport(req, res) {
  res.status(201).json(await delivery.submitDeliveryReport(req.user, req.valid.params.id, req.valid.body));
}

// Feature 2-2: the new amount before sending a partial delivery, and the defect photo upload.
export async function partialPreview(req, res) {
  const order = await delivery.findOwnedOrder(req.user, req.valid.params.id);
  const plan = await planPartial(order, req.valid.query.parcels);
  res.json({ value: plan.value, expectedBefore: plan.expectedBefore, expectedAfter: plan.expectedAfter, prepaid: plan.prepaid });
}

export async function uploadPhoto(req, res) {
  const order = await delivery.findOwnedOrder(req.user, req.valid.params.id);
  res.status(201).json(await uploadOrderPhoto(req.user, order, Buffer.isBuffer(req.body) ? req.body : null));
}

// Feature 3: the rating he still owes, and one piece of advice. Never a rating, a reason or a number.
export async function ratingState(req, res) {
  const [pending, tip] = await Promise.all([scores.pendingScore(req.user), scores.courierTip(req.user._id)]);
  res.json({ pending, tip });
}

export async function rateCustomer(req, res) {
  await scores.submitScore(req.user, req.valid.params.id, req.valid.body);
  res.status(201).json({ ok: true });
}

export async function cashSummary(req, res) {
  const [summary, eligible, eligibleExchanges, remittances, position] = await Promise.all([
    cash.courierCashSummary(req.user._id),
    cash.listEligibleOrders(req.user._id),
    cash.listEligibleExchanges(req.user._id),
    cash.listRemittances({ courier: req.user._id }, { skip: 0, limit: 50 }),
    courierPosition(req.user._id), // feature 2: «رصيدي» (fees, collected, weekly history)
  ]);
  res.json({ summary, eligibleOrders: eligible, eligibleExchanges, remittances: remittances.items, position });
}

export async function declareRemittance(req, res) {
  res.status(201).json({ remittance: await cash.courierDeclareRemittance(req.user, req.valid.body) });
}

export async function getRemittance(req, res) {
  res.json({ remittance: await cash.getRemittance(req.valid.params.id, { courierId: req.user._id }) });
}

export async function scanParcel(req, res) {
  const { code } = req.valid.body;
  const exchange = exchanges.parseExchangeCode(code); // feature 2-3: E / R labels
  res.json(exchange ? await exchanges.courierScanExchange(req.user, exchange) : await labels.courierScan(req.user, code));
}

// Feature 2-3: exchanges and returns.
export async function listExchanges(req, res) {
  res.json(await exchanges.listCourierExchanges(req.user, req.valid.query));
}

export async function getExchange(req, res) {
  res.json({ exchange: await exchanges.getCourierExchange(req.user, req.valid.params.id) });
}

export async function startExchange(req, res) {
  res.json({ exchange: await exchanges.startExchange(req.user, req.valid.params.id) });
}

export async function reportExchange(req, res) {
  res.status(201).json(await exchanges.reportExchange(req.user, req.valid.params.id, req.valid.body));
}
