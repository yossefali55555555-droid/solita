import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Card, Field, Modal, PageHeader, Pagination } from '../../components/ui.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAuth } from '../../features/auth/AuthContext.jsx';
import { ImagePicker } from '../../features/tickets/ImagePicker.jsx';
import { StatusBadge, TicketFlags } from '../../features/tickets/ticketUi.jsx';
import { uploadPicked } from '../../features/tickets/uploadPicked.js';
import { useAsync, useDebouncedValue } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime } from '../../utils/format.js';

const VIEWS = [
  ['active', 'المفتوحة'],
  ['awaiting_review', 'بانتظار المراجعة'],
  ['overdue', 'متأخرة'],
  ['closed', 'المغلقة'],
];

const viewQuery = (view) => (view === 'overdue' ? { overdue: 'true' } : { status: view });
const viewCount = (summary, view) => ({ active: summary.active, awaiting_review: summary.awaitingReview, overdue: summary.overdue, closed: summary.closed })[view] ?? 0;

/** Tickets between staff. A moderator sees his own; the administrator sees all with filters. */
export function TicketsPage() {
  const { user } = useAuth();
  const admin = user?.role === 'admin';
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState('active');
  const [scope, setScope] = useState('all');
  const [creator, setCreator] = useState('');
  const [assignee, setAssignee] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const text = useDebouncedValue(q);

  const people = useAsync(() => api.get('/tickets/recipients'), []);
  const { data, error, loading, reload } = useAsync(
    () => api.get('/tickets', { ...viewQuery(view), scope: admin ? scope : undefined, creator: admin ? creator : undefined, assignee: admin ? assignee : undefined, q: text, page, limit: 30 }),
    [view, scope, creator, assignee, text, page],
  );

  const reset = (fn) => (e) => {
    fn(e.target.value);
    setPage(1);
  };
  const prefill = params.get('new') ? { type: params.get('linkType') || '', ref: params.get('linkRef') || '', label: params.get('label') || '' } : null;
  const closeNew = () => {
    const next = new URLSearchParams(params);
    ['new', 'linkType', 'linkRef', 'label'].forEach((k) => next.delete(k));
    setParams(next, { replace: true });
  };
  const summary = data?.summary || { active: 0, awaitingReview: 0, overdue: 0, closed: 0 };
  const pagination = data && { page: data.page, limit: data.limit, total: data.total, pages: Math.max(1, Math.ceil(data.total / data.limit)) };

  return (
    <>
      <PageHeader
        title="التذاكر"
        subtitle={admin ? 'كل التذاكر بين الفريق' : 'تذاكرك التي فتحتها أو أُسندت إليك'}
        actions={
          <>
            <Button variant="secondary" onClick={() => reload()}>تحديث</Button>
            {admin && <Link className="btn btn--secondary" to="/admin/tickets/storage">مساحة الصور</Link>}
            <Button onClick={() => setParams({ new: '1' })}>تذكرة جديدة</Button>
          </>
        }
      />
      <div className="ptabs ptabs--1" role="tablist" aria-label="حالة التذاكر">
        {VIEWS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={view === key}
            className={`ptabs__btn ${view === key ? 'is-active' : ''}`}
            onClick={() => {
              setView(key);
              setPage(1);
            }}
          >
            {label} {data ? `(${viewCount(summary, key)})` : ''}
          </button>
        ))}
      </div>
      <Card>
        <div className="filters">
          {admin && (
            <>
              <select className="input" aria-label="النطاق" value={scope} onChange={reset(setScope)}>
                <option value="all">كل التذاكر</option>
                <option value="mine">تذاكري فقط</option>
              </select>
              <select className="input" aria-label="المرسل" value={creator} onChange={reset(setCreator)}>
                <option value="">كل المرسلين</option>
                {(people.data?.items || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <select className="input" aria-label="المستلم" value={assignee} onChange={reset(setAssignee)}>
                <option value="">كل المستلمين</option>
                {(people.data?.items || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </>
          )}
          <input className="input filters__search" type="search" placeholder="رقم التذكرة أو العنوان" aria-label="بحث" value={q} onChange={reset(setQ)} />
        </div>
      </Card>
      <Card padded={false}>
        {loading && !data ? (
          <LoadingState />
        ) : error ? (
          <ErrorState error={error} onRetry={reload} />
        ) : !data.items.length ? (
          <EmptyState title="لا توجد تذاكر هنا" />
        ) : (
          <ul className="ticket-list">
            {data.items.map((t) => (
              <li key={t.id} className={`ticket-row ${t.unread ? 'is-unread' : ''}`}>
                <Link to={`/admin/tickets/${t.id}`} className="ticket-row__link">
                  <span className="ticket-row__num">#{t.number}</span>
                  <span className="ticket-row__main">
                    <strong className="ticket-row__title">{t.unread && <span className="ticket-dot" aria-label="غير مقروءة" />}{t.title}</strong>
                    <span className="muted">
                      من {t.creator.name} إلى {t.assignee.name} · آخر نشاط {formatDateTime(t.lastActivityAt)}
                      {t.link ? ` · ${t.link.label}` : ''}
                    </span>
                  </span>
                  <span className="ticket-row__flags">
                    <StatusBadge ticket={t} />
                    <TicketFlags ticket={t} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Pagination pagination={pagination} onPage={setPage} />
      </Card>
      {prefill && <NewTicketModal prefill={prefill} onClose={closeNew} />}
    </>
  );
}

function NewTicketModal({ prefill, onClose }) {
  const toast = useToast();
  const navigate = useNavigate();
  const people = useAsync(() => api.get('/tickets/recipients'), []);
  const [form, setForm] = useState({ title: '', text: '', assigneeId: '', priority: 'normal', withLink: Boolean(prefill.ref) });
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const body = { title: form.title, text: form.text, assigneeId: form.assigneeId, priority: form.priority };
      if (form.withLink && prefill.ref) body.link = { type: prefill.type, ref: prefill.ref };
      const res = await api.post('/tickets', body);
      toast.success('تم فتح التذكرة');
      // The ticket exists now, so the pictures can go up and ride in the first message after the details.
      // If the picture store is unavailable the ticket stays as it is, and the person is told.
      if (picked.length) {
        try {
          const imageIds = await uploadPicked(res.ticket.id, picked);
          await api.post(`/tickets/${res.ticket.id}/messages`, { text: '', imageIds });
        } catch (err) {
          toast.error(err.code === 'IMAGES_UNAVAILABLE' ? 'فُتحت التذكرة، لكن الصور غير متاحة حاليًا ولم تُرفق' : `فُتحت التذكرة، لكن تعذر رفع الصور: ${err.message}`);
        }
      }
      onClose();
      navigate(`/admin/tickets/${res.ticket.id}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title="تذكرة جديدة"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>إلغاء</Button>
          <Button onClick={submit} loading={busy} disabled={!form.title.trim() || !form.text.trim() || !form.assigneeId}>إرسال</Button>
        </>
      }
    >
      <Field label="إلى" required>
        {(id) => (
          <select id={id} className="input" value={form.assigneeId} onChange={set('assigneeId')}>
            <option value="">اختر المستلم</option>
            {(people.data?.items || []).map((p) => <option key={p.id} value={p.id}>{p.name}{p.role === 'admin' ? ' (الأدمن)' : ''}</option>)}
          </select>
        )}
      </Field>
      <Field label="العنوان" required>
        {(id) => <input id={id} className="input" maxLength={120} value={form.title} onChange={set('title')} />}
      </Field>
      <ImagePicker files={picked} onChange={setPicked} disabled={busy}>
        <Field label="التفاصيل" required hint="لا تكتب رقم هاتف العميل داخل التذكرة، اربطها بالطلب بدلًا من ذلك">
          {(id) => <textarea id={id} className="input" rows={5} maxLength={2000} value={form.text} onChange={set('text')} />}
        </Field>
      </ImagePicker>
      <Field label="الأولوية">
        {(id) => (
          <select id={id} className="input" value={form.priority} onChange={set('priority')}>
            <option value="normal">عادي</option>
            <option value="urgent">عاجل</option>
          </select>
        )}
      </Field>
      {prefill.ref && (
        <label className="check">
          <input type="checkbox" checked={form.withLink} onChange={(e) => setForm({ ...form, withLink: e.target.checked })} />
          <span>ربط التذكرة بـ {prefill.label || 'العنصر المفتوح'}</span>
        </label>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </Modal>
  );
}
