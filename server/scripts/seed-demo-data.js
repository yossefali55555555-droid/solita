/**
 * MOCK MODE ONLY: seeds clearly labelled demo data into the in-memory
 * database. Refuses to run in production or against a real MONGODB_URI.
 * Every record is flagged isDemo=true and named "تجريبي".
 */
import { getConfig } from '../src/config/env.js';
import { isUsingMockDatabase } from '../src/db/connect.js';
import { CouponAssignment, CourierVisit, DeliveryReview, Order, OrderTag, User } from '../src/models/index.js';
import { cairoDay } from '../src/utils/cairoTime.js';
import { hashPassword } from '../src/services/passwordService.js';
import { createForCustomer } from '../src/services/complaintService.js';
import { updateRatingSettings } from '../src/services/customerScoreService.js';
import { upsertOrderFromSource } from '../src/services/sourceOrderService.js';
import { setShippingFees } from '../src/services/shippingFeeService.js';
import { normalizeEasyOrdersOrder } from '../src/integrations/easyorders/normalize.js';

export const DEMO_PASSWORD = 'Demo12345678';

export async function seedDemoData() {
  const config = getConfig();
  if (!config.mockMode || config.isProduction || !isUsingMockDatabase()) {
    throw new Error('Demo data can only be seeded in MOCK_MODE with the in-memory database.');
  }

  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const admin = await User.findOneAndUpdate(
    { phone: '01000000001' },
    { $setOnInsert: { name: 'مشرف تجريبي', phone: '01000000001', passwordHash, role: 'admin', isDemo: true } },
    { upsert: true, returnDocument: 'after' },
  );
  const courier = await User.findOneAndUpdate(
    { phone: '01000000002' },
    { $setOnInsert: { name: 'مندوب تجريبي', phone: '01000000002', passwordHash, role: 'courier', isDemo: true } },
    { upsert: true, returnDocument: 'after' },
  );
  await User.findOneAndUpdate(
    { phone: '01000000003' },
    { $setOnInsert: { name: 'مندوب تجريبي 2', phone: '01000000003', passwordHash, role: 'courier', isDemo: true } },
    { upsert: true, returnDocument: 'after' },
  );

  await setShippingFees([['القاهرة', 5000], ['الجيزة', 5000], ['الإسكندرية', 6500], ['القليوبية', 5500], ['الدقهلية', 7000], ['أسوان', 9000]].map(([government, fee]) => ({ government, fee })));

  const governments = ['القاهرة', 'الجيزة', 'الإسكندرية', 'القليوبية'];
  const products = [
    { name: 'حذاء جلد كلاسيك (تجريبي)', price: 1250 },
    { name: 'صندل صيفي (تجريبي)', price: 650 },
    { name: 'سنيكرز رياضي (تجريبي)', price: 980 },
  ];
  for (let i = 1; i <= 12; i += 1) {
    const product = products[i % products.length];
    const qty = (i % 2) + 1;
    const care = i === 9 || i === 11 ? 200 : 0; // a foam that is never exchanged or returned
    const cost = product.price * qty + care;
    const created = new Date(Date.now() - i * 3600_000);
    const payload = {
      id: `demo-${String(i).padStart(4, '0')}`,
      short_id: 1000 + i, // with the phone it opens the customer's exchange page
      created_at: created.toISOString(),
      updated_at: created.toISOString(),
      store_id: 'demo-store',
      cost,
      shipping_cost: 65,
      total_cost: cost + 65,
      status: i % 5 === 0 ? 'pending' : 'confirmed',
      full_name: `عميل تجريبي ${i}`,
      phone: `0111111${String(1000 + i)}`,
      email: `customer${i}@example.com`,
      government: governments[i % governments.length],
      address: `عنوان تجريبي رقم ${i}، شارع المثال`,
      payment_method: 'cod',
      cart_items: [
        {
          id: `demo-item-${i}`,
          product_id: `demo-product-${i % products.length}`,
          variant_id: `demo-variant-${product.price}-${40 + (i % 4)}`,
          price: product.price,
          quantity: qty,
          product: { name: product.name, price: product.price, sku: `DEMO-${i % products.length}` },
          variant: { variation_props: [{ variation: 'المقاس', variation_prop: String(40 + (i % 4)) }] },
        },
        ...(care ? [{ id: `demo-care-${i}`, product_id: 'demo-product-3', price: care, quantity: 1, product: { name: 'فوم تنظيف (تجريبي)', price: care, sku: 'ADDON-DEMO' } }] : []),
      ],
    };
    await upsertOrderFromSource(normalizeEasyOrdersOrder(payload), { via: 'demo_seed', isDemo: true });
  }

  // A few demo orders already assigned to the demo courier.
  const toAssign = await Order.find({ isDemo: true, deliveryStatus: 'new' }).sort({ easyOrdersId: 1 }).limit(4);
  for (const order of toAssign) {
    order.assignedTo = courier._id;
    order.assignedBy = admin._id;
    order.assignedAt = new Date();
    order.deliveryStatus = 'assigned';
    await order.save();
  }

  // Notifications: an order on the road with the courier (cancel it to try «توقف»), and a customer who asked to cancel.
  const onRoad = await Order.findOne({ easyOrdersId: 'demo-0002' }).lean();
  const picked = new Date();
  const units = onRoad.items.flatMap((item) => Array.from({ length: item.quantity }, () => item.name));
  await Order.updateOne(
    { _id: onRoad._id },
    { $set: { deliveryStatus: 'out_for_delivery', sourceStatus: 'in_delivery', labels: { printedAt: picked, printCount: 1, total: units.length }, parcels: units.map((content, i) => ({ n: i + 1, content, pickedUpAt: picked, pickedUpBy: courier._id })) } },
  );
  await Order.updateOne({ easyOrdersId: 'demo-0006' }, { $set: { cancelRequest: { at: new Date() } } });

  // Delivered orders, for trying exchanges and returns: cash, paid online, and one from 20 days ago.
  const paidOnline = { 'cod.isCod': false, 'cod.expectedAmount': 0, paymentStatus: 'paid', paymentMethod: 'instapay' };
  const delivered = [
    { id: 'demo-0009', daysAgo: 0 },
    { id: 'demo-0011', daysAgo: 3, set: paidOnline },
    { id: 'demo-0012', daysAgo: 20, set: paidOnline },
  ];
  for (const { id, daysAgo, set } of delivered) {
    const order = await Order.findOne({ easyOrdersId: id }).lean();
    const units = order.items.flatMap((item) => Array.from({ length: item.quantity }, () => item.name));
    const at = new Date(Date.now() - daysAgo * 86_400_000);
    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          assignedTo: courier._id,
          assignedBy: admin._id,
          assignedAt: at,
          deliveryStatus: 'delivered',
          sourceStatus: 'delivered',
          deliveredAt: at,
          labels: { printedAt: at, printCount: 1, total: units.length },
          parcels: units.map((content, i) => ({ n: i + 1, content, pickedUpAt: at, pickedUpBy: courier._id })),
          ...set,
        },
      },
    );
    const collectedAmount = set ? 0 : order.cod.expectedAmount;
    await DeliveryReview.create({ order: order._id, courier: courier._id, status: 'approved', submittedAt: at, reviewer: admin._id, reviewedAt: at, collectedAmount, expectedAmount: collectedAmount });
    await CourierVisit.create({ courier: courier._id, order: order._id, kind: 'delivered', day: cairoDay(at), fee: 6500, at });
  }

  // Feature 4: a customer-service employee, two complaints and a free discount code.
  const agent = await User.findOneAndUpdate(
    { phone: '01000000004' },
    { $setOnInsert: { name: 'خدمة عملاء تجريبي', phone: '01000000004', passwordHash, role: 'moderator', isDemo: true, permissions: { sections: { complaints: 'edit', orders: 'view', customers: 'view' }, dangerous: [], fields: [{ key: 'customerPhone', until: null }] } } },
    { upsert: true, returnDocument: 'after' },
  );
  const about = await Order.findOne({ easyOrdersId: 'demo-0009' }).select('_id').lean();
  await createForCustomer(agent, { kind: 'complaint', type: 'delivery', source: 'call', orderId: String(about._id), text: 'الطلب تأخر يومين عن الموعد (تجريبي)' });
  await createForCustomer(agent, { kind: 'complaint', type: 'courier', source: 'whatsapp', orderId: String(about._id), text: 'المندوب لم يتصل قبل الوصول (تجريبي)' });
  await createForCustomer(agent, { kind: 'idea', type: 'product', source: 'instagram', phone: '01000000099', text: 'أتمنى لونًا أسود من نفس الموديل (تجريبي)' });
  await CouponAssignment.updateOne({ code: 'demo-0001' }, { $setOnInsert: { seq: 9001, eo: { value: 15, value_type: 'percentage' } } }, { upsert: true });

  // Orders follow-up: two employees who edit orders, three tags, and an order with each of them.
  const staff = [];
  for (const [phone, name, dangerous] of [['01000000005', 'سارة (تجريبي)', ['changeOrderStatus']], ['01000000006', 'أحمد (تجريبي)', []]]) {
    staff.push(
      await User.findOneAndUpdate(
        { phone },
        { $setOnInsert: { name, phone, passwordHash, role: 'moderator', isDemo: true, permissions: { sections: { orders: 'edit', warehouse: 'edit' }, dangerous, fields: [] } } },
        { upsert: true, returnDocument: 'after' },
      ),
    );
  }
  for (const [name, color] of [['مستني رد العميل', '#a35a00'], ['VIP', '#7c2d92'], ['مشكلة', '#b42318']]) await OrderTag.updateOne({ name }, { $setOnInsert: { color, createdBy: admin._id } }, { upsert: true });
  const tag = await OrderTag.findOne({ name: 'مشكلة' }).select('_id').lean();
  for (const [i, id] of ['demo-0006', 'demo-0007'].entries()) {
    await Order.updateOne({ easyOrdersId: id }, { $set: { followUp: { owner: staff[i]._id, since: new Date(), by: staff[i]._id, done: false }, tags: i ? [] : [tag._id] } });
  }

  // Both ratings on (feature 3); on the real system they start off.
  await updateRatingSettings({ customerRatings: true, courierScores: true });

  return { admin, courier, password: DEMO_PASSWORD };
}
