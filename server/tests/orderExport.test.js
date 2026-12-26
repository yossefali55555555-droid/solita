import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { Order, SecurityAlert, StaffActivity } from '../src/models/index.js';
import { createOrder, createUser, loginAs } from './helpers.js';

const binary = (res, done) => {
  const parts = [];
  res.on('data', (d) => parts.push(d));
  res.on('end', () => done(null, Buffer.concat(parts)));
};
/** Read the sheets back: file name in the zip → rows of cell texts. */
function read(buffer) {
  const files = {};
  for (let at = 0; buffer.readUInt32LE(at) === 0x04034b50; ) {
    const [size, name] = [buffer.readUInt32LE(at + 18), buffer.readUInt16LE(at + 26)];
    files[buffer.toString('ascii', at + 30, at + 30 + name)] = inflateRawSync(buffer.subarray(at + 30 + name, at + 30 + name + size)).toString('utf8');
    at += 30 + name + size;
  }
  const rows = (n) => [...files[`xl/worksheets/sheet${n}.xml`].matchAll(/<row>(.*?)<\/row>/g)].map((r) => [...r[1].matchAll(/<c\/>|<c[^>]*>(?:<v>(.*?)<\/v>|<is><t[^>]*>(.*?)<\/t><\/is>)<\/c>/g)].map((c) => (c[1] !== undefined ? Number(c[1]) : c[2] || '')));
  const [head, ...body] = rows(1);
  return { head, orders: body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]]))), items: rows(2).slice(1) };
}
const get = async (api, query = 'customers=true') => {
  const res = await api.get(`/api/admin/orders/export?${query}`).buffer(true).parse(binary);
  return { res, ...(res.status === 200 ? read(res.body) : {}) };
};
const moderator = (fields, sections = { orders: 'view' }) => createUser('moderator', { permissions: { sections, dangerous: [], fields: fields.map((key) => ({ key, until: null })) } });

async function seed() {
  const a = await createOrder({ full_name: '=HYPERLINK("x") & <ب>', phone: '01011122233', total_cost: 1000 });
  const b = await createOrder({ full_name: 'كريم سعيد', phone: '01222233344', total_cost: 700 });
  const test = await createOrder({ full_name: 'تجريبي', phone: '01099988877' });
  await Order.updateOne({ _id: a._id }, { $set: { deliveryStatus: 'delivered', deliveredAt: new Date('2026-12-22T15:30:00Z'), 'cod.isCod': true, paymentMethod: 'cod' } });
  await Order.updateOne({ _id: b._id }, { $set: { deliveryStatus: 'cancelled', 'cancellation.reason': 'العميل غيّر رأيه', channel: 'whatsapp', paymentMethod: 'transfer_receipt', refundDue: { amount: 70_000, reason: 'cancelled_paid', at: new Date() } } });
  await Order.updateOne({ _id: test._id }, { $set: { isTest: true } });
  return { a, b };
}

describe('Orders export (phase 7)', () => {
  it('one row per order and one per product, with amounts as numbers and phones as text', async () => {
    const { a, b } = await seed();
    const { res, orders, items } = await get(await loginAs(await createUser('admin')));
    expect(res.headers['content-type']).toContain('spreadsheetml.sheet');
    expect(res.headers['x-row-count']).toBe('2'); // the test order is left out
    const one = orders.find((o) => o['التليفون'] === '01011122233');
    expect(one).toMatchObject({ 'اسم العميل': '=HYPERLINK(&quot;x&quot;) &amp; &lt;ب&gt;', الإجمالي: 1000, 'طريقة الدفع': 'كاش عند الاستلام', 'حالة الدفع': 'اتحصّل كاش', المصدر: 'الموقع', 'تاريخ التسليم': '2026-12-22 17:30' });
    expect(orders.find((o) => o['التليفون'] === '01222233344')).toMatchObject({ المصدر: 'واتساب', 'طريقة الدفع': 'مدفوع تحويل', 'حالة التوصيل': 'ملغي', 'سبب الإلغاء أو المرتجع': 'العميل غيّر رأيه', 'مبلغ الاسترداد المستحق': 700 });
    expect(items).toHaveLength(a.items.length + b.items.length);
  });

  it('follows the filters of the page', async () => {
    await seed();
    const api = await loginAs(await createUser('admin'));
    expect((await get(api, 'customers=true&deliveryStatus=delivered')).orders).toHaveLength(1);
    expect((await get(api, 'test=only')).orders).toHaveLength(1);
    expect((await get(api, 'from=2030-01-01T00:00:00.000Z')).orders).toHaveLength(0);
    expect((await get(api, 'deliveryStatus=nope')).res.status).toBe(400);
  });

  it('who the customer is stays out unless asked for, and needs the phone grant', async () => {
    await seed();
    expect((await get(await loginAs(await moderator([])))).res.status).toBe(403);
    expect((await get(await loginAs(await moderator(['export', 'customerPhone'], { customers: 'view' })))).res.status).toBe(200); // orders are open to all staff
    expect((await get(await loginAs(await createUser('courier')))).res.status).toBe(403);
    const api = await loginAs(await moderator(['export']));
    expect((await get(api)).res.status).toBe(403);
    expect((await get(api, 'q=01011122233')).res.status).toBe(400);
    const { head, orders } = await get(api, '');
    expect(orders).toHaveLength(2);
    for (const title of ['اسم العميل', 'التليفون', 'تليفون تاني', 'العنوان', 'ملاحظة العميل']) expect(head).not.toContain(title);
    expect(JSON.stringify(orders)).not.toMatch(/01011122233|كريم/);
  });

  it('is a danger line in the log, and the admin hears when a moderator exports', async () => {
    await seed();
    await get(await loginAs(await moderator(['export', 'customerPhone'])), 'customers=true&q=01011122233');
    const line = await StaffActivity.findOne({ action: 'export.orders' }).lean();
    expect(line).toMatchObject({ severity: 'danger', after: { rows: 1, customers: true } });
    expect(JSON.stringify(line)).not.toContain('01011122233');
    expect((await SecurityAlert.findOne({ type: 'staff_export' }).lean()).message).toContain('أرقام العملاء');
    await SecurityAlert.deleteMany({});
    await get(await loginAs(await createUser('admin')));
    expect(await SecurityAlert.countDocuments({ type: 'staff_export' })).toBe(0);
  });
});
