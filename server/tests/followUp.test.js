import { describe, expect, it } from 'vitest';
import { Notification, Order, OrderRating, OrderTag, StaffActivity, User } from '../src/models/index.js';
import { recordEvent, SYSTEM_ACTOR, userActor } from '../src/services/auditService.js';
import { adminUser, createAssignedOrder, createOrder, createUser, loginAs, stepUp } from './helpers.js';

const CONFIRM = { 'x-colleague-confirmed': '1' };
const RED = '#b42318';
const staff = (name, sections = { orders: 'edit' }, dangerous = []) => createUser('moderator', { name, permissions: { sections, dangerous, fields: [] } });

async function setup() {
  const admin = await adminUser();
  const [ahmed, sara] = [await staff('أحمد'), await staff('سارة')];
  const [a, m, s] = [await loginAs(admin), await loginAs(ahmed), await loginAs(sara)];
  return { admin, ahmed, sara, a, m, s };
}
const url = (o, path = '') => `/api/admin/orders/${o._id}${path}`;
const numberOf = (o) => String(o.easyOrdersShortId ?? o.easyOrdersId);
const listed = async (api, query) => (await api.get(`/api/admin/orders?${query}`)).body.items.map((o) => o._id).sort();
const ids = (...orders) => orders.map((o) => String(o._id)).sort();
const bell = async (api) => (await api.get('/api/auth/notifications')).body;

describe('order tags', () => {
  it('the administrator makes them, whoever edits orders uses them, an archived one stays on its orders', async () => {
    const { a, m } = await setup();
    expect((await m.post('/api/admin/order-tags', { name: 'مستعجل', color: RED })).status).toBe(403);
    const { tag } = (await a.post('/api/admin/order-tags', { name: 'مستعجل', color: RED })).body;
    expect((await a.post('/api/admin/order-tags', { name: 'مستعجل', color: RED })).body.error.code).toBe('TAG_EXISTS');
    expect((await a.post('/api/admin/order-tags', { name: 'x', color: '#123456' })).status).toBe(400);

    const order = await createOrder();
    const res = await m.patch(url(order, '/tags'), { add: [tag._id] });
    expect(res.status).toBe(200);
    expect(res.body.tags.map((t) => t.name)).toEqual(['مستعجل']);
    const line = await StaffActivity.findOne({ action: 'order.tags_changed' }).lean();
    expect(line.before.tags).toEqual([]);
    expect(line.after.tags).toEqual(['مستعجل']);

    await a.patch(`/api/admin/order-tags/${tag._id}`, { archived: true });
    expect((await m.get('/api/admin/order-tags')).body.items).toEqual([]);
    expect((await m.get('/api/admin/order-tags?all=true')).body.items).toEqual([]); // the archive is the administrator's
    expect((await a.get('/api/admin/order-tags?all=true')).body.items[0]).toMatchObject({ name: 'مستعجل', orders: 1 });
    expect((await m.get(url(order))).body.order.tags[0].name).toBe('مستعجل');
    expect((await m.patch(url(await createOrder(), '/tags'), { add: [tag._id] })).body.error.code).toBe('TAG_UNAVAILABLE');
    expect((await m.patch(url(order, '/tags'), { remove: [tag._id] })).body.tags).toEqual([]);
  });

  it('filters by one tag or more', async () => {
    const { a } = await setup();
    const [t1, t2] = await OrderTag.create([{ name: 'أ', color: RED }, { name: 'ب', color: RED }]);
    const [o1, o2] = [await createOrder(), await createOrder()];
    await createOrder();
    await Order.updateOne({ _id: o1._id }, { $set: { tags: [t1._id] } });
    await Order.updateOne({ _id: o2._id }, { $set: { tags: [t2._id] } });
    expect(await listed(a, `tags=${t1._id}`)).toEqual(ids(o1));
    expect(await listed(a, `tags=${t1._id},${t2._id}`)).toEqual(ids(o1, o2));
    expect((await a.get('/api/admin/orders?tags=nope')).status).toBe(400);
  });
});

describe('the responsible person', () => {
  it('take, transfer, leave; separate from the courier; every step in the log with before and after', async () => {
    const { ahmed, sara, m } = await setup();
    const order = await createOrder({ short_id: 5001 });
    expect((await m.patch(url(order, '/follow-up'), { owner: String(ahmed._id) })).body.followUp.owner.name).toBe('أحمد');
    await m.patch(url(order, '/follow-up'), { done: true });
    const moved = (await m.patch(url(order, '/follow-up'), { owner: String(sara._id) })).body.followUp;
    expect(moved.owner.name).toBe('سارة');
    expect(moved.done).toBe(false); // whoever takes it starts with an open follow-up
    expect((await Order.findById(order._id)).assignedTo).toBeFalsy();
    const lines = await StaffActivity.find({ action: 'order.follow_up_changed' }).sort({ _id: 1 }).lean();
    expect(lines.map((l) => l.sentence)).toEqual([
      `استلام متابعة الطلب ${numberOf(order)}`,
      `متابعة الطلب ${numberOf(order)} من «مفتوح» إلى «خلص»`,
      `تحويل متابعة الطلب ${numberOf(order)} من «أحمد» إلى «سارة»`,
    ]);
    expect(lines[2]).toMatchObject({ before: { owner: 'أحمد' }, after: { owner: 'سارة' } });
    expect(lines.every((l) => !l.onColleague)).toBe(true); // he gave away his own order
  });

  it('only someone who edits orders can be given one, and the screens to choose from say so', async () => {
    const { m, ahmed } = await setup();
    const reader = await staff('قارئ', { orders: 'view' });
    const courier = await createUser('courier');
    const order = await createOrder();
    for (const u of [reader, courier]) expect((await m.patch(url(order, '/follow-up'), { owner: String(u._id) })).body.error.code).toBe('FOLLOWER_NOT_ALLOWED');
    expect((await (await loginAs(reader)).patch(url(order, '/follow-up'), { owner: String(reader._id) })).status).toBe(403);
    const { items } = (await m.get('/api/admin/orders/followers')).body;
    expect(items.find((x) => x.name === 'قارئ').canFollow).toBe(false);
    expect(items.find((x) => x.id === String(ahmed._id)).canFollow).toBe(true);
    expect(JSON.stringify(items)).not.toMatch(/01\d{9}/);
  });

  it('filters: mine, nobody, one employee, open and finished; the counts match the lists', async () => {
    const { ahmed, sara, m } = await setup();
    const [mine, done, hers, free, delivered] = [await createOrder(), await createOrder(), await createOrder(), await createOrder(), await createOrder()];
    const put = (o, set) => Order.updateOne({ _id: o._id }, { $set: set });
    await put(mine, { followUp: { owner: ahmed._id } });
    await put(done, { followUp: { owner: ahmed._id, done: true } });
    await put(hers, { followUp: { owner: sara._id } });
    await put(delivered, { deliveryStatus: 'delivered' });
    expect(await listed(m, 'follower=me&follow=open')).toEqual(ids(mine));
    expect(await listed(m, 'follower=me&follow=done')).toEqual(ids(done));
    expect(await listed(m, `follower=${sara._id}`)).toEqual(ids(hers));
    expect(await listed(m, 'follower=none')).toEqual(ids(free)); // finished orders need nobody
    expect(await listed(m, 'follower=none&deliveryStatus=delivered')).toEqual(ids(delivered));
    expect((await m.get('/api/admin/orders/follow-up/counts')).body).toEqual({ mine: 1, unclaimed: 1 });
  });

  it('something new opens a finished follow-up again; ordinary progress and his own act do not', async () => {
    const { ahmed } = await setup();
    const order = await createOrder();
    const isDone = async () => (await Order.findById(order._id).select('+followUp')).followUp.done;
    const finish = () => Order.updateOne({ _id: order._id }, { $set: { followUp: { owner: ahmed._id, done: true } } });
    await finish();
    await recordEvent({ order: order._id, type: 'delivery_started', actor: SYSTEM_ACTOR });
    expect(await isDone()).toBe(true);
    await recordEvent({ order: order._id, type: 'return_confirmed', actor: userActor(ahmed) });
    expect(await isDone()).toBe(true);
    await recordEvent({ order: order._id, type: 'cancel_requested', actor: SYSTEM_ACTOR });
    expect(await isDone()).toBe(false);
    expect((await Order.findById(order._id).select('+followUp')).followUp.owner).toEqual(ahmed._id); // still his
  });

  it('never reaches the courier', async () => {
    const { admin, ahmed } = await setup();
    const courier = await createUser('courier');
    const tag = await OrderTag.create({ name: 'سري', color: RED });
    const order = await createAssignedOrder(courier, admin);
    await Order.updateOne({ _id: order._id }, { $set: { followUp: { owner: ahmed._id }, tags: [tag._id] } });
    const c = await loginAs(courier);
    for (const res of [
      await c.get('/api/courier/orders'),
      await c.get(`/api/courier/orders/${order._id}`),
      await c.patch(`/api/courier/orders/${order._id}/status`, { status: 'failed', reason: 'no_answer' }),
    ]) {
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(/followUp|"tags"/);
    }
  });
});

describe('an order a colleague follows', () => {
  async function hisOrder(owner) {
    const order = await createOrder();
    await Order.updateOne({ _id: order._id }, { $set: { followUp: { owner: owner._id } } });
    return order;
  }

  it('asks first, changes nothing until confirmed, then tells the manager and the owner and marks the line', async () => {
    const { ahmed, a, m, s } = await setup();
    const order = await createOrder({ short_id: 5002 });
    await Order.updateOne({ _id: order._id }, { $set: { followUp: { owner: ahmed._id } } });
    const ask = await s.post(url(order, '/notes'), { type: 'private', text: 'الاسم منى والرقم 01112223333' });
    expect(ask.status).toBe(409);
    expect(ask.body.error).toMatchObject({ code: 'COLLEAGUE_ORDER', details: { orders: [{ number: numberOf(order), owner: 'أحمد' }], selected: 1, tellsManager: true } });
    expect((await Order.findById(order._id)).notes).toHaveLength(0);
    expect(await Notification.countDocuments({ type: 'colleague_edit' })).toBe(0);
    expect(await StaffActivity.countDocuments({ action: /^order\./ })).toBe(0);

    expect((await s.post(url(order, '/notes'), { type: 'private', text: 'الاسم منى والرقم 01112223333' }, CONFIRM)).status).toBeLessThan(300);
    const line = await StaffActivity.findOne({ onColleague: true }).lean();
    expect(line).toMatchObject({ actorName: 'سارة', colleagues: ['أحمد'] });
    for (const [api, whose] of [[a, 'مع أحمد'], [m, 'معاك']]) {
      const { items, unread } = await bell(api);
      expect(unread).toBe(1);
      expect(items[0].message).toContain('سارة');
      expect(items[0].message).toContain(numberOf(order));
      expect(items[0].message).toContain(whose);
      expect(items[0].message).not.toMatch(/منى|0111|عميل اختبار/);
    }
    expect((await bell(s)).unread).toBe(0); // she is not told that anyone was told
    expect((await m.get('/api/admin/nav-counts')).body.counts.notices).toBe(1);
    await m.post('/api/auth/notifications/read');
    expect((await m.get('/api/admin/nav-counts')).body.counts.notices).toBe(0);
  });

  it('his own order, an order of nobody and an order of a stopped account do not ask', async () => {
    const { ahmed, m, s } = await setup();
    const order = await hisOrder(ahmed);
    const note = { type: 'private', text: 'تمام' };
    expect((await m.post(url(order, '/notes'), note)).status).toBeLessThan(300);
    expect((await s.post(url(await createOrder(), '/notes'), note)).status).toBeLessThan(300);
    await User.updateOne({ _id: ahmed._id }, { $set: { status: 'disabled', isActive: false } });
    expect((await s.post(url(order, '/notes'), note)).status).toBeLessThan(300);
    expect(await Notification.countDocuments({ type: 'colleague_edit' })).toBe(0);
  });

  it('after giving it away he is a colleague too', async () => {
    const { ahmed, sara, m } = await setup();
    const order = await hisOrder(ahmed);
    expect((await m.patch(url(order, '/follow-up'), { owner: String(sara._id) })).status).toBe(200);
    expect((await m.post(url(order, '/notes'), { type: 'private', text: 'تمام' })).body.error.code).toBe('COLLEAGUE_ORDER');
  });

  it('the administrator is asked without the line about the manager, and only the owner is told', async () => {
    const { ahmed, a, m } = await setup();
    const order = await hisOrder(ahmed);
    const tag = await OrderTag.create({ name: 'مهم', color: RED });
    const ask = await a.patch(url(order, '/tags'), { add: [String(tag._id)] });
    expect(ask.body.error.details.tellsManager).toBe(false);
    const res = await a.agent.patch(url(order, '/tags')).set('x-csrf-token', a.csrf()).set(CONFIRM).send({ add: [String(tag._id)] });
    expect(res.status).toBe(200);
    expect((await bell(m)).unread).toBe(1);
    expect((await bell(a)).unread).toBe(0);
  });

  it('covers exactly the approved actions; printing, reviews and reading never ask', async () => {
    const { ahmed, a } = await setup();
    const order = await hisOrder(ahmed);
    const id = String(order._id);
    const courier = await createUser('courier');
    const asks = async (res) => (await res).body.error?.code === 'COLLEAGUE_ORDER';
    for (const action of ['changeOrderStatus', 'markTest']) await stepUp(a, action);
    expect(await asks(a.patch(url(order, '/assignment'), { courierId: String(courier._id) }))).toBe(true);
    expect(await asks(a.patch(url(order, '/status'), { status: 'cancelled', reason: 'تجربة' }))).toBe(true);
    expect(await asks(a.patch(url(order, '/stage'), { stage: 'processing', expected: 'confirmed' }))).toBe(true);
    expect(await asks(a.patch(url(order, '/follow-up'), { done: true }))).toBe(true);
    expect(await asks(a.post(url(order, '/return'), { easyOrdersStatus: 'none' }))).toBe(true);
    expect(await asks(a.post('/api/admin/orders/bulk', { action: 'assign', ids: [id], courierId: String(courier._id) }))).toBe(true);
    expect(await asks(a.get(url(order)))).toBe(false);
    expect(await asks(a.get(`/api/admin/labels/view?ids=${id}`))).toBe(false);
  });
});

describe('bulk follow-up actions and the log', () => {
  it('tags and gives many orders at once; one line names them all with what each was', async () => {
    const { ahmed, sara, a, m, s } = await setup();
    const tag = await OrderTag.create({ name: 'خليجي', color: RED });
    const orders = [];
    for (let i = 0; i < 6; i += 1) orders.push(await createOrder({ short_id: 5100 + i }));
    await Order.updateOne({ _id: orders[0]._id }, { $set: { followUp: { owner: ahmed._id } } });
    const all = orders.map((o) => String(o._id));

    const ask = await s.post('/api/admin/orders/bulk', { action: 'follow', ids: all, ownerId: String(sara._id) });
    expect(ask.body.error.details).toMatchObject({ orders: [{ number: '5100', owner: 'أحمد' }], selected: 6 });
    const res = await s.post('/api/admin/orders/bulk', { action: 'follow', ids: all, ownerId: String(sara._id) }, CONFIRM);
    expect(res.body.done).toBe(6);
    const line = await StaffActivity.findOne({ action: 'order.bulk' }).lean();
    expect(line.targets).toHaveLength(6);
    expect(line.targets.map((t) => t.from)).toEqual(expect.arrayContaining(['أحمد', 'بلا مسؤول']));
    expect(line.sentence).toContain('5105');
    expect(line.onColleague).toBe(true);
    expect((await bell(m)).items[0].message).toContain('5100');
    expect((await bell(m)).items[0].message).not.toContain('5101'); // only his own order

    expect((await s.post('/api/admin/orders/bulk', { action: 'tag', ids: all, tagId: String(tag._id) })).body.done).toBe(6);
    expect(await listed(a, `tags=${tag._id}`)).toHaveLength(6);
    expect((await s.post('/api/admin/orders/bulk', { action: 'untag', ids: all.slice(0, 2), tagId: String(tag._id) })).body.done).toBe(2);
    expect(await listed(a, `tags=${tag._id}`)).toHaveLength(4);
  });

  it('the administrator finds one order in the log (bulk lines too) and the edits of colleagues’ orders', async () => {
    const { ahmed, a, m, s } = await setup();
    const tag = await OrderTag.create({ name: 'تيك توك', color: RED });
    const orders = [];
    for (let i = 0; i < 6; i += 1) orders.push(await createOrder({ short_id: 5200 + i }));
    const last = orders[5];
    await m.post('/api/admin/orders/bulk', { action: 'tag', ids: orders.map((o) => String(o._id)), tagId: String(tag._id) });
    await m.patch(url(last, '/follow-up'), { owner: String(ahmed._id) });
    await s.post(url(last, '/notes'), { type: 'private', text: 'تمام' }, CONFIRM);
    const rows = async (query) => (await a.get(`/api/admin/activity?${query}`)).body.items;
    expect(await rows('order=5205')).toHaveLength(3);
    expect(await rows(`orderId=${last._id}`)).toHaveLength(3);
    expect(await rows('order=5204')).toHaveLength(1);
    expect(await rows('order=9999')).toHaveLength(0);
    const theirs = await rows('colleague=true');
    expect(theirs).toHaveLength(1);
    expect(theirs[0].colleagues).toEqual(['أحمد']);
    expect((await m.get('/api/admin/activity?order=5205')).status).toBe(403); // the log is the administrator's only
  });
});

describe('customers: rated or not', () => {
  it('rated, not rated (received something), and neither for who received nothing', async () => {
    const { a } = await setup();
    const phones = { rated: '01000000011', silent: '01000000012', waiting: '01000000013' };
    const o = {};
    for (const [k, phone] of Object.entries(phones)) o[k] = await createOrder({ phone, full_name: k });
    for (const k of ['rated', 'silent']) await Order.updateOne({ _id: o[k]._id }, { $set: { deliveryStatus: 'delivered', deliveredAt: new Date() } });
    await OrderRating.collection.insertOne({ order: o.rated._id, overall: 4, answeredAt: new Date(), isTest: false });
    const names = async (query) => (await a.get(`/api/admin/customers${query}`)).body.items.map((c) => c.name).sort();
    expect(await names('')).toEqual(['rated', 'silent', 'waiting']);
    expect(await names('?rated=yes')).toEqual(['rated']);
    expect(await names('?rated=no')).toEqual(['silent']);
    expect((await a.get('/api/admin/customers?rated=yes')).body.items[0]).toMatchObject({ rated: 1, ratingAverage: 4 });
  });
});
