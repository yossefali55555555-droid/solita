import { readFileSync } from 'node:fs';
import { cwd } from 'node:process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The customer's page is a plain script outside React, so it runs here as the browser runs it.
const script = readFileSync(`${cwd()}/public/rate.js`, 'utf8');
const STORE = 'https://solita.myeasyorders.com';
const WA = 'https://wa.me/@solita.917';
const flush = () => new Promise((r) => setTimeout(r, 0));

let calls;
async function open(help = {}) {
  calls = [];
  vi.stubGlobal('scrollTo', () => {});
  vi.stubGlobal('fetch', async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const data = url.endsWith('/open') ? { ok: true, number: '1012', courier: true, shoe: true, done: false, help: { sizeOpen: true, defectOpen: true, store: STORE, whatsapp: WA, ...help } } : { ok: true };
    return { ok: true, status: 200, json: async () => data };
  });
  new Function(script)();
  await flush();
}
const pick = (...ids) => ids.forEach((id) => document.getElementById(id).click());
const links = (where) => [...document.querySelectorAll(`${where} .help a`)].map((a) => a.getAttribute('href').split('?')[0]);
const texts = (where) => [...document.querySelectorAll(`${where} .help p`)].map((p) => p.textContent);
const messageOf = (where) => new URL(document.querySelector(`${where} .help a.wa`).href).searchParams.get('text');

beforeEach(() => {
  document.body.innerHTML = '<main id="rate"></main>';
});
afterEach(() => vi.unstubAllGlobals());

describe('the rating page offers a solution for a bad answer', () => {
  it('nothing for good answers', async () => {
    await open();
    pick('overall-5', 'courier-5', 'called-yes', 'onTime-yes', 'shoe-same', 'size-fit', 'packaging-good', 'ordering-ok', 'again-maybe');
    expect(document.querySelectorAll('.help')).toHaveLength(0);
  });

  it('a wrong size: exchange and size guide while the period is open, and it goes away with the answer', async () => {
    await open();
    pick('size-small');
    expect(links('#q-size')).toEqual([`${STORE}/pages/exchange`, `${STORE}/pages/size-guide`]);
    pick('size-fit');
    expect(links('#q-size')).toEqual([]);
  });

  it('never offers an exchange after the period', async () => {
    await open({ sizeOpen: false, defectOpen: false });
    pick('size-large', 'shoe-worse');
    expect(links('#q-size')).toEqual([`${STORE}/pages/size-guide`, WA]);
    expect(texts('#q-size')[0]).toContain('انتهت مدة استبدال المقاس');
    expect(links('#q-shoe')).toEqual([WA]);
    expect(texts('#q-shoe')[0]).not.toContain('طلب استبداله');
  });

  it('follows the reasons picked about the courier', async () => {
    await open();
    pick('courier-1');
    expect(links('#q-courier')).toEqual([WA]);
    pick('reason-money', 'reason-parcel');
    expect(texts('#q-courier')).toHaveLength(2);
    expect(messageOf('#q-courier')).toContain('1012');
    expect(messageOf('#q-courier')).toContain('المبلغ');
  });

  it('offers a complaint about the same thing once its page is open', async () => {
    const page = `${STORE}/pages/complaints`;
    await open({ complaint: page });
    pick('courier-1', 'onTime-late', 'size-small', 'ordering-hard');
    expect(links('#q-courier')).toEqual([`${page}#type=courier&order=1012`, WA]);
    expect(links('#q-onTime')).toEqual([`${page}#type=delivery&order=1012`, WA]);
    expect(links('#q-ordering')[0]).toBe(`${page}#type=site&order=1012`);
    expect(links('#q-size').some((l) => l.startsWith(page))).toBe(false); // an exchange solves it
    pick('overall-5', 'called-yes', 'shoe-same', 'packaging-good', 'again-yes', 'send');
    await flush();
    expect(links('#rate').filter((l) => l.startsWith(page))).toEqual([`${page}#type=courier&order=1012`]);
  });

  it('after sending: each button once, and one message with every complaint; in English too', async () => {
    await open();
    pick('overall-2', 'courier-5', 'called-no', 'onTime-late', 'shoe-same', 'size-small', 'packaging-good', 'ordering-easy', 'again-no', 'lang', 'send');
    await flush();
    expect(calls[1].body).toMatchObject({ overall: 2, size: 'small', lang: 'en' });
    expect(calls[1].body).not.toHaveProperty('help');
    expect(links('#rate')).toEqual([`${STORE}/pages/exchange`, `${STORE}/pages/size-guide`, WA]);
    expect(messageOf('#rate')).toBe('Hello Solita, about order 1012: I would like to share a note about my experience, My order arrived late, I would like to explain what I did not like.');
    expect(document.querySelector('#rate .help a').rel).toBe('noopener');
  });
});
