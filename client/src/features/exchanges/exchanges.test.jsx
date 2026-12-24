import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast.jsx';
import { CourierExchangePage } from '../../pages/courier/CourierExchangePage.jsx';
import { CourierCashPage } from '../../pages/courier/CourierCashPage.jsx';
import { api } from '../../services/api.js';
import { LabelSheets } from '../labels/LabelSheets.jsx';
import { NewExchangeModal } from './NewExchangeModal.jsx';
import { courierMoney, exchangePairs, moneySentence, pairsQuery, reasonFits, windowPassed } from './exchangeUi.js';

vi.mock('../labels/QrScanner.jsx', () => ({ QrScanner: ({ onCode }) => <input aria-label="scan" onChange={(e) => onCode(e.target.value)} /> }));

const products = [
  { id: 'p-1', name: 'حذاء', price: 50000, available: true, image: '', sizes: [{ variantId: 'v-42', size: '42', available: true }, { variantId: 'v-43', size: '43', available: true }, { variantId: 'v-44', size: '44', available: false }] },
];
const options = { windows: { size: 14, defect: 45, wrong_item: 45, changed_mind: 14, other: 14 }, units: [{ ref: 'P1', productId: 'p-1', name: 'حذاء', size: '42', price: 50000, days: 20 }, { ref: 'P2', productId: 'p-1', name: 'حذاء', size: '41', price: 50000, days: 3 }] };
const plan = (patch) => ({ kind: 'exchange', difference: 0, returnValue: 0, shippingRefund: 0, fee: 0, amount: 0, refundAmount: 0, ...patch });

beforeEach(() => {
  vi.spyOn(api, 'get');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('exchange words and rules', () => {
  it('says who pays whom', () => {
    expect(courierMoney(20000)).toMatch(/حصّل 200/);
    expect(courierMoney(-15000)).toMatch(/ادفع للعميل 150/);
    expect(moneySentence({ kind: 'return', refundAmount: 100 })).toMatch(/بعد معاينة/);
    expect(moneySentence({ kind: 'exchange', refundAmount: 100 })).toMatch(/أونلاين/);
  });
  it('says what really happened once the visit is over', () => {
    const x = { kind: 'exchange', amount: -60000 };
    expect(moneySentence({ ...x, status: 'cancelled' })).toMatch(/ماحصلش/);
    expect(moneySentence({ ...x, status: 'refused', outcome: 'refused' })).toMatch(/ماحصلش/);
    expect(moneySentence({ ...x, status: 'done', outcome: 'done', settledAmount: -50000 })).toMatch(/دفع 500/);
    expect(moneySentence({ kind: 'return', refundAmount: 100, refund: { amount: 100, resolvedAt: 'x' } })).toMatch(/اترد/);
    expect(moneySentence({ kind: 'return', refundAmount: 100, inspection: { refundApproved: false } })).toMatch(/رفضت/);
  });
  it('asks the server only once the choice is complete', () => {
    const form = { kind: 'exchange', reason: 'size', picks: { P1: { productId: 'p-1', variantId: '' } } };
    expect(exchangePairs(form, products)).toBeNull();
    const pairs = exchangePairs({ ...form, picks: { P1: { productId: 'p-1', variantId: 'v-43' } } }, products);
    expect(pairsQuery(pairs)).toBe('P1~p-1~v-43');
    expect(exchangePairs({ ...form, kind: 'return' }, [])).toEqual([{ ref: 'P1' }]);
    expect(windowPassed(options.units[0], 'size', options.windows)).toBe(true);
    expect(windowPassed(options.units[0], 'defect', options.windows)).toBe(false);
    const foam = { days: 3, care: true, windows: { defect: 14, wrong_item: 14 } };
    expect([reasonFits(foam, 'size'), windowPassed(foam, 'size', options.windows), windowPassed(foam, 'defect', options.windows)]).toEqual([false, true, false]);
    expect(exchangePairs({ kind: 'exchange', reason: 'defect', picks: { P2: { productId: 'foam', care: true } } }, [])).toEqual([{ ref: 'P2', productId: 'foam' }]);
  });
});

describe('new exchange form', () => {
  const open = () => render(<NewExchangeModal order={{ _id: 'o1' }} options={options} onClose={() => {}} onCreated={() => {}} />);
  const answer = { next: null };
  beforeEach(() => {
    api.get.mockImplementation((path) => (path.endsWith('/products') ? Promise.resolve({ products }) : answer.next()));
  });

  it('never keeps an old amount: a failed calculation blocks the button', async () => {
    answer.next = () => Promise.resolve({ plan: plan({ amount: 20000, difference: 20000 }) });
    open();
    fireEvent.click(screen.getByLabelText(/المقاس مش مناسب/));
    await waitFor(() => expect(screen.getByLabelText(/مقاس 41/)).toBeEnabled());
    expect(screen.getByLabelText(/مقاس 42/)).toBeDisabled(); // 20 days > 14
    fireEvent.click(screen.getByLabelText(/مقاس 41/));
    expect(screen.getByRole('button', { name: '44' })).toBeDisabled(); // sold out
    const save = screen.getByRole('button', { name: /سجّل استبدال/ });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '43' }));
    expect(await screen.findByText(/المندوب يحصّل 200/)).toBeInTheDocument();
    expect(save).toBeEnabled();

    answer.next = () => Promise.reject(new Error('الشبكة وقعت'));
    fireEvent.click(screen.getByRole('button', { name: '42' }));
    expect(screen.queryByText(/المندوب يحصّل 200/)).toBeNull();
    expect(save).toBeDisabled();
    expect(await screen.findByText(/الشبكة وقعت/)).toBeInTheDocument();
    expect(save).toBeDisabled();
  });
});

describe('exchange labels', () => {
  const label = (amount) => ({
    exchangeId: 'x', orderId: 'o', kind: 'exchange', number: '77', total: 2, customer: 'عميل', phone: '01', address: 'ش', printedAt: null,
    parcels: [
      { type: 'E', n: 1, name: 'E1', code: 'SOL:77-E1', content: 'جديد', oldContent: 'قديم', amount },
      { type: 'R', n: 1, name: 'R1', code: 'SOL:77-R1', content: 'قديم', oldContent: '', amount: null },
    ],
  });
  it('writes the money once, and says «pay» when the courier pays', () => {
    render(<LabelSheets labels={[label(-15000)]} />);
    expect(screen.getByText('ادفع للعميل')).toBeInTheDocument();
    expect(screen.getAllByText(/150/)).toHaveLength(1);
    expect(screen.queryByText(/المبلغ المطلوب تحصيله/)).toBeNull();
    expect(screen.getByText(/لا يُحصَّل شيء على هذا الملصق/)).toBeInTheDocument();
    expect(screen.getByText(/كيس رجوع/)).toBeInTheDocument();
  });
});

describe('courier', () => {
  const base = {
    _id: 'x1', kind: 'exchange', status: 'out', amount: -15000, printed: true, note: '', attempts: [], reports: [],
    order: { _id: 'o', easyOrdersShortId: 77, customer: { name: 'عميل', phone: '01' } },
    pairs: [{ n: 1, old: { name: 'قديم', size: '42' }, fresh: { name: 'جديد', size: '43' } }],
    parcels: [{ name: 'E1', type: 'E', pickedUp: true }, { name: 'R1', type: 'R', pickedUp: false }],
  };
  const page = (exchange) => {
    api.get.mockResolvedValue({ exchange });
    return render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/courier/exchanges/x1']}>
          <Routes><Route path="/courier/exchanges/:id" element={<CourierExchangePage />} /></Routes>
        </MemoryRouter>
      </ToastProvider>,
    );
  };

  it('needs the return bag scanned, and a reason when he paid less', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ visitFee: 6500 });
    page(base);
    fireEvent.click(await screen.findByRole('button', { name: /تم الاستبدال/ }));
    const send = screen.getByRole('button', { name: /ابعت للمراجعة/ });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByLabelText('scan'), { target: { value: 'SOL:77-E1' } });
    expect(screen.getByText(/ده ملصق E1/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('scan'), { target: { value: 'SOL:78-R1' } });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByLabelText('scan'), { target: { value: 'sol:77-r1' } });
    expect(send).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/اللي دفعته/), { target: { value: '100' } });
    fireEvent.click(send);
    expect(await screen.findByText(/المبلغ مختلف/)).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/السبب/), { target: { value: 'العميل وافق على 100' } });
    fireEvent.click(send);
    await waitFor(() => expect(post).toHaveBeenCalledWith('/courier/exchanges/x1/report', expect.objectContaining({ outcome: 'done', codes: ['SOL:77-R1'], amount: '100' })));
  });

  it('asks for no scan when correcting a rejected report', async () => {
    page({ ...base, reports: [{ outcome: 'done', status: 'rejected', rejectionReason: 'المبلغ غلط' }] });
    expect(await screen.findByText(/المبلغ غلط/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /تم الاستبدال/ }));
    expect(screen.queryByLabelText('scan')).toBeNull();
    expect(screen.getByRole('button', { name: /ابعت للمراجعة/ })).toBeEnabled();
  });

  it('has nothing to hand over when he paid customers more than he holds', async () => {
    api.get.mockResolvedValue({
      summary: { unremittedExpected: -15000, unremittedCount: 1, inTransitCount: 0, awaitingVerification: 0 },
      eligibleOrders: [], eligibleExchanges: [{ _id: 'x', order: {}, settledAmount: -15000 }], remittances: [], position: null,
    });
    render(<ToastProvider><CourierCashPage /></ToastProvider>);
    expect(await screen.findByText(/مفيش حاجة تسلّمها/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /تسليم النقدية/ })).toBeNull();
  });
});
