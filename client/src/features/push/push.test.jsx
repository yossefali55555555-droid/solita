import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast.jsx';
import { api } from '../../services/api.js';
import { needsAttention } from './push.js';
import { StopCards } from './StopCard.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the red strip', () => {
  it('shows only when the server is ready and nothing would ring', () => {
    const base = { key: 'k', state: 'off', devices: 0, lost: false };
    expect(needsAttention(base)).toBe(true);
    expect(needsAttention({ ...base, devices: 1 })).toBe(false); // another device of his rings
    expect(needsAttention({ ...base, devices: 1, lost: true })).toBe(true); // this one used to
    expect(needsAttention({ ...base, key: null })).toBe(false);
    expect(needsAttention({ ...base, state: 'on', devices: 1 })).toBe(false);
    expect(needsAttention({ ...base, state: 'unsupported' })).toBe(false);
    expect(needsAttention(null)).toBe(false);
  });
});

describe('the courier’s stop card', () => {
  const stops = [{ _id: 'n1', message: 'توقف: الطلب 1044 أُلغي' }];
  const show = (address, onSeen) =>
    render(
      <MemoryRouter initialEntries={[address]}>
        <ToastProvider><StopCards stops={stops} onSeen={onSeen} /></ToastProvider>
      </MemoryRouter>,
    );

  it('waits for «تمام، شفت»', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ ok: true });
    const onSeen = vi.fn();
    show('/courier', onSeen);
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'تمام، شفت' }));
    await waitFor(() => expect(onSeen).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith('/auth/notifications/n1/seen');
  });

  it('takes the answer given on the notification itself, once', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ ok: true });
    const onSeen = vi.fn();
    show('/courier?seen=n1', onSeen);
    await waitFor(() => expect(onSeen).toHaveBeenCalled());
    expect(post).toHaveBeenCalledTimes(1);
  });
});
