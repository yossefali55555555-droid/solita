import { publicProductImage } from '../controllers/stockController.js';
import express, { Router } from 'express';
import cors from 'cors';
import { getConfig } from '../config/env.js';
import { connectDb } from '../db/connect.js';
import { notFoundHandler } from '../middleware/errorHandler.js';
import { publicConfigRateLimiter, publicCouponCheckRateLimiter, publicEventsRateLimiter, publicFormRateLimiter, publicOrderCancelRateLimiter, publicOrderEditRateLimiter, publicRatingRateLimiter } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import { badRequest, forbidden } from '../utils/errors.js';
import { couponCheckBody, eventsEnvelopeSchema, orderCancelBody, PUBLIC_BODY_LIMIT } from '../validators/storefront.js';
import { answerSolutionBody, customerReplyBody, passBody, sendComplaintBody, trackComplaintBody } from '../validators/complaints.js';
import { openRatingBody, sendRatingBody } from '../validators/ratings.js';
import { exchangeLookupBody, requestPlanBody, sendRequestBody } from '../validators/exchanges.js';
import { customerEditBody } from '../validators/orderEdit.js';
import { customerEdit } from '../controllers/orderEditController.js';
import * as pub from '../controllers/publicController.js';
import * as couponCtl from '../controllers/couponController.js';
import * as complaint from '../controllers/customerComplaintController.js';
import * as xreq from '../controllers/exchangeRequestController.js';
import * as rating from '../controllers/ratingController.js';

const normalizeOrigin = (o) => String(o || '').replace(/\/+$/, '');

/**
 * Public storefront API (/api/public/*): no login, no cookies, no CSRF.
 *  - CORS only for STOREFRONT_ORIGINS (default https://solita.myeasyorders.com).
 *  - POST requests must carry an allowed Origin header.
 *  - Bodies are limited to 32 KB; JSON or text/plain JSON (navigator.sendBeacon).
 *  - Per-IP rate limits backed by MongoDB.
 * Mounted before the dashboard middleware, so the dashboard's CORS, session
 * and CSRF rules are unchanged.
 */
export function buildPublicRouter() {
  const config = getConfig();
  // Local demo (never in production): the storefront page is tried from the dashboard's own address.
  const origins = config.mockMode ? [...config.storefrontOrigins, ...config.clientOrigins] : config.storefrontOrigins;
  const isStorefront = (origin) => origins.includes(normalizeOrigin(origin));
  const r = Router();

  r.use((_req, res, next) => {
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  });
  r.use(
    cors({
      origin(origin, cb) {
        cb(null, Boolean(origin) && isStorefront(origin));
      },
      credentials: false,
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'X-Exchange-Pass', 'X-Complaint-Pass'],
      maxAge: 600,
    }),
  );
  r.use(express.json({ limit: PUBLIC_BODY_LIMIT, strict: true }));
  r.use(express.text({ type: 'text/plain', limit: PUBLIC_BODY_LIMIT }));
  r.use((req, _res, next) => {
    if (typeof req.body !== 'string') return next();
    try {
      req.body = JSON.parse(req.body);
      next();
    } catch {
      next(badRequest('صيغة البيانات غير صحيحة', 'INVALID_JSON'));
    }
  });
  r.use(async (_req, _res, next) => {
    await connectDb();
    next();
  });

  const requireStorefrontOrigin = (req, _res, next) => {
    if (isStorefront(req.get('origin'))) return next();
    next(forbidden('مصدر الطلب غير مسموح', 'BAD_ORIGIN'));
  };

  r.get('/site-config', publicConfigRateLimiter(), pub.getSiteConfig);
  // Phase 5: the pictures of products made in the dashboard. The store shows them, so no origin is asked for.
  r.get('/product-images/:id', publicProductImage);
  r.get('/size-guide', publicConfigRateLimiter(), pub.getPublicSizeGuide);
  r.post(
    '/events',
    requireStorefrontOrigin,
    publicEventsRateLimiter(),
    validate({ body: eventsEnvelopeSchema }),
    pub.postEvents,
  );
  r.post(
    '/coupon-check',
    requireStorefrontOrigin,
    publicCouponCheckRateLimiter(),
    validate({ body: couponCheckBody }),
    couponCtl.publicCouponCheck,
  );
  r.post(
    '/order-cancel',
    requireStorefrontOrigin,
    publicOrderCancelRateLimiter(),
    validate({ body: orderCancelBody }),
    pub.postOrderCancel,
  );

  // Phase 4: «طلب تعديل» on the tracking page.
  r.post('/order-edit', requireStorefrontOrigin, publicOrderEditRateLimiter(), validate({ body: customerEditBody }), customerEdit);

  const photoBody = express.raw({ type: ['image/webp', 'image/jpeg', 'image/png'], limit: '420kb' });

  // Feature 2-4: exchange and return requests. The order is proven once (lookup); the signed pass it
  // returns is checked again by every other call. A photo is sent as the raw image, one per call.
  const exchange = (path, name, limit, ...rest) => r.post(`/exchange/${path}`, requireStorefrontOrigin, publicFormRateLimiter('exchange', name, limit), ...rest);
  r.get('/exchange/products', publicConfigRateLimiter(), xreq.publicProducts);
  exchange('lookup', 'lookup', 10, validate({ body: exchangeLookupBody }), xreq.publicLookup);
  exchange('plan', 'plan', 60, validate({ body: requestPlanBody }), xreq.publicPlan);
  exchange('photos', 'photos', 15, xreq.requirePass, photoBody, xreq.publicPhoto);
  exchange('requests', 'send', 6, validate({ body: sendRequestBody }), xreq.publicSend);

  // Feature 4: complaints and suggestions. Anyone may send one; reading one again needs its number and his contact.
  const complaints = (path, name, limit, ...rest) => r.post(`/complaints${path}`, requireStorefrontOrigin, publicFormRateLimiter('complaint', name, limit), ...rest);
  r.get('/complaints/settings', publicConfigRateLimiter(), complaint.settings);
  complaints('', 'send', 5, validate({ body: sendComplaintBody }), complaint.send);
  complaints('/track', 'track', 10, validate({ body: trackComplaintBody }), complaint.track);
  complaints('/view', 'view', 30, validate({ body: passBody }), complaint.view);
  complaints('/reply', 'reply', 6, validate({ body: customerReplyBody }), complaint.reply);
  complaints('/answer', 'answer', 6, validate({ body: answerSolutionBody }), complaint.answerSolution);
  complaints('/photos', 'photos', 15, complaint.requirePass, photoBody, complaint.photo);

  // Feature 3: the rating page is ours (/rate/<key> on this same site), so only this site may call it, not the store.
  const requireOwnPage = (req, _res, next) => {
    const origin = req.get('origin');
    if (origin && URL.canParse(origin) && new URL(origin).host === req.get('host')) return next();
    next(forbidden('مصدر الطلب غير مسموح', 'BAD_ORIGIN'));
  };
  r.post('/rating/open', requireOwnPage, publicRatingRateLimiter('open', 30), validate({ body: openRatingBody }), rating.publicOpen);
  r.post('/rating', requireOwnPage, publicRatingRateLimiter('send', 10), validate({ body: sendRatingBody }), rating.publicSend);

  r.use(notFoundHandler);
  return r;
}
