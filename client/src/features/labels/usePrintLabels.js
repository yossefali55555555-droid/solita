import { useEffect, useState } from 'react';

/** [labels, print]: put the sheets in the DOM, open the print window, then drop them. Render <PrintPortal labels={labels} />. */
export function usePrintLabels() {
  const [labels, setLabels] = useState(null);
  useEffect(() => {
    if (!labels) return undefined;
    const done = () => setLabels(null);
    window.addEventListener('afterprint', done, { once: true });
    const t = setTimeout(() => window.print(), 300);
    return () => {
      clearTimeout(t);
      window.removeEventListener('afterprint', done);
    };
  }, [labels]);
  return [labels, setLabels];
}
