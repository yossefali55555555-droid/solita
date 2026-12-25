import { describe, expect, it } from 'vitest';
import { PERMISSION_META, ROUTER_SCOPE } from '../src/middleware/permissions.js';
import { TICKET_ACTIVITY } from '../src/services/ticketService.js';
import { unreadCount } from '../src/services/ticketService.js';
import { StaffActivity, Ticket, TicketMessage, User } from '../src/models/index.js';
import { createOrder, createUser, getTestApp, loginAs } from './helpers.js';

const HOUR = 60 * 60 * 1000;

function collectTicketRoutes() {
  const out = [];
  const walk = (stack, scope) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods).filter((m) => m !== '_all')) {
          out.push({ scope, method: method.toUpperCase(), path: layer.route.path, meta: layer.route.stack[0]?.handle?.[PERMISSION_META] || null });
        }
      } else if (Array.isArray(layer.handle?.stack)) walk(layer.handle.stack, layer.handle[ROUTER_SCOPE] || scope);
    }
  };
  walk(getTestApp().router.stack, 'app');
  return out.filter((r) => r.scope === 'tickets');
}

async function setup() {
  const admin = await createUser('admin', { name: 'مسعود' });
  const sara = await createUser('moderator', { name: 'سارة' });
  const ahmed = await createUser('moderator', { name: 'أحمد' });
  const mona = await createUser('moderator', { name: 'منى' });
  return {
    admin,
    sara,
    ahmed,
    mona,
    a: await loginAs(admin),
    s: await loginAs(sara),
    h: await loginAs(ahmed),
    m: await loginAs(mona),
  };
}

const open = (api, to, extra = {}) => api.post('/api/tickets', { title: 'مشكلة في الطلب', text: 'العميل لم يستلم', assigneeId: String(to._id), ...extra });

describe('tickets: routes and rules coverage', () => {
  const routes = collectTicketRoutes();

  it('every ticket route starts with the ticket access metadata (default deny)', () => {
    expect(routes.length).toBeGreaterThan(8);
    const other = routes.filter((r) => !r.meta || r.meta.unmapped || r.meta.ticket !== true).map((r) => `${r.method} ${r.path}`);
    // Only the picture-storage page and the decision on a request (feature 4) are administrator-only; everything else is the ticket access check.
    expect(other.sort()).toEqual(['GET /storage', 'POST /:id/decision', 'POST /storage/delete-closed', 'POST /storage/delete-older']);
    for (const r of routes.filter((x) => x.path.startsWith('/storage'))) expect(r.meta.adminOnly).toBe(true);
    expect(routes.find((x) => x.path === '/:id/decision').meta.adminOnly).toBe(true);
  });

  it('every state-changing ticket route has an activity action, and no stale one', () => {
    const writes = routes.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`);
    expect(writes.filter((k) => !TICKET_ACTIVITY[k])).toEqual([]);
    expect(Object.keys(TICKET_ACTIVITY).filter((k) => !writes.includes(k))).toEqual([]);
  });
});

describe('tickets: access', () => {
  it('needs a signed-in staff member (couriers and guests are refused)', async () => {
    const courier = await createUser('courier');
    const api = await loginAs(courier);
    expect((await api.get('/api/tickets')).status).toBe(403);
    const guest = await (await import('./helpers.js')).client();
    expect((await guest.get('/api/tickets')).status).toBe(401);
  });

  it('a moderator needs no section permission to use tickets', async () => {
    const { s, ahmed } = await setup();
    expect((await open(s, ahmed)).status).toBe(201);
  });
});

describe('tickets: creating and visibility', () => {
  it('a moderator opens a ticket for the admin or another moderator; the admin opens for any moderator but not himself', async () => {
    const { admin, sara, ahmed, a, s } = await setup();
    const toAdmin = await open(s, admin);
    expect(toAdmin.status).toBe(201);
    expect(toAdmin.body.ticket.status).toBe('open');
    expect(toAdmin.body.ticket.number).toBe(1);
    const toMod = await open(s, ahmed, { priority: 'urgent' });
    expect(toMod.body.ticket.number).toBe(2);
    expect(toMod.body.ticket.priority).toBe('urgent');
    expect((await open(a, sara)).status).toBe(201);
    expect((await open(a, admin)).status).toBe(400); // himself
    expect((await open(s, sara)).status).toBe(400); // himself
  });

  it('refuses a disabled moderator, a courier and an unknown person as the recipient', async () => {
    const { s, ahmed } = await setup();
    await User.updateOne({ _id: ahmed._id }, { $set: { status: 'disabled' } });
    expect((await open(s, ahmed)).status).toBe(400);
    const courier = await createUser('courier');
    expect((await open(s, courier)).status).toBe(400);
    expect((await open(s, { _id: '64b7f0c2a1b2c3d4e5f60718' })).status).toBe(400);
  });

  it('recipients: the admin and the active moderators, never himself or couriers', async () => {
    const { admin, ahmed, mona, s } = await setup();
    await createUser('courier');
    await User.updateOne({ _id: mona._id }, { $set: { status: 'disabled' } });
    const names = (await s.get('/api/tickets/recipients')).body.items.map((x) => x.name);
    expect(names).toContain(admin.name);
    expect(names).toContain(ahmed.name);
    expect(names).not.toContain('سارة');
    expect(names).not.toContain(mona.name);
    expect(names).toHaveLength(2);
  });

  it('a moderator sees only the tickets he created or was assigned', async () => {
    const { sara, ahmed, mona, s, h, m } = await setup();
    const t = (await open(s, ahmed)).body.ticket;
    expect((await s.get('/api/tickets')).body.items).toHaveLength(1);
    expect((await h.get('/api/tickets')).body.items).toHaveLength(1);
    expect((await m.get('/api/tickets')).body.items).toHaveLength(0);
    expect((await h.get(`/api/tickets/${t.id}`)).status).toBe(200);
    // A stranger gets 404: nothing says the ticket exists.
    for (const res of [await m.get(`/api/tickets/${t.id}`), await m.post(`/api/tickets/${t.id}/messages`, { text: 'مرحبا' })]) expect(res.status).toBe(404);
    expect((await m.post(`/api/tickets/${t.id}/solution`, { text: 'x' })).status).toBe(404);
    expect((await m.post(`/api/tickets/${t.id}/close`, {})).status).toBe(404);
    // Even the filters cannot widen a moderator's view.
    expect((await m.get(`/api/tickets?scope=all&creator=${sara._id}`)).body.items).toHaveLength(0);
    expect((await m.get(`/api/tickets?assignee=${mona._id}`)).body.items).toHaveLength(0);
    expect((await s.get('/api/tickets?scope=all')).body.items).toHaveLength(1);
  });

  it('the admin sees every ticket between all staff, with filters, and nobody is notified', async () => {
    const { sara, ahmed, mona, a, s, h } = await setup();
    const t1 = (await open(s, ahmed)).body.ticket; // sara -> ahmed
    const t2 = (await open(h, mona)).body.ticket; // ahmed -> mona
    await open(a, sara); // admin -> sara
    const all = (await a.get('/api/tickets')).body;
    expect(all.total).toBe(3);
    expect(all.summary.active).toBe(3);
    expect((await a.get(`/api/tickets?creator=${ahmed._id}`)).body.items.map((x) => x.id)).toEqual([t2.id]);
    expect((await a.get(`/api/tickets?assignee=${ahmed._id}`)).body.items.map((x) => x.id)).toEqual([t1.id]);
    expect((await a.get('/api/tickets?scope=mine')).body.items).toHaveLength(1);
    expect((await a.get(`/api/tickets/${t1.id}`)).status).toBe(200);
    // Looking changes nothing the staff can see: no message, no unread, no participant.
    const stored = await Ticket.findById(t1.id).lean();
    expect(stored.participants.map(String).sort()).toEqual([String(sara._id), String(ahmed._id)].sort());
    expect(await TicketMessage.countDocuments({ ticket: t1.id })).toBe(1);
    expect(await unreadCount(ahmed)).toBe(1); // only the original unread, not more
    expect(sara.role).toBe('moderator');
  });

  it('marks tickets late after 48 hours without activity, never closed ones, and filters them', async () => {
    const { ahmed, a, s } = await setup();
    const t1 = (await open(s, ahmed)).body.ticket;
    const t2 = (await open(s, ahmed)).body.ticket;
    await Ticket.updateOne({ _id: t1.id }, { $set: { lastActivityAt: new Date(Date.now() - 49 * HOUR) } });
    await Ticket.updateOne({ _id: t2.id }, { $set: { lastActivityAt: new Date(Date.now() - 49 * HOUR), status: 'closed' } });
    const list = (await a.get('/api/tickets?status=active')).body.items;
    expect(list.find((x) => x.id === t1.id).overdue).toBe(true);
    const late = (await a.get('/api/tickets?overdue=true')).body;
    expect(late.items.map((x) => x.id)).toEqual([t1.id]);
    expect(late.summary.overdue).toBe(1);
    expect((await a.get(`/api/tickets/${t2.id}`)).body.ticket.overdue).toBe(false);
  });
});

describe('tickets: the state machine', () => {
  it('open -> in progress (first reply of the assignee) -> awaiting review -> closed by the admin only', async () => {
    const { ahmed, a, s, h } = await setup();
    const t = (await open(s, ahmed)).body.ticket;
    // The creator replies: still open. The assignee replies: in progress.
    expect((await s.post(`/api/tickets/${t.id}/messages`, { text: 'تذكير' })).body.ticket.status).toBe('open');
    expect((await h.post(`/api/tickets/${t.id}/messages`, { text: 'شغال عليها' })).body.ticket.status).toBe('in_progress');
    // Only the assignee sends the solution.
    expect((await s.post(`/api/tickets/${t.id}/solution`, { text: 'تم' })).status).toBe(403);
    const solved = await h.post(`/api/tickets/${t.id}/solution`, { text: 'تم تسليم الطلب' });
    expect(solved.body.ticket.status).toBe('awaiting_review');
    expect(solved.body.messages.at(-1).kind).toBe('solution');
    // Neither side closes.
    for (const api of [s, h]) expect((await api.post(`/api/tickets/${t.id}/close`, {})).status).toBe(403);
    const closed = await a.post(`/api/tickets/${t.id}/close`, {});
    expect(closed.body.ticket.status).toBe('closed');
    expect(closed.body.ticket.closedAt).toBeTruthy();
    // A closed ticket is read only.
    expect((await s.post(`/api/tickets/${t.id}/messages`, { text: 'مرة تانية' })).status).toBe(422);
    expect((await h.post(`/api/tickets/${t.id}/solution`, { text: 'x' })).status).toBe(403);
  });

  it('the administrator rejects with a reason: the ticket reopens and counts the reopening', async () => {
    const { ahmed, a, s, h } = await setup();
    const t = (await open(s, ahmed)).body.ticket;
    await h.post(`/api/tickets/${t.id}/solution`, { text: 'تم' });
    expect((await h.post(`/api/tickets/${t.id}/reject`, { reason: 'لا يصلح' })).status).toBe(403);
    expect((await a.post(`/api/tickets/${t.id}/reject`, {})).status).toBe(400); // a reason is required
    const rejected = await a.post(`/api/tickets/${t.id}/reject`, { reason: 'الحل غير مكتمل' });
    expect(rejected.body.ticket.status).toBe('reopened');
    expect(rejected.body.ticket.reopenCount).toBe(1);
    expect(rejected.body.messages.at(-1)).toMatchObject({ kind: 'rejection', text: 'الحل غير مكتمل' });
    // Rejection only applies to a ticket waiting for review.
    expect((await a.post(`/api/tickets/${t.id}/reject`, { reason: 'مرة تانية' })).status).toBe(403);
    // The assignee replies: back in progress; a second solution goes round again.
    expect((await h.post(`/api/tickets/${t.id}/messages`, { text: 'تعديل' })).body.ticket.status).toBe('in_progress');
    expect((await h.post(`/api/tickets/${t.id}/solution`, { text: 'تم تاني' })).body.ticket.status).toBe('awaiting_review');
  });

  it('the creator only asks to close, and the request waits for the administrator', async () => {
    const { ahmed, a, s, h } = await setup();
    const t = (await open(s, ahmed)).body.ticket;
    expect((await h.post(`/api/tickets/${t.id}/close-request`, {})).status).toBe(403); // not the creator
    const asked = await s.post(`/api/tickets/${t.id}/close-request`, { text: 'اتحلت' });
    expect(asked.body.ticket.status).toBe('awaiting_review');
    expect(asked.body.messages.at(-1).kind).toBe('close_request');
    expect((await s.post(`/api/tickets/${t.id}/close`, {})).status).toBe(403);
    expect((await a.post(`/api/tickets/${t.id}/close`, { note: 'تمام' })).body.ticket.status).toBe('closed');
  });

  it('only the administrator reassigns or reopens; the old assignee loses sight of the ticket', async () => {
    const { ahmed, mona, a, s, h, m } = await setup();
    const t = (await open(s, ahmed)).body.ticket;
    expect((await s.post(`/api/tickets/${t.id}/reassign`, { assigneeId: String(mona._id) })).status).toBe(403);
    expect((await h.post(`/api/tickets/${t.id}/reassign`, { assigneeId: String(mona._id) })).status).toBe(403);
    const moved = await a.post(`/api/tickets/${t.id}/reassign`, { assigneeId: String(mona._id) });
    expect(moved.body.ticket.assignee.name).toBe(mona.name);
    expect((await m.get(`/api/tickets/${t.id}`)).status).toBe(200);
    expect((await h.get(`/api/tickets/${t.id}`)).status).toBe(404); // ahmed is no longer a participant
    expect((await a.post(`/api/tickets/${t.id}/reassign`, { assigneeId: String(mona._id) })).status).toBe(409);
    // Reopen only a closed ticket.
    expect((await a.post(`/api/tickets/${t.id}/reopen`, {})).status).toBe(403);
    await a.post(`/api/tickets/${t.id}/close`, {});
    expect((await a.post(`/api/tickets/${t.id}/reassign`, { assigneeId: String(ahmed._id) })).status).toBe(403);
    expect((await s.post(`/api/tickets/${t.id}/reopen`, {})).status).toBe(403);
    const again = await a.post(`/api/tickets/${t.id}/reopen`, { reason: 'ظهرت المشكلة تاني' });
    expect(again.body.ticket.status).toBe('reopened');
    expect(again.body.ticket.reopenCount).toBe(1);
  });

  it('the administrator can close at any stage; a ticket assigned to the admin is solved by closing it', async () => {
    const { admin, a, s } = await setup();
    const t = (await open(s, admin)).body.ticket;
    expect((await a.post(`/api/tickets/${t.id}/solution`, { text: 'x' })).status).toBe(403); // he just closes it
    expect((await a.post(`/api/tickets/${t.id}/messages`, { text: 'تمام' })).body.ticket.status).toBe('in_progress');
    expect((await a.post(`/api/tickets/${t.id}/close`, {})).body.ticket.status).toBe('closed');
  });

  it('exposes only the buttons each person may use', async () => {
    const { ahmed, a, s, h } = await setup();
    const t = (await open(s, ahmed)).body.ticket;
    expect((await s.get(`/api/tickets/${t.id}`)).body.ticket.actions).toMatchObject({ comment: true, solve: false, requestClose: true, close: false, reassign: false });
    expect((await h.get(`/api/tickets/${t.id}`)).body.ticket.actions).toMatchObject({ comment: true, solve: true, requestClose: false, close: false });
    expect((await a.get(`/api/tickets/${t.id}`)).body.ticket.actions).toMatchObject({ close: true, reassign: true, solve: false, requestClose: false });
  });

  it('limits the number of unclosed tickets per person and the messages per ticket', async () => {
    const { ahmed, s } = await setup();
    await Ticket.insertMany(Array.from({ length: 50 }, (_, i) => ({ number: 100 + i, title: 't', creator: (ahmed._id), assignee: ahmed._id, participants: [ahmed._id] })));
    // 50 open tickets created by ahmed: he cannot open another one.
    const h = await loginAs(ahmed);
    const blocked = await h.post('/api/tickets', { title: 'جديدة', text: 'x', assigneeId: String((await createUser('moderator'))._id) });
    expect(blocked.status).toBe(422);
    const t = (await open(s, ahmed)).body.ticket;
    await Ticket.updateOne({ _id: t.id }, { $set: { messageCount: 200 } });
    expect((await s.post(`/api/tickets/${t.id}/messages`, { text: 'زيادة' })).status).toBe(422);
  });
});

describe('tickets: links to an order, a courier or a customer', () => {
  it('keeps only a number or a name; opening the link goes through the normal permission checks', async () => {
    const { ahmed, a } = await setup();
    const order = await createOrder();
    const courier = await createUser('courier', { name: 'مندوب اختبار' });
    const s = await loginAs(await createUser('moderator', { name: 'منى 2', permissions: { sections: { orders: 'view', couriers: 'view' }, dangerous: [], fields: [] } }));
    const withOrder = await open(s, ahmed, { link: { type: 'order', ref: String(order._id) } });
    expect(withOrder.status).toBe(201);
    expect(withOrder.body.ticket.link).toMatchObject({ type: 'order', to: `/admin/orders/${order._id}` });
    expect(withOrder.body.ticket.link.label).toMatch(/^طلب /);
    const withCourier = await open(s, ahmed, { link: { type: 'courier', ref: String(courier._id) } });
    expect(withCourier.body.ticket.link.label).toBe('مندوب مندوب اختبار');
    expect((await open(s, ahmed, { link: { type: 'order', ref: '64b7f0c2a1b2c3d4e5f60718' } })).status).toBe(400);
    // A moderator without the customers section cannot link a customer (nor learn a name through it).
    expect((await open(s, ahmed, { link: { type: 'customer', ref: 'c_zzz' } })).status).toBe(403);
    // Nothing that looks like a phone number is stored on the ticket.
    expect(JSON.stringify(await Ticket.find().lean())).not.toMatch(/0?1[0125]\d{8}/);
    // The admin may link a customer: only the opaque key is kept.
    const key = (await (await import('../src/services/visibilityService.js')).encodeCustomerKey(order.customer.phoneNormalized));
    const withCustomer = await open(a, ahmed, { link: { type: 'customer', ref: key } });
    expect(withCustomer.status).toBe(201);
    expect(withCustomer.body.ticket.link.to).toBe(`/admin/customers/${key}`);
    const raw = await open(a, ahmed, { link: { type: 'customer', ref: order.customer.phoneNormalized } });
    expect(raw.status).toBe(201);
    expect(raw.body.ticket.link.to).toMatch(/^\/admin\/customers\/c_/);
    expect(JSON.stringify(await Ticket.find().lean())).not.toContain(order.customer.phoneNormalized);
  });

  it('a moderator cannot link a customer or a courier he could not open; orders are open to every employee', async () => {
    const { ahmed } = await setup();
    const order = await createOrder();
    const courier = await createUser('courier');
    const s = await loginAs(await createUser('moderator'));
    expect((await open(s, ahmed, { link: { type: 'courier', ref: String(courier._id) } })).status).toBe(403);
    expect((await open(s, ahmed, { link: { type: 'order', ref: String(order._id) } })).status).toBe(201);
  });
});

describe('tickets: the unread counter in /auth/me', () => {
  it('counts what the other side did since he last opened the ticket, and opening clears it', async () => {
    const { sara, ahmed, a, s, h } = await setup();
    const t = (await open(s, ahmed)).body.ticket;
    expect((await h.get('/api/auth/me')).body.user.tickets.unread).toBe(1);
    expect((await s.get('/api/auth/me')).body.user.tickets.unread).toBe(0); // his own action is not news
    await h.get(`/api/tickets/${t.id}`);
    expect((await h.get('/api/auth/me')).body.user.tickets.unread).toBe(0);
    await s.post(`/api/tickets/${t.id}/messages`, { text: 'رد' });
    expect((await h.get('/api/auth/me')).body.user.tickets.unread).toBe(1);
    expect(await unreadCount(sara)).toBe(0);
    // The admin counts tickets awaiting his review, even without having been told.
    await h.post(`/api/tickets/${t.id}/solution`, { text: 'تم' });
    expect((await a.get('/api/auth/me')).body.user.tickets.unread).toBe(1);
    await a.post(`/api/tickets/${t.id}/close`, {});
    expect((await a.get('/api/auth/me')).body.user.tickets.unread).toBe(0);
    // Couriers get no counter.
    const courier = await createUser('courier');
    expect((await (await loginAs(courier)).get('/api/auth/me')).body.user.tickets).toBeUndefined();
  });

  it('ignores tickets untouched for over 30 days and tickets of other people', async () => {
    const { ahmed, mona, s } = await setup();
    const t = (await open(s, ahmed)).body.ticket;
    expect(await unreadCount(mona)).toBe(0);
    await Ticket.updateOne({ _id: t.id }, { $set: { lastActivityAt: new Date(Date.now() - 31 * 24 * HOUR) } });
    expect(await unreadCount(ahmed)).toBe(0);
  });
});

describe('tickets: the activity log', () => {
  it('writes one line per change, without the message text and without phone numbers', async () => {
    const { ahmed, a, s, h } = await setup();
    const t = (await open(s, ahmed, { title: 'اتصل على 01012345678', text: 'سري جدا 01012345678' })).body.ticket;
    await h.post(`/api/tickets/${t.id}/messages`, { text: 'محتوى الرد السري' });
    await h.post(`/api/tickets/${t.id}/solution`, { text: 'الحل السري' });
    await a.post(`/api/tickets/${t.id}/reject`, { reason: 'سبب سري' });
    await a.post(`/api/tickets/${t.id}/close`, {});
    const rows = await StaffActivity.find({ group: 'ticket' }).sort({ at: 1 }).lean();
    expect(rows.map((r) => r.action)).toEqual(['ticket.created', 'ticket.replied', 'ticket.solution_sent', 'ticket.rejected', 'ticket.closed']);
    const dump = JSON.stringify(rows);
    for (const secret of ['سري', '01012345678']) expect(dump).not.toContain(secret);
    expect(rows[0].actorName).toBe('سارة');
    expect(rows[0].targets[0]).toMatchObject({ type: 'ticket', label: 'تذكرة 1' });
    // The admin's activity page links the line to the ticket and does not call it deleted.
    const page = (await a.get('/api/admin/activity?group=ticket')).body;
    expect(page.items[0].targets[0].link).toBe(`/admin/tickets/${t.id}`);
    expect(page.items[0].targets[0].deleted).toBe(false);
  });

  it('shows nothing about monitoring to a moderator: ticket lines are not on any moderator endpoint', async () => {
    const { ahmed, s, h } = await setup();
    const t = (await open(s, ahmed)).body.ticket;
    const seen = JSON.stringify((await h.get(`/api/tickets/${t.id}`)).body);
    expect(seen).not.toMatch(/activity|StaffActivity|نشاط|مراقب/);
    expect((await h.get('/api/admin/activity')).status).toBe(403);
  });
});
