import { AccountSecurity, SecurityAlert, User } from '../models/index.js';
import { ALERT_RETENTION_DAYS } from '../models/SecurityAlert.js';
import { getConfig } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { sendMail } from './mailService.js';
import { admins, closeMatter, setNoticeMailer, tell } from './notificationService.js';
import { claimTicketDigest, releaseTicketDigest, ticketDigestLines } from './ticketDigest.js';

/**
 * Administrator alerts (SPEC (ح)).
 *  - Every alert is an in-app notice on the security page.
 *  - severity "security" also sends an email at once (at most one per alert
 *    per hour, so a burst becomes one email).
 *  - Every alert is a line in the end-of-day email (cron, 18:00 UTC).
 *  - Repeats (same key, unread, within 24 h) are merged: count + lastAt.
 * Raising an alert never throws: a failure is logged only.
 */

const MERGE_WINDOW_MS = 24 * 60 * 60 * 1000;
const EMAIL_THROTTLE_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const ROLE_LABELS = { admin: 'الأدمن', moderator: 'مودريتور', courier: 'مندوب' };

export function actorLabel(user) {
  if (!user) return 'النظام';
  return `${user.name} (${ROLE_LABELS[user.role] || user.role})`;
}

/** The verified personal email of the administrator, or null. */
export async function adminAlertEmail() {
  const admin = await User.findOne({ role: 'admin' }).select('_id').lean();
  if (!admin) return null;
  const sec = await AccountSecurity.findOne({ user: admin._id }).select('email emailVerifiedAt').lean();
  return sec?.email && sec.emailVerifiedAt ? sec.email : null;
}

function appLink(path = '/admin/security') {
  const origin = getConfig().clientOrigins[0];
  return origin ? `${origin}${path}` : '';
}

async function emailNow(alert) {
  const to = await adminAlertEmail();
  if (!to) return { ok: false, reason: 'NO_VERIFIED_EMAIL' };
  const times = alert.count > 1 ? ` (تكرر ${alert.count} مرات)` : '';
  return sendMail({
    to,
    subject: 'تنبيه أمني من نظام سوليتا',
    text: `${alert.message}${times}\n\nالوقت: ${new Date(alert.lastAt).toISOString()}\nالمنفّذ: ${alert.actor?.name || 'النظام'}\n\nراجع صفحة «الأمان والتنبيهات»: ${appLink()}\n\nإن لم تكن أنت، غيّر كلمة المرور فورًا.`,
  });
}

/**
 * @param {object} a
 * @param {string} a.type     machine type, e.g. "login_locked"
 * @param {string} a.message  short Arabic line (never a customer phone)
 * @param {object} [a.actor]  the user who caused it (null = system)
 * @param {string} [a.key]    merge key (default type + actor)
 * @param {'security'|'normal'} [a.severity]
 */
export async function raiseAlert({ type, message, actor = null, key, severity = 'normal' }) {
  try {
    const now = new Date();
    const mergeKey = key || `${type}:${actor?._id || 'system'}`;
    const actorDoc = actor ? { user: actor._id, name: actor.name, role: actor.role } : { user: null, name: 'النظام', role: 'system' };
    let alert = await SecurityAlert.findOneAndUpdate(
      { key: mergeKey, readAt: null, firstAt: { $gte: new Date(now - MERGE_WINDOW_MS) } },
      // A merged repeat shows up again in the next end-of-day email.
      { $inc: { count: 1 }, $set: { lastAt: now, message, actor: actorDoc, digestedAt: null } },
      { returnDocument: 'after' },
    );
    if (!alert) {
      alert = await SecurityAlert.create({
        key: mergeKey,
        type,
        severity,
        message,
        actor: actorDoc,
        firstAt: now,
        lastAt: now,
        expiresAt: new Date(now.getTime() + ALERT_RETENTION_DAYS * DAY_MS),
      });
      if (severity === 'security') await tell({ users: await admins(), type: 'security', message, key: `security:${alert._id}`, url: '/admin/security' });
    }
    if (severity === 'security' && (!alert.emailedAt || now - alert.emailedAt > EMAIL_THROTTLE_MS)) {
      // Claim the email slot first so concurrent repeats do not all send.
      const claimed = await SecurityAlert.updateOne(
        { _id: alert._id, emailedAt: alert.emailedAt ?? null },
        { $set: { emailedAt: now } },
      );
      if (claimed.modifiedCount) await emailNow(alert);
    }
    return alert;
  } catch (err) {
    logger.warn('Failed to raise alert', { type, error: err.message });
    return null;
  }
}

export async function listAlerts({ limit = 50 } = {}) {
  const [items, unread] = await Promise.all([
    SecurityAlert.find({}).sort({ lastAt: -1 }).limit(Math.min(limit, 200)).lean(),
    SecurityAlert.countDocuments({ readAt: null }),
  ]);
  return {
    unread,
    items: items.map((a) => ({
      id: String(a._id),
      type: a.type,
      severity: a.severity,
      message: a.message,
      actorName: a.actor?.name || null,
      count: a.count,
      firstAt: a.firstAt,
      lastAt: a.lastAt,
      read: Boolean(a.readAt),
    })),
  };
}

export function unreadAlertCount() {
  return SecurityAlert.countDocuments({ readAt: null });
}

/** The administrator opened the security page: its notices leave the bell. */
export const closeSecurityNotices = () => closeMatter({ type: 'security' });

// None of his devices took a notice that matters: an email instead.
setNoticeMailer(async (lines) => {
  const to = await adminAlertEmail();
  if (to) await sendMail({ to, subject: `تنبيه من نظام سوليتا: ${lines[0].split('.')[0]}`, text: `${lines.join('\n')}\n\nافتح النظام: ${appLink('/admin?bell=1')}\n\nوصلك هذا الإيميل لأن الإشعار لم يصل إلى أي جهاز من أجهزتك.` });
});

export async function markAlertsRead() {
  await SecurityAlert.updateMany({ readAt: null }, { $set: { readAt: new Date() } });
}

/**
 * End-of-day email: every alert not yet in a digest, plus the tickets block
 * (counts and numbers of what waits for the administrator, never titles).
 * Sends nothing when there is nothing new. Alerts and the day's ticket block
 * are claimed before sending (a retried cron finds nothing) and released
 * again if the email fails.
 */
export async function sendDailyDigest(now = new Date()) {
  let pending = await SecurityAlert.find({ digestedAt: null, lastAt: { $lte: now } }).sort({ lastAt: 1 }).limit(200).lean();
  const ticketLines = await ticketDigestLines(now).catch(() => []);
  if (!pending.length && !ticketLines.length) return { sent: false, reason: 'NOTHING_NEW', count: 0 };
  const to = await adminAlertEmail();
  if (!to) return { sent: false, reason: 'NO_VERIFIED_EMAIL', count: pending.length };
  // The ticket block goes out once a day, whatever the number of cron runs.
  const withTickets = ticketLines.length > 0 && (await claimTicketDigest(now));
  const ids = pending.map((a) => a._id);
  if (ids.length) {
    await SecurityAlert.updateMany({ _id: { $in: ids }, digestedAt: null }, { $set: { digestedAt: now } });
    // Only what this run took: another run at the same moment has the rest.
    pending = await SecurityAlert.find({ _id: { $in: ids }, digestedAt: now }).sort({ lastAt: 1 }).lean();
  }
  if (!pending.length && !withTickets) return { sent: false, reason: 'NOTHING_NEW', count: 0 };
  const sections = [];
  if (pending.length) {
    const lines = pending.map((a) => {
      const times = a.count > 1 ? ` (×${a.count})` : '';
      const mark = a.severity === 'security' ? '[أمني] ' : '';
      return `- ${mark}${a.message}${times}`;
    });
    sections.push(`تنبيهات اليوم:\n\n${lines.join('\n')}\n\nالتفاصيل: ${appLink()}`);
  }
  if (withTickets) sections.push(`التذاكر:\n\n${ticketLines.join('\n')}\n\nافتح التذاكر: ${appLink('/admin/tickets')}`);
  const result = await sendMail({
    to,
    subject: pending.length ? `ملخص تنبيهات سوليتا اليوم (${pending.length})` : 'ملخص تذاكر سوليتا اليوم',
    text: sections.join('\n\n---\n\n'),
  });
  if (!result.ok) {
    if (ids.length) await SecurityAlert.updateMany({ _id: { $in: ids }, digestedAt: now }, { $set: { digestedAt: null } });
    if (withTickets) await releaseTicketDigest(now);
    return { sent: false, reason: result.reason, count: pending.length };
  }
  return { sent: true, count: pending.length, tickets: withTickets ? ticketLines.length : 0 };
}
