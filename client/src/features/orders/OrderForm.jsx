import { useEffect, useState } from 'react';
import { Button, Field } from '../../components/ui.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatMoney, toAsciiDigits } from '../../utils/format.js';
import { MAX_QUANTITY, PAY_CHOICES, lineKey } from './orderEdit.js';

/** Live products of the lines (with the units left), read one by one as they are needed. */
export function useLiveProducts(items) {
  const [products, setProducts] = useState({});
  const [error, setError] = useState('');
  const missing = [...new Set(items.map((l) => l.productId))].filter((id) => id && !(id in products));
  const wanted = missing.join(',');
  useEffect(() => {
    if (!wanted) return undefined;
    let live = true;
    for (const id of wanted.split(',')) {
      api
        .get(`/admin/order-products/${encodeURIComponent(id)}`)
        .then((res) => live && setProducts((p) => ({ ...p, [id]: res.product })))
        .catch((err) => {
          if (!live) return;
          setProducts((p) => ({ ...p, [id]: null })); // not on the site any more: shown as it was
          if (err.status !== 404) setError(err.message);
        });
    }
    return () => { live = false; };
  }, [wanted]);
  return { products, error, reload: () => { setError(''); setProducts({}); } };
}

export function CustomerFields({ value, onChange, fees, hidden = false }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  const contact = hidden ? { placeholder: 'مخفي. اكتب الجديد لو اتغير' } : {};
  const known = fees.some((f) => f.government === value.government);
  const text = (label, k, props = {}, required = false) => (
    <Field label={label} required={required}>{(id) => <input id={id} className="input" maxLength={200} value={value[k]} onChange={set(k)} {...props} />}</Field>
  );
  return (
    <div className="form-grid">
      {text('الاسم', 'name', {}, true)}
      {text('التليفون', 'phone', { inputMode: 'tel', dir: 'ltr', maxLength: 20, ...contact }, !hidden)}
      {text('تليفون تاني', 'alternativePhone', { inputMode: 'tel', dir: 'ltr', maxLength: 20, ...contact })}
      {text('الإيميل', 'email', { inputMode: 'email', dir: 'ltr', ...contact })}
      <Field label="المحافظة" required>
        {(id) => (
          <select id={id} className="input" value={value.government} onChange={set('government')}>
            {!known && <option value={value.government}>{value.government || 'اختار المحافظة'}</option>}
            {fees.map((f) => <option key={f.government} value={f.government}>{f.government} ({f.fee === null ? 'شحنها مش متسجل' : `شحن ${formatMoney(f.fee)}`})</option>)}
          </select>
        )}
      </Field>
      {text('المنطقة', 'area')}
      <div className="form-grid__wide">{text('العنوان', 'address', { maxLength: 1000 }, true)}</div>
      <div className="form-grid__wide">{text('ملحوظة للمندوب', 'notes', { maxLength: 1000 })}</div>
    </div>
  );
}

/** `order`: the one being edited. Its own units count as available, and its prices stay. */
export function ProductLines({ items, onChange, live, order = null }) {
  const list = useAsync(() => api.get('/admin/order-products'), []);
  const held = (l) => (order?.items || []).filter((i) => lineKey(i) === lineKey(l)).reduce((s, i) => s + i.quantity, 0);
  const patch = (i, next) => onChange(items.map((l, n) => (n === i ? { ...l, ...next } : l)));
  const [adding, setAdding] = useState(false);
  const [problem, setProblem] = useState('');

  const add = async (productId) => {
    if (!productId) return;
    setAdding(true);
    setProblem('');
    try {
      const { product } = await api.get(`/admin/order-products/${encodeURIComponent(productId)}`);
      const size = product.sizes.find((s) => s.left !== 0 && !items.some((l) => l.variantId === s.variantId && l.productId === productId));
      if (product.sizes.length ? !size : product.left === 0) setProblem('المنتج ده خلص، أو كل مقاساته متضافة');
      else if (!product.sizes.length && items.some((l) => l.productId === productId)) setProblem('المنتج ده متضاف. زوّد الكمية.');
      else onChange([...items, { productId, variantId: size?.variantId || '', quantity: 1 }]);
    } catch (err) {
      setProblem(err.message);
    } finally {
      setAdding(false);
    }
  };

  return (
    <>
      {live.error && <div className="alert alert--danger" role="alert"><span>{live.error}</span><Button size="sm" variant="secondary" onClick={live.reload}>حاول تاني</Button></div>}
      {items.map((l, i) => {
        const product = live.products[l.productId];
        const old = order?.items.find((x) => lineKey(x) === lineKey(l)) || order?.items.find((x) => String(x.productId) === l.productId);
        const size = product?.sizes.find((s) => s.variantId === l.variantId);
        const left = product ? (size ? size.left : product.left) : null;
        const max = Math.min(MAX_QUANTITY, left === null || left === undefined ? (product ? MAX_QUANTITY : Math.max(held(l), 1)) : left + held(l));
        const name = product?.name || old?.name || '…';
        return (
          <div className="edit-line" key={`${lineKey(l)}:${i}`}>
            <div>
              <strong>{name}</strong>
              <div className="muted small">
                {formatMoney(old ? old.price : size?.price ?? product?.price)}
                {product === null && ' · مش موجود على الموقع دلوقتي'}
                {product && !product.sizes.length && product.left !== null && ` · متاح ${product.left + held(l)}`}
              </div>
            </div>
            <div className="edit-line__controls">
              {product?.sizes.length > 0 && (
                <div className="size-picks" role="group" aria-label={`مقاس ${name}`}>
                  {product.sizes.map((s) => {
                    const free = s.left === null ? null : s.left + held({ ...l, variantId: s.variantId });
                    const taken = items.some((x, n) => n !== i && x.productId === l.productId && x.variantId === s.variantId);
                    return (
                      <button
                        key={s.variantId}
                        type="button"
                        className="size-pick"
                        aria-pressed={s.variantId === l.variantId}
                        disabled={free === 0 || taken}
                        onClick={() => patch(i, { variantId: s.variantId, quantity: free === null ? l.quantity : Math.min(l.quantity, free) })}
                      >
                        {s.size}
                        <small>{taken ? 'متضاف' : free === null ? 'متاح' : free === 0 ? 'نفد' : `متاح ${free}`}</small>
                      </button>
                    );
                  })}
                </div>
              )}
              <span className="qty">
                <button type="button" aria-label="قلل الكمية" disabled={l.quantity <= 1} onClick={() => patch(i, { quantity: l.quantity - 1 })}>−</button>
                <b aria-live="polite">{l.quantity}</b>
                <button type="button" aria-label="زوّد الكمية" disabled={l.quantity >= max} onClick={() => patch(i, { quantity: l.quantity + 1 })}>+</button>
              </span>
              <Button size="sm" variant="ghost" aria-label={`شيل ${name}`} onClick={() => onChange(items.filter((_, n) => n !== i))}>شيل</Button>
            </div>
          </div>
        );
      })}
      {!items.length && <p className="muted">لسه مفيش منتجات.</p>}
      <Field label="إضافة منتج" error={problem || list.error?.message}>
        {(id) => (
          <select id={id} className="input" value="" disabled={adding || !list.data} onChange={(e) => add(e.target.value)}>
            <option value="">{adding || list.loading ? 'لحظة…' : 'اختار منتج…'}</option>
            {(list.data?.items || []).map((p) => <option key={p.id} value={p.id} disabled={!p.available}>{p.name} ({p.available ? formatMoney(p.price) : 'نفد'})</option>)}
          </select>
        )}
      </Field>
    </>
  );
}

export function MoneyFields({ value, onChange, isAdmin, payment }) {
  const digits = (v) => toAsciiDigits(v).replace(/[^\d.]/g, '');
  return (
    <div className="form-grid">
      <Field label="خصم يدوي (ج.م)" hint={isAdmin ? undefined : 'للمدير بس'}>
        {(id) => <input id={id} className="input" dir="ltr" inputMode="decimal" disabled={!isAdmin} value={value.discount} onChange={(e) => onChange({ ...value, discount: digits(e.target.value) })} />}
      </Field>
      <Field label="سبب الخصم" required={Number(value.discount) > 0}>
        {(id) => <input id={id} className="input" maxLength={300} disabled={!isAdmin} value={value.reason} onChange={(e) => onChange({ ...value, reason: e.target.value })} />}
      </Field>
      <Field label="طريقة الدفع" hint={payment === 'online' ? 'مدفوع أونلاين، فمابتتغيرش' : value.payment === 'transfer' ? 'اختارها بس لو الفلوس وصلت فعلًا' : undefined}>
        {(id) => (
          <select id={id} className="input" disabled={payment === 'online'} value={value.payment} onChange={(e) => onChange({ ...value, payment: e.target.value })}>
            {payment === 'online' && <option value="online">أونلاين (مدفوع)</option>}
            {payment === '' && <option value="">لسه ما اتدفعش</option>}
            {Object.entries(PAY_CHOICES).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
        )}
      </Field>
    </div>
  );
}

export function SumBox({ sums, government, coupon }) {
  if (!sums) return <p className="muted">بيتحسب…</p>;
  const row = (t, v) => <div><span>{t}</span><span>{v}</span></div>;
  return (
    <div className="sum-box">
      {row('المنتجات', formatMoney(sums.goods))}
      {row(`الشحن${government ? ` (${government})` : ''}`, sums.shipping === null ? (government ? 'مش متسجل' : '—') : formatMoney(sums.shipping))}
      {sums.other > 0 && row(coupon ? `كوبون ${coupon}` : 'خصم الموقع', `−${formatMoney(sums.other)}`)}
      {sums.manual > 0 && row('خصم يدوي', `−${formatMoney(sums.manual)}`)}
      <div className="sum-box__total"><span>الإجمالي</span><span>{sums.total === null ? '—' : formatMoney(sums.total)}</span></div>
    </div>
  );
}
