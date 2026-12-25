import { GOVERNMENTS, governmentKey } from '../constants/orderEdit.js';
import { AppSetting, Order } from '../models/index.js';
import { NOT_TEST } from '../models/Order.js';

/**
 * The delivery fee of each governorate (phase 4). EasyOrders does not look it
 * up for an order made through its API, so the owner keeps the same table here.
 */
const KEY = 'shipping_fees';

export async function listShippingFees() {
  const doc = await AppSetting.findOne({ key: KEY }).select('fees').lean();
  const fees = new Map((doc?.fees || []).map((f) => [governmentKey(f.government), f.fee]));
  return GOVERNMENTS.map((government) => ({ government, fee: fees.get(governmentKey(government)) ?? null }));
}

/** For the owner's page: next to each one, what the last paid delivery from the store cost. */
export async function shippingFeesForSettings() {
  const [items, seen] = await Promise.all([
    listShippingFees(),
    Order.aggregate([
      { $match: { ...NOT_TEST, isDemo: { $ne: true }, channel: null, shippingFee: { $gt: 0 }, 'customer.government': { $nin: [null, ''] } } },
      { $sort: { createdAt: -1 } },
      { $limit: 1000 },
      { $group: { _id: '$customer.government', fee: { $first: '$shippingFee' } } },
    ]),
  ]);
  const last = new Map(seen.map((s) => [governmentKey(s._id), s.fee]));
  return items.map((i) => ({ ...i, lastSeen: last.get(governmentKey(i.government)) ?? null }));
}

export async function setShippingFees(fees) {
  const known = new Map(GOVERNMENTS.map((g) => [governmentKey(g), g]));
  const rows = fees.filter((f) => f.fee !== null && known.has(governmentKey(f.government))).map((f) => ({ government: known.get(governmentKey(f.government)), fee: f.fee }));
  await AppSetting.updateOne({ key: KEY }, { $set: { fees: rows } }, { upsert: true });
  return shippingFeesForSettings();
}

/** Piasters, or null when the owner has not set it. */
export async function feeFor(government) {
  const key = governmentKey(government);
  return (await listShippingFees()).find((f) => governmentKey(f.government) === key)?.fee ?? null;
}
