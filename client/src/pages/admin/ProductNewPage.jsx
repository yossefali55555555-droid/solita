import { useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { Button, Card, Field, PageHeader } from '../../components/ui.jsx';
import { usePermissions } from '../../features/auth/permissions.js';
import { compressToWebp } from '../../features/tickets/imageCompress.js';
import { useAction, useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { isValidMoneyInput, toAsciiDigits } from '../../utils/format.js';

const MAX_IMAGES = 6;
const START_SIZES = ['41', '42', '43', '44', '45'].map((size) => ({ size, quantity: '0' }));
const amountOk = (v) => isValidMoneyInput(v) && Number(v) > 0;
const slugFrom = (sku) => sku.trim().replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Phase 5: a new product. It is made hidden, and shown later from its own page. */
export function ProductNewPage() {
  const canEdit = usePermissions().can('products', 'edit');
  const { data, error, reload } = useAsync(() => (canEdit ? api.get('/admin/products/options') : Promise.resolve(null)), []);
  if (!canEdit) return <Navigate to="/admin/products" replace />;
  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <LoadingState />;
  return <NewForm options={data} />;
}

function NewForm({ options }) {
  const toast = useToast();
  const navigate = useNavigate();
  // One key for this form: a second press after a lost answer finds the same product, not a new one.
  const [key] = useState(() => crypto.randomUUID());
  const [f, setF] = useState({ name: '', sku: '', slug: null, price: '', sale: '', cost: '', metaDescription: '', description: '', quantity: '0' });
  const [categories, setCategories] = useState([]);
  const [images, setImages] = useState([]); // { id, url }, the first is the main one
  const [sized, setSized] = useState(true);
  const [sizes, setSizes] = useState(START_SIZES);
  const [size, setSize] = useState('');
  const [tried, setTried] = useState(false);
  const [stuck, setStuck] = useState(''); // nobody knows whether it was made: no second press
  const picker = useRef(null);

  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const digits = (k) => (e) => setF({ ...f, [k]: toAsciiDigits(e.target.value).replace(/[^\d.]/g, '') });
  const slug = f.slug ?? slugFrom(f.sku);
  const unitsOk = (q) => /^\d{1,3}$/.test(q) && Number(q) <= 500;

  const wrong = {
    name: f.name.trim().length < 3 && 'اكتب اسم المنتج',
    sku: !/^[A-Za-z0-9._-]+$/.test(f.sku.trim()) && 'حروف إنجليزي وأرقام ونقطة وشرطة بس',
    slug: !/^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/.test(slug) && 'حروف إنجليزي وأرقام وشرطة بس',
    price: !amountOk(f.price) && 'اكتب السعر',
    sale: f.sale !== '' && (!amountOk(f.sale) || Number(f.sale) >= Number(f.price)) && 'لازم يكون أقل من السعر',
    cost: f.cost !== '' && !amountOk(f.cost) && 'اكتب رقم صحيح',
    images: !images.length && 'لازم صورة واحدة على الأقل',
    sizes: sized && !sizes.length && 'ضيف مقاس واحد على الأقل',
    units: (sized ? sizes.some((s) => !unitsOk(s.quantity)) : !unitsOk(f.quantity)) && 'الكمية رقم من 0 لـ 500',
  };
  const bad = Object.values(wrong).some(Boolean);
  const say = (k) => (tried && wrong[k]) || null;

  const typed = toAsciiDigits(size).trim();
  const exists = sizes.some((s) => s.size === typed);

  const [upload, uploading] = useAction(async (files) => {
    try {
      let room = MAX_IMAGES - images.length;
      if (files.length > room) toast.error(`آخرك ${MAX_IMAGES} صور`);
      for (const file of files.slice(0, room)) {
        const saved = await api.upload('/admin/products/images', await compressToWebp(file));
        setImages((now) => [...now, saved]);
        room -= 1;
      }
    } catch (err) {
      toast.error(err.message);
    }
  });

  const [save, saving] = useAction(async () => {
    setTried(true);
    if (bad) return toast.error('فيه خانات ناقصة أو غلط');
    try {
      const res = await api.post('/admin/products', {
        key, name: f.name.trim(), slug, sku: f.sku.trim(), price: f.price, sale: f.sale || null, cost: f.cost || null,
        description: f.description, metaDescription: f.metaDescription, categories, images: images.map((i) => i.id),
        sizes: sized ? sizes.map((s) => ({ size: s.size, quantity: Number(s.quantity) })) : [], quantity: sized ? 0 : Number(f.quantity),
      });
      if (res.status !== 'done') return setStuck(res.problemText);
      if (res.problemText) toast.error(res.problemText);
      else toast.success('المنتج اتعمل وهو مخفي. شوفه على الموقع، وبعدها أظهره');
      navigate(`/admin/products/${res.product.id}`, { replace: true });
    } catch (err) {
      toast.error(err.details?.[0]?.message || err.message);
    }
  });

  return (
    <>
      <PageHeader back="/admin/products" title="منتج جديد" subtitle="بيتعمل مخفي على ايزي اوردرز. تشوفه الأول، وبعدها تظهره بنفسك." />
      <Card title="الصور">
        {!options.images && <div className="alert alert--warning">رفع الصور مش متاح دلوقتي، ومن غير صورة ايزي اوردرز بيرفض المنتج.</div>}
        <div className="product-images">
          {images.map((img, i) => (
            <figure key={img.id}>
              <img src={img.url} alt={`صورة ${i + 1}`} />
              <figcaption>
                {i === 0 ? <strong>الرئيسية</strong> : <Button size="sm" variant="secondary" onClick={() => setImages([img, ...images.filter((x) => x !== img)])}>خليها الرئيسية</Button>}
                <Button size="sm" variant="secondary" onClick={() => setImages(images.filter((x) => x !== img))}>شيل</Button>
              </figcaption>
            </figure>
          ))}
        </div>
        <input ref={picker} type="file" accept="image/*" multiple hidden aria-label="صور المنتج" onChange={(e) => { const files = [...e.target.files]; e.target.value = ''; upload(files); }} />
        <Button variant="secondary" loading={uploading} disabled={!options.images || images.length >= MAX_IMAGES} onClick={() => picker.current.click()}>ارفع صور</Button>
        {say('images') && <p className="field__error" role="alert">{wrong.images}</p>}
      </Card>
      <Card title="البيانات">
        <div className="form-grid product-fields">
          <div className="form-grid__wide"><Field label="الاسم" required error={say('name')}>{(id) => <input id={id} className="input" maxLength={200} value={f.name} onChange={set('name')} />}</Field></div>
          <Field label="كود المنتج (SKU)" required error={say('sku')} hint="ابدأه زي باقي ألوان الموديل، عشان صفحة المقاسات تعرفه">{(id) => <input id={id} className="input" dir="ltr" maxLength={100} value={f.sku} onChange={set('sku')} />}</Field>
          <Field label="لينك المنتج" required error={say('slug')} hint="آخر جزء في اللينك، ومش بيتغيّر من هنا بعد كده">{(id) => <input id={id} className="input" dir="ltr" maxLength={100} value={slug} onChange={(e) => setF({ ...f, slug: e.target.value })} />}</Field>
          <Field label="السعر (ج.م)" required error={say('price')}>{(id) => <input id={id} className="input" dir="ltr" inputMode="decimal" value={f.price} onChange={digits('price')} />}</Field>
          <Field label="سعر العرض (ج.م)" error={say('sale')} hint="سيبه فاضي لو مفيش عرض">{(id) => <input id={id} className="input" dir="ltr" inputMode="decimal" value={f.sale} onChange={digits('sale')} />}</Field>
          <Field label="التكلفة (ج.م)" error={say('cost')} hint="بتتحفظ في ايزي اوردرز ومش بتظهر للعميل">{(id) => <input id={id} className="input" dir="ltr" inputMode="decimal" value={f.cost} onChange={digits('cost')} />}</Field>
          <div className="form-grid__wide"><Field label="وصف جوجل" hint={`سطرين بيظهروا في نتايج البحث (${f.metaDescription.length} من 300)`}>{(id) => <textarea id={id} className="input" rows={2} maxLength={300} value={f.metaDescription} onChange={set('metaDescription')} />}</Field></div>
          <div className="form-grid__wide"><Field label="وصف المنتج" hint="ممكن تسيبه فاضي">{(id) => <textarea id={id} className="input" rows={3} maxLength={5000} value={f.description} onChange={set('description')} />}</Field></div>
        </div>
        <p className="field__label">الأقسام</p>
        <div className="stock-filter" role="group" aria-label="الأقسام">
          {options.categories.map((c) => (
            <button key={c.id} type="button" aria-pressed={categories.includes(c.id)} onClick={() => setCategories(categories.includes(c.id) ? categories.filter((x) => x !== c.id) : [...categories, c.id])}>{c.name}</button>
          ))}
        </div>
        {!categories.length && <p className="muted small">من غير قسم، المنتج مش هيظهر في صفحات الأقسام.</p>}
      </Card>
      <Card title="المقاسات والكميات">
        <div className="stock-filter" role="group" aria-label="نوع المنتج">
          <button type="button" aria-pressed={sized} onClick={() => setSized(true)}>ليه مقاسات</button>
          <button type="button" aria-pressed={!sized} onClick={() => setSized(false)}>من غير مقاسات</button>
        </div>
        {sized ? (
          <>
            <ul className="fee-list">
              {sizes.map((s) => (
                <li key={s.size}>
                  <label htmlFor={`size-${s.size}`}>مقاس {s.size}</label>
                  <span className="product-units">
                    <input id={`size-${s.size}`} className="input" dir="ltr" inputMode="numeric" value={s.quantity} onChange={(e) => setSizes(sizes.map((x) => (x === s ? { ...s, quantity: toAsciiDigits(e.target.value).replace(/\D/g, '') } : x)))} />
                    <Button size="sm" variant="secondary" aria-label={`شيل مقاس ${s.size}`} onClick={() => setSizes(sizes.filter((x) => x !== s))}>شيل</Button>
                  </span>
                </li>
              ))}
            </ul>
            <form className="product-size" onSubmit={(e) => { e.preventDefault(); if (!typed || exists) return; setSizes([...sizes, { size: typed, quantity: '0' }].sort((a, b) => Number.parseFloat(a.size) - Number.parseFloat(b.size) || 0)); setSize(''); }}>
              <Field label="مقاس تاني" error={exists ? 'المقاس موجود فعلًا' : null}>{(id) => <input id={id} className="input" dir="ltr" maxLength={20} value={size} onChange={(e) => setSize(e.target.value)} />}</Field>
              <Button type="submit" variant="secondary" disabled={!typed || exists}>ضيف المقاس</Button>
            </form>
          </>
        ) : (
          <div className="product-size"><Field label="الكمية">{(id) => <input id={id} className="input" dir="ltr" inputMode="numeric" value={f.quantity} onChange={(e) => setF({ ...f, quantity: toAsciiDigits(e.target.value).replace(/\D/g, '') })} />}</Field></div>
        )}
        {(say('sizes') || say('units')) && <p className="field__error" role="alert">{wrong.sizes || wrong.units}</p>}
      </Card>
      {stuck && <div className="alert alert--danger" role="alert">{stuck}</div>}
      <div className="product-actions"><Button loading={saving} disabled={uploading || Boolean(stuck)} onClick={save}>اعمل المنتج (مخفي)</Button></div>
    </>
  );
}
