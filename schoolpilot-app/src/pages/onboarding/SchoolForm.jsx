import { useState } from 'react';
import { ArrowRight, CarFront, Monitor, Ticket } from 'lucide-react';
import { calculateInvoicePreview, PRODUCT_PRICING } from '../../shared/utils/pricing';
import Quote from './Quote';

const apps = [
  {
    key: 'CLASSPILOT', Icon: Monitor, description: 'Guide student browsing and view classroom screens.',
    devices: 'School-managed Chromebooks with current ChromeOS and a Google Workspace administrator who can deploy the extension.',
    access: 'IT force-installs ClassPilot and sets the enrollment key in Google Admin. Chrome profile access matches students to the roster. Tab and screen access supports classroom supervision during monitoring hours.',
  },
  {
    key: 'PASSPILOT', Icon: Ticket, description: 'Issue digital hall passes and track returns.',
    devices: 'A staff computer or shared kiosk with a current web browser such as Chrome. No Chromebook extension required.',
    access: 'School administrators assign classes and destinations. Authorized staff use the roster to issue passes and record returns.',
  },
  {
    key: 'GOPILOT', Icon: CarFront, description: 'Coordinate arrivals, releases and verified pickup.',
    devices: 'Office staff and teachers need a connected device with a current web browser such as Chrome. No Chromebook extension required.',
    access: 'Office staff manage pickup contacts, calls and final dismissal. Teachers see and release students in their assigned classrooms.',
  },
];

function ContactFields({ app }) {
  return <>
    <h2>School and IT contact</h2>
    <p>Apply for one school or campus at a time. Use the exact email domains, including any student subdomain.</p>
    <div className="ob-fields">
      <label>School or campus name<input required name="schoolName" defaultValue={app?.schoolName} maxLength={150} autoComplete="organization" /></label>
      <label>IT administrator name<input required name="contactName" defaultValue={app?.contactName} maxLength={150} autoComplete="name" /></label>
      <label>Staff domain<input required name="domain" defaultValue={app?.domain} maxLength={253} placeholder="school.edu" /></label>
      <label>Student domain<input required name="studentDomain" defaultValue={app?.studentDomain} maxLength={253} placeholder="students.school.edu" /></label>
      <label>IT email<input required name="contactEmail" readOnly={Boolean(app)} type="email" defaultValue={app?.contactEmail} maxLength={253} /></label>
      <label>Purchasing contact email<input required name="billingEmail" type="email" defaultValue={app?.billingEmail} maxLength={253} /></label>
    </div>
    <p>Both emails must use the staff domain. We’ll send a private application link to the IT address.</p>
    <label>Verification evidence or notes (optional)
      <textarea name="proof" maxLength={1500} rows={3} defaultValue={app?.proof}
        placeholder="For example, link to your listing in the district staff directory." />
    </label>
    <small>Leave out passwords, access keys and student information.</small>
  </>;
}

export default function SchoolForm({ app, busy, submit, close }) {
  const [products, setProducts] = useState(app?.quote.products ?? ['CLASSPILOT']);
  const [count, setCount] = useState(String(app?.quote.studentCount ?? '180'));
  const [details, setDetails] = useState(Boolean(app));
  const studentCount = Number(count);
  const valid = products.length > 0 && Number.isInteger(studentCount) && studentCount > 0 && studentCount <= 100000;
  const quote = valid ? { ...calculateInvoicePreview(products, studentCount), products, studentCount } : null;

  function send(event) {
    event.preventDefault();
    if (!valid) return;
    if (!details) {
      setDetails(true);
      window.scrollTo(0, 0);
      const form = event.currentTarget;
      requestAnimationFrame(() => form.elements.schoolName?.focus({ preventScroll: true }));
      return;
    }
    const data = new FormData(event.currentTarget);
    const fields = Object.fromEntries([...data].map(([key, value]) => [key, value.trim()]));
    submit({ ...fields, products, studentCount });
  }

  return <form onSubmit={send}>
    <fieldset disabled={busy} className="ob-grid">
      <div className="ob-stack">
        {(!details || app) && <>
          <div className="ob-intro">
            <h2>Choose your apps</h2>
            <p>Check device and permission requirements before you apply.</p>
          </div>
          {apps.map(({ key, Icon, description, devices, access }) => {
            const name = PRODUCT_PRICING[key].label;
            const selected = products.includes(key);
            return <div className={'ob-option ob-' + key} key={key}>
              <label>
                <span className="ob-icon"><Icon aria-hidden="true" size={23} /></span>
                <span><strong>{name}</strong><span>{description}</span></span>
                <input type="checkbox" aria-label={name} checked={selected}
                  onChange={() => setProducts(selected ? products.filter(p => p !== key) : [...products, key])} />
              </label>
              <details>
                <summary>Requirements for {name}</summary>
                <p>{devices}</p><p>{access}</p>
              </details>
            </div>;
          })}
          <p>Start with a roster CSV or Google Directory export. After activation, optional Google imports in ClassPilot need permission to read users or class lists.</p>
          <label>Total students
            <input type="number" inputMode="numeric" min="1" max="100000" required value={count} onChange={e => setCount(e.target.value)} />
          </label>
          <small>Count students once, even when they share devices. One app costs $4 per student up to $3,000 below 1,000 students, then $3 per student. Any two apps cost $5 per student total, all three cost $6. The annual minimum is $99 per order.</small>
        </>}
        <fieldset hidden={!details} disabled={!details}><div className="ob-stack"><ContactFields app={app} /></div></fieldset>
      </div>
      <aside className="ob-stack">
        <Quote quote={quote}>
          <button className="ob-action" disabled={!valid} type="submit">
            {app ? 'Save revision' : details ? 'Send application' : 'Continue to school details'}<ArrowRight size={17} aria-hidden="true" />
          </button>
          {details && <button className="ob-link" type="button" onClick={() => app ? close() : setDetails(false)}>{app ? 'Cancel changes' : 'Edit apps and student count'}</button>}
        </Quote>
        <small>SchoolPilot verifies the school and IT administrator before owner approval. Purchase and setup open after approval. <a href="/get-started">Ask about extras or a custom quote</a>.</small>
      </aside>
    </fieldset>
  </form>;
}
