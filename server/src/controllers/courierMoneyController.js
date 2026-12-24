import * as ledger from '../services/courierLedgerService.js';
import * as money from '../services/orderMoneyService.js';
import { BlacklistEntry, Order } from '../models/index.js';
import * as photos from '../services/orderPhotoService.js';
import { listExchangeRefunds } from '../services/exchangeService.js';
import { listWrongItems, markWrongItemChecked } from '../services/partialDeliveryService.js';

// Feature 2: courier fees and balances, refunds owed, the blacklist (administrator side).

export async function courierBalances(_req, res) {
  const [couriers, fees, orderRefunds, exchangeRefunds] = await Promise.all([
    ledger.allCourierPositions(),
    ledger.getCourierFees(),
    // Refunds owed to customers who paid online (order number and amount only).
    Order.find(money.REFUNDS_OPEN).sort({ 'refundDue.at': 1 }).limit(100).select('easyOrdersShortId easyOrdersId refundDue').lean(),
    listExchangeRefunds(),
  ]);
  const refunds = [...orderRefunds, ...exchangeRefunds].sort((a, b) => new Date(a.refundDue.at) - new Date(b.refundDue.at));
  res.json({ couriers, fees: { visitFee: fees.visitFee, freeShippingFee: fees.freeShippingFee }, refunds });
}

export async function updateCourierFees(req, res) {
  const fees = await ledger.updateCourierFees(req.valid.body);
  res.json({ fees: { visitFee: fees.visitFee, freeShippingFee: fees.freeShippingFee } });
}

export async function courierLedger(req, res) {
  const [position, visits] = await Promise.all([ledger.courierPosition(req.valid.params.id), ledger.listVisits(req.valid.params.id)]);
  res.json({ position, visits });
}

export async function recordPayout(req, res) {
  res.status(201).json(await ledger.recordPayout(req.user, req.valid.params.id, req.valid.body));
}

export async function voidVisit(req, res) {
  res.json({ visit: await ledger.voidVisit(req.user, req.valid.params.id, req.valid.body.reason) });
}

export async function applyNoShowFee(req, res) {
  res.json(await money.applyNoShowFee(req.user, req.valid.params.id));
}

export async function refundDone(req, res) {
  res.json(await money.resolveRefund(req.user, req.valid.params.id, req.valid.body));
}

export async function listBlacklist(_req, res) {
  // The phone itself never leaves the server here: the order number is enough to find the customer.
  const items = await BlacklistEntry.find({ active: true })
    .sort({ addedAt: -1 })
    .limit(200)
    .select('reason order addedAt addedBy')
    .populate('order', 'easyOrdersShortId easyOrdersId')
    .populate('addedBy', 'name')
    .lean();
  res.json({ items });
}

export async function removeFromBlacklist(req, res) {
  res.json(await money.removeFromBlacklist(req.user, req.valid.params.id, req.valid.body));
}

// Feature 2-2: defect photos (through the server only).
export async function showOrderPhoto(req, res) {
  await photos.streamOrderPhoto(req.valid.params.id, res);
}

export async function deleteOrderPhoto(req, res) {
  res.json(await photos.deleteOrderPhoto(req.user, req.valid.params.id));
}

export async function deleteOlderOrderPhotos(req, res) {
  res.json(await photos.deleteOlderOrderPhotos(req.user, req.valid.body.days));
}

// Feature 2-2: «منتج غلط» returned in a partial delivery.
export async function wrongItems(_req, res) {
  res.json({ items: await listWrongItems() });
}

export async function wrongItemChecked(req, res) {
  res.json(await markWrongItemChecked(req.user, req.valid.params.id));
}
