import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, Field, Modal } from '../../components/ui.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { usePermissions } from '../auth/permissions.js';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime, formatMoney, isValidMoneyInput, minorToInput, orderNumber, toAsciiDigits } from '../../utils/format.js';
import { SignedMoney } from './CourierBalance.jsx';
import { balanceWords } from './balanceWords.js';

// Feature 2: courier balances, «دفعت له», the visit fee setting, and refunds owed to customers.

const REFUND_REASON = { cancelled_paid: 'طلب مدفوع واتلغى', partial_return: 'رجّع جزء من الطلب', edited_paid: 'اتعدّل بعد الدفع والإجمالي قل', exchange_exchange: 'بدّل بحذاء أرخص', exchange_return: 'رجّع حذاء واتعاين' };

function money(setter) {
  return (e) => setter(toAsciiDigits(e.target.value).replace(/[^\d.]/g, ''));
}

function FeesCard({ fees, onSaved }) {
  const toast = useToast();
  const [visit, setVisit] = useState(minorToInput(fees.visitFee));
  const [free, setFree] = useState(minorToInput(fees.freeShippingFee));
  const [error, setError] = useState('');
  const [save, saving] = useAction(async () => {
    setError('');
    if (!isValidMoneyInput(visit) || !isValidMoneyInput(free)) return setError('اكتب المبلغين صح');
    try {
      await api.patch('/admin/cash/courier-fees', { visitFee: visit, freeShippingFee: free });
      toast.success('اتحفظت الأجور. الزيارات الجاية بس هي اللي هتتحسب بالمبلغ الجديد.');
      onSaved();
    } catch (err) {
      setError(err.details?.[0]?.message || err.message);
    }
  });
  return (
    <Card title="أجر المندوب">
      <div>
        <Field label="أجر الزيارة (ج.م)" hint="لكل طلب، مرة واحدة في اليوم">
          {(id) => <input id={id} className="input" dir="ltr" inputMode="decimal" value={visit} onChange={money(setVisit)} />}
        </Field>
        <Field label="رسوم الشحن الإضافية للطلب المجاني الشحن (ج.م)" hint="بتتطبق لما العميل يغيب بعد ما أكد الموعد">
          {(id) => <input id={id} className="input" dir="ltr" inputMode="decimal" value={free} onChange={money(setFree)} />}
        </Field>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <Button loading={saving} onClick={save}>حفظ</Button>
    </Card>
  );
}

function PayoutModal({ row, onClose, onPaid }) {
  const toast = useToast();
  const [amount, setAmount] = useState(row ? minorToInput(Math.max(0, row.balance)) : '');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [pay, paying] = useAction(async () => {
    setError('');
    if (!isValidMoneyInput(amount)) return setError('اكتب المبلغ');
    try {
      await api.post(`/admin/couriers/${row.courier._id}/payouts`, { amount, note: note.trim() || undefined, expectBalance: row.balance });
      toast.success('اتسجل الدفع');
      onPaid();
    } catch (err) {
      setError(err.details?.[0]?.message || err.message);
    }
  });
  if (!row) return null;
  return (
    <Modal
      open
      title={`دفعت لـ ${row.courier.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={paying}>إلغاء</Button>
          <Button loading={paying} onClick={pay}>تأكيد الدفع</Button>
        </>
      }
    >
      <p>رصيده دلوقتي: <SignedMoney minor={row.balance} /> ({balanceWords(row.balance)})</p>
      <Field label="المبلغ اللي دفعته (ج.م)" required>
        {(id) => <input id={id} className="input input--lg" dir="ltr" inputMode="decimal" value={amount} onChange={money(setAmount)} />}
      </Field>
      <Field label="ملاحظة (اختياري)" hint="مثلًا: كاش / إنستا باي">
        {(id) => <input id={id} className="input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />}
      </Field>
      {error && <p className="form-error" role="alert">{error}</p>}
    </Modal>
  );
}

export function CourierBalancesTab() {
  const perms = usePermissions();
  const { data, error, loading, reload } = useAsync(() => api.get('/admin/cash/couriers'), []);
  const [paying, setPaying] = useState(null);
  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const canPay = perms.can('cash', 'edit') && perms.isAdmin;
  return (
    <>
      <Card title="أرصدة المناديب">
        <p className="muted small">الموجب = ليه عندنا (أجر الزيارات). السالب = عليه (فلوس حصّلها ولسه ما سلّمهاش). الأسبوع بيقفل الخميس 11:59 بالليل.</p>
        {!data.couriers.length ? <EmptyState title="لسه مفيش حركة" /> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>المندوب</th><th>الرصيد</th><th>مستحق لم يُدفع</th><th>الأسبوع ده</th><th /></tr></thead>
              <tbody>
                {data.couriers.map((r) => (
                  <tr key={r.courier._id}>
                    <td><Link className="link" to={`/admin/couriers/${r.courier._id}?tab=balance`}>{r.courier.name}</Link></td>
                    <td className="nowrap"><SignedMoney minor={r.balance} /></td>
                    <td className="nowrap">{r.unpaid ? formatMoney(r.unpaid) : '—'}</td>
                    <td className="nowrap muted small">{r.week.visits} زيارة · {formatMoney(r.week.fees)}</td>
                    <td>{canPay && r.balance > 0 && <Button size="sm" onClick={() => setPaying(r)}>دفعت له</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {perms.isAdmin && <FeesCard key={`${data.fees.visitFee}-${data.fees.freeShippingFee}`} fees={data.fees} onSaved={() => reload({ silent: true })} />}
      {paying && <PayoutModal row={paying} onClose={() => setPaying(null)} onPaid={() => { setPaying(null); reload({ silent: true }); }} />}
    </>
  );
}

export function RefundsTab() {
  const { data, error, loading, reload } = useAsync(() => api.get('/admin/cash/couriers'), []);
  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  return (
    <Card title="فلوس لازم ترجع للعملاء">
      <p className="muted small">طلبات اتدفعت أونلاين واتلغت أو رجع منها جزء، واستبدال أو استرجاع. ارجع المبلغ للعميل، وبعدين افتح السطر واضغط «تم الرد».</p>
      {!data.refunds.length ? <EmptyState title="مفيش مبالغ مستنية رد" /> : (
        <ul className="simple-list">
          {data.refunds.map((o) => (
            <li key={o.exchange || o._id} className="row-between">
              <span>
                <Link className="link mono" to={o.exchange ? `/admin/exchanges/${o.exchange}` : `/admin/orders/${o._id}`}>{orderNumber(o)}</Link>
                <span className="muted small"> · {REFUND_REASON[o.refundDue.reason] || ''} · {formatDateTime(o.refundDue.at)}</span>
              </span>
              <strong>{formatMoney(o.refundDue.amount)}</strong>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
