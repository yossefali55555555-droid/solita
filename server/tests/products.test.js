import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProductEdit, ProductImage, StaffActivity, StockMove } from '../src/models/index.js';
import { setCatalogSource } from '../src/services/catalogService.js';
import { setBlobAdapter } from '../src/services/blobService.js';
import { sweepProductImages } from '../src/services/productImageService.js';
import { writeMove } from '../src/services/stockService.js';
import { settled } from '../src/utils/background.js';
import { adminUser, createUser, enableEasyOrdersApi, loginAs, mockEasyOrders } from './helpers.js';

// Phase 5, last part. `store` is EasyOrders: a save replaces the whole product there.

let store;
let calls;
let onCreate; // the same, for a new product
let listFails; // EasyOrders refuses the list of hidden products
let onSave; // (call) => a response instead of saving, or undefined to save
const make = (over = {}) => ({
  id: 'p-1', name: 'حذاء أبيض', price: 600, slug: 'white', sku: 'W-1', thumb: 'https://files.example.com/x.webp', images: ['https://files.example.com/x.webp'], hidden: false, expense: 335, description: '<p>وصف</p>',
  track_stock: true, disable_orders_for_no_stock: true, taager_code: 'P1', categories: [{ id: 'c-1' }],
  variations: [{ id: 'o-1', name: 'المقاس', type: 'button', props: ['41', '42'].map((name) => ({ id: `b-${name}`, name })) }],
  variants: ['41', '42'].map((z, i) => ({ id: `v-${z}`, price: 600, sale_price: 0, quantity: 3 + i, expense: 335, taager_code: `C-${z}`, variation_props: [{ id: `x-${z}`, variation: 'المقاس', variation_prop: z }] })),
  ...over,
});
const saves = () => calls.filter((c) => c.method === 'PATCH');

beforeEach(() => {
  store = { 'p-1': make(), 'p-2': make({ id: 'p-2', name: 'حذاء أسود', sku: 'B-1', slug: 'black' }), 'p-3': make({ id: 'p-3', name: 'حذاء قديم', sku: 'OLD', slug: 'old', hidden: true }) };
  onSave = null;
  onCreate = null;
  listFails = false;
  enableEasyOrdersApi();
  setCatalogSource(async () => Object.values(store).filter((p) => !p.hidden));
  calls = mockEasyOrders((call) => {
    const slug = call.url.match(/filter=slug\|\|eq\|\|(.+)$/)?.[1];
    if (slug) return { body: { data: Object.values(store).filter((p) => p.slug === slug) } };
    if (call.method === 'POST') {
      const answer = onCreate?.(call);
      if (answer) return answer;
      store['p-new'] = { ...call.body, id: 'p-new', variants: call.body.variants.map((v, i) => ({ id: `n-${i}`, ...v })) };
      return { status: 201, body: { id: 'p-new' } };
    }
    const id = call.url.match(/\/products\/([^/?]+)$/)?.[1];
    if (call.method === 'GET' && !id && listFails) return { status: 403, body: { message: 'permission denied' } };
    if (call.method === 'GET') return !id ? { body: { data: Object.values(store).filter((p) => p.hidden).map((p) => ({ ...p, hidden: false })) } } : store[id] ? { body: store[id] } : { status: 400, body: { message: 'record not found' } };
    const answer = onSave?.(call);
    if (answer) return answer;
    store[id] = { ...call.body, variants: call.body.variants.map((v, i) => ({ id: `new-${i}`, ...v })) };
    return { body: { ok: true } };
  });
});
afterEach(async () => {
  await settled();
  setCatalogSource(null);
});

let n = 0;
const save = (api, from, to, { id = 'p-1', key = `key-0123456789-${(n += 1)}` } = {}) => api.post(`/api/admin/products/${id}/save`, { key, from, to });
const admin = async () => loginAs(await adminUser());

describe('the products pages', () => {
  it('list hidden products too, and never send the cost', async () => {
    const api = await admin();
    const res = (await api.get('/api/admin/products')).body;
    expect(res.hiddenKnown).toBe(true);
    expect(res.items.map((p) => [p.id, p.hidden])).toEqual([['p-1', false], ['p-2', false], ['p-3', true]]);
    const one = await api.get('/api/admin/products/p-1');
    expect(one.body.product).toMatchObject({ price: 60000, sale: null, ownPrices: false, canAddSize: true });
    expect(JSON.stringify([res, one.body])).not.toMatch(/expense|335/);
    expect((await api.get('/api/admin/products/nope')).status).toBe(404);
  });

  it('need the section, and view does not write', async () => {
    const none = await loginAs(await createUser('moderator', { permissions: { sections: { orders: 'edit' } } }));
    expect((await none.get('/api/admin/products')).status).toBe(403);
    const viewer = await loginAs(await createUser('moderator', { permissions: { sections: { products: 'view' } } }));
    expect((await viewer.get('/api/admin/products/p-1')).status).toBe(200);
    expect((await save(viewer, { hidden: false }, { hidden: true })).status).toBe(403);
    expect(saves()).toHaveLength(0);
  });
});

describe('saving a product', () => {
  it('sends everything back as it was, with the new name and price on every size, once for one key', async () => {
    const api = await admin();
    const before = structuredClone(store['p-1']);
    const args = [{ name: 'حذاء أبيض', price: 60000, sale: null }, { name: 'حذاء جديد', price: '650', sale: '599.5' }, { key: 'key-same-0123456789' }];
    const res = await save(api, ...args);
    expect(res.body).toMatchObject({ status: 'done', problem: null, product: { name: 'حذاء جديد', price: 65000, sale: 59950 } });
    expect((await save(api, ...args)).body.status).toBe('done');
    expect(saves()).toHaveLength(1);
    expect(store['p-1']).toEqual({ ...before, name: 'حذاء جديد', price: 650, sale_price: 599.5, variants: before.variants.map((v) => ({ ...v, price: 650, sale_price: 599.5 })) });
    expect((await ProductEdit.findOne().select('+backup').lean()).backup.price).toBe(600);
    const log = await StaffActivity.findOne({ action: 'product.edited' }).lean();
    expect(log.sentence).toContain('حذاء جديد');
    expect(log.after['السعر']).toContain('650');
    await save(api, { sale: 59950 }, { sale: null });
    expect(store['p-1'].variants[0].sale_price).toBe(0);
  });

  it('hides and shows again; a hidden product stays findable when the key list fails', async () => {
    const api = await admin();
    expect((await save(api, { hidden: false }, { hidden: true })).body.status).toBe('done');
    expect(store['p-1'].hidden).toBe(true);
    await ProductEdit.updateMany({}, { $set: { doneAt: new Date(Date.now() - 86_400_000) } });
    listFails = true;
    const res = await api.get('/api/admin/products');
    expect(res.body.hiddenKnown).toBe(false);
    expect(res.body.items.find((p) => p.id === 'p-1').hidden).toBe(true);
    listFails = false;
    await save(api, { hidden: true }, { hidden: false });
    expect((await api.get('/api/admin/products')).body.items.find((p) => p.id === 'p-1').hidden).toBe(false);
  });

  it('does not keep listing a hidden product that was deleted on EasyOrders', async () => {
    const api = await admin();
    await save(api, { hidden: false }, { hidden: true });
    await ProductEdit.updateMany({}, { $set: { doneAt: new Date(Date.now() - 86_400_000) } });
    delete store['p-1'];
    expect((await api.get('/api/admin/products')).body.items.map((p) => p.id)).toEqual(['p-2', 'p-3']);
  });

  it('adds a size, empty and with its own code, in its place', async () => {
    const res = await save(await admin(), {}, { addSizes: ['40'] });
    expect(res.body.status).toBe('done');
    const added = store['p-1'].variants.find((v) => v.variation_props[0].variation_prop === '40');
    expect(added).toMatchObject({ quantity: 0, price: 600 });
    expect(added.taager_code).toMatch(/^[0-9a-f-]{36}$/);
    expect(store['p-1'].variations[0].props.map((x) => x.name)).toEqual(['40', '41', '42']);
    expect((await (await admin()).get('/api/admin/products/p-1')).body.product.sizes.map((s) => s.size)).toEqual(['40', '41', '42']);
  });

  it('refuses before anything is sent', async () => {
    const api = await admin();
    const code = async (...a) => (await save(api, ...a)).body.error?.code;
    expect(await code({ price: 55000 }, { price: '700' })).toBe('CHANGED_THERE');
    expect(await code({ sale: null }, { sale: '600' })).toBe('SALE_TOO_HIGH');
    expect(await code({ sku: 'W-1' }, { sku: 'b-1' })).toBe('SKU_TAKEN');
    expect(await code({ sku: 'W-1' }, { sku: 'ADDON-9' })).toBe('CARE_SKU');
    expect(await code({}, { addSizes: ['41'] })).toBe('SIZE_EXISTS');
    store['p-1'].variants[0].price = 620;
    expect(await code({ price: 60000 }, { price: '700' })).toBe('OWN_PRICES');
    for (const to of [{}, { price: '0' }, { name: 'x' }, { expense: 1 }, { price: '700' }]) expect((await save(api, {}, to)).status).toBe(400);
    expect(saves()).toHaveLength(0);
    expect(await ProductEdit.countDocuments()).toBe(0);
  });

  it('saves again when the size buttons come back mixed, and says so when they stay mixed', async () => {
    const api = await admin();
    const mix = (call) => { call.body.variations[0].props.reverse(); };
    let once = true;
    onSave = (call) => { if (once) mix(call); once = false; };
    expect((await save(api, { name: 'حذاء أبيض' }, { name: 'حذاء أول' })).body.problem).toBe(null);
    expect(saves()).toHaveLength(2);
    onSave = mix;
    const res = await save(api, { name: 'حذاء أول' }, { name: 'حذاء تاني' });
    expect(res.body).toMatchObject({ status: 'done', problem: 'SIZE_ORDER' });
    expect(saves()).toHaveLength(5);
  });

  it('says when something else changed with it', async () => {
    onSave = (call) => { call.body.variants[0].quantity = 0; };
    expect((await save(await admin(), { hidden: false }, { hidden: true })).body).toMatchObject({ status: 'done', problem: 'OTHER_CHANGED' });
  });
});

describe('a save without a clear answer', () => {
  it('is done when the change is there, and unsure when it is not; never sent twice', async () => {
    const api = await admin();
    onSave = (call) => { store['p-1'] = call.body; throw new TypeError('socket closed'); };
    expect((await save(api, { hidden: false }, { hidden: true })).body.status).toBe('done');
    onSave = () => { throw new TypeError('socket closed'); };
    expect((await save(api, { hidden: true }, { hidden: false })).body).toMatchObject({ status: 'unsure', problem: 'NO_ANSWER' });
    expect(saves()).toHaveLength(2);
  });

  it('a refusal is told, and a full minute can be tried again with the same press', async () => {
    const api = await admin();
    onSave = () => ({ status: 403, body: {} });
    expect((await save(api, { hidden: false }, { hidden: true })).body.error.code).toBe('NO_PERMISSION');
    onSave = () => ({ status: 429, body: {} });
    const opt = { key: 'key-again-0123456789' };
    expect((await save(api, { hidden: false }, { hidden: true }, opt)).status).toBe(503);
    onSave = null;
    expect((await save(api, { hidden: false }, { hidden: true }, opt)).body.status).toBe('done');
  });
});

describe('a save and a stock change of the same product', () => {
  it('wait for each other', async () => {
    const api = await admin();
    const row = { key: 'k1', kind: 'return', productId: 'p-1', variantId: 'v-41', text: 'حذاء', delta: 1 };
    const busy = await StockMove.create({ ...row, status: 'writing', startedAt: new Date() });
    expect((await save(api, { hidden: false }, { hidden: true })).body.error.code).toBe('STOCK_WRITING');
    await busy.deleteOne();
    const edit = await ProductEdit.create({ key: 'e1', productId: 'p-1', by: (await createUser())._id });
    expect((await save(api, { hidden: false }, { hidden: true })).body.error.code).toBe('SAVING');
    expect((await writeMove((await StockMove.create({ ...row, key: 'k2' }))._id)).status).toBe('pending');
    expect(saves()).toHaveLength(0);
    // The save died half way: after a while it no longer blocks.
    await ProductEdit.updateOne({ _id: edit._id }, { $set: { startedAt: new Date(Date.now() - 600_000) } });
    expect((await save(api, { hidden: false }, { hidden: true })).body.status).toBe('done');
    expect((await ProductEdit.findById(edit._id)).status).toBe('unsure');
  });
});

describe('a new product', () => {
  const files = new Map();
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(40)]);
  beforeEach(() => setBlobAdapter({ put: async (p, body, contentType) => void files.set(p, { body, contentType }), get: async (p) => (files.has(p) ? { stream: new Blob([files.get(p).body]).stream(), contentType: files.get(p).contentType, size: 1 } : null), del: async (ps) => ps.forEach((p) => files.delete(p)) }));
  afterEach(() => { setBlobAdapter(null); files.clear(); });
  const picture = async (api) => (await api.post('/api/admin/products/images', webp, { 'Content-Type': 'image/webp' })).body;
  const fields = (images, over = {}) => ({ key: `key-new-0123456789-${(n += 1)}`, name: 'حذاء جديد', slug: 'New-Shoe', sku: 'N-1', price: '700', sale: '650', cost: '300', description: 'سطر <b>\nسطر', metaDescription: 'وصف', categories: ['demo-brand'], images, sizes: [{ size: '42', quantity: 2 }, { size: '41', quantity: 1 }], ...over });
  const creates = () => calls.filter((c) => c.method === 'POST');

  it('is made hidden, complete, like the others, with codes and public pictures; once for one key', async () => {
    store['p-1'].buy_now_text = 'اشتري';
    const api = await admin();
    const [a, b] = [await picture(api), await picture(api)];
    const input = fields([b.id, a.id]);
    const res = await api.post('/api/admin/products', input);
    expect(res.body, JSON.stringify(res.body)).toMatchObject({ status: 'done', problem: null, product: { id: 'p-new', hidden: true, price: 70000, sale: 65000 } });
    expect((await api.post('/api/admin/products', input)).body.product.id).toBe('p-new');
    expect(creates()).toHaveLength(1);
    expect(saves()).toHaveLength(0);
    const p = store['p-new'];
    expect(p).toMatchObject({ hidden: true, track_stock: true, disable_orders_for_no_stock: true, quantity: 3, expense: 300, buy_now_text: 'اشتري', thumb: b.url, images: [b.url, a.url], description: '<p>سطر &lt;b&gt;</p><p>سطر</p>' });
    expect(p.categories.map((c) => c.id).sort()).toEqual(['demo-brand', 'demo-men']);
    expect(p.variants.map((v) => [v.variation_props[0].variation_prop, v.quantity, v.price, v.sale_price])).toEqual([['41', 1, 700, 650], ['42', 2, 700, 650]]);
    expect(new Set(p.variants.map((v) => v.taager_code)).size).toBe(2);
    expect(JSON.stringify(res.body)).not.toContain('expense');
    const { client } = await import('./helpers.js');
    const shown = await (await client()).get(new URL(a.url).pathname);
    expect(a.url).toMatch(/\/[0-9a-f]{24}\.webp$/);
    expect(shown.status).toBe(200);
    expect(shown.headers['cache-control']).toContain('immutable');
    expect((await api.get('/api/admin/products')).body.items.some((x) => x.id === 'p-new' && x.hidden)).toBe(true);
    // A picture a product may be showing is never swept; one that was never used is.
    const left = await picture(api);
    await ProductImage.updateMany({}, { $set: { createdAt: new Date(Date.now() - 3 * 86_400_000) } }, { timestamps: false, overwriteImmutable: true });
    expect(await sweepProductImages()).toEqual({ removed: 1 });
    expect(await ProductImage.exists({ _id: left.id })).toBe(null);
    expect(await ProductImage.countDocuments()).toBe(2);
  });

  it('refuses before anything is made, and gives the pictures back', async () => {
    const api = await admin();
    const img = await picture(api);
    const code = async (over, images = [img.id]) => { const r = await api.post('/api/admin/products', fields(images, over)); return r.body.error?.code; };
    expect(await code({ slug: 'white' })).toBe('SLUG_TAKEN');
    expect(await code({ sku: 'w-1' })).toBe('SKU_TAKEN');
    expect(await code({ categories: ['nope'] })).toBe('NO_CATEGORY');
    expect(await code({}, ['64b7f0c2a1b2c3d4e5f60718'])).toBe('PHOTO_INVALID');
    for (const over of [{ sale: '700' }, { slug: 'فيه عربي' }, { images: [] }, { sizes: [{ size: '41', quantity: 1 }, { size: '41', quantity: 1 }] }, { hidden: false }]) expect((await api.post('/api/admin/products', fields([img.id], over))).status).toBe(400);
    onCreate = () => ({ status: 400, body: { message: 'slug is taken' } });
    const r = await api.post('/api/admin/products', fields([img.id]));
    expect(r.body.error).toMatchObject({ code: 'REFUSED', message: expect.stringContaining('slug is taken') });
    onCreate = null;
    expect((await api.post('/api/admin/products', fields([img.id]))).body.status).toBe('done');
    const viewer = await loginAs(await createUser('moderator', { permissions: { sections: { products: 'view' } } }));
    expect((await viewer.post('/api/admin/products', fields([img.id]))).status).toBe(403);
    expect((await viewer.post('/api/admin/products/images', webp, { 'Content-Type': 'image/webp' })).status).toBe(403);
  });

  it('a lost answer: found by its link, or unsure; never sent twice', async () => {
    const api = await admin();
    onCreate = (call) => { store['p-new'] = { ...call.body, id: 'p-new' }; throw new TypeError('socket closed'); };
    expect((await api.post('/api/admin/products', fields([(await picture(api)).id]))).body).toMatchObject({ status: 'done', product: { id: 'p-new' } });
    onCreate = () => { throw new TypeError('socket closed'); };
    const input = fields([(await picture(api)).id], { slug: 'other', sku: 'N-2' });
    expect((await api.post('/api/admin/products', input)).body).toMatchObject({ status: 'unsure', problem: 'MAYBE_MADE' });
    expect((await api.post('/api/admin/products', input)).body.status).toBe('unsure');
    expect(creates()).toHaveLength(2);
  });

  it('puts mixed sizes and lost codes right, and says when something is missing', async () => {
    const api = await admin();
    onCreate = (call) => { call.body.variations[0].props.reverse(); call.body.variants.forEach((v) => { v.taager_code = ''; }); };
    expect((await api.post('/api/admin/products', fields([(await picture(api)).id]))).body.problem).toBe(null);
    expect(saves()).toHaveLength(1);
    expect(store['p-new'].variants.every((v) => v.taager_code)).toBe(true);
    onCreate = (call) => { call.body.expense = 0; };
    expect((await api.post('/api/admin/products', fields([(await picture(api)).id], { slug: 'c', sku: 'N-3' }))).body.problem).toBe('NOT_COMPLETE');
  });

  it('without sizes keeps one number', async () => {
    const api = await admin();
    const res = await api.post('/api/admin/products', fields([(await picture(api)).id], { sku: 'ADDON-9', sizes: [], quantity: 4 }));
    expect(res.body).toMatchObject({ status: 'done', problem: null });
    expect(store['p-new']).toMatchObject({ quantity: 4, variants: [], variations: [] });
  });
});
