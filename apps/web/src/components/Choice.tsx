// Two kinds of option buttons used across the forms.
/** Buttons where one (or no) option is chosen. Tapping the chosen one clears it. */
export function Choice<T extends string>({ label, options, value, onChange }: {
  label: string; options: readonly { key: T; label: string }[]; value: T | null; onChange: (v: T | null) => void;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.key} type="button" role="radio" aria-checked={value === o.key} className={value === o.key ? 'on' : ''}
          onClick={() => onChange(value === o.key ? null : o.key)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Buttons where any number of options can be on. */
export function Chips({ label, options, value, onChange }: {
  label: string; options: readonly { key: string; label: string }[]; value: string[]; onChange: (v: string[]) => void;
}) {
  return (
    <div className="chips" role="group" aria-label={label}>
      {options.map((o) => {
        const on = value.includes(o.key);
        return (
          <button key={o.key} type="button" aria-pressed={on} className={on ? 'on' : ''}
            onClick={() => onChange(on ? value.filter((k) => k !== o.key) : [...value, o.key])}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
