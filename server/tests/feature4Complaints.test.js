import { afterEach, describe, expect, it } from 'vitest';
import { resetConfig } from '../src/config/env.js';
import { OPEN_STATUSES } from '../src/constants/complaints.js';
import { Complaint, ComplaintMessage, CouponAssignment, CustomerEmail, OrderEvent, SecurityAlert, StaffActivity, Ticket } from '../src/models/index.js';
import { openComplaint } from '../src/services/complaintService.js';
import { purgeOldComplaints, runComplaintUpkeep } from '../src/services/complaintUpkeepService.js';
import { sendDueCustomerEmails } from '../src/services/customerEmailService.js';
import { setMailTransport } from '../src/services/mailService.js';
import { setTestFlag } from '../src/services/orderService.js';
import { encodeCustomerKey } from '../src/services/visibilityService.js';
import { addWorkingDays, cairoDay } from '../src/utils/cairoTime.js';
import { adminUser, createAssignedOrder, createOrder, createUser, loginAs } from './helpers.js';

// Feature 4: complaints and suggestions, our staff's side.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PHONE = '01112223333';
const staff = (sections = { complaints: 'edit', orders: 'view', customers: 'view' }, fields = ['customerPhone'], name) =>
  createUser('moderator', { name, permissions: { sections, dangerous: [], fields: fields.map((key) => ({ key, until: null })) } });
const base = { kind: 'complaint', type: 'delivery', source: 'call', text: 'الطلب اتأخر يومين' };
const create = async (api, over = {}) => {
  const res = await api.post('/api/admin/complaints', { ...base, phone: PHONE, ...over });
  if (res.status !== 201) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.complaint;
};
const read = async (api, id) => (await api.get(`/api/admin/complaints/${id}`)).body;
const say = (api, id, body) => api.post(`/api/admin/complaints/${id}/messages`, body);
const move = (api, id, action, text) => api.post(`/api/admin/complaints/${id}/move`, { action, ...(text ? { text } : {}) });
const ask = (api, id, over = {}) => api.post(`/api/admin/complaints/${id}/approvals`, { kind: 'discount', value: '15%', reason: 'اتأخر عليه يومين', ...over });
const decide = (api, ticket, body) => api.post(`/api/tickets/${ticket}/decision`, body);
const list = async (api, query = '') => (await api.get(`/api/admin/complaints${query}`)).body;

async function setup() {
  const admin = await adminUser();
  const agent = await staff(undefined, undefined, 'سارة');
  return { admin, agent, adminApi: await loginAs(admin), api: await loginAs(agent) };
}

afterEach(() => {
  delete process.env.CUSTOMER_EMAILS_MODE;
  resetConfig();
  setMailTransport(null);
});

describe('writing a complaint for a customer', () => {
  it('gives a random ST number, starts both clocks and keeps who took it and from where', async () => {
    const { api, agent } = await setup();
    const c = await create(api, { phone: '+20 111 222 3333', source: 'instagram' });
    expect(c.number).toMatch(/^ST-\d{5}$/);
    const saved = await Complaint.findById(c.id).lean();
    expect(saved).toMatchObject({ phoneNormalized: PHONE, status: 'received', source: 'instagram', assignee: null, isTest: false });
    expect(String(saved.createdBy)).toBe(String(agent._id));
    expect(saved.replyDue - saved.createdAt).toBeGreaterThan(24 * HOUR - 5000);
    expect(saved.solveDue - saved.createdAt).toBeGreaterThanOrEqual(3 * DAY - 5000);
    const { messages } = await read(api, c.id);
    expect(messages).toMatchObject([{ kind: 'customer', text: base.text, author: 'سارة' }]);
  });

  it('needs a phone or an email, and nothing about an order', async () => {
    const { api } = await setup();
    expect((await api.post('/api/admin/complaints', base)).body.error.code).toBe('CONTACT_MISSING');
    expect((await api.post('/api/admin/complaints', { ...base, email: 'Someone@Example.com' })).status).toBe(201);
    expect((await api.post('/api/admin/complaints', { ...base, phone: '123' })).status).toBe(400);
    expect((await api.post('/api/admin/complaints', { ...base, email: 'nope' })).status).toBe(400);
    expect((await api.post('/api/admin/complaints', { ...base, phone: PHONE, kind: 'idea', type: 'courier' })).status).toBe(400); // not a type of suggestion
    expect((await api.post('/api/admin/complaints', { ...base, phone: PHONE, extra: 1 })).status).toBe(400);
  });

  it('takes the contact from the order it was opened from, and the courier only for a complaint about him', async () => {
    const { admin, api } = await setup();
    const courier = await createUser('courier');
    const order = await createAssignedOrder(courier, admin, { short_id: 81001 });
    const about = async (type) => Complaint.findById((await create(api, { type, phone: undefined, orderId: String(order._id) })).id).lean();
    expect(await about('courier')).toMatchObject({ phoneNormalized: PHONE, name: 'عميل اختبار', courier: courier._id });
    expect((await about('product')).courier).toBeNull();
  });

  it('links a typed order number when it exists and refuses one that does not', async () => {
    const { api } = await setup();
    const order = await createOrder({ short_id: 81002 });
    const c = await create(api, { orderNumber: '٨١٠٠٢' });
    expect(String((await Complaint.findById(c.id)).order)).toBe(String(order._id));
    expect((await api.post('/api/admin/complaints', { ...base, phone: PHONE, orderNumber: '999999' })).body.error.code).toBe('ORDER_NOT_FOUND');
    // Without the orders section the number stays as typed: it must not become a way to test numbers.
    const blind = await loginAs(await staff({ complaints: 'edit' }));
    for (const orderNumber of ['81002', '999999']) {
      const row = await Complaint.findById((await create(blind, { orderNumber })).id).lean();
      expect(row).toMatchObject({ order: null, typedOrder: orderNumber });
    }
    expect((await blind.post('/api/admin/complaints', { ...base, orderId: String(order._id) })).status).toBe(403);
    expect((await blind.post('/api/admin/complaints', { ...base, customerKey: encodeCustomerKey(PHONE) })).status).toBe(403);
  });

  it('works from the customer’s page without showing his number to an employee who may not see it', async () => {
    await setup();
    const blind = await loginAs(await staff({ complaints: 'edit', customers: 'view' }, []));
    const res = await blind.post('/api/admin/complaints', { ...base, text: 'كلمني على 01112223333 ضروري', customerKey: encodeCustomerKey(PHONE), email: 'c@example.com' });
    expect(res.status).toBe(201);
    const { id } = res.body.complaint;
    expect((await Complaint.findById(id)).phoneNormalized).toBe(PHONE);
    for (const text of [JSON.stringify(res.body), JSON.stringify(await read(blind, id)), JSON.stringify(await list(blind))]) {
      expect(text).not.toContain(PHONE);
      expect(text).not.toContain('c@example.com');
    }
    expect((await blind.get(`/api/admin/complaints?q=${PHONE}`)).body.error.code).toBe('PHONE_SEARCH_FORBIDDEN');
  });

  it('is a trial when its order is one, or when the administrator says so', async () => {
    const { admin, adminApi, api } = await setup();
    const order = await createOrder();
    const c = await create(api, { orderId: String(order._id) });
    await setTestFlag(admin, order._id, true);
    expect((await Complaint.findById(c.id)).isTest).toBe(true);
    expect((await Complaint.findById((await create(adminApi, { isTest: true })).id)).isTest).toBe(true);
    expect((await Complaint.findById((await create(api, { isTest: true })).id)).isTest).toBe(false);
  });
});

describe('who sees what', () => {
  it('a complaint about customer service is the administrator’s until he hands it over', async () => {
    const { adminApi, api, agent } = await setup();
    const other = await loginAs(await staff());
    const c = await create(api, { type: 'service' });
    expect(await SecurityAlert.countDocuments({ type: 'complaint_service' })).toBe(1);
    // Even the employee who wrote it down.
    for (const who of [api, other]) {
      expect((await who.get(`/api/admin/complaints/${c.id}`)).status).toBe(404);
      expect((await say(who, c.id, { kind: 'note', text: 'محاولة' })).status).toBe(404);
      expect((await ask(who, c.id)).status).toBe(404);
      const { items, counts } = await list(who);
      expect(items).toHaveLength(0);
      expect(counts.open).toBe(0);
      expect((await who.get('/api/admin/nav-counts')).body.counts.complaints).toBe(0);
    }
    expect((await adminApi.get('/api/admin/nav-counts')).body.counts.complaints).toBe(1);
    expect((await adminApi.post(`/api/admin/complaints/${c.id}/assign`, { userId: String(agent._id) })).status).toBe(200);
    expect((await read(api, c.id)).complaint.number).toBe(c.number);
    expect((await read(api, c.id)).actions.assign).toBe(false); // it goes no further without the administrator
    expect((await other.get(`/api/admin/complaints/${c.id}`)).status).toBe(404);
    // A suggestion about customer service accuses nobody.
    const idea = await create(api, { kind: 'idea', type: 'service' });
    expect((await other.get(`/api/admin/complaints/${idea.id}`)).status).toBe(200);
  });

  it('the courier is named to the administrator only, and never told', async () => {
    const { admin, adminApi, api } = await setup();
    const courier = await createUser('courier', { name: 'محمود السيد' });
    const order = await createAssignedOrder(courier, admin);
    const c = await create(api, { type: 'courier', orderId: String(order._id) });
    expect(JSON.stringify(await read(api, c.id))).not.toContain('محمود');
    expect((await api.get(`/api/admin/complaints?courier=${courier._id}`)).status).toBe(403);
    expect((await list(adminApi, `?tab=all&courier=${courier._id}`)).items).toMatchObject([{ id: c.id, courier: { name: 'محمود السيد' } }]);
    const courierApi = await loginAs(courier);
    expect((await courierApi.get('/api/admin/complaints')).status).toBe(403);
    expect(JSON.stringify((await courierApi.get(`/api/courier/orders/${order._id}`)).body)).not.toContain(c.number);
    expect(await OrderEvent.countDocuments({ order: order._id, type: /complaint/ })).toBe(0);
  });

  it('follows the section: none, view, edit', async () => {
    const { api } = await setup();
    const c = await create(api);
    expect((await (await loginAs(await staff({ orders: 'edit' }))).get(`/api/admin/complaints/${c.id}`)).status).toBe(403);
    const viewer = await loginAs(await staff({ complaints: 'view' }));
    const { actions } = await read(viewer, c.id);
    expect(Object.values(actions).some(Boolean)).toBe(false);
    expect((await say(viewer, c.id, { kind: 'reply', text: 'أهلًا' })).status).toBe(403);
    expect((await viewer.get('/api/admin/complaints/stats')).status).toBe(403);
  });

  it('filters by tab, order, customer and number', async () => {
    const { api } = await setup();
    const order = await createOrder();
    const a = await create(api, { orderId: String(order._id) });
    const b = await create(api, { phone: '01099998888', name: 'منى' });
    await create(api, { kind: 'idea', type: 'site' });
    await say(api, b.id, { kind: 'reply', text: 'ممكن صورة؟', wait: true });
    const ids = async (query) => (await list(api, query)).items.map((x) => x.id);
    expect(await ids('?tab=new')).toEqual([a.id]);
    expect(await ids('?tab=waiting')).toEqual([b.id]);
    expect(await ids('?tab=mine')).toEqual([b.id]);
    expect(await ids(`?tab=all&order=${order._id}`)).toEqual([a.id]);
    expect(await ids(`?tab=all&customerKey=${encodeCustomerKey('01099998888')}`)).toEqual([b.id]);
    expect(await ids(`?tab=all&q=${b.number.toLowerCase()}`)).toEqual([b.id]);
    expect(await ids(`?tab=all&q=${encodeURIComponent('منى')}`)).toEqual([b.id]);
    expect((await list(api, '?tab=ideas')).pagination.total).toBe(1);
    expect((await api.get('/api/admin/complaints?tab=new&path=complaints')).status).toBe(200); // Vercel adds `path`
  });
});

describe('the conversation and its clock', () => {
  it('counts three working days, never Friday or Saturday', () => {
    const at = (day) => new Date(`${day}T10:00:00Z`);
    expect(cairoDay(addWorkingDays(at('2026-12-20'), 3))).toBe('2026-12-23'); // Sunday
    expect(cairoDay(addWorkingDays(at('2026-12-23'), 3))).toBe('2026-12-28'); // Wednesday
    expect(cairoDay(addWorkingDays(at('2026-12-25'), 3))).toBe('2026-12-29'); // Friday
  });

  it('an answer takes the complaint, stops the reply clock, and waiting stops the other one', async () => {
    const { api, agent } = await setup();
    const c = await create(api);
    await say(api, c.id, { kind: 'reply', text: 'ممكن صورة؟', wait: true });
    let row = await Complaint.findById(c.id);
    expect(row).toMatchObject({ status: 'waiting', replyDue: null });
    expect(String(row.assignee)).toBe(String(agent._id));
    expect(row.firstReplyAt).toBeTruthy();
    const due = row.solveDue.getTime();
    await Complaint.updateOne({ _id: c.id }, { $set: { waitingSince: new Date(Date.now() - 2 * DAY) } });
    await say(api, c.id, { kind: 'customer', text: 'بعتّها على واتساب' });
    row = await Complaint.findById(c.id);
    expect(row.status).toBe('reviewing');
    expect(row.solveDue.getTime() - due).toBeGreaterThanOrEqual(2 * DAY);
    expect(row.replyDue).toBeTruthy();
  });

  it('a note changes nothing the customer would notice', async () => {
    const { api } = await setup();
    const c = await create(api);
    await say(api, c.id, { kind: 'note', text: 'بين الموظفين' });
    expect(await Complaint.findById(c.id)).toMatchObject({ status: 'received', firstReplyAt: null, assignee: null });
  });

  it('solving, reopening and closing', async () => {
    const { adminApi, api } = await setup();
    const c = await create(api);
    expect((await move(api, c.id, 'solve')).status).toBe(400); // the customer must be told something
    expect((await move(api, c.id, 'close')).body.error.code).toBe('NOT_ALLOWED_NOW');
    expect((await move(api, c.id, 'solve', 'وصل الطلب ونعتذر عن التأخير')).status).toBe(200);
    expect((await say(api, c.id, { kind: 'reply', text: 'x y' })).status).toBe(422);
    expect((await move(api, c.id, 'reopen', 'العميل بيقول لسه')).status).toBe(200);
    expect(await Complaint.findById(c.id)).toMatchObject({ status: 'reviewing', reopenCount: 1, solvedAt: null });
    await move(api, c.id, 'solve', 'اتحلت تاني');
    expect((await move(api, c.id, 'close')).status).toBe(200);
    expect((await move(api, c.id, 'reopen', 'تاني')).status).toBe(422); // closed: the administrator only
    expect((await move(adminApi, c.id, 'reopen', 'تاني')).status).toBe(200);
  });

  it('a suggestion has no deadline and is only reviewed', async () => {
    const { api } = await setup();
    const idea = await create(api, { kind: 'idea', type: 'site' });
    expect(await Complaint.findById(idea.id)).toMatchObject({ replyDue: null, solveDue: null });
    expect((await move(api, idea.id, 'solve', 'حل')).status).toBe(422);
    expect((await ask(api, idea.id)).status).toBe(422);
    await move(api, idea.id, 'review');
    expect((await read(api, idea.id)).complaint.statusLabel).toBe('تمت المراجعة');
  });

  it('two employees at once: one save wins and leaves no stray line behind', async () => {
    const { api, agent } = await setup();
    const c = await create(api);
    const results = await Promise.all([1, 2, 3, 4].map((i) => say(api, c.id, { kind: 'reply', text: `رد رقم ${i}` })));
    const ok = results.filter((r) => r.status === 200).length;
    expect(results.every((r) => [200, 409].includes(r.status))).toBe(true);
    expect(await ComplaintMessage.countDocuments({ complaint: c.id, kind: 'reply' })).toBe(ok);
    expect((await Complaint.findById(c.id)).messageCount).toBe(ok + 1);
    expect(String((await Complaint.findById(c.id)).assignee)).toBe(String(agent._id));
  });

  it('can only be given to someone who may work on it', async () => {
    const { api } = await setup();
    const c = await create(api);
    const viewer = await staff({ complaints: 'view' });
    const colleague = await staff(undefined, undefined, 'كريم');
    const names = (await api.get('/api/admin/complaints/handlers')).body.items.map((x) => x.id);
    expect(names).toContain(String(colleague._id));
    expect(names).not.toContain(String(viewer._id));
    expect((await api.post(`/api/admin/complaints/${c.id}/assign`, { userId: String(viewer._id) })).status).toBe(400);
    expect((await api.post(`/api/admin/complaints/${c.id}/assign`, { userId: String(colleague._id) })).status).toBe(200);
  });
});

describe('discounts and permissions need the administrator', () => {
  const pool = (over = {}) => CouponAssignment.create({ code: 'st30-aaaa', seq: 1, eo: { value: 15, value_type: 'percentage' }, ...over });
  async function asked(over) {
    const t = await setup();
    const c = await create(t.api);
    expect((await ask(t.api, c.id, over)).status).toBe(200);
    const ticket = await Ticket.findOne({ 'approval.complaint': c.id }).lean();
    return { ...t, c, ticket };
  }

  it('the request reaches him as a ticket, and nothing can be told or solved before he answers', async () => {
    const { api, adminApi, c, ticket } = await asked();
    await pool();
    expect(ticket).toMatchObject({ status: 'open', link: { type: 'complaint', label: `شكوى ${c.number}` } });
    const { approvals: [a], actions } = await read(api, c.id);
    expect(a).toMatchObject({ state: 'waiting', ticket: { number: ticket.number } });
    expect(actions).toMatchObject({ solve: false, askApproval: false, write: true });
    expect((await api.post(`/api/admin/complaints/${c.id}/approvals/${a.id}/tell`, { text: 'لك خصم' })).body.error.code).toBe('NOT_APPROVED');
    expect((await ask(api, c.id)).status).toBe(422);
    expect((await move(api, c.id, 'solve', 'تم الحل')).status).toBe(422);
    // He sees the free codes; the employee does not, and cannot decide for himself.
    expect((await adminApi.get(`/api/tickets/${ticket._id}`)).body.approval.coupons).toEqual({ own: null, free: [{ code: 'st30-aaaa', discount: '15%' }] });
    expect((await api.get(`/api/tickets/${ticket._id}`)).body.approval.coupons).toBeNull();
    expect((await decide(api, ticket._id, { approve: true, code: 'st30-aaaa' })).status).toBe(403);
    // The ordinary buttons of a ticket cannot go around the decision.
    expect((await adminApi.post(`/api/tickets/${ticket._id}/close`, {})).status).toBe(403);
    expect((await api.post(`/api/tickets/${ticket._id}/close-request`, {})).status).toBe(403);
  });

  it('approved: the code becomes the customer’s, the ticket closes, then he is told once', async () => {
    const { api, adminApi, c, ticket } = await asked();
    await pool();
    expect((await decide(adminApi, ticket._id, { approve: true, value: '15%' })).body.error.code).toBe('CODE_MISSING');
    expect((await Complaint.findById(c.id)).approvals[0].state).toBe('waiting');
    expect((await decide(adminApi, ticket._id, { approve: true, value: '15%', code: 'ST30-AAAA' })).status).toBe(200);
    expect((await decide(adminApi, ticket._id, { approve: false, reason: 'غيرت رأيي' })).body.error.code).toBe('ALREADY_DECIDED');
    expect(await Ticket.findById(ticket._id)).toMatchObject({ status: 'closed' });
    expect(await CouponAssignment.findOne({ code: 'st30-aaaa' })).toMatchObject({ phoneNormalized: PHONE, sentAt: null });
    const { approvals: [a] } = await read(api, c.id);
    expect(a).toMatchObject({ state: 'approved', code: 'st30-aaaa', approvedValue: '15%', toldAt: null });
    const tell = () => api.post(`/api/admin/complaints/${c.id}/approvals/${a.id}/tell`, { text: 'نعتذر، ولكم خصم 15% بالكود st30-aaaa' });
    expect((await tell()).status).toBe(200);
    expect((await tell()).body.error.code).toBe('ALREADY_TOLD');
    expect((await CouponAssignment.findOne({ code: 'st30-aaaa' })).sentAt).toBeTruthy(); // its year starts now
    expect((await move(api, c.id, 'solve', 'تم الحل')).status).toBe(200);
  });

  it('refused: the reason reaches the employee and he may ask again', async () => {
    const { api, adminApi, c, ticket } = await asked({ kind: 'refund', value: '100 ج.م' });
    expect((await decide(adminApi, ticket._id, { approve: false })).status).toBe(400);
    expect((await decide(adminApi, ticket._id, { approve: false, reason: 'المبلغ كبير' })).status).toBe(200);
    const { approvals: [a], actions } = await read(api, c.id);
    expect(a).toMatchObject({ state: 'rejected', rejection: 'المبلغ كبير' });
    expect(actions.askApproval).toBe(true);
    expect((await api.post(`/api/admin/complaints/${c.id}/approvals/${a.id}/tell`, { text: 'لك خصم' })).status).toBe(422);
  });

  it('never gives someone else’s code, or a second one, or a phone code to an email', async () => {
    const { adminApi, api, ticket } = await asked();
    await pool({ phoneNormalized: '01055556666' });
    await pool({ code: 'st30-bbbb', seq: 2 });
    expect((await decide(adminApi, ticket._id, { approve: true, code: 'st30-aaaa' })).body.error.code).toBe('CODE_TAKEN');
    await pool({ code: 'st30-cccc', seq: 3, phoneNormalized: PHONE });
    const second = await decide(adminApi, ticket._id, { approve: true, code: 'st30-bbbb' });
    expect(second.body.error).toMatchObject({ code: 'HAS_CODE', message: expect.stringContaining('st30-cccc') });
    expect((await CouponAssignment.findOne({ code: 'st30-bbbb' })).phoneNormalized).toBeNull();
    expect((await decide(adminApi, ticket._id, { approve: true, code: 'sorry-2026' })).status).toBe(200); // one he made in EasyOrders

    const byEmail = await create(api, { phone: undefined, email: 'c@example.com' });
    await ask(api, byEmail.id);
    const t2 = await Ticket.findOne({ 'approval.complaint': byEmail.id }).lean();
    expect((await decide(adminApi, t2._id, { approve: true, code: 'st30-bbbb' })).body.error.code).toBe('CODE_NEEDS_PHONE');
  });

  it('two approvals at once: one decision', async () => {
    const { adminApi, ticket, c } = await asked();
    const results = await Promise.all(['aa-1', 'aa-2', 'aa-3'].map((code) => decide(adminApi, ticket._id, { approve: true, code })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await Complaint.findById(c.id)).approvals).toHaveLength(1);
  });

  it('a trial leaves the real codes alone', async () => {
    const { adminApi } = await setup();
    await pool();
    const c = await create(adminApi, { isTest: true });
    expect((await ask(adminApi, c.id, { code: 'st30-aaaa' })).status).toBe(200);
    const { approvals: [a] } = await read(adminApi, c.id);
    expect((await adminApi.post(`/api/admin/complaints/${c.id}/approvals/${a.id}/tell`, { text: 'لك خصم' })).status).toBe(200);
    expect(await CouponAssignment.findOne({ code: 'st30-aaaa' })).toMatchObject({ phoneNormalized: null, sentAt: null });
  });

  it('the administrator’s own decision needs no ticket', async () => {
    const { adminApi } = await setup();
    const c = await create(adminApi);
    expect((await ask(adminApi, c.id)).body.error.code).toBe('CODE_MISSING');
    expect((await ask(adminApi, c.id, { code: 'sorry-1' })).status).toBe(200);
    expect((await read(adminApi, c.id)).approvals).toMatchObject([{ state: 'approved', code: 'sorry-1' }]);
    expect(await Ticket.countDocuments()).toBe(0);
  });
});

describe('emails', () => {
  const live = () => {
    process.env.CUSTOMER_EMAILS_MODE = 'live';
    resetConfig();
    const sent = [];
    setMailTransport({ sendMail: async (m) => sent.push(m) });
    return sent;
  };

  it('received, answered and solved; never the note, and never without an address', async () => {
    const { api } = await setup();
    const sent = live();
    const c = await create(api, { email: 'c@example.com', name: 'منى' });
    await create(api);
    await say(api, c.id, { kind: 'note', text: 'ملاحظة سرية' });
    await say(api, c.id, { kind: 'reply', text: 'سطر أول <b>\nسطر ثانٍ' });
    await move(api, c.id, 'solve', 'وصل الطلب');
    expect((await sendDueCustomerEmails()).sent).toBe(3);
    expect(sent.map((m) => m.to)).toEqual(Array(3).fill('c@example.com'));
    expect(sent.every((m) => m.subject.includes(c.number))).toBe(true);
    expect(sent[0].text).toContain('48 ساعة');
    expect(sent[1].html).toContain('سطر أول &lt;b&gt;');
    expect(sent[1].html).not.toContain('تابع طلبك');
    expect(JSON.stringify(sent)).not.toContain('سرية');
    expect((await sendDueCustomerEmails()).sent).toBe(0);
  });

  it('a trial complaint emails nobody', async () => {
    const { adminApi } = await setup();
    const sent = live();
    await create(adminApi, { email: 'c@example.com', isTest: true });
    await sendDueCustomerEmails();
    expect(sent).toHaveLength(0);
    expect(await CustomerEmail.findOne()).toMatchObject({ state: 'skipped', reason: 'test_order' });
  });
});

describe('without anyone pressing anything', () => {
  it('one alert per late complaint, none while we wait for the customer or for a trial', async () => {
    const { api } = await setup();
    const late = await create(api);
    const waiting = await create(api);
    await say(api, waiting.id, { kind: 'reply', text: 'ممكن صورة؟', wait: true });
    const trial = await openComplaint({ kind: 'complaint', type: 'site', phoneNormalized: PHONE, source: 'call', isTest: true }, 'تجربة');
    const past = new Date(Date.now() - HOUR);
    await Complaint.updateOne({ _id: late.id }, { $set: { replyDue: past } });
    await Complaint.updateMany({ _id: { $in: [waiting.id, trial._id] } }, { $set: { solveDue: past } });
    await runComplaintUpkeep();
    await runComplaintUpkeep();
    const alerts = await SecurityAlert.find({ type: 'complaint_late' }).lean();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ count: 1, message: expect.stringContaining(late.number) });
    expect((await list(api, '?tab=late')).items.map((x) => x.id)).toContain(late.id);
  });

  it('closes a solved one after a week and deletes it two years later', async () => {
    const { api } = await setup();
    const c = await create(api);
    await move(api, c.id, 'solve', 'تم الحل');
    await runComplaintUpkeep(new Date(Date.now() + 6 * DAY));
    expect((await Complaint.findById(c.id)).status).toBe('solved');
    await runComplaintUpkeep(new Date(Date.now() + 8 * DAY));
    expect((await Complaint.findById(c.id)).status).toBe('closed');
    const open = await create(api);
    expect((await purgeOldComplaints(new Date(Date.now() + 700 * DAY))).purged).toBe(0);
    expect((await purgeOldComplaints(new Date(Date.now() + 760 * DAY))).purged).toBe(1);
    expect(await ComplaintMessage.countDocuments({ complaint: c.id })).toBe(0);
    expect(OPEN_STATUSES).toContain((await Complaint.findById(open.id)).status);
  });

  it('gives the owner his figures without trials', async () => {
    const { adminApi, api } = await setup();
    const c = await create(api);
    await create(api, { type: 'site', source: 'whatsapp' });
    await create(api, { kind: 'idea', type: 'site' });
    await create(adminApi, { isTest: true });
    await move(api, c.id, 'solve', 'تم الحل');
    const { body } = await adminApi.get('/api/admin/complaints/stats');
    expect(body).toMatchObject({ complaints: 2, ideas: 1, solved: 1, reopened: 0, stars: null });
    expect(body.byType.map((t) => t.key).sort()).toEqual(['delivery', 'site']);
  });
});

it('every step is in the activity log, without a phone number', async () => {
  const { api } = await setup();
  const c = await create(api);
  await say(api, c.id, { kind: 'reply', text: `اتصل على ${PHONE}` });
  await ask(api, c.id);
  const rows = await StaffActivity.find({ action: /^complaint\./ }).lean();
  expect(rows.map((r) => r.action).sort()).toEqual(['complaint.approval_asked', 'complaint.created', 'complaint.message']);
  expect(rows.every((r) => r.sentence.includes(c.number))).toBe(true);
  expect(JSON.stringify(rows)).not.toContain(PHONE);
});
