/** Five stars to press, and the ready reasons under them (several at once). */
export function StarPicker({ value, onChange, label = 'عدد النجوم' }) {
  return (
    <div className="stars-pick" role="group" aria-label={label}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" className={n <= value ? 'is-on' : ''} aria-label={`${n} من 5`} aria-pressed={n === value} onClick={() => onChange(n)}>★</button>
      ))}
    </div>
  );
}

export function ReasonPicker({ options, value, onChange, label }) {
  const toggle = (r) => onChange(value.includes(r) ? value.filter((x) => x !== r) : [...value, r]);
  return (
    <div className="chips-pick" role="group" aria-label={label}>
      {Object.entries(options).map(([r, text]) => (
        <button key={r} type="button" className={value.includes(r) ? 'is-on' : ''} aria-pressed={value.includes(r)} onClick={() => toggle(r)}>{text}</button>
      ))}
    </div>
  );
}
