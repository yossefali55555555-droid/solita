import { PageTabs } from '../../components/PageTabs.jsx';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, Card, ConfirmDialog, DefinitionList, Field, Modal, PageHeader } from '../../components/ui.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import {
  DeliveryStatusBadge,
  DemoBadge,
  OrderSyncBadge,
  ReviewStatusBadge,
  ReviewSyncBadge,
  SourceStatusBadge,
  SyncOperationBadge,
} from '../../components/StatusBadges.jsx';
import { Timeline } from '../../components/Timeline.jsx';
import { ConfirmReturnModal } from '../../components/ConfirmReturnModal.jsx';
import { useToast } from '../../components/Toast.jsx';
import { usePermissions } from '../../features/auth/permissions.js';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { FAILURE_REASON_LABELS, PAYMENT_STATUS_LABELS, PREP_STAGES, SOURCE_STATUS_LABELS, label } from '../../utils/labels.js';
import { formatDateTime, formatMoney, orderNumber } from '../../utils/format.js';
import { PARTIAL_REASONS } from '../courier/partialDelivery.js';
import { PrintPortal } from '../../features/labels/LabelSheets.jsx';
import { OpenTicketLink } from '../../features/tickets/ticketUi.jsx';
import { OrderWhatsAppButtons } from '../../features/whatsapp/OrderWhatsAppButtons.jsx';
import { ComplaintsCard } from '../../features/complaints/ComplaintsCard.jsx';
import { OrderExchangesCard } from '../../features/exchanges/OrderExchangesCard.jsx';
import { OrderRatingsCard } from '../../features/ratings/OrderRatingsCard.jsx';
import { trackingUrl } from '../../features/whatsapp/orderMessages.js';
import { EditOrderModal } from '../../features/orders/EditOrderModal.jsx';
import { ChannelBadge, OrderEditAlerts, OrderEditsCard } from '../../features/orders/OrderEditBits.jsx';
import { canEditOrder } from '../../features/orders/orderEdit.js';
import { FollowUpCard } from '../../features/orders/FollowUpCard.jsx';
import { OrderActivityCard } from '../../features/activity/OrderActivityCard.jsx';
import { CustomerRecordCard, NotesCard, SessionCard } from '../../features/orders/OrderInsights.jsx';

const CUSTOMER_EMAIL_STATE = {
  pending: 'في الانتظار',
  sending: 'جارٍ الإرسال',
  sent: 'أُرسل',
  skipped: 'لم يُرسل',
  failed: 'فشل',
  expired: 'انتهت مهلته',
  unknown: 'غير معروف هل أُرسل',
};
const CUSTOMER_EMAIL_REASON = {
  no_email: 'لا يوجد بريد للعميل',
  test_order: 'طلب تجريبي',
  demo_order: 'طلب عرض',
  no_test_inbox: 'لا يوجد بريد تجربة',
  mail_not_configured: 'البريد غير مُعدّ',
  duplicate: 'مكرر',
  too_old: 'مرّ عليه يوم',
  replaced: 'اتعمل بداله طلب جديد',
  request_missing: 'الطلب غير موجود',
  run_died: 'توقف التشغيل أثناء الإرسال',
};

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for browsers that block the clipboard API.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

function parcelState(p) {
  if (p.warehouseAt) return `وصل المخزن ${formatDateTime(p.warehouseAt)}`;
  if (p.pickedUpAt) return `مع المندوب منذ ${formatDateTime(p.pickedUpAt)}`;
  return 'في المخزن (لم يُستلم)';
}

/** Parcels of the order with their QR scan history, and a print button. */
function ParcelsCard({ order, onPrinted }) {
  const toast = useToast();
  const canPrint = usePermissions().can('warehouse', 'edit');
  const [labels, setLabels] = useState(null);
  const printable = ['new', 'assigned', 'out_for_delivery', 'failed'].includes(order.deliveryStatus);
  const [print, printing] = useAction(async () => {
    try {
      const res = await api.post('/admin/labels/print', { orderIds: [order._id] });
      setLabels(res.labels);
      setTimeout(() => window.print(), 300);
      window.addEventListener('afterprint', () => setLabels(null), { once: true });
      onPrinted();
    } catch (err) {
      toast.error(err.message);
    }
  });
  const parcels = order.parcels || [];
  const printed = Boolean(order.labels?.printedAt);
  return (
    <Card
      title="الطرود والبوليصة"
      actions={
        printable && canPrint && (
          <Button size="sm" variant={printed ? 'secondary' : 'primary'} loading={printing} onClick={print}>
            {printed ? 'إعادة طباعة البوليصة' : 'طباعة البوليصة'}
          </Button>
        )
      }
    >
      {order.labels?.needsReprint && <div className="alert alert--warning">{order.labels.reprintReason || 'البوليصة تحتاج إعادة طباعة'}</div>}
      {!printed ? (
        <p className="muted">لم تُطبع البوليصة بعد. لا يستطيع المندوب استلام الطلب قبل طباعتها ومسح كل الطرود. بعد الطباعة يمكنك إسناده لمندوب، أو يأخذه أي مندوب بمسح البوليصة.</p>
      ) : (
        <>
          <p className="muted small">
            طُبعت {formatDateTime(order.labels.printedAt)}
            {order.labels.printCount > 1 ? ` · ${order.labels.printCount} مرات` : ''}
          </p>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>الطرد</th>
                  <th>المحتوى</th>
                  <th>الحالة</th>
                </tr>
              </thead>
              <tbody>
                {parcels.map((p) => (
                  <tr key={p.n}>
                    <td className="mono" dir="ltr">{p.n}/{parcels.length}</td>
                    <td>{p.content}</td>
                    <td className="small">{parcelState(p)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <PrintPortal labels={labels} />
    </Card>
  );
}

const ASSIGNABLE = ['new', 'assigned', 'out_for_delivery', 'failed'];
const CANCELLABLE = ['new', 'assigned', 'out_for_delivery', 'failed'];
// Feature 1b: the stage changes while the order is new or with a courier who has not left yet.
const STAGE_EDITABLE = ['new', 'assigned'];
// A cancelled/returned order whose EasyOrders status is one of these reopens at once (nothing is sent).
const REOPEN_KEEPS_SOURCE = ['confirmed', 'processing', 'waiting_for_pickup'];
const EMAIL_STATUS_LABELS = { ...SOURCE_STATUS_LABELS, reopened: 'إعادة تفعيل الطلب', exchange_received: 'وصلنا طلب الاستبدال أو الاسترجاع', exchange_approved: 'الموافقة على الاستبدال أو الاسترجاع', exchange_rejected: 'رفض الاستبدال أو الاسترجاع', edited: 'تعديل الطلب', edit_rejected: 'رفض طلب التعديل' };

/** Stages the admin may pick from the current EasyOrders status (same rules as the server). */
function stageOptions(order) {
  if (!STAGE_EDITABLE.includes(order.deliveryStatus)) return [];
  if (order.sourceStatus === 'canceled') return order.deliveryStatus === 'new' ? ['confirmed'] : [];
  if (order.sourceStatus === 'paid') return ['processing', 'waiting_for_pickup'];
  if (!PREP_STAGES.includes(order.sourceStatus)) return [];
  return PREP_STAGES.filter((st) => st !== order.sourceStatus);
}

export function OrderDetailPage() {
  const perms = usePermissions();
  const canEdit = perms.can('orders', 'edit'); // «مشاهدة» only: no action buttons
  const { id } = useParams();
  const toast = useToast();
  const navigate = useNavigate();
  const [editTab, setEditTab] = useState(null); // phase 4: the open edit form, on this tab
  const detail = useAsync(() => api.get(`/admin/orders/${id}`), [id]);
  const events = useAsync(() => api.get(`/admin/orders/${id}/events`), [id]);
  const couriers = useAsync(() => api.get('/admin/couriers-brief'), []);
  const settings = useAsync(() => api.get('/admin/wa-templates'), []);
  const waTemplates = settings.data?.templates
    ? { coupon: settings.data.templates.couponWhatsappTemplate, confirm: settings.data.templates.confirmWhatsappTemplate, rating: settings.data.templates.ratingWhatsappTemplate }
    : null;

  const [courierId, setCourierId] = useState('');
  const [confirmAssign, setConfirmAssign] = useState(null); // { courierId, label }
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [syncCancel, setSyncCancel] = useState(true);
  const [stagePick, setStagePick] = useState('');
  const [stageConfirm, setStageConfirm] = useState(null); // { stage, expected } for a step that emails the customer
  const [formError, setFormError] = useState('');

  const refresh = () => {
    detail.reload({ silent: true });
    events.reload({ silent: true });
  };

  const [assign, assigning] = useAction(async (target) => {
    try {
      await api.patch(`/admin/orders/${id}/assignment`, { courierId: target });
      toast.success(target ? 'تم تعيين المندوب' : 'تم إلغاء التعيين');
      setConfirmAssign(null);
      setCourierId('');
      refresh();
    } catch (err) {
      toast.error(err.message);
    }
  });

  const [changeStatus, changing] = useAction(async (body) => {
    setFormError('');
    try {
      const res = await api.patch(`/admin/orders/${id}/status`, body);
      if (body.status === 'cancelled') {
        toast.success('تم إلغاء الطلب');
        if (res.syncOperation && res.syncOperation.state !== 'succeeded') {
          toast.info('لم تكتمل مزامنة الإلغاء مع EasyOrders بعد. تابعها من صفحة المزامنة.');
        }
      } else if (res.reopen === 'failed') {
        toast.error(`تعذّر إرجاع الطلب إلى «تم التأكيد» في EasyOrders، فبقي الطلب ملغيًا.${res.syncOperation?.lastError ? ` (${res.syncOperation.lastError})` : ''}`);
      } else if (res.reopen === 'pending') {
        toast.info('أُرسل «تم التأكيد» إلى EasyOrders ولم يرد بعد. سيُعاد فتح الطلب تلقائيًا فور موافقته.');
      } else {
        toast.success('تمت إعادة فتح الطلب');
        if (res.syncOperation && res.syncOperation.state !== 'succeeded') {
          toast.info('لم تكتمل مزامنة EasyOrders بعد. تابعها من صفحة المزامنة.');
        }
      }
      setCancelOpen(false);
      setReopenOpen(false);
      setReason('');
      refresh();
    } catch (err) {
      setFormError(err.details?.[0]?.message || err.message);
    }
  });

  const [changeStage, changingStage] = useAction(async ({ stage, expected }) => {
    try {
      const res = await api.patch(`/admin/orders/${id}/stage`, { stage, expected });
      if (res.syncOperation?.state === 'succeeded') toast.success(`أصبحت مرحلة الطلب «${label(SOURCE_STATUS_LABELS, stage)}»`);
      else if (res.syncOperation?.state === 'failed') toast.error(`تعذّر تغيير المرحلة في EasyOrders، فبقيت كما هي.${res.syncOperation.lastError ? ` (${res.syncOperation.lastError})` : ''}`);
      else toast.info('أُرسل التغيير إلى EasyOrders ولم يرد بعد. ستتغير المرحلة فور موافقته.');
      setStagePick('');
      setStageConfirm(null);
      refresh();
    } catch (err) {
      toast.error(err.details?.[0]?.message || err.message);
    }
  });

  const [retry, retrying] = useAction(async (opId) => {
    try {
      const res = await api.post(`/admin/sync/${opId}/retry`);
      if (res.operation?.state === 'succeeded') toast.success('تمت المزامنة مع EasyOrders');
      else toast.info('تمت إعادة المحاولة ولم تنجح بعد');
      refresh();
    } catch (err) {
      toast.error(err.message);
    }
  });

  const [copyTracking] = useAction(async () => {
    const ok = await copyText(trackingUrl(detail.data.order));
    if (ok) toast.success('تم نسخ لينك صفحة التتبع');
    else toast.error('تعذر النسخ، انسخ اللينك يدويًا');
  });

  const [toggleTest, togglingTest] = useAction(async (isTest) => {
    try {
      await api.post(`/admin/orders/${id}/test`, { isTest });
      toast.success(isTest ? 'تم تحديد الطلب كتجريبي، لن يدخل في أي أرقام' : 'تم إلغاء علامة التجريبي');
      refresh();
    } catch (err) {
      toast.error(err.message);
    }
  });

  const [dismissRequest, dismissing] = useAction(async () => {
    try {
      await api.post(`/admin/orders/${id}/cancel-request/dismiss`);
      toast.success('تم إغلاق طلب الإلغاء، والطلب مستمر');
      refresh();
    } catch (err) {
      toast.error(err.message);
    }
  });

  // Feature 2: «تم الرد» on money owed back to a customer who paid online.
  const [refundDone, refunding] = useAction(async () => {
    try {
      await api.post(`/admin/orders/${id}/refund-done`, {});
      toast.success('اتسجل إن المبلغ رجع للعميل');
      refresh();
    } catch (err) {
      toast.error(err.message);
    }
  });

  const [ackConflict] = useAction(async () => {
    try {
      await api.post(`/admin/orders/${id}/conflict/acknowledge`);
      refresh();
    } catch (err) {
      toast.error(err.message);
    }
  });

  if (detail.loading && !detail.data) return <LoadingState />;
  if (detail.error) return <ErrorState error={detail.error} onRetry={detail.reload} />;
  const { order, reviews, syncOperations, customerEmails = [], blacklist, edits } = detail.data;
  const c = order.customer || {};
  const stages = perms.danger('changeOrderStatus') ? stageOptions(order) : [];
  const mismatch = order.deliveryStatus === 'new' && order.sourceStatus === 'canceled';
  const reopenThroughEo =
    ['cancelled', 'returned'].includes(order.deliveryStatus) && (!REOPEN_KEEPS_SOURCE.includes(order.sourceStatus) || order.sync?.state === 'pending');

  return (
    <>
      <PageHeader
        back="/admin/orders"
        title={
          <>
            طلب <span className="mono">{orderNumber(order)}</span> <DemoBadge show={order.isDemo} />
          </>
        }
        subtitle={
          <>
            تاريخ الطلب: {formatDateTime(order.sourceCreatedAt || order.createdAt)}
            {order.replaces && <> · بدل طلب <Link className="link mono" to={`/admin/orders/${order.replaces._id}`}>{orderNumber(order.replaces)}</Link> (اتلغى واتعمل من جديد)</>}
          </>
        }
        actions={
          <>
            {canEdit && canEditOrder(order) && <Button onClick={() => setEditTab('customer')}>تعديل الطلب</Button>}
            <OpenTicketLink type="order" refId={order._id} label={`طلب ${orderNumber(order)}`} />
            <Button variant="secondary" onClick={copyTracking}>
              نسخ لينك صفحة التتبع
            </Button>
          </>
        }
      />

      {order.isTest && (
        <div className="alert alert--warning row-between" role="status">
          <span>
            <strong>طلب تجريبي:</strong> السيستم يتجاهله في كل الأرقام والقوائم ولا يظهر في صفحة الطلبات إلا بفلتر «التجريبية».
          </span>
          {perms.danger('markTest') && (
            <Button size="sm" variant="secondary" loading={togglingTest} onClick={() => toggleTest(false)}>
              إلغاء علامة التجريبي
            </Button>
          )}
        </div>
      )}

      <div className="badge-row" aria-label="حالات الطلب">
        <SourceStatusBadge status={order.sourceStatus} />
        <DeliveryStatusBadge status={order.deliveryStatus} />
        <OrderSyncBadge state={order.sync?.state} />
        <ChannelBadge channel={order.channel} />
      </div>

      <OrderEditAlerts order={order} canEdit={canEdit} onReview={setEditTab} onChanged={refresh} />
      {editTab && (
        <EditOrderModal
          order={order}
          startTab={editTab}
          onClose={() => setEditTab(null)}
          onSaved={(res) => {
            setEditTab(null);
            if (res.state === 'running') toast.info('ايزي اوردرز لسه ما ردش. التعديل بيكمل لوحده خلال دقايق.');
            else toast.success(res.oldNumber ? `اتعمل الطلب ${res.number} بدل ${res.oldNumber}` : 'اتحفظ التعديل');
            if (res.orderId && res.orderId !== order._id) navigate(`/admin/orders/${res.orderId}`);
            else refresh();
          }}
        />
      )}

      {blacklist && (
        <div className="alert alert--danger" role="alert">
          <strong>رقم العميل ده في القائمة السودا:</strong> {blacklist.reason}
          {blacklist.order ? ` (طلب ${blacklist.order}، ${formatDateTime(blacklist.addedAt)})` : ''}. كلّمه قبل الشحن، ولو اتحلت المشكلة شيله من صفحة القائمة السودا.
        </div>
      )}
      {order.refundDue?.at && !order.refundDue.resolvedAt && (
        <div className="alert alert--danger row-between" role="alert">
          <span>
            <strong>لازم يرجع للعميل {formatMoney(order.refundDue.amount)}</strong>
            {order.refundDue.reason === 'edited_paid' ? ' (الطلب اتعدّل بعد الدفع والإجمالي قل)' : order.refundDue.reason === 'partial_return' ? ' (رجّع جزء من طلب مدفوع أونلاين)' : ' (طلب مدفوع أونلاين واتلغى)'}. بعد ما ترجّع الفلوس اضغط «تم الرد».
          </span>
          {perms.can('cash', 'edit') && (
            <Button size="sm" loading={refunding} onClick={refundDone}>
              تم الرد
            </Button>
          )}
        </div>
      )}
      {order.refundDue?.resolvedAt && (
        <div className="alert alert--info" role="status">اترد للعميل {formatMoney(order.refundDue.amount)} في {formatDateTime(order.refundDue.resolvedAt)}.</div>
      )}
      {order.partialDelivery?.parcels?.length > 0 && (
        <div className="alert alert--warning" role="status">
          <strong>تسليم جزء:</strong> رجع {order.partialDelivery.parcels.length} طرد (
          <span className="mono" dir="ltr">{order.partialDelivery.parcels.map((n) => `${n}/${order.parcels?.length || '?'}`).join('، ')}</span>
          ) · {PARTIAL_REASONS[order.partialDelivery.reason] || order.partialDelivery.reason}
          {order.partialDelivery.note ? ` (${order.partialDelivery.note})` : ''} · اتشال {formatMoney(order.partialDelivery.value)}.{' '}
          {(() => {
            const back = (order.parcels || []).filter((p) => p.returnedAt);
            const inStore = back.filter((p) => p.warehouseAt).length;
            return inStore === back.length ? 'الطرود اللي رجعت وصلت المخزن.' : `لسه ${back.length - inStore} طرد مع المندوب.`;
          })()}
          {order.partialDelivery.photo && (
            <>
              {' '}
              <a href={`/api/admin/order-photos/${order.partialDelivery.photo}`} target="_blank" rel="noopener noreferrer">الصورة</a>
            </>
          )}
          {order.partialDelivery.shippingFeeByHand && (
            <div>
              <strong>على العميل رسوم شحن {formatMoney(order.partialDelivery.shippingFeeAdded)}، تتحصّل يدويًا</strong> (مش مع المندوب).
            </div>
          )}
        </div>
      )}
      {order.amountAdjustments?.length > 0 && (
        <div className="alert alert--info" role="status">
          <strong>تعديلات على المبلغ المطلوب:</strong>
          <ul className="simple-list small">
            {order.amountAdjustments.map((a) => (
              <li key={a.key}>{a.amount > 0 ? '+' : ''}{formatMoney(a.amount)} · {a.reason} · {formatDateTime(a.at)}</li>
            ))}
          </ul>
        </div>
      )}
      {order.cancelRequest?.at && !order.cancelRequest.resolvedAt && order.deliveryStatus !== 'cancelled' && (
        <div className="alert alert--warning row-between" role="alert">
          <span>
            <strong>العميل طلب إلغاء الطلب</strong> من صفحة التتبع ({formatDateTime(order.cancelRequest.at)}
            {order.cancelRequest.sourceStatus === 'paid' ? '، مدفوع إلكترونيًا: يحتاج استردادًا' : ''}). إن وافقت فألغِه من «إجراءات الطلب»، وإلا فأغلق طلب الإلغاء.
          </span>
          {perms.danger('changeOrderStatus') && (
            <Button size="sm" variant="secondary" loading={dismissing} onClick={dismissRequest}>
              إغلاق طلب الإلغاء
            </Button>
          )}
        </div>
      )}

      {mismatch && (
        <div className="alert alert--warning row-between" role="alert">
          <span>
            <strong>الطلب مفتوح هنا لكنه «ملغي» في EasyOrders.</strong> أرجعه إلى «تم التأكيد» في EasyOrders (يصل العميل بريد إعادة تفعيل الطلب)، أو ألغِه هنا من «إجراءات الطلب».
          </span>
          {perms.danger('changeOrderStatus') && (
            <Button size="sm" variant="secondary" loading={changingStage} onClick={() => changeStage({ stage: 'confirmed', expected: 'canceled' })}>
              إرجاعه إلى «تم التأكيد»
            </Button>
          )}
        </div>
      )}
      {order.reopenPending?.at && (
        <div className="alert alert--info" role="status">
          إعادة فتح الطلب بانتظار موافقة EasyOrders على «تم التأكيد» (منذ {formatDateTime(order.reopenPending.at)}). يُعاد فتحه تلقائيًا فور الموافقة.
        </div>
      )}

      {order.sourceConflict?.active && (
        <div className="alert alert--warning" role="alert">
          <div>
            <strong>تعارض مع EasyOrders:</strong> {order.sourceConflict.message}
          </div>
          {canEdit && (
            <Button size="sm" variant="secondary" onClick={ackConflict}>
              تم الاطلاع
            </Button>
          )}
        </div>
      )}
      {order.sourceStatusNeedsVerification && (
        <div className="alert alert--info">وصلت حالة EasyOrders بترتيب غير متوقع ولم يتم التحقق منها بعد عبر API.</div>
      )}
      {customerEmails.length > 0 && (
        <div className="alert alert--info" role="status">
          <strong>رسائل العميل بالبريد:</strong>{' '}
          {customerEmails
            .map((e) => `${label(EMAIL_STATUS_LABELS, e.status)}: ${CUSTOMER_EMAIL_STATE[e.state] || e.state}${e.mode === 'test' ? ' (تجربة)' : ''}${e.reason && e.state !== 'sent' ? ` (${CUSTOMER_EMAIL_REASON[e.reason] || e.reason})` : ''}`)
            .join(' · ')}
        </div>
      )}
      {order.sync?.state === 'failed' && order.sync.lastError && (
        <div className="alert alert--danger">آخر خطأ مزامنة: {order.sync.lastError}</div>
      )}

      <FollowUpCard order={order} canEdit={canEdit} onChanged={refresh} />

      <div className="grid-2">
        <Card title="المندوب والتعيين">
          <DefinitionList
            items={[
              ['المندوب الحالي', order.assignedTo ? `${order.assignedTo.name}${order.assignedTo.phone ? ` (${order.assignedTo.phone})` : ''}` : 'غير معيّن'],
              ['عيّنه', order.assignedBy?.name],
              ['وقت التعيين', formatDateTime(order.assignedAt)],
            ]}
          />
          {!canEdit ? null : ASSIGNABLE.includes(order.deliveryStatus) ? (
            <div className="inline-form">
              <select className="input" aria-label="اختر مندوب" value={courierId} onChange={(e) => setCourierId(e.target.value)}>
                <option value="">اختر مندوب...</option>
                {couriers.data?.items
                  .filter((x) => x.isActive && x.id !== order.assignedTo?._id)
                  .map((x) => (
                    <option key={x.id} value={x.id}>{x.name}</option>
                  ))}
              </select>
              <Button
                disabled={!courierId}
                onClick={() =>
                  setConfirmAssign({ courierId, label: couriers.data.items.find((x) => x.id === courierId)?.name })
                }
              >
                {order.assignedTo ? 'إعادة التعيين' : 'تعيين'}
              </Button>
              {order.assignedTo && (
                <Button variant="secondary" onClick={() => setConfirmAssign({ courierId: null, label: null })}>
                  إلغاء التعيين
                </Button>
              )}
            </div>
          ) : (
            <p className="muted">لا يمكن تغيير المندوب في حالة الطلب الحالية.</p>
          )}
          {canEdit && <p className="muted small">التعيين لا يغيّر حالة الطلب في EasyOrders.</p>}
        </Card>

        <Card title="إجراءات الطلب">
          {stages.length > 0 && !mismatch && (
            <div className="inline-form" style={{ marginBottom: 12 }}>
              <select className="input" aria-label="مرحلة الطلب" value={stagePick} onChange={(e) => setStagePick(e.target.value)} disabled={order.sync?.state === 'pending'}>
                <option value="">تغيير المرحلة ({label(SOURCE_STATUS_LABELS, order.sourceStatus)})...</option>
                {stages.map((st) => (
                  <option key={st} value={st}>{label(SOURCE_STATUS_LABELS, st)}</option>
                ))}
              </select>
              <Button
                disabled={!stagePick}
                loading={changingStage}
                onClick={() => {
                  const body = { stage: stagePick, expected: order.sourceStatus };
                  // A step forward emails the customer: confirm first. A step back sends nothing.
                  const back = PREP_STAGES.includes(order.sourceStatus) && PREP_STAGES.indexOf(stagePick) < PREP_STAGES.indexOf(order.sourceStatus);
                  if (back) changeStage(body);
                  else setStageConfirm(body);
                }}
              >
                تطبيق
              </Button>
            </div>
          )}
          {stages.length > 0 && !mismatch && (
            <p className="muted small">
              {order.sync?.state === 'pending'
                ? 'يوجد تحديث قيد الإرسال إلى EasyOrders، انتظر حتى يكتمل.'
                : 'يُرسل التغيير إلى EasyOrders. الانتقال لمرحلة تالية يرسل بريدًا للعميل، والرجوع لمرحلة سابقة بدون بريد.'}
            </p>
          )}
          <div className="action-list">
            {perms.danger('changeOrderStatus') && CANCELLABLE.includes(order.deliveryStatus) && (
              <Button variant="danger" onClick={() => { setFormError(''); setSyncCancel(order.sourceStatus !== 'canceled'); setCancelOpen(true); }}>
                إلغاء الطلب
              </Button>
            )}
            {perms.can('warehouse', 'edit') && order.deliveryStatus === 'failed' && (
              <Button variant="danger" onClick={() => setReturnOpen(true)}>
                تأكيد المرتجع (وتحديث EasyOrders)
              </Button>
            )}
            {perms.danger('changeOrderStatus') && ['failed', 'cancelled', 'returned'].includes(order.deliveryStatus) && !order.reopenPending?.at && (
              <Button variant="secondary" onClick={() => { setFormError(''); setReopenOpen(true); }}>
                إعادة فتح الطلب
              </Button>
            )}
            {perms.danger('markTest') && !order.isTest && (
              <Button variant="secondary" loading={togglingTest} onClick={() => toggleTest(true)}>
                تحديد كطلب تجريبي
              </Button>
            )}
            {order.deliveryStatus === 'pending_delivery_review' && order.currentReview && (
              <Link className="btn btn--primary" to={`/admin/reviews/${order.currentReview}`}>
                مراجعة تأكيد التسليم
              </Link>
            )}
          </div>
          {order.deliveryStatus === 'returned' && order.returnInfo?.at && (
            <p className="muted">
              مرتجع معتمد في {formatDateTime(order.returnInfo.at)}
              {order.returnInfo.reason ? ` — ${order.returnInfo.reason}` : ''}
              {order.returnInfo.easyOrdersStatus ? ` (EasyOrders: ${order.returnInfo.easyOrdersStatus})` : ''}
            </p>
          )}
          {order.cancellation?.reason && order.deliveryStatus === 'cancelled' && (
            <p className="muted">
              سبب الإلغاء: {order.cancellation.reason} ({order.cancellation.source === 'easyorders' ? 'من EasyOrders' : order.cancellation.source === 'customer' ? 'العميل من صفحة التتبع' : order.cancellation.by?.name || 'مشرف'})
            </p>
          )}
        </Card>
      </div>

      {order.deliveryStatus === 'delivered' && <OrderExchangesCard order={order} canEdit={canEdit} />}
      <ComplaintsCard filter={{ order: order._id }} from={{ orderId: order._id }} />
      <OrderRatingsCard order={order} template={waTemplates?.rating} canEdit={canEdit} onChanged={refresh} />
      {perms.isAdmin && <OrderActivityCard order={order} />}

      <PageTabs
        label="تفاصيل الطلب"
        tabs={[
          { key: 'customer', label: 'العميل والدفع', content: <>
      <div className="grid-2">
        <Card title="بيانات العميل">
          <DefinitionList
            items={[
              ['الاسم', c.name],
              ['الهاتف', c.phone ? <a className="link mono" dir="ltr" href={`tel:${c.phone}`}>{c.phone}</a> : null],
              c.alternativePhone && ['هاتف بديل', <span className="mono" dir="ltr">{c.alternativePhone}</span>],
              ['المحافظة', c.government],
              c.area && ['المنطقة', c.area],
              ['العنوان', c.address],
              c.email && ['البريد', c.email],
              c.notes && ['ملاحظات', c.notes],
            ]}
          />
          <div className="order-whatsapp">
            <OrderWhatsAppButtons order={order} templates={waTemplates} onChanged={() => detail.reload({ silent: true })} />
          </div>
        </Card>

        <Card title="الدفع">
          <DefinitionList
            items={[
              ['طريقة الدفع', order.paymentMethod],
              ['حالة الدفع', label(PAYMENT_STATUS_LABELS, order.paymentStatus)],
              ['المنتجات', formatMoney(order.subtotal)],
              ['الشحن', formatMoney(order.shippingFee)],
              ['الخصم', formatMoney(order.discount)],
              ['الإجمالي', <strong>{formatMoney(order.totalAmount)}</strong>],
              (order.cod?.isCod || order.cod?.expectedAmount > 0) && ['النقدية المتوقعة', formatMoney(order.cod.expectedAmount)],
              order.cod?.declaredAmount !== null && order.cod?.declaredAmount !== undefined && ['المبلغ المعلن من المندوب', formatMoney(order.cod.declaredAmount)],
              (order.cod?.isCod || order.cod?.expectedAmount > 0) && ['التسوية النقدية', order.cod.remittance ? 'مضاف لتسوية' : 'لم تتم التسوية'],
            ]}
          />
        </Card>
      </div>

      <div className="grid-2">
        <SessionCard order={order} onChanged={refresh} />
        <CustomerRecordCard history={order.customerHistory} />
      </div>
      <NotesCard order={order} onChanged={refresh} />

</> },
          { key: 'products', label: 'المنتجات والطرود', content: <>
      <Card title="المنتجات">
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>المنتج</th>
                <th>الخيارات</th>
                <th>SKU</th>
                <th>الكمية</th>
                <th>سعر الوحدة</th>
                <th>الإجمالي</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((item, i) => (
                <tr key={item.externalId || i}>
                  <td>{item.name}</td>
                  <td>{item.options?.map((o) => `${o.name}: ${o.value}`).join('، ') || '—'}</td>
                  <td className="mono">{item.sku || '—'}</td>
                  <td>{item.quantity}</td>
                  <td className="nowrap">{formatMoney(item.price)}</td>
                  <td className="nowrap">{formatMoney(item.price * item.quantity)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <ParcelsCard order={order} onPrinted={refresh} />

</> },
          { key: 'delivery', label: 'محاولات ومراجعات', content: <>
      <Card title="محاولات التوصيل الفاشلة">
        {!order.deliveryAttempts?.length ? (
          <EmptyState title="لا توجد محاولات فاشلة" />
        ) : (
          <ul className="simple-list">
            {order.deliveryAttempts.map((a) => (
              <li key={a._id}>
                <strong>{label(FAILURE_REASON_LABELS, a.reason)}</strong>
                {a.note && <span> — {a.note}</span>}
                <div className="muted small">{a.courier?.name} · {formatDateTime(a.at)}</div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="سجل مراجعات التسليم">
        {!reviews.length ? (
          <EmptyState title="لم يرسل المندوب تأكيد تسليم بعد" />
        ) : (
          <ul className="simple-list">
            {reviews.map((r) => (
              <li key={r._id}>
                <div className="badge-row">
                  <ReviewStatusBadge status={r.status} />
                  {r.status === 'approved' && <ReviewSyncBadge status={r.syncStatus} />}
                  <Link className="link" to={`/admin/reviews/${r._id}`}>عرض التفاصيل</Link>
                </div>
                <div className="muted small">
                  محاولة #{r.submissionNumber} · {r.courier?.name} · أُرسل {formatDateTime(r.submittedAt)}
                  {r.reviewer && ` · راجعه ${r.reviewer.name} ${formatDateTime(r.reviewedAt)}`}
                </div>
                {r.rejectionReason && <p>سبب الرفض: {r.rejectionReason}</p>}
              </li>
            ))}
          </ul>
        )}
      </Card>

</> },
          { key: 'log', label: 'السجل', content: (
          <PageTabs
            label="السجل"
            param="log"
            level={2}
            tabs={[
              { key: 'events', label: 'الأحداث', content: <>
      <Card title="سجل الأحداث">
        {events.loading && !events.data ? <LoadingState /> : events.error ? <ErrorState error={events.error} onRetry={events.reload} /> : <Timeline events={events.data.items} />}
      </Card>

</> },
              { key: 'edits', label: 'التعديلات', content: <OrderEditsCard edits={edits} /> },
              { key: 'sync', label: 'المزامنة', content: <>
      <Card title="المزامنة مع EasyOrders">
        {!syncOperations.length ? (
          <EmptyState title="لا توجد عمليات مزامنة لهذا الطلب" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>الحالة المطلوبة</th>
                  <th>النتيجة</th>
                  <th>المحاولات</th>
                  <th>آخر خطأ</th>
                  <th>آخر تحديث</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {syncOperations.map((op) => (
                  <tr key={op._id}>
                    <td>{label(SOURCE_STATUS_LABELS, op.targetStatus)}</td>
                    <td><SyncOperationBadge state={op.state} /></td>
                    <td>{op.attempts}</td>
                    <td className="small">{op.lastError || '—'}</td>
                    <td className="nowrap muted">{formatDateTime(op.updatedAt)}</td>
                    <td>
                      {perms.can('sync', 'edit') && op.state !== 'succeeded' && op.state !== 'in_progress' && (
                        <Button size="sm" variant="secondary" loading={retrying} onClick={() => retry(op._id)}>
                          إعادة المحاولة
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

</> },
            ]}
          />
        ) },
        ]}
      />

      <ConfirmDialog
        open={Boolean(confirmAssign)}
        title={confirmAssign?.courierId ? 'تأكيد تعيين المندوب' : 'تأكيد إلغاء التعيين'}
        message={
          confirmAssign?.courierId
            ? `سيتم تعيين الطلب للمندوب "${confirmAssign?.label}".`
            : 'سيتم سحب الطلب من المندوب الحالي وإرجاعه لقائمة الطلبات الجديدة.'
        }
        loading={assigning}
        onClose={() => setConfirmAssign(null)}
        onConfirm={() => assign(confirmAssign.courierId)}
      />

      <ConfirmDialog
        open={Boolean(stageConfirm)}
        title="تأكيد تغيير المرحلة"
        message={stageConfirm ? `ستصبح مرحلة الطلب «${label(SOURCE_STATUS_LABELS, stageConfirm.stage)}» في EasyOrders، ويصل العميل بريد بذلك (إن كان له بريد).` : ''}
        loading={changingStage}
        onClose={() => setStageConfirm(null)}
        onConfirm={() => changeStage(stageConfirm)}
      />

      <Modal
        open={cancelOpen}
        title="إلغاء الطلب"
        onClose={() => setCancelOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCancelOpen(false)} disabled={changing}>تراجع</Button>
            <Button variant="danger" loading={changing} onClick={() => changeStatus({ status: 'cancelled', reason, syncToEasyOrders: syncCancel })}>
              تأكيد الإلغاء
            </Button>
          </>
        }
      >
        <Field label="سبب الإلغاء" required error={formError}>
          {(fid) => <textarea id={fid} className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
        <label className="checkbox">
          <input type="checkbox" checked={syncCancel} onChange={(e) => setSyncCancel(e.target.checked)} />
          <span>تحديث حالة الطلب في EasyOrders إلى "ملغي" أيضاً</span>
        </label>
      </Modal>

      {returnOpen && (
        <ConfirmReturnModal
          order={order}
          lastAttempt={order.deliveryAttempts?.at(-1)}
          onClose={() => setReturnOpen(false)}
          onDone={() => {
            setReturnOpen(false);
            refresh();
          }}
        />
      )}

      <Modal
        open={reopenOpen}
        title="إعادة فتح الطلب"
        onClose={() => setReopenOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setReopenOpen(false)} disabled={changing}>تراجع</Button>
            <Button loading={changing} onClick={() => changeStatus({ status: 'new', reason })}>إعادة الفتح</Button>
          </>
        }
      >
        <p>
          {order.deliveryStatus === 'failed'
            ? 'سيعود الطلب «جديد» بدون مندوب، وتصبح مرحلته في EasyOrders «جاهز للشحن» (بدون بريد للعميل).'
            : reopenThroughEo
              ? 'سيُرسل «تم التأكيد» إلى EasyOrders أولاً. بعد موافقة EasyOrders يعود الطلب «جديد» بدون مندوب، ويصل العميل بريد «تمت إعادة تفعيل طلبكم». إن رفض EasyOrders يبقى الطلب ملغيًا.'
              : 'سيعود الطلب «جديد» بدون مندوب. حالته في EasyOrders مفتوحة بالفعل، فلن يُرسل شيء.'}
        </p>
        <Field label="السبب" required error={formError}>
          {(fid) => <textarea id={fid} className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </Modal>
    </>
  );
}
