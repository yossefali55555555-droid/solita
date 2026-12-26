import { CUSTOMER_FIELDS, EDITABLE_DELIVERY, OUR_REF, PAY_METHODS } from '../constants/orderEdit.js';
import { createOrder, EasyOrdersError, getOrder } from '../integrations/easyorders/client.js';
import { normalizeEasyOrdersOrder } from '../integrations/easyorders/normalize.js';
import { IntegrationState, Order, OrderEdit } from '../models/index.js';
import { conflict, forbidden, unprocessable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { fromMinor } from '../utils/money.js';
import { SYSTEM_ACTOR, recordEvent } from './auditService.js';
import { queueEditEmail } from './customerEmailService.js';
import { orderLabelNumber } from './labelService.js';
import { admins, closeMatter, stopCourier, tell } from './notificationService.js';
import { customerCheck, egp, itemsText, linesTotal, openEdit, outcome, paidAmount, pushStatus, resolveLines, revIs, settleEditedMoney, shippingFor, tellsCustomer } from './orderEditService.js';
import { isAdmin } from './permissionService.js';
import { refreshCodExpectation, upsertOrderFromSource } from './sourceOrderService.js';

/**
 * Orders that EasyOrders has to create: a manual order, and an order whose
 * products changed (a new one takes the place of the old one, which is
 * cancelled). Measured on the live store, 2026-12-25: creating takes the units,
 * only cancelling returns them, and sending the same order twice makes two.
 *
 * So the work is saved step by step on the OrderEdit row, and run() may be
 * called again at any point: by the request itself, or by the cron after it.
 */

const LEASE_MS = 60_000;
/** Marks our own orders in EasyOrders (`ref`), to find one after an answer that never came. */
const refOf = (edit) => `${OUR_REF}${edit.key}`;

const egpNumber = (minor) => Number(fromMinor(minor));

function sourceBody(edit, { customer, lines, shipping, couponCode, total, manual, paid }) {
  return {
    full_name: customer.name,
    phone: customer.phone,
    ...(customer.alternativePhone ? { phone_alt: customer.alternativePhone } : {}),
    ...(customer.email ? { email: customer.email } : {}),
    country: 'Egypt',
    government: customer.government,
    address: customer.address,
    payment_method: paid ? PAY_METHODS.transfer : PAY_METHODS.cod,
    shipping_cost: egpNumber(shipping),
    products: lines.map((l) => ({ product_id: l.productId, ...(l.variantId ? { variant_id: l.variantId } : {}), quantity: l.quantity, price: egpNumber(l.price) })),
    ref: refOf(edit),
    ...(couponCode ? { coupon_codes: [couponCode] } : {}),
    // With a coupon EasyOrders works the total out itself, and our discount is taken off here after it.
    ...(manual > 0 && !couponCode ? { total_cost: egpNumber(total) } : {}),
  };
}

// ---------------------------------------------------------------- a manual order

export async function createManualOrder(user, input) {
  const before = await OrderEdit.findOne({ key: input.key }).lean();
  if (before) return outcome(before);
  if ((input.manualDiscount?.amount > 0 || input.shipping !== undefined) && !isAdmin(user)) throw forbidden('الخصم وتغيير الشحن للمدير بس.');
  if (!input.confirmWarnings) {
    const check = await customerCheck(input.customer.phone);
    if (check.blacklisted || check.open.length) throw conflict('راجع تحذير العميل الأول', 'CUSTOMER_WARNING', check);
  }
  const { lines } = await resolveLines(input.items);
  const shipping = input.shipping ?? (await shippingFor(input.customer.government));
  const manual = input.manualDiscount?.amount || 0;
  const subtotal = linesTotal(lines);
  if (manual > subtotal + shipping) throw unprocessable('الخصم أكبر من قيمة الطلب.', 'DISCOUNT_TOO_BIG');
  const total = subtotal + shipping - manual;
  const paid = input.payment === 'transfer';

  const { edit, repeated } = await openEdit(user, { kind: 'create', key: input.key, changes: [{ field: 'items', from: '', to: itemsText(lines) }, { field: 'total', from: '', to: egp(total) }] });
  if (repeated) return outcome(edit);
  const { alternativePhone, area, notes } = input.customer;
  const plan = {
    body: sourceBody(edit, { customer: input.customer, lines, shipping, total, manual, paid }),
    local: {
      channel: input.channel,
      ...Object.fromEntries(Object.entries({ 'customer.alternativePhone': alternativePhone, 'customer.area': area, 'customer.notes': notes }).filter(([, v]) => v)),
      ...(manual ? { manualDiscount: manual, manualDiscountReason: input.manualDiscount.reason || '' } : {}),
      ...(paid ? { paymentStatus: 'paid' } : {}),
    },
    manual,
    status: paid ? 'paid' : null,
  };
  await OrderEdit.updateOne({ _id: edit._id }, { $set: { plan } });
  return outcome(await run(edit._id, user));
}

// ---------------------------------------------------------------- products changed

export async function replaceOrder(user, order, plan, edit) {
  const { next } = plan;
  const c = order.customer || {};
  const customer = Object.fromEntries(CUSTOMER_FIELDS.map((f) => [f, next.customer[f] ?? c[f] ?? '']));
  const paid = next.pay === 'transfer' || next.pay === 'online';
  const wasPaid = order.paymentStatus === 'paid';
  const confirmed = next.pay === 'cod' && ['confirmed', 'paid', 'processing', 'waiting_for_pickup', 'in_delivery', 'returning_from_delivery'].includes(order.sourceStatus);
  const locked = next.pay === 'online' ? ['paymentMethod'] : [];
  const local = {
    replaces: order._id,
    'customer.alternativePhone': customer.alternativePhone,
    'customer.area': customer.area,
    'customer.notes': customer.notes,
    ...(order.channel ? { channel: order.channel } : {}),
    ...(order.isTest ? { isTest: true, testMarkedAt: order.testMarkedAt || new Date(), testMarkedBy: order.testMarkedBy || null } : {}),
    ...(order.isDemo ? { isDemo: true } : {}),
    ...(order.followUp ? { followUp: order.followUp } : {}),
    ...(order.tags?.length ? { tags: order.tags } : {}),
    ...(order.notes?.length ? { notes: order.notes } : {}),
    ...(order.session ? { session: order.session } : {}),
    ...(order.confirmationSentAt ? { confirmationSentAt: order.confirmationSentAt, confirmationSentBy: order.confirmationSentBy } : {}),
    ...(order.paymentRefId ? { paymentRefId: order.paymentRefId } : {}),
    // A fee for a visit he already caused is still owed.
    ...(order.amountAdjustments?.length ? { amountAdjustments: order.amountAdjustments } : {}),
    ...(next.manual ? { manualDiscount: next.manual, manualDiscountReason: next.reason } : {}),
    ...(next.pay === 'online' ? { paymentMethod: order.paymentMethod } : {}),
    ...(paid ? { paymentStatus: 'paid', ...(wasPaid ? { prepaidAmount: paidAmount(order) } : {}) } : {}),
  };
  await OrderEdit.updateOne(
    { _id: edit._id },
    {
      $set: {
        plan: {
          body: sourceBody(edit, { customer, lines: next.lines, shipping: next.shipping, couponCode: order.couponCode, total: next.total, manual: next.manual, paid: next.pay !== 'cod' }),
          local,
          locked,
          manual: next.manual,
          // Asked for by EasyOrders' own rules: cash starts as «pending», anything else as «pending_payment».
          status: paid ? 'paid' : confirmed ? 'confirmed' : null,
          cancelFirst: plan.cancelFirst,
        },
      },
    },
  );
  const claimed = await Order.updateOne(
    { _id: order._id, deliveryStatus: order.deliveryStatus, assignedTo: order.assignedTo ?? null, sourceStatus: order.sourceStatus, 'cod.remittance': null, replacing: null, ...revIs(order.editRev || 0) },
    { $set: { replacing: edit._id }, $inc: { editRev: 1 } },
  );
  if (!claimed.modifiedCount) {
    await OrderEdit.deleteOne({ _id: edit._id });
    throw conflict('الطلب اتغيّر وإنت بتعدله. حدّث الصفحة وراجع تاني.', 'EDIT_STALE');
  }
  return run(edit._id, user);
}

// ---------------------------------------------------------------- the work

const load = (id) => OrderEdit.findById(id).lean();
const save = (id, set) => OrderEdit.updateOne({ _id: id }, { $set: set });

const REFUSALS = {
  401: 'مفتاح ايزي اوردرز مرفوض. المدير يراجع إعداداته.',
  403: 'مفتاح ايزي اوردرز مالوش صلاحية عمل طلبات. المدير يفعّل «إنشاء الطلبات» للمفتاح.',
};
function refusalText(err) {
  if (err.kind === 'not_configured') return 'مفتاح ايزي اوردرز مش متظبط.';
  if (err.kind === 'rate_limited') return 'ايزي اوردرز عليه ضغط دلوقتي. حاول بعد دقيقة.';
  if (REFUSALS[err.status]) return REFUSALS[err.status];
  const fields = (err.fields || []).map((f) => `${f.field}: ${f.message}`).join('، ');
  if (/coupon/i.test(fields + err.message)) return 'ايزي اوردرز رفض الكوبون. شيل الكوبون بعمل طلب جديد، أو راجع الكوبون.';
  if (/stock|quantity/i.test(fields + err.message)) return 'المقاس خلص من الموقع دلوقتي. اختار مقاس تاني.';
  return `ايزي اوردرز رفض الطلب${fields ? ` (${fields.slice(0, 200)})` : ''}. ما اتغيرش حاجة.`;
}

/** The order may exist although no answer came: it carries our `ref`, and the poll (or a webhook) stores it. */
const findCreated = (edit) => Order.findOne({ sourceRef: refOf(edit) }).select('easyOrdersId').lean();

/** Sending again is safe only after the poll has looked at the newest orders since the last try and did not find it. */
async function safeToResend(edit) {
  const state = await IntegrationState.findOne({ key: 'easyorders_poll' }).select('lastOkAt').lean();
  return Boolean(state?.lastOkAt) && state.lastOkAt.getTime() > edit.triedAt.getTime() + 60_000;
}

/**
 * Do whatever is left. Every step can be repeated. Returns the row; still
 * «running» means EasyOrders did not answer clearly and the cron goes on.
 */
async function run(editId, user = null) {
  let edit = await load(editId);
  const { plan } = edit;
  const old = edit.order && edit.kind === 'replace' ? await Order.findById(edit.order).lean() : null;

  // 1. The new order needs units that the old one holds: cancel it first.
  if (plan.cancelFirst && !edit.cancelledFirst && !edit.easyOrdersId) {
    const op = await pushStatus(old, 'canceled', `edit:${edit._id}:canceled`, user);
    if (op?.state === 'failed') return fail(edit, 'ايزي اوردرز رفض إلغاء الطلب القديم. ما اتغيرش حاجة.');
    if (op?.state !== 'succeeded') return release(edit);
    await save(edit._id, { cancelledFirst: true });
    edit = await load(editId);
  }

  // 2. Create, once.
  if (!edit.easyOrdersId) {
    let id = edit.triedAt ? (await findCreated(edit))?.easyOrdersId : null;
    if (!id) {
      if (edit.triedAt && !(await safeToResend(edit))) return release(edit);
      await save(edit._id, { triedAt: new Date() });
      try {
        id = String((await createOrder(plan.body)).id || '');
      } catch (err) {
        if (!(err instanceof EasyOrdersError) || err.ambiguous) {
          logger.warn('EasyOrders gave no clear answer to a new order', { edit: String(edit._id), error: err.message });
          return release(edit);
        }
        return fail(edit, refusalText(err));
      }
      if (!id) return release(edit);
    }
    await save(edit._id, { easyOrdersId: id });
    edit = await load(editId);
  }

  // 3. Store it, with what only we know.
  let created;
  try {
    ({ order: created } = await upsertOrderFromSource(normalizeEasyOrdersOrder(await getOrder(edit.easyOrdersId)), { via: 'staff' }));
  } catch (err) {
    logger.warn('Could not read the new order', { edit: String(edit._id), error: err.message });
    return release(edit);
  }
  const local = { ...plan.local };
  const locked = [...(plan.locked || [])];
  if (plan.manual > 0 && created.couponCode && !created.manualDiscount) {
    Object.assign(local, { discount: created.discount + plan.manual, totalAmount: Math.max(0, created.totalAmount - plan.manual) });
    locked.push('discount', 'totalAmount');
  }
  if (local.paymentStatus === 'paid' && local.prepaidAmount === undefined) local.prepaidAmount = local.totalAmount ?? created.totalAmount;
  if (!edit.newOrder) {
    await Order.updateOne({ _id: created._id }, { $set: { ...local, ...(locked.length ? { localFields: locked } : {}) } });
  }
  const fresh = await Order.findById(created._id).lean();
  await refreshCodExpectation(fresh);
  await settleEditedMoney(fresh._id);
  await save(edit._id, { newOrder: fresh._id, ...(edit.kind === 'create' ? { order: fresh._id } : {}) });

  // 4. The old one is over.
  if (old) await closeOld(old, fresh, edit, user);

  // 5. The new one goes on from where the old one was.
  if (plan.status && fresh.sourceStatus !== plan.status) await pushStatus(fresh, plan.status, `edit:${edit._id}:${plan.status}`, user, edit.kind === 'create' ? 'status' : 'none');
  if (old && tellsCustomer(edit.changes)) await queueEditEmail(fresh, edit);
  const finished = await OrderEdit.updateOne({ _id: edit._id, state: 'running' }, { $set: { state: 'done', lockedUntil: null }, $unset: { plan: 1, error: 1 } });
  if (finished.modifiedCount) {
    await recordEvent({ order: fresh._id, type: old ? 'order_replaced' : 'order_written', actor: actorOf(edit), metadata: { edit: edit._id, ...(old ? { instead: orderLabelNumber(old) } : {}) } });
    if (edit.kind === 'create') await tellManualOrder(fresh, edit);
  }
  return load(editId);
}

/** The administrator hears of an order a teammate wrote; nobody hears of his own. */
async function tellManualOrder(order, edit) {
  const users = (await admins()).filter((a) => String(a._id) !== String(edit.by));
  if (!users.length) return;
  const number = orderLabelNumber(order);
  await tell({ users, type: 'manual_order', data: { number }, message: `${edit.byName || 'موظف'} كتب طلب يدوي رقم ${number}`, key: `manual_order:${order._id}`, order: order._id, url: `/admin/orders/${order._id}`, silent: Boolean(order.isTest) });
}

const actorOf = (edit) => (edit.by ? { kind: 'user', user: edit.by, name: edit.byName } : SYSTEM_ACTOR);

async function closeOld(old, fresh, edit, user) {
  const now = new Date();
  const closed = await Order.findOneAndUpdate(
    { _id: old._id, replacedBy: null, deliveryStatus: { $in: [...EDITABLE_DELIVERY, 'cancelled'] } },
    {
      $set: { deliveryStatus: 'cancelled', replacedBy: fresh._id, cancellation: { reason: `اتعمل بداله طلب ${orderLabelNumber(fresh)}`, by: edit.by, at: now, source: 'admin' } },
      $unset: { replacing: 1, courierEdit: 1, refundDue: 1 },
    },
  ).lean();
  if (closed) {
    await recordEvent({ order: old._id, type: 'order_cancelled', actor: actorOf(edit), previous: { deliveryStatus: old.deliveryStatus }, next: { deliveryStatus: 'cancelled' }, reason: `اتعمل بداله طلب ${orderLabelNumber(fresh)}` });
    await closeMatter({ order: old._id });
    await stopCourier(old, { cancelled: true, number: orderLabelNumber(old), message: `تم إلغاء الطلب (${orderLabelNumber(old)}). لا تقم بتسليمه.` });
  }
  if (!edit.cancelledFirst) await pushStatus(old, 'canceled', `edit:${edit._id}:canceled`, user);
}

/** Not finished: let the cron take it from here. */
async function release(edit) {
  await save(edit._id, { lockedUntil: new Date(Date.now() + LEASE_MS) });
  return load(edit._id);
}

/** EasyOrders said no: everything goes back as it was. */
async function fail(edit, error) {
  await OrderEdit.updateOne({ _id: edit._id }, { $set: { state: 'failed', error, lockedUntil: null }, $unset: { plan: 1 } });
  if (edit.kind === 'replace') {
    const old = await Order.findByIdAndUpdate(edit.order, { $unset: { replacing: 1 } }, { returnDocument: 'after' }).lean();
    if (edit.cancelledFirst) {
      // «canceled» goes back through «confirmed»; the queue keeps trying if EasyOrders is not answering.
      await pushStatus(old, 'confirmed', `edit:${edit._id}:back`);
      if (edit.oldStatus && edit.oldStatus !== 'confirmed') await pushStatus(old, edit.oldStatus, `edit:${edit._id}:back2`);
    }
  }
  return load(edit._id);
}

/** Cron: finish what a request left half way. */
export async function resumeEdits({ limit = 5 } = {}) {
  const result = { finished: 0, failed: 0, waiting: 0 };
  for (let i = 0; i < limit; i += 1) {
    const now = new Date();
    const edit = await OrderEdit.findOneAndUpdate(
      { state: 'running', lockedUntil: { $lte: now } },
      { $set: { lockedUntil: new Date(now.getTime() + LEASE_MS) } },
      { sort: { lockedUntil: 1 }, returnDocument: 'after' },
    ).lean();
    if (!edit) break;
    const after = edit.plan ? await run(edit._id) : await tidy(edit);
    if (after?.state === 'done') result.finished += 1;
    else if (after?.state === 'running') result.waiting += 1;
    else result.failed += 1;
    if (after?.state === 'failed' && edit.by) {
      const order = edit.order ? await Order.findById(edit.order).select('easyOrdersId easyOrdersShortId').lean() : null;
      await tell({ users: [{ _id: edit.by }], type: 'edit_failed', data: { number: order ? orderLabelNumber(order) : '' }, message: after.error, key: `edit_failed:${edit._id}`, order: edit.order, url: order ? `/admin/orders/${order._id}` : '/admin/orders/new' });
    }
  }
  return result;
}

/** A request that stopped before it had a plan. A saved edit is marked saved; one that never happened leaves no trace. */
async function tidy(edit) {
  const happened = edit.kind === 'edit' && (await Order.exists({ _id: edit.order, updatedAt: { $gte: edit.createdAt }, editRev: { $gt: 0 } }));
  if (happened) await save(edit._id, { state: 'done', lockedUntil: null });
  else await OrderEdit.deleteOne({ _id: edit._id });
  return { state: 'done' };
}
