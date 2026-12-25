import { AppSetting, Order } from '../models/index.js';
import { NOT_TEST } from '../models/Order.js';
import { badRequest, conflict, notFound } from '../utils/errors.js';
import { recordEvent, userActor } from './auditService.js';
import { itemSize, orderLabelNumber } from './labelService.js';
import { addMoves, nameOf } from './stockService.js';

/**
 * «فحص المرتجع»: the shoes of a returned order, or the parcels handed back in a
 * partial delivery, are in the warehouse. Whoever holds them says which are fit
 * to sell again; only those go back to the stock on EasyOrders.
 */

const FIELDS = 'easyOrdersId easyOrdersShortId items deliveryStatus sourceStatus returnInfo partialDelivery parcels labels.printedAt stockCheck isTest';
const fits = (o) => (o.deliveryStatus === 'returned' ? 'return' : o.partialDelivery?.at ? 'partial' : null);

/** One row for each shoe that came back. Unit n is parcel n: the labels are numbered in the same order. */
export function returnedUnits(order) {
  const kind = fits(order);
  const all = [];
  for (const i of order.items || []) {
    for (let q = Math.max(0, Math.floor(Number(i.quantity) || 0)); q > 0; q -= 1) all.push({ n: all.length + 1, productId: i.productId || '', variantId: i.variantId || '', name: i.name, size: itemSize(i), price: i.price });
  }
  const back = kind === 'partial' ? all.filter((u) => order.partialDelivery.parcels?.includes(u.n)) : all;
  return back.filter((u) => u.productId && u.price >= 0); // a discount line is not a thing
}

/** Everything that left with the courier is back. Orders without labels have no scans to wait for. */
const inWarehouse = (o, units) => !o.labels?.printedAt || units.every((u) => (o.parcels || []).every((p) => p.n !== u.n || !p.pickedUpAt || p.warehouseAt));

/** Returned shoes nobody looked at yet. An order cancelled on EasyOrders got its units back from EasyOrders itself. */
export async function listStockChecks() {
  const since = (await AppSetting.findOne({ key: 'stock' }).select('startedAt').lean())?.startedAt;
  if (!since) return [];
  const orders = await Order.find({ 'stockCheck.at': null, sourceStatus: { $ne: 'canceled' }, ...NOT_TEST, $or: [{ deliveryStatus: 'returned', 'returnInfo.at': { $gte: since } }, { 'partialDelivery.at': { $gte: since } }] }).sort({ updatedAt: 1 }).limit(100).select(FIELDS).lean();
  return orders
    .map((o) => ({ o, units: returnedUnits(o) }))
    .filter(({ units }) => units.length)
    .map(({ o, units }) => ({ _id: o._id, number: orderLabelNumber(o), kind: fits(o), at: fits(o) === 'return' ? o.returnInfo?.at : o.partialDelivery.at, ready: inWarehouse(o, units), units: units.map(({ n, name, size }) => ({ n, name, size })) }));
}

export async function saveStockCheck(user, orderId, { good }) {
  const order = await Order.findById(orderId).select(FIELDS).lean();
  if (!order) throw notFound('الطلب غير موجود');
  const kind = fits(order);
  const units = kind ? returnedUnits(order) : [];
  if (!units.length || order.isTest) throw conflict('الطلب ده مفيهوش مرتجع يتفحص', 'NOTHING_TO_CHECK');
  if (order.sourceStatus === 'canceled') throw conflict('الطلب ملغي على ايزي اوردرز، وهو رجّع الكمية لوحده', 'CANCELLED_THERE');
  if (!inWarehouse(order, units)) throw conflict('فيه طرد لسه مع المندوب، امسحه راجع للمخزن الأول', 'PARCELS_WITH_COURIER');
  const known = new Set(units.map((u) => u.n));
  if (good.some((n) => !known.has(n))) throw badRequest('الحذاء ده مش في المرتجع');
  const fit = units.filter((u) => good.includes(u.n));
  // The key carries the return's own time, so an order that went out and came back again is a new matter.
  const matter = new Date(kind === 'return' ? order.returnInfo.at : order.partialDelivery.at).getTime();
  const rows = fit.map((u) => ({ key: `${kind}:${order._id}:${matter}:${u.n}`, kind, productId: u.productId, variantId: u.variantId, text: nameOf(u), delta: 1, order: order._id, createdBy: user._id }));
  const claim = await Order.updateOne({ _id: order._id, 'stockCheck.at': null, deliveryStatus: order.deliveryStatus }, { $set: { stockCheck: { at: new Date(), by: user._id, damaged: units.length - fit.length } } });
  if (!claim.modifiedCount) throw conflict('المرتجع ده اتفحص قبل كده، حدّث الصفحة', 'ALREADY_CHECKED');
  try {
    await addMoves(rows);
  } catch (err) {
    await Order.updateOne({ _id: order._id }, { $unset: { stockCheck: 1 } }); // the keys keep a second try from counting twice
    throw err;
  }
  await recordEvent({ order: order._id, type: 'stock_checked', actor: userActor(user), next: { good: fit.length, damaged: units.length - fit.length } });
  return { good: fit.length, damaged: units.length - fit.length };
}
