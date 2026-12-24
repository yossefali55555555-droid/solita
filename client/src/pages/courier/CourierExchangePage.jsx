import { useState } from 'react';
import { Link, useOutletContext, useParams } from 'react-router-dom';
import { Button, ConfirmDialog, Field, Modal } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime, formatMoney, isValidMoneyInput, minorToInput, orderNumber, toAsciiDigits } from '../../utils/format.js';
import { QrScanner } from '../../features/labels/QrScanner.jsx';
import { ExchangeKindBadge, ExchangeStatusBadge } from '../../features/exchanges/ExchangeBits.jsx';
import { courierMoney, FAILURE_LABELS, KIND_LABELS, shoeText } from '../../features/exchanges/exchangeUi.js';

const OUTCOMES = {
  done: { title: (kind) => `تم ${KIND_LABELS[kind]}`, send: 'ابعت للمراجعة', tone: 'success' },
  refused: { title: () => 'العميل رفض', send: 'ابعت للمراجعة', tone: 'danger' },
  failed: { title: () => 'ماقابلتش العميل', send: 'سجّل المحاولة', tone: 'danger' },
};

/** Labels scanned at the door. `needed` = the return bags that must be scanned; empty = any one label is enough. */
function DoorScan({ x, codes, needed, onCode }) {
  const [error, setError] = useState('');
  const prefix = `SOL:${x.order.easyOrdersShortId || x.order.easyOrdersId}-`;
  const names = codes.map((c) => c.slice(prefix.length));
  const missing = needed.filter((n) => !names.includes(n));
  const ok = needed.length ? !missing.length : names.length > 0;
  return (
    <div className="parcel-scan">
      {ok ? (
        <div className="alert alert--success">اتمسح <span className="mono" dir="ltr">{names.join(' ')}</span></div>
      ) : (
        <>
          <p><strong>{needed.length ? `حط الحذاء القديم في كيس الرجوع وامسح ${missing.join(' و ')}` : 'امسح أي ملصق من الاستبدال ده'}</strong></p>
          <QrScanner
            compact
            onCode={(raw) => {
              const code = raw.trim().toUpperCase().replace(/^SOL:/, 'SOL:');
              const name = code.slice(prefix.length);
              if (!code.startsWith(prefix.toUpperCase()) || !x.parcels.some((p) => p.name === name)) return setError('الملصق ده مش من الاستبدال ده');
              if (needed.length && !needed.includes(name)) return setError(`ده ملصق ${name}. امسح كيس الرجوع ${missing[0]}`);
              setError('');
              onCode(prefix + name);
            }}
          />
          {error && <p className="form-error" role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}

function ReportModal({ x, outcome, correcting, onClose, onSent }) {
  const [codes, setCodes] = useState([]);
  const [amount, setAmount] = useState(minorToInput(Math.abs(x.amount)));
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const o = OUTCOMES[outcome];
  const bags = outcome === 'done' ? x.parcels.filter((p) => p.type === 'R').map((p) => p.name) : [];
  const names = codes.map((c) => c.slice(c.lastIndexOf('-') + 1));
  const scanned = correcting || (bags.length ? bags.every((b) => names.includes(b)) : codes.length > 0);
  const askAmount = outcome === 'done' && x.amount !== 0;
  const differs = askAmount && isValidMoneyInput(amount) && Math.round(Number(amount) * 100) !== Math.abs(x.amount);
  const needNote = outcome === 'refused' || differs || (outcome === 'failed' && reason === 'other');

  const [send, sending] = useAction(async () => {
    setError('');
    if (askAmount && !isValidMoneyInput(amount)) return setError('اكتب المبلغ صح');
    if (outcome === 'failed' && !reason) return setError('اختار السبب');
    if (needNote && note.trim().length < 3) return setError(differs ? 'المبلغ مختلف عن المطلوب: اكتب السبب' : 'اكتب السبب');
    try {
      const res = await api.post(`/courier/exchanges/${x._id}/report`, {
        outcome,
        codes,
        amount: askAmount ? amount : undefined,
        reason: outcome === 'failed' ? reason : undefined,
        note: note.trim() || undefined,
      });
      onSent(res);
    } catch (err) {
      setError(err.details?.[0]?.message || err.message);
    }
  });

  return (
    <Modal
      open
      title={o.title(x.kind)}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={sending}>إلغاء</Button>
          <Button variant={o.tone} loading={sending} disabled={!scanned} onClick={send}>{o.send}</Button>
        </>
      }
    >
      {!correcting && <DoorScan x={x} codes={codes} needed={bags} onCode={(c) => setCodes((list) => (list.includes(c) ? list : [...list, c]))} />}
      {outcome === 'refused' && <p>ماتدفعش وماتحصّلش حاجة. رجّع {x.kind === 'exchange' ? 'الحذاء الجديد' : 'الكيس'} للمخزن.</p>}
      {askAmount && (
        <Field label={x.amount > 0 ? 'المبلغ اللي حصّلته (ج.م)' : 'المبلغ اللي دفعته للعميل (ج.م)'} required hint={`المطلوب: ${formatMoney(Math.abs(x.amount))}`}>
          {(id) => <input id={id} className="input input--lg" dir="ltr" inputMode="decimal" value={amount} onChange={(e) => setAmount(toAsciiDigits(e.target.value).replace(/[^\d.]/g, ''))} />}
        </Field>
      )}
      {outcome === 'failed' && (
        <fieldset className="radio-list">
          <legend>السبب</legend>
          {Object.entries(FAILURE_LABELS).map(([value, text]) => (
            <label key={value} className="radio">
              <input type="radio" name="exchange-failure" checked={reason === value} onChange={() => setReason(value)} />
              <span>{text}</span>
            </label>
          ))}
        </fieldset>
      )}
      <Field label={outcome === 'refused' ? 'رفض ليه؟ (مطلوب)' : needNote ? 'السبب (مطلوب)' : 'ملاحظة (اختياري)'}>
        {(id) => <textarea id={id} className="input" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
      {error && <p className="form-error" role="alert">{error}</p>}
    </Modal>
  );
}

/** Feature 2-3: one exchange or return, as the courier sees it. */
export function CourierExchangePage() {
  const { id } = useParams();
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api.get(`/courier/exchanges/${id}`), [id]);
  const [starting, setStarting] = useState(false);
  const [outcome, setOutcome] = useState('');
  const { askRating } = useOutletContext() || {};
  const [start, busy] = useAction(async () => {
    try {
      await api.post(`/courier/exchanges/${id}/start`);
      toast.success('يلا بالسلامة');
    } catch (err) {
      toast.error(err.message);
      if (err.code === 'RATING_PENDING') askRating?.();
    }
    setStarting(false);
    reload({ silent: true });
  });

  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const x = data.exchange;
  const c = x.order.customer || {};
  const last = x.reports.at(-1);
  const correcting = x.status === 'out' && last?.status === 'rejected';
  const carry = x.parcels.filter((p) => p.type === (x.kind === 'exchange' ? 'E' : 'R'));
  const ready = carry.every((p) => p.pickedUp);
  const canStart = ['open', 'failed'].includes(x.status);
  const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${c.address || ''} ${c.government || ''}`)}`;

  return (
    <div className="courier-order">
      <Link to="/courier" className="page-header__back">→ طلباتي</Link>
      <div className="courier-order__head">
        <h1 className="mono">{orderNumber(x.order)}</h1>
      </div>
      <div className="badge-stack">
        <ExchangeKindBadge kind={x.kind} />
        <ExchangeStatusBadge status={x.status} />
      </div>
      {x.status === 'review' && <div className="alert alert--info">التقرير اتبعت، ومستني موافقة المشرف.</div>}
      {x.status === 'returning' && <div className="alert alert--warning">سلّم {x.outcome === 'refused' ? 'الحذاء الجديد' : 'كيس الرجوع'} للمخزن.</div>}
      {x.status === 'cancelled' && <div className="alert alert--danger">اتلغى. ماتروحش للعميل.</div>}
      {correcting && (
        <div className="alert alert--warning">
          <strong>المشرف رفض التقرير:</strong> {last.rejectionReason}
          <div className="small">صلّح التقرير وابعته تاني. مش محتاج تمسح حاجة تاني.</div>
        </div>
      )}

      {x.tip && <div className="alert alert--info"><strong>نصيحة لهذه الزيارة:</strong> {x.tip}</div>}

      <section className="panel">
        <h2 className="panel__title">الفلوس</h2>
        <p className={`panel__amount ${x.amount < 0 ? 'text-danger' : ''}`}>{courierMoney(x.amount)}</p>
        {x.amount < 0 && <p>لازم يكون معاك المبلغ ده كاش. هيتحسب ليك في رصيدك.</p>}
      </section>

      <section className="panel">
        <h2 className="panel__title">الأحذية</h2>
        <ul className="simple-list">
          {x.pairs.map((p) => (
            <li key={p.n}>
              {p.fresh && <div>سلّم للعميل: <strong>{shoeText(p.fresh)}</strong></div>}
              <div>خد منه: <strong>{shoeText(p.old)}</strong></div>
            </li>
          ))}
        </ul>
        {x.note && <p className="muted">ملاحظة: {x.note}</p>}
        <ul className="simple-list small">
          {x.parcels.map((p) => (
            <li key={p.name}><span className="mono" dir="ltr">{p.name}</span> {p.type === 'E' ? 'الحذاء الجديد' : 'كيس الرجوع'} <span className="muted">{p.inWarehouse ? '(في المخزن)' : p.pickedUp ? '(معاك)' : ''}</span></li>
          ))}
        </ul>
        {canStart && !x.printed && <div className="alert alert--warning">الملصقات لسه ماتطبعتش. كلّم المشرف.</div>}
        {canStart && x.printed && !ready && <Link className="btn btn--primary" to="/courier/scan">امسح الملصقات للاستلام</Link>}
      </section>

      <section className="panel">
        <h2 className="panel__title">العميل</h2>
        <p className="panel__big">{c.name}</p>
        <div className="panel__actions">
          {c.phone && <a className="btn btn--primary btn--lg" href={`tel:${c.phone}`}>اتصال <span className="mono" dir="ltr">{c.phone}</span></a>}
          {c.alternativePhone && <a className="btn btn--secondary" href={`tel:${c.alternativePhone}`}>رقم بديل</a>}
        </div>
        <p>{c.government}{c.area ? ` — ${c.area}` : ''}</p>
        <p className="panel__big">{c.address}</p>
        <a className="btn btn--secondary" href={mapsUrl} target="_blank" rel="noopener noreferrer">فتح في الخريطة</a>
      </section>

      {x.attempts.length > 0 && (
        <section className="panel">
          <h2 className="panel__title">محاولات سابقة</h2>
          <ul className="simple-list">
            {x.attempts.map((a) => <li key={a._id}>{FAILURE_LABELS[a.reason] || a.reason}{a.note ? ` — ${a.note}` : ''} <span className="muted small">{formatDateTime(a.at)}</span></li>)}
          </ul>
        </section>
      )}

      {canStart && ready && x.printed && (
        <div className="sticky-actions">
          <Button size="lg" className="btn--block" onClick={() => setStarting(true)}>بدء التوصيل</Button>
        </div>
      )}
      {x.status === 'out' && (
        <div className="sticky-actions">
          <Button size="lg" variant="success" className="btn--block" onClick={() => setOutcome('done')}>تم ال{KIND_LABELS[x.kind]}</Button>
          <div className="sticky-actions__pair">
            <Button size="lg" variant="secondary" className="btn--block" onClick={() => setOutcome('refused')}>العميل رفض</Button>
            <Button size="lg" variant="secondary" className="btn--block" onClick={() => setOutcome('failed')}>ماقابلتوش</Button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={starting}
        title="بدء التوصيل"
        message={x.amount < 0 ? `معاك ${formatMoney(-x.amount)} كاش للعميل؟` : 'إنت رايح للعميل دلوقتي؟'}
        confirmLabel="أيوه، ابدأ"
        loading={busy}
        onClose={() => setStarting(false)}
        onConfirm={start}
      />
      {outcome && (
        <ReportModal
          x={x}
          outcome={outcome}
          correcting={correcting}
          onClose={() => setOutcome('')}
          onSent={(res) => {
            setOutcome('');
            toast.success(res.visitFee ? `اتسجل (+${formatMoney(res.visitFee)} أجر زيارة)` : 'اتسجل');
            reload({ silent: true });
            askRating?.();
          }}
        />
      )}
    </div>
  );
}
