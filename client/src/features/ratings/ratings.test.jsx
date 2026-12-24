import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast.jsx';
import { api } from '../../services/api.js';
import { ratingMessage } from '../whatsapp/orderMessages.js';
import { RateCustomerModal } from './CourierRating.jsx';
import { RatingAnswers, ScoreLine } from './RatingBits.jsx';
import { linkState, scoreProblem } from './ratingUi.js';

const wrap = (ui) => render(<MemoryRouter><ToastProvider>{ui}</ToastProvider></MemoryRouter>);
beforeEach(() => vi.spyOn(api, 'post').mockResolvedValue({ ok: true }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the courier rates the customer', () => {
  const pending = { id: 's1', number: '125', customer: 'أحمد' };
  const button = (name) => screen.getByRole('button', { name });
  const open = (onSaved = () => {}) => wrap(<RateCustomerModal pending={pending} onClose={() => {}} onSaved={onSaved} />);

  it('a good rating: several ready answers at once, all optional', async () => {
    const saved = vi.fn();
    open(saved);
    expect(button('اختر عدد النجوم أولًا')).toBeDisabled();
    fireEvent.click(button('4 من 5'));
    fireEvent.click(button('محترم ومتعاون'));
    fireEvent.click(button('عنوان واضح'));
    fireEvent.click(button('تأكيد التقييم: 4 من 5'));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(api.post).toHaveBeenCalledWith('/courier/ratings/s1', { stars: 4, reasons: ['respectful', 'clear_address'], note: '' });
  });

  it('a bad rating needs a reason, and changing the side clears the old answers', async () => {
    open();
    fireEvent.click(button('5 من 5'));
    fireEvent.click(button('محترم ومتعاون'));
    fireEvent.click(button('1 من 5'));
    fireEvent.click(button('تأكيد التقييم: 1 من 5'));
    expect(await screen.findByRole('alert')).toHaveTextContent('يُرجى اختيار سبب واحد على الأقل');
    expect(api.post).not.toHaveBeenCalled();
    expect(scoreProblem({ stars: 2, reasons: ['other'], note: ' ' })).toMatch(/الملاحظة/);
    expect(scoreProblem({ stars: 2, reasons: ['other', 'attitude'], note: 'رفع صوته' })).toBe('');
  });
});

describe('ratings on our screens', () => {
  it('says whether the link was sent and answered', () => {
    expect(linkState({}).text).toBe('لم يُرسل');
    expect(linkState({ emailedAt: 'x' }).text).toMatch(/لم يُقيّم بعد/);
    expect(linkState({ rating: { answeredAt: 'x' }, sentAt: 'x' }).text).toMatch(/تم التقييم/);
  });

  it('shows the courier’s part only when the server sent it', () => {
    const rating = { _id: 'r', overall: 4, shoe: 'same', size: 'small', packaging: 'good', ordering: 'easy', again: 'yes', notes: { size: 'ضيق من الأمام' }, note: '' };
    wrap(<RatingAnswers rating={rating} canCorrect />);
    expect(screen.getByText('أصغر من المتوقع')).toBeInTheDocument();
    expect(screen.getByText('«ضيق من الأمام»')).toBeInTheDocument();
    expect(screen.queryByText(/المندوب/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('the administrator cancels a score with a reason', async () => {
    const changed = vi.fn();
    wrap(<ul><ScoreLine score={{ _id: 's1', stars: 1, reasons: ['attitude'], note: '', scoredAt: '2026-12-20T10:00:00Z', changes: [] }} canCorrect onChanged={changed} /></ul>);
    fireEvent.click(screen.getByRole('button', { name: 'تعديل أو إلغاء' }));
    fireEvent.click(screen.getByLabelText('إلغاء التقييم'));
    const save = () => fireEvent.click(screen.getByRole('button', { name: 'إلغاء التقييم' }));
    save();
    expect(await screen.findByRole('alert')).toHaveTextContent('اكتب سبب التعديل');
    fireEvent.change(screen.getByLabelText(/سبب التعديل/), { target: { value: 'سمعت الطرفين' } });
    save();
    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(api.post).toHaveBeenCalledWith('/admin/customer-scores/s1/correct', { action: 'void', reason: 'سمعت الطرفين' });
  });

  it('writes the message with the customer’s own link', () => {
    const order = { easyOrdersShortId: 125, customer: { name: 'أحمد علي' } };
    expect(ratingMessage(order, 'https://x.test/rate/abc', 'مرحبًا {name}، طلب {num}\n{link}')).toMatch(/^مرحبًا أحمد، طلب #?125\nhttps:\/\/x\.test\/rate\/abc$/);
  });
});
