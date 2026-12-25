import { Card, Pagination } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useState } from 'react';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { ActivityRow } from './ActivityRow.jsx';

/** «مين عمل إيه» on the order's page. The server gives it to the administrator only. */
export function OrderActivityCard({ order }) {
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useAsync(() => api.get('/admin/activity', { orderId: order._id, page, limit: 10 }), [order._id, order.updatedAt, page]);
  return (
    <Card title="مين عمل إيه" actions={<span className="muted small">للمدير بس</span>}>
      {loading && !data ? (
        <LoadingState />
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data.items.length ? (
        <p className="muted">لا توجد حركات من الموظفين على الطلب ده.</p>
      ) : (
        <ul className="activity-list">{data.items.map((row) => <ActivityRow key={row.id} row={row} />)}</ul>
      )}
      {data && data.total > data.limit && (
        <Pagination pagination={{ page: data.page, limit: data.limit, total: data.total, pages: Math.ceil(data.total / data.limit) }} onPage={setPage} />
      )}
    </Card>
  );
}
