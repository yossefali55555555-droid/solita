import { Link, useSearchParams } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { Badge, Button, Card, PageHeader, Pagination } from '../../components/ui.jsx';
import { usePermissions } from '../../features/auth/permissions.js';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime } from '../../utils/format.js';

const REASONS = { new_goods: 'بضاعة جديدة', count: 'جرد', damaged: 'تالف', other: 'سبب آخر' };
const STATUS = { pending: ['neutral', 'مستنية دورها'], writing: ['neutral', 'بتتكتب'], done: ['success', 'اتعدّل'], hand: ['danger', 'عدّلها بإيدك'], unsure: ['danger', 'مش متأكدين'], dropped: ['neutral', 'اتلغت'] };

/** Phase 5: every change Vercel made to the stock, and the ones that wait for a person. */
export function StockMovesPage() {
  const canEdit = usePermissions().can('products', 'edit');
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const show = params.get('show') === 'hand' ? 'hand' : 'all';
  const page = params.get('page') || '1';
  const { data, error, reload } = useAsync(() => api.get('/admin/stock/moves', { show, page, limit: 30 }), [show, page]);
  const [settle, settling] = useAction(async (id, done) => {
    try {
      const { move } = await api.post(`/admin/stock/moves/${id}/settle`, { done });
      if (move.status === 'done') toast.success('اتقفلت');
      else if (['hand', 'unsure'].includes(move.status)) toast.error(move.problemText);
      else toast.success('هتتكتب على ايزي اوردرز خلال دقايق');
    } catch (err) {
      toast.error(err.message);
    }
    reload({ silent: true });
  });
  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <LoadingState />;
  const go = (key) => setParams(key === 'all' ? {} : { show: key });
  return (
    <>
      <PageHeader title="حركة المخزون" subtitle="كل اللي فيرسل غيّره في المخزون. خصم الطلبات العادية بيعمله ايزي اوردرز لوحده ومش بيظهر هنا." />
      <div className="stock-filter" role="group" aria-label="عرض">
        <button type="button" aria-pressed={show === 'all'} onClick={() => go('all')}>الكل</button>
        <button type="button" aria-pressed={show === 'hand'} onClick={() => go('hand')}>محتاجة إيدك ({data.waiting})</button>
      </div>
      <Card padded={false}>
        {!data.items.length ? <EmptyState title={show === 'hand' ? 'مفيش حاجة محتاجة إيدك' : 'لسه مفيش حركة'} /> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>الوقت</th><th>السبب</th><th>المنتج</th><th>التغيير</th><th>الكمية</th><th>الحالة</th></tr></thead>
              <tbody>
                {data.items.map((m) => (
                  <tr key={m._id}>
                    <td className="nowrap">{formatDateTime(m.createdAt)}</td>
                    <td>
                      {m.kindLabel}{m.reason && `: ${REASONS[m.reason]}`}
                      {m.order && <> · <Link className="link mono" to={m.exchange ? `/admin/exchanges/${m.exchange}` : `/admin/orders/${m.order._id}`}>{m.order.number}</Link></>}
                      {(m.note || m.createdBy) && <div className="muted small">{[m.note, m.createdBy?.name].filter(Boolean).join(' · ')}</div>}
                    </td>
                    <td>{m.text}</td>
                    <td className="nowrap"><strong>{m.delta > 0 ? `زاد ${m.delta}` : `نقص ${-m.delta}`}</strong></td>
                    <td className="nowrap">{m.status === 'done' && !m.byHand && m.after !== null ? `${m.before} بقت ${m.after}` : '—'}</td>
                    <td>
                      <Badge tone={STATUS[m.status][0]}>{STATUS[m.status][1]}</Badge>
                      {m.byHand && <div className="muted small">بإيد {m.settledBy?.name || 'موظف'}</div>}
                      {['hand', 'unsure'].includes(m.status) && (
                        <>
                          <p className="small">{m.problemText}{m.status === 'unsure' && '. بص على الكمية هناك الأول.'}</p>
                          {canEdit && (
                            <div className="btn-row">
                              <Button size="sm" variant="secondary" disabled={settling} onClick={() => settle(m._id, true)}>{m.status === 'unsure' ? 'لقيتها اتعدّلت' : 'عدّلتها بإيدي'}</Button>
                              <Button size="sm" disabled={settling} onClick={() => settle(m._id, false)}>{m.status === 'unsure' ? 'ما اتعدّلتش، عدّلها' : 'جرّب تاني'}</Button>
                            </div>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination pagination={data.pagination} onPage={(p) => setParams({ ...(show === 'hand' ? { show } : {}), page: String(p) })} />
      </Card>
    </>
  );
}
