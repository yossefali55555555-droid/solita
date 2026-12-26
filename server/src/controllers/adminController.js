import { dismissCancelRequest } from '../services/customerCancelService.js';
import { paginated, paginationParams } from '../utils/pagination.js';
import { listOrderEvents, userActor } from '../services/auditService.js';
import * as couriers from '../services/courierService.js';
import * as orders from '../services/orderService.js';
import * as delivery from '../services/deliveryService.js';
import * as sync from '../services/syncService.js';
import * as webhooks from '../services/webhookService.js';
import * as cash from '../services/cashService.js';
import * as poll from '../services/pollService.js';
import { initDatabase } from '../db/initDatabase.js';
import * as returns from '../services/returnService.js';
import * as customers from '../services/customerService.js';
import { exportForMeta } from '../services/metaExportService.js';
import { exportOrders } from '../services/orderExportService.js';
import { recordActivity } from '../services/activityService.js';
import { actorLabel, raiseAlert } from '../services/alertService.js';
import * as finance from '../services/financeService.js';
import * as labels from '../services/labelService.js';
import { getNavCounts, getOverview, getSystemStatus } from '../services/statsService.js';
import { processBackgroundWork } from '../jobs/processBackgroundWork.js';
import { forbidden, notFound } from '../utils/errors.js';
import { hasDangerous, isAdmin } from '../services/permissionService.js';
import { lastEditors } from '../services/activityService.js';
import { serializeFor } from '../services/visibilityService.js';
import { OrderEvent } from '../models/index.js';
import { countRefundsDue, parseExchangeCode, warehouseScanExchange } from '../services/exchangeService.js';

// ---------- Overview ----------
export async function overview(req, res) {
  res.json(serializeFor(req.viewer, 'overview', { stats: await getOverview(req.viewer), system: getSystemStatus() }));
}

const META_FILES = { customers: 'ملف عملاء لميتا (قائمة عملاء مع قيمة العميل)', orders: 'ملف مشتريات لميتا (أحداث شراء)' };

/** Meta Ads file built on the server. Needs the export + customerPhone grants (route); logged as a danger line. */
export async function exportMetaFile(req, res) {
  const q = req.valid.query;
  const { count, csv, filename } = await exportForMeta(q);
  const label = META_FILES[q.mode];
  await recordActivity({
    actor: req.user,
    action: 'export.meta_ads',
    severity: 'danger',
    sentence: `تصدير ${label} (${count} صفًا${q.hash === 'sha256' ? '، مجزّأ' : ''})`,
    targets: [{ type: 'other', label: 'ملف إعلانات ميتا' }],
    after: { rows: count, mode: q.mode, encoding: q.hash === 'sha256' ? 'sha256' : 'plain', minOrders: q.minOrders, includeReturned: q.includeReturned, from: q.from || null, to: q.to || null },
    sessionId: req.authSession?._id || null,
  });
  if (req.user.role !== 'admin') {
    await raiseAlert({
      type: 'staff_export',
      key: `staff_export:${req.user._id}:${Date.now()}`,
      actor: req.user,
      message: `${actorLabel(req.user)} صدّر ${label} (${count} صفًا) ومعه أرقام العملاء.`,
    });
  }
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
    'X-Row-Count': String(count),
  });
  res.send(csv);
}

export async function navCounts(req, res) {
  res.json({ counts: await getNavCounts(req.viewer) });
}

// ---------- Couriers ----------
export async function createCourier(req, res) {
  res.status(201).json({ courier: await couriers.createCourier(req.user, req.valid.body) });
}

export async function listCouriers(req, res) {
  const page = paginationParams(req.valid.query);
  const { items, total } = await couriers.listCouriers(req.valid.query, page);
  res.json(paginated(items, total, page));
}

export async function listCouriersBrief(_req, res) {
  res.json({ items: await couriers.listCouriersBrief() });
}

export async function getCourier(req, res) {
  res.json(await couriers.getCourierDetail(req.valid.params.id));
}

export async function updateCourier(req, res) {
  res.json({ courier: await couriers.updateCourier(req.user, req.valid.params.id, req.valid.body) });
}

export async function setCourierActive(req, res) {
  res.json(await couriers.setCourierActive(req.user, req.valid.params.id, req.valid.body.isActive));
}

export async function resetCourierPassword(req, res) {
  res.json({ courier: await couriers.resetCourierPassword(req.user, req.valid.params.id, req.valid.body.newPassword) });
}

export async function courierEvents(req, res) {
  const items = await OrderEvent.find({ subjectUser: req.valid.params.id }).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ items });
}

// ---------- Orders ----------
/** The orders page as an Excel file (phase 7). Needs the export grant (route), and the phone grant when customers are in it. */
export async function exportOrdersFile(req, res) {
  const { customers, ...filters } = req.valid.query;
  if (customers && !req.viewer.phone) throw forbidden('بيانات العملاء غير متاحة لحسابك. صدّر الملف من غيرها.');
  const { count, file } = await exportOrders(filters, { customers }, req.viewer);
  await recordActivity({
    actor: req.user,
    action: 'export.orders',
    severity: 'danger',
    sentence: `تصدير الطلبات إلى إكسل (${count} طلب${customers ? '، ومعه بيانات العملاء' : ''})`,
    targets: [{ type: 'other', label: 'الطلبات' }],
    after: { rows: count, customers, filters: { ...filters, q: filters.q ? 'بحث' : undefined } }, // the search may be a phone
    sessionId: req.authSession?._id || null,
  });
  if (req.user.role !== 'admin') {
    await raiseAlert({
      type: 'staff_export',
      key: `staff_export:${req.user._id}:${Date.now()}`,
      actor: req.user,
      message: `${actorLabel(req.user)} صدّر الطلبات إلى إكسل (${count} طلب)${customers ? ' ومعه أرقام العملاء' : ' من غير بيانات العملاء'}.`,
    });
  }
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': 'attachment; filename="solita-orders.xlsx"',
    'Cache-Control': 'no-store',
    'X-Row-Count': String(count),
  });
  res.send(file);
}

export async function listOrders(req, res) {
  const page = paginationParams(req.valid.query);
  const { items, total } = await orders.listOrders(req.valid.query, page, req.viewer);
  // «آخر من عدّل» comes from the staff activity log and is shown to the administrator only.
  if (isAdmin(req.user)) {
    const editors = await lastEditors(items.map((o) => o._id));
    for (const o of items) o.lastEditedBy = editors[String(o._id)] || null;
  }
  res.json(paginated(items, total, page));
}

export async function getOrder(req, res) {
  const detail = await orders.getOrderForAdmin(req.valid.params.id, req.viewer);
  if (isAdmin(req.user)) detail.order.lastEditedBy = (await lastEditors([detail.order._id]))[String(detail.order._id)] || null;
  res.json(detail);
}

export async function assignOrder(req, res) {
  res.json({ order: await orders.assignOrder(req.user, req.valid.params.id, req.valid.body) });
}

export async function changeOrderStatus(req, res) {
  res.json(await orders.adminChangeStatus(req.user, req.valid.params.id, req.valid.body));
}

export async function changeOrderStage(req, res) {
  res.json(await orders.adminSetStage(req.user, req.valid.params.id, req.valid.body));
}

export async function addOrderNoteCtl(req, res) {
  res.json(await orders.addNote(req.user, req.valid.params.id, req.valid.body));
}

export async function retryOrderNoteCtl(req, res) {
  res.json(await orders.retryNote(req.user, req.valid.params.id, req.params.noteId));
}

export async function setOrderTest(req, res) {
  res.json({ order: await orders.setTestFlag(req.user, req.valid.params.id, req.valid.body.isTest) });
}

// A bulk action needs the same dangerous grant as its single-order twin.
const BULK_DANGEROUS = {
  mark_test: 'markTest',
  unmark_test: 'markTest',
  cancel: 'changeOrderStatus',
  reopen: 'changeOrderStatus',
  hide: 'clearOrders',
};

export async function bulkOrders(req, res) {
  const needed = BULK_DANGEROUS[req.valid.body.action];
  if (needed && !hasDangerous(req.user, needed)) throw forbidden();
  res.json(await orders.bulkAction(req.user, req.valid.body));
}

export async function clearOrders(req, res) {
  res.json(await orders.clearOrdersFromDashboard(req.user));
}

export async function restoreClearedOrders(req, res) {
  res.json(await orders.restoreClearedOrders(req.user));
}

export async function clearedOrdersCount(_req, res) {
  res.json({ count: await orders.countClearedOrders() });
}

export async function dismissCancelRequestCtl(req, res) {
  const order = await dismissCancelRequest(req.user, req.valid.params.id);
  if (!order) throw notFound('لا يوجد طلب إلغاء مفتوح لهذا الطلب');
  res.json({ order });
}

export async function acknowledgeConflict(req, res) {
  res.json({ order: await orders.clearSourceConflict(req.user, req.valid.params.id) });
}

export async function orderEvents(req, res) {
  res.json({ items: await listOrderEvents(req.valid.params.id) });
}

// ---------- Delivery reviews ----------
export async function listReviews(req, res) {
  const page = paginationParams(req.valid.query);
  const { items, total } = await delivery.listReviews(req.valid.query, page, req.viewer);
  res.json(paginated(items, total, page));
}

export async function getReview(req, res) {
  res.json(await delivery.getReview(req.valid.params.id, req.viewer));
}

export async function approveReview(req, res) {
  res.json(await delivery.approveReview(req.user, req.valid.params.id, req.valid.body || {}));
}

export async function rejectReview(req, res) {
  res.json(await delivery.rejectReview(req.user, req.valid.params.id, req.valid.body));
}

// ---------- Synchronization ----------
export async function syncFailures(req, res) {
  const page = paginationParams(req.valid.query);
  const [{ items, total }, webhookItems] = await Promise.all([
    sync.listSyncProblems(page),
    webhooks.listWebhookProblems({ limit: 50 }),
  ]);
  res.json({ ...paginated(items, total, page), webhooks: webhookItems });
}

export async function retrySync(req, res) {
  res.json({ operation: await sync.retryOperation(req.valid.params.id, req.user) });
}

export async function retryWebhook(req, res) {
  const event = await webhooks.retryWebhookEvent(req.valid.params.id);
  if (!event) throw notFound('لا يوجد حدث فاشل بهذا المعرّف');
  res.json({ event });
}

export async function pollStatus(_req, res) {
  res.json(await poll.getPollStatus());
}

// Creates any missing collection and index (same as `npm run db:init`). Safe to repeat; never drops anything.
export async function initDb(_req, res) {
  const report = await initDatabase();
  res.json({ collections: report.length, created: report.filter((r) => r.created).map((r) => r.collection), report });
}

export async function pollNow(_req, res) {
  res.json({ result: await poll.pollEasyOrders(), status: await poll.getPollStatus() });
}

export async function importEasyOrdersOrder(req, res) {
  const { order, outcome } = await poll.importOrder(req.valid.body, userActor(req.user));
  res.status(outcome === 'created' ? 201 : 200).json({ order, outcome });
}

export async function processDue(_req, res) {
  res.json(await processBackgroundWork({ timeBudgetMs: 20_000 }));
}

// ---------- Cash ----------
export async function cashOverview(_req, res) {
  const [overview, refundsDue] = await Promise.all([cash.cashOverview(), countRefundsDue()]);
  res.json({ ...overview, refundsDue }); // feature 2: refunds owed to customers (tab count)
}

export async function resetCash(req, res) {
  res.json(await cash.resetCash(req.user));
}

export async function undoCashReset(req, res) {
  res.json(await cash.undoCashReset(req.user));
}

export async function eligibleOrders(req, res) {
  const [items, exchanges] = await Promise.all([cash.listEligibleOrders(req.valid.query.courier), cash.listEligibleExchanges(req.valid.query.courier)]);
  res.json({ items, exchanges });
}

export async function listRemittances(req, res) {
  const page = paginationParams(req.valid.query);
  const { items, total } = await cash.listRemittances(req.valid.query, page);
  res.json(paginated(items, total, page));
}

export async function getRemittance(req, res) {
  res.json({ remittance: await cash.getRemittance(req.valid.params.id) });
}

export async function createRemittance(req, res) {
  res.status(201).json({ remittance: await cash.adminCreateRemittance(req.user, req.valid.body) });
}

export async function receiveRemittance(req, res) {
  res.json({ remittance: await cash.receiveRemittance(req.user, req.valid.params.id, req.valid.body) });
}

export async function verifyRemittance(req, res) {
  res.json({ remittance: await cash.verifyRemittance(req.user, req.valid.params.id, req.valid.body) });
}

export async function resolveRemittanceDifference(req, res) {
  res.json({ remittance: await cash.resolveDifference(req.user, req.valid.params.id, req.valid.body) });
}

export async function reopenRemittance(req, res) {
  res.json({ remittance: await cash.reopenRemittance(req.user, req.valid.params.id, req.valid.body) });
}

export async function cancelRemittance(req, res) {
  res.json({ remittance: await cash.cancelRemittance(req.user, req.valid.params.id, req.valid.body) });
}

export async function remittanceEvents(req, res) {
  const items = await OrderEvent.find({ remittance: req.valid.params.id }).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ items });
}

// ---------- Returns review ----------
export async function listReturns(req, res) {
  const page = paginationParams(req.valid.query);
  const { items, total } = await returns.listReturns(req.valid.query, page, req.viewer);
  res.json(paginated(items, total, page));
}

export async function confirmReturn(req, res) {
  res.json(await returns.confirmReturn(req.user, req.valid.params.id, req.valid.body));
}

// ---------- Customers ----------
export async function listCustomers(req, res) {
  const page = paginationParams(req.valid.query);
  const { items, total } = await customers.listCustomers(req.valid.query, page, req.viewer);
  res.json(serializeFor(req.viewer, 'customer', paginated(items, total, page)));
}

export async function getCustomer(req, res) {
  res.json(serializeFor(req.viewer, 'customer', await customers.getCustomer(req.valid.params.key, req.viewer)));
}

// ---------- Expenses & profit ----------
export async function resetFinance(req, res) {
  res.json(await finance.resetFinance(req.user));
}

export async function undoFinanceReset(req, res) {
  res.json(await finance.undoFinanceReset(req.user));
}

export async function listExpenses(req, res) {
  const page = paginationParams(req.valid.query);
  const { items, total, totalAmount } = await finance.listExpenses(req.valid.query, page);
  res.json({ ...paginated(items, total, page), totalAmount });
}

export async function createExpense(req, res) {
  res.status(201).json({ expense: await finance.createExpense(req.user, req.valid.body) });
}

export async function updateExpense(req, res) {
  res.json({ expense: await finance.updateExpense(req.user, req.valid.params.id, req.valid.body) });
}

export async function deleteExpense(req, res) {
  res.json({ expense: await finance.deleteExpense(req.user, req.valid.params.id, req.valid.body) });
}

export async function profitSummary(req, res) {
  res.json(serializeFor(req.viewer, 'profit', await finance.getProfitSummary(req.valid.query)));
}

// ---------- Labels (البوليصة) ----------
export async function labelQueue(req, res) {
  const page = paginationParams({ limit: 50, ...req.valid.query });
  const { items, total, counts } = await labels.listPrintQueue(req.valid.query, page, req.viewer);
  res.json({ ...paginated(items, total, page), counts });
}

export async function printLabels(req, res) {
  res.json(await labels.printLabels(req.user, req.valid.body.orderIds));
}

export async function getLabels(req, res) {
  res.json(await labels.getLabels(req.valid.query.ids));
}

export async function warehouseScan(req, res) {
  const { code } = req.valid.body;
  const exchange = parseExchangeCode(code); // feature 2-3: E / R labels
  res.json(exchange ? await warehouseScanExchange(req.user, exchange) : await labels.warehouseScan(req.user, code));
}
