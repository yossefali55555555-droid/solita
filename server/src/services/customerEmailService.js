import { CUSTOMER_WORDS } from '../constants/orderEdit.js';
import { Complaint, ComplaintMessage, CustomerEmail, Exchange, ExchangeRequest, Order, OrderEdit } from '../models/index.js';
import { CUSTOMER_EMAIL_RETENTION_DAYS } from '../models/CustomerEmail.js';
import { getConfig } from '../config/env.js';
import { isDuplicateKeyError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { SYSTEM_ACTOR, recordEvent } from './auditService.js';
import { adminAlertEmail } from './alertService.js';
import { followLink } from './complaintSettings.js';
import { bumpCounter, readCounter } from './counterService.js';
import { sendMail } from './mailService.js';
import { markRatingEmailed, ratingLinkForEmail } from './ratingService.js';

/**
 * Customer status emails (phase 1a feature 1; the Apps Script "order-emails"
 * project is the specification, rewritten here).
 *
 * Flow: a real EasyOrders status change (poll, webhook or our own confirmed
 * push) queues one CustomerEmail per order + status (unique key = no second
 * email for the same status). The background job sends the queue.
 *
 * Safety:
 *  - CUSTOMER_EMAILS_MODE=off (default) queues nothing; test sends every
 *    email to the test inbox only, with "[تجربة]" in the subject; live sends
 *    to the customer.
 *  - Live mode never emails test orders (isTest) or demo orders.
 *  - Hourly and daily caps (the owner's Gmail limits), a per-run limit, and
 *    a claim before sending: an email is sent at most once, never twice.
 *  - Nothing personal is logged or stored here; the address and name are
 *    read from the order when sending, and every value in the HTML is escaped.
 */

export const SEND_FOR = Object.freeze([
  'confirmed',
  'paid',
  'paid_failed',
  'processing',
  'waiting_for_pickup',
  'in_delivery',
  'delivered',
  'canceled',
  'returning_from_delivery',
  'request_refund',
  'refund_in_progress',
  'refunded',
  // Not an EasyOrders status: a cancelled/returned order we reopened (feature 1b).
  'reopened',
]);

const MSG = Object.freeze({
  confirmed: { subject: 'تم تأكيد طلبكم رقم {no}', head: 'تم تأكيد طلبكم', body: 'يسعدنا إخباركم بأن طلبكم قد تم تأكيده، وسنبدأ بتجهيزه قريباً.' },
  processing: { subject: 'طلبكم رقم {no} قيد التجهيز', head: 'طلبكم قيد التجهيز', body: 'يجري الآن تجهيز طلبكم بعناية، وسنُعلمكم فور خروجه للتسليم.' },
  waiting_for_pickup: { subject: 'طلبكم رقم {no} جاهز للشحن', head: 'طلبكم جاهز للشحن', body: 'تم تجهيز طلبكم وتغليفه، وسيخرج مع المندوب قريباً.' },
  reopened: { subject: 'تمت إعادة تفعيل طلبكم رقم {no}', head: 'تمت إعادة تفعيل طلبكم', body: 'يسعدنا إخباركم بأن طلبكم عاد للعمل من جديد بعد تأكيد بياناتكم، وسنبدأ بتجهيزه قريباً.' },
  in_delivery: { subject: 'طلبكم رقم {no} خرج للتسليم', head: 'طلبكم في الطريق إليكم', body: 'خرج طلبكم مع المندوب، وسيتواصل معكم قبل الوصول. يُرجى إبقاء هاتفكم قريباً.' },
  delivered: { subject: 'تم تسليم طلبكم رقم {no}', head: 'تم تسليم طلبكم', body: 'نأمل أن ينال المنتج إعجابكم. ولكم علينا ضمان 45 يوماً، ونسعد بتواصلكم في أي وقت.' },
  canceled: { subject: 'تم إلغاء طلبكم رقم {no}', head: 'تم إلغاء طلبكم', body: 'نُحيطكم علماً بأنه قد تم إلغاء الطلب. وإن كان الإلغاء غير متوقع فنرجو التواصل معنا لنساعدكم.' },
  paid: { subject: 'تم استلام دفعتكم لطلبكم رقم {no}', head: 'تم استلام الدفع', body: 'وصلتنا دفعتكم بنجاح، وسنتابع تجهيز طلبكم.' },
  paid_failed: { subject: 'تعذّر إتمام الدفع لطلبكم رقم {no}', head: 'لم تكتمل عملية الدفع', body: 'تعذّرت عملية الدفع لطلبكم. يُرجى المحاولة مرة أخرى أو التواصل معنا لنساعدكم في إتمام الطلب.' },
  returning_from_delivery: { subject: 'تعذّر تسليم طلبكم رقم {no}', head: 'عاد الطلب من الشحن', body: 'لم يكتمل تسليم الطلب وعاد إلينا من الشحن. سنتواصل معكم لترتيب الخطوة التالية.' },
  request_refund: { subject: 'وصلنا طلب الإرجاع لطلبكم رقم {no}', head: 'وصلنا طلب الإرجاع', body: 'استلمنا طلب إرجاع طلبكم، وسنتواصل معكم لترتيب استلامه منكم.' },
  refund_in_progress: { subject: 'جارٍ إرجاع طلبكم رقم {no}', head: 'جارٍ الإرجاع', body: 'المندوب في طريقه بالطلب إلينا، وسنتواصل معكم عند وصوله.' },
  refunded: { subject: 'تم إرجاع طلبكم رقم {no}', head: 'تم الإرجاع', body: 'وصل الطلب إلينا وتمّت معالجة الإرجاع. يسعدنا تواصلكم إن احتجتم لأي مساعدة.' },
});

// WhatsApp support handle after wa.me/ (same as the Apps Script version).
const WHATSAPP = '@solita.917';

export const CUSTOMER_EMAIL_LIMITS = Object.freeze({ perHour: 40, perDay: 300, perRun: 10, maxAttempts: 3 });
// A status email that could not go out within a day is no longer news.
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
// A claim older than this belongs to a run that died.
const SENDING_LEASE_MS = 2 * 60_000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
export const EMAIL_RE = /^[^@\s<>"',;]+@[^@\s<>"',;]+\.[^@\s<>"',;]{2,}$/;

export function customerEmailMode() {
  return getConfig().customerEmails.mode;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function orderNumber(order) {
  return order.easyOrdersShortId ? String(order.easyOrdersShortId) : String(order.easyOrdersId).slice(0, 8).toUpperCase();
}

function trackLink(order) {
  const origin = getConfig().storefrontOrigins[0] || 'https://solita.myeasyorders.com';
  return `${origin}/track/${encodeURIComponent(order.easyOrdersId)}`;
}

/** Pure: the email for one order and status. Every order value placed in the HTML is escaped. */
export function buildCustomerEmail(order, status, { test = false, rateLink = null } = {}) {
  const m = MSG[status];
  return m ? layout(order, m, { test, rateLink }) : null;
}

/** `m.lines` = extra paragraphs (plain text, escaped here). `rateLink` = the customer's rating page (feature 3). */
function layout(order, m, { test = false, greetByName = true, rateLink = null } = {}) {
  const no = orderNumber(order);
  return frame(m, { test, rateLink, no, ref: `رقم الطلب: ${no}`, link: trackLink(order), name: greetByName ? order.customer?.name : '' });
}

function frame(m, { test, no, ref, name: rawName, link = null, linkText = 'تابع طلبك', rateLink = null }) {
  const lines = (m.lines || []).filter(Boolean);
  const name = String(rawName || '').trim().slice(0, 80);
  const subject = `${test ? '[تجربة] ' : ''}${m.subject.replace('{no}', no)}`;
  const hello = name ? `مرحباً ${name}،` : 'مرحباً،';
  const wa = WHATSAPP
    ? `<p style="margin:14px 0 0"><a href="https://wa.me/${escapeHtml(WHATSAPP)}" style="display:inline-block;border:1px solid #4A5140;color:#4A5140;text-decoration:none;padding:10px 24px;border-radius:50px;font-size:14px;font-weight:700">تواصل معنا عبر واتساب</a></p>`
    : '';
  const html =
    '<div dir="rtl" style="background:#F5F1E8;padding:24px 12px;font-family:Tahoma,Arial,sans-serif;color:#1C1C1A">' +
    '<div style="max-width:480px;margin:0 auto;background:#fff;border:1px solid #B7AA96;border-radius:14px;padding:26px 22px;line-height:1.9;text-align:right">' +
    '<div style="font-size:20px;font-weight:700;letter-spacing:.5px;margin-bottom:14px">Solita</div>' +
    `<p style="margin:0 0 4px;font-size:15px">${escapeHtml(hello)}</p>` +
    `<h2 style="margin:6px 0 8px;font-size:18px">${m.head}</h2>` +
    (m.body ? `<p style="margin:0 0 6px;font-size:15px">${m.body}</p>` : '') +
    lines.map((l) => `<p style="margin:0 0 6px;font-size:15px">${escapeHtml(l)}</p>`).join('') +
    `<p style="margin:0 0 18px;font-size:14px;color:#4A5140">${escapeHtml(ref)}</p>` +
    (link ? `<a href="${escapeHtml(link)}" style="display:inline-block;background:#4A5140;color:#F5F1E8;text-decoration:none;padding:12px 26px;border-radius:50px;font-size:15px;font-weight:700">${linkText}</a>` : '') +
    (rateLink ? `<p style="margin:14px 0 0"><a href="${escapeHtml(rateLink)}" style="display:inline-block;background:#A65F45;color:#fff;text-decoration:none;padding:12px 26px;border-radius:50px;font-size:15px;font-weight:700">قيّموا تجربتكم</a></p>` : '') +
    wa +
    '<p style="margin:22px 0 0;font-size:12px;color:#8a7f6c">شكراً لثقتكم بسوليتا.</p>' +
    '</div></div>';
  const text = `${hello}\n${[m.head, m.body, ...lines].filter(Boolean).join('\n')}\n${ref}${link ? `\n${linkText}: ${link}` : ''}${rateLink ? `\nقيّموا تجربتكم: ${rateLink}` : ''}\n\nشكراً لثقتكم بسوليتا.`;
  return { subject, text, html };
}

/**
 * Queue the email for a status the order just reached. Idempotent (unique
 * order + status) and never throws: a failure here must not break the sync
 * path that called it. `dedupeKey` overrides the key for emails that may
 * rightly go more than once per order (one "reopened" email per reopen).
 */
export async function queueCustomerEmail(order, newStatus, { dedupeKey } = {}) {
  try {
    if (customerEmailMode() === 'off') return null;
    if (!order || !SEND_FOR.includes(newStatus)) return null;
    const now = new Date();
    return await CustomerEmail.create({
      order: order._id,
      status: newStatus,
      dedupeKey: dedupeKey || `${order._id}:${newStatus}`,
      expiresAt: new Date(now.getTime() + CUSTOMER_EMAIL_RETENTION_DAYS * DAY_MS),
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) return null;
    logger.warn('Customer email could not be queued', { error: err.message });
    return null;
  }
}

// ---------------------------------------------------------------- feature 2-4: answers to an exchange request

const egp = (minor) => `${(Math.abs(Number(minor || 0)) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })} ج.م`;
const THE_KIND = { exchange: 'الاستبدال', return: 'الاسترجاع' };

function moneyForCustomer(x) {
  if (x.kind === 'return') return x.refundAmount > 0 ? `سنحوّل إليكم ${egp(x.refundAmount)} بعد استلام الحذاء ومعاينته، خلال 7 أيام عمل.` : '';
  if (x.refundAmount > 0) return `سنحوّل إليكم ${egp(x.refundAmount)} فرق السعر بعد إتمام الاستبدال.`;
  if (x.amount > 0) return `المبلغ المطلوب سداده للمندوب عند الاستبدال: ${egp(x.amount)}.`;
  if (x.amount < 0) return `سيسلّمكم المندوب ${egp(x.amount)} نقدًا عند الاستبدال.`;
  return 'لا توجد أي مبالغ مطلوبة منكم.';
}

/** Pure. event: received | approved | rejected. `money` = the exchange (approved) with its final amounts. */
export function buildRequestEmail(order, request, event, { test = false, money = null } = {}) {
  const what = THE_KIND[request.kind];
  const m = {
    received: { subject: `وصلنا طلب ${what} لطلبكم رقم {no}`, head: `وصلنا طلب ${what}`, body: 'سيراجع فريقنا طلبكم، وسنتابع معكم عبر واتساب ونرسل الرد على هذا البريد.' },
    approved: {
      subject: `تمت الموافقة على طلب ${what} لطلبكم رقم {no}`,
      head: `تمت الموافقة على طلب ${what}`,
      body: request.kind === 'return' ? 'سيتواصل معكم المندوب لاستلام الحذاء. يُرجى تجهيزه.' : 'سيتواصل معكم المندوب لتسليم الحذاء الجديد واستلام الحذاء الحالي. يُرجى تجهيزه.',
      lines: [money && moneyForCustomer(money)],
    },
    rejected: { subject: `بخصوص طلب ${what} لطلبكم رقم {no}`, head: `تعذّر قبول طلب ${what}`, body: 'راجع فريقنا طلبكم، ونعتذر لعدم إمكانية قبوله.', lines: [request.rejectionReason && `السبب: ${request.rejectionReason}`, 'يسعدنا تواصلكم معنا لأي استفسار.'] },
  }[event];
  // An address that is not the order's gets no customer name.
  return m ? layout(order, m, { test, greetByName: !request.emailDiffers }) : null;
}

/** Queue the answer to a customer's request (once per request and event). Never throws. */
export async function queueRequestEmail(request, event) {
  try {
    if (customerEmailMode() === 'off') return null;
    return await CustomerEmail.create({
      order: request.order,
      request: request._id,
      status: `exchange_${event}`,
      dedupeKey: `exchange-request:${request._id}:${event}`,
      expiresAt: new Date(Date.now() + CUSTOMER_EMAIL_RETENTION_DAYS * DAY_MS),
    });
  } catch (err) {
    if (!isDuplicateKeyError(err)) logger.warn('Exchange request email could not be queued', { error: err.message });
    return null;
  }
}

// ---------------------------------------------------------------- phase 4: an edited order

/** Pure. `edit` = what changed; null = his request was refused. Only the names of the fields: the values stay on the order. */
export function buildEditEmail(order, edit, { test = false, oldNumber = null } = {}) {
  if (!edit) {
    return layout(order, { subject: 'بخصوص طلب تعديل طلبكم رقم {no}', head: 'تعذّر تعديل طلبكم', body: 'راجع فريقنا التعديل المطلوب، ونعتذر لعدم إمكانية تنفيذه. طلبكم مستمر كما هو.', lines: [order.editRequest?.answer && `السبب: ${order.editRequest.answer}`] }, { test });
  }
  const what = edit.changes.map((c) => CUSTOMER_WORDS[c.field]).filter(Boolean);
  const items = edit.changes.find((c) => c.field === 'items');
  return layout(
    order,
    {
      subject: 'تم تعديل طلبكم رقم {no}',
      head: 'تم تعديل طلبكم',
      body: oldNumber ? 'أنشأنا لكم طلبًا جديدًا بالتعديل بدلًا من الطلب السابق، ورابط المتابعة الجديد في هذه الرسالة.' : 'حدّثنا بيانات طلبكم، ورقم الطلب كما هو.',
      lines: [oldNumber && `الطلب السابق: ${oldNumber}`, what.length && `ما تم تعديله: ${what.join('، ')}`, items && `المنتجات الآن: ${items.to}`, `إجمالي الطلب: ${egp(order.totalAmount)}`, 'إن لم تطلبوا هذا التعديل، فتواصلوا معنا.'],
    },
    { test },
  );
}

/** Queue it, once per edit (or per refused request). Never throws. */
export async function queueEditEmail(order, edit, dedupe = `edited:${edit?._id}`) {
  try {
    if (customerEmailMode() === 'off') return null;
    return await CustomerEmail.create({
      order: order._id,
      edit: edit?._id || null,
      status: edit ? 'edited' : 'edit_rejected',
      dedupeKey: `${order._id}:${dedupe}`,
      expiresAt: new Date(Date.now() + CUSTOMER_EMAIL_RETENTION_DAYS * DAY_MS),
    });
  } catch (err) {
    if (!isDuplicateKeyError(err)) logger.warn('Edit email could not be queued', { error: err.message });
    return null;
  }
}

// ---------------------------------------------------------------- feature 4: complaints and suggestions

/** Pure. event: received | reply | solved. `text` = what our staff wrote (escaped in frame). `link` = his follow-up page, when it is open. */
export function buildComplaintEmail(c, event, text = '', { test = false, link = null } = {}) {
  const idea = c.kind === 'idea';
  const lines = text.split('\n').map((l) => l.trim());
  const m = {
    received: idea
      ? { subject: 'وصلنا اقتراحكم رقم {no}', head: 'شكرًا على اقتراحكم', body: 'سيراجعه فريقنا، ونسعد بمشاركتكم.' }
      : { subject: 'وصلتنا شكواكم رقم {no}', head: 'وصلتنا شكواكم', body: 'سيراجعها فريقنا، ونرد عليكم خلال 48 ساعة.' },
    reply: { subject: `رد على ${idea ? 'اقتراحكم' : 'شكواكم'} رقم {no}`, head: 'رد فريق سوليتا', body: '', lines },
    solved: { subject: 'بخصوص حل شكواكم رقم {no}', head: 'تم حل الشكوى', body: '', lines: [...lines, link ? 'يمكنكم تأكيد الحل أو إعادة فتح الشكوى من صفحة المتابعة خلال 7 أيام.' : 'إن ظلت المشكلة قائمة، تواصلوا معنا خلال 7 أيام لإعادة فتحها.'] },
  }[event];
  return m ? frame(m, { test, no: c.number, ref: `${idea ? 'رقم الاقتراح' : 'رقم الشكوى'}: ${c.number}`, name: c.name, link, linkText: idea ? 'متابعة الاقتراح' : 'متابعة الشكوى' }) : null;
}

/** Queue one email about a complaint, when the customer left an address. Never throws. */
export async function queueComplaintEmail(c, event, message = null) {
  try {
    if (!c.email || customerEmailMode() === 'off') return null;
    return await CustomerEmail.create({
      complaint: c._id,
      message: message?._id || null,
      status: `complaint_${event}`,
      dedupeKey: `complaint:${c._id}:${message?._id || event}`,
      expiresAt: new Date(Date.now() + CUSTOMER_EMAIL_RETENTION_DAYS * DAY_MS),
    });
  } catch (err) {
    if (!isDuplicateKeyError(err)) logger.warn('Complaint email could not be queued', { error: err.message });
    return null;
  }
}

/** What to send for a complaint, or the reason not to. */
async function complaintMail(job, test) {
  const c = await Complaint.findById(job.complaint).select('number kind name email isTest').lean();
  if (!c) return { skip: 'complaint_missing' };
  if (!test && c.isTest) return { skip: 'test_order' };
  const message = job.message ? await ComplaintMessage.findById(job.message).select('text').lean() : null;
  if (job.message && !message) return { skip: 'message_missing' };
  return { email: c.email, mail: buildComplaintEmail(c, job.status.replace(/^complaint_/, ''), message?.text, { test, link: await followLink(c) }) };
}

async function orderMail(job, test) {
  const order = await Order.findById(job.order).select('easyOrdersId easyOrdersShortId customer.name customer.email isTest isDemo totalAmount replacedBy editRequest.answer').lean();
  if (!order) return { skip: 'order_missing' };
  if (order.isDemo) return { skip: 'demo_order' };
  if (!test && order.isTest) return { skip: 'test_order' };
  // Its replacement has an email of its own.
  if (job.status === 'canceled' && order.replacedBy) return { skip: 'replaced' };
  if (job.status === 'edited' || job.status === 'edit_rejected') {
    const edit = job.edit ? await OrderEdit.findById(job.edit).select('kind order changes').populate('order', 'easyOrdersId easyOrdersShortId').lean() : null;
    return { order, email: order.customer?.email, mail: buildEditEmail(order, edit, { test, oldNumber: edit?.kind === 'replace' ? orderNumber(edit.order) : null }) };
  }
  const request = job.request ? await ExchangeRequest.findById(job.request).lean() : null;
  if (job.request && !request) return { skip: 'request_missing' };
  if (request) {
    const money = request.exchange ? await Exchange.findById(request.exchange).select('kind amount refundAmount').lean() : null;
    return { order, email: request.email, mail: buildRequestEmail(order, request, job.status.replace(/^exchange_/, ''), { test, money }) };
  }
  const rateLink = job.status === 'delivered' ? await ratingLinkForEmail(order._id) : null;
  return { order, rateLink, email: order.customer?.email, mail: buildCustomerEmail(order, job.status, { test, rateLink }) };
}

async function finish(job, set) {
  await CustomerEmail.updateOne({ _id: job._id, state: 'sending' }, { $set: { lockedUntil: null, ...set } });
}

async function capReached() {
  const [hour, day] = await Promise.all([readCounter('custmail:hour', HOUR_MS), readCounter('custmail:day', DAY_MS)]);
  return hour >= CUSTOMER_EMAIL_LIMITS.perHour || day >= CUSTOMER_EMAIL_LIMITS.perDay;
}

async function sendOne(job, mode) {
  const test = mode !== 'live';
  const { skip, order, rateLink, email, mail } = await (job.complaint ? complaintMail(job, test) : orderMail(job, test));
  if (skip) return finish(job, { state: 'skipped', reason: skip });
  const customerEmail = String(email || '').trim();
  if (!EMAIL_RE.test(customerEmail)) return finish(job, { state: 'skipped', reason: 'no_email' });
  // Without a unique index (db:init not run yet) a second queue entry could exist: never send it twice.
  const twin = await CustomerEmail.exists({ dedupeKey: job.dedupeKey, _id: { $ne: job._id }, state: { $in: ['sending', 'sent', 'unknown'] } });
  if (twin) return finish(job, { state: 'skipped', reason: 'duplicate' });

  const to = test ? getConfig().customerEmails.testTo || (await adminAlertEmail()) : customerEmail;
  if (!to) return finish(job, { state: 'skipped', reason: 'no_test_inbox' });
  if (!mail) return finish(job, { state: 'skipped', reason: 'no_template' });

  await bumpCounter('custmail:hour', HOUR_MS);
  await bumpCounter('custmail:day', DAY_MS);
  const result = await sendMail({ to, ...mail });
  if (result.ok) {
    await finish(job, { state: 'sent', mode, sentAt: new Date(), reason: null });
    if (rateLink) await markRatingEmailed(order._id, order.isTest);
    if (!order) return null;
    await recordEvent({
      order: order._id,
      type: 'customer_email_sent',
      actor: SYSTEM_ACTOR,
      next: { sourceStatus: job.status },
      metadata: { mode },
    });
    return null;
  }
  const attempts = job.attempts;
  if (result.reason === 'MAIL_NOT_CONFIGURED' || attempts >= CUSTOMER_EMAIL_LIMITS.maxAttempts) {
    return finish(job, { state: 'failed', reason: String(result.reason).toLowerCase().slice(0, 60) });
  }
  return finish(job, {
    state: 'pending',
    reason: String(result.reason).toLowerCase().slice(0, 60),
    nextAttemptAt: new Date(Date.now() + 5 * 60_000 * attempts),
  });
}

/**
 * Background stage: send what is due. Returns counts only (no addresses).
 */
export async function sendDueCustomerEmails({ timeBudgetMs = 8_000 } = {}) {
  const mode = customerEmailMode();
  const result = { mode, sent: 0, skipped: 0, failed: 0, expired: 0, deferred: 0 };
  if (mode === 'off') return result;
  const started = Date.now();
  const now = new Date();

  // A claim whose run died: never resend (the email may already have gone).
  await CustomerEmail.updateMany(
    { state: 'sending', lockedUntil: { $lte: now } },
    { $set: { state: 'unknown', lockedUntil: null, reason: 'run_died' } },
  );
  const expired = await CustomerEmail.updateMany(
    { state: 'pending', createdAt: { $lte: new Date(now.getTime() - STALE_AFTER_MS) } },
    { $set: { state: 'expired', reason: 'too_old' } },
  );
  result.expired = expired.modifiedCount || 0;

  for (let i = 0; i < CUSTOMER_EMAIL_LIMITS.perRun; i += 1) {
    if (Date.now() - started > timeBudgetMs) break;
    if (await capReached()) {
      result.deferred = await CustomerEmail.countDocuments({ state: 'pending' });
      break;
    }
    const job = await CustomerEmail.findOneAndUpdate(
      { state: 'pending', nextAttemptAt: { $lte: new Date() } },
      { $set: { state: 'sending', lockedUntil: new Date(Date.now() + SENDING_LEASE_MS) }, $inc: { attempts: 1 } },
      { sort: { createdAt: 1 }, returnDocument: 'after' },
    ).lean();
    if (!job) break;
    try {
      await sendOne(job, mode);
    } catch (err) {
      logger.warn('Customer email failed', { error: err.message });
      await finish(job, { state: 'failed', reason: 'error' });
    }
    const after = await CustomerEmail.findById(job._id).select('state').lean();
    if (after?.state === 'sent') result.sent += 1;
    else if (after?.state === 'skipped') result.skipped += 1;
    else if (after?.state === 'failed') result.failed += 1;
  }
  return result;
}

/** For the order page: what was emailed for this order (no addresses). */
export async function listCustomerEmails(orderId) {
  return CustomerEmail.find({ order: orderId })
    .sort({ createdAt: -1 })
    .limit(30)
    .select('status state mode reason sentAt createdAt')
    .lean();
}
