import { Link } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { Card, PageHeader } from '../../components/ui.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';

const GROUPS = [['today', 'النهارده'], ['todo', 'محتاج تصرف'], ['stock', 'المخزون']];

/** Phase 6: what the nine o'clock message opens. The server sends only this employee's sections. */
export function DailySummaryPage() {
  const { data, error, reload } = useAsync(() => api.get('/auth/notifications/summary'), []);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <LoadingState />;
  return (
    <>
      <PageHeader title="ملخص اليوم" subtitle="أرقام النهارده لحد دلوقتي، للأقسام اللي معاك." />
      {!data.rows.length && <Card><EmptyState title="مفيش أقسام ليها ملخص عندك" /></Card>}
      <div className="summary-grid">
        {GROUPS.map(([key, title]) => {
          const rows = data.rows.filter((r) => r.group === key);
          return rows.length ? (
            <Card key={key} title={title}>
              <ul className="simple-list">
                {rows.map((r) => <li key={r.key} className="row-between"><Link className="link" to={r.to}>{r.label}</Link><strong>{r.count}</strong></li>)}
              </ul>
            </Card>
          ) : null;
        })}
      </div>
    </>
  );
}
