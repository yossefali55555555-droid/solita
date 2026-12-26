import { getConfig } from '../config/env.js';
import { isCareProduct } from '../constants/exchanges.js';
import { serviceUnavailable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { toMinorOrZero } from '../utils/money.js';

/**
 * The store's products (name, picture, price, sizes and stock) for choosing a
 * replacement shoe. Read from the same public EasyOrders API the storefront
 * itself uses: no key, read only. Only the fields below are kept; the cost
 * price that API also returns never leaves this file.
 */

const URL_BASE = 'https://api.easy-orders.net/api/v1/products';
const FIELDS = 'id,name,sku,thumb,price,sale_price,quantity,track_stock,disable_orders_for_no_stock,hidden';
const JOIN = 'Variations.Props,Variants.VariationProps'; // case-sensitive
const FRESH_MS = 5 * 60 * 1000;
const STALE_MS = 6 * 60 * 60 * 1000; // after a failed read, an older list may still be shown (never used to price)
const TIMEOUT_MS = 8000;
const MAX_PAGES = 5;

let source = null; // test hook: async () => raw products
let cache = null; // { at, products }
/** Local demo: units taken from each size by the orders made in this run, and the products as they were saved in it. */
export const demoTaken = new Map();
export const demoSaved = new Map();

export function setCatalogSource(fn) {
  source = fn;
  cache = null;
}
/** A product was just saved: read the store again next time. */
export const forgetCatalog = () => {
  cache = null;
};

export const sizeOf = (variant) => {
  const props = Array.isArray(variant.variation_props) ? variant.variation_props : [];
  const size = props.find((p) => /size|مقاس/i.test(p?.variation || ''));
  return String(size?.variation_prop || props.map((p) => p?.variation_prop).filter(Boolean).join(' / ')).slice(0, 100);
};

/** 39 before 40, also when it was added last. Sizes that are not numbers stay as they are. */
export const sizesInOrder = (sizes) => (sizes.some((s) => Number.isNaN(Number.parseFloat(s.size))) ? sizes : [...sizes].sort((a, b) => Number.parseFloat(a.size) - Number.parseFloat(b.size)));

function priceOf(row, fallback) {
  const price = toMinorOrZero(row?.price) || fallback?.price || 0;
  const sale = toMinorOrZero(row?.sale_price) || (toMinorOrZero(row?.price) ? 0 : fallback?.sale || 0);
  return sale > 0 && sale < price ? sale : price;
}

export function normalizeProduct(p) {
  if (!p?.id || !p?.name || p.hidden === true || Number(p.price) < 0) return null;
  const strict = p.track_stock === true && p.disable_orders_for_no_stock === true;
  const available = (q) => !strict || Number(q) > 0;
  const base = { price: toMinorOrZero(p.price), sale: toMinorOrZero(p.sale_price) };
  const variants = Array.isArray(p.variants) ? p.variants.filter((v) => v?.id) : [];
  const thumb = typeof p.thumb === 'string' && /^https:\/\//.test(p.thumb) ? p.thumb : '';
  return {
    id: String(p.id),
    ...(isCareProduct(p) ? { care: true } : {}),
    name: String(p.name).slice(0, 300),
    image: thumb,
    price: priceOf(p),
    available: variants.length ? variants.some((v) => available(v.quantity)) : available(p.quantity),
    sizes: sizesInOrder(variants.map((v) => ({ variantId: String(v.id), size: sizeOf(v), price: priceOf(v, base), available: available(v.quantity) }))),
  };
}

const DEMO_CATEGORIES = [{ id: 'demo-men', name: 'أحذية رجالي' }, { id: 'demo-brand', name: 'ماركة تجريبية', parent_id: 'demo-men' }, { id: 'demo-care', name: 'العناية بالأحذية' }];

export function demoProducts() {
  const sizes = (price, out = []) =>
    [40, 41, 42, 43, 44].map((s) => ({ id: `demo-variant-${price}-${s}`, price, quantity: Math.max(0, (out.includes(s) ? 0 : 5) - (demoTaken.get(`demo-variant-${price}-${s}`) || 0)), variation_props: [{ variation: 'المقاس', variation_prop: String(s) }] }));
  const row = (i, name, price, out) => ({ id: `demo-product-${i}`, name, sku: `DEMO-${i}`, price, track_stock: true, disable_orders_for_no_stock: true, variants: sizes(price, out) });
  return [row(0, 'حذاء جلد كلاسيك (تجريبي)', 1250, [44]), row(1, 'صندل صيفي (تجريبي)', 650), row(2, 'سنيكرز رياضي (تجريبي)', 980), { ...row(3, 'فوم تنظيف (تجريبي)', 200), sku: 'ADDON-DEMO', quantity: 5 - (demoTaken.get('demo-product-3') || 0), variants: [] }].map((p) => demoSaved.get(p.id)?.() || p).concat([...demoSaved].filter(([id]) => !id.startsWith('demo-product-')).map(([, p]) => p()));
}

/**
 * EasyOrders answers this list from its own copy, some minutes old, and keeps one
 * copy per address (measured 2026-12-26, header X-Easy). With `now` the address
 * is new, so the numbers are read again: still one request.
 */
async function fetchAll({ now = false } = {}) {
  const origin = getConfig().storefrontOrigins[0];
  const out = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = `${URL_BASE}?limit=100&page=${page}&sort=position,desc&fields=${FIELDS}&join=${JOIN}${now ? `&_=${Date.now()}` : ''}`;
    const res = await fetch(url, { headers: { Accept: 'application/json', Origin: origin, Referer: `${origin}/` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    if (!Array.isArray(body?.data)) throw new Error('unexpected response');
    out.push(...body.data);
    if (!body.next_page) break;
  }
  return out;
}

const rawList = (options) => (source ? source() : getConfig().mockMode ? demoProducts().filter((p) => !p.hidden) : fetchAll(options));

/** Every product with the units left of each size, read now. For looking: a write reads its own product again first. */
export async function listStock() {
  let raw;
  try {
    raw = await rawList({ now: true });
  } catch (err) {
    logger.warn('Could not read the store stock', { error: err.message });
    throw serviceUnavailable('تعذر قراءة المخزون من الموقع الآن، حاول بعد دقيقة', 'CATALOG_UNAVAILABLE');
  }
  return raw.map((p) => ({ p, product: normalizeProduct(p) })).filter(({ product }) => product).map(({ p, product }) => {
    const units = new Map((p.variants || []).map((v) => [String(v?.id), Number(v?.quantity) || 0]));
    const sizes = product.sizes.length ? product.sizes.map((s) => ({ variantId: s.variantId, size: s.size, left: units.get(s.variantId) })) : [{ variantId: '', size: '', left: Number(p.quantity) || 0 }];
    return { id: product.id, name: product.name, image: product.image, sku: String(p.sku || ''), tracked: p.track_stock === true, sizes };
  });
}

/** The picture's address, when a page may show it. */
export const pictureOf = (p) => (typeof p?.thumb === 'string' && (/^https:\/\//.test(p.thumb) || p.thumb.startsWith(`${getConfig().clientOrigins[0]}/`)) ? p.thumb : '');

/** The store's categories, flat. A brand has the category it is in as `parentId`. */
export async function listCategories() {
  let raw;
  try {
    if (source || getConfig().mockMode) raw = DEMO_CATEGORIES;
    else {
      const origin = getConfig().storefrontOrigins[0];
      const res = await fetch('https://api.easy-orders.net/api/v1/categories?limit=100', { headers: { Accept: 'application/json', Origin: origin, Referer: `${origin}/` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      raw = Array.isArray(body) ? body : body?.data;
      if (!Array.isArray(raw)) throw new Error('unexpected response');
    }
  } catch (err) {
    logger.warn('Could not read the store categories', { error: err.message });
    throw serviceUnavailable('تعذر قراءة أقسام الموقع الآن، حاول بعد دقيقة', 'CATALOG_UNAVAILABLE');
  }
  const rows = new Map(raw.flatMap((c) => [c, ...(Array.isArray(c?.children) ? c.children : [])]).filter((c) => c?.id && c.name).map((c) => [String(c.id), { id: String(c.id), name: String(c.name), parentId: c.parent_id ? String(c.parent_id) : null }]));
  return [...rows.values()];
}

/** The products of the store as the products page lists them. Same minutes-old list as above. */
export async function listForEdit() {
  try {
    return (await rawList()).filter((p) => p?.id && p.name && Number(p.price) >= 0).map((p) => ({ id: String(p.id), name: String(p.name), sku: String(p.sku || ''), image: pictureOf(p), price: toMinorOrZero(p.price), sale: toMinorOrZero(p.sale_price) || null, hidden: p.hidden === true }));
  } catch (err) {
    logger.warn('Could not read the store products', { error: err.message });
    throw serviceUnavailable('تعذر قراءة منتجات الموقع الآن، حاول بعد دقيقة', 'CATALOG_UNAVAILABLE');
  }
}

/** The shoes to choose a replacement from. */
export const listShoes = async () => (await listProducts()).filter((p) => !p.care);

/** Products on sale now, shoe-care included. `fresh: true` (when money depends on it) refuses an old list. */
export async function listProducts({ fresh = false } = {}) {
  const now = Date.now();
  if (cache && now - cache.at < FRESH_MS) return cache.products;
  try {
    const raw = await rawList();
    const products = raw.map(normalizeProduct).filter(Boolean);
    if (!products.length) throw new Error('no products');
    cache = { at: now, products };
    return products;
  } catch (err) {
    logger.warn('Could not read the store products', { error: err.message });
    if (!fresh && cache && now - cache.at < STALE_MS) return cache.products;
    throw serviceUnavailable('تعذر قراءة منتجات الموقع الآن، حاول بعد دقيقة', 'CATALOG_UNAVAILABLE');
  }
}

/** One product and size, or null when it is not on the site. Shoe-care products only when asked for. */
export async function findProduct(productId, variantId, { care = false } = {}) {
  const products = await listProducts({ fresh: true });
  const product = products.find((p) => p.id === String(productId) && Boolean(p.care) === care);
  if (!product) return null;
  if (!product.sizes.length) return variantId ? null : { productId: product.id, variantId: '', name: product.name, size: '', price: product.price, available: product.available };
  const size = product.sizes.find((s) => s.variantId === String(variantId || ''));
  return size ? { productId: product.id, variantId: size.variantId, name: product.name, size: size.size, price: size.price, available: size.available } : null;
}

/**
 * One product with the units left of every size, read now. The list above is
 * cached by EasyOrders itself for minutes; a single product is not (measured
 * 2026-12-25). `left: null` = the store does not limit this product.
 */
export async function liveProduct(productId) {
  let raw;
  try {
    if (source || getConfig().mockMode) raw = (source ? await source() : demoProducts()).find((p) => String(p.id) === String(productId));
    else {
      const origin = getConfig().storefrontOrigins[0];
      const res = await fetch(`${URL_BASE}/${encodeURIComponent(productId)}?join=${JOIN}`, { headers: { Accept: 'application/json', Origin: origin, Referer: `${origin}/` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      raw = body?.data ?? body;
    }
  } catch (err) {
    logger.warn('Could not read a store product', { error: err.message });
    throw serviceUnavailable('تعذر قراءة المخزون من الموقع الآن، حاول بعد دقيقة', 'CATALOG_UNAVAILABLE');
  }
  const p = raw && normalizeProduct(raw);
  if (!p) return null;
  const strict = raw.track_stock === true && raw.disable_orders_for_no_stock === true;
  const left = (row) => (strict ? Math.max(0, Number(row?.quantity) || 0) : null);
  const row = new Map((Array.isArray(raw.variants) ? raw.variants : []).map((v) => [String(v?.id), v]));
  return { ...p, left: p.sizes.length ? null : left(raw), sizes: p.sizes.map((s) => ({ ...s, left: left(row.get(s.variantId)) })) };
}
