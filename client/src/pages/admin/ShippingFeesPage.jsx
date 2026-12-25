import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Button, Card, PageHeader } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { usePermissions } from '../../features/auth/permissions.js';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatMoney, isValidMoneyInput, toAsciiDigits } from '../../utils/format.js';

const shown = (minor) => (minor === null ? '' : String(minor / 100));

/** «أسعار الشحن»: the owner's table, used for manual orders and when an edit moves an order to another governorate. */
export function ShippingFeesPage() {
  const { isAdmin } = usePermissions();
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => (isAdmin ? api.get('/admin/shipping-fees') : Promise.resolve({ items: [] })), []);
  const [edits, setEdits] = useState({});
  const [problem, setProblem] = useState('');
  const items = data?.items || [];
  const value = (i) => edits[i.government] ?? shown(i.fee);

  const [save, saving] = useAction(async () => {
    const bad = items.find((i) => value(i) !== '' && !isValidMoneyInput(value(i)));
    if (bad) return setProblem(`راجع سعر ${bad.government}`);
    setProblem('');
    try {
      await api.patch('/admin/shipping-fees', { fees: items.map((i) => ({ government: i.government, fee: value(i) === '' ? null : value(i) })) });
      toast.success('تم حفظ أسعار الشحن');
      await reload({ silent: true });
      setEdits({});
    } catch (err) {
      setProblem(err.details?.[0]?.message || err.message);
    }
  });
  if (!isAdmin) return <Navigate to="/admin" replace />;

  const missing = items.filter((i) => value(i) === '').length;
  const fill = () => setEdits(Object.fromEntries(items.filter((i) => value(i) === '' && i.lastSeen !== null).map((i) => [i.government, shown(i.lastSeen)]).concat(Object.entries(edits).filter(([, v]) => v !== ''))));
  return (
    <>
      <PageHeader title="أسعار الشحن" subtitle="للطلبات اليدوية، ولما محافظة الطلب تتغير. خليها زي أسعار ايزي اوردرز، وتغييرها هنا مابيغيرش سعر الموقع." />
      <Card>
        {loading && !data ? <LoadingState /> : error ? <ErrorState error={error} onRetry={reload} /> : (
          <>
            {missing > 0 && (
              <div className="alert alert--warning">
                <span>{missing} محافظة من غير سعر، ومش هينفع يتعمل لها طلب يدوي.</span>
                {items.some((i) => value(i) === '' && i.lastSeen !== null) && <Button size="sm" variant="secondary" onClick={fill}>املا الفاضي من آخر الطلبات</Button>}
              </div>
            )}
            <ul className="fee-list">
              {items.map((i) => (
                <li key={i.government}>
                  <label htmlFor={`fee-${i.government}`}>{i.government}<span className="muted small">{i.lastSeen === null ? 'مفيش طلب سابق' : `آخر طلب: ${formatMoney(i.lastSeen)}`}</span></label>
                  <input id={`fee-${i.government}`} className="input" dir="ltr" inputMode="decimal" value={value(i)} onChange={(e) => setEdits({ ...edits, [i.government]: toAsciiDigits(e.target.value).replace(/[^\d.]/g, '') })} />
                </li>
              ))}
            </ul>
            {problem && <div className="alert alert--danger" role="alert">{problem}</div>}
            <Button loading={saving} disabled={!Object.keys(edits).length} onClick={save}>حفظ الأسعار</Button>
          </>
        )}
      </Card>
    </>
  );
}
