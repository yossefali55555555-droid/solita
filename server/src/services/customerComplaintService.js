import { COMPLAINT_LIMITS, MAX_MESSAGE_PHOTOS, OPEN_STATUSES } from '../constants/complaints.js';
import { Complaint, ComplaintMessage, Order } from '../models/index.js';
import { AppError, notFound, serviceUnavailable, unauthorized, unprocessable } from '../utils/errors.js';
import { blobConfigured } from './blobService.js';
import { commit, heard, line, openComplaint, reopen } from './complaintService.js';
import { getComplaintSettings } from './complaintSettings.js';
import { bumpCounter, readCounter } from './counterService.js';
import { orderPhones } from './customerExchangeService.js';
import { complaintPhotos, uploadComplaintPhoto } from './orderPhotoService.js';
import { countKey, signedPass } from './publicPass.js';

/**
 * Feature 4: the customer's own page for complaints and suggestions.
 *
 * Anyone may write. To read one again he needs its number AND the phone or
 * email he left; then he holds a signed pass for that one, valid for an hour.
 * Guessing: every wrong pair gets the same answer, and the tries are counted
 * per number, per contact, per IP (route) and for the whole site.
 *
 * What he sees: his own words and our replies. Never a note, a name of an
 * employee, what an employee wrote down about him, or whether the order
 * number he typed is right. Messages are formal Arabic: customers read them.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const CUSTOMER_TEXT = {
  PAGE_CLOSED: 'استقبال الشكاوى من الموقع متوقف حاليًا. يسعدنا تواصلكم عبر واتساب.',
  NOT_FOUND: 'لم نجد شكوى أو اقتراحًا بهذه البيانات. يُرجى مراجعة الرقم ووسيلة التواصل التي تركتموها.',
  TRY_LATER: 'محاولات كثيرة. يُرجى المحاولة بعد ساعة أو التواصل معنا عبر واتساب.',
  TOO_MANY: 'وصلنا منكم اليوم أكثر من رسالة. يمكنكم إضافة التفاصيل إلى شكواكم السابقة، أو التواصل معنا عبر واتساب.',
  PASS_EXPIRED: 'انتهت مدة الصفحة. يُرجى إدخال الرقم ووسيلة التواصل مرة أخرى.',
  NOT_NOW: 'تغيّرت حالة الشكوى. يُرجى تحديث الصفحة.',
  IMAGES_UNAVAILABLE: 'تعذّر رفع الصور الآن. يُرجى المحاولة لاحقًا أو إرسالها عبر واتساب.',
  PHOTO_INVALID: 'تعذّر قبول الصورة. يُرجى إضافة صورة أخرى.',
  PHOTO_LIMIT: 'وصلتم إلى الحد الأقصى من الصور.',
};
const say = (make, code) => make(CUSTOMER_TEXT[code], code);
const tooMany = (code) => new AppError(429, code, CUSTOMER_TEXT[code]);

/** The code underneath speaks to our staff; the customer gets his own sentence. */
async function forCustomer(work) {
  try {
    return await work();
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    if (CUSTOMER_TEXT[err.code]) throw new AppError(err.status, err.code, CUSTOMER_TEXT[err.code]);
    if (err.status === 409) throw new AppError(409, 'NOT_NOW', CUSTOMER_TEXT.NOT_NOW);
    throw new AppError(err.status, 'NOT_POSSIBLE', 'تعذّر تنفيذ الطلب. يُرجى التواصل معنا عبر واتساب.');
  }
}

export const { issue: issuePass, read: readPass } = signedPass('solita.complaint.v1');

async function complaintOfPass(pass) {
  const id = readPass(pass);
  const c = id && (await Complaint.findById(id));
  if (!c) throw say(unauthorized, 'PASS_EXPIRED');
  return c;
}

const photoRules = () => ({ available: blobConfigured(), max: MAX_MESSAGE_PHOTOS });

export async function pageSettings() {
  return { open: (await getComplaintSettings()).customerPage, photos: photoRules() };
}

// ---------------------------------------------------------------- writing one

/** The order he means, only when the phone or email he left is the one on it. Otherwise the number stays as typed. */
async function ownOrder({ orderNumber, phone, email }) {
  if (!orderNumber) return null;
  const found = await Order.find({ easyOrdersShortId: orderNumber }).sort({ createdAt: -1 }).limit(5).select('customer.phone customer.alternativePhone customer.email assignedTo isTest').lean();
  return found.find((o) => (phone && orderPhones(o).includes(phone)) || (email && email === String(o.customer?.email || '').trim().toLowerCase())) || null;
}

export async function sendComplaint({ kind, type, text, name, phone, email, orderNumber }) {
  const order = await ownOrder({ orderNumber, phone, email });
  // While the page is off, the owner still tries it with a test order.
  if (!order?.isTest && !(await getComplaintSettings()).customerPage) throw say(unprocessable, 'PAGE_CLOSED');
  const mine = await Promise.all([phone, email].filter(Boolean).map((contact) => bumpCounter(countKey('complaint', 'sent', contact), DAY_MS)));
  if (Math.max(...mine) > COMPLAINT_LIMITS.perContactDay) throw tooMany('TOO_MANY');
  if ((await bumpCounter('complaint:sent', HOUR_MS)) > COMPLAINT_LIMITS.perHour) throw say(serviceUnavailable, 'TRY_LATER');

  const c = await openComplaint(
    {
      kind,
      type,
      name: name || '',
      phoneNormalized: phone || null,
      email: email || null,
      order: order?._id || null,
      typedOrder: order || !orderNumber ? '' : String(orderNumber),
      courier: kind === 'complaint' && type === 'courier' ? order?.assignedTo || null : null,
      isTest: Boolean(order?.isTest),
      source: 'site',
    },
    text,
  );
  return { pass: issuePass(c._id), number: c.number, photos: photoRules() };
}

// ---------------------------------------------------------------- following it

async function shape(c) {
  const [messages, photosOf] = await Promise.all([
    // What an employee wrote down for him stays with us: it was not written for his eyes.
    ComplaintMessage.find({ complaint: c._id, $or: [{ kind: 'reply' }, { kind: 'customer', author: null }] }).sort({ createdAt: 1, _id: 1 }).select('kind text createdAt').lean(),
    complaintPhotos(c._id),
  ]);
  return {
    number: c.number,
    kind: c.kind,
    type: c.type,
    status: c.status,
    at: c.createdAt,
    takenByUs: Boolean(c.createdBy),
    canReply: OPEN_STATUSES.includes(c.status),
    canAnswer: c.status === 'solved',
    stars: c.stars,
    messages: messages.map((m) => ({ from: m.kind === 'reply' ? 'us' : 'you', text: m.text, at: m.createdAt, photos: photosOf(m._id).length })),
  };
}

export async function trackComplaint({ number, contact }) {
  // Counted before looking, so the answer never tells whether the number exists.
  const [byNumber, byContact, misses] = await Promise.all([
    bumpCounter(countKey('complaint', 'number', number), HOUR_MS),
    bumpCounter(countKey('complaint', 'contact', contact), HOUR_MS),
    readCounter('complaint:misses', HOUR_MS),
  ]);
  if (byNumber > COMPLAINT_LIMITS.triesPerNumber || byContact > COMPLAINT_LIMITS.triesPerContact || misses >= COMPLAINT_LIMITS.missesPerHour) throw tooMany('TRY_LATER');
  const c = await Complaint.findOne({ number, $or: [{ phoneNormalized: contact }, { email: contact }] });
  if (!c) {
    await bumpCounter('complaint:misses', HOUR_MS);
    throw say(notFound, 'NOT_FOUND');
  }
  return { pass: issuePass(c._id), complaint: await shape(c), photos: photoRules() };
}

export async function viewComplaint({ pass }) {
  return { complaint: await shape(await complaintOfPass(pass)) };
}

async function countWriting(c) {
  if ((await bumpCounter(`complaint:write:${c._id}`, HOUR_MS)) > COMPLAINT_LIMITS.writesPerHour) throw tooMany('TRY_LATER');
}

export async function replyToUs({ pass, text }) {
  const c = await complaintOfPass(pass);
  if (!OPEN_STATUSES.includes(c.status)) throw say(unprocessable, 'NOT_NOW');
  await countWriting(c);
  const now = new Date();
  heard(c, now);
  await forCustomer(() => commit(c, [line(null, 'customer', text)], now));
  return { complaint: await shape(c) };
}

/** After «تم الحل»: yes (with stars, if he likes) closes it, no opens it again. */
export async function answerSolution({ pass, solved, stars, text }) {
  const c = await complaintOfPass(pass);
  if (c.status !== 'solved') throw say(unprocessable, 'NOT_NOW');
  await countWriting(c);
  const now = new Date();
  if (solved) {
    Object.assign(c, { status: 'closed', closedAt: now, stars: stars || null });
    await forCustomer(() => commit(c, [line(null, 'system', `أكّد العميل الحل من الموقع${stars ? `، وتقييمه ${stars} من 5` : ''}`)], now));
  } else {
    await forCustomer(() => reopen(c, [line(null, 'system', 'أعاد العميل فتح الشكوى من الموقع'), line(null, 'customer', text)], now));
  }
  return { complaint: await shape(c) };
}

/** A photo joins what he wrote last, so nothing is ever stored without a complaint. */
export async function addPhoto(pass, buffer) {
  const c = await complaintOfPass(pass);
  const last = OPEN_STATUSES.includes(c.status) && (await ComplaintMessage.findOne({ complaint: c._id, kind: 'customer', author: null, createdAt: { $gt: new Date(Date.now() - HOUR_MS) } }).sort({ createdAt: -1, _id: -1 }).select('_id').lean());
  if (!last) throw say(unprocessable, 'NOT_NOW');
  await forCustomer(() => uploadComplaintPhoto(c._id, last._id, buffer));
}
