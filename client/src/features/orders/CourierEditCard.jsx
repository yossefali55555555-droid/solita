import { useToast } from '../../components/Toast.jsx';
import { useAction } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime, orderNumber } from '../../utils/format.js';
import { ChangeList } from './ChangeList.jsx';

export const editUnseen = (order) => Boolean(order.courierEdit?.at) && !order.courierEdit.seenAt;

/** An order he carries was edited: what changed, and one button. The server refuses his reports until he presses it. */
export function CourierEditCard({ order, onSeen }) {
  const toast = useToast();
  const [confirm, saving] = useAction(async () => {
    try {
      await api.post(`/courier/orders/${order._id}/edit-seen`);
      toast.success('تم التأكيد');
      onSeen();
    } catch (err) {
      toast.error(err.message);
    }
  });
  if (!editUnseen(order)) return null;
  return (
    <section className="edit-card" role="alert">
      <h2>طلب <span className="mono" dir="ltr">{orderNumber(order)}</span> اتعدّل وهو معاك</h2>
      <p className="muted small">{formatDateTime(order.courierEdit.at)}</p>
      <ChangeList changes={order.courierEdit.changes || []} />
      <p>مش هتقدر تسجّل تسليم الطلب قبل ما تأكد.</p>
      <button type="button" className="btn btn--primary btn--lg btn--block" disabled={saving} onClick={confirm}>شفت التعديل</button>
    </section>
  );
}
