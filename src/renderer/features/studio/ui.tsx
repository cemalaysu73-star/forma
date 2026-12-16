// Small controls shared by Studio panels.

/** A range input with a drawn track and fill (no gradients); fully keyboard operable. */
export function Range({
  value, min, max, step, label, onChange,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  label: string;
  onChange: (v: number) => void;
}) {
  const p = max > min ? (value - min) / (max - min) : 0;
  return (
    <span className="st-range" style={{ ['--p' as string]: String(p) }}>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} />
    </span>
  );
}
