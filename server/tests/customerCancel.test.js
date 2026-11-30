import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Order, OrderEvent, SyncOperation } from '../src/models/index.js';
import { setMailTransport } from '../src/services/mailService.js';
import { cancelDecision } from '../src/services/customerCancelService.js';
import { createOrder, createUser, enableEasyOrdersApi, getTestApp, loginAs, mockEasyOrders } from './helpers.js';

const STOREFRONT = 'https://solita.myeasyorders.com';
const UUID = () => crypto.randomUUID();
let ip = 0;

function cancel(body, origin = STOREFRONT) {
  ip += 1;
  return request(getTestApp())
    .post('/api/public/order-cancel')
    .set('Origin', origin)
    .set('X-Forwarded-For', `10.7.${Math.floor(ip / 250)}.${(ip % 250) + 1}`)
    .set('Content-Type', 'text/plain;charset=utf-8')
    .send(JSON.stringify(body));
}

/** EasyOrders answers GET with the given order and accepts PATCH. Returns the recorded calls. */
function easyOrders(remote) {
  enableEasyOrdersApi();
  return mockEasyOrders((call) => {
    if (call.method === 'GET') return remote ? { status: 200, body: remote } : { status: 404, body: {} };
    return { status: 200, body: {} };
  });
}

const sent = [];
beforeEach(() => {
  sent.length = 0;
  setMailTransport({ sendMail: async (m) => sent.push(m) });
});
afterEach(() => setMailTransport(null));

describe('cancelDecision (pure)', () => {
  const local = { deliveryStatus: 'new', labels: {} };
  it('follows the owner rules', () => {
    expect(cancelDecision({ status: 'canceled' }, local)).toEqual({ done: true });
    expect(cancelDecision({ status: 'paid', paymentMethod: 'cod' }, local)).toEqual({ mode: 'request' });
    expect(cancelDecision({ status: 'in_delivery', paymentMethod: 'cod' }, local)).toEqual({ mode: 'late' });
    expect(cancelDecision({ status: 'confirmed', paymentMethod: 'card' }, local)).toEqual({ mode: 'request' });
    expect(cancelDecision({ status: 'confirmed', paymentMethod: 'cod' }, { deliveryStatus: 'assigned' })).toEqual({ mode: 'request' });
    expect(cancelDecision({ status: 'confirmed', paymentMethod: 'cod' }, { deliveryStatus: 'new', labels: { printedAt: new Date() } })).toEqual({ mode: 'request' });
    expect(cancelDecision({ status: 'confirmed', paymentMethod: 'cod' }, { deliveryStatus: 'out_for_delivery' })).toEqual({ mode: 'late' });
    expect(cancelDecision({ status: 'processing', paymentMethod: 'COD' }, local)).toEqual({});
  });
});

describe('POST /api/public/order-cancel', () => {
  it('only accepts the storefront origin and a strict body', async () => {
    expect((await cancel({ act: 'cancelOrder', id: UUID() }, 'https://evil.example')).status).toBe(403);
    expect((await cancel({ act: 'cancelOrder', id: 'not-a-uuid' })).status).toBe(400);
    expect((await cancel({ act: 'cancelOrder', id: UUID(), extra: 1 })).status).toBe(400);
    expect((await cancel({ act: 'deleteEverything', id: UUID() })).status).toBe(400);
  });

  it('cancels a cash-on-delivery order before shipping, pushes it to EasyOrders and tells the owner', async () => {
    const id = UUID();
    const order = await createOrder({ id, status: 'confirmed' });
    const calls = easyOrders({ id, status: 'confirmed', payment_method: 'cod', full_name: 'عميل اختبار' });
    const res = await cancel({ act: 'cancelOrder', id });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    const after = await Order.findById(order._id).lean();
    expect(after.deliveryStatus).toBe('cancelled');
    expect(after.cancellation.source).toBe('customer');
    expect(calls.some((c) => c.method === 'PATCH' && c.body.status === 'canceled')).toBe(true);
    expect((await SyncOperation.findOne({ order: order._id })).state).toBe('succeeded');
    expect(await OrderEvent.exists({ order: order._id, type: 'order_cancelled' })).toBeTruthy();
    // A second press answers ok without a second push.
    const again = await cancel({ act: 'cancelOrder', id });
    expect(again.body).toEqual({ ok: true });
    expect(await SyncOperation.countDocuments({ order: order._id })).toBe(1);
  });

  it('never cancels directly what the owner must decide, and never trusts the site status', async () => {
    const id = UUID();
    const order = await createOrder({ id, status: 'confirmed' });
    // EasyOrders says paid online, whatever the site sent.
    easyOrders({ id, status: 'paid', payment_method: 'card' });
    expect((await cancel({ act: 'cancelOrder', id })).body).toEqual({ ok: false, mode: 'request' });
    easyOrders({ id, status: 'in_delivery', payment_method: 'cod' });
    expect((await cancel({ act: 'cancelOrder', id })).body).toEqual({ ok: false, mode: 'late' });
    expect((await Order.findById(order._id)).deliveryStatus).toBe('new');
  });

  it('answers an unknown order exactly like one that needs a request, and stores nothing', async () => {
    const calls = easyOrders(null);
    const id = UUID();
    expect((await cancel({ act: 'cancelOrder', id })).body).toEqual({ ok: false, mode: 'request' });
    // A random id never costs an EasyOrders read on the direct path.
    expect(calls).toHaveLength(0);
    expect((await cancel({ api: 'cancelRequest', id, sid: '', s: 'pending' })).body).toEqual({ ok: true });
    expect(await OrderEvent.countDocuments({ type: 'cancel_requested' })).toBe(0);
  });

  it('stores one cancel request per order, refuses late ones, and never returns personal data', async () => {
    const id = UUID();
    const order = await createOrder({ id, status: 'paid', payment_method: 'card' });
    const first = await cancel({ api: 'cancelRequest', id, sid: 7, s: 'pending' });
    expect(first.body).toEqual({ ok: true });
    await cancel({ api: 'cancelRequest', id });
    const after = await Order.findById(order._id).lean();
    expect(after.cancelRequest.at).toBeTruthy();
    expect(after.cancelRequest.sourceStatus).toBe('paid');
    expect(await OrderEvent.countDocuments({ order: order._id, type: 'cancel_requested' })).toBe(1);
    expect(JSON.stringify(first.body)).not.toMatch(/عميل|111|شارع/);

    const lateId = UUID();
    const late = await createOrder({ id: lateId, status: 'in_delivery' });
    expect((await cancel({ api: 'cancelRequest', id: lateId })).body).toEqual({ ok: false, late: true });
    expect((await Order.findById(late._id)).cancelRequest?.at).toBeFalsy();
  });

  it('lets the administrator close a request; a moderator without the status grant cannot', async () => {
    const id = UUID();
    const order = await createOrder({ id, status: 'confirmed' });
    await cancel({ api: 'cancelRequest', id });
    const moderator = await createUser('moderator', { permissions: { sections: { orders: 'edit' } } });
    const modApi = await loginAs(moderator);
    expect((await modApi.post(`/api/admin/orders/${order._id}/cancel-request/dismiss`)).status).toBe(403);

    const admin = await createUser('admin');
    const api = await loginAs(admin);
    const res = await api.post(`/api/admin/orders/${order._id}/cancel-request/dismiss`);
    expect(res.status).toBe(200);
    expect(res.body.order.cancelRequest.resolution).toBe('dismissed');
    expect((await api.post(`/api/admin/orders/${order._id}/cancel-request/dismiss`)).status).toBe(404);
  });
});
