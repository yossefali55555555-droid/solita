import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, Field } from '../../components/ui.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { usePermissions } from '../auth/permissions.js';
import { logWhatsAppClick, whatsappLink } from '../whatsapp/whatsapp.js';
import { fillMessage, messageChoices } from './exchangeMessages.js';

/** Pick a ready message, change it if needed, open the chat with it. */
export function MessagesCard({ context, phone }) {
  const perms = usePermissions();
  const toast = useToast();
  const { data, error, reload } = useAsync(() => api.get('/admin/wa-templates'), []);
  const { list, start } = messageChoices(context);
  const [picked, setPicked] = useState('');
  const [edited, setEdited] = useState({ key: '', text: '' });
  const key = list.some(([k]) => k === picked) ? picked : start;
  const text = edited.key === key ? edited.text : fillMessage(data?.exchangeMessages?.[key], context);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('الرسالة اتنسخت');
    } catch {
      toast.error('النسخ مانفعش، حدد النص وانسخه بإيدك');
    }
  };
  return (
    <Card title="رسايل واتساب جاهزة" actions={perms.isAdmin && <Link className="btn btn--secondary btn--sm" to="/admin/staff?tab=whatsapp">عدّل القوالب</Link>}>
      {error && <p className="form-error" role="alert">{error.message} <button type="button" className="link" onClick={reload}>حاول تاني</button></p>}
      <Field label="الرسالة">
        {(id) => (
          <select id={id} className="input" value={key} onChange={(e) => { setPicked(e.target.value); setEdited({ key: '', text: '' }); }}>
            {list.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        )}
      </Field>
      <Field label="النص" hint="تقدر تعدّله قبل ما تبعت، والقالب الأصلي مش هيتغير">
        {(id) => <textarea id={id} className="input" rows={7} maxLength={3000} value={text} onChange={(e) => setEdited({ key, text: e.target.value })} />}
      </Field>
      <div className="action-list">
        {text.trim() && <a className="btn btn--whatsapp" href={whatsappLink(phone, text)} target="_blank" rel="noopener noreferrer" onClick={() => logWhatsAppClick({ kind: 'order', id: context.order._id, text })}>ابعت على واتساب</a>}
        <Button variant="secondary" disabled={!text.trim()} onClick={copy}>انسخ</Button>
      </div>
    </Card>
  );
}
