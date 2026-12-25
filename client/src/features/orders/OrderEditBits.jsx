import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card, ConfirmDialog, Field } from '../../components/ui.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAction } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime, orderNumber } from '../../utils/format.js';
import { ChangeList } from './ChangeList.jsx';
import { CHANNELS, EDIT_REQUEST_KINDS, canEditOrder, requestOpen } from './orderEdit.js';

export const ChannelBadge = ({ channel }) => (channel ? <Badge title="المصدر">{CHANNELS[channel] || channel}</Badge> : null);

/** The customer's request from the tracking page: open the edit on the right tab, or refuse with a reason. */
function EditRequestAlert({ order, onReview, onChanged }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [reject, rejecting] = useAction(async () => {
    if (answer.trim().length < 3) return setError('اكتب السبب، هيوصل للعميل');
    try {
      await api.post(`/admin/orders/${order._id}/edit-request/reject`, { answer: answer.trim() });
      toast.success('اترفض طلب التعديل، والعميل هيوصله الرد');
      setOpen(false);
      onChanged();
    } catch (err) {
      setError(err.details?.[0]?.message || err.message);
    }
  });
  const { kind, text, at } = order.editRequest;
  return (
    <div className="alert alert--warning" role="alert">
      <span>
        <strong>العميل طلب تعديل ({EDIT_REQUEST_KINDS[kind] || kind}):</strong> {text} <span className="small">({formatDateTime(at)})</span>
      </span>
      <span className="btn-row">
        <Button size="sm" disabled={!canEditOrder(order)} onClick={() => onReview(['size', 'products'].includes(kind) ? 'products' : 'customer')}>راجع ووافق</Button>
        <Button size="sm" variant="secondary" onClick={() => { setAnswer(''); setError(''); setOpen(true); }}>رفض</Button>
      </span>
      <ConfirmDialog open={open} title="رفض طلب التعديل" confirmLabel="رفض وإبلاغ العميل" tone="danger" loading={rejecting} onClose={() => setOpen(false)} onConfirm={reject}>
        <Field label="السبب (هيوصل للعميل)" required error={error}>
          {(id) => <textarea id={id} className="input" rows={3} maxLength={300} value={answer} onChange={(e) => setAnswer(e.target.value)} />}
        </Field>
      </ConfirmDialog>
    </div>
  );
}

const orderLink = (o) => <Link className="link mono" to={`/admin/orders/${o._id}`}>{orderNumber(o)}</Link>;

export function OrderEditAlerts({ order, canEdit, onReview, onChanged }) {
  const active = ['new', 'assigned', 'out_for_delivery', 'failed'].includes(order.deliveryStatus);
  return (
    <>
      {order.replacedBy && <div className="alert alert--info" role="status"><span>الطلب ده اتلغى واتعمل بداله طلب {orderLink(order.replacedBy)} بالتعديل.</span></div>}
      {order.replacing && <div className="alert alert--warning" role="status">الطلب بيتعدل دلوقتي ومستني رد ايزي اوردرز. بيكمل لوحده خلال دقايق، فماتعملش طلب تاني.</div>}
      {canEdit && requestOpen(order) && <EditRequestAlert order={order} onReview={onReview} onChanged={onChanged} />}
      {active && order.labels?.needsReprint && <div className="alert alert--warning" role="status"><span><strong>اطبع البوليصة من جديد.</strong> {order.labels.reprintReason || 'بيانات الطلب اتغيرت بعد الطباعة.'}</span></div>}
      {active && order.courierEdit?.at && (order.courierEdit.seenAt
        ? <div className="alert alert--success" role="status">المندوب أكّد إنه شاف التعديل ({formatDateTime(order.courierEdit.seenAt)}).</div>
        : <div className="alert alert--danger" role="status"><span><strong>المندوب لسه ما أكّدش التعديل.</strong> مش هيقدر يسجّل التسليم قبلها. كلّمه لو قرب يسلّم.</span></div>)}
    </>
  );
}

const KINDS = { create: 'كتب الطلب', edit: 'عدّل الطلب', replace: 'عدّل المنتجات (طلب جديد بدل القديم)' };

export function OrderEditsCard({ edits = [] }) {
  return (
    <Card title="سجل التعديلات">
      {!edits.length ? (
        <p className="muted">مفيش تعديلات على الطلب ده.</p>
      ) : (
        <ul className="simple-list">
          {edits.map((e) => (
            <li key={e._id}>
              <div>
                <strong>{e.byName || 'النظام'}</strong> {KINDS[e.kind]}{' '}
                {e.state === 'failed' && <Badge tone="danger">ما اتحفظش</Badge>}
                {e.state === 'running' && <Badge tone="warning">لسه بيتعمل</Badge>}
              </div>
              <ChangeList changes={e.changes} />
              {e.state === 'failed' && e.error && <p className="muted small">{e.error}</p>}
              {e.kind === 'edit' && e.note === 'failed' && <p className="muted small">الملحوظة ما وصلتش ايزي اوردرز، والتعديل محفوظ هنا.</p>}
              <div className="muted small">{formatDateTime(e.createdAt)}</div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
