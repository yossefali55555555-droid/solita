import crypto from 'node:crypto';
import { Order } from '../../models/index.js';
import { demoProducts, demoSaved, demoTaken } from '../../services/catalogService.js';

/**
 * MOCK_MODE only: answers in place of EasyOrders, from memory, so orders can be
 * written and edited in the local demo without touching the real store.
 * It behaves as the real one was measured to on 2026-12-25: units leave the
 * stock when an order is created and come back only when it is cancelled.
 */
const orders = new Map();
let shortId = 2000;

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const take = (id, units) => demoTaken.set(id, (demoTaken.get(id) || 0) + units);
const move = (o, sign) => o.cart_items.forEach((i) => take(i.variant_id || i.product_id, sign * i.quantity));

function create(body) {
  const products = demoProducts();
  const cart_items = [];
  for (const [i, line] of body.products.entries()) {
    const product = products.find((p) => p.id === line.product_id);
    const variant = product?.variants?.find((v) => v.id === line.variant_id);
    if (!product || (product.variants.length && !variant)) return reply(422, { message: 'Validation failed', errors: [{ field: `products[${i}].variant_id`, message: 'invalid product' }] });
    if (variant && variant.quantity < line.quantity) return reply(422, { message: 'Validation failed', errors: [{ field: `products[${i}].quantity`, message: 'not enough stock' }] });
    cart_items.push({ id: `demo-line-${crypto.randomUUID()}`, product_id: product.id, variant_id: variant?.id, price: line.price ?? product.price, quantity: line.quantity, product: { name: product.name, sku: product.sku, price: product.price }, variant: variant && { id: variant.id, variation_props: variant.variation_props } });
  }
  const cost = cart_items.reduce((s, i) => s + i.price * i.quantity, 0);
  const now = new Date().toISOString();
  shortId += 1;
  const { coupon_codes: codes = [], ...rest } = body;
  const coupon_discount = codes.length ? Math.round(cost * 10) / 100 : 0;
  const order = { ...rest, products: undefined, id: crypto.randomUUID(), short_id: shortId, store_id: 'demo-store', status: body.payment_method === 'cod' ? 'pending' : 'pending_payment', cost, shipping_cost: body.shipping_cost || 0, coupon_code: codes[0], coupon_discount, total_cost: body.total_cost ?? cost - coupon_discount + (body.shipping_cost || 0), created_at: now, updated_at: now, cart_items };
  orders.set(order.id, order);
  move(order, 1);
  return reply(201, { id: order.id, order_number: shortId, status: order.status });
}

/** A product with everything the real API gives. The codes are the ids themselves. */
const whole = (p) => ({
  slug: p.id, thumb: 'demo', images: ['demo'], hidden: false, expense: 300, ...p,
  taager_code: p.taager_code || p.id,
  variations: p.variations || (p.variants.length ? [{ id: `${p.id}-sizes`, name: 'المقاس', type: 'button', props: p.variants.map((v) => ({ id: `${v.id}-button`, name: v.variation_props[0].variation_prop })) }] : []),
  variants: p.variants.map((v) => ({ ...v, taager_code: v.taager_code || v.id })),
});

/** As measured 2026-12-25: all of the product or a 400, sizes keep their ids, and the size buttons may come back in another order. */
function saveProduct(p, body) {
  for (const f of ['name', 'price', 'slug', 'thumb']) if (!body[f]) return reply(400, { message: `${f} is required` });
  const variants = body.variants.map((v) => ({ ...v, id: v.id || `demo-variant-${crypto.randomUUID()}` }));
  const units = new Map([[p.id, p.quantity], ...p.variants.map((v) => [v.id, v.quantity])]);
  for (const row of [body, ...variants]) if (units.has(row.id) && row.quantity !== undefined) take(row.id, units.get(row.id) - row.quantity);
  const mixed = !demoSaved.has(p.id);
  const variations = body.variations.map((v) => ({ ...v, id: crypto.randomUUID(), props: (mixed ? [...v.props.slice(1), v.props[0]] : v.props).map((x) => ({ name: x.name, id: crypto.randomUUID() })) }));
  const at = new Map([body, ...variants].map((r) => [r.id, (r.quantity || 0) + (demoTaken.get(r.id) || 0)]));
  const left = (r) => ({ ...r, quantity: at.get(r.id) - (demoTaken.get(r.id) || 0) });
  demoSaved.set(p.id, () => ({ ...left(body), variations, variants: variants.map(left) }));
  return reply(200, { id: p.id });
}

/** Made as sent, with ids. Refuses what the real one refused: no picture, a link that is taken. */
function makeProduct(list, body) {
  if (!body.thumb || !body.images?.length) return reply(400, { message: 'يجب وضع صورة للمنتج' });
  if (list.some((p) => p.slug === body.slug)) return reply(400, { message: 'slug is taken' });
  const p = { ...body, id: crypto.randomUUID(), variants: body.variants.map((v) => ({ ...v, id: crypto.randomUUID() })) };
  const base = structuredClone(p);
  const left = (r) => ({ ...r, quantity: r.quantity - (demoTaken.get(r.id) || 0) });
  demoSaved.set(p.id, () => ({ ...left(base), variants: base.variants.map(left) }));
  return reply(201, { id: p.id });
}

function products(method, path, data, query) {
  const [, , ...rest] = path.split('/');
  const list = demoProducts().map(whole);
  if (method === 'GET' && !rest[0]) {
    const slug = /^slug\|\|eq\|\|(.+)$/.exec(query.get('filter'))?.[1];
    return reply(200, { data: list.filter((p) => (slug ? p.slug === slug : p.hidden)).map((p) => ({ ...p, hidden: false })) }); // a list always says false (measured)
  }
  if (method === 'POST') return makeProduct(list, data);
  if (method === 'GET') {
    const p = list.find((x) => x.id === rest[0]);
    return p ? reply(200, p) : reply(404, { message: 'record not found' });
  }
  if (rest.length === 1) {
    const p = list.find((x) => x.id === rest[0]);
    return p ? saveProduct(p, data) : reply(404, { message: 'record not found' });
  }
  const row = rest[0] === 'sku' ? list.find((p) => p.sku === rest[1]) : list.find((p) => p.taager_code === rest[1])?.variants.find((v) => v.taager_code === rest[2]);
  if (!row) return reply(404, { message: 'record not found' });
  take(row.id, row.quantity - data.quantity);
  return reply(200, { quantity: data.quantity });
}

export async function demoEasyOrders(url, { method, body } = {}) {
  const path = new URL(url).pathname.replace('/api/v1/external-apps', '');
  const data = body ? JSON.parse(body) : null;
  if (method === 'POST' && path === '/orders') return create(data);
  if (path.startsWith('/products')) return products(method, path, data, new URL(url).searchParams);
  if (path === '/order-notes') return reply(200, { ok: true });
  const [, , id, tail] = path.split('/');
  const order = orders.get(id);
  if (method === 'PATCH') {
    if (order) {
      if ((order.status === 'canceled') !== (data.status === 'canceled')) move(order, data.status === 'canceled' ? -1 : 1);
      Object.assign(order, { status: data.status, updated_at: new Date().toISOString() });
    }
    return reply(200, order || (await Order.exists({ easyOrdersId: id })) ? { status: data.status } : {});
  }
  const found = id === 'short' ? [...orders.values()].find((o) => o.short_id === Number(tail)) : order;
  return found ? reply(200, found) : reply(400, { message: 'record not found' });
}
