import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, PageHeader, Pagination, StatCard } from '../../components/ui.jsx';
import { PageTabs } from '../../components/PageTabs.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { usePermissions } from '../../features/auth/permissions.js';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDate, formatDateTime, orderNumber } from '../../utils/format.js';
import { RatingAnswers, ScoreLine } from '../../features/ratings/RatingBits.jsx';
import { AllDistributions, CourierReasons, CourierStats } from '../../features/ratings/RatingSummary.jsx';

const PERIODS = [['7', 'آخر 7 أيام'], ['30', 'آخر 30 يومًا'], ['90', 'آخر 3 أشهر'], ['365', 'آخر سنة']];
const SWITCHES = [
  ['customerRatings', 'تقييم العملاء', 'يظهر زر الإرسال داخل الطلب، والرابط في بريد «تم التسليم».'],
  ['courierScores', 'تقييم المندوبين للعملاء', 'يُطلب من المندوب بعد كل زيارة يقابل فيها العميل، قبل الطلب التالي.'],
];

/** The owner's two switches. Test orders work even while they are off. */
function Switches({ settings, onChanged }) {
  const toast = useToast();
  const [set, saving] = useAction(async (key, on) => {
    try {
      await api.patch('/admin/ratings/settings', { [key]: on });
      toast.success(on ? 'تم التشغيل' : 'تم الإيقاف');
      onChanged();
    } catch (err) {
      toast.error(err.message);
    }
  });
  return (
    <Card title="التشغيل">
      <ul className="simple-list">
        {SWITCHES.map(([key, title, hint]) => (
          <li key={key}>
            <div className="row-between">
              <span><strong>{title}</strong> <Badge tone={settings[key] ? 'success' : 'muted'}>{settings[key] ? 'يعمل' : 'متوقف'}</Badge></span>
              <Button size="sm" variant={settings[key] ? 'secondary' : 'primary'} disabled={saving} onClick={() => set(key, !settings[key])} aria-label={`${settings[key] ? 'إيقاف' : 'تشغيل'} ${title}`}>{settings[key] ? 'إيقاف' : 'تشغيل'}</Button>
            </div>
            <div className="muted small">{hint}</div>
          </li>
        ))}
      </ul>
      <p className="muted small">الطلبات التجريبية تعمل حتى مع الإيقاف، لتتمكن من التجربة أولًا.</p>
    </Card>
  );
}

/** Feature 3: everything customers and couriers said, for whoever may open the couriers' pages. */
export function RatingsPage() {
  const perms = usePermissions();
  const [params, setParams] = useSearchParams();
  const days = params.get('days') || '30';
  const courier = params.get('courier') || '';
  const test = params.get('test') === 'only' ? 'only' : '';
  const page = params.get('page') || '1';
  const { data, error, loading, reload } = useAsync(() => api.get('/admin/ratings', { days, courier, test, page, limit: 20 }), [days, courier, test, page]);
  const couriers = useAsync(() => api.get('/admin/couriers-brief'), []);
  const set = (key, value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.delete('page');
    setParams(next, { replace: true });
  };
  const refresh = () => reload({ silent: true });
  const orderLink = (o) => (perms.can('orders') ? <Link className="link mono" to={`/admin/orders/${o?._id}`}>{orderNumber(o)}</Link> : <span className="mono">{orderNumber(o)}</span>);

  return (
    <>
      <PageHeader title="التقييمات" subtitle="آراء العملاء في التجربة، وتقييم المندوبين للعملاء." />
      <div className="inline-form">
        <select className="input" aria-label="المدة" value={days} onChange={(e) => set('days', e.target.value)}>{PERIODS.map(([v, text]) => <option key={v} value={v}>{text}</option>)}</select>
        <select className="input" aria-label="المندوب" value={courier} onChange={(e) => set('courier', e.target.value)}>
          <option value="">كل المندوبين</option>
          {couriers.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <label className="checkbox"><input type="checkbox" checked={test === 'only'} onChange={(e) => set('test', e.target.checked ? 'only' : '')} /><span>عرض الطلبات التجريبية فقط</span></label>
      </div>
      {loading && !data ? <LoadingState /> : error ? <ErrorState error={error} onRetry={reload} /> : (
        <>
          {perms.isAdmin && <Switches settings={data.settings} onChanged={refresh} />}
          <div className="stats-grid">
            <StatCard label="تقييمات العملاء" value={data.summary.count} />
            <StatCard label="متوسط التجربة" value={data.summary.overall.average === null ? '—' : `${data.summary.overall.average} من 5`} />
            <StatCard label="لم يُقيّموا بعد" value={data.unrated.count} />
          </div>
          <PageTabs
            label="التقييمات"
            tabs={[
              { key: 'summary', label: 'الملخص', content: <Card title="توزيع الإجابات"><CourierStats summary={data.summary} /><CourierReasons summary={data.summary} /><AllDistributions summary={data.summary} /></Card> },
              { key: 'latest', label: 'آخر التقييمات', content: !data.items.length ? <Card><EmptyState title="لا توجد تقييمات في هذه المدة" /></Card> : (
                <>
                  {data.items.map((r) => (
                    <Card key={r._id} title={<>الطلب {orderLink(r.order)} <span className="muted small">{r.order?.customer?.name} · {formatDateTime(r.answeredAt)}</span></>}>
                      {r.bothBad && <div className="alert alert--warning">كل طرف قيّم الآخر تقييمًا سيئًا في هذا الطلب. افتح الطلب لترى التقييمين معًا.</div>}
                      <RatingAnswers rating={r} canCorrect={perms.isAdmin} onChanged={refresh} />
                    </Card>
                  ))}
                  <Pagination pagination={data.pagination} onPage={(p) => set('page', String(p))} />
                </>
              ) },
              data.scores && { key: 'scores', label: 'تقييم المندوبين للعملاء', content: (
                <Card title="آخر 50 تقييمًا من المندوبين">
                  {!data.scores.length ? <EmptyState title="لا توجد تقييمات في هذه المدة" /> : (
                    <ul className="simple-list">{data.scores.map((s) => <ScoreLine key={s._id} score={s} canCorrect={perms.isAdmin} onChanged={refresh}>{orderLink(s.order)} · {s.order?.customer?.name} · </ScoreLine>)}</ul>
                  )}
                </Card>
              ) },
              { key: 'unrated', label: `لم يُقيّموا (${data.unrated.count})`, content: (
                <Card title="طلبات سُلّمت ولم يُقيّمها العميل">
                  {!data.unrated.items.length ? <EmptyState title="لا توجد طلبات" /> : (
                    <div className="table-wrap">
                      <table className="table">
                        <thead><tr><th>الطلب</th><th>العميل</th><th>التسليم</th><th>الرابط</th></tr></thead>
                        <tbody>
                          {data.unrated.items.map((o) => (
                            <tr key={o._id}>
                              <td>{orderLink(o)}</td>
                              <td>{o.customer?.name}</td>
                              <td className="nowrap">{formatDate(o.deliveredAt)}</td>
                              <td>{o.sentAt ? `أُرسل عبر واتساب ${formatDate(o.sentAt)}` : o.emailedAt ? `أُرسل بالبريد ${formatDate(o.emailedAt)}` : <span className="muted">لم يُرسل</span>}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {data.unrated.count > data.unrated.items.length && <p className="muted small">يظهر أحدث {data.unrated.items.length} طلبًا فقط.</p>}
                    </div>
                  )}
                </Card>
              ) },
            ]}
          />
        </>
      )}
    </>
  );
}
