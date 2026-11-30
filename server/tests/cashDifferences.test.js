import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { CashRemittance, Order, StaffActivity } from '../src/models/index.js';
import { createAssignedOrder, createUser, loginAs } from './helpers.js';

async function deliveredOrders(n = 1) {
  const admin = await createUser('admin');
  const courier = await createUser('courier');
  const orders = [];
  for (let i = 0; i < n; i += 1) orders.push(await createAssignedOrder(courier, admin, {}, 'delivered'));
  return { admin, courier, orders, adminApi: await loginAs(admin), courierApi: await loginAs(courier) };
}

const cashModerator = () => createUser('moderator', { permissions: { sections: { cash: 'edit' }, dangerous: [], fields: [] } });

async function withDifference() {
  const ctx = await deliveredOrders(1);
  const created = await ctx.courierApi.post('/api/courier/cash/remittances', { orderIds: [String(ctx.orders[0]._id)], declaredAmount: '1050.00' });
  const id = created.body.remittance._id;
  await ctx.adminApi.post(`/api/admin/cash/remittances/${id}/receive`, { handedOverAmount: 1000 });
  await ctx.adminApi.post(`/api/admin/cash/remittances/${id}/verify`, { verifiedAmount: 1000 });
  return { ...ctx, id };
}

describe('cash: amount check, differences, changed orders', () => {
  it('a courier who types a different amount must confirm it', async () => {
    const { courierApi, orders } = await deliveredOrders(1);
    const ids = [String(orders[0]._id)];
    const slip = await courierApi.post('/api/courier/cash/remittances', { orderIds: ids, declaredAmount: '105.00' });
    expect(slip.status).toBe(422);
    expect(slip.body.error.code).toBe('DECLARED_AMOUNT_DIFFERS');
    expect(slip.body.error.details).toEqual({ expectedAmount: 105000, declaredAmount: 10500 });
    expect(await CashRemittance.countDocuments()).toBe(0);
    const ok = await courierApi.post('/api/courier/cash/remittances', { orderIds: ids, declaredAmount: '105.00', confirmDifference: true });
    expect(ok.status).toBe(201);
    expect(ok.body.remittance.declaredAmount).toBe(10500);
  });

  it('the administrator can close a difference; it leaves the unresolved totals and a new review reopens it', async () => {
    const { adminApi, courierApi, id } = await withDifference();
    expect((await adminApi.get('/api/admin/cash/overview')).body.discrepancy).toBe(-5000);

    const mod = await loginAs(await cashModerator());
    expect((await mod.post(`/api/admin/cash/remittances/${id}/resolve`, { kind: 'settled', note: 'سدّد' })).status).toBe(403);
    expect((await adminApi.post(`/api/admin/cash/remittances/${id}/resolve`, { kind: 'settled' })).status).toBe(400); // note required
    expect((await adminApi.post(`/api/admin/cash/remittances/${id}/resolve`, { kind: 'gift', note: 'xxx' })).status).toBe(400);

    const res = await adminApi.post(`/api/admin/cash/remittances/${id}/resolve`, { kind: 'deducted', note: 'يخصم من تسوية الأحد' });
    expect(res.status).toBe(200);
    expect(res.body.remittance).toMatchObject({ status: 'discrepancy', difference: -5000, resolution: { kind: 'deducted', note: 'يخصم من تسوية الأحد' } });
    expect((await adminApi.get('/api/admin/cash/overview')).body).toMatchObject({ discrepancy: 0, resolvedDiscrepancy: -5000 });
    expect((await courierApi.get('/api/courier/cash')).body.summary.discrepancy).toBe(0);
    expect((await adminApi.post(`/api/admin/cash/remittances/${id}/resolve`, { kind: 'waived', note: 'مرة ثانية' })).status).toBe(422);

    expect((await courierApi.get('/api/auth/notifications')).body.items.map((n) => n.type)).toContain('remittance_resolved');
    const line = await StaffActivity.findOne({ action: 'cash.difference_resolved' }).lean();
    expect(line.severity).toBe('danger');
    expect(line.sentence).toContain('يخصم من تسوية الأحد');

    // Redoing the review drops the resolution: the difference counts again.
    await adminApi.post(`/api/admin/cash/remittances/${id}/verify`, { verifiedAmount: 990 });
    const again = (await adminApi.get(`/api/admin/cash/remittances/${id}`)).body.remittance;
    expect(again.resolution?.kind ?? null).toBeNull();
    expect((await adminApi.get('/api/admin/cash/overview')).body.discrepancy).toBe(-6000);
  });

  it('only a settlement with a difference can be resolved', async () => {
    const { adminApi, courierApi, orders } = await deliveredOrders(1);
    const made = await courierApi.post('/api/courier/cash/remittances', { orderIds: [String(orders[0]._id)], declaredAmount: '1050.00' });
    const id = made.body.remittance._id;
    const resolve = () => adminApi.post(`/api/admin/cash/remittances/${id}/resolve`, { kind: 'settled', note: 'اختبار' });
    expect((await resolve()).status).toBe(422); // still declared
    await adminApi.post(`/api/admin/cash/remittances/${id}/receive`, { handedOverAmount: 1050 });
    await adminApi.post(`/api/admin/cash/remittances/${id}/verify`, { verifiedAmount: 1050 });
    expect((await resolve()).status).toBe(422); // reconciled, no difference
  });

  it('warns the administrator about orders that changed after the settlement, and not the courier', async () => {
    const { adminApi, courierApi, orders } = await deliveredOrders(2);
    const made = await courierApi.post('/api/courier/cash/remittances', { orderIds: orders.map((o) => String(o._id)), declaredAmount: '2100.00' });
    const id = made.body.remittance._id;
    const read = async () => (await adminApi.get(`/api/admin/cash/remittances/${id}`)).body.remittance;
    expect((await read()).warnings).toMatchObject({ any: false, changed: [], totalDiffers: false });

    await Order.updateOne({ _id: orders[0]._id }, { $set: { 'cod.expectedAmount': 95000 } });
    await Order.updateOne({ _id: orders[1]._id }, { $set: { deliveryStatus: 'returned' } });
    const { warnings } = await read();
    expect(warnings.any).toBe(true);
    expect(warnings.totalDiffers).toBe(true);
    expect(warnings.totalNow).toBe(95000 + 105000);
    const byOrder = Object.fromEntries(warnings.changed.map((c) => [c.order, c]));
    expect(byOrder[String(orders[0]._id)]).toMatchObject({ was: 105000, now: 95000, deliveryStatus: 'delivered' });
    expect(byOrder[String(orders[1]._id)]).toMatchObject({ deliveryStatus: 'returned' });

    expect((await courierApi.get(`/api/courier/cash/remittances/${id}`)).body.remittance).not.toHaveProperty('warnings');
  });

  it('older settlements without per-order amounts still flag a changed total', async () => {
    const { adminApi, courierApi, orders } = await deliveredOrders(1);
    const made = await courierApi.post('/api/courier/cash/remittances', { orderIds: [String(orders[0]._id)], declaredAmount: '1050.00' });
    const id = made.body.remittance._id;
    await CashRemittance.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $unset: { orderAmounts: '' } });
    await Order.updateOne({ _id: orders[0]._id }, { $set: { 'cod.expectedAmount': 100000 } });
    const { warnings } = (await adminApi.get(`/api/admin/cash/remittances/${id}`)).body.remittance;
    expect(warnings).toMatchObject({ any: true, totalDiffers: true, changed: [] });
  });
});
