import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { DeliveryStatusBadge, DemoBadge } from '../../components/StatusBadges.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { ExchangeKindBadge, ExchangeStatusBadge } from '../../features/exchanges/ExchangeBits.jsx';
import { courierMoney } from '../../features/exchanges/exchangeUi.js';
import { CourierEditCard, editUnseen } from '../../features/orders/CourierEditCard.jsx';
import { formatMoney, orderNumber } from '../../utils/format.js';

const TABS = [
  { value: 'active', label: 'للتوصيل' },
  { value: 'review', label: 'بانتظار المراجعة' },
  { value: 'completed', label: 'منتهية' },
];

export function CourierOrdersPage() {
  const [params, setParams] = useSearchParams();
  const { tip, refreshNotices } = useOutletContext() || {};
  const scope = params.get('scope') || 'active';
  const { data, error, loading, reload } = useAsync(async () => {
    const [orders, exchanges] = await Promise.all([api.get('/courier/orders', { scope }), api.get('/courier/exchanges', { scope })]);
    const add = (key) => (orders.counts?.[key] || 0) + (exchanges.counts?.[key] || 0);
    return { ...orders, exchanges: exchanges.items, counts: { ...orders.counts, active: add('active'), review: add('review'), completed: add('completed') } };
  }, [scope]);

  return (
    <>
      {tip && <div className="alert alert--info"><strong>نصيحة:</strong> {tip}</div>}
      <div className="seg" role="tablist" aria-label="تصنيف الطلبات">
        {TABS.map((t) => (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={scope === t.value}
            className={`seg__btn ${scope === t.value ? 'is-active' : ''}`}
            onClick={() => setParams({ scope: t.value }, { replace: true })}
          >
            {t.label}
            {data?.counts?.[t.value] ? <span className="seg__count">{data.counts[t.value]}</span> : null}
          </button>
        ))}
      </div>

      {loading && !data ? (
        <LoadingState />
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data.items.length && !data.exchanges.length ? (
        <EmptyState
          title={scope === 'active' ? 'لا توجد طلبات للتوصيل حالياً' : 'لا توجد طلبات'}
          description={scope === 'active' ? 'سيظهر هنا أي طلب يعيّنه لك المشرف.' : undefined}
        />
      ) : (
        <>
        {data.items.filter(editUnseen).map((o) => <CourierEditCard key={o._id} order={o} onSeen={() => { reload({ silent: true }); refreshNotices?.(); }} />)}
        <ul className="order-cards">
          {data.exchanges.map((x) => (
            <li key={x._id}>
              <Link to={`/courier/exchanges/${x._id}`} className="order-card order-card--exchange">
                <div className="order-card__top">
                  <span className="mono order-card__id">{orderNumber(x.order)}</span>
                  <span className="badge-stack">
                    <ExchangeKindBadge kind={x.kind} />
                    <ExchangeStatusBadge status={x.status} />
                  </span>
                </div>
                <div className="order-card__name">{x.order?.customer?.name}</div>
                <div className="order-card__addr">
                  {x.order?.customer?.government} — {x.order?.customer?.address}
                </div>
                <div className="order-card__bottom">
                  <strong className={x.amount < 0 ? 'text-danger' : ''}>{courierMoney(x.amount)}</strong>
                </div>
              </Link>
            </li>
          ))}
          {data.items.map((o) => (
            <li key={o._id}>
              <Link to={`/courier/orders/${o._id}`} className="order-card">
                <div className="order-card__top">
                  <span className="mono order-card__id">{orderNumber(o)}</span>
                  <DeliveryStatusBadge status={o.deliveryStatus} compact />
                </div>
                <div className="order-card__name">{o.customer?.name}</div>
                <div className="order-card__addr">
                  {o.customer?.government} — {o.customer?.address}
                </div>
                <div className="order-card__bottom">
                  <strong>{formatMoney(o.totalAmount)}</strong>
                  <span className="muted">{o.cod?.expectedAmount > 0 ? `تحصيل ${formatMoney(o.cod.expectedAmount)}` : o.paymentMethod}</span>
                  <DemoBadge show={o.isDemo} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
        </>
      )}
    </>
  );
}
