import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetConfig } from '../src/config/env.js';
import { CustomerEmail, Order, OrderEvent } from '../src/models/index.js';
import { setMailTransport } from '../src/services/mailService.js';
import { buildCustomerEmail, CUSTOMER_EMAIL_LIMITS, queueCustomerEmail, sendDueCustomerEmails } from '../src/services/customerEmailService.js';
import { normalizeEasyOrdersOrder } from '../src/integrations/easyorders/normalize.js';
import { upsertOrderFromSource } from '../src/services/sourceOrderService.js';
import { enqueueStatusSync, processOperation } from '../src/services/syncService.js';
import { bumpCounter } from '../src/services/counterService.js';
import { createAssignedOrder, createOrder, createUser, enableEasyOrdersApi, loginAs, mockEasyOrders, orderPayload } from './helpers.js';

const TEST_INBOX = 'owner-test@example.com';
const sent = [];

function setMode(mode) {
  process.env.CUSTOMER_EMAILS_MODE = mode;
  process.env.CUSTOMER_EMAILS_TEST_TO = TEST_INBOX;
  resetConfig();
}

beforeEach(() => {
  sent.length = 0;
  setMailTransport({ sendMail: async (m) => sent.push(m) });
});
afterEach(() => {
  setMailTransport(null);
  delete process.env.CUSTOMER_EMAILS_MODE;
  delete process.env.CUSTOMER_EMAILS_TEST_TO;
  delete process.env.TEST_COUPON_CODE;
  resetConfig();
});

/** An order that EasyOrders then moves to `status` (as the poll / webhook would apply it). */
async function orderMovedTo(status, overrides = {}) {
  const payload = orderPayload({ status: 'pending', email: 'customer@example.com', ...overrides });
  await upsertOrderFromSource(normalizeEasyOrdersOrder(payload), { via: 'test' });
  const { order } = await upsertOrderFromSource(
    normalizeEasyOrdersOrder({ ...payload, status, updated_at: '2026-10-02T10:00:00.000Z' }),
    { via: 'poll_refresh' },
  );
  return order;
}

describe('customer status emails: queue', () => {
  it('queues nothing while the mode is off (the default)', async () => {
    await orderMovedTo('confirmed');
    expect(await CustomerEmail.countDocuments()).toBe(0);
  });

  it('queues one email per order and status, never on import, never for statuses without a template', async () => {
    setMode('test');
    const imported = await createOrder({ status: 'confirmed', email: 'a@example.com' });
    expect(await CustomerEmail.countDocuments({ order: imported._id })).toBe(0);

    const order = await orderMovedTo('confirmed');
    expect(await CustomerEmail.countDocuments({ order: order._id })).toBe(1);
    // Same status seen again (webhook after poll, our own push echo…): still one.
    await queueCustomerEmail(order, 'confirmed');
    expect(await CustomerEmail.countDocuments({ order: order._id })).toBe(1);

    // «جاهز للشحن» has an email since feature 1b (owner 2026-12-16); "pending_payment" still has none.
    const ready = await orderMovedTo('waiting_for_pickup');
    expect(await CustomerEmail.countDocuments({ order: ready._id })).toBe(1);
    const other = await orderMovedTo('pending_payment');
    expect(await CustomerEmail.countDocuments({ order: other._id })).toBe(0);
  });

  it('queues the status EasyOrders confirmed after our own push', async () => {
    setMode('test');
    enableEasyOrdersApi();
    mockEasyOrders(() => ({ status: 200, body: {} }));
    const order = await createOrder({ status: 'confirmed', email: 'b@example.com' });
    const op = await enqueueStatusSync({ order, targetStatus: 'canceled', trigger: 'test', idempotencyKey: `t:${order._id}` });
    await processOperation(op._id);
    const queued = await CustomerEmail.find({ order: order._id }).lean();
    expect(queued.map((q) => q.status)).toEqual(['canceled']);
  });
});

describe('customer status emails: sending', () => {
  it('test mode sends only to the test inbox, marked as a test, and records an event without the address', async () => {
    setMode('test');
    const order = await orderMovedTo('confirmed');
    const res = await sendDueCustomerEmails();
    expect(res.sent).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(TEST_INBOX);
    expect(sent[0].subject.startsWith('[تجربة] ')).toBe(true);
    expect(sent[0].html).toContain('/track/');
    const ev = await OrderEvent.findOne({ order: order._id, type: 'customer_email_sent' }).lean();
    expect(ev.metadata.mode).toBe('test');
    expect(JSON.stringify(ev)).not.toContain('customer@example.com');
    // Nothing left to send: a second run sends nothing.
    expect((await sendDueCustomerEmails()).sent).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it('live mode sends to the customer, and skips test orders and orders without an email', async () => {
    setMode('live');
    const real = await orderMovedTo('processing');
    const test = await orderMovedTo('processing', { email: 'tester@example.com' });
    await Order.updateOne({ _id: test._id }, { $set: { isTest: true } });
    const noMail = await orderMovedTo('processing', { email: 'not an email' });
    await sendDueCustomerEmails();
    expect(sent.map((m) => m.to)).toEqual(['customer@example.com']);
    expect(sent[0].subject.startsWith('[تجربة]')).toBe(false);
    const states = Object.fromEntries(
      (await CustomerEmail.find({}).lean()).map((j) => [String(j.order), `${j.state}:${j.reason || ''}`]),
    );
    expect(states[String(real._id)]).toBe('sent:');
    expect(states[String(test._id)]).toBe('skipped:test_order');
    expect(states[String(noMail._id)]).toBe('skipped:no_email');
  });

  it('escapes the customer name in the HTML and keeps line breaks out of the subject', async () => {
    const mail = buildCustomerEmail(
      { easyOrdersId: 'eo-1', easyOrdersShortId: 12, customer: { name: '<img src=x onerror=alert(1)>' } },
      'delivered',
    );
    expect(mail.html).not.toContain('<img');
    expect(mail.html).toContain('&lt;img');
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });

  it('stops at the hourly cap and leaves the rest queued', async () => {
    setMode('test');
    await orderMovedTo('confirmed');
    for (let i = 0; i < CUSTOMER_EMAIL_LIMITS.perHour; i += 1) await bumpCounter('custmail:hour', 60 * 60 * 1000);
    const res = await sendDueCustomerEmails();
    expect(res.sent).toBe(0);
    expect(res.deferred).toBe(1);
    expect(sent).toHaveLength(0);
  });

  it('never resends an email whose run died while sending', async () => {
    setMode('test');
    const order = await orderMovedTo('confirmed');
    await CustomerEmail.updateOne({ order: order._id }, { $set: { state: 'sending', lockedUntil: new Date(Date.now() - 1000) } });
    await sendDueCustomerEmails();
    expect(sent).toHaveLength(0);
    expect((await CustomerEmail.findOne({ order: order._id })).state).toBe('unknown');
  });

  it('expires emails that waited more than a day', async () => {
    setMode('test');
    const order = await orderMovedTo('confirmed');
    await CustomerEmail.collection.updateOne({ order: order._id }, { $set: { createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
    const res = await sendDueCustomerEmails();
    expect(res.expired).toBe(1);
    expect(sent).toHaveLength(0);
  });
});

describe('configuration', () => {
  it('treats an unknown mode as off instead of failing the whole API', async () => {
    process.env.CUSTOMER_EMAILS_MODE = 'on';
    resetConfig();
    const { getConfig } = await import('../src/config/env.js');
    expect(getConfig().customerEmails.mode).toBe('off');
  });

  it('does not email a status that arrived out of order and is still unverified', async () => {
    setMode('test');
    const { applySourceStatusChange } = await import('../src/services/sourceOrderService.js');
    const order = await createOrder({ status: 'confirmed', email: 'c@example.com' });
    await applySourceStatusChange(order, 'processing', { via: 'status_webhook', needsVerification: true });
    expect(await CustomerEmail.countDocuments({ order: order._id })).toBe(0);
  });
});

describe('test coupon and privacy', () => {
  it('marks an order imported with the test coupon as a test order', async () => {
    process.env.TEST_COUPON_CODE = 'TST-ABC123';
    resetConfig();
    const order = await createOrder({ coupon_code: 'tst-abc123' });
    expect(order.isTest).toBe(true);
    const plain = await createOrder({ coupon_code: 'other' });
    expect(plain.isTest).toBe(false);
  });

  it('never shows the customer email to the courier', async () => {
    const admin = await createUser('admin');
    const courier = await createUser('courier');
    const order = await createAssignedOrder(courier, admin, { email: 'hidden@example.com' });
    expect((await Order.findById(order._id)).customer.email).toBe('hidden@example.com');
    const api = await loginAs(courier);
    const list = await api.get('/api/courier/orders');
    const one = await api.get(`/api/courier/orders/${order._id}`);
    expect(one.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain('hidden@example.com');
    expect(JSON.stringify(one.body)).not.toContain('hidden@example.com');
    expect(one.body.order.customer.name).toBeTruthy();
  });
});
