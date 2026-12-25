import { Badge, Button, Card, DefinitionList } from '../../components/ui.jsx';
import { useToast } from '../../components/Toast.jsx';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { TagChip } from './TagChip.jsx';

/** On the order's page: who follows it (not the courier), whether that is finished, and its tags. */
export function FollowUpCard({ order, canEdit, onChanged }) {
  const { user } = useAuth();
  const toast = useToast();
  const tags = useAsync(() => (canEdit ? api.get('/admin/order-tags') : Promise.resolve({ items: [] })), [canEdit]);
  const staff = useAsync(() => (canEdit ? api.get('/admin/orders/followers') : Promise.resolve({ items: [] })), [canEdit]);
  const { owner, done } = order.followUp || {};
  const mine = Boolean(owner) && owner._id === (user?.id);
  const own = order.tags || [];

  const [save, saving] = useAction(async (path, body) => {
    try {
      await api.patch(`/admin/orders/${order._id}/${path}`, body);
      toast.success('تم الحفظ');
    } catch (err) {
      toast.error(err.message);
    }
    onChanged();
  });
  const follow = (body) => save('follow-up', body);

  return (
    <Card title="المتابعة">
      <DefinitionList
        items={[
          ['مسؤول المتابعة', owner?.name || 'محدش مسكه'],
          ['حالة المتابعة', done ? <Badge>خلص</Badge> : <Badge tone="success">مفتوح</Badge>],
          [
            'العلامات',
            <div className="tags" key="tags">
              {own.map((t) => <TagChip key={t._id} tag={t} disabled={saving} onRemove={canEdit ? () => save('tags', { remove: [t._id] }) : undefined} />)}
              {!own.length && !canEdit && '—'}
              {canEdit && (
                <select className="input tags__add" aria-label="إضافة علامة" value="" disabled={saving} onChange={(e) => save('tags', { add: [e.target.value] })}>
                  <option value="">+ علامة</option>
                  {(tags.data?.items || []).filter((t) => !own.some((x) => x._id === t._id)).map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}
                </select>
              )}
            </div>,
          ],
        ]}
      />
      {canEdit && (
        <div className="inline-form">
          {mine ? (
            <Button variant="secondary" disabled={saving} onClick={() => follow({ owner: null })}>سيبه</Button>
          ) : (
            <Button disabled={saving} onClick={() => follow({ owner: user?.id })}>أنا هتابعه</Button>
          )}
          <select className="input" aria-label="تحويل لزميل" value="" disabled={saving} onChange={(e) => follow({ owner: e.target.value })}>
            <option value="">تحويل لزميل...</option>
            {(staff.data?.items || [])
              .filter((s) => s.canFollow && s.id !== owner?._id && s.id !== (user?.id))
              .map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <Button variant="secondary" disabled={saving} onClick={() => follow({ done: !done })}>{done ? 'افتح المتابعة تاني' : 'خلصت المتابعة'}</Button>
        </div>
      )}
    </Card>
  );
}
