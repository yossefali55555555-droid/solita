export function Spinner({ label = 'جاري التحميل' }) {
  return <span className="spinner" role="progressbar" aria-label={label} />;
}

// Bar widths (%) of the placeholder rows.
const SKELETON_ROWS = [
  [60, 90, 70, 80],
  [75, 65, 55, 90],
  [55, 80, 75, 60],
  [70, 95, 50, 75],
  [65, 70, 80, 85],
];

/** Placeholder rows while a list or a page loads; `full` = the whole screen (sign-in check), with a spinner. */
export function LoadingState({ full = false, label = 'جاري التحميل...' }) {
  if (full) {
    return (
      <div className="state state--full">
        <Spinner />
        <p>{label}</p>
      </div>
    );
  }
  return (
    <div className="skeletons" role="status">
      <span className="visually-hidden">{label}</span>
      {SKELETON_ROWS.map((widths, i) => (
        <div key={i} className="skeletons__row" aria-hidden="true">
          {widths.map((w, j) => (
            <span key={j} className="skeleton" style={{ inlineSize: `${w}%` }} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ title = 'لا توجد بيانات', description, action }) {
  return (
    <div className="state state--empty">
      <p className="state__title">{title}</p>
      {description && <p className="state__desc">{description}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry }) {
  return (
    <div className="state state--error" role="alert">
      <p className="state__title">تعذر تحميل البيانات</p>
      <p className="state__desc">{error?.message || 'حدث خطأ غير متوقع'}</p>
      {onRetry && (
        <button type="button" className="btn btn--secondary" onClick={() => onRetry()}>
          إعادة المحاولة
        </button>
      )}
    </div>
  );
}
