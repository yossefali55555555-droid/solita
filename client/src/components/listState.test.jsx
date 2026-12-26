import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { withParam } from '../utils/params.js';
import { listState } from './listState.jsx';

const rows = { items: [1] };
const state = (over) => listState({ data: null, error: null, loading: false, reload: vi.fn(), empty: <p>nothing here</p>, ...over });

describe('listState', () => {
  it('gives way to the rows, also while they are being refreshed', () => {
    expect(state({ data: rows })).toBeNull();
    expect(state({ data: rows, loading: true })).toBeNull();
  });
  it('shows loading, the error or the empty text otherwise', () => {
    const { rerender } = render(state({ loading: true }));
    expect(screen.getByRole('status')).toBeTruthy();
    rerender(state({ data: rows, error: new Error('broken') }));
    expect(screen.getByRole('alert').textContent).toContain('broken');
    rerender(state({ data: { items: [] } }));
    expect(screen.getByText('nothing here')).toBeTruthy();
  });
});

describe('withParam', () => {
  const from = new URLSearchParams('q=ali&page=3');
  it('goes back to the first page when a filter changes, and drops an empty filter', () => {
    expect(withParam(from, 'status', 'new').toString()).toBe('q=ali&status=new');
    expect(withParam(from, 'q', '').toString()).toBe('');
    expect(withParam(from, 'page', '4').toString()).toBe('q=ali&page=4');
    expect(from.toString()).toBe('q=ali&page=3');
  });
});
