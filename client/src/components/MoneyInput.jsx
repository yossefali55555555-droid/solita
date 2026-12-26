import { toAsciiDigits } from '../utils/format.js';

/** An amount in pounds: Arabic digits become English ones, everything else is dropped. */
export function MoneyInput({ id, value, onChange }) {
  return (
    <input
      id={id}
      className="input"
      dir="ltr"
      inputMode="decimal"
      placeholder="0.00"
      value={value}
      onChange={(e) => onChange(toAsciiDigits(e.target.value).replace(/[^\d.]/g, ''))}
    />
  );
}
