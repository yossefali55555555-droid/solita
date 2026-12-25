import { FRESH_ORDER_MS } from '../constants/notifications.js';
import { OUR_REF } from '../constants/orderEdit.js';
import { BlacklistEntry } from '../models/index.js';
import { logger } from '../utils/logger.js';
import { attachCustomerHistory } from './customerRiskService.js';
import { bigOrderValue, countNewOrder, staffWith, tell } from './notificationService.js';

/**
 * A new order arrived from the store. A risky customer or a big order rings
 * on its own; every other order goes into the counted «طلبات جديدة» notice.
 * Test orders, demo data and old orders imported by hand say nothing.
 */
export async function tellNewOrder(order, { via, now = new Date() } = {}) {
  try {
    if (order.sourceRef?.startsWith(OUR_REF)) return; // written by the staff themselves
    if (order.isTest || order.isDemo || via === 'manual_import' || order.sourceStatus === 'canceled') return;
    if (!order.sourceCreatedAt || now - order.sourceCreatedAt > FRESH_ORDER_MS) return;
    const users = await staffWith('orders');
    if (!users.length) return;
    const number = String(order.easyOrdersShortId ?? order.easyOrdersId);
    const type = (await isRisky(order)) ? 'risky_order' : order.totalAmount >= (await bigOrderValue()) ? 'big_order' : null;
    if (!type) return void (await countNewOrder(users, number, now));
    await tell({ users, type, data: { number }, key: `${type}:${order._id}`, order: order._id, url: `/admin/orders/${order._id}`, now });
  } catch (err) {
    logger.warn('New order notice failed', { order: String(order._id), error: err.message });
  }
}

async function isRisky(order) {
  const phone = order.customer?.phoneNormalized;
  if (!phone) return false;
  if (await BlacklistEntry.exists({ active: true, phoneNormalized: phone })) return true;
  const one = order.toObject ? order.toObject() : { ...order };
  await attachCustomerHistory([one]);
  return one.customerHistory?.level === 'high';
}
