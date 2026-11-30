import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { StaffActivity, Ticket, TicketImage, TicketMessage } from '../src/models/index.js';
import { setBlobAdapter } from '../src/services/blobService.js';
import { sniffImage, sweepImages } from '../src/services/ticketImageService.js';
import { createUser, getTestApp, loginAs } from './helpers.js';

const DAY = 24 * 60 * 60 * 1000;
// createdAt is immutable in the model, so tests age a picture through the native driver.
const age = (id, ms) => TicketImage.collection.updateOne({ _id: new mongoose.Types.ObjectId(String(id)) }, { $set: { createdAt: new Date(Date.now() - ms) } });

/** A fake Blob store in memory: no network, and a switch to break it. */
function fakeBlob() {
  const files = new Map();
  const state = { failPut: false, failDel: false };
  const adapter = {
    async put(pathname, body, contentType) {
      if (state.failPut) throw new Error('store is full');
      files.set(pathname, { body, contentType });
    },
    async get(pathname) {
      const f = files.get(pathname);
      if (!f) return null;
      return { stream: new Response(f.body).body, contentType: f.contentType, size: f.body.length };
    },
    async del(pathnames) {
      if (state.failDel) throw new Error('delete refused');
      for (const p of pathnames) files.delete(p);
    },
  };
  setBlobAdapter(adapter);
  return { files, state };
}
afterEach(() => setBlobAdapter(null));

/** A tiny but valid-looking WebP / JPEG / PNG header followed by filler. */
const webp = (extra = 200) => Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 '), crypto.randomBytes(extra)]);
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(100)]);
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(100)]);

async function team() {
  const admin = await createUser('admin', { name: 'مسعود' });
  const sara = await createUser('moderator', { name: 'سارة' });
  const ahmed = await createUser('moderator', { name: 'أحمد' });
  const mona = await createUser('moderator', { name: 'منى' });
  return { admin, sara, ahmed, mona, a: await loginAs(admin), s: await loginAs(sara), h: await loginAs(ahmed), m: await loginAs(mona) };
}
const open = async (api, to) => (await api.post('/api/tickets', { title: 'مشكلة', text: 'التفاصيل', assigneeId: String(to._id) })).body.ticket;

/** Upload one raw picture the way the browser does. */
function upload(api, ticketId, buf, type = 'image/webp') {
  return api.agent
    .post(`/api/tickets/${ticketId}/images`)
    .set('x-csrf-token', api.csrf())
    .set('content-type', type)
    .send(buf);
}

const loginWithCsrf = loginAs;

describe('ticket images: type, size and limits', () => {
  it('reads the type from the bytes (WebP, JPEG, PNG), never from the header', () => {
    expect(sniffImage(webp())).toMatchObject({ type: 'image/webp' });
    expect(sniffImage(jpeg())).toMatchObject({ type: 'image/jpeg' });
    expect(sniffImage(png())).toMatchObject({ type: 'image/png' });
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toBeNull();
    expect(sniffImage(Buffer.from('GIF89a......................'))).toBeNull();
    expect(sniffImage(Buffer.alloc(4))).toBeNull();
  });

  it('uploads a picture, attaches up to three to a message, and shows them only to people who may see the ticket', async () => {
    const { files } = fakeBlob();
    const { sara, ahmed, a, m } = await team();
    const s = await loginWithCsrf(sara);
    const h = await loginWithCsrf(ahmed);
    const t = await open(s, ahmed);
    const ids = [];
    // Fresh clean uploads with the right header types.
    for (const [buf, type] of [[webp(), 'image/webp'], [jpeg(), 'image/jpeg'], [png(), 'image/png']]) {
      const res = await upload(s, t.id, buf, type);
      expect(res.status).toBe(201);
      ids.push(res.body.id);
    }
    expect(files.size).toBeGreaterThanOrEqual(3);
    // More than three on one message is refused.
    const four = await s.post(`/api/tickets/${t.id}/messages`, { text: 'صور', imageIds: [...ids, ids[0]] });
    expect(four.status).toBe(400);
    const sent = await s.post(`/api/tickets/${t.id}/messages`, { text: 'صور', imageIds: ids });
    expect(sent.status).toBe(200);
    const msg = sent.body.messages.at(-1);
    expect(msg.images).toHaveLength(3);
    expect(msg.images.every((i) => i.available)).toBe(true);
    // The picture goes out private, nosniff, with the real type.
    const shown = await h.get(`/api/tickets/${t.id}/images/${msg.images[0].id}`);
    expect(shown.status).toBe(200);
    expect(shown.headers['cache-control']).toMatch(/private/);
    expect(shown.headers['x-content-type-options']).toBe('nosniff');
    expect(shown.headers['content-type']).toMatch(/^image\//);
    // The administrator sees it; a stranger gets 404 for the ticket and its pictures.
    expect((await a.get(`/api/tickets/${t.id}/images/${msg.images[0].id}`)).status).toBe(200);
    expect((await m.get(`/api/tickets/${t.id}/images/${msg.images[0].id}`)).status).toBe(404);
    // The same picture id under another ticket is not found.
    const other = await open(s, ahmed);
    expect((await s.get(`/api/tickets/${other.id}/images/${msg.images[0].id}`)).status).toBe(404);
    // Nobody can post someone else's pending picture, or use one twice.
    const again = await s.post(`/api/tickets/${t.id}/messages`, { text: 'مرة تانية', imageIds: [ids[0]] });
    expect(again.status).toBe(400);
  });

  it('refuses files that are not pictures, even with an image header, and ones over the size limit', async () => {
    fakeBlob();
    const { sara, ahmed } = await team();
    const s = await loginWithCsrf(sara);
    const t = await open(s, ahmed);
    expect((await upload(s, t.id, Buffer.from('<svg><script>alert(1)</script></svg>'.padEnd(40, ' ')), 'image/webp')).status).toBe(400);
    expect((await upload(s, t.id, Buffer.from('MZ-this-is-an-exe-file-padding-padding'), 'image/png')).status).toBe(400);
    expect((await upload(s, t.id, Buffer.concat([webp(), Buffer.alloc(430 * 1024)]), 'image/webp')).status).toBe(413);
    expect((await upload(s, t.id, webp(), 'image/gif')).status).toBe(400); // an unsupported type is never read
    expect(await TicketImage.countDocuments()).toBe(0);
  });

  it('a stranger cannot upload, and a closed ticket takes no more pictures', async () => {
    fakeBlob();
    const { sara, ahmed, mona, a } = await team();
    const s = await loginWithCsrf(sara);
    const m = await loginWithCsrf(mona);
    const t = await open(s, ahmed);
    expect((await upload(m, t.id, webp())).status).toBe(404);
    await a.post(`/api/tickets/${t.id}/close`, {});
    expect((await upload(s, t.id, webp())).status).toBe(422);
  });

  it('keeps at most six unattached pictures per person per ticket', async () => {
    fakeBlob();
    const { sara, ahmed } = await team();
    const s = await loginWithCsrf(sara);
    const t = await open(s, ahmed);
    for (let i = 0; i < 6; i += 1) expect((await upload(s, t.id, webp())).status).toBe(201);
    expect((await upload(s, t.id, webp())).status).toBe(422);
  });
});

describe('ticket images: deletion', () => {
  async function ticketWithPictures(api, to, count = 2) {
    const t = await open(api, to);
    const ids = [];
    for (let i = 0; i < count; i += 1) ids.push((await upload(api, t.id, webp())).body.id);
    await api.post(`/api/tickets/${t.id}/messages`, { text: 'صور', imageIds: ids });
    return { t, ids };
  }

  it('closing the ticket deletes the files first and then the rows, and logs how many', async () => {
    const { files } = fakeBlob();
    const { sara, ahmed, a } = await team();
    const s = await loginWithCsrf(sara);
    const { t, ids } = await ticketWithPictures(s, ahmed, 2);
    expect(files.size).toBe(2);
    const closed = await a.post(`/api/tickets/${t.id}/close`, {});
    expect(closed.body.ticket.status).toBe('closed');
    expect(files.size).toBe(0);
    expect(await TicketImage.countDocuments()).toBe(0);
    // The messages stay; their pictures show as deleted.
    const detail = await a.get(`/api/tickets/${t.id}`);
    const withPics = detail.body.messages.find((x) => x.images.length);
    expect(withPics.images.map((i) => i.available)).toEqual([false, false]);
    expect((await s.get(`/api/tickets/${t.id}/images/${ids[0]}`)).status).toBe(404);
    const line = await StaffActivity.findOne({ action: 'ticket.images_deleted' }).lean();
    expect(line.sentence).toContain('حذف 2 صور');
    expect((await Ticket.findById(t.id).lean()).imagesDeletedAt).toBeTruthy();
  });

  it('when the store refuses to delete, the ticket still closes and the sweep deletes later', async () => {
    const { files, state } = fakeBlob();
    const { sara, ahmed, a } = await team();
    const s = await loginWithCsrf(sara);
    const { t } = await ticketWithPictures(s, ahmed, 2);
    state.failDel = true;
    expect((await a.post(`/api/tickets/${t.id}/close`, {})).body.ticket.status).toBe('closed');
    expect(files.size).toBe(2);
    expect(await TicketImage.countDocuments()).toBe(2);
    state.failDel = false;
    expect(await sweepImages()).toMatchObject({ removed: 2 });
    expect(files.size).toBe(0);
    expect(await TicketImage.countDocuments()).toBe(0);
  });

  it('refuses to show a picture older than 30 days even if the sweep has not run, and the sweep then removes it', async () => {
    const { files } = fakeBlob();
    const { sara, ahmed } = await team();
    const s = await loginWithCsrf(sara);
    const { t, ids } = await ticketWithPictures(s, ahmed, 1);
    await age(ids[0], 31 * DAY);
    expect((await s.get(`/api/tickets/${t.id}/images/${ids[0]}`)).status).toBe(410);
    const detail = await s.get(`/api/tickets/${t.id}`);
    expect(detail.body.messages.find((x) => x.images.length).images[0].available).toBe(false);
    expect(await sweepImages()).toMatchObject({ removed: 1 });
    expect(files.size).toBe(0);
    // The ticket is still open and still works.
    expect((await s.get(`/api/tickets/${t.id}`)).body.ticket.status).toBe('open');
  });

  it('the sweep also removes pictures that were never attached to a message after an hour', async () => {
    const { files } = fakeBlob();
    const { sara, ahmed } = await team();
    const s = await loginWithCsrf(sara);
    const t = await open(s, ahmed);
    const fresh = (await upload(s, t.id, webp())).body.id;
    const stale = (await upload(s, t.id, webp())).body.id;
    await age(stale, 2 * 60 * 60 * 1000);
    expect(await sweepImages()).toMatchObject({ removed: 1 });
    expect(await TicketImage.findById(fresh)).toBeTruthy();
    expect(await TicketImage.findById(stale)).toBeNull();
    expect(files.size).toBe(1);
  });

  it('the administrator deletes the pictures of any ticket by hand, a moderator cannot', async () => {
    const { files } = fakeBlob();
    const { sara, ahmed, a } = await team();
    const s = await loginWithCsrf(sara);
    const { t } = await ticketWithPictures(s, ahmed, 2);
    expect((await s.post(`/api/tickets/${t.id}/images/delete`, {})).status).toBe(403);
    const res = await a.post(`/api/tickets/${t.id}/images/delete`, {});
    expect(res.body.removed).toBe(2);
    expect(files.size).toBe(0);
    expect((await Ticket.findById(t.id).lean()).status).toBe('open'); // still open
    expect((await StaffActivity.findOne({ action: 'ticket.images_deleted' }).lean()).sentence).toContain('حذف 2 صور من التذكرة');
  });

  it('the daily cron runs the sweep', async () => {
    const { files } = fakeBlob();
    const { sara, ahmed, a } = await team();
    const s = await loginWithCsrf(sara);
    const { t } = await ticketWithPictures(s, ahmed, 1);
    await Ticket.updateOne({ _id: t.id }, { $set: { status: 'closed' } });
    const cron = await request(getTestApp()).get('/api/cron/digest').set('Authorization', 'Bearer test-cron-secret');
    expect(cron.body.images).toMatchObject({ removed: 1 });
    expect(files.size).toBe(0);
    expect(a).toBeTruthy();
  });
});

describe('ticket images: the storage page (administrator)', () => {
  it('shows what is used out of 1GB and deletes closed tickets\' pictures or the older ones, after the admin asks', async () => {
    const { files } = fakeBlob();
    const { sara, ahmed, a } = await team();
    const s = await loginWithCsrf(sara);
    const open1 = await open(s, ahmed);
    const closed1 = await open(s, ahmed);
    const up = async (t) => {
      const id = (await upload(s, t.id, webp(300))).body.id;
      await s.post(`/api/tickets/${t.id}/messages`, { text: 'صورة', imageIds: [id] });
      return id;
    };
    const idOpen = await up(open1);
    await up(closed1);
    await Ticket.updateOne({ _id: closed1.id }, { $set: { status: 'closed' } }); // closed behind the service's back, so its picture is still there
    const sum = (await a.get('/api/tickets/storage')).body;
    expect(sum).toMatchObject({ enabled: true, count: 2, limitBytes: 1024 * 1024 * 1024 });
    expect(sum.closed.count).toBe(1);
    expect(sum.bytes).toBeGreaterThan(500);
    // A moderator may not see or use it.
    expect((await s.get('/api/tickets/storage')).status).toBe(403);
    expect((await s.post('/api/tickets/storage/delete-closed', {})).status).toBe(403);
    expect((await a.post('/api/tickets/storage/delete-older', { days: 3 })).status).toBe(400);
    expect((await a.post('/api/tickets/storage/delete-closed', {})).body.removed).toBe(1);
    expect(files.size).toBe(1);
    await age(idOpen, 8 * DAY);
    expect((await a.post('/api/tickets/storage/delete-older', { days: 14 })).body.removed).toBe(0);
    expect((await a.post('/api/tickets/storage/delete-older', { days: 7 })).body.removed).toBe(1);
    expect(files.size).toBe(0);
    const lines = await StaffActivity.find({ action: 'ticket.images_deleted' }).lean();
    expect(lines.map((l) => l.sentence).join(' ')).toMatch(/صور التذاكر المغلقة: حُذفت 1 صور/);
  });
});

describe('ticket images: when the store is missing or full, tickets still work as text', () => {
  it('without a Blob token: uploads answer «الصور غير متاحة حاليًا» and nothing else breaks', async () => {
    setBlobAdapter(null); // no adapter, no BLOB_READ_WRITE_TOKEN in the test environment
    const { sara, ahmed, a } = await team();
    const s = await loginWithCsrf(sara);
    const t = await open(s, ahmed);
    const res = await upload(s, t.id, webp());
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('IMAGES_UNAVAILABLE');
    expect(res.body.error.message).toBe('الصور غير متاحة حاليًا');
    const detail = await s.get(`/api/tickets/${t.id}`);
    expect(detail.body.imagesEnabled).toBe(false);
    expect((await s.post(`/api/tickets/${t.id}/messages`, { text: 'نص عادي' })).status).toBe(200);
    expect((await a.post(`/api/tickets/${t.id}/close`, {})).body.ticket.status).toBe('closed');
    const storage = (await a.get('/api/tickets/storage')).body;
    expect(storage.enabled).toBe(false);
  });

  it('when Blob rejects the upload (full store): 503 with the same message and no row is left behind', async () => {
    const { state } = fakeBlob();
    state.failPut = true;
    const { sara, ahmed } = await team();
    const s = await loginWithCsrf(sara);
    const t = await open(s, ahmed);
    const res = await upload(s, t.id, webp());
    expect(res.status).toBe(503);
    expect(res.body.error.message).toBe('الصور غير متاحة حاليًا');
    expect(await TicketImage.countDocuments()).toBe(0);
    expect((await s.post(`/api/tickets/${t.id}/messages`, { text: 'ما زال النص يعمل' })).status).toBe(200);
    expect(await TicketMessage.countDocuments({ ticket: t.id })).toBe(2);
  });

  it('stops accepting pictures a little before the free 1GB is used', async () => {
    fakeBlob();
    const { sara, ahmed } = await team();
    const s = await loginWithCsrf(sara);
    const t = await open(s, ahmed);
    await TicketImage.create({ ticket: t.id, uploader: sara._id, pathname: 'tickets/x/y.webp', bytes: 1024 * 1024 * 1024 * 0.99, message: t.id });
    const res = await upload(s, t.id, webp());
    expect(res.status).toBe(503);
    expect(res.body.error.message).toBe('الصور غير متاحة حاليًا');
  });
});
