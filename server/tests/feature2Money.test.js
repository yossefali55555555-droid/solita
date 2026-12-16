import { describe, expect, it } from 'vitest';
import { AppSetting, BlacklistEntry, CashRemittance, CourierPayout, CourierVisit, CourierWeek, Order } from '../src/models/index.js';
import { closeDueWeeks, courierPosition, getCourierFees, recordVisit } from '../src/services/courierLedgerService.js';
import { flagPaidCancellations } from '../src/services/orderMoneyService.js';
import { upsertOrderFromSource } from '../src/services/sourceOrderService.js';
import { normalizeEasyOrdersOrder } from '../src/integrations/easyorders/normalize.js';
import { courierWeekOf, cairoDay } from '../src/utils/cairoTime.js';
import { adminUser, createAssignedOrder, createOrder, createUser, loginAs, orderPayload } from './helpers.js';

// Phase 1a feature 2 (part 1): visit fees, the courier balance and its weeks, payouts,
// the no-show fee, refunds owed and the blacklist. Default order: 2 × 500 + 50 shipping = 1,050 EGP (COD).

const DAY = 24 * 60 * 60 * 1000;

async function setup(status = 'out_for_delivery', overrides = {}) {
  const admin = await adminUser();
  const courier = await createUser('courier');
  const order = await createAssignedOrder(courier, admin, overrides, status);
  return { admin, courier, order, courierApi: await loginAs(courier), adminApi: await loginAs(admin) };
}

/** Make the ledger start in the past (it normally starts the first time it is read). */
async function ledgerFrom(date) {
  await getCourierFees();
  await AppSetting.updateOne({ key: 'courier_fees' }, { $set: { ledgerStartAt: date } });
}

describe('Cairo week helper', () => {
  it('a week runs Friday 00:00 → Thursday 23:59:59.999 Cairo time', () => {
    // Thursday 17 Dec 2026 23:30 Cairo (UTC+2 in winter) = 21:30 UTC.
    const w = courierWeekOf(new Date('2026-12-17T21:30:00Z'));
    expect(w.label).toBe('2026-12-11');
    expect(w.start.toISOString()).toBe('2026-12-10T22:00:00.000Z');
    expect(w.end.toISOString()).toBe('2026-12-17T21:59:59.999Z');
    // One minute after Thursday 23:59 is the next week.
    expect(courierWeekOf(new Date('2026-12-17T22:00:30Z')).label).toBe('2026-12-18');
    expect(cairoDay(new Date('2026-12-17T22:30:00Z'))).toBe('2026-12-18');
  });

  it('follows Egyptian summer time (UTC+3)', () => {
    const w = courierWeekOf(new Date('2026-07-15T12:00:00Z'));
    expect(w.label).toBe('2026-07-10');
    expect(w.start.toISOString()).toBe('2026-07-09T21:00:00.000Z');
  });
});

describe('visit fees', () => {
  it('a failure reported at the door is one paid visit; a second report the same day is not paid again', async () => {
    const { order, courier, courierApi } = await setup();
    const res = await courierApi.patch(`/api/courier/orders/${order._id}/status`, { status: 'failed', reason: 'no_answer' });
    expect(res.status).toBe(200);
    expect(res.body.visitFee).toBe(6500);
    await Order.updateOne({ _id: order._id }, { $set: { deliveryStatus: 'out_for_delivery' } });
    const again = await courierApi.patch(`/api/courier/orders/${order._id}/status`, { status: 'failed', reason: 'no_answer' });
    expect(again.body.visitFee).toBe(0);
    expect(await CourierVisit.countDocuments({ courier: courier._id })).toBe(1);
  });

  it('a failure before leaving (no visit at the door) earns nothing', async () => {
    const { order, courier, courierApi } = await setup('assigned');
    const res = await courierApi.patch(`/api/courier/orders/${order._id}/status`, { status: 'failed', reason: 'no_answer' });
    expect(res.status).toBe(200);
    expect(res.body.visitFee).toBe(0);
    expect(await CourierVisit.countDocuments({ courier: courier._id })).toBe(0);
  });

  it('a delivery report is a paid visit, with the fee from the settings at that moment', async () => {
    const { order, courier, courierApi, adminApi } = await setup();
    expect((await adminApi.patch('/api/admin/cash/courier-fees', { visitFee: '70' })).status).toBe(200);
    const res = await courierApi.post(`/api/courier/orders/${order._id}/delivery-report`, { collectedAmount: '1050' });
    expect(res.status).toBe(201);
    expect(res.body.visitFee).toBe(7000);
    expect((await CourierVisit.findOne({ courier: courier._id })).fee).toBe(7000);
  });

  it('only the administrator changes the fees; nonsense amounts are refused', async () => {
    const { adminApi } = await setup();
    expect((await adminApi.patch('/api/admin/cash/courier-fees', {})).status).toBe(400);
    expect((await adminApi.patch('/api/admin/cash/courier-fees', { visitFee: '5000' })).status).toBe(422);
    const moderator = await createUser('moderator', { permissions: { sections: { cash: 'edit' }, dangerous: [], fields: [] } });
    const modApi = await loginAs(moderator);
    expect((await modApi.patch('/api/admin/cash/courier-fees', { visitFee: '80' })).status).toBe(403);
  });
});

describe('courier balance', () => {
  it('cash order: −collected +fee, then the hand-over brings it to +fee, and the payout to zero', async () => {
    const { order, courier, courierApi, adminApi } = await setup();
    await courierApi.post(`/api/courier/orders/${order._id}/delivery-report`, { collectedAmount: '1050' });
    let p = await courierPosition(courier._id);
    expect(p.balance).toBe(6500 - 105000); // he holds 1,050 and is owed 65

    // The owner receives the 1,050 (existing settlement flow).
    await Order.updateOne({ _id: order._id }, { $set: { deliveryStatus: 'delivered', deliveredAt: new Date() } });
    const rem = await adminApi.post('/api/admin/cash/remittances', { courierId: String(courier._id), orderIds: [String(order._id)], handedOverAmount: '1050' });
    expect(rem.status).toBe(201);
    p = await courierPosition(courier._id);
    expect(p.balance).toBe(6500);

    // «دفعت له»: stale balance refused, too much refused, the exact amount accepted once.
    expect((await adminApi.post(`/api/admin/couriers/${courier._id}/payouts`, { amount: '65', expectBalance: 1 })).status).toBe(409);
    expect((await adminApi.post(`/api/admin/couriers/${courier._id}/payouts`, { amount: '66' })).status).toBe(422);
    const paid = await adminApi.post(`/api/admin/couriers/${courier._id}/payouts`, { amount: '65', expectBalance: 6500 });
    expect(paid.status).toBe(201);
    expect(paid.body.position.balance).toBe(0);
    expect(await CourierPayout.countDocuments({ courier: courier._id })).toBe(1);

    // The courier sees the same figures on «رصيدي».
    const mine = await courierApi.get('/api/courier/cash');
    expect(mine.body.position.balance).toBe(0);
    expect(mine.body.position.payouts).toHaveLength(1);
  });

  it('prepaid order: nothing collected, the 65 is owed to the courier', async () => {
    const { order, courier, courierApi } = await setup('out_for_delivery', { payment_method: 'visa', status: 'paid' });
    const res = await courierApi.post(`/api/courier/orders/${order._id}/delivery-report`, {});
    expect(res.status).toBe(201);
    expect((await courierPosition(courier._id)).balance).toBe(6500);
  });

  it('shows where the balance comes from: cash in his hand vs. fees we hold (online-paid part apart)', async () => {
    const { order, courier, courierApi } = await setup();
    const prepaid = await createAssignedOrder(courier, await adminUser(), { payment_method: 'visa', status: 'paid' }, 'out_for_delivery');
    await courierApi.post(`/api/courier/orders/${order._id}/delivery-report`, { collectedAmount: '1050' });
    await courierApi.post(`/api/courier/orders/${prepaid._id}/delivery-report`, {});
    const { parts, balance } = (await courierApi.get('/api/courier/cash')).body.position;
    expect(parts.inHand).toBe(105000);
    expect(parts.owed).toBe(13000);
    expect(parts.feesOnline).toBe(6500);
    expect(balance).toBe(parts.owed - parts.inHand);
  });

  it('test orders never count, and a voided visit stops counting', async () => {
    const { order, courier, courierApi, adminApi } = await setup();
    await courierApi.patch(`/api/courier/orders/${order._id}/status`, { status: 'failed', reason: 'no_answer' });
    expect((await courierPosition(courier._id)).balance).toBe(6500);
    const visit = await CourierVisit.findOne({ courier: courier._id });
    expect((await adminApi.post(`/api/admin/courier-visits/${visit._id}/void`, { reason: 'خ' })).status).toBe(400);
    expect((await adminApi.post(`/api/admin/courier-visits/${visit._id}/void`, { reason: 'زيارة مكررة بالخطأ' })).status).toBe(200);
    expect((await adminApi.post(`/api/admin/courier-visits/${visit._id}/void`, { reason: 'زيارة مكررة بالخطأ' })).status).toBe(409);
    expect((await courierPosition(courier._id)).balance).toBe(0);

    const other = await createAssignedOrder(courier, await adminUser(), {}, 'out_for_delivery');
    await Order.updateOne({ _id: other._id }, { $set: { isTest: true } });
    await courierApi.patch(`/api/courier/orders/${other._id}/status`, { status: 'failed', reason: 'no_answer' });
    expect((await courierPosition(courier._id)).balance).toBe(0);
  });

  it('a courier only ever sees his own balance; a moderator with cash view cannot pay', async () => {
    const { courier } = await setup();
    const other = await createUser('courier');
    const otherOrder = await createAssignedOrder(other, await adminUser(), {}, 'out_for_delivery');
    await recordVisit({ courier: other, order: otherOrder, kind: 'failed' });
    const api = await loginAs(courier);
    expect((await api.get('/api/courier/cash')).body.position.balance).toBe(0);
    expect((await api.get(`/api/admin/couriers/${other._id}/ledger`)).status).toBe(403);
    const moderator = await createUser('moderator', { permissions: { sections: { cash: 'edit' }, dangerous: [], fields: [] } });
    const modApi = await loginAs(moderator);
    expect((await modApi.get(`/api/admin/couriers/${other._id}/ledger`)).status).toBe(200);
    expect((await modApi.post(`/api/admin/couriers/${other._id}/payouts`, { amount: '65' })).status).toBe(403);
  });
});

describe('weekly close (Thursday 23:59 Cairo)', () => {
  it('closes a positive week as owed; a later negative eats into it; the new week starts from zero', async () => {
    const { order, courier } = await setup();
    const now = new Date();
    const thisWeek = courierWeekOf(now);
    const lastWeekDay = new Date(thisWeek.start.getTime() - 2 * DAY);
    await ledgerFrom(new Date(thisWeek.start.getTime() - 14 * DAY));

    // Last week: 3 prepaid visits on three days → +195.
    for (let i = 0; i < 3; i += 1) {
      await CourierVisit.create({ courier: courier._id, order: order._id, kind: 'delivered', day: `2000-01-0${i + 1}`, fee: 6500, at: new Date(lastWeekDay.getTime() - i * 60_000) });
    }
    expect((await closeDueWeeks(now)).closed).toBe(1);
    expect((await closeDueWeeks(now)).closed).toBe(0); // safe to run again
    const week = await CourierWeek.findOne({ courier: courier._id });
    expect(week.closingBalance).toBe(19500);
    expect(week.payable).toBe(19500);

    let p = await courierPosition(courier._id);
    expect(p.unpaid).toBe(19500);
    expect(p.week.shown).toBe(0);
    expect(p.weeks[0].status).toBe('unpaid');

    // This week he collects 1,050 cash (−1,050 + 65): the 195 owed is eaten, he owes 790.
    const api = await loginAs(courier);
    await api.post(`/api/courier/orders/${order._id}/delivery-report`, { collectedAmount: '1050' });
    p = await courierPosition(courier._id);
    expect(p.balance).toBe(19500 + 6500 - 105000);
    expect(p.unpaid).toBe(0);
    expect(p.week.shown).toBe(p.balance);
    expect(p.weeks[0].status).toBe('offset');
  });

  it('a payout marks the owed weeks paid', async () => {
    const { order, courier, adminApi } = await setup();
    const thisWeek = courierWeekOf(new Date());
    await ledgerFrom(new Date(thisWeek.start.getTime() - 14 * DAY));
    await CourierVisit.create({ courier: courier._id, order: order._id, kind: 'failed', day: '2000-01-01', fee: 6500, at: new Date(thisWeek.start.getTime() - DAY) });
    await closeDueWeeks(new Date());
    const res = await adminApi.post(`/api/admin/couriers/${courier._id}/payouts`, { amount: '65' });
    expect(res.status).toBe(201);
    expect(res.body.position.unpaid).toBe(0);
    expect(res.body.position.weeks[0].status).toBe('paid');
  });
});

describe('no-show fee (owner approval)', () => {
  it('adds the shipping once, survives the next EasyOrders read, and flags a printed label for reprint', async () => {
    const { order, courierApi, adminApi } = await setup();
    const detail = await courierApi.get(`/api/courier/orders/${order._id}`);
    expect(detail.body.noShowFee).toBe(5000);
    await courierApi.patch(`/api/courier/orders/${order._id}/status`, { status: 'failed', reason: 'no_show_after_confirmation' });
    await Order.updateOne({ _id: order._id }, { $set: { 'labels.printedAt': new Date(), 'labels.total': 2, 'labels.amount': 105000, parcels: [{ n: 1 }, { n: 2 }] } });

    const res = await adminApi.post(`/api/admin/orders/${order._id}/no-show-fee`);
    expect(res.status).toBe(200);
    expect(res.body.fee).toBe(5000);
    expect(res.body.order.cod.expectedAmount).toBe(110000);
    expect((await adminApi.post(`/api/admin/orders/${order._id}/no-show-fee`)).status).toBe(409);

    // A poll copies the EasyOrders total again: the fee stays.
    await upsertOrderFromSource(normalizeEasyOrdersOrder(orderPayload({ id: order.easyOrdersId, updated_at: '2026-10-02T10:00:00.000Z' })), { via: 'test' });
    const after = await Order.findById(order._id);
    expect(after.cod.expectedAmount).toBe(110000);
    expect(after.labels.needsReprint).toBe(true);
  });

  it('free shipping → the free-shipping fee; refused for another reason; moderators cannot apply it', async () => {
    const { order, courierApi, adminApi } = await setup('out_for_delivery', { shipping_cost: 0, total_cost: 1000 });
    await courierApi.patch(`/api/courier/orders/${order._id}/status`, { status: 'failed', reason: 'no_answer' });
    expect((await adminApi.post(`/api/admin/orders/${order._id}/no-show-fee`)).status).toBe(422);
    await Order.updateOne({ _id: order._id }, { $set: { deliveryStatus: 'out_for_delivery' } });
    await Order.updateOne({ _id: order._id }, { $set: { deliveryAttempts: [] } });
    await courierApi.patch(`/api/courier/orders/${order._id}/status`, { status: 'failed', reason: 'no_show_after_confirmation' });
    const moderator = await createUser('moderator', { permissions: { sections: { warehouse: 'edit' }, dangerous: [], fields: [] } });
    expect((await (await loginAs(moderator)).post(`/api/admin/orders/${order._id}/no-show-fee`)).status).toBe(403);
    const res = await adminApi.post(`/api/admin/orders/${order._id}/no-show-fee`);
    expect(res.body.fee).toBe(6500);
    expect(res.body.order.cod.expectedAmount).toBe(106500);
  });

  it('a prepaid order collects only the fee', async () => {
    const { order, courierApi, adminApi } = await setup('out_for_delivery', { payment_method: 'visa', status: 'paid' });
    await courierApi.patch(`/api/courier/orders/${order._id}/status`, { status: 'failed', reason: 'no_show_after_confirmation' });
    const res = await adminApi.post(`/api/admin/orders/${order._id}/no-show-fee`);
    expect(res.body.order.cod.expectedAmount).toBe(5000);
  });
});

describe('refunds owed', () => {
  it('a paid order that is cancelled is flagged once and closed by «تم الرد»', async () => {
    const order = await createOrder({ payment_method: 'visa', status: 'paid' });
    await Order.updateOne({ _id: order._id }, { $set: { deliveryStatus: 'cancelled' } });
    const cod = await createOrder();
    await Order.updateOne({ _id: cod._id }, { $set: { deliveryStatus: 'cancelled' } });
    expect((await flagPaidCancellations()).flagged).toBe(1);
    expect((await flagPaidCancellations()).flagged).toBe(0);
    const flagged = await Order.findById(order._id);
    expect(flagged.refundDue.amount).toBe(105000);
    expect(flagged.refundDue.reason).toBe('cancelled_paid');
    expect((await Order.findById(cod._id)).refundDue?.at).toBeFalsy();

    const adminApi = await loginAs(await adminUser());
    expect((await adminApi.post(`/api/admin/orders/${cod._id}/refund-done`, {})).status).toBe(422);
    const res = await adminApi.post(`/api/admin/orders/${order._id}/refund-done`, { note: 'إنستا باي' });
    expect(res.status).toBe(200);
    expect(res.body.order.refundDue.resolvedAt).toBeTruthy();
    expect((await adminApi.post(`/api/admin/orders/${order._id}/refund-done`, {})).status).toBe(409);
  });

  it('a paid order cancelled before feature 2 went live is not flagged (no burst of old emails)', async () => {
    const order = await createOrder({ payment_method: 'visa', status: 'paid' });
    await Order.updateOne({ _id: order._id }, { $set: { deliveryStatus: 'cancelled', 'cancellation.at': new Date(Date.now() - 30 * DAY) } });
    await ledgerFrom(new Date(Date.now() - DAY));
    expect((await flagPaidCancellations()).flagged).toBe(0);
  });

  it('a cancelled test order is never flagged', async () => {
    const order = await createOrder({ payment_method: 'visa', status: 'paid' });
    await Order.updateOne({ _id: order._id }, { $set: { deliveryStatus: 'cancelled', isTest: true } });
    expect((await flagPaidCancellations()).flagged).toBe(0);
  });
});

describe('blacklist', () => {
  it('«رفض الاستلام دون سبب» adds the phone; the next order shows the red warning; removal keeps history', async () => {
    const { order, courierApi, adminApi } = await setup();
    const res = await courierApi.patch(`/api/courier/orders/${order._id}/status`, { status: 'failed', reason: 'refused_no_reason' });
    expect(res.body.blacklisted).toBe(true);
    const next = await createOrder(); // same default phone
    const detail = await adminApi.get(`/api/admin/orders/${next._id}`);
    expect(detail.body.order.customerHistory.blacklisted).toBe(true);
    expect(detail.body.blacklist.reason).toBe('رفض الاستلام دون سبب');
    const list = await adminApi.get('/api/admin/orders');
    expect(list.body.items.find((o) => String(o._id) === String(next._id)).customerHistory.blacklisted).toBe(true);

    // The list never carries a phone number.
    const bl = await adminApi.get('/api/admin/blacklist');
    expect(bl.body.items).toHaveLength(1);
    expect(JSON.stringify(bl.body)).not.toMatch(/0111|111222|phone/i);

    const entry = await BlacklistEntry.findOne({ active: true });
    expect((await adminApi.post(`/api/admin/blacklist/${entry._id}/remove`, { reason: 'تم حل المشكلة مع العميل' })).status).toBe(200);
    expect((await adminApi.get(`/api/admin/orders/${next._id}`)).body.order.customerHistory.blacklisted).toBe(false);
    expect(await BlacklistEntry.countDocuments({})).toBe(1);
  });

  it('a test order never blacklists a phone', async () => {
    const { order, courierApi } = await setup();
    await Order.updateOne({ _id: order._id }, { $set: { isTest: true } });
    const res = await courierApi.patch(`/api/courier/orders/${order._id}/status`, { status: 'failed', reason: 'refused_no_reason' });
    expect(res.body.blacklisted).toBe(false);
    expect(await BlacklistEntry.countDocuments({})).toBe(0);
  });
});

describe('cash eligibility follows the amount, not only the payment method', () => {
  it('a prepaid order with a no-show fee can join a settlement', async () => {
    const { order, courier, courierApi, adminApi } = await setup('out_for_delivery', { payment_method: 'visa', status: 'paid' });
    await courierApi.patch(`/api/courier/orders/${order._id}/status`, { status: 'failed', reason: 'no_show_after_confirmation' });
    await adminApi.post(`/api/admin/orders/${order._id}/no-show-fee`);
    await Order.updateOne({ _id: order._id }, { $set: { deliveryStatus: 'delivered', deliveredAt: new Date() } });
    const res = await adminApi.post('/api/admin/cash/remittances', { courierId: String(courier._id), orderIds: [String(order._id)], handedOverAmount: '50' });
    expect(res.status).toBe(201);
    expect((await CashRemittance.findById(res.body.remittance._id)).expectedAmount).toBe(5000);
  });
});
