import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '../../components/ui.jsx';
import { formatDateTime } from '../../utils/format.js';
import { SEVERITY, readable } from './activityUi.js';

/** One line of the activity log (administrator only): who did what, before and after. */
export function ActivityRow({ row }) {
  const [open, setOpen] = useState(false);
  const before = readable(row.before);
  const after = readable(row.after);
  const plain = before !== null && after !== null && (before || after); // known fields: shown in words, at once
  const bulk = row.targets.length > 4; // a bulk action names every order it changed
  const hasMore = bulk || (!plain && (row.before || row.after));
  const target = (t, i) =>
    t.link ? (
      <Link key={i} className="link" to={t.link}>فتح {t.label || ''}</Link>
    ) : t.deleted ? (
      <Badge key={i} tone="muted" title={t.label || ''}>محذوف: {t.label}</Badge>
    ) : null;

  return (
    <li className="activity-row">
      <div className="activity-row__main">
        <span className="activity-row__time muted">{formatDateTime(row.at)}</span>
        <span className="activity-row__text">
          <strong>{row.actor.name}</strong> — {row.sentence}
        </span>
        {plain && !bulk && (
          <span className="activity-row__change">
            {before && <span><span className="muted">قبل:</span> <s>{before}</s></span>}
            {after && <span><span className="muted">بعد:</span> <strong>{after}</strong></span>}
          </span>
        )}
        <span className="activity-row__meta">
          <Badge tone={SEVERITY[row.severity]?.[0]}>{SEVERITY[row.severity]?.[1]}</Badge>
          {row.colleagues?.length > 0 && <Badge tone="warning">تعديل على طلب زميل ({row.colleagues.join('، ')})</Badge>}
          {!bulk && row.targets.map(target)}
          {hasMore && (
            <button type="button" className="link-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'إخفاء التفاصيل' : bulk ? `الطلبات (${row.targets.length})` : 'قبل وبعد'}
            </button>
          )}
        </span>
      </div>
      {open && bulk && (
        <ul className="activity-row__orders">
          {row.targets.map((t, i) => <li key={i}>{target(t, i)}{t.from && <span className="muted"> كان: {t.from}</span>}</li>)}
        </ul>
      )}
      {open && !bulk && (
        <div className="activity-row__diff">
          {row.before && <pre dir="ltr">قبل: {JSON.stringify(row.before, null, 2)}</pre>}
          {row.after && <pre dir="ltr">بعد: {JSON.stringify(row.after, null, 2)}</pre>}
        </div>
      )}
    </li>
  );
}
