import { EXCHANGE_STATUSES, EXCHANGE_TABS } from '../constants/exchanges.js';
import { Exchange, ExchangeRequest, Order, User } from '../models/index.js';
import { badRequest, conflict, forbidden, isDuplicateKeyError, notFound, unprocessable } from '../utils/errors.js';
import { recordEvent, SYSTEM_ACTOR, userActor } from './auditService.js';
import { recordVisit } from './courierLedgerService.js';
import { exchangeOptions, loadOrderForExchange, planExchange } from './exchangePlanService.js';
import { MAX_PRINT_BATCH, orderLabelNumber } from './labelService.js';
import { closeMatter, notify } from './notificationService.js';
import { askForScore, assertNothingToRate, visitTip } from './customerScoreService.js';
import { REFUNDS_OPEN, sendRefundAlert } from './orderMoneyService.js';
import { forgetTasks, moveExchangeStock, rememberTasks, taskDoneByHand } from './stockService.js';
import { FULL_VIEWER } from './visibilityService.js';

/**
 * Feature 2-3: the life of an exchange or a return.
 *
 *   staff creates it → label printed → courier picks up → at the door:
 *   done / customer refused / not met → a supervisor confirms (nothing is
 *   final before that) → the bag comes back → the warehouse checks it.
 *
 * Labels: `SOL:77-E1` is the new shoe, `SOL:77-R1` the bag for the old one.
 * The order itself never changes: the exchange keeps its own amounts, and
 * every state change is one conditional update on the exchange.
 */

const NOT_TEST_X = { isTest: { $ne: true } };
const egp = (minor) => `${(Math.abs(Number(minor || 0)) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })} ج.م`;
const KIND_AR = { exchange: 'استبدال', return: 'استرجاع' };
const pairText = (name, size) => `${name}${size ? ` — مقاس ${size}` : ''}`;

// ---------------------------------------------------------------- codes

const CODE_RX = /^SOL:([A-Za-z0-9_-]{1,100})-([ER])(\d{1,3})$/;

/** Parse the QR text of an exchange label: { number, type: 'E'|'R', n } or null. */
export function parseExchangeCode(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/^sol:/i, 'SOL:')
    .replace(/-([er])(\d{1,3})$/, (_, t, n) => `-${t.toUpperCase()}${n}`);
  const m = CODE_RX.exec(text);
  return m && Number(m[3]) > 0 ? { number: m[1], type: m[2], n: Number(m[3]) } : null;
}

const parcelName = (p) => `${p.type}${p.n}`;
const exchangeCode = (order, p) => `SOL:${orderLabelNumber(order)}-${parcelName(p)}`;

async function findByCode(parsed) {
  const where = /^\d{1,12}$/.test(parsed.number) ? { easyOrdersShortId: Number(parsed.number) } : { easyOrdersId: parsed.number };
  const order = await Order.findOne(where).select(ORDER_FIELDS).lean();
  if (!order) return {};
  const exchange = await Exchange.findOne({ order: order._id, status: { $ne: 'cancelled' }, parcels: { $elemMatch: { type: parsed.type, n: parsed.n } } }).lean();
  return { order, exchange };
}

// ---------------------------------------------------------------- helpers

const ORDER_FIELDS = 'easyOrdersId easyOrdersShortId customer.name customer.phone customer.alternativePhone customer.government customer.area customer.address customer.notes deliveryStatus isTest isDemo';
const orderFieldsFor = (viewer) => (viewer.phone ? ORDER_FIELDS : ORDER_FIELDS.replace('customer.phone customer.alternativePhone ', ''));

const heldByCourier = (p) => Boolean(p.pickedUpAt) && !p.warehouseAt;
/** What the courier must carry before he leaves: the new shoes, or the empty bags of a return. */
const outgoing = (x) => x.parcels.filter((p) => p.type === (x.kind === 'exchange' ? 'E' : 'R'));

async function findExchange(id) {
  const x = await Exchange.findById(id).lean();
  if (!x) throw notFound('طلب الاستبدال غير موجود');
  return x;
}

/** One conditional update: only while the exchange is exactly as we read it. */
async function change(x, update, options = {}) {
  const after = await Exchange.findOneAndUpdate({ _id: x._id, status: x.status, updatedAt: x.updatedAt }, update, { returnDocument: 'after', ...options }).lean();
  if (!after) throw conflict('الاستبدال اتغيّر من شخص تاني، حدّث الصفحة وحاول تاني');
  return after;
}

const log = (x, type, actor, extra = {}) =>
  recordEvent({ order: x.order?._id || x.order, type, actor: actor === SYSTEM_ACTOR ? actor : userActor(actor), ...extra, metadata: { exchange: x._id, kind: x.kind, seq: x.seq, ...extra.metadata } });

const orderOf = (x) => Order.findById(x.order).select(ORDER_FIELDS).lean();

/** What the courier needs to know about the money before he goes. */
function moneyLine(x) {
  if (x.amount > 0) return `هتحصّل ${egp(x.amount)}`;
  if (x.amount < 0) return `لازم يكون معاك ${egp(x.amount)} كاش تدفعهم للعميل`;
  return 'مفيش فلوس على الاستبدال ده';
}

// ---------------------------------------------------------------- create

export async function getOrderExchanges(orderId) {
  const { order, exchanges } = await loadOrderForExchange(orderId);
  const [items, requests] = await Promise.all([
    Exchange.find({ order: orderId }).sort({ seq: -1 }).populate('courier', 'name').lean(),
    ExchangeRequest.find({ order: orderId, status: { $ne: 'approved' } }).sort({ createdAt: -1 }).limit(10).select('kind reason status pairs createdAt rejectionReason').lean(),
  ]);
  return { ...(await exchangeOptions(order, exchanges)), exchanges: items, requests };
}

export async function previewExchange(orderId, input) {
  const { order, exchanges } = await loadOrderForExchange(orderId);
  return planExchange(order, exchanges, input);
}

/**
 * `shown` = { amount, refundAmount } in piasters as the screen showed them: refused if the server gets anything else.
 * From a customer's request (feature 2-4): `now` = when he sent it, so waiting for our answer never costs him the window.
 */
export async function createExchange(admin, orderId, { shown, note, ...input }, { request = null, now } = {}) {
  const { order, exchanges } = await loadOrderForExchange(orderId);
  const plan = await planExchange(order, exchanges, input, now);
  if (shown.amount !== plan.amount || shown.refundAmount !== plan.refundAmount) {
    throw conflict('المبلغ اتغيّر عن اللي ظاهر قدامك. راجعه وسجّل تاني.', 'AMOUNT_CHANGED', { amount: plan.amount, refundAmount: plan.refundAmount });
  }
  const parcels = plan.pairs.flatMap((p) => [
    ...(plan.kind === 'exchange' ? [{ type: 'E', n: p.n, content: pairText(p.fresh.name, p.fresh.size) }] : []),
    { type: 'R', n: p.n, content: pairText(p.old.name, p.old.size) },
  ]);
  const stockTasks = plan.pairs.filter((p) => p.fresh).map((p) => ({ kind: 'decrease', text: pairText(p.fresh.name, p.fresh.size), ...unitOf(p.fresh) }));
  let created;
  try {
    created = await Exchange.create({
      ...plan,
      order: order._id,
      seq: Math.max(0, ...exchanges.map((x) => x.seq)) + 1,
      note,
      isTest: Boolean(order.isTest),
      parcels,
      stockTasks,
      request,
      createdBy: admin._id,
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) throw conflict('فيه استبدال أو استرجاع شغال على الطلب ده', 'EXCHANGE_OPEN');
    throw err;
  }
  await log(created, 'exchange_created', admin, { next: { amount: plan.amount, refundAmount: plan.refundAmount, pairs: plan.pairs.length }, reason: note, metadata: { reason: plan.reason } });
  await moveExchangeStock(created.toObject());
  return created.toObject();
}

// ---------------------------------------------------------------- assignment and cancel

const resetParcels = (x, courierId) =>
  x.parcels.map((p) => {
    const keep = courierId && String(x.courier || '') === String(courierId) && heldByCourier(p);
    return { ...p, pickedUpAt: keep ? p.pickedUpAt : null, pickedUpBy: keep ? p.pickedUpBy : null, warehouseAt: null, warehouseBy: null };
  });

export async function assignExchange(admin, id, { courierId }) {
  const x = await findExchange(id);
  if (!['open', 'failed'].includes(x.status)) throw unprocessable('مينفعش تغيّر المندوب في الحالة دي', 'ASSIGNMENT_NOT_ALLOWED');
  if (String(x.courier || '') === String(courierId || '')) return x;
  if (x.parcels.some(heldByCourier)) throw unprocessable('الشحنة مع المندوب الحالي. امسحها راجعة للمخزن الأول.', 'PARCELS_WITH_COURIER');
  if (courierId) {
    const courier = await User.findOne({ _id: courierId, role: 'courier' }).select('isActive').lean();
    if (!courier) throw notFound('المندوب غير موجود');
    if (!courier.isActive) throw unprocessable('لا يمكن التعيين لمندوب غير مفعل', 'COURIER_INACTIVE');
  }
  const after = await change(x, {
    $set: { courier: courierId || null, assignedAt: courierId ? new Date() : null, assignedBy: courierId ? admin._id : null, status: 'open', parcels: resetParcels(x, courierId) },
  });
  const order = await orderOf(x);
  await log(x, courierId ? 'exchange_assigned' : 'exchange_unassigned', admin, { previous: { courier: x.courier }, next: { courier: courierId || null } });
  if (courierId) await notify(courierId, 'order_assigned', `${KIND_AR[x.kind]} جديد للطلب ${orderLabelNumber(order)}: ${moneyLine(x)}`, x.order);
  if (x.courier) await notify(x.courier, 'order_unassigned', `اتسحب منك ${KIND_AR[x.kind]} الطلب ${orderLabelNumber(order)}`, x.order);
  return after;
}

const unitOf = ({ productId, variantId }) => (productId ? { productId, variantId: variantId || '' } : {});

/** The replacement did not go to the customer: a stock change already made must be undone, one not made yet is dropped. */
async function changeUndoingStock(x, set, options) {
  const forgotten = await forgetTasks(x);
  try {
    return await change(x, { $set: { ...set, stockTasks: undone(x, forgotten) } }, options);
  } catch (err) {
    await rememberTasks(x, forgotten); // somebody else changed it first: the lines still count
    throw err;
  }
}
function undone(x, forgotten) {
  const kept = x.stockTasks.filter((t) => t.doneAt || (t.kind === 'decrease' && !forgotten.has(String(t._id))));
  return [...kept, ...kept.filter((t) => t.kind === 'decrease').map((t) => ({ kind: 'increase', text: t.text, ...unitOf(t), doneAt: null, doneBy: null }))];
}

export async function cancelExchange(admin, id, { reason }) {
  const x = await findExchange(id);
  if (!['open', 'failed'].includes(x.status)) throw unprocessable('الإلغاء قبل ما المندوب يتحرك بس', 'CANCEL_NOT_ALLOWED');
  if (x.parcels.some(heldByCourier)) throw unprocessable('الشحنة مع المندوب. امسحها راجعة للمخزن الأول وبعدين الغي.', 'PARCELS_WITH_COURIER');
  const after = await changeUndoingStock(x, { status: 'cancelled', open: false, cancellation: { reason, at: new Date(), by: admin._id } });
  await moveExchangeStock(after);
  await log(x, 'exchange_cancelled', admin, { reason });
  if (x.courier) await notify(x.courier, 'order_cancelled', `اتلغى ${KIND_AR[x.kind]} الطلب ${orderLabelNumber(await orderOf(x))}`, x.order);
  return after;
}

// ---------------------------------------------------------------- labels

const PRINTABLE = ['open', 'out', 'failed'];
export const EXCHANGE_PRINT_PENDING = { status: { $in: ['open', 'failed'] }, 'labels.printedAt': null, ...NOT_TEST_X };

function exchangeLabel(x, order) {
  const c = order.customer || {};
  const pairs = new Map(x.pairs.map((p) => [p.n, p]));
  const first = x.parcels.find((p) => p.type === 'E');
  return {
    exchangeId: x._id,
    orderId: order._id,
    kind: x.kind,
    number: orderLabelNumber(order),
    total: x.parcels.length,
    customer: c.name || '',
    phone: c.phone || '',
    altPhone: c.alternativePhone && c.alternativePhone !== c.phone ? c.alternativePhone : '',
    city: c.government || '',
    area: c.area || '',
    address: c.address || '',
    note: c.notes || '',
    printedAt: x.labels?.printedAt || null,
    parcels: x.parcels.map((p) => ({
      type: p.type,
      n: p.n,
      name: parcelName(p),
      code: exchangeCode(order, p),
      content: p.content,
      oldContent: p.type === 'E' ? pairText(pairs.get(p.n).old.name, pairs.get(p.n).old.size) : '',
      // The money is written once, on the first new shoe.
      amount: p === first ? x.amount : null,
    })),
  };
}

/** Print (or reprint) the labels of up to 40 exchanges: all or nothing. */
export async function printExchangeLabels(admin, ids) {
  const unique = [...new Set(ids.map(String))];
  if (unique.length > MAX_PRINT_BATCH) throw badRequest(`الحد الأقصى ${MAX_PRINT_BATCH} في المرة الواحدة`);
  const found = await Exchange.find({ _id: { $in: unique } }).lean();
  if (found.length !== unique.length) throw notFound('طلب الاستبدال غير موجود');
  const blocked = found.find((x) => !PRINTABLE.includes(x.status));
  if (blocked) throw unprocessable('حالة الاستبدال لا تسمح بالطباعة', 'PRINT_REJECTED');
  const orders = new Map((await Order.find({ _id: { $in: found.map((x) => x.order) } }).select(ORDER_FIELDS).lean()).map((o) => [String(o._id), o]));
  const now = new Date();
  const labels = [];
  for (const x of found) {
    const after = await change(x, { $set: { 'labels.printedAt': now, 'labels.printedBy': admin._id }, $inc: { 'labels.printCount': 1 } });
    await log(x, 'exchange_labels_printed', admin, { next: { parcels: x.parcels.length } });
    labels.push(exchangeLabel(after, orders.get(String(x.order))));
  }
  return { labels, printedAt: now };
}

// ---------------------------------------------------------------- staff lists

export async function listExchanges({ tab = 'active', status }, { skip, limit }, viewer = FULL_VIEWER) {
  let query = { status: { $in: EXCHANGE_TABS[tab] || EXCHANGE_TABS.active } };
  if (tab === 'review') query = { status: 'review' };
  if (tab === 'print') query = EXCHANGE_PRINT_PENDING;
  if (status && EXCHANGE_STATUSES.includes(status)) query = { status };
  const [items, total, active, inspection, requests] = await Promise.all([
    Exchange.find(query).sort(tab === 'finished' ? { updatedAt: -1 } : { createdAt: 1, _id: 1 }).skip(skip).limit(limit).populate('order', orderFieldsFor(viewer)).populate('courier', 'name').lean(),
    Exchange.countDocuments(query),
    Exchange.countDocuments({ status: { $in: EXCHANGE_TABS.active }, ...NOT_TEST_X }),
    Exchange.countDocuments({ status: 'inspection', ...NOT_TEST_X }),
    viewer.can('orders') ? countPendingRequests() : undefined,
  ]);
  return { items, total, counts: { requests, active, inspection } };
}

export async function getExchange(id, viewer = FULL_VIEWER) {
  const x = await Exchange.findById(id)
    .populate('order', orderFieldsFor(viewer))
    .populate('courier', 'name')
    .populate('createdBy inspection.by reports.courier reports.reviewer refund.resolvedBy cancellation.by stockTasks.doneBy', 'name')
    .lean();
  if (!x) throw notFound('طلب الاستبدال غير موجود');
  // The number the customer asked us to follow up on (hidden like every phone without the grant).
  if (x.request) x.contact = { phone: (await ExchangeRequest.findById(x.request).select('phone').lean())?.phone };
  return x;
}

/** Customers' requests nobody has answered yet (feature 2-4). */
export const countPendingRequests = () => ExchangeRequest.countDocuments({ status: 'pending', ...NOT_TEST_X });

/** Numbers for the tabs and «محتاجك». Test exchanges are left out. */
export async function exchangeCounts() {
  const count = (q) => Exchange.countDocuments({ ...q, ...NOT_TEST_X });
  const [waiting, inspection, review, print, requests] = await Promise.all([
    count({ $or: [{ status: 'open', courier: null }, { status: 'failed' }] }),
    count({ status: 'inspection' }),
    count({ status: 'review' }),
    Exchange.countDocuments(EXCHANGE_PRINT_PENDING),
    countPendingRequests(),
  ]);
  return { waiting, inspection, review, print, requests };
}

// ---------------------------------------------------------------- courier

const COURIER_SCOPES = { active: ['open', 'out', 'failed'], review: ['review'], completed: ['returning', 'inspection', 'done', 'refused', 'cancelled'] };

/** Only what the courier needs; prices paid, stock notes and other couriers' reports stay with us. */
function courierView(x, courier) {
  const pairs = x.pairs.map((p) => ({ n: p.n, old: { name: p.old.name, size: p.old.size }, fresh: p.fresh?.name ? { name: p.fresh.name, size: p.fresh.size } : null }));
  const { _id, kind, seq, reason, status, outcome, amount, order, note, assignedAt, completedAt } = x;
  return {
    _id, kind, seq, reason, status, outcome, amount, order, note, assignedAt, completedAt, pairs,
    printed: Boolean(x.labels?.printedAt),
    parcels: x.parcels.map((p) => ({ name: parcelName(p), type: p.type, content: p.content, pickedUp: heldByCourier(p), inWarehouse: Boolean(p.warehouseAt) })),
    attempts: x.attempts.filter((a) => String(a.courier) === String(courier._id)),
    reports: x.reports.filter((r) => String(r.courier) === String(courier._id)).map(({ outcome: o, status: s, at, amount: a, note: n, rejectionReason }) => ({ outcome: o, status: s, at, amount: a, note: n, rejectionReason })),
  };
}

export async function listCourierExchanges(courier, { scope = 'active' }) {
  const own = { courier: courier._id };
  const [items, active, review, completed] = await Promise.all([
    Exchange.find({ ...own, status: { $in: COURIER_SCOPES[scope] || COURIER_SCOPES.active } }).sort(scope === 'completed' ? { updatedAt: -1 } : { assignedAt: 1 }).limit(50).populate('order', ORDER_FIELDS).lean(),
    Exchange.countDocuments({ ...own, status: { $in: COURIER_SCOPES.active } }),
    Exchange.countDocuments({ ...own, status: 'review' }),
    Exchange.countDocuments({ ...own, status: { $in: COURIER_SCOPES.completed } }),
  ]);
  return { items: items.map((x) => courierView(x, courier)), counts: { active, review, completed } };
}

async function findOwned(courier, id) {
  const x = await Exchange.findOne({ _id: id, courier: courier._id }).lean();
  if (!x) throw notFound('طلب الاستبدال غير موجود');
  return x;
}

export async function getCourierExchange(courier, id) {
  const x = await Exchange.findOne({ _id: id, courier: courier._id }).populate('order', ORDER_FIELDS).lean();
  if (!x) throw notFound('طلب الاستبدال غير موجود');
  const tip = COURIER_SCOPES.active.includes(x.status) ? await visitTip(x.order._id) : null; // feature 3
  return { ...courierView(x, courier), tip };
}

const block = (message) => ({ kind: 'block', message });

function brief(x, order) {
  const list = outgoing(x);
  return {
    _id: order._id,
    exchangeId: x._id,
    exchangeKind: x.kind,
    number: orderLabelNumber(order),
    customer: order.customer?.name || '',
    exchangeStatus: x.status,
    parcels: { total: list.length, pickedUp: list.filter(heldByCourier).length, inWarehouse: x.parcels.filter((p) => p.warehouseAt).length },
  };
}

/** The courier scans an E or R label at the pickup. An exchange nobody took yet becomes his. */
export async function courierScanExchange(courier, parsed) {
  const { order, exchange: x } = await findByCode(parsed);
  if (!x) return block('الملصق ده مش مسجّل أو الاستبدال اتلغى');
  if (x.courier && String(x.courier) !== String(courier._id)) return block('الاستبدال ده مع مندوب تاني');
  if (!['open', 'failed'].includes(x.status)) return { ...block('الاستبدال ده مش محتاج استلام في حالته الحالية'), order: brief(x, order) };
  if (!x.labels?.printedAt) return block('لسه ماتطبعش ملصق للاستبدال ده');
  const parcel = x.parcels.find((p) => p.type === parsed.type && p.n === parsed.n);
  if (heldByCourier(parcel)) return { kind: 'mine', message: `${parcelName(parcel)} معاك بالفعل`, order: brief(x, order) };

  const now = new Date();
  const claimed = !x.courier;
  const after = await change(
    x,
    {
      $set: {
        'parcels.$[p].pickedUpAt': now,
        'parcels.$[p].pickedUpBy': courier._id,
        'parcels.$[p].warehouseAt': null,
        'parcels.$[p].warehouseBy': null,
        ...(claimed ? { courier: courier._id, assignedAt: now, assignedBy: courier._id } : {}),
      },
    },
    { arrayFilters: [{ 'p.type': parsed.type, 'p.n': parsed.n }] },
  );
  await log(x, 'exchange_picked_up', courier, { metadata: { parcel: parcelName(parcel), claimed } });
  const b = brief(after, order);
  const left = b.parcels.total - b.parcels.pickedUp;
  const money = x.amount < 0 ? ` — ${moneyLine(x)}` : '';
  return {
    kind: 'ok',
    message: `${claimed ? 'اتسند ليك — ' : ''}استلمت ${parcelName(parcel)} (${KIND_AR[x.kind]})${left ? ` — باقي ${left}` : ' — كله معاك'}${money}`,
    order: b,
    allPickedUp: left === 0,
    claimed,
  };
}

export async function startExchange(courier, id) {
  const x = await findOwned(courier, id);
  if (!['open', 'failed'].includes(x.status)) throw unprocessable('مينفعش تبدأ في الحالة دي', 'INVALID_TRANSITION');
  if (!x.labels?.printedAt) throw unprocessable('لسه ماتطبعش ملصق للاستبدال ده. كلّم المشرف.', 'LABELS_NOT_PRINTED');
  if (!outgoing(x).every(heldByCourier)) throw unprocessable('امسح كل الملصقات من شاشة الاستلام قبل ما تتحرك', 'PARCELS_NOT_PICKED_UP');
  await assertNothingToRate(courier); // feature 3
  const after = await change(x, { $set: { status: 'out' } });
  await log(x, 'exchange_started', courier);
  return courierView({ ...after, order: await orderOf(x) }, courier);
}

/** The scanned codes must belong to this exchange. Returns their names (E1, R1…). */
function scannedNames(x, order, codes) {
  return new Set(
    codes.map((raw) => {
      const c = parseExchangeCode(raw);
      if (!c) throw badRequest('ده مش كود استبدال من سوليتا', 'PARCEL_CODE_INVALID');
      if (c.number !== orderLabelNumber(order) || !x.parcels.some((p) => p.type === c.type && p.n === c.n)) throw unprocessable('الملصق ده من استبدال تاني', 'PARCEL_OTHER_ORDER');
      return parcelName(c);
    }),
  );
}

/**
 * The courier's three outcomes at the door. The amount is typed without a
 * sign: the exchange itself decides whether it was collected or paid.
 */
export async function reportExchange(courier, id, { outcome, codes, amount, reason, note }) {
  const x = await findOwned(courier, id);
  if (x.status !== 'out') throw unprocessable('لازم تبدأ التوصيل الأول', 'INVALID_TRANSITION');
  await assertNothingToRate(courier);
  const order = await orderOf(x);
  const names = scannedNames(x, order, codes);
  // Correcting a rejected report (a wrong amount, usually) is not a new visit: no labels to scan, no second fee.
  const last = x.reports.at(-1);
  const correcting = last?.status === 'rejected' && String(last.courier) === String(courier._id);
  if (!names.size && !correcting) throw badRequest('امسح ملصق من الاستبدال ده الأول', 'PARCEL_SCAN_REQUIRED');
  const pay = async (kind) => (names.size ? ((await recordVisit({ courier, order, kind, exchange: x._id }))?.fee ?? 0) : 0);
  const now = new Date();

  if (outcome === 'failed') {
    if (!reason) throw badRequest('اختار السبب');
    const after = await change(x, { $set: { status: 'failed' }, $push: { attempts: { courier: courier._id, reason, note, at: now } } });
    await log(x, 'exchange_failed', courier, { reason: note || reason, metadata: { reason } });
    return { exchange: courierView({ ...after, order }, courier), visitFee: await pay('exchange_failed') };
  }

  let signed = 0;
  if (outcome === 'done') {
    if (x.kind === 'exchange' && x.parcels.some((p) => p.type === 'E' && !heldByCourier(p))) throw unprocessable('الحذاء البديل مش مسجّل معاك', 'PARCEL_NOT_PICKED_UP');
    const missing = x.parcels.filter((p) => p.type === 'R' && !names.has(parcelName(p)));
    if (missing.length && !correcting) throw unprocessable(`حط الحذاء القديم في كيس الرجوع وامسح ${missing.map(parcelName).join(' و ')}`, 'RETURN_BAG_SCAN_REQUIRED');
    if (x.amount !== 0) {
      if (amount === undefined) throw badRequest(x.amount > 0 ? 'اكتب المبلغ اللي حصّلته' : 'اكتب المبلغ اللي دفعته للعميل', 'AMOUNT_REQUIRED');
      if (x.amount < 0 && amount > -x.amount) throw unprocessable('المبلغ أكبر من المطلوب دفعه للعميل', 'PAID_TOO_MUCH');
      signed = x.amount > 0 ? amount : -amount;
    } else if (amount) throw unprocessable('مفيش فلوس على الاستبدال ده', 'NO_MONEY_EXPECTED');
    if (signed !== x.amount && !(note && note.length >= 3)) throw badRequest('المبلغ مختلف عن المطلوب: اكتب السبب', 'AMOUNT_DIFFERS');
  } else if (!note || note.length < 3) throw badRequest('اكتب العميل رفض ليه');

  const report = { outcome, courier: courier._id, at: now, expected: outcome === 'done' ? x.amount : 0, amount: signed, note };
  const after = await change(x, { $set: { status: 'review' }, $push: { reports: report } });
  await log(x, 'exchange_reported', courier, { next: { outcome, amount: signed }, reason: note });
  const visitFee = await pay(outcome === 'done' ? 'exchange' : 'exchange_refused');
  if (names.size) await askForScore({ courier, orderId: x.order, exchange: x._id, at: now });
  return { exchange: courierView({ ...after, order }, courier), visitFee };
}

// ---------------------------------------------------------------- supervisor

/** Where the exchange goes once what must come back is (or is not yet) in the warehouse. */
function afterReturn(x, outcome) {
  const back = x.parcels.filter((p) => p.type === (outcome === 'done' ? 'R' : 'E'));
  // A refused return had nothing but empty bags with the courier.
  if (!back.every((p) => p.warehouseAt || (outcome === 'refused' && !p.pickedUpAt))) return 'returning';
  return outcome === 'done' ? 'inspection' : 'refused';
}

function pendingReport(admin, x) {
  const report = x.reports.at(-1);
  if (x.status !== 'review' || report?.status !== 'pending') throw conflict('تمت مراجعة التقرير بالفعل', 'ALREADY_REVIEWED');
  if (String(report.courier) === String(admin._id)) throw forbidden('لا يمكن مراجعة تقرير قدمته بنفسك', 'SELF_REVIEW_FORBIDDEN');
  return report;
}

export async function approveExchange(admin, id) {
  const x = await findExchange(id);
  const report = pendingReport(admin, x);
  const now = new Date();
  const done = report.outcome === 'done';
  const refundNow = done && x.kind === 'exchange' ? x.refundAmount : 0; // a return waits for the inspection
  const set = {
    'reports.$[r].status': 'approved',
    'reports.$[r].reviewer': admin._id,
    'reports.$[r].reviewedAt': now,
    open: false,
    outcome: report.outcome,
    completedAt: now,
    settledAmount: report.amount,
    status: afterReturn(x, report.outcome),
  };
  if (done && x.kind === 'exchange') Object.assign(set, { salesEffect: report.amount - refundNow, salesAt: now });
  if (refundNow > 0) Object.assign(set, { 'refund.amount': refundNow, 'refund.at': now });
  const options = { arrayFilters: [{ 'r._id': report._id }] };
  const after = done ? await change(x, { $set: set }, options) : await changeUndoingStock(x, set, options);
  await moveExchangeStock(after);
  const order = await orderOf(x);
  await log(x, 'exchange_approved', admin, { next: { outcome: report.outcome, amount: report.amount } });
  await notify(report.courier, 'review_approved', `اتوافق على ${KIND_AR[x.kind]} الطلب ${orderLabelNumber(order)}`, x.order);
  if (refundNow > 0) await announceRefund(after, order, 'طلب مدفوع أونلاين واتبدّل بحذاء أرخص.');
  return after;
}

export async function rejectExchange(admin, id, { reason }) {
  const x = await findExchange(id);
  const report = pendingReport(admin, x);
  // A refused shoe that is already back in the warehouse must be picked up again first.
  const back = report.outcome === 'refused' && !outgoing(x).every(heldByCourier);
  const after = await change(
    x,
    { $set: { 'reports.$[r].status': 'rejected', 'reports.$[r].reviewer': admin._id, 'reports.$[r].reviewedAt': new Date(), 'reports.$[r].rejectionReason': reason, status: back ? 'failed' : 'out' } },
    { arrayFilters: [{ 'r._id': report._id }] },
  );
  await log(x, 'exchange_rejected', admin, { reason });
  await notify(report.courier, 'review_rejected', `اترفض تقرير ${KIND_AR[x.kind]} الطلب ${orderLabelNumber(await orderOf(x))}: ${reason}`, x.order);
  return after;
}

// ---------------------------------------------------------------- warehouse

/** Can this label come into the warehouse now? E: the shoe was not handed over. R: the old shoe is in the bag. */
function warehouseProblem(x, parcel) {
  const report = x.reports.at(-1);
  const outcome = x.outcome || (x.status === 'review' ? report?.outcome : null);
  if (x.status === 'failed' || x.status === 'open') return null; // the courier brings it back unused
  if (!['review', 'returning'].includes(x.status)) return 'الاستبدال ده مش مستني حاجة ترجع المخزن';
  if (parcel.type === 'E') return outcome === 'refused' ? null : 'ده الحذاء الجديد واتسلّم للعميل: امسح كيس الرجوع R';
  return outcome === 'done' || x.kind === 'return' ? null : 'العميل رفض: مفيش حذاء قديم في الكيس ده';
}

export async function warehouseScanExchange(admin, parsed) {
  const { order, exchange: x } = await findByCode(parsed);
  if (!x) return block('الملصق ده مش مسجّل أو الاستبدال اتلغى');
  const parcel = x.parcels.find((p) => p.type === parsed.type && p.n === parsed.n);
  const name = parcelName(parcel);
  if (parcel.warehouseAt) return { kind: 'mine', message: `${name} وصل المخزن بالفعل`, order: brief(x, order) };
  const problem = warehouseProblem(x, parcel);
  if (problem) return { ...block(problem), order: brief(x, order) };
  // The bag is only scanned by the courier at the door, so it may never have been «picked up».
  if (!parcel.pickedUpAt && !(parcel.type === 'R' && ['review', 'returning'].includes(x.status))) return { kind: 'mine', message: `${name} ماخرجش من المخزن أصلًا`, order: brief(x, order) };

  const now = new Date();
  const next = { ...x, parcels: x.parcels.map((p) => (p === parcel ? { ...p, warehouseAt: now } : p)) };
  const status = x.status === 'returning' ? afterReturn(next, x.outcome) : x.status;
  const after = await change(
    x,
    { $set: { 'parcels.$[p].warehouseAt': now, 'parcels.$[p].warehouseBy': admin._id, status } },
    { arrayFilters: [{ 'p.type': parsed.type, 'p.n': parsed.n }] },
  );
  await log(x, 'exchange_in_warehouse', admin, { metadata: { parcel: name } });
  return { kind: 'ok', message: `${name} وصل المخزن${status === 'inspection' ? ' — محتاج معاينة' : ''}`, order: brief(after, order), needsInspection: status === 'inspection' };
}

/**
 * The warehouse checked the old shoes. For a return this decides the refund:
 * `refundApproved` false needs a note and sends nothing to the customer.
 */
export async function inspectExchange(admin, id, { pairs, note, refundApproved }) {
  const x = await findExchange(id);
  if (x.status !== 'inspection') throw unprocessable('الاستبدال ده مش مستني معاينة', 'INVALID_TRANSITION');
  const conditions = new Map(pairs.map((p) => [p.n, p.condition]));
  if (conditions.size !== x.pairs.length || x.pairs.some((p) => !conditions.has(p.n))) throw badRequest('حدّد حالة كل حذاء');
  const isReturn = x.kind === 'return';
  if (isReturn && x.refundAmount > 0 && refundApproved === undefined) throw badRequest('حدّد هل المبلغ يترد للعميل');
  if (isReturn && refundApproved === false && !(note && note.length >= 3)) throw badRequest('اكتب ليه المبلغ مش هيترد');
  const refund = isReturn && refundApproved ? x.refundAmount : 0;
  const now = new Date();
  const back = x.pairs.filter((p) => conditions.get(p.n) === 'good').map((p) => ({ kind: 'increase', text: pairText(p.old.name, p.old.size), ...unitOf(p.old) }));
  const after = await change(x, {
    $set: {
      status: 'done',
      pairs: x.pairs.map((p) => ({ ...p, condition: conditions.get(p.n) })),
      inspection: { at: now, by: admin._id, note, refundApproved: isReturn ? Boolean(refundApproved) : null },
      stockTasks: [...x.stockTasks, ...back],
      ...(isReturn ? { salesEffect: -refund, salesAt: now } : {}),
      ...(refund > 0 ? { 'refund.amount': refund, 'refund.at': now } : {}),
    },
  });
  await moveExchangeStock(after);
  await log(x, 'exchange_inspected', admin, { reason: note, next: { refund, conditions: Object.fromEntries(conditions) } });
  if (refund > 0) await announceRefund(after, await orderOf(x), 'العميل رجّع حذاء واتعاين في المخزن.');
  return after;
}

/** The stock line was done by hand on EasyOrders. */
export async function markStockTask(admin, id, taskId) {
  await taskDoneByHand(admin, await findExchange(id), taskId);
  const res = await Exchange.updateOne({ _id: id, stockTasks: { $elemMatch: { _id: taskId, doneAt: null } } }, { $set: { 'stockTasks.$.doneAt': new Date(), 'stockTasks.$.doneBy': admin._id } });
  if (!res.modifiedCount) {
    if (!(await Exchange.exists({ _id: id, 'stockTasks._id': taskId }))) throw notFound('التنبيه غير موجود');
    throw conflict('اتعلّم عليه قبل كده');
  }
  const x = await findExchange(id);
  await log(x, 'exchange_stock_done', admin);
  return x;
}

// ---------------------------------------------------------------- refunds owed

export const EXCHANGE_REFUNDS_OPEN = { 'refund.at': { $ne: null }, 'refund.resolvedAt': null, ...NOT_TEST_X };

/** Customers waiting for money: orders and exchanges together. */
export async function countRefundsDue() {
  const [orders, exchanges] = await Promise.all([Order.countDocuments(REFUNDS_OPEN), Exchange.countDocuments(EXCHANGE_REFUNDS_OPEN)]);
  return orders + exchanges;
}

async function announceRefund(x, order, why) {
  await log(x, 'refund_due', SYSTEM_ACTOR, { next: { amount: x.refund.amount, reason: `exchange_${x.kind}` } });
  if (x.isTest) return;
  if (await sendRefundAlert(order, x.refund.amount, why)) await Exchange.updateOne({ _id: x._id }, { $set: { 'refund.alertedAt': new Date() } }, { timestamps: false });
}

export async function listExchangeRefunds() {
  const rows = await Exchange.find(EXCHANGE_REFUNDS_OPEN).sort({ 'refund.at': 1 }).limit(100).select('order kind refund').populate('order', 'easyOrdersShortId easyOrdersId').lean();
  return rows.map((x) => ({ _id: x.order._id, exchange: x._id, easyOrdersShortId: x.order.easyOrdersShortId, easyOrdersId: x.order.easyOrdersId, refundDue: { amount: x.refund.amount, at: x.refund.at, reason: `exchange_${x.kind}` } }));
}

export async function resolveExchangeRefund(admin, id, { note }) {
  const x = await findExchange(id);
  if (!x.refund?.at) throw unprocessable('لا يوجد مبلغ مطلوب رده', 'NO_REFUND_DUE');
  const res = await Exchange.updateOne({ _id: id, 'refund.at': { $ne: null }, 'refund.resolvedAt': null }, { $set: { 'refund.resolvedAt': new Date(), 'refund.resolvedBy': admin._id, 'refund.note': note } });
  if (!res.modifiedCount) throw conflict('سُجّل الرد بالفعل', 'ALREADY_RESOLVED');
  await closeMatter({ key: `refund_due:${x._id}` });
  await log(x, 'refund_done', admin, { reason: note, metadata: { amount: x.refund.amount } });
  return findExchange(id);
}
