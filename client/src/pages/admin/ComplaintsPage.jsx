import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Card, PageHeader, Pagination, StatCard } from '../../components/ui.jsx';
import { SwitchCard } from '../../components/SwitchCard.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { usePermissions } from '../../features/auth/permissions.js';
import { NewComplaintDialog } from '../../features/complaints/NewComplaintDialog.jsx';
import { TYPES } from '../../features/complaints/complaintText.js';
import { ComplaintRows } from '../../features/complaints/complaintUi.jsx';
import { Distribution } from '../../features/ratings/RatingSummary.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';

const TABS = [
  ['open', 'المفتوحة', 'لا توجد شكاوى مفتوحة'],
  ['new', 'بلا مسؤول', 'كل الشكاوى لها مسؤول'],
  ['mine', 'المسندة إليّ', 'لا شيء مسند إليك'],
  ['waiting', 'بانتظار العميل', 'لا توجد شكاوى بانتظار رد العميل'],
  ['late', 'المتأخرة', 'لا توجد شكاوى متأخرة'],
  ['closed', 'المنتهية', 'لا توجد شكاوى منتهية'],
  ['ideas', 'المقترحات', 'لا توجد مقترحات'],
];

const SWITCHES = [['customerPage', 'استقبال الشكاوى من الموقع', 'تفتح صفحة «الشكاوى والمقترحات» للعملاء، ويظهر رابطها في رسائل الشكاوى وصفحة التقييم.']];

const fixed = (v, unit) => (v === null ? '—' : `${v.toFixed(1)} ${unit}`);

/** The owner's figures (trials are not counted) and the switch of the customer's page. */
function Figures() {
  const [days, setDays] = useState('30');
  const { data, error, reload } = useAsync(() => api.get('/admin/complaints/stats', { days }), [days]);
  return (
    <>
      <Card
        title="الأرقام"
        actions={
          <select className="input" aria-label="المدة" value={days} onChange={(e) => setDays(e.target.value)}>
            {[['7', 'آخر 7 أيام'], ['30', 'آخر 30 يومًا'], ['90', 'آخر 3 أشهر'], ['365', 'آخر سنة']].map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
        }
      >
        {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <LoadingState /> : (
          <>
            <div className="stats-grid stats-grid--compact">
              <StatCard label="شكاوى" value={data.complaints} hint={`${data.solved} تم حلها`} />
              <StatCard label="مقترحات" value={data.ideas} />
              <StatCard label="متوسط أول رد" value={fixed(data.replyHours, 'ساعة')} hint="الهدف 24 ساعة" />
              <StatCard label="متوسط الحل" value={fixed(data.solveDays, 'يوم')} hint="الهدف 3 أيام عمل" />
              <StatCard label="أُعيد فتحها" value={data.reopened} tone={data.reopened ? 'warning' : 'neutral'} />
              <StatCard label="تقييم الحل" value={fixed(data.stars, 'من 5')} />
            </div>
            {data.complaints > 0 && (
              <div className="spread-grid">
                <Distribution title="أنواع الشكاوى" rows={data.byType.map((t) => ({ key: t.key, text: t.label, tone: 'warning', count: t.count }))} />
                <Distribution title="وصلتنا عن طريق" rows={data.bySource.map((t) => ({ key: t.key, text: t.label, tone: 'success', count: t.count }))} />
              </div>
            )}
          </>
        )}
      </Card>
      {data && <SwitchCard url="/admin/complaints/settings" switches={SWITCHES} settings={data.settings} note="مع الإيقاف يبقى بإمكان العميل متابعة شكوى سابقة، وتعمل التجربة برقم طلب تجريبي ورقم هاتفه." onChanged={() => reload({ silent: true })} />}
    </>
  );
}

export function ComplaintsPage() {
  const perms = usePermissions();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState(params.get('q') || '');
  const [tab, , empty] = TABS.find(([key]) => key === params.get('tab')) || TABS[0];
  const type = params.get('type') || '';
  const q = params.get('q') || '';
  const page = params.get('page') || '1';
  const { data, error, loading, reload } = useAsync(() => api.get('/admin/complaints', { tab: q ? 'all' : tab, type, q, page, limit: 20 }), [tab, type, q, page]);
  const go = (next) => setParams(Object.fromEntries(Object.entries({ tab, type, q, ...next }).filter(([, v]) => v)));
  const types = tab === 'ideas' ? TYPES.idea : TYPES.complaint;

  return (
    <>
      <PageHeader title="الشكاوى والمقترحات" subtitle="العميل موعود بالرد خلال 48 ساعة، وهدفنا 24 ساعة." actions={perms.can('complaints', 'edit') && <Button onClick={() => setOpen(true)}>تسجيل لعميل</Button>} />
      <div className="tabs" role="tablist">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={!q && tab === key} className={`tab ${!q && tab === key ? 'tab--active' : ''}`} onClick={() => { setSearch(''); setParams({ tab: key }); }}>
            {label}
            {data?.counts?.[key] ? <span className="tab__count">{data.counts[key]}</span> : null}
          </button>
        ))}
      </div>
      <form className="inline-form" onSubmit={(e) => { e.preventDefault(); go({ q: search.trim(), type: '', page: '' }); }}>
        <input className="input" type="search" aria-label="بحث" maxLength={60} placeholder={perms.field('customerPhone') ? 'رقم الشكوى أو الاسم أو الهاتف' : 'رقم الشكوى أو الاسم'} value={search} onChange={(e) => setSearch(e.target.value)} />
        <Button type="submit" variant="secondary">بحث</Button>
        {!q && (
          <select className="input" aria-label="النوع" value={type} onChange={(e) => go({ type: e.target.value, page: '' })}>
            <option value="">كل الأنواع</option>
            {Object.entries(types).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        )}
      </form>
      <Card padded={false}>
        {error ? <ErrorState error={error} onRetry={reload} /> : !data || (loading && !data.items.length) ? <LoadingState /> : !data.items.length ? <EmptyState title={q ? 'لا توجد نتائج' : empty} /> : <ComplaintRows items={data.items} />}
        <Pagination pagination={data?.pagination} onPage={(p) => go({ page: String(p) })} />
      </Card>
      {perms.isAdmin && <Figures />}
      {open && <NewComplaintDialog onClose={() => setOpen(false)} onCreated={() => reload({ silent: true })} />}
    </>
  );
}
