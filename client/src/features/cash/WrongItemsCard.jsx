import { Link } from 'react-router-dom';
import { Button, Card } from '../../components/ui.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime } from '../../utils/format.js';

function CheckedButton({ id, onDone }) {
  const toast = useToast();
  const [mark, marking] = useAction(async () => {
    try {
      await api.post(`/admin/orders/${id}/wrong-item-checked`);
      toast.success('اتعلّم عليه إنه اتراجع');
      onDone();
    } catch (err) {
      toast.error(err.message);
    }
  });
  return (
    <Button size="sm" variant="secondary" loading={marking} onClick={mark}>
      اتراجعت
    </Button>
  );
}

/**
 * Feature 2-2: «اتبعت منتج غلط» — partial deliveries where the customer got a
 * different colour, model or size than ordered. Stays in «محتاجك» until checked.
 */
export function WrongItemsCard({ canEdit }) {
  const { data, reload } = useAsync(() => api.get('/admin/wrong-items'), []);
  const items = data?.items || [];
  if (!items.length) return null;
  return (
    <Card title={`اتبعت منتج غلط (${items.length})`}>
      <p className="muted small">العميل رجّع الطرد ده في تسليم جزء لأنه وصله غير اللي طلبه. شوف الغلطة حصلت فين في التجهيز، وبعدين دوس «اتراجعت».</p>
      <ul className="simple-list">
        {items.map((o) => (
          <li key={o._id} className="row-between">
            <span>
              <Link className="mono" to={`/admin/orders/${o._id}`}>{o.number}</Link>
              {' · '}
              {o.parcels.map((p) => (
                <span key={p.n}>
                  <span className="mono" dir="ltr">{p.n}/{o.total}</span> {p.content} {p.inWarehouse ? '(في المخزن)' : '(مع المندوب)'}{' '}
                </span>
              ))}
              {o.note && <span className="muted"> · {o.note}</span>}
              <span className="muted small"> · {o.courier} · {formatDateTime(o.at)}</span>
              {o.photo && (
                <>
                  {' · '}
                  <a href={`/api/admin/order-photos/${o.photo}`} target="_blank" rel="noopener noreferrer">الصورة</a>
                </>
              )}
            </span>
            {canEdit && <CheckedButton id={o._id} onDone={() => reload({ silent: true })} />}
          </li>
        ))}
      </ul>
    </Card>
  );
}
