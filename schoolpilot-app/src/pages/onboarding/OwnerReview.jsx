import { useState } from 'react';
import api from '../../shared/utils/api';
import { PRODUCT_PRICING, formatCents } from '../../shared/utils/pricing';
import { dateLabel } from './api';

const decisions = { approved: 'Approve school', information: 'Request information', declined: 'Decline' };
const products = quote => quote.products.map(key => PRODUCT_PRICING[key].label).join(', ');

export default function OwnerReview({ app, reload }) {
  const [decision, setDecision] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { quote } = app;
  async function review(event) {
    event.preventDefault();
    if (busy || !decision) return;
    const data = new FormData(event.currentTarget);
    setError('');
    setBusy(true);
    try {
      await api.post('/onboarding/review/' + encodeURIComponent(app.id), {
        decision, version: quote.version,
        message: data.get('message').trim(),
        evidence: String(data.get('evidence') || '').trim(),
        acknowledgeExistingDomain: data.has('acknowledgeExistingDomain'),
      });
      await reload();
    } catch (err) {
      setError(err.response?.data?.error || 'Unable to confirm the decision. Refresh and check the latest revision.');
    } finally {
      setBusy(false);
    }
  }
  return <section className="mt-4 border-t border-slate-200 pt-4 text-sm space-y-3 break-words" aria-label="School approval">
    <div className="flex flex-wrap justify-between gap-2">
      <h3 className="font-semibold">Application · {app.decision === 'information' ? 'Information requested' : app.decision}</h3>
      <span>{app.verified ? 'Verified' : app.emailVerified ? 'Email confirmed · DNS pending' : 'IT email pending'}</span>
    </div>
    <dl className="grid sm:grid-cols-2 gap-2">
      <div><dt className="font-medium">School or campus</dt><dd>{app.schoolName}</dd></div>
      <div><dt className="font-medium">IT administrator</dt><dd>{app.contactName} · {app.contactEmail}</dd></div>
      <div><dt className="font-medium">Staff domain</dt><dd>{app.domain}</dd></div>
      <div><dt className="font-medium">Student domain</dt><dd>{app.studentDomain}</dd></div>
      <div><dt className="font-medium">Purchasing</dt><dd>{app.billingEmail}</dd></div>
      <div><dt className="font-medium">Order</dt><dd>{products(quote)} · {quote.studentCount} students</dd></div>
    </dl>
    {app.setup?.domainConflict && <p role="alert" className="text-red-700">ClassPilot cannot activate until the school’s student domain conflict is resolved.</p>}
    {app.proof && <p className="whitespace-pre-wrap">Submitted evidence · {app.proof}</p>}
    <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
      {quote.adjustmentItems.map(item => <p key={item.key}>{item.label} {formatCents(item.totalCents)}</p>)}
      <p className="font-semibold">Annual quote · {formatCents(quote.totalCents)}</p>
      <p>{app.paidAt ? 'Paid ' + dateLabel(app.paidAt) : app.poAcceptedAt ? 'PO accepted ' + dateLabel(app.poAcceptedAt) : 'Purchase pending'} · {app.renewalAt ? 'Renews ' + dateLabel(app.renewalAt) : 'Starts with first product activation'}</p>
      {app.decision === 'approved' && quote.products.map(key => <div key={key}>
        {PRODUCT_PRICING[key].label} · {app.activated?.[key] ? 'Active since ' + dateLabel(app.activated[key]) : 'In setup'}
      </div>)}
    </div>
    {(app.revisions?.length > 0 || app.decisions?.length > 0) && <details>
      <summary className="cursor-pointer font-medium">Revisions and owner decisions</summary>
      <ul className="list-disc pl-5 space-y-1 mt-2">
        {app.revisions?.map((item, i) => <li key={i}>{new Date(item.at).toLocaleString()} · {item.schoolName} · {item.contactEmail} · {item.studentCount} students · {products(item)}{item.unconfirmed && ' · Unconfirmed'}{item.proof && ' · ' + item.proof}</li>)}
        {app.decisions?.map((item, i) => <li key={i}>{new Date(item.at).toLocaleString()} · {item.actor} · {item.decision} · {item.message}{item.evidence && ' · ' + item.evidence}</li>)}
      </ul>
    </details>}
    {app.message && <p>Last message · {app.message}</p>}
    {app.canReview === true && ['pending', 'information'].includes(app.decision) && <form onSubmit={review}>
      <fieldset className="space-y-3" disabled={busy}>
        <label className="block">Owner decision
          <select required value={decision} onChange={e => setDecision(e.target.value)} className="block w-full border rounded-lg p-2 mt-1">
            <option value="">Choose a decision</option>
            {Object.entries(decisions).map(([key, label]) => <option key={key} value={key} disabled={key === 'approved' && !app.emailVerified}>{label}</option>)}
          </select>
        </label>
        {decision === 'approved' && <>
          <p>Approval creates the school and first administrator and opens purchase and setup. Verify the school independently, including both domains, IT and purchasing authority.</p>
          <label className="block">Verification evidence for the owner record
            <textarea required maxLength={1500} name="evidence" className="block w-full rounded-lg border p-2 mt-1" />
          </label>
          <label className="flex items-start gap-2"><input type="checkbox" name="acknowledgeExistingDomain" className="mt-1" />
            I verified that this campus legitimately shares a student domain with another school. Leave unchecked for a new domain.</label>
        </>}
        {decision && <>
          <label className="block">Message to IT
            <textarea required={decision !== 'approved'} maxLength={1500} name="message" className="block w-full rounded-lg border p-2 mt-1" />
          </label>
          {error && <p role="alert" className="text-red-700">{error}</p>}
          <button className="bg-slate-900 text-white rounded-lg px-3 py-2">{busy ? 'Saving…' : decisions[decision]}</button>
        </>}
      </fieldset>
    </form>}
  </section>;
}
