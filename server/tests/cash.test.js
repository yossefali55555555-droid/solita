import { describe, expect, it } from 'vitest';
import { CashRemittance, Notification, Order, OrderEvent, StaffActivity } from '../src/models/index.js';
import { notify } from '../src/services/notificationService.js';
import { createAssignedOrder, createUser, loginAs, stepUp } from './helpers.js';

async function deliveredOrders(n = 2) {
  const admin = await createUser('admin');
  const courier = await createUser('courier');
  const orders = [];
  for (let i = 0; i < n; i += 1) orders.push(await createAssignedOrder(courier, admin, {}, 'delivered'));
  return { admin, courier, orders, adminApi: await loginAs(admin), courierApi: await loginAs(courier) };
}

describe('cash-on-delivery reconciliation', () => {
  it('does not treat delivery as cash handed over', async () => {
    const { adminApi, courierApi } = await deliveredOrders(2);
    const overview = await adminApi.get('/api/admin/cash/overview');
    expect(overview.body.expectedDelivered).toBe(210000);
    expect(overview.body.handedOver).toBe(0);
    expect(overview.body.outstanding).toBe(210000);
    const mine = await courierApi.get('/api/courier/cash');
    expect(mine.body.summary.unremittedExpected).toBe(210000);
    expect(mine.body.eligibleOrders).toHaveLength(2);
  });

  it('runs the courier declaration → receipt → verification flow', async () => {
    const { adminApi, courierApi, orders } = await deliveredOrders(2);
    const declare = await courierApi.post('/api/courier/cash/remittances', {
      orderIds: orders.map((o) => String(o._id)),
      declaredAmount: '2100.00',
    });
    expect(declare.status).toBe(201);
    expect(declare.body.remittance).toMatchObject({ status: 'declared', expectedAmount: 210000, declaredAmount: 210000 });
    const id = declare.body.remittance._id;

    const receive = await adminApi.post(`/api/admin/cash/remittances/${id}/receive`, { handedOverAmount: 2050 });
    expect(receive.body.remittance).toMatchObject({ status: 'received', handedOverAmount: 205000, difference: -5000 });

    const verify = await adminApi.post(`/api/admin/cash/remittances/${id}/verify`, { verifiedAmount: 2050 });
    expect(verify.body.remittance).toMatchObject({ status: 'discrepancy', verifiedAmount: 205000, difference: -5000 });

    const fix = await adminApi.post(`/api/admin/cash/remittances/${id}/verify`, { verifiedAmount: 2100, notes: 'تم استلام الباقي' });
    expect(fix.body.remittance.status).toBe('reconciled');
    expect(fix.body.remittance.difference).toBe(0);

    const events = await OrderEvent.find({ remittance: id }).lean();
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['remittance_created', 'remittance_received', 'remittance_verified']),
    );
    const overview = await adminApi.get('/api/admin/cash/overview');
    expect(overview.body.outstanding).toBe(0);
    expect(overview.body.verified).toBe(210000);
  });

  it('prevents the same order from being remitted twice', async () => {
    const { adminApi, courierApi, orders, courier } = await deliveredOrders(1);
    const ids = [String(orders[0]._id)];
    expect((await courierApi.post('/api/courier/cash/remittances', { orderIds: ids, declaredAmount: 1050 })).status).toBe(201);
    expect((await courierApi.post('/api/courier/cash/remittances', { orderIds: ids, declaredAmount: 1050 })).status).toBe(422);
    const adminDup = await adminApi.post('/api/admin/cash/remittances', {
      courierId: String(courier._id),
      orderIds: ids,
      handedOverAmount: 1050,
    });
    expect(adminDup.status).toBe(422);
    expect(await CashRemittance.countDocuments({})).toBe(1);
  });

  it('only accepts delivered COD orders of that courier', async () => {
    const { admin, adminApi, courier } = await deliveredOrders(0);
    const undelivered = await createAssignedOrder(courier, admin, {}, 'out_for_delivery');
    const res = await adminApi.post('/api/admin/cash/remittances', {
      courierId: String(courier._id),
      orderIds: [String(undelivered._id)],
      handedOverAmount: 1050,
    });
    expect(res.status).toBe(422);
  });

  it('releases orders when a remittance is cancelled', async () => {
    const { adminApi, courier, orders } = await deliveredOrders(1);
    const created = await adminApi.post('/api/admin/cash/remittances', {
      courierId: String(courier._id),
      orderIds: [String(orders[0]._id)],
      handedOverAmount: 1050,
    });
    expect(created.body.remittance.status).toBe('received');
    expect((await adminApi.post(`/api/admin/cash/remittances/${created.body.remittance._id}/cancel`, {})).status).toBe(400);
    const cancel = await adminApi.post(`/api/admin/cash/remittances/${created.body.remittance._id}/cancel`, { reason: 'خطأ في الإدخال' });
    expect(cancel.body.remittance.status).toBe('cancelled');
    expect((await Order.findById(orders[0]._id)).cod.remittance).toBeNull();
  });

  it('restricts couriers to their own financial records', async () => {
    const { courierApi, orders } = await deliveredOrders(1);
    const other = await createUser('courier');
    const otherApi = await loginAs(other);
    const declared = await courierApi.post('/api/courier/cash/remittances', {
      orderIds: [String(orders[0]._id)],
      declaredAmount: 1050,
    });
    const id = declared.body.remittance._id;
    expect((await otherApi.get(`/api/courier/cash/remittances/${id}`)).status).toBe(404);
    expect((await courierApi.post(`/api/admin/cash/remittances/${id}/verify`, { verifiedAmount: 1050 })).status).toBe(403);
    // Another courier cannot declare cash for orders that are not theirs.
    const steal = await otherApi.post('/api/courier/cash/remittances', { orderIds: [String(orders[0]._id)], declaredAmount: 1 });
    expect(steal.status).toBe(422);
  });

  it('validates money input (max two decimals, no negatives)', async () => {
    const { courierApi, orders } = await deliveredOrders(1);
    const ids = [String(orders[0]._id)];
    expect((await courierApi.post('/api/courier/cash/remittances', { orderIds: ids, declaredAmount: '10.555' })).status).toBe(400);
    expect((await courierApi.post('/api/courier/cash/remittances', { orderIds: ids, declaredAmount: -5 })).status).toBe(400);
  });

  it('shows a declared settlement as a count on the cash tab until it is received or cancelled, and tells the courier', async () => {
    const { adminApi, courierApi, orders } = await deliveredOrders(2);
    const cashMod = await loginAs(await createUser('moderator', { permissions: { sections: { cash: 'view' }, dangerous: [], fields: [] } }));
    const otherMod = await loginAs(await createUser('moderator', { permissions: { sections: { warehouse: 'view' }, dangerous: [], fields: [] } }));
    const count = async (api) => (await api.get('/api/admin/nav-counts')).body.counts.cashDeclared;

    expect(await count(adminApi)).toBe(0);
    const first = await courierApi.post('/api/courier/cash/remittances', { orderIds: [String(orders[0]._id)], declaredAmount: '1050.00' });
    const second = await courierApi.post('/api/courier/cash/remittances', { orderIds: [String(orders[1]._id)], declaredAmount: '1050.00' });
    expect(await count(adminApi)).toBe(2);
    expect(await count(cashMod)).toBe(2);
    // A moderator without the cash section never sees the figure.
    expect((await otherMod.get('/api/admin/nav-counts')).body.counts).not.toHaveProperty('cashDeclared');

    await adminApi.post(`/api/admin/cash/remittances/${first.body.remittance._id}/receive`, { handedOverAmount: 1050 });
    expect(await count(adminApi)).toBe(1);
    await adminApi.post(`/api/admin/cash/remittances/${second.body.remittance._id}/cancel`, { reason: 'خطأ في الإعلان' });
    expect(await count(adminApi)).toBe(0);

    const mine = await courierApi.get('/api/auth/notifications');
    expect(mine.body.items.map((n) => n.type).sort()).toEqual(['remittance_cancelled', 'remittance_received']);

    await adminApi.post(`/api/admin/cash/remittances/${first.body.remittance._id}/verify`, { verifiedAmount: 1000 });
    const after = await courierApi.get('/api/auth/notifications');
    expect(after.body.items.find((n) => n.type === 'remittance_verified').message).toContain('فرق');
  });

  describe('closing a settlement stays with the administrator', () => {
    const cashModerator = () => createUser('moderator', { permissions: { sections: { cash: 'edit' }, dangerous: [], fields: [] } });

    async function declared(n = 1) {
      const ctx = await deliveredOrders(n);
      const res = await ctx.courierApi.post('/api/courier/cash/remittances', { orderIds: ctx.orders.map((o) => String(o._id)), declaredAmount: '1050.00' });
      return { ...ctx, id: res.body.remittance._id };
    }

    it('a moderator may receive but not verify or reopen; the administrator may', async () => {
      const { adminApi, id } = await declared();
      const mod = await loginAs(await cashModerator());
      expect((await mod.post(`/api/admin/cash/remittances/${id}/receive`, { handedOverAmount: 1050 })).status).toBe(200);
      expect((await mod.post(`/api/admin/cash/remittances/${id}/verify`, { verifiedAmount: 1050 })).status).toBe(403);
      expect((await mod.post(`/api/admin/cash/remittances/${id}/reopen`, { reason: 'اختبار' })).status).toBe(403);
      expect((await CashRemittance.findById(id)).status).toBe('received');
      expect((await adminApi.post(`/api/admin/cash/remittances/${id}/verify`, { verifiedAmount: 1050 })).body.remittance.status).toBe('reconciled');
    });

    it('reopening sends a reviewed settlement back to received, keeps the history and tells the courier', async () => {
      const { adminApi, courierApi, id } = await declared();
      await adminApi.post(`/api/admin/cash/remittances/${id}/receive`, { handedOverAmount: 1050 });
      await adminApi.post(`/api/admin/cash/remittances/${id}/verify`, { verifiedAmount: 1050 });
      expect((await adminApi.post(`/api/admin/cash/remittances/${id}/reopen`, {})).status).toBe(400); // a reason is required

      const res = await adminApi.post(`/api/admin/cash/remittances/${id}/reopen`, { reason: 'العدّ كان غلط' });
      expect(res.status).toBe(200);
      expect(res.body.remittance).toMatchObject({ status: 'received', verifiedAmount: null, difference: 0 });
      // Only a reviewed settlement can be reopened.
      expect((await adminApi.post(`/api/admin/cash/remittances/${id}/reopen`, { reason: 'مرة ثانية' })).status).toBe(422);
      // It can be reviewed again.
      const again = await adminApi.post(`/api/admin/cash/remittances/${id}/verify`, { verifiedAmount: 1000 });
      expect(again.body.remittance).toMatchObject({ status: 'discrepancy', difference: -5000 });

      const events = await OrderEvent.find({ remittance: id }).sort({ createdAt: 1 }).lean();
      expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['remittance_verified', 'remittance_reopened']));
      const line = await StaffActivity.findOne({ action: 'cash.remittance_reopened' }).lean();
      expect(line.severity).toBe('danger');
      expect(line.sentence).toContain('العدّ كان غلط');
      const mine = await courierApi.get('/api/auth/notifications');
      expect(mine.body.items.map((n) => n.type)).toContain('remittance_reopened');
    });

    it('a cash reset hides old finished settlements but keeps the ones still waiting', async () => {
      const { adminApi, id: waiting, courierApi, admin } = await declared();
      const other = await createAssignedOrder(await createUser('courier'), admin, {}, 'delivered');
      const done = (await adminApi.post('/api/admin/cash/remittances', { courierId: String(other.assignedTo), orderIds: [String(other._id)], handedOverAmount: 1050 })).body.remittance._id;
      await adminApi.post(`/api/admin/cash/remittances/${done}/verify`, { verifiedAmount: 1050 });
      await stepUp(adminApi, 'resetCash');
      expect((await adminApi.post('/api/admin/cash/reset', { confirm: 'تصفير' })).status).toBe(200);

      const list = await adminApi.get('/api/admin/cash/remittances');
      expect(list.body.items.map((r) => r._id)).toEqual([waiting]); // the reviewed one is hidden
      expect((await adminApi.get('/api/admin/nav-counts')).body.counts.cashDeclared).toBe(1);
      expect((await adminApi.get('/api/admin/cash/overview')).body.awaitingVerification).toBeGreaterThan(0);
      expect(courierApi).toBeTruthy();
      const old = await adminApi.get('/api/admin/cash/remittances?beforeReset=true');
      expect(old.body.items).toHaveLength(2);
    });
  });

  it('stores the «needs reprint» notification (it used to be dropped by the schema)', async () => {
    const courier = await createUser('courier');
    await notify(courier._id, 'labels_need_reprint', 'تغيّر الطلب ويحتاج بوليصة جديدة');
    expect(await Notification.countDocuments({ user: courier._id, type: 'labels_need_reprint' })).toBe(1);
  });
});
