import { PRODUCT_PRICING, formatCents, perStudentRateDollars } from '../../shared/utils/pricing';
import { dateLabel } from './api';

export default function Quote({ quote, renewalAt, children }) {
  return (
    <section className="ob-quote ob-stack" aria-label="Annual quote">
      <h2>{quote?.version ? 'Saved quote' : 'Annual estimate'}</h2>
      {quote ? (
        <div aria-live="polite" aria-atomic="true">
          <p>{quote.products.map(key => PRODUCT_PRICING[key].label).join(' + ')}</p>
          <dl>
            <div>
              <dt>{quote.studentCount.toLocaleString('en-US')} students × ${perStudentRateDollars(quote.products.length, quote.studentCount)}</dt>
              {quote.adjustmentItems.length > 0 && <dd>{formatCents(quote.subtotalCents ?? quote.studentCount * perStudentRateDollars(quote.products.length, quote.studentCount) * 100)}</dd>}
            </div>
            {quote.adjustmentItems.map(item => (
              <div key={item.key}><dt>{item.label}</dt><dd>{formatCents(item.totalCents)}</dd></div>
            ))}
          </dl>
          <div className="ob-total"><b>{formatCents(quote.totalCents)}</b> per year</div>
        </div>
      ) : <p>Choose at least one app and enter the number of students to see your price.</p>}
      <p>{renewalAt ? 'All selected apps renew on ' + dateLabel(renewalAt) + '.' : 'Starts with first product activation. Apps you activate later share the same renewal date.'}</p>
      {children}
    </section>
  );
}
