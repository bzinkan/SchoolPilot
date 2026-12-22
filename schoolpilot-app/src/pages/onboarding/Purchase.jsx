import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { PRODUCT_PRICING } from '../../shared/utils/pricing';
import { dateLabel } from './api';

function OrderForm({ app, submit }) {
  const [error, setError] = useState('');
  function send(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const schoolName = fields.get('schoolName').trim();
    const products = fields.getAll('products');
    const studentCount = Number(fields.get('studentCount'));
    const totalCents = Math.round(Number(fields.get('amount')) * 100);
    const poRef = fields.get('poRef').trim();
    const normalize = name => name.toLowerCase().replace(/\s+/g, ' ');
    const differences = [];
    if (normalize(schoolName) !== normalize(app.schoolName)) differences.push('school name');
    if (products.length !== app.quote.products.length || products.some(k => !app.quote.products.includes(k))) differences.push('products');
    if (studentCount !== app.quote.studentCount) differences.push('student count');
    if (totalCents !== app.quote.totalCents) differences.push('annual total');
    if (differences.length) {
      setError('Check the following against your saved quote before sending the order: ' + differences.join(', ') + '.');
      return;
    }
    setError('');
    submit('po', { version: app.quote.version, poRef, schoolName, products, studentCount, totalCents }, 'Purchase order submitted. Check the updated status below.');
  }
  return <form onSubmit={send} className="ob-stack">
    <h3>Confirm the purchase order</h3>
    <p>Enter the details printed on the PO. A verified match satisfies the purchase requirement while your invoice is unpaid.</p>
    <label>Purchase order number<input name="poRef" required maxLength={80} /></label>
    <label>School on the order<input name="schoolName" required maxLength={150} /></label>
    <fieldset className="ob-options"><legend>Apps on the order</legend>
      {Object.entries(PRODUCT_PRICING).map(([key, product]) =>
        <label key={key}><input type="checkbox" name="products" value={key} />{product.label}</label>)}
    </fieldset>
    <div className="ob-fields">
      <label>Student count<input name="studentCount" type="number" required min={1} max={100000} /></label>
      <label>Annual total (USD)<input name="amount" type="number" min="0.01" step="0.01" required /></label>
    </div>
    <label className="ob-check"><input type="checkbox" required />I’m authorized to confirm this order for {app.schoolName}.</label>
    {error && <p role="alert" className="ob-note">{error}</p>}
    <button className="ob-action">Confirm purchase order</button>
  </form>;
}

export default function Purchase({ app, submit }) {
  const buyer = app.role === 'buyer';
  const invoice = /^https:\/\/invoice\.stripe\.com\//i.test(app.invoiceUrl || '') && !app.paidAt;
  return <section className="ob-stack ob-card">
    <h2>{app.paidAt ? 'Invoice paid' : app.poAcceptedAt ? 'Purchase order accepted' : 'Complete purchase'}</h2>
    {app.poRef && <p>PO {app.poRef}{app.poAcceptedAt ? ' · Accepted ' + dateLabel(app.poAcceptedAt) : ' · Pending'}</p>}
    {app.poAcceptedAt && !app.paidAt && <p>The purchase requirement is met. Each app can activate when ready. Paying this invoice later keeps the same renewal date.</p>}
    {app.paidAt && <p>Payment confirmed {dateLabel(app.paidAt)}.</p>}
    {invoice && <a href={app.invoiceUrl} target="_blank" rel="noreferrer" className="ob-action">Pay invoice <ExternalLink size={16} aria-hidden="true" /></a>}
    {!app.paidAt && !app.poAcceptedAt && (buyer ?
      <OrderForm app={app} submit={submit} /> :
      <>
        <p>Your school is approved. Pay by invoice or have your purchasing contact verify a PO. Setup can begin while payment is pending.</p>
        <p>Purchasing contact · {app.billingEmail}</p>
        <div className="ob-row">
          {!invoice && <button className="ob-action" onClick={() => submit('invoice', { version: app.quote.version }, 'Invoice requested. Use the payment link when it appears.')}>Request invoice</button>}
          <button className="ob-secondary" onClick={() => submit('buyer', {}, 'Check the purchasing inbox for a private PO link.')}>Email PO verification link</button>
        </div>
      </>)}
    {buyer && <small>Payment later settles an accepted PO without changing the renewal date.</small>}
  </section>;
}
