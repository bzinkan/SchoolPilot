function NumberField({ label, value, onChange, disabled, ...input }) {
  return (
    <label className="block text-xs text-slate-500">
      {label}
      <input type="number" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}
        className="mt-1 block w-full px-3 py-1.5 border border-slate-300 rounded text-sm text-slate-900 disabled:opacity-60" {...input} />
    </label>
  );
}

/** The three numbers an extra-student invoice is made of. */
export default function InvoiceNumbers({ values, onChange, disabled, lowest = 1 }) {
  const set = (field) => (value) => onChange({ ...values, [field]: value });
  return (
    <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
      <NumberField label="Extra students" min={lowest} step="1" value={values.extraStudents} onChange={set('extraStudents')} disabled={disabled} />
      <NumberField label="Months left on the plan" min="1" max="60" step="1" value={values.monthsLeft} onChange={set('monthsLeft')} disabled={disabled} />
      <NumberField label="Added to the yearly price ($)" min={lowest / 100} step="0.01" value={values.yearly} onChange={set('yearly')} disabled={disabled} />
    </div>
  );
}
