import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Button, Card, ConfirmDialog, PageHeader } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAuth } from '../../features/auth/AuthContext.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';

function bytes(n) {
  if (!n) return '0';
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} ك.ب`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} م.ب`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} ج.ب`;
}

/** The administrator's picture storage page: how much of the free 1GB is used, and clean-up buttons (each asks first). */
export function TicketStoragePage() {
  const { user } = useAuth();
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api.get('/tickets/storage'), []);
  const [ask, setAsk] = useState(null); // { path, body, title, message }
  const [busy, setBusy] = useState(false);
  if (user?.role !== 'admin') return <Navigate to="/admin/tickets" replace />;
  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={reload} />;

  const confirm = async () => {
    setBusy(true);
    try {
      const res = await api.post(ask.url || `/tickets/storage/${ask.path}`, ask.body);
      toast.success(res.removed ? `حُذفت ${res.removed} صورة` : 'لا توجد صور مطابقة للحذف');
      setAsk(null);
      await reload({ silent: true });
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  // Feature 2-2: defect photos of partial deliveries share the same free store.
  const photos = data.orderPhotos || { count: 0, bytes: 0, olderThan: { 30: { count: 0 }, 60: { count: 0 } } };
  const used = data.bytes + photos.bytes;
  const percent = Math.min(100, (used / data.limitBytes) * 100);
  const older = (days) => data.olderThan[days];

  return (
    <>
      <PageHeader title="مساحة الصور" subtitle="صور التذاكر وصور الطلبات المحفوظة في مخزن فيرسل المجاني" back="/admin/tickets" />
      {!data.enabled && (
        <div className="alert alert--warning" role="status">مخزن الصور غير مفعّل بعد، والتذاكر تعمل نصيًا فقط حتى يُضبط المخزن من لوحة فيرسل.</div>
      )}
      <Card title="المستخدم من 1 جيجابايت">
        <div className="meter" role="progressbar" aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100} aria-label="المساحة المستخدمة">
          <div className="meter__bar" style={{ width: `${percent}%` }} />
        </div>
        <p>
          {bytes(used)} من {bytes(data.limitBytes)} ({percent.toFixed(1)}%) · {data.count} صورة تذاكر · {photos.count} صورة طلبات وشكاوى
        </p>
        <p className="muted">إن امتلأ المخزن توقف الموقع عن قبول صور جديدة فقط (بدون أي رسوم)، وتبقى التذاكر تعمل نصيًا. تُحذف الصور تلقائيًا عند إغلاق التذكرة، وبعد 30 يومًا كحد أقصى.</p>
      </Card>
      <Card title="حذف يدوي">
        <div className="ticket-actions">
          <Button
            variant="secondary"
            disabled={!data.closed.count}
            onClick={() => setAsk({ path: 'delete-closed', body: {}, title: 'حذف صور التذاكر المغلقة', message: `ستُحذف ${data.closed.count} صورة (${bytes(data.closed.bytes)}) من التذاكر المغلقة نهائيًا. لا يمكن التراجع.` })}
          >
            حذف صور التذاكر المغلقة ({data.closed.count})
          </Button>
          {[7, 14, 30].map((days) => (
            <Button
              key={days}
              variant="secondary"
              disabled={!older(days).count}
              onClick={() => setAsk({ path: 'delete-older', body: { days }, title: `حذف الصور الأقدم من ${days} يومًا`, message: `ستُحذف ${older(days).count} صورة (${bytes(older(days).bytes)}) نهائيًا ولو كانت تذاكرها ما زالت مفتوحة. لا يمكن التراجع.` })}
            >
              الأقدم من {days} يومًا ({older(days).count})
            </Button>
          ))}
        </div>
      </Card>
      <Card title="صور الطلبات (عيوب التسليم وطلبات الاستبدال والاسترجاع) وصور الشكاوى">
        <p>
          {photos.count} صورة ({bytes(photos.bytes)}). بتتمسح لوحدها بعد 90 يوم.
        </p>
        <div className="ticket-actions">
          {[30, 60].map((days) => (
            <Button
              key={days}
              variant="secondary"
              disabled={!photos.olderThan[days].count}
              onClick={() => setAsk({ url: '/admin/order-photos/delete-older', body: { days }, title: `حذف الصور الأقدم من ${days} يوم`, message: `هيتمسح ${photos.olderThan[days].count} صورة طلبات وشكاوى (${bytes(photos.olderThan[days].bytes)}) نهائيًا. مش هتقدر ترجعها.` })}
            >
              الأقدم من {days} يوم ({photos.olderThan[days].count})
            </Button>
          ))}
        </div>
      </Card>
      <ConfirmDialog open={Boolean(ask)} title={ask?.title} message={ask?.message} confirmLabel="حذف" tone="danger" loading={busy} onConfirm={confirm} onClose={() => setAsk(null)} />
    </>
  );
}
