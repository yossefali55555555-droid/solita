import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetConfig } from '../src/config/env.js';
import { CustomerEmail, Order, OrderEvent, SyncOperation } from '../src/models/index.js';
import { processDueOperations } from '../src/services/syncService.js';
import { createAssignedOrder, createOrder, createUser, enableEasyOrdersApi, loginAs, mockEasyOrders } from './helpers.js';

/**
 * Feature 1b: our stages before the courier (= the EasyOrders status sent)
 * and the reopen fix (order 75: reopened here, still cancelled in EasyOrders).
 */

function eoAccepts() {
  enableEasyOrdersApi();
  return mockEasyOrders(() => ({ status: 200, body: {} }));
}

async function setup(status = 'pending') {
  const admin = await createUser('admin');
  const api = await loginAs(admin);
  const order = await createOrder({ status, email: 'customer@example.com' });
  return { admin, api, order };
}

const stage = (api, order, body) => api.patch(`/api/admin/orders/${order._id}/stage`, body);
const reopen = (api, order) => api.patch(`/api/admin/orders/${order._id}/status`, { status: 'new', reason: 'العميل أكد البيانات' });

async function forceDue() {
  await SyncOperation.updateMany({}, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } });
}

beforeEach(() => {
  process.env.CUSTOMER_EMAILS_MODE = 'test';
  process.env.CUSTOMER_EMAILS_TEST_TO = 'owner-test@example.com';
  resetConfig();
});
afterEach(() => {
  delete process.env.CUSTOMER_EMAILS_MODE;
  delete process.env.CUSTOMER_EMAILS_TEST_TO;
  resetConfig();
});

describe('order stages before the courier', () => {
  it('a step forward is sent to EasyOrders and emails the customer; a step back sends no email', async () => {
    const calls = eoAccepts();
    const { api, order } = await setup('pending');

    const fwd = await stage(api, order, { stage: 'confirmed', expected: 'pending' });
    expect(fwd.status).toBe(200);
    expect(fwd.body.syncOperation.state).toBe('succeeded');
    expect(fwd.body.order.sourceStatus).toBe('confirmed');
    expect(fwd.body.order.deliveryStatus).toBe('new');
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { status: 'confirmed' } });

    const skip = await stage(api, order, { stage: 'waiting_for_pickup', expected: 'confirmed' });
    expect(skip.status).toBe(200);
    expect(await CustomerEmail.countDocuments({ order: order._id, status: 'waiting_for_pickup' })).toBe(1);

    const back = await stage(api, order, { stage: 'processing', expected: 'waiting_for_pickup' });
    expect(back.status).toBe(200);
    expect(back.body.order.sourceStatus).toBe('processing');
    expect(await CustomerEmail.countDocuments({ order: order._id, status: 'processing' })).toBe(0);
    expect(await CustomerEmail.countDocuments({ order: order._id })).toBe(2);
    expect(await OrderEvent.countDocuments({ order: order._id, type: 'order_stage_changed' })).toBe(3);
  });

  it('works while a courier is assigned, not once the order left for delivery', async () => {
    eoAccepts();
    const admin = await createUser('admin');
    const courier = await createUser('courier');
    const api = await loginAs(admin);
    const assigned = await createAssignedOrder(courier, admin, { status: 'processing' });
    expect((await stage(api, assigned, { stage: 'waiting_for_pickup', expected: 'processing' })).status).toBe(200);

    const out = await createAssignedOrder(courier, admin, { status: 'processing' }, 'out_for_delivery');
    const res = await stage(api, out, { stage: 'waiting_for_pickup', expected: 'processing' });
    expect(res.status).toBe(422);
    expect(await SyncOperation.countDocuments({ order: out._id })).toBe(0);
  });

  it('refuses a stale page, the same stage, and moving a paid order back', async () => {
    eoAccepts();
    const { api, order } = await setup('confirmed');
    expect((await stage(api, order, { stage: 'processing', expected: 'pending' })).status).toBe(409);
    expect((await stage(api, order, { stage: 'confirmed', expected: 'confirmed' })).status).toBe(422);

    const paid = await createOrder({ status: 'paid' });
    expect((await stage(api, paid, { stage: 'pending', expected: 'paid' })).status).toBe(422);
    expect((await stage(api, paid, { stage: 'confirmed', expected: 'paid' })).status).toBe(422);
    expect((await stage(api, paid, { stage: 'processing', expected: 'paid' })).status).toBe(200);

    const unpaid = await createOrder({ status: 'pending_payment' });
    expect((await stage(api, unpaid, { stage: 'processing', expected: 'pending_payment' })).status).toBe(422);
    expect(await SyncOperation.countDocuments({ order: { $in: [order._id, unpaid._id] } })).toBe(0);
  });

  it('validates the body strictly: only our four stages, no extra fields', async () => {
    eoAccepts();
    const { api, order } = await setup('pending');
    expect((await stage(api, order, { stage: 'delivered', expected: 'pending' })).status).toBe(400);
    expect((await stage(api, order, { stage: 'paid', expected: 'pending' })).status).toBe(400);
    expect((await stage(api, order, { stage: 'confirmed', expected: 'pending', syncToEasyOrders: false })).status).toBe(400);
    expect((await stage(api, order, { stage: 'confirmed' })).status).toBe(400);
    expect(await SyncOperation.countDocuments({})).toBe(0);
  });

  it('one change at a time: while EasyOrders has not answered, a second change is refused', async () => {
    enableEasyOrdersApi();
    mockEasyOrders(() => ({ status: 503, body: { message: 'down' } }));
    const { api, order } = await setup('pending');
    const first = await stage(api, order, { stage: 'confirmed', expected: 'pending' });
    expect(first.status).toBe(200);
    expect(first.body.syncOperation.state).toBe('needs_reconciliation');
    expect(first.body.order.sourceStatus).toBe('pending'); // unchanged until EasyOrders accepts
    expect((await stage(api, order, { stage: 'processing', expected: 'pending' })).status).toBe(409);
    expect(await SyncOperation.countDocuments({ order: order._id })).toBe(1);
  });

  it('needs the dangerous status grant (a moderator with orders:edit alone is refused)', async () => {
    eoAccepts();
    const order = await createOrder({ status: 'pending' });
    const moderator = await createUser('moderator', { permissions: { sections: { orders: 'edit' } } });
    const modApi = await loginAs(moderator);
    expect((await stage(modApi, order, { stage: 'confirmed', expected: 'pending' })).status).toBe(403);
    const courier = await createUser('courier');
    const courierApi = await loginAs(courier);
    expect([401, 403]).toContain((await stage(courierApi, order, { stage: 'confirmed', expected: 'pending' })).status);
    expect(await SyncOperation.countDocuments({})).toBe(0);
  });

  it('repairs an order open here but cancelled in EasyOrders (order 75): only back to "confirmed", with the reactivated email', async () => {
    const calls = eoAccepts();
    const { api, order } = await setup('pending');
    await Order.updateOne({ _id: order._id }, { $set: { sourceStatus: 'canceled', deliveryStatus: 'new' } });
    expect((await stage(api, order, { stage: 'processing', expected: 'canceled' })).status).toBe(422);
    const res = await stage(api, order, { stage: 'confirmed', expected: 'canceled' });
    expect(res.status).toBe(200);
    expect(res.body.order.sourceStatus).toBe('confirmed');
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { status: 'confirmed' } });
    expect(await CustomerEmail.countDocuments({ order: order._id, status: 'reopened' })).toBe(1);
    expect(await CustomerEmail.countDocuments({ order: order._id, status: 'confirmed' })).toBe(0);
  });
});

describe('reopen (order 75 fix)', () => {
  async function cancelledOrder(sourceStatus = 'canceled', deliveryStatus = 'cancelled') {
    const ctx = await setup('confirmed');
    await Order.updateOne(
      { _id: ctx.order._id },
      { $set: { sourceStatus, deliveryStatus, cancellation: { reason: 'x', at: new Date(), source: 'admin' } } },
    );
    return ctx;
  }

  it('asks EasyOrders for "confirmed" first; the order reopens once EasyOrders accepts, with one reactivated email', async () => {
    const calls = eoAccepts();
    const { api, order } = await cancelledOrder();
    const res = await reopen(api, order);
    expect(res.status).toBe(200);
    expect(res.body.reopen).toBe('done');
    expect(res.body.order.deliveryStatus).toBe('new');
    expect(res.body.order.sourceStatus).toBe('confirmed');
    expect(res.body.order.reopenPending).toBeUndefined();
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { status: 'confirmed' } });
    expect(await CustomerEmail.countDocuments({ order: order._id })).toBe(1);
    expect(await CustomerEmail.countDocuments({ order: order._id, status: 'reopened' })).toBe(1);
    const ev = await OrderEvent.findOne({ order: order._id, type: 'order_reopened' }).lean();
    expect(ev.actor.kind).toBe('user');
    expect(ev.reason).toBe('العميل أكد البيانات');
  });

  it('a returned order reopens the same way and loses its return record', async () => {
    eoAccepts();
    const { api, order } = await cancelledOrder('returning_from_delivery', 'returned');
    await Order.updateOne({ _id: order._id }, { $set: { returnInfo: { at: new Date(), reason: 'رفض' } } });
    const res = await reopen(api, order);
    expect(res.body.reopen).toBe('done');
    expect(res.body.order.deliveryStatus).toBe('new');
    expect(res.body.order.returnInfo).toBeUndefined();
  });

  it('when EasyOrders refuses, the order stays cancelled and the admin is told', async () => {
    enableEasyOrdersApi();
    mockEasyOrders(() => ({ status: 400, body: { message: 'invalid status transition' } }));
    const { api, order } = await cancelledOrder();
    const res = await reopen(api, order);
    expect(res.status).toBe(200);
    expect(res.body.reopen).toBe('failed');
    const fresh = await Order.findById(order._id).lean();
    expect(fresh.deliveryStatus).toBe('cancelled');
    expect(fresh.sourceStatus).toBe('canceled');
    expect(fresh.reopenPending).toBeUndefined();
    expect(await OrderEvent.countDocuments({ order: order._id, type: 'order_reopen_failed' })).toBe(1);
    expect(await CustomerEmail.countDocuments({ order: order._id })).toBe(0);
  });

  it('while EasyOrders is down the reopen waits (no second request), then finishes from the queue', async () => {
    enableEasyOrdersApi();
    let up = false;
    mockEasyOrders((call) => {
      if (!up) return { status: 503, body: {} };
      if (call.method === 'GET') return { status: 200, body: { id: 'x', status: 'canceled' } };
      return { status: 200, body: {} };
    });
    const { api, order } = await cancelledOrder();
    const res = await reopen(api, order);
    expect(res.body.reopen).toBe('pending');
    expect((await Order.findById(order._id).lean()).deliveryStatus).toBe('cancelled');
    expect((await reopen(api, order)).status).toBe(409);
    expect(await SyncOperation.countDocuments({ order: order._id })).toBe(1);

    up = true;
    await forceDue();
    await processDueOperations();
    const fresh = await Order.findById(order._id).lean();
    expect(fresh.deliveryStatus).toBe('new');
    expect(fresh.sourceStatus).toBe('confirmed');
    expect(fresh.reopenPending).toBeUndefined();
    expect(await CustomerEmail.countDocuments({ order: order._id, status: 'reopened' })).toBe(1);
  });

  it('a cancel still on its way to EasyOrders: the reopen queues behind it, so EasyOrders ends "confirmed" (no new mismatch)', async () => {
    enableEasyOrdersApi();
    let up = false;
    const calls = mockEasyOrders((call) => {
      if (!up) return { status: 503, body: {} };
      if (call.method === 'GET') return { status: 200, body: { id: 'x', status: 'confirmed' } };
      return { status: 200, body: {} };
    });
    const admin = await createUser('admin');
    const courier = await createUser('courier');
    const api = await loginAs(admin);
    const order = await createAssignedOrder(courier, admin, { status: 'confirmed', email: 'customer@example.com' });
    const cancel = await api.patch(`/api/admin/orders/${order._id}/status`, { status: 'cancelled', reason: 'طلب العميل' });
    expect(cancel.body.order.deliveryStatus).toBe('cancelled');
    expect(cancel.body.order.sourceStatus).toBe('confirmed'); // EasyOrders not reached yet

    const res = await reopen(api, order);
    expect(res.body.reopen).toBe('pending');
    expect((await Order.findById(order._id).lean()).deliveryStatus).toBe('cancelled');

    up = true;
    await forceDue();
    await processDueOperations();
    const fresh = await Order.findById(order._id).lean();
    expect(fresh.sourceStatus).toBe('confirmed');
    expect(fresh.deliveryStatus).toBe('new');
    const patches = calls.filter((c) => c.method === 'PATCH' && c.body).map((c) => c.body.status);
    expect(patches.slice(-2)).toEqual(['canceled', 'confirmed']);
  });

  it('cancelled here only (EasyOrders still confirmed): reopens at once, nothing sent', async () => {
    const calls = eoAccepts();
    const { api, order } = await cancelledOrder('confirmed');
    const res = await reopen(api, order);
    expect(res.body.reopen).toBe('done');
    expect(res.body.order.deliveryStatus).toBe('new');
    expect(calls).toHaveLength(0);
    expect(await CustomerEmail.countDocuments({ order: order._id })).toBe(0);
  });

  it('after a failed attempt: back to "new" and EasyOrders "ready to ship", with no customer email', async () => {
    const calls = eoAccepts();
    const admin = await createUser('admin');
    const courier = await createUser('courier');
    const api = await loginAs(admin);
    const order = await createAssignedOrder(courier, admin, { status: 'in_delivery' }, 'failed');
    const res = await reopen(api, order);
    expect(res.status).toBe(200);
    expect(res.body.order.deliveryStatus).toBe('new');
    expect(res.body.order.assignedTo).toBeNull();
    expect(res.body.order.sourceStatus).toBe('waiting_for_pickup');
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { status: 'waiting_for_pickup' } });
    expect(await CustomerEmail.countDocuments({ order: order._id })).toBe(0);
  });

  it('bulk reopen is capped at 20 orders (each may send one EasyOrders request)', async () => {
    const { api } = await setup('pending');
    const ids = Array.from({ length: 21 }, () => '0123456789abcdef01234567');
    expect((await api.post('/api/admin/orders/bulk', { action: 'reopen', ids, reason: 'سبب كافٍ' })).status).toBe(400);
  });
});
