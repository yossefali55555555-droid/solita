import { useState } from 'react';
import { Link, useOutletContext, useParams } from 'react-router-dom';
import { Button, ConfirmDialog, Field, Modal } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { DeliveryStatusBadge, DemoBadge, ReviewStatusBadge, SourceStatusBadge } from '../../components/StatusBadges.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { FAILURE_REASON_LABELS, PAYMENT_STATUS_LABELS, label } from '../../utils/labels.js';
import { PartialDeliveryFields } from './PartialDeliveryFields.jsx';
import { AMOUNT_PENDING, emptyPartial, partialPayload } from './partialDelivery.js';
import { formatDateTime, formatMoney, isValidMoneyInput, minorToInput, toAsciiDigits, orderNumber } from '../../utils/format.js';
import { CourierEditCard, editUnseen } from '../../features/orders/CourierEditCard.jsx';
import { QrScanner } from '../../features/labels/QrScanner.jsx';
import { orderStatusMessage, whatsappLink } from '../../features/whatsapp/whatsapp.js';
import { useAuth } from '../../features/auth/AuthContext.jsx';

/** QR text prefix of this order's parcels, e.g. "SOL:24-". */
function codePrefix(order) {
  return `SOL:${order.easyOrdersShortId || order.easyOrdersId}-`;
}

function ParcelScanField({ order, value, onChange }) {
  const [error, setError] = useState('');
  if (value) {
    return (
      <div className="alert alert--success parcel-scan-ok">
        تم مسح الطرد <span className="mono" dir="ltr">{value}</span>{' '}
        <button type="button" className="link" onClick={() => onChange('')}>مسح طرد آخر</button>
      </div>
    );
  }
  return (
    <div className="parcel-scan">
      <p><strong>امسح QR أي طرد من هذا الطلب أولاً</strong></p>
      <QrScanner
        compact
        onCode={(code) => {
          if (!code.toUpperCase().startsWith(codePrefix(order).toUpperCase())) {
            setError('هذا الطرد ليس من هذا الطلب');
            return;
          }
          setError('');
          onChange(code);
        }}
      />
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}

/** The formal no-show sentence (from the old courier app). */
const noShowSentence = (minor) =>
  `نعتذر إليكم، فقد أكّدتم موعد التسليم اليوم ولم نتمكّن من تسليم الطلب لعدم وجودكم في العنوان. ووفقًا لسياسة المتجر تُضاعَف رسوم الشحن في المحاولة القادمة، فيصبح المبلغ المطلوب عند التسليم ${Math.round(minor / 100)} جنيهًا.`;

export function CourierOrderPage() {
  const { id } = useParams();
  const toast = useToast();
  const { user } = useAuth();
  const { askRating, refreshNotices } = useOutletContext() || {};
  const { data, error, loading, reload } = useAsync(() => api.get(`/courier/orders/${id}`), [id]);
  const [startOpen, setStartOpen] = useState(false);
  const [failOpen, setFailOpen] = useState(false);
  const [deliverOpen, setDeliverOpen] = useState(false);
  const [fail, setFail] = useState({ reason: '', note: '' });
  const [parcelCode, setParcelCode] = useState('');
  const [deliver, setDeliver] = useState({ collectedAmount: '', note: '', proofReference: '' });
  const [partial, setPartial] = useState(emptyPartial);
  const [partialAmount, setPartialAmount] = useState(null); // new amount to collect (feature 2-2), or AMOUNT_PENDING
  const [formError, setFormError] = useState('');
  const [submittedMessage, setSubmittedMessage] = useState('');

  const [start, starting] = useAction(async () => {
    try {
      await api.patch(`/courier/orders/${id}/status`, { status: 'out_for_delivery' });
      toast.success('تم بدء التوصيل');
      setStartOpen(false);
      reload({ silent: true });
    } catch (err) {
      setStartOpen(false);
      toast.error(err.message);
      if (err.code === 'RATING_PENDING') askRating?.();
    }
  });

  const [reportFail, failing] = useAction(async () => {
    setFormError('');
    if (!fail.reason) return setFormError('اختر سبب فشل التسليم');
    if (fail.reason === 'other' && fail.note.trim().length < 3) return setFormError('اكتب توضيحاً للسبب');
    try {
      const res = await api.patch(`/courier/orders/${id}/status`, {
        status: 'failed',
        reason: fail.reason,
        note: fail.note.trim() || undefined,
        parcelCode: parcelCode || undefined,
      });
      toast.success(res.visitFee ? `تم تسجيل المحاولة (+${formatMoney(res.visitFee)} أجر زيارة)` : 'تم تسجيل المحاولة الفاشلة');
      setFailOpen(false);
      setFail({ reason: '', note: '' });
      reload({ silent: true });
      askRating?.();
    } catch (err) {
      setFormError(err.details?.[0]?.message || err.message);
    }
  });

  const [submitDelivery, submitting] = useAction(async (expected) => {
    setFormError('');
    const amount = deliver.collectedAmount.trim();
    const part = partialPayload(partial);
    if (part.error) return setFormError(part.error);
    if (part.partial && partialAmount === AMOUNT_PENDING) return setFormError('استنى لحد ما المبلغ الجديد يتحسب');
    const due = part.partial && partialAmount !== null ? partialAmount : expected;
    if (due > 0 && !isValidMoneyInput(amount)) return setFormError('أدخل المبلغ الذي حصّلته من العميل');
    try {
      const res = await api.post(`/courier/orders/${id}/delivery-report`, {
        collectedAmount: due > 0 ? amount : amount || undefined,
        note: deliver.note.trim() || undefined,
        proofReference: deliver.proofReference.trim() || undefined,
        parcelCode: parcelCode || undefined,
        partial: part.partial,
      });
      setDeliverOpen(false);
      setSubmittedMessage(res.message);
      reload({ silent: true });
      askRating?.();
    } catch (err) {
      setFormError(err.details?.[0]?.message || err.message);
    }
  });

  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const { order, reviews, allowedActions } = data;
  const c = order.customer || {};
  const expected = order.cod?.expectedAmount || 0; // feature 2: a prepaid order may still carry a no-show fee
  const latestReview = reviews[0];
  const parcels = order.parcels || [];
  const hasLabels = Boolean(order.labels?.printedAt && parcels.length);
  const held = parcels.filter((p) => p.pickedUpAt && !p.warehouseAt).length;
  const needsScan = hasLabels && order.deliveryStatus === 'out_for_delivery';
  const scanMissing = needsScan && !parcelCode;
  const dueNow = partial.on && partialAmount !== null ? partialAmount : expected;
  const waUrl = whatsappLink(c.phone, orderStatusMessage(order, user?.name));
  const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${c.address || ''} ${c.government || ''}`)}`;

  return (
    <div className="courier-order">
      <Link to="/courier" className="page-header__back">→ طلباتي</Link>
      <div className="courier-order__head">
        <h1 className="mono">{orderNumber(order)}</h1>
        <DemoBadge show={order.isDemo} />
      </div>
      <CourierEditCard order={order} onSeen={() => { reload({ silent: true }); refreshNotices?.(); }} />
      <div className="badge-stack">
        <DeliveryStatusBadge status={order.deliveryStatus} />
        <SourceStatusBadge status={order.sourceStatus} />
        {latestReview && <ReviewStatusBadge status={latestReview.status} />}
      </div>

      {submittedMessage && order.deliveryStatus === 'pending_delivery_review' && (
        <div className="alert alert--success" role="status">{submittedMessage}</div>
      )}
      {order.deliveryStatus === 'pending_delivery_review' && !submittedMessage && (
        <div className="alert alert--info">تم إرسال الطلب للمراجعة. بانتظار موافقة المشرف.</div>
      )}
      {order.deliveryStatus === 'delivered' && (
        <div className="alert alert--success">
          تمت موافقة المشرف على التسليم.
          {order.partialDelivery?.parcels?.length > 0 && ` (تسليم جزء: رجع ${order.partialDelivery.parcels.length} طرد، سلّمهم للمخزن)`}
        </div>
      )}
      {order.deliveryStatus === 'returned' && (
        <div className="alert alert--warning">اعتمد المشرف هذا الطلب كمرتجع. أعد المنتج للإدارة.</div>
      )}
      {order.deliveryStatus === 'cancelled' && (
        <div className="alert alert--danger">تم إلغاء هذا الطلب. لا تقم بتسليمه.{order.cancellation?.reason ? ` (${order.cancellation.reason})` : ''}</div>
      )}
      {latestReview?.status === 'rejected' && order.deliveryStatus === 'out_for_delivery' && (
        <div className="alert alert--warning">
          <strong>رفض المشرف تأكيد التسليم:</strong> {latestReview.rejectionReason}
          <div className="small">يمكنك إعادة إرسال تأكيد التسليم بعد التأكد، أو تسجيل محاولة فاشلة.</div>
        </div>
      )}

      {data.tip && <div className="alert alert--info"><strong>نصيحة لهذه الزيارة:</strong> {data.tip}</div>}

      <section className="panel">
        <h2 className="panel__title">العميل</h2>
        <p className="panel__big">{c.name}</p>
        <div className="panel__actions">
          {c.phone && <a className="btn btn--primary btn--lg" href={`tel:${c.phone}`}>اتصال <span className="mono" dir="ltr">{c.phone}</span></a>}
          {waUrl && (
            <a className="btn btn--whatsapp btn--lg" href={waUrl} target="_blank" rel="noopener noreferrer">
              واتساب برسالة جاهزة
            </a>
          )}
          {c.alternativePhone && <a className="btn btn--secondary" href={`tel:${c.alternativePhone}`}>رقم بديل</a>}
        </div>
      </section>

      <section className="panel">
        <h2 className="panel__title">العنوان</h2>
        <p>{c.government}{c.area ? ` — ${c.area}` : ''}</p>
        <p className="panel__big">{c.address}</p>
        {c.notes && <p className="muted">ملاحظات: {c.notes}</p>}
        <a className="btn btn--secondary" href={mapsUrl} target="_blank" rel="noopener noreferrer">فتح في الخريطة</a>
      </section>

      <section className="panel">
        <h2 className="panel__title">المبلغ</h2>
        <p className="panel__amount">{formatMoney(order.totalAmount)}</p>
        <p className="muted">
          طريقة الدفع: {order.paymentMethod || '—'} · {label(PAYMENT_STATUS_LABELS, order.paymentStatus)}
        </p>
        {expected > 0 ? <p><strong>المطلوب تحصيله: {formatMoney(expected)}</strong></p> : <p>لا يوجد تحصيل نقدي.</p>}
      </section>

      <section className="panel">
        <h2 className="panel__title">الطرود</h2>
        {!hasLabels ? (
          <p className="muted">لم تُطبع بوليصة هذا الطلب بعد. اطلب من المشرف طباعتها قبل الاستلام.</p>
        ) : (
          <>
            {order.labels.needsReprint && (
              <div className="alert alert--warning">تغيّر هذا الطلب ويحتاج بوليصة جديدة من المشرف.</div>
            )}
            <p>
              معك <strong>{held}</strong> من <strong>{parcels.length}</strong> طرود
            </p>
            <ul className="simple-list">
              {parcels.map((p) => (
                <li key={p.n}>
                  <span className="mono" dir="ltr">{p.n}/{parcels.length}</span> — {p.content}{' '}
                  <span className={`small ${p.pickedUpAt && !p.warehouseAt ? 'text-success' : 'muted'}`}>
                    {p.warehouseAt ? '(في المخزن)' : p.returnedAt ? '(رجع من العميل، معك)' : p.pickedUpAt ? '(معك)' : '(لم يُمسح بعد)'}
                  </span>
                </li>
              ))}
            </ul>
            {held < parcels.length && ['assigned', 'failed'].includes(order.deliveryStatus) && (
              <Link className="btn btn--primary" to="/courier/scan">مسح الطرود للاستلام</Link>
            )}
          </>
        )}
      </section>

      <section className="panel">
        <h2 className="panel__title">المنتجات</h2>
        <ul className="simple-list">
          {order.items.map((item, i) => (
            <li key={item.externalId || i}>
              {item.quantity} × {item.name}
              {item.options?.length ? <span className="muted"> ({item.options.map((o) => o.value).join('، ')})</span> : null}
            </li>
          ))}
        </ul>
      </section>

      {order.deliveryAttempts?.length > 0 && (
        <section className="panel">
          <h2 className="panel__title">محاولات سابقة</h2>
          <ul className="simple-list">
            {order.deliveryAttempts.map((a) => (
              <li key={a._id}>{label(FAILURE_REASON_LABELS, a.reason)}{a.note ? ` — ${a.note}` : ''} <span className="muted small">{formatDateTime(a.at)}</span></li>
            ))}
          </ul>
        </section>
      )}

      {allowedActions.length > 0 && !editUnseen(order) && (
        <div className="sticky-actions">
          {allowedActions.includes('start_delivery') && (
            <Button size="lg" className="btn--block" onClick={() => setStartOpen(true)}>بدء التوصيل</Button>
          )}
          {allowedActions.includes('submit_delivery') && (
            <Button
              size="lg"
              variant="success"
              className="btn--block"
              onClick={() => {
                setFormError('');
                setDeliver({ collectedAmount: expected ? minorToInput(expected) : '', note: '', proofReference: '' });
                setParcelCode('');
                setPartial(emptyPartial());
                setPartialAmount(null);
                setDeliverOpen(true);
              }}
            >
              تم التسليم
            </Button>
          )}
          {allowedActions.includes('report_failed') && (
            <Button size="lg" variant="secondary" className="btn--block" onClick={() => { setFormError(''); setParcelCode(''); setFailOpen(true); }}>
              تعذر التسليم
            </Button>
          )}
        </div>
      )}

      <ConfirmDialog
        open={startOpen}
        title="بدء التوصيل"
        message="هل أنت في طريقك لتوصيل هذا الطلب الآن؟"
        confirmLabel="نعم، بدء التوصيل"
        loading={starting}
        onClose={() => setStartOpen(false)}
        onConfirm={start}
      />

      <Modal
        open={failOpen}
        title="تعذر التسليم"
        onClose={() => setFailOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setFailOpen(false)} disabled={failing}>إلغاء</Button>
            <Button variant="danger" loading={failing} disabled={scanMissing} onClick={reportFail}>تسجيل المحاولة</Button>
          </>
        }
      >
        {needsScan && <ParcelScanField order={order} value={parcelCode} onChange={setParcelCode} />}
        <fieldset className="radio-list">
          <legend>سبب عدم التسليم</legend>
          {Object.entries(FAILURE_REASON_LABELS).map(([value, text]) => (
            <label key={value} className="radio">
              <input type="radio" name="reason" value={value} checked={fail.reason === value} onChange={() => setFail({ ...fail, reason: value })} />
              <span>{text}</span>
            </label>
          ))}
        </fieldset>
        {fail.reason === 'no_show_after_confirmation' && (
          <div className="alert alert--warning">
            <p className="small">قول للعميل (أو ابعتها له):</p>
            <p>{noShowSentence((order.cod?.expectedAmount || 0) + (data.noShowFee || 0))}</p>
            <p className="muted small">الإدارة هي اللي بتوافق على الرسوم الإضافية وتطبع بوليصة جديدة.</p>
          </div>
        )}
        {fail.reason === 'refused_no_reason' && <p className="muted small">رقم العميل هيتحط في القائمة السودا (الإدارة تقدر تشيله).</p>}
        <Field label={fail.reason === 'other' ? 'التوضيح (مطلوب)' : 'ملاحظة (اختياري)'}>
          {(fid) => <textarea id={fid} className="input" rows={2} value={fail.note} onChange={(e) => setFail({ ...fail, note: e.target.value })} />}
        </Field>
        {formError && <p className="form-error" role="alert">{formError}</p>}
      </Modal>

      <Modal
        open={deliverOpen}
        title="تأكيد التسليم"
        onClose={() => setDeliverOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeliverOpen(false)} disabled={submitting}>إلغاء</Button>
            <Button variant="success" loading={submitting} disabled={scanMissing} onClick={() => submitDelivery(expected)}>إرسال للمراجعة</Button>
          </>
        }
      >
        {needsScan && <ParcelScanField order={order} value={parcelCode} onChange={setParcelCode} />}
        <p>سيتم إرسال التأكيد للمشرف للمراجعة. لن يُعتبر الطلب مُسلّماً إلا بعد موافقته.</p>
        {hasLabels && (
          <PartialDeliveryFields
            order={order}
            value={partial}
            onChange={setPartial}
            photosEnabled={data.photosEnabled}
            onAmount={(v) => {
              setPartialAmount(v);
              setDeliver((d) => ({ ...d, collectedAmount: v === AMOUNT_PENDING ? '' : minorToInput(v ?? expected) }));
            }}
          />
        )}
        {dueNow > 0 && (
          <Field label="المبلغ المحصّل من العميل (ج.م)" required hint={`المطلوب: ${formatMoney(dueNow)}`}>
            {(fid) => (
              <input
                id={fid}
                className="input input--lg"
                dir="ltr"
                inputMode="decimal"
                value={deliver.collectedAmount}
                onChange={(e) => setDeliver({ ...deliver, collectedAmount: toAsciiDigits(e.target.value).replace(/[^\d.]/g, '') })}
              />
            )}
          </Field>
        )}
        <Field label="مرجع إثبات التسليم (اختياري)" hint="مثلاً: رقم إيصال أو اسم المستلم">
          {(fid) => <input id={fid} className="input" value={deliver.proofReference} onChange={(e) => setDeliver({ ...deliver, proofReference: e.target.value })} />}
        </Field>
        <Field label="ملاحظة (اختياري)">
          {(fid) => <textarea id={fid} className="input" rows={2} value={deliver.note} onChange={(e) => setDeliver({ ...deliver, note: e.target.value })} />}
        </Field>
        {formError && <p className="form-error" role="alert">{formError}</p>}
      </Modal>
    </div>
  );
}
