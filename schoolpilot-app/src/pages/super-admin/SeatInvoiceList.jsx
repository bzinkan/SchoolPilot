import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import api from '../../shared/utils/api';
import { formatCents } from '../../shared/utils/pricing';
import { SEAT_INVOICES_QUERY_KEY as QUERY_KEY, yearlyOrderText } from '../../shared/utils/seatNotice';

const STATUS = {
  prepared: { label: 'Ready to check', style: 'bg-amber-100 text-amber-800' },
  sending: { label: 'Not finished sending', style: 'bg-red-100 text-red-800' },
  sent: { label: 'Sent, not paid yet', style: 'bg-blue-100 text-blue-800' },
  paid: { label: 'Paid', style: 'bg-green-100 text-green-800' },
  discarded: { label: 'Discarded', style: 'bg-slate-100 text-slate-700' },
  void: { label: 'Voided in Stripe', style: 'bg-slate-100 text-slate-700' },
};

const monthLabel = (month) => new Date(`${month}-15T12:00:00Z`)
  .toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dateLabel = (value) => new Date(value)
  .toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const dollars = (cents) => (cents / 100).toFixed(2);

const valuesOf = (invoice) => ({
  extraStudents: String(invoice.extraStudents),
  monthsLeft: invoice.monthsLeft === null ? '' : String(invoice.monthsLeft),
  yearly: dollars(invoice.yearlyCents),
});

/** Only what was changed, as the server takes it; null when a number is not usable. */
function changesFrom(invoice, values) {
  const changes = {};
  const extraStudents = Number(values.extraStudents);
  if (!Number.isInteger(extraStudents) || extraStudents < 1) return null;
  if (extraStudents !== invoice.extraStudents) changes.extraStudents = extraStudents;
  if (values.monthsLeft !== '') {
    const monthsLeft = Number(values.monthsLeft);
    if (!Number.isInteger(monthsLeft) || monthsLeft < 1 || monthsLeft > 60) return null;
    if (monthsLeft !== invoice.monthsLeft) changes.monthsLeft = monthsLeft;
  } else if (invoice.monthsLeft !== null) return null;
  const yearlyCents = Math.round(Number(values.yearly) * 100);
  if (yearlyCents !== invoice.yearlyCents) {
    if (!(yearlyCents >= 1)) return null;
    changes.yearlyCents = yearlyCents;
  }
  return changes;
}

function NumberField({ label, value, onChange, disabled, ...input }) {
  return (
    <label className="block text-xs text-slate-500">
      {label}
      <input type="number" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}
        className="mt-1 block w-full px-3 py-1.5 border border-slate-300 rounded text-sm text-slate-900 disabled:opacity-60" {...input} />
    </label>
  );
}

function PreparedInvoice({ invoice, busy, run }) {
  const [values, setValues] = useState(() => valuesOf(invoice));
  const set = (field) => (value) => setValues((previous) => ({ ...previous, [field]: value }));
  const changes = changesFrom(invoice, values);
  const changed = changes === null || Object.keys(changes).length > 0;
  const current = invoice.current;

  const send = () => {
    const question = `Send this invoice for ${formatCents(invoice.totalCents)} to ${invoice.billingEmail}? The school gets the email right away.`;
    if (window.confirm(question)) run('send', { revision: invoice.revision });
  };
  const discard = () => {
    if (window.confirm('Discard this invoice? Nothing is sent. If the school is still over, its next invoice counts these students.')) {
      run('discard', { revision: invoice.revision });
    }
  };

  return (
    <>
      <p className="mt-2 text-sm text-slate-600">
        {invoice.activeStudents} active students and {invoice.seatsPaid} seats paid for when this was prepared.
        {' '}{invoice.planEndsAt ? `The plan ends ${dateLabel(invoice.planEndsAt)}.` : 'This plan has no end date, so fill in the months left.'}
      </p>
      <p className="mt-1 text-sm text-slate-600">
        The standard price is the yearly price for {invoice.coveredStudents + invoice.extraStudents} students minus the yearly price for {invoice.coveredStudents}.
        {' '}Priced as {yearlyOrderText({ products: invoice.products, afterHours: invoice.includeAfterHours }, invoice.coveredStudents + invoice.extraStudents)}
        {' '}<Link to={`/super-admin/schools/${invoice.schoolId}`} className="text-blue-600 underline">Correct the yearly order</Link> if that is wrong.
      </p>
      {current && current.over !== invoice.extraStudents && (
        <p className="mt-1 text-sm text-amber-700">
          Now: {current.activeStudents} active students, {current.over} over {current.seatsPaid} seats.
        </p>
      )}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <NumberField label="Extra students" min="1" step="1" value={values.extraStudents} onChange={set('extraStudents')} disabled={busy} />
        <NumberField label="Months left on the plan" min="1" max="60" step="1" value={values.monthsLeft} onChange={set('monthsLeft')} disabled={busy} />
        <NumberField label="Added to the yearly price ($)" min="0.01" step="0.01" value={values.yearly} onChange={set('yearly')} disabled={busy} />
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
        <p className="mr-auto text-sm text-slate-600" data-testid="seat-invoice-total">
          {changed ? 'Save your changes to see the new total.'
            : invoice.totalCents === null ? 'No total yet.'
              : <><strong className="text-lg text-slate-900">{formatCents(invoice.totalCents)}</strong>{' '}
                ({formatCents(invoice.yearlyCents)} a year, for {invoice.monthsLeft} {invoice.monthsLeft === 1 ? 'month' : 'months'})</>}
        </p>
        <button type="button" onClick={discard} disabled={busy}
          className="px-3 py-2 border border-slate-300 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">Discard</button>
        {changed
          ? <button type="button" onClick={() => run('save', { revision: invoice.revision, ...changes })} disabled={busy || changes === null}
              className="px-3 py-2 bg-slate-900 text-white rounded-lg text-sm font-medium hover:bg-slate-800 disabled:opacity-50">Save changes</button>
          : <button type="button" onClick={send} disabled={busy || invoice.totalCents === null || !invoice.billingEmail}
              className="px-3 py-2 bg-amber-400 text-slate-900 rounded-lg text-sm font-semibold hover:bg-amber-500 disabled:opacity-50">
              {busy ? 'Working...' : 'Send invoice'}</button>}
      </div>
      {!invoice.billingEmail && <p className="mt-2 text-sm text-red-700">Set a billing email for this school before sending.</p>}
    </>
  );
}

function outcomeText(invoice) {
  if (invoice.status === 'sent') return `Sent ${dateLabel(invoice.sentAt)}. The seats go up by ${invoice.extraStudents} when it is paid.`;
  if (invoice.status === 'paid') {
    return invoice.superseded
      ? `Paid ${dateLabel(invoice.paidAt)}. The yearly invoice had already set the seats, so they did not change.`
      : `Paid ${dateLabel(invoice.paidAt)}. The seats went up by ${invoice.extraStudents}.`;
  }
  if (invoice.status === 'discarded') {
    return invoice.superseded ? 'Closed because the school paid a yearly invoice.' : 'Nothing was sent.';
  }
  if (invoice.status === 'sending') return 'Stripe stopped part of the way. Send again to finish; it never makes a second invoice.';
  return null;
}

function SeatInvoiceCard({ invoice, showSchool, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const status = STATUS[invoice.status];

  const run = async (action, body) => {
    setBusy(true);
    setError(null);
    let failure = null;
    try {
      if (action === 'save') await api.patch(`/super-admin/seat-invoices/${invoice.id}`, body);
      else await api.post(`/super-admin/seat-invoices/${invoice.id}/${action}`, body);
    } catch (caught) {
      failure = caught.response?.data?.error || 'That did not work. Try again.';
    }
    await onChanged(failure === null);
    setError(failure);
    setBusy(false);
  };

  return (
    <li className="bg-white rounded-xl border border-slate-200 p-5" data-testid={`seat-invoice-${invoice.status}`}>
      <div className="flex flex-wrap items-center gap-2">
        {showSchool && <Link to={`/super-admin/schools/${invoice.schoolId}`} className="font-semibold text-slate-900 hover:underline">{invoice.schoolName}</Link>}
        <span className={showSchool ? 'text-sm text-slate-500' : 'font-medium text-slate-900'}>{monthLabel(invoice.billingMonth)}</span>
        <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${status.style}`}>{status.label}</span>
      </div>
      {invoice.status === 'prepared'
        // A saved or reloaded invoice starts from its own numbers again.
        ? <PreparedInvoice key={invoice.revision} invoice={invoice} busy={busy} run={run} />
        : (
          <div className="mt-2 flex flex-wrap items-center gap-3 text-sm text-slate-600">
            <p className="mr-auto">
              {invoice.extraStudents} extra {invoice.extraStudents === 1 ? 'student' : 'students'}
              {invoice.totalCents !== null && `, ${formatCents(invoice.totalCents)}`}. {outcomeText(invoice)}
            </p>
            {invoice.invoiceUrl && <a href={invoice.invoiceUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline">View invoice</a>}
            {invoice.status === 'sent' && <button type="button" disabled={busy} onClick={() => run('check', {})}
              className="px-3 py-1.5 border border-slate-300 rounded-lg font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">Check payment</button>}
            {invoice.status === 'sending' && <button type="button" disabled={busy} onClick={() => run('send', { revision: invoice.revision })}
              className="px-3 py-1.5 bg-amber-400 text-slate-900 rounded-lg font-semibold hover:bg-amber-500 disabled:opacity-50">Send again</button>}
          </div>
        )}
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
    </li>
  );
}

/** Extra-student invoices, for every school or only one. */
export default function SeatInvoiceList({ schoolId, onChanged }) {
  const queryClient = useQueryClient();
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: [QUERY_KEY, schoolId ?? 'all'],
    queryFn: async ({ signal }) => (await api.get('/super-admin/seat-invoices', { params: schoolId ? { schoolId } : {}, signal })).data,
    retry: false,
  });
  // The page around this list reloads only after something really changed, so a
  // failure keeps its message on the card.
  const refresh = async (changed) => {
    await queryClient.invalidateQueries({ queryKey: [QUERY_KEY] });
    if (changed) onChanged?.();
  };

  if (isPending) return <p role="status" className="text-sm text-slate-500">Loading extra student invoices...</p>;
  if (isError) {
    return (
      <p role="alert" className="text-sm text-red-700">
        The extra student invoices could not be loaded.{' '}
        <button type="button" onClick={() => refetch()} className="underline">Try again</button>
      </p>
    );
  }
  const { invoices, toConfirm } = data;
  if (invoices.length === 0 && toConfirm.length === 0) {
    return <p className="text-sm text-slate-500">None yet. One is prepared on the last day of the month when a school&apos;s extra students add to its yearly price.</p>;
  }
  const open = invoices.filter((invoice) => ['prepared', 'sending'].includes(invoice.status));
  const rest = invoices.filter((invoice) => !open.includes(invoice));
  const list = (shown) => (
    <ul className="space-y-4">
      {shown.map((invoice) => <SeatInvoiceCard key={invoice.id} invoice={invoice} showSchool={!schoolId} onChanged={refresh} />)}
    </ul>
  );
  return (
    <div className="space-y-6">
      {toConfirm.length > 0 && <section className="bg-white rounded-xl border border-amber-200 p-5" data-testid="orders-to-confirm">
        <h2 className="font-semibold text-slate-900">Confirm what these schools bought</h2>
        <p className="mt-1 text-sm text-slate-600">
          They have more students than seats, but what they pay for was never recorded. They get no notice and no extra student invoice until you confirm it.
        </p>
        <ul className="mt-3 space-y-1 text-sm">
          {toConfirm.map((school) => (
            <li key={school.schoolId}>
              <Link to={`/super-admin/schools/${school.schoolId}`} className="font-medium text-blue-600 underline">{school.schoolName}</Link>
              {' '}<span className="text-slate-600">{school.activeStudents} active students, {school.seatsPaid} seats</span>
            </li>
          ))}
        </ul>
      </section>}
      {open.length > 0 && list(open)}
      {rest.length > 0 && <section>
        <h3 className="text-sm font-medium text-slate-700 mb-2">Sent and closed</h3>
        {list(rest)}
      </section>}
      {invoices.length > 0 && <p className="text-xs text-slate-500">Paid seats go up by themselves when an invoice is paid.</p>}
    </div>
  );
}
