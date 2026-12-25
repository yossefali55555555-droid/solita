import { usePermissions } from '../../features/auth/permissions.js';
import { PageTabs } from '../../components/PageTabs.jsx';
import { NeedsYou } from '../../features/home/NeedsYou.jsx';
import { Badge, Card, PageHeader, StatCard } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatMoney, formatNumber } from '../../utils/format.js';
import { VisitorBehaviourCard } from '../../features/storefront/VisitorBehaviourCard.jsx';

function ReadinessRow({ ok, label, hint }) {
  return (
    <li className="readiness__row">
      <Badge tone={ok ? 'success' : 'warning'}>{ok ? 'مُهيأ' : 'غير مُهيأ'}</Badge>
      <span>{label}</span>
      {!ok && hint && <span className="muted readiness__hint">{hint}</span>}
    </li>
  );
}

export function OverviewPage() {
  const perms = usePermissions();
  const { data, error, loading, reload } = useAsync(() => api.get('/admin/overview'), [], { cacheKey: 'overview' });

  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const { stats, system } = data;
  const o = stats.orders;
  const sync = stats.sync;

  return (
    <>
      <PageHeader title="الرئيسية" subtitle="الشغل المستنيك الأول، وبعده الأرقام" />
      <NeedsYou stats={stats} />
      <PageTabs
        label="الأرقام"
        tabs={[
          (o || sync || stats.pendingReviews !== undefined) && { key: 'orders', label: 'الطلبات والمراجعات', content: <>
      {(o || sync || stats.pendingReviews !== undefined) && <div className="stats-grid">
        {o && <StatCard label="إجمالي الطلبات" value={formatNumber(o.total)} to="/admin/orders" />}
        {o && <StatCard label="طلبات جديدة" value={formatNumber(o.new)} to="/admin/orders?deliveryStatus=new" />}
        {o && <StatCard label="غير معيّنة لمندوب" value={formatNumber(o.unassigned)} tone="warning" to="/admin/orders?courier=unassigned" />}
        {o && <StatCard label="معيّنة لمندوب" value={formatNumber(o.assigned)} tone="info" to="/admin/orders?deliveryStatus=assigned" />}
        {o && <StatCard label="خرجت للتوصيل" value={formatNumber(o.outForDelivery)} tone="indigo" to="/admin/orders?deliveryStatus=out_for_delivery" />}
        {stats.pendingReviews !== undefined && <StatCard label="بانتظار مراجعة التسليم" value={formatNumber(stats.pendingReviews)} tone="warning" to="/admin/reviews" />}
        {o && <StatCard label="تسليمات معتمدة" value={formatNumber(o.delivered)} tone="success" to="/admin/orders?deliveryStatus=delivered" />}
        {o && <StatCard label="رفض / فشل بانتظار المراجعة" value={formatNumber(o.failed)} tone="danger" to="/admin/returns" />}
        {o && <StatCard label="مرتجعات معتمدة" value={formatNumber(o.returned ?? 0)} tone="warning" to="/admin/returns?status=returned" />}
        {o && <StatCard label="طلبات ملغاة" value={formatNumber(o.cancelled)} to="/admin/orders?deliveryStatus=cancelled" />}
        {sync && (
          <StatCard
            label="أخطاء المزامنة"
            value={formatNumber(sync.failures + sync.webhookFailures)}
            tone={sync.failures + sync.webhookFailures ? 'danger' : 'neutral'}
            to="/admin/sync"
          />
        )}
      </div>}
          </> },
          stats.cash && { key: 'cash', label: 'النقدية', content: <>
      {stats.cash && <div className="stats-grid">
        <StatCard label="النقدية المتوقعة من التسليمات المعتمدة" value={formatMoney(stats.cash.expected)} to="/admin/cash" />
        <StatCard label="النقدية المُسلّمة للإدارة" value={formatMoney(stats.cash.handedOver)} tone="info" to="/admin/cash" />
        <StatCard label="المبالغ المتحقق منها" value={formatMoney(stats.cash.verified)} tone="success" to="/admin/cash" />
        <StatCard label="المتبقي دون تسوية" value={formatMoney(stats.cash.outstanding)} tone="warning" to="/admin/cash" />
      </div>}
          </> },
          perms.can('storefront') && { key: 'visitors', label: 'سلوك الزوار', content: <VisitorBehaviourCard showLink /> },
          system && { key: 'system', label: 'جاهزية التكامل', content: <>
      {system && <Card title="جاهزية التكامل">
        <ul className="readiness">
          <ReadinessRow ok={!system.mockMode} label="قاعدة البيانات الحقيقية (MongoDB Atlas)" hint="الوضع التجريبي مفعل" />
          <ReadinessRow ok={system.easyOrders.apiConfigured} label="مفتاح EasyOrders API" hint="أضف EASYORDERS_API_KEY" />
          <ReadinessRow ok={system.easyOrders.webhooksConfigured} label="سر Webhook من EasyOrders" hint="أضف EASYORDERS_WEBHOOK_SECRET" />
          <ReadinessRow ok={system.cronConfigured} label="المعالجة الدورية (Cron)" hint="أضف CRON_SECRET" />
          <ReadinessRow ok={!system.sessionSecretEphemeral} label="SESSION_SECRET ثابت" hint="أضف SESSION_SECRET" />
        </ul>
      </Card>}
          </> },
        ]}
      />
    </>
  );
}
