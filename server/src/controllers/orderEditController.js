import { listProducts, liveProduct } from '../services/catalogService.js';
import { askForEdit, editState } from '../services/customerEditService.js';
import { courierSawEdit, customerCheck, previewEdit, rejectRequest, saveEdit } from '../services/orderEditService.js';
import { createManualOrder, replaceOrder } from '../services/orderReplaceService.js';
import { listShippingFees, setShippingFees, shippingFeesForSettings } from '../services/shippingFeeService.js';
import { isAdmin } from '../services/permissionService.js';
import { notFound } from '../utils/errors.js';

// Phase 4: orders written by the staff, and edits.

export async function products(_req, res) {
  res.json({ items: (await listProducts()).map(({ id, name, image, price, available }) => ({ id, name, image, price, available })) });
}
export async function product(req, res) {
  const found = await liveProduct(req.params.id);
  if (!found) throw notFound('المنتج غير موجود على الموقع');
  res.json({ product: found });
}
export async function getFees(req, res) {
  res.json({ items: await (isAdmin(req.user) ? shippingFeesForSettings() : listShippingFees()) });
}
export async function putFees(req, res) {
  res.json({ items: await setShippingFees(req.valid.body.fees) });
}
export async function check(req, res) {
  res.json(await customerCheck(req.valid.body.phone));
}
export async function create(req, res) {
  res.json(await createManualOrder(req.user, req.valid.body));
}
export async function preview(req, res) {
  res.json(await previewEdit(req.user, req.valid.params.id, req.valid.body));
}
export async function edit(req, res) {
  res.json(await saveEdit(req.user, req.valid.params.id, req.valid.body, {}));
}
export async function replace(req, res) {
  res.json(await saveEdit(req.user, req.valid.params.id, req.valid.body, { replaceOrder }));
}
export async function rejectEditRequest(req, res) {
  res.json(await rejectRequest(req.user, req.valid.params.id, req.valid.body));
}
export async function editSeen(req, res) {
  res.json(await courierSawEdit(req.user, req.valid.params.id));
}
export async function customerEdit(req, res) {
  res.set('Cache-Control', 'no-store');
  const { act, id, ...rest } = req.valid.body;
  res.json(act === 'state' ? await editState(id) : await askForEdit(id, rest));
}
