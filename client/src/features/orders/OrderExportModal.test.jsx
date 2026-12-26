import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OrderExportModal } from './OrderExportModal.jsx';

const downloadFile = vi.fn(() => Promise.resolve());
vi.mock('../../services/api.js', () => ({ downloadFile: (...a) => downloadFile(...a) }));
vi.mock('../../components/Toast.jsx', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));

describe('Orders export dialog', () => {
  beforeEach(() => downloadFile.mockClear());
  afterEach(cleanup);

  it('sends the filters of the page without its paging, and can leave the customers out', async () => {
    const onClose = vi.fn();
    render(<OrderExportModal query={{ deliveryStatus: 'delivered', page: '3', limit: 20 }} total={137} canSeeCustomers onClose={onClose} />);
    expect(screen.getByText('137')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByText('تنزيل الملف'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [path, { query, filename }] = downloadFile.mock.calls[0];
    expect(path).toBe('/admin/orders/export');
    expect(query).toEqual({ deliveryStatus: 'delivered', customers: 'false' });
    expect(filename).toMatch(/^solita-orders-\d{4}-\d{2}-\d{2}\.xlsx$/);
  });

  it('an account without customer numbers is not offered them, and an empty list cannot be exported', () => {
    render(<OrderExportModal query={{}} total={0} canSeeCustomers={false} onClose={() => {}} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('تنزيل الملف').closest('button').disabled).toBe(true);
  });
});
