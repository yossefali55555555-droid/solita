import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useToast } from '../../components/Toast.jsx';
import { useAction } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';

/** An order he is carrying was cancelled or taken from him: stays on every page until he answers. */
export function StopCards({ stops, onSeen }) {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [confirm, saving] = useAction(async (id) => {
    try {
      await api.post(`/auth/notifications/${id}/seen`);
      toast.success('تم التأكيد');
      onSeen();
    } catch (err) {
      toast.error(err.message);
    }
  });
  // He pressed «تمام، شفت» on the notification itself.
  const pressed = params.get('seen');
  const done = useRef(null);
  useEffect(() => {
    if (!pressed || done.current === pressed) return;
    done.current = pressed;
    setParams((p) => { p.delete('seen'); return p; }, { replace: true });
    confirm(pressed);
  }, [pressed, confirm, setParams]);

  return stops.map((n) => (
    <section key={n._id} className="stop-card" role="alert">
      <h2>{n.message}</h2>
      <p>لا تسلّمه للعميل، وارجع به إلى المخزن.</p>
      <button type="button" disabled={saving} onClick={() => confirm(n._id)}>تمام، شفت</button>
    </section>
  ));
}
