import crypto from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CustomerEmail, IntegrationState, Notification, Order, OrderEdit, StaffActivity, SyncOperation } from '../src/models/index.js';
import { resetConfig } from '../src/config/env.js';
import { setFetchImplementation } from '../src/integrations/easyorders/client.js';
import { demoEasyOrders } from '../src/integrations/easyorders/demo.js';
import { normalizeEasyOrdersOrder } from '../src/integrations/easyorders/normalize.js';
import { demoProducts, demoTaken, setCatalogSource } from '../src/services/catalogService.js';
import { buildEditEmail } from '../src/services/customerEmailService.js';
import { flagPaidCancellations } from '../src/services/orderMoneyService.js';
import { resumeEdits } from '../src/services/orderReplaceService.js';
import { runNoticeUpkeep } from '../src/services/noticeUpkeepService.js';
import { setShippingFees } from '../src/services/shippingFeeService.js';
import { applySourceStatusChange, upsertOrderFromSource } from '../src/services/sourceOrderService.js';
import { adminUser, createUser, enableEasyOrdersApi, getTestApp, loginAs, stepUp } from './helpers.js';

// Phase 4. EasyOrders is played by the demo stand-in: units leave the stock when an order
// is created and come back only when it is cancelled, as measured on the real store.

const STOREFRONT = 'https://solita.myeasyorders.com';
const SHOE = 'demo-product-0'; // 1250
const SANDAL = 'demo-product-1'; // 650
const v = (price, size) => `demo-variant-${price}-${size}`;
const key = () => crypto.randomUUID();
const PHONE = '01112223333';

let calls;
let fault; // (call) => Response | throw | undefined
let admin;
let api;

beforeEach(async () => {
  enableEasyOrdersApi();
  process.env.CUSTOMER_EMAILS_MODE = 'test';
  resetConfig();
  demoTaken.clear();
  calls = [];
  fault = null;
  setCatalogSource(async () => demoProducts());
  setFetchImplementation(async (url, init) => {
    const call = { method: init.method, path: new URL(url).pathname.replace('/api/v1/external-apps', ''), body: init.body ? JSON.parse(init.body) : null };
    calls.push(call);
    return (await fault?.(call, () => demoEasyOrders(url, init))) ?? demoEasyOrders(url, init);
  });
  await setShippingFees([{ government: 'القاهرة', fee: 5000 }, { government: 'الإسكندرية', fee: 6500 }]);
  admin = await adminUser();
  api = await loginAs(admin);
});
afterEach(() => {
  setCatalogSource(null);
  delete process.env.CUSTOMER_EMAILS_MODE;
  delete process.env.EASYORDERS_API_KEY;
  resetConfig();
});

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const posts = () => calls.filter((c) => c.method === 'POST' && c.path === '/orders');
const taken = (size) => demoTaken.get(v(1250, size)) || 0;

const newOrder = (over = {}) => ({
  key: key(), channel: 'instagram', payment: 'cod', items: [{ productId: SHOE, variantId: v(1250, 41), quantity: 1 }],
  customer: { name: 'عميل اختبار', phone: PHONE, government: 'القاهرة', address: '10 شارع الاختبار', email: 'c@example.com' }, ...over,
});
async function written(over) {
  const res = await api.post('/api/admin/orders', newOrder(over));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return Order.findById(res.body.orderId).lean();
}
const read = (id) => Order.findById(id).lean();
const edit = (order, body, who = api) => who.post(`/api/admin/orders/${order._id}/edit`, { key: key(), rev: order.editRev || 0, ...body });
async function replace(order, items, body = {}, who = api) {
  await stepUp(who, 'editOrderProducts');
  return who.post(`/api/admin/orders/${order._id}/replace`, { key: key(), rev: order.editRev || 0, items, ...body });
}
const size = (n, quantity = 1) => [{ productId: SHOE, variantId: v(1250, n), quantity }];
async function staff(fields = ['customerPhone'], dangerous = []) {
  return loginAs(await createUser('moderator', { status: 'active', permissions: { sections: { orders: 'edit' }, dangerous, fields: fields.map((k) => ({ key: k })) } }));
}
/** Printed, assigned and picked up, on its way. */
async function onRoad(order) {
  const courier = await createUser('courier');
  await Order.updateOne({ _id: order._id }, { $set: { assignedTo: courier._id, deliveryStatus: 'out_for_delivery', 'labels.printedAt': new Date(), 'labels.total': 1, 'labels.signature': 'x', parcels: [{ n: 1, content: 'x', pickedUpAt: new Date(), pickedUpBy: courier._id }] } });
  return { courier, app: await loginAs(courier) };
}

describe('a manual order', () => {
  it('tells the administrator when a teammate writes one, and not about his own', async () => {
    const who = await staff();
    const res = await who.post('/api/admin/orders', newOrder());
    expect(res.status).toBeLessThan(300);
    const notices = await Notification.find({ type: 'manual_order' }).lean();
    expect(notices).toHaveLength(1);
    expect(String(notices[0].user)).toBe(String(admin._id));
    expect(notices[0].push.title).toContain('طلب يدوي جديد');
    expect(notices[0].push.silent).toBe(false);

    await written({ confirmWarnings: true });
    expect(await Notification.countDocuments({ type: 'manual_order' })).toBe(1);
  });

  it('is created in EasyOrders, stored at once with its source, and pressing twice makes one', async () => {
    const body = newOrder({ customer: { ...newOrder().customer, notes: 'الدور التالت', alternativePhone: '01022223333' } });
    const first = await api.post('/api/admin/orders', body);
    const again = await api.post('/api/admin/orders', body);
    expect(first.body).toMatchObject({ state: 'done', kind: 'create' });
    expect(again.body.orderId).toBe(first.body.orderId);
    expect(posts()).toHaveLength(1);
    expect(posts()[0].body).toMatchObject({ payment_method: 'cod', shipping_cost: 50, government: 'القاهرة', products: [{ product_id: SHOE, variant_id: v(1250, 41), quantity: 1, price: 1250 }] });
    expect(posts()[0].body.total_cost).toBeUndefined();

    const order = await read(first.body.orderId);
    expect(order).toMatchObject({ channel: 'instagram', totalAmount: 130000, shippingFee: 5000, sourceStatus: 'pending', deliveryStatus: 'new' });
    expect(order.customer).toMatchObject({ notes: 'الدور التالت', alternativePhone: '01022223333' });
    expect(order.cod.expectedAmount).toBe(130000);
    expect(taken(41)).toBe(1);
    expect(await Notification.countDocuments({ type: { $in: ['new_order', 'big_order', 'risky_order'] }, order: order._id })).toBe(0);

    const line = await StaffActivity.findOne({ action: 'order.created' }).lean();
    expect(line.sentence).toContain('انستجرام');
    expect(JSON.stringify(line)).not.toContain('0111');
    const list = await api.get('/api/admin/orders?channel=instagram');
    expect(list.body.items).toHaveLength(1);
    expect((await api.get('/api/admin/orders?channel=site')).body.items).toHaveLength(0);
  });

  it('warns about an open order with the same number, and goes on when told to', async () => {
    await written();
    const res = await api.post('/api/admin/orders', newOrder());
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'CUSTOMER_WARNING', details: { blacklisted: false } });
    expect(res.body.error.details.open).toHaveLength(1);
    expect(posts()).toHaveLength(1);
    expect((await api.post('/api/admin/orders', newOrder({ confirmWarnings: true }))).status).toBe(200);
  });

  it('paid by transfer: marked paid, nothing to collect, and the discount belongs to the administrator', async () => {
    const order = await written({ payment: 'transfer', manualDiscount: { amount: 100, reason: 'عميل قديم' } });
    expect(order).toMatchObject({ paymentStatus: 'paid', sourceStatus: 'paid', totalAmount: 120000, prepaidAmount: 120000, manualDiscount: 10000 });
    expect(order.cod.expectedAmount).toBe(0);
    expect(posts()[0].body).toMatchObject({ payment_method: 'transfer_receipt', total_cost: 1200 });
    const who = await staff();
    expect((await who.post('/api/admin/orders', newOrder({ confirmWarnings: true, manualDiscount: { amount: 100, reason: 'س' } }))).status).toBe(403);
    expect((await (await staff([])).post('/api/admin/orders', newOrder())).status).toBe(403);
  });

  it('refuses a size that is gone and a governorate without a fee, before EasyOrders is asked', async () => {
    const gone = await api.post('/api/admin/orders', newOrder({ items: size(44) }));
    expect(gone.body.error.code).toBe('OUT_OF_STOCK');
    const far = await api.post('/api/admin/orders', newOrder({ customer: { ...newOrder().customer, government: 'أسوان' } }));
    expect(far.body.error.code).toBe('SHIPPING_FEE_MISSING');
    expect(posts()).toHaveLength(0);
  });

  it('says clearly when the key may not create orders', async () => {
    fault = (c) => (c.path === '/orders' ? reply(403, { message: 'forbidden' }) : undefined);
    const res = await api.post('/api/admin/orders', newOrder());
    expect(res.body).toMatchObject({ state: 'failed' });
    expect(res.body.error).toContain('صلاحية');
    expect(await Order.countDocuments()).toBe(0);
  });

  it('an answer that never comes is not sent again: the poll finds the order and the cron finishes it', async () => {
    let made;
    fault = async (c, go) => {
      if (c.path !== '/orders') return undefined;
      made = (await (await go()).json()).id;
      throw new Error('socket hang up');
    };
    const res = await api.post('/api/admin/orders', newOrder());
    expect(res.body.state).toBe('running');
    fault = null;
    const row = await OrderEdit.findOne().lean();
    const raw = await (await demoEasyOrders(`https://x.test/api/v1/external-apps/orders/${made}`, { method: 'GET' })).json();
    await upsertOrderFromSource(normalizeEasyOrdersOrder(raw), { via: 'poll' });
    await OrderEdit.updateOne({ _id: row._id }, { $set: { lockedUntil: new Date(0) } });
    expect(await resumeEdits()).toMatchObject({ finished: 1 });
    expect(posts()).toHaveLength(1);
    expect(await Order.findOne().lean()).toMatchObject({ channel: 'instagram' });
  });

  it('is sent again only after a later poll looked and did not find it', async () => {
    fault = (c) => {
      if (c.path === '/orders') throw new Error('socket hang up');
    };
    await api.post('/api/admin/orders', newOrder());
    const due = (at) => OrderEdit.updateOne({}, { $set: { lockedUntil: new Date(0), triedAt: at } });
    fault = null;
    await due(new Date());
    expect(await resumeEdits()).toMatchObject({ waiting: 1 });
    expect(posts()).toHaveLength(1);
    await IntegrationState.create({ key: 'easyorders_poll', lastOkAt: new Date() });
    await due(new Date(Date.now() - 5 * 60_000));
    expect(await resumeEdits()).toMatchObject({ finished: 1 });
    expect(posts()).toHaveLength(2);
    expect(await Order.countDocuments()).toBe(1);
  });
});

describe('an edit that keeps the number', () => {
  it('changes the address, works the shipping out again, and a later read from EasyOrders does not undo it', async () => {
    const order = await written();
    const body = { customer: { government: 'الإسكندرية', address: '5 شارع جديد' } };
    const preview = await api.post(`/api/admin/orders/${order._id}/edit/preview`, { rev: 0, ...body });
    expect(preview.body).toMatchObject({ replace: false, total: 131500 });
    const res = await edit(order, body);
    expect(res.body.state).toBe('done');
    expect(res.body.changes.map((c) => c.field)).toEqual(['government', 'address', 'shipping', 'total']);
    const after = await read(order._id);
    expect(after).toMatchObject({ easyOrdersShortId: order.easyOrdersShortId, shippingFee: 6500, totalAmount: 131500, editRev: 1 });
    expect(after.cod.expectedAmount).toBe(131500);

    const raw = await (await demoEasyOrders(`https://x.test/api/v1/external-apps/orders/${order.easyOrdersId}`, { method: 'GET' })).json();
    await upsertOrderFromSource(normalizeEasyOrdersOrder({ ...raw, updated_at: new Date().toISOString(), status: 'confirmed' }), { via: 'poll' });
    expect(await read(order._id)).toMatchObject({ sourceStatus: 'confirmed', totalAmount: 131500, customer: { address: '5 شارع جديد' }, cod: { expectedAmount: 131500 } });

    const note = calls.find((c) => c.path === '/order-notes');
    expect(note.body).toMatchObject({ type: 'private', order_id: order.easyOrdersId });
    expect(await CustomerEmail.countDocuments({ status: 'edited' })).toBe(1);
    const detail = await api.get(`/api/admin/orders/${order._id}`);
    expect(detail.body.edits[0]).toMatchObject({ kind: 'edit', state: 'done', note: 'synced' });
  });

  it('refuses to save over somebody else’s edit, and saves one press once', async () => {
    const order = await written();
    const body = { key: key(), rev: 0, customer: { name: 'اسم جديد' } };
    const url = `/api/admin/orders/${order._id}/edit`;
    await api.post(url, body);
    expect((await api.post(url, body)).body.state).toBe('done');
    expect((await read(order._id)).editRev).toBe(1);
    expect((await edit(order, { customer: { name: 'اسم تاني' } })).body.error.code).toBe('EDIT_STALE');
    expect((await api.post(url, { key: key(), rev: 1, customer: { name: 'اسم جديد' } })).body.error.code).toBe('NOTHING_CHANGED');
  });

  it('a discount is the administrator’s only, needs a reason, and is logged as sensitive', async () => {
    const order = await written();
    const money = { manualDiscount: { amount: 100, reason: 'تأخير' } };
    expect((await edit(order, money, await staff())).status).toBe(403);
    expect((await edit(order, { manualDiscount: { amount: 100 } })).status).toBe(400);
    expect((await edit(order, money)).status).toBe(200);
    expect(await read(order._id)).toMatchObject({ totalAmount: 120000, discount: 10000, manualDiscount: 10000 });
    expect(await StaffActivity.findOne({ action: 'order.edited' }).lean()).toMatchObject({ severity: 'danger', before: { total: '1300 ج.م' }, after: { total: '1200 ج.م' } });
    expect((await edit(await read(order._id), { manualDiscount: { amount: 0 } })).status).toBe(200);
    expect(await read(order._id)).toMatchObject({ totalAmount: 130000, discount: 0 });
  });

  it('hides numbers from a viewer without the grant, in the log and in the activity line', async () => {
    const order = await written();
    const who = await staff([]);
    expect((await edit(order, { customer: { phone: '01233334444' } }, who)).status).toBe(200);
    const text = JSON.stringify((await who.get(`/api/admin/orders/${order._id}`)).body);
    expect(text).not.toMatch(/0111222|0123333/);
    expect(JSON.stringify(await StaffActivity.find().lean())).not.toMatch(/0111222|0123333/);
    expect((await read(order._id)).customer.phoneNormalized).toBe('01233334444');
  });

  it('printed: a new label is needed. With the courier: he confirms before he can record anything', async () => {
    const order = await written();
    await Order.updateOne({ _id: order._id }, { $set: { 'labels.printedAt': new Date(), 'labels.signature': 'x' } });
    await edit(order, { customer: { address: '5 شارع جديد' } });
    expect((await read(order._id)).labels.needsReprint).toBe(true);

    const second = await written({ confirmWarnings: true });
    const { app } = await onRoad(second);
    await edit(second, { customer: { address: '7 شارع جديد', email: 'new@example.com' }, manualDiscount: { amount: 10, reason: 'سبب داخلي' } });
    expect((await read(second._id)).labels.needsReprint).toBe(false);
    const card = (await app.get('/api/courier/orders')).body.items[0];
    expect(card.courierEdit.changes).toEqual([{ field: 'address', from: '10 شارع الاختبار', to: '7 شارع جديد' }, { field: 'total', from: '1300 ج.م', to: '1290 ج.م' }]);
    expect(JSON.stringify(card)).not.toContain('سبب داخلي');
    const report = () => app.post(`/api/courier/orders/${second._id}/delivery-report`, { collectedAmount: 1290, parcelCode: `SOL:${second.easyOrdersShortId}-1/1` });
    expect((await report()).body.error.code).toBe('EDIT_NOT_SEEN');

    await runNoticeUpkeep(new Date(Date.now() + 11 * 60_000));
    expect(await Notification.findOne({ type: 'courier_unseen' }).lean()).toMatchObject({ resolvedAt: null, message: expect.stringContaining('تعديل') });
    expect((await app.post(`/api/courier/orders/${second._id}/edit-seen`)).status).toBe(200);
    expect(await Notification.countDocuments({ type: { $in: ['courier_edit', 'courier_unseen'] }, resolvedAt: null })).toBe(0);
    expect((await report()).status).toBe(201);
    expect((await edit(await read(second._id), { customer: { name: 'اسم تاني' } })).body.error.code).toBe('REVIEW_PENDING');
  });

  it('paid by transfer, then the total moves: owed to the customer when less, collected when more', async () => {
    const order = await written({ payment: 'transfer' });
    await edit(order, { manualDiscount: { amount: 200, reason: 'تعويض' } });
    expect(await read(order._id)).toMatchObject({ refundDue: { amount: 20000, reason: 'edited_paid' }, prepaidAmount: 130000, cod: { expectedAmount: 0 } });
    expect((await api.post(`/api/admin/orders/${order._id}/refund-done`, { note: 'اتحوّل' })).status).toBe(200);
    expect((await read(order._id)).prepaidAmount).toBe(110000);
    await edit(await read(order._id), { manualDiscount: { amount: 0 }, customer: { government: 'الإسكندرية' } });
    expect((await read(order._id)).cod.expectedAmount).toBe(21500);
    expect((await edit(await read(order._id), { payment: 'cod' })).status).toBe(200);
    expect(await read(order._id)).toMatchObject({ paymentStatus: 'unpaid', sourceStatus: 'confirmed', cod: { isCod: true, expectedAmount: 131500 } });
  });

  it('an order paid online keeps its way of paying', async () => {
    const order = await written({ payment: 'transfer' });
    await Order.updateOne({ _id: order._id }, { $set: { paymentMethod: 'kashier' } });
    expect((await edit(order, { payment: 'cod' })).body.error.code).toBe('PAID_ONLINE');
  });
});

describe('products changed', () => {
  it('makes a new order in place of the old one: linked, carried over, one email, stock right', async () => {
    const order = await written();
    await Order.updateOne({ _id: order._id }, { $set: { sourceStatus: 'confirmed', 'customer.notes': 'اتصل قبلها' } });
    const res = await replace(await read(order._id), size(42, 2));
    expect(res.body, JSON.stringify(res.body)).toMatchObject({ state: 'done', kind: 'replace', oldNumber: String(order.easyOrdersShortId) });
    const [old, fresh] = [await read(order._id), await read(res.body.orderId)];
    expect(old).toMatchObject({ deliveryStatus: 'cancelled', sourceStatus: 'canceled', replacedBy: fresh._id });
    expect(old.replacing).toBeUndefined();
    expect(fresh).toMatchObject({ replaces: order._id, channel: 'instagram', sourceStatus: 'confirmed', deliveryStatus: 'new', totalAmount: 255000, customer: { notes: 'اتصل قبلها' } });
    expect([taken(41), taken(42)]).toEqual([0, 2]);
    const emails = await CustomerEmail.find().lean();
    expect(emails.map((e) => [e.status, String(e.order)])).toEqual([['edited', String(fresh._id)]]);
    const history = (await api.get(`/api/admin/orders/${fresh._id}`)).body;
    expect(history.order.replaces.easyOrdersShortId).toBe(order.easyOrdersShortId);
    expect(history.order.customerHistory).toMatchObject({ previous: 0, cancelled: 0 });
    expect((await StaffActivity.findOne({ action: 'order.products_edited' }).lean()).sentence).toContain(String(fresh.easyOrdersShortId));
    await stepUp(api, 'changeOrderStatus');
    expect((await api.patch(`/api/admin/orders/${old._id}/status`, { status: 'new', reason: 'رجوع' })).body.error.code).toBe('ORDER_REPLACED');
  });

  it('needs its own permission, and the plain edit does not take products', async () => {
    const order = await written();
    const who = await staff();
    expect((await who.post(`/api/admin/orders/${order._id}/replace`, { key: key(), rev: 0, items: size(42) })).status).toBe(403);
    expect((await who.post(`/api/admin/orders/${order._id}/edit`, { key: key(), rev: 0, items: size(42) })).status).toBe(400);
    expect((await replace(order, size(42), {}, await staff(['customerPhone'], ['editOrderProducts']))).body.state).toBe('done');
  });

  it('keeps the price the customer agreed on, and today’s price for what is added', async () => {
    const order = await written();
    await Order.updateOne({ _id: order._id }, { $set: { 'items.0.price': 100000, subtotal: 100000, totalAmount: 105000 } });
    const res = await replace(await read(order._id), [...size(43), { productId: SANDAL, variantId: v(650, 42), quantity: 1 }]);
    expect(posts()[1].body.products.map((p) => p.price)).toEqual([1000, 650]);
    expect((await read(res.body.orderId)).totalAmount).toBe(170000);
  });

  it('cancels the old order first when the new one needs its units', async () => {
    const order = await written({ items: size(41, 3) });
    const res = await replace(order, size(41, 5));
    expect(res.body.state).toBe('done');
    expect(taken(41)).toBe(5);
    const steps = calls.map((c) => `${c.method} ${c.path === '/orders' ? 'create' : c.body?.status || ''}`);
    expect(steps.indexOf('PATCH canceled')).toBeLessThan(steps.lastIndexOf('POST create'));
    expect((await replace(await read(res.body.orderId), size(41, 6))).body.error.code).toBe('OUT_OF_STOCK');
  });

  it('puts everything back when EasyOrders refuses, even after the old one was cancelled', async () => {
    const order = await written({ items: size(41, 3) });
    fault = (c) => (c.path === '/orders' ? reply(422, { message: 'Validation failed', errors: [{ field: 'products[0].quantity', message: 'not enough stock' }] }) : undefined);
    const res = await replace(order, size(41, 5));
    expect(res.body).toMatchObject({ state: 'failed', orderId: String(order._id) });
    const after = await read(order._id);
    expect(after).toMatchObject({ deliveryStatus: 'new', sourceStatus: 'pending' });
    expect(after.replacing).toBeUndefined();
    expect(taken(41)).toBe(3);
    expect(await CustomerEmail.countDocuments()).toBe(0);
  });

  it('while EasyOrders is silent the order is locked, and a «canceled» from there does not close it', async () => {
    const order = await written();
    fault = (c) => {
      if (c.path === '/orders') throw new Error('timeout');
    };
    expect((await replace(order, size(42))).body.state).toBe('running');
    const locked = await read(order._id);
    await applySourceStatusChange(locked, 'canceled', { via: 'webhook' });
    expect((await read(order._id)).deliveryStatus).toBe('new');
    expect((await edit(locked, { customer: { name: 'اسم تاني' } })).body.error.code).toBe('EDIT_IN_PROGRESS');
    const courier = await createUser('courier');
    expect((await api.patch(`/api/admin/orders/${order._id}/assignment`, { courierId: String(courier._id) })).body.error.code).toBe('EDIT_IN_PROGRESS');
  });

  it('paid: the payment moves to the new order, and no refund is asked for the old one', async () => {
    const order = await written({ payment: 'transfer' });
    const res = await replace(order, [{ productId: SANDAL, variantId: v(650, 42), quantity: 1 }]);
    const fresh = await read(res.body.orderId);
    expect(fresh).toMatchObject({ paymentStatus: 'paid', sourceStatus: 'paid', totalAmount: 70000, prepaidAmount: 130000, refundDue: { amount: 60000, reason: 'edited_paid' } });
    await flagPaidCancellations();
    expect((await read(order._id)).refundDue?.at).toBeFalsy();
  });

  it('with the courier: he is told to stop, and the old label is refused', async () => {
    const order = await written();
    const { app } = await onRoad(order);
    await replace(await read(order._id), size(42));
    expect(await Notification.countDocuments({ type: 'courier_stop', resolvedAt: null })).toBe(1);
    expect((await app.post('/api/courier/scan', { code: `SOL:${order.easyOrdersShortId}-1/1` })).body.kind).toBe('block');
  });

  it('a coupon is sent again and worked out by EasyOrders; our own discount comes off after it', async () => {
    const order = await written();
    await Order.updateOne({ _id: order._id }, { $set: { couponCode: 'abc10', couponDiscount: 12500, discount: 12500, totalAmount: 117500 } });
    const res = await replace(await read(order._id), size(42, 2), { manualDiscount: { amount: 50, reason: 'تعويض' } });
    expect(posts()[1].body.coupon_codes).toEqual(['abc10']);
    expect(posts()[1].body.total_cost).toBeUndefined();
    expect(await read(res.body.orderId)).toMatchObject({ couponDiscount: 25000, discount: 30000, totalAmount: 225000, manualDiscount: 5000 });
  });
});

describe('«طلب تعديل» on the tracking page', () => {
  let ip = 0;
  const ask = (body) => request(getTestApp()).post('/api/public/order-edit').set('Origin', STOREFRONT).set('X-Forwarded-For', `10.9.0.${(ip += 1)}`).send(body);

  it('one open request; the staff save an edit or refuse with a reason the customer gets', async () => {
    const order = await written();
    const id = order.easyOrdersId;
    expect((await ask({ act: 'state', id })).body).toMatchObject({ ok: true, can: true });
    expect((await ask({ act: 'send', id, kind: 'size', text: 'مقاس 42 بدل 41، رقمي 01112223333' })).body).toEqual({ ok: true });
    await ask({ act: 'send', id, kind: 'other', text: 'مرة تانية' });
    expect((await read(order._id)).editRequest).toMatchObject({ kind: 'size' });
    expect((await ask({ act: 'state', id })).body).toMatchObject({ can: false, waiting: true });
    expect(await Notification.countDocuments({ type: 'edit_request' })).toBe(1);
    expect((await api.get('/api/admin/overview')).body.stats.orders.editRequests).toBe(1);
    const seen = (await (await staff([])).get(`/api/admin/orders/${order._id}`)).body.order.editRequest.text;
    expect(seen).toBe('مقاس 42 بدل 41، رقمي [رقم]');

    const reject = () => api.post(`/api/admin/orders/${order._id}/edit-request/reject`, { answer: 'المقاس غير متاح' });
    expect((await reject()).status).toBe(200);
    expect((await reject()).status).toBe(409);
    expect((await ask({ act: 'state', id })).body).toMatchObject({ can: true, result: 'rejected', answer: 'المقاس غير متاح' });
    expect(await CustomerEmail.countDocuments({ status: 'edit_rejected' })).toBe(1);

    await ask({ act: 'send', id, kind: 'size', text: 'مقاس 42' });
    const res = await replace(await read(order._id), size(42));
    const fresh = await read(res.body.orderId);
    expect((await read(order._id)).editRequest.resolution).toBe('done');
    expect((await ask({ act: 'state', id })).body).toEqual({ ok: true, can: false, movedTo: fresh.easyOrdersId, number: String(fresh.easyOrdersShortId) });
  });

  it('says nothing about an unknown order, and stops when the parcel is out', async () => {
    const id = crypto.randomUUID();
    expect((await ask({ act: 'state', id })).body).toEqual({ ok: true, can: false });
    expect((await ask({ act: 'send', id, kind: 'size', text: 'مقاس 42' })).body).toEqual({ ok: false, late: true });
    const order = await written();
    await onRoad(order);
    expect((await ask({ act: 'state', id: order.easyOrdersId })).body).toMatchObject({ can: false, waiting: false });
  });
});

describe('details', () => {
  it('the email names what changed, never the values of the address or numbers, and escapes', () => {
    const order = { easyOrdersId: 'x', easyOrdersShortId: 9, totalAmount: 100000, customer: { name: '<b>' } };
    const mail = buildEditEmail(order, { changes: [{ field: 'address', from: 'قديم', to: 'سري' }, { field: 'items', from: '', to: 'حذاء <i>' }] }, { oldNumber: '8' });
    expect(mail.text).toContain('العنوان');
    expect(mail.text).toContain('الطلب السابق: 8');
    expect(mail.text).not.toContain('سري');
    expect(mail.html).not.toMatch(/<b>|<i>/);
  });

  it('only the administrator sets the shipping fees', async () => {
    const fees = [{ government: 'أسوان', fee: 90 }];
    expect((await (await staff()).patch('/api/admin/shipping-fees', { fees })).status).toBe(403);
    const res = await api.patch('/api/admin/shipping-fees', { fees });
    expect(res.body.items).toHaveLength(27);
    expect(res.body.items.find((i) => i.government === 'أسوان').fee).toBe(9000);
  });

  it('every sync operation of a replacement stays silent for the customer', async () => {
    const order = await written();
    await replace(order, size(42));
    expect(await SyncOperation.distinct('emailKind')).toEqual(['none']);
  });
});
