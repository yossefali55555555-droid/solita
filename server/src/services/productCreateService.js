import crypto from 'node:crypto';
import { PRODUCT_PROBLEMS, SHOW_SETTINGS } from '../constants/products.js';
import { createProduct, findProductBySlug, getProduct } from '../integrations/easyorders/client.js';
import { ProductEdit } from '../models/index.js';
import { serviceUnavailable, unprocessable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { fromMinor } from '../utils/money.js';
import { blobConfigured } from './blobService.js';
import { forgetCatalog, listCategories, listForEdit } from './catalogService.js';
import { giveImagesBack, takeImages } from './productImageService.js';
import { answer, forList, needsAnotherSave, push, skuIsFree, start, view } from './productService.js';

/**
 * A new product (owner, 2026-12-26). It is always made hidden: a person looks at
 * it on the store first, and shows it from its own page. EasyOrders makes a second
 * product when the same request is sent again, so after a lost answer the product
 * is looked for by its link, and never sent again by itself.
 */

export const newProductOptions = async () => ({ categories: await listCategories(), images: blobConfigured() });

const pounds = (minor) => Number(fromMinor(minor || 0));

/** Same page settings as the store's other products (buttons, reviews, timer…), so the new one looks like them. */
async function likeTheOthers() {
  const [first] = await listForEdit();
  const p = first ? await getProduct(first.id) : {};
  return Object.fromEntries(SHOW_SETTINGS.filter((f) => p[f] !== undefined).map((f) => [f, p[f]]));
}

async function body(input, pictures) {
  const { name, slug, sku, price, sale, cost, description, metaDescription, categories, sizes, quantity } = input;
  const all = await listCategories();
  const chosen = new Set(categories);
  for (const c of all) if (chosen.has(c.id) && c.parentId) chosen.add(c.parentId);
  if ([...chosen].some((id) => !all.some((c) => c.id === id))) throw unprocessable('القسم مش موجود على الموقع، حدّث الصفحة', 'NO_CATEGORY');
  const amounts = { price: pounds(price), sale_price: pounds(sale), ...(cost ? { expense: pounds(cost) } : {}) };
  const sorted = sizes.some((s) => Number.isNaN(Number.parseFloat(s.size))) ? sizes : [...sizes].sort((a, b) => Number.parseFloat(a.size) - Number.parseFloat(b.size));
  return {
    ...(await likeTheOthers()),
    name, slug, sku, ...amounts,
    description: description.split(/\n+/).filter((l) => l.trim()).map((l) => `<p>${l.trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`).join(''),
    meta_description: metaDescription,
    thumb: pictures[0],
    images: pictures,
    categories: [...chosen].map((id) => ({ id })),
    hidden: true,
    track_stock: true,
    disable_orders_for_no_stock: true,
    quantity: sizes.length ? sizes.reduce((n, s) => n + s.quantity, 0) : quantity,
    taager_code: crypto.randomUUID(),
    variations: sizes.length ? [{ name: 'المقاس', type: 'button', props: sorted.map(({ size }) => ({ name: size, value: size })) }] : [],
    variants: sorted.map((s) => ({ ...amounts, quantity: s.quantity, taager_code: crypto.randomUUID(), variation_props: [{ variation: 'المقاس', variation_prop: s.size }] })),
  };
}

/** What we asked for that is not there. */
function missing(got, sent) {
  const now = view(got);
  const units = (p) => JSON.stringify((p.variants || []).map((v) => [v.variation_props?.[0]?.variation_prop, Number(v.quantity) || 0, Number(v.price), Number(v.sale_price) || 0]).sort());
  return [
    ['name', now.name === sent.name], ['sku', now.sku === sent.sku], ['price', Number(got.price) === sent.price], ['sale', (Number(got.sale_price) || 0) === sent.sale_price], ['hidden', now.hidden],
    ['sizes', units(got) === units(sent)], ['cost', sent.expense === undefined || Number(got.expense) === sent.expense], ['pictures', (got.images || []).length === sent.images.length],
    ['categories', (got.categories || []).length === sent.categories.length], ['quantity', sent.variants.length > 0 || Number(got.quantity || 0) === sent.quantity],
  ].filter(([, ok]) => !ok).map(([f]) => f);
}

export async function makeProduct(user, { key, ...input }) {
  const { edit, same } = await start(user, `new:${input.slug}`, { key, from: {}, to: input });
  if (same) return answer(same);
  const end = async (set) => answer(await ProductEdit.findByIdAndUpdate(edit._id, { $set: { doneAt: new Date(), ...set } }, { returnDocument: 'after' }).lean());
  // Certainly not made: the pictures and the same press may be used again.
  const forget = async (err) => {
    await giveImagesBack(edit._id);
    await ProductEdit.deleteOne({ _id: edit._id });
    throw err;
  };

  let sent;
  try {
    await skuIsFree(null, input.sku);
    if (await findProductBySlug(input.slug)) throw unprocessable('اللينك ده مستخدم في منتج تاني، غيّره', 'SLUG_TAKEN');
    sent = await body(input, await takeImages(user, input.images, edit._id));
  } catch (err) {
    if (err.name !== 'EasyOrdersError') await forget(err);
    logger.warn('Could not prepare a new product', { kind: err.kind, status: err.status, error: err.message });
    await forget([401, 403].includes(err.status) ? unprocessable(PRODUCT_PROBLEMS.NO_PERMISSION, 'NO_PERMISSION') : serviceUnavailable('ايزي اوردرز مش بيرد دلوقتي، والمنتج ماتعملش. جرّب بعد دقيقة', 'UNREACHABLE'));
  }

  let id;
  try {
    id = await createProduct(sent);
  } catch (err) {
    logger.warn('A new product was not confirmed', { kind: err.kind, status: err.status, error: err.message });
    if (!err.ambiguous) {
      if (!err.permanent) await forget(serviceUnavailable('ايزي اوردرز مش بيرد دلوقتي، والمنتج ماتعملش. جرّب بعد دقيقة', 'UNREACHABLE'));
      const denied = [401, 403].includes(err.status);
      await forget(unprocessable(denied ? 'مفتاح ايزي اوردرز مالوش صلاحية إنشاء منتجات (products:create)' : `ايزي اوردرز رفض المنتج، وماتعملش${err.message.includes(': ') ? `. رده: ${err.message.split(': ').slice(1).join(': ')}` : ''}`, denied ? 'NO_PERMISSION' : 'REFUSED'));
    }
  }
  forgetCatalog();
  id ||= (await findProductBySlug(input.slug).catch(() => null))?.id;
  let raw = id ? await getProduct(id).catch(() => null) : null;
  if (!raw) return end({ status: 'unsure', problem: 'MAYBE_MADE' });

  const lost = missing(raw, sent);
  if (lost.length) logger.warn('A new product is not all there', { product: String(id), fields: lost });
  let problem = lost.length ? 'NOT_COMPLETE' : null;
  // The size buttons may come back mixed here too, and a size without a code cannot be counted from the dashboard.
  if (needsAnotherSave(raw)) {
    const res = await push(String(id), raw, {}, {});
    raw = res.raw || raw;
    problem ||= res.refused ? 'SIZE_ORDER' : res.problem;
  }
  return end({ status: 'done', productId: String(id), problem, result: forList(view(raw)) });
}
