import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '../../components/Toast.jsx';
import { Button, Card } from '../../components/ui.jsx';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';

/** Phase 5: returned shoes in the warehouse. Only the ones marked fit go back to the stock of the store. */
export function StockCheckCard({ version, canEdit }) {
  const { data, reload } = useAsync(() => api.get('/admin/returns/stock-checks'), [version]);
  const items = data?.items || [];
  if (!items.length) return null;
  return (
    <Card title={`فحص المرتجع (${items.length})`}>
      <p className="muted small">السليم بيرجع لمخزون الموقع مرة واحدة، والتالف مابيرجعش.</p>
      <ul className="simple-list">
        {items.map((o) => <CheckRow key={o._id} order={o} canEdit={canEdit} onDone={() => reload({ silent: true })} />)}
      </ul>
    </Card>
  );
}

function CheckRow({ order, canEdit, onDone }) {
  const toast = useToast();
  const [state, setState] = useState({});
  const [save, saving] = useAction(async () => {
    try {
      const { good, damaged } = await api.post(`/admin/returns/${order._id}/stock-check`, { good: order.units.filter((u) => state[u.n] === 'good').map((u) => u.n) });
      toast.success(`اتسجل: ${good} سليم، ${damaged} تالف`);
    } catch (err) {
      toast.error(err.message);
    }
    onDone();
  });
  return (
    <li>
      <div><Link className="link mono" to={`/admin/orders/${order._id}`}>{order.number}</Link> <span className="muted small">{order.kind === 'partial' ? 'تسليم جزء' : 'مرتجع'}</span></div>
      {order.units.map((u) => (
        <div key={u.n} className="row-between stock-check">
          <span>{u.name}{u.size && `، مقاس ${u.size}`}</span>
          {order.ready && canEdit && (
            <span className="stock-filter" role="group" aria-label={`حالة ${u.name}`}>
              {[['good', 'سليم'], ['damaged', 'تالف']].map(([key, label]) => <button key={key} type="button" aria-pressed={state[u.n] === key} onClick={() => setState((s) => ({ ...s, [u.n]: key }))}>{label}</button>)}
            </span>
          )}
        </div>
      ))}
      {!order.ready ? <p className="muted small">الطرد لسه مع المندوب. امسحه راجع للمخزن الأول.</p> : canEdit && <Button size="sm" loading={saving} disabled={!order.units.every((u) => state[u.n])} onClick={save}>حفظ الفحص</Button>}
    </li>
  );
}
