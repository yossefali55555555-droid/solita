import { useAction } from '../hooks/useAsync.js';
import { api } from '../services/api.js';
import { useToast } from './Toast.jsx';
import { Badge, Button, Card } from './ui.jsx';

/** The owner's switches for a feature. `switches`: [key, title, hint]; one press saves that key at `url`. */
export function SwitchCard({ url, switches, settings, note, onChanged }) {
  const toast = useToast();
  const [set, saving] = useAction(async (key, on) => {
    try {
      await api.patch(url, { [key]: on });
      toast.success(on ? 'تم التشغيل' : 'تم الإيقاف');
      onChanged();
    } catch (err) {
      toast.error(err.message);
    }
  });
  return (
    <Card title="التشغيل">
      <ul className="simple-list">
        {switches.map(([key, title, hint]) => (
          <li key={key}>
            <div className="row-between">
              <span><strong>{title}</strong> <Badge tone={settings[key] ? 'success' : 'muted'}>{settings[key] ? 'يعمل' : 'متوقف'}</Badge></span>
              <Button size="sm" variant={settings[key] ? 'secondary' : 'primary'} disabled={saving} onClick={() => set(key, !settings[key])} aria-label={`${settings[key] ? 'إيقاف' : 'تشغيل'} ${title}`}>{settings[key] ? 'إيقاف' : 'تشغيل'}</Button>
            </div>
            <div className="muted small">{hint}</div>
          </li>
        ))}
      </ul>
      <p className="muted small">{note}</p>
    </Card>
  );
}
