import { AppSetting, Ticket, User } from '../models/index.js';
import { OVERDUE_MS } from '../constants/tickets.js';
import { isDuplicateKeyError } from '../utils/errors.js';
import { cairoDate } from './activityService.js';

/**
 * The tickets block of the end-of-day email (SPEC (ح)): only counts and
 * ticket numbers, never a title or any text (free text may hold a phone
 * number). `lastDigestDate` on a small AppSetting row stops a retried cron
 * from sending it twice in one day. Nothing is sent when nothing is waiting.
 */

const KEY = 'ticket_digest';
const MAX_LISTED = 15;

const list = (rows) => {
  const shown = rows.slice(0, MAX_LISTED).map((t) => `#${t.number}`).join('، ');
  return rows.length > MAX_LISTED ? `${shown} …` : shown;
};

/** Lines for the email (empty when nothing waits for the administrator). */
export async function ticketDigestLines(now = new Date()) {
  const admin = await User.findOne({ role: 'admin' }).select('_id').lean();
  if (!admin) return [];
  const sel = 'number';
  const [awaiting, late, unanswered] = await Promise.all([
    Ticket.find({ status: 'awaiting_review' }).sort({ number: 1 }).select(sel).limit(200).lean(),
    Ticket.find({ status: { $in: ['open', 'in_progress', 'reopened'] }, lastActivityAt: { $lt: new Date(now - OVERDUE_MS) } }).sort({ number: 1 }).select(sel).limit(200).lean(),
    Ticket.find({ status: { $in: ['open', 'reopened'] }, assignee: admin._id }).sort({ number: 1 }).select(sel).limit(200).lean(),
  ]);
  // A ticket is listed once, under the first heading that applies.
  const seen = new Set(awaiting.map((t) => t.number));
  const lateOnly = late.filter((t) => !seen.has(t.number));
  lateOnly.forEach((t) => seen.add(t.number));
  const unansweredOnly = unanswered.filter((t) => !seen.has(t.number));
  const lines = [];
  if (awaiting.length) lines.push(`- بانتظار مراجعتك: ${awaiting.length} (${list(awaiting)})`);
  if (lateOnly.length) lines.push(`- متأخرة بلا نشاط أكثر من 48 ساعة: ${lateOnly.length} (${list(lateOnly)})`);
  if (unansweredOnly.length) lines.push(`- مسندة إليك ولم تُرد عليها: ${unansweredOnly.length} (${list(unansweredOnly)})`);
  return lines;
}

/** Claim today's ticket email. False when it was already sent (or claimed) today. */
export async function claimTicketDigest(now = new Date()) {
  const today = cairoDate(now);
  try {
    await AppSetting.findOneAndUpdate({ key: KEY, lastDigestDate: { $ne: today } }, { $set: { lastDigestDate: today } }, { upsert: true });
    return true;
  } catch (err) {
    if (isDuplicateKeyError(err)) return false;
    throw err;
  }
}

/** Put the claim back after a failed send so the next run can try again. */
export async function releaseTicketDigest(now = new Date()) {
  await AppSetting.updateOne({ key: KEY, lastDigestDate: cairoDate(now) }, { $set: { lastDigestDate: null } });
}
