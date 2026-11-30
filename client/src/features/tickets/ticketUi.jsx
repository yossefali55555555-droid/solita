import { Link } from 'react-router-dom';
import { Badge } from '../../components/ui.jsx';

/** Shared bits of the tickets screens. */
const STATUS_TONE = { open: 'info', in_progress: 'indigo', awaiting_review: 'warning', reopened: 'danger', closed: 'muted' };

export function StatusBadge({ ticket }) {
  return <Badge tone={STATUS_TONE[ticket.status] || 'neutral'}>{ticket.statusLabel}</Badge>;
}

export function TicketFlags({ ticket }) {
  return (
    <>
      {ticket.priority === 'urgent' && <Badge tone="danger">عاجل</Badge>}
      {ticket.overdue && <Badge tone="warning" title="لا نشاط منذ أكثر من 48 ساعة">متأخرة</Badge>}
      {ticket.reopenCount > 0 && <Badge tone="muted">أُعيد فتحها {ticket.reopenCount}</Badge>}
    </>
  );
}

/** «فتح تذكرة»: opens the new-ticket form already linked to an order, a courier or a customer (only its id travels in the address). */
export function OpenTicketLink({ type, refId, label }) {
  const params = new URLSearchParams({ new: '1', linkType: type, linkRef: String(refId), label });
  return (
    <Link className="btn btn--secondary" to={`/admin/tickets?${params}`}>
      فتح تذكرة
    </Link>
  );
}
