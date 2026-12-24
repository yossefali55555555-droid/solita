import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../../components/ui.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { usePermissions } from '../auth/permissions.js';
import { formatDateTime, orderNumber } from '../../utils/format.js';
import { RatingAnswers } from './RatingBits.jsx';
import { CourierReasons, CourierStats } from './RatingSummary.jsx';

/** What customers said about one courier. The courier himself never sees any of this. */
export function CourierRatingsPanel({ courierId }) {
  const perms = usePermissions();
  const [days, setDays] = useState('90');
  const { data, error, loading, reload } = useAsync(() => api.get('/admin/ratings', { courier: courierId, days, limit: 10 }), [courierId, days]);
  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  return (
    <Card
      title="تقييم العملاء للمندوب"
      actions={
        <select className="input" aria-label="المدة" value={days} onChange={(e) => setDays(e.target.value)}>
          <option value="30">آخر 30 يومًا</option>
          <option value="90">آخر 3 أشهر</option>
          <option value="365">آخر سنة</option>
        </select>
      }
    >
      <CourierStats summary={data.summary} />
      <CourierReasons summary={data.summary} />
      {!data.items.length ? <EmptyState title="لا توجد تقييمات في هذه المدة" /> : (
        <ul className="simple-list">
          {data.items.map((r) => (
            <li key={r._id}>
              <p><span className="mono">{orderNumber(r.order)}</span> <span className="muted small">{formatDateTime(r.answeredAt)}</span></p>
              <RatingAnswers rating={r} canCorrect={perms.isAdmin} onChanged={() => reload({ silent: true })} />
            </li>
          ))}
        </ul>
      )}
      <Link className="link" to={`/admin/ratings?tab=latest&days=${days}&courier=${courierId}`}>عرض كل التقييمات</Link>
    </Card>
  );
}
