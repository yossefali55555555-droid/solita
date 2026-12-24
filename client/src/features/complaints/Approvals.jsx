import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card, Field, Modal } from '../../components/ui.jsx';
import { formatDateTime } from '../../utils/format.js';
import { usePermissions } from '../auth/permissions.js';
import { APPROVALS, approvedText } from './complaintText.js';

const STATE = { waiting: ['warning', 'بانتظار قرار الإدارة'], approved: ['success', 'تمت الموافقة'], rejected: ['danger', 'مرفوض'] };
const title = (a) => `${APPROVALS[a.kind]}${a.approvedValue || a.value ? `: ${a.approvedValue || a.value}` : ''}`;

/** Discounts and permissions of one complaint. «إبلاغ العميل» appears only after the administrator's yes. */
export function ApprovalsCard({ approvals, canTell, onTell }) {
  if (!approvals.length) return null;
  return (
    <Card title="الخصومات والأذونات">
      <ul className="simple-list">
        {approvals.map((a) => (
          <li key={a.id}>
            <div className="row-between">
              <span><strong>{title(a)}</strong> <Badge tone={STATE[a.state][0]}>{STATE[a.state][1]}</Badge></span>
              {a.state === 'approved' && !a.toldAt && canTell && <Button size="sm" onClick={() => onTell(a)}>إبلاغ العميل</Button>}
            </div>
            <div className="muted small">
              طلبه {a.by || 'موظف'} · {formatDateTime(a.at)} · السبب: {a.reason}
              {a.ticket && <> · <Link className="link" to={`/admin/tickets/${a.ticket.id}`}>التذكرة {a.ticket.number}</Link></>}
            </div>
            {a.code && <div className="small">كود الخصم: <strong className="mono" dir="ltr">{a.code}</strong></div>}
            {a.rejection && <div className="small">سبب الرفض: {a.rejection}</div>}
            {a.state === 'waiting' && <div className="small">لا تُبلغ العميل بأي شيء قبل الموافقة.</div>}
            {a.toldAt && <div className="muted small">أُبلغ العميل {formatDateTime(a.toldAt)}</div>}
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function AskApprovalDialog({ busy, onClose, onSubmit }) {
  const { isAdmin } = usePermissions();
  const [form, setForm] = useState({ kind: 'discount', value: '', reason: '', code: '' });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const needsCode = isAdmin && form.kind === 'discount';
  return (
    <Modal
      open
      size="sm"
      title={isAdmin ? 'منح خصم أو إذن' : 'طلب خصم أو إذن'}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>إلغاء</Button>
          <Button loading={busy} disabled={form.reason.trim().length < 2 || (needsCode && !form.code.trim())} onClick={() => onSubmit({ ...form, code: needsCode ? form.code : '' })}>{isAdmin ? 'حفظ' : 'إرسال للإدارة'}</Button>
        </>
      }
    >
      {!isAdmin && <p className="muted">يصل الطلب إلى الإدارة كتذكرة. لا تُبلغ العميل قبل الموافقة.</p>}
      <Field label="النوع">{(id) => <select id={id} className="input" value={form.kind} onChange={set('kind')}>{Object.entries(APPROVALS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select>}</Field>
      <Field label="القيمة" hint="مثال: 15% أو 100 ج.م">{(id) => <input id={id} className="input" maxLength={60} value={form.value} onChange={set('value')} />}</Field>
      {needsCode && <Field label="كود الخصم" required>{(id) => <input id={id} className="input" dir="ltr" maxLength={60} value={form.code} onChange={set('code')} />}</Field>}
      <Field label="السبب" required>{(id) => <textarea id={id} className="input" rows={3} maxLength={500} value={form.reason} onChange={set('reason')} />}</Field>
    </Modal>
  );
}

export function TellDialog({ approval, busy, onClose, onSubmit }) {
  const [text, setText] = useState(() => approvedText(approval));
  return (
    <Modal
      open
      title="إبلاغ العميل"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>إلغاء</Button>
          <Button loading={busy} disabled={text.trim().length < 2} onClick={() => onSubmit(text)}>إرسال</Button>
        </>
      }
    >
      <Field label="الرسالة">{(id) => <textarea id={id} className="input" rows={6} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />}</Field>
    </Modal>
  );
}

/** On the ticket: what was asked, and the administrator's yes or no. */
export function DecisionCard({ approval: a, canDecide, busy, onDecide }) {
  const [value, setValue] = useState(a.value);
  const [code, setCode] = useState(a.coupons?.own?.code || '');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const discount = a.kind === 'discount';
  return (
    <Card title="طلب موافقة">
      <p>
        <strong>{title(a)}</strong> <Badge tone={STATE[a.state][0]}>{STATE[a.state][1]}</Badge>{' '}
        <Link className="link" to={`/admin/complaints/${a.complaint.id}`}>فتح الشكوى <span className="mono" dir="ltr">{a.complaint.number}</span></Link>
      </p>
      {a.code && <p className="small">كود الخصم: <strong className="mono" dir="ltr">{a.code}</strong></p>}
      {a.rejection && <p className="small">سبب الرفض: {a.rejection}</p>}
      {canDecide && !rejecting && (
        <>
          <div className="grid-2">
            <Field label="القيمة" hint="يمكنك الموافقة على قيمة أخرى.">{(id) => <input id={id} className="input" maxLength={60} value={value} onChange={(e) => setValue(e.target.value)} />}</Field>
            {discount && (
              <Field label="كود الخصم" required hint={a.coupons?.own ? `لدى العميل كود بالفعل: ${a.coupons.own.code}${a.coupons.own.discount ? ` (${a.coupons.own.discount})` : ''}` : 'اختر كودًا متاحًا، أو اكتب كودًا أنشأته على EasyOrders (تأكد من كتابته كما هو).'}>
                {(id) => <input id={id} className="input" dir="ltr" maxLength={60} value={code} onChange={(e) => setCode(e.target.value)} />}
              </Field>
            )}
          </div>
          {discount && !a.coupons?.own && a.coupons?.free.length > 0 && (
            <div className="badge-row requests-filter" role="group" aria-label="أكواد متاحة">
              {a.coupons.free.map((c) => <button key={c.code} type="button" className={`size-chip ${code === c.code ? 'is-active' : ''}`} aria-pressed={code === c.code} onClick={() => setCode(c.code)}><span dir="ltr">{c.code}</span>{c.discount ? ` · ${c.discount}` : ''}</button>)}
            </div>
          )}
          <div className="ticket-actions">
            <Button loading={busy} disabled={discount && !code.trim()} onClick={() => onDecide({ approve: true, value, code: discount ? code : '' })}>موافقة</Button>
            <Button variant="danger" disabled={busy} onClick={() => setRejecting(true)}>رفض</Button>
          </div>
        </>
      )}
      {canDecide && rejecting && (
        <>
          <Field label="سبب الرفض" required hint="يظهر للموظف فقط.">{(id) => <textarea id={id} className="input" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
          <div className="ticket-actions">
            <Button variant="danger" loading={busy} disabled={reason.trim().length < 2} onClick={() => onDecide({ approve: false, reason })}>تأكيد الرفض</Button>
            <Button variant="secondary" disabled={busy} onClick={() => setRejecting(false)}>رجوع</Button>
          </div>
        </>
      )}
    </Card>
  );
}
