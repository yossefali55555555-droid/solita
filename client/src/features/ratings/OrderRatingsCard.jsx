import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime } from '../../utils/format.js';
import { usePermissions } from '../auth/permissions.js';
import { ratingMessage } from '../whatsapp/orderMessages.js';
import { logWhatsAppClick, whatsappLink } from '../whatsapp/whatsapp.js';
import { RatingAnswers, ScoreLine } from './RatingBits.jsx';
import { BAD_STARS, linkState } from './ratingUi.js';

/** On the order's page: the customer's rating (sent or not, and the answers) next to the courier's rating of him. */
export function OrderRatingsCard({ order, template, canEdit, onChanged }) {
  const toast = useToast();
  const perms = usePermissions();
  const { data, error, loading, reload } = useAsync(() => api.get(`/admin/orders/${order._id}/ratings`), [order._id, order.deliveryStatus, order.isTest]);
  const [busy, setBusy] = useState(false);
  const phone = order.customer?.phone;
  const refresh = () => {
    reload({ silent: true });
    onChanged?.();
  };

  const send = async () => {
    const tab = window.open('', '_blank'); // now: browsers block a tab opened after an await
    setBusy(true);
    try {
      const { path } = await api.post(`/admin/orders/${order._id}/rating-link`);
      const text = ratingMessage(order, `${window.location.origin}${path}`, template);
      const href = whatsappLink(phone, text);
      // The log keeps the message without the customer's own link.
      logWhatsAppClick({ kind: 'order', id: order._id, text: ratingMessage(order, '(رابط التقييم)', template) });
      if (tab) tab.location.href = href;
      else window.location.href = href;
      reload({ silent: true });
    } catch (err) {
      tab?.close();
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) return <Card title="التقييم"><LoadingState /></Card>;
  if (error) return <Card title="التقييم"><ErrorState error={error} onRetry={reload} /></Card>;
  if (!data.delivered && !data.scores.length && !data.scoreWaiting) return null; // nothing to rate yet

  const { rating, scores } = data;
  const state = linkState(data);
  const bothBad = rating && !rating.voided && rating.courierPart?.stars <= BAD_STARS && scores.some((s) => !s.voided && s.stars <= BAD_STARS);
  return (
    <Card
      title="التقييم"
      actions={canEdit && data.canSend && phone && template && (
        <Button size="sm" className="btn--whatsapp" loading={busy} onClick={send}>{data.sentAt ? 'إعادة إرسال التقييم عبر واتساب' : 'إرسال التقييم عبر واتساب'}</Button>
      )}
    >
      {bothBad && <div className="alert alert--warning"><strong>كل طرف قيّم الآخر تقييمًا سيئًا.</strong> يُفضَّل سماع الطرفين قبل اتخاذ قرار.</div>}
      <div className="grid-2 rating-sides">
        <section>
          <h3 className="section-title">تقييم العميل للتجربة</h3>
          {data.delivered && (
            <p><Badge tone={state.tone}>{state.text}</Badge> {state.at && <span className="muted small">{formatDateTime(state.at)}{!rating && !data.sentAt ? ' (بالبريد)' : ''}</span>}</p>
          )}
          {!data.delivered && <p className="muted">يُرسل بعد «تم التسليم».</p>}
          {data.delivered && !rating && !data.on && <p className="muted small">تقييم العملاء متوقف الآن{perms.can('couriers') ? <>. يمكن للأدمن تشغيله من <Link className="link" to="/admin/ratings">صفحة التقييمات</Link></> : ''}.</p>}
          {rating && <RatingAnswers rating={rating} canCorrect={perms.isAdmin} onChanged={refresh} />}
        </section>
        <section>
          <h3 className="section-title">تقييم المندوب للعميل</h3>
          {scores.length ? (
            <ul className="simple-list">{scores.map((s) => <ScoreLine key={s._id} score={s} canCorrect={perms.isAdmin} onChanged={refresh} />)}</ul>
          ) : (
            <p className="muted">{data.scoreWaiting ? 'لم يُقيّم المندوب العميل بعد.' : 'لا يوجد تقييم.'}</p>
          )}
        </section>
      </div>
    </Card>
  );
}
