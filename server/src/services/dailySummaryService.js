import { NEEDS_HAND } from '../constants/stock.js';
import { AppSetting, CashRemittance, DeliveryReview, Exchange, Order, StockMove, StorefrontCart } from '../models/index.js';
import { NOT_TEST } from '../models/Order.js';
import { cairoHourOn } from '../utils/cairoTime.js';
import { QUEUE_QUERIES } from './labelService.js';
import { hasSection } from './permissionService.js';
import { listStockChecks } from './stockCheckService.js';
import { listStock } from './catalogService.js';

const sizesWith = async (test) => (await listStock()).filter((p) => p.tracked).reduce((n, p) => n + p.sizes.filter((s) => test(s.left)).length, 0);
const outAtLastLook = async () => (await AppSetting.findOne({ key: 'stock' }).select('outOfStock').lean())?.outOfStock?.length || 0;

/** «ملخص اليوم»: counts only, never money or a customer. Each line belongs to the section that may see it. */
export async function summaryFor(user, now = new Date(), { withStore = false } = {}) {
  const from = cairoHourOn(now, 0);
  const orders = (query) => () => Order.countDocuments({ isDemo: { $ne: true }, dashboardHiddenAt: null, ...NOT_TEST, ...query });
  const lines = [
    { group: 'today', section: 'orders', key: 'new', label: 'طلبات جديدة', to: '/admin/orders', count: orders({ createdAt: { $gte: from } }) },
    { group: 'today', section: 'orders', key: 'delivered', label: 'اتسلمت', to: '/admin/orders', count: orders({ deliveredAt: { $gte: from } }) },
    { group: 'today', section: 'orders', key: 'returned', label: 'مرتجع', to: '/admin/orders', count: orders({ deliveryStatus: 'returned', 'returnInfo.at': { $gte: from } }) },
    { group: 'today', section: 'orders', key: 'exchanges', label: 'استبدال واسترجاع', to: '/admin/exchanges', count: () => Exchange.countDocuments({ isTest: { $ne: true }, createdAt: { $gte: from } }) },
    { group: 'todo', section: 'orders', key: 'unconfirmed', label: 'طلبات من غير تأكيد', to: '/admin/orders', count: orders({ sourceStatus: 'pending', deliveryStatus: { $in: ['new', 'assigned'] } }) },
    { group: 'todo', section: 'reviews', key: 'reviews', label: 'تسليم مستني مراجعة', to: '/admin/reviews', count: () => DeliveryReview.countDocuments({ status: 'pending' }) },
    { group: 'todo', section: 'cash', key: 'cash', label: 'كاش مستني الاستلام', to: '/admin/cash', count: () => CashRemittance.countDocuments({ status: 'declared' }) },
    { group: 'todo', section: 'warehouse', key: 'labels', label: 'بوالص مستنية الطباعة', to: '/admin/labels', count: () => Order.countDocuments(QUEUE_QUERIES.pending) },
    { group: 'todo', section: 'warehouse', key: 'checks', label: 'مرتجعات مستنية الفحص', to: '/admin/returns', count: async () => (await listStockChecks()).length },
    { group: 'todo', section: 'storefront', key: 'carts', label: 'سلات متروكة برقم النهارده', to: '/admin/abandoned-carts', count: () => StorefrontCart.countDocuments({ status: 'open', itemsCount: { $gt: 0 }, 'customer.phone': { $nin: [null, ''] }, lastActivityAt: { $gte: from } }) },
    { group: 'todo', section: 'products', key: 'stockHand', label: 'حركات مخزون محتاجة إيدك', to: '/admin/stock-moves?show=hand', count: () => StockMove.countDocuments({ status: { $in: NEEDS_HAND } }) },
    { group: 'stock', section: 'products', key: 'stockOut', label: 'مقاسات نافدة', to: '/admin/stock?show=out', count: () => (withStore ? sizesWith((left) => left <= 0).catch(() => null) : outAtLastLook()) },
    // The store itself is only asked when somebody opens the page.
    ...(withStore ? [{ group: 'stock', section: 'products', key: 'lastPiece', label: 'مقاسات فيها آخر قطعة', to: '/admin/stock?show=last', count: () => sizesWith((left) => left === 1).catch(() => null) }] : []),
  ];
  const rows = await Promise.all(lines.filter((l) => hasSection(user, l.section, 'view')).map(async ({ group, key, label, to, count }) => ({ group, key, label, to, count: await count() })));
  return rows.filter((r) => r.count !== null);
}

/** The one line a phone shows; empty when there is nothing to say. */
export function summaryLine(rows) {
  const by = Object.fromEntries(rows.map((r) => [r.key, r.count]));
  const todo = rows.filter((r) => r.group === 'todo').reduce((n, r) => n + r.count, 0);
  return [by.new && `طلبات جديدة: ${by.new}`, by.delivered && `اتسلمت: ${by.delivered}`, by.returned && `مرتجع: ${by.returned}`, todo && `محتاج تصرف: ${todo}`].filter(Boolean).join(' · ');
}
