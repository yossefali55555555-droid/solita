import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Badge, Button, Card, DefinitionList, Field, Modal, PageHeader } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { usePermissions } from '../../features/auth/permissions.js';
import { ExchangeKindBadge, PairLines, RequestStatusBadge } from '../../features/exchanges/ExchangeBits.jsx';
import { PlanBox } from '../../features/exchanges/NewExchangeModal.jsx';
import { FEE_REASONS, KIND_LABELS, moneySentence, REASON_LABELS } from '../../features/exchanges/exchangeUi.js';
import { requestContext } from '../../features/exchanges/exchangeMessages.js';
import { MessagesCard } from '../../features/exchanges/MessagesCard.jsx';
import { refreshNavCounts } from '../../features/nav/sections.js';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDate, formatDateTime, orderNumber } from '../../utils/format.js';

function Photos({ request }) {
  const [gone, setGone] = useState({});
  return (
    <Card title="صور العميل">
      <div className="request-photos">
        {request.photos.map((id, i) => {
          const src = `/api/admin/exchange-requests/${request._id}/photos/${id}`;
          return gone[id] ? (
            <p key={id} className="muted small">الصورة {i + 1} اتمسحت (الصور بتتحفظ 90 يوم)</p>
          ) : (
            <a key={id} href={src} target="_blank" rel="noopener noreferrer">
              <img src={src} alt={`صورة ${i + 1} من العميل`} loading="lazy" onError={() => setGone((g) => ({ ...g, [id]: true }))} />
            </a>
          );
        })}
      </div>
    </Card>
  );
}

function RejectModal({ busy, onClose, onConfirm }) {
  const [reason, setReason] = useState('');
  return (
    <Modal
      open
      title="رفض طلب العميل"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>رجوع</Button>
          <Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={() => onConfirm(reason.trim())}>ارفض الطلب</Button>
        </>
      }
    >
      <Field label="السبب" required hint="العميل هيقراه في الإيميل وفي صفحة طلبه، فاكتبه بالفصحى">
        {(id) => <textarea id={id} className="input" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
    </Modal>
  );
}

/** Confirm the reason (it decides who pays the delivery), see the money from the server, answer. */
function AnswerCard({ request, onAnswered }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [reason, setReason] = useState(request.reason);
  const [note, setNote] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState({ key: '', plan: null, error: '' });
  const [rejecting, setRejecting] = useState(false);
  const url = `/admin/exchange-requests/${request._id}`;
  const key = `${reason}|${attempt}`;
  // Never an old number: an answer only counts for the reason it was worked out for.
  const plan = result.key === key ? result.plan : null;
  const planError = result.key === key ? result.error : '';

  useEffect(() => {
    let live = true;
    api
      .get(`${url}/preview`, { reason })
      .then((res) => live && setResult({ key, plan: res.plan, error: '' }))
      .catch((err) => live && setResult({ key, plan: null, error: err.message }));
    return () => {
      live = false;
    };
  }, [url, reason, key]);

  const changed = plan && (plan.amount !== request.shown.amount || plan.refundAmount !== request.shown.refundAmount);
  const failed = (err) => {
    toast.error(err.details?.[0]?.message || err.message);
    if (err.code === 'ALREADY_ANSWERED') onAnswered();
    else setAttempt((a) => a + 1);
  };
  const [approve, approving] = useAction(async () => {
    try {
      const { exchange } = await api.post(`${url}/approve`, { reason, note: note.trim() || undefined, shown: { amount: plan.amount, refundAmount: plan.refundAmount } });
      toast.success(`اتوافق على ${KIND_LABELS[request.kind]}. الخطوة الجاية: اطبع الملصقات وعيّن مندوب.`);
      refreshNavCounts();
      navigate(`/admin/exchanges/${exchange._id}`);
    } catch (err) {
      failed(err);
    }
  });
  const [reject, sending] = useAction(async (text) => {
    try {
      await api.post(`${url}/reject`, { reason: text });
      toast.success('اترفض الطلب والعميل هيشوف السبب');
      setRejecting(false);
      refreshNavCounts();
      onAnswered();
    } catch (err) {
      setRejecting(false);
      failed(err);
    }
  });

  return (
    <Card title="ردك على الطلب">
      <Field label="السبب" hint="العميل اختاره. غيّره لو طلع حاجة تانية، لأنه بيحدد التوصيل على مين.">
        {(id) => (
          <select id={id} className="input" value={reason} onChange={(e) => setReason(e.target.value)}>
            {Object.entries(REASON_LABELS).map(([value, text]) => (
              <option key={value} value={value}>{text} ({FEE_REASONS.includes(value) ? 'التوصيل على العميل' : 'التوصيل علينا'})</option>
            ))}
          </select>
        )}
      </Field>
      <Field label="ملاحظة للمندوب (اختياري)">
        {(id) => <textarea id={id} className="input" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
      {!plan && !planError && <p className="muted small" role="status">بيحسب المبلغ…</p>}
      {planError && <p className="form-error" role="alert">{planError} <button type="button" className="link" onClick={() => setAttempt((a) => a + 1)}>احسب تاني</button></p>}
      {plan && <PlanBox plan={plan} />}
      {changed && <div className="alert alert--warning">العميل كان شايف مبلغ مختلف: {moneySentence({ ...request.shown, kind: request.kind })}. كلّمه قبل ما توافق.</div>}
      <div className="action-list">
        <Button variant="success" loading={approving} disabled={!plan || sending} onClick={approve}>وافق وسجّل {KIND_LABELS[request.kind]}</Button>
        <Button variant="danger" disabled={approving} onClick={() => setRejecting(true)}>ارفض</Button>
      </div>
      {rejecting && <RejectModal busy={sending} onClose={() => setRejecting(false)} onConfirm={reject} />}
    </Card>
  );
}

/** Feature 2-4: one request a customer sent from the site. */
export function ExchangeRequestPage() {
  const { id } = useParams();
  const perms = usePermissions();
  const { data, error, loading, reload } = useAsync(() => api.get(`/admin/exchange-requests/${id}`), [id]);
  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const r = data.request;
  const c = r.order?.customer || {};
  const phone = r.phone || c.phone;

  return (
    <>
      <PageHeader
        back="/admin/exchanges?tab=requests"
        title={<>طلب {KIND_LABELS[r.kind]} للطلب <span className="mono">{orderNumber(r.order)}</span></>}
        subtitle={`العميل بعته من الموقع ${formatDateTime(r.createdAt)}`}
      />
      <div className="badge-stack">
        <ExchangeKindBadge kind={r.kind} />
        <RequestStatusBadge status={r.status} />
        {r.isTest && <Badge tone="demo">تجريبي</Badge>}
      </div>
      {r.status === 'approved' && r.exchange && (
        <div className="alert alert--success row-between">
          <span>وافق عليه {r.decidedBy?.name} — {formatDateTime(r.decidedAt)}{r.exchange.reason !== r.reason ? ` (السبب اتغيّر لـ «${REASON_LABELS[r.exchange.reason]}»)` : ''}</span>
          <Link className="btn btn--secondary btn--sm" to={`/admin/exchanges/${r.exchange._id}`}>افتح {KIND_LABELS[r.kind]}</Link>
        </div>
      )}
      {r.status === 'rejected' && <div className="alert alert--danger">رفضه {r.decidedBy?.name} — {formatDateTime(r.decidedAt)}. السبب: {r.rejectionReason}</div>}

      <div className="grid-2">
        <Card title="العميل طلب إيه">
          <DefinitionList
            items={[
              ['السبب', REASON_LABELS[r.reason]],
              r.note && ['كلام العميل', r.note],
              ['استلم الطلب يوم', formatDate(r.order?.deliveredAt)],
              ['الفلوس اللي شافها', moneySentence({ ...r.shown, kind: r.kind })],
            ]}
          />
          <PairLines pairs={r.pairs} />
        </Card>
        <Card title="العميل" actions={<Link className="btn btn--secondary btn--sm" to={`/admin/orders/${r.order?._id}`}>افتح الطلب</Link>}>
          <DefinitionList
            items={[
              ['الاسم', c.name],
              c.phone && ['هاتف الطلب', <span key="p" className="mono" dir="ltr">{c.phone}</span>],
              r.phone && ['واتساب للمتابعة', <span key="w" className="mono" dir="ltr">{r.phone}</span>],
              r.email && ['الإيميل', <span key="e" dir="ltr">{r.email}</span>],
            ]}
          />
          {r.phone && r.phoneDiffers && <div className="alert alert--warning">رقم الواتساب ده غير الأرقام اللي على الطلب.</div>}
          {r.emailDiffers && <div className="alert alert--warning">الإيميل ده غير الإيميل اللي على الطلب. اتأكد من العميل لو شاكك.</div>}
        </Card>
      </div>
      <Photos request={r} />
      {r.status === 'pending' && perms.can('orders', 'edit') && <AnswerCard request={r} onAnswered={() => reload({ silent: true })} />}
      {phone && <MessagesCard key={r.status} context={requestContext(r)} phone={phone} />}
    </>
  );
}
