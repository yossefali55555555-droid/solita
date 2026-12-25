import { readFileSync } from 'node:fs';
import { cwd } from 'node:process';
import { fireEvent, waitFor } from '@testing-library/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EDIT_REQUESTS } from '../../server/src/constants/orderEdit.js';
import { EDIT_REQUEST_KINDS } from './features/orders/orderEdit.js';

const code = readFileSync(`${cwd()}/../storefront/solita-order-edit.js`, 'utf8');
const ID = '11111111-2222-4333-8444-555555555555';
const NEW = '99999999-2222-4333-8444-555555555555';
const $ = (sel) => document.querySelector(`#oe-root ${sel}`);
let answers;
let intervals;
const sent = () => fetch.mock.calls.map(([, init]) => JSON.parse(init.body));

function load(path = `/track/${ID}`) {
  window.history.replaceState(null, '', path);
  document.body.innerHTML = '<main><div class="ab-invoice"></div></main>';
  new Function(code)();
}
beforeEach(() => {
  answers = { state: { ok: true, can: true }, send: { ok: true } };
  vi.stubGlobal('fetch', vi.fn((_url, init) => {
    const a = answers[JSON.parse(init.body).act];
    return a instanceof Error ? Promise.reject(a) : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(a) });
  }));
  delete window.__solOrderEdit;
  document.documentElement.lang = 'ar';
  intervals = vi.spyOn(globalThis, 'setInterval');
});
afterEach(() => {
  intervals.mock.results.forEach((r) => clearInterval(r.value));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const openForm = async () => {
  load();
  await waitFor(() => expect($('[data-oe=open]')).toBeTruthy());
  fireEvent.click($('[data-oe=open]'));
};

describe('«طلب تعديل» on the tracking page', () => {
  it('offers the same choices as the server and the dashboard, and sends one request', async () => {
    await openForm();
    expect(Object.fromEntries([...document.querySelectorAll('#oe-kind option')].map((o) => [o.value, o.textContent]))).toEqual({ ...EDIT_REQUESTS });
    expect(EDIT_REQUEST_KINDS).toEqual({ ...EDIT_REQUESTS });
    fireEvent.submit($('form'));
    expect($('[role=alert]').textContent).toContain('كتابة التعديل');
    fireEvent.change($('#oe-kind'), { target: { value: 'contact' } });
    fireEvent.input($('#oe-text'), { target: { value: 'العنوان الجديد' } });
    fireEvent.submit($('form'));
    await waitFor(() => expect($('[role=status]').textContent).toContain('وصلنا طلبك'));
    expect(sent()[1]).toEqual({ act: 'send', id: ID, kind: 'contact', text: 'العنوان الجديد' });
    expect($('form')).toBeNull();
  });

  it('keeps what he wrote when the connection fails, and says so when it is too late', async () => {
    answers.send = new Error('offline');
    await openForm();
    fireEvent.input($('#oe-text'), { target: { value: 'مقاس 42' } });
    fireEvent.submit($('form'));
    await waitFor(() => expect($('[role=alert]').textContent).toContain('الاتصال'));
    expect($('#oe-text').value).toBe('مقاس 42');
    answers.send = { ok: false, late: true };
    fireEvent.submit($('form'));
    await waitFor(() => expect($('[role=alert]').textContent).toContain('واتساب'));
    expect($('form')).toBeNull();
  });

  it('shows the answer escaped, and the link of the order that took its place', async () => {
    answers.state = { ok: true, can: true, result: 'rejected', answer: '<img src=x>' };
    load();
    await waitFor(() => expect($('[role=status]')).toBeTruthy());
    expect($('[role=status]').textContent).toContain('<img src=x>');
    expect($('img')).toBeNull();
    delete window.__solOrderEdit;
    answers.state = { ok: true, can: false, movedTo: NEW, number: '88' };
    load();
    await waitFor(() => expect($('a')).toBeTruthy());
    expect($('a').getAttribute('href')).toBe(`/track/${NEW}`);
  });

  it('shows nothing when it cannot be edited or on other pages, and follows the language', async () => {
    answers.state = { ok: true, can: false };
    load();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect($('.oe-box')).toBeNull();
    delete window.__solOrderEdit;
    load('/products/x');
    expect(document.getElementById('oe-root')).toBeNull();
    delete window.__solOrderEdit;
    answers.state = { ok: true, can: true };
    load();
    await waitFor(() => expect($('h2')).toBeTruthy());
    document.documentElement.lang = 'en';
    await waitFor(() => expect($('h2').textContent).toBe('Need to change your order?'), { timeout: 2000 });
    expect(document.getElementById('oe-root').dir).toBe('ltr');
  });
});
