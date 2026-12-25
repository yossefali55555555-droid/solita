import { EDIT_FIELDS } from './orderEdit.js';

/** «العنوان: القديم ← الجديد», one row for every field. */
export function ChangeList({ changes }) {
  return (
    <div className="change-list">
      {changes.map((c) => (
        <div key={c.field}>
          <span className="muted small">{EDIT_FIELDS[c.field] || c.field}:</span>{' '}
          {c.hidden ? <span className="muted">اتغيّر (مخفي عنك)</span> : <>{c.from && <s>{c.from}</s>} <strong>{c.to || '—'}</strong></>}
        </div>
      ))}
    </div>
  );
}
