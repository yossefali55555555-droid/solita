import { CHANNELS, EDIT_FIELDS } from '../constants/orderEdit.js';
import mongoose from 'mongoose';
import { DELIVERY_STATUS_AR } from '../constants/activity.js';
import { FOLLOW_UP_POPULATE } from './followUpService.js';
import { notifyColleagueEdit } from './notificationService.js';
import { BlacklistEntry, CashRemittance, Complaint, CourierVisit, CouponAssignment, CustomerScore, DeliveryReview, Exchange, ExchangeRequest, Expense, Founder, MissedOrder, Order, OrderRating, OrderTag, StorefrontCart, User } from '../models/index.js';
import { MANUAL_REASONS } from '../constants/stock.js';
import { APPROVAL_KINDS, COMPLAINT_SOURCES } from '../constants/complaints.js';
import { SiteSettings } from '../models/index.js';
import { mergeWithDefaults } from '../validators/siteSettings.js';
import { parseParcelCode } from './labelService.js';
import { parseExchangeCode } from './exchangeService.js';
import { raiseAlert } from './alertService.js';
import { cairoDate, recordActivity } from './activityService.js';
import { logger } from '../utils/logger.js';

/**
 * One descriptor per state-changing staff route: it turns the request (and,
 * for edits, the state loaded BEFORE the handler ran) into one readable
 * Arabic line (SPEC (ز)). The permission middleware calls `attachActivityLog`
 * after a request passes the checks; the line is written, awaited, before
 * the reply leaves (a serverless function may freeze right after replying).
 *
 * Wording: a neutral verbal noun, never a gendered verb, and never a phone
 * number (recordActivity also scrubs anything number-like).
 *
 * A route without a descriptor still gets a generic line, and the
 * route-permission test fails, so a new route cannot go unlogged.
 */

const q = (x) => `«${x}»`;
const egp = (minor) => `${(Number(minor || 0) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })} ج.م`;
const day = (d) => (d ? cairoDate(d) : 'بلا تاريخ');
const st = (v) => DELIVERY_STATUS_AR[v] || v || '—';
const num = (o) => (o ? String(o.easyOrdersShortId ?? o.easyOrdersId ?? '؟') : '؟');
const oid = (v) => (v && mongoose.isValidObjectId(v) ? String(v) : null);
const cut = (s, n = 120) => (String(s || '').length > n ? `${String(s).slice(0, n)}…` : String(s || ''));
const valid = (req) => req.valid?.body ?? req.body ?? {};
const withReason = (text, reason) => (reason ? `${text} (السبب: ${cut(reason)})` : text);

const EXPENSE_AR = { purchases: 'بضاعة', shipping: 'شحن', ads: 'إعلانات', salaries: 'رواتب', rent: 'إيجار', packaging: 'تغليف', utilities: 'مرافق', other: 'أخرى' };
const BULK_AR = { mark_test: 'تعليم كتجريبي', unmark_test: 'إلغاء التعليم كتجريبي', hide: 'إخفاء من اللوحة', unassign: 'إلغاء الإسناد', assign: 'إسناد إلى مندوب', cancel: 'إلغاء', reopen: 'إعادة فتح', tag: 'إضافة علامة', untag: 'إزالة علامة', follow: 'تحديد مسؤول المتابعة' };

async function pre(model, id, select, populate) {
  const v = oid(id);
  if (!v) return null;
  let query = model.findById(v).select(select);
  if (populate) query = query.populate(populate.path, populate.select);
  return query.lean();
}
const loadOrder = (req) => pre(Order, req.params.id, 'easyOrdersShortId easyOrdersId customer.name deliveryStatus isTest', null);
const orderT = (o, req) => ({ type: 'order', id: o?._id || req.params.id, label: `طلب ${num(o)}` });

const D = {};
const on = (key, d) => {
  D[key] = d;
};

// ---------------------------------------------------------------- couriers
on('POST /couriers', { action: 'courier.created', describe: ({ body }) => ({ sentence: `إنشاء حساب المندوب ${q(body.name)}`, targets: [{ type: 'courier', label: body.name }] }) });
on('PATCH /couriers/:id', {
  action: 'courier.updated',
  load: (req) => pre(User, req.params.id, 'name email'),
  describe: ({ body, pre: p, req }) => {
    const fields = [body.name !== undefined && 'الاسم', body.phone !== undefined && 'رقم الهاتف', body.email !== undefined && 'البريد'].filter(Boolean);
    const nameChange = body.name !== undefined && p?.name !== body.name;
    return {
      sentence: `تعديل بيانات المندوب ${q(p?.name || '؟')} (${fields.join('، ')})${nameChange ? ` — الاسم من ${q(p?.name)} إلى ${q(body.name)}` : ''}`,
      targets: [{ type: 'courier', id: req.params.id, label: p?.name }],
      before: nameChange ? { name: p?.name } : undefined,
      after: nameChange ? { name: body.name } : undefined,
    };
  },
});
on('PATCH /couriers/:id/active', {
  action: 'courier.active_changed',
  load: (req) => pre(User, req.params.id, 'name isActive'),
  describe: ({ body, pre: p, req }) => ({
    sentence: `${body.isActive ? 'تفعيل' : 'إيقاف'} حساب المندوب ${q(p?.name || '؟')}`,
    targets: [{ type: 'courier', id: req.params.id, label: p?.name }],
    before: { isActive: p?.isActive },
    after: { isActive: body.isActive },
  }),
});
on('POST /couriers/:id/password', {
  action: 'auth.courier_password_reset',
  severity: 'security',
  load: (req) => pre(User, req.params.id, 'name'),
  describe: ({ pre: p, req }) => ({ sentence: `إعادة تعيين كلمة سر المندوب ${q(p?.name || '؟')}`, targets: [{ type: 'courier', id: req.params.id, label: p?.name }] }),
});

// ---------------------------------------------------------------- orders
const NOBODY = 'بلا مسؤول';
const tagNames = (o) => (o?.tags || []).map((t) => t?.name).filter(Boolean);
const loadFollowUp = (req) => Order.findById(oid(req.params.id)).select('easyOrdersShortId easyOrdersId followUp tags').populate(FOLLOW_UP_POPULATE).lean();
/** Each order of a bulk action had its own value before it. */
const BULK_WAS = {
  assign: (o) => o.assignedTo?.name || 'غير معيّن',
  unassign: (o) => o.assignedTo?.name || 'غير معيّن',
  cancel: (o) => st(o.deliveryStatus),
  reopen: (o) => st(o.deliveryStatus),
  tag: (o) => tagNames(o).join('، ') || 'بلا علامات',
  untag: (o) => tagNames(o).join('، ') || 'بلا علامات',
  follow: (o) => o.followUp?.owner?.name || NOBODY,
};
const listNumbers = (orders, max = 20) => `${orders.slice(0, max).map(num).join('، ')}${orders.length > max ? ` و${orders.length - max} غيرها` : ''}`;
on('POST /orders/bulk', {
  action: 'order.bulk',
  load: (req) =>
    Order.find({ _id: { $in: (valid(req).ids || []).filter(oid) } })
      .select('easyOrdersShortId easyOrdersId deliveryStatus assignedTo followUp tags')
      .populate([{ path: 'assignedTo', select: 'name' }, ...FOLLOW_UP_POPULATE])
      .lean(),
  describe: async ({ body, pre: orders, result }) => {
    const ok = new Set(result?.doneIds || []);
    const done = (orders || []).filter((o) => ok.has(String(o._id)));
    if (!done.length) return null; // nothing was changed
    let to = null;
    if (body.action === 'assign') to = (await pre(User, body.courierId, 'name'))?.name;
    else if (body.action === 'follow') to = body.ownerId ? (await pre(User, body.ownerId, 'name'))?.name : NOBODY;
    else if (body.tagId) to = (await pre(OrderTag, body.tagId, 'name'))?.name;
    const what = `${BULK_AR[body.action] || body.action}${to ? ` ${q(to)}` : ''}`;
    return {
      sentence: withReason(`${what} لـ ${done.length} طلب: ${listNumbers(done)}`, body.reason),
      notice: what,
      targets: done.map((o) => ({ ...orderT(o), from: BULK_WAS[body.action]?.(o) })),
      after: { action: body.action, count: done.length, ...(to ? { to } : {}) },
    };
  },
});
on('PATCH /orders/:id/tags', {
  action: 'order.tags_changed',
  load: loadFollowUp,
  describe: async ({ body, pre: p, req, result }) => {
    const names = async (ids) => (ids?.length ? (await OrderTag.find({ _id: { $in: ids } }).select('name').lean()).map((t) => q(t.name)).join('، ') : '');
    const [added, removed] = await Promise.all([names(body.add), names(body.remove)]);
    const what = [added && `إضافة علامة ${added}`, removed && `إزالة علامة ${removed}`].filter(Boolean).join('، ');
    return { sentence: `${what} (الطلب ${num(p)})`, notice: what, targets: [orderT(p, req)], before: { tags: tagNames(p) }, after: { tags: tagNames(result) } };
  },
});
on('PATCH /orders/:id/follow-up', {
  action: 'order.follow_up_changed',
  load: loadFollowUp,
  describe: ({ body, pre: p, req, result }) => {
    const was = p?.followUp?.owner?.name || null;
    const now = result?.followUp?.owner?.name || null;
    const parts = [];
    const before = {};
    const after = {};
    if (body.owner !== undefined && was !== now) {
      if (!now) parts.push(`ترك متابعة الطلب ${num(p)}`);
      else if (String(body.owner) === String(req.user._id)) parts.push(`استلام متابعة الطلب ${num(p)}${was ? ` من ${q(was)}` : ''}`);
      else parts.push(`تحويل متابعة الطلب ${num(p)}${was ? ` من ${q(was)}` : ''} إلى ${q(now)}`);
      before.owner = was || NOBODY;
      after.owner = now || NOBODY;
    }
    const wasDone = Boolean(p?.followUp?.done);
    // A new responsible person always starts open; saying so on every transfer is noise.
    if (!parts.length && Boolean(result?.followUp?.done) !== wasDone) {
      parts.push(`متابعة الطلب ${num(p)} من ${q(wasDone ? 'خلص' : 'مفتوح')} إلى ${q(wasDone ? 'مفتوح' : 'خلص')}`);
      before.done = wasDone;
      after.done = !wasDone;
    }
    if (!parts.length) return null; // already so
    return { sentence: parts.join('، '), targets: [orderT(p, req)], before, after };
  },
});
const tagT = (t, id) => [{ type: 'setting', id: t?._id || id, label: t?.name }];
on('POST /order-tags', { action: 'settings.order_tag_created', describe: ({ body, result }) => ({ sentence: `إنشاء علامة طلبات ${q(body.name)}`, targets: tagT(result?.tag) }) });
on('PATCH /order-tags/:id', {
  action: 'settings.order_tag_updated',
  load: (req) => pre(OrderTag, req.params.id, 'name color archivedAt'),
  describe: ({ body, pre: p, req }) => {
    const parts = [body.name !== undefined && body.name !== p?.name && `الاسم إلى ${q(body.name)}`, body.color !== undefined && body.color !== p?.color && 'اللون', body.archived !== undefined && (body.archived ? 'أرشفة' : 'إرجاع من الأرشيف')].filter(Boolean);
    return { sentence: `تعديل علامة الطلبات ${q(p?.name || '؟')}: ${parts.join('، ') || 'بلا تغيير'}`, targets: tagT(p, req.params.id), before: { name: p?.name, color: p?.color }, after: { ...body } };
  },
});
on('POST /orders/:id/notes', {
  action: 'order.note_added',
  load: loadOrder,
  describe: ({ body, pre: p, req }) => ({ sentence: `إضافة ملاحظة ${body.type === 'public' ? 'ظاهرة للعميل' : 'داخلية'} على الطلب ${num(p)}: ${q(cut(body.text, 80))}`, notice: `إضافة ملاحظة ${body.type === 'public' ? 'ظاهرة للعميل' : 'داخلية'}`, targets: [orderT(p, req)] }),
});
on('POST /orders/:id/notes/:noteId/retry', { action: 'order.note_retried', load: loadOrder, describe: ({ pre: p, req }) => ({ sentence: `إعادة محاولة إرسال ملاحظة الطلب ${num(p)} إلى EasyOrders`, targets: [orderT(p, req)] }) });
on('POST /orders/:id/test', {
  action: 'order.test_flag',
  severity: 'danger',
  load: loadOrder,
  describe: ({ body, pre: p, req }) => ({ sentence: `${body.isTest ? 'تعليم' : 'إلغاء تعليم'} الطلب ${num(p)} كطلب تجريبي`, targets: [orderT(p, req)], before: { isTest: Boolean(p?.isTest) }, after: { isTest: body.isTest } }),
});
on('POST /orders/clear', { action: 'order.cleared', severity: 'danger', describe: ({ result }) => ({ sentence: `إخفاء الطلبات الظاهرة من اللوحة (${result?.cleared ?? 0} طلب)`, after: { count: result?.cleared ?? 0 } }) });
on('POST /orders/restore-cleared', { action: 'order.restored', severity: 'danger', describe: ({ result }) => ({ sentence: `استرجاع الطلبات المخفية إلى اللوحة (${result?.restored ?? 0} طلب)`, after: { count: result?.restored ?? 0 } }) });
on('PATCH /orders/:id/assignment', {
  action: 'order.assigned',
  load: async (req) => ({ order: await pre(Order, req.params.id, 'easyOrdersShortId easyOrdersId assignedTo', { path: 'assignedTo', select: 'name' }) }),
  describe: async ({ body, pre: p, req }) => {
    const o = p?.order;
    const target = body.courierId ? await pre(User, body.courierId, 'name') : null;
    const was = o?.assignedTo?.name;
    let sentence;
    if (!body.courierId) sentence = `إلغاء إسناد الطلب ${num(o)}${was ? ` من المندوب ${q(was)}` : ''}`;
    else if (was) sentence = `إعادة إسناد الطلب ${num(o)} من المندوب ${q(was)} إلى ${q(target?.name || '؟')}`;
    else sentence = `إسناد الطلب ${num(o)} إلى المندوب ${q(target?.name || '؟')}`;
    return { sentence, targets: [orderT(o, req)], before: { courier: was || null }, after: { courier: target?.name || null } };
  },
});
on('PATCH /orders/:id/status', {
  action: 'order.status_changed',
  // Frequent and already in the order timeline: kept 90 days, not a year (shows in the log, no alert).
  severity: 'normal',
  load: loadOrder,
  describe: ({ body, pre: p, req, result }) => {
    // Feature 1b: a reopen of a cancelled order waits for EasyOrders (or is refused by it).
    let sentence = `تغيير حالة الطلب ${num(p)} من ${q(st(p?.deliveryStatus))} إلى ${q(st(body.status))}`;
    if (result?.reopen === 'pending') sentence = `طلب إعادة فتح الطلب ${num(p)} (بانتظار موافقة EasyOrders على «تم التأكيد»)`;
    else if (result?.reopen === 'failed') sentence = `محاولة إعادة فتح الطلب ${num(p)} رفضها EasyOrders، وبقي ${q(st(p?.deliveryStatus))}`;
    const after = result?.reopen === 'failed' ? p?.deliveryStatus : result?.reopen === 'pending' ? 'reopen_pending' : body.status;
    return { sentence: withReason(sentence, body.reason), targets: [orderT(p, req)], before: { status: p?.deliveryStatus }, after: { status: after } };
  },
});
// Feature 1b: our stage before the courier (= the EasyOrders status sent).
const STAGE_AR = { pending: 'بانتظار التأكيد', confirmed: 'تم التأكيد', processing: 'قيد التجهيز', waiting_for_pickup: 'جاهز للشحن', paid: 'مدفوع', canceled: 'ملغي في EasyOrders' };
const stage = (v) => STAGE_AR[v] || v || '—';
on('PATCH /orders/:id/stage', {
  action: 'order.stage_changed',
  severity: 'normal',
  load: (req) => pre(Order, req.params.id, 'easyOrdersShortId easyOrdersId sourceStatus', null),
  describe: ({ body, pre: p, req }) => ({
    sentence: `تغيير مرحلة الطلب ${num(p)} من ${q(stage(p?.sourceStatus))} إلى ${q(stage(body.stage))}`,
    targets: [orderT(p, req)],
    before: { stage: p?.sourceStatus },
    after: { stage: body.stage },
  }),
});
on('POST /orders/:id/cancel-request/dismiss', { action: 'order.cancel_request_dismissed', load: loadOrder, describe: ({ pre: p, req }) => ({ sentence: `إغلاق طلب إلغاء العميل للطلب ${num(p)} دون إلغائه`, targets: [orderT(p, req)] }) });
on('POST /orders/:id/conflict/acknowledge', { action: 'order.conflict_acknowledged', load: loadOrder, describe: ({ pre: p, req }) => ({ sentence: `اعتماد تغيير البيانات الواصل من EasyOrders للطلب ${num(p)}`, targets: [orderT(p, req)] }) });

// ---------------------------------------------------------------- delivery reviews, returns, labels
const loadReviewOrder = async (req) => {
  const review = await pre(DeliveryReview, req.params.id, 'order');
  return { order: review?.order ? await pre(Order, review.order, 'easyOrdersShortId easyOrdersId deliveryStatus') : null };
};
on('POST /delivery-reviews/:id/approve', { action: 'delivery.review_approved', load: loadReviewOrder, describe: ({ pre: p }) => ({ sentence: `اعتماد تقرير تسليم الطلب ${num(p?.order)}`, targets: p?.order ? [orderT(p.order, {})] : [] }) });
on('POST /delivery-reviews/:id/reject', { action: 'delivery.review_rejected', load: loadReviewOrder, describe: ({ body, pre: p }) => ({ sentence: withReason(`رفض تقرير تسليم الطلب ${num(p?.order)}`, body.reason), targets: p?.order ? [orderT(p.order, {})] : [] }) });
on('POST /orders/:id/return', {
  action: 'delivery.return_confirmed',
  load: loadOrder,
  describe: ({ pre: p, req, body }) => ({ sentence: withReason(`تأكيد مرتجع الطلب ${num(p)}`, body.reason), targets: [orderT(p, req)], before: { status: p?.deliveryStatus }, after: { status: 'returned' } }),
});
on('POST /labels/print', { action: 'delivery.labels_printed', describe: ({ body }) => ({ sentence: `طباعة بوليصة لعدد ${body.orderIds?.length ?? 0} طلب` }) });
on('POST /returns/scan', {
  action: 'delivery.parcel_scanned',
  describe: async ({ body }) => {
    const x = parseExchangeCode(body.code);
    if (x) return { sentence: `مسح ملصق ${x.type}${x.n} راجع بالمخزن (استبدال الطلب ${x.number})` };
    const parsed = parseParcelCode(body.code);
    return { sentence: parsed ? `مسح طرد راجع بالمخزن للطلب ${parsed.number} (طرد ${parsed.n} من ${parsed.total})` : 'مسح طرد راجع بالمخزن' };
  },
});

// ---------------------------------------------------------------- feature 2: courier fees, refunds, blacklist
const loadCourierName = (req) => pre(User, req.params.id, 'name');
on('PATCH /cash/courier-fees', {
  action: 'cash.courier_fees_changed',
  severity: 'danger',
  describe: ({ body }) => ({
    sentence: ['تعديل أجور المناديب:', body.visitFee !== undefined && `أجر الزيارة ${egp(body.visitFee)}`, body.freeShippingFee !== undefined && `رسوم الشحن الإضافية للطلب المجاني ${egp(body.freeShippingFee)}`].filter(Boolean).join(' '),
    after: { visitFee: body.visitFee, freeShippingFee: body.freeShippingFee },
  }),
});
on('POST /couriers/:id/payouts', {
  action: 'cash.courier_paid',
  severity: 'danger',
  load: loadCourierName,
  describe: ({ body, pre: p, req }) => ({ sentence: withReason(`تسجيل دفع ${egp(body.amount)} للمندوب ${q(p?.name || '؟')}`, body.note), targets: [{ type: 'courier', id: req.params.id, label: p?.name }], after: { amount: body.amount } }),
});
on('POST /courier-visits/:id/void', {
  action: 'cash.visit_voided',
  severity: 'danger',
  load: async (req) => {
    const v = await pre(CourierVisit, req.params.id, 'courier order fee', null);
    return v ? { v, courier: await pre(User, v.courier, 'name'), order: await pre(Order, v.order, 'easyOrdersShortId easyOrdersId') } : null;
  },
  describe: ({ body, pre: p }) => ({ sentence: withReason(`إلغاء أجر زيارة المندوب ${q(p?.courier?.name || '؟')} للطلب ${num(p?.order)} (${egp(p?.v?.fee)})`, body.reason), targets: p?.order ? [orderT(p.order, {})] : [] }),
});
on('POST /orders/:id/no-show-fee', { action: 'order.no_show_fee', severity: 'danger', load: loadOrder, describe: ({ pre: p, req, result }) => ({ sentence: `تطبيق رسوم الغياب على الطلب ${num(p)} (+${egp(result?.fee)})`, targets: [orderT(p, req)], after: { fee: result?.fee } }) });
on('POST /orders/:id/refund-done', { action: 'order.refund_done', severity: 'danger', load: loadOrder, describe: ({ body, pre: p, req }) => ({ sentence: withReason(`تسجيل رد المبلغ لعميل الطلب ${num(p)}`, body.note), targets: [orderT(p, req)] }) });
// Phase 4. A number or an email never appears: only that it changed.
const EDIT_HIDDEN = ['phone', 'alternativePhone', 'email'];
const editWords = (changes) => changes.map((c) => (EDIT_HIDDEN.includes(c.field) || !c.to ? EDIT_FIELDS[c.field] : `${EDIT_FIELDS[c.field]} من ${q(cut(c.from || '—', 90))} إلى ${q(cut(c.to, 90))}`)).join('، ');
const editState = (changes, side) => Object.fromEntries(changes.filter((c) => !EDIT_HIDDEN.includes(c.field)).map((c) => [c.field, cut(c[side])]));
const MONEY_EDITS = ['items', 'discount', 'payment', 'shipping'];
const describeEdit = ({ result, pre: p, req }) => {
  if (result.state === 'failed') return { sentence: `محاولة تعديل الطلب ${num(p)} لم تكتمل`, targets: [orderT(p, req)] };
  const names = result.changes.map((c) => EDIT_FIELDS[c.field]).join('، ');
  const moved = result.oldNumber && result.oldNumber !== result.number ? `، والرقم الجديد ${result.number}` : '';
  return {
    sentence: `تعديل الطلب ${num(p)}${moved}: ${editWords(result.changes)}`,
    notice: `تعديل (${names})`,
    severity: result.changes.some((c) => MONEY_EDITS.includes(c.field)) ? 'danger' : 'normal',
    targets: [orderT(p, req), ...(moved ? [{ type: 'order', id: result.orderId, label: `طلب ${result.number}` }] : [])],
    before: editState(result.changes, 'from'),
    after: editState(result.changes, 'to'),
  };
};
on('POST /orders/:id/edit', { action: 'order.edited', load: loadOrder, describe: describeEdit });
on('POST /orders/:id/replace', { action: 'order.products_edited', load: loadOrder, describe: describeEdit });
on('POST /orders/:id/edit/preview', { action: 'order.edited', describe: () => null });
on('POST /orders/customer-check', { action: 'order.created', describe: () => null });
on('POST /orders/:id/edit-request/reject', { action: 'order.edit_request_rejected', load: loadOrder, describe: ({ body, pre: p, req }) => ({ sentence: withReason(`رفض طلب التعديل من عميل الطلب ${num(p)}`, body.answer), targets: [orderT(p, req)] }) });
on('POST /orders', {
  action: 'order.created',
  describe: ({ body, result }) =>
    result.state === 'failed'
      ? null
      : {
          sentence: `كتابة طلب جديد${result.number ? ` رقم ${result.number}` : ''} (المصدر: ${CHANNELS[body.channel]}): ${cut(result.changes.map((c) => c.to).join('، '), 200)}${body.payment === 'transfer' ? '، مدفوع تحويل' : ''}`,
          severity: body.payment === 'transfer' || body.manualDiscount?.amount ? 'danger' : 'normal',
          targets: result.orderId ? [{ type: 'order', id: result.orderId, label: `طلب ${result.number}` }] : [],
        },
});
// phase 5
const units = (n) => `${n > 0 ? 'زيادة' : 'نقص'} ${Math.abs(n)}`;
on('POST /stock/adjust', { action: 'stock.adjusted', describe: ({ body, result }) => ({ sentence: withReason(`تعديل المخزون: ${units(body.delta)} في ${result?.move?.text || 'منتج'}`, [MANUAL_REASONS[body.reason], body.note].filter(Boolean).join('، ')), before: { units: result?.move?.before }, after: { units: result?.move?.after } }) });
on('POST /stock/moves/:id/settle', { action: 'stock.move_settled', describe: ({ body, result }) => ({ sentence: `${body.done ? 'تأكيد إن المخزون مظبوط' : 'إعادة محاولة تعديل المخزون'}: ${result?.move?.text || 'منتج'}` }) });
on('POST /returns/:id/stock-check', { action: 'stock.return_checked', load: loadOrder, describe: ({ pre: p, req, result }) => ({ sentence: `فحص مرتجع الطلب ${num(p)}: ${result?.good ?? 0} سليم و${result?.damaged ?? 0} تالف`, targets: [orderT(p, req)] }) });
const PRODUCT_AR = { name: 'الاسم', price: 'السعر', sale: 'سعر العرض', sku: 'الكود', hidden: 'الظهور', addSizes: 'مقاسات جديدة' };
const productValue = (f, v) => (f === 'hidden' ? (v ? 'مخفي' : 'ظاهر') : f === 'addSizes' ? (v || []).join('، ') : f === 'price' || f === 'sale' ? (v ? egp(v) : 'من غير') : cut(v));
const productState = (values) => Object.fromEntries(Object.entries(values).filter(([f]) => PRODUCT_AR[f]).map(([f, v]) => [PRODUCT_AR[f], productValue(f, v)]));
on('POST /products/images', { action: 'product.image_uploaded', describe: () => null });
on('POST /products', {
  action: 'product.created',
  describe: ({ body, result }) => ({
    sentence: `إنشاء منتج جديد مخفي: ${q(cut(body.name))}${result?.status === 'unsure' ? ' (مش مؤكد، محتاج مراجعة على ايزي اوردرز)' : ''}`,
    severity: 'danger',
    after: { السعر: egp(body.price), ...(body.sale ? { 'سعر العرض': egp(body.sale) } : {}), الكود: body.sku, ...(body.sizes.length ? { المقاسات: body.sizes.map((s) => `${s.size} (${s.quantity})`).join('، ') } : { الكمية: body.quantity }) },
  }),
});
on('POST /products/:id/save', {
  action: 'product.edited',
  describe: ({ body, result }) => {
    const { hidden, ...rest } = body.to;
    const name = q(cut(result?.product?.name || body.to.name || body.from.name || 'منتج'));
    const what = [hidden === undefined ? null : hidden ? 'إخفاء من الموقع' : 'إظهار على الموقع', Object.keys(rest).length ? `تعديل ${Object.keys(rest).map((f) => PRODUCT_AR[f]).join(' و')}` : null].filter(Boolean).join('، و');
    return { sentence: `${what}: ${name}${result?.status === 'unsure' ? ' (محتاج مراجعة على ايزي اوردرز)' : ''}`, severity: rest.price !== undefined || rest.sale !== undefined || hidden !== undefined ? 'danger' : 'normal', before: productState(body.from), after: productState(body.to) };
  },
});
on('PATCH /shipping-fees', { action: 'settings.shipping_fees_changed', describe: ({ body }) => ({ sentence: `تعديل أسعار الشحن (${body.fees.filter((f) => f.fee !== null).length} محافظة)`, after: Object.fromEntries(body.fees.filter((f) => f.fee !== null).map((f) => [f.government, egp(f.fee)])) }) });

on('POST /blacklist/:id/remove', {
  action: 'order.blacklist_removed',
  load: async (req) => {
    const e = await pre(BlacklistEntry, req.params.id, 'order', null);
    return { order: e?.order ? await pre(Order, e.order, 'easyOrdersShortId easyOrdersId') : null };
  },
  describe: ({ body, pre: p }) => ({ sentence: withReason(`إزالة رقم عميل الطلب ${num(p?.order)} من القائمة السودا`, body.reason), targets: p?.order ? [orderT(p.order, {})] : [] }),
});

on('POST /orders/:id/wrong-item-checked', { action: 'order.wrong_item_checked', load: loadOrder, describe: ({ pre: p, req }) => ({ sentence: `مراجعة «منتج غلط» في الطلب ${num(p)} (اتراجعت)`, targets: [orderT(p, req)] }) });
on('POST /order-photos/:id/delete', { action: 'order.photos_deleted', severity: 'danger', describe: () => ({ sentence: 'حذف صورة عيب يدويًا' }) });
on('POST /order-photos/delete-older', { action: 'order.photos_deleted', severity: 'danger', describe: ({ body, result }) => ({ sentence: `حذف صور العيوب الأقدم من ${body.days} يومًا (${result?.removed ?? 0} صورة)` }) });

// ---------------------------------------------------------------- feature 2-3: exchanges and returns
const XKIND = { exchange: 'استبدال', return: 'استرجاع' };
const loadExchange = async (req) => {
  const x = await pre(Exchange, req.params.id, 'order kind amount refundAmount refund.amount', null);
  return x ? { x, order: await pre(Order, x.order, 'easyOrdersShortId easyOrdersId') } : null;
};
const exchangeRoute = (key, d, text) =>
  on(key, {
    load: loadExchange,
    ...d,
    describe: async (ctx) => {
      const { pre: p } = ctx;
      return { sentence: withReason(await text(`${XKIND[p?.x?.kind] || 'استبدال'} الطلب ${num(p?.order)}`, ctx), ctx.body.reason || ctx.body.note), targets: p?.order ? [orderT(p.order, {})] : [] };
    },
  });
on('POST /orders/:id/exchanges', {
  action: 'order.exchange_created',
  load: loadOrder,
  describe: ({ body, pre: p, req, result }) => ({
    sentence: withReason(`تسجيل ${XKIND[body.kind]} للطلب ${num(p)} (${body.pairs.length} حذاء)`, body.note),
    targets: [orderT(p, req)],
    after: { kind: body.kind, amount: result?.exchange?.amount, refundAmount: result?.exchange?.refundAmount },
  }),
});
exchangeRoute('PATCH /exchanges/:id/assignment', { action: 'order.exchange_assigned' }, async (what, { body }) => {
  const c = body.courierId ? await pre(User, body.courierId, 'name') : null;
  return body.courierId ? `إسناد ${what} إلى المندوب ${q(c?.name || '؟')}` : `إلغاء إسناد ${what}`;
});
exchangeRoute('POST /exchanges/:id/cancel', { action: 'order.exchange_cancelled' }, (what) => `إلغاء ${what}`);
exchangeRoute('POST /exchanges/:id/approve', { action: 'delivery.exchange_approved' }, (what) => `اعتماد تقرير ${what}`);
exchangeRoute('POST /exchanges/:id/reject', { action: 'delivery.exchange_rejected' }, (what) => `رفض تقرير ${what}`);
exchangeRoute('POST /exchanges/:id/inspect', { action: 'delivery.exchange_inspected' }, (what, { body }) => `معاينة حذاء راجع من ${what}${body.refundApproved === false ? ' (المبلغ لا يُرد)' : ''}`);
exchangeRoute('POST /exchanges/:id/stock-done', { action: 'order.exchange_stock_done' }, (what) => `تأكيد تعديل المخزون على الموقع بسبب ${what}`);
exchangeRoute('POST /exchanges/:id/refund-done', { action: 'order.refund_done', severity: 'danger' }, (what, { pre: p }) => `تسجيل رد ${egp(p?.x?.refund?.amount)} لعميل ${what}`);
// ---------------------------------------------------------------- feature 2-4: customers' requests
const XREASON = { size: 'المقاس', defect: 'عيب', wrong_item: 'منتج غلط', changed_mind: 'تغيير رأي', other: 'سبب آخر' };
const requestRoute = (key, action, text) =>
  on(key, {
    action,
    load: async (req) => {
      const r = await pre(ExchangeRequest, req.params.id, 'order kind reason', null);
      return r ? { r, order: await pre(Order, r.order, 'easyOrdersShortId easyOrdersId') } : null;
    },
    describe: ({ pre: p, body }) => ({ sentence: text(`طلب العميل ${XKIND[p?.r?.kind] || 'استبدال'} الطلب ${num(p?.order)}`, body, p?.r), targets: p?.order ? [orderT(p.order, {})] : [] }),
  });
requestRoute('POST /exchange-requests/:id/approve', 'order.exchange_request_approved', (what, body, r) => `الموافقة على ${what} (السبب: ${XREASON[body.reason]}${r && r.reason !== body.reason ? `، وكان ${XREASON[r.reason]}` : ''})`);
requestRoute('POST /exchange-requests/:id/reject', 'order.exchange_request_rejected', (what, body) => withReason(`رفض ${what}`, body.reason));
// ---------------------------------------------------------------- feature 3: ratings
on('POST /orders/:id/rating-link', { action: 'order.rating_link_sent', load: loadOrder, describe: ({ pre: p, req }) => ({ sentence: `تجهيز رابط تقييم التجربة لعميل الطلب ${num(p)} على واتساب`, targets: [orderT(p, req)] }) });
on('PATCH /ratings/settings', {
  action: 'settings.ratings',
  severity: 'danger',
  describe: ({ body }) => {
    const parts = [['customerRatings', 'تقييم العملاء'], ['courierScores', 'تقييم المندوبين للعملاء']].filter(([k]) => body[k] !== undefined).map(([k, text]) => `${body[k] ? 'تشغيل' : 'إيقاف'} ${text}`);
    return { sentence: parts.join('، ') || 'حفظ إعدادات التقييم بلا تغيير', targets: [{ type: 'setting', label: 'التقييمات' }], after: body };
  },
});
const CORRECTION = { edit: 'تعديل', void: 'إلغاء', restore: 'إرجاع' };
const correctionRoute = (key, model, part, action, what) =>
  on(key, {
    action,
    severity: 'danger',
    load: async (req) => {
      const r = await pre(model, req.params.id, `order ${part}`);
      return r ? { stars: r[part]?.stars, order: await pre(Order, r.order, 'easyOrdersShortId easyOrdersId') } : null;
    },
    describe: ({ body, pre: p }) => ({
      sentence: withReason(`${CORRECTION[body.action]} ${what} في الطلب ${num(p?.order)}${body.action === 'edit' ? ` من ${p?.stars ?? '؟'} إلى ${body.stars} من 5` : ` (${p?.stars ?? '؟'} من 5)`}`, body.reason),
      targets: p?.order ? [orderT(p.order, {})] : [],
      before: { stars: p?.stars },
      after: { action: body.action, stars: body.stars },
    }),
  });
correctionRoute('POST /ratings/:id/correct', OrderRating, 'courierPart', 'courier.rating_corrected', 'تقييم العميل للمندوب');
correctionRoute('POST /customer-scores/:id/correct', CustomerScore, 'score', 'order.customer_score_corrected', 'تقييم المندوب للعميل');
// ---------------------------------------------------------------- feature 4: complaints and suggestions
const complaintT = (c) => (c ? [{ type: 'complaint', id: c._id || c.id, label: c.number }] : []);
const onComplaint = (key, action, sentence) =>
  on(key, {
    action,
    load: (req) => pre(Complaint, req.params.id, 'number approvals'),
    describe: ({ body, pre: c, req }) => ({ sentence: sentence(c?.number || '؟', body, c, req), targets: complaintT(c) }),
  });
on('POST /complaints', {
  action: 'complaint.created',
  describe: ({ body, result }) => ({ sentence: `تسجيل ${body.kind === 'idea' ? 'اقتراح' : 'شكوى'} ${result?.complaint?.number || ''} نيابة عن عميل (${COMPLAINT_SOURCES[body.source]})`, targets: complaintT(result?.complaint) }),
});
on('PATCH /complaints/settings', {
  action: 'settings.complaints',
  severity: 'danger',
  describe: ({ body }) => ({ sentence: `${body.customerPage ? 'تشغيل' : 'إيقاف'} استقبال الشكاوى والمقترحات من الموقع`, targets: [{ type: 'setting', label: 'الشكاوى والمقترحات' }], after: body }),
});
onComplaint('POST /complaints/:id/messages', 'complaint.message', (no, b) => `${{ reply: 'الرد على العميل في', customer: 'تسجيل كلام العميل في', note: 'إضافة ملاحظة داخلية على' }[b.kind]} الشكوى ${no}`);
onComplaint('POST /complaints/:id/assign', 'complaint.assigned', (no) => `إسناد الشكوى ${no}`);
onComplaint('POST /complaints/:id/move', 'complaint.moved', (no, b) => `${{ solve: 'حل', close: 'إغلاق', reopen: 'إعادة فتح', review: 'مراجعة' }[b.action]} ${b.action === 'review' ? 'الاقتراح' : 'الشكوى'} ${no}`);
onComplaint('POST /complaints/:id/approvals', 'complaint.approval_asked', (no, b, _c, req) => `${req.user.role === 'admin' ? 'منح' : 'طلب موافقة على'} ${APPROVAL_KINDS[b.kind]}${b.value ? ` (${b.value})` : ''} في الشكوى ${no}`);
onComplaint('POST /complaints/:id/approvals/:approvalId/tell', 'complaint.approval_told', (no) => `إبلاغ العميل بما وافقت عليه الإدارة في الشكوى ${no}`);
on('POST /exchanges/print', { action: 'delivery.exchange_labels_printed', describe: ({ body }) => ({ sentence: `طباعة ملصقات ${body.ids?.length ?? 0} استبدال أو استرجاع` }) });

// ---------------------------------------------------------------- sync
on('POST /sync/process-due', { action: 'sync.process_due', describe: () => ({ sentence: 'تشغيل المزامنة المعلّقة يدويًا' }) });
on('POST /easyorders/poll', { action: 'sync.poll', describe: () => ({ sentence: 'سحب الطلبات الجديدة من EasyOrders يدويًا' }) });
on('POST /easyorders/import', { action: 'sync.import', describe: ({ body }) => ({ sentence: `استيراد الطلب ${body.shortId ?? '(بمعرّف EasyOrders)'} من EasyOrders` }) });
on('POST /sync/webhooks/:id/retry', { action: 'sync.retry', describe: () => ({ sentence: 'إعادة معالجة حدث ويب هوك فاشل' }) });
on('POST /sync/:id/retry', { action: 'sync.retry', describe: () => ({ sentence: 'إعادة محاولة مزامنة فاشلة مع EasyOrders' }) });

// ---------------------------------------------------------------- cash
on('POST /cash/reset', { action: 'cash.reset', severity: 'danger', describe: () => ({ sentence: 'تصفير الخزنة' }) });
on('POST /cash/reset/undo', { action: 'cash.reset_undone', severity: 'danger', describe: () => ({ sentence: 'التراجع عن تصفير الخزنة' }) });
const loadRemittance = async (req) => {
  const r = await pre(CashRemittance, req.params.id, 'courier', null);
  return { courier: r?.courier ? await pre(User, r.courier, 'name') : null };
};
on('POST /cash/remittances', {
  action: 'cash.remittance_created',
  describe: async ({ body }) => {
    const courier = await pre(User, body.courierId, 'name');
    return { sentence: `إنشاء تسوية نقدية مع المندوب ${q(courier?.name || '؟')} عن ${body.orderIds?.length ?? 0} طلب بمبلغ ${egp(body.handedOverAmount)}`, targets: [{ type: 'courier', id: body.courierId, label: courier?.name }], after: { amount: body.handedOverAmount } };
  },
});
on('POST /cash/remittances/:id/receive', { action: 'cash.remittance_received', load: loadRemittance, describe: ({ body, pre: p, req }) => ({ sentence: `استلام تسوية المندوب ${q(p?.courier?.name || '؟')} بمبلغ ${egp(body.handedOverAmount)}`, targets: [{ type: 'remittance', id: req.params.id, label: `تسوية ${p?.courier?.name || ''}` }], after: { amount: body.handedOverAmount } }) });
on('POST /cash/remittances/:id/verify', { action: 'cash.remittance_verified', load: loadRemittance, describe: ({ body, pre: p, req }) => ({ sentence: `تحقق من تسوية المندوب ${q(p?.courier?.name || '؟')} بمبلغ ${egp(body.verifiedAmount)}`, targets: [{ type: 'remittance', id: req.params.id, label: `تسوية ${p?.courier?.name || ''}` }], after: { amount: body.verifiedAmount } }) });
const RESOLUTION_LABELS = { settled: 'سُدّد', deducted: 'يُخصم من تسوية قادمة', waived: 'تم التسامح فيه' };
on('POST /cash/remittances/:id/resolve', { action: 'cash.difference_resolved', severity: 'danger', load: loadRemittance, describe: ({ body, pre: p, req }) => ({ sentence: withReason(`حسم فرق تسوية المندوب ${q(p?.courier?.name || '؟')}: ${RESOLUTION_LABELS[body.kind] || body.kind}`, body.note), targets: [{ type: 'remittance', id: req.params.id, label: `تسوية ${p?.courier?.name || ''}` }] }) });
on('POST /cash/remittances/:id/reopen', { action: 'cash.remittance_reopened', severity: 'danger', load: loadRemittance, describe: ({ body, pre: p, req }) => ({ sentence: withReason(`إعادة فتح تسوية المندوب ${q(p?.courier?.name || '؟')} للمراجعة`, body.reason), targets: [{ type: 'remittance', id: req.params.id, label: `تسوية ${p?.courier?.name || ''}` }] }) });
on('POST /cash/remittances/:id/cancel', { action: 'cash.remittance_cancelled', load: loadRemittance, describe: ({ body, pre: p, req }) => ({ sentence: withReason(`إلغاء تسوية المندوب ${q(p?.courier?.name || '؟')}`, body.reason), targets: [{ type: 'remittance', id: req.params.id, label: `تسوية ${p?.courier?.name || ''}` }] }) });

// ---------------------------------------------------------------- finance
on('POST /finance/reset', { action: 'finance.reset', severity: 'danger', describe: () => ({ sentence: 'تصفير الماليات' }) });
on('POST /finance/reset/undo', { action: 'finance.reset_undone', severity: 'danger', describe: () => ({ sentence: 'التراجع عن تصفير الماليات' }) });
on('POST /finance/expenses', {
  action: 'finance.expense_created',
  describe: ({ body }) => ({ sentence: `إضافة مصروف ${q(EXPENSE_AR[body.category] || body.category)}${body.description ? ` (${cut(body.description, 60)})` : ''} بمبلغ ${egp(body.amount)}`, targets: [{ type: 'expense', label: EXPENSE_AR[body.category] }], after: { category: body.category, amount: body.amount } }),
});
on('PATCH /finance/expenses/:id', {
  action: 'finance.expense_updated',
  load: (req) => pre(Expense, req.params.id, 'amount category date description'),
  describe: ({ body, pre: p, req }) => {
    const parts = [];
    const before = {};
    const after = {};
    if (body.amount !== undefined && body.amount !== p?.amount) {
      parts.push(`المبلغ من ${egp(p?.amount)} إلى ${egp(body.amount)}`);
      before.amount = p?.amount;
      after.amount = body.amount;
    }
    if (body.category !== undefined && body.category !== p?.category) {
      parts.push(`التصنيف من ${q(EXPENSE_AR[p?.category] || p?.category)} إلى ${q(EXPENSE_AR[body.category] || body.category)}`);
      before.category = p?.category;
      after.category = body.category;
    }
    if (body.date !== undefined && day(body.date) !== day(p?.date)) {
      parts.push(`التاريخ من ${day(p?.date)} إلى ${day(body.date)}`);
      before.date = day(p?.date);
      after.date = day(body.date);
    }
    if (!parts.length) parts.push('بيانات أخرى (الوصف أو الفاتورة أو المورّد)');
    return { sentence: `تعديل مصروف ${q(EXPENSE_AR[p?.category] || '؟')}: ${parts.join('، ')}`, targets: [{ type: 'expense', id: req.params.id, label: EXPENSE_AR[p?.category] }], before, after };
  },
});
on('POST /finance/expenses/:id/delete', {
  action: 'finance.expense_deleted',
  severity: 'danger',
  load: (req) => pre(Expense, req.params.id, 'amount category'),
  describe: ({ body, pre: p, req }) => ({ sentence: withReason(`حذف مصروف ${q(EXPENSE_AR[p?.category] || '؟')} بمبلغ ${egp(p?.amount)}`, body.reason), targets: [{ type: 'expense', id: req.params.id, label: EXPENSE_AR[p?.category] }], before: { amount: p?.amount } }),
});

// ---------------------------------------------------------------- storefront and missed orders
on('POST /storefront/carts/:id/contacted', { action: 'storefront.cart_contacted', load: (req) => pre(StorefrontCart, req.params.id, 'name'), describe: ({ pre: p }) => ({ sentence: `تسجيل التواصل مع صاحب سلة متروكة${p?.name ? ` ${q(p.name)}` : ''}`, targets: [{ type: 'cart', label: p?.name }] }) });
on('POST /storefront/carts/:id/dismiss', { action: 'storefront.cart_dismissed', load: (req) => pre(StorefrontCart, req.params.id, 'name'), describe: ({ pre: p }) => ({ sentence: `تجاهل سلة متروكة${p?.name ? ` لـ${q(p.name)}` : ''}`, targets: [{ type: 'cart', label: p?.name }] }) });
on('POST /missed-orders/import', { action: 'storefront.missed_imported', describe: ({ result }) => ({ sentence: `استيراد طلبات فائتة من الرسائل (${result?.created ?? result?.imported ?? result?.added ?? 0} جديد)` }) });
on('POST /missed-orders/bulk', {
  action: 'storefront.missed_bulk',
  describe: ({ body }) => {
    const what = [body.contacted !== undefined && (body.contacted ? 'تعليم كمتواصَل معهم' : 'إلغاء التواصل'), body.dismissed !== undefined && (body.dismissed ? 'تجاهل' : 'إلغاء التجاهل'), body.isTest !== undefined && (body.isTest ? 'تعليم كتجريبي' : 'إلغاء التعليم كتجريبي')].filter(Boolean);
    return { sentence: `${what.join('، ')} لعدد ${body.ids?.length ?? 0} طلب فائت`, after: { count: body.ids?.length ?? 0 } };
  },
});
on('PATCH /missed-orders/:id', {
  action: 'storefront.missed_updated',
  load: (req) => pre(MissedOrder, req.params.id, 'name'),
  describe: ({ body, pre: p, req }) => {
    const what = [body.contacted !== undefined && (body.contacted ? 'تسجيل التواصل' : 'إلغاء التواصل'), body.dismissed !== undefined && (body.dismissed ? 'تجاهل' : 'إلغاء التجاهل'), body.isTest !== undefined && (body.isTest ? 'تعليم كتجريبي' : 'إلغاء التعليم كتجريبي'), body.note !== undefined && 'تعديل الملاحظة'].filter(Boolean);
    return { sentence: `${what.join('، ')} للطلب الفائت${p?.name ? ` ${q(p.name)}` : ''}`, targets: [{ type: 'missed', id: req.params.id, label: p?.name }] };
  },
});

// ---------------------------------------------------------------- coupons
const loadCoupon = (req) => pre(CouponAssignment, req.params.id, 'code sentAt expiresAt bound isActive customerName');
const couponT = (p, req) => ({ type: 'coupon', id: req.params.id, label: p?.code });
on('POST /coupons', { action: 'coupon.added', describe: ({ body }) => ({ sentence: `إضافة ${body.codes?.length ?? 0} كود خصم إلى المخزون`, after: { count: body.codes?.length ?? 0 } }) });
on('POST /coupons/import', { action: 'coupon.imported', describe: ({ body }) => ({ sentence: `استيراد ${body.coupons?.length ?? 0} كوبون من EasyOrders` }) });
on('PATCH /coupons/:id/dates', {
  action: 'coupon.dates_changed',
  load: loadCoupon,
  describe: ({ body, pre: p, req }) => {
    const parts = [];
    const before = {};
    const after = {};
    if (body.sentAt !== undefined) {
      parts.push(`تاريخ الإرسال من ${day(p?.sentAt)} إلى ${day(body.sentAt)}`);
      before.sentAt = day(p?.sentAt);
      after.sentAt = day(body.sentAt);
    }
    if (body.expiresAt !== undefined) {
      parts.push(`تاريخ الانتهاء من ${day(p?.expiresAt)} إلى ${day(body.expiresAt)}`);
      before.expiresAt = day(p?.expiresAt);
      after.expiresAt = day(body.expiresAt);
    }
    return { sentence: `تعديل الكوبون ${q(p?.code || '؟')}: ${parts.join('، ')}`, targets: [couponT(p, req)], before, after };
  },
});
on('POST /coupons/:id/undo', { action: 'coupon.undone', load: loadCoupon, describe: ({ pre: p, req }) => ({ sentence: `التراجع عن آخر تعديل في الكوبون ${q(p?.code || '؟')}`, targets: [couponT(p, req)] }) });
on('PATCH /coupons/:id/settings', {
  action: 'coupon.settings_changed',
  load: loadCoupon,
  describe: ({ body, pre: p, req }) => {
    const parts = [body.value !== undefined && `نسبة الخصم ${body.value}%`, body.usageLimit !== undefined && `حد الاستخدام ${body.usageLimit}`, body.isActive !== undefined && (body.isActive ? 'تفعيل' : 'إيقاف'), body.bound !== undefined && (body.bound ? 'ربط بعميل' : 'فك الربط بعميل')].filter(Boolean);
    return { sentence: `تعديل إعدادات الكوبون ${q(p?.code || '؟')}: ${parts.join('، ')}`, targets: [couponT(p, req)], after: { ...body } };
  },
});
on('POST /coupons/:id/assign', { action: 'coupon.assigned', load: loadCoupon, describe: ({ body, pre: p, req }) => ({ sentence: `ربط الكوبون ${q(p?.code || '؟')} بالعميل${body.name ? ` ${q(body.name)}` : ''}`, targets: [couponT(p, req)] }) });
on('POST /coupons/:id/release', { action: 'coupon.released', load: loadCoupon, describe: ({ pre: p, req }) => ({ sentence: `فك ربط الكوبون ${q(p?.code || '؟')} عن العميل${p?.customerName ? ` ${q(p.customerName)}` : ''}`, targets: [couponT(p, req)] }) });
on('POST /coupons/:id/sent', { action: 'coupon.sent_marked', load: loadCoupon, describe: ({ pre: p, req }) => ({ sentence: `تسجيل إرسال الكوبون ${q(p?.code || '؟')} إلى العميل${p?.customerName ? ` ${q(p.customerName)}` : ''}`, targets: [couponT(p, req)] }) });
on('POST /orders/:id/coupon', {
  action: 'coupon.order_coupon',
  load: loadOrder,
  describe: ({ pre: p, req, result }) => ({ sentence: `تجهيز كوبون للعميل${p?.customer?.name ? ` ${q(p.customer.name)}` : ''} (طلب ${num(p)})${result?.coupon?.code ? ` — الكود ${q(result.coupon.code)}` : ''}`, targets: [orderT(p, req)] }),
});
on('POST /orders/:id/confirmation-sent', { action: 'order.confirmation_sent_marked', load: loadOrder, describe: ({ pre: p, req }) => ({ sentence: `تسجيل إرسال رسالة تأكيد البيانات للعميل${p?.customer?.name ? ` ${q(p.customer.name)}` : ''} (طلب ${num(p)})`, targets: [orderT(p, req)] }) });

// ---------------------------------------------------------------- founders and settings
on('PATCH /founders/:id', {
  action: 'coupon.founder_updated',
  load: (req) => pre(Founder, req.params.id, 'number name'),
  describe: ({ body, pre: p, req }) => ({ sentence: `تعديل بيانات العضو رقم ${p?.number ?? '؟'} في أوائل سوليتا (${[body.personalCode !== undefined && 'كود العضوية', body.friendCode !== undefined && 'كود الصديق', body.notes !== undefined && 'الملاحظات'].filter(Boolean).join('، ')})`, targets: [{ type: 'founder', id: req.params.id, label: p?.name }] }),
});
on('PATCH /size-guide', { action: 'settings.size_guide', describe: () => ({ sentence: 'تعديل صفحة المقاسات' }) });
on('PATCH /site-settings', {
  action: 'settings.site_changed',
  load: async () => mergeWithDefaults((await SiteSettings.findOne({ key: 'site' }, { settings: 1 }).lean())?.settings),
  describe: ({ body, pre: p }) => {
    const changed = Object.keys(body || {}).filter((k) => JSON.stringify(body[k]) !== JSON.stringify(p?.[k]));
    return { sentence: `تعديل إعدادات الموقع (${changed.length ? changed.join('، ') : 'بلا تغيير في الأقسام'})`, after: { sections: changed } };
  },
});

// ---------------------------------------------------------------- couriers' own routes
const courierOrder = (req) => pre(Order, req.params.id, 'easyOrdersShortId easyOrdersId deliveryStatus');
const COURIER = {
  'POST /orders/:id/edit-seen': { action: 'delivery.edit_seen', load: courierOrder, describe: ({ pre: p, req }) => ({ sentence: `تأكيد المندوب أنه رأى تعديل الطلب ${num(p)}`, targets: [orderT(p, req)] }) },
  'PATCH /orders/:id/status': { action: 'delivery.courier_status', load: courierOrder, describe: ({ body, pre: p, req }) => ({ sentence: withReason(`تحديث حالة الطلب ${num(p)} من ${q(st(p?.deliveryStatus))} إلى ${q(st(body.status))}`, body.reason), targets: [orderT(p, req)], before: { status: p?.deliveryStatus }, after: { status: body.status } }) },
  'POST /orders/:id/delivery-report': { action: 'delivery.report_submitted', load: courierOrder, describe: ({ pre: p, req }) => ({ sentence: `تقديم تقرير تسليم الطلب ${num(p)}`, targets: [orderT(p, req)] }) },
  'POST /scan': {
    action: 'delivery.courier_scan',
    describe: ({ body }) => {
      const x = parseExchangeCode(body.code);
      if (x) return { sentence: `مسح ملصق ${x.type}${x.n} لاستبدال الطلب ${x.number}` };
      const parsed = parseParcelCode(body.code);
      return { sentence: parsed ? `مسح طرد الطلب ${parsed.number} (طرد ${parsed.n} من ${parsed.total})` : 'مسح طرد' };
    },
  },
  'POST /orders/:id/photos': { action: 'delivery.photo_uploaded', load: courierOrder, describe: ({ pre: p, req }) => ({ sentence: `رفع صورة عيب للطلب ${num(p)}`, targets: [orderT(p, req)] }) },
  'POST /exchanges/:id/start': { action: 'delivery.exchange_started', load: loadExchange, describe: ({ pre: p }) => ({ sentence: `بدء توصيل ${XKIND[p?.x?.kind] || 'استبدال'} الطلب ${num(p?.order)}`, targets: p?.order ? [orderT(p.order, {})] : [] }) },
  'POST /exchanges/:id/report': {
    action: 'delivery.exchange_reported',
    load: loadExchange,
    describe: ({ body, pre: p }) => ({
      sentence: withReason(`تقرير ${XKIND[p?.x?.kind] || 'استبدال'} الطلب ${num(p?.order)}: ${{ done: 'تم', refused: 'العميل رفض', failed: 'لم يتم' }[body.outcome]}`, body.note),
      targets: p?.order ? [orderT(p.order, {})] : [],
      after: { outcome: body.outcome, amount: body.amount },
    }),
  },
  'POST /ratings/:id': {
    action: 'delivery.customer_scored',
    load: async (req) => {
      const r = await pre(CustomerScore, req.params.id, 'order');
      return r ? pre(Order, r.order, 'easyOrdersShortId easyOrdersId') : null;
    },
    describe: ({ body, pre: p }) => ({ sentence: `تقييم العميل في الطلب ${num(p)}: ${body.stars} من 5`, targets: p ? [orderT(p, {})] : [] }),
  },
  'POST /cash/remittances': { action: 'cash.courier_declared', describe: ({ body }) => ({ sentence: `إعلان تسليم نقدية بمبلغ ${egp(body.declaredAmount)} عن ${body.orderIds?.length ?? 0} طلب`, after: { amount: body.declaredAmount } }) },
};

export const STAFF_ACTIVITY = Object.freeze(D);
export const COURIER_ACTIVITY = Object.freeze(COURIER);
/** Routes that write their own line inside the handler (the descriptor is not used). */
export const MANUAL_ACTIVITY = Object.freeze(new Set(['GET /missed-orders/export', 'GET /orders/export', 'GET /customers/export-meta', 'POST /wa/click']));

// ---------------------------------------------------------------- runtime

async function safeLoad(d, req) {
  if (!d?.load) return undefined;
  try {
    return await d.load(req);
  } catch (err) {
    logger.warn('Activity pre-load failed', { error: err.message });
    return undefined;
  }
}

/**
 * Wrap res.json: after a successful reply is ready, write the activity line
 * (awaited, never throwing) and only then send it.
 */
function afterSuccess(res, task) {
  const original = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 400) return original(body);
    Promise.resolve()
      .then(() => task(body))
      .catch((err) => logger.warn('Activity task failed', { error: err.message }))
      .finally(() => original(body));
    return res;
  };
}

/** What a notice says was done: never the free text of a reason or a note (it may name the customer). */
const noticeText = (out) => out.notice || out.sentence.split(' (السبب:')[0];

async function writeLine(req, d, key, severityDefault, pre, result) {
  const ctx = { req, body: valid(req), pre, result };
  const out = d ? await d.describe(ctx) : { sentence: `تنفيذ إجراء (${key})` };
  if (!out) return; // the request changed nothing
  const severity = out.severity || d?.severity || severityDefault;
  // Only the orders that were really changed count as edits of a colleague's order.
  const changed = result?.doneIds ? new Set(result.doneIds) : null;
  const theirs = (req.colleagueOrders || []).filter((o) => !changed || changed.has(o.id));
  try {
    await recordActivity({
      actor: req.user,
      action: d?.action || 'other.write',
      severity,
      sentence: out.sentence,
      targets: out.targets || [],
      colleagues: theirs.map((o) => o.owner.name),
      before: out.before,
      after: out.after,
      sessionId: req.authSession?._id || null,
    });
  } catch (err) {
    logger.error('Could not write the staff activity line', { key, error: err.message });
    // A missing line on a dangerous action must be noticed: tell the administrator.
    if (severity !== 'normal') {
      await raiseAlert({ type: 'activity_log_failed', severity: 'security', actor: req.user, message: `تعذّر تسجيل إجراء خطر في سجل النشاط (${key}). راجع الإجراء يدويًا.` });
    }
  }
  if (theirs.length) {
    // The edit is done and logged: a notice that fails must not turn it into an error.
    await notifyColleagueEdit({ actor: req.user, orders: theirs, what: noticeText(out) }).catch((err) => logger.warn('Could not send the colleague-edit notice', { key, error: err.message }));
  }
}

/**
 * Called by requirePermission for every state-changing staff route. Loads the
 * state the line needs BEFORE the handler runs, then writes after success.
 */
export async function attachActivityLog(req, res, plan) {
  if (!req.user || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  const key = `${req.method} ${req.route?.path}`;
  if (MANUAL_ACTIVITY.has(key)) return;
  const d = D[key];
  const preState = await safeLoad(d, req);
  const severityDefault = plan?.dangerous ? 'danger' : 'normal';
  afterSuccess(res, (result) => writeLine(req, d, key, severityDefault, preState, result));
}

/** Per-route middleware for /api/courier routes (their lines are written the same way). */
export async function courierActivityLog(req, res, next) {
  try {
    const key = `${req.method} ${req.route?.path}`;
    const d = COURIER[key];
    if (d && !['GET', 'HEAD'].includes(req.method)) {
      const preState = await safeLoad(d, req);
      afterSuccess(res, (result) => writeLine(req, d, key, 'normal', preState, result));
    }
  } catch (err) {
    logger.warn('Courier activity attach failed', { error: err.message });
  }
  next();
}
