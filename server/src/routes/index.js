import express, { Router } from 'express';
import { requireAuth, requirePasswordUpToDate, requireRecentReauth, requireRole } from '../middleware/auth.js';
import { loginRateLimiter, mfaRateLimiter, webhookRateLimiter } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import { idParams } from '../validators/common.js';
import * as s from '../validators/schemas.js';
import * as auth from '../controllers/authController.js';
import * as admin from '../controllers/adminController.js';
import * as courier from '../controllers/courierController.js';
import * as courierMoney from '../controllers/courierMoneyController.js';
import * as webhook from '../controllers/webhookController.js';
import * as storefront from '../controllers/storefrontController.js';
import { pageStatsQuery, importMissedBody, listMissedQuery, updateMissedBody, bulkMissedBody, addCouponsBody, assignCouponBody, couponDatesBody, couponSettingsBody, importCouponsBody, listCartsQuery, updateFounderBody } from '../validators/storefront.js';
import * as cm from '../validators/complaints.js';
import * as complaintCtl from '../controllers/complaintController.js';
import * as couponCtl from '../controllers/couponController.js';
import { siteSettingsSchema } from '../validators/siteSettings.js';
import { sizeGuideSchema } from '../validators/sizeGuide.js';
import { adminOnly, requirePermission, staffRouter, tagRouter, ticketAccess, ticketRouter } from '../middleware/permissions.js';
import { STAFF_ROLES } from '../constants/statuses.js';
import * as staffCtl from '../controllers/staffController.js';
import * as ticketCtl from '../controllers/ticketController.js';
import * as tk from '../validators/tickets.js';
import * as st from '../validators/staff.js';
import * as exchangeCtl from '../controllers/exchangeController.js';
import * as xreq from '../controllers/exchangeRequestController.js';
import * as ex from '../validators/exchanges.js';
import * as rating from '../controllers/ratingController.js';
import * as rt from '../validators/ratings.js';
import * as followCtl from '../controllers/followUpController.js';
import * as nt from '../validators/notifications.js';
import * as stockV from '../validators/stock.js';
import * as stockCtl from '../controllers/stockController.js';
import { createProductBody, productParams, saveProductBody } from '../validators/products.js';
import * as fu from '../validators/followUp.js';
import * as oe from '../validators/orderEdit.js';
import * as editCtl from '../controllers/orderEditController.js';
import { colleagueGuard } from '../middleware/colleagueGuard.js';
import { courierActivityLog } from '../services/activityRoutes.js';

export function buildRouter() {
  const api = tagRouter(Router(), 'api');

  // ---------------- Authentication ----------------
  const authRoutes = tagRouter(Router(), 'auth');
  authRoutes.get('/csrf', auth.csrf);
  authRoutes.post('/login', loginRateLimiter(), validate({ body: s.loginBody }), auth.postLogin);
  authRoutes.post('/logout', auth.postLogout);
  authRoutes.get('/me', requireAuth, auth.getMe);
  authRoutes.post('/change-password', requireAuth, validate({ body: s.changePasswordBody }), auth.postChangePassword);
  // Phase 4: an invited moderator sets a password with the one-time link token.
  authRoutes.post('/invite/accept', loginRateLimiter(), validate({ body: st.inviteAcceptBody }), staffCtl.acceptInvite);
  authRoutes.get('/notifications', requireAuth, auth.getNotifications);
  authRoutes.post('/notifications/read', requireAuth, auth.postNotificationsRead);
  // Notifications phase: each person's own bell, choices and devices.
  authRoutes.get('/notifications/prefs', requireAuth, auth.getNotificationPrefs);
  authRoutes.get('/notifications/summary', requireAuth, requireRole(...STAFF_ROLES), auth.getDailySummary); // phase 6: each one's own sections
  authRoutes.patch('/notifications/prefs', requireAuth, requireRole(...STAFF_ROLES), validate({ body: nt.prefsBody }), auth.patchNotificationPrefs);
  authRoutes.post('/notifications/:id/seen', requireAuth, validate({ params: idParams }), auth.postNotificationSeen);
  authRoutes.get('/push', requireAuth, auth.getPush);
  authRoutes.post('/push/on', requireAuth, validate({ body: nt.deviceBody }), auth.postPushOn);
  authRoutes.post('/push/off', requireAuth, validate({ body: nt.endpointBody }), auth.postPushOff);
  authRoutes.post('/push/test', requireAuth, validate({ body: nt.endpointBody }), auth.postPushTest);
  // Phase 3: second stage of the admin sign-in, step-up, and the admin's
  // own security page (2FA, recovery codes, personal email, alerts).
  authRoutes.post('/2fa/verify', mfaRateLimiter(), validate({ body: s.mfaCodeBody }), auth.postMfaVerify);
  authRoutes.post('/step-up', requireAuth, requireRole(...STAFF_ROLES), validate({ body: s.stepUpBody }), auth.postStepUp);
  const sec = tagRouter(Router(), 'auth');
  const recent = requireRecentReauth();
  sec.use(requireRole('admin'), requirePasswordUpToDate);
  sec.get('/', auth.getSecurity);
  sec.post('/2fa/setup', recent, auth.postMfaSetup);
  sec.post('/2fa/confirm', validate({ body: s.mfaCodeBody }), auth.postMfaConfirm);
  sec.post('/recovery-codes', recent, auth.postRecoveryCodes);
  sec.post('/email', recent, validate({ body: s.securityEmailBody }), auth.postSecurityEmail);
  sec.post('/email/verify', validate({ body: s.mfaCodeBody }), auth.postSecurityEmailVerify);
  sec.post('/email/test', auth.postSecurityEmailTest);
  sec.get('/alerts', auth.getAlerts);
  sec.post('/alerts/read', auth.postAlertsRead);
  authRoutes.use('/security', sec);
  api.use('/auth', authRoutes);

  // ---------------- Webhooks (secret header, no cookies/CSRF) ----------------
  const hooks = tagRouter(Router(), 'webhooks');
  hooks.use(webhookRateLimiter());
  hooks.post('/easyorders/orders', webhook.ordersWebhook);
  hooks.post('/easyorders/status', webhook.statusWebhook);
  api.use('/webhooks', hooks);

  // ---------------- Cron (Bearer CRON_SECRET) ----------------
  api.get('/cron/process', webhook.cronProcess);
  api.get('/cron/digest', webhook.cronDigest); // end-of-day alert email (18:00 UTC)

  // ---------------- Admin ----------------
  // Every route starts with its permission metadata (middleware/permissions.js):
  // requirePermission(section, level, { dangerous, fields, also }) per SPEC
  // table (a). The administrator passes everything; a moderator needs the
  // section level, then the dangerous grant and the field grants the route
  // lists. init-db stays administrator only.
  const a = staffRouter();
  a.use(requireRole(...STAFF_ROLES), requirePasswordUpToDate);
  const id = validate({ params: idParams });

  const colleague = colleagueGuard(); // «الطلب ده مع (الاسم)، تكمل؟» before an edit of an order someone else follows

  a.get('/overview', requirePermission('dashboard', 'view'), admin.overview);
  // Tab counts: each figure is only computed for the sections the viewer may open.
  a.get('/nav-counts', requirePermission(['missedOrders', 'storefront', 'warehouse', 'reviews', 'cash', 'orders', 'complaints'], 'view'), admin.navCounts);

  a.post('/couriers', requirePermission('couriers', 'edit'), validate({ body: s.createCourierBody }), admin.createCourier);
  a.get('/couriers', requirePermission('couriers', 'view'), validate({ query: s.listCouriersQuery }), admin.listCouriers);
  a.get('/couriers-brief', requirePermission(['orders', 'couriers'], 'view'), admin.listCouriersBrief);
  a.get('/couriers/:id', requirePermission('couriers', 'view'), id, admin.getCourier);
  a.patch('/couriers/:id', requirePermission('couriers', 'edit'), validate({ params: idParams, body: s.updateCourierBody }), admin.updateCourier);
  a.patch('/couriers/:id/active', requirePermission('couriers', 'edit'), validate({ params: idParams, body: s.courierActiveBody }), admin.setCourierActive);
  a.post('/couriers/:id/password', requirePermission('couriers', 'edit', { dangerous: 'resetCourierPassword' }), validate({ params: idParams, body: s.resetPasswordBody }), admin.resetCourierPassword);
  a.get('/couriers/:id/events', requirePermission('couriers', 'view'), id, admin.courierEvents);

  a.get('/orders', requirePermission('orders', 'view'), validate({ query: s.listOrdersQuery }), admin.listOrders);
  // Follow-up of orders: tags (made by the administrator, used by whoever edits orders) and the responsible person.
  a.get('/order-tags', requirePermission('orders', 'view'), validate({ query: fu.listTagsQuery }), followCtl.listTags);
  a.post('/order-tags', requirePermission('orders', 'edit', { adminOnlyAction: true }), validate({ body: fu.createTagBody }), followCtl.createTag);
  a.patch('/order-tags/:id', requirePermission('orders', 'edit', { adminOnlyAction: true }), validate({ params: idParams, body: fu.updateTagBody }), followCtl.updateTag);
  a.get('/orders/export', requirePermission('orders', 'view', { fields: ['export'] }), validate({ query: s.exportOrdersQuery }), admin.exportOrdersFile);
  a.get('/orders/followers', requirePermission('orders', 'view'), followCtl.listFollowers);
  a.get('/orders/follow-up/counts', requirePermission('orders', 'view'), followCtl.counts);
  a.patch('/orders/:id/tags', requirePermission('orders', 'edit'), validate({ params: idParams, body: fu.orderTagsBody }), colleague, followCtl.setTags);
  a.patch('/orders/:id/follow-up', requirePermission('orders', 'edit'), validate({ params: idParams, body: fu.followUpBody }), colleague, followCtl.setFollowUp);
  a.get('/orders/cleared/count', requirePermission('orders', 'view'), admin.clearedOrdersCount);
  a.post('/orders/bulk', requirePermission('orders', 'edit'), validate({ body: s.bulkOrdersBody }), colleague, admin.bulkOrders);
  a.post('/orders/:id/notes', requirePermission('orders', 'edit'), validate({ params: idParams, body: s.noteBody }), colleague, admin.addOrderNoteCtl);
  a.post('/orders/:id/notes/:noteId/retry', requirePermission('orders', 'edit'), id, admin.retryOrderNoteCtl);
  a.post('/orders/:id/test', requirePermission('orders', 'edit', { dangerous: 'markTest' }), validate({ params: idParams, body: s.testFlagBody }), colleague, admin.setOrderTest);
  a.post('/orders/clear', requirePermission('orders', 'edit', { dangerous: 'clearOrders' }), validate({ body: s.clearOrdersBody }), admin.clearOrders);
  a.post('/orders/restore-cleared', requirePermission('orders', 'edit', { dangerous: 'clearOrders', stepUp: 'recent' }), admin.restoreClearedOrders);
  // Phase 4: a manual order, and editing an order. Products = a new EasyOrders order in place of the old one.
  a.get('/order-products', requirePermission('orders', 'edit'), editCtl.products);
  a.get('/order-products/:id', requirePermission('orders', 'edit'), editCtl.product);
  a.get('/shipping-fees', requirePermission('orders', 'view'), editCtl.getFees);
  a.patch('/shipping-fees', requirePermission('orders', 'edit', { adminOnlyAction: true }), validate({ body: oe.shippingFeesBody }), editCtl.putFees);
  a.post('/orders/customer-check', requirePermission('orders', 'edit', { fields: ['customerPhone'] }), validate({ body: oe.customerCheckBody }), editCtl.check);
  a.post('/orders', requirePermission('orders', 'edit', { fields: ['customerPhone'] }), validate({ body: oe.createOrderBody }), editCtl.create);
  a.post('/orders/:id/edit/preview', requirePermission('orders', 'edit'), validate({ params: idParams, body: oe.previewEditBody }), editCtl.preview);
  a.post('/orders/:id/edit', requirePermission('orders', 'edit'), validate({ params: idParams, body: oe.editOrderBody }), colleague, editCtl.edit);
  a.post('/orders/:id/replace', requirePermission('orders', 'edit', { dangerous: 'editOrderProducts' }), validate({ params: idParams, body: oe.replaceOrderBody }), colleague, editCtl.replace);
  a.post('/orders/:id/edit-request/reject', requirePermission('orders', 'edit'), validate({ params: idParams, body: oe.rejectEditRequestBody }), colleague, editCtl.rejectEditRequest);
  a.get('/orders/:id', requirePermission('orders', 'view'), id, admin.getOrder);
  a.patch('/orders/:id/assignment', requirePermission('orders', 'edit'), validate({ params: idParams, body: s.assignmentBody }), colleague, admin.assignOrder);
  a.patch('/orders/:id/status', requirePermission('orders', 'edit', { dangerous: 'changeOrderStatus' }), validate({ params: idParams, body: s.adminStatusBody }), colleague, admin.changeOrderStatus);
  a.patch('/orders/:id/stage', requirePermission('orders', 'edit', { dangerous: 'changeOrderStatus' }), validate({ params: idParams, body: s.stageBody }), colleague, admin.changeOrderStage);
  a.post('/orders/:id/conflict/acknowledge', requirePermission('orders', 'edit'), id, colleague, admin.acknowledgeConflict);
  a.post('/orders/:id/cancel-request/dismiss', requirePermission('orders', 'edit', { dangerous: 'changeOrderStatus' }), id, colleague, admin.dismissCancelRequestCtl);
  a.get('/orders/:id/events', requirePermission('orders', 'view'), id, admin.orderEvents);

  a.get('/delivery-reviews', requirePermission('reviews', 'view'), validate({ query: s.listReviewsQuery }), admin.listReviews);
  a.get('/delivery-reviews/:id', requirePermission('reviews', 'view'), id, admin.getReview);
  a.post('/delivery-reviews/:id/approve', requirePermission('reviews', 'edit'), validate({ params: idParams, body: s.approveReviewBody }), admin.approveReview);
  a.post('/delivery-reviews/:id/reject', requirePermission('reviews', 'edit'), validate({ params: idParams, body: s.rejectReviewBody }), admin.rejectReview);

  a.get('/sync/failures', requirePermission('sync', 'view'), validate({ query: s.listSyncFailuresQuery }), admin.syncFailures);
  a.post('/sync/process-due', requirePermission('sync', 'edit'), admin.processDue);
  a.post('/system/init-db', adminOnly(), admin.initDb);
  a.get('/easyorders/poll', requirePermission('sync', 'view'), admin.pollStatus);
  a.post('/easyorders/poll', requirePermission('sync', 'edit'), admin.pollNow);
  a.post('/easyorders/import', requirePermission('sync', 'edit'), validate({ body: s.importOrderBody }), admin.importEasyOrdersOrder);
  a.post('/sync/webhooks/:id/retry', requirePermission('sync', 'edit'), id, admin.retryWebhook);
  a.post('/sync/:id/retry', requirePermission('sync', 'edit'), id, admin.retrySync);

  a.get('/cash/overview', requirePermission('cash', 'view'), admin.cashOverview);
  a.post('/cash/reset', requirePermission('cash', 'edit', { dangerous: 'resetCash' }), validate({ body: s.cashResetBody }), admin.resetCash);
  a.post('/cash/reset/undo', requirePermission('cash', 'edit', { dangerous: 'resetCash', stepUp: 'recent' }), admin.undoCashReset);
  a.get('/cash/eligible-orders', requirePermission('cash', 'view'), validate({ query: s.eligibleOrdersQuery }), admin.eligibleOrders);
  a.get('/cash/remittances', requirePermission('cash', 'view'), validate({ query: s.listRemittancesQuery }), admin.listRemittances);
  a.post('/cash/remittances', requirePermission('cash', 'edit'), validate({ body: s.adminCreateRemittanceBody }), admin.createRemittance);
  a.get('/cash/remittances/:id', requirePermission('cash', 'view'), id, admin.getRemittance);
  a.get('/cash/remittances/:id/events', requirePermission('cash', 'view'), id, admin.remittanceEvents);
  a.post('/cash/remittances/:id/receive', requirePermission('cash', 'edit'), validate({ params: idParams, body: s.receiveRemittanceBody }), admin.receiveRemittance);
  a.post('/cash/remittances/:id/verify', requirePermission('cash', 'edit', { adminOnlyAction: true }), validate({ params: idParams, body: s.verifyRemittanceBody }), admin.verifyRemittance);
  a.post('/cash/remittances/:id/resolve', requirePermission('cash', 'edit', { adminOnlyAction: true }), validate({ params: idParams, body: s.resolveRemittanceBody }), admin.resolveRemittanceDifference);
  a.post('/cash/remittances/:id/reopen', requirePermission('cash', 'edit', { adminOnlyAction: true }), validate({ params: idParams, body: s.reopenRemittanceBody }), admin.reopenRemittance);
  a.post('/cash/remittances/:id/cancel', requirePermission('cash', 'edit'), validate({ params: idParams, body: s.cancelRemittanceBody }), admin.cancelRemittance);

  // Feature 2: courier visit fees and balances («دفعت له»), the no-show fee, refunds owed, the blacklist.
  a.get('/cash/couriers', requirePermission('cash', 'view'), courierMoney.courierBalances);
  a.patch('/cash/courier-fees', requirePermission('cash', 'edit', { adminOnlyAction: true }), validate({ body: s.courierFeesBody }), courierMoney.updateCourierFees);
  a.get('/couriers/:id/ledger', requirePermission('cash', 'view'), id, courierMoney.courierLedger);
  a.post('/couriers/:id/payouts', requirePermission('cash', 'edit', { adminOnlyAction: true }), validate({ params: idParams, body: s.payoutBody }), courierMoney.recordPayout);
  a.post('/courier-visits/:id/void', requirePermission('cash', 'edit', { adminOnlyAction: true }), validate({ params: idParams, body: s.voidVisitBody }), courierMoney.voidVisit);
  a.post('/orders/:id/no-show-fee', requirePermission('warehouse', 'edit', { adminOnlyAction: true }), id, courierMoney.applyNoShowFee);
  // Feature 2-2: wrong items sent (partial delivery, reason «منتج غلط»).
  a.get('/wrong-items', requirePermission('warehouse', 'view'), courierMoney.wrongItems);
  a.post('/orders/:id/wrong-item-checked', requirePermission('warehouse', 'edit'), id, courierMoney.wrongItemChecked);
  a.post('/orders/:id/refund-done', requirePermission('cash', 'edit'), validate({ params: idParams, body: s.refundDoneBody }), courierMoney.refundDone);
  a.get('/blacklist', requirePermission('customers', 'view'), courierMoney.listBlacklist);
  // Feature 2-2: defect photos (reviews section; deleting is the administrator's).
  a.get('/order-photos/:id', requirePermission('reviews', 'view'), id, courierMoney.showOrderPhoto);
  a.post('/order-photos/delete-older', requirePermission('reviews', 'edit', { adminOnlyAction: true }), validate({ body: s.deleteOlderPhotosBody }), courierMoney.deleteOlderOrderPhotos);
  a.post('/order-photos/:id/delete', requirePermission('reviews', 'edit', { adminOnlyAction: true }), id, courierMoney.deleteOrderPhoto);
  a.post('/blacklist/:id/remove', requirePermission('customers', 'edit'), validate({ params: idParams, body: s.blacklistRemoveBody }), courierMoney.removeFromBlacklist);
  // Feature 2-3: exchanges and returns of delivered orders. Creating and assigning = orders; the courier's
  // report = reviews; labels and the inspection = warehouse; the money sent back = cash.
  const exchangeView = ['orders', 'warehouse', 'reviews'];
  a.get('/exchanges', requirePermission(exchangeView, 'view'), validate({ query: ex.listExchangesQuery }), exchangeCtl.list);
  a.get('/exchanges/products', requirePermission('orders', 'edit'), exchangeCtl.products);
  a.post('/exchanges/print', requirePermission('warehouse', 'edit', { fields: ['customerPhone'] }), validate({ body: ex.printExchangesBody }), exchangeCtl.print);
  a.get('/exchanges/:id', requirePermission(exchangeView, 'view'), id, exchangeCtl.get);
  a.patch('/exchanges/:id/assignment', requirePermission('orders', 'edit'), validate({ params: idParams, body: ex.assignExchangeBody }), exchangeCtl.assign);
  a.post('/exchanges/:id/cancel', requirePermission('orders', 'edit'), validate({ params: idParams, body: ex.exchangeReasonBody }), exchangeCtl.cancel);
  a.post('/exchanges/:id/approve', requirePermission('reviews', 'edit'), id, exchangeCtl.approve);
  a.post('/exchanges/:id/reject', requirePermission('reviews', 'edit'), validate({ params: idParams, body: ex.exchangeReasonBody }), exchangeCtl.reject);
  a.post('/exchanges/:id/inspect', requirePermission('warehouse', 'edit'), validate({ params: idParams, body: ex.inspectExchangeBody }), exchangeCtl.inspect);
  a.post('/exchanges/:id/stock-done', requirePermission('orders', 'edit'), validate({ params: idParams, body: ex.stockTaskBody }), exchangeCtl.stockDone);
  a.post('/exchanges/:id/refund-done', requirePermission('cash', 'edit'), validate({ params: idParams, body: s.refundDoneBody }), exchangeCtl.refundDone);
  // Feature 2-4: customers' requests from the storefront; answering one = orders, edit level.
  a.get('/exchange-requests', requirePermission('orders', 'view'), validate({ query: ex.listRequestsQuery }), xreq.list);
  a.get('/exchange-requests/:id', requirePermission('orders', 'view'), id, xreq.get);
  a.get('/exchange-requests/:id/photos/:photoId', requirePermission('orders', 'view'), validate({ params: ex.requestPhotoParams }), xreq.photo);
  a.get('/exchange-requests/:id/preview', requirePermission('orders', 'edit'), validate({ params: idParams, query: ex.requestPreviewQuery }), xreq.preview);
  a.post('/exchange-requests/:id/approve', requirePermission('orders', 'edit'), validate({ params: idParams, body: ex.approveRequestBody }), xreq.approve);
  a.post('/exchange-requests/:id/reject', requirePermission('orders', 'edit'), validate({ params: idParams, body: ex.exchangeReasonBody }), xreq.reject);
  a.get('/orders/:id/exchanges', requirePermission('orders', 'view'), id, exchangeCtl.forOrder);
  a.get('/orders/:id/exchange-preview', requirePermission('orders', 'edit'), validate({ params: idParams, query: ex.exchangePreviewQuery }), exchangeCtl.preview);
  a.post('/orders/:id/exchanges', requirePermission('orders', 'edit'), validate({ params: idParams, body: ex.createExchangeBody }), exchangeCtl.create);
  // Feature 3: the customer's rating and the couriers' ratings of customers. Correcting one is the administrator's.
  a.get('/orders/:id/ratings', requirePermission('orders', 'view'), id, rating.forOrder);
  a.post('/orders/:id/rating-link', requirePermission('orders', 'edit', { fields: ['customerPhone'] }), id, rating.sendLink);
  a.get('/ratings', requirePermission('couriers', 'view'), validate({ query: rt.ratingsQuery }), rating.page);
  a.patch('/ratings/settings', requirePermission('couriers', 'edit', { adminOnlyAction: true }), validate({ body: rt.ratingSettingsBody }), rating.settings);
  a.post('/ratings/:id/correct', requirePermission('couriers', 'edit', { adminOnlyAction: true }), validate({ params: idParams, body: rt.correctRatingBody }), rating.correctRating);
  a.post('/customer-scores/:id/correct', requirePermission('orders', 'edit', { adminOnlyAction: true }), validate({ params: idParams, body: rt.correctScoreBody }), rating.correctScore);
  a.get('/labels', requirePermission('warehouse', 'view'), validate({ query: s.labelQueueQuery }), admin.labelQueue);
  a.get('/labels/view', requirePermission('warehouse', 'view', { fields: ['customerPhone'] }), validate({ query: s.getLabelsQuery }), admin.getLabels);
  a.post('/labels/print', requirePermission('warehouse', 'edit', { fields: ['customerPhone'] }), validate({ body: s.printLabelsBody }), admin.printLabels);
  a.post('/returns/scan', requirePermission('warehouse', 'edit'), validate({ body: s.scanBody }), admin.warehouseScan);

  // Phase 5: the stock on EasyOrders. The warehouse says which returned shoes are fit to sell; numbers are the products section's.
  a.get('/returns/stock-checks', requirePermission('warehouse', 'view'), stockCtl.checks);
  a.post('/returns/:id/stock-check', requirePermission('warehouse', 'edit'), validate({ params: idParams, body: stockV.stockCheckBody }), stockCtl.check);
  a.get('/stock', requirePermission('products', 'view'), stockCtl.list);
  a.get('/stock/moves', requirePermission('products', 'view'), validate({ query: stockV.listMovesQuery }), stockCtl.moves);
  a.get('/stock/products/:id', requirePermission('products', 'view'), stockCtl.one);
  a.post('/stock/adjust', requirePermission('products', 'edit'), validate({ body: stockV.adjustStockBody }), stockCtl.adjust);
  a.post('/stock/moves/:id/settle', requirePermission('products', 'edit'), validate({ params: idParams, body: stockV.settleMoveBody }), stockCtl.settle);
  a.get('/products', requirePermission('products', 'view'), stockCtl.products);
  a.get('/products/options', requirePermission('products', 'edit'), stockCtl.productOptions);
  a.post('/products/images', requirePermission('products', 'edit'), express.raw({ type: ['image/webp', 'image/jpeg', 'image/png'], limit: '420kb' }), stockCtl.productImage);
  a.post('/products', requirePermission('products', 'edit'), validate({ body: createProductBody }), stockCtl.createOne);
  a.get('/products/:id', requirePermission('products', 'view'), validate({ params: productParams }), stockCtl.product);
  a.post('/products/:id/save', requirePermission('products', 'edit'), validate({ params: productParams, body: saveProductBody }), stockCtl.saveOne);
  a.get('/returns', requirePermission('warehouse', 'view'), validate({ query: s.listReturnsQuery }), admin.listReturns);
  a.post('/orders/:id/return', requirePermission('warehouse', 'edit'), validate({ params: idParams, body: s.confirmReturnBody }), colleague, admin.confirmReturn);

  a.get('/customers', requirePermission('customers', 'view'), validate({ query: s.listCustomersQuery }), admin.listCustomers);
  a.get('/customers/export-meta', requirePermission('customers', 'view', { fields: ['export', 'customerPhone'] }), validate({ query: s.metaExportQuery }), admin.exportMetaFile);
  a.get('/customers/:key', requirePermission('customers', 'view'), validate({ params: s.customerKeyParams }), admin.getCustomer);

  // Feature 4: complaints and suggestions. The figures and the list of one courier are the administrator's.
  a.get('/complaints', requirePermission('complaints', 'view'), validate({ query: cm.listComplaintsQuery }), complaintCtl.list);
  a.get('/complaints/stats', requirePermission('complaints', 'view', { adminOnlyAction: true }), validate({ query: cm.complaintStatsQuery }), complaintCtl.stats);
  a.patch('/complaints/settings', requirePermission('complaints', 'edit', { adminOnlyAction: true }), validate({ body: cm.complaintSettingsBody }), complaintCtl.settings);
  a.get('/complaints/handlers', requirePermission('complaints', 'edit'), complaintCtl.handlers);
  a.post('/complaints', requirePermission('complaints', 'edit'), validate({ body: cm.createComplaintBody }), complaintCtl.create);
  a.get('/complaints/:id', requirePermission('complaints', 'view'), id, complaintCtl.get);
  a.get('/complaints/:id/photos/:photoId', requirePermission('complaints', 'view'), validate({ params: cm.complaintPhotoParams }), complaintCtl.photo);
  a.post('/complaints/:id/messages', requirePermission('complaints', 'edit'), validate({ params: idParams, body: cm.complaintMessageBody }), complaintCtl.message);
  a.post('/complaints/:id/assign', requirePermission('complaints', 'edit'), validate({ params: idParams, body: cm.assignComplaintBody }), complaintCtl.assign);
  a.post('/complaints/:id/move', requirePermission('complaints', 'edit'), validate({ params: idParams, body: cm.moveComplaintBody }), complaintCtl.move);
  a.post('/complaints/:id/approvals', requirePermission('complaints', 'edit'), validate({ params: idParams, body: cm.askApprovalBody }), complaintCtl.askApproval);
  a.post('/complaints/:id/approvals/:approvalId/tell', requirePermission('complaints', 'edit'), validate({ params: cm.approvalParams, body: cm.tellCustomerBody }), complaintCtl.tell);

  a.get('/finance/summary', requirePermission('finance', 'view'), validate({ query: s.profitQuery }), admin.profitSummary);
  a.post('/finance/reset', requirePermission('finance', 'edit', { dangerous: 'resetFinance' }), validate({ body: s.financeResetBody }), admin.resetFinance);
  a.post('/finance/reset/undo', requirePermission('finance', 'edit', { dangerous: 'resetFinance', stepUp: 'recent' }), admin.undoFinanceReset);
  a.get('/finance/expenses', requirePermission('finance', 'view'), validate({ query: s.listExpensesQuery }), admin.listExpenses);
  a.post('/finance/expenses', requirePermission('finance', 'edit'), validate({ body: s.createExpenseBody }), admin.createExpense);
  a.patch('/finance/expenses/:id', requirePermission('finance', 'edit'), validate({ params: idParams, body: s.updateExpenseBody }), admin.updateExpense);
  a.post('/finance/expenses/:id/delete', requirePermission('finance', 'edit', { dangerous: 'deleteExpense' }), validate({ params: idParams, body: s.deleteExpenseBody }), admin.deleteExpense);

  a.get('/storefront/carts', requirePermission('storefront', 'view'), validate({ query: listCartsQuery }), storefront.listCarts);
  a.post('/storefront/carts/:id/contacted', requirePermission('storefront', 'edit'), id, storefront.markCartContacted);
  a.post('/storefront/carts/:id/dismiss', requirePermission('storefront', 'edit'), id, storefront.dismissCart);
  a.get('/storefront/summary', requirePermission('storefront', 'view'), storefront.behaviourSummary);
  a.get('/storefront/pages', requirePermission('storefront', 'view'), validate({ query: pageStatsQuery }), storefront.getPageStats);
  a.get('/missed-orders', requirePermission('missedOrders', 'view'), validate({ query: listMissedQuery }), storefront.listMissed);
  a.get('/missed-orders/export', requirePermission('missedOrders', 'view', { fields: ['export', 'customerPhone'] }), validate({ query: listMissedQuery }), storefront.exportMissed);
  a.post('/missed-orders/import', requirePermission('missedOrders', 'edit'), validate({ body: importMissedBody }), storefront.importMissed);
  a.post('/missed-orders/bulk', requirePermission('missedOrders', 'edit'), validate({ body: bulkMissedBody }), storefront.bulkMissed);
  a.patch('/missed-orders/:id', requirePermission('missedOrders', 'edit'), validate({ params: idParams, body: updateMissedBody }), storefront.updateMissed);
  a.get('/coupons', requirePermission('coupons', 'view'), couponCtl.listCoupons);
  a.post('/coupons', requirePermission('coupons', 'edit'), validate({ body: addCouponsBody }), couponCtl.addCoupons);
  a.get('/coupons/attempts', requirePermission('coupons', 'view'), couponCtl.listAttempts);
  a.post('/coupons/import', requirePermission('coupons', 'edit'), validate({ body: importCouponsBody }), couponCtl.importCoupons);
  a.patch('/coupons/:id/dates', requirePermission('coupons', 'edit'), validate({ params: idParams, body: couponDatesBody }), couponCtl.editDates);
  a.post('/coupons/:id/undo', requirePermission('coupons', 'edit'), id, couponCtl.undoChange);
  a.patch('/coupons/:id/settings', requirePermission('coupons', 'edit'), validate({ params: idParams, body: couponSettingsBody }), couponCtl.updateSettings);
  a.post('/coupons/:id/assign', requirePermission('coupons', 'edit', { fields: ['customerPhone'] }), validate({ params: idParams, body: assignCouponBody }), couponCtl.assignCoupon);
  a.post('/coupons/:id/release', requirePermission('coupons', 'edit'), id, couponCtl.releaseCoupon);
  a.post('/coupons/:id/sent', requirePermission('coupons', 'edit', { fields: ['customerPhone'] }), id, couponCtl.couponSent);
  a.post('/orders/:id/coupon', requirePermission('coupons', 'edit', { fields: ['customerPhone'], also: { orders: 'view' } }), id, couponCtl.orderCoupon);
  a.post('/orders/:id/confirmation-sent', requirePermission('orders', 'edit', { fields: ['customerPhone'] }), id, couponCtl.orderConfirmationSent);
  a.get('/founders', requirePermission('founders', 'view'), storefront.listFounders);
  a.patch('/founders/:id', requirePermission('founders', 'edit'), validate({ params: idParams, body: updateFounderBody }), storefront.updateFounder);
  a.get('/size-guide', requirePermission('siteSettings', 'view'), storefront.getSizeGuide);
  a.patch('/size-guide', requirePermission('siteSettings', 'edit'), validate({ body: sizeGuideSchema }), storefront.updateSizeGuide);
  a.get('/site-settings', requirePermission('siteSettings', 'view'), storefront.getSiteSettings);
  a.patch('/site-settings', requirePermission('siteSettings', 'edit'), validate({ body: siteSettingsSchema }), storefront.updateSiteSettings);
  // Phase 4/5: ready-made WhatsApp texts (everyone who may message customers reads them)
  // and the log of a WhatsApp button press.
  const waSections = ['orders', 'storefront', 'missedOrders', 'coupons', 'founders', 'complaints'];
  a.get('/wa-templates', requirePermission(waSections, 'view', { fields: ['customerPhone'] }), staffCtl.getWaTemplates);
  a.post('/wa/click', requirePermission(waSections, 'view', { fields: ['customerPhone'] }), validate({ body: st.waClickBody }), staffCtl.waClick);
  api.use('/admin', a);

  // ---------------- Administrator only: staff accounts, templates, activity ----------------
  // Separate router (scope "adminOnly"): none of these is ever grantable to a moderator.
  const adm = tagRouter(staffRouter(), 'adminOnly');
  adm.use(requireRole(...STAFF_ROLES), requirePasswordUpToDate);
  const recentId = requireRecentReauth();
  adm.get('/staff/catalog', adminOnly(), staffCtl.catalog);
  adm.get('/staff', adminOnly(), staffCtl.listStaff);
  adm.post('/staff', adminOnly(), recentId, validate({ body: st.createStaffBody }), staffCtl.createStaff);
  adm.get('/staff/:id', adminOnly(), id, staffCtl.getStaff);
  adm.patch('/staff/:id', adminOnly(), recentId, validate({ params: idParams, body: st.updateStaffBody }), staffCtl.updateStaff);
  adm.post('/staff/:id/status', adminOnly(), validate({ params: idParams, body: st.staffStatusBody }), staffCtl.setStaffStatus);
  adm.post('/staff/:id/password', adminOnly(), recentId, validate({ params: idParams, body: st.staffPasswordBody }), staffCtl.resetStaffPassword);
  adm.post('/staff/:id/invite', adminOnly(), recentId, id, staffCtl.regenerateStaffInvite);
  adm.post('/staff/:id/sessions/revoke', adminOnly(), id, staffCtl.revokeStaffSessions);
  adm.post('/staff/:id/sessions/:sessionId/revoke', adminOnly(), validate({ params: st.staffSessionParams }), staffCtl.revokeStaffSession);
  adm.post('/staff/:id/fields/:key/grant', adminOnly(), validate({ params: st.staffFieldParams, body: st.grantFieldBody }), staffCtl.grantStaffField);
  adm.post('/staff/:id/fields/:key/revoke', adminOnly(), validate({ params: st.staffFieldParams }), staffCtl.revokeStaffField);
  adm.get('/templates', adminOnly(), staffCtl.listTemplates);
  adm.post('/templates', adminOnly(), validate({ body: st.templateBody }), staffCtl.createTemplate);
  adm.patch('/templates/:id', adminOnly(), validate({ params: idParams, body: st.templateBody }), staffCtl.updateTemplate);
  adm.post('/templates/:id/delete', adminOnly(), id, staffCtl.deleteTemplate);
  adm.get('/templates/:id/apply-preview', adminOnly(), id, staffCtl.previewTemplate);
  adm.post('/templates/:id/apply', adminOnly(), recentId, validate({ params: idParams, body: st.applyTemplateBody }), staffCtl.applyTemplate);
  adm.get('/activity', adminOnly(), validate({ query: st.activityQuery }), staffCtl.listActivity);
  adm.get('/activity/actors', adminOnly(), staffCtl.activityActors);
  adm.patch('/wa-templates', adminOnly(), validate({ body: st.waTemplatesBody }), staffCtl.updateWaTemplates);
  api.use('/admin', adm);

  // ---------------- Tickets (phase 6): any active staff member; the rules are per ticket ----------------
  // A moderator sees the tickets he created or was assigned; the administrator sees all.
  // Own scope ("tickets"): checked by the route-permission and activity tests.
  const t = ticketRouter();
  t.use(requireRole(...STAFF_ROLES), requirePasswordUpToDate);
  t.get('/recipients', ticketAccess(), ticketCtl.recipients);
  // Administrator only: the picture storage page (before /:id so the word is not read as an id).
  t.get('/storage', adminOnly(), ticketCtl.storage);
  t.post('/storage/delete-closed', adminOnly(), ticketCtl.storageDeleteClosed);
  t.post('/storage/delete-older', adminOnly(), validate({ body: tk.deleteOlderBody }), ticketCtl.storageDeleteOlder);
  t.get('/', ticketAccess(), validate({ query: tk.listTicketsQuery }), ticketCtl.list);
  t.post('/', ticketAccess(), validate({ body: tk.createTicketBody }), ticketCtl.create);
  t.get('/:id', ticketAccess(), id, ticketCtl.get);
  // A picture is sent as the raw image (the browser has already turned it into WebP <= 1280px), one request per picture.
  t.post('/:id/images', ticketAccess(), validate({ params: idParams }), express.raw({ type: ['image/webp', 'image/jpeg', 'image/png'], limit: '420kb' }), ticketCtl.uploadImage);
  t.get('/:id/images/:imageId', ticketAccess(), validate({ params: tk.imageParams }), ticketCtl.showImage);
  t.post('/:id/images/delete', ticketAccess(), validate({ params: idParams }), ticketCtl.deleteImages);
  t.post('/:id/messages', ticketAccess(), validate({ params: idParams, body: tk.messageBody }), ticketCtl.message);
  t.post('/:id/solution', ticketAccess(), validate({ params: idParams, body: tk.solutionBody }), ticketCtl.solution);
  t.post('/:id/close-request', ticketAccess(), validate({ params: idParams, body: tk.closeRequestBody }), ticketCtl.closeRequest);
  t.post('/:id/close', ticketAccess(), validate({ params: idParams, body: tk.closeBody }), ticketCtl.close);
  // Feature 4: yes or no to what an employee asked for inside a complaint.
  t.post('/:id/decision', adminOnly(), validate({ params: idParams, body: cm.decideApprovalBody }), ticketCtl.decide);
  t.post('/:id/reject', ticketAccess(), validate({ params: idParams, body: tk.rejectBody }), ticketCtl.reject);
  t.post('/:id/reassign', ticketAccess(), validate({ params: idParams, body: tk.reassignBody }), ticketCtl.reassign);
  t.post('/:id/reopen', ticketAccess(), validate({ params: idParams, body: tk.reopenBody }), ticketCtl.reopen);
  api.use('/tickets', t);

  // ---------------- Courier ----------------
  const c = tagRouter(Router(), 'courier');
  c.use(requireRole('courier'), requirePasswordUpToDate);
  c.get('/orders', validate({ query: s.courierOrdersQuery }), courier.listOrders);
  c.get('/orders/:id', validate({ params: idParams }), courier.getOrder);
  c.patch('/orders/:id/status', courierActivityLog, validate({ params: idParams, body: s.courierStatusBody }), courier.updateStatus);
  c.post('/orders/:id/edit-seen', courierActivityLog, validate({ params: idParams }), editCtl.editSeen);
  c.post('/orders/:id/delivery-report', courierActivityLog, validate({ params: idParams, body: s.deliveryReportBody }), courier.deliveryReport);
  c.get('/orders/:id/partial-preview', validate({ params: idParams, query: s.partialPreviewQuery }), courier.partialPreview);
  c.post('/orders/:id/photos', courierActivityLog, validate({ params: idParams }), express.raw({ type: ['image/webp', 'image/jpeg', 'image/png'], limit: '420kb' }), courier.uploadPhoto);
  c.get('/exchanges', validate({ query: ex.courierExchangesQuery }), courier.listExchanges);
  c.get('/exchanges/:id', validate({ params: idParams }), courier.getExchange);
  c.post('/exchanges/:id/start', courierActivityLog, validate({ params: idParams }), courier.startExchange);
  c.post('/exchanges/:id/report', courierActivityLog, validate({ params: idParams, body: ex.exchangeReportBody }), courier.reportExchange);
  c.post('/scan', courierActivityLog, validate({ body: s.scanBody }), courier.scanParcel);
  // Feature 3: rating the customer after the visit.
  c.get('/rating', courier.ratingState);
  c.post('/ratings/:id', courierActivityLog, validate({ params: idParams, body: rt.courierScoreBody }), courier.rateCustomer);
  c.get('/cash', courier.cashSummary);
  c.post('/cash/remittances', courierActivityLog, validate({ body: s.courierDeclareRemittanceBody }), courier.declareRemittance);
  c.get('/cash/remittances/:id', validate({ params: idParams }), courier.getRemittance);
  api.use('/courier', c);

  return api;
}
