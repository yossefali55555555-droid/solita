import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { Badge, Button, Card, Field, Modal, PageHeader } from '../../components/ui.jsx';
import { usePermissions } from '../../features/auth/permissions.js';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatMoney, isValidMoneyInput, minorToInput, toAsciiDigits } from '../../utils/format.js';

const toMinor = (text) => Math.round(Number(text) * 100);
const money = (minor) => (minor ? formatMoney(minor) : 'من غير');

export function ProductEditPage() {
  const { id } = useParams();
  const { data, error, reload } = useAsync(() => api.get(`/admin/products/${id}`), [id]);
  const [round, setRound] = useState(0); // a new form after every save
  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <LoadingState />;
  const again = async () => {
    await reload({ silent: true });
    setRound((n) => n + 1);
  };
  return <ProductForm key={`${id}-${round}`} product={data.product} onSaved={again} />;
}

function ProductForm({ product: p, onSaved }) {
  const canEdit = usePermissions().can('products', 'edit');
  const [name, setName] = useState(p.name);
  const [price, setPrice] = useState(minorToInput(p.price));
  const [sale, setSale] = useState(p.sale ? minorToInput(p.sale) : '');
  const [sku, setSku] = useState(p.sku);
  const [sizes, setSizes] = useState([]);
  const [size, setSize] = useState('');
  const [review, setReview] = useState(null); // the changes in the window, or null

  const digits = (set) => (e) => set(toAsciiDigits(e.target.value).replace(/[^\d.]/g, ''));
  const priceBad = !isValidMoneyInput(price) || !toMinor(price);
  const saleBad = sale !== '' && (!isValidMoneyInput(sale) || !toMinor(sale) || (!priceBad && toMinor(sale) >= toMinor(price)));
  const nameBad = name.trim().length < 3;
  const skuBad = sku.trim() !== p.sku && !/^[A-Za-z0-9._-]+$/.test(sku.trim());

  // Only what is different goes out, each with the value this screen showed.
  const changes = [];
  if (name.trim() !== p.name) changes.push({ field: 'name', label: 'الاسم', to: name.trim(), was: p.name, now: name.trim() });
  if (!priceBad && toMinor(price) !== p.price) changes.push({ field: 'price', label: 'السعر', to: price, was: money(p.price), now: money(toMinor(price)) });
  if (!saleBad && (sale === '' ? null : toMinor(sale)) !== p.sale) changes.push({ field: 'sale', label: 'سعر العرض', to: sale === '' ? null : sale, was: money(p.sale), now: money(sale === '' ? null : toMinor(sale)) });
  if (sku.trim() !== p.sku) changes.push({ field: 'sku', label: 'الكود (SKU)', to: sku.trim(), was: p.sku || 'من غير', now: sku.trim() });
  if (sizes.length) changes.push({ field: 'addSizes', label: 'مقاسات جديدة', to: sizes, was: '—', now: sizes.join('، ') });

  const typed = toAsciiDigits(size).trim();
  const exists = p.sizes.some((s) => s.size === typed) || sizes.includes(typed);
  const addSize = () => {
    setSizes([...sizes, typed]);
    setSize('');
  };
  const toggle = [{ field: 'hidden', label: 'الموقع', to: !p.hidden, was: p.hidden ? 'مخفي' : 'ظاهر', now: p.hidden ? 'ظاهر' : 'مخفي' }];

  return (
    <>
      <PageHeader back="/admin/products" title={p.name} subtitle="التعديل بيتحفظ في ايزي اوردرز وبيظهر على الموقع." actions={p.hidden ? <Badge tone="warning">مخفي من الموقع</Badge> : <Badge tone="success">ظاهر على الموقع</Badge>} />
      <Card>
        <div className="form-grid product-fields">
          <div className="form-grid__wide">
            <Field label="الاسم" required error={nameBad ? 'اكتب اسم المنتج' : null}>{(id) => <input id={id} className="input" maxLength={200} disabled={!canEdit} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          </div>
          <Field label="السعر (ج.م)" required error={priceBad ? 'اكتب سعر صحيح' : null} hint={p.ownPrices ? 'المقاسات ليها أسعار مختلفة، فالسعر يتعدّل من ايزي اوردرز' : null}>
            {(id) => <input id={id} className="input" dir="ltr" inputMode="decimal" disabled={!canEdit || p.ownPrices} value={price} onChange={digits(setPrice)} />}
          </Field>
          <Field label="سعر العرض (ج.م)" error={saleBad ? 'لازم يكون أقل من السعر' : null} hint="سيبه فاضي لو مفيش عرض">
            {(id) => <input id={id} className="input" dir="ltr" inputMode="decimal" disabled={!canEdit || p.ownPrices} value={sale} onChange={digits(setSale)} />}
          </Field>
          <Field label="كود المنتج (SKU)" error={skuBad ? 'حروف إنجليزي وأرقام ونقطة وشرطة بس' : null}>
            {(id) => <input id={id} className="input" dir="ltr" maxLength={100} disabled={!canEdit} value={sku} onChange={(e) => setSku(e.target.value)} />}
          </Field>
        </div>
        {p.sizes.length > 0 && (
          <>
            <p className="field__label">المقاسات</p>
            <div className="stock-sizes">
              {p.sizes.map((s) => <span key={s.variantId} className="stock-size"><b>{s.size}</b><small>{s.left} قطعة</small></span>)}
              {sizes.map((z) => (
                <button key={z} type="button" className="stock-size stock-size--last" onClick={() => setSizes(sizes.filter((x) => x !== z))} aria-label={`شيل المقاس الجديد ${z}`}><b>{z}</b><small>جديد ×</small></button>
              ))}
            </div>
            {canEdit && p.canAddSize && !p.ownPrices && (
              <form className="product-size" onSubmit={(e) => { e.preventDefault(); if (typed && !exists) addSize(); }}>
                <Field label="مقاس جديد" error={exists ? 'المقاس موجود فعلًا' : null} hint="بيتضاف بكمية صفر، وبعدها زوّد الكمية من «المخزون»">
                  {(id) => <input id={id} className="input" dir="ltr" maxLength={20} value={size} onChange={(e) => setSize(e.target.value)} />}
                </Field>
                <Button type="submit" variant="secondary" disabled={!typed || exists}>ضيف المقاس</Button>
              </form>
            )}
          </>
        )}
        {canEdit && (
          <div className="product-actions">
            <Button disabled={!changes.length || nameBad || priceBad || saleBad || skuBad} onClick={() => setReview(changes)}>راجع التغييرات</Button>
            <Button variant="secondary" disabled={changes.length > 0} onClick={() => setReview(toggle)}>{p.hidden ? 'إظهار على الموقع' : 'إخفاء من الموقع'}</Button>
            {changes.length > 0 && <span className="muted small">احفظ التغييرات الأول، وبعدها تقدر {p.hidden ? 'تظهره' : 'تخفيه'}.</span>}
          </div>
        )}
      </Card>
      {p.link && <p><a href={p.link} target="_blank" rel="noreferrer">افتح المنتج على الموقع</a>{p.hidden && <span className="muted small"> (بيفتح باللينك حتى وهو مخفي)</span>}</p>}
      <p className="muted small">الوصف والصور والترتيب بيتعدّلوا من ايزي اوردرز. المسح وشيل مقاس مش موجودين هنا.</p>
      {review && <ReviewModal product={p} changes={review} onClose={() => setReview(null)} onSaved={onSaved} />}
    </>
  );
}

function ReviewModal({ product, changes, onClose, onSaved }) {
  const toast = useToast();
  // One key for this window: a second click after a lost answer finds the same save, not a new one.
  const [key] = useState(() => crypto.randomUUID());
  const has = (f) => changes.some((c) => c.field === f);
  const hiding = has('hidden') && !product.hidden;
  const [save, saving] = useAction(async () => {
    try {
      const body = { key, from: Object.fromEntries(changes.filter((c) => c.field !== 'addSizes').map((c) => [c.field, product[c.field]])), to: Object.fromEntries(changes.map((c) => [c.field, c.to])) };
      const res = await api.post(`/admin/products/${product.id}/save`, body);
      if (res.problemText) toast.error(res.problemText);
      else toast.success(hiding ? 'اتخفى من الموقع' : has('hidden') ? 'ظهر على الموقع' : 'اتحفظ على ايزي اوردرز');
      await onSaved();
    } catch (err) {
      toast.error(err.details?.[0]?.message || err.message);
    }
  });
  return (
    <Modal open title={hiding ? 'إخفاء من الموقع' : 'راجع قبل الحفظ'} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose} disabled={saving}>رجوع</Button><Button onClick={save} loading={saving}>تأكيد</Button></>}>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th></th><th>دلوقتي</th><th>هيبقى</th></tr></thead>
          <tbody>{changes.map((c) => <tr key={c.field}><th scope="row">{c.label}</th><td>{c.was}</td><td><strong>{c.now}</strong></td></tr>)}</tbody>
        </table>
      </div>
      {hiding && <p>المنتج مش هيظهر في صفحات الموقع، وتقدر ترجّعه من هنا في أي وقت. اللي معاه لينك المنتج نفسه ممكن يفضل يفتحه.</p>}
      {has('sku') && <div className="alert alert--warning">رف الصفحة الرئيسية وصفحة المقاسات وصور الكروت بيعرفوا المنتج بالكود ده. لو غيّرته، عدّله في «إعدادات الموقع» و«صفحة المقاسات» كمان.</div>}
      {(has('price') || has('sale')) && <p className="muted small">السعر بيتغيّر لكل المقاسات. الطلبات القديمة زي ما هي.</p>}
    </Modal>
  );
}
