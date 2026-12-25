import { useState } from 'react';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { Badge, Button, Card, PageHeader } from '../../components/ui.jsx';
import { useAuth } from '../../features/auth/AuthContext.jsx';
import { PushCard } from '../../features/push/PushCard.jsx';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';

const NEW_ORDERS = [
  ['each', 'كل طلب', 'إشعار واحد يتحدّث خلال 15 دقيقة، ولا يتكدس'],
  ['half', 'كل 30 دقيقة', 'عدد الطلبات الجديدة'],
  ['daily', 'ملخص مرة في اليوم', 'الساعة 9 مساءً'],
];
const LEVELS = [['ring', 'يرن'], ['quiet', 'صامت'], ['bell', 'الجرس فقط']];

/** «إشعاراتي»: what rings, for this person only. */
export function NotificationsPage() {
  const { user } = useAuth();
  const toast = useToast();
  const { data, error, reload } = useAsync(() => api.get('/auth/notifications/prefs'), []);
  const [saved, setSaved] = useState(null);
  const prefs = saved || data;
  const [save, saving] = useAction(async (change) => {
    try {
      setSaved(await api.patch('/auth/notifications/prefs', change));
      toast.success('تم الحفظ');
    } catch (err) {
      toast.error(err.message);
    }
  });

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!prefs) return <LoadingState />;
  return (
    <div className="prefs">
      <PageHeader title="إشعاراتي" subtitle="اختياراتك تخصك وحدك" />
      <PushCard user={user} />
      {prefs.newOrders && (
        <Card title="الطلبات الجديدة">
          {NEW_ORDERS.map(([value, title, hint]) => (
            <label key={value} className="pref-choice">
              <input type="radio" name="new-orders" checked={prefs.newOrders === value} disabled={saving} onChange={() => save({ newOrders: value })} />
              <span><strong>{title}</strong><span className="muted small pref-row__hint">{hint}</span></span>
            </label>
          ))}
        </Card>
      )}
      {prefs.events.length > 0 && (
        <Card title="باقي الأحداث">
          {prefs.events.map((e) => (
            <div key={e.key} className="pref-row">
              <span><strong>{e.label}</strong>{e.hint && <span className="muted small pref-row__hint">{e.hint}</span>}</span>
              <span className="pref-pick" role="group" aria-label={e.label}>
                {LEVELS.map(([value, label]) => (
                  <button key={value} type="button" aria-pressed={e.level === value} disabled={saving} onClick={() => e.level !== value && save({ events: { [e.key]: value } })}>{label}</button>
                ))}
              </span>
            </div>
          ))}
        </Card>
      )}
      {prefs.locked.length > 0 && (
        <Card title="إجبارية، لا تتوقف">
          {prefs.locked.map((e) => (
            <div key={e.label} className="pref-row">
              <span><strong>{e.label}</strong><span className="muted small pref-row__hint">{e.hint}</span></span>
              <Badge tone="danger">إجباري</Badge>
            </div>
          ))}
        </Card>
      )}
      {prefs.bigOrder !== undefined && <BigOrderCard key={prefs.bigOrder} value={prefs.bigOrder} saving={saving} onSave={(bigOrder) => save({ bigOrder })} />}
      <p className="muted small">هدوء من 12 منتصف الليل حتى 9 صباحًا: ما يصل خلالها يُجمع حتى 9 صباحًا، ما عدا التنبيه الأمني وإلغاء طلب مع مندوب في الطريق.</p>
    </div>
  );
}

function BigOrderCard({ value, saving, onSave }) {
  const [text, setText] = useState(String(value / 100));
  const pounds = /^\d{3,7}$/.test(text.trim()) ? Number(text) : 0;
  const ok = pounds >= 100 && pounds <= 1_000_000;
  return (
    <Card title="حد «الطلب الكبير»">
      <form className="pref-row" onSubmit={(e) => { e.preventDefault(); if (ok) onSave(pounds * 100); }}>
        <label htmlFor="big-order"><strong>قيمة الطلب بالجنيه</strong><span className="muted small pref-row__hint">لكل الموظفين، والمدير وحده يغيّره</span></label>
        <span className="btn-row">
          <input id="big-order" className="input pref-row__number" inputMode="numeric" value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" loading={saving} disabled={!ok || pounds * 100 === value}>حفظ</Button>
        </span>
      </form>
    </Card>
  );
}
