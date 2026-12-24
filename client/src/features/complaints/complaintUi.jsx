import { Link } from 'react-router-dom';
import { Badge } from '../../components/ui.jsx';
import { formatDateTime } from '../../utils/format.js';
import { logWhatsAppClick, whatsappLink } from '../whatsapp/whatsapp.js';

/** Feature 4: small parts shared by the complaint screens. */
const STATUS_TONE = { received: 'info', reviewing: 'indigo', waiting: 'warning', solved: 'success', closed: 'muted' };

export function ComplaintBadges({ complaint: c }) {
  return (
    <>
      {c.isTest && <Badge tone="demo">تجريبي</Badge>}
      {c.late && <Badge tone="danger">متأخرة</Badge>}
      {c.waitingApproval && <Badge tone="warning">بانتظار الموافقة</Badge>}
      {c.reopenCount > 0 && <Badge tone="muted">أُعيد فتحها {c.reopenCount}</Badge>}
      <Badge tone={STATUS_TONE[c.status]}>{c.statusLabel}</Badge>
    </>
  );
}

export function ComplaintRows({ items }) {
  return (
    <ul className="ticket-list">
      {items.map((c) => (
        <li key={c.id} className="ticket-row">
          <Link className="ticket-row__link" to={`/admin/complaints/${c.id}`}>
            <span className="ticket-row__num mono"><bdi dir="ltr">{c.number}</bdi></span>
            <span className="ticket-row__main">
              <strong className="ticket-row__title">{c.kind === 'idea' ? 'اقتراح' : 'شكوى'}: {c.typeLabel}</strong>
              <span className="muted small">
                {[c.name || 'عميل', c.order && `طلب ${c.order.number}`, c.assignee ? `المسؤول: ${c.assignee.name}` : 'بلا مسؤول', formatDateTime(c.lastActivityAt)].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="ticket-row__flags"><ComplaintBadges complaint={c} /></span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function WhatsAppButton({ complaint, text, children = 'إرسال عبر واتساب' }) {
  const href = complaint.phone ? whatsappLink(complaint.phone, text) : '';
  if (!href) return null;
  return (
    <a className="btn btn--whatsapp btn--sm" href={href} target="_blank" rel="noopener noreferrer" onClick={() => logWhatsAppClick({ kind: 'complaint', id: complaint.id, text })}>
      {children}
    </a>
  );
}
