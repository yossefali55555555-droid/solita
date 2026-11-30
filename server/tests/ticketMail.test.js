import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountSecurity, AppSetting, SecurityAlert, Ticket, User } from '../src/models/index.js';
import { sendDailyDigest, raiseAlert } from '../src/services/alertService.js';
import { setMailTransport } from '../src/services/mailService.js';
import { getTestApp, createUser, loginAs } from './helpers.js';

const HOUR = 60 * 60 * 1000;
const sent = [];
afterEach(() => {
  sent.length = 0;
  setMailTransport(null);
});
const captureMail = () => setMailTransport({ sendMail: async (m) => sent.push(m) });

async function team({ adminMail = true, modMail = 'ahmed@example.com' } = {}) {
  const admin = await createUser('admin', { name: 'مسعود' });
  if (adminMail) await AccountSecurity.create({ user: admin._id, email: 'owner@example.com', emailVerifiedAt: new Date() });
  const sara = await createUser('moderator', { name: 'سارة' });
  const ahmed = await createUser('moderator', { name: 'أحمد', email: modMail || undefined });
  return { admin, sara, ahmed, a: await loginAs(admin), s: await loginAs(sara), h: await loginAs(ahmed) };
}
const open = (api, to, extra = {}) => api.post('/api/tickets', { title: 'عنوان سري', text: 'نص سري يحتوي 01012345678', assigneeId: String(to._id), ...extra });

describe('ticket emails', () => {
  it('mails the new assignee (his own address) with number, sender and link only', async () => {
    captureMail();
    const { ahmed, s } = await team();
    const res = await open(s, ahmed);
    expect(res.status).toBe(201);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('ahmed@example.com');
    expect(sent[0].text).toContain(`رقم ${res.body.ticket.number}`);
    expect(sent[0].text).toContain('سارة');
    expect(sent[0].text).toContain(`/admin/tickets/${res.body.ticket.id}`);
    // Never the title, the text or any number from the ticket.
    expect(`${sent[0].subject}\n${sent[0].text}`).not.toMatch(/سري|01012345678/);
  });

  it('mails the administrator on his verified email when a ticket is opened for him', async () => {
    captureMail();
    const { admin, s } = await team();
    await open(s, admin);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('owner@example.com');
    expect(sent[0].text).not.toMatch(/سري/);
  });

  it('a moderator without an email, or an admin without a verified email, gets the in-app notice only', async () => {
    captureMail();
    const { admin, ahmed, a, s } = await team({ adminMail: false, modMail: null });
    expect((await open(s, ahmed)).status).toBe(201);
    expect((await open(s, admin)).status).toBe(201);
    expect(sent).toHaveLength(0);
    expect((await (await loginAs(ahmed)).get('/api/auth/me')).body.user.tickets.unread).toBe(1);
    expect(a).toBeTruthy();
  });

  it('a mail failure never changes the ticket', async () => {
    setMailTransport({ sendMail: async () => { throw new Error('smtp down'); } });
    const { ahmed, s } = await team();
    const res = await open(s, ahmed);
    expect(res.status).toBe(201);
    expect(await Ticket.countDocuments()).toBe(1);
  });

  it('mails the new assignee after a reassignment, and the administrator when a solution arrives, not on replies', async () => {
    captureMail();
    const { sara, ahmed, a, s, h } = await team();
    const mona = await createUser('moderator', { name: 'منى', email: 'mona@example.com' });
    const t = (await open(s, ahmed)).body.ticket;
    sent.length = 0;
    await h.post(`/api/tickets/${t.id}/messages`, { text: 'شغال' });
    await s.post(`/api/tickets/${t.id}/messages`, { text: 'تمام' });
    expect(sent).toHaveLength(0); // replies are only counted inside the app
    await h.post(`/api/tickets/${t.id}/solution`, { text: 'ZZSOLUTIONTEXT' });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('owner@example.com');
    expect(sent[0].text).toContain('أحمد');
    expect(sent[0].text).not.toContain('ZZSOLUTIONTEXT');
    sent.length = 0;
    await a.post(`/api/tickets/${t.id}/reassign`, { assigneeId: String(mona._id) });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('mona@example.com');
    expect(sara.role).toBe('moderator');
    sent.length = 0;
    await a.post(`/api/tickets/${t.id}/close`, {});
    expect(sent).toHaveLength(0);
  });

  it('a request to close also reaches the administrator', async () => {
    captureMail();
    const { ahmed, s } = await team();
    const t = (await open(s, ahmed)).body.ticket;
    sent.length = 0;
    await s.post(`/api/tickets/${t.id}/close-request`, {});
    expect(sent.map((m) => m.to)).toEqual(['owner@example.com']);
  });
});

describe('moderator email on the account', () => {
  it('the admin sets, changes and clears it; duplicates and bad addresses are refused; the log never holds the address', async () => {
    const { ahmed, sara, a } = await team();
    const set = await a.patch(`/api/admin/staff/${sara._id}`, { email: 'Sara@Example.com' });
    expect(set.status).toBe(200);
    expect(set.body.account.email).toBe('sara@example.com');
    expect((await a.get(`/api/admin/staff/${sara._id}`)).body.account.email).toBe('sara@example.com');
    expect((await a.patch(`/api/admin/staff/${sara._id}`, { email: 'ahmed@example.com' })).status).toBe(409);
    expect((await a.patch(`/api/admin/staff/${sara._id}`, { email: 'not-an-email' })).status).toBe(400);
    const cleared = await a.patch(`/api/admin/staff/${sara._id}`, { email: '' });
    expect(cleared.body.account.email).toBeNull();
    expect((await User.findById(sara._id).lean()).email).toBeUndefined();
    const { StaffActivity } = await import('../src/models/index.js');
    const dump = JSON.stringify(await StaffActivity.find({ group: 'account' }).lean());
    expect(dump).not.toContain('example.com');
    expect(dump).toContain('البريد الإلكتروني');
    expect(ahmed.role).toBe('moderator');
  });

  it('can be given when the account is created', async () => {
    const { a } = await team();
    const res = await a.post('/api/admin/staff', { name: 'منى', phone: '01099887766', email: 'mona@example.com', mode: 'password' });
    expect(res.status).toBe(201);
    expect(res.body.account.email).toBe('mona@example.com');
  });

  it('only the administrator can change it', async () => {
    const { sara, ahmed, s } = await team();
    expect((await s.patch(`/api/admin/staff/${ahmed._id}`, { email: 'x@example.com' })).status).toBe(403);
    expect(sara.role).toBe('moderator');
  });
});

describe('end-of-day ticket block', () => {
  it('lists counts and numbers only (no titles), once a day, and nothing when nothing waits', async () => {
    captureMail();
    const { admin, sara, ahmed, a, s, h } = await team();
    expect(await sendDailyDigest()).toMatchObject({ sent: false, reason: 'NOTHING_NEW' });
    const t1 = (await open(s, ahmed)).body.ticket; // will await review
    const t2 = (await open(s, ahmed)).body.ticket; // will be late
    const t3 = (await open(s, admin)).body.ticket; // assigned to the admin, unanswered
    await open(s, ahmed); // plain open ticket between two moderators: not the admin's business today
    sent.length = 0;
    await h.post(`/api/tickets/${t1.id}/solution`, { text: 'ZZSOLUTIONTEXT' });
    await Ticket.updateOne({ _id: t2.id }, { $set: { lastActivityAt: new Date(Date.now() - 49 * HOUR) } });
    sent.length = 0;
    const first = await sendDailyDigest();
    expect(first).toMatchObject({ sent: true, tickets: 3 });
    expect(sent).toHaveLength(1);
    const mail = sent[0];
    expect(mail.to).toBe('owner@example.com');
    expect(mail.text).toContain(`بانتظار مراجعتك: 1 (#${t1.number})`);
    expect(mail.text).toContain(`متأخرة بلا نشاط أكثر من 48 ساعة: 1 (#${t2.number})`);
    expect(mail.text).toContain(`مسندة إليك ولم تُرد عليها: 1 (#${t3.number})`);
    expect(mail.text).toContain('/admin/tickets');
    expect(mail.text).not.toMatch(/سري|01012345678|ZZSOLUTIONTEXT/);
    // A retried cron the same day sends nothing (lastDigestDate).
    expect(await sendDailyDigest()).toMatchObject({ sent: false, reason: 'NOTHING_NEW' });
    expect((await AppSetting.findOne({ key: 'ticket_digest' }).lean()).lastDigestDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // Next day: it goes again while something still waits.
    await AppSetting.updateOne({ key: 'ticket_digest' }, { $set: { lastDigestDate: '2000-01-01' } });
    expect(await sendDailyDigest()).toMatchObject({ sent: true });
    // Nothing waiting any more: nothing is sent.
    await a.post(`/api/tickets/${t1.id}/close`, {});
    await a.post(`/api/tickets/${t2.id}/close`, {});
    await a.post(`/api/tickets/${t3.id}/close`, {});
    await Ticket.updateMany({}, { $set: { status: 'closed' } });
    await AppSetting.updateOne({ key: 'ticket_digest' }, { $set: { lastDigestDate: '2000-01-01' } });
    sent.length = 0;
    expect(await sendDailyDigest()).toMatchObject({ sent: false, reason: 'NOTHING_NEW' });
    expect(sent).toHaveLength(0);
    expect(sara.role).toBe('moderator');
  });

  it('shares the alert email: both blocks in one message, and a failed send can be retried', async () => {
    const { admin, ahmed, s } = await team();
    await raiseAlert({ type: 'staff_coupons', message: 'x عدّل الكوبونات', actor: admin });
    const t = (await open(s, ahmed)).body.ticket;
    await Ticket.updateOne({ _id: t.id }, { $set: { status: 'awaiting_review' } });
    setMailTransport({ sendMail: async () => { throw new Error('down'); } });
    expect(await sendDailyDigest()).toMatchObject({ sent: false });
    expect(await SecurityAlert.countDocuments({ digestedAt: null })).toBe(1); // released again
    captureMail();
    expect(await sendDailyDigest()).toMatchObject({ sent: true, count: 1, tickets: 1 });
    expect(sent[0].text).toContain('تنبيهات اليوم');
    expect(sent[0].text).toContain('التذاكر:');
  });

  it('the cron route runs it', async () => {
    captureMail();
    const { ahmed, s } = await team();
    const t = (await open(s, ahmed)).body.ticket;
    await Ticket.updateOne({ _id: t.id }, { $set: { status: 'awaiting_review' } });
    sent.length = 0;
    const cron = await request(getTestApp()).get('/api/cron/digest').set('Authorization', 'Bearer test-cron-secret');
    expect(cron.body).toMatchObject({ sent: true, tickets: 1 });
  });
});
