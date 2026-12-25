import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { api } from '../../services/api.js';
import { ColleaguePrompt } from './ColleaguePrompt.jsx';

const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
const asks = (details) => reply(409, { error: { code: 'COLLEAGUE_ORDER', message: 'x', details } });
const one = { orders: [{ number: '1048', owner: 'سارة' }], selected: 1, tellsManager: true };

describe('the question before editing an order a colleague follows', () => {
  let calls;
  const answer = (details) => {
    globalThis.fetch = vi.fn(async (_url, init) => {
      if (init.method !== 'PATCH') return reply(200, { csrfToken: 't' });
      calls.push(init);
      return init.headers['X-Colleague-Confirmed'] ? reply(200, { ok: true }) : asks(details);
    });
  };
  beforeEach(() => {
    calls = [];
    document.cookie = 'solita_csrf=t';
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('«كمّل» sends the same request again, confirmed', async () => {
    answer(one);
    render(<ColleaguePrompt />);
    const done = api.patch('/x', { a: 1 });
    expect(await screen.findByText('الطلب ده مع سارة، تكمل؟')).toBeTruthy();
    expect(screen.getByText('ملحوظة: لو عملت تعديل، هيوصل للمدير إنك عدلت في الطلب ده.')).toBeTruthy();
    fireEvent.click(screen.getByText('كمّل'));
    expect(await done).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toBe(calls[0].body);
  });

  it('«إلغاء» sends nothing more and says that nothing changed', async () => {
    answer(one);
    render(<ColleaguePrompt />);
    const done = api.patch('/x', {}).catch((e) => e);
    fireEvent.click(await screen.findByText('إلغاء'));
    expect((await done).message).toBe('لم يتم أي تعديل.');
    expect(calls).toHaveLength(1);
  });

  it('the administrator does not see the line about the manager', async () => {
    answer({ ...one, tellsManager: false });
    render(<ColleaguePrompt />);
    api.patch('/x', {}).catch(() => {});
    expect(await screen.findByText('سارة هيوصله تنبيه بالتعديل.')).toBeTruthy();
    expect(screen.queryByText(/للمدير/)).toBeNull();
  });
});
