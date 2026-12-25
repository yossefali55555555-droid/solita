import { FINISHED_DELIVERY, MAX_TAGS_PER_ORDER } from '../constants/followUp.js';
import { NOT_TEST } from '../models/Order.js';
import { Order, OrderTag, User } from '../models/index.js';
import { conflict, isDuplicateKeyError, notFound, unprocessable } from '../utils/errors.js';
import { escapeRegex } from '../utils/sanitize.js';
import { hasSection } from './permissionService.js';

/**
 * Who follows an order, whether that is finished, and its tags. Everything
 * here is internal: the fields are `select: false` on the order, so only the
 * staff screens that ask for them by name ever receive them.
 */

export const FOLLOW_UP_FIELDS = '+followUp +tags';
export const FOLLOW_UP_POPULATE = Object.freeze([
  { path: 'followUp.owner', select: 'name' },
  { path: 'tags', select: 'name color archivedAt' },
]);

const activeStaff = (u) => Boolean(u) && (u.status || 'active') === 'active' && u.isActive !== false;
const canFollow = (u) => activeStaff(u) && hasSection(u, 'orders', 'edit');

// ---------------------------------------------------------------- tags

export async function listTags({ all = false } = {}) {
  const tags = await OrderTag.find(all ? {} : { archivedAt: null }).sort({ createdAt: 1 }).select('name color archivedAt').lean();
  if (!all) return tags;
  const used = await Order.aggregate([{ $match: { ...NOT_TEST, 'tags.0': { $exists: true } } }, { $unwind: '$tags' }, { $group: { _id: '$tags', n: { $sum: 1 } } }]);
  const count = new Map(used.map((u) => [String(u._id), u.n]));
  return tags.map((t) => ({ ...t, orders: count.get(String(t._id)) || 0 }));
}

const NAME_TAKEN = 'توجد علامة بنفس الاسم (قد تكون في الأرشيف)';
async function assertFreeName(name, exceptId = null) {
  const same = await OrderTag.exists({ name: new RegExp(`^${escapeRegex(name)}$`, 'i'), ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
  if (same) throw conflict(NAME_TAKEN, 'TAG_EXISTS');
}
async function saveTag(task) {
  try {
    return await task();
  } catch (err) {
    if (isDuplicateKeyError(err)) throw conflict(NAME_TAKEN, 'TAG_EXISTS');
    throw err;
  }
}

export async function createTag(user, { name, color }) {
  await assertFreeName(name);
  return saveTag(async () => (await OrderTag.create({ name, color, createdBy: user._id })).toObject());
}

export async function updateTag(id, { name, color, archived }) {
  if (name !== undefined) await assertFreeName(name, id);
  const set = {
    ...(name !== undefined ? { name } : {}),
    ...(color !== undefined ? { color } : {}),
    ...(archived !== undefined ? { archivedAt: archived ? new Date() : null } : {}),
  };
  const tag = await saveTag(() => OrderTag.findByIdAndUpdate(id, { $set: set }, { returnDocument: 'after' }).lean());
  if (!tag) throw notFound('العلامة غير موجودة');
  return tag;
}

/** Add and remove tags of one order. Adding needs a tag that is not archived. */
export async function setOrderTags(orderId, { add = [], remove = [] }) {
  if (add.length && (await OrderTag.countDocuments({ _id: { $in: add }, archivedAt: null })) !== new Set(add.map(String)).size) {
    throw unprocessable('العلامة غير موجودة أو في الأرشيف', 'TAG_UNAVAILABLE');
  }
  const order = await Order.findById(orderId).select('tags').lean();
  if (!order) throw notFound('الطلب غير موجود');
  const drop = new Set(remove.map(String));
  const now = (order.tags || []).map(String);
  const next = [...new Set([...now, ...add.map(String)])].filter((t) => !drop.has(t));
  if (next.length > MAX_TAGS_PER_ORDER) throw unprocessable(`الحد الأقصى ${MAX_TAGS_PER_ORDER} علامات للطلب`, 'TOO_MANY_TAGS');
  // Two employees may tag the same order at once: each change touches only its own tags.
  if (add.length) await Order.updateOne({ _id: orderId }, { $addToSet: { tags: { $each: add } } });
  if (remove.length) await Order.updateOne({ _id: orderId }, { $pull: { tags: { $in: remove } } });
  return followUpOf(orderId);
}

// ---------------------------------------------------------------- responsible person

/** Staff for the lists: everyone who may still appear, and who may be given an order today. */
export async function listFollowers() {
  const users = await User.find({ role: { $in: ['admin', 'moderator'] } }).select('name role status isActive permissions').sort({ name: 1 }).lean();
  return users.map((u) => ({ id: String(u._id), name: u.name, active: activeStaff(u), canFollow: canFollow(u) }));
}

async function followUpOf(orderId) {
  const order = await Order.findById(orderId).select('followUp tags').populate(FOLLOW_UP_POPULATE).lean();
  return { followUp: order?.followUp || null, tags: order?.tags || [] };
}

/**
 * `owner`: a staff id, or null to let the order go. `done`: open / finished.
 * A new responsible person always starts with an open follow-up.
 */
export async function setFollowUp(user, orderId, { owner, done }) {
  const order = await Order.findById(orderId).select('followUp').lean();
  if (!order) throw notFound('الطلب غير موجود');
  const current = order.followUp?.owner ? String(order.followUp.owner) : null;
  const set = {};
  if (owner !== undefined && (owner ? String(owner) : null) !== current) {
    if (owner && !canFollow(await User.findById(owner).select('role status isActive permissions').lean())) {
      throw unprocessable('هذا الحساب لا يستطيع متابعة الطلبات', 'FOLLOWER_NOT_ALLOWED');
    }
    Object.assign(set, { 'followUp.owner': owner || null, 'followUp.since': owner ? new Date() : null, 'followUp.by': user._id });
    if (owner) set['followUp.done'] = false;
  }
  if (done !== undefined) set['followUp.done'] = done;
  if (Object.keys(set).length) {
    const res = await Order.updateOne({ _id: orderId, 'followUp.owner': order.followUp?.owner ?? null }, { $set: set });
    if (!res.matchedCount) throw conflict('تم تعديل الطلب بواسطة مستخدم آخر، حدّث الصفحة وحاول مرة أخرى');
  }
  return followUpOf(orderId);
}

/** Something new happened on the order: a finished follow-up opens again, unless its own responsible person did it. */
export async function reopenFollowUp(orderId, actorId = null) {
  await Order.updateOne(
    { _id: orderId, 'followUp.done': true, ...(actorId ? { 'followUp.owner': { $ne: actorId } } : {}) },
    { $set: { 'followUp.done': false } },
  );
}

// ---------------------------------------------------------------- filters of the orders list

export const UNCLAIMED = Object.freeze({ 'followUp.owner': null, 'followUp.done': { $ne: true }, deliveryStatus: { $nin: FINISHED_DELIVERY } });

/** Adds the follow-up filters to an orders query. `user` = who is looking («بتاعتي»). */
export function applyFollowUpFilters(query, { follower, follow, tags }, user) {
  if (follower === 'none') {
    query['followUp.owner'] = null;
    if (!follow) query['followUp.done'] = UNCLAIMED['followUp.done'];
    if (!query.deliveryStatus) query.deliveryStatus = UNCLAIMED.deliveryStatus;
  } else if (follower === 'me') query['followUp.owner'] = user?._id;
  else if (follower) query['followUp.owner'] = follower;
  if (follow === 'done') query['followUp.done'] = true;
  else if (follow === 'open') query['followUp.done'] = { $ne: true };
  if (tags?.length) query.tags = { $in: tags };
}

/** Numbers on the two quick views, counted exactly like the lists they open. */
export async function followUpCounts(user) {
  const listed = { ...NOT_TEST, dashboardHiddenAt: null };
  const [mine, unclaimed] = await Promise.all([
    Order.countDocuments({ ...listed, 'followUp.owner': user._id, 'followUp.done': { $ne: true } }),
    Order.countDocuments({ ...listed, ...UNCLAIMED }),
  ]);
  return { mine, unclaimed };
}

// ---------------------------------------------------------------- a colleague's order

/** Which of these orders are followed right now by someone other than `user`. */
export async function ordersOfColleagues(user, orderIds) {
  const orders = await Order.find({ _id: { $in: orderIds }, 'followUp.owner': { $nin: [null, user._id] } })
    .select('easyOrdersShortId easyOrdersId followUp isTest')
    .populate('followUp.owner', 'name status isActive')
    .lean();
  return orders
    .filter((o) => activeStaff(o.followUp?.owner)) // a stopped account follows nothing any more
    .map((o) => ({ id: String(o._id), number: String(o.easyOrdersShortId ?? o.easyOrdersId), isTest: Boolean(o.isTest), owner: { id: String(o.followUp.owner._id), name: o.followUp.owner.name } }));
}
