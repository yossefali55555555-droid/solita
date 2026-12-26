import { COMPLAINT_KEEP_MS, COMPLAINT_SOURCES, COMPLAINT_TYPES, SOLVED_CLOSE_MS } from '../constants/complaints.js';
import { Complaint, ComplaintMessage } from '../models/index.js';
import { recordActivitySafely } from './activityService.js';
import { raiseAlert } from './alertService.js';
import { isLate } from './complaintService.js';

/** Feature 4: what happens to complaints with nobody pressing anything, and the owner's figures. */

const BATCH = 100;
const DAY_MS = 86_400_000;

/** Background job: one alert per missed deadline (in the app and the end-of-day email), and solved ones close after a week. */
export async function runComplaintUpkeep(now = new Date()) {
  const late = await Complaint.find({ kind: 'complaint', status: { $in: ['received', 'reviewing'] }, isTest: false, lateAlertedAt: null, $or: [{ replyDue: { $lt: now } }, { solveDue: { $lt: now } }] })
    .select('number kind status replyDue solveDue')
    .limit(BATCH)
    .lean();
  for (const c of late.filter((x) => isLate(x, now))) {
    // Still as it was read: someone may have answered a moment ago.
    const same = { status: c.status, replyDue: c.replyDue ?? null, solveDue: c.solveDue ?? null };
    const claimed = await Complaint.updateOne({ _id: c._id, lateAlertedAt: null, ...same }, { $set: { lateAlertedAt: now } });
    const why = c.replyDue && c.replyDue < now ? 'العميل ينتظر ردًا منذ أكثر من 24 ساعة' : 'لم تُحل خلال 3 أيام عمل';
    if (claimed.modifiedCount) await raiseAlert({ type: 'complaint_late', key: `complaint_late:${c._id}`, message: `الشكوى رقم ${c.number} متأخرة: ${why}.` });
  }
  const closed = await Complaint.updateMany({ status: 'solved', solvedAt: { $lt: new Date(now - SOLVED_CLOSE_MS) } }, { $set: { status: 'closed', closedAt: now }, $inc: { __v: 1 } });
  return { late: late.length, closed: closed.modifiedCount || 0 };
}

/** Daily: two years after closing, the complaint and its conversation are deleted (the privacy policy says so). */
export async function purgeOldComplaints(now = new Date()) {
  const old = await Complaint.find({ status: 'closed', closedAt: { $lt: new Date(now - COMPLAINT_KEEP_MS) } }).select('_id').limit(BATCH).lean();
  if (!old.length) return { purged: 0 };
  const ids = old.map((c) => c._id);
  await ComplaintMessage.deleteMany({ complaint: { $in: ids } });
  const { deletedCount } = await Complaint.deleteMany({ _id: { $in: ids } });
  await recordActivitySafely({ actor: null, action: 'complaint.purged', sentence: `الحذف التلقائي: حُذفت ${deletedCount} من الشكاوى والمقترحات المغلقة منذ أكثر من سنتين` });
  return { purged: deletedCount };
}

const average = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

export async function complaintStats({ days }, now = new Date()) {
  const rows = await Complaint.find({ createdAt: { $gte: new Date(now - days * DAY_MS) }, isTest: false })
    .select('kind type source status createdAt firstReplyAt solvedAt waitedMs reopenCount stars')
    .lean();
  const complaints = rows.filter((c) => c.kind === 'complaint');
  const tally = (key, labels) =>
    Object.entries(labels)
      .map(([k, label]) => ({ key: k, label, count: complaints.filter((c) => c[key] === k).length }))
      .filter((x) => x.count)
      .sort((a, b) => b.count - a.count);
  const solved = complaints.filter((c) => c.solvedAt);
  return {
    complaints: complaints.length,
    ideas: rows.length - complaints.length,
    solved: solved.length,
    reopened: complaints.filter((c) => c.reopenCount > 0).length,
    replyHours: average(complaints.filter((c) => c.firstReplyAt).map((c) => (c.firstReplyAt - c.createdAt) / 3_600_000)),
    solveDays: average(solved.map((c) => Math.max(0, c.solvedAt - c.createdAt - c.waitedMs) / DAY_MS)),
    stars: average(complaints.filter((c) => c.stars).map((c) => c.stars)),
    byType: tally('type', COMPLAINT_TYPES.complaint),
    bySource: tally('source', COMPLAINT_SOURCES),
  };
}
