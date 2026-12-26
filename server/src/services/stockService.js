import { HAND_REASONS, MAX_TRIES, MOVE_KINDS, MOVES_PER_RUN, NEEDS_HAND, OWN_UNIT_KINDS, WRITING_STALE_MS } from '../constants/stock.js';
import { getProduct, setStock } from '../integrations/easyorders/client.js';
import { AppSetting, Exchange, Order, StockMove } from '../models/index.js';
import { conflict, isDuplicateKeyError, notFound, unprocessable } from '../utils/errors.js';
import { inBackground } from '../utils/background.js';
import { logger } from '../utils/logger.js';
import { listStock } from './catalogService.js';
import { orderLabelNumber } from './labelService.js';
import { isSaving } from './productService.js';

/**
 * Stock changes on EasyOrders. Each one is saved first under a unique `key`,
 * then written: a repeated click, a second request or a retried cron finds the
 * same row. EasyOrders only accepts a whole new number, so the number is read
 * right before it is written, and one size is written by one process at a time.
 * A write without an answer is never repeated by itself: it may have landed.
 */

const RETRY_MS = 5 * 60_000;
export const nameOf = ({ name, size }) => `${name || 'منتج'}${size ? `، مقاس ${size}` : ''}`.slice(0, 500);

// ---------------------------------------------------------------- recording

/** Save the moves that are not saved yet and start writing them. Returns the new ones. */
export async function addMoves(rows, { start = true } = {}) {
  const saved = [];
  for (const row of rows) {
    try {
      saved.push((await StockMove.create(row)).toObject());
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
    }
  }
  if (start && saved.length) inBackground(() => writeInTurn(saved.map((m) => m._id)));
  return saved;
}

async function writeInTurn(ids) {
  for (const id of ids) await writeMove(id);
}

// ---------------------------------------------------------------- writing

const problemOf = (err) => (['unauthorized', 'forbidden'].includes(err.kind) || [401, 403].includes(err.status) ? 'NO_PERMISSION' : err.status === 404 ? 'NOT_FOUND' : 'REFUSED');

/** What to write and where, or `{ problem }`, or `{ skip }` when the store does not count this product. */
async function target(move) {
  const product = await getProduct(move.productId);
  const variants = Array.isArray(product.variants) ? product.variants : [];
  const row = move.variantId ? variants.find((v) => String(v?.id) === move.variantId) : variants.length ? null : product;
  if (!row) return { problem: 'NOT_FOUND' };
  if (product.track_stock !== true) return { skip: true };
  const before = Number(row.quantity);
  if (!Number.isInteger(before)) return { problem: 'REFUSED' };
  const where = move.variantId ? { productCode: product.taager_code, variantCode: row.taager_code } : { sku: product.sku };
  if (Object.values(where).some((v) => !v)) return { problem: 'NO_CODE', before };
  // Two sizes with one code would change the wrong one.
  if (move.variantId && variants.filter((v) => v?.taager_code === row.taager_code).length > 1) return { problem: 'NO_CODE', before };
  if (before + move.delta < 0) return { problem: 'BELOW_ZERO', before };
  return { where, before, after: before + move.delta };
}

const settle = (id, set) => StockMove.findOneAndUpdate({ _id: id, status: 'writing' }, { $set: set }, { returnDocument: 'after' }).lean();

/** Write one move if it is still waiting. Returns it as it is now. */
export async function writeMove(id, now = new Date()) {
  let move;
  try {
    move = await StockMove.findOneAndUpdate({ _id: id, status: 'pending' }, { $set: { status: 'writing', startedAt: now, problem: null }, $inc: { tries: 1 } }, { returnDocument: 'after' }).lean();
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    return StockMove.findById(id).lean(); // the same size is being written: the cron comes back to this one
  }
  if (!move) return StockMove.findById(id).lean();
  const later = (err) => settle(id, move.tries >= MAX_TRIES ? { status: 'hand', problem: 'REFUSED' } : { status: 'pending', dueAt: new Date(now.getTime() + Math.max(RETRY_MS, err.retryAfterMs || 0)) });

  // The product is being saved with the units it had a moment ago: wait, or this change is lost.
  if (await isSaving(move.productId)) return settle(id, { status: 'pending', dueAt: new Date(now.getTime() + 60_000) });

  let plan;
  try {
    plan = await target(move);
  } catch (err) {
    // Only read so far: nothing was changed, so trying again is safe.
    logger.warn('Could not read the stock before a change', { move: String(id), error: err.message });
    return err.permanent ? finish(await settle(id, { status: 'hand', problem: problemOf(err) })) : later(err);
  }
  if (plan.skip) return finish(await settle(id, { status: 'done', doneAt: now }));
  if (plan.problem) return finish(await settle(id, { status: 'hand', problem: plan.problem, before: plan.before ?? null }));

  await StockMove.updateOne({ _id: id, status: 'writing' }, { $set: { before: plan.before, after: plan.after } });
  try {
    await setStock({ ...plan.where, quantity: plan.after });
  } catch (err) {
    logger.warn('A stock change was not confirmed', { move: String(id), kind: err.kind, status: err.status });
    if (err.ambiguous) {
      // No answer. Only the number we meant to write proves that it landed; anything else is for a person.
      const seen = await target(move).catch(() => null);
      return seen?.before === plan.after ? finish(await settle(id, { status: 'done', doneAt: new Date() })) : settle(id, { status: 'unsure', problem: 'NO_ANSWER' });
    }
    return err.permanent ? settle(id, { status: 'hand', problem: problemOf(err) }) : later(err);
  }
  return finish(await settle(id, { status: 'done', doneAt: new Date() }));
}

/** The exchange's own stock line follows its move. */
async function finish(move) {
  if (move?.status === 'done' && move.task) {
    await Exchange.updateOne({ _id: move.exchange, stockTasks: { $elemMatch: { _id: move.task, doneAt: null } } }, { $set: { 'stockTasks.$.doneAt': move.doneAt || new Date(), 'stockTasks.$.doneBy': move.settledBy || null } }, { timestamps: false });
  }
  return move;
}

// ---------------------------------------------------------------- the staff

/** «زوّد أو نقّص» on the stock page. The answer says what really happened. */
export async function adjustStock(user, { key, productId, variantId = '', delta, reason, note }) {
  const product = (await listStock()).find((p) => p.id === productId);
  const size = product?.sizes.find((s) => s.variantId === variantId);
  if (!size) throw notFound('المنتج أو المقاس مش موجود على الموقع');
  const [saved] = await addMoves([{ key: `manual:${user._id}:${key}`, kind: 'manual', productId, variantId, text: nameOf({ name: product.name, size: size.size }), delta, reason, note, createdBy: user._id }], { start: false });
  if (!saved) return { move: view(await StockMove.findOne({ key: `manual:${user._id}:${key}` }).lean()) };
  const move = await writeMove(saved._id);
  // He is looking at the screen: a change that certainly did not happen is told now, not left for later.
  if (move.status === 'hand') {
    await StockMove.updateOne({ _id: move._id, status: 'hand' }, { $set: { status: 'dropped' } });
    throw unprocessable(HAND_REASONS[move.problem], move.problem);
  }
  return { move: view(move) };
}

/** A person looked at EasyOrders: `done` = the number is right now; otherwise it goes back in line. */
export async function settleMove(user, id, { done }) {
  const move = await StockMove.findOneAndUpdate(
    { _id: id, status: { $in: NEEDS_HAND } },
    { $set: done ? { status: 'done', byHand: true, doneAt: new Date(), settledBy: user._id } : { status: 'pending', tries: 0, dueAt: new Date(), settledBy: user._id } },
    { returnDocument: 'after' },
  ).lean();
  if (!move) {
    if (!(await StockMove.exists({ _id: id }))) throw notFound('الحركة مش موجودة');
    throw conflict('الحركة دي اتقفلت قبل كده، حدّث الصفحة');
  }
  return { move: view(done ? await finish(move) : await writeMove(id)) };
}

const view = (m) => ({ ...m, kindLabel: MOVE_KINDS[m.kind], problemText: m.problem ? HAND_REASONS[m.problem] : null });

export async function listMoves({ filter = 'all' } = {}, { skip, limit }) {
  const query = filter === 'hand' ? { status: { $in: NEEDS_HAND } } : { status: { $ne: 'dropped' } };
  const [items, total, waiting] = await Promise.all([
    StockMove.find(query).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).populate('createdBy settledBy', 'name').populate('order', 'easyOrdersShortId easyOrdersId').lean(),
    StockMove.countDocuments(query),
    StockMove.countDocuments({ status: { $in: NEEDS_HAND } }),
  ]);
  return { items: items.map((m) => ({ ...view(m), order: m.order ? { _id: m.order._id, number: orderLabelNumber(m.order) } : null })), total, waiting };
}

const JUST_NOW_MS = 10 * 60_000;
/** The stock page. EasyOrders keeps an old copy of its list for some minutes, so what we wrote just now is put on top. */
export async function stockPage() {
  const [products, recent] = await Promise.all([
    listStock(),
    StockMove.find({ status: 'done', byHand: false, after: { $ne: null }, doneAt: { $gte: new Date(Date.now() - JUST_NOW_MS) } }).sort({ doneAt: 1 }).select('productId variantId after').lean(),
  ]);
  const now = new Map(recent.map((m) => [`${m.productId}|${m.variantId}`, m.after]));
  return products.map((p) => ({ ...p, sizes: p.sizes.map((s) => ({ ...s, left: now.get(`${p.id}|${s.variantId}`) ?? s.left })) }));
}

// ---------------------------------------------------------------- exchanges

const taskKey = (taskId) => `exchange:${taskId}`;
const taskMove = (x, t) => ({ key: taskKey(t._id), kind: t.kind === 'decrease' ? 'exchange_out' : 'exchange_in', productId: t.productId, variantId: t.variantId || '', text: t.text, delta: t.kind === 'decrease' ? -1 : 1, order: x.order, exchange: x._id, task: t._id });

/** Write what the exchange's stock lines ask for. Test exchanges and lines from before phase 5 stay by hand. */
export async function moveExchangeStock(x) {
  if (x.isTest) return;
  await addMoves(x.stockTasks.filter((t) => !t.doneAt && t.productId).map((t) => taskMove(x, t)));
}

/**
 * The new shoe did not go to the customer: which «one less» lines can simply be
 * forgotten? Only those certainly not written. The rest need «one more» later.
 */
export async function forgetTasks(x) {
  const forgotten = new Set();
  for (const t of x.stockTasks) {
    if (t.kind !== 'decrease' || t.doneAt) continue;
    if (x.isTest || !t.productId) {
      forgotten.add(String(t._id));
      continue;
    }
    const now = await StockMove.findOneAndUpdate({ key: taskKey(t._id), status: { $in: ['pending', 'hand'] } }, { $set: { status: 'dropped' } }).lean();
    // Never recorded: record it as dropped, so nobody writes it from now on.
    const free = now || (await addMoves([{ ...taskMove(x, t), status: 'dropped' }], { start: false })).length || (await StockMove.exists({ key: taskKey(t._id), status: 'dropped' }));
    if (free) forgotten.add(String(t._id));
  }
  return forgotten;
}

/** The exchange did not change after all: its lines wait again. */
export const rememberTasks = (x, ids) =>
  StockMove.updateMany({ key: { $in: x.stockTasks.filter((t) => ids.has(String(t._id))).map((t) => taskKey(t._id)) }, status: 'dropped' }, { $set: { status: 'pending', dueAt: new Date() } });

/** «عدّلته» on the exchange's page: he changed the number himself, so we must not. */
export async function taskDoneByHand(user, x, taskId) {
  if (x.isTest || !x.stockTasks.find((t) => String(t._id) === String(taskId))?.productId) return;
  const res = await StockMove.updateOne({ key: taskKey(taskId), status: { $in: ['pending', ...NEEDS_HAND] } }, { $set: { status: 'done', byHand: true, doneAt: new Date(), settledBy: user._id } });
  if (!res.matchedCount && (await StockMove.exists({ key: taskKey(taskId) }))) throw conflict('المخزون بيتعدّل دلوقتي، حدّث الصفحة');
}

// ---------------------------------------------------------------- the cron

/** The first run marks the start: older returns were handled by hand and are not asked about. */
export async function stockStart(now = new Date()) {
  const read = () => AppSetting.findOne({ key: 'stock' }).select('startedAt').lean();
  const doc = await read();
  if (doc?.startedAt) return doc.startedAt;
  await AppSetting.updateOne({ key: 'stock', startedAt: null }, { $set: { startedAt: now } }, { upsert: true }).catch((err) => {
    if (!isDuplicateKeyError(err)) throw err;
  });
  return (await read()).startedAt;
}

/**
 * We put a returned shoe back, and then the order was cancelled on EasyOrders
 * (which puts it back too) or opened again (the shoe goes out): take ours back.
 */
async function takeBack() {
  const given = await StockMove.find({ kind: { $in: OWN_UNIT_KINDS }, takenBack: false, status: { $ne: 'dropped' }, order: { $ne: null } }).sort({ createdAt: -1 }).limit(500).lean();
  if (!given.length) return;
  const orders = new Map((await Order.find({ _id: { $in: given.map((m) => m.order) } }).select('sourceStatus deliveryStatus').lean()).map((o) => [String(o._id), o]));
  for (const m of given) {
    const o = orders.get(String(m.order));
    if (!o || !(o.sourceStatus === 'canceled' || (m.kind === 'return' && o.deliveryStatus !== 'returned'))) continue;
    const never = await StockMove.findOneAndUpdate({ _id: m._id, status: { $in: ['pending', 'hand'] } }, { $set: { status: 'dropped', takenBack: true } }).lean();
    if (never) continue;
    const { productId, variantId, text, order } = m;
    await addMoves([{ key: `take_back:${m._id}`, kind: 'take_back', productId, variantId, text, delta: -m.delta, order }], { start: false });
    await StockMove.updateOne({ _id: m._id }, { $set: { takenBack: true } });
  }
}

/** Lines whose move was never saved because the request stopped half way. */
async function missedExchangeLines() {
  const open = await Exchange.find({ isTest: { $ne: true }, stockTasks: { $elemMatch: { doneAt: null, productId: { $type: 'string' } } } }).select('order stockTasks isTest').limit(50).lean();
  for (const x of open) await addMoves(x.stockTasks.filter((t) => !t.doneAt && t.productId).map((t) => taskMove(x, t)), { start: false });
}

export async function runStockUpkeep(now = new Date()) {
  await stockStart(now);
  await StockMove.updateMany({ status: 'writing', startedAt: { $lt: new Date(now - WRITING_STALE_MS) } }, { $set: { status: 'unsure', problem: 'NO_ANSWER' } });
  await takeBack();
  await missedExchangeLines();
  const due = await StockMove.find({ status: 'pending', dueAt: { $lte: now } }).sort({ dueAt: 1, _id: 1 }).limit(MOVES_PER_RUN).select('_id').lean();
  for (const m of due) await writeMove(m._id, now);
  return { written: due.length };
}
