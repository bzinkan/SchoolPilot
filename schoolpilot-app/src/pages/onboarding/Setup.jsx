import { useState } from 'react';
import { PRODUCT_PRICING } from '../../shared/utils/pricing';
import { dateLabel } from './api';
import Roster from './Roster';

function Practice({ app, product, submit }) {
  const pass = product === 'PASSPILOT';
  const step = app.setup[product.toLowerCase()]?.step;
  const classroom = app.setup.classrooms?.[product];
  if (!classroom) return <form className="ob-stack" onSubmit={event => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    submit('setup/classroom', { product, ...fields }, 'Classroom saved. Run the practice check.');
  }}>
    <h3>Set up your first {pass ? 'class' : 'homeroom'}</h3>
    <p>This creates a real {pass ? 'class' : 'homeroom'} and assigns unassigned students who match the grade. Use an active teacher at this school or a new address. SchoolPilot creates a staff account for a new teacher.</p>
    <div className="ob-fields">
      <label>Teacher name<input name="teacherName" required maxLength={128} /></label>
      <label>Teacher email<input name="teacherEmail" type="email" required maxLength={253} placeholder={'teacher@' + app.domain} /></label>
      <label>{pass ? 'Class name' : 'Homeroom'}<input name="className" required maxLength={128} /></label>
      <label>Grade level (optional)<input name="gradeLevel" maxLength={32} /></label>
      {!pass && <label>Dismissal time<input name="dismissalTime" type="time" required /></label>}
    </div>
    <small>Use a teacher address at @{app.domain} and the exact grade from the roster. Leave grade blank to assign only students with no grade on file.</small>
    <button className="ob-secondary">Save {pass ? 'class' : 'homeroom'} and assign students</button>
  </form>;

  const { className, teacherName, dismissalTime, assignedCount } = classroom;
  const practice = { className, teacherName, ...(!pass && { dismissalTime }) };
  return <>
    <p><strong>{className}</strong> · {teacherName} · {assignedCount} students assigned{!pass && ' · Dismissal ' + dismissalTime}</p>
    {step === 'issued' || step === 'arrived' ? <>
      <p>{pass ? 'Practice pass issued. Mark the student back in class.' : 'Practice arrival recorded. Confirm the release in the simulation.'}</p>
      <button className="ob-secondary" onClick={() => submit('setup', { action: pass ? 'return' : 'release' }, 'Practice complete.')}>
        {pass ? 'Return practice pass' : 'Release practice student'}
      </button>
    </> : <>
      <p>{pass ? 'Test a hall pass and return.' : 'Simulate dismissal. Families won’t be notified.'} This practice creates no live records.</p>
      <button className="ob-secondary" onClick={() => submit('setup', { action: pass ? 'issue' : 'arrive', ...practice }, 'Practice started.')}>
        {pass ? 'Issue practice pass' : 'Record practice arrival'}
      </button>
    </>}
  </>;
}

const modes = { assigned: 'Assigned to one student', shared: 'Shared by students', both: 'Both' };

function ManagedPolicy({ group, policy, name }) {
  const json = JSON.stringify(policy, null, 2);
  function download() {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'ClassPilot-' + name + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <div className="ob-stack">
    <h3>{group} · {name} devices</h3>
    <button type="button" className="ob-secondary" onClick={download}>Download {name} policy</button>
    <details>
      <summary>View {name} JSON</summary>
      <pre>{json}</pre>
    </details>
  </div>;
}

function Devices({ app, submit }) {
  const device = app.setup.classpilot;
  const [mode, setMode] = useState(device?.mode || '');
  const [credentials, setCredentials] = useState(null);
  const assigned = mode === 'assigned' || mode === 'both';
  const shared = mode === 'shared' || mode === 'both';

  async function configure(event) {
    event.preventDefault();
    setCredentials(null);
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    await submit('setup', { action: 'devices', ...fields }, 'Device groups saved. Start your checks below.');
  }

  return <>
    <p>Use school-managed Chromebooks. Monitoring, screen viewing and device controls stay off during these checks.</p>
    <details open={!device?.mode}>
      <summary>{device?.mode ? 'Change groups or restart checks' : 'Confirm device assignments'}</summary>
      <form className="ob-stack" onSubmit={configure}>
        <fieldset className="ob-options">
          <legend>How do students use Chromebooks?</legend>
          {Object.entries(modes).map(([key, label]) => <label key={key}>
            <input type="radio" name="mode" required checked={mode === key} value={key} onChange={() => setMode(key)} />{label}
          </label>)}
        </fieldset>
        {assigned && <p>Assigned devices use the student’s individual Google profile.</p>}
        {shared && <p>Shared devices try Google first. A student without an individual profile uses grade, name and a four-digit PIN. Shared accounts must stay off the roster.</p>}
        {mode && <>
          {assigned && <label>Assigned device group<input name="assignedGroup" required defaultValue={device?.assignedGroup} maxLength={128} /></label>}
          {shared && <label>Shared device group<input name="sharedGroup" required defaultValue={device?.sharedGroup} maxLength={128} /></label>}
          <label>First test student email<input name="testEmail" required type="email" autoComplete="off" /></label>
          {shared && <label>Second test student email<input name="secondEmail" required type="email" autoComplete="off" /></label>}
          <small>Use individual emails from the roster. Saving restarts all device checks.</small>
          <button className="ob-secondary">Save device groups</button>
        </>}
      </form>
    </details>
    {device?.mode && <>
      <h3>Deploy and test ClassPilot</h3>
      <p>In Google Admin, open Devices → Chrome → Apps &amp; extensions → Users &amp; browsers. Force-install the ClassPilot extension for each test group. Apply its matching managed policy and wait for the Chromebook to receive it.</p>
      <button className="ob-secondary" onClick={async () => {
        if (credentials) setCredentials(null);
        else setCredentials(await submit('setup/policy', {}));
      }}>{credentials ? 'Hide private details' : 'Show managed policy and test details'}</button>
      {credentials && <div className="ob-note ob-stack">
        <p>Keep enrollment keys and PINs private. Apply each policy only to its named group. Remove downloaded copies and hide these details when finished.</p>
        {credentials.policies?.assigned && <ManagedPolicy name="assigned" group={device.assignedGroup} policy={credentials.policies.assigned} />}
        {credentials.policies?.shared && <ManagedPolicy name="shared" group={device.sharedGroup} policy={credentials.policies.shared} />}
        {credentials.testEmail && <p>First Google profile · {credentials.testEmail}</p>}
        {credentials.pins?.map(({ email, pin }, i) => <p key={email}>{i + 1}. {email} · PIN {pin}</p>)}
      </div>}
      <ol className="ob-checklist">
        {device.mode !== 'shared' && <Check at={device.assigned}>Use the first student’s Google profile on an assigned device in {device.assignedGroup}.</Check>}
        {device.mode !== 'assigned' && <>
          <Check at={device.sharedGoogle}>Use the first student’s Google profile on {device.mode === 'both' ? 'a different' : 'a'} device in {device.sharedGroup}.</Check>
          <Check at={device.sharedPin}>Switch to a generic profile on the shared device. Sign in as the first student using grade, name and PIN.</Check>
          <Check at={device.signOutAt}>Select Sign Out in ClassPilot. Closing the tab leaves the session open.</Check>
          <Check at={device.handoff}>On that same profile, use the second student’s PIN. Confirm the first student’s activity is gone.</Check>
        </>}
      </ol>
      <small>Checks expire after 30 minutes until activation. Restart above to repeat expired checks.</small>
      <button className="ob-link" onClick={() => submit('setup', { action: 'refresh' }, 'Status refreshed.')}>Refresh device checks</button>
    </>}
  </>;
}

function Check({ at, children }) {
  return <li>{children}{at && <strong> Checked {new Date(at).toLocaleTimeString()}</strong>}</li>;
}

function Product({ product, app, submit }) {
  const activated = app.activated?.[product];
  const ready = app.ready?.[product];
  const purchased = app.paidAt || app.poAcceptedAt;
  const released = app.releaseReady?.includes(product);
  const hasStudents = app.setup.rosterCount > 0;
  // Once an app is active, extra students are billed at month end instead.
  const started = Object.keys(app.activated ?? {}).length > 0;
  const overLimit = !started && app.setup.rosterCount > app.quote.studentCount;
  return <section className={'ob-card ob-stack ob-' + product}>
    <div className="ob-row">
      <h2>{PRODUCT_PRICING[product].label}</h2>
      <strong className="ob-status">{activated ? 'Active' : ready ? 'Checks passed' : 'In setup'}</strong>
    </div>
    {activated ? <>
      <p>Activated {dateLabel(activated)} · Renews {dateLabel(app.renewalAt)}</p>
      <a href="/login">Sign in to SchoolPilot</a>
      {product === 'CLASSPILOT' && ['shared', 'both'].includes(app.setup.classpilot?.mode) &&
        <p>For shared devices, open Students → ClassPilot Shared Device Readiness → Generate Missing PINs as an administrator. Distribute PINs privately.</p>}
      {product === 'CLASSPILOT' && <small>Sign out of the test profiles, then sign in again to use ClassPilot live. Student PINs stay valid. School administrators can connect Google Directory or Classroom in Students after signing in.</small>}
    </> : <>
      {product === 'CLASSPILOT' && app.setup.domainConflict && <div role="alert" className="ob-note">
        <strong>Student domain conflict</strong>
        <p>{typeof app.setup.domainConflict === 'string' ? app.setup.domainConflict : 'Another campus also uses this student domain.'} Ask SchoolPilot to confirm the correct enrollment for your school before continuing.</p>
      </div>}
      {!purchased && <p>Pay the invoice or confirm a matching PO to activate.</p>}
      {!released && <p>SchoolPilot still needs to clear this app for release.</p>}
      {!hasStudents ? <p>Import your student roster to start.</p> :
        overLimit ? <p>Ask SchoolPilot to update the order to cover your roster.</p> :
        ready ? <p>{purchased && released ? 'Refresh status to check activation.' : 'Setup complete. Activation is automatic once the remaining requirements are met.'}</p> :
          product === 'CLASSPILOT' ? <Devices app={app} submit={submit} /> :
            <Practice product={product} app={app} submit={submit} />}
    </>}
  </section>;
}

export default function Setup({ app, submit }) {
  const complete = app.quote.products.every(key => app.activated?.[key]);
  return <>
    {!complete && <Roster app={app} submit={submit} />}
    <div className="ob-intro">
      <h2>{complete ? 'Your apps are live' : 'Set up your apps'}</h2>
      <p>{app.termStart ? 'Annual term started ' + dateLabel(app.termStart) + '. All apps renew ' + dateLabel(app.renewalAt) + '.' :
        'Each app activates independently. The first activation starts your annual term.'}</p>
    </div>
    {app.quote.products.map(key => <Product app={app} product={key} submit={submit} key={key} />)}
  </>;
}
