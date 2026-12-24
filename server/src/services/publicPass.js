import crypto from 'node:crypto';
import { getConfig } from '../config/env.js';

/**
 * For the customer's pages on the store (exchange requests, complaints): once
 * he proved who he is, he gets a signed pass for that one record, valid for an
 * hour. Nothing is stored for it.
 */
const PASS_MS = 60 * 60 * 1000;
const hmac = (text) => crypto.createHmac('sha256', getConfig().sessionSecret).update(text);

/** `purpose` keeps the pass of one page from opening another. */
export function signedPass(purpose) {
  const sign = (payload) => hmac(`${purpose}|${payload}`).digest('base64url');
  return {
    issue(id, now = Date.now()) {
      const payload = `${id}.${(now + PASS_MS).toString(36)}`;
      return `${payload}.${sign(payload)}`;
    },
    /** The id inside a pass we signed and that is still valid, or null. */
    read(pass, now = Date.now()) {
      const m = /^([a-f\d]{24})\.([a-z\d]{1,12})\.([\w-]{43})$/.exec(String(pass || ''));
      if (!m) return null;
      const given = Buffer.from(m[3]);
      const wanted = Buffer.from(sign(`${m[1]}.${m[2]}`));
      if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return null;
      return parseInt(m[2], 36) > now ? m[1] : null;
    },
  };
}

/** A counter's name for a phone, an email or a number, without keeping the value itself. */
export const countKey = (scope, kind, value) => `${scope}:${kind}:${hmac(`${kind}|${value}`).digest('hex').slice(0, 32)}`;
