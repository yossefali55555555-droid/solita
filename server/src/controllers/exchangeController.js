import { listProducts } from '../services/catalogService.js';
import * as exchanges from '../services/exchangeService.js';
import { paginated, paginationParams } from '../utils/pagination.js';

// Feature 2-3: exchanges and returns (staff side).

export async function list(req, res) {
  const page = paginationParams(req.valid.query);
  const { items, total, counts } = await exchanges.listExchanges(req.valid.query, page, req.viewer);
  res.json({ ...paginated(items, total, page), counts });
}

export async function get(req, res) {
  res.json({ exchange: await exchanges.getExchange(req.valid.params.id, req.viewer) });
}

export async function products(_req, res) {
  res.json({ products: await listProducts() });
}

export async function forOrder(req, res) {
  res.json(await exchanges.getOrderExchanges(req.valid.params.id));
}

export async function preview(req, res) {
  res.json({ plan: await exchanges.previewExchange(req.valid.params.id, req.valid.query) });
}

export async function create(req, res) {
  res.status(201).json({ exchange: await exchanges.createExchange(req.user, req.valid.params.id, req.valid.body) });
}

export async function assign(req, res) {
  res.json({ exchange: await exchanges.assignExchange(req.user, req.valid.params.id, req.valid.body) });
}

export async function cancel(req, res) {
  res.json({ exchange: await exchanges.cancelExchange(req.user, req.valid.params.id, req.valid.body) });
}

export async function print(req, res) {
  res.json(await exchanges.printExchangeLabels(req.user, req.valid.body.ids));
}

export async function approve(req, res) {
  res.json({ exchange: await exchanges.approveExchange(req.user, req.valid.params.id) });
}

export async function reject(req, res) {
  res.json({ exchange: await exchanges.rejectExchange(req.user, req.valid.params.id, req.valid.body) });
}

export async function inspect(req, res) {
  res.json({ exchange: await exchanges.inspectExchange(req.user, req.valid.params.id, req.valid.body) });
}

export async function stockDone(req, res) {
  res.json({ exchange: await exchanges.markStockTask(req.user, req.valid.params.id, req.valid.body.taskId) });
}

export async function refundDone(req, res) {
  res.json({ exchange: await exchanges.resolveExchangeRefund(req.user, req.valid.params.id, req.valid.body) });
}
