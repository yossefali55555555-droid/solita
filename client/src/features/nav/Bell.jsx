import { Link } from 'react-router-dom';
import { api } from '../../services/api.js';
import { useAsync } from '../../hooks/useAsync.js';
import { formatDateTime } from '../../utils/format.js';
import { refreshNavCounts } from './sections.js';

/** What the bell opens: notices inside the dashboard. Opening it marks them read. */
export function BellMenu({ onClose }) {
  const { data, error } = useAsync(async () => {
    const res = await api.get('/auth/notifications');
    if (res.unread) {
      await api.post('/auth/notifications/read');
      refreshNavCounts();
    }
    return res;
  }, []);
  return (
    <div className="menu menu--settings menu--bell" role="region" aria-label="التنبيهات">
      <strong className="menu__title">التنبيهات</strong>
      {error ? (
        <p className="menu__note muted">{error.message}</p>
      ) : !data ? (
        <p className="menu__note muted">جاري التحميل...</p>
      ) : !data.items.length ? (
        <p className="menu__note muted">لا توجد تنبيهات</p>
      ) : (
        data.items.map((n) => {
          const body = (
            <>
              <span className={n.readAt ? '' : 'is-new'}>{n.message}</span>
              <span className="muted small">{formatDateTime(n.createdAt)}</span>
            </>
          );
          return n.order ? (
            <Link key={n._id} className="menu__item menu__notice" to={`/admin/orders/${n.order}`} onClick={onClose}>{body}</Link>
          ) : (
            <div key={n._id} className="menu__note menu__notice">{body}</div>
          );
        })
      )}
    </div>
  );
}
