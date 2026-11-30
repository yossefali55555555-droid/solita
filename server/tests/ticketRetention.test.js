import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { StaffActivity, Ticket, TicketImage, TicketMessage } from '../src/models/index.js';
import { purgeOldClosedTickets } from '../src/services/ticketRetention.js';
import { createUser, getTestApp, loginAs } from './helpers.js';

const DAY = 24 * 60 * 60 * 1000;

async function closedTicket(api, admin, to, daysAgo) {
  const t = (await api.post('/api/tickets', { title: 'مشكلة', text: 'تفاصيل', assigneeId: String(to._id) })).body.ticket;
  await Ticket.updateOne({ _id: t.id }, { $set: { status: 'closed', closedAt: new Date(Date.now() - daysAgo * DAY) } });
  return t.id;
}

async function team() {
  const admin = await createUser('admin');
  const sara = await createUser('moderator', { name: 'سارة' });
  const ahmed = await createUser('moderator', { name: 'أحمد' });
  return { admin, sara, ahmed, s: await loginAs(sara), a: await loginAs(admin) };
}

describe('closed tickets are deleted six months after closing', () => {
  it('deletes the old closed ticket and its messages, keeps newer ones, open ones and reopened ones', async () => {
    const { admin, ahmed, s, a } = await team();
    const old = await closedTicket(s, admin, ahmed, 190);
    const recent = await closedTicket(s, admin, ahmed, 150);
    const open = (await s.post('/api/tickets', { title: 'مفتوحة', text: 'x', assigneeId: String(ahmed._id) })).body.ticket.id;
    const reopened = await closedTicket(s, admin, ahmed, 300);
    expect((await a.post(`/api/tickets/${reopened}/reopen`, {})).body.ticket.status).toBe('reopened');
    expect(await purgeOldClosedTickets()).toMatchObject({ purged: 1 });
    expect(await Ticket.findById(old)).toBeNull();
    expect(await TicketMessage.countDocuments({ ticket: old })).toBe(0);
    for (const id of [recent, open, reopened]) {
      expect(await Ticket.findById(id)).toBeTruthy();
      expect(await TicketMessage.countDocuments({ ticket: id })).toBeGreaterThan(0);
    }
    // The people involved no longer see it, and the activity line says how many went.
    expect((await s.get(`/api/tickets/${old}`)).status).toBe(404);
    expect((await StaffActivity.findOne({ action: 'ticket.purged' }).lean()).sentence).toContain('حُذفت 1 تذكرة');
    expect(await purgeOldClosedTickets()).toMatchObject({ purged: 0 });
  });

  it('keeps a ticket whose picture file could not be deleted yet, until the next run', async () => {
    const { admin, ahmed, s } = await team();
    const id = await closedTicket(s, admin, ahmed, 200);
    await TicketImage.create({ ticket: id, uploader: ahmed._id, pathname: `tickets/${id}/x.webp`, bytes: 100 });
    expect(await purgeOldClosedTickets()).toMatchObject({ purged: 0, kept: 1 });
    expect(await Ticket.findById(id)).toBeTruthy();
    await TicketImage.deleteMany({});
    expect(await purgeOldClosedTickets()).toMatchObject({ purged: 1 });
  });

  it('runs from the daily cron', async () => {
    const { admin, ahmed, s } = await team();
    const id = await closedTicket(s, admin, ahmed, 200);
    const cron = await request(getTestApp()).get('/api/cron/digest').set('Authorization', 'Bearer test-cron-secret');
    expect(cron.body.purged).toMatchObject({ purged: 1 });
    expect(await Ticket.findById(id)).toBeNull();
  });
});
