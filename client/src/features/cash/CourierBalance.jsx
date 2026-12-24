import { useState } from 'react';
import { Button, Field, Modal } from '../../components/ui.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { balanceWords } from './balanceWords.js';
import { formatDate, formatDateTime, formatMoney } from '../../utils/format.js';

/**
 * Feature 2: the courier's running balance (courier «رصيدي» and the admin ledger).
 * Positive = Solita owes him (visit fees); negative = he holds collected cash.
 */

const WEEK_STATUS = {
  paid: { text: 'اتدفع', cls: 'badge--success' },
  unpaid: { text: 'مستحق لم يُدفع', cls: 'badge--warning' },
  offset: { text: 'اتخصم من السالب', cls: 'badge--info' },
  none: { text: 'مفيش مستحق', cls: 'badge--muted' },
};

export function SignedMoney({ minor, big = false }) {
  const cls = minor > 0 ? 'text-success' : minor < 0 ? 'text-danger' : 'muted';
  return (
    <span className={`${cls}${big ? ' panel__amount' : ''}`} dir="ltr">
      {minor > 0 ? '+' : ''}
      {formatMoney(minor)}
    </span>
  );
}

/**
 * Where the balance comes from (owner, 2026-12-16): the cash in the courier's hand
 * (collected from cash customers, not handed over) vs. his fees we hold for him
 * (on online-paid orders the customer paid us, so that money is with the management).
 */
function BalanceParts({ parts, balance, courierView }) {
  if (!parts) return null;
  const you = courierView;
  return (
    <dl className="balance-parts">
      <div className="row-between">
        <dt>{you ? 'في إيدك' : 'في إيده'} <span className="muted small">(اتحصّل من عملاء الدفع عند الاستلام ولسه ما اتسلّمش للإدارة)</span></dt>
        <dd className={parts.inHand > 0 ? 'text-danger' : 'muted'}>{formatMoney(parts.inHand)}</dd>
      </div>
      {parts.paidToCustomers > 0 && (
        <p className="muted small">
          {you ? 'دفعته' : 'دفعه'} للعملاء في الاستبدال: {formatMoney(parts.paidToCustomers)} (متخصمين من اللي {you ? 'في إيدك' : 'في إيده'}).
        </p>
      )}
      <div className="row-between">
        <dt>{you ? 'ليك مع الإدارة' : 'ليه معانا'} <span className="muted small">(أجر الزيارات اللي لسه ما اتدفعش)</span></dt>
        <dd className={parts.owed > 0 ? 'text-success' : 'muted'}>{formatMoney(parts.owed)}</dd>
      </div>
      {parts.feesOnline > 0 && (
        <p className="muted small">
          منهم {formatMoney(parts.feesOnline)} من أوردرات اتدفعت أونلاين (فيزا / إنستا باي / محفظة): العميل دفع للإدارة، فالفلوس دي معانا.
        </p>
      )}
      <div className="row-between">
        <dt><strong>الصافي</strong> <span className="muted small">({you ? 'ليك' : 'ليه'} − {you ? 'اللي في إيدك' : 'اللي في إيده'})</span></dt>
        <dd><SignedMoney minor={balance} /></dd>
      </div>
      {balance < 0 && (
        <p className="small">
          {you ? 'يعني عليك تسلّم' : 'يعني عليه يسلّم'} {formatMoney(-balance)} للإدارة، بعد خصم أجر الزيارات. أي أجر جديد بيقلل المبلغ ده.
        </p>
      )}
    </dl>
  );
}

export function CourierBalance({ position, courierView = false }) {
  const { balance, unpaid, week, weeks, payouts } = position;
  return (
    <>
      <section className="panel">
        <h2 className="panel__title">{courierView ? 'رصيدي' : 'رصيد المندوب'}</h2>
        <p><SignedMoney minor={balance} big /></p>
        <p className="muted">{balanceWords(balance, { courierView })}</p>
        <BalanceParts parts={position.parts} balance={balance} courierView={courierView} />
        {unpaid > 0 && (
          <p className="small">منه {formatMoney(unpaid)} مستحق من أسابيع قفلت ولسه ما اتدفعش.</p>
        )}
        <div className="muted small">
          الأسبوع ده (من الجمعة {formatDate(week.start)}): {week.visits} زيارة · أجر {formatMoney(week.fees)} · تحصيل {formatMoney(week.collected)} · سلّم {formatMoney(week.handedOver)}
          {week.payouts ? ` · اتدفع له ${formatMoney(week.payouts)}` : ''}
        </div>
        <p className="muted small">الأسبوع بيقفل الخميس 11:59 بالليل. الموجب بيتخصم منه أي سالب بعده لحد ما يتدفع.</p>
      </section>

      <section className="panel">
        <h2 className="panel__title">الأسابيع اللي فاتت</h2>
        {!weeks.length ? (
          <EmptyState title="لسه مفيش أسابيع قفلت" />
        ) : (
          <ul className="simple-list">
            {weeks.map((w) => {
              const s = WEEK_STATUS[w.status] || WEEK_STATUS.none;
              return (
                <li key={w._id}>
                  <div className="row-between">
                    <strong>أسبوع الجمعة {formatDate(w.start)}</strong>
                    <span className={`badge ${s.cls}`}>{s.text}</span>
                  </div>
                  <div className="muted small">
                    {w.visits} زيارة · أجر {formatMoney(w.fees)} · تحصيل {formatMoney(w.collected)} · سلّم {formatMoney(w.handedOver)}
                  </div>
                  <div className="small">
                    قفل على <SignedMoney minor={w.closingBalance} />
                    {w.paidAt ? ` · اتدفع ${formatDate(w.paidAt)}` : ''}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2 className="panel__title">{courierView ? 'فلوس اتدفعت لي' : 'سجل الدفع للمندوب'}</h2>
        {!payouts.length ? (
          <EmptyState title="مفيش دفعات لسه" />
        ) : (
          <ul className="simple-list">
            {payouts.map((p) => (
              <li key={p._id}>
                <div className="row-between">
                  <strong>{formatMoney(p.amount)}</strong>
                  <span className="muted small">{formatDateTime(p.at)}</span>
                </div>
                {p.note && <div className="muted small">{p.note}</div>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

const VISIT_KIND = {
  delivered: 'تسليم',
  partial: 'تسليم جزء',
  failed: 'محاولة فشلت',
  exchange: 'استبدال',
  exchange_refused: 'رفض الاستبدال',
  exchange_failed: 'استبدال فشل',
};

/** Admin: one courier's balance plus his visits (an admin can void a visit paid by mistake). */
export function CourierLedgerPanel({ courierId, canVoid }) {
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api.get(`/admin/couriers/${courierId}/ledger`), [courierId]);
  const [voiding, setVoiding] = useState(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const submitVoid = async () => {
    setBusy(true);
    try {
      await api.post(`/admin/courier-visits/${voiding._id}/void`, { reason: reason.trim() });
      toast.success('اتلغى أجر الزيارة');
      setVoiding(null);
      setReason('');
      reload({ silent: true });
    } catch (err) {
      toast.error(err.details?.[0]?.message || err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <CourierBalance position={data.position} />
      <section className="panel">
        <h2 className="panel__title">الزيارات</h2>
        {!data.visits.length ? <EmptyState title="مفيش زيارات لسه" /> : (
          <ul className="simple-list">
            {data.visits.map((v) => (
              <li key={v._id} className="row-between">
                <span>
                  <span className="mono">{v.order ? (v.order.easyOrdersShortId ?? v.order.easyOrdersId) : '—'}</span>
                  {' · '}{VISIT_KIND[v.kind] || v.kind}
                  {v.exchange?.settledAmount ? <span className="small"> · {v.exchange.settledAmount > 0 ? `حصّل ${formatMoney(v.exchange.settledAmount)}` : `دفع للعميل ${formatMoney(-v.exchange.settledAmount)}`}</span> : null}
                  <span className="muted small"> · {formatDateTime(v.at)}</span>
                  {v.order?.isTest && <span className="badge badge--demo"> تجريبي</span>}
                  {v.voidedAt && <span className="text-danger small"> · ملغي ({v.voidReason})</span>}
                </span>
                <span>
                  <strong className={v.voidedAt ? 'muted' : ''}>{formatMoney(v.fee)}</strong>
                  {canVoid && !v.voidedAt && (
                    <Button size="sm" variant="secondary" onClick={() => setVoiding(v)}>إلغاء الأجر</Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Modal
        open={Boolean(voiding)}
        title="إلغاء أجر زيارة"
        onClose={() => setVoiding(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setVoiding(null)} disabled={busy}>رجوع</Button>
            <Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={submitVoid}>إلغاء الأجر</Button>
          </>
        }
      >
        <p>الزيارة هتفضل في السجل بس مش هتتحسب في رصيده.</p>
        <Field label="السبب" required>
          {(id) => <input id={id} className="input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </Modal>
    </>
  );
}
