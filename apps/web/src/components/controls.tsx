export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? "on" : ""} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A switch. `label` is the text beside it (often "On" or "Off"); `name` is what it switches, for a screen reader, when
 * the label doesn't say it. Without `name`, the label is the switch's name.
 */
export function Toggle({ checked, onChange, label, describedBy, name }: { checked: boolean; onChange: (v: boolean) => void; label: string; describedBy?: string; name?: string }) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" checked={checked} aria-label={name} aria-describedby={describedBy} onChange={(e) => onChange(e.target.checked)} />
      <span className="track" aria-hidden="true" />
      <span>{label}</span>
    </label>
  );
}
