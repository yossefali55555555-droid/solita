import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Card, PageHeader, Pagination } from '../../components/ui.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime, orderNumber } from '../../utils/format.js';
import { ExchangeKindBadge, ExchangeStatusBadge, PairLines, RequestStatusBadge } from '../../features/exchanges/ExchangeBits.jsx';
import { moneySentence, REASON_LABELS } from '../../features/exchanges/exchangeUi.js';

const TABS = [
  { value: 'requests', label: 'طلبات العملاء' },
  { value: 'active', label: 'شغالة' },
  { value: 'inspection', label: 'محتاجة معاينة' },
  { value: 'finished', label: 'خلصت' },
];
const EMPTY = { requests: 'مفيش طلبات من العملاء مستنية رد', answered: 'لسه مارديتش على أي طلب', active: 'مفيش استبدال ولا استرجاع شغال', inspection: 'مفيش حاجة محتاجة معاينة', finished: 'لسه مفيش حاجة خلصت' };

export function ExchangeRows({ items }) {
  return (
    <div className="table-wrap">
      <table className="table table--roomy">
        <thead>
          <tr><th>الطلب</th><th>العميل</th><th>الأحذية</th><th>الفلوس</th><th>المندوب</th><th>الحالة</th><th /></tr>
        </thead>
        <tbody>
          {items.map((x) => (
            <tr key={x._id}>
              <td className="mono"><Link to={`/admin/exchanges/${x._id}`}>{orderNumber(x.order)}</Link> {x.isTest && <Badge tone="demo">تجريبي</Badge>}</td>
              <td>
                <div>{x.order?.customer?.name}</div>
                <div className="muted small">{x.order?.customer?.government}</div>
              </td>
              <td><PairLines pairs={x.pairs} /></td>
              <td className="small">{moneySentence(x)}</td>
              <td>{x.courier?.name || <span className="muted">لسه من غير مندوب</span>}</td>
              <td>
                <div className="badge-stack">
                  <ExchangeKindBadge kind={x.kind} />
                  <ExchangeStatusBadge status={x.status} />
                  {x.stockTasks.some((t) => !t.doneAt) && <Badge tone="warning">عدّل المخزون على الموقع</Badge>}
                </div>
                <div className="muted small">{REASON_LABELS[x.reason]} · {formatDateTime(x.createdAt)}</div>
              </td>
              <td><Link className="btn btn--secondary btn--sm" to={`/admin/exchanges/${x._id}`}>افتح</Link></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Feature 2-4: what customers asked for on the site. */
function RequestRows({ items }) {
  return (
    <div className="table-wrap">
      <table className="table table--roomy">
        <thead>
          <tr><th>الطلب</th><th>العميل</th><th>الأحذية</th><th>السبب</th><th>الحالة</th><th /></tr>
        </thead>
        <tbody>
          {items.map((r) => (
            <tr key={r._id}>
              <td className="mono"><Link to={`/admin/exchanges/requests/${r._id}`}>{orderNumber(r.order)}</Link> {r.isTest && <Badge tone="demo">تجريبي</Badge>}</td>
              <td>
                <div>{r.order?.customer?.name}</div>
                <div className="muted small">{r.order?.customer?.government}</div>
              </td>
              <td><PairLines pairs={r.pairs} /></td>
              <td>
                <div>{REASON_LABELS[r.reason]}</div>
                <div className="muted small">{r.photos.length === 1 ? 'صورة واحدة' : `${r.photos.length} صور`}</div>
              </td>
              <td>
                <div className="badge-stack">
                  <ExchangeKindBadge kind={r.kind} />
                  <RequestStatusBadge status={r.status} />
                </div>
                <div className="muted small">{formatDateTime(r.createdAt)}</div>
              </td>
              <td><Link className={`btn btn--${r.status === 'pending' ? 'primary' : 'secondary'} btn--sm`} to={`/admin/exchanges/requests/${r._id}`}>{r.status === 'pending' ? 'راجع' : 'افتح'}</Link></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ExchangesPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.value === params.get('tab')) ? params.get('tab') : 'active';
  const page = params.get('page') || '1';
  const isRequests = tab === 'requests';
  const status = isRequests && params.get('status') === 'answered' ? 'answered' : 'pending';
  const { data, error, loading, reload } = useAsync(
    () => (isRequests ? api.get('/admin/exchange-requests', { status, page, limit: 20 }) : api.get('/admin/exchanges', { tab, page, limit: 20 })),
    [tab, status, page],
  );
  // The numbers on the tabs come with the exchanges list; the requests list has its own answer.
  const counts = useAsync(() => api.get('/admin/exchanges', { tab: 'active', limit: 1 }), [tab]).data?.counts;
  const rows = data?.items || [];
  // Right after changing the tab the old answer is still here: never draw it as the other kind of row.
  const Rows = isRequests ? RequestRows : ExchangeRows;
  const fits = rows.every((r) => Boolean(r.photos) === isRequests);
  return (
    <>
      <PageHeader title="استبدال واسترجاع" subtitle="طلبات العملاء من الموقع بتوصل هنا. ولو العميل كلّمك: افتح طلبه ودوس «سجّل استبدال أو استرجاع»." />
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.value} type="button" role="tab" aria-selected={tab === t.value} className={`tab ${tab === t.value ? 'tab--active' : ''}`} onClick={() => setParams({ tab: t.value })}>
            {t.label}
            {counts?.[t.value] ? <span className="tab__count">{counts[t.value]}</span> : null}
          </button>
        ))}
      </div>
      {isRequests && (
        <div className="badge-row requests-filter">
          {[['pending', 'مستنية رد'], ['answered', 'اترد عليها']].map(([value, text]) => (
            <button key={value} type="button" className={`size-chip ${status === value ? 'is-active' : ''}`} aria-pressed={status === value} onClick={() => setParams({ tab, status: value })}>{text}</button>
          ))}
        </div>
      )}
      <Card padded={false}>
        {error ? <ErrorState error={error} onRetry={reload} /> : !data || !fits || (loading && !rows.length) ? <LoadingState /> : !rows.length ? <EmptyState title={EMPTY[status === 'answered' ? 'answered' : tab]} /> : <Rows items={rows} />}
        <Pagination pagination={data?.pagination} onPage={(p) => setParams({ tab, ...(isRequests ? { status } : {}), page: String(p) })} />
      </Card>
    </>
  );
}
