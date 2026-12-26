import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { Button, Card, Field, Modal, PageHeader } from '../../components/ui.jsx';
import { usePermissions } from '../../features/auth/permissions.js';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatTime } from '../../utils/format.js';

const SHOWS = [
  ['all', 'الكل', () => true],
  ['out', 'نفد', (left) => left <= 0],
  ['last', 'آخر قطعة', (left) => left === 1],
];
const REASONS = [['new_goods', 'بضاعة جديدة'], ['count', 'جرد'], ['damaged', 'تالف'], ['other', 'سبب آخر']];

/** Phase 5: the units on EasyOrders. EasyOrders stays the source; a change here is written there. */
export function StockPage() {
  const canEdit = usePermissions().can('products', 'edit');
  const [params, setParams] = useSearchParams();
  const show = SHOWS.some(([k]) => k === params.get('show')) ? params.get('show') : 'all';
  const { data, error, loading, reload } = useAsync(async () => ({ ...(await api.get('/admin/stock')), readAt: new Date() }), []);
  const [chosen, setChosen] = useState(null);
  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <LoadingState />;

  const tracked = data.items.filter((p) => p.tracked);
  const fits = SHOWS.find(([k]) => k === show)[2];
  const rows = tracked.map((p) => ({ ...p, sizes: p.sizes.filter((s) => fits(s.left)) })).filter((p) => p.sizes.length);
  const untracked = data.items.filter((p) => !p.tracked);
  return (
    <>
      <PageHeader title="المخزون" subtitle={`الأرقام من ايزي اوردرز، اتقرت ${formatTime(data.readAt)}.${canEdit ? ' دوس على المقاس عشان تعدّله.' : ''}`} actions={<><Button variant="secondary" loading={loading} onClick={() => reload()}>حدّث الأرقام</Button><Link className="btn btn--secondary" to="/admin/stock-moves">حركة المخزون</Link></>} />
      {error && <div className="alert alert--danger" role="alert">{error.message} الأرقام اللي قدامك من آخر قراية.</div>}
      <div className="stock-filter" role="group" aria-label="عرض">
        {SHOWS.map(([key, label, test]) => (
          <button key={key} type="button" aria-pressed={show === key} onClick={() => setParams(key === 'all' ? {} : { show: key }, { replace: true })}>
            {label}{key !== 'all' && ` (${tracked.reduce((n, p) => n + p.sizes.filter((s) => test(s.left)).length, 0)})`}
          </button>
        ))}
      </div>
      <Card>
        {!rows.length && <p className="muted">مفيش مقاسات هنا دلوقتي.</p>}
        {rows.map((p) => (
          <div key={p.id} className="stock-row">
            <strong>{p.name}</strong>
            <div className="stock-sizes">
              {p.sizes.map((s) => (
                <button key={s.variantId || 'one'} type="button" disabled={!canEdit} className={`stock-size ${s.left <= 0 ? 'stock-size--out' : s.left === 1 ? 'stock-size--last' : ''}`} onClick={() => setChosen({ product: p, size: s })}>
                  <b>{s.left <= 0 ? 'نفد' : s.left}</b>
                  <small>{s.size || 'الكمية'}</small>
                </button>
              ))}
            </div>
          </div>
        ))}
      </Card>
      {show === 'all' && untracked.length > 0 && <p className="muted small">ايزي اوردرز مابيعدّش كمية: {untracked.map((p) => p.name).join('، ')}</p>}
      {chosen && <AdjustModal {...chosen} onClose={() => setChosen(null)} onDone={() => { setChosen(null); reload({ silent: true }); }} />}
    </>
  );
}

function AdjustModal({ product, size, onClose, onDone }) {
  const toast = useToast();
  // One key for this window: a second click after a lost answer finds the same change, not a new one.
  const [key] = useState(() => crypto.randomUUID());
  const live = useAsync(() => api.get(`/admin/stock/products/${product.id}`), [product.id]);
  const now = size.variantId ? live.data?.product.sizes.find((s) => s.variantId === size.variantId)?.left : live.data?.product.left;
  const [way, setWay] = useState(1);
  const [count, setCount] = useState('1');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const units = /^\d{1,3}$/.test(count) ? Number(count) : 0;
  const after = Number.isInteger(now) ? now + way * units : null;
  const ok = units > 0 && units <= 500 && reason && !(after !== null && after < 0);
  const [save, saving] = useAction(async () => {
    try {
      const { move } = await api.post('/admin/stock/adjust', { key, productId: product.id, variantId: size.variantId, delta: way * units, reason, note });
      if (move.status === 'done') toast.success(move.after === null ? 'اتعدّل' : `اتعدّل على ايزي اوردرز: ${move.before} بقت ${move.after}`);
      else if (move.status === 'unsure') toast.error('ايزي اوردرز ماردّش. بص على الكمية هناك، وبعدها اقفلها من «حركة المخزون».');
      else toast.success('اتسجلت، وهتتكتب على ايزي اوردرز خلال دقايق');
      onDone();
    } catch (err) {
      toast.error(err.message);
    }
  });
  return (
    <Modal
      open
      title={`${product.name}${size.size ? `، مقاس ${size.size}` : ''}`}
      onClose={onClose}
      size="sm"
      footer={<><Button variant="secondary" onClick={onClose} disabled={saving}>رجوع</Button><Button onClick={save} loading={saving} disabled={!ok}>حفظ</Button></>}
    >
      <p>{live.loading ? 'بنقرا الكمية من الموقع…' : Number.isInteger(now) ? <>دلوقتي على الموقع: <strong>{now}</strong>{units > 0 && after >= 0 && <> · هتبقى <strong>{after}</strong></>}</> : 'الكمية مش متاحة دلوقتي'}</p>
      <div className="stock-filter" role="group" aria-label="نوع التعديل">
        <button type="button" aria-pressed={way === 1} onClick={() => setWay(1)}>زوّد</button>
        <button type="button" aria-pressed={way === -1} onClick={() => setWay(-1)}>نقّص</button>
      </div>
      <Field label="العدد" required error={after !== null && after < 0 ? 'الكمية على الموقع أقل من كده' : null}>
        {(id) => <input id={id} className="input" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.trim())} />}
      </Field>
      <Field label="السبب" required>
        {(id) => (
          <select id={id} className="input" value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="">اختار</option>
            {REASONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        )}
      </Field>
      <Field label="ملاحظة">{(id) => <input id={id} className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      <p className="muted small">بنقرا الكمية من الموقع تاني لحظة الحفظ ونزوّد أو ننقّص منها، عشان لو حد اشترى وانت بتكتب.</p>
    </Modal>
  );
}
