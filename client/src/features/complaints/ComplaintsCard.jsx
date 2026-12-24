import { useState } from 'react';
import { Button, Card } from '../../components/ui.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { usePermissions } from '../auth/permissions.js';
import { NewComplaintDialog } from './NewComplaintDialog.jsx';
import { ComplaintRows } from './complaintUi.jsx';

/**
 * The complaints about one order, customer or courier, on their page.
 * `filter` = { order } | { customerKey } | { courier }; `from` = what a new
 * complaint opened here is about (none on the courier's page).
 */
export function ComplaintsCard({ filter, from }) {
  const perms = usePermissions();
  const allowed = filter.courier ? perms.isAdmin : perms.can('complaints');
  const [open, setOpen] = useState(false);
  const { data, error, reload } = useAsync(() => (allowed ? api.get('/admin/complaints', { tab: 'all', limit: 10, ...filter }) : Promise.resolve(null)), [allowed, ...Object.values(filter)]);
  if (!allowed) return null;
  const items = data?.items || [];
  const more = data ? data.pagination.total - items.length : 0;
  return (
    <Card
      title={`الشكاوى والمقترحات${data?.pagination.total ? ` (${data.pagination.total})` : ''}`}
      actions={from && perms.can('complaints', 'edit') ? <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>تسجيل شكوى</Button> : null}
    >
      {error ? <p className="muted">تعذر تحميل الشكاوى.</p> : !data ? null : items.length ? <ComplaintRows items={items} /> : <p className="muted">لا توجد شكاوى.</p>}
      {more > 0 && <p className="muted small">و{more} أقدم.</p>}
      {open && <NewComplaintDialog from={from} onClose={() => setOpen(false)} onCreated={() => reload({ silent: true })} />}
    </Card>
  );
}
