import { readFileSync } from 'node:fs';
import { cwd } from 'node:process';
import { fireEvent, waitFor } from '@testing-library/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The customer's page (storefront/solita-exchange.js) is a plain script loaded by the store.
const code = readFileSync(`${cwd()}/../storefront/solita-exchange.js`, 'utf8');

const answer = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const refuse = (errorCode, status = 422, details) => answer({ ok: false, error: { code: errorCode, message: `رسالة ${errorCode}`, details } }, status);
const order = {
  ok: true, pass: 'the-pass', canRequest: true, blocked: null, photos: { available: true, max: 3 }, history: [],
  order: { number: '77', deliveryFee: 6500, windows: { size: 14, defect: 45, wrong_item: 45, changed_mind: 14, other: 14 }, units: [{ ref: 'P1', productId: 'p-1', name: '<img src=x onerror=alert(1)>', size: '42', price: 90000, days: 3 }] },
};
const products = { ok: true, products: [{ id: 'p-1', name: 'حذاء', price: 90000, image: '', available: true, sizes: [{ variantId: 'v-43', size: '43', available: true }, { variantId: 'v-44', size: '44', available: false }] }] };
const plan = (patch) => ({ ok: true, plan: { kind: 'exchange', difference: 0, returnValue: 0, shippingRefund: 0, fee: 0, amount: 0, refundAmount: 0, ...patch } });

let routes;
let intervals;
const $ = (sel) => document.querySelector(`#xc-root ${sel}`);
const body = (path) => JSON.parse(fetch.mock.calls.filter(([url]) => url.endsWith(path)).at(-1)[1].body);

beforeEach(() => {
  routes = { lookup: () => answer(order), products: () => answer(products), plan: () => answer(plan()), photos: () => answer({ ok: true, photo: { id: 'ph1' } }), requests: () => answer({ ok: true }) };
  vi.stubGlobal('fetch', vi.fn((url) => routes[url.split('/').pop()]()));
  window.scrollTo = vi.fn();
  globalThis.scrollTo = window.scrollTo;
  document.body.innerHTML = '';
  document.documentElement.lang = 'ar';
  window.SOL_XCH_PAGE = '/pages/exchange';
  window.history.replaceState(null, '', '/pages/exchange');
  delete window.__solExchange;
  intervals = vi.spyOn(globalThis, 'setInterval');
  new Function(code)();
});
afterEach(() => {
  intervals.mock.results.forEach((r) => clearInterval(r.value));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openOrder() {
  await waitFor(() => expect($('[data-form="find"]')).toBeTruthy());
  fireEvent.input($('[data-k="number"]'), { target: { value: '77' } });
  fireEvent.input($('[data-k="phone"]'), { target: { value: '01000000009' } });
  fireEvent.submit($('[data-form="find"]'));
}
const choose = (set, value) => fireEvent.click($(`[data-set="${set}"][value="${value}"]`));

describe('the customer exchange page', () => {
  it('finds the order, and never treats a name as HTML', async () => {
    await openOrder();
    await waitFor(() => expect($('[data-set="kind"]')).toBeTruthy());
    expect(body('/lookup')).toEqual({ number: '77', phone: '01000000009' });
    choose('kind', 'return');
    choose('reason', 'size');
    expect($('img[src="x"]')).toBeNull();
    expect($('[data-form="send"]').textContent).toContain('<img src=x');
  });

  it('shows one answer for an order that is not found', async () => {
    routes.lookup = () => refuse('NOT_FOUND', 404);
    await openOrder();
    await waitFor(() => expect($('[role="alert"]').textContent).toBe('رسالة NOT_FOUND'));
  });

  it('drops the amount when the choice changes and the calculation fails', async () => {
    routes.plan = () => answer(plan({ fee: 6500, amount: 6500 }));
    await openOrder();
    await waitFor(() => expect($('[data-set="kind"]')).toBeTruthy());
    choose('kind', 'exchange');
    choose('reason', 'changed_mind');
    await waitFor(() => expect($('[data-size="v-43"]')).toBeTruthy());
    expect($('[data-size="v-44"]').disabled).toBe(true); // sold out
    fireEvent.click($('[data-size="v-43"]'));
    await waitFor(() => expect($('.xc-total').textContent).toMatch(/تدفع للمندوب.*65/));
    routes.plan = () => refuse('CATALOG_UNAVAILABLE', 503);
    choose('reason', 'size');
    expect($('.xc-total')).toBeNull();
    await waitFor(() => expect($('[role="alert"]').textContent).toBe('رسالة CATALOG_UNAVAILABLE'));
    expect($('.xc-total')).toBeNull();
  });

  it('will not send without a photo, and says so', async () => {
    await openOrder();
    await waitFor(() => expect($('[data-set="kind"]')).toBeTruthy());
    choose('kind', 'return');
    choose('reason', 'defect');
    await waitFor(() => expect($('.xc-total')).toBeTruthy());
    fireEvent.submit($('[data-form="send"]'));
    expect($('[role="alert"]').textContent).toBe('أضف صورة واحدة على الأقل');
    expect(fetch.mock.calls.some(([url]) => url.endsWith('/requests'))).toBe(false);
  });

  it('speaks English when the store does, errors included', async () => {
    document.documentElement.lang = 'en';
    routes.lookup = () => refuse('NOT_FOUND', 404);
    await waitFor(() => expect($('h1')?.textContent).toBe('Exchanges & returns'), { timeout: 2000 });
    await openOrder();
    await waitFor(() => expect($('[role="alert"]').textContent).toMatch(/We found no order/));
    expect(document.getElementById('xc-root').dir).toBe('ltr');
  });

  it('says the delivery value, and asks where to follow up on WhatsApp', async () => {
    routes.plan = () => answer(plan({ kind: 'return', returnValue: 90000, refundAmount: 90000 }));
    await openOrder();
    await waitFor(() => expect($('[data-set="kind"]')).toBeTruthy());
    choose('kind', 'return');
    expect($('[data-set="reason"][value="changed_mind"]').closest('label').textContent).toMatch(/يتم دفع قيمة التوصيل: 65/);
    choose('reason', 'defect');
    await waitFor(() => expect($('.xc-total')).toBeTruthy());
    expect($('[data-k="contact"]').value).toBe('01000000009'); // the one he already typed
    expect($('[data-form="send"]').textContent).toContain('سنتابع معك طلبك عبر واتساب');
  });

  it('lists a foam only for a defect or a wrong item, and swaps it for the same product', async () => {
    const units = [...order.order.units, { ref: 'P2', productId: 'foam', name: 'فوم', size: '', price: 20000, days: 3, care: true, windows: { defect: 14, wrong_item: 14 } }];
    routes.lookup = () => answer({ ...order, order: { ...order.order, units } });
    await openOrder();
    await waitFor(() => expect($('[data-set="kind"]')).toBeTruthy());
    choose('kind', 'exchange');
    choose('reason', 'size');
    expect($('[data-set="unit"][value="P2"]')).toBeNull();
    expect($('[data-form="send"]').textContent).toContain('إلا إذا وصلت وبها عيب');
    choose('reason', 'defect');
    choose('unit', 'P2');
    await waitFor(() => expect($('.xc-total')).toBeTruthy());
    expect($('[data-form="send"]').textContent).toContain('تستلم المنتج نفسه');
    expect(body('/plan').pairs).toEqual([{ ref: 'P2', productId: 'foam' }]);
    choose('reason', 'size'); // no longer allowed: it leaves the choice
    expect($('.xc-total')).toBeNull();
  });

  it('puts the return line on a shoe page, and the exception next to the care products', async () => {
    document.body.insertAdjacentHTML('beforeend', '<section class="sol-land on"><div id="l-size"></div><div class="l-add"><p class="l-sub"></p></div></section>');
    await waitFor(() => expect(document.querySelector('.xc-ret summary')?.textContent).toBe('استبدال واسترجاع خلال 14 يومًا'), { timeout: 2000 });
    expect(document.querySelector('.xc-care').textContent).toBe('الفوم والسبراي لا يُستبدلان ولا يُسترجعان، إلا إذا وصلا وبهما عيب.');
    expect(document.querySelector('.xc-ret').textContent).not.toContain('علبته');
    document.documentElement.lang = 'en';
    await waitFor(() => expect(document.querySelector('.xc-ret summary').textContent).toMatch(/within 14 days/), { timeout: 2000 });
    expect(document.querySelectorAll('.xc-ret,.xc-care')).toHaveLength(2);
  });

  it("keeps the header in the owner's order, names its two links, and opens the orders panel", async () => {
    window.solitaOpenOrders = vi.fn();
    window.__solCfgAll = { headerTabs: ['/pages/my-orders', '/pages/exchange', '/pages/size-guide'] };
    const links = '<a href="/pages/new">جديد</a><a href="/pages/size-guide">المقاسات</a><a href="/pages/exchange">الاستبدال والاسترجاع</a><a href="/pages/my-orders">طلباتي</a>';
    document.body.insertAdjacentHTML('beforeend', `<header class="ab-header"><nav class="ab-nav ab-nav--ready"><span class="sr-navpill"></span>${links}</nav><div class="ab-header-mobile-strip-track">${links}</div></header><div class="sol-mm"><div class="sol-mm-sec"><a class="sol-mm-shop" href="/a"><span>أحذية</span></a></div></div>`);
    const texts = (nav = '.ab-nav') => [...document.querySelectorAll(`${nav} a`)].map((a) => a.textContent);
    await waitFor(() => expect(texts()).toEqual(['طلباتي', 'الاستبدال والاسترجاع', 'المقاسات', 'جديد']), { timeout: 2000 });
    expect(texts('.ab-header-mobile-strip-track')).toEqual(texts());
    expect(texts('.sol-mm')).toEqual(['أحذية', 'الاستبدال والاسترجاع']);
    expect(window.solitaOpenOrders).not.toHaveBeenCalled();
    expect(fireEvent.click(document.querySelector('.ab-nav a[href="/pages/my-orders"]'))).toBe(false); // the page itself is not opened
    expect(window.solitaOpenOrders).toHaveBeenCalled(); // once for each copy of the script loaded in this file
    window.__solCfgAll = { headerTabs: ['/pages/size-guide', '/pages/exchange'] };
    document.documentElement.lang = 'en';
    await waitFor(() => expect(texts()).toEqual(['المقاسات', 'Exchanges & returns', 'My orders', 'جديد']), { timeout: 2000 });
    expect(texts('.sol-mm')).toEqual(['أحذية', 'Exchanges & returns']);
    // Once the theme has built the bar (five at most, the rest cloned under «المزيد»), the order goes into its own list.
    const nav = document.querySelector('.ab-nav');
    nav.__abOriginalItems = [...nav.children];
    const rebuilt = vi.fn();
    window.addEventListener('resize', rebuilt, { once: true });
    window.__solCfgAll = { headerTabs: ['/pages/my-orders', '/pages/size-guide', '/pages/exchange'] };
    await waitFor(() => expect(rebuilt).toHaveBeenCalled(), { timeout: 2000 });
    expect(nav.__abOriginalItems.map((n) => n.getAttribute('href'))).toEqual(['/pages/my-orders', '/pages/size-guide', '/pages/exchange', '/pages/new']); // not the pill, which the theme would count as a link
    const again = vi.fn();
    window.addEventListener('resize', again);
    await new Promise((r) => setTimeout(r, 900));
    window.removeEventListener('resize', again);
    expect(again).not.toHaveBeenCalled(); // settled: the bar is not rebuilt on every tick
    delete window.__solCfgAll;
    delete window.solitaOpenOrders;
  });

  it('offers the exchange under a delivered order only', async () => {
    document.body.insertAdjacentHTML('beforeend', '<div id="a"><iframe class="srt-frame"></iframe></div><div id="b"><iframe class="srt-frame"></iframe></div>');
    const id = '11111111-2222-4333-8444-555555555555';
    document.querySelector('#a iframe').contentWindow.SR = { id, status: 'delivered' };
    document.querySelector('#b iframe').contentWindow.SR = { id, status: 'processing' };
    await waitFor(() => expect(document.querySelector('#a .xc-ask')?.getAttribute('href')).toBe(`/pages/exchange#o=${id}`), { timeout: 2000 });
    expect(document.querySelectorAll('.xc-ask')).toHaveLength(1);
  });
});
