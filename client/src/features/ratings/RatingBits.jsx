import { useState } from 'react';
import { Badge, Button, Field, Modal } from '../../components/ui.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAction } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime } from '../../utils/format.js';
import { ReasonPicker, StarPicker } from './StarPicker.jsx';
import { BAD_STARS, COURIER_REASONS, QUESTIONS, reasonsFor, reasonText, SCORE_REASONS, starsTone } from './ratingUi.js';

export function Stars({ value, voided = false }) {
  if (!value) return <span className="muted">—</span>;
  return <Badge tone={voided ? 'muted' : starsTone(value)}>★ {value} من 5</Badge>;
}

const Note = ({ children }) => (children ? <p className="rating-note">«{children}»</p> : null);

/** What the administrator changed, and why. */
function Changes({ item }) {
  if (!item.changes?.length) return null;
  const words = { edit: 'عُدّل', void: 'أُلغي', restore: 'أُعيد إلى أصله' };
  return (
    <ul className="plain-list muted small">
      {item.original && <li>التقييم الأصلي: {item.original.stars} من 5</li>}
      {item.changes.map((c) => <li key={c.at}>{words[c.action]} · {c.by} · {formatDateTime(c.at)} · السبب: {c.reason}</li>)}
    </ul>
  );
}

const choiceSelect = (q, value, onChange) => (
  <Field key={q} label={QUESTIONS[q].title}>
    {(id) => (
      <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        {Object.entries(QUESTIONS[q].options).map(([v, [text]]) => <option key={v} value={v}>{text}</option>)}
      </select>
    )}
  </Field>
);

/**
 * Administrator only: after hearing both sides, correct the rating, cancel it,
 * or bring it back as it was. `kind`: "score" (courier → customer) or "rating"
 * (the courier's part of the customer's rating).
 */
function CorrectionModal({ kind, item, onClose, onDone }) {
  const toast = useToast();
  const lists = kind === 'score' ? SCORE_REASONS : COURIER_REASONS;
  const now = kind === 'score' ? item : item.courierPart;
  const [action, setAction] = useState('edit');
  const [form, setForm] = useState({ stars: now.stars || 0, reasons: now.reasons || [], called: now.called, onTime: now.onTime });
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const changed = item.voided || Boolean(item.original);
  const ACTIONS = [['edit', 'تعديل التقييم'], !item.voided && ['void', 'إلغاء التقييم'], changed && ['restore', 'إرجاع التقييم الأصلي']].filter(Boolean);
  const [save, saving] = useAction(async () => {
    if (action === 'edit' && !form.stars) return setError('اختر عدد النجوم أولًا');
    if (reason.trim().length < 3) return setError('اكتب سبب التعديل');
    try {
      const { called, onTime, ...score } = form;
      await api.post(`/admin/${kind === 'score' ? 'customer-scores' : 'ratings'}/${item._id}/correct`, { action, reason: reason.trim(), ...(action === 'edit' ? { ...score, ...(called && { called }), ...(onTime && { onTime }) } : {}) });
      toast.success({ edit: 'تم تعديل التقييم', void: 'تم إلغاء التقييم، ولن يؤثر في أي متوسط', restore: 'تم إرجاع التقييم الأصلي' }[action]);
      onDone();
    } catch (err) {
      setError(err.details?.[0]?.message || err.message);
    }
  });
  return (
    <Modal
      open
      title={kind === 'score' ? 'مراجعة تقييم المندوب للعميل' : 'مراجعة تقييم العميل للمندوب'}
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose} disabled={saving}>رجوع</Button><Button variant={action === 'void' ? 'danger' : 'primary'} loading={saving} onClick={save}>{ACTIONS.find(([a]) => a === action)[1]}</Button></>}
    >
      <fieldset className="radio-list">
        <legend>الإجراء</legend>
        {ACTIONS.map(([a, text]) => (
          <label key={a} className="radio"><input type="radio" name="correction" checked={action === a} onChange={() => { setError(''); setAction(a); }} /><span>{text}</span></label>
        ))}
      </fieldset>
      {action === 'edit' && (
        <>
          <StarPicker value={form.stars} onChange={(n) => setForm({ ...form, stars: n, reasons: (n <= BAD_STARS) === (form.stars <= BAD_STARS) ? form.reasons : [] })} />
          {form.stars > 0 && <ReasonPicker options={reasonsFor(lists, form.stars)} value={form.reasons} onChange={(reasons) => setForm({ ...form, reasons })} label="الأسباب" />}
          {['called', 'onTime'].filter((q) => form[q]).map((q) => choiceSelect(q, form[q], (v) => setForm({ ...form, [q]: v })))}
        </>
      )}
      {action === 'void' && <p>يبقى التقييم محفوظًا، لكنه يخرج من المتوسطات والتحذيرات والنصائح. ويمكنك إرجاعه لاحقًا.</p>}
      <Field label="سبب التعديل" required hint="يُحفظ في سجل النشاطات">
        {(id) => <textarea id={id} className="input" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {error && <p className="form-error" role="alert">{error}</p>}
    </Modal>
  );
}

export function CorrectButton({ kind, item, onDone }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>تعديل أو إلغاء</Button>
      {open && <CorrectionModal kind={kind} item={item} onClose={() => setOpen(false)} onDone={() => { setOpen(false); onDone(); }} />}
    </>
  );
}

/** One rating a courier gave a customer. */
export function ScoreLine({ score, canCorrect, onChanged, children }) {
  return (
    <li>
      <div className="row-between">
        <span className="badge-row">
          <Stars value={score.stars} voided={score.voided} />
          {score.voided && <Badge tone="muted">ملغى</Badge>}
          {score.isTest && <Badge tone="demo">تجريبي</Badge>}
          <span>{reasonText(SCORE_REASONS, score.reasons)}</span>
        </span>
        {canCorrect && <CorrectButton kind="score" item={score} onDone={onChanged} />}
      </div>
      <Note>{score.note}</Note>
      <div className="muted small">{children}{score.courier?.name || 'مندوب'} · {formatDateTime(score.scoredAt)}</div>
      <Changes item={score} />
    </li>
  );
}

/** The customer's answers. The courier's part is there only for whoever the server sent it to. */
export function RatingAnswers({ rating, canCorrect, onChanged }) {
  const part = rating.courierPart;
  const answer = (q, value) => {
    const option = QUESTIONS[q].options[value];
    return option ? (
      <div className="dl__row" key={q}>
        <dt>{QUESTIONS[q].title}</dt>
        <dd><Badge tone={option[1]}>{option[0]}</Badge><Note>{rating.notes[q]}</Note></dd>
      </div>
    ) : null;
  };
  return (
    <>
      <dl className="dl">
        <div className="dl__row"><dt>التجربة بشكل عام</dt><dd><Stars value={rating.overall} /><Note>{rating.notes.overall}</Note></dd></div>
        {part?.stars && (
          <div className="dl__row">
            <dt>المندوب{rating.courier ? ` ${rating.courier.name}` : ''}</dt>
            <dd><Stars value={part.stars} voided={rating.voided} /> {rating.voided && <Badge tone="muted">ملغى</Badge>} {reasonText(COURIER_REASONS, part.reasons)}<Note>{rating.notes.courier}</Note></dd>
          </div>
        )}
        {part && ['called', 'onTime'].map((q) => answer(q, part[q]))}
        {['shoe', 'size', 'packaging', 'ordering', 'again'].map((q) => answer(q, rating[q]))}
        {rating.note && <div className="dl__row"><dt>ملاحظة العميل</dt><dd><Note>{rating.note}</Note></dd></div>}
      </dl>
      {part && <Changes item={rating} />}
      {canCorrect && part?.stars && <CorrectButton kind="rating" item={rating} onDone={onChanged} />}
    </>
  );
}
