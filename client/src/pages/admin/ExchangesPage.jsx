import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Card, PageHeader, Pagination } from '../../components/ui.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime, orderNumber } from '../../utils/format.js';
import { ExchangeKindBadge, ExchangeStatusBadge, PairLines } from '../../features/exchanges/ExchangeBits.jsx';
import { moneySentence, REASON_LABELS } from '../../features/exchanges/exchangeUi.js';

const TABS = [
  { value: 'active', label: 'شغالة' },
  { value: 'inspection', label: 'محتاجة معاينة' },
  { value: 'finished', label: 'خلصت' },
];
const EMPTY = { active: 'مفيش استبدال ولا استرجاع شغال', inspection: 'مفيش حاجة محتاجة معاينة', finished: 'لسه مفيش حاجة خلصت' };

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
              <td className="mono">{orderNumber(x.order)} {x.isTest && <Badge tone="demo">تجريبي</Badge>}</td>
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

export function ExchangesPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.value === params.get('tab')) ? params.get('tab') : 'active';
  const page = params.get('page') || '1';
  const { data, error, loading, reload } = useAsync(() => api.get('/admin/exchanges', { tab, page, limit: 20 }), [tab, page]);
  return (
    <>
      <PageHeader title="استبدال واسترجاع" subtitle="عشان تبدأ واحد جديد: افتح الطلب المتسلّم ودوس «سجّل استبدال أو استرجاع»." />
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.value} type="button" role="tab" aria-selected={tab === t.value} className={`tab ${tab === t.value ? 'tab--active' : ''}`} onClick={() => setParams({ tab: t.value })}>
            {t.label}
            {data?.counts?.[t.value] ? <span className="tab__count">{data.counts[t.value]}</span> : null}
          </button>
        ))}
      </div>
      <Card padded={false}>
        {loading && !data ? <LoadingState /> : error ? <ErrorState error={error} onRetry={reload} /> : !data.items.length ? <EmptyState title={EMPTY[tab]} /> : <ExchangeRows items={data.items} />}
        <Pagination pagination={data?.pagination} onPage={(p) => setParams({ tab, page: String(p) })} />
      </Card>
    </>
  );
}
