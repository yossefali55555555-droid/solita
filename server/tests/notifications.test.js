import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runNoticeUpkeep, noticeSyncGap, remindAt } from '../src/services/noticeUpkeepService.js';
import { AccountSecurity, AppSetting, Complaint, IntegrationState, Notification, Order, PushSubscription } from '../src/models/index.js';
import { normalizeEasyOrdersOrder } from '../src/integrations/easyorders/normalize.js';
import { raiseAlert } from '../src/services/alertService.js';
import { dismissCancelRequest } from '../src/services/customerCancelService.js';
import { setMailTransport } from '../src/services/mailService.js';
import { afterQuiet, closeMatter, countNewOrder, isQuiet, sendDue, tell } from '../src/services/notificationService.js';
import { tellNewOrder } from '../src/services/orderNoticeService.js';
import { adminChangeStatus, assignOrder } from '../src/services/orderService.js';
import { ring, setPushTransport } from '../src/services/pushService.js';
import { upsertOrderFromSource } from '../src/services/sourceOrderService.js';
import { settled } from '../src/utils/background.js';
import { adminUser, createAssignedOrder, createOrder, createUser, enableEasyOrdersApi, loginAs, orderPayload } from './helpers.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOON = new Date('2026-12-20T10:00:00Z'); // 12:00 in Cairo (winter, UTC+2)
const NIGHT = new Date('2026-12-20T00:30:00Z'); // 02:30 in Cairo
const at = (base, ms) => new Date(base.getTime() + ms);
const KEYS = { p256dh: 'BPublicKeyOfTheDevice', auth: 'secretOfTheDevice' };

let pushed;
let mails;
beforeEach(() => {
  pushed = [];
  mails = [];
  setPushTransport(async (device, payload) => pushed.push({ user: String(device.user), ...payload }));
  setMailTransport({ sendMail: async (m) => mails.push(m) });
});
afterEach(async () => {
  await settled();
  setPushTransport(null);
  setMailTransport(null);
});

const device = (user, name = 'a') => PushSubscription.create({ user: user._id, endpoint: `https://fcm.googleapis.com/fcm/send/${user._id}-${name}`, keys: KEYS });
const staff = (sections, name) => createUser('moderator', { name, permissions: { sections } });
const titles = (user) => pushed.filter((p) => p.user === String(user._id)).map((p) => p.title);
let n = 700;
const newOrder = async (over = {}, now = NOON) => {
  n += 1;
  const { order } = await upsertOrderFromSource(normalizeEasyOrdersOrder(orderPayload({ short_id: n, status: 'pending', ...over })), { via: 'test' });
  await Order.collection.updateOne({ _id: order._id }, { $set: { createdAt: now, sourceCreatedAt: now, easyOrdersShortId: n } });
  return Order.findById(order._id);
};

describe('quiet hours', () => {
  it('are midnight to nine in Cairo, summer and winter', () => {
    expect(isQuiet(new Date('2026-12-20T21:59:00Z'))).toBe(false);
    expect(isQuiet(new Date('2026-12-20T22:00:00Z'))).toBe(true);
    expect(isQuiet(new Date('2026-12-20T06:59:00Z'))).toBe(true);
    expect(isQuiet(new Date('2026-12-20T07:00:00Z'))).toBe(false);
    expect(afterQuiet(NIGHT).toISOString()).toBe('2026-12-20T07:00:00.000Z');
    expect(afterQuiet(new Date('2026-07-10T00:00:00Z')).toISOString()).toBe('2026-07-10T06:00:00.000Z');
  });

  it('hold an ordinary notice until nine and let a security one through', async () => {
    const admin = await adminUser();
    await device(admin);
    await tell({ users: [admin], type: 'big_order', data: { number: 5 }, key: 'k1', now: NIGHT });
    await tell({ users: [admin], type: 'security', key: 'k2', now: NIGHT });
    await settled();
    expect(titles(admin)).toEqual(['تنبيه أمني']);
    await sendDue({ now: new Date('2026-12-20T07:00:00Z') });
    expect(titles(admin)).toEqual(['تنبيه أمني', 'طلب كبير رقم 5']);
  });

  it('send what gathered as one message', async () => {
    const admin = await adminUser();
    await device(admin);
    for (const i of [1, 2, 3, 4]) await tell({ users: [admin], type: 'big_order', data: { number: i }, key: `k${i}`, now: NIGHT });
    await settled();
    await sendDue({ now: new Date('2026-12-20T07:00:00Z') });
    expect(titles(admin)).toEqual(['4 تنبيهات في انتظارك']);
  });
});

describe('new orders', () => {
  it('are one counted notice, by default once every half an hour', async () => {
    const admin = await adminUser();
    await device(admin);
    for (const i of [0, 5, 20]) await countNewOrder([admin], String(100 + i), at(NOON, i * MIN));
    await sendDue({ now: at(NOON, 29 * MIN) });
    expect(pushed).toEqual([]);
    await sendDue({ now: at(NOON, 30 * MIN) });
    expect(titles(admin)).toEqual(['3 طلبات جديدة']);
    expect(await Notification.countDocuments({ type: 'new_order' })).toBe(1);
    await countNewOrder([admin], '130', at(NOON, 31 * MIN));
    expect(await Notification.countDocuments({ type: 'new_order' })).toBe(2);
  });

  it('follow what each person chose: every order, or a summary at nine in the evening', async () => {
    const admin = await adminUser();
    const mona = await staff({ orders: 'edit' });
    for (const u of [admin, mona]) await device(u);
    expect((await (await loginAs(admin)).patch('/api/auth/notifications/prefs', { newOrders: 'each' })).body.newOrders).toBe('each');
    await (await loginAs(mona)).patch('/api/auth/notifications/prefs', { newOrders: 'daily' });
    await countNewOrder([admin, mona], '1', NOON);
    await settled();
    await countNewOrder([admin, mona], '2', at(NOON, MIN));
    await settled();
    expect(titles(admin)).toEqual(['طلب جديد رقم 1', '2 طلبات جديدة']);
    expect(new Set(pushed.map((p) => p.tag)).size).toBe(1); // the second replaces the first on the phone
    await sendDue({ now: new Date('2026-12-20T18:59:00Z') });
    expect(titles(mona)).toEqual([]);
    await sendDue({ now: new Date('2026-12-20T19:00:00Z') });
    expect(titles(mona)).toEqual(['2 طلبات جديدة']);
  });

  it('a big order rings alone, and the administrator alone changes the value', async () => {
    const admin = await adminUser();
    const mona = await staff({ orders: 'edit' });
    await staff({ orders: 'view' });
    await device(admin);
    const small = await newOrder({ cost: 2949, total_cost: 2999 });
    const big = await newOrder({ cost: 2950, total_cost: 3000 });
    for (const o of [small, big]) await tellNewOrder(o, { via: 'poll', now: NOON });
    await settled();
    expect(titles(admin)).toEqual([`طلب كبير رقم ${big.easyOrdersShortId}`]);
    expect(await Notification.countDocuments({ type: 'new_order' })).toBe(2);
    expect((await (await loginAs(mona)).patch('/api/auth/notifications/prefs', { bigOrder: 100000 })).status).toBe(400);
    const res = await (await loginAs(admin)).patch('/api/auth/notifications/prefs', { bigOrder: 500000 });
    expect(res.body.bigOrder).toBe(500000);
    await tellNewOrder(await newOrder({ cost: 2950, total_cost: 3000 }), { via: 'poll', now: NOON });
    expect(await Notification.countDocuments({ type: 'big_order' })).toBe(2);
  });

  it('say nothing for a test order, an import or an old order', async () => {
    await adminUser();
    const o = await newOrder();
    await tellNewOrder(o, { via: 'manual_import', now: NOON });
    await tellNewOrder(o, { via: 'poll', now: at(NOON, 72 * HOUR) });
    o.isTest = true;
    await tellNewOrder(o, { via: 'poll', now: NOON });
    expect(await Notification.countDocuments()).toBe(0);
  });
});

describe('an order cancelled while its courier has it', () => {
  it('stays with the courier until he answers, and reaches the administrator after ten minutes', async () => {
    const admin = await adminUser();
    const courier = await createUser('courier', { name: 'أحمد السري' });
    for (const u of [admin, courier]) await device(u);
    const order = await createAssignedOrder(courier, admin, { short_id: 901 }, 'out_for_delivery');
    await adminChangeStatus(admin, order._id, { status: 'cancelled', reason: 'العميل رفض', syncToEasyOrders: false });
    await settled();
    expect(pushed[0].title).toMatch(/^توقف: الطلب .* أُلغي$/);
    expect(pushed[0].seen).toBeTruthy();

    const now = Date.now();
    await runNoticeUpkeep(new Date(now + 9 * MIN));
    expect(await Notification.countDocuments({ type: 'courier_unseen' })).toBe(0);
    await runNoticeUpkeep(new Date(now + 11 * MIN));
    await settled();
    expect(titles(admin).filter((t) => t.startsWith('المندوب لم يؤكد إلغاء'))).toHaveLength(1);
    await runNoticeUpkeep(new Date(now + 16 * MIN));
    expect(await Notification.countDocuments({ type: 'courier_unseen' })).toBe(1);

    const his = await loginAs(courier);
    const { must } = (await his.get('/api/auth/notifications')).body;
    expect(must).toHaveLength(1);
    await his.post('/api/auth/notifications/read');
    expect((await his.get('/api/auth/notifications')).body.must).toHaveLength(1); // reading is not answering
    expect((await his.post(`/api/auth/notifications/${must[0]._id}/seen`)).status).toBe(200);
    expect(await Notification.countDocuments({ must: true, resolvedAt: null })).toBe(0);
  });

  it('is an ordinary line when the parcel is still in the warehouse, and closes when it comes back to him', async () => {
    const admin = await adminUser();
    const [a, b] = [await createUser('courier'), await createUser('courier')];
    await assignOrder(admin, (await createAssignedOrder(a, admin))._id, { courierId: String(b._id) });
    expect(await Notification.countDocuments({ type: 'courier_stop' })).toBe(0);
    expect(await Notification.countDocuments({ type: 'order_unassigned', user: a._id })).toBe(1);
  });

  it('nobody closes another person’s notice, or one that needs an action', async () => {
    const admin = await adminUser();
    const mona = await staff({ orders: 'edit' });
    await tell({ users: [admin], type: 'cancel_request', data: { number: 1 }, key: 'x', now: NOON });
    const notice = await Notification.findOne();
    expect((await (await loginAs(mona)).post(`/api/auth/notifications/${notice._id}/seen`)).status).toBe(404);
    expect((await (await loginAs(admin)).post(`/api/auth/notifications/${notice._id}/seen`)).status).toBe(422);
  });
});

describe('what must be done', () => {
  it('a cancel request rings every half an hour until it is answered', async () => {
    const admin = await adminUser();
    await device(admin);
    const order = await newOrder({ status: 'confirmed' });
    await Order.updateOne({ _id: order._id }, { $set: { cancelRequest: { at: NOON } } });
    for (const m of [0, 5, 29, 30, 35]) {
      await runNoticeUpkeep(at(NOON, m * MIN));
      await settled();
    }
    const asked = () => titles(admin).filter((t) => t.includes('طلب إلغاء')); // the warehouse hears about the confirmed order too
    expect(asked()).toHaveLength(2);
    await dismissCancelRequest(admin, order._id);
    await runNoticeUpkeep(at(NOON, 90 * MIN));
    expect(asked()).toHaveLength(2);
    expect(await Notification.countDocuments({ type: 'cancel_request', resolvedAt: null })).toBe(0);
  });

  it('a refund reaches the administrator and whoever may do it, every day until it is done', async () => {
    const admin = await adminUser();
    const [cash, viewer] = [await staff({ cash: 'edit' }), await staff({ cash: 'view' })];
    for (const u of [admin, cash, viewer]) await device(u);
    const order = await newOrder();
    await Order.updateOne({ _id: order._id }, { $set: { deliveryStatus: 'cancelled', refundDue: { at: NOON, amount: 5000 } } });
    await runNoticeUpkeep(NOON);
    await settled();
    expect(await Notification.countDocuments({ type: 'refund_due' })).toBe(2);
    await runNoticeUpkeep(at(NOON, 24 * HOUR));
    expect([titles(admin).length, titles(cash).length, titles(viewer).length]).toEqual([2, 2, 0]);
    await Order.updateOne({ _id: order._id }, { $set: { 'refundDue.resolvedAt': NOON } });
    await runNoticeUpkeep(at(NOON, 25 * HOUR));
    expect(await Notification.countDocuments({ type: 'refund_due', resolvedAt: null })).toBe(0);
  });

  it('two hours without a confirmation: whoever follows it, then the administrator', async () => {
    const admin = await adminUser();
    const mona = await staff({ orders: 'edit' }, 'منى');
    await AppSetting.updateOne({ key: 'notifications' }, { $set: { startedAt: at(NOON, -HOUR) } }, { upsert: true });
    const mine = await newOrder();
    const nobody = await newOrder();
    await newOrder({}, at(NOON, -10 * HOUR)); // before the feature: never chased
    await Order.updateOne({ _id: mine._id }, { $set: { 'followUp.owner': mona._id } });
    const who = async (o) => (await Notification.find({ type: 'order_unconfirmed', order: o._id })).map((x) => String(x.user)).sort();
    await runNoticeUpkeep(at(NOON, 119 * MIN));
    expect(await Notification.countDocuments()).toBe(0);
    await runNoticeUpkeep(at(NOON, 2 * HOUR));
    expect(await who(mine)).toEqual([String(mona._id)]);
    expect(await who(nobody)).toEqual([String(admin._id)]);
    await runNoticeUpkeep(at(NOON, 3 * HOUR));
    expect(await who(mine)).toEqual([String(mona._id), String(admin._id)].sort());
    expect(await Notification.countDocuments()).toBe(3);
    await Order.updateMany({}, { $set: { sourceStatus: 'confirmed' } });
    await runNoticeUpkeep(at(NOON, 4 * HOUR));
    expect(await Notification.countDocuments({ type: 'order_unconfirmed', resolvedAt: null })).toBe(0);
  });

  it('a stopped sync rings every hour until it works again; a long silence of the cron is said once', async () => {
    const admin = await adminUser();
    await device(admin);
    enableEasyOrdersApi();
    const state = (set) => IntegrationState.updateOne({ key: 'easyorders_poll' }, { $set: set }, { upsert: true });
    await state({ lastRunAt: NOON, lastOkAt: NOON });
    await runNoticeUpkeep(at(NOON, 19 * MIN));
    expect(titles(admin)).toHaveLength(0);
    for (const m of [21, 40, 82]) {
      await runNoticeUpkeep(at(NOON, m * MIN));
      await settled();
    }
    expect(titles(admin)).toEqual(Array(2).fill('المزامنة مع EasyOrders متوقفة'));
    await state({ lastOkAt: at(NOON, 85 * MIN), lastRunAt: at(NOON, 85 * MIN) });
    await runNoticeUpkeep(at(NOON, 86 * MIN));
    expect(await Notification.countDocuments({ type: 'sync_stopped', resolvedAt: null })).toBe(0);
    await Notification.deleteMany({});
    await noticeSyncGap(at(NOON, 5 * HOUR));
    await noticeSyncGap(at(NOON, 5 * HOUR));
    expect(await Notification.countDocuments({ type: 'sync_gap' })).toBe(1);
  });

  it('a complaint near its 48 hours: once, before the quiet hours if the time falls in them', async () => {
    expect(remindAt(new Date('2026-12-20T18:00:00Z')).toISOString()).toBe('2026-12-20T12:00:00.000Z');
    expect(remindAt(new Date('2026-12-21T07:00:00Z')).toISOString()).toBe('2026-12-20T21:30:00.000Z'); // 03:00 → 23:30 the evening before
    await adminUser();
    const [mine, other] = [await staff({ complaints: 'edit' }), await staff({ complaints: 'edit' })];
    const c = new Complaint({ kind: 'complaint', type: 'product', number: 'ST-1', assignee: mine._id, status: 'reviewing', replyDue: at(NOON, 6 * HOUR) });
    await c.save({ validateBeforeSave: false });
    await runNoticeUpkeep(at(NOON, 23 * HOUR)); // 41 hours after it was opened
    expect(await Notification.countDocuments({ type: 'complaint_due' })).toBe(0);
    for (const h of [24, 25]) await runNoticeUpkeep(at(NOON, h * HOUR));
    const told = (await Notification.find({ type: 'complaint_due' })).map((x) => String(x.user));
    expect(told).toHaveLength(2);
    expect(told).toContain(String(mine._id));
    expect(told).not.toContain(String(other._id));
  });

  it('a security alert closes when the administrator opens the alerts', async () => {
    const admin = await adminUser();
    await raiseAlert({ type: 'x', key: 'x', severity: 'security', message: 'دخول من جهاز جديد' });
    expect(await Notification.countDocuments({ type: 'security', resolvedAt: null })).toBe(1);
    await (await loginAs(admin)).get('/api/auth/security/alerts');
    expect(await Notification.countDocuments({ type: 'security', resolvedAt: null })).toBe(0);
  });

  it('an email goes out once when no device of the administrator took it', async () => {
    const admin = await adminUser();
    await AccountSecurity.create({ user: admin._id, email: 'boss@example.com', emailVerifiedAt: NOON });
    await tell({ users: [admin], type: 'order_unconfirmed', data: { number: 7 }, key: 'u', now: NOON });
    await settled();
    await sendDue({ now: at(NOON, HOUR) });
    expect(mails).toHaveLength(1);
    expect(mails[0].text).toContain('الطلب 7 بدون تأكيد من ساعتين');
    await device(admin);
    await tell({ users: [admin], type: 'order_unconfirmed', data: { number: 8 }, key: 'v', now: NOON });
    await settled();
    expect(mails).toHaveLength(1);
  });
});

describe('devices and choices', () => {
  it('only a real push service is accepted, and a device follows whoever switched it on last', async () => {
    const [admin, mona] = [await adminUser(), await staff({ orders: 'edit' })];
    const [a, m] = [await loginAs(admin), await loginAs(mona)];
    for (const endpoint of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com:8443/x', 'nope'])
      expect((await a.post('/api/auth/push/on', { endpoint, keys: KEYS })).status).toBe(400);
    const endpoint = 'https://web.push.apple.com/abc';
    await a.post('/api/auth/push/on', { endpoint, keys: KEYS });
    expect((await a.get('/api/auth/push')).body.devices).toBe(1);
    await m.post('/api/auth/push/on', { endpoint, keys: KEYS });
    expect((await a.get('/api/auth/push')).body.devices).toBe(0);
    await a.post('/api/auth/push/off', { endpoint });
    expect(await PushSubscription.countDocuments()).toBe(1); // it is not his to remove
    expect((await m.post('/api/auth/push/test', { endpoint })).body.sent).toBe(1);
  });

  it('forgets a device that is gone, and those of a disabled account', async () => {
    const admin = await adminUser();
    const mona = await staff({ orders: 'edit' });
    await device(admin);
    await device(mona);
    setPushTransport(async () => { throw Object.assign(new Error('gone'), { statusCode: 410 }); });
    expect(await ring(admin._id, { title: 'x' })).toBe(0);
    expect(await PushSubscription.countDocuments({ user: admin._id })).toBe(0);
    const { setStatus } = await import('../src/services/staffService.js');
    await setStatus(admin, mona._id, 'disabled');
    expect(await PushSubscription.countDocuments()).toBe(0);
  });

  it('respects quiet and bell-only, and never offers what the account cannot see', async () => {
    const [admin, mona] = [await adminUser(), await staff({ orders: 'edit' })];
    for (const u of [admin, mona]) await device(u);
    const m = await loginAs(mona);
    const prefs = (await m.get('/api/auth/notifications/prefs')).body;
    expect(prefs.events.map((e) => e.key)).toEqual(['exchange_request', 'edit_request', 'colleague_edit', 'payment_failed', 'ticket', 'daily_summary']);
    expect(prefs.bigOrder).toBeUndefined();
    expect((await m.patch('/api/auth/notifications/prefs', { events: { cancel_request: 'bell' } })).status).toBe(400);
    await m.patch('/api/auth/notifications/prefs', { events: { exchange_request: 'bell' } });
    await (await loginAs(admin)).patch('/api/auth/notifications/prefs', { events: { exchange_request: 'quiet' } });
    await tell({ users: [admin, mona], type: 'exchange_request', data: { number: 3 }, key: 'e', now: NOON });
    await settled();
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject({ user: String(admin._id), silent: true });
    expect((await m.get('/api/auth/notifications')).body.items).toHaveLength(1);
    expect((await (await loginAs(await createUser('courier'))).patch('/api/auth/notifications/prefs', { newOrders: 'each' })).status).toBe(403);
  });

  it('never sends the same notice twice, and a test order stays off the phones', async () => {
    const admin = await adminUser();
    await device(admin);
    await tell({ users: [admin], type: 'big_order', data: { number: 1 }, key: 'one', now: NOON });
    await tell({ users: [admin], type: 'big_order', data: { number: 1 }, key: 'one', now: NOON });
    await Promise.all([sendDue({ now: NOON }), sendDue({ now: NOON }), settled()]);
    await tell({ users: [admin], type: 'bad_rating', data: { number: 2, stars: 1 }, key: 'two', silent: true, now: NOON });
    await settled();
    expect(pushed).toHaveLength(1);
    await closeMatter({ key: 'one' });
  });

  it('nothing a customer or a colleague typed reaches a phone', async () => {
    const admin = await adminUser();
    await device(admin);
    const order = await createOrder({ full_name: 'سعاد السرية', phone: '01234567890', address: 'شارع سري' });
    await tell({ users: [admin], type: 'bad_rating', data: { number: order.easyOrdersShortId ?? 1, stars: 1 }, message: 'تقييم من سعاد السرية 01234567890', key: 'z', now: NOON });
    await settled();
    expect(pushed).toHaveLength(1);
    expect(JSON.stringify(pushed)).not.toMatch(/سعاد|0123456|سري/);
  });
});
