import { useState } from 'react';
import { Button, Modal } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { orderNumber } from '../../utils/format.js';
import { usePermissions } from '../auth/permissions.js';
import { ChangeList } from './ChangeList.jsx';
import { CustomerFields, MoneyFields, ProductLines, SumBox, useLiveProducts } from './OrderForm.jsx';
import { draftOf, editBody, payOf, sumsOf } from './orderEdit.js';

const TABS = [['customer', 'العميل والعنوان'], ['products', 'المنتجات'], ['money', 'السعر والدفع']];

/** «تعديل الطلب»: the form, then «راجع قبل الحفظ» with what will happen (worked out by the server). */
export function EditOrderModal({ order, startTab = 'customer', onClose, onSaved }) {
  const perms = usePermissions();
  const hidden = !perms.field('customerPhone');
  const mayProducts = perms.danger('editOrderProducts');
  const fees = useAsync(() => api.get('/admin/shipping-fees'), []);
  const [tab, setTab] = useState(startTab === 'products' && !mayProducts ? 'customer' : startTab);
  const [draft, setDraft] = useState(() => draftOf(order));
  const [review, setReview] = useState(null); // { changes, steps, replace, body, key }
  const [error, setError] = useState('');
  const live = useLiveProducts(mayProducts ? draft.items : []);
  const feeList = fees.data?.items || [];
  const sums = sumsOf({ items: draft.items, government: draft.customer.government, discount: draft.discount }, { products: live.products, fees: feeList, order });

  const [check, checking] = useAction(async () => {
    setError('');
    if (!draft.items.length) return setError('لازم منتج واحد على الأقل');
    if (Number(draft.discount) > 0 && !draft.reason.trim()) { setTab('money'); return setError('اكتب سبب الخصم'); }
    const body = editBody(order, draft, { hidden });
    try {
      const res = await api.post(`/admin/orders/${order._id}/edit/preview`, body);
      if (!res.changes.length) return setError('مفيش حاجة اتغيرت');
      setReview({ ...res, body, key: crypto.randomUUID() });
    } catch (err) {
      setError(err.details?.[0]?.message || err.message);
    }
  });

  const [save, saving] = useAction(async () => {
    setError('');
    try {
      const res = await api.post(`/admin/orders/${order._id}/${review.replace ? 'replace' : 'edit'}`, { ...review.body, key: review.key });
      if (res.state === 'failed') {
        setReview((r) => ({ ...r, key: crypto.randomUUID() })); // this press is over; the next one is a new try
        return setError(`التعديل ما اتحفظش، والطلب زي ما هو. ${res.error || ''}`);
      }
      onSaved(res);
    } catch (err) {
      // The same key goes again, so a lost answer never makes a second order.
      setError(err.details?.[0]?.message || err.message);
    }
  });

  const problem = error && <div className="alert alert--danger" role="alert">{error}</div>;

  if (review) {
    return (
      <Modal
        open
        title="راجع قبل الحفظ"
        onClose={() => !saving && onClose()}
        footer={
          <>
            <Button variant="secondary" disabled={saving} onClick={() => { setError(''); setReview(null); }}>رجوع</Button>
            <Button loading={saving} onClick={save}>{review.replace ? 'إلغاء القديم وعمل الجديد' : 'حفظ التعديل'}</Button>
          </>
        }
      >
        <ChangeList changes={review.changes} />
        <h3 className="field__label">اللي هيحصل</h3>
        <ul className="steps">{review.steps.map((s) => <li key={s}>{s}</li>)}</ul>
        {problem}
      </Modal>
    );
  }

  return (
    <Modal
      open
      size="lg"
      title={`تعديل طلب ${orderNumber(order)}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button loading={checking} disabled={!fees.data} onClick={check}>مراجعة التعديل</Button>
        </>
      }
    >
      <div className="tabs" role="group" aria-label="أجزاء الطلب">
        {TABS.map(([key, text]) => <Button key={key} aria-pressed={tab === key} variant={tab === key ? 'primary' : 'secondary'} onClick={() => setTab(key)}>{text}</Button>)}
      </div>
      {fees.error ? (
        <ErrorState error={fees.error} onRetry={fees.reload} />
      ) : !fees.data ? (
        <LoadingState />
      ) : (
        <>
          {tab === 'customer' && <CustomerFields value={draft.customer} fees={feeList} hidden={hidden} onChange={(customer) => setDraft({ ...draft, customer })} />}
          {tab === 'products' && (mayProducts ? <ProductLines items={draft.items} live={live} order={order} onChange={(items) => setDraft({ ...draft, items })} /> : <p className="muted">تعديل المنتجات محتاج صلاحية «تعديل منتجات الطلب» من المدير.</p>)}
          {tab === 'money' && <MoneyFields value={draft} isAdmin={perms.isAdmin} payment={payOf(order)} onChange={setDraft} />}
          <SumBox sums={sums} government={draft.customer.government} coupon={order.couponCode} />
        </>
      )}
      {problem}
    </Modal>
  );
}
