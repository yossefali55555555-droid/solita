import { Link } from 'react-router-dom';
import { api } from '../../services/api.js';
import { useToast } from '../../components/Toast.jsx';
import { Button } from '../../components/ui.jsx';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { formatDateTime } from '../../utils/format.js';
import { refreshNavCounts } from './sections.js';

const HOUR = 3_600_000;
const again = (every) => (!every ? '' : every >= 24 * HOUR ? ' · يتكرر كل يوم' : every >= HOUR ? ' · يتكرر كل ساعة' : ` · يتكرر كل ${every / 60_000} دقيقة`);

/** Something he has to do: it stays here until it is done. */
function MustRow({ n, onClose, onClosed }) {
  const toast = useToast();
  const [seen, saving] = useAction(async () => {
    try {
      await api.post(`/auth/notifications/${n._id}/seen`);
      onClosed();
    } catch (err) {
      toast.error(err.message);
    }
  });
  return (
    <div className="menu__must">
      <strong>{n.message}</strong>
      <span className="muted small">{formatDateTime(n.createdAt)}{again(n.every)}</span>
      <span className="btn-row">
        {n.url && <Link className="btn btn--secondary btn--sm" to={n.url} onClick={onClose}>افتح</Link>}
        {n.canClose && <Button size="sm" variant="secondary" loading={saving} onClick={seen}>كلّمت المندوب</Button>}
      </span>
    </div>
  );
}

/** What the bell opens. Opening it reads the ordinary lines; what must be done stays on top. */
export function BellMenu({ onClose }) {
  const { data, error, reload } = useAsync(async () => {
    const res = await api.get('/auth/notifications');
    if (res.items.some((n) => !n.readAt)) {
      await api.post('/auth/notifications/read');
      refreshNavCounts();
    }
    return res;
  }, []);
  const onClosed = () => {
    reload({ silent: true });
    refreshNavCounts();
  };
  const must = data?.must || [];
  return (
    <div className="menu menu--settings menu--bell" role="region" aria-label="التنبيهات">
      <div className="row-between">
        <strong className="menu__title">التنبيهات</strong>
        <Link className="link small menu__title" to="/admin/notifications" onClick={onClose}>إشعاراتي</Link>
      </div>
      {error ? (
        <p className="menu__note muted">{error.message}</p>
      ) : !data ? (
        <p className="menu__note muted">جاري التحميل...</p>
      ) : (
        <>
          {must.length > 0 && <span className="menu__title">{`مطلوب منك (${must.length})`}</span>}
          {must.map((n) => <MustRow key={n._id} n={n} onClose={onClose} onClosed={onClosed} />)}
          {must.length > 0 && data.items.length > 0 && <span className="menu__title">باقي التنبيهات</span>}
          {!must.length && !data.items.length && <p className="menu__note muted">لا توجد تنبيهات</p>}
          {data.items.map((n) => {
            const to = n.url || (n.order && `/admin/orders/${n.order}`);
            const body = (
              <>
                <span className={n.readAt ? '' : 'is-new'}>{n.message}</span>
                <span className="muted small">{formatDateTime(n.createdAt)}</span>
              </>
            );
            return to && !to.includes('bell=1') ? (
              <Link key={n._id} className="menu__item menu__notice" to={to} onClick={onClose}>{body}</Link>
            ) : (
              <div key={n._id} className="menu__note menu__notice">{body}</div>
            );
          })}
        </>
      )}
    </div>
  );
}
