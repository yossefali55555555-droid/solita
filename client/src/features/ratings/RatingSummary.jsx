import { StatCard } from '../../components/ui.jsx';
import { COURIER_REASONS, QUESTIONS } from './ratingUi.js';

const percent = (v) => (v === null ? '—' : `${v}%`);

/** One question: every answer with how many chose it. */
export function Distribution({ title, rows }) {
  const total = rows.reduce((sum, r) => sum + r.count, 0);
  return (
    <div className="spread">
      <h3 className="section-title">{title}</h3>
      {!total ? <p className="muted small">لا توجد إجابات.</p> : (
        <ul className="plain-list">
          {rows.map(({ key, text, tone, count }) => (
            <li key={key} className="spread__row">
              <span>{text}</span>
              <span className="spread__bar" aria-hidden="true"><i className={`spread__fill spread__fill--${tone}`} style={{ width: `${(count / total) * 100}%` }} /></span>
              <span className="spread__value">{Math.round((count / total) * 100)}% <span className="muted">({count})</span></span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function CourierStats({ summary }) {
  const { courier, calledRate, onTimeRate } = summary;
  return (
    <div className="stats-grid stats-grid--compact">
      <StatCard label="متوسط تقييم المندوب" value={courier.average === null ? '—' : `${courier.average} من 5`} hint={`${courier.count} تقييم`} />
      <StatCard label="اتصل قبل الوصول" value={percent(calledRate)} />
      <StatCard label="وصل في الموعد" value={percent(onTimeRate)} />
    </div>
  );
}

const choiceRows = (summary, q) => Object.entries(QUESTIONS[q].options).map(([key, [text, tone]]) => ({ key, text, tone, count: summary.choices[q][key] }));
const starRows = ({ spread }) => [5, 4, 3, 2, 1].map((n) => ({ key: n, text: `${n} من 5`, tone: n <= 2 ? 'danger' : n === 3 ? 'warning' : 'success', count: spread[n] }));

/** What customers said about the courier in particular. */
export function CourierReasons({ summary }) {
  const list = (side, tone) => Object.entries(COURIER_REASONS[side]).map(([key, text]) => ({ key, text, tone, count: 0 }));
  const shared = summary.reasons;
  const rows = [...list('good', 'success'), ...list('bad', 'danger')].map((r) => ({ ...r, count: shared[r.key] || 0 })).filter((r) => r.count);
  if (!rows.length) return null;
  return (
    <div className="spread">
      <h3 className="section-title">ما قاله العملاء عن المندوب</h3>
      <ul className="badge-row badge-row--list">{rows.map((r) => <li key={r.key} className={`badge badge--${r.tone}`}>{r.text}: {r.count}</li>)}</ul>
    </div>
  );
}

/** Every question and how its answers spread. */
export function AllDistributions({ summary }) {
  return (
    <div className="spread-grid">
      <Distribution title="التجربة بشكل عام" rows={starRows(summary.overall)} />
      <Distribution title="تعامل المندوب" rows={starRows(summary.courier)} />
      {Object.keys(QUESTIONS).map((q) => <Distribution key={q} title={QUESTIONS[q].title} rows={choiceRows(summary, q)} />)}
    </div>
  );
}
