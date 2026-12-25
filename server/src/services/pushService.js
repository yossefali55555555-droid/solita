import * as webpush from 'web-push';
import { MAX_DEVICES } from '../constants/notifications.js';
import { getConfig } from '../config/env.js';
import { PushSubscription } from '../models/index.js';
import { badRequest } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

/** Web Push: rings the browsers and phones a person agreed on. Free: the browser makers carry the messages. */

const TIMEOUT_MS = 5000;
const TTL_S = 12 * 60 * 60; // a phone that was off longer than this has the bell

// The server posts to an address the browser gives us, so only the real push services are accepted.
const HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];

let transport = null;
/** Tests capture messages instead of sending them: fn(subscription, payload object, options). */
export function setPushTransport(fn) {
  transport = fn;
}

let demoKeys = null;
function keys() {
  const { push, mockMode } = getConfig();
  if (push.publicKey && push.privateKey) return push;
  // The demo database lives in memory, so its keys may too.
  if (mockMode) return { ...push, ...(demoKeys ||= webpush.generateVAPIDKeys()) };
  return null;
}

export const pushKey = () => keys()?.publicKey || null;
export const pushReady = () => Boolean(transport || keys());

function assertPushAddress(endpoint) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw badRequest('عنوان الجهاز غير صالح');
  }
  if (url.protocol !== 'https:' || url.port || url.username || !HOSTS.some((h) => h.test(url.hostname))) throw badRequest('هذا المتصفح غير مدعوم للإشعارات', 'PUSH_HOST_NOT_ALLOWED');
}

export async function addDevice(user, { endpoint, keys: k }) {
  assertPushAddress(endpoint);
  // A shared computer: the device rings for whoever switched it on last.
  await PushSubscription.updateOne({ endpoint }, { $set: { user: user._id, keys: k } }, { upsert: true });
  const old = await PushSubscription.find({ user: user._id }).sort({ updatedAt: -1 }).skip(MAX_DEVICES).select('_id').lean();
  if (old.length) await PushSubscription.deleteMany({ _id: { $in: old.map((d) => d._id) } });
}

export const removeDevice = (user, endpoint) => PushSubscription.deleteOne({ user: user._id, endpoint });
export const countDevices = (userId) => PushSubscription.countDocuments({ user: userId });
export const forgetDevices = (userId, session) => PushSubscription.deleteMany({ user: userId }, session ? { session } : {});

async function sendOne(device, payload, urgent) {
  const options = { TTL: TTL_S, urgency: urgent ? 'high' : 'normal', timeout: TIMEOUT_MS };
  try {
    if (transport) await transport(device, payload, options);
    else {
      const { subject, publicKey, privateKey } = keys();
      await webpush.sendNotification({ endpoint: device.endpoint, keys: device.keys }, JSON.stringify(payload), { ...options, vapidDetails: { subject, publicKey, privateKey } });
    }
    await PushSubscription.updateOne({ _id: device._id }, { $set: { lastOkAt: new Date() } }, { timestamps: false });
    return true;
  } catch (err) {
    // Gone: the app was removed or the permission was taken back.
    if (err.statusCode === 404 || err.statusCode === 410) await PushSubscription.deleteOne({ _id: device._id });
    else logger.warn('Push message not accepted', { status: err.statusCode, error: err.statusCode ? undefined : err.message });
    return false;
  }
}

/** Ring every device of a person (or only one). Returns how many took it; never throws. */
export async function ring(userId, payload, { urgent = false, endpoint } = {}) {
  if (!pushReady()) return 0;
  const devices = await PushSubscription.find({ user: userId, ...(endpoint ? { endpoint } : {}) }).lean();
  const results = await Promise.all(devices.map((d) => sendOne(d, payload, urgent)));
  return results.filter(Boolean).length;
}
