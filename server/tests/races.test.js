import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountSecurity, Complaint, CouponAssignment, Order, SecurityAlert } from '../src/models/index.js';
import { raiseAlert, sendDailyDigest } from '../src/services/alertService.js';
import { runComplaintUpkeep } from '../src/services/complaintUpkeepService.js';
import { addToPool, assignManually, ensureCouponForOrder } from '../src/services/couponService.js';
import { setMailTransport } from '../src/services/mailService.js';
import { resolveRefund } from '../src/services/orderMoneyService.js';
import { adminUser, createOrder, loginAs } from './helpers.js';

// Two things in the same moment. Each test puts the second one between the read and the write of the first.

const HOUR = 3_600_000;

/** Run `change` right before the next Model[method] goes to the database. */
function justBefore(Model, method, change) {
  const real = Model[method];
  vi.spyOn(Model, method).mockImplementationOnce((...args) => {
    const query = change().then(() => real.apply(Model, args));
    return Object.assign(query, { lean: () => query.then((doc) => doc?.toObject?.() ?? doc) });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  setMailTransport(null);
});

describe('a late complaint', () => {
  async function late() {
    const api = await loginAs(await adminUser());
    const { body } = await api.post('/api/admin/complaints', { kind: 'complaint', type: 'delivery', source: 'call', text: 'الطلب اتأخر', phone: '01112223333' });
    const id = body.complaint.id;
    await Complaint.updateOne({ _id: id }, { $set: { replyDue: new Date(Date.now() - HOUR) } });
    const reply = async () => expect((await api.post(`/api/admin/complaints/${id}/messages`, { kind: 'reply', text: 'بنراجع طلبك' })).status).toBeLessThan(300);
    return { id, reply };
  }
  const alerts = () => SecurityAlert.countDocuments({ type: 'complaint_late' });

  it('answered a moment before the alert: no alert now, and the next deadline still has its own', async () => {
    const { id, reply } = await late();
    justBefore(Complaint, 'updateOne', reply);
    await runComplaintUpkeep();
    expect(await alerts()).toBe(0);
    await Complaint.updateOne({ _id: id }, { $set: { solveDue: new Date(Date.now() - HOUR) } });
    await runComplaintUpkeep();
    expect(await alerts()).toBe(1);
  });

  it('alerted while the answer was being written: the answer opens the way for the next alert', async () => {
    const { id, reply } = await late();
    const real = Complaint.prototype.save;
    vi.spyOn(Complaint.prototype, 'save').mockImplementationOnce(async function save(...args) {
      await runComplaintUpkeep();
      return real.apply(this, args);
    });
    await reply();
    expect(await alerts()).toBe(1);
    expect((await Complaint.findById(id).lean()).lateAlertedAt).toBeNull();
  });
});

describe('«تم الرد»', () => {
  it('does not close an amount that changed meanwhile; the page is asked to reload', async () => {
    const admin = await adminUser();
    const order = await createOrder({ payment_method: 'visa', status: 'paid' });
    const due = (amount) => Order.updateOne({ _id: order._id }, { $set: { prepaidAmount: 105000, refundDue: { amount, reason: 'edited_paid', at: new Date() } } });
    await due(10000);
    justBefore(Order, 'updateOne', () => Order.collection.updateOne({ _id: order._id }, { $set: { 'refundDue.amount': 25000 } }));
    await expect(resolveRefund(admin, order._id, {})).rejects.toMatchObject({ status: 409, code: 'REFUND_CHANGED' });
    expect((await Order.findById(order._id).lean()).prepaidAmount).toBe(105000);
    await resolveRefund(admin, order._id, {});
    expect((await Order.findById(order._id).lean()).prepaidAmount).toBe(80000);
    await expect(resolveRefund(admin, order._id, {})).rejects.toMatchObject({ code: 'ALREADY_RESOLVED' });
  });
});

describe('a coupon given by hand', () => {
  it('never takes a code that a delivery just gave to another customer', async () => {
    await addToPool(['st30-one']);
    const row = await CouponAssignment.findOne().lean();
    const order = await createOrder({ phone: '01100000001' });
    const real = CouponAssignment.exists;
    vi.spyOn(CouponAssignment, 'exists').mockImplementationOnce(async (...args) => {
      await ensureCouponForOrder(order);
      return real.apply(CouponAssignment, args);
    });
    await expect(assignManually(row._id, { phone: '01012345678', name: 'سارة' })).rejects.toMatchObject({ status: 422 });
    const saved = await CouponAssignment.findById(row._id).lean();
    expect(saved.phoneNormalized).toBe('01100000001');
    expect(saved.history).toHaveLength(1);
  });
});

describe('the end-of-day email', () => {
  it('goes out once when the job runs twice at the same moment', async () => {
    const sent = [];
    setMailTransport({ sendMail: async (m) => sent.push(m) });
    const admin = await adminUser();
    await AccountSecurity.create({ user: admin._id, email: 'owner@example.com', emailVerifiedAt: new Date() });
    await raiseAlert({ type: 'staff_coupons', message: 'x عدّل الكوبونات', actor: admin });
    justBefore(SecurityAlert, 'updateMany', () => sendDailyDigest(new Date(Date.now() + 5)));
    expect(await sendDailyDigest(new Date(Date.now() + 1))).toMatchObject({ sent: false, reason: 'NOTHING_NEW' });
    expect(sent).toHaveLength(1);
  });
});
