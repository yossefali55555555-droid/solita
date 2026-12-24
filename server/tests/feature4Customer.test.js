import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetConfig } from '../src/config/env.js';
import { COMPLAINT_LIMITS } from '../src/constants/complaints.js';
import { Complaint, ComplaintMessage, CustomerEmail, Order, OrderPhoto, StaffActivity } from '../src/models/index.js';
import { setBlobAdapter } from '../src/services/blobService.js';
import { issuePass, readPass } from '../src/services/customerComplaintService.js';
import { sendDueCustomerEmails } from '../src/services/customerEmailService.js';
import { issuePass as exchangePass } from '../src/services/customerExchangeService.js';
import { setMailTransport } from '../src/services/mailService.js';
import { sweepOrderPhotos } from '../src/services/orderPhotoService.js';
import { openRating, ratingKeyOf } from '../src/services/ratingService.js';
import { adminUser, createAssignedOrder, createOrder, createUser, getTestApp, loginAs } from './helpers.js';

// Feature 4-2: the customer's own page for complaints and suggestions.

const STOREFRONT = 'https://solita.myeasyorders.com';
const PHONE = '01112223333';
const DAY = 86_400_000;
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(300, 7)]);
const base = { kind: 'complaint', type: 'delivery', text: 'الطلب تأخر يومين' };

const files = new Map();
const sent = [];
beforeEach(() => {
  files.clear();
  sent.length = 0;
  setBlobAdapter({
    put: async (p, body, contentType) => void files.set(p, { body, contentType }),
    get: async (p) => (files.has(p) ? { stream: new Blob([files.get(p).body]).stream(), contentType: files.get(p).contentType, size: 1 } : null),
    del: async (list) => list.forEach((p) => files.delete(p)),
  });
  setMailTransport({ sendMail: async (m) => sent.push(m) });
});
afterEach(() => {
  setBlobAdapter(null);
  setMailTransport(null);
  delete process.env.CUSTOMER_EMAILS_MODE;
  resetConfig();
});

let n = 0;
const nextIp = () => {
  n += 1;
  return `10.8.${Math.floor(n / 250)}.${(n % 250) + 1}`;
};
const pub = (path, body, { origin = STOREFRONT, from = nextIp() } = {}) => request(getTestApp()).post(`/api/public/complaints${path}`).set('Origin', origin).set('X-Forwarded-For', from).send(body);
const upload = (pass, body = WEBP, type = 'image/webp') => request(getTestApp()).post('/api/public/complaints/photos').set('Origin', STOREFRONT).set('X-Forwarded-For', nextIp()).set('X-Complaint-Pass', pass).set('Content-Type', type).send(body);
const send = (over = {}) => pub('', { ...base, phone: PHONE, ...over });
const track = (number, contact = PHONE) => pub('/track', { number, contact });

async function setup({ open = true } = {}) {
  const admin = await adminUser();
  const adminApi = await loginAs(admin);
  if (open) expect((await adminApi.patch('/api/admin/complaints/settings', { customerPage: true })).status).toBe(200);
  return { admin, adminApi };
}
const ok = async (req, status = 200) => {
  const res = await req;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
};
const reply = (api, id, body) => ok(api.post(`/api/admin/complaints/${id}/messages`, { kind: 'reply', ...body }));
const solve = (api, id) => ok(api.post(`/api/admin/complaints/${id}/move`, { action: 'solve', text: 'وصل البديل اليوم' }));

describe('the owner’s switch', () => {
  it('off: nobody can send, except with a test order, and an earlier one can still be followed', async () => {
    const { adminApi } = await setup();
    const { number } = await ok(send(), 201);
    expect((await request(getTestApp()).get('/api/public/complaints/settings')).body).toEqual({ ok: true, open: true, photos: { available: true, max: 3 } });
    await ok(adminApi.patch('/api/admin/complaints/settings', { customerPage: false }));
    expect((await request(getTestApp()).get('/api/public/site-config')).body.settings.complaints).toEqual({ open: false });
    expect((await send()).body.error.code).toBe('PAGE_CLOSED');
    await ok(track(number));

    const order = await createOrder({ short_id: 91001 });
    await Order.updateOne({ _id: order._id }, { $set: { isTest: true } });
    expect((await send({ orderNumber: '91001', phone: '01000000009' })).body.error.code).toBe('PAGE_CLOSED'); // not his phone
    const trial = await ok(send({ orderNumber: '91001' }), 201);
    expect(await Complaint.findOne({ number: trial.number }).lean()).toMatchObject({ isTest: true, source: 'site' });
    expect((await adminApi.get('/api/admin/complaints/stats?days=30')).body).toMatchObject({ complaints: 1, settings: { customerPage: false } });
    expect(await StaffActivity.countDocuments({ action: 'settings.complaints' })).toBe(2);
  });

  it('is the administrator’s only', async () => {
    await setup();
    const agent = await loginAs(await createUser('moderator', { permissions: { sections: { complaints: 'edit' }, dangerous: [], fields: [] } }));
    expect((await agent.patch('/api/admin/complaints/settings', { customerPage: false })).status).toBe(403);
  });
});

describe('writing', () => {
  it('needs only the type, the details and a phone or an email', async () => {
    await setup();
    const body = await ok(send({ phone: '+20 111 222 3333' }), 201);
    expect(body).toMatchObject({ number: expect.stringMatching(/^ST-\d{5}$/), photos: { available: true, max: 3 } });
    expect(await Complaint.findOne({ number: body.number }).lean()).toMatchObject({ phoneNormalized: PHONE, email: null, name: '', source: 'site', createdBy: null, status: 'received', isTest: false });
    await ok(send({ phone: '', email: 'Buyer@Example.com', kind: 'idea', type: 'product', text: 'مقاسات أكبر' }), 201);
    for (const bad of [{ phone: undefined }, { phone: '123' }, { email: 'nope' }, { text: 'لا' }, { type: 'nope' }, { kind: 'idea', type: 'courier' }, { extra: 'I am a robot' }, { isTest: true }, { source: 'call' }, { orderNumber: { $gt: 0 } }]) {
      expect((await send(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await pub('', { ...base, phone: PHONE }, { origin: 'https://evil.example' })).status).toBe(403);
  });

  it('ties the order only to its own phone or email, and never says whether the number is right', async () => {
    const { admin } = await setup();
    const courier = await createUser('courier');
    const order = await createAssignedOrder(courier, admin, { short_id: 91002 });
    await Order.updateOne({ _id: order._id }, { $set: { 'customer.email': 'buyer@example.com' } });
    const about = async (over) => {
      const body = await ok(send({ type: 'courier', orderNumber: '#٩١٠٠٢', ...over }), 201);
      expect(Object.keys(body).sort()).toEqual(['number', 'ok', 'pass', 'photos']);
      return Complaint.findOne({ number: body.number }).lean();
    };
    expect(await about()).toMatchObject({ order: order._id, courier: courier._id, typedOrder: '' });
    expect(await about({ phone: undefined, email: 'buyer@example.com' })).toMatchObject({ order: order._id });
    expect(await about({ phone: '01000000009' })).toMatchObject({ order: null, courier: null, typedOrder: '91002' });
    expect(await about({ phone: '01000000009', orderNumber: '99999' })).toMatchObject({ order: null, typedOrder: '99999' });
  });

  it('keeps links out of the name that goes into our email', async () => {
    await setup();
    const { number } = await ok(send({ name: 'Win at evil.example/x?a=1 منى' }), 201);
    expect((await Complaint.findOne({ number }).lean()).name).toBe('Win at evil example x a منى');
  });

  it('stops one contact after a few a day, one address after a few a minute, and the whole site after many an hour', async () => {
    await setup();
    for (let i = 0; i < COMPLAINT_LIMITS.perContactDay; i += 1) await ok(send(), 201);
    expect((await send()).body.error.code).toBe('TOO_MANY');
    expect((await send({ email: 'other@example.com' })).body.error.code).toBe('TOO_MANY'); // the same phone
    const from = nextIp();
    const codes = [];
    for (let i = 0; i < 6; i += 1) codes.push((await pub('', { ...base, phone: `0100000${1000 + i}` }, { from })).status);
    expect(codes).toEqual([201, 201, 201, 201, 201, 429]);
    for (let i = 0; i < COMPLAINT_LIMITS.perHour - 10; i += 1) await ok(send({ phone: `0100000${2000 + i}` }), 201);
    expect((await send({ phone: '01000009999' })).status).toBe(503);
  });
});

describe('following it', () => {
  it('opens with the number and the contact he left, in any format', async () => {
    await setup();
    const { number } = await ok(send({ email: 'buyer@example.com' }), 201);
    const digits = number.slice(3);
    for (const [no, contact] of [[number, PHONE], [digits, '+201112223333'], [`st ${digits}`, 'Buyer@Example.com']]) {
      expect((await ok(track(no, contact))).complaint).toMatchObject({ number, status: 'received', canReply: true, canAnswer: false, messages: [{ from: 'you', text: base.text, photos: 0 }] });
    }
  });

  it('answers a wrong number and a wrong contact the same way, and stops guessing', async () => {
    await setup();
    const { number } = await ok(send(), 201);
    const missing = number === 'ST-10000' ? 'ST-10001' : 'ST-10000';
    const wrong = [await track(number, '01000000009'), await track(missing), await track(number, 'x@example.com')];
    for (const res of wrong) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual(wrong[0].body);
    }
    for (let i = 0; i < COMPLAINT_LIMITS.triesPerNumber; i += 1) await track(number, `0100000${3000 + i}`);
    expect((await track(number)).status).toBe(429);
    for (let i = 0; i <= COMPLAINT_LIMITS.triesPerContact; i += 1) await track(`ST-${20000 + i}`, '01222222222');
    expect((await track('ST-30000', '01222222222')).status).toBe(429);
    expect((await pub('/track', { number: { $ne: '' }, contact: PHONE })).status).toBe(400);
  });

  it('shows his words and our replies only', async () => {
    const { adminApi } = await setup();
    const agent = await createUser('moderator', { name: 'سارة أحمد', permissions: { sections: { complaints: 'edit' }, dangerous: [], fields: [] } });
    const agentApi = await loginAs(agent);
    const { number, pass } = await ok(send({ name: 'منى' }), 201);
    const c = await Complaint.findOne({ number }).lean();
    await ok(agentApi.post(`/api/admin/complaints/${c._id}/messages`, { kind: 'note', text: 'عميل صعب' }));
    await ok(agentApi.post(`/api/admin/complaints/${c._id}/messages`, { kind: 'customer', text: 'كلمني وكان متضايق' }));
    await reply(agentApi, c._id, { text: 'نراجع الأمر مع التوصيل' });
    const { complaint } = await ok(pub('/view', { pass }));
    expect(complaint.messages.map((m) => [m.from, m.text])).toEqual([['you', base.text], ['us', 'نراجع الأمر مع التوصيل']]);
    const text = JSON.stringify(complaint);
    for (const secret of ['سارة', 'عميل صعب', 'متضايق', PHONE, 'منى', String(c._id), String(agent._id)]) expect(text).not.toContain(secret);

    // Written down by an employee: he learns that, not the employee's words.
    const { complaint: ours } = await ok(adminApi.post('/api/admin/complaints', { ...base, source: 'call', phone: '01099999999', text: 'اتصل متضايق' }), 201);
    expect((await ok(track(ours.number, '01099999999'))).complaint).toMatchObject({ takenByUs: true, messages: [] });
  });

  it('accepts only our own pass, for this page, for an hour', async () => {
    await setup();
    const { pass, number } = await ok(send(), 201);
    const { _id } = await Complaint.findOne({ number }).lean();
    expect(readPass(pass)).toBe(String(_id));
    const old = issuePass(_id, Date.now() - 61 * 60_000);
    for (const bad of [old, exchangePass(_id), `${pass.slice(0, -1)}${pass.endsWith('A') ? 'B' : 'A'}`]) {
      expect((await pub('/view', { pass: bad })).body.error.code).toBe('PASS_EXPIRED');
      expect((await upload(bad)).status).toBe(401);
    }
  });
});

describe('answering us', () => {
  it('his reply starts our clock again', async () => {
    const { adminApi } = await setup();
    const { number, pass } = await ok(send(), 201);
    const { _id } = await Complaint.findOne({ number }).lean();
    await reply(adminApi, _id, { text: 'ما لون الحذاء؟', wait: true });
    expect((await ok(pub('/view', { pass }))).complaint.status).toBe('waiting');
    const { complaint } = await ok(pub('/reply', { pass, text: 'أسود' }), 201);
    expect(complaint).toMatchObject({ status: 'reviewing', messages: [{}, { from: 'us' }, { from: 'you', text: 'أسود' }] });
    const c = await Complaint.findById(_id).lean();
    expect(c.replyDue).toBeTruthy();
    expect(c.waitingSince).toBeNull();
    for (let i = 1; i < COMPLAINT_LIMITS.writesPerHour; i += 1) await ok(pub('/reply', { pass, text: 'تفاصيل' }), 201);
    expect((await pub('/reply', { pass, text: 'تفاصيل' })).status).toBe(429);
  });

  it('after the solution: no opens it again with his reason, yes closes it with his stars', async () => {
    const { adminApi } = await setup();
    const { number, pass } = await ok(send(), 201);
    const { _id } = await Complaint.findOne({ number }).lean();
    expect((await pub('/answer', { pass, solved: true })).body.error.code).toBe('NOT_NOW'); // nothing solved yet
    await solve(adminApi, _id);
    expect((await pub('/reply', { pass, text: 'شكرًا' })).body.error.code).toBe('NOT_NOW');
    expect((await pub('/answer', { pass, solved: false })).status).toBe(400); // says why
    const reopened = await ok(pub('/answer', { pass, solved: false, text: 'لم يصل البديل' }));
    expect(reopened.complaint).toMatchObject({ status: 'reviewing', canReply: true });
    expect(reopened.complaint.messages.at(-1)).toMatchObject({ from: 'you', text: 'لم يصل البديل' });
    expect(await Complaint.findById(_id).lean()).toMatchObject({ reopenCount: 1, solvedAt: null, replyDue: expect.any(Date) });
    await solve(adminApi, _id);
    expect((await pub('/answer', { pass, solved: true, stars: 6 })).status).toBe(400);
    expect((await ok(pub('/answer', { pass, solved: true, stars: 4 }))).complaint).toMatchObject({ status: 'closed', stars: 4, canReply: false, canAnswer: false });
    expect((await pub('/answer', { pass, solved: false, text: 'غيّرت رأيي' })).status).toBe(422);
    expect((await adminApi.get('/api/admin/complaints/stats?days=30')).body).toMatchObject({ reopened: 1, stars: 4 });
    expect((await adminApi.get(`/api/admin/complaints/${_id}`)).body.messages.map((m) => m.text)).toContain('أكّد العميل الحل من الموقع، وتقييمه 4 من 5');
  });
});

describe('photos', () => {
  it('join his last message, are seen by whoever may see the complaint, and go after 90 days', async () => {
    const { adminApi } = await setup();
    const { number, pass } = await ok(send({ type: 'service' }), 201);
    const { _id } = await Complaint.findOne({ number }).lean();
    for (let i = 0; i < 3; i += 1) await ok(upload(pass), 201);
    expect((await upload(pass)).body.error.code).toBe('PHOTO_LIMIT');
    await ok(pub('/reply', { pass, text: 'وهذه صورة أخرى' }), 201);
    await ok(upload(pass), 201);
    expect((await ok(pub('/view', { pass }))).complaint.messages.map((m) => m.photos)).toEqual([3, 1]);

    const { messages } = (await adminApi.get(`/api/admin/complaints/${_id}`)).body;
    const url = `/api/admin/complaints/${_id}/photos/${messages[0].photos[0]}`;
    const shown = await adminApi.get(url);
    expect(shown.headers).toMatchObject({ 'content-type': 'image/webp', 'x-content-type-options': 'nosniff' });
    const other = await Complaint.findOne({ number: (await ok(send(), 201)).number }).lean();
    expect((await adminApi.get(url.replace(String(_id), String(other._id)))).status).toBe(404); // not of that complaint
    expect((await adminApi.get(`/api/admin/order-photos/${messages[0].photos[0]}`)).status).toBe(404); // nor through the reviews
    const agent = await loginAs(await createUser('moderator', { permissions: { sections: { complaints: 'edit' }, dangerous: [], fields: [] } }));
    expect((await agent.get(url)).status).toBe(404); // a complaint about customer service

    await sweepOrderPhotos(new Date(Date.now() + 2 * DAY));
    expect(files.size).toBe(4);
    await sweepOrderPhotos(new Date(Date.now() + 91 * DAY));
    expect([files.size, await OrderPhoto.countDocuments()]).toEqual([0, 0]);
  });

  it('must be a picture, and need an open complaint with something he just wrote', async () => {
    const { adminApi } = await setup();
    const { number, pass } = await ok(send(), 201);
    expect((await upload(pass, Buffer.from('<svg onload=alert(1)>............'))).body.error.code).toBe('PHOTO_INVALID');
    const { _id } = await Complaint.findOne({ number }).lean();
    await ComplaintMessage.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 2 * 3_600_000) } });
    expect((await upload(pass)).body.error.code).toBe('NOT_NOW');
    await solve(adminApi, _id);
    expect((await upload(pass)).body.error.code).toBe('NOT_NOW');
    setBlobAdapter({ put: async () => { throw new Error('full'); } });
    const second = await ok(send(), 201);
    expect((await upload(second.pass)).body.error).toMatchObject({ code: 'IMAGES_UNAVAILABLE', message: expect.stringContaining('واتساب') });
  });
});

describe('links to the page', () => {
  it('are in the emails and the rating page only while it is open', async () => {
    process.env.CUSTOMER_EMAILS_MODE = 'live';
    resetConfig();
    const { admin, adminApi } = await setup();
    const order = await createAssignedOrder(await createUser('courier'), admin, {}, 'delivered');
    await Order.updateOne({ _id: order._id }, { $set: { deliveredAt: new Date() } });
    const page = `${STOREFRONT}/pages/complaints`;
    const { number } = await ok(send({ email: 'buyer@example.com' }), 201);
    const { _id } = await Complaint.findOne({ number }).lean();
    expect((await openRating({ key: ratingKeyOf(order._id) })).help.complaint).toBe(page);
    expect((await adminApi.get(`/api/admin/complaints/${_id}`)).body.complaint.followLink).toBe(`${page}#n=${number}`);
    await sendDueCustomerEmails();
    expect(await CustomerEmail.findOne({ complaint: _id }).lean()).toMatchObject({ state: 'sent' });
    expect(sent.at(-1).html).toContain(`${page}#n=${number}`);

    await ok(adminApi.patch('/api/admin/complaints/settings', { customerPage: false }));
    await solve(adminApi, _id);
    await sendDueCustomerEmails();
    expect(sent.at(-1).text).toContain('تواصلوا معنا خلال 7 أيام');
    expect(sent.at(-1).html).not.toContain('/pages/complaints');
    expect((await openRating({ key: ratingKeyOf(order._id) })).help.complaint).toBeNull();
  });
});
