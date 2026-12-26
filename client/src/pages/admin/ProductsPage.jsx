import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ErrorState, LoadingState } from '../../components/States.jsx';
import { Badge, Card, Field, PageHeader } from '../../components/ui.jsx';
import { usePermissions } from '../../features/auth/permissions.js';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { formatMoney } from '../../utils/format.js';

const SHOWS = [
  ['all', 'الكل', () => true],
  ['shown', 'ظاهر', (p) => !p.hidden],
  ['hidden', 'مخفي', (p) => p.hidden],
];

/** Phase 5: the products of the store, hidden ones included. */
export function ProductsPage() {
  const canEdit = usePermissions().can('products', 'edit');
  const { data, error, reload } = useAsync(() => api.get('/admin/products'), []);
  const [show, setShow] = useState('all');
  const [text, setText] = useState('');
  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <LoadingState />;

  const fits = SHOWS.find(([k]) => k === show)[2];
  const words = text.trim().toLowerCase();
  const rows = data.items.filter((p) => fits(p) && (!words || `${p.name} ${p.sku}`.toLowerCase().includes(words)));
  return (
    <>
      <PageHeader title="المنتجات" subtitle="من ايزي اوردرز. افتح المنتج عشان تعدّل اسمه أو سعره أو مقاساته، أو تخفيه من الموقع." actions={canEdit && <Link className="btn btn--primary" to="/admin/products/new">منتج جديد</Link>} />
      <div className="stock-filter" role="group" aria-label="عرض">
        {SHOWS.map(([key, label, test]) => (
          <button key={key} type="button" aria-pressed={show === key} onClick={() => setShow(key)}>{label} ({data.items.filter(test).length})</button>
        ))}
      </div>
      <Card>
        <Field label="بحث بالاسم أو الكود">{(id) => <input id={id} className="input" type="search" value={text} onChange={(e) => setText(e.target.value)} />}</Field>
        {!data.hiddenKnown && <div className="alert alert--warning">مش قادرين نقرا المنتجات المخفية من ايزي اوردرز دلوقتي. اللي اتخفى من هنا بس هو اللي ظاهر.</div>}
        {!rows.length && <p className="muted">مفيش منتجات هنا.</p>}
        <ul className="product-list">
          {rows.map((p) => (
            <li key={p.id}>
              <Link to={`/admin/products/${p.id}`} className="product-row">
                {p.image ? <img src={p.image} alt="" width="56" height="56" loading="lazy" /> : <span className="product-row__blank" aria-hidden="true" />}
                <span className="product-row__name"><strong>{p.name}</strong><small className="muted" dir="ltr">{p.sku}</small></span>
                {p.hidden && <Badge tone="warning">مخفي</Badge>}
                <span className="product-row__price">{p.sale ? <><s className="muted">{formatMoney(p.price)}</s> {formatMoney(p.sale)}</> : formatMoney(p.price)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
