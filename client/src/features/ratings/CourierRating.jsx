import { useState } from 'react';
import { Button, Field, Modal } from '../../components/ui.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAction } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { ReasonPicker, StarPicker } from './StarPicker.jsx';
import { BAD_STARS, reasonsFor, SCORE_REASONS, scoreProblem } from './ratingUi.js';

/** Shown on every page of the courier until he rates the last customer. */
export function RatingReminder({ pending, onOpen }) {
  if (!pending) return null;
  return (
    <div className="rating-reminder" role="status">
      <span>يتبقى تقييم العميل في الطلب رقم <strong dir="ltr">{pending.number}</strong>، قبل بدء الطلب التالي.</span>
      <Button size="sm" onClick={onOpen}>تقييم الآن</Button>
    </div>
  );
}

export function RateCustomerModal({ pending, onClose, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState({ stars: 0, reasons: [], note: '' });
  const [error, setError] = useState('');
  const { stars, reasons, note } = form;
  const bad = stars > 0 && stars <= BAD_STARS;
  const pick = (n) => {
    setError('');
    // Going from bad to good (or back) changes the ready answers.
    setForm({ ...form, stars: n, reasons: (n <= BAD_STARS) === (stars <= BAD_STARS) ? reasons : [] });
  };
  const [send, sending] = useAction(async () => {
    const problem = scoreProblem(form);
    setError(problem);
    if (problem) return;
    try {
      await api.post(`/courier/ratings/${pending.id}`, { stars, reasons, note: note.trim() });
      toast.success('تم تسجيل التقييم، شكرًا لك');
      onSaved();
    } catch (err) {
      if (err.code === 'ALREADY_RATED') return onSaved();
      setError(err.details?.[0]?.message || err.message);
    }
  });

  return (
    <Modal
      open
      title={`تقييم العميل في الطلب رقم ${pending.number}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={sending}>لاحقًا</Button>
          <Button variant="success" loading={sending} disabled={!stars} onClick={send}>{stars ? `تأكيد التقييم: ${stars} من 5` : 'اختر عدد النجوم أولًا'}</Button>
        </>
      }
    >
      <p className="muted">تم تسجيل الزيارة ✓ يمكنك إتمام التقييم بعد المغادرة، وقبل الطلب التالي.</p>
      <p className="rating-question">كيف كان تعامل العميل {pending.customer} معك؟</p>
      <StarPicker value={stars} onChange={pick} />
      {stars > 0 && (
        <>
          <p className="rating-question">{bad ? 'ما السبب؟' : 'ما الذي أعجبك في التعامل؟'} <span className="muted small">{bad ? '(مطلوب، ويمكن اختيار أكثر من سبب)' : '(اختياري، ويمكن اختيار أكثر من إجابة)'}</span></p>
          <ReasonPicker options={reasonsFor(SCORE_REASONS, stars)} value={reasons} onChange={(v) => { setError(''); setForm({ ...form, reasons: v }); }} label={bad ? 'السبب' : 'ما الذي أعجبك'} />
          <Field label={reasons.includes('other') ? 'ملاحظة (يُرجى كتابة السبب)' : 'ملاحظة (اختياري)'}>
            {(id) => <textarea id={id} className="input" rows={2} maxLength={300} value={note} onChange={(e) => setForm({ ...form, note: e.target.value })} />}
          </Field>
        </>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </Modal>
  );
}
