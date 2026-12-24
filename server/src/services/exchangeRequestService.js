import { Exchange, ExchangeRequest } from '../models/index.js';
import { conflict, notFound } from '../utils/errors.js';
import { recordEvent, userActor } from './auditService.js';
import { queueRequestEmail } from './customerEmailService.js';
import { loadOrderForExchange, planExchange } from './exchangePlanService.js';
import { createExchange } from './exchangeService.js';
import { FULL_VIEWER } from './visibilityService.js';

/**
 * Feature 2-4: the staff side of the customers' requests. Approving creates
 * the exchange (feature 2-3) with the money worked out again on the server;
 * the supervisor may correct the reason first, because it decides who pays
 * the delivery. The customer's window is counted to the day he asked.
 */

const LOCK_MS = 60_000;
const ORDER_FIELDS = 'easyOrdersId easyOrdersShortId customer.name customer.phone customer.government deliveredAt isTest isDemo';
const orderFields = (viewer) => (viewer.phone ? ORDER_FIELDS : ORDER_FIELDS.replace('customer.phone ', ''));
const hidden = (viewer) => (viewer.phone ? '' : '-email -phone');

const TABS = { pending: { status: 'pending' }, answered: { status: { $ne: 'pending' } } };

export async function listRequests({ status = 'pending' }, { skip, limit }, viewer = FULL_VIEWER) {
  const query = TABS[status] || TABS.pending;
  const [items, total] = await Promise.all([
    ExchangeRequest.find(query).select(hidden(viewer)).sort(status === 'answered' ? { decidedAt: -1 } : { createdAt: 1, _id: 1 }).skip(skip).limit(limit).populate('order', orderFields(viewer)).lean(),
    ExchangeRequest.countDocuments(query),
  ]);
  return { items, total };
}

export async function getRequest(id, viewer = FULL_VIEWER) {
  const request = await ExchangeRequest.findById(id).select(hidden(viewer)).populate('order', orderFields(viewer)).populate('decidedBy', 'name').populate('exchange', 'reason amount refundAmount fee status kind').lean();
  if (!request) throw notFound('طلب العميل غير موجود');
  return request;
}

const planInput = (request, reason) => ({ kind: request.kind, reason, pairs: request.pairs.map(({ ref, productId, variantId }) => ({ ref, productId, variantId })) });

/** What it costs now, for the reason the supervisor picks. */
export async function previewRequest(id, { reason }) {
  const request = await ExchangeRequest.findById(id).lean();
  if (!request) throw notFound('طلب العميل غير موجود');
  // An approval that stopped half way: the money is already fixed on its exchange, and approving again finishes it.
  const started = await Exchange.findOne({ request: request._id }).lean();
  if (started) return started;
  const { order, exchanges } = await loadOrderForExchange(request.order);
  return planExchange(order, exchanges, planInput(request, reason), request.createdAt);
}

const ANSWERED = 'اترد على الطلب ده قبل كده، حدّث الصفحة';

export async function approveRequest(admin, id, { reason, note, shown }) {
  const now = new Date();
  // Only one person at a time: the lock also keeps a rejection out while the exchange is being created.
  const request = await ExchangeRequest.findOneAndUpdate(
    { _id: id, status: 'pending', $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }] },
    { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS) } },
    { returnDocument: 'after' },
  ).lean();
  if (!request) {
    if (!(await ExchangeRequest.exists({ _id: id }))) throw notFound('طلب العميل غير موجود');
    throw conflict(ANSWERED, 'ALREADY_ANSWERED');
  }
  let exchange;
  try {
    // Already created, but the run stopped before the request was updated: carry on with that one.
    exchange =
      (await Exchange.findOne({ request: request._id }).lean()) ||
      (await createExchange(admin, request.order, { ...planInput(request, reason), note: note || (reason === 'other' ? request.note : undefined), shown }, { request: request._id, now: request.createdAt }));
  } catch (err) {
    await ExchangeRequest.updateOne({ _id: request._id, status: 'pending' }, { $set: { lockedUntil: null } });
    throw err;
  }
  const after = await ExchangeRequest.findOneAndUpdate(
    { _id: request._id, status: 'pending' },
    { $set: { status: 'approved', open: false, lockedUntil: null, decidedBy: admin._id, decidedAt: new Date(), exchange: exchange._id } },
    { returnDocument: 'after' },
  ).lean();
  if (after) await queueRequestEmail(after, 'approved');
  return { request: after, exchange };
}

export async function rejectRequest(admin, id, { reason }) {
  // An approval that stopped half way already created the exchange: only approving again can finish it.
  if (await Exchange.exists({ request: id })) throw conflict('الاستبدال أو الاسترجاع اتسجل بالفعل للطلب ده. دوس «وافق» علشان يكمل.', 'ALREADY_ANSWERED');
  const now = new Date();
  const after = await ExchangeRequest.findOneAndUpdate(
    { _id: id, status: 'pending', $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }] },
    { $set: { status: 'rejected', open: false, decidedBy: admin._id, decidedAt: now, rejectionReason: reason } },
    { returnDocument: 'after' },
  ).lean();
  if (!after) {
    if (!(await ExchangeRequest.exists({ _id: id }))) throw notFound('طلب العميل غير موجود');
    throw conflict(ANSWERED, 'ALREADY_ANSWERED');
  }
  await recordEvent({ order: after.order, type: 'exchange_request_rejected', actor: userActor(admin), reason, metadata: { request: after._id, kind: after.kind } });
  await queueRequestEmail(after, 'rejected');
  return after;
}
