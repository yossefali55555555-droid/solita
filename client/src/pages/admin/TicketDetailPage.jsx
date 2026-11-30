import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge, Button, Card, ConfirmDialog, Field, Modal, PageHeader } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { StatusBadge, TicketFlags } from '../../features/tickets/ticketUi.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime } from '../../utils/format.js';

const KIND_LABEL = { solution: 'تم تقديم الحل', close_request: 'طلب إغلاق', rejection: 'رفض الحل', system: 'النظام' };

/** One ticket: the chat and the buttons the server says this person may use. */
export function TicketDetailPage() {
  const { id } = useParams();
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api.get(`/tickets/${id}`), [id]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState(null); // 'solve' | 'requestClose' | 'close' | 'reject' | 'reassign' | 'reopen'

  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const { ticket, messages } = data;
  const act = ticket.actions;

  const run = async (path, body, done) => {
    setBusy(true);
    try {
      await api.post(`/tickets/${id}/${path}`, body);
      if (done) toast.success(done);
      setDialog(null);
      await reload({ silent: true });
      return true;
    } catch (err) {
      toast.error(err.message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (!text.trim()) return;
    if (await run('messages', { text })) setText('');
  };

  return (
    <>
      <PageHeader
        title={`تذكرة رقم ${ticket.number}`}
        subtitle={`من ${ticket.creator.name} إلى ${ticket.assignee.name}`}
        back="/admin/tickets"
        actions={<Button variant="secondary" onClick={() => reload({ silent: true })}>تحديث</Button>}
      />
      <Card>
        <h2 className="card__title">{ticket.title}</h2>
        <p className="ticket-flags">
          <StatusBadge ticket={ticket} />
          <TicketFlags ticket={ticket} />
          {ticket.link && (ticket.link.to ? <Link className="badge badge--info" to={ticket.link.to}>{ticket.link.label}</Link> : <Badge tone="info">{ticket.link.label}</Badge>)}
          <span className="muted">فُتحت {formatDateTime(ticket.createdAt)}{ticket.closedAt ? ` · أُغلقت ${formatDateTime(ticket.closedAt)}` : ''}</span>
        </p>
        <div className="ticket-actions">
          {act.solve && <Button onClick={() => setDialog('solve')}>تم تقديم الحل</Button>}
          {act.requestClose && <Button variant="secondary" onClick={() => setDialog('requestClose')}>طلب إغلاق التذكرة</Button>}
          {act.close && <Button onClick={() => setDialog('close')}>قبول وإغلاق</Button>}
          {act.reject && <Button variant="danger" onClick={() => setDialog('reject')}>رفض الحل</Button>}
          {act.reassign && <Button variant="secondary" onClick={() => setDialog('reassign')}>إعادة إسناد</Button>}
          {act.reopen && <Button variant="secondary" onClick={() => setDialog('reopen')}>إعادة فتح</Button>}
        </div>
      </Card>

      <Card padded={false} className="ticket-chat">
        <ul className="ticket-messages">
          {messages.map((m) => (
            <li key={m.id} className={`ticket-msg ticket-msg--${m.kind} ${m.mine ? 'is-mine' : ''}`}>
              <div className="ticket-msg__head">
                <strong>{m.author.name}</strong>
                {KIND_LABEL[m.kind] && <Badge tone={m.kind === 'rejection' ? 'danger' : m.kind === 'system' ? 'muted' : 'warning'}>{KIND_LABEL[m.kind]}</Badge>}
                <span className="muted">{formatDateTime(m.createdAt)}</span>
              </div>
              {m.text && <p className="ticket-msg__text">{m.text}</p>}
            </li>
          ))}
        </ul>
        {act.comment ? (
          <div className="ticket-composer">
            <textarea className="input" rows={3} maxLength={2000} placeholder="اكتب ردك هنا" aria-label="رد" value={text} onChange={(e) => setText(e.target.value)} />
            <Button onClick={send} loading={busy} disabled={!text.trim()}>إرسال</Button>
          </div>
        ) : (
          <p className="muted ticket-closed-note">هذه التذكرة مغلقة ولا يمكن الرد عليها.</p>
        )}
      </Card>

      <TextDialog
        open={dialog === 'solve'}
        title="تم تقديم الحل"
        label="اكتب الحل الذي نفّذته"
        confirm="إرسال للمراجعة"
        busy={busy}
        onClose={() => setDialog(null)}
        onSubmit={(value) => run('solution', { text: value }, 'أُرسل الحل للمراجعة')}
      />
      <TextDialog
        open={dialog === 'requestClose'}
        title="طلب إغلاق التذكرة"
        label="ملاحظة (اختيارية)"
        confirm="إرسال الطلب"
        optional
        busy={busy}
        onClose={() => setDialog(null)}
        onSubmit={(value) => run('close-request', { text: value }, 'أُرسل طلب الإغلاق للمراجعة')}
      />
      <TextDialog
        open={dialog === 'reject'}
        title="رفض الحل"
        label="سبب الرفض"
        confirm="رفض وإعادة الفتح"
        tone="danger"
        busy={busy}
        onClose={() => setDialog(null)}
        onSubmit={(value) => run('reject', { reason: value }, 'أُعيد فتح التذكرة')}
      />
      <ConfirmDialog
        open={dialog === 'close'}
        title="إغلاق التذكرة"
        message="ستُغلق التذكرة ولا يمكن الرد عليها بعد ذلك، وتُحذف صورها. هل تريد المتابعة؟"
        confirmLabel="إغلاق"
        loading={busy}
        onConfirm={() => run('close', {}, 'أُغلقت التذكرة')}
        onClose={() => setDialog(null)}
      />
      <ConfirmDialog
        open={dialog === 'reopen'}
        title="إعادة فتح التذكرة"
        message="ستعود التذكرة إلى حالة «مُعاد فتحها»."
        confirmLabel="إعادة فتح"
        loading={busy}
        onConfirm={() => run('reopen', {}, 'أُعيد فتح التذكرة')}
        onClose={() => setDialog(null)}
      />
      {dialog === 'reassign' && <ReassignDialog busy={busy} onClose={() => setDialog(null)} onSubmit={(assigneeId) => run('reassign', { assigneeId }, 'أُعيد إسناد التذكرة')} />}
    </>
  );
}

function TextDialog({ open, title, label, confirm, optional = false, tone = 'primary', busy, onClose, onSubmit }) {
  const [value, setValue] = useState('');
  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>إلغاء</Button>
          <Button variant={tone} loading={busy} disabled={!optional && !value.trim()} onClick={async () => (await onSubmit(value)) && setValue('')}>{confirm}</Button>
        </>
      }
    >
      <Field label={label}>{(id) => <textarea id={id} className="input" rows={4} maxLength={2000} value={value} onChange={(e) => setValue(e.target.value)} />}</Field>
    </Modal>
  );
}

function ReassignDialog({ busy, onClose, onSubmit }) {
  const people = useAsync(() => api.get('/tickets/recipients'), []);
  const [to, setTo] = useState('');
  return (
    <Modal
      open
      title="إعادة إسناد التذكرة"
      onClose={onClose}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>إلغاء</Button>
          <Button loading={busy} disabled={!to} onClick={() => onSubmit(to)}>إسناد</Button>
        </>
      }
    >
      <p className="muted">من أُسندت إليه سابقًا لن يرى التذكرة بعد الآن.</p>
      <Field label="المستلم الجديد">
        {(id) => (
          <select id={id} className="input" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">اختر</option>
            {(people.data?.items || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
      </Field>
    </Modal>
  );
}
