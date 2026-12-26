import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppSetting, Exchange, Notification, Order, StaffActivity, StockMove } from '../src/models/index.js';
import { setCatalogSource } from '../src/services/catalogService.js';
import { summaryFor, summaryLine } from '../src/services/dailySummaryService.js';
import { runNoticeUpkeep } from '../src/services/noticeUpkeepService.js';
import { sendDue } from '../src/services/notificationService.js';
import { runStockUpkeep, writeMove } from '../src/services/stockService.js';
import { WORK_STEPS } from '../src/services/workNoticeService.js';
import { settled } from '../src/utils/background.js';
import { adminUser, createAssignedOrder, createOrder, createUser, enableEasyOrdersApi, loginAs, mockEasyOrders } from './helpers.js';

// Phase 5 and 6. `store` is the stock on EasyOrders; every write replaces a number there.

let store;
let calls;
let fail; // (call) => a response, or throws; for one write
const product = () => ({
  id: 'p-1', name: 'حذاء', price: 500, sku: 'SKU-1', taager_code: 'P1', thumb: 'https://files.example.com/x.webp', track_stock: true, disable_orders_for_no_stock: true,
  variants: Object.entries(store).map(([id, quantity]) => ({ id, price: 500, quantity, taager_code: id === 'v-nocode' ? '' : `C-${id}`, variation_props: [{ variation: 'المقاس', variation_prop: id.slice(2) }] })),
});
const writes = () => calls.filter((c) => c.method === 'PATCH' && c.url.includes('/products/'));

beforeEach(() => {
  store = { 'v-1': 3, 'v-2': 1, 'v-nocode': 5 };
  fail = null;
  enableEasyOrdersApi();
  setCatalogSource(async () => [product()]);
  calls = mockEasyOrders((call) => {
    if (call.method === 'GET') return { body: product() };
    const size = call.url.match(/variants\/P1\/C-([^/]+)\/quantity/)?.[1];
    if (!size) return { body: {} };
    if (fail) {
      const f = fail;
      fail = null;
      return f(size, call);
    }
    store[size] = call.body.quantity;
    return { body: { ok: true } };
  });
});
afterEach(async () => {
  await settled();
  setCatalogSource(null);
});

let n = 0;
const key = () => `key-0123456789-${(n += 1)}`;
const adjust = (api, body) => api.post('/api/admin/stock/adjust', { key: key(), productId: 'p-1', variantId: 'v-1', delta: 2, reason: 'count', ...body });
const move = (over = {}) => StockMove.create({ key: key(), kind: 'return', productId: 'p-1', variantId: 'v-1', text: 'حذاء', delta: 1, ...over });
const admin = async () => loginAs(await adminUser());

async function returned({ set = {}, items } = {}) {
  await runStockUpkeep();
  const order = await createAssignedOrder(await createUser('courier'), await adminUser(), { cart_items: [{ id: 'c', product_id: 'p-1', variant_id: 'v-1', price: 500, quantity: 2, product: { name: 'حذاء', price: 500, sku: 'S' } }], ...items }, 'returned');
  await Order.updateOne({ _id: order._id }, { $set: { returnInfo: { at: new Date(), reason: 'x' }, ...set } });
  return order;
}

describe('changing the stock by hand', () => {
  it('adds to the number that is there now, once for one key, and is recorded', async () => {
    const api = await admin();
    const body = { key: key(), delta: 2 };
    const res = await adjust(api, body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.move).toMatchObject({ status: 'done', before: 3, after: 5 });
    expect((await adjust(api, body)).body.move.after).toBe(5);
    expect(store['v-1']).toBe(5);
    expect(writes()).toHaveLength(1);
    expect((await StaffActivity.findOne({ action: 'stock.adjusted' }).lean()).sentence).toContain('زيادة 2');
  });

  it('refuses to go below zero and a size without a code, and leaves nothing waiting', async () => {
    const api = await admin();
    expect((await adjust(api, { delta: -4 })).body.error.code).toBe('BELOW_ZERO');
    expect((await adjust(api, { variantId: 'v-nocode' })).body.error.code).toBe('NO_CODE');
    expect((await adjust(api, { delta: 0 })).status).toBe(400);
    expect(writes()).toHaveLength(0);
    expect(await StockMove.countDocuments({ status: { $ne: 'dropped' } })).toBe(0);
  });

  it('is closed to a moderator without the section, and view does not write', async () => {
    const none = await loginAs(await createUser('moderator', { permissions: { sections: { orders: 'edit' } } }));
    expect((await none.get('/api/admin/stock')).status).toBe(403);
    const viewer = await loginAs(await createUser('moderator', { permissions: { sections: { products: 'view' } } }));
    expect((await viewer.get('/api/admin/stock')).body.items[0].sizes).toHaveLength(3);
    expect((await adjust(viewer)).status).toBe(403);
  });
});

describe('a write without an answer', () => {
  it('is never repeated by itself: a person decides', async () => {
    fail = () => { throw new TypeError('socket closed'); };
    const m = await writeMove((await move())._id);
    expect(m).toMatchObject({ status: 'unsure', problem: 'NO_ANSWER' });
    await runStockUpkeep();
    expect(writes()).toHaveLength(1);
    const res = await (await admin()).post(`/api/admin/stock/moves/${m._id}/settle`, { done: false });
    expect(res.body.move.status).toBe('done');
    expect(store['v-1']).toBe(4);
    expect((await (await admin()).post(`/api/admin/stock/moves/${m._id}/settle`, { done: true })).status).toBe(409);
  });

  it('counts as done when the number we meant is there', async () => {
    fail = (size, call) => { store[size] = call.body.quantity; throw new TypeError('socket closed'); };
    expect((await writeMove((await move())._id)).status).toBe('done');
    expect(store['v-1']).toBe(4);
  });

  it('a permission refusal waits for a person; two writes for one size never overlap', async () => {
    fail = () => ({ status: 403, body: {} });
    expect(await writeMove((await move())._id)).toMatchObject({ status: 'hand', problem: 'NO_PERMISSION' });
    await move({ status: 'writing', startedAt: new Date() });
    expect((await writeMove((await move())._id)).status).toBe('pending');
  });
});

describe('returned shoes', () => {
  it('only the fit ones go back, once', async () => {
    const order = await returned();
    const api = await admin();
    const list = (await api.get('/api/admin/returns/stock-checks')).body.items;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'return', ready: true });
    expect(list[0].units).toHaveLength(2);
    expect((await api.post(`/api/admin/returns/${order._id}/stock-check`, { good: [1] })).body).toEqual({ good: 1, damaged: 1 });
    expect((await api.post(`/api/admin/returns/${order._id}/stock-check`, { good: [1, 2] })).status).toBe(409);
    await settled();
    expect(store['v-1']).toBe(4);
    expect((await api.get('/api/admin/returns/stock-checks')).body.items).toHaveLength(0);
  });

  it('waits for the parcel scan, and skips what EasyOrders gave back itself', async () => {
    const order = await returned({ set: { labels: { printedAt: new Date(), total: 2 }, parcels: [{ n: 1, content: 'ح', pickedUpAt: new Date() }, { n: 2, content: 'ح', pickedUpAt: new Date() }] } });
    const api = await admin();
    expect((await api.get('/api/admin/returns/stock-checks')).body.items[0].ready).toBe(false);
    expect((await api.post(`/api/admin/returns/${order._id}/stock-check`, { good: [1] })).body.error.code).toBe('PARCELS_WITH_COURIER');
    await Order.updateOne({ _id: order._id }, { $set: { sourceStatus: 'canceled' } });
    expect((await api.post(`/api/admin/returns/${order._id}/stock-check`, { good: [1] })).body.error.code).toBe('CANCELLED_THERE');
  });

  it('takes its unit back once when the order is cancelled on EasyOrders later', async () => {
    const order = await returned();
    await (await admin()).post(`/api/admin/returns/${order._id}/stock-check`, { good: [1, 2] });
    await settled();
    expect(store['v-1']).toBe(5);
    await Order.updateOne({ _id: order._id }, { $set: { sourceStatus: 'canceled' } });
    store['v-1'] += 2; // EasyOrders gives both back by itself
    await runStockUpkeep();
    await runStockUpkeep();
    expect(store['v-1']).toBe(5);
  });
});

describe('notices', () => {
  const start = async () => {
    await AppSetting.create({ key: 'work_notices', startedAt: new Date(Date.now() - 60_000) });
  };
  it('a size that reaches zero is told once; what was empty at the start is not', async () => {
    const boss = await adminUser();
    store['v-2'] = 0;
    await runStockUpkeep();
    await WORK_STEPS.stockOut(new Date());
    store['v-1'] = 0;
    await WORK_STEPS.stockOut(new Date(Date.now() + 31 * 60_000));
    await WORK_STEPS.stockOut(new Date(Date.now() + 62 * 60_000));
    const rows = await Notification.find({ user: boss._id, type: 'stock_out' }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].message).toContain('مقاس 1');
  });

  it('a stock change that needs a hand stays until somebody closes it', async () => {
    const boss = await adminUser();
    const m = await move({ status: 'hand', problem: 'NO_CODE' });
    await WORK_STEPS.stockByHand(new Date());
    expect(await Notification.countDocuments({ user: boss._id, type: 'stock_hand' })).toBe(1);
    await StockMove.updateOne({ _id: m._id }, { $set: { status: 'done' } });
    await WORK_STEPS.stockByHand(new Date());
    expect(await Notification.countDocuments({ user: boss._id, type: 'stock_hand', doneAt: null, pushDue: { $ne: null } })).toBe(0);
  });

  it('paid and failed payments reach the right people once, never for a test order', async () => {
    await start();
    const boss = await adminUser();
    const seller = await createUser('moderator', { permissions: { sections: { orders: 'edit' } } });
    for (const [status, isTest] of [['paid', false], ['paid_failed', false], ['paid', true]]) {
      const o = await createOrder({ status });
      await Order.updateOne({ _id: o._id }, { $set: { sourceStatus: status, sourceStatusUpdatedAt: new Date(), isTest } });
    }
    await WORK_STEPS.payments(new Date());
    await WORK_STEPS.payments(new Date());
    expect(await Notification.countDocuments({ user: boss._id, type: 'paid_online' })).toBe(1);
    expect(await Notification.countDocuments({ user: seller._id, type: 'paid_online' })).toBe(0);
    expect(await Notification.countDocuments({ user: seller._id, type: 'payment_failed' })).toBe(1);
  });

  it('the summary shows each person his own sections', async () => {
    const boss = await adminUser();
    const keeper = await createUser('moderator', { permissions: { sections: { warehouse: 'view' } } });
    await createOrder({ status: 'pending' });
    const own = ['new', 'delivered', 'returned', 'exchanges', 'unconfirmed', 'labels', 'checks']; // every employee may look at the orders
    expect((await summaryFor(keeper)).map((r) => r.key)).toEqual(own);
    expect(summaryLine(await summaryFor(boss))).toContain('محتاج تصرف');
    const res = await (await loginAs(keeper)).get('/api/auth/notifications/summary');
    expect(res.body.rows.map((r) => r.key)).toEqual(own);
    expect((await (await loginAs(await createUser('courier'))).get('/api/auth/notifications/summary')).status).toBe(403);
    const nine = new Date('2026-12-25T19:05:00Z');
    await WORK_STEPS.daily(nine);
    await WORK_STEPS.daily(nine);
    expect(await Notification.countDocuments({ user: boss._id, type: 'daily_summary' })).toBe(1);
  });

  it('every step runs together, and couriers get theirs', async () => {
    const courier = await createUser('courier');
    const order = await createAssignedOrder(courier, await adminUser());
    await Order.updateOne({ _id: order._id }, { $set: { assignedAt: new Date('2026-12-20T10:00:00Z') } });
    await runNoticeUpkeep(new Date('2026-12-25T09:00:00Z'));
    await sendDue({ now: new Date('2026-12-25T09:00:00Z') });
    expect(await Notification.countDocuments({ user: courier._id, type: 'courier_late' })).toBe(1);
  });
});

it('an exchange line follows its own move', async () => {
  const task = { kind: 'decrease', text: 'حذاء', productId: 'p-1', variantId: 'v-2' };
  const x = await Exchange.collection.insertOne({ isTest: false, stockTasks: [{ ...task, _id: (await move())._id, doneAt: null }], order: (await createOrder())._id });
  await StockMove.deleteMany({});
  await runStockUpkeep();
  await runStockUpkeep();
  expect(store['v-2']).toBe(0);
  expect((await Exchange.findById(x.insertedId).lean()).stockTasks[0].doneAt).toBeTruthy();
});

it('the stock page asks EasyOrders for a new read each time, not for its saved copy', async () => {
  setCatalogSource(null);
  const net = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data: [product()] }));
  const api = await admin();
  expect((await api.get('/api/admin/stock')).status).toBe(200);
  await new Promise((r) => setTimeout(r, 5));
  await api.get('/api/admin/stock');
  const reads = net.mock.calls.map(([url]) => new URL(url).searchParams.get('_'));
  net.mockRestore();
  expect(reads).toHaveLength(2);
  expect(reads[0]).toMatch(/^\d+$/);
  expect(reads[1]).not.toBe(reads[0]);
});
