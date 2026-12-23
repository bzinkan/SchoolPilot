import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import api from '../../shared/utils/api';
import { SEAT_INVOICES_QUERY_KEY, yearlyOrderText } from '../../shared/utils/seatNotice';

const APPS = [['CLASSPILOT', 'ClassPilot'], ['PASSPILOT', 'PassPilot'], ['GOPILOT', 'GoPilot']];

function sourceText(order) {
  const date = new Date(order.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return order.source === 'super_admin' ? `Confirmed by hand ${date}.` : `From the yearly invoice paid ${date}.`;
}

function OrderForm({ school, onSaved, onCancel }) {
  const queryClient = useQueryClient();
  const order = school.yearlyOrder;
  const [apps, setApps] = useState(order?.products.length ? order.products : school.products);
  const [students, setStudents] = useState(String(school.maxLicenses ?? ''));
  // Never guessed: an order that does not say has to be answered.
  const [afterHours, setAfterHours] = useState(order?.afterHours ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const studentCount = Number(students);
  const ready = apps.length > 0 && Number.isInteger(studentCount) && studentCount > 0 && afterHours !== null;

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await api.put(`/super-admin/seat-invoices/yearly-orders/${school.id}`, {
        products: apps, studentCount, afterHours, seenOrderId: order?.id ?? null, seenSeats: school.maxLicenses ?? null,
      });
      // Unsent invoices were priced again with it.
      await queryClient.invalidateQueries({ queryKey: [SEAT_INVOICES_QUERY_KEY] });
      onSaved();
    } catch (caught) {
      setError(caught.response?.data?.error || 'That did not work. Try again.');
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="mt-4 space-y-4 text-sm text-slate-700">
      <fieldset disabled={saving}>
        <legend className="text-xs text-slate-500">Apps it bought, live or not</legend>
        <div className="mt-1 flex flex-wrap gap-4">
          {APPS.map(([key, label]) => (
            <label key={key} className="flex items-center gap-2">
              <input type="checkbox" checked={apps.includes(key)}
                onChange={(event) => setApps(event.target.checked ? [...apps, key] : apps.filter((app) => app !== key))} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="block text-xs text-slate-500">
        Students paid for
        <input type="number" min="1" step="1" value={students} disabled={saving} onChange={(event) => setStudents(event.target.value)}
          className="mt-1 block w-32 px-3 py-1.5 border border-slate-300 rounded text-sm text-slate-900 disabled:opacity-60" />
      </label>
      <fieldset disabled={saving}>
        <legend className="text-xs text-slate-500">After-hours monitoring on its yearly invoice</legend>
        <div className="mt-1 flex gap-4">
          {[[true, 'Yes'], [false, 'No']].map(([value, label]) => (
            <label key={label} className="flex items-center gap-2">
              <input type="radio" name="after-hours" checked={afterHours === value} onChange={() => setAfterHours(value)} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <p className="text-xs text-slate-500">
        Saving sets the seats paid for and prices any unsent extra student invoice again. Nothing is sent.
      </p>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={saving || !ready}
          className="px-3 py-2 bg-slate-900 text-white rounded-lg font-medium hover:bg-slate-800 disabled:opacity-50">
          {saving ? 'Saving...' : 'Save order'}
        </button>
        {onCancel && <button type="button" onClick={onCancel} disabled={saving}
          className="px-3 py-2 border border-slate-300 rounded-lg font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancel</button>}
      </div>
    </form>
  );
}

/** What a paying school bought for the year: it prices the school's extra students. */
export default function YearlyOrder({ school, onSaved }) {
  const [editing, setEditing] = useState(false);
  const order = school.yearlyOrder;
  if (!school.seats?.hasRecordedPayment) return null;
  const confirmed = order?.confirmed === true;
  return (
    <section className="bg-white rounded-xl border border-slate-200 p-6 mb-6" data-testid="yearly-order">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold text-slate-900">Yearly order</h2>
        {confirmed && !editing && (
          <button type="button" onClick={() => setEditing(true)} className="text-sm text-blue-600 hover:text-blue-700">Correct it</button>
        )}
      </div>
      {confirmed
        ? <p className="mt-2 text-sm text-slate-600">{yearlyOrderText(order, school.maxLicenses)} {sourceText(order)}</p>
        : <p className="mt-2 text-sm text-amber-700">
            Check this school&apos;s last yearly invoice and confirm what it bought. Until then it gets no notice and no invoice for extra students.
          </p>}
      {(editing || !confirmed) && (
        // A saved or reloaded order starts from its own values again.
        <OrderForm key={`${order?.id}:${school.maxLicenses}`} school={school}
          onSaved={() => { setEditing(false); onSaved(); }} onCancel={confirmed ? () => setEditing(false) : null} />
      )}
    </section>
  );
}
