import { useEffect, useState } from 'react';
import { ArrowLeft, MailCheck, RefreshCw } from 'lucide-react';
import { onboardingRequest, useOnboardingEnabled } from './api';
import SchoolForm from './SchoolForm';
import Quote from './Quote';
import Purchase from './Purchase';
import Setup from './Setup';
import Administrator from './Administrator';
import './onboarding.css';

function Resume({ busy, send }) {
  return <form className="ob-card ob-stack ob-narrow" onSubmit={event => {
    event.preventDefault();
    send({ contactEmail: new FormData(event.currentTarget).get('contactEmail').trim() });
  }}>
    <h2>Resume an application</h2>
    <p>Use your original IT email. If there’s a match, we’ll email a new link for each of your schools.</p>
    <label>IT email<input required type="email" name="contactEmail" maxLength={253} autoComplete="email" /></label>
    <button type="submit" className="ob-action" disabled={busy}>Email my links</button>
  </form>;
}

function Verification({ app, submit, edit }) {
  if (app.decision === 'declined') {
    return <section className="ob-card ob-stack"><h2>Application declined</h2><p>{app.message}</p>
      <a href="/get-started">Contact SchoolPilot about this decision</a></section>;
  }
  return <section className="ob-card ob-stack">
    <h2>{app.decision === 'information' ? 'More information requested' : app.emailVerified ? 'Awaiting SchoolPilot approval' : 'Verify your school'}</h2>
    {app.message && <p className="ob-note">{app.message}</p>}
    <p>{app.contactName} · {app.contactEmail}</p>
    {app.verified ?
      <p>{app.decision === 'information' ? 'Update your details or add the requested evidence and save your revision.' : 'Verification complete. The SchoolPilot owner will review your application. We’ll email the decision. You can start setup and pay once approved.'}</p> :
      <>
        <p>{app.emailVerified ? 'IT email confirmed. SchoolPilot can review your evidence while domain verification is pending. ' : ''}Ask your domain administrator to publish the same TXT value at each DNS name below. DNS changes can take time to appear.</p>
        <div className="ob-note">
          <strong>TXT record {app.domain === app.studentDomain ? 'name' : 'names'}</strong>
          {[...new Set([app.domain, app.studentDomain])].map(domain => <code key={domain}>_schoolpilot.{domain}</code>)}
          <strong>TXT value</strong><code>{app.challenge}</code>
        </div>
        <button className="ob-action" onClick={() => submit('verify', {}, 'Verification checked. Review your updated status.')}>{app.emailVerified ? 'Check DNS again' : 'Confirm email and check DNS'}</button>
        <p>If you cannot publish DNS records, {app.emailVerified ? 'add' : 'confirm your email here and add'} supporting evidence for the owner to review.</p>
      </>}
    <button className="ob-secondary" onClick={edit}>Edit application or add evidence</button>
  </section>;
}

function Dashboard({ app, submit, busy }) {
  const [editing, setEditing] = useState(false);
  const buyer = app.role === 'buyer';
  const approved = app.decision === 'approved' && (buyer || (app.role === 'applicant' && app.verified && app.emailVerified));
  if (!buyer && !approved && app.decision !== 'declined' && editing) return (
    <SchoolForm app={app} busy={busy} close={() => setEditing(false)} submit={async fields => {
      if (await submit('revise', fields, 'Revision saved. Check your verification status.')) setEditing(false);
    }} />
  );
  return <fieldset disabled={busy} className="ob-grid">
    <div className="ob-stack">
      <div className="ob-row">
        <strong>{buyer ? 'Purchasing contact · ' + app.billingEmail : 'IT administrator · ' + app.domain}</strong>
        <button className="ob-link" onClick={() => approved && !buyer ? submit('setup', { action: 'refresh' }, 'Status refreshed.') : submit(null)}><RefreshCw size={15} aria-hidden="true" /> Refresh status</button>
      </div>
      {!approved && app.role === 'applicant' && <Verification app={app} submit={submit} edit={() => setEditing(true)} />}
      {!approved && buyer && <p className="ob-note">Purchasing opens after school verification and owner approval.</p>}
      {approved && <>
        {!buyer && app.message && <p className="ob-note">{app.message}</p>}
        {!buyer && app.needsPassword === true && <Administrator app={app} submit={submit} />}
        <Purchase app={app} submit={submit} />
        {!buyer && <Setup app={app} submit={submit} />}
      </>}
    </div>
    <aside className="ob-stack">
      <Quote quote={app.quote} renewalAt={app.renewalAt} />
      <small>To return later, request a new email link. Keep your link private. <a href="/onboarding">Close application</a></small>
    </aside>
  </fieldset>;
}

export default function Onboarding() {
  const enabled = useOnboardingEnabled();
  const [token, setToken] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token'));
  const [view, setView] = useState(token ? 'loading' : 'new');
  const [app, setApp] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (token) window.history.replaceState(window.history.state, '', window.location.pathname);
    if (!token || enabled == null) return;
    const abort = new AbortController();
    onboardingRequest('application', token, null, abort.signal)
      .then(data => { setApp(data); setView('application'); })
      .catch(() => {
        if (!abort.signal.aborted) {
          setError('This application could not be opened. Request a new link or ask the IT contact to resend the purchase request.');
          setView('resume');
        }
      });
    return () => abort.abort();
  }, [enabled, token]);

  async function submit(path, fields, success) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    const publicForm = path === 'applications' || path === 'resume';
    let saved = false;
    try {
      const result = path ? await onboardingRequest(path, publicForm ? null : token, fields) : {};
      if (publicForm) {
        setView('sent');
        window.scrollTo(0, 0);
      } else if ((path === 'revise' || path === 'password') && result.token) {
        setView('loading');
        setApp(null);
        setToken(result.token);
        setNotice(success);
      } else if (path !== 'setup/policy') {
        saved = Boolean(path);
        setApp(await onboardingRequest('application', token));
        setNotice(success || 'Status refreshed.');
      }
      return result;
    } catch (err) {
      if (err.status === 401 && !publicForm) {
        setApp(null);
        setView('resume');
        setError('Your link expired. Request a new link to continue.');
      } else {
        if (!publicForm && path === 'verify') {
          try { setApp(await onboardingRequest('application', token)); } catch { /* keep the original verification message */ }
        }
        setError(saved ? 'Your change was sent. Refresh the status before trying again.' : err.message);
      }
      return null;
    } finally {
      setBusy(false);
    }
  }

  function changeView(next) {
    setView(next);
    setNotice('');
    setError('');
  }

  const current = view === 'application' ? (app.decision === 'approved' ? 2 : 1) : view === 'new' ? 0 : 1;
  return <div className="school-day ob">
    <header><div className="ob-wrap ob-row">
      <a className="ob-brand" href="/">
        <svg viewBox="0 0 44 44" aria-hidden="true" width="36" height="36">
          <rect width="44" height="44" rx="10" fill="#152f49" />
          <path d="M8 13 36 22 8 31 14 22Z" fill="white" />
          <path d="M14 22 36 22 8 31Z" fill="#ffcb31" />
        </svg>SchoolPilot
      </a>
      {enabled && view === 'new' ? <button disabled={busy} className="ob-link" onClick={() => changeView('resume')}>Resume application</button> :
        <a href="/login">Sign in</a>}
    </div></header>
    <main className="ob-wrap">
      {enabled == null || view === 'loading' ? <p role="status">Opening school setup…</p> :
        !enabled && view === 'new' ? <section className="ob-stack ob-narrow">
          <h1>New applications paused</h1>
          <p>You can still resume an existing application or <a href="/get-started">request information</a>.</p>
          <button className="ob-secondary" onClick={() => changeView('resume')}>Resume application</button>
        </section> :
          <>
            <ol aria-label="School setup progress" className="ob-progress">
              {['Pricing', 'Approval', 'Purchase & setup'].map((label, index) => (
                <li key={label} aria-current={current === index ? 'step' : undefined}><b>{index + 1}</b> {label}</li>
              ))}
            </ol>
            <h1>{app ? app.schoolName : 'Set up your school'}</h1>
            {!enabled && <p className="ob-note">New approvals and activations are paused. Existing active apps remain available.</p>}
            {error && <div role="alert" className="ob-alert">{error}<button aria-label="Dismiss error" onClick={() => setError('')}>×</button></div>}
            {notice && <div role="status" className="ob-alert ob-success">{notice}<button aria-label="Dismiss notice" onClick={() => setNotice('')}>×</button></div>}
            {view === 'new' && <SchoolForm busy={busy} submit={data => submit('applications', data)} />}
            {app && <Dashboard app={app} busy={busy} submit={submit} />}
            {view === 'resume' && <Resume busy={busy} send={data => submit('resume', data)} />}
            {view === 'sent' && <section role="status" className="ob-card ob-narrow ob-stack">
              <MailCheck size={36} aria-hidden="true" /><h2>Check your inbox</h2>
              <p>If your email matches an application, look for the private link to continue. Check spam or request a new link if needed.</p>
              <button className="ob-link" onClick={() => changeView('resume')}>Request a new link</button>
            </section>}
            {enabled && ['resume', 'sent'].includes(view) && <button className="ob-link ob-back" disabled={busy} onClick={() => changeView('new')}><ArrowLeft size={16} /> Start a new application</button>}
          </>}
    </main>
    <footer className="ob-wrap ob-row"><a href="/get-started">Request information</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></footer>
  </div>;
}
