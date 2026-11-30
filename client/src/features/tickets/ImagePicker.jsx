import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/ui.jsx';
import { MAX_FILES, imagesFrom } from './imageCompress.js';

/**
 * Choose up to three pictures: with the button, by pasting (Ctrl+V on the text box or anywhere inside),
 * or by dragging them onto the area. `children` (usually the text box) sit inside the drop area.
 * Thumbnails have a remove button. Shrinking happens when the message is sent.
 */
export function ImagePicker({ files, onChange, disabled, children }) {
  const input = useRef(null);
  const [over, setOver] = useState(false);
  const [full, setFull] = useState(false); // tried to add more than the limit
  const previews = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => previews.forEach((u) => URL.revokeObjectURL(u)), [previews]);

  const add = (picked) => {
    if (disabled || !picked.length) return;
    // Never drop a picture silently: say so when the limit is reached.
    setFull(files.length + picked.length > MAX_FILES);
    onChange([...files, ...picked].slice(0, MAX_FILES));
  };

  const onPaste = (e) => {
    const picked = imagesFrom(e.clipboardData);
    if (!picked.length) return; // plain text paste: leave it alone
    e.preventDefault();
    add(picked);
  };
  const onDrop = (e) => {
    setOver(false);
    const picked = imagesFrom(e.dataTransfer);
    if (!picked.length) return;
    e.preventDefault();
    add(picked);
  };
  const onDragOver = (e) => {
    if (disabled || ![...(e.dataTransfer?.types || [])].includes('Files')) return;
    e.preventDefault();
    setOver(true);
  };

  return (
    <div className={`picker-zone ${over ? 'is-over' : ''}`} onPaste={onPaste} onDragOver={onDragOver} onDragLeave={() => setOver(false)} onDrop={onDrop}>
      {children}
      <div className="picker">
        <input
          ref={input}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            add(imagesFrom({ files: e.target.files }));
            e.target.value = '';
          }}
        />
        <Button variant="secondary" size="sm" disabled={disabled || files.length >= MAX_FILES} onClick={() => input.current?.click()}>
          إرفاق صور ({files.length}/{MAX_FILES})
        </Button>
        <span className="muted picker__hint">أو الصق صورة (Ctrl+V) أو اسحبها وأفلتها هنا</span>
        {files.map((f, i) => (
          <span key={`${f.name}-${i}`} className="picker__thumb">
            <img src={previews[i]} alt={f.name} />
            <button type="button" aria-label="إزالة الصورة" onClick={() => { setFull(false); onChange(files.filter((_, j) => j !== i)); }}>×</button>
          </span>
        ))}
      </div>
      {full && <p className="form-error" role="alert">الحد الأقصى {MAX_FILES} صور في الرسالة الواحدة. أرسلها ثم أضف الباقي في رسالة جديدة.</p>}
    </div>
  );
}
