#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { fromZonedTime } from 'date-fns-tz';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, '..');
const viteEntry = path.join(projectRoot, 'node_modules', 'vite', 'bin', 'vite.js');
const distIndex = path.join(projectRoot, 'dist', 'index.html');
const host = '127.0.0.1';
const port = Number(process.env.PREVIEW_SMOKE_PORT ?? '4173');
export const baseUrl = `http://${host}:${port}`;
const timeoutMilliseconds = 30_000;

export const personas = {
  anonymous: {
    schoolId: null,
    auth: {
      user: null,
      memberships: [],
      licenses: {},
    },
  },
  classpilotTeacher: {
    schoolId: 'preview-classpilot-school',
    auth: {
      activeSchoolId: 'preview-classpilot-school',
      user: {
        id: 'preview-classpilot-teacher',
        email: 'preview-classpilot-teacher@example.invalid',
        firstName: 'Preview',
        lastName: 'Teacher',
        isSuperAdmin: false,
      },
      memberships: [
        {
          id: 'preview-alternate-membership',
          schoolId: 'preview-alternate-school',
          schoolName: 'Preview Alternate School',
          schoolSlug: 'preview-alternate-school',
          schoolTimezone: 'America/Chicago',
          role: 'teacher',
        },
        {
          id: 'preview-classpilot-membership',
          schoolId: 'preview-classpilot-school',
          schoolName: 'Preview ClassPilot School',
          schoolSlug: 'preview-classpilot-school',
          schoolTimezone: 'America/New_York',
          role: 'teacher',
        },
      ],
      licenses: {
        classPilot: true,
        passPilot: false,
        goPilot: false,
      },
    },
  },
  unlicensedTeacher: {
    schoolId: 'preview-unlicensed-school',
    auth: {
      activeSchoolId: 'preview-unlicensed-school',
      user: {
        id: 'preview-unlicensed-teacher',
        email: 'preview-unlicensed-teacher@example.invalid',
        firstName: 'Preview',
        lastName: 'Unlicensed Teacher',
        isSuperAdmin: false,
      },
      memberships: [
        {
          id: 'preview-unlicensed-membership',
          schoolId: 'preview-unlicensed-school',
          schoolName: 'Preview Unlicensed School',
          schoolSlug: 'preview-unlicensed-school',
          schoolTimezone: 'America/New_York',
          role: 'teacher',
        },
      ],
      licenses: {
        classPilot: false,
        passPilot: false,
        goPilot: false,
      },
    },
  },
  gopilotHistoricalParent: {
    schoolId: 'preview-gopilot-school',
    auth: {
      user: {
        id: 'preview-gopilot-parent',
        email: 'preview-gopilot-parent@example.invalid',
        firstName: 'Preview Parent',
        lastName: 'User',
        isSuperAdmin: false,
      },
      memberships: [
        {
          id: 'preview-gopilot-membership',
          schoolId: 'preview-gopilot-school',
          schoolName: 'Preview GoPilot School',
          schoolSlug: 'preview-gopilot-school',
          schoolTimezone: 'America/New_York',
          dismissalTime: '15:00',
          carNumber: '42',
          role: 'parent',
          gopilotRole: 'parent',
        },
      ],
      licenses: {
        classPilot: false,
        passPilot: false,
        goPilot: true,
      },
    },
  },
};

// Token handoff tests isolate authentication ordering from tenant switching.
// The multi-school persona above remains dedicated to stale-school recovery.
const classpilotLoginPersona = {
  ...personas.classpilotTeacher,
  auth: {
    ...personas.classpilotTeacher.auth,
    memberships: personas.classpilotTeacher.auth.memberships.filter(
      (membership) =>
        membership.schoolId === personas.classpilotTeacher.schoolId
    ),
  },
};

async function assertClassPilotDashboard(page) {
  await page
    .getByRole('heading', { name: 'ClassPilot', exact: true })
    .waitFor({ state: 'visible' });
  await page
    .locator('header')
    .getByText('Preview ClassPilot School', { exact: true })
    .waitFor({ state: 'visible' });
  await page.getByTestId('scheduled-class-banner').getByText('No class active', { exact: true }).waitFor();
  assert.equal(await page.getByTestId('badge-connection-status').count(), 0, 'idle has no perpetual refresh badge');
  await page.getByTestId('button-dashboard-account').waitFor({ state: 'visible' });
  await page.getByTestId('button-my-settings').waitFor({ state: 'visible' });
}

const cases = [
  {
    requestedPath: '/',
    expectedPath: '/',
    persona: personas.anonymous,
    assertion: async (page) => {
      await page
        .getByRole('heading', { level: 1, name: 'School management tools that work together' })
        .waitFor({ state: 'visible' });
      await page.getByRole('link', { name: 'Sign in', exact: true }).waitFor();
      const products = page.getByRole('region', { name: 'A day with SchoolPilot' });
      assert.deepEqual(
        await products.getByRole('link').evaluateAll(links => links.map(link => link.pathname)),
        ['/products/classpilot', '/products/passpilot', '/products/gopilot']
      );
      const pricing = page.getByRole('region', { name: 'Pricing', exact: true });
      assert.deepEqual(
        await pricing.locator('tbody tr').evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.innerText.replace(/\s+/g, ' ')))),
        [
          ['Any one app Schools with 750 to 1,000 students pay a flat $3,000. Over 1,000 students, it’s $3 each.', '$4'],
          ['Any two apps', '$5'],
          ['All three apps', '$6'],
        ]
      );
      await pricing.getByText('The smallest yearly order is $99.', { exact: true }).waitFor();
      await page.locator('header').getByRole('link', { name: 'Pricing', exact: true }).click();
      await page.waitForFunction(() => {
        const box = document.getElementById('pricing').getBoundingClientRect();
        return box.top >= -1 && box.top < window.innerHeight / 2;
      });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const play = page.getByRole('button', { name: 'Play airplanes' });
      await play.click();
      await page.getByRole('button', { name: 'Pause airplanes' }).press('Enter');
      await play.waitFor();
      await page.waitForFunction(() => document.querySelector('svg.sd-scene')?.animationsPaused());
      const footer = page.locator('footer');
      await footer.getByRole('link', { name: 'Privacy', exact: true }).waitFor();
      assert.equal(await footer.locator('a[href="/ai-transparency"]').count(), 0);
    },
    surface: 'public homepage for signed-out visitors',
  },
  ...['classpilot', 'passpilot', 'gopilot'].map(product => ({
    requestedPath: '/products/' + product,
    expectedPath: '/products/' + product,
    persona: personas.anonymous,
    assertion: async page => {
      const preview = page.locator('img[src="/previews/' + product + '.webp"]');
      await preview.waitFor();
      await preview.evaluate(image => image.decode());
      assert.equal(await preview.evaluate(image => image.naturalWidth), 1440);
      if (product === 'classpilot') {
        const roster = page.locator('img[src="/previews/classpilot-roster.webp"]');
        await roster.scrollIntoViewIfNeeded();
        await roster.evaluate(image => image.decode());
      }
    },
    surface: 'public ' + product + ' dashboard preview',
  })),
  {
    requestedPath: '/ai-transparency',
    expectedPath: '/privacy',
    expectRedirect: true,
    persona: personas.anonymous,
    assertion: async page => {
      await page.getByRole('heading', { name: 'Privacy Policy', level: 1 }).waitFor();
      const commitment = page.getByRole('link', { name: 'ClassPilot will follow the Chrome Web Store User Data Policy, including its Limited Use requirements, when handling extension data.', exact: true });
      assert.equal(await commitment.getAttribute('href'), 'https://developer.chrome.com/docs/webstore/program-policies/limited-use');
      assert.equal(await page.getByText('AI Transparency', { exact: true }).count(), 0);
    },
    surface: 'legacy privacy disclosure bookmark',
  },
  {
    requestedPath: '/',
    expectedPath: '/classpilot',
    expectRedirect: true,
    persona: personas.classpilotTeacher,
    assertion: assertClassPilotDashboard,
    surface: 'authenticated homepage redirect to licensed dashboard',
  },
  {
    requestedPath: '/',
    expectedPath: '/',
    persona: personas.unlicensedTeacher,
    assertion: async (page) => {
      await page
        .getByRole('heading', { level: 1, name: 'School management tools that work together' })
        .waitFor({ state: 'visible' });
    },
    surface: 'homepage fallback for authenticated user without a licensed dashboard',
  },
  {
    requestedPath: '/classpilot',
    expectedPath: '/classpilot',
    initialSchoolId: 'preview-deleted-school',
    persona: personas.classpilotTeacher,
    assertion: assertClassPilotDashboard,
    surface: 'licensed teacher dashboard with stale-school recovery',
  },
  {
    requestedPath: '/passpilot/kiosk',
    expectedPath: '/passpilot/kiosk',
    persona: personas.anonymous,
    assertion: async (page) => {
      await page
        .getByRole('heading', { name: 'Kiosk Setup Required', exact: true })
        .waitFor({ state: 'visible' });
      await page
        .getByText('?school=YOUR_SCHOOL_ID', { exact: true })
        .waitFor({ state: 'visible' });
    },
    surface: 'public kiosk setup guard',
  },
  {
    requestedPath: '/gopilot/parent',
    expectedPath: '/gopilot/parent',
    persona: personas.gopilotHistoricalParent,
    assertion: async (page) => {
      await page
        .getByRole('heading', { name: 'GoPilot staff access is unavailable', exact: true })
        .waitFor({ state: 'visible' });
      await page
        .getByRole('button', { name: 'Sign out', exact: true })
        .waitFor({ state: 'visible' });
    },
    surface: 'retired parent route without parent-data calls',
  },
  {
    requestedPath: '/classpilot/my-settings/today',
    expectedPath: '/classpilot/my-settings/today',
    persona: personas.classpilotTeacher,
    assertion: async page => {
      await page.getByRole('heading', { name: 'Today’s schedule', exact: true }).waitFor({ state: 'visible' });
      await page.getByText('New period swaps are not available at your school yet.', { exact: false }).waitFor({ state: 'visible' });
    },
    surface: 'Today’s schedule retains a read-only surface while runtime is off',
  },
  {
    requestedPath: '/classpilot/my-settings/manual-today',
    expectedPath: '/classpilot/my-settings/today',
    expectRedirect: true,
    persona: personas.classpilotTeacher,
    assertion: async page => {
      await page.getByRole('heading', { name: 'Today’s schedule', exact: true }).waitFor({ state: 'visible' });
    },
    surface: 'former teacher manual-day link redirects to Today’s schedule',
  },
  {
    requestedPath: '/preview-smoke/unknown-route',
    expectedPath: '/classpilot',
    expectRedirect: true,
    persona: personas.classpilotTeacher,
    assertion: assertClassPilotDashboard,
    surface: 'authenticated catch-all redirect to licensed default',
  },
];

function fail(message) {
  throw new Error(`frontend_preview_smoke_failed: ${message}`);
}

function validateInputs() {
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65_535) {
    fail('invalid preview port');
  }
  if (!existsSync(viteEntry)) fail('Vite entry point is missing');
  if (!existsSync(distIndex)) fail('dist/index.html is missing; build first');
}

function startPreview() {
  const output = [];
  const child = spawn(
    process.execPath,
    [
      viteEntry,
      'preview',
      '--host',
      host,
      '--port',
      String(port),
      '--strictPort',
    ],
    {
      cwd: projectRoot,
      env: {
        ...process.env,
        BROWSER: 'none',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );

  const remember = (chunk) => {
    output.push(String(chunk));
    if (output.length > 40) output.shift();
  };
  child.stdout.on('data', remember);
  child.stderr.on('data', remember);

  return { child, output };
}

async function waitForPreview(child, output) {
  const deadline = Date.now() + timeoutMilliseconds;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      fail(
        `preview exited before readiness with code ${child.exitCode}: ` +
          output.join('').trim().slice(-2_000)
      );
    }
    try {
      const response = await fetch(`${baseUrl}/`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(1_000),
      });
      if (response.status === 200) return;
    } catch {
      // The preview listener may not be ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  fail('preview readiness timed out');
}

async function stopPreview(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 5_000)),
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

function apiFailure(code) {
  throw new Error(code);
}

function requestHeaders(request) {
  return Object.fromEntries(
    Object.entries(request.headers()).map(([name, value]) => [
      name.toLowerCase(),
      value,
    ])
  );
}

// The login page asks which sign-in buttons to show before anyone is signed in;
// this public call carries no credential and is not a protected request.
async function fulfillPublicAuthProviders(route) {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ google: true, microsoft: false }),
  });
}

function assertExactQuery(requestUrl, expectedEntries) {
  const actualEntries = [...requestUrl.searchParams.entries()].sort();
  const normalizedExpected = [...expectedEntries].sort();
  if (
    actualEntries.length !== normalizedExpected.length ||
    actualEntries.some(
      ([name, value], index) =>
        name !== normalizedExpected[index][0] ||
        value !== normalizedExpected[index][1]
    )
  ) {
    apiFailure('preview_api_query_invalid');
  }
}

function dateInTimezone(date, timezone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function validateApiRequestEnvelope(
  testCase,
  request,
  requestUrl,
  expectedSchoolId = testCase.persona.schoolId
) {
  if (requestUrl.origin !== baseUrl) {
    apiFailure('preview_api_origin_invalid');
  }
  if (request.method() !== 'GET') {
    apiFailure('preview_api_method_invalid');
  }

  const actualSchoolId = requestHeaders(request)['x-school-id'];
  if (
    (expectedSchoolId === null && actualSchoolId !== undefined) ||
    (expectedSchoolId !== null && actualSchoolId !== expectedSchoolId)
  ) {
    apiFailure('preview_api_school_binding_invalid');
  }
}

export function responseBodyFor(
  testCase,
  request,
  { now = new Date() } = {}
) {
  const requestUrl = new URL(request.url());
  const { pathname } = requestUrl;
  const noQuery = () => assertExactQuery(requestUrl, []);
  if (
    pathname === '/api/onboarding/config' &&
    testCase.requestedPath === '/' &&
    [personas.anonymous, personas.unlicensedTeacher].includes(testCase.persona)
  ) {
    // The public flag is read without a school, even on the fallback homepage.
    validateApiRequestEnvelope(testCase, request, requestUrl, null);
    noQuery();
    return { enabled: false };
  }
  validateApiRequestEnvelope(testCase, request, requestUrl);

  if (pathname === '/api/auth/me') {
    noQuery();
    return testCase.persona.auth;
  }

  if (testCase.persona === personas.anonymous) {
    apiFailure('preview_api_request_not_allowlisted');
  }

  if (testCase.persona === personas.gopilotHistoricalParent) {
    apiFailure('preview_api_request_not_allowlisted');
  }

  // Login handoff uses the same teacher with one membership to avoid a school
  // picker. Its protected reads still need the exact allowlisted fixtures.
  if (testCase.persona !== personas.classpilotTeacher && testCase.persona !== classpilotLoginPersona) {
    apiFailure('preview_api_persona_invalid');
  }

  const activeMembership = testCase.persona.auth.memberships.find(
    membership => membership.schoolId === testCase.persona.schoolId
  );
  const schoolTimezone = activeMembership?.schoolTimezone || 'America/New_York';
  const schoolDate = dateInTimezone(now, schoolTimezone);
  const nextDate = new Date(`${schoolDate}T00:00:00.000Z`);
  nextDate.setUTCDate(nextDate.getUTCDate() + 1);
  const resumesOn = nextDate.toISOString().slice(0, 10);
  const classpilotResponses = {
    '/api/mydesk/capabilities': { enabled: false },
    // The dashboard reads the viewer's own preferences once for the theme
    // layer; themes stay off in the preview so the console renders Default.
    '/api/classpilot/teacher/preferences': {
      schoolId: testCase.persona.schoolId,
      revision: 0,
      maxTabsPerStudent: null,
      schoolMaxTabsPerStudent: 6,
      effectiveMaxTabsPerStudent: 6,
      dashboardTheme: null,
      effectiveDashboardTheme: null,
      dashboardThemesEnabled: false,
      dashboardThemeUploadsEnabled: false,
    },
    '/api/classpilot/dashboard-activity': {
      enabled: false,
      schoolId: testCase.persona.schoolId,
      viewerId: testCase.persona.auth.user.id,
      revision: 'activity-v1:preview-disabled',
      serverTime: now.toISOString(),
      current: null,
      activities: [],
      next: null,
      nextBoundaryAt: null,
    },
    '/api/classpilot/school-day-status': {
      schoolLocalDate: schoolDate,
      schoolTimezone,
      evaluatedAt: now.toISOString(),
      validUntil: fromZonedTime(`${resumesOn}T00:00:00`, schoolTimezone).toISOString(),
      calendarClosed: false,
      classpilotInstructionalOverride: null,
    },
    '/api/classpilot/groups/manual-today': {
      schoolDate,
      timezone: schoolTimezone,
      resumesOn,
      resumesAt: fromZonedTime(`${resumesOn}T00:00:00`, schoolTimezone).toISOString(),
      canManageManualToday: false,
      teacherManualTodayAllowed: false,
      classes: [],
    },
    '/api/classpilot/today-schedule': {
      enabled: false, schoolDate, timeZone: schoolTimezone,
      resumesAt: fromZonedTime(`${resumesOn}T00:00:00`, schoolTimezone).toISOString(),
      canRequest: false, permissionSettingEnabled: false, classes: [], changes: [],
    },
    '/api/students-aggregated': { students: [] },
    '/api/settings': { settings: {} },
    '/api/flight-paths': { flightPaths: [] },
    '/api/block-lists': { blockLists: [] },
    '/api/sessions/active': { session: null },
    '/api/teacher/groups': { groups: [] },
    '/api/coverage/contexts': { contexts: [] },
    '/api/coverage/summary': {
      revision: 'coverage-v1:6hPA0vMwkd-Q454ouBPUBscd2jW89P3Ij7xF2T-GcVw',
      availableStudentCount: 0,
      claimedStudentCount: 0,
      activeContextCount: 0,
    },
    '/api/coverage/capabilities': {},
    '/api/coverage/available-students': {
      students: [],
      scheduledCoverageGroups: [],
    },
    '/api/coverage/claimed-students': { students: [] },
    '/api/coverage/reroute-targets': { targets: [] },
    '/api/classpilot/scheduled-conflicts': { conflicts: [] },
    '/api/classpilot/schedule-changes/today': { changes: [] },
    '/api/admin/attendance': { records: [] },
  };
  if (!Object.hasOwn(classpilotResponses, pathname)) {
    apiFailure('preview_api_request_not_allowlisted');
  }
  if (pathname === '/api/admin/attendance') {
    const activeMembership = testCase.persona.auth.memberships.find(
      (membership) => membership.schoolId === testCase.persona.schoolId
    );
    assertExactQuery(requestUrl, [
      [
        'date',
        dateInTimezone(
          now,
          activeMembership?.schoolTimezone || 'America/New_York'
        ),
      ],
    ]);
  } else {
    noQuery();
  }
  return classpilotResponses[pathname];
}

async function verifyCase(browser, testCase) {
  const context = await browser.newContext({
    baseURL: baseUrl,
    serviceWorkers: 'block',
  });
  await context.addInitScript((schoolId) => {
    if (schoolId) {
      window.localStorage.setItem('sp_activeSchoolId', schoolId);
    } else {
      window.localStorage.removeItem('sp_activeSchoolId');
    }
  }, testCase.initialSchoolId ?? testCase.persona.schoolId);
  const page = await context.newPage();
  const browserErrors = [];
  let apiFailureCode = null;
  let authBootstrapRequests = 0;

  const assertApiRequestsAllowlisted = () => {
    if (apiFailureCode) {
      fail(`${testCase.requestedPath} ${apiFailureCode}`);
    }
  };

  page.on('pageerror', (error) => {
    browserErrors.push(`pageerror:${error.message}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') {
      browserErrors.push(`console:${message.text()}`);
    }
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (
      url.origin === baseUrl &&
      !url.pathname.startsWith('/api/') &&
      response.status() >= 400
    ) {
      browserErrors.push(`response:${response.status()}:${url.pathname}`);
    }
  });
  page.on('requestfailed', (request) => {
    const url = new URL(request.url());
    browserErrors.push(
      `requestfailed:${url.origin === baseUrl ? url.pathname : 'cross-origin'}`
    );
  });

  await page.routeWebSocket('**/ws', (webSocket) => {
    webSocket.onMessage(() => {});
  });
  await page.route('**/api/**', async (route) => {
    try {
      const request = route.request();
      const requestUrl = new URL(request.url());
      let body;
      if (
        testCase.initialSchoolId !== undefined &&
        requestUrl.pathname === '/api/auth/me'
      ) {
        authBootstrapRequests += 1;
        validateApiRequestEnvelope(
          testCase,
          request,
          requestUrl,
          testCase.initialSchoolId
        );
        assertExactQuery(requestUrl, []);
        body = testCase.persona.auth;
      } else {
        body = responseBodyFor(testCase, request);
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    } catch (error) {
      apiFailureCode =
        error instanceof Error &&
        [
          'preview_api_request_not_allowlisted',
          'preview_api_persona_invalid',
          'preview_api_origin_invalid',
          'preview_api_method_invalid',
          'preview_api_school_binding_invalid',
          'preview_api_resource_binding_invalid',
          'preview_api_query_invalid',
        ].includes(error.message)
          ? error.message
          : 'preview_api_stub_runtime_failure';
      await route.abort('blockedbyclient');
    }
  });
  await page.route('https://fonts.googleapis.com/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/css',
      body: '',
    });
  });
  await page.route('https://fonts.gstatic.com/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/octet-stream',
      body: '',
    });
  });

  try {
    const response = await page.goto(testCase.requestedPath, {
      waitUntil: 'networkidle',
      timeout: timeoutMilliseconds,
    });
    if (!response || response.status() !== 200) {
      fail(`${testCase.requestedPath} did not return the production shell`);
    }
    assertApiRequestsAllowlisted();
    await page.waitForURL(
      (url) => url.pathname === testCase.expectedPath,
      { timeout: timeoutMilliseconds }
    );
    const finalPath = new URL(page.url()).pathname;
    const wasRedirected = finalPath !== testCase.requestedPath;
    if (wasRedirected !== (testCase.expectRedirect === true)) {
      fail(
        `${testCase.requestedPath} ${
          testCase.expectRedirect ? 'did not use' : 'unexpectedly used'
        } a route redirect`
      );
    }
    await testCase.assertion(page);
    await page.waitForTimeout(250);
    assertApiRequestsAllowlisted();
    if (testCase.initialSchoolId !== undefined) {
      const repairedSchoolId = await page.evaluate(() =>
        window.localStorage.getItem('sp_activeSchoolId')
      );
      if (repairedSchoolId !== testCase.persona.schoolId) {
        fail(`${testCase.requestedPath} did not repair its stale school selection`);
      }
      if (authBootstrapRequests !== 1) {
        fail(
          `${testCase.requestedPath} bootstrapped auth ${authBootstrapRequests} times`
        );
      }
    }
    if (browserErrors.length > 0) {
      fail(
        `${testCase.requestedPath} emitted browser errors: ` +
          browserErrors.join(' | ').slice(0, 2_000)
      );
    }
    process.stdout.write(
      `preview_smoke_passed ${testCase.requestedPath} ` +
        `${testCase.surface}\n`
    );
  } finally {
    await context.close();
  }
}

async function verifyPasswordLoginHandoff(browser) {
  const context = await browser.newContext({
    baseURL: baseUrl,
    serviceWorkers: 'block',
  });
  await context.addInitScript(() => {
    window.localStorage.removeItem('sp_activeSchoolId');
  });

  const page = await context.newPage();
  const persona = classpilotLoginPersona;
  const freshToken = 'preview-fresh-login-token';
  let loginComplete = false;
  let loginRequests = 0;
  let initialMeRequests = 0;
  let postLoginMeRequests = 0;
  let protectedAuthorizationFailures = 0;
  let dashboardRequests = 0;

  await page.routeWebSocket('**/ws', (webSocket) => {
    webSocket.onMessage((message) => {
      try {
        if (JSON.parse(String(message)).type === 'auth') {
          webSocket.send(JSON.stringify({ type: 'auth-success' }));
        }
      } catch {
        // Ignore heartbeat/non-JSON messages in this focused auth test.
      }
    });
  });
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const requestUrl = new URL(request.url());
    const authorization = requestHeaders(request).authorization;

    if (requestUrl.pathname === '/api/auth/providers') {
      await fulfillPublicAuthProviders(route);
      return;
    }

    if (requestUrl.pathname === '/api/auth/login') {
      loginRequests += 1;
      loginComplete = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          token: freshToken,
          user: persona.auth.user,
          memberships: persona.auth.memberships,
        }),
      });
      return;
    }

    if (requestUrl.pathname === '/api/auth/me') {
      if (!loginComplete) {
        initialMeRequests += 1;
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Authentication required' }),
        });
        return;
      }

      postLoginMeRequests += 1;
      if (authorization !== `Bearer ${freshToken}`) {
        protectedAuthorizationFailures += 1;
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Authentication required' }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...persona.auth, token: freshToken }),
      });
      return;
    }

    dashboardRequests += 1;
    if (authorization !== `Bearer ${freshToken}`) {
      protectedAuthorizationFailures += 1;
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Authentication required' }),
      });
      return;
    }

    try {
      const body = responseBodyFor(
        { requestedPath: '/classpilot', persona },
        request
      );
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    } catch {
      await route.abort('blockedbyclient');
    }
  });
  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await page.route('https://fonts.gstatic.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/octet-stream',
      body: '',
    })
  );

  try {
    await page.goto('/login', {
      waitUntil: 'networkidle',
      timeout: timeoutMilliseconds,
    });
    await page
      .getByRole('button', { name: 'Sign in with email instead', exact: true })
      .click();
    await page.getByPlaceholder('you@school.edu').fill('teacher@example.invalid');
    await page.getByPlaceholder('Enter your password').fill('PreviewPassword1!');
    await page
      .getByRole('button', { name: 'Sign In with Email', exact: true })
      .click();

    await page.waitForURL((url) => url.pathname === '/classpilot', {
      timeout: timeoutMilliseconds,
    });
    await assertClassPilotDashboard(page);
    await page.waitForTimeout(250);

    if (loginRequests !== 1) fail(`password login requested ${loginRequests} times`);
    if (initialMeRequests !== 1) {
      fail(`initial auth bootstrap requested ${initialMeRequests} times`);
    }
    if (postLoginMeRequests !== 1) {
      fail(`post-login auth bootstrap requested ${postLoginMeRequests} times`);
    }
    if (protectedAuthorizationFailures !== 0) {
      fail(
        `password login exposed ${protectedAuthorizationFailures} protected requests before JWT publication`
      );
    }
    if (dashboardRequests === 0) fail('password login mounted no dashboard requests');

    process.stdout.write(
      'preview_smoke_passed /login atomic password JWT handoff\n'
    );
  } finally {
    await context.close();
  }
}

async function verifyOAuthCodeHandoff(browser) {
  const context = await browser.newContext({
    baseURL: baseUrl,
    serviceWorkers: 'block',
  });
  await context.addInitScript(() => {
    window.localStorage.removeItem('sp_activeSchoolId');
  });

  const page = await context.newPage();
  const persona = classpilotLoginPersona;
  const freshToken = 'preview-fresh-oauth-token';
  let csrfBootstrapRequests = 0;
  let exchangeRequests = 0;
  let initialMeRequests = 0;
  let postExchangeMeRequests = 0;
  let protectedAuthorizationFailures = 0;
  let dashboardRequests = 0;

  await page.routeWebSocket('**/ws', (webSocket) => {
    webSocket.onMessage((message) => {
      try {
        if (JSON.parse(String(message)).type === 'auth') {
          webSocket.send(JSON.stringify({ type: 'auth-success' }));
        }
      } catch {
        // Ignore heartbeat/non-JSON messages in this focused auth test.
      }
    });
  });
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const requestUrl = new URL(request.url());
    const authorization = requestHeaders(request).authorization;

    if (requestUrl.pathname === '/api/auth/providers') {
      await fulfillPublicAuthProviders(route);
      return;
    }

    if (requestUrl.pathname === '/api/auth/csrf') {
      csrfBootstrapRequests += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ csrfToken: 'preview-oauth-csrf-token' }),
      });
      return;
    }

    if (requestUrl.pathname === '/api/auth/exchange-code') {
      exchangeRequests += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ token: freshToken }),
      });
      return;
    }

    if (requestUrl.pathname === '/api/auth/me') {
      if (exchangeRequests === 0) {
        initialMeRequests += 1;
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Authentication required' }),
        });
        return;
      }

      postExchangeMeRequests += 1;
      if (authorization !== `Bearer ${freshToken}`) {
        protectedAuthorizationFailures += 1;
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Authentication required' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...persona.auth, token: freshToken }),
      });
      return;
    }

    dashboardRequests += 1;
    if (authorization !== `Bearer ${freshToken}`) {
      protectedAuthorizationFailures += 1;
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Authentication required' }),
      });
      return;
    }

    try {
      const body = responseBodyFor(
        { requestedPath: '/classpilot', persona },
        request
      );
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    } catch {
      await route.abort('blockedbyclient');
    }
  });
  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await page.route('https://fonts.gstatic.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/octet-stream',
      body: '',
    })
  );

  try {
    await page.goto('/login?code=preview-one-time-code', {
      waitUntil: 'networkidle',
      timeout: timeoutMilliseconds,
    });
    await page.waitForURL((url) => url.pathname === '/classpilot', {
      timeout: timeoutMilliseconds,
    });
    await assertClassPilotDashboard(page);
    await page.waitForTimeout(250);

    if (exchangeRequests !== 1) {
      fail(`OAuth code exchanged ${exchangeRequests} times`);
    }
    if (csrfBootstrapRequests !== 1) {
      fail(`OAuth CSRF bootstrapped ${csrfBootstrapRequests} times`);
    }
    if (initialMeRequests !== 1 || postExchangeMeRequests !== 1) {
      fail(
        `OAuth auth bootstrap counts were ${initialMeRequests}/${postExchangeMeRequests}`
      );
    }
    if (protectedAuthorizationFailures !== 0) {
      fail(
        `OAuth login exposed ${protectedAuthorizationFailures} requests before JWT publication`
      );
    }
    if (dashboardRequests === 0) fail('OAuth login mounted no dashboard requests');
    if (new URL(page.url()).searchParams.has('code')) {
      fail('OAuth one-time code remained in browser URL');
    }

    process.stdout.write(
      'preview_smoke_passed /login atomic OAuth JWT handoff\n'
    );
  } finally {
    await context.close();
  }
}

async function main() {
  validateInputs();
  const { child, output } = startPreview();
  let browser;
  try {
    await waitForPreview(child, output);
    browser = await chromium.launch({ headless: true });
    for (const testCase of cases) {
      await verifyCase(browser, testCase);
    }
    await verifyPasswordLoginHandoff(browser);
    await verifyOAuthCodeHandoff(browser);
  } finally {
    await browser?.close();
    await stopPreview(child);
  }
  process.stdout.write('frontend_production_preview_smoke_passed\n');
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exitCode = 1;
  });
}
