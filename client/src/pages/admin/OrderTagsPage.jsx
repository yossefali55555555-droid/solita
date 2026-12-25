import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Button, Card, Field, PageHeader } from '../../components/ui.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAuth } from '../../features/auth/AuthContext.jsx';
import { TAG_COLORS } from '../../features/orders/followUp.js';
import { TagChip } from '../../features/orders/TagChip.jsx';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';

const NEW = { name: '', color: TAG_COLORS[4][0] };

/** «علامات الطلبات»: made, changed and archived by the administrator; used by whoever edits orders. */
export function OrderTagsPage() {
  const { user } = useAuth();
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api.get('/admin/order-tags', { all: 'true' }), []);
  const [form, setForm] = useState(NEW); // { _id? , name, color }
  const [problem, setProblem] = useState('');

  const [run, busy] = useAction(async (task, message) => {
    setProblem('');
    try {
      await task();
      toast.success(message);
      setForm(NEW);
      reload({ silent: true });
    } catch (err) {
      setProblem(err.details?.[0]?.message || err.message);
    }
  });
  if (user?.role !== 'admin') return <Navigate to="/admin" replace />;

  const submit = (e) => {
    e.preventDefault();
    const name = form.name.trim();
    if (!name) return setProblem('اكتب اسم العلامة');
    const body = { name, color: form.color };
    return form._id ? run(() => api.patch(`/admin/order-tags/${form._id}`, body), 'تم حفظ العلامة') : run(() => api.post('/admin/order-tags', body), 'تمت إضافة العلامة');
  };
  const archive = (t, archived) => run(() => api.patch(`/admin/order-tags/${t._id}`, { archived }), archived ? 'تمت أرشفة العلامة' : 'رجعت العلامة للاختيارات');
  const items = data?.items || [];
  const row = (t) => (
    <li key={t._id} className="tag-row">
      <span><TagChip tag={t} /> <span className="muted small">على {t.orders} طلب</span></span>
      <span className="page-header__actions">
        {!t.archivedAt && <Button size="sm" variant="secondary" disabled={busy} onClick={() => { setProblem(''); setForm({ _id: t._id, name: t.name, color: t.color }); }}>تعديل</Button>}
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => archive(t, !t.archivedAt)}>{t.archivedAt ? 'إرجاع' : 'أرشفة'}</Button>
      </span>
    </li>
  );
  const archived = items.filter((t) => t.archivedAt);

  return (
    <>
      <PageHeader title="علامات الطلبات" subtitle="المدير بس اللي يضيف ويعدّل. أي موظف معاه تعديل الطلبات يحطها ويشيلها." />
      <Card title={form._id ? 'تعديل العلامة' : 'علامة جديدة'}>
        <form onSubmit={submit} noValidate>
          <Field label="الاسم" required error={problem}>
            {(id) => <input id={id} className="input" maxLength={30} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
          </Field>
          <div className="swatches" role="group" aria-label="اللون">
            {TAG_COLORS.map(([color, name]) => (
              <button key={color} type="button" className="swatch" style={{ '--tag': color }} aria-label={name} title={name} aria-pressed={form.color === color} onClick={() => setForm({ ...form, color })} />
            ))}
            {form.name.trim() && <TagChip tag={{ name: form.name.trim(), color: form.color }} />}
          </div>
          <div className="inline-form">
            <Button type="submit" loading={busy}>{form._id ? 'حفظ' : 'إضافة العلامة'}</Button>
            {form._id && <Button variant="secondary" onClick={() => { setForm(NEW); setProblem(''); }}>تراجع</Button>}
          </div>
        </form>
      </Card>
      <Card title="العلامات الحالية">
        {loading && !data ? (
          <LoadingState />
        ) : error ? (
          <ErrorState error={error} onRetry={reload} />
        ) : !items.some((t) => !t.archivedAt) ? (
          <EmptyState title="لا توجد علامات بعد" />
        ) : (
          <ul className="simple-rows">{items.filter((t) => !t.archivedAt).map(row)}</ul>
        )}
        <p className="muted small">الأرشفة بتشيل العلامة من الاختيارات، وبتفضل على الطلبات اللي عليها.</p>
      </Card>
      {archived.length > 0 && <Card title="الأرشيف"><ul className="simple-rows">{archived.map(row)}</ul></Card>}
    </>
  );
}
