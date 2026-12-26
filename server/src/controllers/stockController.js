import { liveProduct } from '../services/catalogService.js';
import { listForProductsPage, productForEdit, saveProduct } from '../services/productService.js';
import { makeProduct, newProductOptions } from '../services/productCreateService.js';
import { streamProductImage, uploadProductImage } from '../services/productImageService.js';
import { listStockChecks, saveStockCheck } from '../services/stockCheckService.js';
import { adjustStock, listMoves, settleMove, stockPage } from '../services/stockService.js';
import { notFound } from '../utils/errors.js';
import { paginated, paginationParams } from '../utils/pagination.js';

// Phase 5: the stock and the products of the store.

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
export async function products(_req, res) {
  res.json(await listForProductsPage());
}
export async function product(req, res) {
  res.json({ product: await productForEdit(req.valid.params.id) });
}
export async function saveOne(req, res) {
  res.json(await saveProduct(req.user, req.valid.params.id, req.valid.body));
}
export async function productOptions(_req, res) {
  res.json(await newProductOptions());
}
export async function productImage(req, res) {
  res.status(201).json(await uploadProductImage(req.user, Buffer.isBuffer(req.body) ? req.body : null));
}
export async function createOne(req, res) {
  res.json(await makeProduct(req.user, req.valid.body));
}
export async function publicProductImage(req, res) {
  await streamProductImage(req.params.id, res);
}
