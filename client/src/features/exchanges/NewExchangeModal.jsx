import { useEffect, useState } from 'react';
import { Button, Field, Modal } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatMoney } from '../../utils/format.js';
import { differenceText, exchangePairs, FEE_REASONS, KIND_LABELS, moneySentence, pairsQuery, REASON_LABELS, reasonFits, shoeText, windowPassed } from './exchangeUi.js';

function ReplacementPicker({ unit, pick, products, onPick }) {
  const product = products.find((p) => p.id === pick.productId);
  return (
    <div className="exchange-pick">
      <Field label="الحذاء البديل">
        {(id) => (
          <select id={id} className="input" value={pick.productId} onChange={(e) => onPick({ productId: e.target.value, variantId: '' })}>
            <option value="">اختار من منتجات الموقع...</option>
            {products.map((p) => (
              <option key={p.id} value={p.id} disabled={!p.available}>
                {p.name}{p.id === unit.productId ? ' (نفس الموديل)' : ` — ${formatMoney(p.price)}`}{p.available ? '' : ' — خلص'}
              </option>
            ))}
          </select>
        )}
      </Field>
      {product && (
        <div className="exchange-pick__row">
          {product.image && <img className="exchange-pick__img" src={product.image} alt="" width="72" height="72" loading="lazy" />}
          <div className="exchange-pick__sizes" role="group" aria-label={`مقاسات ${product.name}`}>
            {product.sizes.map((s) => (
              <button
                key={s.variantId}
                type="button"
                className={`size-chip ${pick.variantId === s.variantId ? 'is-active' : ''}`}
                aria-pressed={pick.variantId === s.variantId}
                disabled={!s.available}
                title={s.available ? undefined : 'المقاس خلص'}
                onClick={() => onPick({ ...pick, variantId: s.variantId })}
              >
                {s.size || 'بدون مقاس'}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function PlanBox({ plan }) {
  return (
    <div className="alert alert--info">
      <strong>{moneySentence(plan)}</strong>
      <ul className="simple-list small">
        {plan.kind === 'exchange' && <li>فرق السعر: {differenceText(plan.difference)}</li>}
        {plan.kind === 'return' && <li>تمن الأحذية اللي راجعة: {formatMoney(plan.returnValue)}</li>}
        {plan.shippingRefund > 0 && <li>شحن الطلب الأصلي بيرجع كمان: {formatMoney(plan.shippingRefund)}</li>}
        <li>{plan.fee > 0 ? `توصيل على العميل: ${formatMoney(plan.fee)}` : 'التوصيل على سوليتا'}</li>
      </ul>
    </div>
  );
}

/** Feature 2-3: start an exchange or a return for a delivered order. The server works out the money. */
export function NewExchangeModal({ order, options, onClose, onCreated }) {
  const catalog = useAsync(() => api.get('/admin/exchanges/products'), []);
  const [form, setForm] = useState({ kind: 'exchange', reason: '', picks: {}, note: '' });
  const [result, setResult] = useState({ key: '', plan: null, error: '' });
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const products = catalog.data?.products || [];

  const pairs = exchangePairs(form, products);
  const key = pairs ? [form.kind, form.reason, pairsQuery(pairs), attempt].join('|') : '';
  // Never an old number: a result only counts for the exact choice it was worked out for.
  const plan = key && result.key === key ? result.plan : null;
  const planError = key && result.key === key ? result.error : '';

  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    const [kind, reason, query] = key.split('|');
    api
      .get(`/admin/orders/${order._id}/exchange-preview`, { kind, reason, pairs: query })
      .then((res) => live && setResult({ key, plan: res.plan, error: '' }))
      .catch((err) => live && setResult({ key, plan: null, error: err.message }));
    return () => {
      live = false;
    };
  }, [key, order._id]);

  const set = (patch) => {
    setError('');
    setForm((f) => ({ ...f, ...patch }));
  };
  const setReason = (reason) =>
    set({ reason, picks: Object.fromEntries(Object.entries(form.picks).filter(([ref]) => !windowPassed(options.units.find((u) => u.ref === ref), reason, options.windows))) });
  const toggle = (unit) => {
    const picks = { ...form.picks };
    if (picks[unit.ref]) delete picks[unit.ref];
    else if (unit.care) picks[unit.ref] = { productId: unit.productId, care: true };
    else picks[unit.ref] = { productId: products.some((p) => p.id === unit.productId && p.available) ? unit.productId : '', variantId: '' };
    set({ picks });
  };

  const noteMissing = form.reason === 'other' && form.note.trim().length < 3;
  const [create, creating] = useAction(async () => {
    setError('');
    if (noteMissing) return setError('اكتب السبب');
    try {
      const res = await api.post(`/admin/orders/${order._id}/exchanges`, {
        kind: form.kind,
        reason: form.reason,
        pairs,
        note: form.note.trim() || undefined,
        shown: { amount: plan.amount, refundAmount: plan.refundAmount },
      });
      onCreated(res.exchange);
    } catch (err) {
      setError(err.details?.[0]?.message || err.message);
      if (err.code === 'AMOUNT_CHANGED') setAttempt((a) => a + 1); // show the new amount before trying again
    }
  });

  return (
    <Modal
      open
      size="lg"
      title="استبدال أو استرجاع"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={creating}>إلغاء</Button>
          <Button onClick={create} loading={creating} disabled={!plan}>سجّل {KIND_LABELS[form.kind]}</Button>
        </>
      }
    >
      <fieldset className="radio-list">
        <legend>العميل عايز إيه؟</legend>
        <label className="radio">
          <input type="radio" name="exchange-kind" checked={form.kind === 'exchange'} onChange={() => set({ kind: 'exchange' })} />
          <span>استبدال: ياخد حذاء تاني</span>
        </label>
        <label className="radio">
          <input type="radio" name="exchange-kind" checked={form.kind === 'return'} onChange={() => set({ kind: 'return' })} />
          <span>استرجاع: يرجّع الحذاء وياخد فلوسه</span>
        </label>
      </fieldset>
      <fieldset className="radio-list">
        <legend>السبب</legend>
        {Object.entries(REASON_LABELS).map(([value, text]) => (
          <label key={value} className="radio">
            <input type="radio" name="exchange-reason" checked={form.reason === value} onChange={() => setReason(value)} />
            <span>
              {text} <span className="muted small">({FEE_REASONS.includes(value) ? 'التوصيل على العميل' : 'التوصيل علينا'}، خلال {options.windows[value]} يوم)</span>
            </span>
          </label>
        ))}
      </fieldset>
      {form.reason && (
        <fieldset className="radio-list">
          <legend>إيه اللي هيرجع؟</legend>
          {options.units.some((u) => !reasonFits(u, form.reason)) && <p className="muted small">الفوم والسبراي بيظهروا هنا بس لو فيهم عيب أو وصل منتج غلط.</p>}
          {options.units.filter((u) => reasonFits(u, form.reason)).map((u) => {
            const late = windowPassed(u, form.reason, options.windows);
            return (
              <div key={u.ref}>
                <label className="checkbox">
                  <input type="checkbox" checked={Boolean(form.picks[u.ref])} disabled={late || (form.kind === 'exchange' && !catalog.data)} onChange={() => toggle(u)} />
                  <span>
                    {shoeText(u)} <span className="muted small">({formatMoney(u.price)}، {u.days ? `استلمه من ${u.days} يوم` : 'استلمه النهارده'})</span>
                    {late && <span className="text-danger small"> عدّت مدة {(u.windows || options.windows)[form.reason]} يوم</span>}
                  </span>
                </label>
                {form.kind === 'exchange' && u.care && form.picks[u.ref] && <p className="muted small">هياخد نفس المنتج جديد.</p>}
                {form.kind === 'exchange' && !u.care && form.picks[u.ref] && (
                  <ReplacementPicker unit={u} pick={form.picks[u.ref]} products={products} onPick={(pick) => set({ picks: { ...form.picks, [u.ref]: pick } })} />
                )}
              </div>
            );
          })}
        </fieldset>
      )}
      {form.kind === 'exchange' && catalog.loading && !catalog.data && <LoadingState />}
      {form.kind === 'exchange' && catalog.error && <ErrorState error={catalog.error} onRetry={catalog.reload} />}
      <Field label={form.reason === 'other' ? 'السبب (مطلوب)' : 'ملاحظة (اختياري)'} hint="المندوب هيشوف الملاحظة دي">
        {(id) => <textarea id={id} className="input" rows={2} maxLength={1000} value={form.note} onChange={(e) => set({ note: e.target.value })} />}
      </Field>
      {key && !plan && !planError && <p className="muted small" role="status">بيحسب المبلغ…</p>}
      {planError && (
        <p className="form-error" role="alert">
          {planError} <button type="button" className="link" onClick={() => setAttempt((a) => a + 1)}>احسب تاني</button>
        </p>
      )}
      {plan && <PlanBox plan={plan} />}
      {error && <p className="form-error" role="alert">{error}</p>}
    </Modal>
  );
}
