import { useEffect, useRef, useState } from 'react';
import { api } from '../../services/api.js';
import { compressToWebp } from '../../features/tickets/imageCompress.js';
import { formatMoney } from '../../utils/format.js';
import { AMOUNT_PENDING, PARTIAL_REASONS, PHOTO_REASONS, emptyPartial } from './partialDelivery.js';

/**
 * Feature 2-2: «العميل رجّع جزء» inside the delivery form. The courier picks the
 * parcels handed back and the reason; the server works out the new amount (it
 * knows the coupon). A defect or a wrong item needs a photo taken there and then.
 *
 * value = { on, parcels: number[], reason, note, photoId }
 * onAmount(amount) tells the form what to collect: the new amount, null (the
 * whole order) or AMOUNT_PENDING (not known yet, so the old amount is never left there).
 */

export function PartialDeliveryFields({ order, value, onChange, onAmount, photosEnabled }) {
  const parcels = order.parcels || [];
  // The server's answer for one choice of parcels; shown only while that choice is still the current one.
  const [result, setResult] = useState({ key: '', preview: null, error: '' });
  const [photo, setPhoto] = useState({ busy: false, error: '', name: '' });
  const [attempt, setAttempt] = useState(0); // «حاول تاني»
  const fileRef = useRef(null);
  const key = value.on ? value.parcels.join(',') : '';
  const preview = result.key === key ? result.preview : null;
  const previewError = result.key === key ? result.error : '';

  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    api
      .get(`/courier/orders/${order._id}/partial-preview`, { parcels: key })
      .then((res) => {
        if (!live) return;
        setResult({ key, preview: res, error: '' });
        onAmount(res.expectedAfter);
      })
      .catch((err) => {
        if (!live) return;
        setResult({ key, preview: null, error: err.message });
      });
    return () => {
      live = false;
    };
    // onAmount is a state setter from the parent form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, order._id, attempt]);

  if (parcels.length < 2) return null;
  const set = (patch) => {
    const next = { ...value, ...patch };
    if (!next.on || !next.parcels.length) onAmount(null);
    onChange(next);
  };
  const toggle = (n) => {
    onAmount(AMOUNT_PENDING); // set() puts it back to the whole order when nothing is ticked
    set({ parcels: value.parcels.includes(n) ? value.parcels.filter((x) => x !== n) : [...value.parcels, n].sort((a, b) => a - b) });
  };
  const retry = () => {
    setResult({ key: '', preview: null, error: '' });
    setAttempt((a) => a + 1);
  };

  async function takePhoto(file) {
    if (!file) return;
    setPhoto({ busy: true, error: '', name: '' });
    try {
      const blob = await compressToWebp(file);
      const res = await api.upload(`/courier/orders/${order._id}/photos`, blob);
      set({ photoId: res.id });
      setPhoto({ busy: false, error: '', name: 'تم رفع الصورة' });
    } catch (err) {
      setPhoto({ busy: false, error: err.message, name: '' });
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  return (
    <div className="partial-box">
      <label className="checkbox">
        <input type="checkbox" checked={value.on} onChange={(e) => {
            onAmount(null);
            onChange({ ...emptyPartial(), on: e.target.checked });
          }} />
        <span>العميل رجّع جزء من الطلب</span>
      </label>
      {value.on && (
        <>
          <fieldset className="radio-list">
            <legend>الطرود اللي رجعت معاك</legend>
            {parcels.map((p) => (
              <label key={p.n} className="checkbox">
                <input type="checkbox" checked={value.parcels.includes(p.n)} onChange={() => toggle(p.n)} />
                <span>
                  <span className="mono" dir="ltr">{p.n}/{parcels.length}</span> — {p.content}
                </span>
              </label>
            ))}
          </fieldset>
          {key && !preview && !previewError && <p className="muted small" role="status">بيحسب المبلغ الجديد…</p>}
          {previewError && (
            <p className="form-error" role="alert">
              المبلغ الجديد ماتحسبش: {previewError}{' '}
              <button type="button" className="link" onClick={retry}>حاول تاني</button>
            </p>
          )}
          {preview && (
            <div className="alert alert--info">
              {preview.prepaid ? (
                <p>الطلب مدفوع أونلاين: مفيش تحصيل. الإدارة هترد للعميل {formatMoney(preview.value)}.</p>
              ) : (
                <p>
                  المبلغ الجديد: <strong>{formatMoney(preview.expectedAfter)}</strong>{' '}
                  <span className="muted small">(بدل {formatMoney(preview.expectedBefore)}، اتشال {formatMoney(preview.value)})</span>
                </p>
              )}
            </div>
          )}
          <fieldset className="radio-list">
            <legend>سبب الرجوع</legend>
            {Object.entries(PARTIAL_REASONS).map(([k, text]) => (
              <label key={k} className="radio">
                <input type="radio" name="partial-reason" checked={value.reason === k} onChange={() => set({ reason: k })} />
                <span>{text}</span>
              </label>
            ))}
          </fieldset>
          {PHOTO_REASONS.includes(value.reason) && (
            <div className="partial-photo">
              {photosEnabled ? (
                <>
                  <p className="small">{value.reason === 'wrong_item' ? 'صوّر المنتج اللي وصل غلط دلوقتي (إجباري).' : 'صوّر العيب دلوقتي (إجباري).'}</p>
                  <input ref={fileRef} type="file" accept="image/*" capture="environment" disabled={photo.busy} onChange={(e) => takePhoto(e.target.files?.[0])} />
                  {photo.busy && <p className="muted small">بيرفع الصورة…</p>}
                  {photo.name && value.photoId && <p className="text-success small">{photo.name}</p>}
                  {photo.error && <p className="form-error" role="alert">{photo.error}</p>}
                </>
              ) : (
                <div className="alert alert--warning">الصور مش متاحة دلوقتي. كلّم الإدارة قبل ما تمشي من عند العميل.</div>
              )}
            </div>
          )}
          {value.reason === 'other' && (
            <label className="field">
              <span className="field__label">اكتب السبب (مطلوب)</span>
              <textarea className="input" rows={2} maxLength={500} value={value.note} onChange={(e) => set({ note: e.target.value })} />
            </label>
          )}
        </>
      )}
    </div>
  );
}
