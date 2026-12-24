import { readFileSync } from 'node:fs';
import { cwd } from 'node:process';
import { fireEvent, waitFor } from '@testing-library/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMPLAINT_STATUSES, COMPLAINT_TYPES } from '../../server/src/constants/complaints.js';

// The customer's page (storefront/solita-complaints.js) is a plain script loaded by the store.
const code = readFileSync(`${cwd()}/../storefront/solita-complaints.js`, 'utf8');

const answer = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const refuse = (errorCode, status = 422) => answer({ ok: false, error: { code: errorCode, message: `رسالة ${errorCode}` } }, status);
const one = (patch) => ({ number: 'ST-48271', kind: 'complaint', type: 'delivery', status: 'received', at: '2026-12-25T10:00:00Z', takenByUs: false, canReply: true, canAnswer: false, stars: null, messages: [{ from: 'you', text: '<img src=x onerror=alert(1)>', at: '2026-12-25T10:00:00Z', photos: 1 }], ...patch });
const photos = { available: true, max: 3 };

let routes;
let intervals;
const $ = (sel) => document.querySelector(`#cm-root ${sel}`);
const calls = (path) => fetch.mock.calls.filter(([url]) => url.endsWith(path)).map(([, init]) => JSON.parse(init.body));
const type = (k, value) => fireEvent.input($(`[data-k="${k}"]`), { target: { value } });
const choose = (set, value) => fireEvent.click($(`[data-set="${set}"][value="${value}"]`));
const submit = (form) => fireEvent.submit($(`[data-form="${form}"]`));
const problem = () => $('[role="alert"]')?.textContent;

function load(hash = '') {
  window.history.replaceState(null, '', `/pages/complaints${hash}`);
  new Function(code)();
}

beforeEach(() => {
  routes = { settings: () => answer({ ok: true, open: true, photos }), complaints: () => answer({ ok: true, pass: 'p1', number: 'ST-48271', photos }, 201), track: () => answer({ ok: true, pass: 'p2', complaint: one(), photos }), view: () => answer({ ok: true, complaint: one() }) };
  vi.stubGlobal('fetch', vi.fn((url) => routes[url.split('/').pop()]()));
  window.scrollTo = vi.fn();
  globalThis.scrollTo = window.scrollTo;
  document.body.innerHTML = '';
  document.documentElement.lang = 'ar';
  delete window.__solComplaints;
  delete window.__solCfgAll;
  intervals = vi.spyOn(globalThis, 'setInterval');
});
afterEach(() => {
  intervals.mock.results.forEach((r) => clearInterval(r.value));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const openTracked = async (complaint) => {
  routes.track = () => answer({ ok: true, pass: 'p2', complaint: one(complaint), photos });
  load('#n=ST-48271');
  await waitFor(() => expect($('[data-form="track"]')).toBeTruthy());
  type('contact', '01000000009');
  submit('track');
  await waitFor(() => expect($('.cm-talk')).toBeTruthy());
};

describe('writing a complaint', () => {
  it('asks for what is missing, one thing at a time, then sends only what he wrote', async () => {
    load();
    await waitFor(() => expect($('[data-set="kind"]')).toBeTruthy());
    choose('kind', 'complaint');
    submit('send');
    expect(problem()).toBe('يُرجى اختيار الموضوع');
    choose('type', 'courier');
    expect($('[data-form="send"]').textContent).toContain('لن يطّلع المندوب على شكواكم');
    submit('send');
    expect(problem()).toBe('يُرجى كتابة التفاصيل');
    type('text', 'لم يتصل قبل الوصول');
    submit('send');
    expect(problem()).toMatch(/رقم هاتف مصري صحيح أو بريد/);
    type('phone', '٠١٠٠٠٠٠٠٠٠٩');
    type('order', 'abc');
    submit('send');
    expect(problem()).toMatch(/رقم الطلب غير صحيح/);
    type('order', '');
    submit('send');
    await waitFor(() => expect($('.cm-number b').textContent).toBe('ST-48271'));
    expect(calls('/complaints')).toEqual([{ kind: 'complaint', type: 'courier', text: 'لم يتصل قبل الوصول', phone: '01000000009' }]);
  });

  it('starts with what the rating page sends', async () => {
    load('#type=payment&order=1234');
    await waitFor(() => expect($('[data-k="order"]')?.value).toBe('1234'));
    expect($('[data-set="type"][value="payment"]').checked).toBe(true);
  });

  it('while it is off: WhatsApp instead of the form, and following up still works', async () => {
    routes.settings = () => answer({ ok: true, open: false, photos });
    load();
    await waitFor(() => expect(document.getElementById('cm-root')?.textContent).toContain('متوقف حاليًا'));
    expect($('[data-form="send"]')).toBeNull();
    fireEvent.click($('[data-view="track"]'));
    expect($('[data-form="track"]')).toBeTruthy();
  });

  it('keeps what he wrote when the server says no', async () => {
    routes.complaints = () => refuse('TOO_MANY', 429);
    load('#type=site');
    await waitFor(() => expect($('[data-k="text"]')).toBeTruthy());
    type('text', 'الصفحة لا تفتح');
    type('email', 'a@example.com');
    submit('send');
    await waitFor(() => expect(problem()).toBe('رسالة TOO_MANY'));
    expect($('[data-k="text"]').value).toBe('الصفحة لا تفتح');
  });
});

describe('following one', () => {
  it('checks the number first, and never treats a message as HTML', async () => {
    load('#n=12');
    await waitFor(() => expect($('[data-form="track"]')).toBeTruthy());
    submit('track');
    expect(problem()).toMatch(/5 أرقام/);
    type('number', 'st ٤٨٢٧١');
    type('contact', 'a@example.com');
    submit('track');
    await waitFor(() => expect($('.cm-talk')).toBeTruthy());
    expect(calls('/track')).toEqual([{ number: '48271', contact: 'a@example.com' }]);
    expect($('img[src="x"]')).toBeNull();
    expect($('.cm-talk').textContent).toContain('<img src=x');
    expect($('.cm-talk').textContent).toContain('مرفق بها صورة');
  });

  it('sends a reply and shows the conversation again', async () => {
    routes.reply = () => answer({ ok: true, complaint: one() }, 201);
    await openTracked({ status: 'waiting' });
    expect($('.cm-stage').textContent).toBe('بانتظار ردكم');
    type('reply', 'أسود');
    routes.view = () => answer({ ok: true, complaint: one({ status: 'reviewing' }) });
    submit('reply');
    await waitFor(() => expect($('.cm-stage').textContent).toBe('قيد المراجعة'));
    expect(calls('/reply')).toEqual([{ pass: 'p2', text: 'أسود' }]);
    expect($('[data-k="reply"]').value).toBe('');
  });

  it('solved: yes with stars, or no with the reason', async () => {
    routes.answer = () => answer({ ok: true, complaint: one({ status: 'closed', canReply: false, stars: 4 }) });
    await openTracked({ status: 'solved', canReply: false, canAnswer: true });
    expect($('[data-form="reply"]')).toBeNull();
    fireEvent.click($('[data-answer="no"]'));
    submit('answer');
    expect(problem()).toBe('يُرجى كتابة التفاصيل');
    fireEvent.click($('[data-answer="yes"]'));
    fireEvent.click($('[data-star="4"]'));
    submit('answer');
    await waitFor(() => expect($('.cm-stage').textContent).toBe('مغلقة'));
    expect(calls('/answer')).toEqual([{ pass: 'p2', solved: true, stars: 4 }]);
    expect(document.getElementById('cm-root').textContent).toContain('شكرًا على تقييمكم: 4 من 5');
  });

  it('asks for the number again when the hour has passed', async () => {
    routes.reply = () => refuse('PASS_EXPIRED', 401);
    await openTracked();
    type('reply', 'تفاصيل');
    submit('reply');
    await waitFor(() => expect($('[data-form="track"]')).toBeTruthy());
    expect(problem()).toBe('رسالة PASS_EXPIRED');
  });
});

describe('both languages', () => {
  it('have a word for every type and status the server knows, and English errors', async () => {
    document.documentElement.lang = 'en';
    routes.track = () => refuse('NOT_FOUND', 404);
    load();
    await waitFor(() => expect($('h1')?.textContent).toBe('Complaints & suggestions'));
    for (const lang of ['ar', 'en']) {
      document.documentElement.lang = lang;
      await waitFor(() => expect(document.getElementById('cm-root').lang).toBe(lang), { timeout: 2000 });
      for (const kind of Object.keys(COMPLAINT_TYPES)) {
        choose('kind', kind);
        const shown = [...document.querySelectorAll('#cm-root [data-set="type"]')];
        expect(shown.map((i) => i.value)).toEqual(Object.keys(COMPLAINT_TYPES[kind]));
        for (const chip of shown) expect(chip.closest('label').textContent).not.toMatch(/undefined|^$/);
      }
    }
    fireEvent.click($('[data-view="track"]'));
    type('number', '48271');
    type('contact', '01000000009');
    submit('track');
    await waitFor(() => expect(problem()).toMatch(/We found nothing/));
    for (const status of COMPLAINT_STATUSES) {
      routes.track = () => answer({ ok: true, pass: 'p2', complaint: one({ status, canReply: false }), photos });
      submit('track');
      await waitFor(() => expect($('.cm-stage')?.textContent).toMatch(/^[A-Z]/));
      fireEvent.click($('[data-do="back"]'));
      type('number', '48271');
      type('contact', '01000000009');
    }
  });

  it('names the header link in English, and adds the phone menu link only once the page is open', async () => {
    document.documentElement.lang = 'en';
    document.body.innerHTML = '<div class="ab-header"><nav class="ab-nav ab-nav--ready"><a href="/pages/complaints">الشكاوى والمقترحات</a></nav></div><div class="sol-mm"><div class="sol-mm-sec"><a class="sol-mm-shop" href="/x"><span>Shop</span></a></div></div>';
    load();
    await waitFor(() => expect(document.querySelector('.ab-nav a').textContent).toBe('Complaints & suggestions'));
    expect(document.querySelector('.cm-nav')).toBeNull();
    window.__solCfgAll = { complaints: { open: true } };
    await waitFor(() => expect(document.querySelector('.cm-nav')?.getAttribute('href')).toBe('/pages/complaints'), { timeout: 2000 });
    document.documentElement.lang = 'ar';
    await waitFor(() => expect(document.querySelector('.cm-nav').textContent).toBe('الشكاوى والمقترحات'), { timeout: 2000 });
    expect(document.querySelectorAll('.cm-nav')).toHaveLength(1);
  });
});
