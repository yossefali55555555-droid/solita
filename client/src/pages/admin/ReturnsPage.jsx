import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Card, PageHeader, Pagination } from '../../components/ui.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { DeliveryStatusBadge, DemoBadge, OrderSyncBadge, SourceStatusBadge } from '../../components/StatusBadges.jsx';
import { ConfirmReturnModal } from '../../components/ConfirmReturnModal.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { FAILURE_REASON_LABELS, label } from '../../utils/labels.js';
import { formatDateTime, formatMoney, orderNumber } from '../../utils/format.js';
import { useAction } from '../../hooks/useAsync.js';
import { usePermissions } from '../../features/auth/permissions.js';
import { QrScanner } from '../../features/labels/QrScanner.jsx';
import { useToast } from '../../components/Toast.jsx';
import { ExchangeKindBadge, PairLines } from '../../features/exchanges/ExchangeBits.jsx';
import { StockCheckCard } from '../../features/stock/StockCheckCard.jsx';
import { WrongItemsCard } from '../../features/cash/WrongItemsCard.jsx';

const SCAN_TONE = { ok: 'success', mine: 'info', block: 'danger' };

function parcelsBack(o) {
  const parcels = o.parcels || [];
  if (!o.labels?.printedAt || !parcels.length) return null;
  const out = parcels.filter((p) => p.pickedUpAt).length;
  const back = parcels.filter((p) => p.warehouseAt).length;
  return { out, back, total: parcels.length };
}

/** Scan returned parcels back into the warehouse. */
function WarehouseScan({ onScanned }) {
  const [result, setResult] = useState(null);
  const [scan, scanning] = useAction(async (code) => {
    try {
      const res = await api.post('/admin/returns/scan', { code });
      setResult(res);
      if (res.kind === 'ok') onScanned();
    } catch (err) {
      setResult({ kind: 'block', message: err.message });
    }
  });
  return (
    <Card title="استلام مرتجع في المخزن">
      <p className="muted">امسح QR الطرد المرتجع عند وصوله، أو اكتب الكود. الطرد يتسجل "وصل المخزن".</p>
      <QrScanner onCode={scan} busy={scanning} autoStart={false} compact />
      {result && (
        <div className={`alert alert--${SCAN_TONE[result.kind] || 'info'}`} role="status">
          <strong>{result.message}</strong>
          {result.order && (
            <div className="small">
              طلب <span className="mono" dir="ltr">{result.order.number}</span>
              {result.order.customer ? ` — ${result.order.customer}` : ''}
              {result.order.courier ? ` · المندوب: ${result.order.courier}` : ''} · في المخزن {result.order.parcels.inWarehouse} من{' '}
              {result.order.parcels.total}
              {result.order.exchangeId && <> · <Link className="link" to={`/admin/exchanges/${result.order.exchangeId}`}>افتح الاستبدال</Link></>}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

/** Feature 2-3: old shoes back from an exchange or a return, waiting for the warehouse to check them. */
function InspectionCard({ version }) {
  const { data } = useAsync(() => api.get('/admin/exchanges', { tab: 'inspection', limit: 100 }), [version]);
  if (!data?.items.length) return null;
  return (
    <Card title={`محتاج معاينة (${data.pagination.total})`}>
      <ul className="simple-list" id="inspection">
        {data.items.map((x) => (
          <li key={x._id} className="row-between">
            <span>
              <strong className="mono">{orderNumber(x.order)}</strong> <ExchangeKindBadge kind={x.kind} />
              <PairLines pairs={x.pairs} />
            </span>
            <Link className="btn btn--primary btn--sm" to={`/admin/exchanges/${x._id}`}>عاين</Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const TABS = [
  { value: 'pending', label: 'بانتظار المراجعة' },
  { value: 'returned', label: 'مرتجعات معتمدة' },
];

/** Feature 2: «رسوم الغياب» — the customer confirmed and was not there; the owner approves the extra shipping. */
function NoShowFeeButton({ order, onDone }) {
  const toast = useToast();
  const applied = order.amountAdjustments?.some((a) => a.key === `no_show:${order.lastAttempt?._id}`);
  const [apply, applying] = useAction(async () => {
    try {
      const res = await api.post(`/admin/orders/${order._id}/no-show-fee`);
      toast.success(`اتضافت رسوم الغياب (+${formatMoney(res.fee)}). اطبع بوليصة جديدة قبل المحاولة الجاية.`);
      onDone();
    } catch (err) {
      toast.error(err.message);
    }
  });
  if (order.lastAttempt?.reason !== 'no_show_after_confirmation') return null;
  if (applied) return <span className="muted small">رسوم الغياب اتطبقت</span>;
  return (
    <Button size="sm" variant="secondary" loading={applying} onClick={apply}>
      تطبيق رسوم الغياب
    </Button>
  );
}

export function ReturnsPage() {
  const perms = usePermissions();
  const canEdit = perms.can('warehouse', 'edit');
  const [params, setParams] = useSearchParams();
  const status = params.get('status') || 'pending';
  const page = params.get('page') || '1';
  const [selected, setSelected] = useState(null);
  const [scans, setScans] = useState(0);
  const { data, error, loading, reload } = useAsync(
    () => api.get('/admin/returns', { status, page, limit: 20 }),
    [status, page],
    { cacheKey: `returns:${status}:${page}` },
  );

  return (
    <>
      <PageHeader
        title="مراجعة الرفض والمرتجعات"
        subtitle="الطلبات التي لم يتمكن المندوب من تسليمها (رفض الاستلام، لم يدفع، لم يرد...). عند اعتماد المرتجع تتحدث حالة EasyOrders تلقائياً."
      />
      {canEdit && (
        <WarehouseScan
          onScanned={() => {
            reload({ silent: true });
            setScans((n) => n + 1);
          }}
        />
      )}
      <InspectionCard version={scans} />
      <StockCheckCard version={scans} canEdit={canEdit} />
      <WrongItemsCard canEdit={canEdit} />
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={status === t.value}
            className={`tab ${status === t.value ? 'tab--active' : ''}`}
            onClick={() => setParams({ status: t.value })}
          >
            {t.label}
          </button>
        ))}
      </div>
      <Card padded={false}>
        {loading && !data ? (
          <LoadingState />
        ) : error ? (
          <ErrorState error={error} onRetry={reload} />
        ) : !data.items.length ? (
          <EmptyState title={status === 'pending' ? 'لا توجد طلبات مرفوضة بانتظار المراجعة' : 'لا توجد مرتجعات'} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>الطلب</th>
                  <th>العميل</th>
                  <th>المبلغ</th>
                  <th>المندوب</th>
                  <th>السبب</th>
                  <th>الوقت</th>
                  <th>في المخزن</th>
                  <th>الحالات</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.items.map((o) => (
                  <tr key={o._id}>
                    <td className="mono">
                      <Link className="link" to={`/admin/orders/${o._id}`}>
                        {orderNumber(o)}
                      </Link>{' '}
                      <DemoBadge show={o.isDemo} />
                    </td>
                    <td>
                      <div>{o.customer?.name}</div>
                      <div className="muted mono small" dir="ltr">{o.customer?.phone}</div>
                    </td>
                    <td className="nowrap">{formatMoney(o.totalAmount, o.currency)}</td>
                    <td>{o.lastAttempt?.courier?.name || o.assignedTo?.name || '—'}</td>
                    <td>
                      {status === 'returned' ? (
                        <>
                          <div>{o.returnInfo?.reason || '—'}</div>
                          <div className="muted small">اعتمده: {o.returnInfo?.by?.name || '—'}</div>
                        </>
                      ) : (
                        <>
                          <div>{label(FAILURE_REASON_LABELS, o.lastAttempt?.reason)}</div>
                          {o.lastAttempt?.note && <div className="muted small">{o.lastAttempt.note}</div>}
                        </>
                      )}
                    </td>
                    <td className="nowrap muted">
                      {formatDateTime(status === 'returned' ? o.returnInfo?.at : o.lastAttempt?.at || o.updatedAt)}
                    </td>
                    <td className="nowrap">
                      {(() => {
                        const b = parcelsBack(o);
                        if (!b) return <span className="muted">—</span>;
                        if (!b.out) return <span className="muted">لم يخرج</span>;
                        return <span className={b.back >= b.out ? 'text-success' : 'text-warning'}>{b.back} من {b.out}</span>;
                      })()}
                    </td>
                    <td>
                      <div className="badge-stack">
                        <DeliveryStatusBadge status={o.deliveryStatus} />
                        <SourceStatusBadge status={o.sourceStatus} />
                        {o.sync?.state && o.sync.state !== 'none' && <OrderSyncBadge state={o.sync.state} />}
                      </div>
                    </td>
                    <td>
                      {status === 'pending' ? (
                        <div className="action-list">
                          {canEdit && (
                            <Button size="sm" variant="danger" onClick={() => setSelected(o)}>
                              تأكيد المرتجع
                            </Button>
                          )}
                          {canEdit && perms.isAdmin && <NoShowFeeButton order={o} onDone={() => reload({ silent: true })} />}
                          <Link className="btn btn--secondary btn--sm" to={`/admin/orders/${o._id}`}>
                            إعادة المحاولة
                          </Link>
                        </div>
                      ) : (
                        <Link className="btn btn--secondary btn--sm" to={`/admin/orders/${o._id}`}>
                          عرض
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination pagination={data?.pagination} onPage={(p) => setParams({ status, page: String(p) })} />
      </Card>
      {selected && (
        <ConfirmReturnModal
          order={selected}
          lastAttempt={selected.lastAttempt}
          onClose={() => setSelected(null)}
          onDone={() => {
            setSelected(null);
            reload({ silent: true });
          }}
        />
      )}
    </>
  );
}
