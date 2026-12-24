import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CouponAssignment, CourierVisit, Exchange, Order, StaffActivity } from '../src/models/index.js';
import { setCatalogSource } from '../src/services/catalogService.js';
import { courierPosition } from '../src/services/courierLedgerService.js';
import { getProfitSummary } from '../src/services/financeService.js';
import { initDatabase } from '../src/db/initDatabase.js';
import { parseExchangeCode } from '../src/services/exchangeService.js';
import { adminUser, createAssignedOrder, createUser, loginAs } from './helpers.js';

// Feature 2-3: exchange and return of a delivered order.
// The order: 2 × «حذاء» p-1 size 42 at 500 + 50 shipping = 1,050 EGP, cash on delivery.

const DAY = 86_400_000;
const EGP = 100;
const product = (id, name, price, sizes, extra = {}) => ({
  id, name, price, expense: 123, thumb: 'https://files.example.com/x.webp', track_stock: true, disable_orders_for_no_stock: true,
  variants: sizes.map(([size, quantity]) => ({ id: `${id}-${size}`, price, quantity, expense: 123, variation_props: [{ variation: 'المقاس', variation_prop: size }] })),
  ...extra,
});
beforeEach(() =>
  setCatalogSource(async () => [
    product('p-1', 'حذاء', 650, [['42', 3], ['43', 2], ['44', 0]]), // the price went up since the order
    product('p-2', 'حذاء أغلى', 700, [['43', 1]]),
    product('p-3', 'حذاء أرخص', 300, [['43', 1]]),
    product('p-4', 'مخفي', 300, [['43', 1]], { hidden: true }),
  ]),
);
afterEach(() => setCatalogSource(null));

async function setup({ payload = {}, set = {}, deliveredDaysAgo = 1 } = {}) {
  const admin = await adminUser();
  const courier = await createUser('courier');
  const order = await createAssignedOrder(courier, admin, { short_id: Math.floor(Math.random() * 9_000_000) + 1000, ...payload }, 'delivered');
  const total = order.items.reduce((s, i) => s + i.quantity, 0);
  await Order.updateOne(
    { _id: order._id },
    { $set: { deliveredAt: new Date(Date.now() - deliveredDaysAgo * DAY), labels: { printedAt: new Date(), total }, parcels: Array.from({ length: total }, (_, i) => ({ n: i + 1, content: 'حذاء' })), ...set } },
  );
  const fresh = await Order.findById(order._id).lean();
  return { admin, courier, order: fresh, code: (name) => `SOL:${fresh.easyOrdersShortId}-${name}`, adminApi: await loginAs(admin), courierApi: await loginAs(courier) };
}

const qs = ({ kind = 'exchange', reason = 'size', pairs }) => `kind=${kind}&reason=${reason}&pairs=${pairs.map((p) => [p.ref, p.productId || '', p.variantId || ''].join('~')).join(',')}`;
const preview = (t, input) => t.adminApi.get(`/api/admin/orders/${t.order._id}/exchange-preview?${qs(input)}`);
async function create(t, input) {
  const { plan } = (await preview(t, input)).body;
  return t.adminApi.post(`/api/admin/orders/${t.order._id}/exchanges`, { kind: 'exchange', reason: 'size', ...input, shown: { amount: plan?.amount ?? 0, refundAmount: plan?.refundAmount ?? 0 } });
}
const toSize43 = { pairs: [{ ref: 'P1', productId: 'p-1', variantId: 'p-1-43' }] };
const toCheaper = { reason: 'changed_mind', pairs: [{ ref: 'P1', productId: 'p-3', variantId: 'p-3-43' }] };
const toDearer = { reason: 'size', pairs: [{ ref: 'P1', productId: 'p-2', variantId: 'p-2-43' }] };

/** Create → print → pick up → start. Returns the exchange. */
async function onTheRoad(t, input) {
  const res = await create(t, input);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const x = res.body.exchange;
  expect((await t.adminApi.post('/api/admin/exchanges/print', { ids: [x._id] })).status).toBe(200);
  for (const p of x.parcels.filter((q) => q.type === (x.kind === 'exchange' ? 'E' : 'R'))) {
    expect((await t.courierApi.post('/api/courier/scan', { code: t.code(`${p.type}${p.n}`) })).body.kind).toBe('ok');
  }
  expect((await t.courierApi.post(`/api/courier/exchanges/${x._id}/start`)).status).toBe(200);
  return x;
}
const report = (t, x, body) => t.courierApi.post(`/api/courier/exchanges/${x._id}/report`, body);
const approve = (t, x) => t.adminApi.post(`/api/admin/exchanges/${x._id}/approve`);
const warehouse = (t, name) => t.adminApi.post('/api/admin/returns/scan', { code: t.code(name) });

describe('exchange: what it costs', () => {
  it('same model, another size: no difference even when the site price changed, and no fee', async () => {
    const t = await setup();
    const { plan } = (await preview(t, toSize43)).body;
    expect(plan).toMatchObject({ difference: 0, fee: 0, amount: 0, refundAmount: 0 });
    expect(plan.pairs[0].fresh).toMatchObject({ size: '43', price: 500 * EGP });
  });

  it('dearer: the customer adds; cheaper for another reason: his delivery fee comes off what he gets back', async () => {
    const t = await setup();
    expect((await preview(t, toDearer)).body.plan).toMatchObject({ difference: 200 * EGP, fee: 0, amount: 200 * EGP });
    // −200 difference + 50 shipping of the order = the courier pays him 150.
    expect((await preview(t, toCheaper)).body.plan).toMatchObject({ difference: -200 * EGP, fee: 50 * EGP, amount: -150 * EGP, refundAmount: 0 });
  });

  it('free shipping order: the fee is 65; paid online: Solita sends the money, the courier pays nothing', async () => {
    const t = await setup({ set: { shippingFee: 0, 'cod.isCod': false, paymentStatus: 'paid' } });
    expect((await preview(t, toCheaper)).body.plan).toMatchObject({ prepaid: true, fee: 65 * EGP, amount: 0, refundAmount: 135 * EGP });
  });

  it('percentage coupon applies to the difference (200 → 180 at 10%), a fixed one does not', async () => {
    for (const [type, expected] of [['percentage', 180], ['fixed', 200]]) {
      await CouponAssignment.create({ seq: type.length, code: `c-${type}`, eo: { value_type: type } });
      const t = await setup({ set: { discount: 100 * EGP, couponCode: `c-${type}` } });
      expect((await preview(t, toDearer)).body.plan.difference, type).toBe(expected * EGP);
    }
  });

  it('return: the original shipping comes back only when the whole order returns for our fault', async () => {
    const t = await setup();
    const both = [{ ref: 'P1' }, { ref: 'P2' }];
    const plan = async (reason, pairs) => (await preview(t, { kind: 'return', reason, pairs })).body.plan;
    expect(await plan('defect', both)).toMatchObject({ returnValue: 1000 * EGP, shippingRefund: 50 * EGP, refundAmount: 1050 * EGP, amount: 0 });
    expect(await plan('defect', [{ ref: 'P1' }])).toMatchObject({ shippingRefund: 0, refundAmount: 500 * EGP });
    expect(await plan('size', both)).toMatchObject({ shippingRefund: 0, refundAmount: 1000 * EGP });
    expect(await plan('changed_mind', both)).toMatchObject({ fee: 50 * EGP, refundAmount: 950 * EGP });
  });

  it('a refund never exceeds what was paid for the shoes (fixed coupon)', async () => {
    await CouponAssignment.create({ seq: 1, code: 'fix100', eo: { value_type: 'fixed' } });
    const t = await setup({ set: { discount: 100 * EGP, couponCode: 'fix100' } });
    expect((await preview(t, { kind: 'return', reason: 'size', pairs: [{ ref: 'P1' }, { ref: 'P2' }] })).body.plan.refundAmount).toBe(900 * EGP);
  });

  it('time limits: 14 days for size, 45 for a defect', async () => {
    const code = async (days, reason) => (await preview(await setup({ deliveredDaysAgo: days }), { ...toSize43, reason })).body.error?.code;
    expect(await code(14, 'size')).toBeUndefined();
    expect(await code(15, 'size')).toBe('WINDOW_PASSED');
    expect(await code(45, 'defect')).toBeUndefined();
    expect(await code(46, 'wrong_item')).toBe('WINDOW_PASSED');
  });

  it('refuses: not delivered, sold out, hidden or unknown product, a shoe he does not hold, bad input', async () => {
    const t = await setup();
    const code = async (pair, extra = {}) => (await preview(t, { pairs: [pair], ...extra })).body.error?.code;
    expect(await code({ ref: 'P1', productId: 'p-1', variantId: 'p-1-44' })).toBe('OUT_OF_STOCK');
    expect(await code({ ref: 'P1', productId: 'p-4', variantId: 'p-4-43' })).toBe('PRODUCT_NOT_FOUND');
    expect(await code({ ref: 'P1', productId: 'p-1' })).toBe('PRODUCT_NOT_FOUND');
    expect(await code({ ref: 'P9', productId: 'p-1', variantId: 'p-1-43' })).toBe('UNIT_NOT_HELD');
    expect((await t.adminApi.get(`/api/admin/orders/${t.order._id}/exchange-preview?kind=exchange&reason=size&pairs=P1$ne`)).status).toBe(400);
    expect((await t.adminApi.post(`/api/admin/orders/${t.order._id}/exchanges`, { kind: 'exchange', reason: 'size', pairs: 'P1', shown: { amount: 0, refundAmount: 0 } })).status).toBe(400);
    // The `path` the Vercel rewrite adds to every query is ignored.
    expect((await t.adminApi.get(`/api/admin/orders/${t.order._id}/exchange-preview?${qs(toSize43)}&path=admin&path=orders`)).status).toBe(200);
    await Order.updateOne({ _id: t.order._id }, { $set: { deliveryStatus: 'assigned' } });
    expect(await code(toSize43.pairs[0])).toBe('NOT_DELIVERED');
  });
});

describe('exchange: creating', () => {
  it('the product list carries no cost price and no hidden product', async () => {
    const t = await setup();
    const res = await t.adminApi.get('/api/admin/exchanges/products');
    expect(res.body.products.map((p) => p.id)).toEqual(['p-1', 'p-2', 'p-3']);
    expect(JSON.stringify(res.body)).not.toMatch(/expense|12300|123\b/);
  });

  it('refuses an amount that differs from the server\'s, and a client that sends its own price', async () => {
    const t = await setup();
    const post = (extra) => t.adminApi.post(`/api/admin/orders/${t.order._id}/exchanges`, { kind: 'exchange', ...toDearer, shown: { amount: 200 * EGP, refundAmount: 0 }, ...extra });
    const stale = await post({ shown: { amount: 100, refundAmount: 0 } });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatchObject({ code: 'AMOUNT_CHANGED' });
    expect((await post({ amount: 1 })).status).toBe(400);
    expect((await post({ pairs: [{ ...toDearer.pairs[0], price: 1 }] })).status).toBe(400);
    expect(await Exchange.countDocuments({})).toBe(0);
  });

  it('one open exchange per order, even with two clicks at once; the order itself does not change', async () => {
    const t = await setup();
    const body = { kind: 'exchange', reason: 'size', ...toSize43, shown: { amount: 0, refundAmount: 0 } };
    const res = await Promise.all([1, 2, 3].map(() => t.adminApi.post(`/api/admin/orders/${t.order._id}/exchanges`, body)));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await Exchange.countDocuments({ order: t.order._id })).toBe(1);
    const o = await Order.findById(t.order._id).lean();
    expect(o.cod.expectedAmount).toBe(t.order.cod.expectedAmount);
    expect(o.deliveryStatus).toBe('delivered');
  });

  it('permissions: view cannot create; the reviewer cannot create; no phone without the grant; couriers are out', async () => {
    const t = await setup();
    const mod = async (sections, fields = []) => loginAs(await createUser('moderator', { permissions: { sections, dangerous: [], fields } }));
    const x = (await create(t, toSize43)).body.exchange;
    const viewer = await mod({ orders: 'view' });
    expect((await viewer.post(`/api/admin/orders/${t.order._id}/exchanges`, { kind: 'exchange', reason: 'size', ...toSize43, shown: { amount: 0, refundAmount: 0 } })).status).toBe(403);
    expect((await viewer.post(`/api/admin/exchanges/${x._id}/cancel`, { reason: 'تجربة' })).status).toBe(403);
    const detail = await viewer.get(`/api/admin/exchanges/${x._id}`);
    expect(detail.status).toBe(200);
    expect(JSON.stringify(detail.body)).not.toContain('01112223333');
    expect(JSON.stringify((await viewer.get('/api/admin/exchanges')).body)).not.toContain('01112223333');
    const packer = await mod({ warehouse: 'edit' });
    expect((await packer.post('/api/admin/exchanges/print', { ids: [x._id] })).status).toBe(403); // the label carries the phone
    expect((await packer.post(`/api/admin/exchanges/${x._id}/approve`)).status).toBe(403);
    expect((await t.courierApi.get('/api/admin/exchanges')).status).toBe(403);
    const editor = await mod({ orders: 'edit' });
    expect((await editor.post(`/api/admin/exchanges/${x._id}/refund-done`, {})).status).toBe(403);
    expect((await editor.post(`/api/admin/exchanges/${x._id}/cancel`, { reason: 'تجربة' })).status).toBe(200);
  });
});

describe('exchange: on the road', () => {
  it('labels: E and R per pair, the money only on the first E, phone only for the printer', async () => {
    const t = await setup();
    const x = (await create(t, { reason: 'size', pairs: [toDearer.pairs[0], { ref: 'P2', productId: 'p-1', variantId: 'p-1-43' }] })).body.exchange;
    const { labels } = (await t.adminApi.post('/api/admin/exchanges/print', { ids: [x._id] })).body;
    expect(labels[0].parcels.map((p) => [p.code, p.amount])).toEqual([[t.code('E1'), 20000], [t.code('R1'), null], [t.code('E2'), null], [t.code('R2'), null]]);
    expect(labels[0].parcels[0].oldContent).toContain('حذاء');
  });

  it('done with money collected: visit paid, balance, approval, bag back, inspection, stock reminders, net sales', async () => {
    const t = await setup();
    // Delivered today by the same courier: the exchange on the same day is a second paid visit.
    await CourierVisit.create({ courier: t.courier._id, order: t.order._id, kind: 'delivered', day: new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date()), fee: 6500, at: new Date() });
    const x = await onTheRoad(t, toDearer);
    expect((await report(t, x, { outcome: 'done', codes: [t.code('E1')], amount: '200' })).body.error.code).toBe('RETURN_BAG_SCAN_REQUIRED');
    expect((await report(t, x, { outcome: 'done', codes: [t.code('R1')] })).body.error.code).toBe('AMOUNT_REQUIRED');
    expect((await report(t, x, { outcome: 'done', codes: [t.code('R1')], amount: '150' })).body.error.code).toBe('AMOUNT_DIFFERS');
    const res = await report(t, x, { outcome: 'done', codes: [t.code('R1')], amount: '200' });
    expect(res.status).toBe(201);
    expect(res.body.visitFee).toBe(6500);
    expect(await CourierVisit.countDocuments({ courier: t.courier._id })).toBe(2);
    expect((await courierPosition(t.courier._id)).balance).toBe(13000 - 20000);

    expect((await t.adminApi.get('/api/admin/nav-counts')).body.counts.reviews).toBe(1);
    expect((await approve(t, x)).body.exchange).toMatchObject({ status: 'returning', outcome: 'done', open: false, settledAmount: 20000 });
    expect((await approve(t, x)).status).toBe(409);
    expect((await warehouse(t, 'E1')).body.kind).toBe('block');
    expect((await warehouse(t, 'R1')).body).toMatchObject({ kind: 'ok', needsInspection: true });
    expect((await warehouse(t, 'R1')).body.kind).toBe('mine');
    const done = await t.adminApi.post(`/api/admin/exchanges/${x._id}/inspect`, { pairs: [{ n: 1, condition: 'good' }] });
    expect(done.body.exchange.status).toBe('done');
    expect(done.body.exchange.stockTasks.map((s) => s.kind)).toEqual(['decrease', 'increase']);
    const task = done.body.exchange.stockTasks[0]._id;
    expect((await t.adminApi.post(`/api/admin/exchanges/${x._id}/stock-done`, { taskId: task })).status).toBe(200);
    expect((await t.adminApi.post(`/api/admin/exchanges/${x._id}/stock-done`, { taskId: task })).status).toBe(409);
    expect((await getProfitSummary({})).sales.amount).toBe(105000 + 20000);
    expect(await StaffActivity.countDocuments({ action: /exchange/ })).toBeGreaterThan(5);
  });

  it('he pays the customer: negative in his hand, joins the settlement, a rejected report takes it away', async () => {
    const t = await setup();
    const x = await onTheRoad(t, toCheaper);
    expect((await report(t, x, { outcome: 'done', codes: [t.code('R1')], amount: '151' })).body.error.code).toBe('PAID_TOO_MUCH');
    expect((await report(t, x, { outcome: 'done', codes: [t.code('R1')], amount: '150' })).status).toBe(201);
    let p = await courierPosition(t.courier._id);
    expect(p.balance).toBe(6500 + 15000);
    expect(p.parts).toMatchObject({ collected: -15000, paidToCustomers: 15000, inHand: -15000 });

    expect((await t.adminApi.post(`/api/admin/exchanges/${x._id}/reject`, { reason: 'المبلغ غلط' })).body.exchange.status).toBe('out');
    p = await courierPosition(t.courier._id);
    expect(p.balance).toBe(6500);
    // Correcting the report: nothing to scan again and no second visit.
    const again = await report(t, x, { outcome: 'done', amount: '150' });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(again.body.visitFee).toBe(0);
    await approve(t, x);

    // The order (1,050 cash) and the exchange (−150) settle together: he hands over 900.
    const cash = (await t.courierApi.get('/api/courier/cash')).body;
    expect(cash.summary).toMatchObject({ unremittedExpected: 90000, unremittedCount: 2 });
    expect(cash.eligibleExchanges).toHaveLength(1);
    const declare = (body) => t.courierApi.post('/api/courier/cash/remittances', body);
    expect((await declare({ orderIds: [], exchangeIds: [x._id], declaredAmount: '0' })).body.error.code).toBe('TOTAL_NEGATIVE');
    expect((await declare({ orderIds: [], declaredAmount: '0' })).body.error.code).toBe('NOTHING_SELECTED');
    const ok = await declare({ orderIds: [String(t.order._id)], exchangeIds: [x._id], declaredAmount: '900' });
    expect(ok.status).toBe(201);
    expect(ok.body.remittance).toMatchObject({ expectedAmount: 90000, exchangeAmounts: [-15000] });
    expect((await declare({ orderIds: [], exchangeIds: [x._id], declaredAmount: '0' })).body.error.code).toBe('EXCHANGES_NOT_ELIGIBLE');
    const detail = (await t.adminApi.get(`/api/admin/cash/remittances/${ok.body.remittance._id}`)).body.remittance;
    expect(detail.warnings.any).toBe(false);
    expect((await t.adminApi.get('/api/admin/cash/overview')).body).toMatchObject({ expectedDelivered: 90000, unremitted: 0, awaitingVerification: 90000 });
    await t.adminApi.post(`/api/admin/cash/remittances/${ok.body.remittance._id}/cancel`, { reason: 'تجربة الإلغاء' });
    expect((await Exchange.findById(x._id).lean()).remittance).toBeNull();
    expect((await getProfitSummary({})).sales.amount).toBe(105000 - 15000);
  });

  it('an exchange cannot be settled by another courier', async () => {
    const t = await setup();
    const x = await onTheRoad(t, toDearer);
    await report(t, x, { outcome: 'done', codes: [t.code('R1')], amount: '200' });
    await approve(t, x);
    const other = await loginAs(await createUser('courier'));
    expect((await other.post('/api/courier/cash/remittances', { orderIds: [], exchangeIds: [x._id], declaredAmount: '200' })).status).toBe(422);
    expect((await other.get(`/api/courier/exchanges/${x._id}`)).status).toBe(404);
    expect((await other.post(`/api/courier/exchanges/${x._id}/start`)).status).toBe(404);
    expect((await other.post(`/api/courier/exchanges/${x._id}/report`, { outcome: 'done', codes: [] })).status).toBe(404);
    expect((await other.post('/api/courier/scan', { code: t.code('E1') })).body.kind).toBe('block');
  });

  it('customer refused: nothing paid, the visit is paid, the new shoe comes back, the stock reminder is undone', async () => {
    const t = await setup();
    const x = await onTheRoad(t, toCheaper);
    await t.adminApi.post(`/api/admin/exchanges/${x._id}/stock-done`, { taskId: x.stockTasks[0]._id });
    expect((await report(t, x, { outcome: 'refused', codes: [t.code('E1')] })).status).toBe(400);
    const res = await report(t, x, { outcome: 'refused', codes: [t.code('E1')], note: 'مش عاجبه اللون' });
    expect(res.body.visitFee).toBe(6500);
    expect((await approve(t, x)).body.exchange).toMatchObject({ status: 'returning', outcome: 'refused', settledAmount: 0 });
    expect((await courierPosition(t.courier._id)).balance).toBe(6500);
    expect((await warehouse(t, 'R1')).body.kind).toBe('block');
    expect((await warehouse(t, 'E1')).body.kind).toBe('ok');
    const after = await Exchange.findById(x._id).lean();
    expect(after.status).toBe('refused');
    expect(after.stockTasks.map((s) => [s.kind, Boolean(s.doneAt)])).toEqual([['decrease', true], ['increase', false]]);
    // The customer still holds the old shoe and may ask again.
    expect((await create(t, toSize43)).status).toBe(201);
  });

  it('not met: one paid visit a day for the same exchange, he may go again, cancel only when the shoe is back', async () => {
    const t = await setup();
    const x = await onTheRoad(t, toSize43);
    expect((await report(t, x, { outcome: 'failed', codes: [], reason: 'no_answer' })).body.error.code).toBe('PARCEL_SCAN_REQUIRED');
    expect((await report(t, x, { outcome: 'failed', codes: [t.code('E1')], reason: 'no_answer' })).body.visitFee).toBe(6500);
    expect((await t.courierApi.post(`/api/courier/exchanges/${x._id}/start`)).status).toBe(200);
    expect((await report(t, x, { outcome: 'failed', codes: [t.code('E1')], reason: 'no_answer' })).body.visitFee).toBe(0);
    const cancel = () => t.adminApi.post(`/api/admin/exchanges/${x._id}/cancel`, { reason: 'العميل صرف نظر' });
    expect((await cancel()).body.error.code).toBe('PARCELS_WITH_COURIER');
    expect((await t.adminApi.patch(`/api/admin/exchanges/${x._id}/assignment`, { courierId: null })).body.error.code).toBe('PARCELS_WITH_COURIER');
    expect((await warehouse(t, 'E1')).body.kind).toBe('ok');
    expect((await cancel()).body.exchange).toMatchObject({ status: 'cancelled', open: false });
    expect((await t.courierApi.post('/api/courier/scan', { code: t.code('E1') })).body.kind).toBe('block');
  });

  it('assigning tells the courier how much cash to carry; start needs the scan', async () => {
    const t = await setup();
    const x = (await create(t, toCheaper)).body.exchange;
    expect((await t.adminApi.patch(`/api/admin/exchanges/${x._id}/assignment`, { courierId: String(t.courier._id) })).status).toBe(200);
    expect(JSON.stringify((await t.courierApi.get('/api/auth/notifications')).body)).toContain('150 ج.م كاش');
    expect((await t.courierApi.post(`/api/courier/exchanges/${x._id}/start`)).body.error.code).toBe('LABELS_NOT_PRINTED');
    await t.adminApi.post('/api/admin/exchanges/print', { ids: [x._id] });
    expect((await t.courierApi.post(`/api/courier/exchanges/${x._id}/start`)).body.error.code).toBe('PARCELS_NOT_PICKED_UP');
    const mine = (await t.courierApi.get('/api/courier/exchanges')).body;
    expect(mine.items[0].amount).toBe(-15000);
    // Never the prices paid, the stock notes or the refund.
    expect(JSON.stringify(mine)).not.toMatch(/"paid"|stockTasks|refund|email/);
  });

  it('a replacement can itself be exchanged later: numbering goes on and the first shoe is gone', async () => {
    const t = await setup();
    const x = await onTheRoad(t, toDearer);
    await report(t, x, { outcome: 'done', codes: [t.code('R1')], amount: '200' });
    await approve(t, x);
    const opts = (await t.adminApi.get(`/api/admin/orders/${t.order._id}/exchanges`)).body;
    expect(opts.units.map((u) => u.ref)).toEqual(['P2', 'E1']);
    // Returning everything now gives back 500 + 700.
    expect((await preview(t, { kind: 'return', reason: 'size', pairs: [{ ref: 'P2' }, { ref: 'E1' }] })).body.plan.refundAmount).toBe(120000);
    const second = await create(t, { pairs: [{ ref: 'E1', productId: 'p-1', variantId: 'p-1-43' }] });
    expect(second.body.exchange.pairs[0]).toMatchObject({ n: 2, ref: 'E1', difference: -5000 });
  });
});

describe('return without a replacement', () => {
  const both = { kind: 'return', reason: 'defect', pairs: [{ ref: 'P1' }, { ref: 'P2' }] };
  async function inWarehouse(t, input = both) {
    const x = await onTheRoad(t, input);
    expect((await report(t, x, { outcome: 'done', codes: [t.code('R1'), t.code('R2')] })).status).toBe(201);
    await approve(t, x);
    await warehouse(t, 'R1');
    expect((await Exchange.findById(x._id).lean()).status).toBe('returning');
    await warehouse(t, 'R2');
    return x;
  }
  const pairs = [{ n: 1, condition: 'damaged' }, { n: 2, condition: 'good' }];

  it('the refund is owed only after the inspection, then «تم الرد» once', async () => {
    const t = await setup();
    const x = await inWarehouse(t);
    expect((await t.adminApi.get('/api/admin/cash/overview')).body.refundsDue).toBe(0);
    const inspect = (body) => t.adminApi.post(`/api/admin/exchanges/${x._id}/inspect`, body);
    expect((await inspect({ pairs })).status).toBe(400);
    expect((await inspect({ pairs, refundApproved: false })).status).toBe(400);
    expect((await inspect({ pairs: [pairs[0]], refundApproved: true })).status).toBe(400);
    const res = await inspect({ pairs, refundApproved: true });
    expect(res.body.exchange.refund.amount).toBe(105000);
    expect((await t.adminApi.get('/api/admin/cash/overview')).body.refundsDue).toBe(1);
    const { refunds } = (await t.adminApi.get('/api/admin/cash/couriers')).body;
    expect(refunds[0]).toMatchObject({ exchange: x._id, refundDue: { amount: 105000, reason: 'exchange_return' } });
    expect((await t.adminApi.post(`/api/admin/exchanges/${x._id}/refund-done`, { note: 'تحويل' })).status).toBe(200);
    expect((await t.adminApi.post(`/api/admin/exchanges/${x._id}/refund-done`, {})).status).toBe(409);
    expect((await getProfitSummary({})).sales.amount).toBe(0);
    expect((await t.adminApi.get(`/api/admin/orders/${t.order._id}/exchanges`)).body.units).toEqual([]);
  });

  it('refund refused at the inspection: nothing owed, sales stay', async () => {
    const t = await setup();
    const x = await inWarehouse(t);
    const res = await t.adminApi.post(`/api/admin/exchanges/${x._id}/inspect`, { pairs, refundApproved: false, note: 'الحذاء ملبوس' });
    expect(res.body.exchange).toMatchObject({ status: 'done', salesEffect: 0 });
    expect((await t.adminApi.get('/api/admin/cash/overview')).body.refundsDue).toBe(0);
  });
});

describe('test orders and the database', () => {
  it('a test order goes through every step and touches no number, before or after marking', async () => {
    const t = await setup();
    const x = await onTheRoad(t, toDearer);
    await report(t, x, { outcome: 'done', codes: [t.code('R1')], amount: '200' });
    await approve(t, x);
    expect((await courierPosition(t.courier._id)).balance).toBe(6500 - 20000);
    const { setTestFlag } = await import('../src/services/orderService.js');
    await setTestFlag(t.admin, t.order._id, true);
    expect((await courierPosition(t.courier._id)).balance).toBe(0);
    expect((await getProfitSummary({})).sales.amount).toBe(0);
    expect((await t.courierApi.get('/api/courier/cash')).body.eligibleExchanges).toEqual([]);
    expect((await t.adminApi.get('/api/admin/nav-counts')).body.counts.exchanges).toBe(0);
  });

  it('db:init replaces the old one-visit-a-day index and loses no visit', async () => {
    const t = await setup();
    const c = CourierVisit.collection;
    await CourierVisit.create({ courier: t.courier._id, order: t.order._id, kind: 'delivered', day: '2026-12-01', fee: 6500, at: new Date() });
    await c.dropIndex('one_visit_per_order_exchange_courier_day');
    await c.createIndex({ order: 1, courier: 1, day: 1 }, { unique: true, name: 'one_visit_per_order_courier_day' });
    await initDatabase();
    const names = (await c.indexes()).map((i) => i.name);
    expect(names).toContain('one_visit_per_order_exchange_courier_day');
    expect(names).not.toContain('one_visit_per_order_courier_day');
    expect(await CourierVisit.countDocuments({})).toBe(1);
    // The rule for ordinary deliveries still holds, also for visits stored before the new field existed.
    await c.updateMany({}, { $unset: { exchange: 1 } });
    await expect(CourierVisit.create({ courier: t.courier._id, order: t.order._id, kind: 'failed', day: '2026-12-01', fee: 6500, at: new Date() })).rejects.toMatchObject({ code: 11000 });
  });
});

describe('codes', () => {
  it('reads E and R labels, also in lower case, and nothing else', () => {
    expect(parseExchangeCode(' sol:77-e1 ')).toEqual({ number: '77', type: 'E', n: 1 });
    expect(parseExchangeCode('SOL:77-R12')).toEqual({ number: '77', type: 'R', n: 12 });
    for (const bad of ['SOL:77-1/2', 'SOL:77-E0', 'SOL:77-X1', '', null, 'https://x/SOL:77-E1']) expect(parseExchangeCode(bad)).toBeNull();
  });
});
