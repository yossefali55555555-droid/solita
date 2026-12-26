import crypto from 'node:crypto';
import { getConfig } from '../config/env.js';
import { isCareProduct } from '../constants/exchanges.js';
import { MAX_SAVES, PRODUCT_PROBLEMS, SAVE_STALE_MS } from '../constants/products.js';
import { getProduct, listHiddenProducts, updateProduct } from '../integrations/easyorders/client.js';
import { ProductEdit, StockMove } from '../models/index.js';
import { conflict, isDuplicateKeyError, notFound, serviceUnavailable, unprocessable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { fromMinor, toMinorOrZero } from '../utils/money.js';
import { forgetCatalog, listForEdit, pictureOf, sizeOf, sizesInOrder } from './catalogService.js';

/**
 * Editing and hiding a product. EasyOrders has no small update: it takes the
 * whole product, stock numbers included (measured 2026-12-25). So the product is
 * read right before it is written, everything we do not change goes back exactly
 * as it was read, and it is read again afterwards to see what really happened.
 */

// ---------------------------------------------------------------- reading

const list = (x) => (Array.isArray(x) ? x : []);
const amounts = (row) => ({ price: toMinorOrZero(row?.price), sale: toMinorOrZero(row?.sale_price) || null });

/** What the screens may see. The cost is in the raw product and stays on the server. */
export function view(p) {
  const base = amounts(p);
  const sizes = sizesInOrder(list(p.variants).map((v) => ({ variantId: String(v.id), size: sizeOf(v), left: Number(v.quantity) || 0, ...amounts(v) })));
  return {
    id: String(p.id),
    name: String(p.name || ''),
    slug: String(p.slug || ''),
    sku: String(p.sku || ''),
    link: p.slug ? `${getConfig().storefrontOrigins[0]}/products/${encodeURIComponent(p.slug)}` : '',
    image: pictureOf(p),
    hidden: p.hidden === true,
    ...base,
    sizes,
    // One price box cannot say what to do with sizes that have prices of their own.
    ownPrices: sizes.some((s) => s.price !== base.price || s.sale !== base.sale),
    canAddSize: list(p.variations).length === 1 && sizes.length > 0,
  };
}

export const forList = ({ id, name, sku, image, price, sale, hidden }) => ({ id, name, sku, image, price, sale, hidden });

async function read(id) {
  try {
    return await getProduct(id);
  } catch (err) {
    // EasyOrders says «record not found» with a 400 as well as a 404.
    if (err.status === 404 || (err.status === 400 && /not found/i.test(err.message))) throw notFound(PRODUCT_PROBLEMS.NOT_FOUND);
    if ([401, 403].includes(err.status)) throw unprocessable(PRODUCT_PROBLEMS.NO_PERMISSION, 'NO_PERMISSION');
    logger.warn('Could not read a product', { error: err.message });
    throw serviceUnavailable('تعذر قراءة المنتج من ايزي اوردرز الآن، حاول بعد دقيقة', 'CATALOG_UNAVAILABLE');
  }
}

export const productForEdit = async (id) => view(await read(id));

const JUST_NOW_MS = 10 * 60_000;
/**
 * The list. The store's own list leaves hidden products out and is some minutes
 * old, so the hidden ones are asked for with the key, and what was saved here is
 * put on top: just now for every product, and for the ones hidden from here only
 * when EasyOrders did not answer (otherwise a deleted product would stay listed).
 */
export async function listForProductsPage() {
  const [shown, hidden, edits] = await Promise.all([
    listForEdit(),
    listHiddenProducts().catch((err) => {
      logger.warn('Could not read the hidden products', { error: err.message });
      return null;
    }),
    ProductEdit.find({ status: 'done', result: { $ne: null } }).sort({ doneAt: -1 }).limit(500).select('productId result doneAt').lean(),
  ]);
  const rows = new Map(shown.map((p) => [p.id, p]));
  for (const p of hidden || []) if (!rows.has(String(p.id))) rows.set(String(p.id), forList(view(p)));
  const seen = new Set();
  for (const e of edits) {
    if (seen.has(e.productId)) continue;
    seen.add(e.productId);
    if (e.doneAt > Date.now() - JUST_NOW_MS || (hidden === null && e.result.hidden && !rows.has(e.productId))) rows.set(e.productId, e.result);
  }
  return { items: [...rows.values()], hiddenKnown: hidden !== null };
}

// ---------------------------------------------------------------- writing

const number = (x) => Number.parseFloat(x?.name);
const inOrder = (p) => list(p.variations).every((v) => list(v.props).every((x, i, all) => !i || !(number(all[i - 1]) > number(x))));
const bySize = (props) => [...props].sort((a, b) => (Number.isNaN(number(a)) || Number.isNaN(number(b)) ? 0 : number(a) - number(b)));

/** The whole product to send: as it was read, with only the asked changes. */
function build(raw, to, codes) {
  const p = structuredClone(raw);
  p.variations = list(p.variations).map((v) => ({ ...v, props: list(v.props) }));
  p.variants = list(p.variants);
  // Without codes the stock page cannot write the units of a size (products made or hidden before the codes were set).
  if (p.variants.length) p.taager_code ||= p.id;
  for (const v of p.variants) v.taager_code ||= v.id;
  for (const f of ['name', 'sku', 'hidden']) if (to[f] !== undefined) p[f] = to[f];
  for (const row of [p, ...p.variants]) {
    if (to.price !== undefined) row.price = Number(fromMinor(to.price));
    if (to.sale !== undefined) row.sale_price = Number(fromMinor(to.sale || 0));
  }
  for (const size of to.addSizes || []) {
    const [{ name }] = p.variations;
    p.variations[0].props.push({ name: size, value: size });
    const like = p.variants[0];
    // Empty at first: the units are written from the stock page, by this code.
    p.variants.push({ price: like.price, sale_price: like.sale_price ?? 0, ...(like.expense === undefined ? {} : { expense: like.expense }), quantity: 0, taager_code: codes[size], variation_props: [{ variation: name, variation_prop: size }] });
  }
  p.variations = p.variations.map((v) => ({ ...v, props: bySize(v.props) }));
  return p;
}

const applied = (p, to) => {
  const now = view(p);
  return ['name', 'price', 'sale', 'sku', 'hidden'].every((f) => to[f] === undefined || (now[f] === to[f] && (!['price', 'sale'].includes(f) || now.sizes.every((s) => s[f] === to[f])))) && (to.addSizes || []).every((z) => now.sizes.some((s) => s.size === z));
};

const NEW_EACH_SAVE = /(^|\.)(updated_at|created_at)$|^variations\.|\.variation_props\.\d+\.id$/;
const flat = (o, at = '', out = {}) => {
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) flat(v, at ? `${at}.${k}` : k, out);
  else out[at] = o || null; // EasyOrders leaves a zero or an empty text out
  return out;
};
/** Fields that are not what we sent. The units are in it: an order in the same second shows here. */
function others(sent, got) {
  const plain = (p) => {
    const known = new Set(list(sent.variants).map((v) => v.id).filter(Boolean));
    const names = Object.fromEntries(list(p.variations).map((v) => [v.name, list(v.props).map((x) => x.name).sort().join('|')]));
    return flat({ ...p, variations: undefined, names, variants: Object.fromEntries(list(p.variants).filter((v) => known.has(v.id)).map((v) => [v.id, v])) });
  };
  const [a, b] = [plain(sent), plain(got)];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !NEW_EACH_SAVE.test(k) && (a[k] ?? null) !== (b[k] ?? null));
}

export async function skuIsFree(id, sku) {
  const taken = (await listForProductsPage()).items.find((p) => p.id !== id && p.sku.toLowerCase() === sku.toLowerCase());
  if (taken) throw unprocessable(`الكود ده بتاع «${taken.name}»`, 'SKU_TAKEN');
}

function check(raw, { from, to }) {
  const now = view(raw);
  for (const [f, was] of Object.entries(from)) if (to[f] !== undefined && now[f] !== was) throw conflict('المنتج اتغيّر على ايزي اوردرز من بعد ما فتحته. حدّث الصفحة وراجع', 'CHANGED_THERE');
  if ((to.price !== undefined || to.sale !== undefined) && now.ownPrices) throw unprocessable('المقاسات ليها أسعار مختلفة، فالسعر يتعدّل من ايزي اوردرز', 'OWN_PRICES');
  const price = to.price ?? now.price;
  const sale = to.sale === undefined ? now.sale : to.sale;
  if (sale && sale >= price) throw unprocessable('سعر العرض لازم يكون أقل من السعر', 'SALE_TOO_HIGH');
  if (to.sku !== undefined && isCareProduct({ sku: to.sku }) !== isCareProduct(raw)) throw unprocessable('كود منتجات العناية لازم يبدأ بـ ADDON-، وباقي المنتجات لأ', 'CARE_SKU');
  if (to.addSizes) {
    if (!now.canAddSize) throw unprocessable('المنتج ده مقاساته تتعدّل من ايزي اوردرز', 'NO_SIZES');
    const all = [...now.sizes.map((s) => s.size), ...to.addSizes];
    if (new Set(all).size !== all.length) throw unprocessable('المقاس موجود فعلًا', 'SIZE_EXISTS');
    if (now.ownPrices) throw unprocessable('المقاسات ليها أسعار مختلفة، فالمقاس الجديد يتضاف من ايزي اوردرز', 'OWN_PRICES');
  }
}

export async function start(user, id, { key, from, to }) {
  const now = new Date();
  // A save whose request died half way: nobody knows how it ended.
  await ProductEdit.updateMany({ productId: id, status: 'writing', startedAt: { $lt: new Date(now - SAVE_STALE_MS) } }, { $set: { status: 'unsure', problem: 'NO_ANSWER', doneAt: now } });
  const own = `${user._id}:${key}`;
  try {
    return { edit: await ProductEdit.create({ key: own, productId: id, from, to, by: user._id, startedAt: now }) };
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    const same = await ProductEdit.findOne({ key: own }).lean();
    if (same && same.status !== 'writing') return { same };
    throw conflict('المنتج ده بيتحفظ دلوقتي، استنى ثواني وحدّث الصفحة', 'SAVING');
  }
}

export const answer = (e) => ({ status: e.status, problem: e.problem, problemText: e.problem ? PRODUCT_PROBLEMS[e.problem] : null, product: e.result ? { ...e.result } : null });

/** Save the changes of one product. The answer says what EasyOrders has now. */
export async function saveProduct(user, id, body) {
  const { edit, same } = await start(user, id, body);
  if (same) return answer(same);
  const end = async (set) => answer(await ProductEdit.findByIdAndUpdate(edit._id, { $set: { doneAt: new Date(), ...set } }, { returnDocument: 'after' }).lean());
  // Nothing was sent: forget the row, so the same press may be tried again.
  const forget = async (err) => {
    await ProductEdit.deleteOne({ _id: edit._id });
    throw err;
  };

  // A stock write for this product is on its way: our copy would undo it. (It looks for us in the same way.)
  if (await StockMove.exists({ productId: id, status: 'writing', startedAt: { $gte: new Date(Date.now() - SAVE_STALE_MS) } })) await forget(conflict('المخزون بتاع المنتج ده بيتعدّل دلوقتي، جرّب بعد ثواني', 'STOCK_WRITING'));

  const codes = Object.fromEntries((body.to.addSizes || []).map((z) => [z, crypto.randomUUID()]));
  let raw;
  try {
    if (body.to.sku !== undefined) await skuIsFree(id, body.to.sku);
    raw = await read(id); // last: the units that go out must be the ones that are there now
    check(raw, body);
    await ProductEdit.updateOne({ _id: edit._id }, { $set: { backup: raw } });
  } catch (err) {
    await forget(err);
  }

  const { refused, raw: now, ...ended } = await push(id, raw, body.to, codes);
  if (refused) {
    if (!refused.permanent) await forget(serviceUnavailable(PRODUCT_PROBLEMS.UNREACHABLE, 'UNREACHABLE'));
    const problem = [401, 403].includes(refused.status) ? 'NO_PERMISSION' : 'REFUSED';
    await end({ status: 'failed', problem });
    throw unprocessable(PRODUCT_PROBLEMS[problem], problem);
  }
  return end({ ...ended, ...(now ? { result: forList(view(now)) } : {}) });
}

export const needsAnotherSave = (p) => !inOrder(p) || (list(p.variants).length > 0 && [p, ...p.variants].some((r) => !r.taager_code));

/**
 * Send the product until it is as it should be. `{ refused }` = nothing was
 * changed; otherwise how it ended, and the product as EasyOrders has it now.
 */
export async function push(id, raw, to, codes) {
  let sent;
  let sentOnce = false;
  let extra = [];
  for (let turn = 1; ; turn += 1) {
    sent = build(raw, turn === 1 ? to : {}, codes);
    let lost = false;
    try {
      await updateProduct(id, sent);
      sentOnce = true;
    } catch (err) {
      logger.warn('A product save was not confirmed', { product: id, turn, kind: err.kind, status: err.status, error: err.message });
      if (!err.ambiguous && !sentOnce) return { refused: err };
      lost = err.ambiguous;
      if (!lost) break; // the change itself is saved; only the size order could not be put right
    }
    forgetCatalog();
    const got = await getProduct(id).catch(() => null);
    if (!got || !applied(got, to)) return { status: 'unsure', problem: got && !lost ? 'NOT_APPLIED' : 'NO_ANSWER' };
    extra = [...extra, ...others(sent, got)];
    raw = got;
    if (inOrder(got) || turn === MAX_SAVES) break;
  }
  if (extra.length) logger.warn('Something else changed while a product was saved', { product: id, fields: extra.slice(0, 20) });
  return { status: 'done', problem: extra.length ? 'OTHER_CHANGED' : inOrder(raw) ? null : 'SIZE_ORDER', raw };
}

/** A product is being saved as a whole: a stock number written now would be lost. */
export const isSaving = (productId) => ProductEdit.exists({ productId, status: 'writing', startedAt: { $gte: new Date(Date.now() - SAVE_STALE_MS) } });
