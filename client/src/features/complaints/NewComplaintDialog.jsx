import { useState } from 'react';
import { Button, Field, Modal } from '../../components/ui.jsx';
import { useAction } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { toAsciiDigits } from '../../utils/format.js';
import { usePermissions } from '../auth/permissions.js';
import { refreshNavCounts } from '../nav/sections.js';
import { SOURCES, TYPES, receivedText } from './complaintText.js';
import { WhatsAppButton } from './complaintUi.jsx';

const EMPTY = { kind: 'complaint', type: '', source: 'call', text: '', name: '', phone: '', email: '', orderNumber: '', isTest: false };

/**
 * An employee writes down a complaint for a customer. `from` = { orderId } or
 * { customerKey } when opened from their page: the server takes the contact
 * from there, so it does not have to be shown or typed.
 */
export function NewComplaintDialog({ from, onClose, onCreated }) {
  const perms = usePermissions();
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [created, setCreated] = useState(null);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const [save, saving] = useAction(async () => {
    setErrors({});
    const { phone, isTest, ...rest } = form;
    try {
      const { complaint } = await api.post('/admin/complaints', { ...rest, ...from, phone: toAsciiDigits(phone).trim(), ...(isTest ? { isTest } : {}) });
      setCreated(complaint);
      refreshNavCounts();
      onCreated?.();
    } catch (err) {
      setErrors(err.details?.length ? Object.fromEntries(err.details.map((d) => [d.path, d.message])) : { form: err.message });
    }
  });

  if (created) {
    return (
      <Modal open title="تم التسجيل" size="sm" onClose={onClose} footer={<Button onClick={onClose}>تم</Button>}>
        <p>رقم {created.kind === 'idea' ? 'الاقتراح' : 'الشكوى'}: <strong className="mono" dir="ltr">{created.number}</strong></p>
        <p className="muted">{created.emailed ? 'سيصل الرقم إلى العميل بالبريد الإلكتروني.' : 'أبلغ العميل بالرقم ليتابع به.'}</p>
        <WhatsAppButton complaint={created} text={receivedText(created)}>إرسال الرقم عبر واتساب</WhatsAppButton>
      </Modal>
    );
  }
  const contactHint = from ? 'اتركه فارغًا لاستخدام البيانات المسجلة.' : 'الهاتف أو البريد: يكفي أحدهما.';
  return (
    <Modal
      open
      title="تسجيل شكوى أو اقتراح لعميل"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>إلغاء</Button>
          <Button loading={saving} disabled={!form.type || form.text.trim().length < 2} onClick={() => save()}>تسجيل</Button>
        </>
      }
    >
      <div className="badge-row requests-filter">
        {[['complaint', 'شكوى'], ['idea', 'اقتراح']].map(([kind, label]) => (
          <button key={kind} type="button" className={`size-chip ${form.kind === kind ? 'is-active' : ''}`} aria-pressed={form.kind === kind} onClick={() => setForm((f) => ({ ...f, kind, type: '' }))}>{label}</button>
        ))}
      </div>
      <div className="grid-2">
        <Field label="النوع" required error={errors.type}>
          {(id) => (
            <select id={id} className="input" value={form.type} onChange={set('type')}>
              <option value="">اختر</option>
              {Object.entries(TYPES[form.kind]).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          )}
        </Field>
        <Field label="وصلتنا عن طريق" required error={errors.source}>
          {(id) => <select id={id} className="input" value={form.source} onChange={set('source')}>{Object.entries(SOURCES).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select>}
        </Field>
      </div>
      <Field label="ما قاله العميل" required error={errors.text} hint={form.kind === 'complaint' && form.type === 'service' ? 'الشكوى من خدمة العملاء تظهر للإدارة فقط بعد تسجيلها.' : undefined}>
        {(id) => <textarea id={id} className="input" rows={4} maxLength={2000} value={form.text} onChange={set('text')} />}
      </Field>
      <div className="grid-2">
        <Field label="رقم الهاتف" error={errors.phone} hint={contactHint}>{(id) => <input id={id} className="input" dir="ltr" inputMode="tel" value={form.phone} onChange={set('phone')} />}</Field>
        <Field label="البريد الإلكتروني" error={errors.email}>{(id) => <input id={id} className="input" dir="ltr" type="email" value={form.email} onChange={set('email')} />}</Field>
        <Field label="اسم العميل" error={errors.name}>{(id) => <input id={id} className="input" maxLength={80} value={form.name} onChange={set('name')} />}</Field>
        {!from?.orderId && <Field label="رقم الطلب (إن وُجد)" error={errors.orderNumber}>{(id) => <input id={id} className="input" dir="ltr" inputMode="numeric" value={form.orderNumber} onChange={set('orderNumber')} />}</Field>}
      </div>
      {perms.isAdmin && <label className="checkbox"><input type="checkbox" checked={form.isTest} onChange={set('isTest')} /><span>شكوى تجريبية (لا تدخل في الأرقام ولا يصل للعميل بريد)</span></label>}
      {errors.form && <p className="form-error" role="alert">{errors.form}</p>}
    </Modal>
  );
}
