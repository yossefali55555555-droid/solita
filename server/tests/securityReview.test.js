import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AccountInvite, Order, Session, Ticket, User } from '../src/models/index.js';
import { acceptInvite, createStaff, setStatus } from '../src/services/staffService.js';
import { createOrder, createUser, getTestApp, loginAs, stepUp } from './helpers.js';

/**
 * Phase 7: attacks that should all fail. Each test is a scenario from the
 * security review (an attacker with a moderator account, or with no account).
 */
const grants = (sections, dangerous = [], fields = []) => ({ sections, dangerous, fields: fields.map((key) => ({ key, until: null })) });

describe('accounts and sessions', () => {
  it('a disabled moderator is cut off at once, with a session that was already open', async () => {
    const admin = await createUser('admin');
    const mod = await createUser('moderator');
    const api = await loginAs(mod);
    expect((await api.get('/api/tickets')).status).toBe(200);
    await setStatus(admin, mod._id, 'disabled');
    expect((await api.get('/api/tickets')).status).toBe(401);
    expect((await api.get('/api/auth/me')).status).toBe(401);
    expect(await Session.countDocuments({ user: mod._id })).toBe(0);
  });

  it('removing a permission works on the very next request', async () => {
    const mod = await createUser('moderator', { permissions: grants({ customers: 'view' }) });
    const api = await loginAs(mod);
    expect((await api.get('/api/admin/customers')).status).toBe(200);
    await User.updateOne({ _id: mod._id }, { $set: { 'permissions.sections': {} } });
    expect((await api.get('/api/admin/customers')).status).toBe(403);
  });

  it('a moderator cannot reach the administrator account through the courier routes', async () => {
    const admin = await createUser('admin');
    const mod = await createUser('moderator', { permissions: grants({ couriers: 'edit' }, ['resetCourierPassword']) });
    const api = await loginAs(mod);
    await stepUp(api, 'resetCourierPassword');
    for (const res of [
      await api.get(`/api/admin/couriers/${admin._id}`),
      await api.patch(`/api/admin/couriers/${admin._id}`, { name: 'x', phone: '01000000009' }),
      await api.patch(`/api/admin/couriers/${admin._id}/active`, { isActive: false }),
      await api.post(`/api/admin/couriers/${admin._id}/password`, { newPassword: 'Another12345' }),
    ]) expect([400, 403, 404]).toContain(res.status);
    const after = await User.findById(admin._id).lean();
    expect(after.isActive).toBe(true);
    expect(after.name).toBe(admin.name);
    expect(after.phone).toBe(admin.phone);
    await loginAs(admin); // the password is unchanged
  });

  it('a moderator cannot assign an order to the administrator or to another moderator', async () => {
    const admin = await createUser('admin');
    const other = await createUser('moderator');
    const mod = await createUser('moderator', { permissions: grants({ orders: 'edit', couriers: 'view' }) });
    const api = await loginAs(mod);
    const order = await createOrder();
    for (const target of [admin, other]) {
      const res = await api.patch(`/api/admin/orders/${order._id}/assignment`, { courierId: String(target._id) });
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
    expect((await Order.findById(order._id).lean()).assignedTo ?? null).toBeNull();
  });

  it('nobody can become administrator through any account route', async () => {
    const admin = await createUser('admin');
    const api = await loginAs(admin);
    const res = await api.post('/api/admin/staff', { name: 'مدير', phone: '01011112222', role: 'admin', mode: 'password' });
    expect(res.status).toBe(400);
    expect(await User.countDocuments({ role: 'admin' })).toBe(1);
  });
});

describe('invite links', () => {
  async function invite() {
    const admin = await createUser('admin');
    const res = await createStaff(admin, { name: 'مدعو', phone: '01012345670', mode: 'invite' });
    return { admin, token: res.invite.token, id: res.account.id };
  }

  it('works once; the second use of the same link fails', async () => {
    const { token } = await invite();
    await acceptInvite({ token, password: 'Password1234' });
    await expect(acceptInvite({ token, password: 'Password9999' })).rejects.toMatchObject({ status: 401 });
  });

  it('an expired link and a made-up link fail', async () => {
    const { token } = await invite();
    await AccountInvite.collection.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(acceptInvite({ token, password: 'Password1234' })).rejects.toMatchObject({ status: 401 });
    await expect(acceptInvite({ token: 'x'.repeat(43), password: 'Password1234' })).rejects.toMatchObject({ status: 401 });
  });

  it('a link of an account the admin disabled in the meantime fails', async () => {
    const { admin, token, id } = await invite();
    await setStatus(admin, id, 'disabled');
    await expect(acceptInvite({ token, password: 'Password1234' })).rejects.toMatchObject({ status: 401 });
    expect((await User.findById(id).lean()).status).toBe('disabled');
  });

  it('the link is stored hashed, never as the token', async () => {
    const { token } = await invite();
    expect(JSON.stringify(await AccountInvite.find().lean())).not.toContain(token);
  });
});

describe('request forgery and bad input', () => {
  it('a write without the CSRF token, or from a foreign origin, is refused (tickets included)', async () => {
    const admin = await createUser('admin');
    const mod = await createUser('moderator');
    const api = await loginAs(admin);
    const body = { title: 'تذكرة', text: 'نص', assigneeId: String(mod._id) };
    const bare = await api.agent.post('/api/tickets').send(body); // cookies but no header
    expect(bare.status).toBe(403);
    const foreign = await api.agent.post('/api/tickets').set('x-csrf-token', api.csrf()).set('origin', 'https://evil.example').send(body);
    expect(foreign.status).toBe(403);
    expect(await Ticket.countDocuments()).toBe(0);
    expect((await request(getTestApp()).post('/api/tickets').send(body)).status).toBeGreaterThanOrEqual(401);
  });

  it('operator-style injection in ids, filters and keys is refused or harmless', async () => {
    const admin = await createUser('admin');
    const api = await loginAs(admin);
    // The query parser does not build objects from brackets, so these are plain unknown keys.
    expect((await api.get('/api/tickets?status[$ne]=closed')).status).toBeLessThan(500);
    expect((await api.get('/api/tickets?creator[$gt]=')).status).toBeLessThan(500);
    expect((await api.get('/api/tickets?status=%7B%22$ne%22:%22x%22%7D')).status).toBe(400);
    expect((await api.get('/api/tickets/%7B%22$ne%22:null%7D')).status).toBe(400);
    expect((await api.get('/api/admin/orders?q[$ne]=1')).status).toBeLessThan(500);
    const login = await request(getTestApp()).post('/api/auth/login').send({ identifier: { $ne: '' }, password: { $ne: '' } });
    expect(login.status).toBeLessThan(500);
    expect(login.status).toBeGreaterThanOrEqual(400);
  });
});

describe('tickets: abuse limits', () => {
  it('one person cannot park pictures on many tickets (10 pending in total), and the flood stops there', async () => {
    const { setBlobAdapter } = await import('../src/services/blobService.js');
    const files = new Map();
    setBlobAdapter({ put: async (p, b) => files.set(p, b), get: async () => null, del: async () => {} });
    try {
      const admin = await createUser('admin');
      const sara = await createUser('moderator');
      const api = await loginAs(sara);
      const webp = () => Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(100, 1)]);
      const tickets = [];
      for (let i = 0; i < 3; i += 1) tickets.push((await api.post('/api/tickets', { title: 'تذكرة', text: 'x', assigneeId: String(admin._id) })).body.ticket.id);
      let accepted = 0;
      for (let i = 0; i < 18; i += 1) {
        const res = await api.agent.post(`/api/tickets/${tickets[i % 3]}/images`).set('x-csrf-token', api.csrf()).set('content-type', 'image/webp').send(webp());
        if (res.status === 201) accepted += 1;
        else expect(res.status).toBe(422);
      }
      expect(accepted).toBe(10);
      expect(files.size).toBe(10);
    } finally {
      setBlobAdapter(null);
    }
  });

  it('after 10 ticket mails in an hour from one sender the mails stop but the tickets still open', async () => {
    const { setMailTransport } = await import('../src/services/mailService.js');
    const { AccountSecurity } = await import('../src/models/index.js');
    const sent = [];
    setMailTransport({ sendMail: async (m) => sent.push(m) });
    try {
      const admin = await createUser('admin');
      await AccountSecurity.create({ user: admin._id, email: 'owner@example.com', emailVerifiedAt: new Date() });
      const sara = await createUser('moderator');
      const api = await loginAs(sara);
      for (let i = 0; i < 13; i += 1) expect((await api.post('/api/tickets', { title: 'تذكرة', text: 'x', assigneeId: String(admin._id) })).status).toBe(201);
      expect(sent).toHaveLength(10);
      expect(await Ticket.countDocuments()).toBe(13);
    } finally {
      setMailTransport(null);
    }
  });
});
