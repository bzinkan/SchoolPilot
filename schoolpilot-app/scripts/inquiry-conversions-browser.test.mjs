// Run after npm run build. No external traffic, live inquiries or real ad events.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';

const site = 'https://school-pilot.net';
const click = 'gAAAAAB1234567890abcdefghijklmnopqrstuvwxyz_1234567890';
const campaign = '/?utm_source=chatgpt&utm_medium=cpc&utm_campaign=schoolpilot_chromebooks_hall_passes&utm_content=synthetic';
const ad = campaign + '&oppref=' + click;
const dist = new URL('../dist/', import.meta.url);
let browser;
before(async () => {
  assert.ok(existsSync(new URL('index.html', dist)), 'Build the web app first');
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
});
after(() => browser?.close());

async function inquiry(t, { arrival = ad, product = false, gpc = false, retry = false, session = 401 } = {}) {
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
  t.after(() => context.close());
  if (gpc) await context.addInitScript(() => Object.defineProperty(navigator, 'globalPrivacyControl', { value: true }));
  const events = [], forms = [], errors = [];
  let accepted = false;
  context.on('request', req => {
    if (new URL(req.url()).hostname.endsWith('.openai.com')) {
      if (!accepted) errors.push('Ad event before successful inquiry');
      events.push(req);
    }
  });
  await context.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.hostname.endsWith('.openai.com')) return route.fulfill({ status: 204 });
    if (url.origin !== site) return route.abort();
    if (url.pathname === '/api/auth/me' && forms.length) {
      return route.fulfill({ status: session, json: session === 200 ? { user: { id: 'signed-in' } } : {} });
    }
    if (url.pathname === '/api/auth/csrf') return route.fulfill({ json: { csrfToken: 'synthetic' } });
    if (url.pathname === '/api/onboarding/config') return route.fulfill({ json: { enabled: false } });
    if (url.pathname === '/api/admin/school-inquiries' && req.method() === 'POST') {
      forms.push(req.postDataJSON());
      if (retry && forms.length === 1) return route.fulfill({ status: 400, json: { error: 'Test rejection' } });
      accepted = true;
      return route.fulfill({ status: 201, json: { success: true, message: 'Inquiry received' } });
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 401, json: {} });
    const path = req.isNavigationRequest() ? 'index.html' : url.pathname.slice(1);
    if (!/^(?:assets\/)?[\w.-]+\.[\w]+$/.test(path)) return route.abort();
    const file = fileURLToPath(new URL(path, dist));
    return existsSync(file) ? route.fulfill({ path: file }) : route.abort();
  });

  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(site + arrival);
  if (product) {
    await page.locator('#products a[href="/products/classpilot"]').click();
    await page.getByRole('link', { name: /request information/i }).first().click();
  } else {
    await page.locator('#pricing a[href="/get-started"]').click();
  }
  await page.getByPlaceholder('Lincoln Elementary').fill('Canary Academy');
  assert.equal(page.url(), site + '/get-started');
  await page.getByPlaceholder('lincoln.k12.oh.us', { exact: true }).fill('canary.example');
  await page.getByPlaceholder('Jane Smith').fill('Canary Director');
  await page.getByPlaceholder('jsmith@lincoln.k12.oh.us').fill('director@canary.example');
  await page.getByRole('spinbutton').fill('287');
  await page.locator('textarea').fill('Private canary text');
  const consent = page.getByRole('checkbox', { name: /18/ });
  const submit = page.getByRole('button', { name: /^Request Information$/i });
  async function send(expectLead = false) {
    assert.equal(events.length, 0, 'No event on arrival, navigation or consent');
    const requested = expectLead ? page.waitForRequest('https://bzr.openai.com/**') : null;
    await submit.click();
    if (retry) {
      await page.getByText('Test rejection').waitFor();
      assert.equal(events.length, 0, 'No event on an unsuccessful inquiry');
      await submit.click();
    }
    await page.getByText("We're on it!").waitFor();
    if (requested) await requested;
    await page.waitForLoadState('networkidle');
    assert.equal(forms.length, retry ? 2 : 1);
    assert.doesNotMatch(JSON.stringify(forms), /oppref|gAAAAAB|utm_/);
    assert.deepEqual(errors, []);
  }
  return { consent, events, send };
}

for (const product of [false, true]) {
  test(product ? 'product path and retry record only the successful inquiry' : 'consented pricing inquiry emits one minimal lead', async t => {
    const { consent, events, send } = await inquiry(t, { product, retry: product });
    assert.equal(await consent.isChecked(), false);
    await consent.check();
    await send(true);
    assert.equal(events.length, 1);
    const [event] = events;
    assert.equal(event.method(), 'GET');
    assert.equal(event.resourceType(), 'image');
    assert.equal(event.postData(), null);
    assert.ok(!event.headers().referer || event.headers().referer === site + '/');
    const url = new URL(event.url());
    assert.equal(url.origin + url.pathname, 'https://bzr.openai.com/v1/sdk/events');
    const params = url.searchParams;
    assert.ok(params.get('pid'));
    assert.deepEqual([...params.keys()].sort(), ['data[type]', 'event', 'event_id', 'oppref', 'pid']);
    assert.equal(params.get('event'), 'lead_created');
    assert.equal(params.get('data[type]'), 'customer_action');
    assert.equal(params.get('oppref'), click);
    assert.match(params.get('event_id') || '', /^[\w-]{16,}$/);
    assert.doesNotMatch(decodeURIComponent(url.search), /canary|director|private|contact|schoolName|estimatedStudents|utm_/i);
  });
}

for (const [name, options] of [
  ['no opt-in', {}],
  ['campaign tags without click attribution', { arrival: campaign }],
  ['invalid click attribution', { arrival: campaign + '&oppref=invalid' }],
  ['duplicate click reference', { arrival: ad + '&oppref=' + click }],
  ['Global Privacy Control', { gpc: true }],
  ['sign-in in another tab', { session: 200 }],
  ['inconclusive session check', { session: 503 }],
]) {
  test(name + ' allows the inquiry without sending an event', async t => {
    const { consent, events, send } = await inquiry(t, options);
    if (name !== 'no opt-in' && await consent.isVisible() && await consent.isEnabled()) await consent.check();
    await send();
    assert.equal(events.length, 0);
  });
}
