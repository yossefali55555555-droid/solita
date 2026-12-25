import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as server from '../../../../server/src/constants/orderEdit.js';
import { ToastProvider } from '../../components/Toast.jsx';
import { NewOrderPage } from '../../pages/admin/NewOrderPage.jsx';
import { api } from '../../services/api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { CourierEditCard } from './CourierEditCard.jsx';
import { EditOrderModal } from './EditOrderModal.jsx';
import { OrderEditAlerts } from './OrderEditBits.jsx';
import { CHANNELS, EDIT_FIELDS, canEditOrder, draftOf, editBody, isMobile, sumsOf } from './orderEdit.js';

vi.mock('../auth/AuthContext.jsx', () => ({ useAuth: vi.fn() }));

const product = { id: 'p-1', name: 'حذاء', price: 50000, left: null, sizes: [{ variantId: 'v-41', size: '41', price: 50000, left: 0 }, { variantId: 'v-42', size: '42', price: 50000, left: 2 }, { variantId: 'v-43', size: '43', price: 50000, left: 0 }] };
const fees = [{ government: 'القاهرة', fee: 5000 }, { government: 'الإسكندرية', fee: 6500 }, { government: 'أسوان', fee: null }];
const order = {
  _id: 'o1', easyOrdersShortId: 83, deliveryStatus: 'new', sourceStatus: 'confirmed', paymentStatus: 'unpaid', cod: { isCod: true }, editRev: 2, subtotal: 40000, shippingFee: 5000, discount: 4000, couponCode: 'ab', couponDiscount: 4000, totalAmount: 41000,
  customer: { name: 'عميل', phone: '01000000000', government: 'القاهرة', address: 'شارع 1' }, items: [{ productId: 'p-1', variantId: 'v-41', name: 'حذاء', price: 40000, quantity: 1 }],
};
const as = (user) => useAuth.mockReturnValue({ user });
const staff = (fields = [], dangerous = []) => ({ role: 'moderator', permissions: { sections: { orders: 'edit' }, dangerous, fields: fields.map((key) => ({ key })) } });

beforeEach(() => {
  as({ role: 'admin' });
  vi.spyOn(api, 'get').mockImplementation((path) => Promise.resolve(path.endsWith('shipping-fees') ? { items: fees } : path.endsWith('order-products') ? { items: [{ ...product, available: true }] } : { product }));
  vi.spyOn(api, 'post');
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('rules', () => {
  it('uses the server’s words and knows when an edit is allowed', () => {
    expect(CHANNELS).toEqual({ ...server.CHANNELS });
    expect(EDIT_FIELDS).toEqual({ ...server.EDIT_FIELDS });
    expect(canEditOrder(order)).toBe(true);
    for (const patch of [{ deliveryStatus: 'delivered' }, { deliveryStatus: 'pending_delivery_review' }, { sourceStatus: 'canceled' }, { replacing: 'x' }]) expect(canEditOrder({ ...order, ...patch })).toBe(false);
    expect(['01000000000', '+20 100 000 0000', '٠١٠٠٠٠٠٠٠٠٠', '0100', '02000000000'].map(isMobile)).toEqual([true, true, true, false, false]);
  });
  it('sends only what changed, and never empties a number the viewer cannot see', () => {
    const draft = draftOf(order);
    expect(editBody(order, draft)).toEqual({ rev: 2 });
    draft.customer.address = 'شارع 2';
    draft.customer.phone = '';
    expect(editBody(order, draft, { hidden: true })).toEqual({ rev: 2, customer: { address: 'شارع 2' } });
    expect(editBody(order, draft).customer).toEqual({ address: 'شارع 2', phone: '' });
  });
  it('works the figures out as the server does: agreed price, share of the coupon, new fee', () => {
    const ctx = { products: { 'p-1': product }, fees, order };
    const at = (items, government) => sumsOf({ items, government, discount: '' }, ctx).total;
    expect(at(draftOf(order).items, 'القاهرة')).toBe(41000);
    expect(at(draftOf(order).items, 'الإسكندرية')).toBe(42500);
    expect(at([{ productId: 'p-1', variantId: 'v-42', quantity: 2 }], 'القاهرة')).toBe(77000);
  });
});

describe('the edit form', () => {
  const open = (props = {}) => render(<EditOrderModal order={order} startTab="products" onClose={() => {}} onSaved={vi.fn()} {...props} />);
  it('counts the units the order holds, reviews first, then replaces with one key kept on a lost answer', async () => {
    const onSaved = vi.fn();
    open({ onSaved });
    const own = await screen.findByRole('button', { name: /^41/ });
    expect(own).toBeEnabled();
    expect(own).toHaveTextContent('متاح 1');
    expect(screen.getByRole('button', { name: /^43/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /^42/ }));
    api.post.mockResolvedValueOnce({ changes: [{ field: 'items', from: '41', to: '42' }], steps: ['خطوة'], replace: true });
    fireEvent.click(screen.getByText('مراجعة التعديل'));
    const save = await screen.findByText('إلغاء القديم وعمل الجديد');
    expect(api.post.mock.calls[0]).toEqual(['/admin/orders/o1/edit/preview', { rev: 2, items: [{ productId: 'p-1', variantId: 'v-42', quantity: 1 }] }]);
    api.post.mockRejectedValueOnce(new Error('انقطع')).mockResolvedValueOnce({ state: 'failed', error: 'رفض' }).mockResolvedValueOnce({ state: 'done' });
    fireEvent.click(save);
    await screen.findByText('انقطع');
    fireEvent.click(save);
    await screen.findByText(/رفض/);
    fireEvent.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const keys = api.post.mock.calls.slice(1).map(([path, body]) => { expect(path).toBe('/admin/orders/o1/replace'); return body.key; });
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });
  it('without the grants: no products, no discount, hidden numbers', async () => {
    as(staff());
    open({ startTab: 'customer' });
    expect(await screen.findByLabelText(/^التليفون/)).toHaveAttribute('placeholder', expect.stringContaining('مخفي'));
    fireEvent.click(screen.getByText('المنتجات', { selector: 'button *, button' }));
    expect(screen.getByText(/محتاج صلاحية/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('السعر والدفع'));
    expect(screen.getByLabelText(/خصم يدوي/)).toBeDisabled();
  });
});

describe('a manual order', () => {
  it('asks for what is missing, and for the warning to be read', async () => {
    api.post.mockImplementation((path) => Promise.resolve(path.endsWith('customer-check') ? { blacklisted: true, open: [] } : { state: 'done', number: '90', orderId: 'o9' }));
    render(<ToastProvider><MemoryRouter initialEntries={['/n']}><Routes><Route path="/n" element={<NewOrderPage />} /><Route path="/admin/orders/:id" element={<p>الصفحة الجديدة</p>} /></Routes></MemoryRouter></ToastProvider>);
    const save = await screen.findByText('حفظ الطلب');
    fireEvent.click(save);
    expect(await screen.findByText('اختار المصدر')).toBeInTheDocument();
    fireEvent.click(screen.getByText('واتساب'));
    const fill = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fill(/^الاسم/, 'عميل');
    fill(/^التليفون/, '01000000009');
    fill(/^المحافظة/, 'القاهرة');
    fill(/^العنوان/, 'شارع 1 عمارة 2');
    await waitFor(() => expect(screen.getByLabelText(/^إضافة منتج/)).toBeEnabled());
    fill(/^إضافة منتج/, 'p-1');
    await screen.findByRole('button', { name: /^42/ });
    await screen.findByText(/القايمة السودا/);
    fireEvent.click(save);
    expect(await screen.findByText(/راجع تحذير العميل/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/راجعت التحذير/));
    fireEvent.click(save);
    expect(await screen.findByText('الصفحة الجديدة')).toBeInTheDocument();
    expect(api.post.mock.calls.at(-1)[1]).toMatchObject({ channel: 'whatsapp', payment: 'cod', confirmWarnings: true, items: [{ productId: 'p-1', variantId: 'v-42', quantity: 1 }] });
  });
});

describe('alerts', () => {
  it('the courier confirms once; the page says who still has not', async () => {
    const edited = { ...order, courierEdit: { at: '2026-12-25T10:00:00Z', changes: [{ field: 'address', from: 'شارع 1', to: 'شارع 2' }] } };
    api.post.mockResolvedValue({ ok: true });
    const onSeen = vi.fn();
    const { rerender } = render(<ToastProvider><CourierEditCard order={edited} onSeen={onSeen} /></ToastProvider>);
    fireEvent.click(screen.getByText('شفت التعديل'));
    await waitFor(() => expect(onSeen).toHaveBeenCalled());
    rerender(<ToastProvider><MemoryRouter><OrderEditAlerts order={edited} /></MemoryRouter></ToastProvider>);
    expect(screen.getByText(/لسه ما أكّدش/)).toBeInTheDocument();
    rerender(<ToastProvider><MemoryRouter><OrderEditAlerts order={{ ...order, deliveryStatus: 'cancelled', replacedBy: { _id: 'n', easyOrdersShortId: 84 } }} /></MemoryRouter></ToastProvider>);
    expect(screen.getByText('#84')).toHaveAttribute('href', '/admin/orders/n');
  });
});
