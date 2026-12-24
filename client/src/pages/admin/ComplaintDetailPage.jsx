import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge, Button, Card, ConfirmDialog, DefinitionList, Field, Modal, PageHeader } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { ApprovalsCard, AskApprovalDialog, TellDialog } from '../../features/complaints/Approvals.jsx';
import { receivedText, replyText } from '../../features/complaints/complaintText.js';
import { ComplaintBadges, WhatsAppButton } from '../../features/complaints/complaintUi.jsx';
import { refreshNavCounts } from '../../features/nav/sections.js';
import { usePermissions } from '../../features/auth/permissions.js';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime } from '../../utils/format.js';

const KINDS = {
  reply: { label: 'رد على العميل', hint: 'يصل إلى العميل.', badge: ['success', 'رد للعميل'] },
  customer: { label: 'كلام من العميل', hint: 'اكتب ما قاله لك العميل في مكالمة أو رسالة.', badge: ['info', 'العميل'] },
  note: { label: 'ملاحظة داخلية', hint: 'تظهر للموظفين فقط.', badge: ['warning', 'ملاحظة داخلية'] },
  system: { badge: ['muted', 'النظام'] },
};

function Composer({ actions, busy, onSend, isIdea }) {
  const kinds = actions.write ? ['reply', 'customer', 'note'] : ['note'];
  const [chosen, setKind] = useState('reply');
  const kind = kinds.includes(chosen) ? chosen : kinds[0];
  const [text, setText] = useState('');
  const [wait, setWait] = useState(false);
  return (
    <div className="ticket-composer">
      <div className="badge-row" role="group" aria-label="نوع الرسالة">
        {kinds.map((k) => <button key={k} type="button" className={`size-chip ${kind === k ? 'is-active' : ''}`} aria-pressed={kind === k} onClick={() => setKind(k)}>{KINDS[k].label}</button>)}
      </div>
      <textarea className="input" rows={3} maxLength={2000} aria-label={KINDS[kind].label} placeholder={KINDS[kind].hint} value={text} onChange={(e) => setText(e.target.value)} />
      {kind === 'reply' && !isIdea && <label className="checkbox"><input type="checkbox" checked={wait} onChange={(e) => setWait(e.target.checked)} /><span>ننتظر ردًا من العميل (يتوقف حساب وقت الحل)</span></label>}
      <Button
        loading={busy}
        disabled={text.trim().length < 2}
        onClick={async () => {
          if (await onSend({ kind, text, wait: kind === 'reply' && !isIdea && wait })) {
            setText('');
            setWait(false);
          }
        }}
      >
        {kind === 'reply' ? 'إرسال' : 'حفظ'}
      </Button>
    </div>
  );
}

function TextDialog({ title, label, hint, confirm, busy, onClose, onSubmit }) {
  const [text, setText] = useState('');
  return (
    <Modal
      open
      size="sm"
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>إلغاء</Button>
          <Button loading={busy} disabled={text.trim().length < 2} onClick={() => onSubmit(text)}>{confirm}</Button>
        </>
      }
    >
      <Field label={label} hint={hint}>{(id) => <textarea id={id} className="input" rows={4} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />}</Field>
    </Modal>
  );
}

function AssignDialog({ current, busy, onClose, onSubmit }) {
  const people = useAsync(() => api.get('/admin/complaints/handlers'), []);
  const [to, setTo] = useState('');
  return (
    <Modal
      open
      size="sm"
      title="تحديد المسؤول"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>إلغاء</Button>
          <Button loading={busy} disabled={!to} onClick={() => onSubmit(to)}>حفظ</Button>
        </>
      }
    >
      <Field label="المسؤول" error={people.error?.message} hint="يظهر هنا من لديه صلاحية التعديل في قسم الشكاوى.">
        {(id) => (
          <select id={id} className="input" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">اختر</option>
            {(people.data?.items || []).filter((p) => p.id !== current).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
      </Field>
    </Modal>
  );
}

function Photos({ complaint, ids }) {
  return (
    <div className="request-photos">
      {ids.map((id, i) => {
        const src = `/api/admin/complaints/${complaint}/photos/${id}`;
        return <a key={id} href={src} target="_blank" rel="noopener noreferrer"><img src={src} alt={`صورة ${i + 1} من العميل`} loading="lazy" /></a>;
      })}
    </div>
  );
}

/** One complaint or suggestion: the customer, the conversation, and what this person may do now (the server decides). */
export function ComplaintDetailPage() {
  const { id } = useParams();
  const toast = useToast();
  const perms = usePermissions();
  const { data, error, loading, reload } = useAsync(() => api.get(`/admin/complaints/${id}`), [id]);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState(null); // 'solve' | 'reopen' | 'close' | 'review' | 'assign' | 'ask' | an approval to tell

  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const { complaint: c, messages, approvals, actions: can } = data;
  const isIdea = c.kind === 'idea';
  const word = isIdea ? 'الاقتراح' : 'الشكوى';

  const run = async (path, body, done) => {
    setBusy(true);
    try {
      await api.post(`/admin/complaints/${id}/${path}`, body);
      if (done) toast.success(done);
      setDialog(null);
      await reload({ silent: true });
      refreshNavCounts();
      return true;
    } catch (err) {
      toast.error(err.message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const close = () => setDialog(null);

  return (
    <>
      <PageHeader title={`${isIdea ? 'اقتراح' : 'شكوى'} رقم ${c.number}`} subtitle={c.typeLabel} back="/admin/complaints" actions={<Button variant="secondary" onClick={() => reload({ silent: true })}>تحديث</Button>} />
      <Card>
        <p className="ticket-flags"><ComplaintBadges complaint={c} /></p>
        <DefinitionList
          items={[
            ['العميل', c.name],
            c.phone && ['الهاتف', <span key="p" className="mono" dir="ltr">{c.phone}</span>],
            (c.email || c.hasEmail) && ['البريد', c.email ? <span key="e" dir="ltr">{c.email}</span> : 'مسجل'],
            c.order && ['الطلب', <Link key="o" className="link mono" to={`/admin/orders/${c.order.id}`}>{c.order.number}</Link>],
            c.typedOrder && ['الطلب', `${c.typedOrder} (كما كُتب، غير مؤكد)`],
            c.courier && ['المندوب', <Link key="c" className="link" to={`/admin/couriers/${c.courier.id}`}>{c.courier.name}</Link>],
            ['وصلتنا عن طريق', `${c.sourceLabel}${c.createdBy ? `، سجّلها ${c.createdBy.name}` : ''}`],
            ['المسؤول', c.assignee?.name || 'لم يُحدد'],
            c.replyDue && ['موعد الرد', formatDateTime(c.replyDue)],
            !isIdea && c.solveDue && !c.solvedAt && c.status !== 'closed' && ['موعد الحل', formatDateTime(c.solveDue)],
            c.solvedAt && ['تم الحل', formatDateTime(c.solvedAt)],
            c.stars && ['تقييم الحل', `${c.stars} من 5`],
          ]}
        />
        <div className="ticket-actions">
          {can.solve && <Button onClick={() => setDialog('solve')}>تم الحل</Button>}
          {can.review && <Button onClick={() => setDialog('review')}>تمت المراجعة</Button>}
          {can.askApproval && <Button variant="secondary" onClick={() => setDialog('ask')}>{perms.isAdmin ? 'منح خصم أو إذن' : 'طلب خصم أو إذن'}</Button>}
          {can.assign && <Button variant="secondary" onClick={() => setDialog('assign')}>{c.assignee ? 'تغيير المسؤول' : 'تحديد المسؤول'}</Button>}
          {can.close && <Button onClick={() => setDialog('close')}>إغلاق {word}</Button>}
          {can.reopen && <Button variant="secondary" onClick={() => setDialog('reopen')}>إعادة فتح</Button>}
          <WhatsAppButton complaint={c} text={receivedText(c)}>إرسال الرقم عبر واتساب</WhatsAppButton>
        </div>
      </Card>

      <ApprovalsCard approvals={approvals} canTell={can.write} onTell={setDialog} />

      <Card padded={false} className="ticket-chat">
        <ul className="ticket-messages">
          {messages.map((m) => (
            <li key={m.id} className={`ticket-msg ${m.kind === 'reply' ? 'is-mine' : ''} ${m.kind === 'note' ? 'ticket-msg--note' : ''} ${m.kind === 'system' ? 'ticket-msg--system' : ''}`}>
              <div className="ticket-msg__head">
                <Badge tone={KINDS[m.kind].badge[0]}>{KINDS[m.kind].badge[1]}</Badge>
                {m.author && <strong>{m.kind === 'customer' ? `سجّلها ${m.author}` : m.author}</strong>}
                <span className="muted">{formatDateTime(m.createdAt)}</span>
              </div>
              <p className="ticket-msg__text">{m.text}</p>
              {m.photos.length > 0 && <Photos complaint={c.id} ids={m.photos} />}
              {m.kind === 'reply' && <div className="ticket-actions"><WhatsAppButton complaint={c} text={replyText(c, m.text)} /></div>}
            </li>
          ))}
        </ul>
        {can.write && !c.hasEmail && <p className="muted ticket-closed-note">لا يوجد بريد لهذا العميل: بعد إرسال الرد، أرسله إليه عبر واتساب من الزر أسفل الرسالة.</p>}
        {can.note ? <Composer actions={can} busy={busy} isIdea={isIdea} onSend={(body) => run('messages', body)} /> : null}
      </Card>

      {dialog === 'solve' && <TextDialog title="تم الحل" label="ما الذي فعلناه؟" hint="تصل هذه الرسالة إلى العميل، ويمكنه طلب إعادة الفتح خلال 7 أيام." confirm="إرسال" busy={busy} onClose={close} onSubmit={(text) => run('move', { action: 'solve', text }, 'تم الحل')} />}
      {dialog === 'reopen' && <TextDialog title="إعادة فتح الشكوى" label="السبب" hint="يظهر للموظفين فقط." confirm="إعادة فتح" busy={busy} onClose={close} onSubmit={(text) => run('move', { action: 'reopen', text }, 'أُعيد فتح الشكوى')} />}
      <ConfirmDialog open={dialog === 'close'} title="إغلاق الشكوى" message="أكّد العميل أن المشكلة انتهت؟ إن لم يرد، تُغلق وحدها بعد 7 أيام من الحل." confirmLabel="إغلاق" loading={busy} onConfirm={() => run('move', { action: 'close' }, 'أُغلقت الشكوى')} onClose={close} />
      <ConfirmDialog open={dialog === 'review'} title="تمت مراجعة الاقتراح" message="ينتقل الاقتراح إلى المنتهية، ولا يصل إلى العميل شيء." confirmLabel="تمت المراجعة" loading={busy} onConfirm={() => run('move', { action: 'review' }, 'تمت المراجعة')} onClose={close} />
      {dialog === 'assign' && <AssignDialog current={c.assignee?.id} busy={busy} onClose={close} onSubmit={(userId) => run('assign', { userId }, 'تم تحديد المسؤول')} />}
      {dialog === 'ask' && <AskApprovalDialog busy={busy} onClose={close} onSubmit={(body) => run('approvals', body, perms.isAdmin ? 'تم الحفظ' : 'أُرسل الطلب إلى الإدارة')} />}
      {dialog?.kind && <TellDialog approval={dialog} busy={busy} onClose={close} onSubmit={(text) => run(`approvals/${dialog.id}/tell`, { text }, 'أُبلغ العميل')} />}
    </>
  );
}
