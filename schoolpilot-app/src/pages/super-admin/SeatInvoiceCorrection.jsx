import { useState } from 'react';
import api from '../../shared/utils/api';
import { formatCents } from '../../shared/utils/pricing';
import InvoiceNumbers from './InvoiceNumbers';
import { invoiceChanges, invoiceValues } from './seatInvoiceValues';

const months = (count) => `${count} ${count === 1 ? 'month' : 'months'}`;

function effects(invoice, correction) {
  const { amountCents, correctedCents, studentsRemoved, seatsRemoved, extraStudents, toBalance } = correction;
  const sentences = [toBalance
    ? `Stripe takes the ${formatCents(amountCents)} off the school's next invoice.`
    : `The school then owes ${formatCents(correctedCents)} on this invoice.`];
  if (studentsRemoved > 0) {
    if (seatsRemoved > 0) sentences.push(`The paid seats go down by ${seatsRemoved}.`);
    else if (toBalance) sentences.push('The paid seats stay as they are, because a yearly order set them later.');
    else if (!invoice.superseded) sentences.push(`The seats go up by ${extraStudents} when it is paid.`);
    if (seatsRemoved > 0 || (!toBalance && !invoice.superseded)) {
      sentences.push('Students taken off who are still active are billed again at the next month end.');
    }
  }
  sentences.push(`Stripe emails a credit note to ${invoice.billingEmail || "the school's billing contact"}.`);
  return sentences.join(' ');
}

/** Lowers a sent or paid invoice, after the super admin has seen the exact credit. */
export default function SeatInvoiceCorrection({ invoice, busy, onApprove, onClose }) {
  const [values, setValues] = useState(() => invoiceValues(invoice.corrected));
  const [reason, setReason] = useState('');
  const [correction, setCorrection] = useState(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(null);
  const changes = invoiceChanges(invoice.corrected, values, { lowest: 0 });
  const waiting = busy || checking;

  const check = async (event) => {
    event.preventDefault();
    setChecking(true);
    setError(null);
    try {
      const { data } = await api.post(`/super-admin/seat-invoices/${invoice.id}/correction-preview`, { revision: invoice.revision, ...changes });
      setCorrection(data.correction);
    } catch (caught) {
      setError(caught.response?.data?.error || 'That did not work. Try again.');
    }
    setChecking(false);
  };

  return (
    <form onSubmit={check} className="mt-4 border-t border-slate-100 pt-4" data-testid="seat-invoice-correction">
      <p className="text-sm text-slate-600">
        Fill in what it should have been. Changing the students works the price out again, unless you change the price too.
      </p>
      <InvoiceNumbers values={values} lowest={0} disabled={waiting}
        // The credit below belongs to the numbers it was worked out from.
        onChange={(next) => { setValues(next); setCorrection(null); }} />
      <label className="mt-3 block text-xs text-slate-500">
        Reason, printed on the credit note
        <input type="text" maxLength={200} value={reason} disabled={waiting} onChange={(event) => setReason(event.target.value)}
          className="mt-1 block w-full px-3 py-1.5 border border-slate-300 rounded text-sm text-slate-900 disabled:opacity-60" />
      </label>
      {correction && (
        <div className="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-700" data-testid="seat-invoice-credit">
          <dl className="grid max-w-sm grid-cols-2 gap-y-1">
            <dt>Billed</dt><dd className="text-right">{formatCents(correction.billedCents)}</dd>
            <dt>Should be</dt><dd className="text-right">{formatCents(correction.correctedCents)}</dd>
            <dt className="font-semibold text-slate-900">Credit</dt>
            <dd className="text-right font-semibold text-slate-900">{formatCents(correction.amountCents)}</dd>
          </dl>
          {correction.correctedCents > 0 && (
            <p className="mt-2">{formatCents(correction.yearlyCents)} a year, for {months(correction.monthsLeft)}.</p>
          )}
          <p className="mt-2">{effects(invoice, correction)}</p>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onClose} disabled={waiting}
          className="px-3 py-2 border border-slate-300 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">Close</button>
        {correction
          ? <button type="button" disabled={waiting || reason.trim().length < 3}
              onClick={() => onApprove({ revision: invoice.revision, ...changes, creditCents: correction.amountCents, reason: reason.trim() })}
              className="px-3 py-2 bg-amber-400 text-slate-900 rounded-lg text-sm font-semibold hover:bg-amber-500 disabled:opacity-50">
              {busy ? 'Working...' : `Approve ${formatCents(correction.amountCents)} credit`}</button>
          : <button type="submit" disabled={waiting || !changes || Object.keys(changes).length === 0}
              className="px-3 py-2 bg-slate-900 text-white rounded-lg text-sm font-medium hover:bg-slate-800 disabled:opacity-50">
              {checking ? 'Working...' : 'See the credit'}</button>}
      </div>
      {correction && reason.trim().length < 3 && <p className="mt-2 text-right text-xs text-slate-500">Fill in a reason to approve it.</p>}
    </form>
  );
}
