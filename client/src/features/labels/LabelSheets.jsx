import { createPortal } from 'react-dom';
import logoUrl from '../../assets/solita-logo.svg';
import { formatDateTime, formatMoney } from '../../utils/format.js';
import { QrSvg } from './QrSvg.jsx';
import { SUPPORT_PHONES, labelPages, parcelsWord } from './labelUtils.js';

/** Feature 2-3: E = the new shoe (with what to take back and the money), R = the bag for the old one. */
function ExchangeStrip({ label, parcel }) {
  if (parcel.type === 'R') return <div className="lab__swap">كيس رجوع — يوضع فيه الحذاء القديم</div>;
  return (
    <div className="lab__swap">
      استبدال — استلم الحذاء القديم: {parcel.oldContent}
      {label.parcels.length > 2 && <span className="lab__caption"> (عدد الأحذية في هذا الاستبدال: {label.parcels.length / 2})</span>}
    </div>
  );
}

/** The money is written on one label only, so it is never collected or paid twice. */
function exchangeAmount({ type, amount }) {
  if (type === 'R' || amount === null) return { caption: 'المبلغ', money: '—', strip: 'لا يُحصَّل شيء على هذا الملصق' };
  if (amount > 0) return { caption: 'المبلغ المطلوب تحصيله', money: formatMoney(amount), strip: 'يُحصَّل مرة واحدة فقط' };
  if (amount < 0) return { caption: 'ادفع للعميل', money: formatMoney(-amount), strip: 'المندوب يدفع للعميل — لا يُحصَّل شيء' };
  return { caption: 'المبلغ', money: formatMoney(0), strip: 'لا يُحصَّل شيء' };
}

function Label({ label, parcel }) {
  const swap = Boolean(label.exchangeId);
  const pay = swap
    ? exchangeAmount(parcel)
    : {
        caption: 'المبلغ المطلوب تحصيله',
        money: formatMoney(label.amount),
        strip: label.prepaid ? 'مدفوع مسبقًا — لا يُحصّل شيء' : `إجمالي الطلب (${parcelsWord(label.total)}) — يُحصّل مرة واحدة فقط`,
      };
  return (
    <div className="lab">
      <div className="lab__head">
        <img src={logoUrl} alt="Solita" className="lab__logo" />
        <div className="lab__support">
          <span>خدمة العملاء</span>
          {SUPPORT_PHONES.map((p) => (
            <span key={p} dir="ltr">{p}</span>
          ))}
        </div>
      </div>

      <div className="lab__order">
        <div>
          <span className="lab__caption">رقم الطلب</span>
          <span className="lab__number" dir="ltr">{label.number}</span>
        </div>
        <div className="lab__parcel">
          <span>{swap ? (parcel.type === 'R' ? 'رجوع' : 'استبدال') : 'الطرد'}</span>
          <strong dir={swap ? 'ltr' : undefined}>{swap ? parcel.name : `${parcel.n} من ${label.total}`}</strong>
        </div>
      </div>

      <div className="lab__customer">
        <div><span className="lab__caption">اسم العميل</span> <strong>{label.customer || '—'}</strong></div>
        <div><span className="lab__caption">الهاتف</span> <strong dir="ltr">{label.phone || '—'}</strong></div>
        {label.altPhone && <div><span className="lab__caption">هاتف بديل</span> <strong dir="ltr">{label.altPhone}</strong></div>}
      </div>

      <div className="lab__address">
        <strong>{label.city}{label.area ? ` — ${label.area}` : ''}</strong>
        <div className="lab__address-line">العنوان: {label.address || '—'}</div>
      </div>

      {swap && <ExchangeStrip label={label} parcel={parcel} />}
      <div className="lab__content">{parcel.type === 'R' ? 'الحذاء المُرجَع' : swap ? 'الحذاء الجديد' : 'محتوى الطرد'}: {parcel.content || '—'}</div>

      <div className="lab__pay">
        <div className="lab__amount">
          <span className="lab__caption">{pay.caption}</span>
          <span className="lab__money">{pay.money}</span>
          <span className="lab__strip">{pay.strip}</span>
        </div>
        <div className="lab__qr">
          <QrSvg text={parcel.code} />
          <span dir="ltr">{parcel.code}</span>
        </div>
      </div>

      <div className="lab__note">ملاحظات: {label.note || '—'}</div>

      <div className="lab__foot">
        <span>تاريخ الطباعة: {formatDateTime(label.printedAt)}</span>
        <span>شكرًا لاختياركم سوليتا</span>
      </div>
    </div>
  );
}

export function LabelSheets({ labels }) {
  const pages = labelPages(labels);
  return (
    <div className="label-sheets">
      {pages.map((page, i) => (
        <div className="sheet" key={i}>
          {page.map(({ label, parcel }) => (
            <div className="sheet__cell" key={parcel.code}>
              <Label label={label} parcel={parcel} />
            </div>
          ))}
          {Array.from({ length: 4 - page.length }, (_, k) => (
            <div className="sheet__cell sheet__cell--empty" key={`e${k}`} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Rendered outside the app root so that only the sheets are printed. */
export function PrintPortal({ labels }) {
  if (!labels?.length) return null;
  return createPortal(
    <div className="print-root">
      <LabelSheets labels={labels} />
    </div>,
    document.body,
  );
}
