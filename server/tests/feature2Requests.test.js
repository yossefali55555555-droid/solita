import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CustomerEmail, Exchange, ExchangeRequest, Order, OrderPhoto, SecurityAlert, StaffActivity } from '../src/models/index.js';
import { resetConfig } from '../src/config/env.js';
import { setBlobAdapter } from '../src/services/blobService.js';
import { setCatalogSource } from '../src/services/catalogService.js';
import { sendDueCustomerEmails } from '../src/services/customerEmailService.js';
import { issuePass, readPass } from '../src/services/customerExchangeService.js';
import { setMailTransport } from '../src/services/mailService.js';
import { sweepOrderPhotos } from '../src/services/orderPhotoService.js';
import { adminUser, createAssignedOrder, createUser, getTestApp, loginAs } from './helpers.js';

// Feature 2-4: the customer asks for an exchange or a return on the storefront.
// The order: 2 × «حذاء» p-1 size 42 at 500 + 50 shipping, cash on delivery, phone 01112223333.

const DAY = 86_400_000;
const STOREFRONT = 'https://solita.myeasyorders.com';
const PHONE = '01112223333';
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(300, 7)]);
const product = (id, name, price, sizes) => ({
  id, name, price, expense: 123, thumb: 'https://files.example.com/x.webp', track_stock: true, disable_orders_for_no_stock: true,
  variants: sizes.map(([size, quantity]) => ({ id: `${id}-${size}`, price, quantity, expense: 123, variation_props: [{ variation: 'المقاس', variation_prop: size }] })),
});

const files = new Map();
const sent = [];
let stock;
beforeEach(() => {
  stock = { 43: 2 };
  files.clear();
  sent.length = 0;
  setCatalogSource(async () => [product('p-1', 'حذاء', 650, [['42', 3], ['43', stock[43]], ['44', 0]]), product('p-2', 'حذاء أغلى', 700, [['43', 1]])]);
  setBlobAdapter({
    put: async (p, body, contentType) => void files.set(p, { body, contentType }),
    get: async (p) => (files.has(p) ? { stream: new Blob([files.get(p).body]).stream(), contentType: files.get(p).contentType, size: 1 } : null),
    del: async (list) => list.forEach((p) => files.delete(p)),
  });
  setMailTransport({ sendMail: async (m) => sent.push(m) });
});
afterEach(() => {
  setCatalogSource(null);
  setBlobAdapter(null);
  setMailTransport(null);
  delete process.env.CUSTOMER_EMAILS_MODE;
  delete process.env.CUSTOMER_EMAILS_TEST_TO;
  resetConfig();
});

let ip = 0;
const nextIp = () => {
  ip += 1;
  return `10.9.${Math.floor(ip / 250)}.${(ip % 250) + 1}`;
};
const pub = (path, body, { origin = STOREFRONT, from = nextIp() } = {}) =>
  request(getTestApp()).post(`/api/public/exchange/${path}`).set('Origin', origin).set('X-Forwarded-For', from).send(body);
const upload = (pass, body = WEBP, type = 'image/webp') =>
  request(getTestApp()).post('/api/public/exchange/photos').set('Origin', STOREFRONT).set('X-Forwarded-For', nextIp()).set('X-Exchange-Pass', pass).set('Content-Type', type).send(body);

async function setup({ payload = {}, set = {}, deliveredDaysAgo = 1 } = {}) {
  const admin = await adminUser();
  const courier = await createUser('courier');
  const order = await createAssignedOrder(courier, admin, { id: crypto.randomUUID(), short_id: Math.floor(Math.random() * 9_000_000) + 1000, email: 'buyer@example.com', ...payload }, 'delivered');
  await Order.updateOne({ _id: order._id }, { $set: { deliveredAt: new Date(Date.now() - deliveredDaysAgo * DAY), 'customer.email': 'buyer@example.com', labels: { printedAt: new Date(), total: 2 }, parcels: [1, 2].map((n) => ({ n, content: 'حذاء' })), ...set } });
  const fresh = await Order.findById(order._id).lean();
  return { admin, courier, order: fresh, number: fresh.easyOrdersShortId, adminApi: await loginAs(admin) };
}
const lookup = (t, over = {}) => pub('lookup', { number: String(t.number), phone: PHONE, ...over });
const toSize43 = { kind: 'exchange', reason: 'size', pairs: [{ ref: 'P1', productId: 'p-1', variantId: 'p-1-43' }] };

/** Everything the page does: look up, photo, plan, send. */
async function ask(t, input = toSize43, over = {}) {
  const { pass } = (await lookup(t)).body;
  const photo = (await upload(pass)).body.photo;
  const { plan } = (await pub('plan', { pass, ...input })).body;
  return pub('requests', { pass, ...input, photos: [photo?.id], email: 'Buyer@Example.com', phone: PHONE, shown: { amount: plan?.amount ?? 0, refundAmount: plan?.refundAmount ?? 0 }, ...over });
}
const requestOf = (t) => ExchangeRequest.findOne({ order: t.order._id }).sort({ createdAt: -1 }).lean();
const approve = async (t, r, body = {}) => {
  const reason = body.reason || r.reason;
  const { plan } = (await t.adminApi.get(`/api/admin/exchange-requests/${r._id}/preview?reason=${reason}`)).body;
  return t.adminApi.post(`/api/admin/exchange-requests/${r._id}/approve`, { reason, shown: { amount: plan?.amount ?? 0, refundAmount: plan?.refundAmount ?? 0 }, ...body });
};

describe('proving the order', () => {
  it('opens with the number and the phone in any format, or with the secret link', async () => {
    const t = await setup();
    const res = await lookup(t, { number: ` #${t.number} `, phone: '+20 111 222 3333' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ ok: true, canRequest: true, order: { number: String(t.number), units: [{ ref: 'P1', name: 'حذاء', size: '42', price: 50000 }, { ref: 'P2' }] }, history: [] });
    expect((await pub('lookup', { id: t.order.easyOrdersId })).body.canRequest).toBe(true);
  });

  it('gives nothing personal away', async () => {
    const t = await setup();
    const text = JSON.stringify((await lookup(t)).body);
    for (const secret of [PHONE, 'buyer@example.com', 'عميل اختبار', 'شارع الاختبار', 'القاهرة', t.order.easyOrdersId]) expect(text).not.toContain(secret);
  });

  it('answers a wrong phone, a wrong number and a missing order the same way', async () => {
    const t = await setup();
    const answers = [await lookup(t, { phone: '01000000009' }), await lookup(t, { number: '99999999' }), await pub('lookup', { id: crypto.randomUUID() })];
    for (const res of answers) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual(answers[0].body);
    }
  });

  it('stops guessing: per order number (even with the right phone afterwards), and per phone', async () => {
    const t = await setup();
    for (let i = 0; i < 12; i += 1) await lookup(t, { phone: `0100000${String(1000 + i)}` });
    const res = await lookup(t);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('TRY_LATER');
    // A number that does not exist is stopped in the same way, so the stop tells nothing.
    for (let i = 0; i < 12; i += 1) await lookup(t, { number: '88888888', phone: `0100000${String(2000 + i)}` });
    expect((await lookup(t, { number: '88888888' })).status).toBe(429);
    for (let i = 0; i < 12; i += 1) await lookup(t, { number: String(7_000_000 + i), phone: '01222222222' });
    expect((await lookup(t, { number: '7000099', phone: '01222222222' })).status).toBe(429);
  });

  it('limits one address, refuses other sites and unknown fields', async () => {
    const t = await setup();
    const from = nextIp();
    const codes = [];
    for (let i = 0; i < 11; i += 1) codes.push((await pub('lookup', { id: crypto.randomUUID() }, { from })).status);
    expect(codes.at(-1)).toBe(429);
    expect((await pub('lookup', { id: t.order.easyOrdersId }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await lookup(t, { extra: 1 })).status).toBe(400);
    expect((await lookup(t, { number: { $gt: 0 } })).status).toBe(400);
    expect((await pub('lookup', { number: '5' })).status).toBe(400);
  });

  it('a pass is signed, for one order, and runs out', async () => {
    const t = await setup();
    const pass = issuePass(t.order._id);
    expect(readPass(pass)).toBe(String(t.order._id));
    expect(readPass(issuePass(t.order._id, Date.now() - 61 * 60_000))).toBeNull();
    const other = await setup();
    expect(readPass(pass.replace(String(t.order._id), String(other.order._id)))).toBeNull();
    expect(readPass(`${pass}x`)).toBeNull();
    expect((await pub('plan', { pass: `${pass.slice(0, -2)}zz`, ...toSize43 })).status).toBe(401);
    expect((await upload('nonsense')).status).toBe(401);
  });

  it('says why a request is not possible now', async () => {
    const early = await setup();
    await Order.updateOne({ _id: early.order._id }, { $set: { deliveryStatus: 'out_for_delivery' } });
    expect((await lookup(early)).body).toMatchObject({ canRequest: false, blocked: { code: 'NOT_DELIVERED' } });
    const late = await setup({ deliveredDaysAgo: 46 });
    expect((await lookup(late)).body).toMatchObject({ canRequest: false, blocked: { code: 'WINDOW_PASSED' } });
  });
});

describe('the request', () => {
  it('shows the products without the cost price', async () => {
    const res = await request(getTestApp()).get('/api/public/exchange/products').set('Origin', STOREFRONT);
    expect(res.status).toBe(200);
    expect(res.body.products).toHaveLength(2);
    expect(JSON.stringify(res.body)).not.toMatch(/expense|123/);
  });

  describe('foam and spray', () => {
    const catalog = async () => [product('p-1', 'حذاء', 650, [['43', 2]]), { id: 'foam', name: 'باكج', sku: 'ADDON-TEN', price: 200 }, { id: 'off', name: 'خصم الباكجين معًا', price: -50 }];
    /** P1 foam, P2 + P3 shoes, P4 the discount line, P5 an old foam without a SKU. */
    async function withCare() {
      setCatalogSource(catalog);
      const t = await setup();
      const foam = { productId: 'foam', name: 'باكج', sku: 'ADDON-TEN', price: 20000, quantity: 1 };
      const items = [foam, { ...t.order.items[0] }, { productId: 'off', name: 'خصم الباكجين معًا', price: -5000, quantity: 1 }, { productId: 'old', name: 'فوم منظف للأحذية', price: 20000, quantity: 1 }];
      await Order.updateOne({ _id: t.order._id }, { $set: { items, parcels: [1, 2, 3, 4, 5].map((n) => ({ n, content: 'x' })) } });
      const { pass, order } = (await lookup(t)).body;
      const plan = (kind, reason, ...pairs) => pub('plan', { pass, kind, reason, pairs });
      return { ...t, pass, units: order.units, plan };
    }

    it('are never offered as a replacement, and the discount line is never a unit', async () => {
      const t = await withCare();
      expect((await request(getTestApp()).get('/api/public/exchange/products')).body.products.map((p) => p.id)).toEqual(['p-1']);
      expect((await t.adminApi.get('/api/admin/exchanges/products')).body.products.map((p) => p.id)).toEqual(['p-1']);
      expect(t.units.map((u) => [u.ref, Boolean(u.care)])).toEqual([['P1', true], ['P2', false], ['P3', false], ['P5', true]]); // the parcel numbers do not move
      expect((await t.plan('exchange', 'defect', { ref: 'P2', productId: 'foam' })).body.error.code).toBe('PRODUCT_NOT_FOUND');
      expect((await t.plan('exchange', 'defect', { ref: 'P1', productId: 'p-1', variantId: 'p-1-43' })).body.error.code).toBe('PRODUCT_NOT_FOUND');
    });

    it('come back only when the mistake is ours, within 14 days', async () => {
      const t = await withCare();
      for (const reason of ['size', 'changed_mind', 'other']) {
        const res = await t.plan('return', reason, { ref: 'P1' });
        expect(res.body.error.code).toBe('CARE_DEFECT_ONLY');
      }
      expect((await t.plan('exchange', 'defect', { ref: 'P1', productId: 'foam' })).body.plan).toMatchObject({ amount: 0, fee: 0, difference: 0, refundAmount: 0 });
      // The shoes stay with him, so the order's shipping does not come back.
      expect((await t.plan('return', 'wrong_item', { ref: 'P5' })).body.plan).toMatchObject({ refundAmount: 20000, shippingRefund: 0, fee: 0 });
      expect((await t.plan('return', 'defect', { ref: 'P2' }, { ref: 'P3' })).body.plan.shippingRefund).toBe(5000); // every shoe
      await Order.updateOne({ _id: t.order._id }, { $set: { deliveredAt: new Date(Date.now() - 20 * 86_400_000) } });
      expect((await t.plan('return', 'defect', { ref: 'P1' })).body.error.code).toBe('WINDOW_PASSED');
      expect((await t.plan('return', 'defect', { ref: 'P2' })).status).toBe(200); // a shoe has 45 days
    });

    it('a defective one goes through the whole request and becomes an exchange for the same product', async () => {
      const t = await withCare();
      expect((await ask(t, { kind: 'exchange', reason: 'defect', pairs: [{ ref: 'P1', productId: 'foam' }] })).status).toBe(201);
      const r = await requestOf(t);
      const { exchange } = (await approve(t, r)).body;
      expect(exchange.pairs[0]).toMatchObject({ ref: 'P1', old: { productId: 'foam' }, fresh: { productId: 'foam', price: 20000 } });
    });
  });

  it('keeps the WhatsApp number to follow up on, and flags one that is not the order’s', async () => {
    const t = await setup();
    expect((await ask(t, toSize43, { phone: '123' })).status).toBe(400);
    expect((await ask(t, toSize43, { phone: '+20 100 000 0008' })).status).toBe(201);
    const r = await requestOf(t);
    expect(r).toMatchObject({ phone: '01000000008', phoneDiffers: true });
    const { exchange } = (await approve(t, r)).body;
    expect((await t.adminApi.get(`/api/admin/exchanges/${exchange._id}`)).body.exchange.contact.phone).toBe('01000000008');
  });

  it('works out the money on the server, in formal Arabic when it refuses', async () => {
    const t = await setup({ deliveredDaysAgo: 20 });
    const { pass } = (await lookup(t)).body;
    const late = await pub('plan', { pass, ...toSize43 });
    expect(late.body.error).toMatchObject({ code: 'WINDOW_PASSED', message: 'انتهت المدة المتاحة لهذا السبب.' });
    const dearer = await pub('plan', { pass, kind: 'exchange', reason: 'defect', pairs: [{ ref: 'P1', productId: 'p-2', variantId: 'p-2-43' }] });
    expect(dearer.body.plan).toMatchObject({ difference: 20000, fee: 0, amount: 20000, refundAmount: 0 });
    const none = await pub('plan', { pass, kind: 'exchange', reason: 'defect', pairs: [{ ref: 'P1', productId: 'p-1', variantId: 'p-1-44' }] });
    expect(none.body.error.code).toBe('OUT_OF_STOCK');
  });

  it('is saved for review and changes nothing by itself', async () => {
    const t = await setup();
    const res = await ask(t);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const r = await requestOf(t);
    expect(r).toMatchObject({ status: 'pending', open: true, email: 'buyer@example.com', emailDiffers: false, reason: 'size', shown: { amount: 0 } });
    expect(await OrderPhoto.countDocuments({ request: r._id, customer: true })).toBe(1);
    expect(await Exchange.countDocuments()).toBe(0);
    expect(await SecurityAlert.countDocuments({ type: 'exchange_request' })).toBe(1);
    expect((await lookup(t)).body).toMatchObject({ canRequest: false, blocked: { code: 'REQUEST_PENDING' }, history: [{ stage: 'pending', kind: 'exchange', pairs: [{ old: { size: '42' }, fresh: { size: '43' } }] }] });
    expect((await t.adminApi.get('/api/admin/nav-counts')).body.counts).toMatchObject({ exchanges: 1 });
  });

  it('needs a photo, an email, and a reason in words for «other»', async () => {
    const t = await setup();
    expect((await ask(t, toSize43, { photos: [] })).status).toBe(400);
    expect((await ask(t, toSize43, { email: '' })).status).toBe(400);
    expect((await ask(t, toSize43, { email: undefined })).status).toBe(400);
    expect((await ask(t, { ...toSize43, reason: 'other' })).status).toBe(400);
    expect((await ask(t, { ...toSize43, status: 'approved' })).status).toBe(400);
    expect(await ExchangeRequest.countDocuments()).toBe(0);
  });

  it('refuses photos of another order, used photos, and files that are not pictures', async () => {
    const a = await setup();
    const b = await setup();
    const passA = issuePass(a.order._id);
    const foreign = (await upload(issuePass(b.order._id))).body.photo.id;
    expect((await ask(a, toSize43, { photos: [foreign] })).body.error.code).toBe('PHOTO_INVALID');
    expect((await upload(passA, Buffer.from('<svg onload=alert(1)>'.repeat(5)))).status).toBe(400);
    expect((await upload(passA, Buffer.alloc(421 * 1024, 1))).status).toBe(413);
    // A courier's photo of the same order is not his to use either.
    const theirs = await OrderPhoto.create({ order: a.order._id, uploader: a.courier._id, pathname: 'x', bytes: 1 });
    expect((await ask(a, toSize43, { photos: [String(theirs._id)] })).body.error.code).toBe('PHOTO_INVALID');
    for (let i = 0; i < 4; i += 1) await upload(passA);
    expect((await upload(passA)).body.error.code).toBe('PHOTO_LIMIT');
  });

  it('refuses an amount that is not the server’s, and says the right one', async () => {
    const t = await setup();
    const res = await ask(t, { ...toSize43, reason: 'changed_mind' }, { shown: { amount: 0, refundAmount: 0 } });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'AMOUNT_CHANGED', details: { plan: { amount: 5000, fee: 5000 } } });
  });

  it('keeps one waiting request per order, even at the same moment', async () => {
    const t = await setup();
    const pass = issuePass(t.order._id);
    const ids = await Promise.all([upload(pass), upload(pass)]).then((all) => all.map((r) => r.body.photo.id));
    const all = await Promise.all(ids.map((id) => pub('requests', { pass, ...toSize43, photos: [id], email: 'a@example.com', phone: PHONE, shown: { amount: 0, refundAmount: 0 } })));
    expect(all.map((r) => r.status).filter((s) => s === 201)).toHaveLength(1);
    expect(await ExchangeRequest.countDocuments({ open: true })).toBe(1);
  });

  it('stops after five requests on one order', async () => {
    const t = await setup();
    for (let i = 0; i < 5; i += 1) await ExchangeRequest.create({ order: t.order._id, kind: 'return', reason: 'size', email: 'a@example.com', phone: PHONE, status: 'rejected', open: false });
    expect((await lookup(t)).body.blocked.code).toBe('TOO_MANY_REQUESTS');
  });

  it('sweeps photos that were never sent, and keeps the ones in a request', async () => {
    const t = await setup();
    await ask(t);
    await OrderPhoto.create({ order: t.order._id, customer: true, pathname: 'lonely', bytes: 1 });
    await sweepOrderPhotos(new Date(Date.now() + 2 * DAY));
    expect(await OrderPhoto.countDocuments()).toBe(1);
    expect(await OrderPhoto.countDocuments({ request: { $ne: null } })).toBe(1);
  });
});

describe('the answer', () => {
  it('approving creates the exchange, and the customer follows it on his page', async () => {
    const t = await setup();
    await ask(t);
    const r = await requestOf(t);
    const res = await approve(t, r);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const x = await Exchange.findOne({ order: t.order._id }).lean();
    expect(x).toMatchObject({ status: 'open', reason: 'size', amount: 0, pairs: [{ fresh: { size: '43' } }] });
    expect(String(x.request)).toBe(String(r._id));
    expect(await requestOf(t)).toMatchObject({ status: 'approved', open: false, exchange: x._id });
    expect((await lookup(t)).body).toMatchObject({ canRequest: false, blocked: { code: 'EXCHANGE_OPEN' }, history: [{ stage: 'approved' }] });
    expect((await lookup(t)).body.history).toHaveLength(1);
    await Exchange.updateOne({ _id: x._id }, { $set: { status: 'out' } });
    expect((await lookup(t)).body.history[0].stage).toBe('on_the_way');
    expect(await StaffActivity.countDocuments({ action: 'order.exchange_request_approved' })).toBe(1);
  });

  it('the supervisor may correct the reason: the delivery then follows the new one', async () => {
    const t = await setup();
    await ask(t);
    const r = await requestOf(t);
    expect((await approve(t, r, { reason: 'changed_mind', shown: { amount: 0, refundAmount: 0 } })).body.error.code).toBe('AMOUNT_CHANGED');
    expect((await requestOf(t)).lockedUntil).toBeNull(); // a refusal does not hold the request
    expect((await approve(t, r, { reason: 'changed_mind' })).status).toBe(201);
    expect(await Exchange.findOne().lean()).toMatchObject({ reason: 'changed_mind', fee: 5000, amount: 5000 });
  });

  it('counts the window to the day he asked, not the day we answered', async () => {
    const t = await setup({ deliveredDaysAgo: 14 });
    await ask(t);
    const r = await requestOf(t);
    await Order.updateOne({ _id: t.order._id }, { $set: { deliveredAt: new Date(Date.now() - 17 * DAY) } });
    await ExchangeRequest.collection.updateOne({ _id: r._id }, { $set: { createdAt: new Date(Date.now() - 3 * DAY) } });
    expect((await approve(t, r)).status).toBe(201);
  });

  it('two supervisors at once: one exchange, one answer', async () => {
    const t = await setup();
    await ask(t);
    const r = await requestOf(t);
    const body = { reason: 'size', shown: { amount: 0, refundAmount: 0 } };
    const url = `/api/admin/exchange-requests/${r._id}`;
    const all = await Promise.all([t.adminApi.post(`${url}/approve`, body), t.adminApi.post(`${url}/approve`, body), t.adminApi.post(`${url}/reject`, { reason: 'لا يوجد' })]);
    expect(all.filter((x) => x.status < 300)).toHaveLength(1);
    const after = await requestOf(t);
    expect(await Exchange.countDocuments()).toBe(after.status === 'approved' ? 1 : 0);
  });

  it('carries on when an earlier approval stopped half way', async () => {
    const t = await setup();
    await ask(t);
    const r = await requestOf(t);
    await approve(t, r);
    await ExchangeRequest.updateOne({ _id: r._id }, { $set: { status: 'pending', open: true, exchange: null, lockedUntil: new Date(Date.now() - 1000) } });
    // It can be finished, but not rejected: the exchange already exists.
    expect((await t.adminApi.post(`/api/admin/exchange-requests/${r._id}/reject`, { reason: 'لا يوجد' })).status).toBe(409);
    const plan = await t.adminApi.get(`/api/admin/exchange-requests/${r._id}/preview?reason=size`);
    expect(plan.status).toBe(200);
    expect(plan.body.plan).toMatchObject({ kind: 'exchange', amount: 0, refundAmount: 0 });
    expect((await t.adminApi.post(`/api/admin/exchange-requests/${r._id}/approve`, { reason: 'size', shown: { amount: 0, refundAmount: 0 } })).status).toBe(201);
    expect(await Exchange.countDocuments()).toBe(1);
    expect((await requestOf(t)).status).toBe('approved');
  });

  it('a size that sold out meanwhile stops the approval and the request keeps waiting', async () => {
    const t = await setup();
    await ask(t);
    stock[43] = 0;
    setCatalogSource(async () => [product('p-1', 'حذاء', 650, [['43', 0]])]);
    const res = await approve(t, await requestOf(t));
    expect(res.body.error.code).toBe('OUT_OF_STOCK');
    expect((await requestOf(t)).status).toBe('pending');
  });

  it('a rejection needs a reason, the customer reads it, and he may ask again', async () => {
    const t = await setup();
    await ask(t);
    const url = `/api/admin/exchange-requests/${(await requestOf(t))._id}/reject`;
    expect((await t.adminApi.post(url, { reason: '' })).status).toBe(400);
    expect((await t.adminApi.post(url, { reason: 'الحذاء مستعمل' })).status).toBe(200);
    expect((await t.adminApi.post(url, { reason: 'الحذاء مستعمل' })).status).toBe(409);
    expect((await lookup(t)).body).toMatchObject({ canRequest: true, history: [{ stage: 'rejected', rejectionReason: 'الحذاء مستعمل' }] });
    expect((await ask(t)).status).toBe(201);
  });

  it('every employee sees it (orders are open to all), only the orders section answers; without the phone grant the email stays hidden', async () => {
    const t = await setup();
    await ask(t, toSize43, { email: 'other@example.com', phone: '01000000008' });
    const r = await requestOf(t);
    const url = `/api/admin/exchange-requests/${r._id}`;
    const viewer = await loginAs(await createUser('moderator', { permissions: { sections: { orders: 'view' } } }));
    const seen = await viewer.get(url);
    expect(seen.status).toBe(200);
    expect(seen.body.request.emailDiffers).toBe(true);
    expect(JSON.stringify(seen.body)).not.toContain('other@example.com');
    expect(JSON.stringify(seen.body)).not.toContain(PHONE);
    expect(JSON.stringify(seen.body)).not.toContain('01000000008');
    expect(JSON.stringify((await viewer.get('/api/admin/exchange-requests')).body)).not.toContain('other@example.com');
    expect((await viewer.post(`${url}/reject`, { reason: 'كلام' })).status).toBe(403);
    const reviews = await loginAs(await createUser('moderator', { permissions: { sections: { reviews: 'edit' } } }));
    const open = await reviews.get(url);
    expect(open.status).toBe(200);
    for (const hidden of ['other@example.com', PHONE, '01000000008']) expect(JSON.stringify(open.body)).not.toContain(hidden);
    expect((await reviews.post(`${url}/reject`, { reason: 'كلام' })).status).toBe(403);
    expect((await (await loginAs(t.courier)).get(url)).status).toBe(403);
    expect((await t.adminApi.get(url)).body.request.email).toBe('other@example.com');
  });

  it('shows the photo to the staff through the server, only with its own request', async () => {
    const t = await setup();
    await ask(t);
    const r = await requestOf(t);
    const res = await t.adminApi.get(`/api/admin/exchange-requests/${r._id}/photos/${r.photos[0]}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect((await t.adminApi.get(`/api/admin/exchange-requests/${t.order._id}/photos/${r.photos[0]}`)).status).toBe(404);
  });

  it('test orders stay out of the numbers and the alerts', async () => {
    const t = await setup({ set: { isTest: true } });
    expect((await ask(t)).status).toBe(201);
    expect((await t.adminApi.get('/api/admin/nav-counts')).body.counts.exchanges).toBe(0);
    expect(await SecurityAlert.countDocuments({ type: 'exchange_request' })).toBe(0);
    await t.adminApi.post(`/api/admin/orders/${t.order._id}/test`, { isTest: false });
    expect((await requestOf(t)).isTest).toBe(false);
  });
});

describe('the emails', () => {
  const mode = (value) => {
    process.env.CUSTOMER_EMAILS_MODE = value;
    process.env.CUSTOMER_EMAILS_TEST_TO = 'inbox@example.com';
    resetConfig();
  };

  it('off: nothing is queued', async () => {
    const t = await setup();
    await ask(t);
    expect(await CustomerEmail.countDocuments({ request: { $ne: null } })).toBe(0);
  });

  it('test mode: received and rejected go to the test inbox only, the reason is escaped', async () => {
    mode('test');
    const t = await setup();
    await ask(t);
    await t.adminApi.post(`/api/admin/exchange-requests/${(await requestOf(t))._id}/reject`, { reason: 'مستعمل <b>جدًا</b>' });
    await sendDueCustomerEmails();
    const mine = sent.filter((m) => /الاستبدال/.test(m.subject));
    expect(mine).toHaveLength(2);
    expect(mine.every((m) => m.to === 'inbox@example.com' && m.subject.startsWith('[تجربة]'))).toBe(true);
    expect(mine[1].html).toContain('&lt;b&gt;');
    expect(mine[1].html).not.toContain('<b>');
  });

  it('live: the answer goes to the email in the request, with the final amount and without the name when it is not the order’s', async () => {
    mode('live');
    const t = await setup();
    await ask(t, { ...toSize43, reason: 'changed_mind' }, { email: 'other@example.com', phone: '01000000008' });
    await approve(t, await requestOf(t));
    await sendDueCustomerEmails();
    const answer = sent.find((m) => /الموافقة/.test(m.subject));
    expect(answer.to).toBe('other@example.com');
    expect(answer.text).toContain('المبلغ المطلوب سداده للمندوب عند الاستبدال: 50 ج.م');
    expect(answer.text).not.toContain('عميل اختبار');
  });
});
