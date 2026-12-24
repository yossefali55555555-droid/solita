import mongoose from 'mongoose';
import { afterEach, describe, expect, it } from 'vitest';
import { CouponAssignment, CourierVisit, DeliveryReview, Order, OrderPhoto } from '../src/models/index.js';
import { setBlobAdapter } from '../src/services/blobService.js';
import { courierPosition } from '../src/services/courierLedgerService.js';
import { getProfitSummary } from '../src/services/financeService.js';
import { returnedValue } from '../src/services/partialDeliveryService.js';
import { sweepOrderPhotos } from '../src/services/orderPhotoService.js';
import { adminUser, createAssignedOrder, createUser, loginAs } from './helpers.js';

// Phase 1a feature 2 (part 2): partial delivery with a defect photo, and net sales.
// Default here: 3 × 500 + 50 shipping = 1,550 EGP cash on delivery, three parcels picked up.

const DAY = 24 * 60 * 60 * 1000;
const webp = () => Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(100, 1)]);

let files;
function fakeBlob() {
  files = new Map();
  setBlobAdapter({
    put: async (p, b, type) => files.set(p, { b, type }),
    get: async (p) => (files.has(p) ? { stream: new Blob([files.get(p).b]).stream(), contentType: files.get(p).type } : null),
    del: async (ps) => ps.forEach((p) => files.delete(p)),
  });
}
afterEach(() => setBlobAdapter(null));

const threeShoes = (extra = {}) => ({
  cost: 1500,
  total_cost: 1550,
  cart_items: [{ id: 'ci-1', product_id: 'p-1', variant_id: 'v-1', price: 500, quantity: 3, product: { name: 'حذاء', price: 500, sku: 'SKU-1' } }],
  ...extra,
});

async function setup(overrides = {}) {
  const admin = await adminUser();
  const courier = await createUser('courier');
  const order = await createAssignedOrder(courier, admin, threeShoes(overrides), 'out_for_delivery');
  const total = order.items.reduce((s, i) => s + i.quantity, 0);
  const now = new Date();
  await Order.updateOne(
    { _id: order._id },
    {
      $set: {
        labels: { printedAt: now, total },
        parcels: Array.from({ length: total }, (_, i) => ({ n: i + 1, content: 'حذاء', pickedUpAt: now, pickedUpBy: courier._id })),
      },
    },
  );
  const fresh = await Order.findById(order._id).lean();
  const code = (n) => `SOL:${fresh.easyOrdersShortId || fresh.easyOrdersId}-${n}/${total}`;
  return { admin, courier, order: fresh, code, courierApi: await loginAs(courier), adminApi: await loginAs(admin) };
}

const report = (api, order, body) => api.post(`/api/courier/orders/${order._id}/delivery-report`, body);

describe('returned value', () => {
  const order = { items: [{ price: 100000, quantity: 3 }], discount: 30000 };
  it('percentage coupon: the returned shoe takes its share of the discount', () => {
    expect(returnedValue(order, [3], 'percentage')).toBe(90000);
    expect(returnedValue(order, [3], 'unknown')).toBe(90000);
  });
  it('fixed coupon or no discount: the full price comes off', () => {
    expect(returnedValue(order, [3], 'fixed')).toBe(100000);
    expect(returnedValue({ items: [{ price: 50000, quantity: 2 }] }, [1], 'none')).toBe(50000);
  });
});

describe('partial delivery: courier', () => {
  it('size: shows the new amount, sends the report, one paid «partial» visit; nothing changes before approval', async () => {
    const { order, courier, code, courierApi } = await setup();
    const prev = await courierApi.get(`/api/courier/orders/${order._id}/partial-preview?parcels=3`);
    expect(prev.status).toBe(200);
    expect(prev.body).toMatchObject({ value: 50000, expectedBefore: 155000, expectedAfter: 105000, prepaid: false });

    const res = await report(courierApi, order, { collectedAmount: '1050', parcelCode: code(1), partial: { parcels: [3], reason: 'size' } });
    expect(res.status).toBe(201);
    const review = await DeliveryReview.findById(res.body.review._id).lean();
    expect(review).toMatchObject({ kind: 'partial', returnedParcels: [3], partialReason: 'size', returnedValue: 50000, expectedAmount: 105000, collectedAmount: 105000, couponType: 'none' });
    expect((await CourierVisit.findOne({ courier: courier._id })).kind).toBe('partial');
    const o = await Order.findById(order._id).lean();
    expect(o.amountAdjustments || []).toHaveLength(0);
    expect(o.parcels.every((p) => !p.returnedAt)).toBe(true);
    expect((await courierPosition(courier._id)).balance).toBe(6500 - 105000);
  });

  it('preview works with the `path` parameter the Vercel rewrite adds to every /api query string', async () => {
    const { order, courierApi } = await setup();
    const prev = await courierApi.get(`/api/courier/orders/${order._id}/partial-preview?parcels=3&path=courier&path=orders`);
    expect(prev.status).toBe(200);
    expect(prev.body.expectedAfter).toBe(105000);
  });

  it('refuses: one-parcel orders, all parcels back, a parcel that is not in the order, «other» without a reason', async () => {
    const { order, code, courierApi } = await setup();
    expect((await report(courierApi, order, { collectedAmount: '0', parcelCode: code(1), partial: { parcels: [1, 2, 3], reason: 'size' } })).body.error?.code).toBe('ALL_PARCELS_RETURNED');
    expect((await report(courierApi, order, { collectedAmount: '1000', parcelCode: code(1), partial: { parcels: [7], reason: 'size' } })).status).toBe(400);
    expect((await report(courierApi, order, { collectedAmount: '1000', parcelCode: code(1), partial: { parcels: [3], reason: 'other' } })).status).toBe(400);
    expect((await report(courierApi, order, { collectedAmount: '1000', parcelCode: code(1), partial: { parcels: [3], reason: 'size', extra: 1 } })).status).toBe(400);
    expect((await courierApi.get(`/api/courier/orders/${order._id}/partial-preview?parcels=1;drop`)).status).toBe(400);
    expect((await courierApi.get(`/api/courier/orders/${order._id}/partial-preview?parcels=1&parcels=2`)).status).toBe(400);

    const single = await setup({ cost: 500, total_cost: 550, cart_items: [{ id: 'ci-1', product_id: 'p-1', variant_id: 'v-1', price: 500, quantity: 1, product: { name: 'حذاء', price: 500 } }] });
    const one = await report(single.courierApi, single.order, { collectedAmount: '0', parcelCode: single.code(1), partial: { parcels: [1], reason: 'size' } });
    expect(one.body.error?.code).toBe('PARTIAL_NOT_POSSIBLE');
  });

  it('defect: the photo is required, must be a real picture, belongs to this courier and order, and is used once', async () => {
    fakeBlob();
    const { order, code, courierApi } = await setup();
    const noPhoto = await report(courierApi, order, { collectedAmount: '1050', parcelCode: code(1), partial: { parcels: [3], reason: 'defect' } });
    expect(noPhoto.body.error?.code).toBe('PHOTO_REQUIRED');

    const upload = (api, o, buf, type = 'image/webp') => api.agent.post(`/api/courier/orders/${o._id}/photos`).set('x-csrf-token', api.csrf()).set('content-type', type).send(buf);
    expect((await upload(courierApi, order, Buffer.from('<svg onload=alert(1)>'), 'image/png')).status).toBe(400);

    // Another courier cannot upload to this order, nor use this order's photo.
    const other = await setup();
    expect((await upload(other.courierApi, order, webp())).status).toBe(404);
    const up = await upload(courierApi, order, webp());
    expect(up.status).toBe(201);
    const stolen = await report(other.courierApi, other.order, { collectedAmount: '1050', parcelCode: other.code(1), partial: { parcels: [3], reason: 'defect', photoId: up.body.id } });
    expect(stolen.body.error?.code).toBe('PHOTO_INVALID');

    const ok = await report(courierApi, order, { collectedAmount: '1050', parcelCode: code(1), partial: { parcels: [3], reason: 'defect', photoId: up.body.id } });
    expect(ok.status).toBe(201);
    expect(String((await OrderPhoto.findById(up.body.id)).review)).toBe(String(ok.body.review._id));
    expect(files.size).toBe(1);
  });

  it('defect photos cannot be parked: three waiting per order at most', async () => {
    fakeBlob();
    const { order, courierApi } = await setup();
    const codes = [];
    for (let i = 0; i < 5; i += 1) {
      codes.push((await courierApi.agent.post(`/api/courier/orders/${order._id}/photos`).set('x-csrf-token', courierApi.csrf()).set('content-type', 'image/webp').send(webp())).status);
    }
    expect(codes).toEqual([201, 201, 201, 422, 422]);
  });

  it('without the picture store, a defect cannot be reported (the courier is told the pictures are unavailable)', async () => {
    const { order, courierApi } = await setup();
    const res = await courierApi.agent.post(`/api/courier/orders/${order._id}/photos`).set('x-csrf-token', courierApi.csrf()).set('content-type', 'image/webp').send(webp());
    expect(res.status).toBe(503);
  });
});

describe('partial delivery: review', () => {
  it('approval takes the returned value off once, marks the parcel, and the warehouse scan takes it back', async () => {
    const { order, code, courierApi, adminApi } = await setup();
    const sent = await report(courierApi, order, { collectedAmount: '1050', parcelCode: code(1), partial: { parcels: [3], reason: 'size' } });
    expect((await adminApi.post(`/api/admin/delivery-reviews/${sent.body.review._id}/approve`, { addShippingFee: true })).body.error?.code).toBe('FEE_NOT_ALLOWED');
    const ok = await adminApi.post(`/api/admin/delivery-reviews/${sent.body.review._id}/approve`, {});
    expect(ok.status).toBe(200);
    const o = await Order.findById(order._id).lean();
    expect(o.deliveryStatus).toBe('delivered');
    expect(o.cod.expectedAmount).toBe(105000);
    expect(o.amountAdjustments.map((a) => [a.kind, a.amount])).toEqual([['partial_return', -50000]]);
    expect(o.partialDelivery).toMatchObject({ parcels: [3], reason: 'size', value: 50000 });
    expect(o.parcels.find((p) => p.n === 3).returnedAt).toBeTruthy();
    expect(o.parcels.find((p) => p.n === 1).returnedAt).toBeFalsy();

    // Warehouse: the kept parcel is refused, the returned one accepted once.
    expect((await adminApi.post('/api/admin/returns/scan', { code: code(1) })).body.kind).not.toBe('ok');
    const back = await adminApi.post('/api/admin/returns/scan', { code: code(3) });
    expect(back.body.kind).toBe('ok');
    expect((await adminApi.post('/api/admin/returns/scan', { code: code(3) })).body.kind).toBe('mine');

    // Net sales count 1,050, not the EasyOrders 1,550.
    const profit = await getProfitSummary();
    expect(profit.sales.amount).toBe(105000);
  });

  it('percentage coupon: the discount follows what the customer kept', async () => {
    await CouponAssignment.create({ code: 'pct10', seq: 1, phoneNormalized: '01000000000', assignedAt: new Date(), eo: { value_type: 'percentage', value: 10 } });
    const { order, code, courierApi } = await setup({ total_cost: 1400, coupon_code: 'PCT10', coupon_discount: 150 });
    const prev = await courierApi.get(`/api/courier/orders/${order._id}/partial-preview?parcels=3`);
    expect(prev.body).toMatchObject({ value: 45000, expectedBefore: 140000, expectedAfter: 95000 });
    const res = await report(courierApi, order, { collectedAmount: '950', parcelCode: code(1), partial: { parcels: [3], reason: 'size' } });
    expect((await DeliveryReview.findById(res.body.review._id)).couponType).toBe('percentage');
  });

  it('«other» on a cash order: the owner may charge shipping; it is owed by hand, the courier amount stays', async () => {
    const { order, code, courierApi, adminApi } = await setup();
    const sent = await report(courierApi, order, { collectedAmount: '1050', parcelCode: code(1), partial: { parcels: [3], reason: 'other', note: 'غير رأيه' } });
    const ok = await adminApi.post(`/api/admin/delivery-reviews/${sent.body.review._id}/approve`, { addShippingFee: true });
    expect(ok.status).toBe(200);
    const o = await Order.findById(order._id).lean();
    expect(o.cod.expectedAmount).toBe(105000);
    expect(o.partialDelivery).toMatchObject({ shippingFeeAdded: 5000, shippingFeeByHand: true });
  });

  it('prepaid order: nothing collected, the returned value is owed back (less the fee the owner charged)', async () => {
    const { order, code, courierApi, adminApi } = await setup({ payment_method: 'visa', status: 'paid' });
    await Order.updateOne({ _id: order._id }, { $set: { paymentStatus: 'paid', 'cod.isCod': false, 'cod.expectedAmount': 0 } });
    const sent = await report(courierApi, order, { parcelCode: code(1), partial: { parcels: [2], reason: 'other', note: 'غير رأيه' } });
    expect(sent.status).toBe(201);
    await adminApi.post(`/api/admin/delivery-reviews/${sent.body.review._id}/approve`, { addShippingFee: true });
    const o = await Order.findById(order._id).lean();
    expect(o.cod.expectedAmount).toBe(0);
    expect(o.refundDue).toMatchObject({ amount: 45000, reason: 'partial_return' });
    expect((await getProfitSummary()).sales.amount).toBe(155000 - 50000 + 5000);
  });
});

describe('partial delivery: the owner\'s reasons (2026-12-16)', () => {
  const upload = (api, o) => api.agent.post(`/api/courier/orders/${o._id}/photos`).set('x-csrf-token', api.csrf()).set('content-type', 'image/webp').send(webp());

  it('wrong item: photo required, no shipping fee, then «محتاجك» until the administrator checks it', async () => {
    fakeBlob();
    const { order, code, courierApi, adminApi } = await setup();
    const noPhoto = await report(courierApi, order, { collectedAmount: '1050', parcelCode: code(1), partial: { parcels: [3], reason: 'wrong_item' } });
    expect(noPhoto.body.error?.code).toBe('PHOTO_REQUIRED');
    const up = await upload(courierApi, order);
    const sent = await report(courierApi, order, { collectedAmount: '1050', parcelCode: code(1), partial: { parcels: [3], reason: 'wrong_item', note: 'لون أسود بدل البني', photoId: up.body.id } });
    expect(sent.status).toBe(201);
    expect((await adminApi.post(`/api/admin/delivery-reviews/${sent.body.review._id}/approve`, { addShippingFee: true })).body.error?.code).toBe('FEE_NOT_ALLOWED');
    expect((await adminApi.post(`/api/admin/delivery-reviews/${sent.body.review._id}/approve`, {})).status).toBe(200);

    expect((await adminApi.get('/api/admin/overview')).body.stats.wrongItems).toBe(1);
    const list = await adminApi.get('/api/admin/wrong-items');
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ note: 'لون أسود بدل البني', total: 3, parcels: [{ n: 3, inWarehouse: false }] });
    expect(JSON.stringify(list.body)).not.toMatch(/عميل اختبار|111 222|الاختبار/); // no customer name, phone or address

    const mod = await createUser('moderator', { permissions: { sections: { orders: 'edit' }, dangerous: [], fields: [] } });
    const modApi = await loginAs(mod);
    expect((await modApi.get('/api/admin/wrong-items')).status).toBe(403);
    expect((await modApi.post(`/api/admin/orders/${order._id}/wrong-item-checked`, {})).status).toBe(403);
    expect((await modApi.get('/api/admin/overview')).body.stats?.wrongItems).toBeUndefined();

    expect((await adminApi.post(`/api/admin/orders/${order._id}/wrong-item-checked`, {})).status).toBe(200);
    expect((await adminApi.post(`/api/admin/orders/${order._id}/wrong-item-checked`, {})).status).toBe(409);
    expect((await adminApi.get('/api/admin/overview')).body.stats.wrongItems).toBe(0);
    expect((await Order.findById(order._id).lean()).partialDelivery.checkedAt).toBeTruthy();
  });

  it('changed mind / not enough money: the reviewer may charge shipping; size never', async () => {
    const a = await setup();
    const sent = await report(a.courierApi, a.order, { collectedAmount: '1050', parcelCode: a.code(1), partial: { parcels: [3], reason: 'changed_mind' } });
    expect((await a.adminApi.post(`/api/admin/delivery-reviews/${sent.body.review._id}/approve`, { addShippingFee: true })).status).toBe(200);
    expect((await Order.findById(a.order._id).lean()).partialDelivery).toMatchObject({ reason: 'changed_mind', shippingFeeAdded: 5000, shippingFeeByHand: true });

    const b = await setup();
    const money = await report(b.courierApi, b.order, { collectedAmount: '1050', parcelCode: b.code(1), partial: { parcels: [3], reason: 'cant_pay' } });
    expect(money.status).toBe(201);

    const c = await setup();
    const size = await report(c.courierApi, c.order, { collectedAmount: '1050', parcelCode: c.code(1), partial: { parcels: [3], reason: 'size' } });
    expect((await c.adminApi.post(`/api/admin/delivery-reviews/${size.body.review._id}/approve`, { addShippingFee: true })).body.error?.code).toBe('FEE_NOT_ALLOWED');
    expect((await report(c.courierApi, c.order, { collectedAmount: '1050', partial: { parcels: [3], reason: 'color' } })).status).toBe(400);
  });
});

describe('defect photos: viewing and deleting', () => {
  async function withPhoto() {
    fakeBlob();
    const ctx = await setup();
    const up = await ctx.courierApi.agent.post(`/api/courier/orders/${ctx.order._id}/photos`).set('x-csrf-token', ctx.courierApi.csrf()).set('content-type', 'image/webp').send(webp());
    await report(ctx.courierApi, ctx.order, { collectedAmount: '1050', parcelCode: ctx.code(1), partial: { parcels: [3], reason: 'defect', photoId: up.body.id } });
    return { ...ctx, photoId: up.body.id };
  }

  it('staff with reviews see it through the server (private, nosniff); a courier and a moderator without reviews do not', async () => {
    const { adminApi, courierApi, photoId } = await withPhoto();
    const res = await adminApi.get(`/api/admin/order-photos/${photoId}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/webp');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toContain('private');
    expect((await courierApi.get(`/api/admin/order-photos/${photoId}`)).status).toBe(403);
    const mod = await createUser('moderator', { permissions: { sections: { orders: 'view' }, dangerous: [], fields: [] } });
    expect((await (await loginAs(mod)).get(`/api/admin/order-photos/${photoId}`)).status).toBe(403);
  });

  it('only the administrator deletes; the daily sweep removes photos past 90 days and never-used ones', async () => {
    const { adminApi, photoId, order } = await withPhoto();
    const mod = await createUser('moderator', { permissions: { sections: { reviews: 'edit' }, dangerous: [], fields: [] } });
    expect((await (await loginAs(mod)).post(`/api/admin/order-photos/${photoId}/delete`, {})).status).toBe(403);

    // An unused photo older than a day, and the used one at 91 days.
    const unused = await OrderPhoto.create({ order: order._id, uploader: order.assignedTo, pathname: 'orders/x/unused.webp', bytes: 10 });
    await OrderPhoto.collection.updateOne({ _id: unused._id }, { $set: { createdAt: new Date(Date.now() - 2 * DAY) } });
    files.set('orders/x/unused.webp', { b: Buffer.from('x'), type: 'image/webp' });
    await OrderPhoto.collection.updateOne({ _id: new mongoose.Types.ObjectId(photoId) }, { $set: { createdAt: new Date(Date.now() - 91 * DAY) } });
    const r = await sweepOrderPhotos();
    expect(r.removed).toBe(2);
    expect(await OrderPhoto.countDocuments()).toBe(0);
    expect(files.size).toBe(0);
    expect((await adminApi.get(`/api/admin/order-photos/${photoId}`)).status).toBe(404);
  });

  it('the administrator deletes one photo by hand, and the storage page counts defect photos', async () => {
    const { adminApi, photoId } = await withPhoto();
    const sum = (await adminApi.get('/api/tickets/storage')).body;
    expect(sum.orderPhotos).toMatchObject({ count: 1, keepDays: 90 });
    expect((await adminApi.post(`/api/admin/order-photos/${photoId}/delete`, {})).body.removed).toBe(1);
    expect(files.size).toBe(0);
  });
});
