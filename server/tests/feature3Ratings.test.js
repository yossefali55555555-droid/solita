import { readFileSync } from 'node:fs';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { BlacklistEntry, CustomerScore, DeliveryReview, Exchange, Notification, Order, OrderEvent, OrderRating, StaffActivity } from '../src/models/index.js';
import { COURIER_REASONS, COURIER_TIPS, RATING_CHOICES, RATING_QUESTIONS, SCORE_REASONS, VISIT_TIPS } from '../src/constants/ratings.js';
import { resetConfig } from '../src/config/env.js';
import { queueCustomerEmail, sendDueCustomerEmails } from '../src/services/customerEmailService.js';
import { classifyCustomer } from '../src/services/customerRiskService.js';
import { askForScore, courierTip, updateRatingSettings } from '../src/services/customerScoreService.js';
import { setMailTransport } from '../src/services/mailService.js';
import { setTestFlag } from '../src/services/orderService.js';
import { ratingKeyOf, readRatingKey } from '../src/services/ratingService.js';
import { adminUser, createAssignedOrder, createUser, getTestApp, loginAs } from './helpers.js';

// Feature 3: the customer rates his order from a signed link; the courier rates the customer after a visit.

const DAY = 86_400_000;
const HOST = 'dashboard.example.com';
const PHONE = '01112223333';
let ip = 0;
const pub = (path, body, { origin = `https://${HOST}`, from } = {}) => {
  ip += 1;
  const req = request(getTestApp()).post(`/api/public/${path}`).set('Host', HOST).set('X-Forwarded-For', from || `10.8.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
  return (origin ? req.set('Origin', origin) : req).send(body);
};
const good = { overall: 5, courier: 5, courierReasons: ['respectful', 'punctual'], called: 'yes', onTime: 'yes', shoe: 'same', size: 'fit', packaging: 'excellent', ordering: 'easy', again: 'yes' };
const rate = (order, over = {}) => pub('rating', { key: ratingKeyOf(order._id), ...good, ...over });

let n = 0;
async function setup({ status = 'delivered', set = {}, payload = {} } = {}) {
  const admin = await adminUser();
  const courier = await createUser('courier', { name: 'محمود السيد' });
  const order = await newOrder(courier, admin, status, set, payload);
  return { admin, courier, order, adminApi: await loginAs(admin), courierApi: await loginAs(courier) };
}
async function newOrder(courier, admin, status = 'delivered', set = {}, payload = {}) {
  n += 1;
  const o = await createAssignedOrder(courier, admin, { id: crypto.randomUUID(), short_id: 700_000 + n, ...payload }, status);
  await Order.updateOne({ _id: o._id }, { $set: { ...(status === 'delivered' ? { deliveredAt: new Date(Date.now() - DAY) } : {}), ...set } });
  return Order.findById(o._id).lean();
}
const deliver = (t, o) => t.courierApi.post(`/api/courier/orders/${o._id}/delivery-report`, { collectedAmount: 1050 });
const start = (t, o) => t.courierApi.patch(`/api/courier/orders/${o._id}/status`, { status: 'out_for_delivery' });
const fail = (t, o, reason) => t.courierApi.patch(`/api/courier/orders/${o._id}/status`, { status: 'failed', reason });
const pendingOf = async (t) => (await t.courierApi.get('/api/courier/rating')).body.pending;
const score = async (t, body) => t.courierApi.post(`/api/courier/ratings/${(await pendingOf(t)).id}`, body);

describe('the customer’s link', () => {
  it('cannot be guessed, changed or reused for another order', async () => {
    const { order } = await setup();
    const key = ratingKeyOf(order._id);
    expect(readRatingKey(key)).toBe(String(order._id));
    const other = String(order._id).replace(/.$/, (c) => (c === 'a' ? 'b' : 'a'));
    expect(readRatingKey(other + key.slice(24))).toBeNull();
    for (const bad of [other + key.slice(24), `${order._id}${'A'.repeat(22)}`]) expect((await pub('rating/open', { key: bad })).status).toBe(404);
    for (const bad of [String(order._id), '', { $gt: '' }, `${key}x`]) expect((await pub('rating/open', { key: bad })).status).toBe(400);
  });

  it('tells nothing but the order number: not the customer, and not a word about the courier', async () => {
    const { order, courier } = await setup();
    // This courier already has a terrible rating from someone else.
    await OrderRating.create({ order: courier._id, courier: courier._id, answeredAt: new Date(), overall: 1, courierPart: { stars: 1, reasons: ['attitude'] }, courierNotes: { courier: 'أسلوبه سيئ' } });
    const open = await pub('rating/open', { key: ratingKeyOf(order._id) });
    expect(open.status).toBe(200);
    expect(open.body).toEqual({ ok: true, number: String(order.easyOrdersShortId), courier: true, shoe: true, done: false, help: { sizeOpen: true, defectOpen: true, store: 'https://solita.myeasyorders.com', whatsapp: 'https://wa.me/@solita.917', complaint: null } });
    expect(open.headers['cache-control']).toBe('no-store');
    const sent = await rate(order);
    expect(sent.body).toEqual({ ok: true });
    for (const text of [JSON.stringify(open.body), JSON.stringify(sent.body)]) expect(text).not.toMatch(/محمود|عميل اختبار|01112223333|شارع|أسلوبه|average|stars/);
  });

  it('gives a wrong, undelivered or old link the same answer', async () => {
    const t = await setup();
    const waiting = await newOrder(t.courier, t.admin, 'pending_delivery_review');
    const old = await newOrder(t.courier, t.admin, 'delivered', { deliveredAt: new Date(Date.now() - 31 * DAY) });
    const missing = `${'0'.repeat(24)}`;
    const answers = [];
    for (const id of [waiting._id, old._id, missing]) answers.push(await pub('rating/open', { key: ratingKeyOf(id) }));
    for (const res of answers) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual(answers[0].body);
    }
    expect((await rate(old)).status).toBe(404);
    expect(await OrderRating.countDocuments({})).toBe(0);
  });

  it('answers our own page only', async () => {
    const { order } = await setup();
    const key = ratingKeyOf(order._id);
    for (const origin of ['https://evil.example.com', 'https://solita.myeasyorders.com', 'null', null]) expect((await pub('rating/open', { key }, { origin })).status).toBe(403);
  });

  it('slows down floods per address', async () => {
    const { order } = await setup();
    const codes = [];
    for (let i = 0; i < 12; i += 1) codes.push((await pub('rating', { key: ratingKeyOf(order._id), ...good, courier: undefined }, { from: '10.77.0.1' })).status);
    expect(codes.at(-1)).toBe(429);
  });
});

describe('the customer’s answers', () => {
  it('are saved on that order and its courier, with a note under every question', async () => {
    const t = await setup();
    const notes = Object.fromEntries(RATING_QUESTIONS.map((q) => [q, `ملاحظة ${q}`]));
    expect((await rate(t.order, { notes, note: 'شكرًا', lang: 'en' })).status).toBe(201);
    const doc = await OrderRating.findOne({ order: t.order._id }).lean();
    expect(doc).toMatchObject({ overall: 5, shoe: 'same', lang: 'en', note: 'شكرًا', courierPart: { stars: 5, reasons: ['respectful', 'punctual'], called: 'yes' }, courierNotes: { courier: 'ملاحظة courier' }, notes: { overall: 'ملاحظة overall' } });
    expect(String(doc.courier)).toBe(String(t.courier._id));
    expect(Object.keys({ ...doc.notes, ...doc.courierNotes }).sort()).toEqual([...RATING_QUESTIONS].sort());
    expect(await OrderEvent.countDocuments({ order: t.order._id, type: 'customer_rated' })).toBe(1);
    const page = (await t.adminApi.get(`/api/admin/orders/${t.order._id}/ratings`)).body;
    expect(page.rating).toMatchObject({ overall: 5, courier: { name: 'محمود السيد' }, notes: { called: 'ملاحظة called' } });
  });

  it('are taken once, even when sent twice together', async () => {
    const { order } = await setup();
    await OrderRating.init(); // the unique index, as «تهيئة الآن» builds it
    const res = await Promise.all([rate(order), rate(order, { overall: 1 }), rate(order, { overall: 2 })]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await OrderRating.countDocuments({})).toBe(1);
    expect((await pub('rating/open', { key: ratingKeyOf(order._id) })).body.done).toBe(true);
  });

  it('must be complete and make sense', async () => {
    const { order } = await setup();
    for (const over of [{ courier: undefined, courierReasons: [] }, { called: undefined }, { shoe: undefined }, { size: undefined }]) expect((await rate(order, over)).body.error.code, JSON.stringify(over)).toBe('ANSWERS_MISSING');
    const wrong = [{ overall: 6 }, { overall: 2.5 }, { courier: 5, courierReasons: ['rushed'] }, { courier: 1, courierReasons: ['punctual'] }, { size: 'huge' }, { note: 'x'.repeat(501) }, { notes: { size: 'x'.repeat(301) } }, { notes: { hacked: 'x' } }, { isTest: true }];
    for (const over of wrong) expect((await rate(order, over)).status, JSON.stringify(over)).toBe(400);
    expect((await rate(order, { courier: 1, courierReasons: ['attitude', 'rushed', 'other'] })).status).toBe(201);
  });

  it('do not ask about a shoe or a courier that is not there', async () => {
    const t = await setup();
    const care = await newOrder(t.courier, t.admin, 'delivered', { assignedTo: null, items: [{ name: 'فوم تنظيف', sku: 'addon-foam', quantity: 1, price: 10000 }] });
    const open = (await pub('rating/open', { key: ratingKeyOf(care._id) })).body;
    expect(open).toMatchObject({ courier: false, shoe: false });
    const res = await rate(care, { courier: undefined, courierReasons: [], called: undefined, shoe: undefined, size: undefined });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const doc = await OrderRating.findOne({ order: care._id }).lean();
    expect(doc.courier).toBeNull();
    expect(doc.courierPart.stars).toBeUndefined();
    // No courier was rated, so there is nothing to correct.
    expect((await t.adminApi.post(`/api/admin/ratings/${doc._id}/correct`, { action: 'edit', reason: 'تجربة', stars: 1, reasons: [] })).status).toBe(404);
  });

  it('offers an exchange only within the shop\'s own periods', async () => {
    const t = await setup();
    const care = [{ name: 'فوم تنظيف', sku: 'addon-foam', quantity: 1, price: 10000 }];
    const help = async (days, extra = {}) => {
      const order = await newOrder(t.courier, t.admin, 'delivered', { deliveredAt: new Date(Date.now() - days * DAY), ...extra });
      const { sizeOpen, defectOpen } = (await pub('rating/open', { key: ratingKeyOf(order._id) })).body.help;
      return [sizeOpen, defectOpen];
    };
    expect(await help(14)).toEqual([true, true]);
    expect(await help(15)).toEqual([false, true]);
    expect(await help(14, { items: care })).toEqual([false, true]);
    expect(await help(15, { items: care })).toEqual([false, false]);
  });

  it('a bad rating or a note reaches the administrator', async () => {
    const t = await setup();
    expect((await rate(t.order)).status).toBe(201);
    expect(await Notification.countDocuments({ type: { $in: ['rating_received', 'bad_rating'] } })).toBe(0);
    const second = await newOrder(t.courier, t.admin);
    expect((await rate(second, { size: 'small', courier: 1, courierReasons: [] })).status).toBe(201);
    const rows = await Notification.find({ type: 'bad_rating' }).lean();
    expect(rows).toHaveLength(1);
    expect(String(rows[0].user)).toBe(String(t.admin._id));
  });
});

describe('sending the link', () => {
  afterEach(() => {
    setMailTransport(null);
    delete process.env.CUSTOMER_EMAILS_MODE;
    delete process.env.CUSTOMER_EMAILS_TEST_TO;
    resetConfig();
  });

  it('is off for real orders until the owner turns it on; a test order works before that', async () => {
    const t = await setup();
    const url = `/api/admin/orders/${t.order._id}/rating-link`;
    expect((await t.adminApi.post(url)).body.error.code).toBe('RATINGS_OFF');
    const trial = await newOrder(t.courier, t.admin, 'delivered', { isTest: true });
    expect((await t.adminApi.post(`/api/admin/orders/${trial._id}/rating-link`)).status).toBe(200);

    expect((await t.adminApi.patch('/api/admin/ratings/settings', { customerRatings: true })).body.settings).toEqual({ customerRatings: true, courierScores: false });
    const res = await t.adminApi.post(url);
    expect(res.body.path).toBe(`/rate/${ratingKeyOf(t.order._id)}`);
    const card = (await t.adminApi.get(`/api/admin/orders/${t.order._id}/ratings`)).body;
    expect(card).toMatchObject({ delivered: true, canSend: true, rating: null });
    expect(card.sentAt).toBeTruthy();
    // The activity log says it was sent, without the link itself.
    const log = await StaffActivity.findOne({ action: 'order.rating_link_sent' }).lean();
    expect(JSON.stringify(log)).not.toContain(ratingKeyOf(t.order._id).slice(24));
    await rate(t.order);
    expect((await t.adminApi.post(url)).body.error.code).toBe('ALREADY_RATED');
  });

  it('goes with the «تم التسليم» email only while it is on, and the email says nothing of the courier', async () => {
    const sent = [];
    setMailTransport({ sendMail: async (m) => sent.push(m) });
    process.env.CUSTOMER_EMAILS_MODE = 'live';
    resetConfig();
    const t = await setup({ set: { 'customer.email': 'buyer@example.com' } });
    const second = await newOrder(t.courier, t.admin, 'delivered', { 'customer.email': 'buyer@example.com' });
    await queueCustomerEmail(t.order, 'delivered');
    await sendDueCustomerEmails();
    await updateRatingSettings({ customerRatings: true });
    await queueCustomerEmail(second, 'delivered');
    await sendDueCustomerEmails();
    expect(sent).toHaveLength(2);
    expect(sent[0].html).not.toContain('/rate/');
    expect(sent[1].html).toContain(`/rate/${ratingKeyOf(second._id)}`);
    expect(sent[1].html + sent[1].text).not.toMatch(/محمود|المندوب/);
    expect((await OrderRating.findOne({ order: second._id }).lean()).emailedAt).toBeTruthy();
  });
});

describe('the courier rates the customer', () => {
  it('asks nothing for real orders while the switch is off', async () => {
    const t = await setup({ status: 'out_for_delivery' });
    expect((await deliver(t, t.order)).status).toBe(201);
    expect(await pendingOf(t)).toBeNull();
    expect(await CustomerScore.countDocuments({})).toBe(0);
  });

  it('after the delivery is recorded, and before the next order', async () => {
    const t = await setup({ status: 'out_for_delivery' });
    await updateRatingSettings({ courierScores: true });
    const next = await newOrder(t.courier, t.admin, 'assigned', { labels: { printedAt: new Date(), total: 1 }, parcels: [{ n: 1, content: 'حذاء', pickedUpAt: new Date(), pickedUpBy: t.courier._id }] });
    expect((await deliver(t, t.order)).status).toBe(201);
    expect(await pendingOf(t)).toMatchObject({ number: String(t.order.easyOrdersShortId), customer: 'عميل اختبار' });
    expect((await start(t, next)).body.error.code).toBe('RATING_PENDING');
    expect((await fail(t, next, 'no_answer')).body.error.code).toBe('RATING_PENDING');

    for (const body of [{ stars: 1, reasons: [] }, { stars: 2, reasons: ['other'] }, { stars: 2, reasons: ['other'], note: ' ' }, { stars: 1, reasons: ['respectful'] }, { stars: 5, reasons: ['attitude'] }, { stars: 0, reasons: [] }, { stars: 4, reasons: [], extra: 1 }]) {
      expect((await score(t, body)).status, JSON.stringify(body)).toBe(400);
    }
    const id = (await pendingOf(t)).id;
    expect((await score(t, { stars: 5, reasons: ['respectful', 'money_ready'], note: 'ممتاز' })).status).toBe(201);
    expect((await t.courierApi.post(`/api/courier/ratings/${id}`, { stars: 1, reasons: ['attitude'] })).body.error.code).toBe('ALREADY_RATED');
    expect(await pendingOf(t)).toBeNull();
    expect((await start(t, next)).status).toBe(200);
    expect((await CustomerScore.findById(id).lean())).toMatchObject({ score: { stars: 5, reasons: ['respectful', 'money_ready'] }, note: 'ممتاز', phoneNormalized: PHONE });
  });

  it('only when he met the customer, and once when a rejected report is sent again', async () => {
    const t = await setup({ status: 'out_for_delivery' });
    await updateRatingSettings({ courierScores: true });
    await fail(t, t.order, 'no_answer');
    expect(await pendingOf(t)).toBeNull();
    const refused = await newOrder(t.courier, t.admin, 'out_for_delivery');
    await fail(t, refused, 'customer_refused');
    expect((await pendingOf(t)).number).toBe(String(refused.easyOrdersShortId));
    await score(t, { stars: 3, reasons: [] });

    const again = await newOrder(t.courier, t.admin, 'out_for_delivery');
    expect((await deliver(t, again)).status).toBe(201);
    const review = await DeliveryReview.findOne({ order: again._id }).lean();
    await score(t, { stars: 4, reasons: [] });
    expect((await t.adminApi.post(`/api/admin/delivery-reviews/${review._id}/reject`, { reason: 'المبلغ غير واضح' })).status).toBe(200);
    expect((await deliver(t, again)).status).toBe(201);
    expect(await pendingOf(t)).toBeNull();
  });

  it('after an exchange visit too', async () => {
    const t = await setup();
    await updateRatingSettings({ courierScores: true });
    const x = await Exchange.create({ order: t.order._id, seq: 1, kind: 'return', reason: 'size', status: 'out', courier: t.courier._id, amount: 0, pairs: [{ n: 1, ref: 'P1', old: { name: 'حذاء', price: 50000 } }], parcels: [{ type: 'R', n: 1, pickedUpAt: new Date() }], createdBy: t.admin._id });
    const res = await t.courierApi.post(`/api/courier/exchanges/${x._id}/report`, { outcome: 'done', codes: [`SOL:${t.order.easyOrdersShortId}-R1`] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await pendingOf(t)).number).toBe(String(t.order.easyOrdersShortId));
    expect(String((await CustomerScore.findOne({}).lean()).exchange)).toBe(String(x._id));
  });

  it('belongs to that courier only', async () => {
    const t = await setup();
    await updateRatingSettings({ courierScores: true });
    await askForScore({ courier: t.courier, orderId: t.order._id });
    const { id } = await pendingOf(t);
    const other = await loginAs(await createUser('courier'));
    expect((await other.post(`/api/courier/ratings/${id}`, { stars: 5, reasons: [] })).status).toBe(404);
    expect((await other.get('/api/courier/rating')).body).toEqual({ pending: null, tip: null });
  });

  it('switching it off frees him at once', async () => {
    const t = await setup();
    await updateRatingSettings({ courierScores: true });
    await askForScore({ courier: t.courier, orderId: t.order._id });
    expect(await pendingOf(t)).not.toBeNull();
    await updateRatingSettings({ courierScores: false });
    expect(await pendingOf(t)).toBeNull();
  });

  it('never sees a rating: only short advice, and only from enough ratings', async () => {
    const t = await setup({ status: 'assigned' });
    const add = (part) => OrderRating.create({ order: new Order()._id, courier: t.courier._id, answeredAt: new Date(), overall: 3, courierPart: part, courierNotes: { courier: 'سر العميل' } });
    for (let i = 0; i < 4; i += 1) await add({ stars: 1, reasons: ['attitude'], called: 'no', onTime: 'yes' });
    expect(await courierTip(t.courier._id)).toBeNull();
    await add({ stars: 5, reasons: ['respectful'], called: 'yes', onTime: 'yes' });
    expect(await courierTip(t.courier._id)).toBe(COURIER_TIPS.not_called); // a tie: the first in the list
    // The customer of his order once got a bad rating from another courier.
    await CustomerScore.create({ courier: t.admin._id, order: new Order()._id, day: '2026-10-01', at: new Date(), phoneNormalized: PHONE, scoredAt: new Date(), score: { stars: 1, reasons: ['price_argument'] }, note: 'عميل متعب' });
    const page = await t.courierApi.get(`/api/courier/orders/${t.order._id}`);
    expect(page.body.tip).toBe(VISIT_TIPS.price_argument);
    const texts = [page, await t.courierApi.get('/api/courier/rating'), await t.courierApi.get('/api/courier/orders?scope=active'), await t.courierApi.get('/api/auth/notifications')].map((r) => JSON.stringify(r.body));
    for (const text of texts) expect(text).not.toMatch(/سر العميل|عميل متعب|"stars"|"reasons"|"score|average|courierPart|customerHistory/);
    for (const path of ['/api/admin/ratings', `/api/admin/orders/${t.order._id}/ratings`]) expect((await t.courierApi.get(path)).status).toBe(403);
  });
});

describe('what staff see and decide', () => {
  const bad = (t, over = {}) => CustomerScore.create({ courier: t.courier._id, order: new Order()._id, day: '2026-10-01', at: new Date(), phoneNormalized: PHONE, scoredAt: new Date(), score: { stars: 1, reasons: ['attitude'] }, note: 'رفع صوته', ...over });
  const history = async (t, o = t.order) => (await t.adminApi.get(`/api/admin/orders/${o._id}`)).body.order.customerHistory;

  it('the customer’s next order carries the couriers’ opinion, good or bad, and never blacklists him', async () => {
    const t = await setup({ status: 'new' });
    expect((await history(t)).courierScores).toMatchObject({ count: 0 });
    await bad(t, { score: { stars: 5, reasons: ['respectful'] }, note: undefined, scoredAt: new Date(Date.now() - DAY) });
    expect(await history(t)).toMatchObject({ level: 'new', courierScores: { count: 1, bad: 0, average: 5 } });
    await bad(t);
    expect(await history(t)).toMatchObject({ level: 'moderate', courierScores: { count: 2, bad: 1, average: 3, last: { stars: 1, reasons: ['attitude'], note: 'رفع صوته' } } });
    await bad(t);
    expect((await history(t)).level).toBe('high');
    expect(await BlacklistEntry.countDocuments({})).toBe(0);
  });

  it('classifies without ever lowering a warning', () => {
    expect(classifyCustomer({ delivered: 5 }, { bad: 0, average: 5 }).level).toBe('good');
    expect(classifyCustomer({ delivered: 5 }, { bad: 1, average: 4 }).level).toBe('moderate');
    expect(classifyCustomer({ delivered: 1, refused: 4 }, { bad: 0, average: 5 }).level).toBe('high');
    expect(classifyCustomer({ delivered: 5 }, { bad: 2, average: 3 }).level).toBe('moderate');
  });

  it('the administrator edits, cancels and restores a score; the first one is kept', async () => {
    const t = await setup({ status: 'new' });
    const s = await bad(t);
    const url = `/api/admin/customer-scores/${s._id}/correct`;
    expect((await t.adminApi.post(url, { action: 'void' })).status).toBe(400); // a reason is required
    expect((await t.adminApi.post(url, { action: 'edit', reason: 'سمعت الطرفين', stars: 4, reasons: ['attitude'] })).status).toBe(400);
    expect((await t.adminApi.post(url, { action: 'edit', reason: 'سمعت الطرفين', stars: 4, reasons: ['respectful'] })).status).toBe(200);
    expect((await history(t)).courierScores).toMatchObject({ bad: 0, average: 4 });
    expect((await t.adminApi.post(url, { action: 'void', reason: 'غير صحيح' })).status).toBe(200);
    expect((await history(t)).courierScores.count).toBe(0);
    expect((await t.adminApi.post(url, { action: 'void', reason: 'غير صحيح' })).status).toBe(409);
    expect((await t.adminApi.post(url, { action: 'restore', reason: 'رجعت في رأيي' })).status).toBe(200);
    expect(await CustomerScore.findById(s._id).lean()).toMatchObject({ voided: false, original: null, score: { stars: 1, reasons: ['attitude'] }, changes: [{ action: 'edit' }, { action: 'void' }, { action: 'restore' }] });
    expect(await StaffActivity.countDocuments({ action: 'order.customer_score_corrected' })).toBe(3);
  });

  it('the same for the customer’s rating of the courier: his other answers stay', async () => {
    const t = await setup();
    await rate(t.order, { overall: 2, courier: 1, courierReasons: ['attitude'], called: 'no' });
    const r = await OrderRating.findOne({}).lean();
    const url = `/api/admin/ratings/${r._id}/correct`;
    expect((await t.adminApi.post(url, { action: 'edit', reason: 'المندوب اتصل فعلًا', stars: 3, reasons: [], called: 'yes', overall: 5 })).status).toBe(400);
    expect((await t.adminApi.post(url, { action: 'edit', reason: 'المندوب اتصل فعلًا', stars: 3, reasons: [], called: 'yes' })).status).toBe(200);
    expect(await OrderRating.findById(r._id).lean()).toMatchObject({ overall: 2, courierPart: { stars: 3, called: 'yes', onTime: 'yes' }, original: { stars: 1, called: 'no' } });
    await t.adminApi.post(url, { action: 'void', reason: 'غير صحيح' });
    const { summary } = (await t.adminApi.get('/api/admin/ratings')).body;
    expect(summary).toMatchObject({ count: 1, overall: { average: 2 }, courier: { average: null, count: 0 }, calledRate: null });
  });

  it('a moderator reads by section, and corrects nothing', async () => {
    const t = await setup();
    await rate(t.order, { notes: { courier: 'ملاحظة عن المندوب', shoe: 'ملاحظة عن الحذاء' } });
    const s = await bad(t, { order: t.order._id });
    const as = async (sections) => loginAs(await createUser('moderator', { permissions: { sections, dangerous: [], fields: [] } }));
    const orders = await as({ orders: 'edit' });
    const card = (await orders.get(`/api/admin/orders/${t.order._id}/ratings`)).body;
    expect(card.scores).toHaveLength(1);
    expect(card.rating.notes).toEqual({ shoe: 'ملاحظة عن الحذاء' });
    expect(card.rating.courierPart).toBeUndefined();
    expect((await orders.get('/api/admin/ratings')).status).toBe(403);
    expect((await orders.post(`/api/admin/orders/${t.order._id}/rating-link`)).status).toBe(403); // no phone grant
    expect((await orders.post(`/api/admin/customer-scores/${s._id}/correct`, { action: 'void', reason: 'تجربة' })).status).toBe(403);
    const couriers = await as({ couriers: 'edit' });
    const page = await couriers.get('/api/admin/ratings');
    expect(page.status).toBe(200);
    expect(page.body.scores).toHaveLength(1); // what is on the orders is open to every employee
    expect((await couriers.patch('/api/admin/ratings/settings', { customerRatings: true })).status).toBe(403);
    const finance = await as({ finance: 'edit' }); // orders are open to every employee, to read only
    expect((await finance.get(`/api/admin/orders/${t.order._id}/ratings`)).status).toBe(200);
    expect((await finance.post(`/api/admin/orders/${t.order._id}/rating-link`)).status).toBe(403);
  });

  it('the ratings page counts, marks a quarrel and lists who did not rate', async () => {
    const t = await setup();
    await rate(t.order, { overall: 4, courier: 2, courierReasons: ['rushed'], onTime: 'late' });
    await bad(t, { order: t.order._id });
    const silent = await newOrder(t.courier, t.admin);
    const { body } = await t.adminApi.get(`/api/admin/ratings?courier=${t.courier._id}&path=ratings`); // the Vercel rewrite adds `path`
    expect(body.summary).toMatchObject({ count: 1, overall: { average: 4 }, courier: { average: 2 }, calledRate: 100, onTimeRate: 0, reasons: { rushed: 1 }, choices: { onTime: { late: 1 } } });
    expect(body.items[0].bothBad).toBe(true);
    expect(body.unrated).toMatchObject({ count: 1, items: [{ easyOrdersShortId: silent.easyOrdersShortId }] });
    expect(body.scores).toHaveLength(1);
  });

  it('test orders never touch the real figures, and marking an order later moves its ratings too', async () => {
    const t = await setup();
    await rate(t.order);
    await bad(t, { order: t.order._id });
    await setTestFlag(t.admin, t.order._id, true);
    const real = (await t.adminApi.get('/api/admin/ratings')).body;
    expect([real.summary.count, real.scores.length, real.unrated.count]).toEqual([0, 0, 0]);
    expect((await t.adminApi.get('/api/admin/ratings?test=only')).body.summary.count).toBe(1);
    const next = await newOrder(t.courier, t.admin, 'new');
    expect((await history(t, next)).courierScores.count).toBe(0);
    const trial = await newOrder(t.courier, t.admin, 'new', { isTest: true });
    expect((await history(t, trial)).courierScores.count).toBe(1);
  });
});

describe('codes and texts', () => {
  const read = (path) => readFileSync(new URL(`../../client/${path}`, import.meta.url), 'utf8');
  it('every code has a text on the customer’s page (both languages) and on our screens', () => {
    const page = read('public/rate.js');
    const [ar, en] = [page.slice(page.indexOf('ar: {'), page.indexOf('en: {')), page.slice(page.indexOf('en: {'), page.indexOf('const root'))];
    const ui = read('src/features/ratings/ratingUi.js');
    const codes = [...RATING_QUESTIONS, ...COURIER_REASONS.bad, ...COURIER_REASONS.good, ...Object.values(RATING_CHOICES).flat()];
    for (const code of codes) {
      for (const text of [ar, en]) expect(text).toMatch(new RegExp(`\\b${code}: `));
      if (!['overall', 'courier'].includes(code)) expect(ui).toMatch(new RegExp(`\\b${code}: `));
    }
    for (const code of [...SCORE_REASONS.bad, ...SCORE_REASONS.good]) expect(ui).toMatch(new RegExp(`\\b${code}: `));
    for (const code of SCORE_REASONS.bad) expect(VISIT_TIPS[code]).toBeTruthy();
  });
});
