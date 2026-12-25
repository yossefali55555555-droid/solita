// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { api, onUnauthorized } from './api.js';
import { cacheVersion, clearCached, getCached, putCached } from './dataCache.js';
import { useAsync } from '../hooks/useAsync.js';
import { LoadingState } from '../components/States.jsx';

const answer = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

beforeEach(() => {
  clearCached();
  document.cookie = 'solita_csrf=test';
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('dataCache', () => {
  it('does not store an answer that was asked for before the cache was emptied', () => {
    const since = cacheVersion();
    clearCached();
    putCached('orders', ['old'], since);
    expect(getCached('orders')).toBeUndefined();
    putCached('orders', ['new'], cacheVersion());
    expect(getCached('orders')).toEqual(['new']);
  });

  it('drops the oldest entries past the limit', () => {
    for (let i = 0; i < 60; i += 1) putCached(`k${i}`, i, cacheVersion());
    expect(getCached('k0')).toBeUndefined();
    expect(getCached('k59')).toBe(59);
  });
});

describe('api reads', () => {
  it('sends identical reads once while the first is on its way, and again afterwards', async () => {
    const fetchMock = vi.fn(async () => answer({ n: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    await Promise.all([api.get('/x', { a: 1 }), api.get('/x', { a: 1 }), api.get('/x', { a: 2 })]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await api.get('/x', { a: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not reuse a read that started before a change, and empties the cache', async () => {
    const slow = deferred();
    const fetchMock = vi.fn(async (url, { method }) => {
      if (method === 'POST') return answer({ ok: true });
      return fetchMock.mock.calls.length === 1 ? slow.promise : answer({ n: 'fresh' });
    });
    vi.stubGlobal('fetch', fetchMock);
    putCached('list', ['old'], cacheVersion());
    const before = api.get('/x');
    await api.post('/x/change', {});
    expect(getCached('list')).toBeUndefined();
    await expect(api.get('/x')).resolves.toEqual({ n: 'fresh' });
    slow.resolve(answer({ n: 'old' }));
    await expect(before).resolves.toEqual({ n: 'old' });
  });

  it('empties the cache when a change fails and when the session has ended', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer({ error: { code: 'E', message: 'm' } }, 409)));
    putCached('list', 1, cacheVersion());
    await expect(api.patch('/x', {})).rejects.toMatchObject({ status: 409 });
    expect(getCached('list')).toBeUndefined();

    const seen = vi.fn();
    const off = onUnauthorized(seen);
    vi.stubGlobal('fetch', vi.fn(async () => answer(null, 401)));
    putCached('list', 1, cacheVersion());
    await expect(api.get('/x')).rejects.toMatchObject({ status: 401 });
    off();
    expect(seen).toHaveBeenCalledOnce();
    expect(getCached('list')).toBeUndefined();
  });
});

describe('useAsync with a cacheKey', () => {
  it('shows the last answer at once when opened again, then the new one', async () => {
    const first = renderHook(() => useAsync(async () => 'one', [], { cacheKey: 'k' }));
    expect(first.result.current.data).toBeNull();
    await waitFor(() => expect(first.result.current.data).toBe('one'));
    first.unmount();

    const next = deferred();
    const again = renderHook(() => useAsync(() => next.promise, [], { cacheKey: 'k' }));
    expect(again.result.current).toMatchObject({ data: 'one', loading: true });
    await act(async () => next.resolve('two'));
    expect(again.result.current).toMatchObject({ data: 'two', loading: false });
  });

  it('keeps nothing without a cacheKey', async () => {
    const first = renderHook(() => useAsync(async () => 'one'));
    await waitFor(() => expect(first.result.current.data).toBe('one'));
    first.unmount();
    const again = renderHook(() => useAsync(() => new Promise(() => {})));
    expect(again.result.current.data).toBeNull();
  });
});

describe('LoadingState', () => {
  it('announces the label and hides the placeholder rows from screen readers', () => {
    const { container } = render(<LoadingState label="جاري تحميل الطلبات" />);
    expect(screen.getByRole('status').textContent).toBe('جاري تحميل الطلبات');
    const rows = [...container.querySelectorAll('.skeletons__row')];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.getAttribute('aria-hidden') === 'true')).toBe(true);
  });
});
