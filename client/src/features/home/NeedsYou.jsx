import { Link, useOutletContext } from 'react-router-dom';
import { Card } from '../../components/ui.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatNumber } from '../../utils/format.js';
import { usePermissions } from '../auth/permissions.js';

const quietly = (allowed, path, query) => (allowed ? api.get(path, query) : Promise.resolve(null));

/** «محتاجك»: the work waiting on someone, first thing on the home page. */
export function NeedsYou({ stats }) {
  const perms = usePermissions();
  const missed = useAsync(() => quietly(perms.can('missedOrders'), '/admin/missed-orders', { limit: 1 }), [], { cacheKey: 'missed-count' });
  const storefront = useAsync(() => quietly(perms.can('storefront'), '/admin/storefront/summary'), [], { cacheKey: 'storefront-summary' });
  // The layout already reads these figures for the numbers next to the tabs.
  const counts = useOutletContext().navCounts;

  const { orders, sync, pendingReviews, cash, wrongItems, exchanges } = stats;
  // `count` is undefined when the user may not see that figure.
  const rows = [
    { section: 'reviews', title: 'مراجعة التسليم', hint: 'المندوب أكد التسليم ومستني الموافقة', count: pendingReviews, to: '/admin/reviews', action: 'راجع' },
    { section: 'warehouse', title: 'رفض ومرتجعات', hint: 'محاولات فشلت ومحتاجة قرار', count: orders?.failed, to: '/admin/returns', action: 'افتح' },
    { section: 'warehouse', title: 'اتبعت منتج غلط', hint: 'العميل رجّعه في تسليم جزء، راجع التجهيز', count: wrongItems, to: '/admin/returns#wrong', action: 'راجع' },
    { section: 'cash', title: 'فلوس لازم ترجع لعملاء', hint: 'طلبات مدفوعة أونلاين واتلغت أو رجع منها جزء', count: cash?.refundsDue, to: '/admin/cash?tab=refunds', action: 'شوف' },
    { section: 'warehouse', title: 'مرتجع محتاج معاينة', hint: 'رجع من استبدال أو استرجاع، شوف حالته', count: exchanges?.inspection, to: '/admin/returns#inspection', action: 'عاين' },
    { section: 'complaints', title: 'شكاوى مستنية رد', hint: 'عملاء مستنيين ردنا خلال 24 ساعة', count: counts.data?.counts?.complaints, to: '/admin/complaints', action: 'رد' },
    { section: 'orders', title: 'عملاء طالبين تعديل', hint: 'من صفحة التتبع، راجعها قبل الشحن', count: orders?.editRequests, to: '/admin/orders?editRequest=true', action: 'راجع' },
    { section: 'orders', title: 'طلبات استبدال واسترجاع', hint: 'عملاء بعتوها من الموقع ومستنيين رد', count: exchanges?.requests, to: '/admin/exchanges?tab=requests', action: 'رد' },
    { section: 'orders', title: 'استبدال مستني خطوة', hint: 'من غير مندوب، أو المحاولة ماتمتش', count: exchanges?.waiting, to: '/admin/exchanges', action: 'افتح' },
    { section: 'orders', title: 'طلبات من غير مندوب', hint: 'محتاجة تتعيّن', count: orders?.unassigned, to: '/admin/orders?courier=unassigned', action: 'عيّن' },
    { section: 'missedOrders', title: 'مشكلة وقت الطلب', hint: 'عملاء لسه ما اتواصلناش معاهم', count: missed.data?.counts?.open, to: '/admin/missed-orders', action: 'تواصل' },
    { section: 'storefront', title: 'سلات متروكة', hint: 'آخر 7 أيام ولسه ما اتواصلناش', count: storefront.data?.carts7d?.open, to: '/admin/abandoned-carts', action: 'تواصل' },
    { section: 'sync', title: 'أخطاء المزامنة', hint: 'تحديثات ما وصلتش EasyOrders', count: sync ? sync.failures + sync.webhookFailures : undefined, to: '/admin/sync', action: 'شوف' },
  ].filter((r) => perms.can(r.section) && r.count > 0);

  const loading = missed.loading || storefront.loading || counts.loading;
  const failed = missed.error || storefront.error || counts.error;

  return (
    <Card title="محتاجك">
      {rows.length > 0 && (
        <ul className="needs">
          {rows.map((r) => (
            <li key={r.to} className="needs__row">
              <span className="needs__count">{formatNumber(r.count)}</span>
              <span className="needs__text">
                <strong>{r.title}</strong>
                <span className="muted small">{r.hint}</span>
              </span>
              <Link className="btn btn--secondary" to={r.to}>
                {r.action}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {!rows.length && !loading && !failed && <p className="muted">مفيش حاجة مستنياك دلوقتي.</p>}
      {failed && <p className="muted small">تعذر تحميل جزء من القايمة، حدّث الصفحة.</p>}
    </Card>
  );
}
