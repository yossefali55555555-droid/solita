import { useState } from 'react';
import { useToast } from '../../components/Toast.jsx';
import { Button, Modal } from '../../components/ui.jsx';
import { useAction } from '../../hooks/useAsync.js';
import { downloadFile } from '../../services/api.js';

/** «تصدير إكسل»: the orders the page shows now (all pages), in one Excel file made by the server. */
export function OrderExportModal({ query, total, canSeeCustomers, onClose }) {
  const toast = useToast();
  const [customers, setCustomers] = useState(canSeeCustomers);
  const [run, running] = useAction(async () => {
    const filters = { ...query };
    delete filters.page;
    delete filters.limit;
    try {
      await downloadFile('/admin/orders/export', {
        query: { ...filters, customers: String(customers) },
        filename: `solita-orders-${new Date().toLocaleDateString('en-CA')}.xlsx`,
      });
      toast.success('الملف نزل');
      onClose();
    } catch (err) {
      toast.error(err.message);
    }
  });
  return (
    <Modal
      open
      title="تصدير الطلبات لإكسل"
      onClose={onClose}
      size="sm"
      footer={<><Button variant="secondary" onClick={onClose} disabled={running}>إلغاء</Button><Button onClick={run} loading={running} disabled={!total}>تنزيل الملف</Button></>}
    >
      <p>{total ? <><strong>{total}</strong> طلب حسب الفلاتر المفتوحة عندك (التاريخ، الحالة، المندوب…).</> : 'مفيش طلبات بالفلاتر المفتوحة.'}</p>
      {canSeeCustomers && (
        <label className="checkbox">
          <input type="checkbox" checked={customers} onChange={(e) => setCustomers(e.target.checked)} />
          <span>ومعاهم أسماء وتليفونات وعناوين العملاء</span>
        </label>
      )}
      <p className="muted small">الطلبات التجريبية والممسوحة مش بتنزل إلا لو الفلتر بتاعها مفتوح.</p>
    </Modal>
  );
}
