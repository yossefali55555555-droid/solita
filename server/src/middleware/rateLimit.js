import { rateLimit } from 'express-rate-limit';
import { RateLimitCounter } from '../models/index.js';

/**
 * express-rate-limit store backed by MongoDB, so limits hold across
 * serverless instances (an in-memory store would reset on every cold start
 * and is not shared between concurrent instances).
 */
export class MongoRateLimitStore {
  constructor(prefix) {
    this.prefix = prefix;
    this.localKeys = false;
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  key(k) {
    return `${this.prefix}:${k}`;
  }

  async get(key) {
    const doc = await RateLimitCounter.findOne({ key: this.key(key), resetAt: { $gt: new Date() } }).lean();
    return doc ? { totalHits: doc.count, resetTime: doc.resetAt } : undefined;
  }

  async increment(key) {
    const now = new Date();
    const id = this.key(key);
    // Reset an expired window first, then increment atomically.
    await RateLimitCounter.updateOne(
      { key: id, resetAt: { $lte: now } },
      { $set: { count: 0, resetAt: new Date(now.getTime() + this.windowMs) } },
    );
    try {
      const doc = await RateLimitCounter.findOneAndUpdate(
        { key: id },
        { $inc: { count: 1 }, $setOnInsert: { resetAt: new Date(now.getTime() + this.windowMs) } },
        { upsert: true, returnDocument: 'after' },
      ).lean();
      return { totalHits: doc.count, resetTime: doc.resetAt };
    } catch (err) {
      if (err?.code === 11000) return this.increment(key); // concurrent upsert race
      throw err;
    }
  }

  async decrement(key) {
    await RateLimitCounter.updateOne({ key: this.key(key), count: { $gt: 0 } }, { $inc: { count: -1 } });
  }

  async resetKey(key) {
    await RateLimitCounter.deleteOne({ key: this.key(key) });
  }
}

const tooMany = (message) => ({ error: { code: 'RATE_LIMITED', message } });

export function loginRateLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    store: new MongoRateLimitStore('login'),
    message: tooMany('محاولات تسجيل دخول كثيرة. انتظر 15 دقيقة ثم حاول مرة أخرى.'),
    passOnStoreError: false,
  });
}

/** Second stage of the admin sign-in: wrong codes per IP (the pre-auth record also burns after 5). */
export function mfaRateLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 15,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    store: new MongoRateLimitStore('mfa'),
    message: tooMany('محاولات تحقق كثيرة. انتظر 15 دقيقة ثم حاول مرة أخرى.'),
    passOnStoreError: false,
  });
}

export function webhookRateLimiter() {
  return rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new MongoRateLimitStore('webhook'),
    message: tooMany('Too many requests'),
    passOnStoreError: true,
  });
}

export function apiRateLimiter() {
  return rateLimit({
    windowMs: 60 * 1000,
    limit: 600,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new MongoRateLimitStore('api'),
    message: tooMany('طلبات كثيرة جداً، حاول بعد قليل.'),
    passOnStoreError: true,
  });
}

/** Storefront events: per IP. Generous because mobile carriers put many shoppers behind one IP. */
export function publicEventsRateLimiter({ limit = 120 } = {}) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new MongoRateLimitStore('public-events'),
    message: tooMany('Too many requests'),
    passOnStoreError: true,
  });
}

/** Public coupon check: per IP, tighter than events (guessing codes is the abuse case). */
export function publicCouponCheckRateLimiter({ limit = 30 } = {}) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new MongoRateLimitStore('public-coupon-check'),
    message: tooMany('Too many requests'),
    passOnStoreError: true,
  });
}

/** Public site configuration: per IP (the CDN cache absorbs most reads). */
export function publicConfigRateLimiter({ limit = 120 } = {}) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new MongoRateLimitStore('public-config'),
    message: tooMany('Too many requests'),
    passOnStoreError: true,
  });
}

/** Tracking-page cancellation: per IP (a customer presses the button once or twice). */
export function publicOrderCancelRateLimiter({ limit = 10 } = {}) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new MongoRateLimitStore('public-order-cancel'),
    message: tooMany('Too many requests'),
    passOnStoreError: false,
  });
}

/** «طلب تعديل» on the tracking page, per IP: reading the state is one request per page view. */
export function publicOrderEditRateLimiter({ limit = 30 } = {}) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new MongoRateLimitStore('public-order-edit'),
    message: tooMany('Too many requests'),
    passOnStoreError: false,
  });
}

/** The customer's rating page, per IP. The link is signed, so this only stops floods. */
export function publicRatingRateLimiter(name, limit) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new MongoRateLimitStore(`public-rating-${name}`),
    message: tooMany('محاولات كثيرة. يُرجى الانتظار دقيقة ثم المحاولة مرة أخرى.'),
    passOnStoreError: false,
  });
}

/** The customer's pages on the store (`group`: exchange, complaint), per IP. `name` keeps the counters apart; the tight ones are the lookups (guessing). */
export function publicFormRateLimiter(group, name, limit) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new MongoRateLimitStore(`public-${group}-${name}`),
    message: tooMany('محاولات كثيرة. يُرجى الانتظار دقيقة ثم المحاولة مرة أخرى.'),
    passOnStoreError: false,
  });
}
