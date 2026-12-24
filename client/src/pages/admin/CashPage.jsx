import { PageTabs } from '../../components/PageTabs.jsx';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Card, DefinitionList, Field, Modal, PageHeader, Pagination, StatCard } from '../../components/ui.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { RemittanceStatusBadge } from '../../components/StatusBadges.jsx';
import { ConfirmWordModal } from '../../components/ConfirmWordModal.jsx';
import { Timeline } from '../../components/Timeline.jsx';
import { useToast } from '../../components/Toast.jsx';
import { usePermissions } from '../../features/auth/permissions.js';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { refreshNavCounts } from '../../features/nav/sections.js';
import { api } from '../../services/api.js';
import { CourierBalancesTab, RefundsTab } from '../../features/cash/CourierBalancesTab.jsx';
import { DELIVERY_STATUS_LABELS, REMITTANCE_STATUS_LABELS, RESOLUTION_LABELS } from '../../utils/labels.js';
import { formatDateTime, formatMoney, isValidMoneyInput, minorToInput, toAsciiDigits, orderNumber } from '../../utils/format.js';

function MoneyInput({ id, value, onChange }) {
  return (
    <input
      id={id}
      className="input"
      dir="ltr"
      inputMode="decimal"
      placeholder="0.00"
      value={value}
      onChange={(e) => onChange(toAsciiDigits(e.target.value).replace(/[^\d.]/g, ''))}
    />
  );
}

function CreateRemittanceModal({ open, onClose, onCreated, couriers }) {
  const toast = useToast();
  const [courierId, setCourierId] = useState('');
  const [selected, setSelected] = useState([]);
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const eligible = useAsync(
    () => (courierId ? api.get('/admin/cash/eligible-orders', { courier: courierId }) : Promise.resolve({ items: [] })),
    [courierId, open],
  );
  // Feature 2-3: an exchange is a row like an order; its amount is negative when the courier paid the customer.
  const items = [
    ...(eligible.data?.items || []).map((o) => ({ id: o._id, order: o, amount: o.cod.expectedAmount, declared: o.cod.declaredAmount })),
    ...(eligible.data?.exchanges || []).map((x) => ({ id: x._id, order: x.order, amount: x.settledAmount, exchange: true })),
  ];
  const chosen = items.filter((r) => selected.includes(r.id));
  const expected = chosen.reduce((acc, r) => acc + r.amount, 0);

  const reset = () => {
    setCourierId('');
    setSelected([]);
    setAmount('');
    setNotes('');
    setError('');
  };

  const [create, creating] = useAction(async () => {
    setError('');
    if (!selected.length) return setError('اختر طلباً واحداً على الأقل');
    if (!isValidMoneyInput(amount)) return setError('أدخل المبلغ المستلم فعلياً (حتى رقمين عشريين)');
    try {
      await api.post('/admin/cash/remittances', {
        courierId,
        orderIds: chosen.filter((r) => !r.exchange).map((r) => r.id),
        exchangeIds: chosen.filter((r) => r.exchange).map((r) => r.id),
        handedOverAmount: amount,
        notes: notes || undefined,
      });
      toast.success('تم تسجيل استلام النقدية');
      reset();
      onCreated();
    } catch (err) {
      setError(err.message);
    }
  });

  return (
    <Modal
      open={open}
      size="lg"
      title="تسجيل استلام نقدية من مندوب"
      onClose={() => { reset(); onClose(); }}
      footer={
        <>
          <Button variant="secondary" onClick={() => { reset(); onClose(); }} disabled={creating}>إلغاء</Button>
          <Button loading={creating} onClick={create}>تسجيل الاستلام</Button>
        </>
      }
    >
      <Field label="المندوب" required>
        {(id) => (
          <select id={id} className="input" value={courierId} onChange={(e) => { setCourierId(e.target.value); setSelected([]); }}>
            <option value="">اختر المندوب...</option>
            {couriers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.isActive ? '' : ' (موقوف)'}</option>)}
          </select>
        )}
      </Field>
      {courierId && (
        eligible.loading ? <LoadingState /> : !items.length ? (
          <EmptyState title="لا توجد طلبات مُسلّمة غير مسوّاة لهذا المندوب" />
        ) : (
          <fieldset className="checklist">
            <legend>الطلبات المُسلّمة (الدفع عند الاستلام)</legend>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={selected.length === items.length}
                onChange={(e) => setSelected(e.target.checked ? items.map((r) => r.id) : [])}
              />
              <span>تحديد الكل</span>
            </label>
            {items.map((r) => (
              <label key={r.id} className="checkbox">
                <input
                  type="checkbox"
                  checked={selected.includes(r.id)}
                  onChange={(e) => setSelected((s) => (e.target.checked ? [...s, r.id] : s.filter((x) => x !== r.id)))}
                />
                <span className="mono">{orderNumber(r.order)}</span>
                <span>{r.exchange ? `استبدال — ${r.amount < 0 ? 'دفع للعميل' : 'حصّل'}` : r.order.customer?.name}</span>
                <span className="muted" dir={r.amount < 0 ? 'ltr' : undefined}>{formatMoney(r.amount)}</span>
                {r.declared !== null && r.declared !== undefined && r.declared !== r.amount && (
                  <span className="text-danger small">أعلن المندوب: {formatMoney(r.declared)}</span>
                )}
              </label>
            ))}
          </fieldset>
        )
      )}
      <p><strong>المبلغ المتوقع:</strong> {formatMoney(expected)}</p>
      <Field label="المبلغ المستلم فعلياً (ج.م)" required>
        {(id) => <MoneyInput id={id} value={amount} onChange={setAmount} />}
      </Field>
      <Field label="ملاحظات">
        {(id) => <textarea id={id} className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />}
      </Field>
      {error && <p className="form-error" role="alert">{error}</p>}
    </Modal>
  );
}

function RemittanceModal({ remittanceId, onClose, onChanged }) {
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(
    () => (remittanceId ? api.get(`/admin/cash/remittances/${remittanceId}`) : Promise.resolve(null)),
    [remittanceId],
  );
  const events = useAsync(
    () => (remittanceId ? api.get(`/admin/cash/remittances/${remittanceId}/events`) : Promise.resolve(null)),
    [remittanceId],
  );
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [kind, setKind] = useState('settled');
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState('');
  const r = data?.remittance;

  const act = async (path, body, message) => {
    setFormError('');
    try {
      await api.post(`/admin/cash/remittances/${remittanceId}/${path}`, body);
      toast.success(message);
      setAmount('');
      setReason('');
      setNote('');
      reload({ silent: true });
      events.reload({ silent: true });
      onChanged();
    } catch (err) {
      setFormError(err.details?.[0]?.message || err.message);
    }
  };
  const [run, running] = useAction(act);
  const perms = usePermissions();
  const canEdit = perms.can('cash', 'edit');
  // The final review (and reopening it) stays with the administrator.
  const canClose = canEdit && perms.isAdmin;

  return (
    <Modal open={Boolean(remittanceId)} title="تفاصيل التسوية النقدية" size="lg" onClose={onClose}>
      {loading && !data ? <LoadingState /> : error ? <ErrorState error={error} onRetry={reload} /> : r && (
        <>
          <DefinitionList
            items={[
              ['المندوب', r.courier?.name],
              ['الحالة', <RemittanceStatusBadge status={r.status} />],
              ['المبلغ المتوقع', formatMoney(r.expectedAmount)],
              ['المبلغ المعلن من المندوب', formatMoney(r.declaredAmount)],
              ['المبلغ المستلم فعلياً', formatMoney(r.handedOverAmount)],
              ['المبلغ المتحقق منه', formatMoney(r.verifiedAmount)],
              r.status === 'declared' && r.declaredAmount !== null && r.declaredAmount !== r.expectedAmount && [
                'الفرق المعلن',
                <span className="text-danger">{formatMoney(r.declaredAmount - r.expectedAmount)} (المندوب كتب مبلغًا مختلفًا عن المتوقع)</span>,
              ],
              ['الفرق', r.difference === null ? '—' : <span className={r.difference ? 'text-danger' : ''}>{formatMoney(r.difference)}</span>],
              r.resolution?.kind && ['حسم الفرق', `${RESOLUTION_LABELS[r.resolution.kind]} — ${r.resolution.note || ''}`],
              ['أنشأه', `${r.createdBy?.name || ''} — ${formatDateTime(r.createdAt)}`],
              r.receivedBy && ['استلمه', `${r.receivedBy.name} — ${formatDateTime(r.receivedAt)}`],
              r.verifiedBy && ['تحقق منه', `${r.verifiedBy.name} — ${formatDateTime(r.reconciledAt)}`],
              r.notes && ['ملاحظات', r.notes],
            ]}
          />
          {r.warnings?.any && (
            <div className="alert alert--warning" role="note">
              <strong>تغيّرت بيانات طلبات داخل هذه التسوية بعد إنشائها.</strong>
              <ul className="simple-list small">
                {r.warnings.changed.map((c) => (
                  <li key={c.order}>
                    <span className="mono">{c.label}</span>
                    {c.deliveryStatus !== 'delivered' && ` — حالته الآن: ${DELIVERY_STATUS_LABELS[c.deliveryStatus] || c.deliveryStatus}`}
                    {c.was !== null && c.was !== c.now && ` — كان ${formatMoney(c.was)} وأصبح ${formatMoney(c.now)}`}
                  </li>
                ))}
              </ul>
              {r.warnings.totalDiffers && <p className="small">مجموع الطلبات الآن {formatMoney(r.warnings.totalNow)} والمتوقع في التسوية {formatMoney(r.expectedAmount)}. راجع قبل التحقق.</p>}
            </div>
          )}
          <h3 className="section-title">الطلبات ({r.orders.length + (r.exchanges?.length || 0)})</h3>
          <ul className="simple-list">
            {r.orders.map((o) => (
              <li key={o._id}>
                <Link className="link mono" to={`/admin/orders/${o._id}`}>{orderNumber(o)}</Link> — {o.customer?.name} — {formatMoney(o.cod?.expectedAmount)}
              </li>
            ))}
            {(r.exchanges || []).map((x, i) => (
              <li key={x._id}>
                <Link className="link mono" to={`/admin/exchanges/${x._id}`}>{orderNumber(x.order)}</Link> — استبدال، {r.exchangeAmounts[i] < 0 ? 'دفع للعميل' : 'حصّل'} — {formatMoney(Math.abs(r.exchangeAmounts[i]))}
              </li>
            ))}
          </ul>

          {canEdit && r.status === 'declared' && (
            <div className="inline-form">
              <Field label="المبلغ المستلم فعلياً (ج.م)">
                {(id) => <MoneyInput id={id} value={amount} onChange={setAmount} />}
              </Field>
              <Button loading={running} onClick={() => run('receive', { handedOverAmount: amount }, 'تم تسجيل الاستلام')}>تسجيل الاستلام</Button>
            </div>
          )}
          {canClose && ['received', 'discrepancy'].includes(r.status) && (
            <div className="inline-form">
              <Field label="المبلغ المتحقق منه (ج.م)" hint={r.handedOverAmount !== null ? `المستلم: ${minorToInput(r.handedOverAmount)}` : undefined}>
                {(id) => <MoneyInput id={id} value={amount} onChange={setAmount} />}
              </Field>
              <Button loading={running} onClick={() => run('verify', { verifiedAmount: amount }, 'تم التحقق من التسوية')}>
                {r.status === 'discrepancy' ? 'تصحيح التحقق' : 'تحقق وتسوية'}
              </Button>
            </div>
          )}
          {canEdit && r.status === 'received' && !perms.isAdmin && (
            <p className="muted small">المراجعة النهائية للتسوية من صلاحية المشرف فقط.</p>
          )}
          {canClose && r.status === 'discrepancy' && r.difference !== 0 && !r.resolution?.kind && (
            <div className="inline-form">
              <Field label="حسم الفرق" hint="لا تتغيّر حالة التسوية، لكن الفرق يخرج من «فروق لم تُحسم».">
                {(id) => (
                  <select id={id} className="input" value={kind} onChange={(e) => setKind(e.target.value)}>
                    {Object.entries(RESOLUTION_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                )}
              </Field>
              <Field label="ملاحظة (مطلوبة)">
                {(id) => <input id={id} className="input" value={note} onChange={(e) => setNote(e.target.value)} />}
              </Field>
              <Button loading={running} onClick={() => run('resolve', { kind, note }, 'تم حسم الفرق')}>حسم الفرق</Button>
            </div>
          )}
          {canClose && ['reconciled', 'discrepancy'].includes(r.status) && (
            <div className="inline-form">
              <Field label="سبب إعادة فتح المراجعة" hint="تعود التسوية إلى «مستلمة» لتراجعها من جديد، ويبقى ما سبق في السجل.">
                {(id) => <input id={id} className="input" value={reason} onChange={(e) => setReason(e.target.value)} />}
              </Field>
              <Button variant="secondary" loading={running} onClick={() => run('reopen', { reason }, 'أُعيد فتح المراجعة')}>إعادة فتح المراجعة</Button>
            </div>
          )}
          {canEdit && ['declared', 'received'].includes(r.status) && (
            <div className="inline-form">
              <Field label="سبب إلغاء التسوية">
                {(id) => <input id={id} className="input" value={reason} onChange={(e) => setReason(e.target.value)} />}
              </Field>
              <Button variant="danger" loading={running} onClick={() => run('cancel', { reason }, 'تم إلغاء التسوية وإرجاع الطلبات')}>إلغاء التسوية</Button>
            </div>
          )}
          {formError && <p className="form-error" role="alert">{formError}</p>}

          <h3 className="section-title">سجل التغييرات</h3>
          {events.data ? <Timeline events={events.data.items} /> : <LoadingState />}
        </>
      )}
    </Modal>
  );
}

export function CashPage() {
  const toast = useToast();
  const perms = usePermissions();
  const [params, setParams] = useSearchParams();
  const courier = params.get('courier') || '';
  const status = params.get('status') || '';
  const beforeReset = params.get('beforeReset') || '';
  const page = Number(params.get('page') || 1);
  const overview = useAsync(() => api.get('/admin/cash/overview'), []);
  const list = useAsync(
    () => api.get('/admin/cash/remittances', { courier, status, beforeReset, page, limit: 20 }),
    [courier, status, beforeReset, page],
  );
  const couriers = useAsync(() => api.get('/admin/couriers-brief'), []);
  const [createOpen, setCreateOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [openId, setOpenId] = useState(null);

  const update = (k, v) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k !== 'page') next.delete('page');
    setParams(next, { replace: true });
  };
  const refresh = () => {
    overview.reload({ silent: true });
    list.reload({ silent: true });
    refreshNavCounts(); // the red number on the tab follows what was just received or cancelled
  };
  const resetCash = async (confirm) => {
    await api.post('/admin/cash/reset', { confirm });
    setResetOpen(false);
    toast.success('تم تصفير النقدية. السجلات القديمة ما زالت محفوظة.');
    refresh();
  };
  const [undoReset, undoing] = useAction(async () => {
    try {
      await api.post('/admin/cash/reset/undo');
      toast.success('تم إلغاء التصفير وعادت الأرقام كما كانت');
      refresh();
    } catch (err) {
      toast.error(err.message);
    }
  });

  const o = overview.data;

  return (
    <>
      <PageHeader
        title="النقدية والتسويات"
        subtitle="تسليم الطلب لا يعني استلام النقدية؛ يتم تسجيل الاستلام والتحقق منه هنا"
        actions={
          <>
            {perms.can('cash', 'edit') && <Button onClick={() => setCreateOpen(true)}>تسجيل استلام نقدية</Button>}
            {perms.danger('resetCash') && <Button variant="danger" onClick={() => setResetOpen(true)}>تصفير النقدية</Button>}
          </>
        }
      />
      {o?.resetAt && (
        <div className="alert alert--info row-between">
          <span>تم تصفير النقدية في {formatDateTime(o.resetAt)}. الأرقام تحسب ما بعد هذا التاريخ فقط.</span>
          <span className="page-header__actions">
            <Button size="sm" variant="secondary" onClick={() => update('beforeReset', beforeReset ? '' : 'true')}>
              {beforeReset ? 'إخفاء التسويات القديمة' : 'عرض التسويات قبل التصفير'}
            </Button>
            {perms.danger('resetCash') && <Button size="sm" variant="secondary" loading={undoing} onClick={undoReset}>إلغاء التصفير</Button>}
          </span>
        </div>
      )}
      <ConfirmWordModal
        open={resetOpen}
        title="تصفير النقدية"
        word="تصفير"
        confirmLabel="تصفير النقدية"
        onClose={() => setResetOpen(false)}
        onConfirm={resetCash}
      >
        <p>ستبدأ كل أرقام هذه الصفحة من الصفر، وستُحسب التسليمات والتسويات التي تتم بعد التصفير فقط.</p>
        <p><strong>لن يتم حذف أي تسوية أو طلب</strong>، ويمكنك عرض السجل القديم أو إلغاء التصفير في أي وقت.</p>
      </ConfirmWordModal>
      {overview.loading && !o ? <LoadingState /> : overview.error ? <ErrorState error={overview.error} onRetry={overview.reload} /> : (
        <>
          <div className="stats-grid">
            <StatCard label="المتوقع من التسليمات المعتمدة" value={formatMoney(o.expectedDelivered)} />
            <StatCard label="المعلن من المندوبين" value={formatMoney(o.declared)} tone="info" />
            <StatCard label="المستلم فعلياً" value={formatMoney(o.handedOver)} tone="info" />
            <StatCard label="المتحقق منه" value={formatMoney(o.verified)} tone="success" />
            <StatCard label="فروق لم تُحسم" value={formatMoney(o.discrepancy)} tone={o.discrepancy ? 'danger' : 'neutral'} />
            <StatCard label="المتبقي دون تسوية" value={formatMoney(o.outstanding)} tone="warning" />
          </div>
        </>
      )}

      <PageTabs
        label="النقدية"
        initial={params.get('courier') || params.get('status') ? 'log' : undefined}
        tabs={[
          { key: 'pending', label: 'لم تُسلّم بعد', content: o ? (
          <Card title="نقدية لم تُسلّم بعد (حسب المندوب)">
            {!o.perCourier.length ? <EmptyState title="لا توجد نقدية معلقة لدى المندوبين" /> : (
              <ul className="simple-list">
                {o.perCourier.map((p) => (
                  <li key={p.courier._id} className="row-between">
                    <Link className="link" to={`/admin/couriers/${p.courier._id}`}>{p.courier.name}</Link>
                    <span>{p.count} طلب — <strong>{formatMoney(p.expected)}</strong></span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ) : null },
          { key: 'balances', label: 'أرصدة المناديب', content: <CourierBalancesTab /> },
          { key: 'refunds', label: o?.refundsDue ? `مبالغ للرد (${o.refundsDue})` : 'مبالغ للرد', content: <RefundsTab /> },
          { key: 'log', label: 'سجل التسويات', content: <>
      <Card title="سجل التسويات" padded={false}>
        <div className="filters filters--inset">
          <select className="input" aria-label="المندوب" value={courier} onChange={(e) => update('courier', e.target.value)}>
            <option value="">كل المندوبين</option>
            {couriers.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name}{c.isActive ? '' : ' (موقوف)'}</option>)}
          </select>
          <select className="input" aria-label="الحالة" value={status} onChange={(e) => update('status', e.target.value)}>
            <option value="">كل الحالات</option>
            {Object.entries(REMITTANCE_STATUS_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        {list.loading && !list.data ? <LoadingState /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !list.data.items.length ? (
          <EmptyState title="لا توجد تسويات" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>التاريخ</th><th>المندوب</th><th>الطلبات</th><th>المتوقع</th><th>المستلم</th><th>المتحقق</th><th>الفرق</th><th>الحالة</th><th /></tr></thead>
              <tbody>
                {list.data.items.map((r) => (
                  <tr key={r._id}>
                    <td className="nowrap muted">{formatDateTime(r.createdAt)}</td>
                    <td>{r.courier?.name}</td>
                    <td>{r.orders.length + (r.exchanges?.length || 0)}</td>
                    <td className="nowrap">{formatMoney(r.expectedAmount)}</td>
                    <td className="nowrap">{formatMoney(r.handedOverAmount)}</td>
                    <td className="nowrap">{formatMoney(r.verifiedAmount)}</td>
                    <td className={`nowrap ${r.difference ? 'text-danger' : ''}`}>{r.difference === null ? '—' : formatMoney(r.difference)}</td>
                    <td><RemittanceStatusBadge status={r.status} /></td>
                    <td><Button size="sm" variant="secondary" onClick={() => setOpenId(r._id)}>تفاصيل</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination pagination={list.data?.pagination} onPage={(p) => update('page', String(p))} />
      </Card>
</> },
        ]}
      />

      <CreateRemittanceModal
        open={createOpen}
        couriers={couriers.data?.items || []}
        onClose={() => setCreateOpen(false)}
        onCreated={() => { setCreateOpen(false); refresh(); }}
      />
      <RemittanceModal remittanceId={openId} onClose={() => setOpenId(null)} onChanged={refresh} />
    </>
  );
}
