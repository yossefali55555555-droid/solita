import { getConfig } from '../config/env.js';
import { User } from '../models/index.js';
import { adminAlertEmail } from './alertService.js';
import { bumpCounter } from './counterService.js';
import { sendMail } from './mailService.js';
import { logger } from '../utils/logger.js';

/**
 * Ticket emails (SPEC (و) + owner additions 2026-11-30). A mail only says
 * that a ticket needs you: the ticket number, who it is from and a link.
 * Never the title or any text (free text may contain a customer number).
 * Sent through the existing Gmail SMTP; a failure is logged and ignored, the
 * ticket is never affected. Replies are not mailed (they only count in the app).
 */

const MAIL_WAIT_MS = 4000;
// One person cannot turn the owner's mailbox (or Gmail's daily limit) into a target: after 10 ticket
// mails from the same sender in an hour the mails stop, the in-app counter still works.
const MAILS_PER_SENDER_HOUR = 10;
const HOUR_MS = 60 * 60 * 1000;

function ticketLink(ticket) {
  const origin = getConfig().clientOrigins[0];
  return origin ? `${origin}/admin/tickets/${ticket._id}` : '';
}

/** The address a person receives tickets on: the administrator's verified email, or a moderator's own (may be empty). */
export async function ticketEmailOf(user) {
  if (!user) return null;
  if (user.role === 'admin') return adminAlertEmail();
  const fresh = user.email !== undefined ? user : await User.findById(user._id).select('email').lean();
  return fresh?.email || null;
}

async function send(to, subject, lines) {
  // The serverless function may freeze right after replying, so wait a short while for the mail (never longer).
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, reason: 'TIMEOUT' }), MAIL_WAIT_MS);
  });
  try {
    return await Promise.race([sendMail({ to, subject, text: lines.filter(Boolean).join('\n') }), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** A ticket was opened for someone, or handed to him by the administrator. */
export async function emailAssigned(ticket, sender, recipient) {
  try {
    const to = await ticketEmailOf(recipient);
    if (!to) return { ok: false, reason: 'NO_EMAIL' }; // no address: the in-app counter is the notice
    if ((await bumpCounter(`ticketmail:${sender._id}`, HOUR_MS)) > MAILS_PER_SENDER_HOUR) return { ok: false, reason: 'THROTTLED' };
    return await send(to, `تذكرة رقم ${ticket.number} من ${sender.name}`, [
      `وصلتك تذكرة جديدة رقم ${ticket.number} من ${sender.name}.`,
      ticketLink(ticket) && `افتحها من هنا: ${ticketLink(ticket)}`,
    ]);
  } catch (err) {
    logger.warn('Ticket email failed', { error: err.message });
    return { ok: false, reason: 'ERROR' };
  }
}

/** A solution (or a request to close) is waiting for the administrator's review. */
export async function emailSolution(ticket, sender) {
  try {
    const to = await adminAlertEmail();
    if (!to) return { ok: false, reason: 'NO_EMAIL' };
    return await send(to, `تذكرة رقم ${ticket.number} بانتظار مراجعتك`, [
      `التذكرة رقم ${ticket.number} قدّم ${sender.name} فيها الحل أو طلب إغلاقها، وهي بانتظار مراجعتك.`,
      ticketLink(ticket) && `راجعها من هنا: ${ticketLink(ticket)}`,
    ]);
  } catch (err) {
    logger.warn('Ticket email failed', { error: err.message });
    return { ok: false, reason: 'ERROR' };
  }
}
