import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge, Button, Card, ConfirmDialog, DefinitionList, Field, Modal, PageHeader } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { ReviewStatusBadge } from '../../components/StatusBadges.jsx';
import { useToast } from '../../components/Toast.jsx';
import { usePermissions } from '../../features/auth/permissions.js';
import { refreshNavCounts } from '../../features/nav/sections.js';
import { PrintPortal } from '../../features/labels/LabelSheets.jsx';
import { usePrintLabels } from '../../features/labels/usePrintLabels.js';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime, formatMoney, orderNumber } from '../../utils/format.js';
import { exchangeContext } from '../../features/exchanges/exchangeMessages.js';
import { MessagesCard } from '../../features/exchanges/MessagesCard.jsx';
import { ExchangeKindBadge, ExchangeStatusBadge, PairLines } from '../../features/exchanges/ExchangeBits.jsx';
import { CONDITION_LABELS, courierMoney, differenceText, FAILURE_LABELS, KIND_LABELS, moneySentence, OUTCOME_LABELS, REASON_LABELS, shoeText } from '../../features/exchanges/exchangeUi.js';

function ReasonModal({ title, label, confirmLabel, busy, onClose, onConfirm }) {
  const [reason, setReason] = useState('');
  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>رجوع</Button>
          <Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={() => onConfirm(reason.trim())}>{confirmLabel}</Button>
        </>
      }
    >
      <Field label={label} required>
        {(id) => <textarea id={id} className="input" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
    </Modal>
  );
}

function AssignCard({ x, act, busy }) {
  const couriers = useAsync(() => api.get('/admin/couriers-brief'), []);
  const [courierId, setCourierId] = useState('');
  const list = (couriers.data?.items || []).filter((c) => c.isActive && c.id !== x.courier?._id);
  return (
    <Card title="المندوب">
      <p>{x.courier ? <>مع <strong>{x.courier.name}</strong></> : 'لسه من غير مندوب. ممكن كمان أي مندوب ياخده لما يمسح الملصق.'}</p>
      <div className="inline-form">
        <select className="input" aria-label="اختار مندوب" value={courierId} onChange={(e) => setCourierId(e.target.value)}>
          <option value="">اختار مندوب...</option>
          {list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <Button loading={busy} disabled={!courierId} onClick={async () => (await act('patch', 'assignment', { courierId }, 'اتعيّن المندوب')) && setCourierId('')}>{x.courier ? 'غيّر المندوب' : 'عيّن'}</Button>
        {x.courier && <Button variant="secondary" loading={busy} onClick={() => act('patch', 'assignment', { courierId: null }, 'اتشال المندوب')}>شيل المندوب</Button>}
      </div>
      {x.amount < 0 && <p className="small">المندوب هيوصله إشعار إنه لازم يكون معاه {formatMoney(-x.amount)} كاش.</p>}
    </Card>
  );
}

function ReviewCard({ x, report, act, busy }) {
  const [rejecting, setRejecting] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const differs = report.amount !== report.expected;
  return (
    <Card title="تقرير المندوب مستني موافقتك">
      <DefinitionList
        items={[
          ['النتيجة', OUTCOME_LABELS[report.outcome]],
          ['المندوب', `${report.courier?.name || ''} — ${formatDateTime(report.at)}`],
          report.outcome === 'done' && ['الفلوس', <span key="m" className={differs ? 'text-danger' : ''}>{report.amount > 0 ? `حصّل ${formatMoney(report.amount)}` : report.amount < 0 ? `دفع للعميل ${formatMoney(-report.amount)}` : 'مفيش'}{differs ? ` (المفروض: ${courierMoney(report.expected)})` : ''}</span>],
          report.note && ['ملاحظته', report.note],
        ]}
      />
      <div className="action-list">
        <Button variant="success" onClick={() => setConfirm(true)}>موافق</Button>
        <Button variant="danger" onClick={() => setRejecting(true)}>ارفض التقرير</Button>
      </div>
      <ConfirmDialog
        open={confirm}
        title="تأكيد التقرير"
        message={report.outcome === 'done' ? `هتأكد إن ${KIND_LABELS[x.kind]} تم. مينفعش يترجع فيها.` : 'هتأكد إن العميل رفض، والحذاء الجديد راجع المخزن.'}
        confirmLabel="موافق"
        loading={busy}
        onClose={() => setConfirm(false)}
        onConfirm={async () => {
          await act('post', 'approve', undefined, 'اتوافق على التقرير');
          setConfirm(false);
        }}
      />
      {rejecting && (
        <ReasonModal title="رفض التقرير" label="السبب (المندوب هيشوفه)" confirmLabel="ارفض" busy={busy} onClose={() => setRejecting(false)}
          onConfirm={async (reason) => (await act('post', 'reject', { reason }, 'اترفض التقرير ورجع للمندوب')) && setRejecting(false)} />
      )}
    </Card>
  );
}

function InspectCard({ x, act, busy }) {
  const [conditions, setConditions] = useState({});
  const [refund, setRefund] = useState(null);
  const [note, setNote] = useState('');
  const asksRefund = x.kind === 'return' && x.refundAmount > 0;
  const ready = x.pairs.every((p) => conditions[p.n]) && (!asksRefund || refund === true || (refund === false && note.trim().length >= 3));
  const send = () =>
    act('post', 'inspect', {
      pairs: x.pairs.map((p) => ({ n: p.n, condition: conditions[p.n] })),
      note: note.trim() || undefined,
      ...(asksRefund ? { refundApproved: refund } : {}),
    }, 'اتسجلت المعاينة');
  return (
    <Card title="معاينة المخزن">
      {x.pairs.map((p) => (
        <fieldset key={p.n} className="radio-list">
          <legend>{shoeText(p.old)}</legend>
          {Object.entries(CONDITION_LABELS).map(([value, text]) => (
            <label key={value} className="radio">
              <input type="radio" name={`condition-${p.n}`} checked={conditions[p.n] === value} onChange={() => setConditions({ ...conditions, [p.n]: value })} />
              <span>{text}</span>
            </label>
          ))}
        </fieldset>
      ))}
      {asksRefund && (
        <fieldset className="radio-list">
          <legend>نرد للعميل {formatMoney(x.refundAmount)}؟</legend>
          <label className="radio">
            <input type="radio" name="refund" checked={refund === true} onChange={() => setRefund(true)} />
            <span>أيوه، يتحط في «فلوس لازم ترجع لعملاء»</span>
          </label>
          <label className="radio">
            <input type="radio" name="refund" checked={refund === false} onChange={() => setRefund(false)} />
            <span>لأ، الحذاء مش في حالة تسمح</span>
          </label>
        </fieldset>
      )}
      <Field label={refund === false ? 'ليه المبلغ مش هيترد؟ (مطلوب)' : 'ملاحظة (اختياري)'}>
        {(id) => <textarea id={id} className="input" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
      <Button loading={busy} disabled={!ready} onClick={send}>سجّل المعاينة</Button>
    </Card>
  );
}

function StockCard({ x, canEdit, act, busy }) {
  if (!x.stockTasks.length) return null;
  return (
    <Card title="المخزون على الموقع">
      <p className="muted small">بيتعدّل على ايزي اوردرز لوحده خلال دقايق. دوس «عدّلته بإيدي» بس لو غيّرت الكمية هناك بنفسك.</p>
      <ul className="simple-list">
        {x.stockTasks.map((t) => (
          <li key={t._id} className="row-between">
            <span>{t.kind === 'decrease' ? 'نقّص واحد من' : 'رجّع واحد لـ'} <strong>{t.text}</strong></span>
            {t.doneAt ? (
              <span className="text-success small">اتعدّل{t.doneBy?.name && ` · ${t.doneBy.name}`}</span>
            ) : canEdit ? (
              <Button size="sm" variant="secondary" loading={busy} onClick={() => act('post', 'stock-done', { taskId: t._id }, 'اتعلّم عليه')}>عدّلته بإيدي</Button>
            ) : <span className="text-warning small">لسه</span>}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function parcelPlace(p, x) {
  if (p.type === 'E' && x.outcome === 'done') return 'اتسلّم للعميل';
  if (p.warehouseAt) return `وصل المخزن ${formatDateTime(p.warehouseAt)}`;
  if (p.pickedUpAt) return `مع المندوب من ${formatDateTime(p.pickedUpAt)}`;
  return p.type === 'E' ? 'في المخزن' : 'كيس فاضي للحذاء القديم';
}

export function ExchangeDetailPage() {
  const { id } = useParams();
  const toast = useToast();
  const perms = usePermissions();
  const { data, error, loading, reload } = useAsync(() => api.get(`/admin/exchanges/${id}`), [id]);
  const [labels, printSheets] = usePrintLabels();
  const [cancelling, setCancelling] = useState(false);
  const [refunded, setRefunded] = useState(false);

  // Every button goes through here. true = done.
  const [act, busy] = useAction(async (method, path, body, message) => {
    try {
      await api[method](`/admin/exchanges/${id}/${path}`, body);
      toast.success(message);
      reload({ silent: true });
      refreshNavCounts();
      return true;
    } catch (err) {
      toast.error(err.details?.[0]?.message || err.message);
      reload({ silent: true });
      return false;
    }
  });
  const [print, printing] = useAction(async () => {
    try {
      printSheets((await api.post('/admin/exchanges/print', { ids: [id] })).labels);
      reload({ silent: true });
      refreshNavCounts();
    } catch (err) {
      toast.error(err.message);
    }
  });

  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const x = data.exchange;
  const c = x.order?.customer || {};
  const before = ['open', 'failed'].includes(x.status);
  const canOrders = perms.can('orders', 'edit');
  const canOrdersView = perms.can('orders');
  const canPrint = perms.can('warehouse', 'edit') && perms.field('customerPhone') && ['open', 'out', 'failed'].includes(x.status);
  const report = x.reports.at(-1);

  return (
    <>
      <PageHeader
        back={perms.can('orders') ? '/admin/exchanges' : undefined}
        title={<>{KIND_LABELS[x.kind]} للطلب <span className="mono">{orderNumber(x.order)}</span></>}
        subtitle={`اتسجل ${formatDateTime(x.createdAt)} — ${x.createdBy?.name || ''}`}
        actions={
          <>
            {canPrint && <Button variant={x.labels?.printedAt ? 'secondary' : 'primary'} loading={printing} onClick={print}>{x.labels?.printedAt ? 'اطبع الملصقات تاني' : 'اطبع الملصقات'}</Button>}
            {canOrders && before && <Button variant="danger" onClick={() => setCancelling(true)}>إلغاء {KIND_LABELS[x.kind]}</Button>}
          </>
        }
      />
      <div className="badge-stack">
        <ExchangeKindBadge kind={x.kind} />
        <ExchangeStatusBadge status={x.status} />
        {x.isTest && <Badge tone="demo">تجريبي</Badge>}
        {before && !x.labels?.printedAt && <Badge tone="warning">الملصقات لسه ماتطبعتش</Badge>}
      </div>

      {x.status === 'review' && report && perms.can('reviews', 'edit') && <ReviewCard x={x} report={report} act={act} busy={busy} />}
      {x.status === 'inspection' && perms.can('warehouse', 'edit') && <InspectCard x={x} act={act} busy={busy} />}
      {x.status === 'returning' && <div className="alert alert--info">مستنيين {x.outcome === 'refused' ? 'الحذاء الجديد يرجع' : 'كيس الرجوع يوصل'} المخزن: امسح الملصق من صفحة المرتجعات.</div>}
      {x.refund?.at && (
        <div className={`alert alert--${x.refund.resolvedAt ? 'success' : 'warning'} row-between`}>
          <span>{x.refund.resolvedAt ? `اترد للعميل ${formatMoney(x.refund.amount)} — ${x.refund.resolvedBy?.name || ''} ${formatDateTime(x.refund.resolvedAt)}` : `مطلوب تحويل ${formatMoney(x.refund.amount)} للعميل`}</span>
          {!x.refund.resolvedAt && perms.can('cash', 'edit') && <Button size="sm" onClick={() => setRefunded(true)}>تم الرد</Button>}
        </div>
      )}
      {x.cancellation?.at && <div className="alert alert--danger">اتلغى: {x.cancellation.reason} — {x.cancellation.by?.name}</div>}

      <div className="grid-2">
        <Card title="التفاصيل">
          <DefinitionList
            items={[
              ['السبب', REASON_LABELS[x.reason]],
              x.note && ['ملاحظة', x.note],
              x.request && canOrdersView && ['طلب العميل', <Link key="r" className="link" to={`/admin/exchanges/requests/${x.request}`}>شوف الطلب والصور</Link>],
              ['الفلوس', <strong key="money">{moneySentence(x)}</strong>],
              x.kind === 'exchange' && ['فرق السعر', differenceText(x.difference)],
              ['التوصيل', x.fee > 0 ? `على العميل ${formatMoney(x.fee)}` : 'على سوليتا'],
              x.shippingRefund > 0 && ['شحن الطلب الأصلي', `بيرجع ${formatMoney(x.shippingRefund)}`],
              x.inspection?.at && ['المعاينة', `${x.inspection.by?.name || ''} — ${formatDateTime(x.inspection.at)}${x.inspection.note ? ` — ${x.inspection.note}` : ''}`],
              x.inspection?.refundApproved === false && x.kind === 'return' && ['رد الفلوس', 'اترفض في المعاينة'],
            ]}
          />
          <PairLines pairs={x.pairs} />
        </Card>
        <Card title="العميل" actions={perms.can('orders') && <Link className="btn btn--secondary btn--sm" to={`/admin/orders/${x.order?._id}`}>افتح الطلب</Link>}>
          <DefinitionList
            items={[
              ['الاسم', c.name],
              c.phone && ['الهاتف', <span key="p" className="mono" dir="ltr">{c.phone}</span>],
              ['العنوان', `${c.government || ''}${c.area ? ` — ${c.area}` : ''} — ${c.address || ''}`],
            ]}
          />
        </Card>
      </div>

      {canOrders && before && <AssignCard x={x} act={act} busy={busy} />}
      {!before && x.courier && <p className="muted">المندوب: {x.courier.name}</p>}

      {canOrdersView && c.phone && !['cancelled', 'refused'].includes(x.status) && <MessagesCard key={x.status} context={exchangeContext(x)} phone={x.contact?.phone || c.phone} />}

      <Card title="الملصقات">
        <ul className="simple-list">
          {x.parcels.map((p) => (
            <li key={`${p.type}${p.n}`}>
              <strong className="mono" dir="ltr">{p.type}{p.n}</strong> {p.type === 'E' ? 'الحذاء الجديد' : 'كيس الرجوع'}: {p.content} <span className="muted small">({parcelPlace(p, x)})</span>
            </li>
          ))}
        </ul>
      </Card>

      <StockCard x={x} canEdit={canOrders} act={act} busy={busy} />

      {(x.attempts.length > 0 || x.reports.length > 0) && (
        <Card title="سجل المندوب">
          <ul className="simple-list">
            {x.attempts.map((a) => <li key={a._id}>محاولة ماتمتش: {FAILURE_LABELS[a.reason] || a.reason}{a.note ? ` — ${a.note}` : ''} <span className="muted small">{formatDateTime(a.at)}</span></li>)}
            {x.reports.map((r) => (
              <li key={r._id}>
                {OUTCOME_LABELS[r.outcome]} — {r.amount === 0 ? 'من غير فلوس' : r.amount > 0 ? `حصّل ${formatMoney(r.amount)}` : `دفع للعميل ${formatMoney(-r.amount)}`}{r.note ? ` — ${r.note}` : ''} <ReviewStatusBadge status={r.status} />
                {r.rejectionReason && <span className="text-danger small"> {r.rejectionReason}</span>} <span className="muted small">{r.courier?.name} · {formatDateTime(r.at)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {cancelling && (
        <ReasonModal title={`إلغاء ${KIND_LABELS[x.kind]}`} label="السبب" confirmLabel="الغيه" busy={busy} onClose={() => setCancelling(false)}
          onConfirm={async (reason) => (await act('post', 'cancel', { reason }, 'اتلغى')) && setCancelling(false)} />
      )}
      <ConfirmDialog
        open={refunded}
        title="تم الرد"
        message={`حوّلت ${formatMoney(x.refund?.amount)} للعميل فعلًا؟`}
        confirmLabel="أيوه، حوّلته"
        loading={busy}
        onClose={() => setRefunded(false)}
        onConfirm={async () => (await act('post', 'refund-done', {}, 'اتسجل إن المبلغ رجع للعميل')) && setRefunded(false)}
      />
      <PrintPortal labels={labels} />
    </>
  );
}
