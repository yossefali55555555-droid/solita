import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast.jsx';
import { ExchangeRequestPage } from '../../pages/admin/ExchangeRequestPage.jsx';
import { api } from '../../services/api.js';
import { exchangeContext, fillMessage, messageChoices, requestContext } from './exchangeMessages.js';

vi.mock('../auth/permissions.js', () => ({ usePermissions: () => ({ can: () => perms.edit, canPage: () => true, owner: false }) }));
const perms = { edit: true };

const request = (patch) => ({
  _id: 'r1', kind: 'exchange', reason: 'size', status: 'pending', createdAt: '2026-12-20T10:00:00Z', note: 'ضيق', email: 'c@example.com', emailDiffers: true, photos: ['ph1'],
  pairs: [{ ref: 'P1', old: { name: 'حذاء', size: '42' }, fresh: { name: 'حذاء', size: '43' }, difference: 0 }],
  phone: '01000000008', phoneDiffers: true, shown: { amount: 0, refundAmount: 0, fee: 0 }, order: { _id: 'o1', easyOrdersShortId: '77', customer: { name: 'منى علي', phone: '01000000009' } }, ...patch,
});
const plan = (patch) => ({ kind: 'exchange', reason: 'size', difference: 0, returnValue: 0, shippingRefund: 0, fee: 0, amount: 0, refundAmount: 0, ...patch });

const open = () =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/admin/exchanges/requests/r1']}>
        <Routes>
          <Route path="/admin/exchanges/requests/:id" element={<ExchangeRequestPage />} />
          <Route path="/admin/exchanges/:id" element={<p>صفحة الاستبدال</p>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );

const texts = { received: 'مرحبًا {name}، وصلنا طلب {kind} لطلبك رقم {num}.', details: 'سؤال عن {old}', photo: 'صورة أوضح', rejected: 'السبب: {reason}' };
let current;
let preview;
beforeEach(() => {
  perms.edit = true;
  current = request();
  preview = () => Promise.resolve({ plan: plan() });
  vi.spyOn(api, 'get').mockImplementation((path, query) => (path.endsWith('/wa-templates') ? Promise.resolve({ exchangeMessages: texts }) : path.endsWith('/preview') ? preview(query) : Promise.resolve({ request: current })));
  vi.spyOn(api, 'post').mockResolvedValue({ exchange: { _id: 'x9' } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a customer request', () => {
  it('approves with the reason and the amount on the screen', async () => {
    preview = ({ reason }) => Promise.resolve({ plan: plan(reason === 'changed_mind' ? { fee: 6500, amount: 6500 } : {}) });
    open();
    const approve = await screen.findByRole('button', { name: /وافق وسجّل/ });
    await waitFor(() => expect(approve).toBeEnabled());
    expect(screen.getByText(/غير الإيميل اللي على الطلب/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/السبب/), { target: { value: 'changed_mind' } });
    expect(approve).toBeDisabled(); // the old amount is gone at once
    await waitFor(() => expect(approve).toBeEnabled());
    expect(screen.getByText(/العميل كان شايف مبلغ مختلف/)).toBeInTheDocument();
    fireEvent.click(approve);
    expect(await screen.findByText('صفحة الاستبدال')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith('/admin/exchange-requests/r1/approve', { reason: 'changed_mind', note: undefined, shown: { amount: 6500, refundAmount: 0 } });
  });

  it('cannot be approved while the amount is unknown', async () => {
    preview = () => Promise.reject(new Error('المقاس خلص'));
    open();
    expect(await screen.findByText(/المقاس خلص/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /وافق وسجّل/ })).toBeDisabled();
  });

  it('needs a written reason to reject', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'ارفض' }));
    const confirm = screen.getByRole('button', { name: 'ارفض الطلب' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByRole('dialog').querySelector('textarea'), { target: { value: 'الحذاء مستخدم' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/admin/exchange-requests/r1/reject', { reason: 'الحذاء مستخدم' }));
  });

  it('shows no answer buttons to someone who only views', async () => {
    perms.edit = false;
    open();
    expect(await screen.findByText(/العميل طلب إيه/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /وافق وسجّل/ })).toBeNull();
  });

  it('prepares the message for the number the customer left, and lets it be changed', async () => {
    open();
    const link = await screen.findByRole('link', { name: /ابعت على واتساب/ });
    await waitFor(() => expect(decodeURIComponent(link.href)).toContain('مرحبًا منى، وصلنا طلب الاستبدال لطلبك رقم'));
    expect(link.href).toContain('wa.me/201000000008');
    fireEvent.change(screen.getByLabelText('الرسالة'), { target: { value: 'details' } });
    expect(decodeURIComponent(link.href)).toContain('سؤال عن حذاء');
    fireEvent.change(screen.getByLabelText(/^النص/), { target: { value: 'نص مختلف' } });
    expect(decodeURIComponent(link.href)).toContain('نص مختلف');
  });

  it('offers only the messages that fit, and never reads a name as a placeholder', () => {
    const keys = (ctx) => messageChoices(ctx).list.map(([k]) => k);
    const pending = requestContext(request());
    expect(messageChoices(pending).start).toBe('received');
    expect(keys(pending)).not.toContain('refunded');
    expect(keys(requestContext(request({ shown: { amount: 6500, refundAmount: 0, fee: 6500 } })))).toContain('fee');
    expect(messageChoices(requestContext(request({ status: 'rejected', rejectionReason: 'x' }))).start).toBe('rejected');
    const back = { kind: 'return', pairs: request().pairs, order: request().order, refundAmount: 90000, status: 'done', refund: { at: 'x', amount: 90000 }, inspection: { refundApproved: true } };
    expect(messageChoices(exchangeContext(back)).start).toBe('transfer');
    expect(fillMessage('{refund}', exchangeContext(back))).toMatch(/900/);
    expect(messageChoices(exchangeContext({ ...back, refund: null, inspection: { refundApproved: false, note: 'مستخدم' } })).start).toBe('refund_refused');
    expect(fillMessage('{name} {reason}', requestContext(request({ rejectionReason: 'سبب', order: { ...request().order, customer: { name: '{reason}' } } })))).toBe('{reason} سبب');
  });
});
