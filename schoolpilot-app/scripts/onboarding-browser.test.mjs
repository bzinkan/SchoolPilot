import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

let vite, base, browser;
before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    cacheDir: process.env.SCHOOLPILOT_VITE_CACHE_DIR || 'node_modules/.vite-onboarding',
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 },
  });
  await vite.listen();
  base = 'http://127.0.0.1:' + vite.httpServer.address().port;
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
});
after(async () => { await browser?.close(); await vite?.close(); });

const application = {
  id: 'maple', role: 'applicant', schoolName: 'Maple School', domain: 'maple.example',
  studentDomain: 'students.maple.example', contactName: 'Dana Hill',
  contactEmail: 'it@maple.example', billingEmail: 'pay@maple.example',
  quote: { version: 'v1', studentCount: 180, products: ['CLASSPILOT', 'PASSPILOT'], totalCents: 90000, adjustmentItems: [] },
  verified: true, emailVerified: true, decision: 'pending', activated: {}, setup: {}, releaseReady: [],
};

async function fixture(t, overrides = {}, hash = '#token=synthetic-application', owner = false, enabled = true) {
  const page = await browser.newPage({ viewport: { width: 390, height: 860 } });
  t.after(() => page.close());
  page.setDefaultTimeout(18000);
  const app = { ...application, ...overrides };
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== base) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.slice(4);
    if (path === '/auth/csrf') return route.fulfill({ json: { csrfToken: 'synthetic' } });
    if (path === '/onboarding/config') return route.fulfill({ json: { enabled } });
    if (owner && path === '/auth/me') return route.fulfill({ json: { user: { id: 'admin', isSuperAdmin: true } } });
    if (owner && path === '/super-admin/inquiries') return route.fulfill({ json: [
      { id: 'new', schoolName: app.schoolName, status: 'pending', onboarding: app },
      { id: 'old', schoolName: 'Legacy School', status: 'pending' },
    ] });
    if (!path.startsWith('/onboarding/')) return route.fulfill({ status: 401, json: {} });
    requests.push({ path, auth: request.headers().authorization, body: request.postDataJSON() });
    if (path === '/onboarding/password') {
      app.needsPassword = false;
      return route.fulfill({ json: { success: true, token: 'new-link-secret' } });
    }
    if (path === '/onboarding/setup/classroom') {
      const fields = request.postDataJSON();
      app.setup.classrooms = { [fields.product]: { ...fields, assignedCount: 1 } };
    }
    if (path === '/onboarding/revise') {
      app.decision = 'pending';
      return route.fulfill({ json: { success: true, token: 'revision-secret' } });
    }
    if (path === '/onboarding/setup/policy') return route.fulfill({ json: {
      policies: {
        assigned: { enrollmentKey: { Value: 'synthetic-assigned' } },
        shared: { enrollmentKey: { Value: 'synthetic-shared' } },
      },
      testEmail: 'a@students.maple.example', pins: [{ email: 'b@students.maple.example', pin: '5462' }],
    } });
    if (path === '/onboarding/setup') {
      const fields = request.postDataJSON();
      if (fields.action === 'preview') app.setup = { preview: { rows: fields.rows.length, errors: [] } };
      if (fields.action === 'import') app.setup = { rosterCount: fields.rows.length };
      if (fields.action === 'issue') app.setup.passpilot = { step: 'issued' };
      if (fields.action === 'return') app.ready = { PASSPILOT: true };
      if (fields.action === 'arrive') app.setup.gopilot = { step: 'arrived' };
      if (fields.action === 'release') app.ready = { GOPILOT: true };
    }
    return route.fulfill({ json: path === '/onboarding/application' ? app : { success: true } });
  });
  await page.goto(base + (owner ? '/super-admin/inquiries' : '/onboarding' + hash), { timeout: 90000 });
  t.after(() => assert.deepEqual(errors, []));
  return { page, requests, app };
}

test('anonymous quote shows cap, minimum, bundle and no device charge', async t => {
  const { page, requests } = await fixture(t, {}, '');
  const students = page.getByLabel('Total students', { exact: true });
  await students.fill('999');
  await page.getByText('Price cap', { exact: true }).waitFor();
  await page.getByText('$3,000.00', { exact: true }).waitFor();
  await students.fill('24');
  await page.getByText('Yearly minimum', { exact: true }).waitFor();
  await page.getByText('$99.00', { exact: true }).waitFor();
  await students.fill('180');
  await page.getByRole('checkbox', { name: 'PassPilot' }).check();
  await page.getByRole('checkbox', { name: 'GoPilot' }).check();
  await page.getByText('$1,080.00', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.body.scrollWidth > innerWidth), false);
  assert.equal(requests.filter(r => r.body).length, 0);
});

test('verified applicants waiting on the owner can view their quote but cannot pay or set up', async t => {
  const { page, requests } = await fixture(t);
  await page.getByText('Awaiting SchoolPilot approval', { exact: true }).waitFor();
  await page.getByText('$900.00', { exact: true }).waitFor();
  assert.equal(new URL(page.url()).hash, '');
  assert.equal(requests[0].auth, 'Bearer synthetic-application');
  assert.equal(await page.getByRole('button', { name: /invoice|order|roster|set up/i }).count(), 0);
  assert.equal(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes('synthetic-application')), false);
});

test('unconfirmed submissions do not disclose another school to a public visitor', async t => {
  const { page, requests } = await fixture(t, {}, '');
  await page.getByRole('button', { name: 'Continue to school details' }).click();
  for (const name of ['schoolName', 'contactName', 'domain', 'studentDomain', 'contactEmail', 'billingEmail']) {
    await page.locator('[name=' + name + ']').fill(application[name]);
  }
  await page.getByRole('button', { name: 'Send application' }).click();
  await page.getByText('Check your inbox').waitFor();
  assert.equal(requests.at(-1).path, '/onboarding/applications');
  assert.equal(requests.at(-1).auth, undefined);
  assert.equal(await page.getByText(application.schoolName).count(), 0);
  await page.getByRole('button', { name: 'Request a new link' }).click();
  await page.getByLabel('IT email').fill(application.contactEmail);
  await page.getByText('Email my links').click();
  await page.getByText('Check your inbox').waitFor();
  assert.deepEqual(requests.at(-1).body, { contactEmail: application.contactEmail });
});

test('requested information can be submitted and access rotates on revision', async t => {
  const { page, requests } = await fixture(t, { decision: 'information', message: 'Please revise enrollment.' });
  await page.getByText('Please revise enrollment.').waitFor();
  await page.getByText('Edit application or add evidence').click();
  await page.getByLabel('Total students').fill('450');
  await page.getByText('Save revision').click();
  await page.getByText('Awaiting SchoolPilot approval').waitFor();
  assert.equal(requests.find(r => r.path === '/onboarding/revise').body.studentCount, 450);
  assert.equal(requests.at(-1).auth, 'Bearer revision-secret');
});

test('buyer links have no IT setup and require matching order totals', async t => {
  const { page, requests } = await fixture(t, { role: 'buyer', decision: 'approved', verified: undefined, emailVerified: undefined });
  await page.getByLabel('Purchase order number').fill('PO-2026');
  await page.getByLabel('School on the order').fill(application.schoolName);
  for (const name of ['ClassPilot', 'PassPilot']) await page.getByRole('checkbox', { name }).check();
  await page.getByLabel('Student count').fill('180');
  await page.getByLabel('Annual total').fill('721');
  await page.getByRole('checkbox', { name: /authorized/ }).check();
  const submit = page.getByRole('button', { name: 'Confirm purchase order' });
  await submit.click();
  await page.getByRole('alert').waitFor();
  assert.equal(await page.getByText('Student roster', { exact: true }).count(), 0);
  assert.equal(requests.some(r => r.path === '/onboarding/po'), false);
  await page.getByLabel('Annual total').fill('900');
  await submit.click();
  await page.getByText(/Purchase order submitted/).waitFor();
  const order = requests.find(r => r.path === '/onboarding/po');
  assert.equal(order.body.version, application.quote.version);
  assert.equal(order.body.totalCents, 90000);
});

test('Google Directory CSV preview excludes extra columns and PassPilot requires no device', async t => {
  const { page, requests } = await fixture(t, {
    decision: 'approved', setup: {}, releaseReady: ['PASSPILOT'],
    quote: { ...application.quote, products: ['PASSPILOT'], totalCents: 72000 },
  });
  await page.getByLabel('Student roster CSV').setInputFiles({
    name: 'students.csv', mimeType: 'text/csv',
    buffer: Buffer.from('First Name [Required],Last Name [Required],Email Address [Required],Grade,Password [Required]\r\n"Alex, Jr.",Fox,alex@students.maple.example,7,omitted'),
  });
  await page.getByText('Preview roster').click();
  await page.getByText('Import 1 student').click();
  const preview = requests.find(r => r.body?.action === 'preview');
  assert.deepEqual(preview.body.rows, [{ firstName: 'Alex, Jr.', lastName: 'Fox', email: 'alex@students.maple.example', gradeLevel: '7' }]);
  await page.getByLabel('Teacher name').fill('Teacher A');
  await page.getByLabel('Class name').fill('Science');
  assert.equal(await page.getByText('Issue practice pass').count(), 0);
  await page.getByLabel('Teacher email').fill('teacher@maple.example');
  await page.getByLabel(/Grade level/).fill('7');
  await page.getByText('Save class and assign students').click();
  await page.getByText('Issue practice pass').click();
  await page.getByText('Return practice pass').click();
  await page.getByText('Checks passed').waitFor();
  const classroom = requests.find(r => r.path === '/onboarding/setup/classroom');
  assert.equal(classroom.body.product, 'PASSPILOT');
  assert.equal(classroom.body.gradeLevel, '7');
  assert.equal(requests.find(r => r.body?.action === 'issue').body.className, 'Science');
  assert.equal(await page.getByText(/Chromebook/).count(), 0);
});

test('mixed schools must choose device groups and can retry release independently', async t => {
  const { page, requests } = await fixture(t, {
    decision: 'approved', setup: { rosterCount: 2 }, poAcceptedAt: '2026-07-20',
    activated: { PASSPILOT: '2026-08-01' }, termStart: '2026-08-01', renewalAt: '2027-08-01',
  });
  await page.getByText('Activated Aug 1, 2026 · Renews Aug 1, 2027').waitFor();
  assert.equal(await page.locator('input[name=mode]:checked').count(), 0);
  await page.getByRole('radio', { name: 'Both' }).check();
  await page.getByLabel('Assigned device group').fill('Grade 8');
  await page.getByLabel('Shared device group').fill('Cart A');
  await page.getByLabel('First test student email').fill('t1@students.maple.example');
  await page.getByLabel('Second test student email').fill('t2@students.maple.example');
  await page.getByText('Save device groups').click();
  await page.getByText(/Device groups saved/).waitFor();
  const devices = requests.find(r => r.body?.action === 'devices');
  assert.equal(devices.body.mode, 'both');
  assert.equal(devices.body.sharedGroup, 'Cart A');
  await page.getByText('Refresh status').click();
  await page.getByText(/Status refreshed/).waitFor();
  assert.ok(requests.some(r => r.body?.action === 'refresh'));
});

test('non-owner super administrators can only review read-only application details', async t => {
  const { page } = await fixture(t, { role: 'owner', canReview: false }, '', true);
  await page.getByText('Annual quote · $900.00').waitFor();
  assert.equal(await page.getByLabel('Owner decision').count(), 0);
  assert.equal(await page.evaluate(() => document.body.scrollWidth > innerWidth), false);
  assert.equal(await page.getByText('Create School', { exact: true }).count(), 1);
  assert.equal(await page.getByText('Delete', { exact: true }).count(), 1);
});

test('owner review submits the correct version and verification evidence', async t => {
  const { page, requests } = await fixture(t, { role: 'owner', canReview: true }, '', true);
  await page.getByLabel('Owner decision').selectOption('approved');
  await page.getByLabel(/Verification evidence/).fill('Verified both domains by district reference.');
  await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/super-admin/inquiries')),
    page.getByRole('button', { name: 'Approve school' }).click(),
  ]);
  const review = requests.find(r => r.path === '/onboarding/review/maple');
  assert.equal(review.body.version, 'v1');
  assert.equal(review.body.decision, 'approved');
});

test('paused admissions retain a resume path and explain activation delays', async t => {
  const { page } = await fixture(t, {}, '', false, false);
  await page.getByText('New applications paused').waitFor();
  assert.equal(await page.getByLabel('Total students').count(), 0);
  await page.getByRole('button', { name: 'Resume application' }).click();
  await page.getByText(/approvals and activations are paused/).waitFor();
  await page.getByLabel('IT email').waitFor();
});

test('GoPilot-only schools use practice dismissal records without device tasks', async t => {
  const { page, requests } = await fixture(t, {
    decision: 'approved', setup: { rosterCount: 180 }, releaseReady: ['GOPILOT'],
    quote: { ...application.quote, products: ['GOPILOT'], totalCents: 72000 },
  });
  await page.getByLabel('Teacher name').fill('Teacher A');
  await page.getByLabel('Homeroom').fill('Room 4');
  await page.getByLabel('Teacher email').fill('teacher@maple.example');
  await page.getByLabel('Dismissal time').fill('15:00');
  await page.getByText('Save homeroom and assign students').click();
  await page.getByText('Record practice arrival').click();
  await page.getByText('Release practice student').click();
  await page.getByText('Checks passed').waitFor();
  assert.equal(requests.find(r => r.body?.action === 'arrive').body.dismissalTime, '15:00');
  assert.equal(await page.getByText(/Chromebook/).count(), 0);
});

test('extra students hold back setup only until the first app is active', async t => {
  const grown = { decision: 'approved', setup: { rosterCount: 181 }, paidAt: '2026-07-20', releaseReady: ['CLASSPILOT', 'PASSPILOT'] };
  const overLimit = 'Ask SchoolPilot to update the order to cover your roster.';
  const before = await fixture(t, grown);
  await before.page.getByText(overLimit).first().waitFor();
  assert.equal(await before.page.getByText(overLimit).count(), 2);
  const after = await fixture(t, { ...grown, activated: { CLASSPILOT: '2026-08-01' }, termStart: '2026-08-01', renewalAt: '2027-08-01' });
  await after.page.getByLabel('Teacher name').waitFor();
  assert.equal(await after.page.getByText(overLimit).count(), 0);
});

test('a declined school can see the decision and cannot enter setup or purchasing', async t => {
  const { page } = await fixture(t, { decision: 'declined', message: 'Unable to verify the campus.' });
  await page.getByText('Unable to verify the campus.').waitFor();
  assert.equal(await page.getByRole('button', { name: /invoice|order|setup|edit application/i }).count(), 0);
});

test('a shared student domain conflict blocks ClassPilot with guidance while an active app stays visible', async t => {
  const { page } = await fixture(t, {
    decision: 'approved', setup: { rosterCount: 12, domainConflict: true },
    activated: { PASSPILOT: '2026-08-01' }, termStart: '2026-08-01', renewalAt: '2027-08-01',
  });
  await page.getByRole('alert').getByText('Student domain conflict').waitFor();
  await page.getByText('Activated Aug 1, 2026 · Renews Aug 1, 2027').waitFor();
  assert.equal(await page.getByLabel('Student roster CSV').count(), 0);
});

test('confirmed email awaiting manual approval still permits the DNS check', async t => {
  const { page } = await fixture(t, { verified: false, emailVerified: true, challenge: 'mock-value' });
  await page.getByText('Awaiting SchoolPilot approval', { exact: true }).waitFor();
  await page.getByText('_schoolpilot.maple.example', { exact: true }).waitFor();
  await page.getByText('_schoolpilot.students.maple.example', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Check DNS again' }).waitFor();
  assert.equal(await page.getByText('Request invoice').count(), 0);
});

test('accepted PO keeps invoice payment open and shows private policies only on demand', async t => {
  const { page, requests } = await fixture(t, {
    decision: 'approved', poAcceptedAt: '2026-07-20', poRef: 'PO-2026', invoiceUrl: 'https://invoice.stripe.com/example',
    setup: { rosterCount: 5, classpilot: { mode: 'both', assignedGroup: 'Grade 7', sharedGroup: 'Cart A' } },
  });
  await page.getByText('Purchase order accepted').waitFor();
  await page.getByRole('link', { name: 'Pay invoice' }).waitFor();
  assert.equal(requests.some(r => r.path.endsWith('/policy')), false);
  await page.getByText('Show managed policy and test details').click();
  for (const name of ['Download assigned policy', 'Download shared policy']) {
    await page.getByRole('button', { name }).waitFor();
  }
  assert.equal(await page.locator('pre').count(), 2);
  assert.equal(await page.evaluate(() => document.body.scrollWidth > innerWidth), false);
  await page.getByText('Hide private details').click();
  assert.equal(await page.locator('pre').count(), 0);
  assert.equal(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes('synthetic-shared')), false);
});

test('first administrator password is optional, confirmed twice and rotates the link', async t => {
  const { page, requests } = await fixture(t, { decision: 'approved', needsPassword: true });
  await page.getByText('Set a password instead').click();
  const form = page.getByRole('form', { name: 'Administrator password' });
  await form.getByLabel('New password', { exact: true }).fill('SyntheticExample3');
  await form.getByLabel('Confirm new password').fill('SyntheticExample5');
  await form.getByRole('button', { name: 'Save password' }).click();
  await form.getByText('Passwords do not match.').waitFor();
  assert.equal(requests.some(r => r.path === '/onboarding/password'), false);
  await form.getByLabel('Confirm new password').fill('SyntheticExample3');
  await form.getByRole('button', { name: 'Save password' }).click();
  await page.getByText(/Password saved/).waitFor();
  assert.equal(requests.at(-1).auth, 'Bearer new-link-secret');
  assert.equal(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes('SyntheticExample3')), false);
});
