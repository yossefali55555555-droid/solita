import { summaryFor } from '../services/dailySummaryService.js';
import { publicUser } from '../models/index.js';
import { getConfig } from '../config/env.js';
import { preAuthCookieName, sessionCookieName, sessionCookieOptions } from '../middleware/auth.js';
import { createCsrfToken, csrfCookieName, isValidCsrfToken, setCsrfCookie } from '../middleware/csrf.js';
import { changeOwnPassword, completeMfaLogin, login, logout, reissueSession } from '../services/authService.js';
import * as mfa from '../services/mfaService.js';
import { closeSecurityNotices, listAlerts, markAlertsRead, unreadAlertCount } from '../services/alertService.js';
import * as notices from '../services/notificationService.js';
import * as push from '../services/pushService.js';
import { recordActivity } from '../services/activityService.js';
import { badRequest } from '../utils/errors.js';
import { effectivePermissions, isAdmin, isStaff } from '../services/permissionService.js';
import { unreadCount as unreadTickets } from '../services/ticketService.js';
import { recordLogin } from '../services/activityService.js';

/** The signed-in user + effective permissions (null for couriers). */
function sessionUser(user) {
  return { ...publicUser(user), templateName: user.templateName || null, permissions: effectivePermissions(user) };
}

/**
 * The session user plus the small counters the layout shows: the unread tickets
 * count (staff; one indexed query, so no extra request is ever needed) and, for
 * the admin only, a short security summary for the banner and the menu badge.
 */
async function withSecurity(user) {
  const base = sessionUser(user);
  if (isStaff(user)) base.tickets = { unread: await unreadTickets(user).catch(() => 0) };
  if (user.role !== 'admin') return base;
  const [sec, unreadAlerts] = await Promise.all([mfa.getSecurity(user._id), unreadAlertCount()]);
  return { ...base, security: { mfaEnabled: mfa.isMfaEnabled(sec), emailLinked: Boolean(sec?.emailVerifiedAt), unreadAlerts } };
}

function setSession(res, token, expiresAt) {
  res.cookie(sessionCookieName(), token, sessionCookieOptions(expiresAt));
  res.clearCookie(preAuthCookieName(), { ...sessionCookieOptions(), expires: undefined });
  // Rotate the CSRF token at sign-in.
  const csrfToken = createCsrfToken();
  setCsrfCookie(res, csrfToken);
  return csrfToken;
}

function issueCsrf(req, res) {
  const existing = req.cookies?.[csrfCookieName()];
  const token = existing && isValidCsrfToken(existing) ? existing : createCsrfToken();
  setCsrfCookie(res, token);
  return token;
}

export function csrf(req, res) {
  res.json({ csrfToken: issueCsrf(req, res) });
}

export async function postLogin(req, res) {
  const { identifier, password } = req.valid.body;
  const result = await login({ identifier, password, userAgent: req.get('user-agent'), ip: req.ip });
  if (result.mfaRequired) {
    // Stage two: only a short pre-auth cookie, no session and no user data.
    res.cookie(preAuthCookieName(), result.preauthToken, sessionCookieOptions(result.preauthExpiresAt));
    return res.json({ mfaRequired: true, expiresAt: result.preauthExpiresAt });
  }
  const csrfToken = setSession(res, result.token, result.expiresAt);
  await recordLogin(result.user, { userAgent: req.get('user-agent') });
  res.json({ user: await withSecurity(result.user), csrfToken, mockMode: getConfig().mockMode });
}

export async function postMfaVerify(req, res) {
  const result = await completeMfaLogin({
    preauthToken: req.cookies?.[preAuthCookieName()],
    code: req.valid.body.code,
    userAgent: req.get('user-agent'),
    ip: req.ip,
  });
  const csrfToken = setSession(res, result.token, result.expiresAt);
  await recordLogin(result.user, { userAgent: req.get('user-agent') });
  res.json({
    user: await withSecurity(result.user),
    csrfToken,
    mockMode: getConfig().mockMode,
    usedRecovery: result.usedRecovery,
    recoveryLeft: result.recoveryLeft,
  });
}

export async function postLogout(req, res) {
  await logout(req.sessionToken);
  res.clearCookie(sessionCookieName(), { ...sessionCookieOptions(), expires: undefined });
  res.json({ ok: true });
}

export async function getMe(req, res) {
  res.json({ user: await withSecurity(req.user), mockMode: getConfig().mockMode, csrfToken: issueCsrf(req, res) });
}

export async function postChangePassword(req, res) {
  await changeOwnPassword(req.user, req.valid.body);
  // All sessions were revoked; issue a new one for this device. It keeps
  // its 2FA check: the user just proved the current password here.
  const { token, expiresAt } = await reissueSession(req.user, req.authSession, { userAgent: req.get('user-agent') });
  res.cookie(sessionCookieName(), token, sessionCookieOptions(expiresAt));
  req.user.mustChangePassword = false;
  res.json({ user: await withSecurity(req.user) });
}

export async function getNotifications(req, res) {
  res.json(await notices.listNotifications(req.user));
}

export async function postNotificationsRead(req, res) {
  await notices.markAllRead(req.user);
  res.json({ ok: true });
}

export async function postNotificationSeen(req, res) {
  await notices.markSeen(req.user, req.valid.params.id);
  res.json({ ok: true });
}

export async function getDailySummary(req, res) {
  res.json({ rows: await summaryFor(req.user, new Date(), { withStore: true }) });
}

export async function getNotificationPrefs(req, res) {
  res.json(await notices.getPrefs(req.user));
}

/** Each person's own choices. The value of a big order is the administrator's, for everyone, so it is logged. */
export async function patchNotificationPrefs(req, res) {
  const { bigOrder, ...choices } = req.valid.body;
  if (bigOrder !== undefined) {
    if (!isAdmin(req.user)) throw badRequest('حد الطلب الكبير يحدده المدير فقط');
    const before = await notices.bigOrderValue();
    await notices.setBigOrderValue(bigOrder);
    if (before !== bigOrder) await recordActivity({ actor: req.user, action: 'settings.big_order', sentence: `تغيير حد الطلب الكبير من ${before / 100} إلى ${bigOrder / 100} ج.م`, before: { bigOrder: before }, after: { bigOrder } });
  }
  res.json(await notices.setPrefs(req.user, choices));
}

/** The key a device needs (null = notifications are not set up on the server yet) and how many devices he has. */
export async function getPush(req, res) {
  res.json({ key: push.pushKey(), devices: await push.countDevices(req.user._id) });
}

export async function postPushOn(req, res) {
  await push.addDevice(req.user, req.valid.body);
  res.json({ ok: true });
}

export async function postPushOff(req, res) {
  await push.removeDevice(req.user, req.valid.body.endpoint);
  res.json({ ok: true });
}

export async function postPushTest(req, res) {
  const sent = await push.ring(req.user._id, { title: 'سوليتا', body: 'الإشعارات تعمل على هذا الجهاز', url: '/', tag: 'test' }, { endpoint: req.valid.body.endpoint });
  res.json({ sent });
}

// ---------------- Step-up and admin security (phase 3) ----------------

export async function postStepUp(req, res) {
  res.json(await mfa.performStepUp(req.user, req.authSession, req.valid.body));
}

export async function getSecurity(req, res) {
  res.json(await mfa.securityStatus(req.user));
}

export async function postMfaSetup(req, res) {
  res.json(await mfa.beginTotpSetup(req.user));
}

export async function postMfaConfirm(req, res) {
  res.json(await mfa.confirmTotpSetup(req.user, req.authSession, req.valid.body.code));
}

export async function postRecoveryCodes(req, res) {
  res.json(await mfa.regenerateRecoveryCodes(req.user));
}

export async function postSecurityEmail(req, res) {
  res.json(await mfa.startEmailLink(req.user, req.valid.body.email));
}

export async function postSecurityEmailVerify(req, res) {
  res.json(await mfa.confirmEmailLink(req.user, req.valid.body.code));
}

export async function postSecurityEmailTest(req, res) {
  res.json(await mfa.sendTestEmail(req.user));
}

export async function getAlerts(req, res) {
  await closeSecurityNotices();
  res.json(await listAlerts());
}

export async function postAlertsRead(req, res) {
  await markAlertsRead();
  res.json({ ok: true });
}
