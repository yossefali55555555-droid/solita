import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, Field, Modal } from '../../components/ui.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime } from '../../utils/format.js';

/**
 * Feature 2: phones added after «رفض الاستلام دون سبب». A new order from the
 * same phone shows a red warning (never blocked). Only the order number shows here.
 */
export function BlacklistCard({ canEdit }) {
  const toast = useToast();
  const { data, reload } = useAsync(() => api.get('/admin/blacklist'), []);
  const [removing, setRemoving] = useState(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const items = data?.items || [];
  if (!items.length) return null;

  const remove = async () => {
    setBusy(true);
    try {
      await api.post(`/admin/blacklist/${removing._id}/remove`, { reason: reason.trim() });
      toast.success('اتشال الرقم من القائمة السودا');
      setRemoving(null);
      setReason('');
      reload({ silent: true });
    } catch (err) {
      toast.error(err.details?.[0]?.message || err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={`القائمة السودا (${items.length})`}>
      <p className="muted small">عملاء رفضوا الاستلام من غير سبب. لو طلبوا تاني هيظهر تحذير أحمر على الطلب.</p>
      <ul className="simple-list">
        {items.map((e) => (
          <li key={e._id} className="row-between">
            <span>
              {e.order ? (
                <Link className="link mono" to={`/admin/orders/${e.order._id}`}>{e.order.easyOrdersShortId ?? e.order.easyOrdersId}</Link>
              ) : '—'}
              <span className="muted small"> · {e.reason} · {formatDateTime(e.addedAt)}{e.addedBy?.name ? ` · ${e.addedBy.name}` : ''}</span>
            </span>
            {canEdit && <Button size="sm" variant="secondary" onClick={() => setRemoving(e)}>شيل من القائمة</Button>}
          </li>
        ))}
      </ul>
      <Modal
        open={Boolean(removing)}
        title="شيل الرقم من القائمة السودا"
        onClose={() => setRemoving(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRemoving(null)} disabled={busy}>رجوع</Button>
            <Button loading={busy} disabled={reason.trim().length < 3} onClick={remove}>شيل</Button>
          </>
        }
      >
        <Field label="السبب" required>
          {(id) => <input id={id} className="input" value={reason} maxLength={500} onChange={(ev) => setReason(ev.target.value)} />}
        </Field>
      </Modal>
    </Card>
  );
}
