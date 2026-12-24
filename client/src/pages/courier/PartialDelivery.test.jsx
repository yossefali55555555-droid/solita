import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api } from '../../services/api.js';
import { PartialDeliveryFields } from './PartialDeliveryFields.jsx';
import { AMOUNT_PENDING, emptyPartial } from './partialDelivery.js';

vi.mock('../../services/api.js', () => ({ api: { get: vi.fn(), upload: vi.fn() } }));

// 2 parcels, 1,360 EGP to collect; the second one is worth 650.
const order = { _id: 'o1', parcels: [{ n: 1, content: 'حذاء أسود' }, { n: 2, content: 'حذاء بني' }] };
const answer = { value: 65000, expectedBefore: 136000, expectedAfter: 71000, prepaid: false };

function Form() {
  const [value, setValue] = useState(emptyPartial);
  const [amount, setAmount] = useState(null);
  return (
    <>
      <PartialDeliveryFields order={order} value={value} onChange={setValue} onAmount={setAmount} photosEnabled />
      <output aria-label="amount">{String(amount)}</output>
    </>
  );
}
const amount = () => screen.getByLabelText('amount').textContent;

describe('partial delivery: the amount to collect', () => {
  beforeEach(() => api.get.mockReset());
  afterEach(cleanup);

  it('becomes the new amount when a parcel is ticked, and the whole order again when it is unticked', async () => {
    api.get.mockResolvedValue(answer);
    render(<Form />);
    fireEvent.click(screen.getByLabelText('العميل رجّع جزء من الطلب'));
    fireEvent.click(screen.getByLabelText(/حذاء بني/));
    expect(amount()).toBe(AMOUNT_PENDING); // never the old amount while it is being worked out
    await waitFor(() => expect(amount()).toBe('71000'));
    expect(api.get).toHaveBeenCalledWith('/courier/orders/o1/partial-preview', { parcels: '2' });
    fireEvent.click(screen.getByLabelText(/حذاء بني/));
    expect(amount()).toBe('null');
  });

  it('a failed request leaves no old amount behind, and «حاول تاني» asks again', async () => {
    api.get.mockRejectedValueOnce(new Error('تعذر الاتصال')).mockResolvedValue(answer);
    render(<Form />);
    fireEvent.click(screen.getByLabelText('العميل رجّع جزء من الطلب'));
    fireEvent.click(screen.getByLabelText(/حذاء بني/));
    expect(await screen.findByRole('alert')).toHaveTextContent('تعذر الاتصال');
    expect(amount()).toBe(AMOUNT_PENDING);
    fireEvent.click(screen.getByText('حاول تاني'));
    await waitFor(() => expect(amount()).toBe('71000'));
  });
});
