import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Button, Card, PageHeader } from '../../components/ui.jsx';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { usePermissions } from '../../features/auth/permissions.js';
import { CustomerFields, MoneyFields, ProductLines, SumBox, useLiveProducts } from '../../features/orders/OrderForm.jsx';
import { CHANNELS, blankCustomer, isMobile, sumsOf } from '../../features/orders/orderEdit.js';
import { useAction, useAsync, useDebouncedValue } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatDateTime, formatMoney } from '../../utils/format.js';

/** What we know about the number: a warning, never a refusal. */
function CustomerWarning({ check, confirmed, onConfirm }) {
  if (!check || (!check.blacklisted && !check.open.length)) return null;
  return (
    <div className={`alert alert--${check.blacklisted ? 'danger' : 'warning'}`} role="alert">
      <div>
        {check.blacklisted && <p><strong>الرقم ده في القايمة السودا.</strong> رفض الاستلام قبل كده من غير سبب.</p>}
        {check.open.length > 0 && (
          <p>
            <strong>ممكن يكون طلب مكرر.</strong> فيه طلب مفتوح بنفس الرقم:{' '}
            {check.open.map((o) => <span key={o.id}><Link className="link mono" to={`/admin/orders/${o.id}`} target="_blank">#{o.number}</Link> ({formatMoney(o.total)}، {formatDateTime(o.at)}) </span>)}
          </p>
        )}
        <label className="checkbox"><input type="checkbox" checked={confirmed} onChange={(e) => onConfirm(e.target.checked)} /><span>راجعت التحذير، وعايز أكمّل</span></label>
      </div>
    </div>
  );
}

/** «طلب جديد»: an order from Instagram, WhatsApp, Facebook or the phone. Made in EasyOrders too. */
export function NewOrderPage() {
  const perms = usePermissions();
  const allowed = perms.can('orders', 'edit') && perms.field('customerPhone');
  const navigate = useNavigate();
  const toast = useToast();
  const fees = useAsync(() => (allowed ? api.get('/admin/shipping-fees') : Promise.resolve({ items: [] })), []);
  const [channel, setChannel] = useState('');
  const [customer, setCustomer] = useState(blankCustomer);
  const [items, setItems] = useState([]);
  const [money, setMoney] = useState({ discount: '', reason: '', payment: 'cod' });
  const [check, setCheck] = useState(null); // { phone, ...answer }
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const live = useLiveProducts(items);
  const feeList = fees.data?.items || [];
  const sums = sumsOf({ items, government: customer.government, discount: money.discount }, { products: live.products, fees: feeList });

  const phone = useDebouncedValue(customer.phone);
  useEffect(() => {
    if (!allowed || !isMobile(phone)) return undefined;
    let current = true;
    api.post('/admin/orders/customer-check', { phone }).then((res) => { if (current) { setCheck({ phone, ...res }); setConfirmed(false); } }).catch(() => {});
    return () => { current = false; };
  }, [phone, allowed]);
  const warning = check?.phone === customer.phone ? check : null;

  const problem = () => {
    if (!channel) return 'اختار المصدر';
    if (customer.name.trim().length < 2) return 'اكتب اسم العميل';
    if (!isMobile(customer.phone)) return 'اكتب رقم موبايل صحيح (11 رقم)';
    if (customer.alternativePhone.trim() && !isMobile(customer.alternativePhone)) return 'التليفون التاني مش صحيح';
    if (!customer.government) return 'اختار المحافظة';
    if (customer.address.trim().length < 5) return 'اكتب العنوان';
    if (!items.length) return 'ضيف منتج';
    if (Number(money.discount) > 0 && !money.reason.trim()) return 'اكتب سبب الخصم';
    if (warning && (warning.blacklisted || warning.open.length) && !confirmed) return 'راجع تحذير العميل وعلّم عليه الأول';
    return '';
  };

  const [save, saving] = useAction(async () => {
    const wrong = problem();
    setError(wrong);
    if (wrong) return;
    try {
      const res = await api.post('/admin/orders', {
        key, channel, customer, items, payment: money.payment, confirmWarnings: confirmed,
        ...(Number(money.discount) > 0 ? { manualDiscount: { amount: money.discount, reason: money.reason.trim() } } : {}),
      });
      if (res.state === 'failed') {
        setKey(crypto.randomUUID());
        setError(`الطلب ما اتعملش. ${res.error || ''}`);
      } else if (res.state === 'done') {
        toast.success(`اتعمل الطلب ${res.number}`);
        navigate(`/admin/orders/${res.orderId}`, { replace: true });
      } else setWaiting(true);
    } catch (err) {
      if (err.code === 'CUSTOMER_WARNING') { setCheck({ phone: customer.phone, ...err.details }); setConfirmed(false); }
      setError(err.details?.[0]?.message || err.message);
    }
  });

  if (!allowed) return <Navigate to="/admin/orders" replace />;
  if (waiting) {
    return (
      <>
        <PageHeader back="/admin/orders" title="طلب جديد" />
        <Card>
          <div className="alert alert--warning" role="status"><span><strong>ايزي اوردرز لسه ما ردش.</strong> الطلب هيظهر لوحده في «الطلبات» خلال دقايق. ماتكتبوش تاني عشان ما يتكررش.</span></div>
          <Link className="btn btn--primary" to="/admin/orders">افتح الطلبات</Link>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader back="/admin/orders" title="طلب جديد" subtitle="لطلبات انستجرام وواتساب وفيسبوك والتليفون. بيتعمل في ايزي اوردرز كمان." />
      {fees.error ? <ErrorState error={fees.error} onRetry={fees.reload} /> : !fees.data ? <LoadingState /> : (
        <div className="order-form">
          <div className="order-form__main">
            <Card title="المصدر">
              <div className="btn-row" role="group" aria-label="المصدر">
                {Object.entries(CHANNELS).map(([k, t]) => <Button key={k} aria-pressed={channel === k} className={channel === k ? 'is-picked' : ''} variant="secondary" onClick={() => setChannel(k)}>{t}</Button>)}
              </div>
            </Card>
            <Card title="العميل والعنوان">
              <CustomerFields value={customer} onChange={setCustomer} fees={feeList} />
              <CustomerWarning check={warning} confirmed={confirmed} onConfirm={setConfirmed} />
            </Card>
            <Card title="المنتجات"><ProductLines items={items} onChange={setItems} live={live} /></Card>
            <Card title="الخصم والدفع"><MoneyFields value={money} onChange={setMoney} isAdmin={perms.isAdmin} payment="cod" /></Card>
          </div>
          <aside className="order-form__side">
            <Card title="الملخص">
              <SumBox sums={sums} government={customer.government} />
              {error && <div className="alert alert--danger" role="alert">{error}</div>}
              <Button className="btn--block" size="lg" loading={saving} onClick={save}>حفظ الطلب</Button>
            </Card>
          </aside>
        </div>
      )}
    </>
  );
}
