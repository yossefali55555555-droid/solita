import { Link } from 'react-router-dom';
import { useToast } from '../../components/Toast.jsx';
import { Badge, Button, Card } from '../../components/ui.jsx';
import { useAction } from '../../hooks/useAsync.js';
import { needsAttention, sendTest, switchOff, switchOn, usePush } from './push.js';

const DENIED = 'الإشعارات مرفوضة من إعدادات المتصفح. اضغط على علامة القفل بجوار عنوان الموقع، واسمح بالإشعارات، ثم حدّث الصفحة.';

/** Notifications on this very device: on, off, a trial, or what to do first. */
export function PushCard({ user }) {
  const info = usePush(user);
  const toast = useToast();
  const [run, busy] = useAction(async (what) => {
    try {
      if (what === 'on') (await switchOn(user, info.key)) ? toast.success('الإشعارات تعمل على هذا الجهاز') : toast.error('لم يتم السماح بالإشعارات');
      else if (what === 'off') await switchOff(user);
      else (await sendTest()) ? toast.success('تم الإرسال. إذا لم يظهر، راجع إعدادات الإشعارات في الجهاز') : toast.error('لم يصل الإشعار. أوقف الإشعارات ثم فعّلها من جديد');
    } catch (err) {
      toast.error(err.message);
    }
  });
  if (!info) return null;
  const { key, state } = info;
  return (
    <Card title="هذا الجهاز">
      {!key ? (
        <p className="muted">إشعارات الموبايل لم تُفعّل في النظام بعد. التنبيهات تظهر داخل النظام فقط.</p>
      ) : state === 'home' ? (
        <>
          <p>الآيفون يحتاج إضافة النظام إلى الشاشة الرئيسية أولًا:</p>
          <ol className="push-steps">
            <li>افتح النظام من Safari.</li>
            <li>اضغط زر المشاركة، ثم «إضافة إلى الشاشة الرئيسية».</li>
            <li>افتح سوليتا من الأيقونة الجديدة وسجّل الدخول.</li>
            <li>ارجع إلى هذه الصفحة واضغط «تفعيل الإشعارات».</li>
          </ol>
        </>
      ) : state === 'unsupported' ? (
        <p className="muted">هذا المتصفح لا يدعم الإشعارات. افتح النظام من Chrome أو Edge.</p>
      ) : state === 'denied' ? (
        <p className="alert alert--danger">{DENIED}</p>
      ) : (
        <div className="pref-row">
          <span>
            <strong>{state === 'on' ? 'الإشعارات تعمل' : 'الإشعارات متوقفة'}</strong> {state === 'on' && <Badge tone="success">يعمل</Badge>}
            <span className="muted small pref-row__hint">{state === 'on' ? 'كل جهاز يُفعّل وحده' : 'التنبيهات الإجبارية لن تصلك على هذا الجهاز'}</span>
          </span>
          {state === 'on' ? (
            <span className="btn-row">
              <Button size="sm" variant="secondary" loading={busy} onClick={() => run('test')}>أرسل إشعار تجربة</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => run('off')}>إيقاف</Button>
            </span>
          ) : (
            <Button loading={busy} onClick={() => run('on')}>تفعيل الإشعارات</Button>
          )}
        </div>
      )}
    </Card>
  );
}

/** Stays on every page while nothing would ring for this person. */
export function PushStrip({ user, to }) {
  const info = usePush(user);
  if (!needsAttention(info)) return null;
  return (
    <div className="push-strip" role="alert">
      <span>{info.lost ? 'الإشعارات توقفت على هذا الجهاز' : 'الإشعارات غير مفعّلة على أي جهاز لك'}، والتنبيهات الإجبارية لن تصلك.</span>
      <Link className="btn btn--sm push-strip__btn" to={to}>تفعيل</Link>
    </div>
  );
}
