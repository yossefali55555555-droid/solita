import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, Card } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDate } from '../../utils/format.js';
import { ExchangeKindBadge, ExchangeStatusBadge, PairLines } from './ExchangeBits.jsx';
import { NewExchangeModal } from './NewExchangeModal.jsx';
import { KIND_LABELS, moneySentence } from './exchangeUi.js';

/** On the page of a delivered order: its exchanges, and the button that starts one. */
export function OrderExchangesCard({ order, canEdit }) {
  const toast = useToast();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useAsync(() => api.get(`/admin/orders/${order._id}/exchanges`), [order._id]);
  const [open, setOpen] = useState(false);

  return (
    <Card
      title="استبدال أو استرجاع"
      actions={canEdit && data?.canCreate && <Button size="sm" onClick={() => setOpen(true)}>سجّل استبدال أو استرجاع</Button>}
    >
      {loading && !data ? (
        <LoadingState />
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data.exchanges.length ? (
        <p className="muted">العميل ما طلبش استبدال ولا استرجاع للطلب ده.</p>
      ) : (
        <ul className="simple-list">
          {data.exchanges.map((x) => (
            <li key={x._id}>
              <div className="row-between">
                <span className="badge-stack">
                  <ExchangeKindBadge kind={x.kind} />
                  <ExchangeStatusBadge status={x.status} />
                  <span className="muted small">{formatDate(x.createdAt)}</span>
                </span>
                <Link className="btn btn--secondary btn--sm" to={`/admin/exchanges/${x._id}`}>افتح</Link>
              </div>
              <PairLines pairs={x.pairs} />
              <p className="small">{moneySentence(x)}</p>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <NewExchangeModal
          order={order}
          options={data}
          onClose={() => setOpen(false)}
          onCreated={(x) => {
            toast.success(`اتسجل ${KIND_LABELS[x.kind]}. الخطوة الجاية: اطبع الملصقات وعيّن مندوب.`);
            navigate(`/admin/exchanges/${x._id}`);
          }}
        />
      )}
    </Card>
  );
}
