import { liveProduct } from '../services/catalogService.js';
import { listStockChecks, saveStockCheck } from '../services/stockCheckService.js';
import { adjustStock, listMoves, settleMove, stockPage } from '../services/stockService.js';
import { notFound } from '../utils/errors.js';
import { paginated, paginationParams } from '../utils/pagination.js';

// Phase 5: the stock of the store.

export async function list(_req, res) {
  res.json({ items: await stockPage() });
}
export async function one(req, res) {
  const product = await liveProduct(req.params.id);
  if (!product) throw notFound('المنتج غير موجود على الموقع');
  res.json({ product });
}
export async function adjust(req, res) {
  res.json(await adjustStock(req.user, req.valid.body));
}
export async function moves(req, res) {
  const page = paginationParams(req.valid.query);
  const { items, total, waiting } = await listMoves({ filter: req.valid.query.show }, page);
  res.json({ ...paginated(items, total, page), waiting });
}
export async function settle(req, res) {
  res.json(await settleMove(req.user, req.valid.params.id, req.valid.body));
}
export async function checks(_req, res) {
  res.json({ items: await listStockChecks() });
}
export async function check(req, res) {
  res.json(await saveStockCheck(req.user, req.valid.params.id, req.valid.body));
}
