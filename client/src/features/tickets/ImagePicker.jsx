import { useEffect, useMemo, useRef } from 'react';
import { Button } from '../../components/ui.jsx';
import { MAX_FILES } from './imageCompress.js';

/** Choose up to three pictures; thumbnails with a remove button. Compression happens when the message is sent. */
export function ImagePicker({ files, onChange, disabled }) {
  const input = useRef(null);
  const previews = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => previews.forEach((u) => URL.revokeObjectURL(u)), [previews]);

  const add = (e) => {
    const picked = [...e.target.files].filter((f) => f.type.startsWith('image/'));
    e.target.value = '';
    onChange([...files, ...picked].slice(0, MAX_FILES));
  };

  return (
    <div className="picker">
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={add} />
      <Button variant="secondary" size="sm" disabled={disabled || files.length >= MAX_FILES} onClick={() => input.current?.click()}>
        إرفاق صور ({files.length}/{MAX_FILES})
      </Button>
      {files.map((f, i) => (
        <span key={`${f.name}-${i}`} className="picker__thumb">
          <img src={previews[i]} alt={f.name} />
          <button type="button" aria-label="إزالة الصورة" onClick={() => onChange(files.filter((_, j) => j !== i))}>×</button>
        </span>
      ))}
    </div>
  );
}
