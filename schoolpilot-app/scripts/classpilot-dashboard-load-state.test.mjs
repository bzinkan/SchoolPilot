import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import nodeTest from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";
import { createServer } from "vite";

// Split parent cases across isolated CI runners. Nested cases stay with their
// parent, and listing registers no browser work. The inventory gate proves
// every parent belongs to exactly one partition, including newly added cases.
const partitionValue = process.env.CLASSPILOT_DASHBOARD_TEST_PARTITION;
if (partitionValue && !/^[12]$/.test(partitionValue)) throw new Error('Dashboard partition must be 1 or 2');
const partition = partitionValue ? Number(partitionValue) : null;
const listOnly = process.env.CLASSPILOT_DASHBOARD_LIST_ONLY === '1';
const registeredNames = [], selectedNames = [];
const test = (...args) => {
  const index = registeredNames.length; registeredNames.push(args[0]);
  const selected = partition === null || index % 2 + 1 === partition;
  if (selected) selectedNames.push(args[0]);
  if (selected && !listOnly) return nodeTest(...args);
};

// Optional source override is used only to preserve a failing release-baseline
// browser reproduction while the working Dashboard is being repaired.
function chatBaselinePlugins() {
  const baseline = process.env.CLASSPILOT_CHAT_BASELINE_SOURCE;
  return baseline ? [{
    name: 'chat-release-baseline', enforce: 'pre',
    load(id) {
      if (id.replaceAll('\\', '/').split('?')[0].endsWith('/src/products/classpilot/pages/Dashboard.jsx')) {
        return readFileSync(baseline, 'utf8');
      }
    },
  }] : [];
}

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Separate browser suites can run concurrently without Vite renaming each other's optimized dependencies.
const DASHBOARD_CACHE = path.join(APP_ROOT, "node_modules", `.vite-dashboard-${process.pid}`);
const SCHOOL_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_TEACHER_ID = "33333333-3333-4333-8333-333333333333";
const OWN_GROUP_ID = "44444444-4444-4444-8444-444444444444";
const OBSERVED_GROUP_ID = "55555555-5555-4555-8555-555555555555";
const OBSERVED_SUBGROUP_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const OWN_SESSION_ID = "66666666-6666-4666-8666-666666666666";
const OBSERVED_SESSION_ID = "77777777-7777-4777-8777-777777777777";
const STUDENT_ID = "88888888-8888-4888-8888-888888888888";
const SIGNED_OUT_STUDENT_ID = "99999999-9999-4999-8999-999999999999";
const SIGNAL_LOST_STUDENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MOVED_CLASS_STUDENT_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const TINY_SCREENSHOT_DATA_URL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const UPDATED_SCREENSHOT_DATA_URL = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='2' height='2'%3E%3Crect width='2' height='2' fill='%230ea5e9'/%3E%3C/svg%3E";
const VIEWER_SCREENSHOT_DATA_URL = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='2' height='2'%3E%3Crect width='2' height='2' fill='%2316a34a'/%3E%3C/svg%3E";

const success = (body) => ({ kind: "success", body });
const pending = () => ({ kind: "pending" });
const failure = ({ requestId, headerRequestId, status = 500 } = {}) => ({
  kind: "failure",
  status,
  body: {
    error: "Internal server error",
    ...(requestId === undefined ? {} : { requestId }),
  },
  headerRequestId,
});

function authResponse(role = "admin") {
  return {
    user: {
      id: ADMIN_ID,
      email: "admin@example.edu",
      firstName: "Alex",
      lastName: "Admin",
      isSuperAdmin: false,
    },
    token: "dashboard-load-state-token",
    activeSchoolId: SCHOOL_ID,
    licenses: { classPilot: true, passPilot: false, goPilot: false },
    memberships: [{
      id: "admin-membership",
      schoolId: SCHOOL_ID,
      schoolName: "Dashboard State School",
      schoolTimezone: "America/New_York",
      role,
    }],
  };
}

function teachingSession({
  id = OWN_SESSION_ID,
  groupId = OWN_GROUP_ID,
  teacherId = ADMIN_ID,
} = {}) {
  return {
    id,
    schoolId: SCHOOL_ID,
    groupId,
    teacherId,
    startTime: "2026-08-25T13:00:00.000Z",
    sessionMode: "live",
    endTime: null,
    rosterSnapshotCompletedAt: "2026-08-25T13:00:00.000Z",
    lifecycle: { kind: "manual", state: "active" },
    summaryTrigger: "manual_end",
    summaryExpectedAt: null,
  };
}

const GROUPS = [{
  id: OWN_GROUP_ID,
  name: "Algebra",
  teacherId: ADMIN_ID,
}, {
  id: OBSERVED_GROUP_ID,
  name: "Biology",
  teacherId: OTHER_TEACHER_ID,
}];

function student(overrides = {}) {
  return {
    studentId: STUDENT_ID,
    studentName: "Ada Student",
    studentEmail: "ada@example.edu",
    status: "online",
    loginState: "logged_in",
    isLoggedIn: true,
    commandable: true,
    monitoringState: "healthy",
    activityState: "active",
    activeTabTitle: "Class notes",
    activeTabUrl: "https://classroom.example.edu/notes",
    lastSeenAt: "2026-08-25T13:01:00.000Z",
    realtimeObservedAt: "2026-08-25T13:01:00.000Z",
    realtimeBinding: "binding-a",
    realtimeRevision: 1,
    ...overrides,
  };
}

function aggregateController({ school = success([]), scoped = success([]) } = {}) {
  let schoolResponse = school;
  let scopedResponse = scoped;
  const waiters = new Set();
  const requests = [];
  const completedRequests = [];

  const wakePendingRequests = () => {
    for (const resolve of waiters) resolve();
    waiters.clear();
  };

  const waitUntilResolved = async (responseForRequest) => {
    let response = responseForRequest();
    while (response.kind === "pending") {
      await new Promise((resolve) => waiters.add(resolve));
      response = responseForRequest();
    }
    return response;
  };

  return {
    requests,
    completedRequests,
    setSchoolResponse(next) {
      schoolResponse = next;
      wakePendingRequests();
    },
    setScopedResponse(next) {
      scopedResponse = next;
      wakePendingRequests();
    },
    async fulfill(route, url) {
      const teachingSessionId = url.searchParams.get("teachingSessionId");
      const supervisionContextId = url.searchParams.get('supervisionContextId');
      const request = { teachingSessionId, supervisionContextId, url: url.toString() };
      requests.push(request);
      const response = await waitUntilResolved(() => (
        teachingSessionId || supervisionContextId ? scopedResponse : schoolResponse
      ));
      if (response.kind === "success") {
        await route.fulfill({ status: 200, json: response.body });
        completedRequests.push(request);
        return;
      }
      await route.fulfill({
        status: response.status,
        json: response.body,
        headers: response.headerRequestId
          ? { "x-request-id": response.headerRequestId }
          : undefined,
      });
      completedRequests.push(request);
    },
  };
}

// The budget is wall-clock, and a loaded CI runner is roughly four times
// slower than a local one: at 7.5s the aggregate-reconcile assertion below
// flaked three times in one day on diffs that could not reach it. Waiting
// longer costs nothing on a passing run, because the poll returns as soon as
// the predicate holds; it only changes how long a genuine failure takes to
// report. Matches the 30s budget assertInitialPreview already uses.
async function waitUntil(predicate, message, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(message);
}

async function assertInitialPreview(page, harness, responsePhases = [], timeout = 30_000) {
  try {
    await page.getByTestId(`screenshot-${STUDENT_ID}`).waitFor({ timeout });
  } catch (error) {
    let diagnosticTimer;
    const ui = await Promise.race([
      page.evaluate((studentId) => {
        const read = (id) => document.querySelector(`[data-testid="${id}"]`);
        const card = read(`card-student-${studentId}`);
        return {
          card: Boolean(card), cardText: card?.textContent?.slice(0, 700),
          skeleton: Boolean(read(`student-tile-skeleton-${studentId}`)),
          unavailableStatus: read(`text-unavailable-status-${studentId}`)?.textContent,
          selectedClass: read('select-admin-observe')?.value,
          selection: read('badge-selection-count')?.textContent,
          connected: read('text-online-count')?.textContent, signedOut: read('text-offline-count')?.textContent,
          warnings: [...document.querySelectorAll('[data-testid="tile-read-denied"], [data-testid^="screenshot-observation-"]')].slice(0, 5).map((node) => ({ id: node.dataset.testid, text: node.textContent?.slice(0, 300) })),
          images: [...document.images].filter((node) => node.dataset.testid === `screenshot-${studentId}` || card?.contains(node)).slice(0, 6).map((node) => ({
            id: node.dataset.testid, src: node.getAttribute('src')?.slice(0, 160), complete: node.complete,
            width: node.naturalWidth, height: node.naturalHeight, display: getComputedStyle(node).display, visibility: getComputedStyle(node).visibility,
          })),
        };
      }, STUDENT_ID).catch((failure) => ({ evaluationError: failure.message.slice(0, 300) })),
      new Promise((resolve) => { diagnosticTimer = setTimeout(() => resolve({ evaluationTimedOut: true }), 2000); }),
    ]).finally(() => clearTimeout(diagnosticTimer));
    assert.fail(`Initial preview did not render: ${JSON.stringify({
      error: error.message.split('\n')[0], ui,
      screenshotRequests: harness.tileRequests.filter((request) => request.pathname.endsWith('/screenshots')).slice(-8).map(({ body }) => ({ teachingSessionId: body.teachingSessionId, count: body.studentIds?.length, studentIds: body.studentIds?.slice(0, 4) })),
      responsePhases: responsePhases.slice(-8), pageErrors: harness.pageErrors.slice(-5).map((message) => message.slice(0, 500)),
    })}`);
  }
}

async function configureDashboard(page, {
  aggregate,
  userRole = "admin",
  activeSession = null,
  allSessions = [],
  blockedDomains = [],
  gradeLevels,
  groupStudentIds = [],
  subgroups = [],
  subgroupMembers = {},
  screenshotTiles = { tiles: [] },
  historyTiles = { tiles: [] },
  observationLeaseResponse = { renewAfterSeconds: 30 },
  detailPreviewResponse = body => ({ studentId: body.studentId, detailPreview: null, detailPreviewStatus: 'unsupported', screenshot: null }),
  beforeParentSessionsRead = null,
  claimedStudents = [],
  availableStudents = [],
  claimResponse = null,
  coverageSummary = { activeContextCount: 0, availableStudentCount: 0, claimedStudentCount: 0, schoolId: SCHOOL_ID, viewerId: ADMIN_ID, ownTestingContexts: [] },
  authentication = null,
  acknowledgeSessionSubscriptions = false,
  sessionSubscriptionResponse = null,
  dashboardActivity = { enabled: false, schoolId: SCHOOL_ID, viewerId: ADMIN_ID },
  observableActivities = null,
  expectedWebsocketRole = null,
  flightPathResponse = { flightPaths: [] },
  scopePreviewResponse = null,
  authenticateTransport = true,
  transportProbe = false,
  respondTransport = true,
  teacherPreferences = null,
} = {}) {
  let dashboardSocket;
  let websocketAuthenticated = false;
  const retiredSockets = new WeakSet();
  const websocketConnections = [];
  const websocketMessages = [];
  const commandPosts = [];
  const coverageMutationRequests = [];
  const tileRequests = [];
  const observationLeaseRequests = [];
  const detailPreviewRequests = [];
  const sessionRequests = [];
  const claimedRosterRequests = [];
  const availableRosterRequests = [];
  const coverageSummaryRequests = [];
  const activityRequests = [];
  const pageErrors = [];
  const scopePreviewRequests = [];

  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.addInitScript((schoolId) => {
    window.localStorage.setItem("sp_activeSchoolId", schoolId);
  }, SCHOOL_ID);

  await page.routeWebSocket("**/ws", (socket) => {
    const connection = { openedAt: Date.now(), authenticationRequests: 0, authenticationResponses: 0 };
    websocketConnections.push(connection);
    socket.onMessage((message) => {
      if (retiredSockets.has(socket)) return;
      const parsed = JSON.parse(message);
      websocketMessages.push(parsed);
      if (respondTransport && parsed.type === 'ping') { socket.send(JSON.stringify({ type: 'pong' })); return; }
      if (respondTransport && parsed.type === 'transport-probe') { socket.send(JSON.stringify({ type: 'transport-probe-reply', nonce: parsed.nonce })); return; }
      if (acknowledgeSessionSubscriptions && parsed.type === 'subscribe-session') {
        const result = sessionSubscriptionResponse?.(parsed) || { type: 'session-subscription-success' };
        socket.send(JSON.stringify({ ...result, ...(parsed.supervisionContextId
          ? { supervisionContextId: parsed.supervisionContextId, contextAuthorityRevision: parsed.contextAuthorityRevision }
          : { sessionId: parsed.sessionId, teachingSessionId: parsed.sessionId }), requestId: parsed.requestId }));
        return;
      }
      if (parsed.type !== "auth") return;
      connection.authenticationRequests += 1;
      dashboardSocket = socket;
      assert.equal(parsed.role, expectedWebsocketRole ? expectedWebsocketRole() : userRole === "teacher" ? "teacher" : "school_admin");
      assert.equal(parsed.userToken, "dashboard-load-state-token");
      assert.equal(Object.hasOwn(parsed, "token"), false);
      if (authenticateTransport) {
        // The real server answers every authentication request, including the
        // on-open / role-refresh pair. Leaving the second unanswered strands
        // a fixture in unauthenticated state after an otherwise valid reconnect.
        websocketAuthenticated = true;
        connection.authenticationResponses += 1;
        socket.send(JSON.stringify({ type: 'auth-success', transportProbeV1: transportProbe }));
      }
    });
  });

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const { pathname } = url;
    if (
      !["GET", "HEAD"].includes(request.method())
      && (
        pathname.startsWith("/api/coverage/")
        || pathname.startsWith("/api/classpilot/coverage/")
        || /^\/api\/classpilot\/scheduled-conflicts\/[^/]+\/start-anyway$/.test(pathname)
      )
    ) {
      coverageMutationRequests.push({
        method: request.method(),
        pathname,
        body: request.postData() ? request.postDataJSON() : null,
      });
    }

    if (pathname === "/api/classpilot/teacher/preferences") {
      await route.fulfill({ json: teacherPreferences ?? { schoolId: SCHOOL_ID, revision: 0, maxTabsPerStudent: null, schoolMaxTabsPerStudent: null,
        effectiveMaxTabsPerStudent: null, dashboardTheme: null, effectiveDashboardTheme: null, dashboardThemesEnabled: false, dashboardThemeUploadsEnabled: false } });
      return;
    }
    if (pathname === "/api/auth/me") {
      await route.fulfill({ json: typeof authentication === 'function' ? await authentication(request) : authentication || authResponse(userRole) });
      return;
    }
    if (pathname === "/api/auth/csrf") {
      await route.fulfill({ json: { csrfToken: "dashboard-load-state-csrf" } });
      return;
    }
    if (pathname === "/api/settings") {
      await route.fulfill({
        json: {
          settings: {
            ...(activeSession && typeof activeSession !== 'function' ? {
              activeSessionId: activeSession.id,
              handRaisingEnabled: true,
              studentMessagingEnabled: true,
              sessionFabRevision: 1,
            } : {}),
            blockedDomains,
            ...(gradeLevels ? { gradeLevels } : {}),
          },
        },
      });
      return;
    }
    if (pathname === '/api/classpilot/dashboard-activity') {
      activityRequests.push({ schoolId: request.headers()['x-school-id'] });
      const value = typeof dashboardActivity === 'function' ? await dashboardActivity(request) : dashboardActivity;
      await route.fulfill(value?.status >= 400 ? { status: value.status, json: value.body || { error: 'Assignment unavailable' } } : { json: value });
      return;
    }
    const activitySettings = pathname.match(/^\/api\/classpilot\/supervision-contexts\/([^/]+)\/settings$/);
    if (activitySettings) {
      await route.fulfill({ json: { settings: { supervisionContextId: activitySettings[1], lifecycleRevision: 1, raiseHandEnabled: true, chatEnabled: true } } });
      return;
    }
    if (pathname === "/api/flight-paths") {
      await route.fulfill({ json: flightPathResponse });
      return;
    }
    if (pathname === '/api/classpilot/flight-paths/preview-resources') {
      scopePreviewRequests.push({ schoolId: request.headers()['x-school-id'], body: request.postDataJSON() });
      const response = typeof scopePreviewResponse === 'function' ? await scopePreviewResponse(request) : scopePreviewResponse;
      await route.fulfill({ json: response || {} });
      return;
    }
    if (pathname === "/api/block-lists") {
      await route.fulfill({ json: { blockLists: [] } });
      return;
    }
    if (pathname === "/api/sessions/active") {
      sessionRequests.push(pathname);
      await route.fulfill({ json: { session: typeof activeSession === 'function' ? await activeSession(request) : activeSession } });
      return;
    }
    if (pathname === "/api/teacher/groups") {
      await route.fulfill({ json: { groups: GROUPS } });
      return;
    }
    if (pathname === '/api/classpilot/observable-activities') {
      sessionRequests.push(pathname);
      if (beforeParentSessionsRead) await beforeParentSessionsRead(request);
      const activities = typeof observableActivities === 'function' ? await observableActivities(request) : observableActivities
        || allSessions.filter(session => session.sessionMode === 'live' && !session.endTime && session.rosterSnapshotCompletedAt).map(session => ({
          ...session, name: GROUPS.find(group => group.id === session.groupId)?.name || 'Class', purpose: 'class', source: 'class',
          authority: { teachingSessionId: session.id }, owner: { id: session.teacherId, name: 'Staff member' }, studentCount: 1,
          startsAt: session.startTime, endsAt: null,
          capabilities: { observe: true, screenshots: true, commands: false, fab: false, liveView: false },
        }));
      await route.fulfill({ json: { activities } });
      return;
    }
    if (pathname === "/api/sessions/all") {
      sessionRequests.push(pathname);
      if (beforeParentSessionsRead) await beforeParentSessionsRead(request);
      await route.fulfill({ json: { sessions: allSessions } });
      return;
    }
    if (pathname === "/api/coverage/summary") {
      coverageSummaryRequests.push({ schoolId: request.headers()['x-school-id'], pathname });
      const response = typeof coverageSummary === 'function' ? await coverageSummary(request) : coverageSummary;
      await route.fulfill(Number(response?.status) >= 400
        ? { status: response.status, json: response.body || { error: 'Coverage summary unavailable' } }
        : { json: response });
      return;
    }
    if (pathname === "/api/coverage/capabilities") {
      await route.fulfill({ json: { commandTypes: [] } });
      return;
    }
    if (pathname === '/api/coverage/claimed-students') {
      claimedRosterRequests.push(pathname);
      const response = typeof claimedStudents === 'function' ? await claimedStudents(request) : claimedStudents;
      await route.fulfill(Number(response?.status) >= 400
        ? { status: response.status, json: response.body || { error: 'Supervision students unavailable' } }
        : { json: { students: response } });
      return;
    }
    if (pathname === '/api/coverage/available-students') {
      availableRosterRequests.push({ schoolId: request.headers()['x-school-id'] });
      const response = typeof availableStudents === 'function' ? await availableStudents(request) : availableStudents;
      await route.fulfill(Number(response?.status) >= 400
        ? { status: response.status, json: response.body || { error: 'Available students unavailable' } }
        : { json: Array.isArray(response) ? { students: response } : response });
      return;
    }
    if (pathname === '/api/coverage/claim' && request.method() === 'POST' && claimResponse) {
      const response = await claimResponse(request);
      await route.fulfill({ status: response.status || 201, json: response.body || response });
      return;
    }
    if (pathname === "/api/students-aggregated") {
      await aggregate.fulfill(route, url);
      return;
    }
    if (pathname === "/api/commands/active-state" && request.method() === "GET") {
      await route.fulfill({ json: { states: [] } });
      return;
    }
    if (/^\/api\/groups\/[^/]+\/subgroups$/.test(pathname)) {
      await route.fulfill({ json: { subgroups } });
      return;
    }
    const subgroupMembersMatch = pathname.match(/^\/api\/subgroups\/([^/]+)\/members$/);
    if (subgroupMembersMatch) {
      const subgroupId = decodeURIComponent(subgroupMembersMatch[1]);
      await route.fulfill({
        json: {
          members: (subgroupMembers[subgroupId] || []).map((studentId) => ({ studentId })),
        },
      });
      return;
    }
    if (/^\/api\/groups\/[^/]+\/students$/.test(pathname)) {
      await route.fulfill({
        json: { students: groupStudentIds.map((studentId) => ({ id: studentId })) },
      });
      return;
    }
    if (pathname === "/api/teacher/raised-hands") {
      await route.fulfill({ json: { raisedHands: [] } });
      return;
    }
    if (pathname === "/api/teacher/messages") {
      await route.fulfill({ json: { messages: [] } });
      return;
    }
    if (/^\/api\/classpilot\/(?:teaching-sessions|supervision-contexts)\/[^/]+\/observation-lease$/.test(pathname)) {
      observationLeaseRequests.push({
        schoolId: request.headers()['x-school-id'], contextAuthorityRevision: request.headers()['x-classpilot-context-authority-revision'],
        method: request.method(),
        pathname,
        body: request.postData() ? request.postDataJSON() : null,
      });
      const response = typeof observationLeaseResponse === 'function'
        ? await observationLeaseResponse(request.method(), pathname)
        : observationLeaseResponse;
      await route.fulfill(Number(response?.status) >= 400 && request.method() === 'PUT'
        ? { status: response.status, json: response.body || { code: 'OBSERVATION_SESSION_UNAVAILABLE' } }
        : { json: response });
      return;
    }
    if (pathname === '/api/classpilot/tiles/detail-preview' || pathname === '/api/classpilot/tiles/detail-preview/release') {
      const body = request.postDataJSON();
      detailPreviewRequests.push({ pathname, body, contextAuthorityRevision: request.headers()['x-classpilot-context-authority-revision'] });
      const response = pathname.endsWith('/release') ? { released: true }
        : typeof detailPreviewResponse === 'function' ? await detailPreviewResponse(body) : detailPreviewResponse;
      await route.fulfill(Number(response?.status) >= 400 ? { status: response.status, json: response.body }
        : { json: response }).catch(() => {});
      return;
    }
    if (pathname === "/api/classpilot/tiles/screenshots" || pathname === "/api/classpilot/tiles/history") {
      const body = request.postDataJSON();
      tileRequests.push({
        pathname, contextAuthorityRevision: request.headers()['x-classpilot-context-authority-revision'],
        body,
      });
      const suppliedResponse = pathname.endsWith("/screenshots") ? screenshotTiles : historyTiles;
      // Awaiting lets a test hold a tile response open and observe the
      // dashboard's first-paint state while the POST is still in flight.
      const response = typeof suppliedResponse === "function"
        ? await suppliedResponse(body)
        : suppliedResponse;
      if (Number.isInteger(response?.status) && response.status >= 400) {
        await route.fulfill({
          status: response.status,
          json: response.body || { error: "Tile data unavailable" },
        });
        return;
      }
      const requestedStudentIds = new Set(body?.studentIds || []);
      await route.fulfill({
        json: {
          ...response,
          tiles: (response?.tiles || []).filter((tile) => requestedStudentIds.has(tile?.studentId)),
        },
      });
      return;
    }
    if (
      request.method() === "POST"
      && (
        pathname.startsWith("/api/commands")
        || pathname === "/api/classpilot/commands"
        || /^\/api\/classpilot\/coverage\/contexts\/[^/]+\/commands$/.test(pathname)
      )
    ) {
      commandPosts.push({ pathname, body: request.postDataJSON() });
      await route.fulfill({ status: 500, json: { error: "A command must not be sent in this test state" } });
      return;
    }

    if (pathname === '/api/classpilot/windows/tiles') return route.fulfill({ json: { enabled: false, serverTime: new Date().toISOString(), tiles: [] } });
    await route.fulfill({ status: 200, json: {} });
  });

  return {
    commandPosts,
    scopePreviewRequests,
    coverageMutationRequests,
    observationLeaseRequests,
    detailPreviewRequests,
    pageErrors,
    tileRequests,
    sessionRequests,
    claimedRosterRequests,
    availableRosterRequests,
    coverageSummaryRequests,
    activityRequests,
    websocketConnections, websocketMessages,
    setActiveSession(session) { activeSession = session; },
    setAllSessions(sessions) { allSessions = sessions; },
    setCoverageSummary(summary) { coverageSummary = summary; },
    setDashboardActivity(activity) { dashboardActivity = activity; },
    setClaimedStudents(students) { claimedStudents = students; },
    setAvailableStudents(students) { availableStudents = students; },
    setRespondTransport(value) { respondTransport = value; },
    async disconnectWebSocket() {
      const previous = dashboardSocket;
      retiredSockets.add(previous);
      dashboardSocket = null;
      websocketAuthenticated = false;
      await previous.close();
    },
    async authenticateWebSocket({ force = false } = {}) {
      await waitUntil(
        () => Boolean(dashboardSocket),
        "Dashboard WebSocket must send its auth frame",
      );
      if (websocketAuthenticated && !force) return;
      if (!websocketAuthenticated) websocketConnections.at(-1).authenticationResponses += 1;
      websocketAuthenticated = true;
      dashboardSocket.send(JSON.stringify({ type: "auth-success" }));
    },
    async sendWebSocketMessage(message) {
      await waitUntil(
        () => Boolean(dashboardSocket),
        "Dashboard WebSocket must send its auth frame",
      );
      dashboardSocket.send(JSON.stringify(message));
    },
  };
}

async function assertKnownZeroCounts(page) {
  for (const testId of [
    "text-online-count",
    "text-idle-count",
    "text-offline-count",
    "text-offtask-count",
  ]) {
    assert.equal((await page.getByTestId(testId).innerText()).trim(), "0");
  }
  assert.match(await page.getByTestId("badge-selection-count").innerText(), /All 0 students/);
  assert.match(await page.getByTestId("badge-selection-count").innerText(), /0 connected/);
}

async function assertUnknownCounts(page) {
  await page.waitForFunction(() => (
    document.querySelector('[data-testid="text-online-count"]')?.textContent?.trim() === "—"
  ));
  for (const testId of [
    "text-online-count",
    "text-idle-count",
    "text-offline-count",
    "text-offtask-count",
  ]) {
    assert.equal((await page.getByTestId(testId).innerText()).trim(), "—");
  }
  assert.match(await page.getByTestId("badge-selection-count").innerText(), /Student data unavailable/i);
  assert.match(await page.getByTestId("badge-selection-count").innerText(), /Counts unavailable/);
}

async function assertCommandEntryPointsUnavailable(page, commandPosts) {
  for (const testId of [
    "button-open-tab",
    "button-tabs",
    "button-lock-screen",
    "button-lock-url",
    "button-apply-flight-path",
    "button-flight-path-status",
    "button-apply-block-list",
    "button-block-list-status",
    "button-flight-path-menu",
    "button-block-list-menu",
    "button-sign-out-students",
    "dialog-open-tab",
    "dialog-lock-screen",
    "dialog-send-message",
    "automatic-flight-path-status",
  ]) {
    assert.equal(await page.getByTestId(testId).count(), 0, `${testId} must not be reachable`);
  }
  assert.equal(await page.getByLabel("Quick Classroom Tools").count(), 0, "Teacher FAB must be unavailable");
  assert.equal(
    await page.locator('[data-testid^="button-message-student-"]').count(),
    0,
    "read-only views must not offer Message on any tile",
  );
  assert.deepEqual(commandPosts, [], "no command POST may be issued");
}

async function assertObserveEntryPointsUnavailable(page, commandPosts, studentIds, coverageMutationRequests) {
  await assertCommandEntryPointsUnavailable(page, commandPosts);
  assert.equal(await page.getByTestId("button-select-all-students").count(), 0, "Observe must hide Select All");
  assert.equal(await page.getByTestId("button-clear-selection").count(), 0, "Observe must hide Clear Selection");
  for (const testId of [
    "student-pickup-view-tabs",
    "button-view-class-students",
    "button-view-available-students",
    "button-view-claimed-students",
    "button-coverage-tab",
    "button-reroute-selected",
    "button-claim-selected-students",
    "button-claim-all-students",
  ]) {
    assert.equal(await page.getByTestId(testId).count(), 0, `${testId} must be unavailable in Observe`);
  }
  assert.equal(await page.getByTestId("video-portal").count(), 0, "Observe must not render expanded Live View");

  for (const studentId of studentIds) {
    assert.equal(
      await page.getByTestId(`checkbox-select-student-${studentId}`).count(),
      0,
      `Observe must not expose selection for ${studentId}`,
    );
    assert.equal(
      await page.getByTestId(`button-live-view-${studentId}`).count(),
      0,
      `Observe must not expose Live View for ${studentId}`,
    );
    assert.equal(
      await page.getByTestId(`button-manage-tabs-${studentId}`).count(),
      0,
      `Observe must not expose tab commands for ${studentId}`,
    );
    assert.equal(
      await page.getByTestId(`button-message-student-${studentId}`).count(),
      0,
      `Observe must not offer Message for ${studentId}`,
    );
    const lockToggle = page.getByTestId(`button-lock-toggle-${studentId}`);
    if (await lockToggle.count() > 0) {
      assert.equal(
        await lockToggle.isDisabled(),
        true,
        `Observe must disable the tile command for ${studentId}`,
      );
    }
  }
  assert.deepEqual(coverageMutationRequests, [], "Observe must not issue coverage mutations");
}

// Share the Vite server and browser across these independent load states.
// Close each completed scenario's context so its reconciliation and recovery
// timers do not keep running while later scenarios make their assertions.
// A passing CI run took 219.8s for all thirteen scenarios, leaving only 9%
// headroom under 240s. Keep a bounded 300s aggregate budget, 30s UI waits and
// per-scenario timings so cold-runner variance cannot hide a stalled assertion.
test("ClassPilot distinguishes empty, failed, cached, Observe, and malformed aggregate states", { timeout: 300_000 }, async (t) => {
  const testStartedAt = performance.now();
  const dashboardSource = readFileSync(
    path.join(APP_ROOT, "src/products/classpilot/pages/Dashboard.jsx"),
    "utf8",
  );
  assert.match(
    dashboardSource,
    /const LIVE_VIEW_UI_ENABLED = false;/,
    "Dashboard WebRTC stays dormant for both regular and scheduled classrooms",
  );
  assert.match(
    dashboardSource,
    /\{LIVE_VIEW_UI_ENABLED\s*&&\s*dashboardCapabilities\.canUseLiveView\s*&&\s*liveViewState\.expanded/,
    "the retained WebRTC portal must remain behind the dormant UI gate",
  );

  const vite = await createServer({
    cacheDir: DASHBOARD_CACHE,
    root: APP_ROOT,
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
  });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string", "Vite must listen on a local TCP port");
  const baseURL = `http://127.0.0.1:${address.port}`;

  let browser;
  let releaseFirstPaintScreenshots;
  const pages = [];
  let scenario;
  const bounded = async (operation, timeoutMs, description) => {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(operation),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${description} exceeded ${timeoutMs}ms`)), timeoutMs); }),
      ]);
    } finally { clearTimeout(timer); }
  };
  const reportScenario = phase => {
    t.diagnostic(`Dashboard load-state ${scenario?.name || 'startup'}: ${phase}; scenario ${Math.round(performance.now() - (scenario?.startedAt ?? testStartedAt))}ms; total ${Math.round(performance.now() - testStartedAt)}ms`);
  };
  const closePage = async page => {
    if (page && !page.isClosed()) await bounded(() => page.close(), 5_000, 'Scenario context cleanup');
  };
  const onAbort = () => {
    releaseFirstPaintScreenshots?.();
    // Closing interrupts an in-flight locator/evaluation, allowing finally to
    // run even when the parent test's wall-clock budget is exhausted.
    void browser?.close().catch(() => {});
  };
  t.signal.addEventListener('abort', onAbort, { once: true });
  const openScenarioPage = async (name) => {
    // Completed scenarios have independent browser contexts. Release their
    // timers, recovery reads and retained screen state before starting another.
    // Keep the shared browser/Vite startup and every existing UI assertion.
    await closePage(pages.at(-1));
    if (scenario) reportScenario('completed and context closed');
    scenario = { name, startedAt: performance.now(), pageErrors: [], failedResponses: [] };
    reportScenario('starting');
    const page = await browser.newPage();
    page.setDefaultTimeout(30_000);
    page.setDefaultNavigationTimeout(30_000);
    const currentScenario = scenario;
    page.on('pageerror', error => currentScenario.pageErrors.push(error.message.slice(0, 300)));
    page.on('response', response => {
      if (response.status() >= 400) currentScenario.failedResponses.push({ status: response.status(), pathname: new URL(response.url()).pathname });
    });
    pages.push(page);
    return page;
  };
  try {
    browser = await chromium.launch({ headless: true });

    const emptyPage = await openScenarioPage('emptyPage');
    const emptyAggregate = aggregateController({ school: success({ students: [] }) });
    const emptyHarness = await configureDashboard(emptyPage, { aggregate: emptyAggregate });
    await emptyPage.goto(`${baseURL}/classpilot`);
    await emptyPage.getByText("No students are available in this view.", { exact: true }).waitFor();
    await assertKnownZeroCounts(emptyPage);
    assert.equal(
      emptyAggregate.requests.some((request) => request.teachingSessionId !== null),
      false,
      "admin-school aggregate request must not invent a teachingSessionId",
    );
    assert.equal(await emptyPage.getByTestId("students-query-error").count(), 0);
    assert.equal(await emptyPage.getByTestId("students-refresh-error").count(), 0);
    assert.deepEqual(emptyHarness.pageErrors, []);

    const initialFailurePage = await openScenarioPage('initialFailurePage');
    const ownSession = teachingSession();
    const initialFailureAggregate = aggregateController({
      school: success([]),
      scoped: pending(),
    });
    const initialFailureHarness = await configureDashboard(initialFailurePage, {
      aggregate: initialFailureAggregate,
      activeSession: ownSession,
      allSessions: [ownSession],
    });
    await initialFailurePage.goto(`${baseURL}/classpilot`);
    await waitUntil(
      () => initialFailureAggregate.requests.some((request) => request.teachingSessionId === OWN_SESSION_ID),
      "owned-session aggregate request must start",
    );
    await assertUnknownCounts(initialFailurePage);
    await assertCommandEntryPointsUnavailable(initialFailurePage, initialFailureHarness.commandPosts);

    initialFailureAggregate.setScopedResponse(failure({
      requestId: "req.initial_500-1",
      headerRequestId: "req-header-ignored",
    }));
    await initialFailurePage.getByTestId("students-query-error").waitFor();
    assert.equal(
      (await initialFailurePage.getByTestId("students-error-request-id").innerText()).trim(),
      "Request ID: req.initial_500-1",
      "a valid response-body request ID must win over the response header",
    );
    assert.match(await initialFailurePage.getByTestId("students-query-error").innerText(), /Student data could not be loaded from the server/);
    assert.doesNotMatch(await initialFailurePage.getByTestId("students-query-error").innerText(), /Request failed with status code 500/);
    await assertUnknownCounts(initialFailurePage);
    await assertCommandEntryPointsUnavailable(initialFailurePage, initialFailureHarness.commandPosts);
    assert.ok(
      initialFailureAggregate.requests.filter((request) => request.teachingSessionId === OWN_SESSION_ID).length >= 2,
      "the existing one-retry query policy must remain in effect",
    );

    initialFailureAggregate.setScopedResponse(success({ students: [] }));
    await initialFailurePage.getByRole("button", { name: "Try again" }).click();
    await initialFailurePage.getByTestId("students-query-error").waitFor({ state: "hidden" });
    await initialFailurePage.getByText("No students are available in this view.", { exact: true }).waitFor();
    await assertKnownZeroCounts(initialFailurePage);
    await initialFailurePage.getByTestId("button-open-tab").waitFor();
    assert.deepEqual(initialFailureHarness.commandPosts, []);
    assert.deepEqual(initialFailureHarness.pageErrors, []);

    const cachedEmptyPage = await openScenarioPage('cachedEmptyPage');
    const cachedEmptyAggregate = aggregateController({ school: success([]), scoped: success([]) });
    const cachedEmptyHarness = await configureDashboard(cachedEmptyPage, {
      aggregate: cachedEmptyAggregate,
      activeSession: ownSession,
      allSessions: [ownSession],
    });
    await cachedEmptyPage.goto(`${baseURL}/classpilot`);
    await cachedEmptyPage.getByText("No students are available in this view.", { exact: true }).waitFor();
    await cachedEmptyPage.getByTestId("button-open-tab").waitFor();
    // The Flight Path / Block List chevron menus must be non-modal: their
    // Status items open a Dialog from inside the menu, and a modal menu plus a
    // dialog can leave body pointer-events disabled after Close. A modal Radix
    // menu sets body pointer-events:none while open, so assert the runtime
    // property directly while each menu is open, then walk the path: menu ->
    // Status -> viewer -> Close -> the toolbar still responds. The literal
    // `<DropdownMenu modal={false}>` count is pinned by
    // assert-classpilot-tile-batching.mjs.
    for (const menu of [
      {
        trigger: "button-flight-path-menu",
        status: "button-flight-path-status",
        dialog: "dialog-flight-path-viewer",
        close: "button-close-flight-path-viewer",
      },
      {
        trigger: "button-block-list-menu",
        status: "button-block-list-status",
        dialog: "dialog-block-list-viewer",
        close: "button-close-block-list-viewer",
      },
    ]) {
      assert.equal(await cachedEmptyPage.getByTestId(menu.status).count(), 0, `${menu.status} must stay unmounted until its menu opens`);
      await cachedEmptyPage.getByTestId(menu.trigger).click();
      await cachedEmptyPage.getByTestId(menu.status).waitFor();
      assert.notEqual(
        await cachedEmptyPage.evaluate(() => getComputedStyle(document.body).pointerEvents),
        "none",
        `${menu.trigger} must open a non-modal menu that leaves the page interactive`,
      );
      await cachedEmptyPage.getByTestId(menu.status).click();
      await cachedEmptyPage.getByTestId(menu.dialog).waitFor();
      await cachedEmptyPage.getByTestId(menu.close).click();
      await cachedEmptyPage.getByTestId(menu.dialog).waitFor({ state: "hidden" });
    }
    // Open URL freezes its recipients when it opens. An empty roster has none,
    // so it explains that instead of opening a dialog that could send to no one.
    await cachedEmptyPage.getByTestId("button-open-tab").click();
    await cachedEmptyPage.getByText("No students in this class can receive this right now.", { exact: true }).waitFor();
    assert.equal(await cachedEmptyPage.getByTestId("dialog-open-tab").count(), 0, "Open URL must not open without recipients");
    assert.deepEqual(cachedEmptyHarness.commandPosts, [], "opening the menus and viewers must not issue a command");
    cachedEmptyAggregate.setScopedResponse(failure({ requestId: "req-cached-empty" }));
    await cachedEmptyHarness.authenticateWebSocket({ force: true });
    await cachedEmptyPage.getByTestId("students-refresh-error").waitFor();
    assert.equal(await cachedEmptyPage.getByTestId("students-query-error").count(), 0);
    assert.equal(
      (await cachedEmptyPage.getByTestId("students-refresh-request-id").innerText()).trim(),
      "Request ID: req-cached-empty",
    );
    await cachedEmptyPage.getByText("No students are available in this view.", { exact: true }).waitFor();
    await assertKnownZeroCounts(cachedEmptyPage);
    cachedEmptyAggregate.setScopedResponse(success({ students: [] }));
    await cachedEmptyPage.getByTestId("students-refresh-error").getByRole("button", { name: "Retry" }).click();
    await cachedEmptyPage.getByTestId("students-refresh-error").waitFor({ state: "hidden" });
    assert.deepEqual(cachedEmptyHarness.commandPosts, []);
    assert.deepEqual(cachedEmptyHarness.pageErrors, []);

    const cachedStudentPage = await openScenarioPage('cachedStudentPage');
    const cachedStudentAggregate = aggregateController({ school: success([]), scoped: success([student()]) });
    const cachedStudentHarness = await configureDashboard(cachedStudentPage, {
      aggregate: cachedStudentAggregate,
      activeSession: ownSession,
      allSessions: [ownSession],
    });
    await cachedStudentPage.goto(`${baseURL}/classpilot`);
    await cachedStudentPage.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
    cachedStudentAggregate.setScopedResponse(failure({ requestId: "req-cached-student" }));
    await cachedStudentHarness.authenticateWebSocket({ force: true });
    await cachedStudentPage.getByTestId("students-refresh-error").waitFor();
    assert.equal(await cachedStudentPage.getByTestId("students-query-error").count(), 0);
    assert.equal(
      (await cachedStudentPage.getByTestId("students-refresh-request-id").innerText()).trim(),
      "Request ID: req-cached-student",
    );
    assert.equal(await cachedStudentPage.getByTestId(`card-student-${STUDENT_ID}`).count(), 1);
    assert.deepEqual(cachedStudentHarness.commandPosts, []);
    assert.deepEqual(cachedStudentHarness.pageErrors, []);

    const staleSignOutPage = await openScenarioPage('staleSignOutPage');
    const staleObservedAt = new Date(Date.now() - 2 * 60_000).toISOString();
    const staleSignOutAggregate = aggregateController({
      school: success([]),
      scoped: success({
        students: [student({
          monitoringState: "signal_lost",
          activityFresh: false,
          monitoringLostAt: staleObservedAt,
          lastSeenAt: staleObservedAt,
          realtimeObservedAt: staleObservedAt,
          realtimeBinding: "binding-stale-login",
        })],
      }),
    });
    const staleSignOutHarness = await configureDashboard(staleSignOutPage, {
      aggregate: staleSignOutAggregate,
      activeSession: ownSession,
      allSessions: [ownSession],
    });
    await staleSignOutPage.goto(`${baseURL}/classpilot`);
    const staleCheckbox = staleSignOutPage.getByTestId(`checkbox-select-student-${STUDENT_ID}`);
    await staleCheckbox.waitFor();
    assert.equal(await staleCheckbox.isDisabled(), false);
    await staleCheckbox.click();
    await staleSignOutPage.waitForFunction((studentId) => (
      document.querySelector(`[data-testid="checkbox-select-student-${studentId}"]`)?.getAttribute("data-state") === "checked"
    ), STUDENT_ID);
    assert.match(
      await staleSignOutPage.getByTestId("badge-selection-count").innerText(),
      /1 selected for sign-out only/,
    );
    for (const testId of [
      "button-open-tab",
      "button-tabs",
      "button-lock-screen",
      "button-unlock-screen",
      "button-apply-flight-path",
      "button-apply-block-list",
      "button-select-all-students",
    ]) {
      assert.equal(
        await staleSignOutPage.getByTestId(testId).isDisabled(),
        true,
        `${testId} must stay disabled for a sign-out-only selection`,
      );
    }
    // Remove and Status live inside the Flight Path / Block List chevron menus,
    // which Radix unmounts while closed. The chevron itself stays enabled so the
    // teacher can still see which actions exist; every item must report
    // disabled once the menu is open.
    for (const [menuTestId, itemTestIds] of [
      ["button-flight-path-menu", ["button-remove-flight-path", "button-flight-path-status"]],
      ["button-block-list-menu", ["button-remove-block-list", "button-block-list-status"]],
    ]) {
      const menuTrigger = staleSignOutPage.getByTestId(menuTestId);
      assert.equal(
        await menuTrigger.isDisabled(),
        false,
        `${menuTestId} must stay openable for a sign-out-only selection`,
      );
      await menuTrigger.click();
      for (const testId of itemTestIds) {
        const item = staleSignOutPage.getByTestId(testId);
        await item.waitFor();
        assert.equal(
          await item.isDisabled(),
          true,
          `${testId} must stay disabled for a sign-out-only selection`,
        );
      }
      await staleSignOutPage.keyboard.press("Escape");
      await staleSignOutPage.getByTestId(itemTestIds[0]).waitFor({ state: "hidden" });
    }
    assert.equal(
      await staleSignOutPage.getByLabel("Quick Classroom Tools").count(),
      0,
      "Teacher FAB must close rather than fall back to a class-wide command",
    );
    assert.equal(
      await staleSignOutPage.getByTestId("button-reroute-selected").count(),
      0,
      "coverage reroute must not receive a sign-out-only selection",
    );
    await staleSignOutPage.getByTestId("button-sign-out-students").click();
    await staleSignOutPage.getByTestId("button-confirm-sign-out-students").click();
    await waitUntil(
      () => staleSignOutHarness.commandPosts.length === 1,
      "the exact student-sign-out command must be submitted",
    );
    assert.deepEqual(staleSignOutHarness.commandPosts, [{
      pathname: "/api/commands",
      body: {
        teachingSessionId: OWN_SESSION_ID,
        targetScope: "students",
        targetStudentIds: [STUDENT_ID],
        commandType: "student-sign-out",
        commandPayload: {},
      },
    }]);

    const replacementObservedAt = new Date(Date.now() - 500).toISOString();
    staleSignOutAggregate.setScopedResponse(success({
      students: [student({
        lastSeenAt: replacementObservedAt,
        realtimeObservedAt: replacementObservedAt,
        realtimeBinding: "binding-replacement-login",
        realtimeRevision: 2,
      })],
    }));
    const replacementRequestCount = staleSignOutAggregate.requests.length;
    await staleSignOutPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await waitUntil(
      () => staleSignOutAggregate.requests.length > replacementRequestCount,
      "binding replacement must reconcile the current roster",
    );
    await staleSignOutPage.waitForFunction((studentId) => (
      document.querySelector(`[data-testid="checkbox-select-student-${studentId}"]`)?.getAttribute("data-state") === "unchecked"
    ), STUDENT_ID);
    assert.equal(await staleSignOutPage.getByTestId("button-sign-out-students").isDisabled(), true);
    assert.equal(await staleSignOutPage.getByTestId("button-confirm-sign-out-students").isDisabled(), true);
    assert.equal(staleSignOutHarness.commandPosts.length, 1, "a replacement binding must not receive a delayed sign-out");
    assert.deepEqual(staleSignOutHarness.pageErrors, []);

    const persistencePage = await openScenarioPage('persistencePage');
    // This scenario tests same-authority cache reuse, not wall-clock expiry.
    // Its many UI interactions can outlast the 75-second successful-null
    // retention window on CI. Keep Date controlled while ordinary browser
    // timers still run, and advance it explicitly for capture/expiry checks.
    let persistenceNowMs = Date.now();
    await persistencePage.clock.setFixedTime(new Date(persistenceNowMs));
    const advancePersistenceTime = async (milliseconds = 1_000) => {
      persistenceNowMs += milliseconds;
      await persistencePage.clock.setFixedTime(new Date(persistenceNowMs));
      return new Date(persistenceNowMs).toISOString();
    };
    const persistenceObservedAt = new Date(persistenceNowMs - 500).toISOString();
    const persistenceBindingVersion = "v2:persistent-owned-class-binding";
    let persistenceScreenshotAvailable = true;
    let persistenceScreenshotSource = TINY_SCREENSHOT_DATA_URL;
    let persistenceScreenshotCapturedAt = persistenceObservedAt;
    const persistenceClassmate = student({
      studentId: SIGNAL_LOST_STUDENT_ID,
      studentName: "Grace Classmate",
      studentEmail: "grace@example.edu",
      lastSeenAt: persistenceObservedAt,
      realtimeObservedAt: persistenceObservedAt,
      realtimeBinding: "binding-persistent-classmate",
    });
    const persistenceAggregate = aggregateController({
      school: success([]),
      scoped: success({
        students: [
          student({
            lastSeenAt: persistenceObservedAt,
            realtimeObservedAt: persistenceObservedAt,
          }),
          persistenceClassmate,
        ],
      }),
    });
    const persistenceHarness = await configureDashboard(persistencePage, {
      aggregate: persistenceAggregate,
      userRole: "teacher",
      activeSession: ownSession,
      allSessions: [ownSession],
      groupStudentIds: [STUDENT_ID, SIGNAL_LOST_STUDENT_ID],
      screenshotTiles: () => ({
        tiles: [{
          studentId: STUDENT_ID,
          bindingVersion: persistenceBindingVersion,
          screenshot: persistenceScreenshotAvailable ? {
            screenshot: persistenceScreenshotSource,
            timestamp: persistenceScreenshotCapturedAt,
            tabTitle: "Persistent class preview",
            tabUrl: "https://persistent.example.edu/current",
            bindingVersion: persistenceBindingVersion,
          } : null,
        }],
      }),
    });
    await persistencePage.goto(`${baseURL}/classpilot`);
    const persistenceScreenshot = persistencePage.getByTestId(`screenshot-${STUDENT_ID}`);
    await persistenceScreenshot.waitFor();
    assert.ok(
      persistenceHarness.tileRequests.some((request) => (
        request.pathname === "/api/classpilot/tiles/screenshots"
        && request.body?.studentIds?.length === 2
      )),
      "the recovery poll must retain the complete fixed screenshot cohort",
    );
    assert.equal(
      await persistencePage.getByTestId(`button-live-view-${STUDENT_ID}`).count(),
      0,
      "teacher tiles must hide the dormant WebRTC View entrypoint",
    );
    assert.equal(
      await persistencePage.getByTestId(`button-manage-tabs-${STUDENT_ID}`).count(),
      1,
      "hiding WebRTC View must retain the teacher's View Tabs action",
    );
    assert.equal(
      await persistencePage.getByTestId(`button-student-details-${STUDENT_ID}`).count(),
      1,
      "teacher tiles must expose an explicit Details action",
    );
    await persistenceHarness.authenticateWebSocket();
    await persistencePage.waitForTimeout(5_100);
    await persistencePage.waitForLoadState('networkidle');
    const targetedRequestStart = persistenceHarness.tileRequests.length;
    persistenceScreenshotSource = UPDATED_SCREENSHOT_DATA_URL;
    persistenceScreenshotCapturedAt = await advancePersistenceTime();
    await persistenceHarness.sendWebSocketMessage({
      type: "screenshot-available",
      schoolId: SCHOOL_ID,
      studentId: STUDENT_ID,
      teachingSessionId: OWN_SESSION_ID,
      capturedAt: persistenceScreenshotCapturedAt,
    });
    await waitUntil(
      () => persistenceHarness.tileRequests.slice(targetedRequestStart).some((request) => (
        request.pathname === "/api/classpilot/tiles/screenshots"
        && request.body?.teachingSessionId === OWN_SESSION_ID
        && request.body?.studentIds?.length === 1
        && request.body.studentIds[0] === STUDENT_ID
      )),
      "a screenshot event must fetch only the changed student in the exact teaching session",
    );
    await persistencePage.waitForFunction(
      ({ studentId, expectedSource }) => document.querySelector(`[data-testid="screenshot-${studentId}"]`)?.getAttribute("src") === expectedSource,
      { studentId: STUDENT_ID, expectedSource: UPDATED_SCREENSHOT_DATA_URL },
    );

    const screenshotOpener = persistencePage.getByTestId(`screenshot-current-${STUDENT_ID}`);
    await screenshotOpener.click();
    await persistencePage.getByTestId("expanded-screenshot-dialog").waitFor();
    await persistencePage.getByText("Automatically refreshed screenshot. Not live video.", { exact: true }).waitFor();
    assert.equal(
      await persistencePage.getByTestId("expanded-screenshot-dialog").getByRole("button", { name: /download/i }).count(),
      0,
      "the student screenshot viewer must not expose a download action",
    );
    assert.match(
      await persistencePage.getByTestId("expanded-screenshot-status").innerText(),
      /Updated .*Captured/,
      "the large viewer must show capture age and time",
    );
    for (const zoom of ["fit", "100", "125", "150", "200"]) {
      assert.equal(
        await persistencePage.getByTestId(`expanded-screenshot-zoom-${zoom}`).count(),
        1,
        `the large viewer must expose the ${zoom} zoom option`,
      );
    }
    await persistencePage.getByTestId("expanded-screenshot-zoom-125").click();
    assert.equal(
      await persistencePage.getByTestId("expanded-screenshot-zoom-125").getAttribute("aria-pressed"),
      "true",
    );

    persistenceScreenshotSource = VIEWER_SCREENSHOT_DATA_URL;
    persistenceScreenshotCapturedAt = await advancePersistenceTime();
    await persistenceHarness.sendWebSocketMessage({
      type: "screenshot-available",
      schoolId: SCHOOL_ID,
      studentId: STUDENT_ID,
      teachingSessionId: OWN_SESSION_ID,
      capturedAt: persistenceScreenshotCapturedAt,
    });
    await persistencePage.waitForFunction(
      (expectedSource) => document.querySelector('[data-testid="expanded-screenshot-image"]')?.getAttribute("src") === expectedSource,
      VIEWER_SCREENSHOT_DATA_URL,
    );
    assert.equal(await persistencePage.getByTestId("expanded-screenshot-dialog").count(), 1);
    const decodedViewerStatus = await persistencePage.getByTestId("expanded-screenshot-status").innerText();
    const decodedViewerCaptureLabel = decodedViewerStatus.match(/Captured (.+)$/)?.[1];
    assert.ok(
      decodedViewerCaptureLabel,
      "the decoded viewer frame must expose its committed capture metadata",
    );

    await persistencePage.waitForTimeout(5_200);
    persistenceScreenshotSource = "data:image/jpeg;base64,not-a-valid-jpeg";
    persistenceScreenshotCapturedAt = await advancePersistenceTime(5_200);
    const corruptReplacementRequestStart = persistenceHarness.tileRequests.length;
    await persistenceHarness.sendWebSocketMessage({
      type: "screenshot-available",
      schoolId: SCHOOL_ID,
      studentId: STUDENT_ID,
      teachingSessionId: OWN_SESSION_ID,
      capturedAt: persistenceScreenshotCapturedAt,
    });
    await waitUntil(
      () => persistenceHarness.tileRequests.length > corruptReplacementRequestStart,
      "the corrupt replacement must reach the exact screenshot endpoint",
    );
    await persistencePage.waitForFunction(
      (previousStatus) => document.querySelector('[data-testid="expanded-screenshot-status"]')?.innerText !== previousStatus,
      decodedViewerStatus,
    );
    assert.equal(
      await persistencePage.getByTestId("expanded-screenshot-image").getAttribute("src"),
      VIEWER_SCREENSHOT_DATA_URL,
      "a corrupt same-context replacement must retain the last decoded frame",
    );
    const corruptReplacementStatus = await persistencePage.getByTestId("expanded-screenshot-status").innerText();
    assert.equal(
      corruptReplacementStatus.match(/Captured (.+)$/)?.[1],
      decodedViewerCaptureLabel,
      "a corrupt replacement must retain the prior decoded frame's exact capture metadata",
    );
    persistenceScreenshotSource = VIEWER_SCREENSHOT_DATA_URL;
    persistenceScreenshotCapturedAt = await advancePersistenceTime();
    await persistenceHarness.sendWebSocketMessage({
      type: "screenshot-available",
      schoolId: SCHOOL_ID,
      studentId: STUDENT_ID,
      teachingSessionId: OWN_SESSION_ID,
      capturedAt: persistenceScreenshotCapturedAt,
    });

    const confirmedLossAt = new Date(persistenceNowMs - 95_000).toISOString();
    persistenceAggregate.setScopedResponse(success({
      students: [
        student({
          monitoringState: "signal_lost",
          activityFresh: false,
          monitoringLostAt: confirmedLossAt,
          lastSeenAt: confirmedLossAt,
          realtimeObservedAt: confirmedLossAt,
          realtimeRevision: 2,
        }),
        persistenceClassmate,
      ],
    }));
    await persistencePage.evaluate(() => window.dispatchEvent(new Event("online")));
    await persistencePage.getByTestId("expanded-screenshot-unavailable").waitFor();
    assert.equal(
      await persistencePage.getByTestId("expanded-screenshot-image").count(),
      0,
      "confirmed signal loss must remove pixels without closing the large viewer",
    );
    assert.equal(await persistencePage.getByTestId("expanded-screenshot-dialog").count(), 1);

    const recoveredAt = await advancePersistenceTime();
    persistenceAggregate.setScopedResponse(success({
      students: [
        student({
          lastSeenAt: recoveredAt,
          realtimeObservedAt: recoveredAt,
          realtimeRevision: 3,
        }),
        persistenceClassmate,
      ],
    }));
    await persistencePage.evaluate(() => window.dispatchEvent(new Event("online")));
    await persistencePage.waitForFunction(
      (expectedSource) => document.querySelector('[data-testid="expanded-screenshot-image"]')?.getAttribute("src") === expectedSource,
      VIEWER_SCREENSHOT_DATA_URL,
    );
    assert.equal(
      await persistencePage.getByTestId("expanded-screenshot-zoom-125").getAttribute("aria-pressed"),
      "true",
      "soft monitoring loss and recovery must preserve the viewer zoom",
    );
    await persistencePage.keyboard.press("Escape");
    await persistencePage.getByTestId("expanded-screenshot-dialog").waitFor({ state: "hidden" });
    assert.equal(
      await screenshotOpener.evaluate((element) => document.activeElement === element),
      true,
      "closing the large viewer must restore keyboard focus to its screenshot tile",
    );

    await persistencePage.getByTestId(`text-student-name-${STUDENT_ID}`).click();
    await persistencePage.getByTestId("expanded-screenshot-dialog").waitFor();
    assert.equal(
      await persistencePage.getByTestId("student-tabs").count(),
      0,
      "clicking the teacher tile body must enlarge the screenshot without opening Details",
    );
    await persistencePage.getByTestId("expanded-screenshot-dialog").getByRole("button", { name: "Close" }).click();
    await persistencePage.getByTestId("expanded-screenshot-dialog").waitFor({ state: "hidden" });

    const teacherDetailsButton = persistencePage.getByTestId(`button-student-details-${STUDENT_ID}`);
    await teacherDetailsButton.click();
    await persistencePage.getByTestId("student-tabs").waitFor();
    assert.equal(
      await persistencePage.getByTestId("expanded-screenshot-dialog").count(),
      0,
      "Details must open only the existing student sidebar",
    );
    await persistencePage.getByRole("button", { name: "Close" }).click();
    await persistencePage.getByTestId("student-tabs").waitFor({ state: "hidden" });
    assert.equal(
      await teacherDetailsButton.evaluate((element) => document.activeElement === element),
      true,
      "closing the teacher Details sidebar must restore focus to Details",
    );
    persistenceScreenshotAvailable = false;

    for (let cycle = 0; cycle < 20; cycle += 1) {
      const hiddenViewTestId = cycle % 2 === 0
        ? "button-view-available-students"
        : "button-view-claimed-students";
      await persistencePage.getByTestId(hiddenViewTestId).click();
      await persistenceScreenshot.waitFor({ state: "hidden" });
      await persistencePage.getByTestId("button-view-class-students").click();
      await persistenceScreenshot.waitFor();
      assert.equal(
        await persistenceScreenshot.getAttribute("src"),
        VIEWER_SCREENSHOT_DATA_URL,
        `cycle ${cycle + 1} must synchronously reuse the exact V2 class preview`,
      );
    }

    for (let cycle = 0; cycle < 3; cycle += 1) {
      await persistencePage.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await persistencePage.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "visible",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await persistenceScreenshot.waitFor();
    }
    // Reuse remains bounded: a successful null must still remove this frame
    // after its 75-second capture window, even when the class binding matches.
    await advancePersistenceTime(Date.parse(persistenceScreenshotCapturedAt) + 75_001 - persistenceNowMs);
    await persistencePage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await persistenceScreenshot.waitFor({ state: "hidden" });
    assert.deepEqual(persistenceHarness.pageErrors, []);

    const detailsRevocationPage = await openScenarioPage('detailsRevocationPage');
    const detailsObservedAt = new Date(Date.now() - 500).toISOString();
    const detailsClassmate = student({
      studentId: SIGNAL_LOST_STUDENT_ID,
      studentName: "Grace Classmate",
      studentEmail: "grace@example.edu",
      lastSeenAt: detailsObservedAt,
      realtimeObservedAt: detailsObservedAt,
      realtimeBinding: "binding-details-classmate",
    });
    const authorizedDetailsStudent = (overrides = {}) => student({
      lastSeenAt: detailsObservedAt,
      realtimeObservedAt: detailsObservedAt,
      realtimeBinding: "binding-details-student",
      ...overrides,
    });
    const detailsRevocationAggregate = aggregateController({
      school: success([]),
      scoped: success({
        students: [authorizedDetailsStudent(), detailsClassmate],
      }),
    });
    let globallyDenyDetailHistory = false;
    const detailsRevocationHarness = await configureDashboard(detailsRevocationPage, {
      aggregate: detailsRevocationAggregate,
      userRole: "teacher",
      activeSession: ownSession,
      allSessions: [ownSession],
      groupStudentIds: [STUDENT_ID, SIGNAL_LOST_STUDENT_ID],
      historyTiles: (body) => (
        globallyDenyDetailHistory && body?.studentIds?.length === 1
          ? { status: 403, body: { error: "History authorization revoked" } }
          : { tiles: [] }
      ),
    });
    const detailHistoryRequestCount = () => detailsRevocationHarness.tileRequests.filter((request) => (
      request.pathname === "/api/classpilot/tiles/history"
      && request.body?.studentIds?.length === 1
      && request.body.studentIds[0] === STUDENT_ID
    )).length;

    await detailsRevocationPage.goto(`${baseURL}/classpilot`);
    let revocationDetailsButton = detailsRevocationPage.getByTestId(`button-student-details-${STUDENT_ID}`);
    await revocationDetailsButton.waitFor();
    await revocationDetailsButton.click();
    await detailsRevocationPage.getByTestId("student-tabs").waitFor();
    await waitUntil(
      () => detailHistoryRequestCount() >= 1,
      "opening Details must issue one authorized student-scoped history request",
    );

    const delegatedAggregateRequestStart = detailsRevocationAggregate.requests.length;
    detailsRevocationAggregate.setScopedResponse(success({
      students: [
        authorizedDetailsStudent({
          activityState: "delegated",
          realtimeRevision: 2,
        }),
        detailsClassmate,
      ],
    }));
    await detailsRevocationPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await waitUntil(
      () => detailsRevocationAggregate.requests.length > delegatedAggregateRequestStart,
      "delegation must reconcile the selected student's current authority",
    );
    await detailsRevocationPage.getByTestId("student-tabs").waitFor({ state: "hidden" });
    assert.equal(
      await detailsRevocationPage.getByTestId(`button-student-details-${STUDENT_ID}`).count(),
      0,
      "delegated monitoring must hide Details immediately",
    );
    const detailRequestsAfterDelegation = detailHistoryRequestCount();
    const delegatedRecheckStart = detailsRevocationAggregate.requests.length;
    await detailsRevocationPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await waitUntil(
      () => detailsRevocationAggregate.requests.length > delegatedRecheckStart,
      "delegated authority must remain closed across reconciliation",
    );
    const delegatedRecheck = detailsRevocationAggregate.requests[delegatedRecheckStart];
    await waitUntil(
      () => detailsRevocationAggregate.completedRequests.includes(delegatedRecheck),
      "the delegated authority response must finish before restoring the fixture",
    );
    await detailsRevocationPage.waitForFunction(async () => {
      const { queryClient } = await import('/src/lib/queryClient.js');
      return queryClient.isFetching({ queryKey: ['/api/students-aggregated'] }) === 0;
    });
    assert.equal(
      detailHistoryRequestCount(),
      detailRequestsAfterDelegation,
      "delegated monitoring must not issue another detail-history query",
    );

    const restoredAuthorityRequestStart = detailsRevocationAggregate.requests.length;
    detailsRevocationAggregate.setScopedResponse(success({
      students: [authorizedDetailsStudent({ realtimeRevision: 3 }), detailsClassmate],
    }));
    await detailsRevocationPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await waitUntil(
      () => detailsRevocationAggregate.requests.length > restoredAuthorityRequestStart,
      "the authorized student must reconcile after delegation ends",
    );
    revocationDetailsButton = detailsRevocationPage.getByTestId(`button-student-details-${STUDENT_ID}`);
    await revocationDetailsButton.waitFor();
    assert.equal(
      await detailsRevocationPage.getByTestId("student-tabs").count(),
      0,
      "restored authority must not reopen a previously revoked drawer",
    );

    await revocationDetailsButton.click();
    await detailsRevocationPage.getByTestId("student-tabs").waitFor();
    await waitUntil(
      () => detailHistoryRequestCount() > detailRequestsAfterDelegation,
      "restored authority must permit a new explicit Details request",
    );
    const removedDetailsOpener = await revocationDetailsButton.elementHandle();
    assert.ok(removedDetailsOpener);
    const removalRequestStart = detailsRevocationAggregate.requests.length;
    detailsRevocationAggregate.setScopedResponse(success({ students: [detailsClassmate] }));
    await detailsRevocationPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await waitUntil(
      () => detailsRevocationAggregate.requests.length > removalRequestStart,
      "roster removal must reconcile before selection can be reused",
    );
    await detailsRevocationPage.getByTestId(`card-student-${STUDENT_ID}`).waitFor({ state: "hidden" });
    await detailsRevocationPage.getByTestId("student-tabs").waitFor({ state: "hidden" });
    assert.equal(
      await removedDetailsOpener.evaluate((element) => element.isConnected),
      false,
      "roster removal must detach the old Details opener",
    );
    assert.equal(
      await removedDetailsOpener.evaluate((element) => document.activeElement === element),
      false,
      "roster removal must not restore focus to a stale Details opener",
    );
    const detailRequestsAfterRemoval = detailHistoryRequestCount();

    const readdRequestStart = detailsRevocationAggregate.requests.length;
    detailsRevocationAggregate.setScopedResponse(success({
      students: [authorizedDetailsStudent({ realtimeRevision: 4 }), detailsClassmate],
    }));
    await detailsRevocationPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await waitUntil(
      () => detailsRevocationAggregate.requests.length > readdRequestStart,
      "re-added roster authority must reconcile explicitly",
    );
    const readdedDetailsButton = detailsRevocationPage.getByTestId(`button-student-details-${STUDENT_ID}`);
    await readdedDetailsButton.waitFor();
    await detailsRevocationPage.waitForTimeout(150);
    assert.equal(
      await detailsRevocationPage.getByTestId("student-tabs").count(),
      0,
      "remove then re-add must not reopen the old drawer",
    );
    assert.equal(
      await readdedDetailsButton.evaluate((element) => document.activeElement === element),
      false,
      "remove then re-add must not focus the replacement Details button",
    );
    assert.equal(
      detailHistoryRequestCount(),
      detailRequestsAfterRemoval,
      "remove then re-add must not reuse selection to issue another detail-history query",
    );

    globallyDenyDetailHistory = true;
    await readdedDetailsButton.click();
    await waitUntil(
      () => detailHistoryRequestCount() > detailRequestsAfterRemoval,
      "the explicit Details action must reach the globally denied history boundary",
    );
    await detailsRevocationPage.getByTestId("student-tabs").waitFor({ state: "hidden" });
    assert.equal(
      await detailsRevocationPage.getByTestId(`button-student-details-${STUDENT_ID}`).count(),
      0,
      "a global tile authorization failure must hide Details for the selected student",
    );
    assert.equal(
      await detailsRevocationPage.getByTestId(`button-student-details-${SIGNAL_LOST_STUDENT_ID}`).count(),
      0,
      "a global tile authorization failure must hide Details across the cohort",
    );
    const detailRequestsAfterGlobalDenial = detailHistoryRequestCount();
    const globalDenialRecheckStart = detailsRevocationAggregate.requests.length;
    await detailsRevocationPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await waitUntil(
      () => detailsRevocationAggregate.requests.length > globalDenialRecheckStart,
      "global denial must remain closed across aggregate reconciliation",
    );
    await detailsRevocationPage.waitForTimeout(150);
    assert.equal(
      detailHistoryRequestCount(),
      detailRequestsAfterGlobalDenial,
      "global authorization revocation must disable future detail-history queries",
    );
    assert.deepEqual(detailsRevocationHarness.pageErrors, []);

    const noAccessDetailsPage = await openScenarioPage('noAccessDetailsPage');
    const noAccessObservedAt = new Date(Date.now() - 500).toISOString();
    const noAccessClassmate = student({
      studentId: SIGNAL_LOST_STUDENT_ID,
      studentName: "Grace Classmate",
      studentEmail: "grace@example.edu",
      lastSeenAt: noAccessObservedAt,
      realtimeObservedAt: noAccessObservedAt,
      realtimeBinding: "binding-no-access-classmate",
    });
    const noAccessStudent = (overrides = {}) => student({
      lastSeenAt: noAccessObservedAt,
      realtimeObservedAt: noAccessObservedAt,
      realtimeBinding: "binding-no-access-student",
      ...overrides,
    });
    const noAccessAggregate = aggregateController({
      school: success([]),
      scoped: success({ students: [noAccessStudent(), noAccessClassmate] }),
    });
    let historyNoLongerAuthorized = false;
    const noAccessHarness = await configureDashboard(noAccessDetailsPage, {
      aggregate: noAccessAggregate,
      userRole: "teacher",
      activeSession: ownSession,
      allSessions: [ownSession],
      groupStudentIds: [STUDENT_ID, SIGNAL_LOST_STUDENT_ID],
      historyTiles: (body) => (
        historyNoLongerAuthorized && body?.studentIds?.length === 1
          ? { status: 404, body: { error: "History is not available in this roster" } }
          : { tiles: [] }
      ),
    });
    const noAccessDetailHistoryCount = () => noAccessHarness.tileRequests.filter((request) => (
      request.pathname === "/api/classpilot/tiles/history"
      && request.body?.studentIds?.length === 1
      && request.body.studentIds[0] === STUDENT_ID
    )).length;

    await noAccessDetailsPage.goto(`${baseURL}/classpilot`);
    const noAccessDetailsButton = noAccessDetailsPage.getByTestId(`button-student-details-${STUDENT_ID}`);
    await noAccessDetailsButton.waitFor();
    await noAccessDetailsButton.click();
    await noAccessDetailsPage.getByTestId("student-tabs").waitFor();
    await waitUntil(
      () => noAccessDetailHistoryCount() >= 1,
      "the initially authorized Details request must finish before access is removed",
    );

    const detailHistoryCountBeforeNoAccess = noAccessDetailHistoryCount();
    historyNoLongerAuthorized = true;
    const noAccessTileRequestStart = noAccessHarness.tileRequests.length;
    const noAccessRequestStart = noAccessAggregate.requests.length;
    noAccessAggregate.setScopedResponse(success({
      students: [
        noAccessStudent({
          realtimeBinding: "binding-no-access-replaced",
          realtimeRevision: 2,
        }),
        noAccessClassmate,
      ],
    }));
    await noAccessDetailsPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await waitUntil(
      () => noAccessAggregate.requests.length > noAccessRequestStart,
      "the replacement binding must reconcile before its history denial is enforced",
    );
    await waitUntil(
      () => noAccessHarness.tileRequests.slice(noAccessTileRequestStart).some((request) => (
        request.pathname === "/api/classpilot/tiles/history"
        && request.body?.studentIds?.length === 1
        && request.body.studentIds[0] === STUDENT_ID
      )),
      "the selected student's exact detail request must reach the 404 history boundary",
    );
    await noAccessDetailsPage.getByTestId("student-tabs").waitFor({ state: "hidden" });
    await noAccessDetailsPage.getByTestId(`button-student-details-${STUDENT_ID}`).waitFor({ state: "hidden" });
    assert.equal(
      await noAccessDetailsPage.getByTestId(`button-student-details-${STUDENT_ID}`).count(),
      0,
      "a memoized tile must remove Details when a single-detail 404 revokes history access",
    );
    const detailHistoryCountAfterNoAccess = noAccessDetailHistoryCount();
    assert.ok(
      detailHistoryCountAfterNoAccess > detailHistoryCountBeforeNoAccess,
      "the denied replacement must record its one already-started detail request",
    );
    const noAccessRecheckStart = noAccessAggregate.requests.length;
    await noAccessDetailsPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await waitUntil(
      () => noAccessAggregate.requests.length > noAccessRecheckStart,
      "the 404 state must remain closed across aggregate reconciliation",
    );
    await noAccessDetailsPage.waitForTimeout(150);
    assert.equal(
      noAccessDetailHistoryCount(),
      detailHistoryCountAfterNoAccess,
      "a 404 history denial must prevent follow-on detail queries",
    );
    assert.deepEqual(noAccessHarness.pageErrors, []);

    const observedSession = teachingSession({
      id: OBSERVED_SESSION_ID,
      groupId: OBSERVED_GROUP_ID,
      teacherId: OTHER_TEACHER_ID,
    });
    const observeTransitionPage = await openScenarioPage('observeTransitionPage');
    const transitionObservedAt = new Date(Date.now() - 1_000).toISOString();
    const observeTransitionAggregate = aggregateController({
      school: success([]),
      scoped: success({
        students: [student({
          lastSeenAt: transitionObservedAt,
          realtimeObservedAt: transitionObservedAt,
          activeTabTitle: "Unapproved game",
          activeTabUrl: "https://carryover.example.edu/game",
          aiClassification: { category: "non-educational" },
        })],
      }),
    });
    const observeTransitionHarness = await configureDashboard(observeTransitionPage, {
      aggregate: observeTransitionAggregate,
      activeSession: ownSession,
      allSessions: [ownSession, observedSession],
    });
    await observeTransitionPage.goto(`${baseURL}/classpilot`);
    const transitionCard = observeTransitionPage.getByTestId(`card-student-${STUDENT_ID}`);
    await transitionCard.getByTestId(`badge-offtask-${STUDENT_ID}`).waitFor();
    await transitionCard.getByTestId(`button-allow-domain-${STUDENT_ID}`).click();
    await transitionCard.getByTestId(`badge-offtask-${STUDENT_ID}`).waitFor({ state: "hidden" });
    await observeTransitionPage.getByTestId("button-open-tab").click();
    await observeTransitionPage.getByTestId("dialog-open-tab").waitFor();
    await observeTransitionPage.getByTestId("select-admin-observe").evaluate((select, sessionId) => {
      select.value = sessionId;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }, OBSERVED_SESSION_ID);
    await observeTransitionPage.getByTestId("observe-read-only-banner").waitFor();
    await observeTransitionPage.getByTestId("dialog-open-tab").waitFor({ state: "hidden" });
    await transitionCard.getByTestId(`badge-offtask-${STUDENT_ID}`).waitFor();
    await assertObserveEntryPointsUnavailable(
      observeTransitionPage,
      observeTransitionHarness.commandPosts,
      [STUDENT_ID],
      observeTransitionHarness.coverageMutationRequests,
    );
    assert.deepEqual(observeTransitionHarness.pageErrors, []);

    const observePreviewPage = await openScenarioPage('observePreviewPage');
    const freshObservedAt = new Date(Date.now() - 1_000).toISOString();
    const observedStudent = student({
      lastSeenAt: freshObservedAt,
      realtimeObservedAt: freshObservedAt,
    });
    const movableObservedStudent = student({
      studentId: MOVED_CLASS_STUDENT_ID,
      studentName: "Mia Moved Class",
      studentEmail: "mia@example.edu",
      activeTabTitle: "Reading assignment",
      activeTabUrl: "https://reading.example.edu/chapter",
      lastSeenAt: freshObservedAt,
      realtimeObservedAt: freshObservedAt,
      realtimeBinding: "binding-movable",
    });
    const observePreviewAggregate = aggregateController({
      school: success([]),
      scoped: success({ students: [observedStudent, movableObservedStudent] }),
    });
    let returnedTelemetryEnabled = false;
    const observeBindingVersion = "v2:persistent-observe-binding";
    const observePreviewHarness = await configureDashboard(observePreviewPage, {
      aggregate: observePreviewAggregate,
      activeSession: null,
      allSessions: [observedSession],
      blockedDomains: ["supervised-secret.example.edu", "moved-secret.example.edu"],
      groupStudentIds: [SIGNED_OUT_STUDENT_ID],
      subgroups: [{ id: OBSERVED_SUBGROUP_ID, name: "Needs Check-In" }],
      subgroupMembers: {
        [OBSERVED_SUBGROUP_ID]: [SIGNAL_LOST_STUDENT_ID],
      },
      screenshotTiles: () => ({
        tiles: [{
          studentId: STUDENT_ID,
          bindingVersion: observeBindingVersion,
          screenshot: {
            screenshot: TINY_SCREENSHOT_DATA_URL,
            timestamp: freshObservedAt,
            tabTitle: returnedTelemetryEnabled ? "Returned after supervision" : "Observed lesson screen",
            tabUrl: returnedTelemetryEnabled
              ? "https://returned.example.edu/current"
              : "https://lesson.example.edu/current",
            bindingVersion: observeBindingVersion,
          },
        }],
      }),
      historyTiles: () => ({
        tiles: [{
          studentId: STUDENT_ID,
          heartbeats: [{
            activeTabUrl: returnedTelemetryEnabled
              ? "https://returned.example.edu/activity"
              : "https://research.example.edu/article",
            activeTabTitle: returnedTelemetryEnabled ? "Returned activity" : "Research history",
            favicon: TINY_SCREENSHOT_DATA_URL,
            timestamp: freshObservedAt,
          }],
        }],
      }),
    });
    await observePreviewPage.goto(`${baseURL}/classpilot`);
    await observePreviewPage.getByTestId("button-view-available-students").click();
    await observePreviewPage.getByTestId("button-claim-selected-students").waitFor();
    await observePreviewPage.getByTestId("select-admin-observe").selectOption(OBSERVED_SESSION_ID);
    await observePreviewPage.getByTestId("observe-read-only-banner").waitFor();

    const observedCard = observePreviewPage.getByTestId(`card-student-${STUDENT_ID}`);
    await observedCard.waitFor();
    const screenshot = observedCard.getByTestId(`screenshot-${STUDENT_ID}`);
    await screenshot.waitFor();
    assert.equal(await screenshot.getAttribute("src"), TINY_SCREENSHOT_DATA_URL);
    await observedCard.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
    await observePreviewPage.getByTestId("expanded-screenshot-dialog").waitFor();
    await observePreviewPage.getByText("Automatically refreshed screenshot. Not live video.", { exact: true }).waitFor();
    await observePreviewPage.getByTestId("expanded-screenshot-dialog").getByRole("button", { name: "Close" }).click();
    await observePreviewPage.getByTestId("expanded-screenshot-dialog").waitFor({ state: "hidden" });
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await observePreviewPage.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await observePreviewPage.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "visible",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await screenshot.waitFor();
    }
    await observedCard.getByText("Recent", { exact: true }).waitFor();
    await observedCard.locator('[title="Research history"]').waitFor();
    assert.equal(await observedCard.getByText(/In supervision/i).count(), 0);
    assert.equal(await observedCard.getByText("Controls locked", { exact: true }).count(), 0);
    await observedCard.getByText("Ada Student", { exact: true }).click();
    await observePreviewPage.getByTestId("expanded-screenshot-dialog").waitFor();
    assert.equal(
      await observePreviewPage.getByTestId("student-tabs").count(),
      0,
      "clicking an Observe tile body must enlarge the screenshot without opening Details",
    );
    await observePreviewPage.getByTestId("expanded-screenshot-dialog").getByRole("button", { name: "Close" }).click();
    await observePreviewPage.getByTestId("expanded-screenshot-dialog").waitFor({ state: "hidden" });

    const observeDetailsButton = observedCard.getByTestId(`button-student-details-${STUDENT_ID}`);
    await observeDetailsButton.click();
    await observePreviewPage.getByTestId("student-tabs").waitFor();
    assert.equal(await observePreviewPage.getByTestId("tab-screens").count(), 1, "ordinary Observe must open the read-only detail drawer");
    assert.equal(
      await observePreviewPage.getByTestId("expanded-screenshot-dialog").count(),
      0,
      "Observe Details must not reopen the screenshot viewer",
    );
    await observePreviewPage.getByRole("button", { name: "Close" }).click();
    await observePreviewPage.getByTestId("student-tabs").waitFor({ state: "hidden" });
    assert.equal(
      await observeDetailsButton.evaluate((element) => document.activeElement === element),
      true,
      "closing the Observe Details sidebar must restore focus to Details",
    );
    assert.equal(
      (await observePreviewPage.getByTestId("badge-selection-count").innerText()).trim(),
      "Viewing: Biology - All 2 students\n2 connected · 0 signing in · 0 updating · 0 signal lost · 0 updates unavailable · 0 signed out",
    );
    await observePreviewPage.getByTestId("input-search-students").fill("No matching student");
    await observedCard.waitFor({ state: "hidden" });
    assert.equal(
      (await observePreviewPage.getByTestId("badge-selection-count").innerText()).trim(),
      "Viewing: Biology - All 2 students\n2 connected · 0 signing in · 0 updating · 0 signal lost · 0 updates unavailable · 0 signed out",
      "text search must not change Observe totals",
    );
    await observePreviewPage.getByTestId("input-search-students").fill("");
    await observedCard.waitFor();
    await assertObserveEntryPointsUnavailable(
      observePreviewPage,
      observePreviewHarness.commandPosts,
      [STUDENT_ID, MOVED_CLASS_STUDENT_ID],
      observePreviewHarness.coverageMutationRequests,
    );

    const movableObservedCard = observePreviewPage.getByTestId(`card-student-${MOVED_CLASS_STUDENT_ID}`);
    await movableObservedCard.getByTestId(`button-student-details-${MOVED_CLASS_STUDENT_ID}`).click();
    await observePreviewPage.getByTestId("student-tabs").waitFor();

    await waitUntil(
      () => observePreviewHarness.tileRequests.some((request) => (
        request.pathname === "/api/classpilot/tiles/screenshots"
        && request.body?.studentIds?.includes(STUDENT_ID)
      )),
      "Observe must request the observed student's screenshot batch",
    );
    await waitUntil(
      () => observePreviewHarness.tileRequests.some((request) => (
        request.pathname === "/api/classpilot/tiles/history"
        && request.body?.studentIds?.includes(STUDENT_ID)
      )),
      "Observe must request the observed student's history batch",
    );
    await waitUntil(
      () => observePreviewHarness.observationLeaseRequests.some((request) => (
        request.method === "PUT"
        && request.pathname === `/api/classpilot/teaching-sessions/${OBSERVED_SESSION_ID}/observation-lease`
      )),
      "Observe must acquire a lease for the observed teaching session",
    );
    const observedLease = observePreviewHarness.observationLeaseRequests.find((request) => (
      request.method === "PUT"
      && request.pathname === `/api/classpilot/teaching-sessions/${OBSERVED_SESSION_ID}/observation-lease`
    ));
    assert.deepEqual(observedLease.body?.scope, { kind: "class" });
    assert.equal(typeof observedLease.body?.viewerInstanceId, "string");
    assert.ok(observedLease.body.viewerInstanceId.length > 0);

    const tileRequestCountBeforeSupervision = observePreviewHarness.tileRequests.length;
    const signalLostAt = new Date(Date.now() - 2 * 60_000).toISOString();
    observePreviewAggregate.setScopedResponse(success({
      students: [
        student({
          lastSeenAt: freshObservedAt,
          realtimeObservedAt: freshObservedAt,
          realtimeBinding: "binding-supervised",
          realtimeRevision: 2,
          activeTabTitle: "Supervised secret",
          activeTabUrl: "https://supervised-secret.example.edu/private",
          aiClassification: { category: "non-educational" },
          supervisionState: "temporary_coverage",
          supervisionContext: {
            id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            type: "supervision",
            name: "Study Hall",
            assignedStaff: {
              id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
              displayName: "Morgan Monitor",
            },
          },
        }),
        student({
          studentId: SIGNED_OUT_STUDENT_ID,
          studentName: "Sam Signed Out",
          studentEmail: "sam@example.edu",
          status: "offline",
          loginState: "not_logged_in",
          isLoggedIn: false,
          commandable: false,
          monitoringState: "offline",
          activityState: "signed_out",
          activeTabTitle: null,
          activeTabUrl: null,
          lastSeenAt: null,
          realtimeObservedAt: null,
          realtimeBinding: null,
          realtimeRevision: 2,
        }),
        student({
          studentId: SIGNAL_LOST_STUDENT_ID,
          studentName: "Lena Signal",
          studentEmail: "lena@example.edu",
          monitoringState: "signal_lost",
          activityFresh: false,
          monitoringLostAt: signalLostAt,
          lastSeenAt: signalLostAt,
          realtimeObservedAt: signalLostAt,
          realtimeBinding: "binding-signal",
          realtimeRevision: 2,
        }),
        student({
          studentId: MOVED_CLASS_STUDENT_ID,
          studentName: "Mia Moved Class",
          studentEmail: "mia@example.edu",
          activeTabTitle: "Different class secret",
          activeTabUrl: "https://moved-secret.example.edu/private",
          lastSeenAt: freshObservedAt,
          realtimeObservedAt: freshObservedAt,
          realtimeBinding: "binding-moved",
          realtimeRevision: 2,
          supervisionContext: {
            id: "12121212-1212-4121-8121-121212121212",
            type: "class",
            name: "Different Active Class",
          },
        }),
      ],
    }));
    await observePreviewHarness.authenticateWebSocket({ force: true });

    const supervisedCard = observePreviewPage.getByTestId(`card-student-${STUDENT_ID}`);
    const signedOutCard = observePreviewPage.getByTestId(`card-student-${SIGNED_OUT_STUDENT_ID}`);
    const signalLostCard = observePreviewPage.getByTestId(`card-student-${SIGNAL_LOST_STUDENT_ID}`);
    const movedClassCard = observePreviewPage.getByTestId(`card-student-${MOVED_CLASS_STUDENT_ID}`);
    await signedOutCard.waitFor();
    await signalLostCard.waitFor();
    await observePreviewPage.getByTestId("student-tabs").waitFor({ state: "hidden" });
    await supervisedCard.getByText("Controls locked", { exact: true }).waitFor();
    assert.ok(await supervisedCard.getByText("In supervision: Study Hall - Morgan Monitor", { exact: true }).count() > 0);
    assert.equal(await supervisedCard.getByTestId(`screenshot-${STUDENT_ID}`).count(), 0);
    assert.equal(await supervisedCard.getByText("Recent", { exact: true }).count(), 0);
    assert.equal(await supervisedCard.getByText("Online", { exact: true }).count(), 0, "supervised telemetry must not show a current-status badge");
    assert.equal(await supervisedCard.getByTestId(`badge-offtask-${STUDENT_ID}`).count(), 0);
    assert.equal(await supervisedCard.getByTestId(`button-lock-toggle-${STUDENT_ID}`).count(), 0, "supervision must hide the tile command button");
    assert.equal(
      await supervisedCard.getByTestId(`button-student-details-${STUDENT_ID}`).count(),
      0,
      "supervision must hide Details with the rest of the student's private monitoring context",
    );
    assert.equal(
      await signedOutCard.getByTestId(`button-student-details-${SIGNED_OUT_STUDENT_ID}`).count(),
      1,
      "signed-out students must retain the authorized Details action",
    );
    assert.equal(
      await signalLostCard.getByTestId(`button-student-details-${SIGNAL_LOST_STUDENT_ID}`).count(),
      1,
      "signal-lost students must retain the authorized Details action",
    );
    assert.equal(
      await movedClassCard.count(),
      0,
      "a frozen-roster student now owned by another active class must not render",
    );
    assert.equal(
      await observePreviewPage.getByText("Blocked Domain Accessed", { exact: true }).count(),
      0,
      "supervised telemetry must not leak through blocked-domain alerts",
    );
    assert.equal(
      await observePreviewPage.getByText(/(?:supervised-secret|moved-secret)\.example\.edu/).count(),
      0,
      "supervised URLs must not appear outside the suppressed tile",
    );
    assert.equal(
      (await signedOutCard.getByTestId(`text-unavailable-status-${SIGNED_OUT_STUDENT_ID}`).innerText()).trim(),
      "Not logged in",
    );
    assert.equal(
      (await signalLostCard.getByTestId(`text-unavailable-status-${SIGNAL_LOST_STUDENT_ID}`).innerText()).trim(),
      "Monitoring signal lost",
    );
    assert.equal(
      (await observePreviewPage.getByTestId("badge-selection-count").innerText()).trim(),
      "Viewing: Biology - All 3 students\n0 connected · 0 signing in · 0 updating · 1 signal lost · 0 updates unavailable · 1 signed out · 1 in supervision",
    );
    assert.equal((await observePreviewPage.getByTestId("text-online-count").innerText()).trim(), "0");
    assert.equal((await observePreviewPage.getByTestId("text-idle-count").innerText()).trim(), "0");
    assert.equal((await observePreviewPage.getByTestId("text-offtask-count").innerText()).trim(), "0");

    await waitUntil(
      () => observePreviewHarness.tileRequests.some((request) => (
        request.body?.studentIds?.includes(SIGNAL_LOST_STUDENT_ID)
      )),
      "eligible status tiles must finish their batch request",
    );
    assert.equal(
      observePreviewHarness.tileRequests.slice(tileRequestCountBeforeSupervision).some((request) => (
        request.body?.studentIds?.includes(STUDENT_ID)
        && request.body?.studentIds?.includes(MOVED_CLASS_STUDENT_ID)
        && request.body?.studentIds?.includes(SIGNAL_LOST_STUDENT_ID)
      )),
      true,
      "presentation filters and supervision state must not reshape the frozen-roster query cohort",
    );
    const tileRequestCountBeforeSupervisedClick = observePreviewHarness.tileRequests.length;
    await supervisedCard.click();
    await observePreviewPage.waitForTimeout(200);
    assert.equal(await observePreviewPage.getByTestId("student-tabs").count(), 0, "a supervised tile must not open the detail drawer");
    assert.equal(await observePreviewPage.getByTestId("expanded-screenshot-dialog").count(), 0, "a supervised tile must not open a screenshot viewer");
    assert.equal(
      observePreviewHarness.tileRequests.slice(tileRequestCountBeforeSupervisedClick).some((request) => (
        request.body?.studentIds?.length === 1
        &&
        request.body?.studentIds?.includes(STUDENT_ID)
      )),
      false,
      "clicking a supervised tile must not issue a single-student history request",
    );

    const subgroupFilter = observePreviewPage.getByTestId("select-subgroup-filter");
    await subgroupFilter.waitFor();
    await subgroupFilter.selectOption(OBSERVED_SUBGROUP_ID);
    await signalLostCard.waitFor();
    await supervisedCard.waitFor({ state: "hidden" });
    await signedOutCard.waitFor({ state: "hidden" });
    assert.equal(
      (await observePreviewPage.getByTestId("badge-selection-count").innerText()).trim(),
      "Viewing: Biology - Needs Check-In - 1 student\n0 connected · 0 signing in · 0 updating · 1 signal lost · 0 updates unavailable · 0 signed out",
      "Observe subgroup selection must scope its roster and totals",
    );
    await subgroupFilter.selectOption("");
    await supervisedCard.waitFor();
    await signedOutCard.waitFor();
    assert.equal(
      (await observePreviewPage.getByTestId("badge-selection-count").innerText()).trim(),
      "Viewing: Biology - All 3 students\n0 connected · 0 signing in · 0 updating · 1 signal lost · 0 updates unavailable · 1 signed out · 1 in supervision",
    );
    await assertObserveEntryPointsUnavailable(
      observePreviewPage,
      observePreviewHarness.commandPosts,
      [STUDENT_ID, SIGNED_OUT_STUDENT_ID, SIGNAL_LOST_STUDENT_ID],
      observePreviewHarness.coverageMutationRequests,
    );
    assert.deepEqual(observePreviewHarness.commandPosts, []);
    assert.deepEqual(observePreviewHarness.coverageMutationRequests, []);

    const tileRequestCountBeforeReturn = observePreviewHarness.tileRequests.length;
    const aggregateRequestCountBeforeReturn = observePreviewAggregate.requests.length;
    const returnedObservedAt = new Date(Date.now() - 500).toISOString();
    returnedTelemetryEnabled = true;
    observePreviewAggregate.setScopedResponse(success({
      students: [student({
        lastSeenAt: returnedObservedAt,
        realtimeObservedAt: returnedObservedAt,
        realtimeBinding: "binding-returned",
        realtimeRevision: 3,
        supervisionState: null,
        supervisionContext: null,
        aiClassification: null,
      })],
    }));
    await observePreviewHarness.sendWebSocketMessage({
      type: "student-registered",
      studentId: STUDENT_ID,
    });
    await waitUntil(
      () => observePreviewAggregate.requests.length > aggregateRequestCountBeforeReturn,
      "ownership return must refetch the observed roster",
    );
    await waitUntil(
      () => observePreviewHarness.tileRequests.slice(tileRequestCountBeforeReturn).some((request) => (
        request.body?.studentIds?.includes(STUDENT_ID)
      )),
      "returned student telemetry may be requested only after the ownership-eligible roster refetch",
    );
    const returnedCard = observePreviewPage.getByTestId(`card-student-${STUDENT_ID}`);
    await returnedCard.getByTestId(`screenshot-${STUDENT_ID}`).waitFor();
    await returnedCard.getByText("Returned after supervision", { exact: true }).waitFor();
    await returnedCard.locator('[title="Returned activity"]').waitFor();
    assert.equal(await returnedCard.getByText("Controls locked", { exact: true }).count(), 0);
    assert.equal(
      (await observePreviewPage.getByTestId("badge-selection-count").innerText()).trim(),
      "Viewing: Biology - All 1 student\n1 connected · 0 signing in · 0 updating · 0 signal lost · 0 updates unavailable · 0 signed out",
    );
    await assertObserveEntryPointsUnavailable(
      observePreviewPage,
      observePreviewHarness.commandPosts,
      [STUDENT_ID],
      observePreviewHarness.coverageMutationRequests,
    );
    assert.deepEqual(observePreviewHarness.pageErrors, []);

    const observePage = await openScenarioPage('observePage');
    const observeAggregate = aggregateController({
      school: success([]),
      scoped: failure({
        requestId: "bad:id",
        headerRequestId: ".req-observe_header",
      }),
    });
    const observeHarness = await configureDashboard(observePage, {
      aggregate: observeAggregate,
      activeSession: null,
      allSessions: [observedSession],
    });
    await observePage.goto(`${baseURL}/classpilot`);
    await observePage.getByTestId("select-admin-observe").selectOption(OBSERVED_SESSION_ID);
    await observePage.getByTestId("observe-read-only-banner").waitFor();
    await observePage.getByTestId("students-query-error").waitFor();
    assert.equal(
      (await observePage.getByTestId("students-error-request-id").innerText()).trim(),
      "Request ID: .req-observe_header",
      "an invalid response-body request ID must fall back to a valid punctuation-leading x-request-id header",
    );
    assert.ok(
      observeAggregate.requests.some((request) => request.teachingSessionId === OBSERVED_SESSION_ID),
      "Observe mode must scope the aggregate request to the selected session",
    );
    await assertUnknownCounts(observePage);
    await assertCommandEntryPointsUnavailable(observePage, observeHarness.commandPosts);
    assert.deepEqual(observeHarness.pageErrors, []);

    const malformedPage = await openScenarioPage('malformedPage');
    const malformedAggregate = aggregateController({
      school: success([]),
      scoped: success({ students: null }),
    });
    const malformedHarness = await configureDashboard(malformedPage, {
      aggregate: malformedAggregate,
      activeSession: ownSession,
      allSessions: [ownSession],
    });
    await malformedPage.goto(`${baseURL}/classpilot`);
    await waitUntil(
      () => malformedAggregate.requests.some((request) => request.teachingSessionId === OWN_SESSION_ID),
      "malformed owned-session aggregate request must start",
    );
    await malformedPage.getByTestId("students-query-error").waitFor({ timeout: 7_500 }).catch(async (error) => {
      assert.fail(`${error.message}\nAggregate requests: ${JSON.stringify(malformedAggregate.requests)}\nPage: ${await malformedPage.locator("body").innerText()}`);
    });
    assert.match(await malformedPage.getByTestId("students-query-error").innerText(), /Student data could not be loaded from the server/);
    assert.doesNotMatch(await malformedPage.getByTestId("students-query-error").innerText(), /expected contract/);
    assert.equal(await malformedPage.getByTestId("students-error-request-id").count(), 0);
    await assertUnknownCounts(malformedPage);
    await assertCommandEntryPointsUnavailable(malformedPage, malformedHarness.commandPosts);
    assert.deepEqual(malformedHarness.pageErrors, []);

    const firstPaintPage = await openScenarioPage('firstPaintPage');
    // A stubbed IntersectionObserver reports nothing until the test drives it,
    // which is exactly the window in which the wall used to paint featureless
    // gray boxes and gate every viewport-scoped read on an empty near set.
    await firstPaintPage.addInitScript(() => {
      const callbacks = new Set();
      window.__emitTileIntersections = (isIntersecting) => {
        const targets = [...document.querySelectorAll("[data-student-viewport-id]")];
        for (const callback of callbacks) {
          callback(targets.map((target) => ({ target, isIntersecting })));
        }
      };
      window.IntersectionObserver = class {
        constructor(callback) {
          this.callback = callback;
          callbacks.add(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {
          callbacks.delete(this.callback);
        }
        takeRecords() {
          return [];
        }
      };
    });
    const firstPaintStudent = student({ realtimeBinding: "first-paint-binding" });
    const firstPaintAggregate = aggregateController({
      school: success([]),
      scoped: success({ students: [firstPaintStudent] }),
    });
    const firstPaintScreenshotGate = new Promise((resolve) => {
      releaseFirstPaintScreenshots = resolve;
    });
    const firstPaintHarness = await configureDashboard(firstPaintPage, {
      aggregate: firstPaintAggregate,
      activeSession: ownSession,
      allSessions: [ownSession],
      screenshotTiles: async () => {
        await firstPaintScreenshotGate;
        return {
          tiles: [{
            studentId: STUDENT_ID,
            screenshot: {
              screenshot: TINY_SCREENSHOT_DATA_URL,
              timestamp: new Date().toISOString(),
              tabTitle: "First paint screen",
              tabUrl: "https://lesson.example.edu/first-paint",
            },
          }],
        };
      },
    });
    await firstPaintPage.goto(`${baseURL}/classpilot`);
    reportScenario('dashboard loaded; waiting for unresolved cohort stand-in');

    const firstPaintSkeleton = firstPaintPage.getByTestId(`student-tile-skeleton-${STUDENT_ID}`);
    await firstPaintSkeleton.waitFor();
    assert.equal(
      await firstPaintPage.getByTestId(`student-tile-skeleton-name-${STUDENT_ID}`).innerText(),
      "Ada Student",
      "the first-paint stand-in must keep the roster identity visible",
    );
    assert.equal(
      await firstPaintPage.locator('div[aria-hidden="true"][class*="bg-muted/10"]').count(),
      0,
      "an unresolved tile must never render a featureless gray box",
    );
    assert.ok(
      (await firstPaintSkeleton.boundingBox())?.height >= 400,
      "the stand-in must hold the real tile height so the wall does not reflow",
    );
    await waitUntil(
      () => firstPaintHarness.tileRequests.some((request) => (
        request.pathname === "/api/classpilot/tiles/history"
        && (request.body?.studentIds || []).includes(STUDENT_ID)
      )),
      "an IntersectionObserver that has not reported yet must poll every cohort, not an empty near set",
    );

    releaseFirstPaintScreenshots();
    reportScenario('first screenshot response released');
    const firstPaintCard = firstPaintPage.getByTestId(`card-student-${STUDENT_ID}`);
    await firstPaintCard.waitFor();
    await firstPaintCard.getByTestId(`screenshot-${STUDENT_ID}`).waitFor();
    assert.equal(
      await firstPaintPage.getByTestId(`student-tile-skeleton-${STUDENT_ID}`).count(),
      0,
      "the stand-in must be replaced by the real tile once its cohort resolves",
    );

    // Scrolling a tile out of the enter margin and straight back must not
    // unmount it: the viewport is a polling gate, never a mount gate.
    await firstPaintPage.evaluate(() => window.__emitTileIntersections(false));
    await firstPaintCard.getByTestId(`screenshot-${STUDENT_ID}`).waitFor();
    await firstPaintPage.evaluate(() => window.__emitTileIntersections(true));
    await firstPaintPage.evaluate(() => window.__emitTileIntersections(false));
    await firstPaintPage.evaluate(() => window.__emitTileIntersections(true));
    assert.equal(
      await firstPaintCard.getByTestId(`screenshot-${STUDENT_ID}`).count(),
      1,
      "a scroll-direction reversal must not blank an already painted tile",
    );
    assert.equal(
      await firstPaintPage.locator('div[aria-hidden="true"][class*="bg-muted/10"]').count(),
      0,
      "offscreen tiles must stay mounted instead of collapsing to a gray box",
    );
    assert.deepEqual(firstPaintHarness.pageErrors, []);
    reportScenario('all assertions completed');
  } catch (error) {
    reportScenario(`failed: ${error.message.split('\n')[0]}`);
    const page = pages.at(-1);
    const ui = page && !page.isClosed() ? await bounded(() => page.evaluate(studentId => ({
      readyState: document.readyState,
      skeleton: Boolean(document.querySelector(`[data-testid="student-tile-skeleton-${studentId}"]`)),
      card: Boolean(document.querySelector(`[data-testid="card-student-${studentId}"]`)),
      preview: Boolean(document.querySelector(`[data-testid="screenshot-${studentId}"]`)),
      queryError: Boolean(document.querySelector('[data-testid="students-query-error"]')),
    }), STUDENT_ID), 2_000, 'Scenario failure diagnostics').catch(() => ({ unavailable: true })) : { closed: true };
    t.diagnostic(JSON.stringify({ scenario: scenario?.name, ui,
      pageErrors: scenario?.pageErrors.slice(-5), failedResponses: scenario?.failedResponses.slice(-5) }));
    throw error;
  } finally {
    // Resolve the held route on both assertion failure and cancellation before
    // closing its context. Keep cleanup bounded and preserve the original error.
    releaseFirstPaintScreenshots?.();
    for (const page of pages) await closePage(page).catch(error => t.diagnostic(error.message));
    await bounded(() => browser?.close(), 5_000, 'Browser cleanup').catch(error => t.diagnostic(error.message));
    await bounded(() => vite.close(), 5_000, 'Vite cleanup').catch(error => t.diagnostic(error.message));
    t.signal.removeEventListener('abort', onAbort);
  }
});

test('precise Waypoint review preserves canonical resource commands and discards an edited boundary', { timeout: 60_000 }, async () => {
  const vite = await createServer({ cacheDir: DASHBOARD_CACHE, root: APP_ROOT, logLevel: 'error', server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  const baseURL = `http://127.0.0.1:${vite.httpServer.address().port}`;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const now = new Date('2026-09-30T14:05:00.000Z');
  await page.clock.install({ time: now });
  try {
    const live = teachingSession();
    const rows = [student({ lastSeenAt: now.toISOString(), realtimeObservedAt: now.toISOString(), capabilities: { preciseRestrictionResourcesV1: true } })];
    const harness = await configureDashboard(page, { userRole: 'teacher', aggregate: aggregateController({ school: success(rows), scoped: success(rows) }),
      activeSession: live, allSessions: [live], acknowledgeSessionSubscriptions: true,
      flightPathResponse: { flightPaths: [], features: { preciseRestrictionResources: true } },
      scopePreviewResponse: request => ({ schemaVersion: 1, purpose: 'waypoint', boundary: request.postDataJSON().boundary,
        scopes: [{ type: 'resource', hostname: 'docs.google.com', label: 'Google Form', url: 'https://docs.google.com/forms/d/reviewed-form/viewform', description: 'Only this Google Form is allowed.' }],
        warnings: [], skipped: [], authoring: { allowedDomains: [], resources: [], url: 'https://docs.google.com/forms/d/reviewed-form/viewform' },
      }),
    });
    await page.goto(`${baseURL}/classpilot`);
    await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
    await page.getByTestId('button-lock-screen').click();
    assert.match(await page.getByTestId('dialog-lock-screen').innerText(), /website.*may differ/);
    await page.getByTestId('radio-lock-screen-specific').check();
    await page.getByTestId('input-lock-screen-url').fill('https://forms.gle/AbCdEfGhIj');
    await page.getByTestId('radio-lock-screen-boundary-resource').check();
    const confirm = page.getByTestId('button-confirm-lock-screen');
    assert.doesNotMatch(await page.getByTestId('dialog-lock-screen').innerText(), /Browsing remains allowed on its hostname/);
    assert.equal(await confirm.isDisabled(), true);
    await page.getByTestId('button-review-restriction-scope').click();
    await page.getByRole('region', { name: 'Reviewed allowed scope' }).waitFor();
    await page.getByTestId('radio-lock-screen-boundary-website').check();
    assert.equal(await confirm.isDisabled(), true);
    await page.getByTestId('radio-lock-screen-boundary-resource').check();
    assert.equal(await confirm.isDisabled(), true);
    await page.getByTestId('button-review-restriction-scope').click();
    await page.getByRole('region', { name: 'Reviewed allowed scope' }).waitFor();
    const previewArtifacts = path.resolve(process.env.TEMP || '/tmp', 'schoolpilot-precise-scopes');
    mkdirSync(previewArtifacts, { recursive: true });
    await confirm.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(previewArtifacts, 'waypoint-desktop.png'), fullPage: true });
    await confirm.click();
    await waitUntil(() => harness.commandPosts.length > 0, 'Reviewed Waypoint must submit through the existing exact student command contract');
    assert.deepEqual(harness.commandPosts.at(-1).body.commandPayload, { url: 'https://docs.google.com/forms/d/reviewed-form/viewform', boundary: 'resource' });
    assert.deepEqual(harness.commandPosts.at(-1).body.targetStudentIds, [STUDENT_ID]);
    assert.equal(harness.scopePreviewRequests.every(row => row.schoolId === SCHOOL_ID), true);
    assert.equal(JSON.stringify(harness.commandPosts).includes('forms.gle'), false);
    assert.deepEqual(harness.pageErrors, []);
  } finally { await page.close(); await browser.close(); await vite.close(); }
});

test('terminal read denials stop clock and lifecycle replay and recover only after authority or checked retry', { timeout: 120_000 }, async () => {
  const vite = await createServer({ cacheDir: DASHBOARD_CACHE, root: APP_ROOT, logLevel: 'error', server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  const baseURL = `http://127.0.0.1:${vite.httpServer.address().port}`;
  const browser = await chromium.launch({ headless: true });
  const fixedTime = new Date('2026-09-04T12:00:00Z');
  const live = teachingSession();
  const rows = (binding = 'binding-a') => [student({
    realtimeBinding: binding, lastSeenAt: fixedTime.toISOString(), realtimeObservedAt: fixedTime.toISOString(),
  })];
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
  const lifecycleBurst = (page) => page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const pages = [];
  try {
    const tilesPage = await browser.newPage();
    pages.push(tilesPage);
    await tilesPage.clock.install({ time: fixedTime });
    let denyTiles = true;
    let tileStoreUnavailable = false;
    const tileAggregate = aggregateController({ scoped: success(rows()) });
    const tileHarness = await configureDashboard(tilesPage, {
      aggregate: tileAggregate, activeSession: live, allSessions: [live],
      screenshotTiles: () => denyTiles
        ? { status: 404, body: { code: 'CLASSPILOT_NO_ACCESSIBLE_TILES' } }
        : tileStoreUnavailable
          ? { status: 503, body: { error: 'Screenshot store temporarily unavailable' } }
          : { tiles: [{ studentId: STUDENT_ID, screenshot: null }] },
    });
    await tilesPage.goto(`${baseURL}/classpilot`);
    await tilesPage.getByTestId('tile-read-denied').waitFor();
    await tileHarness.authenticateWebSocket();
    const screenshots = () => tileHarness.tileRequests.filter((request) => request.pathname.endsWith('/screenshots'));
    const deniedCount = screenshots().length;
    await tilesPage.clock.fastForward(65_000);
    await lifecycleBurst(tilesPage);
    await tileHarness.sendWebSocketMessage({
      type: 'screenshot-available', schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID,
      studentId: STUDENT_ID, capturedAt: '2026-09-04T12:01:00Z',
    });
    await tilesPage.clock.fastForward(65_000);
    await settle();
    assert.equal(screenshots().length, deniedCount, 'cohort404 must survive poll ticks, cache scrubs, focus and targeted events');
    assert.equal(await tilesPage.getByTestId(`screenshot-${STUDENT_ID}`).count(), 0);
    denyTiles = false;
    const parentsBeforeRetry = tileHarness.sessionRequests.length;
    await tilesPage.getByTestId('retry-tile-reads').click();
    await waitUntil(() => screenshots().length > deniedCount, 'a checked explicit retry must recover the current binding');
    await tilesPage.getByTestId('tile-read-denied').waitFor({ state: 'hidden' });
    assert.ok(tileHarness.sessionRequests.length > parentsBeforeRetry, 'explicit retry refreshes parent authority before replay');
    const nullCount = screenshots().length;
    await tilesPage.clock.fastForward(31_000);
    await waitUntil(() => screenshots().length > nullCount, 'successful screenshot:null is a cache miss and keeps reconciliation active');

    tileStoreUnavailable = true;
    const beforeOutage = screenshots().length;
    await tilesPage.clock.fastForward(31_000);
    await waitUntil(() => screenshots().length > beforeOutage, 'transient store failures reach the ordinary poll');
    const duringOutage = screenshots().length;
    await tilesPage.clock.fastForward(31_000);
    await waitUntil(() => screenshots().length > duringOutage, 'a503 must retain later reconciliation without an explicit retry');
    assert.equal(await tilesPage.getByTestId('tile-read-denied').count(), 0);
    tileStoreUnavailable = false;
    const beforeRecovery = screenshots().length;
    await tilesPage.clock.fastForward(31_000);
    await waitUntil(() => screenshots().length > beforeRecovery, 'transient store recovery requires no authority reset');

    // A second denial is independent of the first checked retry. The original
    // student can regain access under a new binding without reloading the app.
    denyTiles = true;
    await tilesPage.clock.fastForward(31_000);
    await tilesPage.getByTestId('tile-read-denied').waitFor();
    const secondDeniedCount = screenshots().length;
    denyTiles = false;
    tileAggregate.setScopedResponse(success(rows('replacement-binding').map((row) => ({
      ...row, realtimeRevision: 2, realtimeObservedAt: '2026-09-04T12:03:00Z', lastSeenAt: '2026-09-04T12:03:00Z',
    }))));
    await tilesPage.clock.fastForward(1000);
    await lifecycleBurst(tilesPage);
    await waitUntil(() => screenshots().length > secondDeniedCount, 'an authoritative binding replacement re-arms its own tile');
    await tilesPage.getByTestId('tile-read-denied').waitFor({ state: 'hidden' });
    assert.deepEqual(tileHarness.pageErrors, []);
    await tilesPage.close();

    const leasePage = await browser.newPage();
    pages.push(leasePage);
    await leasePage.clock.install({ time: fixedTime });
    let denyLease = true;
    const leaseHarness = await configureDashboard(leasePage, {
      aggregate: aggregateController({ scoped: success(rows()) }), activeSession: live, allSessions: [live],
      observationLeaseResponse: () => denyLease
        ? { status: 404, body: { code: 'OBSERVATION_SESSION_UNAVAILABLE' } }
        : { renewAfterSeconds: 30 },
    });
    await leasePage.goto(`${baseURL}/classpilot`);
    await leasePage.getByTestId('screenshot-observation-denied').waitFor();
    const leasePuts = () => leaseHarness.observationLeaseRequests.filter((request) => request.method === 'PUT').length;
    const deniedLeaseCount = leasePuts();
    await leasePage.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await leasePage.clock.fastForward(120_000);
    await lifecycleBurst(leasePage);
    await settle();
    assert.equal(leasePuts(), deniedLeaseCount, 'visibility changes cannot restart a terminally denied lease');
    denyLease = false;
    await leasePage.getByTestId('retry-observation-reads').click();
    await waitUntil(() => leasePuts() === deniedLeaseCount + 1, 'checked retry acquires one new exact-viewer lease');
    await leasePage.getByTestId('screenshot-observation-denied').waitFor({ state: 'hidden' });
    await leasePage.clock.fastForward(31_000);
    await waitUntil(() => leasePuts() === deniedLeaseCount + 2, 'successful leases retain ordinary renewal');
    assert.deepEqual(leaseHarness.pageErrors, []);
    await leasePage.close();

    const claimedPage = await browser.newPage();
    pages.push(claimedPage);
    await claimedPage.clock.install({ time: fixedTime });
    let denyClaimedHistory = true;
    const claimedHarness = await configureDashboard(claimedPage, {
      aggregate: aggregateController(),
      claimedStudents: rows().map((row) => ({
        ...row, contextId: 'coverage-context', supervisionState: 'claimed',
        supervisionContext: { type: 'coverage', id: 'coverage-context', assignedStaffId: ADMIN_ID },
      })),
      historyTiles: () => denyClaimedHistory
        ? { status: 404, body: { code: 'CLASSPILOT_NO_ACCESSIBLE_TILES' } }
        : { tiles: [{ studentId: STUDENT_ID, heartbeats: [] }] },
    });
    await claimedPage.goto(`${baseURL}/classpilot`);
    await claimedPage.getByTestId('button-view-claimed-students').click();
    await claimedPage.getByTestId('tile-read-denied').waitFor();
    const historyPosts = () => claimedHarness.tileRequests.filter((request) => request.pathname.endsWith('/history')).length;
    const deniedHistoryCount = historyPosts();
    await claimedPage.clock.fastForward(65_000);
    await lifecycleBurst(claimedPage);
    await claimedPage.getByTestId('button-view-class-students').click();
    await claimedPage.getByTestId('button-view-claimed-students').click();
    await settle();
    assert.equal(historyPosts(), deniedHistoryCount, 'coverage history404 survives lifecycle and view return');
    denyClaimedHistory = false;
    const claimedRefreshesBefore = claimedHarness.claimedRosterRequests.length;
    const classRefreshesBefore = claimedHarness.sessionRequests.length;
    await claimedPage.getByRole('button', { name: 'Refresh coverage', exact: true }).click();
    await waitUntil(() => historyPosts() > deniedHistoryCount, 'checked coverage retry must re-arm restored history without an active class');
    await claimedPage.getByTestId('tile-read-denied').waitFor({ state: 'hidden' });
    assert.ok(claimedHarness.claimedRosterRequests.length > claimedRefreshesBefore);
    assert.equal(claimedHarness.sessionRequests.length, classRefreshesBefore, 'coverage retry uses its own roster authority');
    assert.deepEqual(claimedHarness.pageErrors, []);
    await claimedPage.close();

    const retainedObservePage = await browser.newPage();
    pages.push(retainedObservePage);
    await retainedObservePage.clock.install({ time: fixedTime });
    const observed = teachingSession({ id: OBSERVED_SESSION_ID, groupId: OBSERVED_GROUP_ID, teacherId: OTHER_TEACHER_ID });
    let retainedObserveHarness;
    // The denial refreshes the observable list, which no longer has A, and
    // that refresh replaces the denied banner with the unavailable-activity
    // state, often within ~20 ms. Playwright polls locators with backoff
    // (0/20/50/100/100/500 ms), so an unheld refresh can remove the banner
    // between polls (and if it lands first, both commit together and the
    // banner never renders). Hold the refresh until the banner has been seen.
    // (#602 holds the observable-activities refresh with its own route; #589
    // holds both parent reads through the harness hook. Integration keeps both.)
    let observedLeaseDenied = false;
    let releaseObservableRefresh;
    const observableRefreshHeld = new Promise((resolve) => { releaseObservableRefresh = resolve; });
    let holdParentRefresh = false;
    let releaseParentRefresh;
    const parentRefresh = new Promise(resolve => { releaseParentRefresh = resolve; });
    retainedObserveHarness = await configureDashboard(retainedObservePage, {
      aggregate: aggregateController({ scoped: success(rows()) }), activeSession: live, allSessions: [live, observed],
      beforeParentSessionsRead: () => holdParentRefresh ? parentRefresh : undefined,
      observationLeaseResponse: (method, pathname) => {
        if (method === 'PUT' && pathname.includes(OBSERVED_SESSION_ID)) {
          observedLeaseDenied = true;
          retainedObserveHarness.setAllSessions([live]);
          holdParentRefresh = true;
          return { status: 404, body: { code: 'OBSERVATION_SESSION_UNAVAILABLE' } };
        }
        return { renewAfterSeconds: 30 };
      },
    });
    // Registered after the harness route, so it runs first and then falls
    // back to the harness, which answers from the current session list.
    await retainedObservePage.route('**/api/classpilot/observable-activities', async (route) => {
      if (observedLeaseDenied) await observableRefreshHeld;
      await route.fallback();
    });
    try {
      await retainedObservePage.goto(`${baseURL}/classpilot`);
      await retainedObservePage.getByTestId('select-admin-observe').selectOption(OBSERVED_SESSION_ID);
      // Observe denial before releasing the parent response that removes A.
      // Otherwise the permanent unavailable state may retire this transient banner.
      await retainedObservePage.getByTestId('screenshot-observation-denied').waitFor();
      releaseObservableRefresh();
      holdParentRefresh = false;
      releaseParentRefresh();
      await waitUntil(() => retainedObserveHarness.sessionRequests.filter((path) => path.endsWith('/all')).length >= 2,
        'lease denial refreshes the parent list that removes observed A');
      await retainedObservePage.getByTestId('select-admin-observe').locator(`option[value="${OBSERVED_SESSION_ID}"]`)
        .filter({ hasText: 'Activity unavailable' }).waitFor({ state: 'attached' });
      assert.equal(await retainedObservePage.getByTestId('select-admin-observe').inputValue(), OBSERVED_SESSION_ID);
      await settle();
      await assertObserveEntryPointsUnavailable(retainedObservePage, retainedObserveHarness.commandPosts,
        [STUDENT_ID], retainedObserveHarness.coverageMutationRequests);
      assert.deepEqual(retainedObserveHarness.pageErrors, []);
    } finally {
      releaseObservableRefresh();
      holdParentRefresh = false;
      releaseParentRefresh();
    }
    await retainedObservePage.close();

    const aggregatePage = await browser.newPage();
    pages.push(aggregatePage);
    await aggregatePage.clock.install({ time: fixedTime });
    const aggregate = aggregateController({ scoped: failure({ status: 404 }) });
    const aggregateHarness = await configureDashboard(aggregatePage, { aggregate, activeSession: live, allSessions: [live] });
    await aggregatePage.goto(`${baseURL}/classpilot`);
    await aggregatePage.getByText('This class session is no longer available', { exact: true }).waitFor();
    await assertUnknownCounts(aggregatePage);
    const scopedFailures = aggregate.requests.filter((request) => request.teachingSessionId === OWN_SESSION_ID).length;
    assert.equal(scopedFailures, 1, 'session404 does not inherit the global Query retry');
    const unscopedBefore = aggregate.requests.filter((request) => !request.teachingSessionId).length;
    aggregateHarness.setActiveSession(null);
    aggregateHarness.setAllSessions([]);
    await aggregatePage.clock.fastForward(120_000);
    await lifecycleBurst(aggregatePage);
    await settle();
    assert.equal(aggregate.requests.filter((request) => request.teachingSessionId === OWN_SESSION_ID).length, scopedFailures);
    assert.equal(aggregate.requests.filter((request) => !request.teachingSessionId).length, unscopedBefore,
      'losing the selected class must not broaden a denied scoped read to the school');
    assert.equal(aggregateHarness.commandPosts.length, 0);
    aggregateHarness.setActiveSession(live);
    aggregateHarness.setAllSessions([live]);
    aggregate.setScopedResponse(success(rows()));
    await aggregatePage.getByTestId('students-query-error').getByRole('button', { name: 'Try again' }).click();
    await aggregatePage.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
    assert.equal(aggregate.requests.filter((request) => request.teachingSessionId === OWN_SESSION_ID).length, scopedFailures + 1);
    // The manual event listener owns lifecycle reconciliation; four related
    // browser events must not create four sequential aggregate requests.
    await aggregatePage.clock.fastForward(1000);
    const reconciliationsBefore = aggregate.requests.length;
    await lifecycleBurst(aggregatePage);
    await waitUntil(() => aggregate.requests.length > reconciliationsBefore,
      'a lifecycle burst triggers reconciliation after the checked retry');
    // Keep the quiet period after the first request to catch duplicate reads.
    await settle();
    assert.equal(aggregate.requests.length, reconciliationsBefore + 1);
    assert.deepEqual(aggregateHarness.pageErrors, []);
    await aggregatePage.close();

    const replacementPage = await browser.newPage();
    pages.push(replacementPage);
    await replacementPage.clock.install({ time: fixedTime });
    let releaseOldRequest;
    const oldRequestGate = new Promise((resolve) => { releaseOldRequest = resolve; });
    const replacementRequests = [];
    const replacement = teachingSession({ id: OBSERVED_SESSION_ID, groupId: OBSERVED_GROUP_ID, teacherId: OTHER_TEACHER_ID });
    const replacementAggregate = {
      async fulfill(route, url) {
        const sessionId = url.searchParams.get('teachingSessionId');
        replacementRequests.push(sessionId);
        if (sessionId === OWN_SESSION_ID) {
          await oldRequestGate;
          await route.fulfill({ status: 404, json: { code: 'CLASSPILOT_SESSION_UNAVAILABLE' } });
        } else {
          await route.fulfill({ json: sessionId ? rows('replacement-session-binding') : [] });
        }
      },
    };
    const replacementHarness = await configureDashboard(replacementPage, {
      aggregate: replacementAggregate, activeSession: live, allSessions: [live, replacement],
    });
    try {
      await replacementPage.goto(`${baseURL}/classpilot`);
      await waitUntil(() => replacementRequests.includes(OWN_SESSION_ID), 'old class aggregate must be pending');
      await replacementPage.getByTestId('select-admin-observe').selectOption(OBSERVED_SESSION_ID);
      await replacementPage.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
      releaseOldRequest();
      await settle();
      assert.equal(await replacementPage.getByText('This class session is no longer available', { exact: true }).count(), 0,
        'a late404 for A cannot deny the currently selected B');
      await lifecycleBurst(replacementPage);
      await settle();
      assert.equal(replacementRequests.filter((id) => id === OWN_SESSION_ID).length, 1,
        'late completion cannot re-arm the superseded class');
      const replacementState = await replacementPage.evaluate((studentId) => ({
        cards: document.querySelectorAll(`[data-testid="card-student-${studentId}"]`).length,
        skeletons: document.querySelectorAll(`[data-testid="student-tile-skeleton-${studentId}"]`).length,
        selectedSession: document.querySelector('[data-testid="select-admin-observe"]')?.value,
        selection: document.querySelector('[data-testid="badge-selection-count"]')?.textContent,
        unavailable: document.querySelector('[data-testid="students-query-error"]')?.textContent,
      }), STUDENT_ID);
      assert.equal(replacementState.cards, 1, JSON.stringify({
        ...replacementState, pageErrors: replacementHarness.pageErrors,
        recentAggregateSessions: replacementRequests.slice(-3),
        recentTileSessions: replacementHarness.tileRequests.slice(-3).map((request) => request.body?.teachingSessionId),
      }));
      assert.deepEqual(replacementHarness.pageErrors, []);
    } finally {
      releaseOldRequest();
      await replacementPage.close();
    }

    const ineligiblePage = await browser.newPage();
    pages.push(ineligiblePage);
    await ineligiblePage.clock.install({ time: fixedTime });
    const nonLive = { ...teachingSession({ id: OBSERVED_SESSION_ID, groupId: OBSERVED_GROUP_ID, teacherId: OTHER_TEACHER_ID }), sessionMode: 'report_only', scheduledState: 'active' };
    const ineligibleHarness = await configureDashboard(ineligiblePage, {
      aggregate: aggregateController({ scoped: success(rows()) }), activeSession: null, allSessions: [nonLive],
    });
    const ineligibleRead = ineligiblePage.waitForResponse(response => new URL(response.url()).pathname === '/api/classpilot/observable-activities' && response.ok());
    await ineligiblePage.goto(`${baseURL}/classpilot`);
    assert.deepEqual((await (await ineligibleRead).json()).activities, []);
    await ineligiblePage.getByText('Loading activities…', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await ineligiblePage.getByTestId('select-admin-observe').count(), 0, 'no eligible activities leaves no disabled empty selector');
    assert.equal(await ineligiblePage.locator(`[data-testid="select-admin-observe"] option[value="${OBSERVED_SESSION_ID}"]`).count(), 0);
    assert.equal(ineligibleHarness.observationLeaseRequests.filter(request => request.method === 'PUT').length, 0);
    assert.deepEqual(ineligibleHarness.pageErrors, []);
  } finally {
    for (const page of pages) await page.close().catch(() => {});
    await browser.close();
    await vite.close();
  }
});

test('live preview eligibility follows sign-in without replaying denied or superseded authority', { timeout: 180_000 }, async () => {
  const trace = (message) => {
    if (process.env.CLASSPILOT_BROWSER_TRACE === '1') process.stderr.write(`[preview eligibility] ${message}\n`);
  };
  const vite = await createServer({ cacheDir: DASHBOARD_CACHE, root: APP_ROOT, logLevel: 'error', server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  const baseURL = `http://127.0.0.1:${vite.httpServer.address().port}`;
  const browser = await chromium.launch({ headless: true });
  const fixedTime = new Date('2026-09-08T12:40:00Z');
  const live = teachingSession();
  const pages = [];
  const pendingReleases = [];
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
  const screenshots = (harness) => harness.tileRequests.filter((request) => request.pathname.endsWith('/screenshots'));
  const histories = (harness) => harness.tileRequests.filter((request) => request.pathname.endsWith('/history'));
  const scopedRequests = (aggregate, sessionId = OWN_SESSION_ID) => aggregate.requests.filter((request) => request.teachingSessionId === sessionId);
  const signedOut = (overrides = {}) => student({
    status: 'offline', loginState: 'not_logged_in', isLoggedIn: false,
    commandable: false, activityState: 'signed_out', monitoringState: 'not_expected',
    activeTabTitle: null, activeTabUrl: null, lastSeenAt: null, realtimeObservedAt: null,
    realtimeBinding: null, realtimeRevision: 1, classroomState: { revision: 1 },
    ...overrides,
  });
  const newPage = async () => {
    const page = await browser.newPage();
    pages.push(page);
    page.on('pageerror', (error) => trace(`page error: ${error.message}`));
    await page.clock.install({ time: fixedTime });
    return page;
  };
  const assertNoWarning = async (page) => assert.equal(await page.getByTestId('tile-read-denied').count(), 0);
  try {
    // The production report began with a frozen roster of 23 signed-out rows.
    // History is still authorized; only live screenshot requests should wait.
    const signInPage = await newPage();
    trace('signed-out roster and new logins');
    const roster = Array.from({ length: 23 }, (_, index) => signedOut({
      studentId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      studentName: `Sign-in Student ${index + 1}`,
      studentEmail: `signin-${index + 1}@example.edu`,
      // A retained binding does not make an explicitly signed-out row eligible.
      realtimeBinding: index === 1 ? 'retained-signin-binding' : null,
    }));
    const signInAggregate = aggregateController({ scoped: success(roster) });
    const signInHarness = await configureDashboard(signInPage, {
      aggregate: signInAggregate, activeSession: live, allSessions: [live],
      screenshotTiles: (body) => ({ tiles: body.studentIds.map((studentId) => ({ studentId, screenshot: null })) }),
      historyTiles: { tiles: roster.map(({ studentId }) => ({ studentId, history: [] })) },
    });
    await signInPage.goto(`${baseURL}/classpilot`);
    await signInPage.waitForFunction(() => document.querySelector('[data-testid="text-offline-count"]')?.textContent === '23');
    await waitUntil(() => histories(signInHarness).length > 0, 'signed-out students must retain their authorized history cohort');
    await signInPage.clock.fastForward(65_000);
    await settle();
    assert.equal(screenshots(signInHarness).length, 0, 'an all-signed-out roster must never send an empty-access live screenshot request');
    assert.deepEqual([...histories(signInHarness)[0].body.studentIds].sort(), roster.map(({ studentId }) => studentId).sort());
    assert.match(await signInPage.getByTestId('badge-selection-count').innerText(), /All 23 students/);
    const firstSignedOutCard = signInPage.getByTestId(`card-student-${roster[0].studentId}`);
    assert.equal(await firstSignedOutCard.getByText('Waiting for ClassPilot sign-in', { exact: true }).count(), 1,
      JSON.stringify({ preview: await firstSignedOutCard.innerText(), pageErrors: signInHarness.pageErrors }));
    await assertNoWarning(signInPage);
    await signInHarness.authenticateWebSocket();
    for (const [index, binding] of [[0, 'fresh-signin-binding'], [1, 'retained-signin-binding']]) {
      const observedAtMs = await signInPage.evaluate(() => Date.now());
      const before = screenshots(signInHarness).length;
      roster[index] = student({
        studentId: roster[index].studentId, studentName: roster[index].studentName,
        studentEmail: roster[index].studentEmail, realtimeBinding: binding,
        realtimeRevision: 2, classroomState: { revision: 1 },
        realtimeObservedAt: new Date(observedAtMs).toISOString(), lastSeenAt: new Date(observedAtMs).toISOString(),
      });
      signInAggregate.setScopedResponse(success([...roster]));
      await signInHarness.sendWebSocketMessage({
        type: 'student-update', eventVersion: 2, schoolId: SCHOOL_ID,
        teachingSessionId: OWN_SESSION_ID, studentId: roster[index].studentId,
        realtimeBinding: binding, revision: 2, observedAtMs,
      });
      // Flush the 100ms socket batch, without waiting for a 30s reconciliation
      // or issuing a focus/refresh event. The second login keeps its old binding.
      await signInPage.clock.runFor(500);
      await waitUntil(() => screenshots(signInHarness).length > before, `login ${index + 1} must immediately request its eligible preview`);
      await signInPage.waitForFunction((count) => document.querySelector('[data-testid="text-online-count"]')?.textContent === String(count), index + 1);
      const eligible = roster.slice(0, index + 1).map(({ studentId }) => studentId).sort();
      assert.deepEqual([...screenshots(signInHarness).at(-1).body.studentIds].sort(), eligible,
        'the live request must contain only signed-in targets, including a same-binding eligibility change');
      assert.equal(await signInPage.getByTestId('text-offline-count').innerText(), String(22 - index));
      await assertNoWarning(signInPage);
    }
    assert.equal(signInHarness.commandPosts.length, 0, 'sign-in recovery must not send a classroom command');
    assert.deepEqual(signInHarness.pageErrors, []);
    await signInPage.close();

    // Missing telemetry is not the same as an explicit sign-out. Suppression
    // remains private, but stale and unknown students retain reconciliation.
    const uncertainPage = await newPage();
    trace('unknown/stale eligibility');
    const staleAt = new Date(fixedTime.getTime() - 120_000).toISOString();
    const uncertainRows = [
      student({ loginState: undefined, isLoggedIn: undefined, realtimeBinding: null, realtimeRevision: null, lastSeenAt: null, realtimeObservedAt: null }),
      student({ studentId: SIGNAL_LOST_STUDENT_ID, activityFresh: false, monitoringState: 'signal_lost', monitoringLostAt: staleAt, realtimeObservedAt: staleAt, lastSeenAt: staleAt }),
      signedOut({ studentId: SIGNED_OUT_STUDENT_ID }),
      student({ studentId: MOVED_CLASS_STUDENT_ID, activityState: 'delegated', _realtimeSuppressed: true, supervisionState: 'temporary_coverage', supervisionContext: { id: 'temporary-context', type: 'supervision' } }),
    ];
    const uncertainHarness = await configureDashboard(uncertainPage, {
      aggregate: aggregateController({ scoped: success(uncertainRows) }), activeSession: live, allSessions: [live],
    });
    await uncertainPage.goto(`${baseURL}/classpilot`);
    await waitUntil(() => screenshots(uncertainHarness).length > 0, 'unknown and stale monitoring must still request authorized previews');
    assert.deepEqual([...screenshots(uncertainHarness)[0].body.studentIds].sort(), [STUDENT_ID, SIGNAL_LOST_STUDENT_ID].sort());
    // Source discovery may initially authorize only the delegated row. Once
    // the feature-off response restores legacy sources, the entire historical
    // roster must still be requested, including explicitly signed-out rows.
    await waitUntil(() => histories(uncertainHarness).some(request => request.body.studentIds.length === uncertainRows.length),
      'screenshot eligibility must not remove history targets after source discovery');
    const completeHistory = histories(uncertainHarness).find(request => request.body.studentIds.length === uncertainRows.length);
    assert.deepEqual([...completeHistory.body.studentIds].sort(), uncertainRows.map(({ studentId }) => studentId).sort());
    assert.deepEqual(uncertainHarness.pageErrors, []);
    await uncertainPage.close();

    // A logout can beat the aggregate snapshot. One screenshot404 may request
    // a fresh aggregate, but it must never clear or replay its denied authority.
    const logoutPage = await newPage();
    trace('recorded404, logout, and same-binding return');
    let releaseLogout;
    const logoutGate = new Promise((resolve) => { releaseLogout = resolve; });
    pendingReleases.push(releaseLogout);
    let logoutCanRead = true;
    const logoutAggregate = aggregateController({ scoped: success([student({ classroomState: { revision: 1 }, lastSeenAt: fixedTime.toISOString(), realtimeObservedAt: fixedTime.toISOString() })]) });
    const logoutHarness = await configureDashboard(logoutPage, {
      aggregate: logoutAggregate, activeSession: live, allSessions: [live],
      screenshotTiles: async () => {
        if (logoutCanRead) return { tiles: [{ studentId: STUDENT_ID, screenshot: null }] };
        await logoutGate;
        return { status: 404, body: { code: 'CLASSPILOT_NO_ACCESSIBLE_TILES' } };
      },
    });
    await logoutPage.goto(`${baseURL}/classpilot`);
    await waitUntil(() => screenshots(logoutHarness).length > 0, 'establish a successful initial scoped screenshot read');
    await logoutHarness.authenticateWebSocket();
    await logoutPage.waitForLoadState('networkidle');
    const screenshotsBeforeLogout = screenshots(logoutHarness).length;
    logoutCanRead = false;
    await logoutHarness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID, studentId: STUDENT_ID, capturedAt: fixedTime.toISOString() });
    await logoutPage.clock.runFor(5_100);
    await waitUntil(() => screenshots(logoutHarness).length === screenshotsBeforeLogout + 1, 'hold exactly one new screenshot read across the logout');
    assert.deepEqual(screenshots(logoutHarness).at(-1).body.studentIds, [STUDENT_ID]);
    assert.equal(screenshots(logoutHarness).at(-1).body.teachingSessionId, OWN_SESSION_ID);
    const beforeLogoutCheck = scopedRequests(logoutAggregate).length;
    logoutAggregate.setScopedResponse(success([signedOut({ realtimeBinding: 'binding-a', realtimeRevision: 2 })]));
    releaseLogout();
    await logoutPage.waitForFunction(() => document.querySelector('[data-testid="text-offline-count"]')?.textContent === '1');
    await settle();
    assert.equal(scopedRequests(logoutAggregate).length, beforeLogoutCheck + 1, 'a newly denied screenshot authority gets one aggregate reconciliation');
    await assertNoWarning(logoutPage);
    await logoutPage.clock.fastForward(65_000);
    await logoutPage.evaluate(() => window.dispatchEvent(new Event('focus')));
    await settle();
    assert.equal(screenshots(logoutHarness).length, screenshotsBeforeLogout + 1, 'learning the sign-out must stop live requests rather than replay the404');
    assert.equal(logoutAggregate.requests.some((request) => request.teachingSessionId && request.teachingSessionId !== OWN_SESSION_ID), false);
    const returnedAt = await logoutPage.evaluate(() => Date.now());
    logoutCanRead = true;
    logoutAggregate.setScopedResponse(success([student({
      realtimeBinding: 'binding-a', realtimeRevision: 3, classroomState: { revision: 1 },
      lastSeenAt: new Date(returnedAt).toISOString(), realtimeObservedAt: new Date(returnedAt).toISOString(),
    })]));
    await logoutHarness.sendWebSocketMessage({
      type: 'student-update', eventVersion: 2, schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID,
      studentId: STUDENT_ID, realtimeBinding: 'binding-a', revision: 3, observedAtMs: returnedAt,
    });
    await logoutPage.clock.runFor(500);
    await waitUntil(() => screenshots(logoutHarness).length > screenshotsBeforeLogout + 1, 'a confirmed intervening sign-out permits a new same-binding login after an already-recorded404');
    await assertNoWarning(logoutPage);
    assert.deepEqual(logoutHarness.pageErrors, []);
    await logoutPage.close();

    const deniedPage = await newPage();
    trace('unchanged denial remains latched');
    let denyEstablishedRead = false;
    const deniedAggregate = aggregateController({ scoped: success([student({ lastSeenAt: fixedTime.toISOString(), realtimeObservedAt: fixedTime.toISOString() })]) });
    const deniedHarness = await configureDashboard(deniedPage, {
      aggregate: deniedAggregate, activeSession: live, allSessions: [live],
      screenshotTiles: () => denyEstablishedRead
        ? { status: 404, body: { code: 'CLASSPILOT_NO_ACCESSIBLE_TILES' } }
        : { tiles: [{ studentId: STUDENT_ID, screenshot: null }] },
    });
    await deniedPage.goto(`${baseURL}/classpilot`);
    await waitUntil(() => screenshots(deniedHarness).length > 0, 'establish the unchanged-authority screenshot read before denial');
    // Socket authentication refetches the aggregate once (auth-success calls
    // refetchQueries on the aggregate key). On a fast machine that fetch lands
    // before networkidle; on a loaded CI runner the CPU-bound React work after
    // auth-success can leave the network quiet for 500ms first, so networkidle
    // resolves with the refetch still to come. The baseline below was then one
    // short and "exactly one reconcile" could never be observed. Wait for the
    // auth reconcile explicitly before taking the baseline.
    const aggregateBeforeAuth = scopedRequests(deniedAggregate).length;
    await deniedHarness.authenticateWebSocket({ force: true });
    await waitUntil(() => scopedRequests(deniedAggregate).length >= aggregateBeforeAuth + 1, 'socket authentication must reconcile the aggregate before the denial baseline is taken');
    await deniedPage.waitForLoadState('networkidle');
    const screenshotsBeforeDenial = screenshots(deniedHarness).length;
    const aggregateBeforeDenial = scopedRequests(deniedAggregate).length;
    denyEstablishedRead = true;
    await deniedHarness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID, studentId: STUDENT_ID, capturedAt: fixedTime.toISOString() });
    await deniedPage.clock.runFor(5_100);
    await deniedPage.getByTestId('tile-read-denied').waitFor();
    await waitUntil(() => scopedRequests(deniedAggregate).length === aggregateBeforeDenial + 1, 'the denial must reconcile once even when the aggregate authority is unchanged');
    await settle();
    const deniedRequestsBeforeEvents = scopedRequests(deniedAggregate).length;
    for (let index = 0; index < 3; index += 1) {
      await deniedHarness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID, studentId: STUDENT_ID, capturedAt: fixedTime.toISOString() });
    }
    await deniedPage.clock.runFor(1000);
    await settle();
    assert.equal(scopedRequests(deniedAggregate).length, deniedRequestsBeforeEvents, 'unchanged denied events cannot repeat the aggregate recovery attempt');
    assert.equal(screenshots(deniedHarness).length, screenshotsBeforeDenial + 1, 'successful aggregate reconciliation does not re-arm a genuine screenshot404');
    assert.equal(await deniedPage.getByTestId('tile-read-denied').count(), 1);
    await deniedPage.clock.fastForward(65_000);
    await deniedPage.evaluate(() => { window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('online')); });
    await settle();
    assert.equal(screenshots(deniedHarness).length, screenshotsBeforeDenial + 1, 'polls and lifecycle events still cannot replay unchanged denied authority');
    assert.deepEqual(deniedHarness.pageErrors, []);
    await deniedPage.close();

    // A new login replaces the request cohort. Its unchanged classmate keeps
    // the exact prior image, and the old cohort's eventual404 cannot deny them.
    const joinedPage = await newPage();
    trace('classmate placeholder across eligible-cohort replacement');
    let releasePriorCohort;
    let releaseJoinedCohort;
    const priorCohortGate = new Promise((resolve) => { releasePriorCohort = resolve; });
    const joinedCohortGate = new Promise((resolve) => { releaseJoinedCohort = resolve; });
    pendingReleases.push(releasePriorCohort, releaseJoinedCohort);
    let cohortPhase = 'startup';
    let heldPriorCohortRequests = 0;
    const joinedResponsePhases = [];
    const joinedRows = [
      student({ lastSeenAt: fixedTime.toISOString(), realtimeObservedAt: fixedTime.toISOString() }),
      signedOut({ studentId: SIGNED_OUT_STUDENT_ID, studentName: 'Joining Student' }),
    ];
    const joinedAggregate = aggregateController({ scoped: success(joinedRows) });
    const joinedHarness = await configureDashboard(joinedPage, {
      aggregate: joinedAggregate, activeSession: live, allSessions: [live],
      screenshotTiles: async (body) => {
        const joined = body.studentIds.includes(SIGNED_OUT_STUDENT_ID);
        const reply = { phase: cohortPhase, targets: body.studentIds.length, joined, result: 'pending' };
        joinedResponsePhases.push(reply);
        if (cohortPhase === 'retain-only') {
          reply.result = '200:null';
          return { tiles: body.studentIds.map(studentId => ({ studentId,
            bindingVersion: 'v2:unchanged-classmate', screenshot: null })) };
        }
        if (joined) await joinedCohortGate;
        else if (cohortPhase === 'hold-prior') {
          heldPriorCohortRequests += 1;
          await priorCohortGate;
          reply.result = '404';
          return { status: 404, body: { code: 'CLASSPILOT_NO_ACCESSIBLE_TILES' } };
        }
        reply.result = '200:image';
        return { tiles: [{ studentId: STUDENT_ID, bindingVersion: 'v2:unchanged-classmate', screenshot: {
          screenshot: joined ? UPDATED_SCREENSHOT_DATA_URL : TINY_SCREENSHOT_DATA_URL,
          timestamp: new Date(fixedTime.getTime() - (joined ? 500 : 1000)).toISOString(),
          bindingVersion: 'v2:unchanged-classmate',
        } }] };
      },
    });
    await joinedPage.goto(`${baseURL}/classpilot`);
    await assertInitialPreview(joinedPage, joinedHarness, joinedResponsePhases);
    trace('initial classmate image rendered');
    await joinedHarness.authenticateWebSocket();
    // Startup can legitimately issue more than one read while the observation
    // lease settles. Every startup read succeeds; only then arm the test race.
    await joinedPage.waitForLoadState('networkidle');
    assert.equal(await joinedPage.getByTestId(`screenshot-${STUDENT_ID}`).getAttribute('src'), TINY_SCREENSHOT_DATA_URL);
    const requestsBeforePriorCohort = screenshots(joinedHarness).length;
    cohortPhase = 'hold-prior';
    await joinedPage.clock.fastForward(31_000);
    await waitUntil(() => heldPriorCohortRequests > 0, 'the deliberately armed previous cohort reconciliation must be held in flight');
    assert.equal(heldPriorCohortRequests, 1, 'hold exactly one old-cohort request after successful startup');
    assert.equal(screenshots(joinedHarness).length, requestsBeforePriorCohort + 1);
    assert.deepEqual(screenshots(joinedHarness).at(-1).body.studentIds, [STUDENT_ID]);
    assert.equal(screenshots(joinedHarness).at(-1).body.teachingSessionId, OWN_SESSION_ID);
    trace('old cohort request held');
    cohortPhase = 'joining';
    const joinedAt = await joinedPage.evaluate(() => Date.now());
    joinedRows[1] = student({ studentId: SIGNED_OUT_STUDENT_ID, studentName: 'Joining Student', realtimeBinding: 'joining-binding', realtimeRevision: 2, lastSeenAt: new Date(joinedAt).toISOString(), realtimeObservedAt: new Date(joinedAt).toISOString() });
    joinedAggregate.setScopedResponse(success([...joinedRows]));
    await joinedHarness.sendWebSocketMessage({ type: 'student-update', eventVersion: 2, schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID, studentId: SIGNED_OUT_STUDENT_ID, realtimeBinding: 'joining-binding', revision: 2, observedAtMs: joinedAt });
    await joinedPage.clock.runFor(500);
    await waitUntil(() => screenshots(joinedHarness).some((request) => request.body.studentIds.length === 2), 'the new login must create its eligible replacement cohort');
    trace('replacement cohort request held');
    assert.equal(await joinedPage.getByTestId(`screenshot-${STUDENT_ID}`).count(), 1,
      `unchanged classmate must retain its preview during eligible-cohort replacement; skeletons: ${await joinedPage.getByTestId(`student-tile-skeleton-${STUDENT_ID}`).count()}, connected: ${await joinedPage.getByTestId('text-online-count').innerText()}`);
    assert.equal(await joinedPage.getByTestId(`screenshot-${STUDENT_ID}`).getAttribute('src'), TINY_SCREENSHOT_DATA_URL,
      'a classmate with unchanged authority retains its decoded frame while the replacement cohort is pending');
    releaseJoinedCohort();
    trace('replacement cohort response released');
    await joinedPage.waitForFunction(({ id, source }) => document.querySelector(`[data-testid="screenshot-${id}"]`)?.getAttribute('src') === source,
      { id: STUDENT_ID, source: UPDATED_SCREENSHOT_DATA_URL });
    const readsBeforePriorCohort = joinedAggregate.requests.length;
    releasePriorCohort();
    await settle();
    assert.equal(joinedAggregate.requests.length, readsBeforePriorCohort, 'a replaced cohort404 cannot recheck unchanged classmates');
    await assertNoWarning(joinedPage);
    assert.equal(await joinedPage.getByTestId(`screenshot-${STUDENT_ID}`).getAttribute('src'), UPDATED_SCREENSHOT_DATA_URL);
    assert.deepEqual(joinedHarness.pageErrors, []);
    // An open Details drawer must also hide during discovery without treating
    // that temporary gate as a real sign-out and destroying retained pixels.
    await joinedPage.getByTestId(`button-student-details-${STUDENT_ID}`).click();
    await joinedPage.getByTestId('student-tabs').waitFor();
    await joinedPage.waitForLoadState('networkidle');
    cohortPhase = 'retain-only';
    let releaseDetailsDiscovery;
    let detailsDiscoveryStarted = false;
    const detailsDiscoveryGate = new Promise(resolve => { releaseDetailsDiscovery = resolve; });
    pendingReleases.push(releaseDetailsDiscovery);
    const detailsDiscoveryRoute = async route => {
      detailsDiscoveryStarted = true;
      await detailsDiscoveryGate;
      await route.fulfill({ json: { enabled: false, serverTime: new Date().toISOString(), tiles: [] } });
    };
    await joinedPage.route('**/api/classpilot/windows/tiles', detailsDiscoveryRoute);
    for (const visibility of ['hidden', 'visible']) await joinedPage.evaluate(value => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, visibility);
    await waitUntil(() => detailsDiscoveryStarted, 'Details must encounter a held source-discovery response');
    await joinedPage.getByTestId('student-tabs').waitFor({ state: 'hidden' });
    assert.equal(await joinedPage.getByTestId(`screenshot-${STUDENT_ID}`).count(), 0);
    releaseDetailsDiscovery();
    await joinedPage.waitForFunction(({ id, source }) => document.querySelector(`[data-testid="screenshot-${id}"]`)?.getAttribute('src') === source,
      { id: STUDENT_ID, source: UPDATED_SCREENSHOT_DATA_URL });
    await joinedPage.unroute('**/api/classpilot/windows/tiles', detailsDiscoveryRoute);
    // Retaining exact-bound cache identity must never retain visible pixels
    // while browser-source discovery is pending or has failed.
    await joinedPage.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
    await joinedPage.getByTestId('expanded-screenshot-image').waitFor();
    let releaseDiscovery;
    let discoveryStarted = false;
    const discoveryGate = new Promise(resolve => { releaseDiscovery = resolve; });
    pendingReleases.push(releaseDiscovery);
    await joinedPage.route('**/api/classpilot/windows/tiles', async route => {
      discoveryStarted = true;
      await discoveryGate;
      await route.fulfill({ status: 503, json: { code: 'WINDOWS_UNAVAILABLE' } });
    });
    for (const visibility of ['hidden', 'visible']) await joinedPage.evaluate(value => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, visibility);
    await waitUntil(() => discoveryStarted, 'the visible view must await a fresh source-discovery response');
    await joinedPage.getByTestId('expanded-screenshot-image').waitFor({ state: 'detached' });
    assert.equal(await joinedPage.getByTestId(`screenshot-${STUDENT_ID}`).count(), 0,
      'pending discovery hides retained tile pixels as well as the enlarged image');
    const readsWhilePending = screenshots(joinedHarness).length;
    releaseDiscovery();
    await joinedPage.getByTestId(`card-student-${STUDENT_ID}`).getByText('Browser sources unavailable', { exact: true }).waitFor();
    assert.equal(await joinedPage.getByTestId('expanded-screenshot-image').count(), 0);
    assert.equal(await joinedPage.getByTestId(`screenshot-${STUDENT_ID}`).count(), 0);
    assert.equal(screenshots(joinedHarness).length, readsWhilePending,
      'failed source discovery cannot request legacy screenshots');
    await joinedPage.close();
    trace('classmate placeholder case complete');

    // A→signed-out→A may reuse the opaque binding and cohort key. Neither an
    // old targeted success nor404 may revive pixels/denials after that cycle.
    for (const oldResult of ['success', 'denial']) {
      trace(`late targeted ${oldResult} across same-binding sign-out/login`);
      const bindingPage = await newPage();
      let releaseOldTargeted;
      const oldTargetedGate = new Promise((resolve) => { releaseOldTargeted = resolve; });
      pendingReleases.push(releaseOldTargeted);
      let screenshotPhase = 'startup';
      let heldTargetedRequests = 0;
      let restoredScreenshotRequests = 0;
      let delayedCaptureAt = fixedTime.toISOString();
      const bindingResponsePhases = [];
      const bindingRows = (loggedIn, revision) => [student({
        status: loggedIn ? 'online' : 'offline', isLoggedIn: loggedIn,
        loginState: loggedIn ? 'logged_in' : 'not_logged_in',
        activityState: loggedIn ? 'active' : 'signed_out',
        realtimeBinding: 'same-binding-across-eligibility', realtimeRevision: revision,
        classroomState: { revision: 1 }, lastSeenAt: fixedTime.toISOString(), realtimeObservedAt: fixedTime.toISOString(),
      })];
      const bindingAggregate = aggregateController({ scoped: success(bindingRows(true, 1)) });
      const bindingHarness = await configureDashboard(bindingPage, {
        aggregate: bindingAggregate, activeSession: live, allSessions: [live],
        screenshotTiles: async () => {
          const requestPhase = screenshotPhase;
          const reply = { phase: requestPhase, result: 'pending' };
          bindingResponsePhases.push(reply);
          if (requestPhase === 'hold-targeted') {
            heldTargetedRequests += 1;
            await oldTargetedGate;
            if (oldResult === 'denial') {
              reply.result = '404';
              return { status: 404, body: { code: 'CLASSPILOT_NO_ACCESSIBLE_TILES' } };
            }
          }
          if (requestPhase === 'restored') restoredScreenshotRequests += 1;
          reply.result = '200:image';
          return { tiles: [{ studentId: STUDENT_ID, bindingVersion: 'v2:same-binding-eligibility', screenshot: {
            screenshot: requestPhase === 'hold-targeted' ? VIEWER_SCREENSHOT_DATA_URL : requestPhase === 'restored' ? UPDATED_SCREENSHOT_DATA_URL : TINY_SCREENSHOT_DATA_URL,
            timestamp: requestPhase === 'hold-targeted' ? delayedCaptureAt : new Date(fixedTime.getTime() - (requestPhase === 'restored' ? 500 : 1000)).toISOString(),
            bindingVersion: 'v2:same-binding-eligibility',
          } }] };
        },
      });
      await bindingPage.goto(`${baseURL}/classpilot`);
      await assertInitialPreview(bindingPage, bindingHarness, bindingResponsePhases);
      await bindingHarness.authenticateWebSocket();
      await bindingPage.waitForLoadState('networkidle');
      assert.equal(await bindingPage.getByTestId(`screenshot-${STUDENT_ID}`).getAttribute('src'), TINY_SCREENSHOT_DATA_URL);
      const requestsBeforeTargeted = screenshots(bindingHarness).length;
      screenshotPhase = 'hold-targeted';
      await bindingHarness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID, studentId: STUDENT_ID, capturedAt: fixedTime.toISOString() });
      await bindingPage.clock.runFor(5_100);
      await waitUntil(() => heldTargetedRequests > 0, 'the deliberately armed targeted request must be held in flight');
      assert.equal(heldTargetedRequests, 1);
      assert.equal(screenshots(bindingHarness).length, requestsBeforeTargeted + 1);
      assert.deepEqual(screenshots(bindingHarness).at(-1).body.studentIds, [STUDENT_ID]);
      assert.equal(screenshots(bindingHarness).at(-1).body.teachingSessionId, OWN_SESSION_ID);
      screenshotPhase = 'signed-out';
      bindingAggregate.setScopedResponse(success(bindingRows(false, 2)));
      await bindingPage.evaluate(() => window.dispatchEvent(new Event('online')));
      await bindingPage.waitForFunction(() => document.querySelector('[data-testid="text-offline-count"]')?.textContent === '1');
      assert.equal(await bindingPage.getByTestId(`screenshot-${STUDENT_ID}`).count(), 0, 'a real sign-out scrubs the former screenshot');
      screenshotPhase = 'restored';
      bindingAggregate.setScopedResponse(success(bindingRows(true, 3)));
      await bindingPage.evaluate(() => window.dispatchEvent(new Event('online')));
      await waitUntil(() => restoredScreenshotRequests > 0, 'returning to the same recent cohort key must immediately fetch after sign-in');
      await bindingPage.waitForFunction(({ id, source }) => document.querySelector(`[data-testid="screenshot-${id}"]`)?.getAttribute('src') === source,
        { id: STUDENT_ID, source: UPDATED_SCREENSHOT_DATA_URL });
      const readsBeforeOldTargeted = bindingAggregate.requests.length;
      // Make the late image look newer by capture time. Only the old request's
      // revoked eligibility generation may reject it, not timestamp ordering.
      delayedCaptureAt = new Date(await bindingPage.evaluate(() => Date.now())).toISOString();
      releaseOldTargeted();
      await settle();
      await bindingPage.clock.runFor(500);
      assert.equal(bindingAggregate.requests.length, readsBeforeOldTargeted, `late targeted ${oldResult} cannot recheck the new eligibility generation`);
      assert.equal(await bindingPage.getByTestId(`screenshot-${STUDENT_ID}`).getAttribute('src'), UPDATED_SCREENSHOT_DATA_URL,
        `late targeted ${oldResult} must not replace or clear the current preview`);
      await assertNoWarning(bindingPage);
      assert.deepEqual(bindingHarness.pageErrors, []);
      await bindingPage.close();
      trace(`late targeted ${oldResult} case complete`);
    }

    // Completing A's old screenshot request after Observe selects B must not
    // deny B, refresh either superseded authority, or broaden to school scope.
    const navigationPage = await newPage();
    trace('old class response after navigation');
    const replacement = teachingSession({ id: OBSERVED_SESSION_ID, groupId: OBSERVED_GROUP_ID, teacherId: OTHER_TEACHER_ID });
    let releaseOldScreenshot;
    const oldScreenshotGate = new Promise((resolve) => { releaseOldScreenshot = resolve; });
    pendingReleases.push(releaseOldScreenshot);
    const navigationAggregate = aggregateController({ scoped: success([student({ lastSeenAt: fixedTime.toISOString(), realtimeObservedAt: fixedTime.toISOString() })]) });
    const navigationHarness = await configureDashboard(navigationPage, {
      aggregate: navigationAggregate, activeSession: live, allSessions: [live, replacement],
      screenshotTiles: async (body) => {
        if (body.teachingSessionId === OWN_SESSION_ID) {
          await oldScreenshotGate;
          return { status: 404, body: { code: 'CLASSPILOT_NO_ACCESSIBLE_TILES' } };
        }
        return { tiles: [{ studentId: STUDENT_ID, screenshot: null }] };
      },
    });
    await navigationPage.goto(`${baseURL}/classpilot`);
    await waitUntil(() => screenshots(navigationHarness).some((request) => request.body.teachingSessionId === OWN_SESSION_ID), 'A screenshot must be pending before the class switch');
    await navigationPage.getByTestId('select-admin-observe').selectOption(OBSERVED_SESSION_ID);
    await waitUntil(() => screenshots(navigationHarness).some((request) => request.body.teachingSessionId === OBSERVED_SESSION_ID), 'B must obtain its own scoped preview read');
    await navigationPage.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
    await settle();
    const requestsBeforeOldCompletion = navigationAggregate.requests.length;
    releaseOldScreenshot();
    await settle();
    assert.equal(navigationAggregate.requests.length, requestsBeforeOldCompletion, 'a late old-class404 cannot trigger recovery in either class');
    await assertNoWarning(navigationPage);
    assert.equal(await navigationPage.getByTestId(`card-student-${STUDENT_ID}`).count(), 1);
    assert.equal(screenshots(navigationHarness).every((request) => Boolean(request.body.teachingSessionId)), true);
    assert.deepEqual(navigationHarness.pageErrors, []);
    await navigationPage.close();
  } finally {
    for (const release of pendingReleases) release();
    for (const page of pages) await page.close().catch(() => {});
    await browser.close();
    await vite.close();
  }
});

test('a pending observation acknowledgement preserves the first exact-bound preview response', { timeout: 45_000 }, async () => {
  const vite = await createServer({ cacheDir: DASHBOARD_CACHE, root: APP_ROOT, logLevel: 'error', server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const fixedTime = new Date('2026-09-08T12:40:00Z');
  let releaseObservation;
  let releaseScreenshot;
  const observationGate = new Promise((resolve) => { releaseObservation = resolve; });
  const screenshotGate = new Promise((resolve) => { releaseScreenshot = resolve; });
  const responsePhases = [];
  let observationStarted = false;
  try {
    await page.clock.install({ time: fixedTime });
    const live = teachingSession();
    const harness = await configureDashboard(page, {
      aggregate: aggregateController({ scoped: success([student({ lastSeenAt: fixedTime.toISOString(), realtimeObservedAt: fixedTime.toISOString() })]) }),
      activeSession: live, allSessions: [live],
      observationLeaseResponse: async (method) => {
        if (method === 'PUT') {
          observationStarted = true;
          await observationGate;
        }
        return { renewAfterSeconds: 30 };
      },
      screenshotTiles: async () => {
        const reply = { phase: 'began-before-observation-acknowledgement', result: 'pending' };
        responsePhases.push(reply);
        await screenshotGate;
        reply.result = '200:exact-image';
        return { tiles: [{ studentId: STUDENT_ID, bindingVersion: 'v2:pending-observation-first-image', screenshot: {
          screenshot: TINY_SCREENSHOT_DATA_URL,
          timestamp: new Date(fixedTime.getTime() - 1000).toISOString(),
          bindingVersion: 'v2:pending-observation-first-image',
        } }] };
      },
    });
    const screenshots = () => harness.tileRequests.filter((request) => request.pathname.endsWith('/screenshots'));
    const histories = () => harness.tileRequests.filter((request) => request.pathname.endsWith('/history'));
    await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/classpilot`);
    await waitUntil(() => observationStarted && screenshots().length > 0, 'exact-bound screenshot reads must begin while the observation PUT is still pending');
    assert.equal(screenshots().length, 1);
    assert.equal(histories().length, 0, 'the pending observation state must not yet enable history polling');
    assert.deepEqual(screenshots()[0].body.studentIds, [STUDENT_ID]);
    assert.equal(screenshots()[0].body.teachingSessionId, OWN_SESSION_ID);
    releaseObservation();
    // History polling is enabled only after the successful PUT has changed
    // the rendered observation state. This proves the required ordering,
    // rather than sleeping and assuming the acknowledgement was applied.
    await waitUntil(() => histories().length > 0, 'the observation acknowledgement must be committed before the screenshot response is released');
    assert.equal(screenshots().length, 1, 'the observation effect must join the already-pending exact-bound read');
    releaseScreenshot();
    await assertInitialPreview(page, harness, responsePhases, 7_500);
    assert.equal(await page.getByTestId(`screenshot-${STUDENT_ID}`).getAttribute('src'), TINY_SCREENSHOT_DATA_URL);
    assert.equal(screenshots().length, 1, 'the first response must paint without waiting for a periodic or replacement request');
    assert.equal(await page.getByTestId('tile-read-denied').count(), 0);
    assert.deepEqual(harness.pageErrors, []);
  } finally {
    releaseObservation();
    releaseScreenshot();
    await page.close().catch(() => {});
    await browser.close();
    await vite.close();
  }
});

const OWN_TESTING_CONTEXT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER_TESTING_CONTEXT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SECOND_SCHOOL_ID = '12121212-1212-4212-8212-121212121212';
const TESTING_TIME = new Date('2026-09-14T12:40:00Z');

function ownSupervisionSummary(contexts = []) {
  return {
    ...ownTestingSummary([]),
    ownSupervisionContexts: contexts.map(context => ({
      startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z',
      activeStudentCount: 1, ...context,
    })),
  };
}

test('supervision navigation intents are personal, one-use, and contain no student roster', async () => {
  const { createSupervisionDashboardIntent, consumeSupervisionDashboardIntent, withoutSupervisionDashboardIntent } = await import('../src/products/classpilot/lib/supervisionDashboardNavigation.js');
  const context = { id: OWN_TESTING_CONTEXT_ID, name: 'Other', assignedStaffId: ADMIN_ID, endsAt: '2099-01-01T00:00:00Z', studentIds: ['private-student'] };
  const state = createSupervisionDashboardIntent({ schoolId: SCHOOL_ID, viewerId: ADMIN_ID, contexts: [context] });
  assert.equal(JSON.stringify(state).includes('private-student'), false);
  assert.deepEqual(consumeSupervisionDashboardIntent(state, { schoolId: SCHOOL_ID, viewerId: ADMIN_ID }).contexts.map(item => item.id), [OWN_TESTING_CONTEXT_ID]);
  assert.equal(consumeSupervisionDashboardIntent(state, { schoolId: SCHOOL_ID, viewerId: ADMIN_ID }), null);
  const wrongSchool = createSupervisionDashboardIntent({ schoolId: SCHOOL_ID, viewerId: ADMIN_ID, contexts: [context] });
  assert.equal(consumeSupervisionDashboardIntent(wrongSchool, { schoolId: SECOND_SCHOOL_ID, viewerId: ADMIN_ID }), null);
  assert.equal(consumeSupervisionDashboardIntent(wrongSchool, { schoolId: SCHOOL_ID, viewerId: ADMIN_ID }), null, 'A stale foreign-school intent is discarded permanently');
  assert.deepEqual(withoutSupervisionDashboardIntent({ ...state, kept: true }), { kept: true });
});

test('manual supervision displays normal offline tiles from every own context and returns to the current custom class', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const rows = Array.from({ length: 20 }, (_, index) => testingStudent(
    `eeeeeeee-eeee-4eee-8eee-${String(index).padStart(12, '0')}`,
    index < 10 ? OWN_TESTING_CONTEXT_ID : OTHER_TESTING_CONTEXT_ID,
  )).map(row => ({ ...row, status: 'offline', online: false, isOnline: false, realtimeStatus: 'offline', lastSeenAt: null, realtimeObservedAt: null, currentUrl: null, activeTabUrl: null }));
  const summary = ownSupervisionSummary([
    { id: OWN_TESTING_CONTEXT_ID, name: 'Other', contextType: 'other', activeStudentCount: 10 },
    { id: OTHER_TESTING_CONTEXT_ID, name: 'Library', contextType: 'supervision_group', activeStudentCount: 10 },
  ]);
  const harness = await configureDashboard(page, {
    aggregate: aggregateController({ scoped: success([student({ studentId: MOVED_CLASS_STUDENT_ID })]) }),
    userRole: 'teacher', coverageSummary: summary,
    claimedStudents: [...rows, rows[0], testingStudent(STUDENT_ID, 'someone-elses-context', OTHER_TEACHER_ID)],
  });
  const personalRequests = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/coverage/claimed-students') personalRequests.push(request.url());
  });
  await page.goto(`${baseURL}/classpilot`);
  await assertPickupView(page, 'claimed');
  await page.getByTestId(`card-student-${rows.at(-1).studentId}`).waitFor();
  assert.equal(await page.locator('[data-testid^="card-student-"]').count(), 20, 'Offline students remain normal Dashboard tiles; duplicate roster rows do not duplicate tiles');
  assert.match(await page.getByTestId('assigned-supervision-notice').innerText(), /Other.*Library/);
  assert(personalRequests.every(url => new URL(url).searchParams.get('scope') === 'mine'));
  await harness.authenticateWebSocket();
  await page.getByTestId('button-view-class-students').click();
  await page.getByTestId('supervision-other-view-notice').waitFor();
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await assertPickupView(page, 'class');
  await page.getByRole('button', { name: 'View supervised students', exact: true }).click();
  await assertPickupView(page, 'claimed');
  await page.waitForFunction(() => document.activeElement?.dataset.testid === 'assigned-testing-notice');

  harness.setCoverageSummary(ownSupervisionSummary([{ id: OTHER_TESTING_CONTEXT_ID, name: 'Library', activeStudentCount: 10 }]));
  harness.setClaimedStudents(rows.slice(10));
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await page.getByTestId(`card-student-${rows[0].studentId}`).waitFor({ state: 'hidden' });
  await assertPickupView(page, 'claimed');
  harness.setCoverageSummary(ownSupervisionSummary([]));
  harness.setClaimedStudents([]);
  harness.setActiveSession({ ...teachingSession(), lifecycle: { kind: 'scheduled', state: 'active' } });
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await assertPickupView(page, 'class');
  await page.getByTestId(`card-student-${MOVED_CLASS_STUDENT_ID}`).waitFor();
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('confirmed Coverage navigation survives failed reads, retries only reads, and consumes the intent', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  await page.addInitScript(({ schoolId, viewerId, contextId }) => {
    if (location.pathname !== '/classpilot') return;
    history.replaceState({ ...history.state, usr: { classpilotSupervisionDashboard: {
      id: 'confirmed-own-coverage-navigation', schoolId, viewerId,
      contexts: [{ id: contextId, name: 'Other', assignedStaffId: viewerId, endsAt: '2026-09-14T16:00:00Z' }],
    } } }, '');
  }, { schoolId: SCHOOL_ID, viewerId: ADMIN_ID, contextId: OWN_TESTING_CONTEXT_ID });
  let unavailable = true;
  const harness = await configureDashboard(page, {
    aggregate: aggregateController(),
    coverageSummary: () => unavailable
      ? { status: 503, body: { error: 'Temporary summary failure' } }
      : ownSupervisionSummary([{ id: OWN_TESTING_CONTEXT_ID, name: 'Other' }]),
    claimedStudents: () => unavailable
      ? { status: 503, body: { error: 'Temporary roster failure' } }
      : [testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID)],
  });
  await page.goto(`${baseURL}/classpilot`);
  await assertPickupView(page, 'claimed');
  await page.clock.fastForward(2_000);
  await page.getByText('Supervision started; students could not load.', { exact: false }).waitFor();
  await page.getByLabel('Room student count unavailable', { exact: true }).waitFor();
  await page.getByLabel('Active supervision count unavailable', { exact: true }).waitFor();
  assert.deepEqual(await numericSupervisionBadge(page, 'button-view-claimed-students'), []);
  assert.deepEqual(await numericSupervisionBadge(page, 'button-coverage-tab'), []);
  await page.waitForFunction(() => document.activeElement?.dataset.testid === 'assigned-testing-notice');
  assert.equal(await page.evaluate(() => !!history.state?.usr?.classpilotSupervisionDashboard), false);
  unavailable = false;
  await page.getByRole('button', { name: 'Retry supervision refresh', exact: true }).click();
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await assertPickupView(page, 'claimed');
  await waitForSupervisionBadges(page, { claimed: 1, coverage: 1 });
  assert.deepEqual(harness.coverageMutationRequests, [], 'Retrying a successful claim only repeats reads');
  assert.deepEqual(harness.pageErrors, []);
});

async function installRoomPreview(page, rows, eligible = () => true, defaultEndsAt = '2026-09-14T16:00:00Z') {
  const previewRequests = [];
  await page.route('**/api/coverage/session-options*', route => route.fulfill({ json: {
    students: rows, groups: [], staff: [], defaultEndsAt,
  } }));
  await page.route('**/api/coverage/preview', async route => {
    const request = { ...route.request().postDataJSON(), action: 'claim_room', contextType: 'temporary_room', name: 'My room' };
    previewRequests.push(request);
    await route.fulfill({ json: { request, reviewToken: 'synthetic-room-review', destination: { name: 'My room', purpose: 'claim',
      assignedStaffId: ADMIN_ID, supervisorName: 'Alex Admin', endsAt: request.endsAt }, students: request.studentIds.map(studentId => ({
        studentId, name: rows.find(row => row.studentId === studentId)?.studentName || 'Student', eligible: eligible(studentId),
        status: eligible(studentId) ? 'ready' : 'unavailable', reason: eligible(studentId) ? null : 'Another supervisor controls this student.',
      })) } });
  });
  return previewRequests;
}

function availableFilterRoster() {
  const algebra = { id: OWN_GROUP_ID, name: 'Algebra', gradeLevel: '7' };
  const biology = { id: OBSERVED_GROUP_ID, name: 'Biology', gradeLevel: '8' };
  return [
    student({ studentId: STUDENT_ID, studentName: 'Ada Adams', gradeLevel: '7', classes: [algebra, biology] }),
    student({ studentId: SIGNED_OUT_STUDENT_ID, studentName: 'Ben Brown', gradeLevel: '7', classes: [algebra] }),
    student({ studentId: SIGNAL_LOST_STUDENT_ID, studentName: 'Cara Clark', gradeLevel: '8', classes: [biology] }),
    student({ studentId: MOVED_CLASS_STUDENT_ID, studentName: 'Drew Diaz', gradeLevel: null, classes: [] }),
  ].map(row => ({ ...row, studentEmail: `${row.studentName.split(' ')[0].toLowerCase()}@example.edu`,
    supervisionState: 'available', matchingGroups: [], matchingScopes: [],
    lastSeenAt: TESTING_TIME.toISOString(), realtimeObservedAt: TESTING_TIME.toISOString() }));
}

async function availableFilterFixture(context, overrides = {}) {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  await page.clock.setFixedTime(TESTING_TIME);
  const rows = availableFilterRoster();
  const harness = await configureDashboard(page, { aggregate: aggregateController(), userRole: 'teacher', activeSession: null,
    availableStudents: rows, coverageSummary: { ...ownSupervisionSummary([]), availableStudentCount: rows.length }, ...overrides });
  const previews = await installRoomPreview(page, rows);
  await page.goto(`${baseURL}/classpilot`, { timeout: 60_000 });
  await page.getByTestId('button-view-available-students').click();
  return { browser, baseURL, page, rows, harness, previews };
}

async function refetchAvailable(page) {
  await page.evaluate(async () => {
    const { queryClient } = await import('/src/lib/queryClient.js');
    await queryClient.refetchQueries({ queryKey: ['/api/coverage/available-students'], type: 'active' });
  });
}

const availableClassFilter = page => page.getByLabel('Filter available by class', { exact: true });
const availableGradeFilter = page => page.getByLabel('Filter available by grade', { exact: true });
const availableCard = (page, id) => page.getByTestId(`card-available-student-${id}`);

async function assertAvailableSummary(page, shown, total) {
  await waitUntil(async () => (await page.getByTestId('available-students-summary').innerText()).includes(`Showing ${shown} of ${total} available students`),
    `Available must show ${shown} of ${total} unique students`);
}

test('Available roster filters work without scheduling or an active class and share multi-class selection', { timeout: 90_000 }, async context => {
  const { page, harness } = await availableFilterFixture(context);
  await assertAvailableSummary(page, 4, 4);
  assert.equal(await availableClassFilter(page).inputValue(), '');
  assert.equal(await availableGradeFilter(page).inputValue(), '');
  assert.equal(await availableCard(page, STUDENT_ID).count(), 2, 'A multi-class student is displayed in both roster sections');
  const headings = await page.locator('[data-testid^="section-available-"] h3').allTextContents();
  assert.deepEqual(headings.map(text => text.split(' - ')[0]), ['Algebra', 'Biology', 'No class assigned']);
  assert.deepEqual(await numericSupervisionBadge(page, 'button-view-available-students'), [4]);
  assert.match(await page.getByTestId('button-claim-all-students').innerText(), /Claim shown \(4\)/);
  await availableCard(page, STUDENT_ID).first().getByRole('checkbox').check();
  assert.equal(await availableCard(page, STUDENT_ID).last().getByRole('checkbox').isChecked(), true);
  await page.getByTestId('available-selection-tray').waitFor();
  assert.match(await page.getByTestId('button-claim-selected-students').innerText(), /Claim selected \(1\)/);

  await availableClassFilter(page).selectOption(OWN_GROUP_ID);
  await availableGradeFilter(page).selectOption('7');
  await page.getByTestId('input-search-students').fill('Brown');
  await assertAvailableSummary(page, 1, 4);
  assert.equal(await availableCard(page, STUDENT_ID).count(), 0);
  await availableCard(page, SIGNED_OUT_STUDENT_ID).waitFor();
  assert.match(await page.getByTestId('available-selection-tray').innerText(), /Ada Adams/);
  assert.equal(await availableClassFilter(page).getByRole('option', { name: 'Biology', exact: true }).count(), 1,
    'Class options come from the full response, not search results');
  assert.equal(await availableGradeFilter(page).getByRole('option', { name: '8', exact: true }).count(), 1,
    'Grade options remain available across filters');
  await availableGradeFilter(page).selectOption('8');
  await assertAvailableSummary(page, 0, 4);
  assert.equal(await page.getByTestId('button-claim-all-students').isDisabled(), true);
  await page.getByTestId('button-clear-available-filters').click();
  await assertAvailableSummary(page, 4, 4);
  await availableClassFilter(page).selectOption({ label: 'No class assigned' });
  await availableGradeFilter(page).selectOption({ label: 'No grade assigned' });
  await assertAvailableSummary(page, 1, 4);
  await availableCard(page, MOVED_CLASS_STUDENT_ID).waitFor();
  await page.getByTestId('button-clear-available-filters').click();

  const evidence = process.env.CLASSPILOT_ACTIVITY_EVIDENCE_DIR;
  if (evidence) {
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: path.join(evidence, 'available-class-filters-desktop.png'), fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await availableClassFilter(page).scrollIntoViewIfNeeded();
  for (const control of [availableClassFilter(page), availableGradeFilter(page), page.getByTestId('input-search-students'), page.getByTestId('available-selection-tray')]) {
    const bounds = await control.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 391, 'Available controls fit the narrow viewport');
  }
  if (evidence) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(evidence, 'available-class-filters-mobile.png'), fullPage: true });
  }
  const overflow = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
    elements: [...document.querySelectorAll('main *, [data-testid]')].filter(node => {
      const rect = node.getBoundingClientRect(); return rect.width && rect.right > innerWidth + 1;
    }).slice(0, 8).map(node => ({ tag: node.tagName, testId: node.dataset.testid, text: node.textContent?.slice(0, 70), className: node.className })) }));
  assert.ok(overflow.scrollWidth <= overflow.width + 1, `Available has no horizontal overflow: ${JSON.stringify(overflow)}`);
  assert.deepEqual(harness.pageErrors, []);
});

test('Available preserves cross-filter picks and freezes unique shown and selected claim reviews', { timeout: 90_000 }, async context => {
  const { page, rows, harness, previews } = await availableFilterFixture(context);
  await assertAvailableSummary(page, 4, 4);
  await availableClassFilter(page).selectOption(OWN_GROUP_ID);
  await availableCard(page, SIGNED_OUT_STUDENT_ID).getByRole('checkbox').check();
  await availableClassFilter(page).selectOption(OBSERVED_GROUP_ID);
  await page.getByTestId('button-select-all-students').click();
  assert.match(await page.getByTestId('button-claim-selected-students').innerText(), /Claim selected \(3\)/);
  assert.match(await page.getByTestId('available-selection-tray').innerText(), /Ben Brown/);
  assert.match(await page.getByTestId('available-selection-tray').innerText(), /1.*(?:hidden|outside)/i);

  await page.getByTestId('button-claim-all-students').click();
  await page.getByTestId('review-supervision').click();
  await waitUntil(() => previews.length === 1, 'Claim shown opens an exact preview');
  assert.deepEqual([...previews[0].studentIds].sort(), [STUDENT_ID, SIGNAL_LOST_STUDENT_ID].sort(),
    'Claim shown excludes the selected student hidden by the class filter');
  await page.getByTestId('supervision-session-dialog').getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByTestId('supervision-session-dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByTestId('supervision-session-dialog').waitFor({ state: 'hidden' });

  await page.getByTestId('button-claim-selected-students').click();
  harness.setAvailableStudents([rows[3]]);
  await refetchAvailable(page);
  await page.getByTestId('review-supervision').click();
  await waitUntil(() => previews.length === 2, 'Claim selected opens its frozen preview');
  assert.deepEqual([...previews[1].studentIds].sort(), [STUDENT_ID, SIGNED_OUT_STUDENT_ID, SIGNAL_LOST_STUDENT_ID].sort(),
    'Refreshing Available cannot replace an already opened review cohort');
  assert.equal(new Set(previews[1].studentIds).size, 3);
  assert.deepEqual(harness.commandPosts, [], 'Available selection never grants classroom command access');
  assert.deepEqual(harness.pageErrors, []);
});

test('Available refresh errors retain selection until recovery and missing class metadata never becomes unassigned', { timeout: 90_000 }, async context => {
  const { page, rows, harness } = await availableFilterFixture(context);
  await assertAvailableSummary(page, 4, 4);
  await availableClassFilter(page).selectOption(OWN_GROUP_ID);
  await availableCard(page, SIGNED_OUT_STUDENT_ID).getByRole('checkbox').check();
  harness.setAvailableStudents({ status: 503, body: { error: 'Roster lookup unavailable' } });
  await refetchAvailable(page);
  await page.getByTestId('available-students-error').waitFor();
  await availableCard(page, SIGNED_OUT_STUDENT_ID).waitFor();
  assert.match(await page.getByTestId('available-selection-tray').innerText(), /Ben Brown/);
  assert.equal(await page.getByTestId('button-claim-selected-students').isDisabled(), true);
  assert.equal(await page.getByTestId('button-claim-all-students').isDisabled(), true);
  assert.equal(await availableCard(page, SIGNED_OUT_STUDENT_ID).getByRole('button', { name: 'Claim', exact: true }).isDisabled(), true);

  harness.setAvailableStudents(rows.filter(row => row.studentId !== SIGNED_OUT_STUDENT_ID));
  await page.getByTestId('retry-available-students').click();
  await page.getByTestId('available-students-error').waitFor({ state: 'hidden' });
  await assertAvailableSummary(page, 1, 3);
  assert.match(await page.getByTestId('available-selection-notice').innerText(), /1.*no longer available/i);
  assert.equal(await page.getByTestId('button-claim-selected-students').isDisabled(), true);
  assert.equal(await page.getByTestId('available-selection-tray').count(), 0);

  const { classes: _classes, ...missingClasses } = rows[0];
  harness.setAvailableStudents([missingClasses]);
  await refetchAvailable(page);
  await page.getByTestId('available-students-error').waitFor();
  assert.equal(await page.getByTestId('button-claim-all-students').isDisabled(), true);
  assert.equal(await page.getByRole('heading', { name: /^No class assigned/ }).count(), 0,
    'Missing metadata is an error, not an empty membership array');
  harness.setAvailableStudents(rows);
  await page.getByTestId('retry-available-students').click();
  await page.getByTestId('available-students-error').waitFor({ state: 'hidden' });
  await availableCard(page, STUDENT_ID).first().getByRole('checkbox').check();
  await availableGradeFilter(page).selectOption('7');
  await page.getByTestId('input-search-students').fill('Ada');
  await page.getByTestId('button-view-class-students').click();
  await page.getByTestId('button-view-available-students').click();
  await assertAvailableSummary(page, 4, 4);
  assert.equal(await availableClassFilter(page).inputValue(), '');
  assert.equal(await availableGradeFilter(page).inputValue(), '');
  assert.equal(await page.getByTestId('input-search-students').inputValue(), '');
  assert.equal(await page.getByTestId('available-selection-tray').count(), 0);
  assert.deepEqual(harness.pageErrors, []);
});

test('Available distinguishes an initial roster load from a confirmed empty response', { timeout: 60_000 }, async context => {
  let resolveRows;
  const heldRows = new Promise(resolve => { resolveRows = resolve; });
  context.after(() => resolveRows([]));
  const { page, harness } = await availableFilterFixture(context, { availableStudents: () => heldRows });
  await page.getByTestId('available-students-loading').waitFor();
  assert.equal(await page.getByTestId('button-claim-all-students').isDisabled(), true);
  assert.equal(await page.getByRole('heading', { name: 'No students available', exact: true }).count(), 0,
    'Loading must not be rendered as an empty roster');
  resolveRows([]);
  await page.getByTestId('available-students-loading').waitFor({ state: 'hidden' });
  await assertAvailableSummary(page, 0, 0);
  await page.getByRole('heading', { name: 'No students available', exact: true }).waitFor();
  assert.deepEqual(harness.pageErrors, []);
});

test('Available roster filters preserve scheduled sections and full-class Start while claiming only shown students', { timeout: 90_000 }, async context => {
  const rows = availableFilterRoster();
  const conflictId = 'available-filter-conflict';
  const scheduled = { id: conflictId, className: 'Scheduled Algebra', label: 'Scheduled Supervision Needed: Scheduled Algebra',
    teacherName: 'Scheduled teacher', canStartClass: true, students: rows.slice(0, 2) };
  const { page, harness, previews } = await availableFilterFixture(context, {
    dashboardActivity: scheduledActivityResponse(null, { serverTime: TESTING_TIME.toISOString() }),
    availableStudents: { students: rows.slice(2), scheduledCoverageGroups: [scheduled] },
  });
  await assertAvailableSummary(page, 4, 4);
  assert.equal(await availableCard(page, STUDENT_ID).count(), 0, 'Scheduled students have no ordinary-section duplicates');
  await page.getByTestId(`section-scheduled-coverage-${conflictId}`).waitFor();
  const sections = await page.locator('[data-testid^="section-scheduled-coverage-"], [data-testid^="section-available-"]').evaluateAll(nodes => nodes.map(node => node.dataset.testid));
  assert.equal(sections[0], `section-scheduled-coverage-${conflictId}`);
  await availableClassFilter(page).selectOption(OWN_GROUP_ID);
  await page.getByTestId('input-search-students').fill('Ada');
  await assertAvailableSummary(page, 1, 4);
  await page.getByTestId(`button-start-scheduled-coverage-${conflictId}`).waitFor();
  await page.getByTestId(`button-claim-scheduled-coverage-${conflictId}`).click();
  await page.getByTestId('review-supervision').click();
  await waitUntil(() => previews.length === 1, 'The filtered scheduled section opens a claim preview');
  assert.deepEqual(previews[0].studentIds, [STUDENT_ID]);
  await page.getByTestId('supervision-session-dialog').getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByTestId('supervision-session-dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  const starts = [];
  await page.route(`**/api/classpilot/scheduled-conflicts/${conflictId}/start-anyway`, async route => {
    starts.push(route.request().postDataJSON());
    await route.fulfill({ status: 409, json: { error: 'Synthetic full-class review boundary' } });
  });
  await page.getByTestId(`button-start-scheduled-coverage-${conflictId}`).click();
  await waitUntil(() => starts.length === 1, 'Start Class must retain the scheduled-conflict action');
  assert.deepEqual(starts[0], {}, 'Start Class is not narrowed to the current filter');
  assert.deepEqual(harness.pageErrors, []);
});

for (const userRole of ['teacher', 'admin']) {
test(`Dashboard ${userRole} claims review unavailable students and commit one exact room cohort`, { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const available = [STUDENT_ID, SIGNED_OUT_STUDENT_ID].map((id, index) => ({
    ...testingStudent(id, OWN_TESTING_CONTEXT_ID), supervisionState: 'online_unassigned', gradeLevel: String(index + 3),
    classes: [],
    matchingGroups: [{ id: `claim-group-${index}`, name: `Claim group ${index}` }],
  }));
  const room = scheduledTestingActivity({ id: OWN_TESTING_CONTEXT_ID, name: 'My room', purpose: 'claim', contextType: 'temporary_room',
    source: 'ad_hoc_supervision', teacherId: ADMIN_ID, staffIds: [ADMIN_ID], contextAuthorityRevision: '1', studentCount: 1,
    startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z' });
  const aggregate = aggregateController();
  const claimRequests = [];
  const harness = await configureDashboard(page, { aggregate, userRole, availableStudents: available, coverageSummary: ownSupervisionSummary([]),
    claimResponse: async request => {
      const body = request.postDataJSON(); claimRequests.push({ body, schoolId: request.headers()['x-school-id'] });
      harness.setDashboardActivity({ ...scheduledActivityResponse(null, { serverTime: TESTING_TIME.toISOString() }), room });
      aggregate.setScopedResponse(success([available[0]]));
      return { context: { ...room, assignedStaffId: ADMIN_ID } };
    },
  });
  await installRoomPreview(page, available, id => id !== SIGNED_OUT_STUDENT_ID);
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('button-view-available-students').click();
  await page.getByTestId('button-claim-all-students').click();
  await page.getByTestId('supervision-session-dialog').waitFor();
  assert.equal(claimRequests.length, 0, 'Selecting students opens a review without claiming');
  await page.getByTestId('review-supervision').click();
  await page.getByRole('button', { name: 'Continue with 1 available student', exact: true }).click();
  await page.getByTestId('confirm-supervision-review').click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await assertPickupView(page, 'claimed');
  await page.getByTestId('temporary-room-controls').waitFor();
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  assert.equal(await page.getByTestId(`card-student-${SIGNED_OUT_STUDENT_ID}`).count(), 0);
  assert.equal(claimRequests.length, 1);
  assert.equal(claimRequests[0].schoolId, SCHOOL_ID);
  assert.deepEqual(claimRequests[0].body.studentIds, [STUDENT_ID]);
  assert.equal(claimRequests[0].body.reviewToken, 'synthetic-room-review');
  assert.equal(claimRequests[0].body.scheduledConflictId, undefined);
  assert.equal(claimRequests[0].body.supervisionGroupId, undefined);
  await harness.authenticateWebSocket();
  harness.setDashboardActivity(scheduledActivityResponse(scheduledClassActivity({ startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z' }), { serverTime: TESTING_TIME.toISOString() }));
  await harness.sendWebSocketMessage({ type: 'dashboard-activity-updated', schoolId: SCHOOL_ID });
  await assertPickupView(page, 'class');
  await page.getByTestId('temporary-room-controls').waitFor({ state: 'hidden' });
  assert.equal(claimRequests.length, 1, 'Room end never repeats a claim mutation');
  assert.deepEqual(harness.pageErrors, []);
});
}

for (const identityChange of ['school', 'role']) {
test(`a delayed reviewed room claim cannot switch the Dashboard after a ${identityChange} change`, { timeout: 75_000 }, async context => {
  const entry = `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {MemoryRouter} from 'react-router-dom';
    import {QueryClientProvider} from '@tanstack/react-query';
    import {AuthProvider,useAuth} from '/src/contexts/AuthContext.jsx';
    import {LicenseProvider} from '/src/contexts/LicenseContext.jsx';
    import {ThemeProvider} from '/src/contexts/ThemeContext.jsx';
    import {queryClient} from '/src/lib/queryClient.js';
    import Dashboard from '/src/products/classpilot/pages/Dashboard.jsx'; import '/src/index.css';
    function Bridge(){const auth=useAuth();React.useEffect(()=>{window.__switchClaimSchool=auth.switchSchool;window.__refreshClaimUser=auth.refetchUser;},[auth.switchSchool,auth.refetchUser]);return React.createElement('div',{'data-testid':'claim-school'},auth.activeSchoolId);}
    createRoot(document.getElementById('root')).render(React.createElement(QueryClientProvider,{client:queryClient},React.createElement(AuthProvider,null,React.createElement(LicenseProvider,null,React.createElement(ThemeProvider,null,React.createElement(MemoryRouter,null,React.createElement(React.Fragment,null,React.createElement(Bridge),React.createElement(Dashboard))))))));
  `;
  const { browser, baseURL } = await assignedTestingBrowser(context, { plugins: [{
    name: 'delayed-claim-school-fixture',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url !== '/__delayed-claim-school') return next();
        res.setHeader('Content-Type', 'text/html');
        res.end(await server.transformIndexHtml(req.url, '<!doctype html><html><body><div id="root"></div><script type="module" src="/__delayed-claim-entry.jsx"></script></body></html>'));
      });
    },
    resolveId(id) { if (id === '/__delayed-claim-entry.jsx') return '\0delayed-claim-entry'; },
    load(id) { if (id === '\0delayed-claim-entry') return entry; },
  }] });
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  let completeClaim;
  const claimGate = new Promise(resolve => { completeClaim = resolve; });
  context.after(() => completeClaim());
  let claimSchool = null;
  let claimRole = 'teacher';
  const harness = await configureDashboard(page, {
    aggregate: aggregateController(), userRole: 'teacher',
    authentication: request => {
      const schoolId = request.headers()['x-school-id'] || SCHOOL_ID;
      return { ...authResponse(), activeSchoolId: schoolId,
        memberships: [SCHOOL_ID, SECOND_SCHOOL_ID].map(id => ({ schoolId: id, role: claimRole, schoolName: `School ${id.slice(0, 4)}`, schoolTimezone: 'America/New_York' })) };
    },
    expectedWebsocketRole: () => claimRole === 'teacher' ? 'teacher' : 'school_admin',
    availableStudents: [{ ...testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID), supervisionState: 'online_unassigned', gradeLevel: '7',
      classes: [{ id: OWN_GROUP_ID, name: 'Algebra', gradeLevel: '7' }] }],
    coverageSummary: request => ({ ...ownSupervisionSummary([]), schoolId: request.headers()['x-school-id'] || SCHOOL_ID }),
    claimResponse: async request => {
      claimSchool = request.headers()['x-school-id'];
      await claimGate;
      return { context: { id: OWN_TESTING_CONTEXT_ID, name: 'Old school claim', assignedStaffId: ADMIN_ID, endsAt: '2026-09-14T16:00:00Z' } };
    },
  });
  await installRoomPreview(page, [{ ...testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID), supervisionState: 'online_unassigned' }]);
  await page.goto(`${baseURL}/__delayed-claim-school`);
  await page.getByTestId('button-view-available-students').click();
  await availableClassFilter(page).selectOption(OWN_GROUP_ID);
  await availableGradeFilter(page).selectOption('7');
  await page.getByTestId('input-search-students').fill('Testing');
  await availableCard(page, STUDENT_ID).getByRole('checkbox').check();
  await page.getByTestId('button-claim-selected-students').click();
  await page.getByTestId('review-supervision').click();
  await page.getByTestId('confirm-supervision-review').click();
  await waitUntil(() => claimSchool === SCHOOL_ID, 'The original claim is submitted under school A');
  if (identityChange === 'school') {
    await page.evaluate(schoolId => window.__switchClaimSchool(schoolId), SECOND_SCHOOL_ID);
    await page.waitForFunction(id => document.querySelector('[data-testid="claim-school"]')?.textContent === id, SECOND_SCHOOL_ID);
  } else {
    claimRole = 'admin';
    await page.evaluate(() => window.__refreshClaimUser());
    await page.getByTestId('button-admin').waitFor();
  }
  await page.getByTestId('supervision-session-dialog').waitFor({ state: 'hidden' });
  const expectedView = identityChange === 'school' ? 'class' : 'available';
  await assertPickupView(page, expectedView);
  const response = page.waitForResponse(reply => new URL(reply.url()).pathname === '/api/coverage/claim');
  completeClaim();
  await response;
  await page.clock.fastForward(500);
  await assertPickupView(page, expectedView);
  assert.equal(await page.getByTestId('assigned-supervision-notice').count(), 0);
  assert.equal(await page.getByTestId(`card-student-${STUDENT_ID}`).count(), 0);
  assert.equal(harness.coverageMutationRequests.filter(request => request.pathname.endsWith('/claim')).length, 1);
  if (identityChange === 'school') await page.getByTestId('button-view-available-students').click();
  await assertAvailableSummary(page, 1, 1);
  assert.equal(await availableClassFilter(page).inputValue(), '');
  assert.equal(await availableGradeFilter(page).inputValue(), '');
  assert.equal(await page.getByTestId('input-search-students').inputValue(), '');
  assert.equal(await page.getByTestId('available-selection-tray').count(), 0, 'Identity changes clear the old Available selection');
  assert.deepEqual(harness.pageErrors, []);
});
}

function ownTestingSummary(contextIds = [], { schoolId = SCHOOL_ID, viewerId = ADMIN_ID } = {}) {
  return {
    revision: contextIds.join(':') || 'empty', schoolId, viewerId,
    availableStudentCount: 0, claimedStudentCount: contextIds.length + 1,
    activeContextCount: contextIds.length + 1,
    ownTestingContexts: contextIds.map(id => ({ id, name: `Assigned testing ${id.slice(0, 4)}`, endsAt: '2026-09-14T16:00:00Z', activeStudentCount: 1 })),
  };
}

function testingStudent(studentId, contextId, assignedStaffId = ADMIN_ID) {
  return student({
    studentId, studentName: `Testing student ${studentId.slice(0, 4)}`,
    contextId, contextName: `Testing ${contextId.slice(0, 4)}`, supervisionState: 'claimed',
    assignedStaff: { id: assignedStaffId, displayName: assignedStaffId === ADMIN_ID ? 'Alex Admin' : 'Other Teacher' },
    lastSeenAt: TESTING_TIME.toISOString(), realtimeObservedAt: TESTING_TIME.toISOString(),
  });
}

async function assertPickupView(page, view) {
  await page.waitForFunction(value => document.querySelector(`[data-testid="button-view-${value}-students"]`)?.getAttribute('aria-pressed') === 'true', view);
}

const CHAT_MESSAGE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CHAT_REPLY_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CHAT_MESSAGE_TEXT = 'Synthetic student reply stays in this classroom';
const CHAT_REPLY_TEXT = 'Synthetic teacher response';

function storedChatMessage(overrides = {}) {
  return {
    id: CHAT_MESSAGE_ID, schoolId: SCHOOL_ID, sessionId: OWN_SESSION_ID,
    studentId: STUDENT_ID, senderId: STUDENT_ID, senderType: 'student',
    content: CHAT_MESSAGE_TEXT, messageType: 'message', deliveryStatus: 'delivered',
    createdAt: new Date().toISOString(), ...overrides,
  };
}

function studentChatEvent(row = storedChatMessage()) {
  return {
    type: 'student-message', schoolId: row.schoolId, sessionId: row.sessionId,
    data: { id: row.id, sessionId: row.sessionId, studentId: row.studentId,
      studentName: 'Ada Student', studentEmail: 'ada@example.edu',
      message: row.content, messageType: row.messageType, timestamp: row.createdAt },
  };
}

async function chatBrowserFixture(context, options = {}) {
  const { browser, baseURL } = await assignedTestingBrowser(context, { plugins: chatBaselinePlugins() });
  const page = await browser.newPage();
  if (options.clockTime) await page.clock.install({ time: new Date(options.clockTime) });
  const socketConsole = [];
  page.on('console', message => { if (message.text().startsWith('[Dashboard]')) socketConsole.push(message.text()); });
  const aggregate = aggregateController({ scoped: success(options.students || [student()]) });
  const live = teachingSession();
  const harness = await configureDashboard(page, {
    aggregate, userRole: 'teacher', activeSession: live, allSessions: [live], acknowledgeSessionSubscriptions: true,
  });
  const reads = [];
  const mutations = [];
  let messages = [];
  let historyResponder = null;
  let replyResponder = null;
  let closeResponder = null;
  let lifecycle = { threadId: 'private-thread-a', schoolEpoch: 1, activityEpoch: 1, threadGeneration: 1 };
  let lifecycleSupported = options.lifecycleSupported !== false;
  const lifecycleMetadata = () => options.privateLifecycleRequired ? { privateChatLifecycleRequired: true, privateChatLifecycles: [{
    studentId: STUDENT_ID, teachingSessionId: OWN_SESSION_ID, supervisionContextId: null, privateChatLifecycle: lifecycle, supported: lifecycleSupported,
  }] } : {};
  let rosterRevision = 1;
  await page.route('**/api/teacher/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/teacher/messages' && request.method() === 'GET') {
      reads.push({ sessionId: url.searchParams.get('sessionId'), schoolId: request.headers()['x-school-id'] });
      const response = historyResponder ? await historyResponder(request) : { messages, ...lifecycleMetadata() };
      await route.fulfill(response.status
        ? { status: response.status, json: response.body }
        : { json: response });
      return;
    }
    if (request.method() === 'POST' && ['/api/teacher/reply', '/api/teacher/close-chat', '/api/teacher/messages/read'].includes(url.pathname)) {
      const body = request.postDataJSON();
      mutations.push({ pathname: url.pathname, body });
      const response = url.pathname.endsWith('/reply')
        ? replyResponder ? await replyResponder(request) : {
          message: { ...storedChatMessage({ id: CHAT_REPLY_ID, senderId: ADMIN_ID, senderType: 'teacher', content: CHAT_REPLY_TEXT, deliveryStatus: 'sent' }),
            ...(options.privateLifecycleRequired ? { privateChatLifecycle: lifecycle } : {}) }, queued: true,
        }
        : url.pathname.endsWith('/read')
          ? { readAt: new Date().toISOString(), updatedIds: body?.messageIds || [] }
          : closeResponder ? await closeResponder(request) : { ok: true, ...(options.privateLifecycleRequired ? { privateChatLifecycle: lifecycle = { ...lifecycle, threadGeneration: lifecycle.threadGeneration + 1 } } : {}) };
      // A responder refuses with { status, body }, as the history responder does.
      if (response?.status >= 400) {
        await route.fulfill({ status: response.status, json: response.body });
        return;
      }
      await route.fulfill({ status: url.pathname.endsWith('/reply') ? 202 : 200, json: response });
      return;
    }
    await route.fallback();
  });
  if (options.beforeGoto) await options.beforeGoto(page);
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await waitUntil(() => reads.length > 0, 'The canonical chat history must be requested');
  await harness.authenticateWebSocket();
  if (options.openPanel !== false) {
    await openChatPanel(page);
    // Messages opens on the class roster: every student, before anyone writes.
    await page.getByTestId(`chat-conversation-${(options.students || [student()])[0].studentId}`).waitFor();
  }
  const refetch = (prefix, wait = true) => page.evaluate(async ({ prefix, wait }) => {
    const { queryClient } = await import('/src/lib/queryClient.js');
    const pending = queryClient.invalidateQueries({ queryKey: [prefix] });
    if (wait) await pending;
  }, { prefix, wait });
  const fixture = {
    page, harness, aggregate, reads, mutations, refetch, socketConsole,
    setMessages(next) { messages = next; },
    setHistoryResponder(next) { historyResponder = next; },
    setReplyResponder(next) { replyResponder = next; },
    setCloseResponder(next) { closeResponder = next; },
    setLifecycle(next, supported = true) { lifecycle = next; lifecycleSupported = supported; },
    getLifecycle() { return lifecycle; },
    async updateRoster({ refetchAggregate = true } = {}) {
      rosterRevision += 1;
      const title = `Chat fixture roster revision ${rosterRevision}`;
      const observedAt = Date.now() + rosterRevision;
      aggregate.setScopedResponse(success([student({
        activeTabTitle: title, realtimeRevision: rosterRevision,
        lastSeenAt: new Date(observedAt).toISOString(), realtimeObservedAt: new Date(observedAt).toISOString(),
      })]));
      await harness.sendWebSocketMessage({
        type: 'student-update', eventVersion: 2, schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID,
        studentId: STUDENT_ID, realtimeBinding: 'binding-a', revision: rosterRevision,
        observedAtMs: observedAt, activeTabTitle: title,
      });
      await page.getByTestId(`text-tab-title-${STUDENT_ID}`).getByText(title, { exact: true }).waitFor();
      if (refetchAggregate) await refetch('/api/students-aggregated');
    },
  };
  if (options.onReady) await options.onReady(fixture);
  return fixture;
}

async function chatEvidence(page, name, facts = {}) {
  const evidence = process.env.CLASSPILOT_CHAT_EVIDENCE_DIR;
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: path.join(evidence, `${name}.png`), fullPage: true });
  writeFileSync(path.join(evidence, `${name}.json`), `${JSON.stringify(facts, null, 2)}\n`);
}

async function openChatPanel(page) {
  if (await page.getByTestId('chat-drawer').isVisible()) return;
  if (!await page.getByTestId('class-tools-panel').isVisible()) await page.getByRole('button', { name: 'Class tools', exact: true }).click();
  await page.getByTestId('chat-open').click();
  await page.getByTestId('chat-drawer').waitFor();
}

// Chat selectors live here so a panel redesign changes one place, not every test.
// The drawer's list is the class roster: one line per student with an unread
// count and no message text (it may be on a projector). Only the selected
// thread shows bubbles. Selecting a thread reads it.
async function expectChatUnread(page, count) {
  await page.getByTestId('chat-drawer-unread-count').getByText(String(count), { exact: true }).waitFor();
}
async function selectConversation(page, studentId = STUDENT_ID) {
  const thread = page.getByTestId('chat-thread');
  if (await thread.count() && await thread.getAttribute('data-student-id') === studentId) return;

  await page.getByTestId(`chat-conversation-${studentId}`).click();
  await page.getByTestId('chat-thread').waitFor();
}
// A student's roster row: its unread count, and whether it lists a thread.
function rowUnread(page, studentId = STUDENT_ID) {
  return page.getByTestId(`chat-conversation-unread-${studentId}`);
}
async function expectRowUnread(page, count, studentId = STUDENT_ID) {
  await rowUnread(page, studentId).getByText(String(count), { exact: true }).waitFor();
}
function threadListed(page, studentId = STUDENT_ID) {
  return page.locator(`[data-testid="chat-conversation-${studentId}"][data-has-thread]`);
}
function threadText(page, text) {
  return page.getByTestId('chat-thread').getByText(text, { exact: true });
}
function replyInput(page) {
  return page.getByTestId('chat-composer-input');
}
async function endChat(page, studentId = STUDENT_ID) {
  await selectConversation(page, studentId);
  await page.getByTestId('chat-thread-menu').click();
  await page.getByTestId('chat-thread-end').click();
}
// A cleared or ended thread leaves the drawer: nothing is open, and the
// student's roster row lists no conversation.
async function expectThreadGone(page, studentId = STUDENT_ID) {
  await page.getByTestId('chat-no-selection').waitFor();
  await page.locator(`[data-testid="chat-conversation-${studentId}"]:not([data-has-thread])`).waitFor();
}

test('chat recovery: a live student reply survives roster rehydration with unread and read state intact', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  const row = storedChatMessage();
  await harness.sendWebSocketMessage(studentChatEvent(row));
  await expectRowUnread(page, 1);
  await expectChatUnread(page, 1);
  await chatEvidence(page, 'realtime-visible', { visible: true, canonicalHistory: 'empty', messageCount: 1 });
  await fixture.updateRoster({ refetchAggregate: false });
  const retained = await threadListed(page).count() === 1 && await rowUnread(page).count() === 1
    && await rowUnread(page).innerText() === '1';
  await chatEvidence(page, 'after-roster-update', { retained, canonicalHistory: 'empty', studentTelemetryChanged: true });
  if (!retained && process.env.CLASSPILOT_CHAT_BASELINE_SOURCE) {
    fixture.setMessages([row]);
    await page.reload();
    await openChatPanel(page);
    await threadListed(page).waitFor();
    await chatEvidence(page, 'baseline-reload-restored', { restored: true, canonicalHistory: 'committed reply', noStudentResend: true });
  }
  assert.equal(retained, true, 'A roster update must not replace a live student reply with the older cached empty history');
  await expectChatUnread(page, 1);
  await harness.sendWebSocketMessage(studentChatEvent(row));
  await fixture.updateRoster();
  assert.equal(await rowUnread(page).innerText(), '1', 'Duplicate WebSocket delivery must not duplicate a reply');
  await expectChatUnread(page, 1);
  await selectConversation(page);
  await expectChatUnread(page, 0);
  fixture.setMessages([row]);
  await fixture.refetch('/api/teacher/messages');
  await fixture.updateRoster();
  await expectChatUnread(page, 0);
  assert.equal(await threadText(page, CHAT_MESSAGE_TEXT).count(), 1);
  const readsBeforeReconnect = fixture.reads.length;
  await harness.disconnectWebSocket();
  await harness.authenticateWebSocket();
  await waitUntil(() => fixture.reads.length > readsBeforeReconnect, 'Reconnecting must reconcile missed chat messages with one history read');
  await chatHistorySettled(page);
  assert.equal(fixture.reads.length, readsBeforeReconnect + 1);
  await expectChatUnread(page, 0);
  assert.equal(await threadText(page, CHAT_MESSAGE_TEXT).count(), 1);
  assert.deepEqual(harness.pageErrors, []);
});

test('chat safety net: a message that only reaches server history appears while connected and shows when it was sent', { timeout: 60_000 }, async context => {
  // A live student-message event can be dropped before it reaches this socket
  // (subscription, assignment or authority-revision mismatch, relay gap). The
  // WebSocket is the fast path, never the only path: the connected dashboard
  // must re-read history on its own, count the row as new, and stamp its time.
  const fixture = await chatBrowserFixture(context, { clockTime: '2026-09-18T14:05:00.000Z' });
  const { page, harness } = fixture;
  const readsBefore = fixture.reads.length;
  const row = storedChatMessage({ createdAt: '2026-09-18T14:03:00.000Z' });
  fixture.setMessages([row]);
  await page.clock.fastForward(16_000);
  await waitUntil(() => fixture.reads.length > readsBefore, 'A connected dashboard must re-read chat history on its own interval');
  await expectRowUnread(page, 1);
  await expectChatUnread(page, 1);
  await selectConversation(page);
  const stamp = page.getByTestId('chat-message-time').first();
  assert.match(await stamp.innerText(), /\d{1,2}:\d{2}/, 'Each bubble carries the time the message was sent');
  assert.equal(await stamp.locator('time').getAttribute('datetime'), row.createdAt);
  const readsBeforeFocus = fixture.reads.length;
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    window.dispatchEvent(new Event('focus'));
  });
  await waitUntil(() => fixture.reads.length > readsBeforeFocus, 'Returning to the tab must re-read chat history');
  await chatHistorySettled(page);
  assert.equal(await threadText(page, CHAT_MESSAGE_TEXT).count(), 1, 'A re-read never duplicates a known message');
  assert.deepEqual(harness.pageErrors, []);
});

test('chat quick wins: Clear thread hides the conversation locally and never ends the chat on the student device', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  const row = storedChatMessage();
  await harness.sendWebSocketMessage(studentChatEvent(row));
  await selectConversation(page);
  await page.getByTestId('chat-thread-clear').click();
  await expectThreadGone(page);
  // Clearing is local: canonical history still holds the row and a re-read must not resurrect it.
  fixture.setMessages([row]);
  await fixture.refetch('/api/teacher/messages');
  await chatHistorySettled(page);
  assert.equal(await threadListed(page).count(), 0, 'A cleared thread stays hidden after a history re-read');
  assert.equal(fixture.mutations.filter(mutation => mutation.pathname === '/api/teacher/close-chat').length, 0, 'Clearing never tells the student device the chat ended');
  const next = storedChatMessage({ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', content: 'Synthetic follow-up after clearing' });
  await harness.sendWebSocketMessage(studentChatEvent(next));
  await expectRowUnread(page, 1);
  await expectChatUnread(page, 1);
  // Reopened, the thread holds only the follow-up: the cleared message stays hidden.
  await selectConversation(page);
  await threadText(page, next.content).waitFor();
  assert.equal(await threadText(page, CHAT_MESSAGE_TEXT).count(), 0);
  assert.deepEqual(harness.pageErrors, []);
});

test('chat quick wins: a one-tap acknowledgement sends "Got it" and a trailing question mark flags a question', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  const question = storedChatMessage({ content: 'Can I use the printer?' });
  await harness.sendWebSocketMessage(studentChatEvent(question));
  await selectConversation(page);
  await page.getByTestId(`chat-question-${question.id}`).waitFor();
  const ack = storedChatMessage({ id: CHAT_REPLY_ID, senderId: ADMIN_ID, senderType: 'teacher', content: 'Got it', deliveryStatus: 'sent' });
  fixture.setReplyResponder(async () => ({ message: ack, queued: true }));
  await page.getByTestId('chat-ack').click();
  await waitUntil(() => fixture.mutations.some(mutation => mutation.pathname === '/api/teacher/reply' && mutation.body?.message === 'Got it'),
    'The acknowledgement must post the canned text without typing');
  await page.getByTestId(`chat-bubble-${CHAT_REPLY_ID}`).getByText('Got it', { exact: true }).waitFor();
  assert.equal(fixture.mutations.filter(mutation => mutation.pathname === '/api/teacher/reply').length, 1);
  assert.deepEqual(harness.pageErrors, []);
});

test('chat quick wins: the student tile shows an unread count that opens that thread and clears once it is read', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context, { openPanel: false });
  const { page, harness } = fixture;
  assert.equal(await page.getByTestId(`chat-unread-${STUDENT_ID}`).count(), 0, 'No badge before any message');
  const row = storedChatMessage();
  await harness.sendWebSocketMessage(studentChatEvent(row));
  const badge = page.getByTestId(`chat-unread-${STUDENT_ID}`);
  await badge.getByText('1', { exact: true }).waitFor();
  await badge.click();
  await page.getByTestId('chat-drawer').waitFor();
  await threadText(page, CHAT_MESSAGE_TEXT).waitFor();
  // Opening the thread reads it: the header count and the tile badge both clear.
  await expectChatUnread(page, 0);
  await badge.waitFor({ state: 'hidden' });
  assert.deepEqual(harness.pageErrors, []);
});

const SECOND_STUDENT_ID = '99999999-9999-4999-8999-999999999999';
const THIRD_STUDENT_ID = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
const FOURTH_STUDENT_ID = 'efefefef-efef-4fef-8fef-efefefefefef';
const ROSTER_CLOCK = '2026-09-18T14:05:00.000Z';

// A class with a student in each Messages roster state: Ada reports now, Ben
// is signed out, Dee is silent, and Cy is with another staff member. The
// roster's own browser tests (grid order, presence, "need reply", Find, one
// pane) run in classpilot-messages-roster-browser.test.mjs, release shard 2.
function rosterClass() {
  return [
    student({ lastSeenAt: ROSTER_CLOCK, realtimeObservedAt: ROSTER_CLOCK, enforcementHealth: 'synced', fabSyncPending: false,
      classroomState: { schemaVersion: 1, revision: 1, teachingSessionId: OWN_SESSION_ID, supervisionContextId: null } }),
    student({ studentId: THIRD_STUDENT_ID, studentName: 'Cy Zed', studentEmail: 'cy@example.edu', realtimeBinding: 'binding-c',
      lastSeenAt: ROSTER_CLOCK, realtimeObservedAt: ROSTER_CLOCK, supervisionState: 'temporary_coverage',
      supervisionContext: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', type: 'supervision', name: 'Study Hall',
        assignedStaff: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', displayName: 'Morgan Monitor' } } }),
    student({ studentId: SECOND_STUDENT_ID, studentName: 'Ben Adams', studentEmail: 'ben@example.edu', realtimeBinding: 'binding-b',
      status: 'offline', loginState: 'not_logged_in', isLoggedIn: false }),
    student({ studentId: FOURTH_STUDENT_ID, studentName: 'Dee Vance', studentEmail: 'dee@example.edu', realtimeBinding: 'binding-d' }),
  ];
}

// Long enough for a click's state update, effects and a focus frame to land.
function afterFrames(page) {
  return page.evaluate(() => new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }));
}

test('class tools: a real authority change clears drafts and selection before replies in the new classroom', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  await harness.sendWebSocketMessage(studentChatEvent(storedChatMessage()));
  await selectConversation(page);
  await threadText(page, CHAT_MESSAGE_TEXT).waitFor();
  await replyInput(page).fill('Unsent text from the previous classroom');
  const replacement = teachingSession({ id: OBSERVED_SESSION_ID });
  harness.setActiveSession(replacement);
  harness.setAllSessions([replacement]);
  await fixture.refetch('/api/sessions/active');
  await waitUntil(() => fixture.reads.some(read => read.sessionId === OBSERVED_SESSION_ID), 'The replacement session starts its own history read');
  await chatHistorySettled(page);
  await page.getByTestId('class-tools-panel').waitFor({ state: 'hidden' });
  await openChatPanel(page);
  await page.getByTestId('chat-no-selection').waitFor();
  assert.equal(await page.getByText(CHAT_MESSAGE_TEXT, { exact: true }).count(), 0, 'The superseded thread is gone from the open drawer');
  assert.equal(await threadListed(page).count(), 0, 'and from the roster');
  const replacementRow = storedChatMessage({ id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', sessionId: OBSERVED_SESSION_ID, content: 'Synthetic replacement classroom reply' });
  await harness.sendWebSocketMessage(studentChatEvent(replacementRow));
  await selectConversation(page);
  await threadText(page, replacementRow.content).waitFor();
  assert.equal(await replyInput(page).inputValue(), '', 'No outgoing draft crosses a classroom authority boundary');
  const reply = storedChatMessage({ id: CHAT_REPLY_ID, sessionId: OBSERVED_SESSION_ID, senderId: ADMIN_ID, senderType: 'teacher', content: CHAT_REPLY_TEXT, deliveryStatus: 'sent' });
  fixture.setReplyResponder(async () => ({ message: reply, queued: true }));
  await replyInput(page).fill(CHAT_REPLY_TEXT);
  await replyInput(page).press('Enter');
  await threadText(page, CHAT_REPLY_TEXT).waitFor();
  const replies = fixture.mutations.filter(mutation => mutation.pathname === '/api/teacher/reply');
  assert.equal(replies.length, 1);
  assert.equal(replies[0].body.sessionId, OBSERVED_SESSION_ID, 'The reply carries the replacement authority, never the superseded one');
  assert.deepEqual(harness.pageErrors, []);
});

test('chat drawer: a pending reply disables only its own composer, and a thread off the roster opens to read', { timeout: 60_000 }, async context => {
  const ben = student({ studentId: SECOND_STUDENT_ID, studentName: 'Ben Student', studentEmail: 'ben@example.edu', realtimeBinding: 'binding-b' });
  const fixture = await chatBrowserFixture(context, { students: [student(), ben] });
  const { page, harness } = fixture;
  const benRow = storedChatMessage({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', studentId: SECOND_STUDENT_ID, content: 'Synthetic second student question' });
  // Cy is no longer on this class roster, so the server would refuse a reply.
  const cyRow = storedChatMessage({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', studentId: THIRD_STUDENT_ID, content: 'Synthetic question from a student who left' });
  await harness.sendWebSocketMessage(studentChatEvent(storedChatMessage()));
  await harness.sendWebSocketMessage({ ...studentChatEvent(benRow), data: { ...studentChatEvent(benRow).data, studentName: 'Ben Student' } });
  await harness.sendWebSocketMessage({ ...studentChatEvent(cyRow), data: { ...studentChatEvent(cyRow).data, studentName: 'Cy Zed', studentEmail: 'cy@example.edu' } });
  // Wait for the messages: the roster rows exist before anyone writes, and the
  // reply below must answer a message already in Ada's thread.
  await expectRowUnread(page, 1);
  await expectRowUnread(page, 1, SECOND_STUDENT_ID);
  // Cy's thread is listed under Other conversations and needs no reply here.
  await page.getByRole('list', { name: /other conversations/i }).getByTestId(`chat-conversation-${THIRD_STUDENT_ID}`).waitFor();
  assert.equal(await page.getByRole('list', { name: 'Class roster' }).getByTestId(`chat-conversation-${THIRD_STUDENT_ID}`).count(), 0);
  await page.getByTestId('chat-need-reply').getByText('2 need reply', { exact: true }).waitFor();
  let finishReply;
  const heldReply = new Promise(resolve => { finishReply = resolve; });
  context.after(() => finishReply());
  const reply = storedChatMessage({ id: CHAT_REPLY_ID, senderId: ADMIN_ID, senderType: 'teacher', content: CHAT_REPLY_TEXT, deliveryStatus: 'sent' });
  fixture.setReplyResponder(async () => { await heldReply; return { message: reply, queued: true }; });
  await selectConversation(page);
  await replyInput(page).fill(CHAT_REPLY_TEXT);
  await replyInput(page).press('Enter');
  await waitUntil(() => fixture.mutations.some(mutation => mutation.pathname === '/api/teacher/reply'), 'The reply POST is pending');
  assert.equal(await replyInput(page).isDisabled(), true, 'The pending thread cannot double-send');
  await selectConversation(page, SECOND_STUDENT_ID);
  assert.equal(await replyInput(page).isDisabled(), false, 'Another thread stays usable while a reply is in flight');
  await selectConversation(page, THIRD_STUDENT_ID);
  await threadText(page, cyRow.content).waitFor();
  assert.equal(await page.getByTestId('chat-thread-read-only').innerText(), 'Cy Zed isn’t in this class right now. You can read this conversation but not reply.');
  assert.equal(await replyInput(page).count(), 0, 'No reply box for a student off the roster');
  await selectConversation(page);
  assert.equal(await replyInput(page).isDisabled(), true);
  finishReply();
  await threadText(page, CHAT_REPLY_TEXT).waitFor();
  await page.locator('[data-testid="chat-composer-input"]:not([disabled])').waitFor();
  assert.deepEqual(harness.pageErrors, []);
});

test('chat drawer: it is non-modal, so a tile badge switches threads without closing it', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  await page.getByTestId('chat-no-selection').waitFor();
  await harness.sendWebSocketMessage(studentChatEvent(storedChatMessage()));
  const badge = page.getByTestId(`chat-unread-${STUDENT_ID}`);
  await badge.getByText('1', { exact: true }).waitFor();
  await badge.click();
  await threadText(page, CHAT_MESSAGE_TEXT).waitFor();
  assert.equal(await page.getByTestId('chat-drawer').count(), 1, 'One drawer, still open');
  await badge.waitFor({ state: 'hidden' });
  // The grid behind the drawer is still interactive: opening a tile's details works while chat is open.
  await page.getByTestId(`card-student-${STUDENT_ID}`).click();
  assert.equal(await page.getByTestId('chat-drawer').count(), 1);
  assert.deepEqual(harness.pageErrors, []);
});

const FIRST_MESSAGE_TEXT = 'Synthetic first message from the teacher';

async function startConversationFromTile(page, studentId = STUDENT_ID) {
  await page.getByTestId(`button-message-student-${studentId}`).click();
  const thread = page.getByTestId('chat-thread');
  await thread.waitFor();
  assert.equal(await thread.getAttribute('data-student-id'), studentId);
  await page.getByTestId('chat-thread-empty').waitFor();
}

test('chat start: a tile Message button opens an empty thread with the reply box focused, and the first message names the student', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context, { openPanel: false });
  const { page, harness } = fixture;
  // The fixture student has not reported for weeks; an offline student can still be messaged.
  await startConversationFromTile(page);
  await page.getByTestId('chat-thread').getByText('Ada Student', { exact: true }).waitFor();
  assert.equal(await page.getByTestId('chat-thread-clear').count(), 0, 'An empty thread has nothing to clear');
  assert.equal(await page.getByTestId('chat-thread-menu').count(), 0, 'An empty thread has no chat to end');
  assert.equal(await page.getByTestId('chat-ack').count(), 0, '"Got it" waits until the student has written');
  for (const answer of ['yes', 'one-moment', 'not-now']) {
    assert.equal(await page.getByTestId(`chat-canned-${answer}`).count(), 0, `"${answer}" answers a student, so it is no opener`);
  }
  await page.getByTestId('chat-canned-come-see-me').waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'chat-composer-input');
  assert.equal(await replyInput(page).getAttribute('aria-label'), 'Message Ada Student', 'Focus lands in a box named for its recipient');
  const reply = storedChatMessage({ id: CHAT_REPLY_ID, senderId: ADMIN_ID, senderType: 'teacher', content: FIRST_MESSAGE_TEXT, deliveryStatus: 'sent' });
  fixture.setReplyResponder(async () => ({ message: reply, queued: true }));
  await page.keyboard.type(FIRST_MESSAGE_TEXT);
  const posted = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/teacher/reply'
  );
  await page.keyboard.press('Enter');
  await threadText(page, FIRST_MESSAGE_TEXT).waitFor();
  // The optimistic message can appear before the request reaches the fixture.
  assert.ok((await posted).ok());
  const replies = fixture.mutations.filter(mutation => mutation.pathname === '/api/teacher/reply');
  assert.equal(replies.length, 1, 'Exactly one message is posted');
  assert.equal(replies[0].body.studentId, STUDENT_ID);
  assert.equal(replies[0].body.message, FIRST_MESSAGE_TEXT);
  assert.equal(replies[0].body.sessionId, OWN_SESSION_ID);
  await page.getByTestId(`chat-conversation-${STUDENT_ID}`).getByText('Ada Student', { exact: true }).waitFor();
  // The open thread is now the derived conversation, not the empty one the
  // roster named: it still carries the student's name, never Unknown.
  assert.equal(await page.getByTestId('chat-thread').getByText('Unknown', { exact: true }).count(), 0, 'A thread the teacher started is never Unknown');
  assert.equal(await replyInput(page).getAttribute('aria-label'), 'Message Ada Student');
  await page.getByTestId('chat-thread-clear').waitFor();
  await page.getByText('Message sent', { exact: true }).first().waitFor();
  await page.getByText('Waiting for the device to confirm.', { exact: true }).first().waitFor();
  // A sent message clears the draft once the POST settles.
  await page.waitForFunction(() => document.querySelector('[data-testid="chat-composer-input"]')?.value === '');
  // Once the student writes back, the box replies and every quick reply fits.
  await harness.sendWebSocketMessage(studentChatEvent(storedChatMessage()));
  await page.getByTestId('chat-ack').waitFor();
  await page.getByTestId('chat-canned-yes').waitFor();
  assert.equal(await replyInput(page).getAttribute('aria-label'), 'Reply to Ada Student');
  assert.deepEqual(harness.pageErrors, []);
});

test('chat start: a refused message says why in plain words and keeps the draft', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context, { openPanel: false });
  const { page, harness } = fixture;
  await startConversationFromTile(page);
  fixture.setReplyResponder(async () => ({ status: 409, body: { error: 'Student classroom authority changed', code: 'chat_authority_stale' } }));
  await replyInput(page).fill(FIRST_MESSAGE_TEXT);
  await replyInput(page).press('Enter');
  await page.getByText('Ada Student is with another teacher right now.', { exact: true }).waitFor();
  await page.getByText('Message not sent', { exact: true }).first().waitFor();
  await page.locator('[data-testid="chat-composer-input"]:not([disabled])').waitFor();
  assert.equal(await replyInput(page).inputValue(), FIRST_MESSAGE_TEXT, 'The draft survives a refusal');
  assert.equal(await page.getByText('Request failed with status code 409', { exact: true }).count(), 0, 'No transport jargon');
  // A codeless 404 is either an ended class or a student off the roster.
  fixture.setReplyResponder(async () => ({ status: 404, body: { error: 'Session not found' } }));
  await replyInput(page).press('Enter');
  await page.getByText('Ada Student isn’t in this class, or the class has ended. Refresh the page to check.', { exact: true }).waitFor();
  await page.locator('[data-testid="chat-composer-input"]:not([disabled])').waitFor();
  assert.equal(await replyInput(page).inputValue(), FIRST_MESSAGE_TEXT);
  assert.equal(fixture.mutations.filter(mutation => mutation.pathname === '/api/teacher/reply').length, 2, 'One POST per send, never a retry');
  assert.equal(await page.getByTestId('chat-thread-empty').count(), 1, 'Nothing refused lands in the thread');
  assert.deepEqual(harness.pageErrors, []);
});

test('chat start: a message to a signed-out student waits until they sign in, then reads Delivered', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context, {
    openPanel: false, students: [student({ loginState: 'not_logged_in', isLoggedIn: false, status: 'offline' })],
  });
  const { page, harness } = fixture;
  await startConversationFromTile(page);
  // Before anything is sent, the thread note explains the wait: signing in, not a reconnect.
  const note = page.getByTestId('chat-thread-offline-note');
  await note.getByText('Messages wait until the student signs in during this class.', { exact: true }).waitFor();
  assert.equal(await page.getByTestId(`chat-conversation-${STUDENT_ID}`).evaluate(node => node.textContent.replace(/\s+/g, ' ').trim()),
    'Ada Student, Not signed in', 'The roster row says so too');
  const reply = storedChatMessage({ id: CHAT_REPLY_ID, senderId: ADMIN_ID, senderType: 'teacher', content: FIRST_MESSAGE_TEXT, deliveryStatus: 'sent' });
  fixture.setReplyResponder(async () => ({ message: reply, queued: true }));
  await replyInput(page).fill(FIRST_MESSAGE_TEXT);
  await replyInput(page).press('Enter');
  const status = page.getByTestId(`chat-delivery-${CHAT_REPLY_ID}`);
  await status.getByText('Waits until Ada Student signs in', { exact: true }).waitFor();
  // One clear message: once the bubble says it waits, the note does not repeat it.
  await note.waitFor({ state: 'detached' });
  await page.getByText('It waits until Ada Student signs in.', { exact: true }).first().waitFor();
  await harness.sendWebSocketMessage({
    type: 'chat-message-delivery', schoolId: SCHOOL_ID, sessionId: OWN_SESSION_ID, messageId: CHAT_REPLY_ID, studentId: STUDENT_ID, deliveryStatus: 'delivered',
  });
  await status.getByText('Delivered', { exact: true }).waitFor();
  assert.deepEqual(harness.pageErrors, []);
});

test('chat start: with messaging turned off for the class or the school a tile offers no Message, and its unread badge still opens the thread to read', { timeout: 60_000 }, async context => {
  // The default fixture settings carry no school switch, so the other chat-start
  // tests already cover Message with schoolStudentMessagingEnabled missing.
  let switches = { sessionStudentMessagingEnabled: false };
  // Ben has no thread: his roster row exists only while a conversation can start.
  const ben = student({ studentId: SECOND_STUDENT_ID, studentName: 'Ben Student', studentEmail: 'ben@example.edu', realtimeBinding: 'binding-b' });
  const fixture = await chatBrowserFixture(context, {
    openPanel: false, students: [student(), ben],
    beforeGoto: page => page.route('**/api/settings', route => route.fulfill({ json: { settings: {
      activeSessionId: OWN_SESSION_ID, handRaisingEnabled: true, studentMessagingEnabled: true,
      sessionFabRevision: 1, blockedDomains: [], ...switches,
    } } })),
  });
  const { page, harness } = fixture;
  await openChatPanel(page);
  await page.getByTestId('chat-off-banner').waitFor();
  // No roster to start from: the list holds existing threads only.
  await page.getByTestId('chat-empty').getByText('No messages from students', { exact: true }).waitFor();
  assert.equal(await page.getByTestId(`chat-conversation-${STUDENT_ID}`).count(), 0, 'No roster rows while messaging is off');
  await page.keyboard.press('Escape');
  await page.getByTestId('chat-drawer').waitFor({ state: 'hidden' });
  assert.equal(await page.getByTestId(`button-message-student-${STUDENT_ID}`).count(), 0, 'No new conversation while messaging is off');
  // Live delivery follows durable persistence; hard-off now refreshes that history.
  fixture.setMessages([storedChatMessage()]);
  await harness.sendWebSocketMessage(studentChatEvent(storedChatMessage()));
  const badge = page.getByTestId(`chat-unread-${STUDENT_ID}`);
  await badge.getByText('1', { exact: true }).waitFor();
  assert.equal(await page.getByTestId(`button-message-student-${STUDENT_ID}`).count(), 0, 'Unread messages open through the badge; the tile still starts nothing');
  await badge.click();
  await threadText(page, CHAT_MESSAGE_TEXT).waitFor();
  assert.equal(await replyInput(page).isDisabled(), true, 'The thread opens to read, but the reply box stays off');
  assert.equal(await threadListed(page).count(), 1, 'The existing thread is listed');
  assert.equal(await page.getByTestId(`chat-conversation-${SECOND_STUDENT_ID}`).count(), 0, 'Nobody without a thread is listed');
  switches = { sessionStudentMessagingEnabled: true, schoolStudentMessagingEnabled: true };
  await fixture.refetch('/api/settings');
  await page.getByTestId(`button-message-student-${STUDENT_ID}`).waitFor();
  await page.locator('[data-testid="chat-composer-input"]:not([disabled])').waitFor();
  // Back on, the list is the whole class roster again.
  await page.getByRole('list', { name: 'Class roster', exact: true }).getByTestId(`chat-conversation-${SECOND_STUDENT_ID}`).waitFor();
  // The school-wide switch outranks the class switch: a class session's reply
  // route checks it authoritatively, and the private device channel closes.
  switches = { studentMessagingEnabled: false, sessionStudentMessagingEnabled: true, schoolStudentMessagingEnabled: false };
  await fixture.refetch('/api/settings');
  await page.getByTestId(`button-message-student-${STUDENT_ID}`).waitFor({ state: 'detached' });
  // As with the class switch, the roster goes: existing threads stay listed, to read.
  await page.getByTestId(`chat-conversation-${SECOND_STUDENT_ID}`).waitFor({ state: 'detached' });
  await page.getByRole('list', { name: 'Conversations', exact: true }).getByTestId(`chat-conversation-${STUDENT_ID}`).waitFor();
  // That thread was read, so a new message brings the badge back: the tile's
  // own gate, not a missing badge, must keep Message away.
  await page.keyboard.press('Escape');
  await page.getByTestId('chat-drawer').waitFor({ state: 'hidden' });
  const unread = storedChatMessage({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', content: 'Synthetic question while school messaging is off' });
  await harness.sendWebSocketMessage(studentChatEvent(unread));
  await badge.getByText('1', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-testid^="button-message-student-"]').count(), 0, 'No tile offers Message while the school switch is off');
  await badge.click();
  await threadText(page, unread.content).waitFor();
  await page.getByTestId('chat-school-off-banner')
    .getByText('Messaging is turned off for your school. Students do not see a chat.', { exact: true }).waitFor();
  assert.equal(await replyInput(page).isDisabled(), true, 'The thread opens to read, but the reply box is off');
  assert.equal(await page.getByTestId('chat-messaging-switch').count(), 0, 'Nothing to pause while nothing can be sent');
  // A new thread is listed to read, and nothing "needs reply" that cannot be sent.
  const benRow = storedChatMessage({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', studentId: SECOND_STUDENT_ID, content: 'Synthetic second student question' });
  await harness.sendWebSocketMessage({ ...studentChatEvent(benRow), data: { ...studentChatEvent(benRow).data, studentName: 'Ben Student', studentEmail: 'ben@example.edu' } });
  await expectRowUnread(page, 1, SECOND_STUDENT_ID);
  assert.equal(await page.getByTestId('chat-need-reply').count(), 0, 'No "need reply" while the school keeps messaging off');
  await page.getByTestId('chat-drawer-menu').click();
  await page.getByTestId('chat-channel-toggle').getByText('Turn off messaging for this class', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByTestId('chat-channel-toggle').waitFor({ state: 'detached' });
  // With both switches off, the school banner stands in for the class banner.
  switches = { studentMessagingEnabled: false, sessionStudentMessagingEnabled: false, schoolStudentMessagingEnabled: false };
  await fixture.refetch('/api/settings');
  await page.getByTestId('chat-drawer-menu').click();
  await page.getByTestId('chat-channel-toggle').getByText('Turn on messaging for this class', { exact: true }).waitFor();
  assert.equal(await page.getByTestId('chat-school-off-banner').count(), 1);
  assert.equal(await page.getByTestId('chat-off-banner').count(), 0, 'One banner: the school switch outranks the class switch');
  // Turning the class switch back on cannot open a chat the school keeps off.
  await page.route(`**/api/classpilot/teaching-sessions/${OWN_SESSION_ID}/settings`, route => route.fulfill({ json: {
    settings: { sessionId: OWN_SESSION_ID, supervisionContextId: null, chatEnabled: true, raiseHandEnabled: true, chatPaused: false, lifecycleRevision: 2 },
    state: { teachingSessionId: OWN_SESSION_ID, messagingEnabled: false, handRaisingEnabled: true, messagesPaused: false, pauseReason: null, lifecycleRevision: 2 },
  } }));
  switches = { studentMessagingEnabled: false, sessionStudentMessagingEnabled: true, schoolStudentMessagingEnabled: false };
  await page.getByTestId('chat-channel-toggle').click();
  await page.getByText('Students still see no chat while messaging is turned off for your school.', { exact: true }).waitFor();
  assert.equal(await page.getByText('Students can now send messages', { exact: true }).count(), 0);
  assert.equal(await page.getByRole('list', { name: 'Class roster', exact: true }).count(), 0, 'Nor does the roster come back');
  assert.equal(fixture.mutations.filter(mutation => mutation.pathname === '/api/teacher/reply').length, 0);
  assert.deepEqual(harness.pageErrors, []);
});

test('chat start: each open request focuses the reply box once, so a reply box that appears later never takes focus for it', { timeout: 60_000 }, async context => {
  const [ada, cy] = rosterClass();
  const fixture = await chatBrowserFixture(context, { openPanel: false, students: [ada, cy] });
  const { page, harness } = fixture;
  await startConversationFromTile(page);
  await waitForFocus(page, 'chat-composer-input');
  // Clearing the thread unmounts its reply box. Choosing the student on the
  // roster is a new request, so the new reply box takes focus.
  await harness.sendWebSocketMessage(studentChatEvent(storedChatMessage()));
  await threadText(page, CHAT_MESSAGE_TEXT).waitFor();
  await page.getByTestId('chat-thread-clear').click();
  await expectThreadGone(page);
  const next = storedChatMessage({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', content: 'Synthetic question after clearing' });
  await harness.sendWebSocketMessage(studentChatEvent(next));
  await page.getByTestId(`chat-conversation-${STUDENT_ID}`).click();
  await threadText(page, next.content).waitFor();
  await waitForFocus(page, 'chat-composer-input');
  // A read-only thread (Cy is with another staff member) spends its request
  // with no reply box. When Cy is back in this class the reply box appears,
  // and focus stays where the teacher put it.
  const cyRow = storedChatMessage({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', studentId: THIRD_STUDENT_ID, content: 'Synthetic question before coverage' });
  await harness.sendWebSocketMessage(studentChatEvent(cyRow));
  await page.getByTestId(`chat-conversation-${THIRD_STUDENT_ID}`).click();
  await page.getByTestId('chat-thread-read-only').waitFor();
  await page.getByTestId('chat-roster-find').focus();
  fixture.aggregate.setScopedResponse(success([ada, student({ ...cy, supervisionState: undefined, supervisionContext: undefined })]));
  await fixture.refetch('/api/students-aggregated');
  await page.getByTestId('chat-thread-read-only').waitFor({ state: 'detached' });
  await replyInput(page).waitFor();
  await afterFrames(page);
  assert.equal(await focusedTestId(page), 'chat-roster-find', 'The spent request does not pull focus into the new reply box');
  // A new tile request focuses the reply box again.
  await page.getByTestId(`button-message-student-${STUDENT_ID}`).click();
  await waitForFocus(page, 'chat-composer-input');
  assert.equal(await page.getByTestId('chat-thread').getAttribute('data-student-id'), STUDENT_ID);
  assert.deepEqual(harness.pageErrors, []);
});

test('chat start: while the class chat is unavailable a tile offers no Message, and an open empty thread closes', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context, { openPanel: false });
  const { page, harness } = fixture;
  await startConversationFromTile(page);
  fixture.setHistoryResponder(async () => ({ status: 403, body: { error: 'Access denied' } }));
  await fixture.refetch('/api/teacher/messages');
  await chatHistorySettled(page);
  await page.getByTestId(`button-message-student-${STUDENT_ID}`).waitFor({ state: 'detached' });
  await page.getByTestId('chat-thread').waitFor({ state: 'detached' });
  await page.getByTestId('chat-no-selection').waitFor();
  assert.equal(await replyInput(page).count(), 0, 'No reply box is offered when nothing can be sent');
  // Nor a roster to start from: both panes say why instead.
  await page.getByTestId('chat-empty').getByText('Conversations aren’t available in this class right now.', { exact: true }).waitFor();
  assert.equal(await page.getByTestId('chat-no-selection').innerText(), 'Conversations aren’t available in this class right now.');
  assert.equal(await page.getByTestId(`chat-conversation-${STUDENT_ID}`).count(), 0);
  assert.equal(fixture.mutations.filter(mutation => mutation.pathname === '/api/teacher/reply').length, 0);
  assert.deepEqual(harness.pageErrors, []);
});

test('chat trust signals: Sent, Delivered, Seen never regress on a stray delivered or a history re-read', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  await harness.sendWebSocketMessage(studentChatEvent(storedChatMessage()));
  // The roster row is there before anyone writes: wait for the message, so this is a reply.
  await expectRowUnread(page, 1);
  await selectConversation(page);
  await replyInput(page).fill(CHAT_REPLY_TEXT);
  await replyInput(page).press('Enter');
  const status = page.getByTestId(`chat-delivery-${CHAT_REPLY_ID}`);
  await status.getByText('Sending', { exact: true }).waitFor();
  const delivery = (deliveryStatus, extra = {}) => harness.sendWebSocketMessage({
    type: 'chat-message-delivery', schoolId: SCHOOL_ID, sessionId: OWN_SESSION_ID, messageId: CHAT_REPLY_ID, studentId: STUDENT_ID, deliveryStatus, ...extra,
  });
  await delivery('delivered');
  await status.getByText('Delivered', { exact: true }).waitFor();
  await delivery('seen', { seenAt: new Date().toISOString() });
  await status.getByText('Seen', { exact: true }).waitFor();
  await delivery('delivered');
  await delivery('failed', { errorMessage: 'late failure' });
  await fixture.updateRoster();
  assert.equal(await status.innerText(), 'Seen', 'A stray delivered or a late failure never regresses seen');
  const reply = storedChatMessage({ id: CHAT_REPLY_ID, senderId: ADMIN_ID, senderType: 'teacher', content: CHAT_REPLY_TEXT, deliveryStatus: 'delivered' });
  fixture.setMessages([storedChatMessage(), reply]);
  await fixture.refetch('/api/teacher/messages');
  await chatHistorySettled(page);
  assert.equal(await status.innerText(), 'Seen', 'A history row that still says delivered cannot regress seen');
  const seenRow = { ...reply, deliveryStatus: 'seen', seenAt: new Date().toISOString() };
  fixture.setMessages([storedChatMessage(), seenRow]);
  await page.reload();
  await openChatPanel(page);
  await selectConversation(page);
  await status.getByText('Seen', { exact: true }).waitFor();
  assert.deepEqual(harness.pageErrors, []);
});

test('chat trust signals: the thread header shows device status and an offline note until the device reports again', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  await harness.sendWebSocketMessage(studentChatEvent(storedChatMessage()));
  await selectConversation(page);
  // The fixture student was last seen weeks ago: not current.
  await page.getByTestId('chat-thread-offline-note').waitFor();
  await page.getByTestId('chat-thread-status').waitFor();
  await fixture.updateRoster();
  await page.getByTestId('chat-thread-offline-note').waitFor({ state: 'hidden' });
  assert.match(await page.getByTestId('chat-thread-status').innerText(), /Online|Active|Signing in|On task|Idle/i);
  assert.deepEqual(harness.pageErrors, []);
});

test('chat device readiness: the thread and row say when the device has not joined the class or is still syncing chat controls', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  await harness.sendWebSocketMessage(studentChatEvent(storedChatMessage()));
  await selectConversation(page);
  // A current device with no classroom state is not under this class's control yet.
  await fixture.updateRoster();
  await page.getByTestId('chat-thread-offline-note').waitFor({ state: 'hidden' });
  const note = page.getByTestId('chat-thread-readiness-note');
  await note.waitFor();
  assert.equal(await note.getAttribute('data-kind'), 'not_in_class');
  const marker = page.getByTestId(`chat-conversation-readiness-${STUDENT_ID}`);
  await marker.waitFor();
  assert.equal(await marker.getAttribute('data-kind'), 'not_in_class');
  const frame = (revision, extra) => ({
    type: 'student-update', eventVersion: 2, schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID,
    studentId: STUDENT_ID, realtimeBinding: 'binding-a', revision, observedAtMs: Date.now() + revision,
    ...extra,
  });
  // The device reports this class as its controlling authority and has applied it.
  await harness.sendWebSocketMessage(frame(1000, {
    classroomState: { schemaVersion: 1, revision: 1, teachingSessionId: OWN_SESSION_ID, supervisionContextId: null },
    enforcementHealth: 'synced',
    fabSyncPending: false,
  }));
  await note.waitFor({ state: 'hidden' });
  await marker.waitFor({ state: 'hidden' });
  // The server re-sent the FAB state on the last heartbeat because the class-start push missed.
  await harness.sendWebSocketMessage(frame(1001, { fabSyncPending: true }));
  await note.waitFor();
  assert.equal(await note.getAttribute('data-kind'), 'fab_syncing');
  assert.match(await note.innerText(), /syncing to this device/);
  assert.equal(await marker.getAttribute('data-kind'), 'fab_syncing');
  await harness.sendWebSocketMessage(frame(1002, { fabSyncPending: false }));
  await note.waitFor({ state: 'hidden' });
  await marker.waitFor({ state: 'hidden' });
  // Another class owning the device is reported, never guessed from the switch.
  await harness.sendWebSocketMessage(frame(1003, {
    classroomState: { schemaVersion: 1, revision: 2, teachingSessionId: '99999999-9999-4999-8999-999999999999', supervisionContextId: null },
  }));
  await note.waitFor();
  assert.equal(await note.getAttribute('data-kind'), 'other_authority');
  assert.deepEqual(harness.pageErrors, []);
});

test('chat trust signals: opening a thread posts one read receipt and another tab\'s receipt reads a thread here', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  const row = storedChatMessage();
  await harness.sendWebSocketMessage(studentChatEvent(row));
  await expectChatUnread(page, 1);
  assert.equal(fixture.mutations.filter(mutation => mutation.pathname === '/api/teacher/messages/read').length, 0, 'Nothing is read until the teacher opens the thread');
  await selectConversation(page);
  await expectChatUnread(page, 0);
  await waitUntil(() => fixture.mutations.some(mutation => mutation.pathname === '/api/teacher/messages/read'), 'Opening the thread posts a read receipt');
  const receipts = fixture.mutations.filter(mutation => mutation.pathname === '/api/teacher/messages/read');
  assert.equal(receipts.length, 1);
  assert.deepEqual(receipts[0].body.messageIds, [row.id]);
  assert.equal(receipts[0].body.sessionId, OWN_SESSION_ID);
  const benRow = storedChatMessage({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', studentId: SECOND_STUDENT_ID, content: 'Synthetic second student question' });
  await harness.sendWebSocketMessage({ ...studentChatEvent(benRow), data: { ...studentChatEvent(benRow).data, studentName: 'Ben Student' } });
  await expectChatUnread(page, 1);
  await harness.sendWebSocketMessage({ type: 'chat-messages-read', schoolId: SCHOOL_ID, sessionId: OWN_SESSION_ID, messageIds: [benRow.id], readAt: new Date().toISOString(), readBy: ADMIN_ID });
  await expectChatUnread(page, 0);
  await fixture.updateRoster();
  assert.equal(receipts.length, fixture.mutations.filter(mutation => mutation.pathname === '/api/teacher/messages/read').length, 'A receipt from elsewhere is not re-posted');
  assert.deepEqual(harness.pageErrors, []);
});

test('chat trust signals: the Messages tab reads the scoped transcript read-only and says so when unavailable', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context, { openPanel: false });
  const { page, harness } = fixture;
  let transcriptStatus = 200;
  const transcriptReads = [];
  const rows = [storedChatMessage({ createdAt: '2026-09-18T14:00:00.000Z' }),
    storedChatMessage({ id: CHAT_REPLY_ID, senderId: ADMIN_ID, senderType: 'teacher', content: CHAT_REPLY_TEXT, deliveryStatus: 'seen', createdAt: '2026-09-18T14:01:00.000Z' })];
  await page.route(`**/api/classpilot/students/${STUDENT_ID}/messages*`, async route => {
    const url = new URL(route.request().url());
    transcriptReads.push({ query: Object.fromEntries(url.searchParams), schoolId: route.request().headers()['x-school-id'] });
    if (transcriptStatus !== 200) { await route.fulfill({ status: transcriptStatus, json: { error: 'Access denied' } }); return; }
    await route.fulfill({ json: { student: { id: STUDENT_ID }, messages: rows, nextCursor: null } });
  });
  await page.getByTestId(`button-student-details-${STUDENT_ID}`).click();
  await page.getByTestId('student-tabs').waitFor();
  await page.getByTestId('tab-messages').click();
  await page.getByTestId('student-transcript').waitFor();
  await page.getByTestId('student-transcript').getByText(CHAT_MESSAGE_TEXT, { exact: true }).waitFor();
  await page.getByTestId('student-transcript').getByTestId(`chat-delivery-${CHAT_REPLY_ID}`).getByText('Seen', { exact: true }).waitFor();
  assert.equal(await page.getByTestId('chat-composer').count(), 0, 'The transcript is read-only');
  assert.equal(transcriptReads.length, 1);
  assert.deepEqual(transcriptReads[0].query, { teachingSessionId: OWN_SESSION_ID }, 'The read is scoped to the class the viewer holds');
  assert.equal(transcriptReads[0].schoolId, SCHOOL_ID);
  await page.keyboard.press('Escape');
  await page.getByTestId('student-transcript').waitFor({ state: 'hidden' });
  transcriptStatus = 403;
  await page.evaluate(async () => {
    const { queryClient } = await import('/src/lib/queryClient.js');
    queryClient.removeQueries({ queryKey: ['/api/classpilot/students/messages'] });
  });
  await page.getByTestId(`button-student-details-${STUDENT_ID}`).click();
  await page.getByTestId('student-tabs').waitFor();
  await page.getByTestId('tab-messages').click();
  await page.getByTestId('student-transcript-unavailable').waitFor();
  assert.deepEqual(harness.pageErrors, []);
});

test('chat trust signals: the drawer pause switch writes chatPaused, a testing pause shows as locked with no settings request, and the school-wide switch turns a scheduled class\'s messaging off', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  await page.clock.install({ time: new Date('2026-09-15T13:11:30Z') });
  const row = student({ supervisionState: 'temporary_coverage',
    supervisionContext: { id: OWN_TESTING_CONTEXT_ID, type: 'testing', assignedStaffId: ADMIN_ID },
    capabilities: { scheduledClassroomV1: true, scopedAuthorityChecksV1: true },
    lastSeenAt: '2026-09-15T13:11:30Z', realtimeObservedAt: '2026-09-15T13:11:30Z',
  });
  const aggregate = aggregateController({ scoped: success([row]) });
  const harness = await configureDashboard(page, { aggregate, userRole: 'teacher', acknowledgeSessionSubscriptions: true,
    dashboardActivity: scheduledActivityResponse(scheduledTestingActivity({ studentCount: 1 }), { serverTime: '2026-09-15T13:11:30Z' }),
    coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] },
  });
  const settingsRequests = [];
  let stored = { supervisionContextId: OWN_TESTING_CONTEXT_ID, lifecycleRevision: 2, raiseHandEnabled: true, chatEnabled: true, chatPaused: false };
  let effective = { messagingEnabled: true, handRaisingEnabled: true, messagesPaused: false, pauseReason: null, lifecycleRevision: 2 };
  await page.route(`**/api/classpilot/supervision-contexts/${OWN_TESTING_CONTEXT_ID}/settings`, async route => {
    const request = route.request();
    if (request.method() === 'PATCH') {
      const body = request.postDataJSON();
      settingsRequests.push(body);
      stored = { ...stored, ...('chatPaused' in body ? { chatPaused: body.chatPaused } : {}), ...('chatEnabled' in body ? { chatEnabled: body.chatEnabled } : {}), lifecycleRevision: stored.lifecycleRevision + 1 };
      effective = { ...effective, messagesPaused: stored.chatPaused, pauseReason: stored.chatPaused ? 'teacher' : null, messagingEnabled: stored.chatEnabled && !stored.chatPaused, lifecycleRevision: stored.lifecycleRevision };
    }
    await route.fulfill({ json: { settings: stored, state: effective } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await openToolbarByKeyboard(page);
  await page.getByTestId('chat-open').getByText('Messages', { exact: true }).waitFor();
  await page.getByTestId('chat-open').click({ force: true });
  await page.getByTestId('chat-drawer').waitFor();
  await page.getByTestId('chat-pause-label').getByText('Messages: On', { exact: true }).waitFor();
  assert.equal(await page.getByTestId('chat-pause-banner').count(), 0);
  await page.getByTestId('chat-messaging-switch').click();
  await waitUntil(() => settingsRequests.length === 1, 'The switch writes the soft pause');
  assert.deepEqual(settingsRequests[0], { chatPaused: true, expectedRevision: 2 }, 'Pause never touches the hard channel switch');
  await page.getByTestId('chat-pause-banner').waitFor();
  assert.equal(await page.getByTestId('chat-pause-banner').getAttribute('data-pause-reason'), 'teacher');
  await page.getByTestId('chat-pause-label').getByText('Messages: Paused', { exact: true }).waitFor();
  assert.equal(await page.getByTestId('chat-messaging-switch').isDisabled(), false, 'A teacher pause can be resumed');
  // A pause leaves the roster as it was: the teacher can still start a conversation.
  assert.equal(await page.getByTestId(`chat-conversation-${STUDENT_ID}`).getAttribute('aria-disabled'), null);
  await page.getByTestId('chat-roster-find').waitFor();
  await page.keyboard.press('Escape');
  await openToolbarByKeyboard(page);
  await page.getByTestId('chat-open').getByText('Messages', { exact: true }).waitFor();
  await page.getByTestId('chat-open').click({ force: true });
  await page.getByTestId('chat-pause-banner').waitFor();
  // A testing block pauses on its own: the server reports the pause without chatPaused.
  stored = { ...stored, chatPaused: false, lifecycleRevision: 4 };
  effective = { ...effective, messagesPaused: true, pauseReason: 'testing', messagingEnabled: false, lifecycleRevision: 4 };
  await page.evaluate(async () => {
    const { queryClient } = await import('/src/lib/queryClient.js');
    await queryClient.invalidateQueries({ queryKey: ['/api/classpilot/activity-settings'] });
  });
  await page.getByTestId('chat-pause-label').getByText('Paused for testing', { exact: true }).waitFor();
  assert.equal(await page.getByTestId('chat-pause-banner').getAttribute('data-pause-reason'), 'testing');
  assert.equal(await page.getByTestId('chat-messaging-switch').isDisabled(), true, 'A testing pause is not the teacher\'s to lift');
  await page.getByTestId('chat-messaging-switch').click({ force: true });
  await page.waitForTimeout(300);
  assert.equal(settingsRequests.length, 1, 'A locked switch sends nothing');
  await page.getByTestId('chat-drawer-menu').click();
  await page.getByTestId('chat-channel-toggle').getByText('Turn off messaging for this class', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  // A scheduled class follows the school-wide switch too; its reply route
  // already refuses while that switch is off.
  await page.getByTestId(`button-message-student-${STUDENT_ID}`).waitFor();
  await page.route('**/api/settings', route => route.fulfill({ json: { settings: { blockedDomains: [], schoolStudentMessagingEnabled: false } } }));
  await page.evaluate(async () => {
    const { queryClient } = await import('/src/lib/queryClient.js');
    await queryClient.invalidateQueries({ queryKey: ['/api/settings'] });
  });
  await page.getByTestId('chat-school-off-banner').waitFor();
  await page.getByTestId(`button-message-student-${STUDENT_ID}`).waitFor({ state: 'detached' });
  assert.equal(await page.getByTestId('chat-messaging-switch').count(), 0, 'Nothing to pause while the school keeps messaging off');
  assert.equal(await page.getByTestId('chat-pause-banner').count(), 0);
  // Unlike a pause, the school switch takes the roster away: no thread exists to read.
  await page.getByTestId(`chat-conversation-${STUDENT_ID}`).waitFor({ state: 'detached' });
  await page.getByTestId('chat-empty').getByText('No messages from students', { exact: true }).waitFor();
  assert.deepEqual(harness.pageErrors, []);
});

async function openToolbarByKeyboard(page) {
  // Toasts stack over the toolbar corner, so drive it from the keyboard.
  await page.getByRole('button', { name: 'Class tools', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('chat-open').waitFor();
}

async function chatHistorySettled(page) {
  await page.waitForFunction(async () => {
    const { queryClient } = await import('/src/lib/queryClient.js');
    return queryClient.isFetching({ queryKey: ['/api/teacher/messages'] }) === 0;
  });
}

test('chat recovery: an older in-flight history cannot erase realtime messages, replies, or delivered acknowledgements', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  let finishHistory;
  const heldHistory = new Promise(resolve => { finishHistory = resolve; });
  context.after(() => finishHistory());
  fixture.setHistoryResponder(async () => { await heldHistory; return { messages: [] }; });
  const previousReads = fixture.reads.length;
  await fixture.refetch('/api/teacher/messages', false);
  await waitUntil(() => fixture.reads.length > previousReads, 'The older history request must start before the live message');
  const row = storedChatMessage();
  await harness.sendWebSocketMessage(studentChatEvent(row));
  await expectRowUnread(page, 1);
  await selectConversation(page);
  await replyInput(page).fill(CHAT_REPLY_TEXT);
  await replyInput(page).press('Enter');
  await threadText(page, CHAT_REPLY_TEXT).waitFor();
  await page.getByText('Sending', { exact: true }).waitFor();
  await harness.sendWebSocketMessage({
    type: 'chat-message-delivery', schoolId: SCHOOL_ID, sessionId: OWN_SESSION_ID,
    messageId: CHAT_REPLY_ID, studentId: STUDENT_ID, deliveryStatus: 'delivered',
  });
  await page.getByText('Delivered', { exact: true }).waitFor();
  finishHistory();
  await chatHistorySettled(page);
  await fixture.updateRoster();
  assert.equal(await threadText(page, CHAT_MESSAGE_TEXT).count(), 1);
  assert.equal(await threadText(page, CHAT_REPLY_TEXT).count(), 1);
  await page.getByText('Delivered', { exact: true }).waitFor();
  await expectChatUnread(page, 0, 'The open thread was read; a stale history cannot flag it unread again');
  assert.equal(fixture.mutations.filter(row => row.pathname === '/api/teacher/reply').length, 1, 'History refreshes must never replay the teacher reply POST');
  assert.deepEqual(harness.pageErrors, []);
});

test('chat recovery: closing a thread survives stale history, duplicate events and a pending reply while a new message can reopen it', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  const row = storedChatMessage();
  await harness.sendWebSocketMessage(studentChatEvent(row));
  await expectRowUnread(page, 1);
  await selectConversation(page);
  let finishReply;
  const heldReply = new Promise(resolve => { finishReply = resolve; });
  context.after(() => finishReply());
  const reply = storedChatMessage({ id: CHAT_REPLY_ID, senderId: ADMIN_ID, senderType: 'teacher', content: CHAT_REPLY_TEXT, deliveryStatus: 'sent' });
  fixture.setReplyResponder(async () => { await heldReply; return { message: reply, queued: true }; });
  await replyInput(page).fill(CHAT_REPLY_TEXT);
  await replyInput(page).press('Enter');
  await waitUntil(() => fixture.mutations.some(row => row.pathname === '/api/teacher/reply'), 'The reply POST must be pending before close');
  await endChat(page);
  await expectThreadGone(page);
  fixture.setMessages([row, reply]);
  await fixture.refetch('/api/teacher/messages');
  await harness.sendWebSocketMessage(studentChatEvent(row));
  await fixture.updateRoster();
  assert.equal(await threadListed(page).count(), 0, 'Stale history and a duplicate event cannot reopen a closed thread');
  const replyResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/teacher/reply');
  finishReply();
  await replyResponse;
  const newRow = storedChatMessage({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', content: 'A new synthetic question after close' });
  await harness.sendWebSocketMessage(studentChatEvent(newRow));
  await expectRowUnread(page, 1);
  await fixture.updateRoster();
  await expectChatUnread(page, 1);
  assert.equal(fixture.mutations.filter(row => row.pathname === '/api/teacher/close-chat').length, 1);
  assert.equal(fixture.mutations.filter(row => row.pathname === '/api/teacher/reply').length, 1);
  // Reopened, the thread holds only the new question.
  await selectConversation(page);
  await threadText(page, newRow.content).waitFor();
  assert.equal(await threadText(page, CHAT_MESSAGE_TEXT).count(), 0, 'Closing must keep the old student item hidden');
  assert.equal(await threadText(page, CHAT_REPLY_TEXT).count(), 0, 'A reply submitted before close cannot reappear in a newly opened thread');
  assert.deepEqual(harness.pageErrors, []);
});

test('chat recovery: session changes fence old history and realtime data', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  const row = storedChatMessage();
  await harness.sendWebSocketMessage(studentChatEvent(row));
  await expectRowUnread(page, 1);
  let finishOldHistory;
  const heldHistory = new Promise(resolve => { finishOldHistory = resolve; });
  context.after(() => finishOldHistory());
  fixture.setHistoryResponder(async request => {
    if (new URL(request.url()).searchParams.get('sessionId') === OWN_SESSION_ID) {
      await heldHistory;
      return { messages: [row] };
    }
    return { messages: [] };
  });
  const previousReads = fixture.reads.length;
  await fixture.refetch('/api/teacher/messages', false);
  await waitUntil(() => fixture.reads.length > previousReads, 'The original session read is in flight');
  const replacement = teachingSession({ id: OBSERVED_SESSION_ID });
  harness.setActiveSession(replacement);
  harness.setAllSessions([replacement]);
  await fixture.refetch('/api/sessions/active');
  await waitUntil(() => fixture.reads.some(read => read.sessionId === OBSERVED_SESSION_ID), 'The replacement session starts its own history read');
  await openChatPanel(page);
  finishOldHistory();
  await chatHistorySettled(page);
  await harness.sendWebSocketMessage(studentChatEvent(row));
  assert.equal(await threadListed(page).count(), 0, 'A superseded session cannot retain or restore message content');
  const replacementRow = storedChatMessage({ id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', sessionId: OBSERVED_SESSION_ID, content: 'Synthetic replacement classroom reply' });
  await harness.sendWebSocketMessage(studentChatEvent(replacementRow));
  await expectRowUnread(page, 1);
  await selectConversation(page);
  await threadText(page, replacementRow.content).waitFor();
  assert.equal(await threadText(page, CHAT_MESSAGE_TEXT).count(), 0, 'The replacement thread holds only its own classroom');
  assert.deepEqual(harness.pageErrors, []);
});

test('chat recovery: a global authorization denial clears and latches chat until an authoritative scope change', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  const row = storedChatMessage();
  await harness.sendWebSocketMessage(studentChatEvent(row));
  await expectRowUnread(page, 1);
  fixture.setHistoryResponder(async () => ({ status: 403, body: { error: 'Access denied' } }));
  await fixture.refetch('/api/teacher/messages');
  await chatHistorySettled(page);
  // Denied: the thread is gone, and so is the roster that would start a new one.
  const unavailable = page.getByTestId('chat-empty').getByText('Conversations aren’t available in this class right now.', { exact: true });
  await unavailable.waitFor();
  assert.equal(await threadListed(page).count(), 0);
  fixture.setHistoryResponder(null);
  fixture.setMessages([row]);
  const readsAfterDenial = fixture.reads.length;
  await harness.sendWebSocketMessage(studentChatEvent(row));
  await fixture.updateRoster();
  await fixture.refetch('/api/teacher/messages');
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await threadListed(page).count(), 0);
  assert.equal(await unavailable.isVisible(), true, 'The denial stays latched');
  assert.equal(fixture.reads.length, readsAfterDenial, 'Cache invalidation and browser events do not re-arm denied authority');
  const replacement = teachingSession({ id: OBSERVED_SESSION_ID });
  const replacementRow = storedChatMessage({ sessionId: OBSERVED_SESSION_ID });
  fixture.setMessages([replacementRow]);
  harness.setActiveSession(replacement);
  harness.setAllSessions([replacement]);
  await fixture.refetch('/api/sessions/active');
  await waitUntil(() => fixture.reads.some(read => read.sessionId === OBSERVED_SESSION_ID), 'New authoritative session re-arms its history read');
  await openChatPanel(page);
  await threadListed(page).waitFor();
  await selectConversation(page);
  await threadText(page, CHAT_MESSAGE_TEXT).waitFor();
  assert.deepEqual(harness.pageErrors, []);
});

test('chat recovery: a fast browser clock cannot hide a new reply recovered from server history after close', { timeout: 60_000 }, async context => {
  const serverNow = Date.now();
  const fixture = await chatBrowserFixture(context, { clockTime: serverNow + 5 * 60_000 });
  const { page, harness } = fixture;
  const oldRow = storedChatMessage({ createdAt: new Date(serverNow).toISOString() });
  await harness.sendWebSocketMessage(studentChatEvent(oldRow));
  await expectRowUnread(page, 1);
  await endChat(page);
  await expectThreadGone(page);
  const missedRow = storedChatMessage({
    id: 'abababab-abab-4bab-8bab-abababababab', content: 'Synthetic reply missed during disconnect',
    createdAt: new Date(serverNow + 60_000).toISOString(),
  });
  assert.ok(Date.parse(missedRow.createdAt) < await page.evaluate(() => Date.now()), 'The server-created row is older than the browser clock, but was sent after close');
  fixture.setMessages([oldRow, missedRow]);
  // No student-message event delivers this row. Only a fresh server snapshot
  // can recover it, independently of the browser's wall-clock skew.
  await fixture.refetch('/api/teacher/messages');
  await threadListed(page).waitFor();
  await selectConversation(page);
  await threadText(page, missedRow.content).waitFor();
  assert.equal(await threadText(page, CHAT_MESSAGE_TEXT).count(), 0);
  const previousReads = fixture.reads.length;
  await harness.disconnectWebSocket();
  await harness.authenticateWebSocket();
  await waitUntil(() => fixture.reads.length > previousReads, 'Reconnect reconciles server history after close');
  await chatHistorySettled(page);
  assert.equal(await threadText(page, missedRow.content).count(), 1);
  assert.equal(await threadText(page, CHAT_MESSAGE_TEXT).count(), 0);
  assert.deepEqual(harness.pageErrors, []);
});

test('chat recovery: reconnect fetches history newer than an empty request begun before disconnect', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context);
  const { page, harness } = fixture;
  let finishOldHistory;
  const heldHistory = new Promise(resolve => { finishOldHistory = resolve; });
  context.after(() => finishOldHistory());
  let snapshotCount = 0;
  const offlineRow = storedChatMessage({ content: 'Synthetic student reply committed while offline' });
  fixture.setHistoryResponder(async () => {
    snapshotCount += 1;
    if (snapshotCount === 1) {
      await heldHistory;
      return { messages: [] };
    }
    return { messages: [offlineRow] };
  });
  await fixture.refetch('/api/teacher/messages', false);
  await waitUntil(() => snapshotCount === 1, 'The old empty snapshot starts before disconnect');
  const connectionsBefore = harness.websocketConnections.length;
  await harness.disconnectWebSocket();
  // The student reply is now in canonical history, but no WebSocket message
  // delivers it to this disconnected teacher.
  await harness.authenticateWebSocket();
  assert.ok(harness.websocketConnections.length > connectionsBefore, 'Authentication must occur on a new socket');
  assert.ok(harness.websocketConnections.at(-1).authenticationRequests > 0);
  assert.equal(harness.websocketConnections.at(-1).authenticationResponses,
    harness.websocketConnections.at(-1).authenticationRequests);
  finishOldHistory();
  try {
    await waitUntil(() => snapshotCount >= 2, 'Reconnect must start a fresh history GET instead of joining the pre-disconnect snapshot');
  } catch (error) {
    const queryState = await page.evaluate(async () => {
      const { queryClient } = await import('/src/lib/queryClient.js');
      return queryClient.getQueryCache().findAll({ queryKey: ['/api/teacher/messages'] }).map(query => ({
        status: query.state.status, fetchStatus: query.state.fetchStatus, active: query.isActive(),
        responseRows: query.state.data?.messages?.length,
      }));
    });
    assert.fail(`${error.message}: ${JSON.stringify({ sockets: harness.websocketConnections, console: fixture.socketConsole, queryState, pageErrors: harness.pageErrors })}`);
  }
  await chatHistorySettled(page);
  await threadListed(page).waitFor();
  assert.deepEqual(fixture.mutations, [], 'Recovery only reads history; no message is resent');
  await selectConversation(page);
  await threadText(page, offlineRow.content).waitFor();
  assert.equal(await threadText(page, offlineRow.content).count(), 1);
  assert.deepEqual(harness.pageErrors, []);
});

async function assignedTestingBrowser(context, options = {}) {
  const vite = await createServer({ cacheDir: DASHBOARD_CACHE, root: APP_ROOT, logLevel: 'error', server: { host: '127.0.0.1', port: 0 }, ...options });
  await vite.listen();
  let browser;
  context.after(async () => { await browser?.close(); await vite.close(); });
  browser = await chromium.launch({ headless: true });
  return { browser, baseURL: `http://127.0.0.1:${vite.httpServer.address().port}` };
}

async function focusBrowserFixture(context, overrides = {}, options = {}, extraStudents = []) {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: new Date('2026-08-25T13:01:00Z') });
  const row = student({ clientProtocolVersion: 3, tabSnapshotRevision: 7,
    acceptedCapabilities: { scopedAuthorityChecksV1: true, focusTabV1: true, closeTabsExactV2: true, screenOnlyUnlockV1: true },
    activeTabRef: 'opaque-first', activeTabUrl: 'https://lesson.example.edu/same',
    allOpenTabs: [{ tabRef: 'opaque-first', url: 'https://lesson.example.edu/same', title: 'First duplicate' },
      { tabRef: 'opaque-second', url: 'https://lesson.example.edu/same', title: 'Second duplicate' }], ...overrides });
  const aggregate = aggregateController({ scoped: success([row, ...extraStudents]) });
  const live = teachingSession();
  const harness = await configureDashboard(page, { aggregate, userRole: 'teacher', activeSession: live,
    allSessions: [live], acknowledgeSessionSubscriptions: true,
    flightPathResponse: { flightPaths: [], features: { studentClassroomAccess: true } }, ...options });
  const posts = [];
  await page.route('**/api/commands', async route => {
    const body = route.request().postDataJSON(); posts.push(body);
    await route.fulfill({ json: { command: { id: `focus-${posts.length}`, ...body, schoolId: SCHOOL_ID,
      targets: body.targetStudentIds.map(studentId => ({ studentId, status: 'received' })) } } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await harness.authenticateWebSocket();
  await page.getByTestId(`button-manage-tabs-${STUDENT_ID}`).click();
  await page.getByTestId('dialog-tabs').waitFor();
  return { page, harness, aggregate, row, posts };
}

async function refreshFocusStudent(fixture, row) {
  fixture.aggregate.setScopedResponse(success([row]));
  await fixture.page.evaluate(async () => {
    const { queryClient } = await import('/src/lib/queryClient.js');
    await queryClient.refetchQueries({ queryKey: ['/api/students-aggregated'] });
  });
}


test('website Focus previews the students on each site before restricting their current websites', { timeout: 60_000 }, async context => {
  const classroom = 'https://classroom.google.com/c/lesson';
  const elsewhere = student({ studentId: SIGNED_OUT_STUDENT_ID, studentName: 'Finch Student',
    activeTabUrl: 'https://nextgensms.optionc.com/grades?private=detail' });
  const { page, posts, harness } = await focusBrowserFixture(context, { activeTabUrl: classroom }, {}, [elsewhere]);
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId('button-select-all-students').click();
  await page.getByTestId('button-lock-screen').click();
  const review = page.getByTestId('classroom-site-review');
  await review.getByText('Finch Student', { exact: true }).waitFor();
  assert.match(await review.innerText(), /Google Classroom/);
  assert.match(await review.innerText(), /OptionC/);
  assert.doesNotMatch(await review.innerText(), /private=detail/);
  assert.equal(posts.length, 0);
  await page.getByTestId('button-confirm-lock-screen').click();
  await waitUntil(() => posts.length === 1, 'Set Focus sends the reviewed current website command');
  assert.deepEqual(posts[0], { teachingSessionId: OWN_SESSION_ID, targetScope: 'students',
    targetStudentIds: [STUDENT_ID, SIGNED_OUT_STUDENT_ID], commandType: 'lock-screen',
    commandPayload: { url: 'CURRENT_URL' } });
  assert.deepEqual(harness.pageErrors, []);
});

test('website Focus asks again when an available student changes websites', { timeout: 60_000 }, async context => {
  const fixture = await focusBrowserFixture(context, { activeTabUrl: 'https://classroom.google.com/c/lesson' });
  const { page, posts, row } = fixture;
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await page.getByTestId('button-lock-screen').click();
  const dialog = page.getByTestId('dialog-lock-screen');
  const review = dialog.getByTestId('classroom-site-review');
  await review.getByText('Google Classroom (1)', { exact: true }).waitFor();
  await refreshFocusStudent(fixture, { ...row, activeTabUrl: 'https://clever.com/portal' });
  await review.getByText('Clever (1)', { exact: true }).waitFor();
  const confirm = dialog.getByTestId('button-confirm-lock-screen');
  await confirm.click();
  await dialog.getByText('Current websites changed. Review the list and confirm again.', { exact: true }).waitFor();
  assert.deepEqual(posts, []);
  await confirm.click();
  await waitUntil(() => posts.length === 1, 'The second gesture confirms the available student on the changed website');
  assert.deepEqual(posts[0].targetStudentIds, [STUDENT_ID]);
  assert.deepEqual(posts[0].commandPayload, { url: 'CURRENT_URL' });
});

function classroomFocusReview(courseId = 'course-science', reviewToken = 'review-science') {
  return { schemaVersion: 1, purpose: 'student-classroom-access', mode: 'focus', boundary: 'website',
    studentCount: 1, courseCount: 6,
    itemCount: 4, linkCount: 7, reviewToken, expiresAt: Date.parse('2026-08-25T13:02:00Z'),
    effectiveAllowedDomains: ['classroom.google.com', 'docs.google.com', 'reading.example.test'],
    scopes: [{ type: 'website', hostname: 'reading.example.test', label: 'Entire reading.example.test website',
      url: 'https://reading.example.test', description: 'This whole website and its subdomains are allowed.' },
    { type: 'resource', hostname: 'youtube.com', label: 'Assigned video', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      description: 'Only this YouTube video is allowed.' }],
    warnings: [{ hostname: 'reading.example.test', message: 'Outside assignment websites allow the whole website and its subdomains.' }],
    skipped: [], authoring: { allowedDomains: ['classroom.google.com', 'docs.google.com', 'reading.example.test'], resources: [] } };
}

test('Classroom website Focus reviews every student course and sends only the signed scope for frozen students', { timeout: 60_000 }, async context => {
  const fixture = await focusBrowserFixture(context, { acceptedCapabilities: { scopedAuthorityChecksV1: true,
    screenOnlyUnlockV1: true, preciseRestrictionResourcesV1: true, classroomFocusScopeV1: true } });
  const { page, posts, harness } = fixture;
  const previews = [];
  await page.route('**/api/classpilot/commands/classroom-access/preview', async route => {
    previews.push({ body: route.request().postDataJSON(), school: route.request().headers()['x-school-id'] });
    await route.fulfill({ json: classroomFocusReview() });
  });
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await page.getByTestId('button-lock-screen').click();
  await page.getByTestId('radio-lock-screen-specific').check();
  await page.getByTestId('input-lock-screen-url').fill('classroom.google.com');
  await page.getByTestId('student-classroom-summary').waitFor({ timeout: 8_000 });
  assert.match(await page.getByTestId('dialog-lock-screen').innerText(), /all of their own Google Classroom courses/);
  assert.match(await page.getByTestId('dialog-lock-screen').innerText(), /Google work apps and all files/);
  assert.match(await page.getByTestId('dialog-lock-screen').innerText(), /whole website and its subdomains/);
  const recipients = page.getByTestId('command-recipients-list');
  assert.equal(await recipients.locator('li').count(), 1);
  assert.equal(await recipients.getByRole('checkbox', { name: 'Include Ada Student in Focus' }).isChecked(), true);
  await recipients.getByTestId(`command-recipient-${STUDENT_ID}`).getByText('On another site', { exact: true }).waitFor();
  assert.deepEqual(previews, [{ body: { mode: 'focus', teachingSessionId: OWN_SESSION_ID, targetScope: 'students', targetStudentIds: [STUDENT_ID] }, school: SCHOOL_ID }]);
  assert.equal(harness.scopePreviewRequests.length, 0, 'Classroom scope must never use the unsigned generic website preview');
  await page.getByTestId('button-confirm-lock-screen').click();
  await waitUntil(() => posts.length === 1, 'Reviewed Classroom Focus must send its signed course scope');
  assert.deepEqual(posts[0], { teachingSessionId: OWN_SESSION_ID, targetScope: 'students', targetStudentIds: [STUDENT_ID],
    commandType: 'lock-screen', commandPayload: { url: 'https://classroom.google.com/',
      classroomAccess: { reviewToken: 'review-science' } } });
  assert.deepEqual(harness.pageErrors, []);
});


test('Set Focus names students elsewhere and sends one destination Focus command to the checked students', { timeout: 60_000 }, async context => {
  const capabilities = { scopedAuthorityChecksV1: true, screenOnlyUnlockV1: true,
    preciseRestrictionResourcesV1: true, classroomFocusScopeV1: true };
  const { page, posts, harness } = await focusBrowserFixture(context, {
    activeTabUrl: 'https://clever.com/login', acceptedCapabilities: capabilities,
  }, {}, [
    student({ studentId: SIGNED_OUT_STUDENT_ID, studentName: 'Finch Student',
      activeTabUrl: 'https://nextgensms.optionc.com/grades?private=detail', acceptedCapabilities: capabilities }),
    student({ studentId: SIGNAL_LOST_STUDENT_ID, studentName: 'Robin Student',
      activeTabUrl: 'https://classroom.google.com/c/lesson', acceptedCapabilities: capabilities }),
  ]);
  const previews = [];
  await page.route('**/api/classpilot/commands/classroom-access/preview', async route => {
    const ids = route.request().postDataJSON().targetStudentIds;
    previews.push(ids);
    await route.fulfill({ json: { ...classroomFocusReview('course', `review-${ids.length}`), studentCount: ids.length } });
  });
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId('button-select-all-students').click();
  await page.getByTestId('button-lock-screen').click();
  await page.getByTestId('radio-lock-screen-specific').check();
  await page.getByTestId('input-lock-screen-url').fill('https://classroom.google.com/');
  const dialog = page.getByTestId('dialog-lock-screen');
  await dialog.getByText('2 students are on another site', { exact: true }).waitFor();
  assert.match(await dialog.innerText(), /Clever/);
  assert.match(await dialog.innerText(), /OptionC/);
  assert.doesNotMatch(await dialog.innerText(), /private=detail/);
  assert.match(await dialog.getByTestId(`command-recipient-${STUDENT_ID}`).innerText(), /On another site/);
  assert.match(await dialog.getByTestId(`command-recipient-${SIGNED_OUT_STUDENT_ID}`).innerText(), /On another site/);
  assert.doesNotMatch(await dialog.getByTestId(`command-recipient-${SIGNAL_LOST_STUDENT_ID}`).innerText(), /On another site/);
  await page.getByTestId('student-classroom-summary').waitFor();
  const leaveFinch = dialog.getByRole('checkbox', { name: 'Include Finch Student in Focus' });
  await leaveFinch.uncheck();
  assert.equal(await dialog.getByTestId('command-recipients-summary').textContent(), 'Send to 2 students');
  await waitUntil(() => previews.some(ids => ids.length === 2 && !ids.includes(SIGNED_OUT_STUDENT_ID)),
    'The Classroom review must be recomputed for checked students');
  assert.equal(posts.length, 0);
  await dialog.getByRole('button', { name: 'Set Focus for 2 students', exact: true }).click();
  await waitUntil(() => posts.length === 1, 'Set Focus confirms once and directs only checked students to Classroom');
  assert.deepEqual(posts, [{ teachingSessionId: OWN_SESSION_ID, targetScope: 'students',
    targetStudentIds: [STUDENT_ID, SIGNAL_LOST_STUDENT_ID], commandType: 'lock-screen',
    commandPayload: { url: 'https://classroom.google.com/', classroomAccess: { reviewToken: 'review-2' } } }]);
  assert.deepEqual(harness.pageErrors, []);
});

test('Classroom website Focus refuses old extensions without substituting a legacy website lock', { timeout: 60_000 }, async context => {
  const { page, posts, harness } = await focusBrowserFixture(context, { extensionVersion: '3.0.6',
    acceptedCapabilities: { scopedAuthorityChecksV1: true, screenOnlyUnlockV1: true, preciseRestrictionResourcesV1: true } });
  await page.route('**/api/classpilot/commands/classroom-access/preview', route => route.fulfill({ json: classroomFocusReview() }));
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await page.getByTestId('button-lock-screen').click();
  await page.getByTestId('radio-lock-screen-specific').check();
  await page.getByTestId('input-lock-screen-url').fill('https://classroom.google.com/');
  await page.getByTestId('classroom-focus-extension-required').waitFor({ timeout: 8_000 });
  assert.match(await page.getByTestId('classroom-focus-extension-required').innerText(), /Ada Student/);
  assert.equal(await page.getByTestId('button-confirm-lock-screen').isDisabled(), true);
  assert.deepEqual(posts, []);
  assert.equal(harness.scopePreviewRequests.length, 0);
  assert.deepEqual(harness.pageErrors, []);
});

test('Classroom website Focus reviews student courses without a teacher course picker and expires without replaying', { timeout: 60_000 }, async context => {
  const { page, posts, harness } = await focusBrowserFixture(context, { acceptedCapabilities: { scopedAuthorityChecksV1: true,
    screenOnlyUnlockV1: true, preciseRestrictionResourcesV1: true, classroomFocusScopeV1: true } });
  const previews = [], courseReads = [];
  await page.route('**/api/classroom/courses?purpose=classroom_resources', async route => {
    courseReads.push(route.request().headers()['x-school-id']);
    await route.fulfill({ json: { courses: [{ id: 'course-science', name: 'Science with Ms Example' }, { id: 'course-history', name: 'History with Ms Example' }] } });
  });
  await page.route('**/api/classpilot/commands/classroom-access/preview', async route => {
    const body = route.request().postDataJSON(); previews.push(body);
    const review = classroomFocusReview('all-student-courses', `review-${previews.length}`);
    review.expiresAt = await page.evaluate(() => Date.now() + 60_000);
    await route.fulfill({ json: review });
  });
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await page.getByTestId('button-lock-screen').click();
  await page.getByTestId('radio-lock-screen-specific').check();
  await page.getByTestId('input-lock-screen-url').fill('classroom.google.com');
  await page.getByTestId('student-classroom-summary').waitFor();
  assert.equal(await page.getByLabel('Google Classroom course', { exact: true }).count(), 0);
  assert.equal(await page.getByTestId('button-confirm-lock-screen').isEnabled(), true);
  await page.clock.fastForward(60_100);
  await page.getByRole('alert').getByText(/Classroom access review expired/).waitFor();
  assert.equal(await page.getByTestId('button-confirm-lock-screen').isDisabled(), true);
  assert.equal(previews.length, 1, 'expiry is not permission to replay a review or a command');
  assert.deepEqual(courseReads, []);
  assert.deepEqual(posts, []);
  assert.deepEqual(previews.map(body => body.mode), ['focus']);
  assert.ok(previews.every(body => body.teachingSessionId === OWN_SESSION_ID
    && body.targetScope === 'students' && JSON.stringify(body.targetStudentIds) === JSON.stringify([STUDENT_ID])));
  assert.deepEqual(harness.pageErrors, []);
});

test('Classroom website Focus discards a late scope after editing the URL and preserves ordinary website Focus', { timeout: 60_000 }, async context => {
  const { page, posts, harness } = await focusBrowserFixture(context, { acceptedCapabilities: { scopedAuthorityChecksV1: true,
    screenOnlyUnlockV1: true, preciseRestrictionResourcesV1: true, classroomFocusScopeV1: true } });
  let releasePreview, enteredPreview;
  const held = new Promise(resolve => { releasePreview = resolve; });
  const entered = new Promise(resolve => { enteredPreview = resolve; });
  context.after(() => releasePreview());
  await page.route('**/api/classpilot/commands/classroom-access/preview', async route => {
    enteredPreview(); await held;
    await route.fulfill({ json: classroomFocusReview() }).catch(() => {});
  });
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await page.getByTestId('button-lock-screen').click();
  await page.getByTestId('radio-lock-screen-specific').check();
  await page.getByTestId('input-lock-screen-url').fill('classroom.google.com');
  await entered;
  assert.equal(await page.getByTestId('button-confirm-lock-screen').isDisabled(), true);
  await page.getByTestId('input-lock-screen-url').fill('ixl.com');
  releasePreview();
  await page.getByTestId('classroom-focus-review').waitFor({ state: 'detached' });
  await page.getByTestId('button-confirm-lock-screen').click();
  await waitUntil(() => posts.length === 1, 'Ordinary website Focus still uses its existing exact student contract');
  assert.deepEqual(posts[0].commandPayload, { url: 'https://ixl.com' });
  assert.deepEqual(posts[0].targetStudentIds, [STUDENT_ID]);
  assert.deepEqual(harness.pageErrors, []);
});

test('Classroom website Focus never revives a reviewed token after leaving and returning to the same URL', { timeout: 60_000 }, async context => {
  const { page, posts, harness } = await focusBrowserFixture(context, { acceptedCapabilities: { scopedAuthorityChecksV1: true,
    screenOnlyUnlockV1: true, preciseRestrictionResourcesV1: true, classroomFocusScopeV1: true } });
  let previewCount = 0, releasePreview, enteredPreview;
  const held = new Promise(resolve => { releasePreview = resolve; });
  const entered = new Promise(resolve => { enteredPreview = resolve; });
  context.after(() => releasePreview());
  await page.route('**/api/classpilot/commands/classroom-access/preview', async route => {
    previewCount += 1;
    if (previewCount === 2) { enteredPreview(); await held; }
    await route.fulfill({ json: classroomFocusReview('course-science', `proof-${previewCount}`) }).catch(() => {});
  });
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await page.getByTestId('button-lock-screen').click();
  await page.getByTestId('radio-lock-screen-specific').check();
  await page.getByTestId('input-lock-screen-url').fill('classroom.google.com');
  await page.getByTestId('student-classroom-summary').waitFor();
  await page.getByTestId('input-lock-screen-url').fill('ixl.com');
  await page.getByTestId('input-lock-screen-url').fill('classroom.google.com');
  await entered;
  assert.equal(await page.getByTestId('button-confirm-lock-screen').isDisabled(), true, 'the first review was retired by the URL edit');
  assert.equal(await page.getByTestId('student-classroom-summary').count(), 0);
  releasePreview();
  await page.getByTestId('student-classroom-summary').waitFor();
  await page.getByTestId('button-confirm-lock-screen').click();
  await waitUntil(() => posts.length === 1, 'Only the fresh course proof may be sent');
  assert.equal(posts[0].commandPayload.classroomAccess.reviewToken, 'proof-2');
  assert.deepEqual(harness.pageErrors, []);
});

test('Classroom website Focus survives precise-feature withdrawal without falling back to a legacy website lock', { timeout: 60_000 }, async context => {
  const { page, posts, harness } = await focusBrowserFixture(context, { acceptedCapabilities: { scopedAuthorityChecksV1: true,
    screenOnlyUnlockV1: true, preciseRestrictionResourcesV1: true, classroomFocusScopeV1: true } });
  let preciseEnabled = true, releasePreview;
  const held = new Promise(resolve => { releasePreview = resolve; });
  context.after(() => releasePreview());
  await page.route('**/api/flight-paths', route => route.fulfill({ json: { flightPaths: [], features: { preciseRestrictionResources: preciseEnabled, studentClassroomAccess: true } } }));
  await page.route('**/api/classpilot/commands/classroom-access/preview', async route => {
    await held; await route.fulfill({ json: classroomFocusReview() }).catch(() => {});
  });
  const refreshFeature = () => page.evaluate(async () => {
    const { queryClient } = await import('/src/lib/queryClient.js');
    await queryClient.refetchQueries({ queryKey: ['/api/flight-paths'] });
  });
  await refreshFeature();
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await page.getByTestId('button-lock-screen').click();
  await page.getByTestId('radio-lock-screen-specific').check();
  await page.getByTestId('input-lock-screen-url').fill('classroom.google.com');
  await page.getByTestId('radio-lock-screen-boundary-resource').check();
  assert.equal(await page.getByTestId('button-confirm-lock-screen').isDisabled(), true);
  preciseEnabled = false;
  await refreshFeature();
  await page.getByTestId('lock-screen-boundary').waitFor({ state: 'detached' });
  assert.equal(await page.getByTestId('button-confirm-lock-screen').isDisabled(), true,
    'the effective website boundary must still require signed Classroom review after its resource radio is hidden');
  await page.getByTestId('classroom-focus-review').waitFor();
  assert.deepEqual(posts, []);
  releasePreview();
  await page.getByTestId('student-classroom-summary').waitFor();
  await page.getByTestId('button-confirm-lock-screen').click();
  await waitUntil(() => posts.length === 1, 'Only reviewed Classroom scope may be sent after feature withdrawal');
  assert.deepEqual(posts[0].commandPayload, { url: 'https://classroom.google.com/',
    classroomAccess: { reviewToken: 'review-science' } });
  assert.equal(harness.scopePreviewRequests.length, 0);
  assert.deepEqual(harness.pageErrors, []);
});

test('Classroom Flight Path reviews frozen students and sends the exact saved path version with its opaque proof', { timeout: 60_000 }, async context => {
  const path = { id: 'classroom-path', flightPathName: 'Classroom work', allowedDomains: ['classroom.google.com'], updatedAt: '2026-08-25T12:00:00.000Z' };
  const { page, posts, harness } = await focusBrowserFixture(context, { acceptedCapabilities: { scopedAuthorityChecksV1: true,
    screenOnlyUnlockV1: true, preciseRestrictionResourcesV1: true, classroomFocusScopeV1: true } }, { flightPathResponse: { flightPaths: [path], features: { studentClassroomAccess: true } } });
  const previews = [];
  await page.route('**/api/classpilot/commands/classroom-access/preview', async route => {
    previews.push(route.request().postDataJSON());
    await route.fulfill({ json: { ...classroomFocusReview(), mode: 'flight-path' } });
  });
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await page.getByTestId('button-apply-flight-path').click();
  await page.getByTestId('select-flight-path').click();
  await page.getByTestId('option-flight-path-classroom-path').click();
  await page.getByTestId('student-classroom-summary').waitFor({ timeout: 8_000 });
  assert.deepEqual(previews, [{ mode: 'flight-path', teachingSessionId: OWN_SESSION_ID, targetScope: 'students', targetStudentIds: [STUDENT_ID],
    flightPathId: path.id, expectedFlightPathUpdatedAt: path.updatedAt }]);
  await page.getByTestId('button-confirm-apply-flight-path').click();
  await waitUntil(() => posts.length === 1, 'Reviewed Flight Path must preserve its exact student audience');
  assert.deepEqual(posts[0], { teachingSessionId: OWN_SESSION_ID, targetScope: 'students', targetStudentIds: [STUDENT_ID], commandType: 'apply-flight-path',
    commandPayload: { flightPathId: path.id, expectedFlightPathUpdatedAt: path.updatedAt, classroomAccess: { reviewToken: 'review-science' } } });
  assert.deepEqual(harness.pageErrors, []);
});

test('Flight Path names students outside the path and applies it only to checked students', { timeout: 60_000 }, async context => {
  const path = { id: 'classroom-path', flightPathName: 'Classroom work', allowedDomains: ['classroom.google.com'],
    effectiveAllowedDomains: ['classroom.google.com', 'docs.google.com'], updatedAt: '2026-08-25T12:00:00.000Z' };
  const capabilities = { scopedAuthorityChecksV1: true, screenOnlyUnlockV1: true,
    preciseRestrictionResourcesV1: true, classroomFocusScopeV1: true };
  const { page, posts, harness } = await focusBrowserFixture(context, {
    activeTabUrl: 'https://clever.com/portal', acceptedCapabilities: capabilities,
  }, { flightPathResponse: { flightPaths: [path], features: { studentClassroomAccess: true } } }, [
    student({ studentId: SIGNED_OUT_STUDENT_ID, studentName: 'Finch Student',
      activeTabUrl: 'https://nextgensms.optionc.com/grades?private=value', acceptedCapabilities: capabilities }),
    student({ studentId: SIGNAL_LOST_STUDENT_ID, studentName: 'Robin Student',
      activeTabUrl: 'https://docs.google.com/document/d/unfinished/edit', acceptedCapabilities: capabilities }),
  ]);
  const previews = [];
  await page.route('**/api/classpilot/commands/classroom-access/preview', async route => {
    const body = route.request().postDataJSON();
    previews.push(body);
    const ids = body.targetStudentIds;
    await route.fulfill({ json: { ...classroomFocusReview('course', `review-${ids.length}`), mode: 'flight-path', studentCount: ids.length } });
  });
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId('button-select-all-students').click();
  await page.getByTestId('button-apply-flight-path').click();
  await page.getByTestId('select-flight-path').click();
  await page.getByTestId('option-flight-path-classroom-path').click();
  const dialog = page.getByTestId('dialog-apply-flight-path');
  const review = dialog.getByTestId('flight-path-site-review');
  await review.getByText('2 students are outside this Flight Path', { exact: true }).waitFor({ timeout: 8_000 });
  assert.match(await review.getByTestId(`command-recipient-${SIGNED_OUT_STUDENT_ID}`).innerText(), /Finch Student\s+Outside this Flight Path/);
  assert.doesNotMatch(await review.getByTestId(`command-recipient-${SIGNAL_LOST_STUDENT_ID}`).innerText(), /Outside this Flight Path/);
  assert.match(await dialog.getByTestId('flight-path-starting-page').innerText(), /classroom\.google\.com/);
  assert.doesNotMatch(await review.innerText(), /private=value|unfinished/);
  const checkbox = name => review.getByRole('checkbox', { name: `Include ${name} in Flight Path` });
  await checkbox('Finch Student').uncheck();
  await checkbox('Robin Student').uncheck();
  await checkbox('Ada Student').uncheck();
  const apply = dialog.getByTestId('button-confirm-apply-flight-path');
  assert.equal(await apply.isDisabled(), true);
  assert.deepEqual(posts, []);
  await checkbox('Ada Student').check();
  await checkbox('Robin Student').check();
  await waitUntil(() => previews.some(({ targetStudentIds }) => targetStudentIds.length === 2
    && !targetStudentIds.includes(SIGNED_OUT_STUDENT_ID)), 'Classroom review binds the checked Flight Path students');
  assert.equal(await dialog.getByTestId('command-recipients-summary').textContent(), 'Send to 2 students');
  await apply.click();
  await waitUntil(() => posts.length === 1, 'A single Flight Path command uses the checked audience');
  assert.deepEqual(posts, [{ teachingSessionId: OWN_SESSION_ID, targetScope: 'students',
    targetStudentIds: [STUDENT_ID, SIGNAL_LOST_STUDENT_ID], commandType: 'apply-flight-path',
    commandPayload: { flightPathId: path.id, expectedFlightPathUpdatedAt: path.updatedAt, classroomAccess: { reviewToken: 'review-2' } } }]);
  assert.deepEqual(harness.pageErrors, []);
});

test('Flight Path can apply a saved resource as the starting page', { timeout: 60_000 }, async context => {
  const path = { id: 'resource-path', flightPathName: 'Solar system', allowedDomains: [], effectiveAllowedDomains: [],
    resources: [{ type: 'section', hostname: 'nasa.gov', pathPrefix: '/solar-system', includeSubdomains: false }],
    updatedAt: '2026-08-25T12:00:00.000Z' };
  const { page, posts } = await focusBrowserFixture(context, {}, { flightPathResponse: {
    flightPaths: [path], features: { preciseRestrictionResources: true },
  } });
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await page.getByTestId('button-apply-flight-path').click();
  await page.getByTestId('select-flight-path').click();
  await page.getByTestId('option-flight-path-resource-path').click();
  assert.match(await page.getByTestId('flight-path-starting-page').innerText(), /https:\/\/nasa\.gov\/solar-system/);
  await page.getByTestId('button-confirm-apply-flight-path').click();
  await waitUntil(() => posts.length === 1, 'Only the displayed saved resource path version may be sent');
  assert.deepEqual(posts[0], { teachingSessionId: OWN_SESSION_ID, targetScope: 'students',
    targetStudentIds: [STUDENT_ID], commandType: 'apply-flight-path',
    commandPayload: { flightPathId: path.id, expectedFlightPathUpdatedAt: path.updatedAt } });
});

test('Classroom Flight Path refuses an unsupported extension without substituting its website-only policy', { timeout: 60_000 }, async context => {
  const { page, posts, harness } = await focusBrowserFixture(context, {}, { flightPathResponse: { flightPaths: [
    { id: 'classroom-path', flightPathName: 'Classroom work', allowedDomains: ['classroom.google.com'], updatedAt: '2026-08-25T12:00:00.000Z' },
  ], features: { studentClassroomAccess: true } } });
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await page.getByTestId('button-apply-flight-path').click();
  await page.getByTestId('select-flight-path').click();
  await page.getByTestId('option-flight-path-classroom-path').click();
  await page.getByTestId('classroom-flight-path-extension-required').waitFor();
  assert.equal(await page.getByTestId('button-confirm-apply-flight-path').isDisabled(), true);
  assert.deepEqual(posts, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('Classroom Flight Path remains usable before student Classroom access is activated', { timeout: 60_000 }, async context => {
  const path = { id: 'classroom-path', flightPathName: 'Classroom work', allowedDomains: ['classroom.google.com'] };
  const { page, posts, harness } = await focusBrowserFixture(context, {}, { flightPathResponse: { flightPaths: [path] } });
  const previews = [];
  await page.route('**/api/classpilot/commands/classroom-access/preview', async route => {
    previews.push(route.request().postDataJSON());
    await route.fulfill({ status: 409, json: { error: 'Classroom access is not enabled for this school.' } });
  });
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await page.getByTestId('button-apply-flight-path').click();
  await page.getByTestId('select-flight-path').click();
  await page.getByTestId('option-flight-path-classroom-path').click();
  assert.equal(await page.getByTestId('button-confirm-apply-flight-path').isEnabled(), true);
  assert.equal(await page.getByTestId('student-classroom-summary').count(), 0);
  await page.getByTestId('button-confirm-apply-flight-path').click();
  await waitUntil(() => posts.length === 1, 'Legacy Classroom Flight Path must remain usable');
  assert.deepEqual(posts[0], { teachingSessionId: OWN_SESSION_ID, targetScope: 'students', targetStudentIds: [STUDENT_ID],
    commandType: 'apply-flight-path', commandPayload: { flightPathId: path.id } });
  assert.deepEqual(previews, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('tab-close failures show the roster name and actual error for initial and later device ACKs', { timeout: 60_000 }, async context => {
  const { page, harness, posts } = await focusBrowserFixture(context, {
    studentName: 'Taylor Example', activeTabRef: 'opaque-little-alchemy',
    acceptedCapabilities: { scopedAuthorityChecksV1: true, exactTabCloseV2: true },
    allOpenTabs: [{ tabRef: 'opaque-little-alchemy', url: 'https://littlealchemy.com/', title: 'Little Alchemy' }],
  });
  const actualError = 'Command belongs to an inactive teaching session';
  await page.route('**/api/commands', async route => {
    const body = route.request().postDataJSON(); posts.push(body);
    const failed = posts.length === 1;
    await route.fulfill({ status: 201, json: {
      command: { id: `close-${posts.length}`, ...body, schoolId: SCHOOL_ID,
        targets: [{ studentId: STUDENT_ID, status: failed ? 'failed' : 'sent', ...(failed ? { errorMessage: actualError } : {}) }] },
      summary: { requested: 1, attempted: 1, acknowledged: failed ? 1 : 0, failed: failed ? 1 : 0,
        completed: 0, pending: failed ? 0 : 1, awaitingAck: failed ? 0 : 1 },
    } });
  });
  const notices = page.getByRole('region', { name: /Notifications/ });
  await page.getByTestId('button-close-tab-opaque-little-alchemy').click();
  await notices.getByText(`Taylor Example: ${actualError}.`, { exact: false }).waitFor();
  assert.equal(await notices.getByText('Failed', { exact: true }).count(), 1);
  assert.equal(await notices.getByText('Partially delivered', { exact: true }).count(), 0);
  assert.equal(posts[0].commandType, 'close-tabs');
  assert.deepEqual(posts[0].targetStudentIds, [STUDENT_ID]);
  await page.clock.runFor(6000);
  await page.getByTestId(`button-manage-tabs-${STUDENT_ID}`).click();
  await page.getByTestId('button-close-tab-opaque-little-alchemy').click();
  await waitUntil(() => posts.length === 2, 'second exact close is sent');
  await notices.getByText('Delivery attempted', { exact: true }).waitFor();
  await harness.sendWebSocketMessage({ type: 'classpilot-command-update', schoolId: SCHOOL_ID,
    teachingSessionId: OWN_SESSION_ID, commandId: 'close-2',
    command: { id: 'close-2', ...posts[1], schoolId: SCHOOL_ID,
      targets: [{ studentId: STUDENT_ID, status: 'failed', errorMessage: actualError }] },
    summary: { requested: 1, attempted: 1, acknowledged: 1, failed: 1, completed: 0, pending: 0, awaitingAck: 0 },
  });
  await notices.getByText(`Taylor Example: ${actualError}.`, { exact: false }).waitFor();
  assert.equal(await notices.getByText('Failed', { exact: true }).count(), 1);
  assert.equal(await notices.getByText('Partially delivered', { exact: true }).count(), 0);
  assert.deepEqual(harness.pageErrors, []);
});

test('persistent controls and durable announcements show delayed failure and recovery ACKs without resending', { timeout: 60_000 }, async context => {
  const { page, harness, posts } = await focusBrowserFixture(context, { studentName: 'Taylor Example' });
  const commandFor = (body) => ({ id: `audit-${body.commandType}`, ...body, schoolId: SCHOOL_ID,
    deliveryPolicy: body.commandType === 'teacher-message' ? 'durable_message' : 'persistent_control',
    targets: [{ studentId: STUDENT_ID, status: 'sent' }] });
  await page.route('**/api/commands', async route => {
    const body = route.request().postDataJSON(); posts.push(body);
    await route.fulfill({ status: 201, json: { command: commandFor(body),
      summary: { requested: 1, attempted: 1, pending: 1, awaitingAck: 1 } } });
  });
  // Manage Tabs remains modal after changing a limit; its visible toast is
  // outside the modal's accessibility subtree until the dialog closes.
  const notices = page.getByRole('region', { name: /Notifications/, includeHidden: true });
  const reportOutcome = async (body, status, errorMessage = null) => {
    const command = commandFor(body);
    await harness.sendWebSocketMessage({ type: 'classpilot-command-update', schoolId: SCHOOL_ID,
      teachingSessionId: OWN_SESSION_ID, commandId: command.id,
      command: { ...command, targets: [{ studentId: STUDENT_ID, status, errorMessage }] },
      summary: { requested: 1, attempted: 1, acknowledged: 1, pending: 0, awaitingAck: 0,
        failed: status === 'failed' ? 1 : 0, completed: status === 'completed' ? 1 : 0 },
    });
  };
  await page.getByTestId('input-tab-limit').fill('3');
  await page.getByTestId('button-apply-tab-limit').click();
  await notices.getByText('Restriction saved', { exact: true }).waitFor();
  await reportOutcome(posts[0], 'failed', 'The classroom command could not be applied.');
  await notices.getByText(/Taylor Example: The classroom command could not be applied\./).waitFor();
  await page.clock.runFor(6000);
  await reportOutcome(posts[0], 'completed');
  await notices.getByText('Restriction saved', { exact: true }).waitFor();
  await page.clock.runFor(6000);
  await page.getByTestId('button-close-tabs-dialog').click();
  await openSendMessageDialog(page);
  await page.getByTestId('input-send-message').fill('Synthetic audited announcement');
  await page.getByTestId('button-confirm-send-message').click();
  await notices.getByText('Message queued', { exact: true }).waitFor();
  await reportOutcome(posts[1], 'failed', 'The message could not be stored.');
  await notices.getByText(/Taylor Example: The message could not be stored\./).waitFor();
  await page.clock.runFor(6000);
  await reportOutcome(posts[1], 'completed');
  await notices.getByText('Acknowledged', { exact: true }).waitFor();
  await page.clock.runFor(60_000);
  assert.equal(posts.length, 2, 'status feedback never resends the original action');
  assert.deepEqual(posts.map((body) => body.commandType), ['limit-tabs', 'teacher-message']);
  assert.equal(await notices.getByText('Not delivered', { exact: true }).count(), 0);
  assert.deepEqual(harness.pageErrors, []);
});

test('canonical command HTTP refusals show the actual server reason and keep the exact target dialog open', { timeout: 60_000 }, async context => {
  const { page, harness, posts } = await focusBrowserFixture(context, {
    acceptedCapabilities: { scopedAuthorityChecksV1: true, exactTabCloseV2: true },
  });
  const reason = 'This scheduled class is no longer active. Open the current classroom.';
  await page.route('**/api/commands', async route => {
    posts.push(route.request().postDataJSON());
    await route.fulfill({ status: 409, json: { error: reason, code: 'CLASSROOM_ACTIVITY_UNAVAILABLE' } });
  });
  await page.getByTestId('button-close-tab-opaque-first').click();
  const notices = page.getByRole('region', { name: /Notifications/, includeHidden: true });
  await notices.getByText(reason, { exact: true }).waitFor();
  assert.equal(await notices.getByText(/Request failed with status code/).count(), 0);
  assert.equal(await page.getByTestId('dialog-tabs').isVisible(), true);
  assert.equal(posts.length, 1, 'a refused command is not retried or widened');
  assert.deepEqual(posts[0].targetStudentIds, [STUDENT_ID]);
  assert.deepEqual(harness.pageErrors, []);
});

test('verified server sign-out completion survives failed device ACKs before and after the HTTP response', { timeout: 120_000 }, async context => {
  for (const earlyFailure of [true, false]) await context.test(earlyFailure ? 'failure before HTTP completion' : 'failure after HTTP completion', async scenario => {
    let releaseResponse;
    const responseGate = new Promise(resolve => { releaseResponse = resolve; });
    scenario.after(() => releaseResponse());
    const { page, harness, posts } = await focusBrowserFixture(scenario, { studentName: 'Taylor Example' });
    const commandId = `sign-out-race-${earlyFailure}`;
    const actualError = 'The browser could not complete sign-out.';
    const commandFor = (body, target) => ({ id: commandId, ...body, schoolId: SCHOOL_ID,
      deliveryPolicy: 'server_authoritative', targets: [{ studentId: STUDENT_ID, ...target }] });
    await page.route('**/api/commands', async route => {
      const body = route.request().postDataJSON(); posts.push(body);
      await responseGate;
      await route.fulfill({ status: 201, json: {
        command: commandFor(body, { status: 'completed', result: { serverAuthoritative: true },
          ackState: earlyFailure ? 'failed' : null, errorMessage: null }),
        summary: { requested: 1, attempted: 1, completed: 1, failed: 0, pending: 0,
          acknowledged: earlyFailure ? 1 : 0, awaitingAck: earlyFailure ? 0 : 1 },
      } });
    });
    const sendFailure = () => harness.sendWebSocketMessage({ type: 'classpilot-command-update', schoolId: SCHOOL_ID,
      teachingSessionId: OWN_SESSION_ID, commandId,
      command: commandFor(posts[0], { status: 'failed', ackState: 'failed', errorMessage: actualError }),
      summary: { requested: 1, attempted: 1, completed: 0, failed: 1, pending: 0, acknowledged: 1, awaitingAck: 0 },
    });
    await page.getByTestId('button-close-tabs-dialog').click();
    await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
    await page.getByTestId('button-sign-out-students').click();
    await page.getByTestId('button-confirm-sign-out-students').click();
    await waitUntil(() => posts.length === 1, 'one exact sign-out request is in flight');
    const notices = page.getByRole('region', { name: /Notifications/, includeHidden: true });
    if (earlyFailure) {
      await sendFailure();
      await notices.getByText(`Taylor Example: ${actualError}`, { exact: false }).waitFor();
      await notices.getByText('Failed', { exact: true }).waitFor();
      await page.clock.runFor(6000);
    }
    releaseResponse();
    await notices.getByText('Sign-out completed', { exact: true }).waitFor();
    assert.equal(await notices.getByText('Failed', { exact: true }).count(), 0);
    assert.equal(await notices.getByText(actualError, { exact: false }).count(), 0);
    await page.clock.runFor(6000);
    await sendFailure();
    if (!earlyFailure) await notices.getByText('Sign-out completed', { exact: true }).waitFor();
    await page.clock.runFor(1000);
    assert.equal(await notices.getByText('Failed', { exact: true }).count(), 0, 'old device failure cannot replace verified completion');
    assert.equal(await notices.getByText(actualError, { exact: false }).count(), 0);
    assert.deepEqual(posts, [{ teachingSessionId: OWN_SESSION_ID, targetScope: 'students',
      targetStudentIds: [STUDENT_ID], commandType: 'student-sign-out', commandPayload: {} }]);
    assert.deepEqual(harness.pageErrors, []);
  });
});

test('unified Focus: tile current website starts and stops exactly its own student with confirmed lifecycle', { timeout: 60_000 }, async context => {
  const fixture = await focusBrowserFixture(context, { screenLocked: false,
    classroomState: { revision: 1, restrictions: { screenLock: { active: false } } } });
  const { page, harness, row, posts } = fixture;
  const qaDir = process.env.UNIFIED_FOCUS_QA_DIR;
  if (qaDir) {
    mkdirSync(qaDir, { recursive: true });
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.screenshot({ path: path.join(qaDir, 'manage-tabs-bring-forward-desktop.png'), fullPage: true });
  }
  await page.getByTestId('button-close-tabs-dialog').click();
  const lock = page.getByTestId('button-lock-toggle-' + STUDENT_ID);
  let complete = false;
  await page.route('**/api/classpilot/commands/focus-*/status?*', async route => {
    const index = Number(new URL(route.request().url()).pathname.match(/focus-(\d+)\/status$/)[1]) - 1;
    await route.fulfill({ json: { command: { id: 'focus-' + (index + 1), ...posts[index],
      targets: [{ studentId: STUDENT_ID, status: complete ? 'completed' : 'received',
        result: complete ? (index === 0 ? { currentPage: true } : { outcome: 'applied' }) : {} }] } } });
  });
  assert.equal(await lock.getAttribute('aria-label'), 'Focus current website');
  await lock.click();
  await waitUntil(() => posts.length === 1, 'tile Focus must post one student');
  assert.deepEqual(posts[0], { teachingSessionId: OWN_SESSION_ID, targetScope: 'students', targetStudentIds: [STUDENT_ID],
    commandType: 'lock-screen', commandPayload: { url: 'CURRENT_URL' } });
  assert.equal(await lock.isDisabled(), true);
  assert.equal(await page.getByTestId('lock-status-' + STUDENT_ID).getByText('Focus confirmed', { exact: true }).count(), 0);
  await lock.evaluate(node => node.click()); assert.equal(posts.length, 1);
  complete = true; await page.clock.runFor(1000);
  await waitUntil(async () => !(await lock.isDisabled()), 'completed request releases duplicate-send guard');
  assert.equal(await lock.getAttribute('aria-label'), 'Stop Focus');
  assert.equal(await lock.getAttribute('aria-busy'), 'true', 'early ACK cannot be undone by the old inactive row');
  await refreshFocusStudent(fixture, { ...row, screenLocked: false, realtimeObservedAt: '2026-08-25T13:01:00.500Z' });
  assert.equal(await lock.getAttribute('aria-busy'), 'true', 'newer inactive telemetry before observed enforcement is not a release');
  await refreshFocusStudent(fixture, { ...row, screenLocked: true, realtimeObservedAt: '2026-08-25T13:01:01.000Z' });
  await page.getByTestId('lock-status-' + STUDENT_ID).getByText('Focus confirmed', { exact: true }).waitFor();
  assert.equal(await lock.getAttribute('aria-busy'), 'false', 'transient Focus converges with the saved policy still inactive at revision 1');
  await lock.click(); await waitUntil(() => posts.length === 2, 'Stop Focus posts one narrow release');
  assert.deepEqual(posts[1], { teachingSessionId: OWN_SESSION_ID, targetScope: 'students', targetStudentIds: [STUDENT_ID],
    commandType: 'unlock-screen', commandPayload: { screenOnly: true } });
  await page.clock.runFor(1000);
  assert.equal(await lock.getAttribute('aria-label'), 'Stop Focus', 'completed Stop still awaits fresh browser release');
  await refreshFocusStudent(fixture, { ...row, screenLocked: false, realtimeObservedAt: '2026-08-25T13:01:02.000Z' });
  await waitUntil(async () => await lock.getAttribute('aria-busy') === 'false', 'browser release completes the tile');
  assert.equal(await lock.getAttribute('aria-label'), 'Focus current website');
  if (qaDir) {
    await page.getByTestId('checkbox-select-student-' + STUDENT_ID).click();
    await page.getByTestId('button-lock-screen').click();
    await page.getByTestId('dialog-lock-screen').waitFor();
    await page.screenshot({ path: path.join(qaDir, 'set-focus-desktop.png'), fullPage: true });
  }
  assert.deepEqual(harness.pageErrors, []);
});

test('unified Focus: website shortcut requires a fresh web page but not exact-tab capability', { timeout: 60_000 }, async context => {
  const fixture = await focusBrowserFixture(context, { activeTabRef: null, tabSnapshotRevision: null,
    acceptedCapabilities: { screenOnlyUnlockV1: true } });
  const { page, row, posts, harness } = fixture;
  assert.equal(await page.getByTestId('button-bring-forward-opaque-first').isDisabled(), true);
  assert.equal(await page.getByTestId('button-focus-tab-opaque-first').count(), 0);
  await page.getByTestId('button-close-tabs-dialog').click();
  const lock = page.getByTestId('button-lock-toggle-' + STUDENT_ID);
  assert.equal(await lock.isDisabled(), false);
  await refreshFocusStudent(fixture, { ...row, activeTabUrl: 'chrome://settings' });
  await waitUntil(async () => await lock.isDisabled(), 'browser internal pages cannot start Focus');
  assert.equal(posts.length, 0);
  await refreshFocusStudent(fixture, row);
  await waitUntil(async () => !(await lock.isDisabled()), 'a current HTTP page admits website Focus');
  await page.route('**/api/classpilot/commands/focus-*/status?*', route => route.fulfill({ json: {
    command: { id: 'focus-1', ...posts[0], targets: [{ studentId: STUDENT_ID, status: 'failed', errorMessage: 'Browser unavailable' }] },
  } }));
  await lock.click(); await waitUntil(() => posts.length === 1, 'website Focus sends without exact-tab capability');
  assert.equal(posts[0].commandType, 'lock-screen');
  await page.clock.runFor(1000);
  await page.getByTestId('lock-operation-error-' + STUDENT_ID).getByText(/Browser unavailable/).waitFor();
  assert.equal(await lock.getAttribute('data-lock-state'), 'unlocked');
  assert.deepEqual(harness.pageErrors, []);
});

test('unified Focus: one Stop releases both stored lock types while Flight Path stays visible', { timeout: 60_000 }, async context => {
  const fixture = await focusBrowserFixture(context, { screenLocked: true,
    flightPathActive: true, activeFlightPathName: 'Research destinations',
    focus: { state: 'active', assignmentId: 'retired-tab' },
    classroomState: { revision: 2, restrictions: { focus: { active: true, assignmentId: 'retired-tab' }, screenLock: { active: true } } } });
  const { page, harness, row, posts } = fixture;
  assert.equal(await page.getByTestId('button-stop-focus-targets').count(), 0);
  assert.equal(await page.getByTestId('button-stop-focus-' + STUDENT_ID).count(), 0);
  await page.getByTestId('button-close-tabs-dialog').click();
  const lock = page.getByTestId('button-lock-toggle-' + STUDENT_ID);
  let completed = false;
  await page.route('**/api/classpilot/commands/focus-*/status?*', route => route.fulfill({ json: {
    command: { id: 'focus-1', ...posts[0], targets: [{ studentId: STUDENT_ID, status: completed ? 'completed' : 'received' }] },
  } }));
  assert.equal(await lock.getAttribute('aria-label'), 'Stop Focus');
  await lock.click(); await waitUntil(() => posts.length === 1, 'one Stop sends one command');
  assert.equal(await page.getByRole('menu').count(), 0);
  assert.deepEqual(posts[0].commandPayload, { screenOnly: true }); assert.equal(posts[0].commandType, 'unlock-screen');
  await page.clock.runFor(1000); assert.equal(posts.length, 1); assert.equal(await lock.getAttribute('data-lock-state'), 'locked');
  completed = true;
  await refreshFocusStudent(fixture, { ...row, screenLocked: false, focus: { state: 'inactive' },
    classroomState: { revision: 3, restrictions: { focus: { active: false }, screenLock: { active: false }, flightPath: { active: true } } } });
  await page.clock.runFor(1000);
  await waitUntil(async () => await lock.getAttribute('aria-busy') === 'false', 'release requires browser confirmation');
  assert.equal(await lock.getAttribute('data-lock-state'), 'unlocked');
  await page.getByTestId('badge-scene-' + STUDENT_ID).getByText('Research destinations').waitFor();
  assert.equal(posts.length, 1); assert.deepEqual(harness.pageErrors, []);
});

test('automatic Flight Path turns off the entire owned session, preserves selection, and stays off after refresh', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(30_000);
  await page.clock.install({ time: new Date('2026-08-25T13:01:00Z') });
  const rows = [student({ flightPathActive: true, activeFlightPathName: 'Research destinations' }), student({ studentId: SIGNED_OUT_STUDENT_ID, studentName: 'Blair Student', flightPathActive: true, activeFlightPathName: 'Research destinations' })];
  const aggregate = aggregateController({ scoped: success(rows) });
  const live = { ...teachingSession(), lifecycle: { kind: 'scheduled', state: 'active' }, summaryTrigger: 'scheduled_end' };
  const harness = await configureDashboard(page, { aggregate, userRole: 'teacher', activeSession: live, allSessions: [live], acknowledgeSessionSubscriptions: true });
  let stopped = false;
  const posts = [];
  await page.route('**/api/classpilot/teaching-sessions/*/automatic-flight-path', route => route.fulfill({ json: {
    automaticFlightPath: { schemaVersion: 1, revision: stopped ? 2 : 1, status: stopped ? 'off' : 'active', name: 'Research destinations', flightPathId: 'flight-a', assignmentId: 'auto-a' },
    canStop: !stopped, summary: stopped ? { off: 2 } : { applied: 1, pending: 1, failed: 0, unavailable: 0, overridden: 0 },
    students: rows.map((row, index) => ({ studentId: row.studentId, automatic: !stopped, status: stopped ? 'off' : index ? 'pending' : 'applied' })),
  } }));
  await page.route('**/api/classpilot/commands', async route => {
    posts.push({ body: route.request().postDataJSON(), schoolId: route.request().headers()['x-school-id'] });
    stopped = true;
    await route.fulfill({ json: { command: { id: 'stop-auto', targets: rows.map(row => ({ studentId: row.studentId, status: 'received' })) } } });
  });
  await page.goto(`${baseURL}/classpilot`);
  try { await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor(); }
  catch (error) { assert.fail(`${error.message}\n${JSON.stringify({ pageErrors: harness.pageErrors, body: (await page.locator('body').innerText()).slice(0, 5000) })}`); }
  await harness.authenticateWebSocket();
  const status = page.getByTestId('automatic-flight-path-status');
  await status.getByText('Automatic Flight Path: Research destinations').waitFor();
  await page.getByTestId(`badge-automatic-flight-path-${SIGNED_OUT_STUDENT_ID}`).getByText('Automatic · Pending').waitFor();
  assert.equal(await page.getByTestId(`badge-scene-${SIGNED_OUT_STUDENT_ID}`).count(), 0, 'a pending automatic restriction cannot display an applied path badge');
  await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await page.getByTestId('badge-selection-count').getByText(/1 selected/).waitFor();
  assert.match(await status.innerText(), /1 applied · 1 pending · 0 failed · 0 unavailable · 0 manual override · 0 off/);
  if (process.env.AUTOMATIC_FLIGHT_PATH_QA_DIR) { mkdirSync(process.env.AUTOMATIC_FLIGHT_PATH_QA_DIR, { recursive: true }); await page.screenshot({ path: path.join(process.env.AUTOMATIC_FLIGHT_PATH_QA_DIR, 'automatic-flight-path-dashboard-desktop.png'), fullPage: true }); }
  await status.getByRole('button', { name: 'Turn off for this session' }).click();
  await status.getByText(/Off for this session/).waitFor();
  assert.deepEqual(posts, [{ schoolId: SCHOOL_ID, body: { teachingSessionId: OWN_SESSION_ID, targetScope: 'class', commandType: 'remove-flight-path', commandPayload: {}, stopAutomaticFlightPath: { expectedRevision: 1 } } }]);
  assert.equal(await page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).getAttribute('data-state'), 'checked');
  await page.reload();
  await status.getByText(/Off for this session/).waitFor();
  assert.equal(await status.getByRole('button', { name: 'Turn off for this session' }).count(), 0);
  assert.equal(posts.length, 1, 'refresh never reissues a command');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await status.evaluate(node => node.scrollWidth <= node.clientWidth), true);
  if (process.env.AUTOMATIC_FLIGHT_PATH_QA_DIR) await page.screenshot({ path: path.join(process.env.AUTOMATIC_FLIGHT_PATH_QA_DIR, 'automatic-flight-path-dashboard-mobile.png'), fullPage: true });
  assert.deepEqual(harness.pageErrors, []);
});

test('Classroom picker uses the current Dashboard authority and explicit student targets', { timeout: 60_000 }, async context => {
  const { page, harness, posts } = await focusBrowserFixture(context);
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.route('**/api/classroom/courses?*', route => route.fulfill({ json: { courses: [{ id: 'course-a', name: 'Synthetic Classroom course' }] } }));
  await page.route('**/api/classroom/courses/course-a/resources', route => route.fulfill({ json: { resources: [{ id: 'assignment-a', title: 'Synthetic assignment', links: [{ title: 'Assignment page', url: 'https://lesson.example.edu/task' }] }] } }));
  const statusReads = [];
  await page.route('**/api/classpilot/commands/focus-1/status?*', async route => {
    statusReads.push(route.request().url());
    await route.fulfill({ json: { command: { id: 'focus-1', ...posts[0], targets: [{ studentId: STUDENT_ID, status: 'completed' }] } } });
  });
  await page.getByTestId('button-classroom-assignments').click();
  await page.getByLabel('Course', { exact: true }).selectOption('course-a');
  await page.getByLabel('Assignment or material').selectOption('assignment-a');
  assert.equal(await page.getByRole('button', { name: 'Open + Focus', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Open as Lesson', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Open assignment', exact: true }).click();
  await page.getByLabel('Classroom action results').getByText('Received; awaiting confirmation', { exact: true }).waitFor();
  await page.clock.fastForward(1000);
  await page.getByLabel('Classroom action results').getByText('Opened', { exact: true }).waitFor();
  assert.deepEqual(posts, [{ teachingSessionId: OWN_SESSION_ID, targetScope: 'students', targetStudentIds: [STUDENT_ID],
    commandType: 'open-tab', commandPayload: { url: 'https://lesson.example.edu/task' } }]);
  assert.equal(new URL(statusReads[0]).searchParams.get('teachingSessionId'), OWN_SESSION_ID);
  assert.deepEqual(harness.pageErrors, []);
});

test('Bring Forward bind duplicate URLs to the selected opaque tab and keep received pending until completion', { timeout: 60_000 }, async context => {
  const { page, harness, posts } = await focusBrowserFixture(context);
  assert.equal(await page.getByTestId(`tab-row-${STUDENT_ID}-opaque-first`).getByText('Active', { exact: true }).count(), 1);
  assert.equal(await page.getByTestId(`tab-row-${STUDENT_ID}-opaque-second`).getByText('Active', { exact: true }).count(), 0);
  if (process.env.FOCUS_UI_QA_DIR) {
    mkdirSync(process.env.FOCUS_UI_QA_DIR, { recursive: true });
    await page.screenshot({ path: path.join(process.env.FOCUS_UI_QA_DIR, 'focus-desktop.png'), fullPage: true });
  }
  await page.getByTestId('button-bring-forward-opaque-second').click();
  await page.getByTestId(`tab-result-${STUDENT_ID}`).getByText(/received/).waitFor();
  assert.deepEqual(posts[0], { teachingSessionId: OWN_SESSION_ID, targetScope: 'students', targetStudentIds: [STUDENT_ID],
    commandType: 'activate-tab', commandPayload: { tabTargets: [{ studentId: STUDENT_ID, tabRef: 'opaque-second', observedRevision: 7 }] } });
  await page.getByTestId('tab-command-results').getByText('Bring Forward: awaiting confirmation', { exact: true }).waitFor();
  await harness.sendWebSocketMessage({ type: 'classpilot-command-update', schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID,
    command: { id: 'focus-1', schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID, commandType: 'activate-tab',
      targets: [{ studentId: STUDENT_ID, status: 'completed' }] } });
  await page.getByTestId(`tab-result-${STUDENT_ID}`).getByText(/completed/).waitFor();
  await page.getByTestId('button-bring-forward-opaque-first').click();
  await waitUntil(() => posts.length === 2, 'Bring Forward must post its selected exact target');
  assert.equal(posts[1].commandType, 'activate-tab');
  assert.deepEqual(posts[1].commandPayload, { tabTargets: [{ studentId: STUDENT_ID, tabRef: 'opaque-first', observedRevision: 7 }] });
  assert.deepEqual(harness.pageErrors, []);
});

test('Bring Forward rejects advertised but withdrawn capability without exposing old Focus actions', { timeout: 60_000 }, async context => {
  const { page, harness, posts } = await focusBrowserFixture(context, {
    acceptedCapabilities: {}, extensionCapabilities: { scopedAuthorityChecksV1: true, focusTabV1: true } });
  assert.equal(await page.getByTestId('button-bring-forward-opaque-first').isDisabled(), true);
  assert.equal(await page.getByTestId('button-focus-tab-opaque-first').count(), 0);
  assert.equal(await page.getByTestId('button-stop-focus-' + STUDENT_ID).count(), 0);
  assert.deepEqual(posts, []); assert.deepEqual(harness.pageErrors, []);
});

test('Bring Forward retain a completed acknowledgement that arrives before the HTTP creation response', { timeout: 60_000 }, async context => {
  const { page, harness } = await focusBrowserFixture(context);
  let finishResponse;
  let started = false;
  const gate = new Promise(resolve => { finishResponse = resolve; });
  context.after(() => finishResponse());
  await page.route('**/api/commands', async route => {
    const body = route.request().postDataJSON(); started = true;
    await gate;
    await route.fulfill({ json: { command: { id: 'early-ack', ...body,
      targets: [{ studentId: STUDENT_ID, status: 'pending' }] } } });
  });
  await page.getByTestId('button-bring-forward-opaque-first').click();
  await waitUntil(() => started, 'Hold the HTTP response after creating the command');
  await harness.sendWebSocketMessage({ type: 'classpilot-command-update', schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID,
    command: { id: 'early-ack', schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID, commandType: 'activate-tab',
      targets: [{ studentId: STUDENT_ID, status: 'completed' }] } });
  finishResponse();
  await page.getByTestId(`tab-result-${STUDENT_ID}`).getByText(/completed/).waitFor();
  await page.getByTestId('tab-command-results').getByText('Bring Forward: device confirmation received', { exact: true }).waitFor();
  assert.deepEqual(harness.pageErrors, []);
});

test('unified Focus: toolbar Stop freezes selected students and survives lost monitoring', { timeout: 60_000 }, async context => {
  const fixture = await focusBrowserFixture(context, { screenLocked: true });
  const { page, harness, row, posts } = fixture;
  await page.getByTestId('button-close-tabs-dialog').click();
  await page.getByTestId('checkbox-select-student-' + STUDENT_ID).click();
  await page.getByTestId('button-unlock-screen').click();
  await page.getByTestId('dialog-stop-focus').waitFor();
  assert.deepEqual(await page.getByTestId('command-recipients-list').locator('li').allInnerTexts(), ['Ada Student']);
  await refreshFocusStudent(fixture, { ...row, status: 'offline', realtimeObservedAt: '2026-08-25T12:00:00Z', lastSeenAt: null });
  await page.getByTestId('button-confirm-stop-focus').click();
  await waitUntil(() => posts.length === 1, 'Stop retains its selected restriction when monitoring is lost');
  assert.deepEqual(posts[0], { teachingSessionId: OWN_SESSION_ID, targetScope: 'students', targetStudentIds: [STUDENT_ID],
    commandType: 'unlock-screen', commandPayload: { screenOnly: true } });
  assert.deepEqual(harness.pageErrors, []);
});

test('classroom command buttons stay on one scrollable row without hiding Focus guidance', { timeout: 60_000 }, async context => {
  const { page, harness, posts } = await focusBrowserFixture(context);
  await page.getByTestId('button-close-tabs-dialog').click();
  const toolbar = page.locator('[data-class-tools-toolbar]');
  const buttonIds = ['button-open-tab', 'button-tabs', 'button-classroom-assignments', 'button-lock-screen',
    'button-unlock-screen', 'button-apply-flight-path', 'button-flight-path-menu',
    'button-apply-block-list', 'button-block-list-menu', 'button-sign-out-students'];
  for (const width of [1849, 1440, 900, 640, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await toolbar.scrollIntoViewIfNeeded();
    const layout = await toolbar.evaluate((node, ids) => {
      const buttons = ids.map(id => node.querySelector(`[data-testid="${id}"]`).getBoundingClientRect().toJSON());
      return { buttons, hint: node.querySelector('[data-testid="focus-selection-hint"]').getBoundingClientRect().toJSON(),
        viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, toolbar: node.getBoundingClientRect().toJSON() };
    }, buttonIds);
    assert.ok(layout.buttons.every(button => Math.abs(button.top - layout.buttons[0].top) < 1),
      `All classroom commands must share one row at ${width}px: ${layout.buttons.map(button => button.top).join(', ')}`);
    assert.ok(layout.hint.top >= Math.max(...layout.buttons.map(button => button.bottom)), 'Focus selection guidance stays below the complete button row');
    assert.ok(layout.toolbar.right <= layout.viewport + 1, 'Toolbar remains within the viewport');
    assert.ok(layout.documentWidth <= layout.viewport + 1, `Toolbar must not widen the page at ${width}px`);
    if (width >= 1440) assert.ok(layout.buttons.at(-1).right <= layout.toolbar.right + 1, 'All commands fit the desktop row without scrolling');
  }
  const scrollRegion = toolbar.getByRole('region', { name: 'Classroom controls', exact: true });
  assert.equal(await scrollRegion.getAttribute('tabindex'), '0', 'Overflow controls can be scrolled with the keyboard');
  await scrollRegion.focus();
  await scrollRegion.press('ArrowRight');
  await waitUntil(async () => await scrollRegion.evaluate(node => node.scrollLeft > 0), 'Keyboard scrolling reaches overflow controls');
  await page.getByTestId('button-sign-out-students').scrollIntoViewIfNeeded();
  const finalButtonVisible = await scrollRegion.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    const last = node.querySelector('[data-testid="button-sign-out-students"]').getBoundingClientRect();
    return node.scrollLeft > 0 && last.left >= bounds.left - 1 && last.right <= bounds.right + 1;
  });
  assert.equal(finalButtonVisible, true, 'The final command stays reachable on a narrow screen');
  for (const [trigger, item] of [['button-flight-path-menu', 'button-flight-path-status'], ['button-block-list-menu', 'button-block-list-status']]) {
    await page.getByTestId(trigger).click();
    assert.equal(await page.getByTestId(item).isVisible(), true, 'Split-menu actions remain visible outside the scrolling row');
    await page.keyboard.press('Escape');
  }
  await page.getByTestId('checkbox-select-student-' + STUDENT_ID).click();
  assert.match(await page.getByTestId('focus-selection-hint').innerText(), /1 selected student/);
  assert.deepEqual(posts, [], 'Scrolling, menus, and checkbox selection must not send commands');
  assert.deepEqual(harness.pageErrors, []);
});

test('Bring Forward discard a late command response after the assignment changes and fit a narrow viewport', { timeout: 60_000 }, async context => {
  const { page, harness } = await focusBrowserFixture(context);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.getByTestId('dialog-tabs').evaluate(node => node.scrollWidth <= node.clientWidth), true);
  if (process.env.FOCUS_UI_QA_DIR) {
    mkdirSync(process.env.FOCUS_UI_QA_DIR, { recursive: true });
    await page.screenshot({ path: path.join(process.env.FOCUS_UI_QA_DIR, 'focus-mobile.png'), fullPage: true });
  }
  let finishCommand;
  let started = false;
  const gate = new Promise(resolve => { finishCommand = resolve; });
  context.after(() => finishCommand());
  await page.route('**/api/commands', async route => {
    const body = route.request().postDataJSON(); started = true;
    await gate;
    await route.fulfill({ json: { command: { id: 'late-focus', ...body,
      targets: [{ studentId: STUDENT_ID, status: 'completed' }] } } });
  });
  await page.getByTestId('button-bring-forward-opaque-first').click();
  await waitUntil(() => started, 'The original assignment command must be in flight');
  harness.setActiveSession(null);
  harness.setAllSessions([]);
  await page.evaluate(async () => {
    const { queryClient } = await import('/src/lib/queryClient.js');
    await queryClient.refetchQueries({ queryKey: ['/api/sessions/active'] });
    await queryClient.refetchQueries({ queryKey: ['/api/sessions/all'] });
  });
  await page.getByTestId('dialog-tabs').waitFor({ state: 'hidden' });
  finishCommand();
  await page.waitForFunction(async () => {
    const { queryClient } = await import('/src/lib/queryClient.js');
    return queryClient.getMutationCache().getAll().some(mutation => mutation.state.variables?.tab?.tabRef === 'opaque-first'
      && mutation.state.status === 'error');
  });
  assert.equal(await page.getByTestId('tab-command-results').count(), 0);
  assert.deepEqual(harness.pageErrors, []);
});

test('admin Dashboard ignores a persisted grade filter and retains its student controls after reload', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context, { plugins: chatBaselinePlugins() });
  const page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem('classpilot-selected-grade', '6'));
  const rows = [
    student({ gradeLevel: '5' }),
    student({ studentId: SIGNED_OUT_STUDENT_ID, studentName: 'Bea Student', studentEmail: 'bea@example.edu', gradeLevel: '6' }),
  ];
  const aggregate = aggregateController({ school: success({ students: rows }) });
  const harness = await configureDashboard(page, {
    aggregate, userRole: 'admin', activeSession: null, gradeLevels: ['5', '6'],
  });
  await page.goto(`${baseURL}/classpilot`);
  for (const phase of ['initial load', 'reload']) {
    if (phase === 'reload') await page.reload();
    // Grade 6 establishes that the saved-filter cohort loaded before asserting
    // that grade 5 is also visible, so a baseline failure is not a load failure.
    await page.getByTestId(`card-student-${rows[1].studentId}`).waitFor();
    await page.getByTestId(`card-student-${rows[0].studentId}`).waitFor({ timeout: 5000 });
    assert.equal(await page.locator('[data-testid^="tab-grade-"]').count(), 0, `${phase}: the obsolete grade chips must not return`);
    for (const testId of ['button-student-data-tab', 'button-view-class-students', 'button-view-available-students', 'button-view-claimed-students']) {
      assert.equal(await page.getByTestId(testId).isVisible(), true, `${phase}: ${testId} stays available`);
    }
    await assertPickupView(page, 'class');
    assert.equal(await page.evaluate(() => localStorage.getItem('classpilot-selected-grade')), '6', 'The legacy persisted value is inert, not silently rewritten');
  }
  assert.ok(aggregate.completedRequests.length >= 2, 'Both loads use the authorized school aggregate');
  assert.ok(aggregate.requests.every(request => request.teachingSessionId === null && request.supervisionContextId === null), 'No class or supervision authority is invented');
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});

async function numericSupervisionBadge(page, testId) {
  return page.getByTestId(testId).locator(':scope > span').allTextContents()
    .then(values => values.map(value => value.trim()).filter(value => /^\d+$/.test(value)).map(Number));
}

async function waitForSupervisionBadges(page, { claimed, coverage }) {
  await page.waitForFunction(expected => {
    const count = id => {
      const button = document.querySelector(`[data-testid="${id}"]`);
      if (!button || button.querySelector('[aria-label$="count unavailable"]')) return null;
      return Array.from(button.querySelectorAll(':scope > span'))
        .map(span => span.textContent.trim()).filter(text => /^\d+$/.test(text)).map(Number);
    };
    const matches = (actual, value) => actual !== null && (value === 0 ? actual.length === 0 || actual.every(item => item === 0) : actual.length === 1 && actual[0] === value);
    return matches(count('button-view-claimed-students'), expected.claimed)
      && matches(count('button-coverage-tab'), expected.coverage);
  }, { claimed, coverage });
}

test('supervision badge counts update on Class after partial and final release without reopening Claimed', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const rows = Array.from({ length: 20 }, (_, index) => ({
    ...testingStudent(`ffffffff-ffff-4fff-8fff-${String(index).padStart(12, '0')}`, OWN_TESTING_CONTEXT_ID),
    status: 'offline', loginState: 'not_logged_in', isLoggedIn: false, commandable: false,
    activityState: 'signed_out', monitoringState: 'not_expected',
    lastSeenAt: null, realtimeObservedAt: null, realtimeBinding: null,
  }));
  const summary = count => ({
    ...ownSupervisionSummary(count ? [{ id: OWN_TESTING_CONTEXT_ID, name: 'Other', activeStudentCount: count }] : []),
    claimedStudentCount: count, activeContextCount: count ? 1 : 0,
  });
  const harness = await configureDashboard(page, {
    aggregate: aggregateController(), coverageSummary: summary(20), claimedStudents: rows,
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`card-student-${rows.at(-1).studentId}`).waitFor();
  await waitForSupervisionBadges(page, { claimed: 20, coverage: 1 });
  await harness.authenticateWebSocket();
  await page.getByTestId('button-view-class-students').click();
  await assertPickupView(page, 'class');
  const readsBeforeRelease = harness.claimedRosterRequests.length;
  // Keep the former roster cached: the fresh summary must control badges even
  // when this view has not fetched the later roster yet.
  harness.setCoverageSummary(summary(7));
  harness.setClaimedStudents(rows.slice(0, 7));
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await waitForSupervisionBadges(page, { claimed: 7, coverage: 1 });
  await assertPickupView(page, 'class');

  harness.setCoverageSummary(summary(0));
  harness.setClaimedStudents([]);
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await waitForSupervisionBadges(page, { claimed: 0, coverage: 0 });
  await page.clock.fastForward(10_100);
  await waitForSupervisionBadges(page, { claimed: 0, coverage: 0 });
  await assertPickupView(page, 'class');
  assert.equal(harness.claimedRosterRequests.length, readsBeforeRelease, 'Class updates its badges without polling an invisible student roster');
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('supervision badges do not resurrect an expired cached context while refresh is unavailable', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const endsAt = new Date(TESTING_TIME.getTime() + 30_000).toISOString();
  const summary = {
    ...ownSupervisionSummary([{ id: OWN_TESTING_CONTEXT_ID, name: 'Other', endsAt, activeStudentCount: 1 }]),
    activeContextCount: 1, claimedStudentCount: 1,
  };
  let unavailable = false;
  const harness = await configureDashboard(page, {
    aggregate: aggregateController(),
    coverageSummary: () => unavailable ? { status: 503, body: { error: 'Temporary summary failure' } } : summary,
    claimedStudents: [testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID)],
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await waitForSupervisionBadges(page, { claimed: 1, coverage: 1 });
  await harness.authenticateWebSocket();
  await page.getByTestId('button-view-class-students').click();
  unavailable = true;
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await page.clock.fastForward(31_500);
  await page.waitForFunction(() => !Array.from(document.querySelector('[data-testid="button-view-claimed-students"]')?.querySelectorAll(':scope > span') || []).some(span => /^\s*[1-9]\d*\s*$/.test(span.textContent)));
  assert.deepEqual(await numericSupervisionBadge(page, 'button-view-claimed-students'), [], 'Expired personal assignments cannot return through cached roster length');
  assert.deepEqual(await numericSupervisionBadge(page, 'button-coverage-tab'), [], 'A failed summary cannot keep claiming that an expired Coverage context is active');
  await assertPickupView(page, 'class');
  await page.clock.fastForward(20_000);
  assert.deepEqual(await numericSupervisionBadge(page, 'button-view-claimed-students'), []);
  assert.deepEqual(await numericSupervisionBadge(page, 'button-coverage-tab'), []);
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('personal supervision badge uses owned counts rather than schoolwide administrator totals', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const harness = await configureDashboard(page, {
    aggregate: aggregateController(),
    coverageSummary: { ...ownSupervisionSummary([]), activeContextCount: 9, claimedStudentCount: 180 },
    claimedStudents: [testingStudent(STUDENT_ID, OTHER_TESTING_CONTEXT_ID, OTHER_TEACHER_ID)],
  });
  await page.goto(`${baseURL}/classpilot`);
  await waitForSupervisionBadges(page, { claimed: 0, coverage: 9 });
  await assertPickupView(page, 'class');
  assert.deepEqual(harness.claimedRosterRequests, [], 'Schoolwide administrator context counts do not launch a personal roster');
  harness.setCoverageSummary({
    ...ownSupervisionSummary([{ id: OWN_TESTING_CONTEXT_ID, name: 'Other', activeStudentCount: 2 }]),
    activeContextCount: 9, claimedStudentCount: 180,
  });
  harness.setClaimedStudents([testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID), testingStudent(SIGNED_OUT_STUDENT_ID, OWN_TESTING_CONTEXT_ID)]);
  await harness.authenticateWebSocket();
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await waitForSupervisionBadges(page, { claimed: 2, coverage: 9 });
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('supervision badge read failures are unknown and Retry keeps the selected Class view', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  let unavailable = true;
  let count = 2;
  const summary = () => ({
    ...ownSupervisionSummary(count ? [{ id: OWN_TESTING_CONTEXT_ID, name: 'Other', activeStudentCount: count }] : []),
    activeContextCount: count ? 1 : 0, claimedStudentCount: count,
  });
  const harness = await configureDashboard(page, {
    aggregate: aggregateController(),
    coverageSummary: () => unavailable ? { status: 503, body: { error: 'Temporary summary failure' } } : summary(),
    claimedStudents: [testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID), testingStudent(SIGNED_OUT_STUDENT_ID, OWN_TESTING_CONTEXT_ID)],
  });
  await page.goto(`${baseURL}/classpilot`);
  await assertPickupView(page, 'class');
  await waitUntil(() => harness.coverageSummaryRequests.length > 0, 'Summary must be requested');
  await page.clock.fastForward(2_000);
  await page.getByLabel('Room student count unavailable', { exact: true }).waitFor();
  await page.getByLabel('Active supervision count unavailable', { exact: true }).waitFor();
  assert.deepEqual(await numericSupervisionBadge(page, 'button-view-claimed-students'), []);
  assert.deepEqual(await numericSupervisionBadge(page, 'button-coverage-tab'), []);
  await page.getByText('Supervision counts could not refresh.', { exact: true }).waitFor();

  // Selecting Class explicitly must survive both retry and a later failure.
  await page.getByTestId('button-view-class-students').click();
  unavailable = false;
  await page.getByRole('button', { name: 'Retry supervision refresh', exact: true }).click();
  await waitForSupervisionBadges(page, { claimed: 2, coverage: 1 });
  await assertPickupView(page, 'class');
  await harness.authenticateWebSocket();
  unavailable = true;
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await page.clock.fastForward(2_000);
  await page.getByLabel('Room student count unavailable', { exact: true }).waitFor();
  await page.getByLabel('Active supervision count unavailable', { exact: true }).waitFor();
  assert.deepEqual(await numericSupervisionBadge(page, 'button-view-claimed-students'), [], 'A cached positive count is visibly uncertain after a failed refresh');
  count = 0;
  unavailable = false;
  await page.getByRole('button', { name: 'Retry supervision refresh', exact: true }).click();
  await waitForSupervisionBadges(page, { claimed: 0, coverage: 0 });
  await assertPickupView(page, 'class');
  assert.equal(await page.getByLabel('Room student count unavailable', { exact: true }).count(), 0);
  assert.deepEqual(harness.coverageMutationRequests, [], 'Retry repeats reads only');
  assert.deepEqual(harness.pageErrors, []);
});

test('supervision badge remains unknown for legacy or malformed own metadata while manual Claimed stays accessible', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  for (const ownership of [{}, { ownSupervisionContexts: [{ id: OWN_TESTING_CONTEXT_ID, activeStudentCount: 'bad', endsAt: 'invalid' }] }]) {
    const page = await browser.newPage();
    await page.clock.install({ time: TESTING_TIME });
    const harness = await configureDashboard(page, {
      aggregate: aggregateController(),
      coverageSummary: { schoolId: SCHOOL_ID, viewerId: ADMIN_ID, activeContextCount: 3, claimedStudentCount: 99, ...ownership },
      claimedStudents: [testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID)],
    });
    await page.goto(`${baseURL}/classpilot`);
    await page.getByLabel('Room student count unavailable', { exact: true }).waitFor();
    await assertPickupView(page, 'class');
    assert.deepEqual(await numericSupervisionBadge(page, 'button-coverage-tab'), [3]);
    assert.deepEqual(harness.claimedRosterRequests, []);
    await page.getByTestId('button-view-claimed-students').click();
    await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
    await page.getByLabel('Room student count unavailable', { exact: true }).waitFor();
    assert.deepEqual(await numericSupervisionBadge(page, 'button-view-claimed-students'), [], 'The cached manually loaded roster is not substituted for unknown ownership metadata');
    assert.deepEqual(harness.coverageMutationRequests, []);
    assert.deepEqual(harness.pageErrors, []);
    await page.close();
  }
});

test('the first valid supervision summary refreshes a manually loaded roster after unavailable metadata', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  let ready = false;
  const rows = [testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID), testingStudent(SIGNED_OUT_STUDENT_ID, OWN_TESTING_CONTEXT_ID)];
  const harness = await configureDashboard(page, {
    aggregate: aggregateController(),
    coverageSummary: () => ready ? {
      ...ownSupervisionSummary([{ id: OWN_TESTING_CONTEXT_ID, name: 'Other', activeStudentCount: 2 }]),
      activeContextCount: 1, claimedStudentCount: 2,
    } : { status: 503, body: { error: 'Summary not yet available' } },
    claimedStudents: () => ready ? rows : rows.slice(0, 1),
  });
  await page.goto(`${baseURL}/classpilot`);
  await assertPickupView(page, 'class');
  await page.clock.fastForward(2_000);
  await page.getByTestId('button-view-claimed-students').click();
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await page.getByLabel('Room student count unavailable', { exact: true }).waitFor();
  const earlierReads = harness.claimedRosterRequests.length;
  ready = true;
  // Refresh just the lightweight summary, as its independent polling does.
  // A socket event also invalidates the roster and would conceal this race.
  await page.evaluate(async ({ schoolId, viewerId }) => {
    const { queryClient } = await import('/src/lib/queryClient.js');
    await queryClient.refetchQueries({ queryKey: ['/api/coverage/summary', schoolId, viewerId], exact: true });
  }, { schoolId: SCHOOL_ID, viewerId: ADMIN_ID });
  await waitForSupervisionBadges(page, { claimed: 2, coverage: 1 });
  await page.getByTestId(`card-student-${SIGNED_OUT_STUDENT_ID}`).waitFor();
  assert(harness.claimedRosterRequests.length > earlierReads, 'The first authoritative metadata refreshes the old manual roster without waiting for polling');
  await assertPickupView(page, 'claimed');
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('a confirmed reviewed room claim retains exact membership while its summary fails and retries only reads', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  let phase = 'initial';
  let pendingSummaryStarted = false;
  let releaseSummary;
  const summaryGate = new Promise(resolve => { releaseSummary = resolve; });
  context.after(() => releaseSummary());
  const room = scheduledTestingActivity({ id: OWN_TESTING_CONTEXT_ID, name: 'My room', purpose: 'claim', contextType: 'temporary_room',
    source: 'ad_hoc_supervision', teacherId: ADMIN_ID, staffIds: [ADMIN_ID], contextAuthorityRevision: '1', studentCount: 1,
    startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z' });
  const row = { ...testingStudent(STUDENT_ID, room.id), contextAuthorityRevision: '1' };
  const harness = await configureDashboard(page, {
    aggregate: aggregateController({ scoped: success([row]) }),
    dashboardActivity: scheduledActivityResponse(null, { serverTime: TESTING_TIME.toISOString() }),
    availableStudents: [{ ...testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID), supervisionState: 'online_unassigned', classes: [] }],
    coverageSummary: async () => {
      if (phase === 'initial') return { ...ownSupervisionSummary([]), activeContextCount: 0, claimedStudentCount: 0 };
      if (phase === 'pending') {
        pendingSummaryStarted = true;
        await summaryGate;
        return { status: 503, body: { error: 'The committed supervision summary could not refresh' } };
      }
      return { ...ownSupervisionSummary([{ id: room.id, name: 'My room' }]), activeContextCount: 1, claimedStudentCount: 1 };
    },
    claimedStudents: () => phase === 'ready' ? [testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID)]
      : { status: 503, body: { error: 'The committed supervision roster could not refresh' } },
    claimResponse: async () => {
      phase = 'pending';
      harness.setDashboardActivity({ ...scheduledActivityResponse(null, { serverTime: TESTING_TIME.toISOString() }), room });
      return { context: { ...room, assignedStaffId: ADMIN_ID } };
    },
  });
  await installRoomPreview(page, [row]);
  await page.goto(`${baseURL}/classpilot`);
  await waitForSupervisionBadges(page, { claimed: 0, coverage: 0 });
  await page.getByTestId('button-view-available-students').click();
  await page.getByTestId('button-claim-all-students').click();
  await page.getByTestId('review-supervision').click();
  await page.getByTestId('confirm-supervision-review').click();
  await assertPickupView(page, 'claimed');
  await waitUntil(() => pendingSummaryStarted, 'The committed claim must request a fresh supervision summary');
  await page.getByTestId('temporary-room-controls').waitFor();
  assert.deepEqual(await numericSupervisionBadge(page, 'button-view-claimed-students'), [1], 'The exact activity room count remains known independently of summary recovery');
  releaseSummary();
  await page.clock.fastForward(2_000);
  await page.getByTestId('supervision-results').waitFor();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await page.getByLabel('Active supervision count unavailable', { exact: true }).waitFor();
  phase = 'ready';
  await page.evaluate(async () => { const { queryClient } = await import('/src/lib/queryClient.js'); await queryClient.refetchQueries({ queryKey: ['/api/coverage/summary'] }); });
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await waitForSupervisionBadges(page, { claimed: 1, coverage: 1 });
  await assertPickupView(page, 'claimed');
  assert.equal(harness.coverageMutationRequests.length, 1, 'The successful claim is never repeated while recovering its read state');
  assert.equal(harness.coverageMutationRequests[0].pathname, '/api/coverage/claim');
  assert.deepEqual(harness.pageErrors, []);
});

test('assigned testing opens only the own roster and respects explicit view choices without changing assignments', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const own = testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID);
  const other = testingStudent(SIGNED_OUT_STUDENT_ID, OTHER_TESTING_CONTEXT_ID, OTHER_TEACHER_ID);
  const harness = await configureDashboard(page, {
    aggregate: aggregateController(), coverageSummary: ownTestingSummary([OWN_TESTING_CONTEXT_ID]),
    claimedStudents: [own, other],
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('assigned-testing-notice').waitFor();
  await assertPickupView(page, 'claimed');
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  assert.equal(await page.getByTestId(`card-student-${SIGNED_OUT_STUDENT_ID}`).count(), 0, 'Automatic selection filters out another administrator-visible testing group');
  assert.equal((await page.getByTestId('text-online-count').innerText()).trim(), '1');
  await harness.authenticateWebSocket();

  await page.getByTestId('button-view-claimed-students').click();
  await page.getByTestId('assigned-testing-notice').waitFor({ state: 'hidden' });
  assert.equal(await page.getByTestId(`card-student-${SIGNED_OUT_STUDENT_ID}`).count(), 0, 'Manual Claimed remains personal for administrators');
  for (const choice of ['available', 'class', 'claimed']) {
    await page.getByTestId(`button-view-${choice}-students`).click();
    await assertPickupView(page, choice);
    const before = harness.coverageSummaryRequests.length;
    await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
    await waitUntil(() => harness.coverageSummaryRequests.length > before, 'Summary notification must reconcile while an explicit view is selected');
    await page.clock.fastForward(10_100);
    await assertPickupView(page, choice);
    assert.equal(await page.getByTestId('assigned-testing-notice').count(), 0, `Manual ${choice} survives notification and polling`);
  }
  harness.setCoverageSummary(ownTestingSummary([]));
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await page.clock.fastForward(10_100);
  await assertPickupView(page, 'claimed');
  assert.equal(await page.getByTestId(`card-student-${SIGNED_OUT_STUDENT_ID}`).count(), 0);
  assert.deepEqual(harness.coverageMutationRequests, [], 'Opening and changing dashboard views must never create, claim, or release supervision');
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('assigned testing reacts to activation, updated rosters, closure and polling while the dashboard stays open', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const harness = await configureDashboard(page, {
    aggregate: aggregateController(), userRole: 'teacher', coverageSummary: ownTestingSummary([]),
  });
  await page.goto(`${baseURL}/classpilot`);
  await assertPickupView(page, 'class');
  await harness.authenticateWebSocket();
  assert.equal(await page.getByTestId('assigned-testing-notice').count(), 0, 'Other staff having active contexts does not trigger my testing view');
  harness.setClaimedStudents([testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID)]);
  harness.setCoverageSummary(ownTestingSummary([OWN_TESTING_CONTEXT_ID]));
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await page.getByTestId('assigned-testing-notice').waitFor();
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await assertPickupView(page, 'claimed');

  harness.setClaimedStudents([testingStudent(SIGNED_OUT_STUDENT_ID, OWN_TESTING_CONTEXT_ID)]);
  const rosterReads = harness.claimedRosterRequests.length;
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await waitUntil(() => harness.claimedRosterRequests.length > rosterReads, 'Claim notifications must refresh the currently assigned roster');
  await page.getByTestId(`card-student-${SIGNED_OUT_STUDENT_ID}`).waitFor();
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor({ state: 'hidden' });

  harness.setCoverageSummary(ownTestingSummary([]));
  harness.setClaimedStudents([]);
  harness.setActiveSession(teachingSession());
  harness.setAllSessions([teachingSession()]);
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await assertPickupView(page, 'class');
  await page.getByTestId('dashboard-activity-title').getByText('Class: Algebra', { exact: true }).waitFor();
  await page.getByTestId('assigned-testing-notice').waitFor({ state: 'hidden' });
  assert.equal(await page.getByTestId(`card-student-${SIGNED_OUT_STUDENT_ID}`).count(), 0, 'Ended assignments do not leave their roster visible');

  harness.setClaimedStudents([testingStudent(MOVED_CLASS_STUDENT_ID, OTHER_TESTING_CONTEXT_ID)]);
  harness.setCoverageSummary(ownTestingSummary([OTHER_TESTING_CONTEXT_ID]));
  const summaryReads = harness.coverageSummaryRequests.length;
  await page.clock.fastForward(10_100);
  await waitUntil(() => harness.coverageSummaryRequests.length > summaryReads, 'A connected WebSocket must not disable the bounded summary reconciliation');
  await page.getByTestId('assigned-testing-notice').waitFor();
  await page.getByTestId(`card-student-${MOVED_CLASS_STUDENT_ID}`).waitFor();
  await assertPickupView(page, 'claimed');
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('assigned testing takes precedence over a regular class while preserving manual Class and administrator Observe choices', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  for (const resolvedSession of [null, teachingSession()]) {
    const page = await browser.newPage();
    await page.clock.install({ time: TESTING_TIME });
    let resolveSession;
    const gate = new Promise(resolve => { resolveSession = resolve; });
    context.after(() => resolveSession(resolvedSession));
    const harness = await configureDashboard(page, {
      userRole: 'teacher',
      aggregate: aggregateController({ scoped: success([student({ studentId: MOVED_CLASS_STUDENT_ID })]) }),
      activeSession: () => gate, allSessions: resolvedSession ? [resolvedSession] : [],
      coverageSummary: ownTestingSummary([OWN_TESTING_CONTEXT_ID]),
      claimedStudents: [testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID)],
    });
    await page.goto(`${baseURL}/classpilot`);
    await waitUntil(() => harness.coverageSummaryRequests.length > 0 && harness.sessionRequests.includes('/api/sessions/active'), 'Both independent lookups must be in flight');
    await page.getByTestId('assigned-testing-notice').waitFor();
    await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
    await assertPickupView(page, 'claimed');
    assert(harness.claimedRosterRequests.length > 0, 'An authoritative testing assignment can load while the regular class lookup is pending');
    resolveSession(resolvedSession);
    if (resolvedSession) {
      assert.equal(await page.getByTestId(`card-student-${MOVED_CLASS_STUDENT_ID}`).count(), 0, 'Assigned testing takes precedence over the overlapping regular class roster');
      await page.getByTestId('button-view-class-students').click();
      await harness.authenticateWebSocket();
      await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
      await page.clock.fastForward(10_100);
      await assertPickupView(page, 'class');
      await page.getByTestId('dashboard-activity-title').getByText('Class: Algebra', { exact: true }).waitFor();
      assert.equal(await page.getByTestId('assigned-testing-notice').count(), 0);
    }
    assert.deepEqual(harness.coverageMutationRequests, []);
    assert.deepEqual(harness.pageErrors, []);
    await page.close();
  }

  const page = await browser.newPage();
  const observed = teachingSession({ id: OBSERVED_SESSION_ID, groupId: OBSERVED_GROUP_ID, teacherId: OTHER_TEACHER_ID });
  const harness = await configureDashboard(page, {
    aggregate: aggregateController({ scoped: success([student({ studentId: MOVED_CLASS_STUDENT_ID })]) }),
    allSessions: [observed], coverageSummary: ownTestingSummary([]),
    claimedStudents: [testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID)],
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('select-admin-observe').selectOption(OBSERVED_SESSION_ID);
  await page.getByTestId('observe-read-only-banner').waitFor();
  await harness.authenticateWebSocket();
  harness.setCoverageSummary(ownTestingSummary([OWN_TESTING_CONTEXT_ID]));
  const before = harness.coverageSummaryRequests.length;
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await waitUntil(() => harness.coverageSummaryRequests.length > before, 'Observe receives the current testing summary without changing its selected class');
  assert.equal(await page.getByTestId('select-admin-observe').inputValue(), OBSERVED_SESSION_ID);
  assert.equal(await page.getByTestId('assigned-testing-notice').count(), 0);
  await assertObserveEntryPointsUnavailable(page, harness.commandPosts, [MOVED_CLASS_STUDENT_ID], harness.coverageMutationRequests);
  assert.deepEqual(harness.claimedRosterRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('assigned testing rejects delayed summary and roster responses after school and viewer changes', { timeout: 75_000 }, async context => {
  const entry = `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {MemoryRouter} from 'react-router-dom';
    import {QueryClientProvider} from '@tanstack/react-query';
    import {AuthProvider,useAuth} from '/src/contexts/AuthContext.jsx';
    import {LicenseProvider} from '/src/contexts/LicenseContext.jsx';
    import {ThemeProvider} from '/src/contexts/ThemeContext.jsx';
    import {queryClient} from '/src/lib/queryClient.js';
    import Dashboard from '/src/products/classpilot/pages/Dashboard.jsx';
    import '/src/index.css';
    function IdentityBridge(){const auth=useAuth();React.useEffect(()=>{window.__switchTestingSchool=auth.switchSchool;window.__refreshTestingUser=auth.refetchUser;},[auth.switchSchool,auth.refetchUser]);return React.createElement('div',{'data-testid':'testing-viewer'},auth.activeSchoolId+':'+auth.user?.id);}
    createRoot(document.getElementById('root')).render(React.createElement(QueryClientProvider,{client:queryClient},React.createElement(AuthProvider,null,React.createElement(LicenseProvider,null,React.createElement(ThemeProvider,null,React.createElement(MemoryRouter,null,React.createElement(React.Fragment,null,React.createElement(IdentityBridge),React.createElement(Dashboard))))))));
  `;
  const { browser, baseURL } = await assignedTestingBrowser(context, { plugins: [{
    name: 'assigned-testing-identity-fixture',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url !== '/__assigned-testing-identity') return next();
        res.setHeader('Content-Type', 'text/html');
        res.end(await server.transformIndexHtml(req.url, '<!doctype html><html><body><div id="root"></div><script type="module" src="/__assigned-testing-entry.jsx"></script></body></html>'));
      });
    },
    resolveId(id) { if (id === '/__assigned-testing-entry.jsx') return '\0assigned-testing-entry'; },
    load(id) { if (id === '\0assigned-testing-entry') return entry; },
  }] });
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  let viewerId = ADMIN_ID;
  let secondSchoolTesting = false;
  let resolveOldSummary;
  let resolveOldRoster;
  const oldSummaryGate = new Promise(resolve => { resolveOldSummary = resolve; });
  const oldRosterGate = new Promise(resolve => { resolveOldRoster = resolve; });
  context.after(() => { resolveOldSummary(); resolveOldRoster(); });
  const harness = await configureDashboard(page, {
    aggregate: aggregateController(),
    authentication: request => {
      const schoolId = request.headers()['x-school-id'] || SCHOOL_ID;
      return { ...authResponse(), user: { ...authResponse().user, id: viewerId }, activeSchoolId: schoolId,
        memberships: [SCHOOL_ID, SECOND_SCHOOL_ID].map(id => ({ schoolId: id, role: 'admin', schoolName: `School ${id.slice(0, 4)}`, schoolTimezone: 'America/New_York' })) };
    },
    coverageSummary: async request => {
      const schoolId = request.headers()['x-school-id'] || SCHOOL_ID;
      const responseViewerId = viewerId;
      if (schoolId === SCHOOL_ID) {
        await oldSummaryGate;
        return ownTestingSummary([OWN_TESTING_CONTEXT_ID], { schoolId, viewerId: responseViewerId });
      }
      return ownTestingSummary(secondSchoolTesting && responseViewerId === ADMIN_ID ? [OWN_TESTING_CONTEXT_ID] : [], { schoolId, viewerId: responseViewerId });
    },
    claimedStudents: async () => {
      if (viewerId !== ADMIN_ID) return [];
      await oldRosterGate;
      return [testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID)];
    },
  });
  await page.goto(`${baseURL}/__assigned-testing-identity`);
  await waitUntil(() => harness.coverageSummaryRequests.some(request => request.schoolId === SCHOOL_ID), 'School A summary must be pending before switching');
  await page.evaluate(schoolId => window.__switchTestingSchool(schoolId), SECOND_SCHOOL_ID);
  await page.waitForFunction(expected => document.querySelector('[data-testid="testing-viewer"]')?.textContent === expected, `${SECOND_SCHOOL_ID}:${ADMIN_ID}`);
  await waitUntil(() => harness.coverageSummaryRequests.some(request => request.schoolId === SECOND_SCHOOL_ID), 'School B obtains its own summary');
  resolveOldSummary();
  await page.clock.fastForward(10_100);
  await assertPickupView(page, 'class');
  assert.equal(await page.getByTestId('assigned-testing-notice').count(), 0);
  assert.deepEqual(harness.claimedRosterRequests, [], 'Late school A summary cannot launch a claimed-roster read in school B');

  secondSchoolTesting = true;
  await page.clock.fastForward(10_100);
  await page.getByTestId('assigned-testing-notice').waitFor();
  await waitUntil(() => harness.claimedRosterRequests.length > 0, 'Viewer A roster must be pending before identity changes');
  viewerId = OTHER_TEACHER_ID;
  await page.evaluate(() => window.__refreshTestingUser());
  await page.waitForFunction(expected => document.querySelector('[data-testid="testing-viewer"]')?.textContent === expected, `${SECOND_SCHOOL_ID}:${OTHER_TEACHER_ID}`);
  resolveOldRoster();
  await page.clock.fastForward(10_100);
  await assertPickupView(page, 'class');
  assert.equal(await page.getByTestId('assigned-testing-notice').count(), 0);
  assert.equal(await page.getByTestId(`card-student-${STUDENT_ID}`).count(), 0, 'Late prior-viewer students cannot populate the current viewer');
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('assigned testing expires at its known end even when summary refresh fails and returns to the current class', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const endsAt = new Date(TESTING_TIME.getTime() + 60_000).toISOString();
  const summary = ownTestingSummary([OWN_TESTING_CONTEXT_ID]);
  summary.ownTestingContexts[0].endsAt = endsAt;
  let summaryUnavailable = false;
  const nextClass = teachingSession({ id: OBSERVED_SESSION_ID, groupId: OBSERVED_GROUP_ID, teacherId: ADMIN_ID });
  const classStudent = student({ studentId: MOVED_CLASS_STUDENT_ID, lastSeenAt: TESTING_TIME.toISOString(), realtimeObservedAt: TESTING_TIME.toISOString() });
  const harness = await configureDashboard(page, {
    userRole: 'teacher',
    aggregate: aggregateController({ scoped: success([classStudent]) }),
    activeSession: teachingSession(),
    coverageSummary: () => summaryUnavailable ? { status: 500, body: { error: 'Temporary summary failure' } } : summary,
    claimedStudents: [testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID)],
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('assigned-testing-notice').waitFor();
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await harness.authenticateWebSocket();
  summaryUnavailable = true;
  const failedRefresh = page.waitForResponse(response => new URL(response.url()).pathname === '/api/coverage/summary' && response.status() === 500);
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await failedRefresh;
  await assertPickupView(page, 'claimed');
  assert.equal(await page.getByTestId('assigned-testing-notice').isVisible(), true, 'A temporary refresh failure before the known end retains the active assignment');
  harness.setActiveSession(nextClass);
  const classReadsBeforeEnd = harness.sessionRequests.length;
  const millisecondsToEnd = await page.evaluate(end => Math.max(0, Date.parse(end) - Date.now()) + 100, endsAt);
  await page.clock.fastForward(millisecondsToEnd);
  await assertPickupView(page, 'class');
  await page.getByTestId('assigned-testing-notice').waitFor({ state: 'hidden' });
  await waitUntil(() => harness.sessionRequests.length > classReadsBeforeEnd, 'The active class is reconciled at the testing boundary');
  await page.getByTestId('dashboard-activity-title').getByText('Class: Biology', { exact: true }).waitFor();
  await page.getByTestId(`card-student-${MOVED_CLASS_STUDENT_ID}`).waitFor();
  assert.equal(await page.getByTestId(`card-student-${STUDENT_ID}`).count(), 0, 'Expired cached testing must not strand its students on the dashboard');
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('assigned testing ignores legacy, missing, malformed and failed ownership metadata without removing manual Claimed access', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const ownRow = testingStudent(STUDENT_ID, OWN_TESTING_CONTEXT_ID);
  const invalidSummaries = [
    { activeContextCount: 1, claimedStudentCount: 1 },
    { ownTestingContexts: ownTestingSummary([OWN_TESTING_CONTEXT_ID]).ownTestingContexts },
    { ...ownTestingSummary([OWN_TESTING_CONTEXT_ID]), ownTestingContexts: [{ id: OWN_TESTING_CONTEXT_ID, activeStudentCount: 1, endsAt: 'invalid' }] },
    { status: 500, body: { error: 'Summary unavailable' } },
  ];
  for (const summary of invalidSummaries) {
    const page = await browser.newPage();
    await page.clock.install({ time: TESTING_TIME });
    const harness = await configureDashboard(page, {
      aggregate: aggregateController(), coverageSummary: summary, claimedStudents: [ownRow],
    });
    await page.goto(`${baseURL}/classpilot`);
    await assertPickupView(page, 'class');
    await waitUntil(() => harness.coverageSummaryRequests.length > 0, 'The summary must be requested before checking its safe fallback');
    await page.clock.fastForward(5_100);
    await assertPickupView(page, 'class');
    assert.equal(await page.getByTestId('assigned-testing-notice').count(), 0);
    assert.deepEqual(harness.claimedRosterRequests, []);
    await page.getByTestId('button-view-claimed-students').click();
    await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
    await assertPickupView(page, 'claimed');
    assert.deepEqual(harness.coverageMutationRequests, []);
    assert.deepEqual(harness.commandPosts, []);
    assert.deepEqual(harness.pageErrors, []);
    await page.close();
  }
});


function scheduledActivityResponse(current, { next = null, serverTime = '2026-09-15T13:10:55Z', nextBoundaryAt = null } = {}) {
  return { enabled: true, schoolId: SCHOOL_ID, viewerId: ADMIN_ID, revision: `${current?.id || 'idle'}:${current?.studentCount || 0}`, serverTime,
    current, activities: current ? [current] : [], next, nextBoundaryAt: nextBoundaryAt || current?.endsAt || next?.startsAt || null };
}
function scheduledTestingActivity(overrides = {}) {
  return { id: OWN_TESTING_CONTEXT_ID, source: 'scheduled_testing', name: 'Grade 5 Reading MAP',
    startsAt: '2026-09-15T13:11:00Z', endsAt: '2026-09-15T13:15:00Z', status: 'active', studentCount: 23,
    authority: { supervisionContextId: OWN_TESTING_CONTEXT_ID }, contextAuthorityRevision: '0',
    capabilities: { commands: ['open-tab', 'close-tabs', 'teacher-message', 'timer', 'poll', 'student-sign-out'],
      fab: true, chat: true, raiseHand: true, polls: true, timers: true, liveView: true, screenshots: true, settings: true }, ...overrides };
}
function scheduledClassActivity(overrides = {}) {
  return { id: OWN_SESSION_ID, source: 'scheduled_class', name: 'Grade 5 Homeroom', startsAt: '2026-09-15T12:30:00Z', endsAt: '2026-09-15T13:11:00Z',
    status: 'active', studentCount: 1, authority: { teachingSessionId: OWN_SESSION_ID }, ...overrides };
}
const offlineTestingRoster = () => Array.from({ length: 23 }, (_, index) => student({
  studentId: `offline-test-${index}`, studentName: `Testing student ${index + 1}`, isLoggedIn: false, loginState: 'not_logged_in', status: 'offline',
  activityState: 'inactive', contextId: OWN_TESTING_CONTEXT_ID, supervisionState: 'temporary_coverage',
  supervisionContext: { id: OWN_TESTING_CONTEXT_ID, type: 'testing', assignedStaffId: ADMIN_ID },
}));

test('automatic scheduled Class renders Homeroom then all 23 offline testing tiles then the next applied class without clicks', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: new Date('2026-09-15T13:10:55Z') });
  const aggregate = aggregateController({ scoped: success([student({ studentName: 'Homeroom student' })]) });
  const harness = await configureDashboard(page, { aggregate, activeSession: { ...teachingSession(), classNameSnapshot: 'Grade 5 Homeroom' }, acknowledgeSessionSubscriptions: true,
    dashboardActivity: scheduledActivityResponse(scheduledClassActivity()),
    coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] },
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('scheduled-class-banner').getByText('Class: Grade 5 Homeroom', { exact: true }).waitFor({ state: 'attached' });
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  aggregate.setScopedResponse(success(offlineTestingRoster()));
  harness.setDashboardActivity(scheduledActivityResponse(scheduledTestingActivity(), { serverTime: '2026-09-15T13:11:00Z' }));
  await page.clock.fastForward(5000);
  await page.getByTestId('scheduled-class-banner').getByText('Testing: Grade 5 Reading MAP', { exact: true }).waitFor({ state: 'attached' });
  await page.getByTestId('card-student-offline-test-22').waitFor();
  assert.equal(await page.locator('[data-testid^="card-student-"]').count(), 23);
  await assertPickupView(page, 'class');
  assert.equal(await page.getByTestId(`card-student-${STUDENT_ID}`).count(), 0);
  assert.equal(await page.getByTestId('button-end-session').count(), 0, 'Testing does not offer End Class for the underlying Homeroom');
  assert.ok(aggregate.requests.some(request => request.supervisionContextId === OWN_TESTING_CONTEXT_ID));
  assert.ok(aggregate.requests.every(request => request.teachingSessionId || request.supervisionContextId), 'Never request a school-wide roster');
  const next = scheduledClassActivity({ id: OBSERVED_SESSION_ID, name: 'Grade 5 Specials', startsAt: '2026-09-15T13:15:00Z', endsAt: '2026-09-15T13:55:00Z', authority: { teachingSessionId: OBSERVED_SESSION_ID } });
  aggregate.setScopedResponse(success([student({ studentId: MOVED_CLASS_STUDENT_ID, studentName: 'Specials student' })]));
  harness.setActiveSession({ ...teachingSession({ id: OBSERVED_SESSION_ID, groupId: OBSERVED_GROUP_ID }), classNameSnapshot: next.name });
  harness.setDashboardActivity(scheduledActivityResponse(next, { serverTime: '2026-09-15T13:15:00Z' }));
  await page.clock.fastForward(240000);
  await page.getByTestId('scheduled-class-banner').getByText('Class: Grade 5 Specials', { exact: true }).waitFor({ state: 'attached' });
  await page.getByTestId(`card-student-${MOVED_CLASS_STUDENT_ID}`).waitFor();
  assert.equal(await page.getByTestId('card-student-offline-test-0').count(), 0);
  await assertPickupView(page, 'class');
  assert.deepEqual(harness.pageErrors, []);
  assert.deepEqual(harness.coverageMutationRequests, [], 'Transitions use reads; they never recreate claims');
});

test('automatic scheduled Class permits browsing between boundaries and ignores same-assignment extensions', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await page.clock.install({ time: new Date('2026-09-15T13:11:00Z') });
  const aggregate = aggregateController({ scoped: success(offlineTestingRoster()) });
  const harness = await configureDashboard(page, { aggregate, acknowledgeSessionSubscriptions: true,
    dashboardActivity: scheduledActivityResponse(scheduledTestingActivity(), { serverTime: '2026-09-15T13:11:00Z' }),
    coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] },
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('card-student-offline-test-0').waitFor();
  await page.getByTestId('button-view-available-students').click();
  await assertPickupView(page, 'available');
  const readCount = harness.activityRequests.length;
  harness.setDashboardActivity(scheduledActivityResponse(scheduledTestingActivity({ endsAt: '2026-09-15T13:20:00Z', studentCount: 22 }), { serverTime: '2026-09-15T13:11:00Z' }));
  await harness.sendWebSocketMessage({ type: 'dashboard-activity-updated', schoolId: SCHOOL_ID });
  await waitUntil(() => harness.activityRequests.length > readCount, 'A refresh must read the extended assignment');
  await assertPickupView(page, 'available');
  harness.setDashboardActivity(scheduledActivityResponse(scheduledClassActivity({ id: OBSERVED_SESSION_ID, name: 'Next class', startsAt: '2026-09-15T13:20:00Z', endsAt: '2026-09-15T14:00:00Z', authority: { teachingSessionId: OBSERVED_SESSION_ID } }), { serverTime: '2026-09-15T13:20:00Z' }));
  aggregate.setScopedResponse(success([student({ studentName: 'Next class student' })]));
  await page.clock.fastForward(540000);
  await assertPickupView(page, 'class');
  await page.getByTestId('scheduled-class-banner').getByText('Class: Next class', { exact: true }).waitFor({ state: 'attached' });
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  assert.deepEqual(harness.pageErrors, []);
});

test('automatic scheduled Class resumes the same regular session without restoring its old browsing choice', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: new Date('2026-09-15T13:10:55Z') });
  const regular = scheduledClassActivity({ endsAt: '2026-09-15T13:30:00Z' });
  const aggregate = aggregateController({ scoped: success([student()]) });
  const harness = await configureDashboard(page, { aggregate, activeSession: { ...teachingSession(), classNameSnapshot: regular.name }, acknowledgeSessionSubscriptions: true,
    dashboardActivity: scheduledActivityResponse(regular, { nextBoundaryAt: '2026-09-15T13:11:00Z' }),
    coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] },
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await page.getByTestId('button-view-available-students').click();
  await assertPickupView(page, 'available');
  aggregate.setScopedResponse(success(offlineTestingRoster()));
  harness.setDashboardActivity(scheduledActivityResponse(scheduledTestingActivity(), { serverTime: '2026-09-15T13:11:00Z' }));
  await page.clock.fastForward(5000);
  await page.getByTestId('card-student-offline-test-22').waitFor();
  await assertPickupView(page, 'class');
  aggregate.setScopedResponse(success([student()]));
  harness.setDashboardActivity(scheduledActivityResponse(regular, { serverTime: '2026-09-15T13:15:00Z' }));
  await page.clock.fastForward(240000);
  await page.getByTestId('scheduled-class-banner').getByText('Class: Grade 5 Homeroom', { exact: true }).waitFor({ state: 'attached' });
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await assertPickupView(page, 'class');
  assert.deepEqual(harness.pageErrors, []);
});

test('automatic scheduled Class expires private during failed refresh and retries reads without a supervision mutation', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: new Date('2026-09-15T13:14:59Z') });
  const aggregate = aggregateController({ scoped: success(offlineTestingRoster()) });
  const harness = await configureDashboard(page, { aggregate, acknowledgeSessionSubscriptions: true,
    dashboardActivity: scheduledActivityResponse(scheduledTestingActivity(), { serverTime: '2026-09-15T13:14:59Z' }),
    coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] },
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('card-student-offline-test-0').waitFor();
  harness.setDashboardActivity({ status: 503 });
  await page.clock.fastForward(1000);
  await page.getByRole('button', { name: 'Retry class assignment' }).waitFor();
  await page.getByTestId('dashboard-activity-title').getByText('Class assignment unavailable', { exact: true }).waitFor();
  assert.equal(await page.getByTestId('card-student-offline-test-0').count(), 0);
  assert.ok(aggregate.requests.every(request => request.teachingSessionId || request.supervisionContextId));
  harness.setDashboardActivity(scheduledActivityResponse(null, { serverTime: '2026-09-15T13:15:00Z', next: { source: 'scheduled_class', name: 'Specials', startsAt: '2026-09-15T13:15:00Z', endsAt: '2026-09-15T13:55:00Z', status: 'waiting' } }));
  await page.getByRole('button', { name: 'Retry class assignment' }).click();
  await page.getByTestId('scheduled-class-banner').getByText('Awaiting live supervision', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-testid^="card-student-"]').count(), 0);
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});


test('scheduled classroom tools retain passive previews without Live View and close outgoing dialogs at handoff', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  let testingCapture = 0;
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  await page.clock.install({ time: new Date('2026-09-15T13:11:30Z') });
  const row = student({ supervisionState: 'temporary_coverage',
    supervisionContext: { id: OWN_TESTING_CONTEXT_ID, type: 'testing', assignedStaffId: ADMIN_ID },
    capabilities: { scheduledClassroomV1: true, scopedAuthorityChecksV1: true, liveViewNegotiationV1: true, screenshotTrackingWindowLeaseV1: true },
    lastSeenAt: '2026-09-15T13:11:30Z', realtimeObservedAt: '2026-09-15T13:11:30Z',
  });
  const aggregate = aggregateController({ scoped: success([row]) });
  const harness = await configureDashboard(page, { aggregate, userRole: 'teacher', acknowledgeSessionSubscriptions: true,
    dashboardActivity: scheduledActivityResponse(scheduledTestingActivity({ studentCount: 1,
      capabilities: { ...scheduledTestingActivity().capabilities, commands: ['open-tab', 'close-tabs', 'teacher-message', 'timer', 'poll', 'attention-mode', 'student-sign-out'] },
    }), { serverTime: '2026-09-15T13:11:30Z' }),
    screenshotTiles: () => ({ tiles: [{ studentId: STUDENT_ID, bindingVersion: 'v3:testing-preview', screenshot: {
      screenshot: TINY_SCREENSHOT_DATA_URL, bindingVersion: 'v3:testing-preview',
      timestamp: Date.parse('2026-09-15T13:11:30Z') + testingCapture * 1000,
      tabTitle: `Testing screen ${testingCapture}`, tabUrl: 'https://lesson.example.edu/testing',
    } }] }),
    coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] },
  });
  const commandRequests = [];
  const commandHeaders = [];
  const settingsRequests = [];
  await page.route('**/api/commands', async route => {
    const body = route.request().postDataJSON(); commandRequests.push(body); commandHeaders.push(route.request().headers()['x-classpilot-context-authority-revision']);
    await route.fulfill({ json: { command: { id: `synthetic-${commandRequests.length}`, ...body,
      targets: body.targetStudentIds.map(studentId => ({ studentId, status: 'acknowledged' })) } } });
  });
  await page.route(`**/api/classpilot/supervision-contexts/${OWN_TESTING_CONTEXT_ID}/settings`, async route => {
    const request = route.request();
    const body = request.method() === 'PATCH' ? request.postDataJSON() : {};
    if (request.method() === 'PATCH') settingsRequests.push(body);
    await route.fulfill({ json: { settings: { supervisionContextId: OWN_TESTING_CONTEXT_ID, lifecycleRevision: 2,
      raiseHandEnabled: body.raiseHandEnabled ?? true, chatEnabled: body.chatEnabled ?? true } } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await waitUntil(() => harness.tileRequests.some(row => row.pathname.endsWith('/screenshots')), 'Scheduled tiles load screenshot batches');
  assert.ok(harness.tileRequests.every(row => row.body.supervisionContextId === OWN_TESTING_CONTEXT_ID && !row.body.teachingSessionId && row.contextAuthorityRevision === '0'));
  assert.ok(harness.observationLeaseRequests.some(row => row.method === 'PUT' && row.pathname.includes(OWN_TESTING_CONTEXT_ID) && row.schoolId === SCHOOL_ID && row.contextAuthorityRevision === '0'));
  await page.getByTestId(`screenshot-${STUDENT_ID}`).waitFor();
  testingCapture = 1;
  await harness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID, studentId: STUDENT_ID });
  await page.clock.fastForward(5100);
  await page.getByTestId(`card-student-${STUDENT_ID}`).getByText('Testing screen 1', { exact: true }).waitFor();
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  await page.getByTestId('expanded-screenshot-dialog').waitFor();
  await page.getByTestId('expanded-screenshot-dialog').getByRole('button', { name: 'Close' }).click();
  assert.equal(await page.getByTestId(`button-live-view-${STUDENT_ID}`).count(), 0, 'Scheduled testing must not expose View or Stop controls');
  assert.equal(await page.getByTestId(`button-expand-${STUDENT_ID}`).count(), 0, 'Scheduled testing must not expose expanded Live View');
  assert.equal(await page.getByTestId('video-portal').count(), 0);
  await harness.sendWebSocketMessage({ type: 'live-view-requested', schoolId: SCHOOL_ID, supervisionContextId: OWN_TESTING_CONTEXT_ID,
    studentId: STUDENT_ID, contextAuthorityRevision: '0', negotiationId: 'scheduled-negotiation' });
  const openTools = async (tab) => { const launcher = page.getByRole('button', { name: 'Class tools', exact: true }); if (await launcher.getAttribute('aria-expanded') !== 'true') await launcher.click(); if (tab) await page.getByRole('tab', { name: tab, exact: true }).click(); };
  await openTools('Tools');
  await page.getByRole('button', { name: 'Start timer', exact: true }).click();
  await page.getByTestId('button-start-timer').click();
  await waitUntil(() => commandRequests.some(row => row.commandType === 'timer'), 'Timer uses scheduled authority');
  await openTools('Activities');
  await page.getByRole('button', { name: 'Create poll', exact: true }).click();
  await page.getByTestId('input-poll-question').fill('Ready for reading?');
  await page.getByTestId('input-poll-option-0').fill('Ready');
  await page.getByTestId('input-poll-option-1').fill('Need help');
  await page.getByTestId('button-create-poll').click();
  await waitUntil(() => commandRequests.some(row => row.commandType === 'poll'), 'Poll uses scheduled authority');
  await openTools('Tools');
  await page.getByRole('button', { name: 'Eyes up', exact: true }).click();
  await page.getByTestId('button-activate-attention').click();
  await waitUntil(() => commandRequests.some(row => row.commandType === 'attention-mode'), 'Attention uses scheduled authority');
  await page.getByTestId('button-cancel-attention').click();
  await openTools('Help');
  await page.getByTestId('hands-switch').click();
  await waitUntil(() => settingsRequests.length === 1, 'Scheduled hand settings are editable');
  assert.equal(settingsRequests[0].raiseHandEnabled, false);
  assert.equal(settingsRequests[0].expectedRevision, 2);
  assert.ok(commandHeaders.every(revision => revision === '0'));
  assert.ok(commandRequests.every(row => row.supervisionContextId === OWN_TESTING_CONTEXT_ID && !row.teachingSessionId
    && row.targetScope === 'students' && row.targetStudentIds.length === 1 && row.targetStudentIds[0] === STUDENT_ID));
  await page.getByRole('button', { name: 'Class tools', exact: true }).click();
  // A form left open cannot submit an outgoing assignment after the boundary.
  await openTools();
  await page.getByTestId('chat-open').click();
  await page.getByTestId('chat-broadcast').click();
  await page.getByTestId('input-send-message').fill('Do not carry me into the next class');
  harness.setDashboardActivity(scheduledActivityResponse(null, { serverTime: '2026-09-15T13:15:00Z' }));
  await page.clock.fastForward(210000);
  await page.getByTestId('scheduled-class-banner').getByText('No class active', { exact: true }).waitFor();
  assert.equal(await page.getByTestId('dialog-send-message').count(), 0);
  assert.equal(await page.getByTestId(`card-student-${STUDENT_ID}`).count(), 0);
  assert.equal(harness.websocketMessages.some(row => ['request-stream', 'offer', 'ice'].includes(row.type)), false, 'Dormant Dashboard must not negotiate Live View even for a supported scheduled assignment');
  assert.equal(commandRequests.filter(row => row.commandType === 'teacher-message').length, 0);
  assert.deepEqual(harness.pageErrors, []);
});

// Send Message, Attention, Timer, Poll and Open URL freeze their recipients
// when they open. Before this, Send re-resolved the target from live state: a
// ticked student whose device stopped reporting lost the tick, and the
// message or URL went to every other reporting student instead.
const RECIPIENT_CLOCK = '2026-09-18T14:05:00.000Z';
const RECIPIENT_SUBGROUP_ID = 'abcdabcd-abcd-4bcd-8bcd-abcdabcdabcd';

function recipientRow(studentId, studentName, observedAt, realtimeRevision) {
  const firstName = studentName.split(' ')[0].toLowerCase();
  return student({
    studentId, studentName, studentEmail: `${firstName}@example.edu`, realtimeBinding: `binding-${firstName}`,
    realtimeRevision, lastSeenAt: observedAt, realtimeObservedAt: observedAt,
  });
}

async function recipientDialogPage(context, browser, baseURL, { subgroups = [], subgroupMembers = {} } = {}) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  await page.clock.install({ time: new Date(RECIPIENT_CLOCK) });
  const reports = {
    [STUDENT_ID]: { name: 'Ada Student', at: RECIPIENT_CLOCK, revision: 1 },
    [SECOND_STUDENT_ID]: { name: 'Ben Student', at: RECIPIENT_CLOCK, revision: 1 },
  };
  const roster = () => success(Object.entries(reports).map(([studentId, row]) => recipientRow(studentId, row.name, row.at, row.revision)));
  const aggregate = aggregateController({ scoped: roster() });
  const live = teachingSession();
  const harness = await configureDashboard(page, {
    aggregate, userRole: 'teacher', activeSession: live, allSessions: [live], acknowledgeSessionSubscriptions: true,
    subgroups, subgroupMembers,
  });
  const commands = [];
  let hold = null;
  let releaseHold = () => {};
  context.after(() => releaseHold());
  await page.route('**/api/commands', async route => {
    const body = route.request().postDataJSON();
    commands.push(body);
    if (hold) await hold;
    const targetStudentIds = body.targetStudentIds || [];
    await route.fulfill({ status: 201, json: {
      command: { id: `recipient-command-${commands.length}`, commandType: body.commandType,
        targets: targetStudentIds.map(studentId => ({ studentId, status: 'sent' })) },
      summary: { requested: targetStudentIds.length, attempted: targetStudentIds.length, pending: targetStudentIds.length },
    } });
  });
  // A report re-reads the class with the listed students observed now.
  const reportNow = async (...studentIds) => {
    const now = new Date(await page.evaluate(() => Date.now())).toISOString();
    for (const studentId of studentIds) reports[studentId] = { ...reports[studentId], at: now, revision: reports[studentId].revision + 1 };
    aggregate.setScopedResponse(roster());
    await page.evaluate(async () => {
      const { queryClient } = await import('/src/lib/queryClient.js');
      await queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
    });
  };
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`card-student-${SECOND_STUDENT_ID}`).waitFor();
  await harness.authenticateWebSocket();
  // However long the page took to load, both students are reporting now.
  await reportNow(STUDENT_ID, SECOND_STUDENT_ID);
  await page.waitForFunction(ids => ids.every(id => document.querySelector(`[data-testid="card-student-${id}"]`)
    && !document.querySelector(`[data-testid="preview-unavailable-${id}"]`)), [STUDENT_ID, SECOND_STUDENT_ID]);
  return {
    page, harness, commands,
    holdCommands() { hold = new Promise(resolve => { releaseHold = resolve; }); },
    releaseCommands() { hold = null; releaseHold(); },
    // Ada's last report passes the 60-second signal window while Ben keeps reporting.
    async stopAdaReporting() {
      await page.clock.fastForward(40_000);
      await reportNow(SECOND_STUDENT_ID);
      await page.clock.fastForward(25_000);
      // Running the dashboard's own timers paints the lost signal now instead
      // of on a later real-time tick (up to 7 s of wall clock per wait). Ben's
      // report is still well inside his 60-second window afterwards.
      await page.clock.runFor(10_000);
      await page.getByTestId(`preview-unavailable-${STUDENT_ID}`).waitFor({ state: 'attached' });
      assert.equal(await page.getByTestId(`preview-unavailable-${SECOND_STUDENT_ID}`).count(), 0, 'Ben is still reporting');
    },
  };
}

// The Messages roster's announce button names the dialog's target before it opens.
async function openSendMessageDialog(page, label) {
  await openChatPanel(page);
  const broadcast = page.getByTestId('chat-broadcast');
  if (label) {
    await broadcast.getByText(label, { exact: true }).waitFor();
    assert.equal(await broadcast.getAttribute('aria-label'), label, 'Its accessible name is its visible label');
  }
  await broadcast.click();
  await page.getByTestId('dialog-send-message').waitFor();
}

async function frozenRecipients(page, dialogTestId) {
  const dialog = page.getByTestId(dialogTestId);
  return {
    summary: await dialog.getByTestId('command-recipients-summary').innerText(),
    names: await dialog.getByTestId('command-recipients-list').locator('li').allInnerTexts(),
  };
}

async function waitForTestIdText(page, testId, expected) {
  await page.waitForFunction(([id, text]) => document.querySelector(`[data-testid="${id}"]`)?.textContent === text, [testId, expected]);
}

function focusedTestId(page) {
  return page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null);
}

async function waitForFocus(page, testId) {
  await page.waitForFunction(id => document.activeElement?.getAttribute('data-testid') === id, testId);
}

test('classroom dialogs never re-target a frozen recipient list when a ticked student stops reporting', { timeout: 120_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);

  // One ticked student, then that student's device stops reporting: nothing is sent, to anyone.
  const single = await recipientDialogPage(context, browser, baseURL);
  await single.page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await openSendMessageDialog(single.page, 'Message 1 selected student');
  assert.equal(await single.page.getByTestId('class-tools-panel').locator('footer').innerText(),
    'New actions for 1 selected student. Active tools keep their original recipients.');
  assert.deepEqual(await frozenRecipients(single.page, 'dialog-send-message'), { summary: 'Send to 1 selected student', names: ['Ada Student'] });
  await single.page.getByTestId('input-send-message').fill('Only for Ada');
  await single.stopAdaReporting();
  assert.deepEqual((await frozenRecipients(single.page, 'dialog-send-message')).names, ['Ada Student'], 'the frozen list does not follow the trimmed tick');
  await single.page.getByTestId('button-confirm-send-message').click();
  await waitForTestIdText(single.page, 'command-recipients-unavailable', "Ada Student can't receive this right now. Nothing was sent.");
  await single.page.waitForTimeout(250);
  assert.deepEqual(single.commands, [], 'a frozen message is never re-targeted to the students who are still reporting');
  assert.deepEqual(single.harness.commandPosts, [], 'nor sent through another command endpoint');
  assert.equal(await single.page.getByTestId('button-confirm-send-message').innerText(), 'Send Message');
  await single.page.getByTestId('dialog-send-message').getByRole('button', { name: 'Cancel', exact: true }).click();
  await single.page.getByTestId('dialog-send-message').waitFor({ state: 'hidden' });
  assert.deepEqual(single.harness.pageErrors, []);
  await single.page.close();

  // Two ticked students and one stops reporting: the first Send only explains, a second explicit Send reaches the other.
  const partial = await recipientDialogPage(context, browser, baseURL);
  await partial.page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await partial.page.getByTestId(`checkbox-select-student-${SECOND_STUDENT_ID}`).click();
  await openSendMessageDialog(partial.page, 'Message 2 selected students');
  assert.deepEqual(await frozenRecipients(partial.page, 'dialog-send-message'), { summary: 'Send to 2 selected students', names: ['Ada Student', 'Ben Student'] });
  await partial.page.getByTestId('input-send-message').fill('For both of you');
  await partial.stopAdaReporting();
  await partial.page.getByTestId('button-confirm-send-message').click();
  await waitForTestIdText(partial.page, 'command-recipients-unavailable', `Ada Student can't receive this right now. Choose "Send to 1 available" to send without them, or Cancel.`);
  await waitForTestIdText(partial.page, 'button-confirm-send-message', 'Send to 1 available');
  assert.equal(await partial.page.getByTestId(`command-recipient-${STUDENT_ID}`).getAttribute('data-unavailable'), 'true');
  assert.equal(await partial.page.getByTestId('send-message-hint').innerText(), 'Press Enter to go to "Send to 1 available", Shift+Enter for new line');
  await chatEvidence(partial.page, 'frozen-recipients-partial', { frozen: ['Ada Student', 'Ben Student'], unavailable: ['Ada Student'], posted: partial.commands.length });
  // Enter in the message box only moves to the confirm button, and holding Enter cannot press it.
  await partial.page.getByTestId('input-send-message').focus();
  await partial.page.keyboard.down('Enter');
  await partial.page.keyboard.down('Enter');
  await partial.page.keyboard.down('Enter');
  await partial.page.keyboard.up('Enter');
  assert.equal(await focusedTestId(partial.page), 'button-confirm-send-message');
  await partial.page.waitForTimeout(250);
  assert.deepEqual(partial.commands, [], 'losing a recipient needs a second, explicit Send');
  assert.equal(await partial.page.getByTestId('input-send-message').inputValue(), 'For both of you', 'a held Enter adds no blank lines');
  // A fresh press on the focused button is that second, explicit Send.
  await partial.page.keyboard.press('Enter');
  await waitUntil(() => partial.commands.length === 1, 'the confirmed send posts once');
  await partial.page.getByTestId('dialog-send-message').waitFor({ state: 'hidden' });
  const [confirmed] = partial.commands;
  assert.equal(confirmed.commandType, 'teacher-message');
  assert.equal(confirmed.teachingSessionId, OWN_SESSION_ID);
  assert.equal(confirmed.targetScope, 'students');
  assert.deepEqual(confirmed.targetStudentIds, [SECOND_STUDENT_ID]);
  assert.deepEqual(confirmed.commandPayload, { message: 'For both of you' });
  // Radix also mirrors a new toast into a transient aria-live announcer.
  await partial.page.getByText(/Recipients: 1 of 2 selected students\./).first().waitFor();
  assert.deepEqual(partial.harness.commandPosts, []);
  assert.deepEqual(partial.harness.pageErrors, []);
  await partial.page.close();

  // Open URL freezes the same way.
  const url = await recipientDialogPage(context, browser, baseURL);
  await url.page.getByTestId(`checkbox-select-student-${STUDENT_ID}`).click();
  await url.page.getByTestId('button-open-tab').click();
  await url.page.getByTestId('dialog-open-tab').waitFor();
  assert.deepEqual(await frozenRecipients(url.page, 'dialog-open-tab'), { summary: 'Send to 1 selected student', names: ['Ada Student'] });
  await url.page.getByTestId('input-open-tab-url').fill('reading.example.edu/chapter-3');
  await url.stopAdaReporting();
  await url.page.getByTestId('button-confirm-open-tab').click();
  await waitForTestIdText(url.page, 'command-recipients-unavailable', "Ada Student can't receive this right now. Nothing was sent.");
  await url.page.getByTestId('input-open-tab-url').press('Enter');
  await url.page.waitForTimeout(250);
  assert.deepEqual(url.commands, [], 'a frozen URL is never re-targeted to the students who are still reporting');
  assert.deepEqual(url.harness.commandPosts, [], 'nor sent through another command endpoint');
  assert.deepEqual(url.harness.pageErrors, []);
});

test('classroom dialogs send once on a double Enter, always as explicit students, and name a selected subgroup', { timeout: 120_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);

  const wholeClass = await recipientDialogPage(context, browser, baseURL);
  // Open URL for the whole class reaches the frozen students in one explicit-id POST.
  await wholeClass.page.getByTestId('button-open-tab').click();
  await wholeClass.page.getByTestId('dialog-open-tab').waitFor();
  assert.deepEqual(await frozenRecipients(wholeClass.page, 'dialog-open-tab'), { summary: 'Send to 2 students — Whole class', names: ['Ada Student', 'Ben Student'] });
  await waitForFocus(wholeClass.page, 'input-open-tab-url');
  await wholeClass.page.getByTestId('input-open-tab-url').fill('reading.example.edu/chapter-3');
  await wholeClass.page.getByTestId('button-confirm-open-tab').click();
  await waitUntil(() => wholeClass.commands.length === 1, 'the URL is sent');
  await wholeClass.page.getByTestId('dialog-open-tab').waitFor({ state: 'hidden' });
  const [openTab] = wholeClass.commands;
  assert.equal(openTab.commandType, 'open-tab');
  assert.equal(openTab.targetScope, 'students', 'a whole-class URL is sent as the frozen student list, never as targetScope class');
  assert.deepEqual([...openTab.targetStudentIds].sort(), [STUDENT_ID, SECOND_STUDENT_ID].sort());
  assert.deepEqual(openTab.commandPayload, { url: 'https://reading.example.edu/chapter-3' });
  await wholeClass.page.getByText(/Recipients: 2 students \(Whole class\)\./).first().waitFor();

  await openSendMessageDialog(wholeClass.page, 'Announce to class');
  assert.deepEqual(await frozenRecipients(wholeClass.page, 'dialog-send-message'), { summary: 'Send to 2 students — Whole class', names: ['Ada Student', 'Ben Student'] });
  // The dialog opens in the message box; the recipient list is one Shift+Tab away for keyboard users.
  await waitForFocus(wholeClass.page, 'input-send-message');
  await wholeClass.page.keyboard.press('Shift+Tab');
  assert.equal(await focusedTestId(wholeClass.page), 'command-recipients-list');
  const input = wholeClass.page.getByTestId('input-send-message');
  await input.fill('Eyes on the board');
  wholeClass.holdCommands();
  await input.press('Enter');
  await input.press('Enter');
  await waitUntil(() => wholeClass.commands.length > 1, 'the first Enter sends the message');
  await wholeClass.page.waitForTimeout(250);
  assert.equal(wholeClass.commands.length, 2, 'a second Enter while the first is sending must not send again');
  wholeClass.releaseCommands();
  await wholeClass.page.getByTestId('dialog-send-message').waitFor({ state: 'hidden' });
  const [, announcement] = wholeClass.commands;
  assert.equal(announcement.commandType, 'teacher-message');
  assert.equal(announcement.targetScope, 'students', 'a whole-class message is sent as the frozen student list, never as targetScope class');
  assert.deepEqual([...announcement.targetStudentIds].sort(), [STUDENT_ID, SECOND_STUDENT_ID].sort());
  assert.equal(Object.hasOwn(announcement, 'subgroupId'), false);
  assert.equal(wholeClass.commands.length, 2);
  assert.deepEqual(wholeClass.harness.commandPosts, []);
  assert.deepEqual(wholeClass.harness.pageErrors, []);
  await wholeClass.page.close();

  const subgroup = await recipientDialogPage(context, browser, baseURL, {
    subgroups: [{ id: RECIPIENT_SUBGROUP_ID, name: 'Reading table' }],
    subgroupMembers: { [RECIPIENT_SUBGROUP_ID]: [SECOND_STUDENT_ID] },
  });
  await subgroup.page.getByTestId('select-subgroup-filter').selectOption(RECIPIENT_SUBGROUP_ID);
  await subgroup.page.getByTestId('badge-selection-count').getByText(/Reading table - 1 student/).waitFor();
  await openSendMessageDialog(subgroup.page, 'Message Reading table');
  assert.deepEqual(await frozenRecipients(subgroup.page, 'dialog-send-message'), { summary: 'Send to 1 student — Group: Reading table', names: ['Ben Student'] });
  await chatEvidence(subgroup.page, 'frozen-recipients-subgroup', { label: 'Group: Reading table', frozen: ['Ben Student'] });
  await subgroup.page.getByTestId('input-send-message').fill('Reading table, check in');
  await subgroup.page.getByTestId('button-confirm-send-message').click();
  await waitUntil(() => subgroup.commands.length === 1, 'the subgroup message is sent');
  await subgroup.page.getByTestId('dialog-send-message').waitFor({ state: 'hidden' });
  assert.equal(subgroup.commands[0].targetScope, 'students');
  assert.deepEqual(subgroup.commands[0].targetStudentIds, [SECOND_STUDENT_ID]);
  assert.equal(Object.hasOwn(subgroup.commands[0], 'subgroupId'), false);
  assert.deepEqual(subgroup.harness.commandPosts, []);
  assert.deepEqual(subgroup.harness.pageErrors, []);
});

test('scheduled classroom restores acknowledged timer and poll after reload and gates older extensions', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: new Date('2026-09-15T13:11:30Z') });
  const aggregate = aggregateController({ scoped: success([student({
    supervisionState: 'temporary_coverage', supervisionContext: { id: OWN_TESTING_CONTEXT_ID, type: 'testing', assignedStaffId: ADMIN_ID },
    lastSeenAt: '2026-09-15T13:11:30Z', realtimeObservedAt: '2026-09-15T13:11:30Z', capabilities: {},
  })]) });
  const harness = await configureDashboard(page, { aggregate, userRole: 'teacher', acknowledgeSessionSubscriptions: true,
    dashboardActivity: scheduledActivityResponse(scheduledTestingActivity({ studentCount: 1 }), { serverTime: '2026-09-15T13:11:30Z' }),
    coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] },
  });
  const stateReads = [];
  await page.route('**/api/commands/active-state?**', async route => {
    const url = new URL(route.request().url()); stateReads.push(url.searchParams.toString());
    await route.fulfill({ json: { states: [], transient: {
      timer: { commandId: 'persisted-timer', message: 'Keep working', endsAt: '2026-09-15T13:14:00Z', completedTargetCount: 1, pendingTargetCount: 0 },
      poll: { id: 'persisted-poll', supervisionContextId: OWN_TESTING_CONTEXT_ID, isActive: true, question: 'Ready?', options: ['Yes', 'No'] },
    } } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  await page.getByText('Extension update required for full classroom tools on some student Chromebooks.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Class tools', exact: true }).click();
  await page.getByRole('tab', { name: 'Tools', exact: true }).click();
  await page.getByRole('button', { name: 'Stop timer', exact: true }).waitFor();
  await page.getByRole('tab', { name: 'Activities', exact: true }).click();
  await page.getByRole('button', { name: 'View responses (0)', exact: true }).waitFor();
  assert.ok(stateReads.every(query => query === `supervisionContextId=${OWN_TESTING_CONTEXT_ID}`));
  assert.equal(await page.getByTestId(`button-live-view-${STUDENT_ID}`).count(), 0);
  assert.deepEqual(harness.tileRequests.filter(row => row.pathname.endsWith('/screenshots')), [], 'Unsupported clients never use previous-class previews');
  await page.getByRole('tab', { name: 'Tools', exact: true }).click();
  await page.getByRole('button', { name: 'Stop timer', exact: true }).click();
  assert.deepEqual(harness.commandPosts, [], 'Unsupported tool actions must not be reported as submitted');
  assert.deepEqual(harness.pageErrors, []);
});


test('scheduled classroom layout retains offline tiles on desktop and mobile in both themes', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  for (const [size, viewport] of [['desktop', { width: 1360, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
    for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport });
      await page.addInitScript(theme => localStorage.setItem('sp_theme', theme), theme);
      await page.clock.install({ time: new Date('2026-09-15T13:11:30Z') });
      const harness = await configureDashboard(page, { aggregate: aggregateController({ scoped: success(offlineTestingRoster()) }),
        userRole: 'teacher', acknowledgeSessionSubscriptions: true,
        dashboardActivity: scheduledActivityResponse(scheduledTestingActivity(), { serverTime: '2026-09-15T13:11:30Z' }),
        coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] },
      });
      await page.goto(`${baseURL}/classpilot`);
      await page.getByTestId('card-student-offline-test-22').waitFor();
      assert.equal(await page.getByText(/^In supervision:/).count(), 0, 'Own testing tiles use the normal Class environment without a covering badge');
      const banner = page.getByTestId('scheduled-class-banner');
      // The class name is announced to assistive technology but not drawn: the
      // header pill already names the class, so the banner must not repeat it.
      await banner.getByText('Testing: Grade 5 Reading MAP', { exact: true }).waitFor({ state: 'attached' });
      // The roster line repeated the header's end time and counted idle students
      // as online, so it read "1 online" while the card below read "0 Online Now".
      assert.equal(await banner.getByText(/students · .*online/).count(), 0,
        'The banner must not restate the roster, the end time, or a second online count');
      const bounds = await banner.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= viewport.width + 1, 'Assignment banner fits the viewport');
      const evidence = process.env.CLASSPILOT_ACTIVITY_EVIDENCE_DIR;
      if (evidence) {
        mkdirSync(evidence, { recursive: true });
        await page.screenshot({ path: path.join(evidence, `scheduled-class-${size}-${theme}.png`) });
      }
      assert.deepEqual(harness.pageErrors, []);
      await page.close();
    }
  }
});

test('scheduled classroom details fence history to their assignment and retry failed reads without fallback', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: new Date('2026-09-15T13:11:30Z') });
  const harness = await configureDashboard(page, { aggregate: aggregateController({ scoped: success([student({
    supervisionState: 'temporary_coverage', supervisionContext: { id: OWN_TESTING_CONTEXT_ID, type: 'testing', assignedStaffId: ADMIN_ID },
  })]) }), userRole: 'teacher', acknowledgeSessionSubscriptions: true,
    dashboardActivity: scheduledActivityResponse(scheduledTestingActivity({ studentCount: 1 }), { serverTime: '2026-09-15T13:11:30Z' }),
    coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] },
  });
  const historyReads = [];
  let unavailable = true;
  await page.route(`**/api/classpilot/students/${STUDENT_ID}/timeline?**`, async route => {
    const request = route.request(); historyReads.push({ url: new URL(request.url()), schoolId: request.headers()['x-school-id'], revision: request.headers()['x-classpilot-context-authority-revision'] });
    await route.fulfill(unavailable ? { status: 503, json: { error: 'History temporarily unavailable' } }
      : { json: { events: [{ id: 'testing-history', title: 'Current testing activity', occurredAt: '2026-09-15T13:11:20Z', eventType: 'classroom_context' }] } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`button-student-details-${STUDENT_ID}`).click();
  await page.getByTestId('tab-timeline').click();
  await page.getByText('Student timeline unavailable for this assignment.', { exact: true }).waitFor();
  unavailable = false;
  await page.getByRole('button', { name: 'Retry timeline', exact: true }).click();
  await page.getByText('Current testing activity', { exact: true }).waitFor();
  assert.ok(historyReads.length >= 2);
  assert.ok(historyReads.every(read => read.schoolId === SCHOOL_ID && read.revision === '0'
    && read.url.searchParams.get('supervisionContextId') === OWN_TESTING_CONTEXT_ID
    && !read.url.searchParams.has('teachingSessionId')));
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('Class tools integrates support, activities and manual routines without covering the command toolbar', async context => {
  const fixture = await chatBrowserFixture(context, { openPanel: false });
  const { page } = fixture;
  await page.setViewportSize({ width: 1440, height: 1000 });
  const writes = [];
  const toolsState = { phase: 5, roster: [{studentId:STUDENT_ID,firstName:'Alex',lastName:'Student'}],
    help: [{id:'help-one',studentId:STUDENT_ID,status:'waiting',category:'assignment',explanation:'Please explain problem two.',raisedAt:new Date(Date.now()-180000).toISOString(),revision:1}],
    questions:[{id:'question-one',studentId:STUDENT_ID,question:'Can we use a calculator?',answer:null,groupLabel:null,revision:1}], progress:[{studentId:STUDENT_ID,status:'stuck',completedItemIds:[],revision:1}], templates:[], picker:null,routine:null,routineOutcomes:[],prompt:null,responses:[],promptTargets:[],
    activity:{id:'lesson-one',title:'Independent practice',instructions:'Complete problems 1–4 and explain your reasoning.',resources:[],checklist:[],revision:1},
    activityTargets:[{studentId:STUDENT_ID,studentName:'Alex Student',status:'completed'}],
    timer:{id:'timer-one',revision:1,deadline:new Date(Date.now()+240000).toISOString(),pausedRemainingMs:null,message:'Independent practice'},timerTargets:[] };
  await page.route('**/api/classpilot/class-tools/**', async route => {
    const request=route.request(), pathname=new URL(request.url()).pathname;
    if(pathname.endsWith('/rollout')) return route.fulfill({json:{phase:5}});
    if(pathname.endsWith('/state')) return route.fulfill({json:toolsState});
    if(request.method() !== 'GET') {
      const body=request.postDataJSON(); writes.push({pathname,body});
      if(pathname.endsWith('/help/help-one')) toolsState.help[0]={...toolsState.help[0],status:'acknowledged',revision:2};
      if(pathname.endsWith('/questions/question-one')) toolsState.questions[0]={...toolsState.questions[0],...body.data,revision:2};
      if(pathname.endsWith('/templates')) toolsState.templates.push({...body.data,id:'template-one',revision:1});
      if(pathname.endsWith('/follow-up-preview')) return route.fulfill({json:{recipients:[{studentId:STUDENT_ID,name:'Alex Student',available:true}]}});
      if(pathname.endsWith('/routines/run-one/retry-preview')) return route.fulfill({json:{recipients:[{studentId:STUDENT_ID,name:'Alex Student'}]}});
      if(pathname.endsWith('/routines/run-one')) {
        toolsState.routine = null;
        toolsState.routineOutcomes = [];
      }
      if(pathname.endsWith('/follow-up')) return route.fulfill({json:{command:{targets:[{studentId:STUDENT_ID,studentName:'Alex Student',status:'completed'}]}}});
      return route.fulfill({json:{ok:true}});
    }
    return route.fulfill({json:{events:[],nextCursor:null}});
  });
  await fixture.refetch('/api/class-tools/rollout');
  await page.getByRole('button',{name:'Class tools',exact:true}).click();
  await page.getByRole('tab',{name:/Help/}).click();
  await page.getByText('Please explain problem two.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Acknowledge',exact:true}).click();
  await page.getByRole('button',{name:'Mark helped',exact:true}).waitFor();
  assert.deepEqual(writes[0].body,{teachingSessionId:OWN_SESSION_ID,data:{expectedRevision:1,action:'acknowledge'}});
  await page.getByLabel('Group question from Alex Student',{exact:true}).fill('Directions');
  await page.getByLabel('Answer question from Alex Student',{exact:true}).fill('Yes, show your steps too.');
  await page.getByRole('button',{name:'Save answer / group',exact:true}).click();
  await page.getByRole('heading',{name:'Directions · 1',exact:true}).waitFor();
  await page.getByRole('tab',{name:'Activities',exact:true}).click();
  await page.getByRole('button',{name:'Stuck 1',exact:true}).click();
  await page.getByRole('button',{name:'Preview exact recipients',exact:true}).click();
  await page.getByRole('region',{name:'Follow-up recipients'}).getByText('Alex Student',{exact:true}).waitFor();
  await page.getByRole('region',{name:'Follow-up recipients'}).getByLabel('Message',{exact:true}).fill('Try the worked example.');
  await page.getByRole('button',{name:'Send to these 1 students',exact:true}).click();
  await page.getByRole('region',{name:'Follow-up recipients'}).getByTestId('class-tools-delivery').filter({hasText:'1 reached'}).waitFor();
  assert.deepEqual(writes.find(write=>write.pathname.endsWith('/follow-up')).body.data,{kind:'work_status',resourceId:'lesson-one',targetStudentIds:[STUDENT_ID],commandType:'teacher-message',commandPayload:{message:'Try the worked example.'}});
  await page.getByRole('region',{name:'Follow-up recipients'}).getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Edit instructions', exact:true}).click();
  const panel = page.getByTestId('class-tools-panel');
  await panel.getByLabel('Activity title', { exact: true }).fill('Unpublished draft');
  toolsState.activity = { ...toolsState.activity, title: 'New directions', revision: 2 };
  await fixture.harness.sendWebSocketMessage({ type: 'class-tools-updated', schoolId: SCHOOL_ID, teachingSessionId: OWN_SESSION_ID });
  await panel.getByText('This lesson changed or ended.', { exact: false }).waitFor();
  assert.equal(await panel.getByLabel('Activity title', { exact: true }).inputValue(), 'Unpublished draft');
  assert.equal(await panel.getByRole('button', { name: 'Save instructions', exact: true }).isDisabled(), true);
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  await panel.getByText('New directions', { exact: true }).waitFor();
  toolsState.routine = { id: 'run-one', revision: 2, title: 'Review before retry', targetStudentIds: [STUDENT_ID],
    currentStep: 1, steps: [{ kind: 'resource', title: 'Open workbook' }], outcomes: [{ step: 0, commandIds: ['c1'], state: 'attempted' }] };
  toolsState.routineOutcomes = [{ ...toolsState.routine.outcomes[0], targets: [{ studentId: STUDENT_ID, status: 'failed' }] }];
  await fixture.refetch('/api/class-tools/state');
  await panel.getByRole('button', { name: 'Retry eligible unsuccessful students' }).click();
  await panel.getByRole('region', { name: 'Review retry' }).getByText('Alex Student').waitFor();
  assert.equal(writes.some(row => row.pathname.endsWith('/routines/run-one')), false);
  await panel.getByRole('button', { name: 'Confirm retry (1)' }).click();
  await panel.getByRole('region', { name: 'Current routine' }).waitFor({ state: 'hidden' });
  assert.deepEqual(writes.find(row => row.pathname.endsWith('/routines/run-one')).body.data,
    { action: 'retry', expectedRevision: 2, step: 0, targetStudentIds: [STUDENT_ID] });
  await page.getByRole('button',{name:'Save routine',exact:true}).click();
  await page.getByLabel('Template name',{exact:true}).fill('Independent work routine');
  await page.getByRole('button',{name:'Save template',exact:true}).click();
  await page.getByText('Independent work routine',{exact:true}).waitFor();
  const saved = writes.find(write=>write.pathname.endsWith('/templates'));
  assert.deepEqual(saved.body.data.content.steps.map(step=>step.kind),['instructions','timer','exit_ticket']);
  await page.getByRole('tab',{name:'Tools',exact:true}).click();
  await page.getByRole('button',{name:'Pause',exact:true}).waitFor();
  await page.getByRole('button',{name:'Pin Class tools',exact:true}).click();
  assert.equal(await page.getByTestId('class-tools-panel').getAttribute('data-docked'),'true');
  const geometry = async () => page.evaluate(() => {
    const panel=document.querySelector('[data-testid="class-tools-panel"]').getBoundingClientRect();
    const toolbar=document.querySelector('[data-class-tools-toolbar]');
    const clip=toolbar.querySelector('[role="region"][aria-label="Classroom controls"]').getBoundingClientRect();
    const buttons=[...toolbar.querySelectorAll('button')];
    // Overflow commands are clipped by their scroll region, so only the
    // rendered part of each button can overlap the floating/pinned panel.
    return {panel:panel.toJSON(),covered:buttons.filter(node=>{
      const rect=node.getBoundingClientRect();
      const left=Math.max(rect.left,clip.left),right=Math.min(rect.right,clip.right);
      const top=Math.max(rect.top,clip.top),bottom=Math.min(rect.bottom,clip.bottom);
      return right>left&&bottom>top&&right>panel.left&&left<panel.right&&bottom>panel.top&&top<panel.bottom;
    }).map(node=>node.textContent)};
  });
  await waitUntil(async()=>!(await geometry()).covered.length,'Pinned toolbar must remain outside panel');
  await page.getByRole('button',{name:'Unpin Class tools',exact:true}).click();
  await waitUntil(async()=>!(await geometry()).covered.length,'Floating toolbar must remain outside panel');
  await page.getByRole('tab',{name:'Activities',exact:true}).click();
  await page.locator('#class-tools-content-activities').evaluate(node=>{node.scrollTop=0;});
  await chatEvidence(page,'class-tools-dashboard',{layout:'floating',phase:5});
  await page.setViewportSize({width:900,height:1000});
  await page.getByRole('dialog',{name:'Class tools',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Pin Class tools',exact:true}).count(),0);
  try {
    await waitUntil(async () => (await geometry()).panel.height > 250, 'Responsive drawer must have usable height');
  } catch (error) {
    const layout = await page.evaluate(() => {
      const inspect = selector => {
        const node = document.querySelector(selector);
        return node ? { rect: node.getBoundingClientRect().toJSON(), style: node.getAttribute('style'), position: getComputedStyle(node).position } : null;
      };
      return { viewport: { width: innerWidth, height: innerHeight, scrollY }, panel: inspect('[data-testid="class-tools-panel"]'), toolbar: inspect('[data-class-tools-toolbar]'), navigation: inspect('[data-class-tools-navigation]') };
    });
    await chatEvidence(page, 'class-tools-responsive-failure', layout);
    error.message += `: ${JSON.stringify(layout)}`;
    throw error;
  }
  assert.deepEqual((await geometry()).covered, [], 'Responsive drawer keeps command buttons visible');
  // A schedule notice can grow the sticky wrapper without changing viewport or toolbar size.
  // This layout stimulus exercises the navigation ResizeObserver directly.
  const navigation = page.locator('[data-class-tools-navigation]');
  const previousNavigationHeight = (await navigation.boundingBox()).height;
  await navigation.evaluate(node => { node.style.paddingBottom = '80px'; });
  await waitUntil(async () => {
    const layout = await page.evaluate(() => ({
      navigation: document.querySelector('[data-class-tools-navigation]').getBoundingClientRect().toJSON(),
      toolbar: document.querySelector('[data-class-tools-toolbar]').getBoundingClientRect().toJSON(),
      panel: document.querySelector('[data-testid="class-tools-panel"]').getBoundingClientRect().toJSON(),
    }));
    return layout.navigation.height >= previousNavigationHeight + 79
      && layout.panel.top >= Math.max(layout.navigation.bottom, layout.toolbar.bottom + 8) - 1;
  }, 'The open drawer follows a growing complete navigation wrapper without a viewport resize');
  assert.deepEqual((await geometry()).covered, [], 'The taller navigation keeps the toolbar reachable');
  await navigation.evaluate(node => { node.style.paddingBottom = ''; });
  await waitUntil(async () => Math.abs((await navigation.boundingBox()).height - previousNavigationHeight) < 1,
    'The navigation height restores after the notice clears');
  await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.equal(await page.evaluate(() => scrollY), 0, 'Opening the drawer must not keep overriding later user scrolling');
  await page.setViewportSize({width:640,height:900});
  await waitUntil(async () => (await geometry()).panel.height > 200, 'A zoom-sized viewport must keep the drawer usable');
  assert.deepEqual((await geometry()).covered, [], 'Zoom-sized drawer keeps command buttons visible');
  await page.getByRole('button',{name:'Close Class tools',exact:true}).click();
  await page.getByTestId('class-tools-panel').waitFor({state:'hidden'});
  // The panel hides at once; focus returns to the launcher one frame later.
  await waitUntil(async () => await page.evaluate(() => document.activeElement?.dataset.testid === 'teacher-fab'),
    'Class tools must return keyboard focus after its native animation frame');
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.testid),'teacher-fab');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByTestId('class-tools-help').click();
  await page.getByRole('tab', { name: /Help/, selected: true }).waitFor();
});

for (const userRole of ['teacher', 'admin']) {
test(`Claimed ${userRole} tiles authorize, refresh, and enlarge previews from their own roster`, { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  await page.addInitScript(() => {
    // Freeze only the independent 30-second reconciliation callbacks during
    // the notification assertion. Fixed Date stops frame aging, but interval
    // timers still fire when Playwright advances its monotonic clock.
    const schedule = window.setInterval.bind(window);
    window.__claimedPreviewPeriodicReads = { paused: false, skipped: 0 };
    window.setInterval = (callback, delay, ...args) => schedule(
      typeof callback !== 'function' ? callback : (...parameters) => {
        if (delay === 30_000 && window.__claimedPreviewPeriodicReads.paused) {
          window.__claimedPreviewPeriodicReads.skipped += 1;
          return;
        }
        return callback(...parameters);
      }, delay, ...args,
    );
  });
  const contexts = [OWN_TESTING_CONTEXT_ID, OTHER_TESTING_CONTEXT_ID];
  const rows = contexts.map((contextId, index) => ({
    ...testingStudent(index ? SIGNED_OUT_STUDENT_ID : STUDENT_ID, contextId),
    contextAuthorityRevision: String(index + 7), contextEndsAt: '2026-09-14T16:00:00Z',
    classroomState: { revision: 3 },
    acceptedCapabilities: { scheduledClassroomV1: true, scopedAuthorityChecksV1: true, screenshotActiveObservationCadenceV1: true },
  }));
  let frame = 1;
  let deniedContext = null;
  // Production's navigation summary deliberately has no authority revision.
  const summary = ownSupervisionSummary(contexts.map(id => ({ id, name: `Claim ${id.slice(0, 4)}` })));
  const harness = await configureDashboard(page, {
    aggregate: aggregateController(), userRole, activeSession: teachingSession(),
    allSessions: [teachingSession()], acknowledgeSessionSubscriptions: true,
    claimedStudents: rows, coverageSummary: summary,
    observationLeaseResponse: (method, pathname) => method === 'PUT' && deniedContext && pathname.includes(deniedContext)
      ? { status: 403, body: { code: 'OBSERVATION_SESSION_UNAVAILABLE' } }
      : { renewAfterSeconds: 30 },
    screenshotTiles: async body => {
      // An older in-flight response must not satisfy a later frame's DOM wait.
      const requestFrame = frame;
      const row = rows.find(student => student.contextId === body.supervisionContextId);
      assert(row, 'A claimed preview uses its own supervision authority, never the unrelated class');
      const bindingVersion = `v3:claim-${row.studentId}`;
      // Fixed wall time isolates notification scope below. Each fixture frame
      // still represents a new logical capture, even with identical pixels;
      // equal time + equal bytes intentionally preserves the prior frame.
      const capturedAt = new Date((await page.evaluate(() => Date.now())) + requestFrame).toISOString();
      return { tiles: [{ studentId: row.studentId, bindingVersion, screenshot: {
        screenshot: TINY_SCREENSHOT_DATA_URL, bindingVersion, timestamp: capturedAt,
        tabTitle: `Claimed screen ${requestFrame}`, tabUrl: 'https://lesson.example.edu/work',
      } }] };
    },
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('button-view-claimed-students').click();
  await waitUntil(() => contexts.every(id => harness.observationLeaseRequests.some(request =>
    request.method === 'PUT' && request.pathname.includes(id))), 'Both claimed contexts must authorize previews');
  for (const row of rows) {
    await page.getByTestId(`screenshot-${row.studentId}`).waitFor();
    assert(harness.tileRequests.some(request => request.body.supervisionContextId === row.contextId
      && request.contextAuthorityRevision === row.contextAuthorityRevision));
  }
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  await page.getByTestId('expanded-screenshot-dialog').waitFor();
  await page.getByTestId('expanded-screenshot-dialog').getByRole('button', { name: 'Close' }).click();
  const readsBeforeEvent = harness.tileRequests.length;
  frame = 2;
  await harness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID,
    studentId: SIGNED_OUT_STUDENT_ID, capturedAt: TESTING_TIME.toISOString() });
  await page.clock.fastForward(5100);
  await waitUntil(() => harness.tileRequests.length > readsBeforeEvent,
    'A claimed screenshot notification refreshes without waiting for the 30-second fallback');
  await page.getByTestId(`card-student-${SIGNED_OUT_STUDENT_ID}`).getByText('Claimed screen 2', { exact: true }).waitFor();
  // Both contexts must be fresh before checking rejected events: the independent
  // 8-second preview watchdog may otherwise legitimately recover the untouched one.
  frame = 3;
  for (const row of rows) await harness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID,
    studentId: row.studentId, capturedAt: TESTING_TIME.toISOString() });
  await page.clock.fastForward(5100);
  for (const row of rows) await page.getByTestId(`card-student-${row.studentId}`).getByText('Claimed screen 3', { exact: true }).waitFor();
  // Check notification authority without ambient frame aging; the separate
  // recovery cases exercise the preview watchdog with an advancing wall clock.
  const rejectionWindowClock = await page.evaluate(() => ({ date: Date.now(), monotonic: performance.now() }));
  await page.clock.setFixedTime(rejectionWindowClock.date);
  await page.evaluate(() => { window.__claimedPreviewPeriodicReads.paused = true; });
  // Network idle does not include a pending five-second queue callback. An
  // authorized read can begin just after the first window, so require two
  // consecutive complete windows with no new screenshot read before measuring.
  let stableScreenshotWindows = 0;
  for (let cycle = 0; cycle < 6 && stableScreenshotWindows < 2; cycle += 1) {
    const before = harness.tileRequests.filter(request => request.pathname.endsWith('/screenshots')).length;
    await page.clock.runFor(5100);
    await page.waitForLoadState('networkidle');
    const after = harness.tileRequests.filter(request => request.pathname.endsWith('/screenshots')).length;
    stableScreenshotWindows = before === after ? stableScreenshotWindows + 1 : 0;
  }
  assert.equal(stableScreenshotWindows, 2, 'Earlier authorized screenshot work must quiesce before scope assertions');
  // Cross a complete reconciliation interval with no notifications. Its
  // callbacks must be paused rather than counted as a foreign event refresh.
  const readsBeforeQuietWindow = harness.tileRequests.filter(request => request.pathname.endsWith('/screenshots')).length;
  await page.clock.runFor(31_000);
  await page.waitForLoadState('networkidle');
  assert.equal(harness.tileRequests.filter(request => request.pathname.endsWith('/screenshots')).length, readsBeforeQuietWindow,
    'An isolated no-event window cannot be refreshed by periodic reconciliation');
  assert(await page.evaluate(() => window.__claimedPreviewPeriodicReads.skipped > 0),
    'The quiet window must actually cross a paused reconciliation interval');
  // Pausing periodic work must still leave the real targeted notification
  // queue and its five-second start ceiling operational.
  frame = 4;
  await harness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID,
    studentId: SIGNED_OUT_STUDENT_ID, capturedAt: TESTING_TIME.toISOString() });
  await page.clock.runFor(5100);
  await page.getByTestId(`card-student-${SIGNED_OUT_STUDENT_ID}`).getByText('Claimed screen 4', { exact: true }).waitFor();
  await page.waitForLoadState('networkidle');
  assert.equal(harness.tileRequests.filter(request => request.pathname.endsWith('/screenshots')).length, readsBeforeQuietWindow + 1,
    'An eligible claimed notification performs one targeted read while periodic work is paused');
  const authorizedReads = harness.tileRequests.filter(request => request.pathname.endsWith('/screenshots')).length;
  await harness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SECOND_SCHOOL_ID, studentId: STUDENT_ID });
  await harness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID, studentId: STUDENT_ID, teachingSessionId: OWN_SESSION_ID });
  await page.clock.fastForward(5100);
  await page.waitForTimeout(100);
  assert.equal(harness.tileRequests.filter(request => request.pathname.endsWith('/screenshots')).length, authorizedReads,
    'Foreign-school and unrelated teaching-session notifications cannot refresh claimed previews');
  await page.evaluate(() => { window.__claimedPreviewPeriodicReads.paused = false; });
  const rejectionWindowElapsedMs = await page.evaluate(started => performance.now() - started, rejectionWindowClock.monotonic);
  await page.clock.setSystemTime(new Date(rejectionWindowClock.date + rejectionWindowElapsedMs));
  deniedContext = OWN_TESTING_CONTEXT_ID;
  await page.clock.fastForward(31_000);
  await page.getByTestId(`screenshot-${STUDENT_ID}`).waitFor({ state: 'hidden' });
  await page.getByTestId(`screenshot-${SIGNED_OUT_STUDENT_ID}`).waitFor();
  assert.equal(await page.getByTestId(`card-student-${STUDENT_ID}`).count(), 1,
    'Losing preview authority hides private pixels without discarding the roster');
  deniedContext = null;
  rows[0] = { ...rows[0], contextAuthorityRevision: '9' };
  harness.setClaimedStudents([...rows]);
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await page.getByTestId(`screenshot-${STUDENT_ID}`).waitFor();
  assert(harness.observationLeaseRequests.some(request => request.method === 'PUT'
    && request.pathname.includes(OWN_TESTING_CONTEXT_ID) && request.contextAuthorityRevision === '9'),
  'Replacement authority acquires its own lease before restoring a claimed preview');
  harness.setClaimedStudents(rows.slice(1));
  harness.setCoverageSummary(ownSupervisionSummary([{ id: OTHER_TESTING_CONTEXT_ID, name: 'Remaining claim' }]));
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor({ state: 'hidden' });
  await page.getByTestId(`screenshot-${SIGNED_OUT_STUDENT_ID}`).waitFor();
  assert.equal(await page.getByTestId(`screenshot-${STUDENT_ID}`).count(), 0, 'Released students lose their preview');
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});
}

for (const observerRole of ['admin', 'school_admin']) {
test(`${observerRole} Observe previews a current reporting class without teacher login or live promotion`, { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  const now = new Date();
  await page.clock.install({ time: now });
  let observed = { ...teachingSession({ id: OBSERVED_SESSION_ID, groupId: OBSERVED_GROUP_ID, teacherId: OTHER_TEACHER_ID }),
    sessionMode: 'scheduled_report', scheduledState: 'active', scheduledDate: now.toISOString().slice(0, 10),
    supervisionStatus: 'awaiting_teacher' };
  let observedCapture = 0;
  const mutations = [];
  page.on('request', request => {
    if (request.method() !== 'GET' && /\/api\/sessions(?:\/|$)/.test(new URL(request.url()).pathname)) {
      mutations.push({ method: request.method(), url: request.url() });
    }
  });
  const harness = await configureDashboard(page, {
    userRole: observerRole, activeSession: null, allSessions: [observed], acknowledgeSessionSubscriptions: true,
    // Reporting metadata alone still grants nothing. This is the server's
    // explicit read-only authorization for the current frozen occurrence.
    observableActivities: () => [{ ...observed, name: 'Biology', source: 'scheduled_class', purpose: 'class',
      authority: { teachingSessionId: observed.id }, owner: { id: OTHER_TEACHER_ID, name: 'Assigned teacher' },
      startsAt: new Date(now.getTime() - 60_000).toISOString(), endsAt: new Date(now.getTime() + 3_600_000).toISOString(),
      studentCount: 1, capabilities: { observe: true, screenshots: true, commands: false, fab: false, liveView: false } }],
    aggregate: aggregateController({ scoped: success([student({ lastSeenAt: now.toISOString(), realtimeObservedAt: now.toISOString() })]) }),
    sessionSubscriptionResponse: request => request.accessMode === 'observe'
      ? { type: 'session-subscription-success' }
      : { type: 'session-subscription-error', code: 'SESSION_UNAVAILABLE' },
    screenshotTiles: () => ({ tiles: [{ studentId: STUDENT_ID, bindingVersion: 'v2:observe-promotion',
      screenshot: { screenshot: TINY_SCREENSHOT_DATA_URL, timestamp: new Date(now.getTime() + observedCapture * 1000).toISOString(),
        bindingVersion: 'v2:observe-promotion', tabTitle: `Observed screen ${observedCapture}`, tabUrl: 'https://lesson.example.edu/observe' } }] }),
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('select-admin-observe').waitFor();
  await page.getByTestId('select-admin-observe').selectOption(OBSERVED_SESSION_ID);
  await waitUntil(() => harness.websocketMessages.some(message => message.type === 'subscribe-session'
    && message.sessionId === OBSERVED_SESSION_ID && message.accessMode === 'observe'), 'Observe subscribes without promoting the reporting occurrence');
  await page.getByTestId(`screenshot-${STUDENT_ID}`).waitFor();
  assert.equal(observed.sessionMode, 'scheduled_report', 'The teacher has not started live supervision');
  await page.getByTestId('observe-awaiting-teacher').waitFor();
  assert.match(await page.getByTestId('observe-awaiting-teacher').innerText(), /teacher has not started live supervision/i);
  await page.waitForFunction(() => document.querySelector('[data-testid="badge-connection-status"]')?.textContent?.trim() === 'Live updates');
  assert(harness.observationLeaseRequests.some(request => request.method === 'PUT' && request.pathname.includes(OBSERVED_SESSION_ID)));
  assert.equal(await page.getByTestId('teacher-fab').count(), 0);
  assert.equal(await page.getByRole('button', { name: /End testing|Release all|Release student|Teach Class|End Class/ }).count(), 0);
  await assertCommandEntryPointsUnavailable(page, harness.commandPosts);
  observedCapture = 1;
  await harness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID,
    teachingSessionId: OBSERVED_SESSION_ID, studentId: STUDENT_ID });
  await page.clock.fastForward(5100);
  await page.getByTestId(`card-student-${STUDENT_ID}`).getByText('Observed screen 1', { exact: true }).waitFor();
  assert.equal(await page.getByTestId('session-subscription-error').count(), 0);
  assert.equal(await page.getByTestId('screenshot-observation-ineligible').count(), 0);
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  await page.getByTestId('expanded-screenshot-dialog').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(observed.sessionMode, 'scheduled_report', 'Two previews render while the teacher remains absent');
  await chatEvidence(page, `observe-teacher-absent-${observerRole}`);
  // A subsequent real teacher start does not replace the selected class or
  // grant classroom controls to the observer.
  observed = { ...observed, sessionMode: 'live', supervisionStatus: 'live', rosterSnapshotCompletedAt: now.toISOString() };
  harness.setAllSessions([observed]);
  await page.clock.fastForward(10_100);
  await page.getByTestId('observe-awaiting-teacher').waitFor({ state: 'hidden' });
  assert.equal(await page.getByTestId('select-admin-observe').inputValue(), OBSERVED_SESSION_ID);
  await page.getByTestId('observe-read-only-banner').waitFor();
  assert.deepEqual(harness.commandPosts, [], 'Observing must not silently take classroom control');
  assert.deepEqual(mutations, [], 'Observe must not start, end or promote a teaching session');
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});
}

test('Observe selection stays scoped when a refresh removes the observed class', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install();
  const own = teachingSession();
  const observed = teachingSession({ id: OBSERVED_SESSION_ID, groupId: OBSERVED_GROUP_ID, teacherId: OTHER_TEACHER_ID });
  const aggregate = aggregateController({ scoped: success([student()]) });
  const harness = await configureDashboard(page, {
    activeSession: own, allSessions: [own, observed], aggregate, acknowledgeSessionSubscriptions: true,
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('select-admin-observe').selectOption(OBSERVED_SESSION_ID);
  await page.getByTestId('observe-read-only-banner').waitFor();
  await waitUntil(() => harness.websocketMessages.some(message => message.type === 'subscribe-session'
    && message.sessionId === OBSERVED_SESSION_ID), 'Observe starts on the selected live class');
  const previousReads = harness.sessionRequests.filter(pathname => pathname === '/api/sessions/all').length;
  const requestStart = aggregate.requests.length;
  harness.setAllSessions([own]);
  await page.clock.fastForward(10_100);
  await waitUntil(() => harness.sessionRequests.filter(pathname => pathname === '/api/sessions/all').length > previousReads,
    'The observer reconciles the active class list');
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(await page.getByTestId('observe-read-only-banner').count(), 1,
    'Removing the observed session must not silently switch into the administrator-owned class');
  assert.equal(await page.getByTestId('teacher-fab').count(), 0);
  assert.ok(aggregate.requests.slice(requestStart).every(request => request.teachingSessionId === OBSERVED_SESSION_ID),
    'An unavailable Observe selection must never become an own-class or school-wide read');
  assert.equal(await page.getByTestId('select-admin-observe').inputValue(), OBSERVED_SESSION_ID);
  harness.setAllSessions([]);
  const emptyListReads = harness.sessionRequests.filter(pathname => pathname === '/api/sessions/all').length;
  await page.clock.fastForward(10_100);
  await waitUntil(() => harness.sessionRequests.filter(pathname => pathname === '/api/sessions/all').length > emptyListReads,
    'The empty class list is reconciled');
  await page.getByTestId('select-admin-observe').selectOption('');
  await page.getByTestId('observe-read-only-banner').waitFor({ state: 'hidden' });
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});


test('Available testing labels use only the active applied block and keep other students neutral', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const groups = [{ id: 'test-a', name: 'Vatter MAP Test A' }, { id: 'test-b', name: 'Wendell MAP Test B' }];
  const rows = [STUDENT_ID, SIGNED_OUT_STUDENT_ID].map((studentId, index) => ({
    ...student({ studentId, studentName: `Available student ${index + 1}` }),
    classes: [],
    matchingGroups: groups,
    matchingScopes: [{ id: 'saved-scope', name: 'Another saved testing scope' }],
    activeTestingGroup: index === 0 ? { groupId: 'test-a', name: 'Applied MAP Test A', applicationId: 'application-a',
      blockId: 'block-a', date: '2026-09-14', startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T13:00:00Z' } : null,
  }));
  const harness = await configureDashboard(page, { aggregate: aggregateController(), userRole: 'teacher', availableStudents: rows });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('button-view-available-students').click();
  await page.getByRole('heading', { name: 'Applied MAP Test A - 1 available', exact: true }).waitFor();
  await page.getByRole('heading', { name: 'No class assigned - 1 available', exact: true }).waitFor();
  assert.equal(await page.getByTestId(`badge-available-testing-${STUDENT_ID}`).textContent(), 'Applied MAP Test A');
  assert.equal(await page.getByTestId(`badge-available-testing-${SIGNED_OUT_STUDENT_ID}`).count(), 0);
  for (const group of groups) assert.equal(await page.getByText(group.name, { exact: true }).count(), 0);
  assert.equal(await page.getByText('Another saved testing scope', { exact: true }).count(), 0);
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('Available testing labels expire at the applied block end even when refresh fails', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const endsAt = new Date(TESTING_TIME.getTime() + 30_000).toISOString();
  const row = { ...student(), classes: [], matchingGroups: [{ id: 'saved-testing', name: 'Saved MAP roster' }],
    activeTestingGroup: { groupId: 'saved-testing', name: 'Current MAP block', applicationId: 'application-a',
      blockId: 'block-a', date: '2026-09-14', startsAt: '2026-09-14T12:00:00Z', endsAt } };
  const harness = await configureDashboard(page, { aggregate: aggregateController(), userRole: 'teacher' });
  let reads = 0;
  await page.route('**/api/coverage/available-students', route => {
    reads += 1;
    return route.fulfill(reads === 1
      ? { json: { students: [row], serverTime: TESTING_TIME.toISOString(), testingNextBoundaryAt: endsAt } }
      : { status: 503, json: { error: 'Temporary refresh failure' } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('button-view-available-students').click();
  await page.getByRole('heading', { name: 'Current MAP block - 1 available', exact: true }).waitFor();
  await harness.authenticateWebSocket();
  await page.clock.fastForward(30_100);
  await page.getByRole('heading', { name: 'No class assigned - 1 available', exact: true }).waitFor();
  assert.equal(await page.getByTestId(`badge-available-testing-${STUDENT_ID}`).count(), 0);
  assert.equal(await page.getByText('Current MAP block', { exact: true }).count(), 0);
  await waitUntil(() => reads > 1, 'The applied testing boundary refreshes Available without a realtime event');
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('Available testing labels refresh at the next applied start with an authenticated socket', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const startsAt = new Date(TESTING_TIME.getTime() + 30_000).toISOString();
  const endsAt = new Date(TESTING_TIME.getTime() + 60_000).toISOString();
  const row = { ...student(), classes: [], matchingGroups: [{ id: 'saved-testing', name: 'Saved MAP roster' }] };
  const harness = await configureDashboard(page, { aggregate: aggregateController(), userRole: 'teacher' });
  let reads = 0;
  await page.route('**/api/coverage/available-students', route => {
    reads += 1;
    const active = reads > 1;
    return route.fulfill({ json: { students: [{ ...row, activeTestingGroup: active ? {
      groupId: 'saved-testing', name: 'Applied MAP block', applicationId: 'application-a', blockId: 'block-a',
      date: '2026-09-14', startsAt, endsAt,
    } : null }], serverTime: active ? startsAt : TESTING_TIME.toISOString(), testingNextBoundaryAt: active ? endsAt : startsAt } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('button-view-available-students').click();
  await page.getByRole('heading', { name: 'No class assigned - 1 available', exact: true }).waitFor();
  assert.equal(await page.getByTestId(`badge-available-testing-${STUDENT_ID}`).count(), 0);
  await harness.authenticateWebSocket();
  await page.clock.fastForward(30_100);
  await page.getByRole('heading', { name: 'Applied MAP block - 1 available', exact: true }).waitFor();
  assert.equal(await page.getByTestId(`badge-available-testing-${STUDENT_ID}`).textContent(), 'Applied MAP block');
  assert.ok(reads > 1);
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('Available testing labels reconcile terminal activation without a realtime event', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const harness = await configureDashboard(page, { aggregate: aggregateController(), userRole: 'teacher' });
  let reads = 0;
  await page.route('**/api/coverage/available-students', route => {
    reads += 1;
    return route.fulfill({ json: { students: [{ ...student(), classes: [], matchingGroups: [{ id: 'saved-testing', name: 'Saved MAP roster' }],
      activeTestingGroup: reads === 1 ? { groupId: 'saved-testing', name: 'Pending MAP block', applicationId: 'application-a',
        blockId: 'block-a', date: '2026-09-14', startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T13:00:00Z' } : null,
    }], serverTime: TESTING_TIME.toISOString(), testingNextBoundaryAt: null } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('button-view-available-students').click();
  await page.getByRole('heading', { name: 'Pending MAP block - 1 available', exact: true }).waitFor();
  await harness.authenticateWebSocket();
  await page.clock.fastForward(10_100);
  await page.getByRole('heading', { name: 'No class assigned - 1 available', exact: true }).waitFor();
  assert.equal(await page.getByTestId(`badge-available-testing-${STUDENT_ID}`).count(), 0);
  assert.ok(reads > 1);
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('ordinary claims from an inactive testing group open a neutral room and preserve the current class', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const own = scheduledClassActivity({ startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z' });
  const claim = scheduledTestingActivity({ id: OWN_TESTING_CONTEXT_ID, name: 'My room', purpose: 'claim', source: 'ad_hoc_supervision',
    contextType: 'temporary_room', teacherId: ADMIN_ID, staffIds: [ADMIN_ID], assignedStaffId: ADMIN_ID, contextAuthorityRevision: '2', studentCount: 1,
    startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z' });
  const claimed = { ...testingStudent(STUDENT_ID, claim.id), purpose: 'claim', contextName: 'Claimed students', contextAuthorityRevision: '2' };
  let claimedNow = false;
  let released = false;
  const harness = await configureDashboard(page, {
    userRole: 'teacher', activeSession: teachingSession(), acknowledgeSessionSubscriptions: true,
    aggregate: aggregateController({ scoped: success([student({ studentId: MOVED_CLASS_STUDENT_ID, studentName: 'Own class student' })]) }),
    dashboardActivity: scheduledActivityResponse(own, { serverTime: TESTING_TIME.toISOString() }),
    availableStudents: [{ ...claimed, classes: [], matchingGroups: [{ id: 'saved-testing-group', name: 'Reading MAP' }] }],
    claimedStudents: () => claimedNow && !released ? [claimed] : [],
    coverageSummary: () => ({ ...ownSupervisionSummary(claimedNow && !released ? [claim] : []), ownAdHocContexts: claimedNow && !released ? [{ ...claim, activeStudentCount: 1 }] : [] }),
    claimResponse: request => {
      assert.deepEqual(request.postDataJSON().studentIds, [STUDENT_ID]);
      assert.equal(request.postDataJSON().action, 'claim_room');
      assert.equal(request.postDataJSON().reviewToken, 'synthetic-room-review');
      claimedNow = true;
      harness.setDashboardActivity({ ...scheduledActivityResponse(own, { serverTime: TESTING_TIME.toISOString() }), room: claim });
      return { context: claim };
    },
  });
  await installRoomPreview(page, [claimed]);
  await page.route('**/api/students-aggregated*', route => route.fulfill({ json: new URL(route.request().url()).searchParams.get('supervisionContextId') === claim.id
    ? [claimed] : [student({ studentId: MOVED_CLASS_STUDENT_ID, studentName: 'Own class student' })] }));
  await page.route(`**/api/coverage/contexts/${claim.id}/release`, async route => {
    assert.deepEqual(route.request().postDataJSON().studentIds, [STUDENT_ID]);
    assert.equal(route.request().headers()['x-classpilot-context-authority-revision'], '2');
    released = true; harness.setDashboardActivity(scheduledActivityResponse(own, { serverTime: TESTING_TIME.toISOString() }));
    await route.fulfill({ json: { releasedCount: 1 } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('button-view-available-students').click();
  await page.getByRole('heading', { name: 'No class assigned - 1 available', exact: true }).waitFor();
  assert.equal(await page.getByText('Reading MAP', { exact: true }).count(), 0);
  assert.equal(await page.getByTestId(`badge-available-testing-${STUDENT_ID}`).count(), 0);
  await page.getByTestId('button-claim-all-students').click();
  await page.getByTestId('review-supervision').click();
  await page.getByTestId('confirm-supervision-review').click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await assertPickupView(page, 'claimed');
  await page.getByRole('heading', { name: 'My room', exact: true }).waitFor();
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  assert.equal(await page.getByRole('button', { name: 'End testing', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Remove from room', exact: true }).waitFor();
  await page.getByTestId('button-view-class-students').click();
  await page.getByTestId(`card-student-${MOVED_CLASS_STUDENT_ID}`).waitFor();
  await page.getByTestId('button-view-claimed-students').click();
  await page.getByRole('button', { name: 'Remove from room', exact: true }).click();
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor({ state: 'hidden' });
  assert.equal(released, true);
  assert.deepEqual(harness.pageErrors, []);
});

test('Available scheduled Claim opens one room and renders only independently stamped V3 wire frames', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  const now = new Date('2026-09-15T13:11:30Z');
  await page.clock.setFixedTime(now);
  const regular = scheduledClassActivity({ teacherId: ADMIN_ID, endsAt: '2026-09-15T14:00:00Z' });
  const claimed = scheduledTestingActivity({ source: 'ad_hoc_supervision', purpose: 'claim', contextType: 'temporary_room',
    name: 'My room', teacherId: ADMIN_ID, staffIds: [ADMIN_ID], studentCount: 2, endsAt: '2026-09-15T14:00:00Z' });
  const conflictId = 'scheduled-coverage-conflict';
  const claimContext = { ...claimed, assignedStaffId: ADMIN_ID };
  const roster = [STUDENT_ID, SIGNED_OUT_STUDENT_ID].map((studentId, index) => student({
    studentId, studentName: `Coverage student ${index + 1}`, extensionVersion: '2.9.2',
    lastSeenAt: now.toISOString(), realtimeObservedAt: now.toISOString(), realtimeBinding: `coverage-binding-${index}`,
    classroomState: { revision: 387, supervisionContextId: claimed.id },
    acceptedCapabilities: { scheduledClassroomV1: true, scopedAuthorityChecksV1: true, screenshotActiveObservationCadenceV1: true },
    screenshotHealth: { alarmActive: true, lastErrorAt: 0, lastSuccessAt: now.getTime() },
    supervisionState: 'temporary_coverage', supervisionContext: { id: claimed.id, type: 'supervision_group', assignedStaffId: ADMIN_ID },
  }));
  const available = roster.map(row => ({ ...row, supervisionState: 'available', supervisionContext: null,
    classes: [{ id: OWN_GROUP_ID, name: 'Grade 6 SS', gradeLevel: '6' }],
    matchingScheduledCoverage: { id: conflictId, className: 'Grade 6 SS', teacherName: 'Scheduled teacher' } }));
  const aggregate = aggregateController({ scoped: success([]) });
  // These are raw API responses. Do not repair a missing screenshot stamp by
  // copying the outer bindingVersion into it: that hid a production serializer bug.
  const unstampedWireResponse = { tiles: roster.map(row => ({ studentId: row.studentId,
    bindingVersion: `v3:coverage-${row.studentId}`, screenshot: {
      screenshot: TINY_SCREENSHOT_DATA_URL, timestamp: now.toISOString(), tabTitle: 'Coverage work',
    } })) };
  const stampedWireResponse = { tiles: roster.map(row => ({ studentId: row.studentId,
    bindingVersion: `v3:coverage-${row.studentId}`, screenshot: {
      screenshot: TINY_SCREENSHOT_DATA_URL, timestamp: now.toISOString(), tabTitle: 'Coverage work',
      bindingVersion: `v3:coverage-${row.studentId}`,
    } })) };
  let wireResponse = unstampedWireResponse;
  let harness;
  harness = await configureDashboard(page, { aggregate, userRole: 'admin', activeSession: teachingSession(),
    acknowledgeSessionSubscriptions: true,
    dashboardActivity: scheduledActivityResponse(regular, { serverTime: now.toISOString() }),
    coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] },
    screenshotTiles: () => wireResponse,
    claimResponse: request => {
      assert.deepEqual(request.postDataJSON().studentIds, roster.map(row => row.studentId));
      assert.equal(request.postDataJSON().scheduledConflictId, undefined);
      assert.equal(request.postDataJSON().action, 'claim_room');
      assert.equal(request.postDataJSON().reviewToken, 'synthetic-room-review');
      aggregate.setScopedResponse(success(roster));
      harness.setDashboardActivity({ ...scheduledActivityResponse(regular, { serverTime: now.toISOString() }), room: claimed });
      return { context: claimContext };
    },
  });
  await installRoomPreview(page, available, () => true, claimed.endsAt);
  await page.route('**/api/coverage/available-students', route => route.fulfill({ json: { students: [], scheduledCoverageGroups: [{
    id: conflictId, className: 'Grade 6 SS', label: 'Scheduled Supervision Needed: Grade 6 SS', students: available,
  }] } }));
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('button-view-available-students').click();
  await page.getByTestId(`button-claim-scheduled-coverage-${conflictId}`).click();
  await page.getByTestId('review-supervision').click();
  await page.getByTestId('confirm-supervision-review').click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await assertPickupView(page, 'claimed');
  await page.getByRole('button', { name: 'End room', exact: true }).waitFor();
  for (const row of roster) {
    await page.getByTestId(`screenshot-stale-${row.studentId}`).getByText('Preview delayed', { exact: true }).waitFor();
    assert.equal(await page.getByTestId(`screenshot-${row.studentId}`).count(), 0,
      'An unstamped raw V3 payload must remain private even though its outer row is authorized');
  }
  assert.ok(harness.observationLeaseRequests.some(request => request.method === 'PUT'
    && request.pathname.includes(claimed.id) && request.contextAuthorityRevision === '0'));
  const screenshotRequests = () => harness.tileRequests.filter(request => request.pathname.endsWith('/screenshots'));
  assert.ok(screenshotRequests().length > 0);
  assert.ok(screenshotRequests().every(request => request.body.supervisionContextId === claimed.id
    && !request.body.teachingSessionId && request.contextAuthorityRevision === '0'));
  wireResponse = stampedWireResponse;
  await harness.authenticateWebSocket();
  for (const row of roster) await harness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID,
    supervisionContextId: claimed.id, contextAuthorityRevision: '0', studentId: row.studentId });
  for (const row of roster) {
    await page.getByTestId(`screenshot-${row.studentId}`).waitFor();
    assert.equal(await page.getByTestId(`screenshot-${row.studentId}`).getAttribute('src'), TINY_SCREENSHOT_DATA_URL);
  }
  assert.deepEqual(harness.pageErrors, []);
});

test('administrator Observe renders revision-bound previews for active testing and claimed groups without controls', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  let activities = [
    { id: OWN_TESTING_CONTEXT_ID, purpose: 'testing', name: 'Active MAP', owner: { id: OTHER_TEACHER_ID, name: 'Teacher' } },
    { id: OTHER_TESTING_CONTEXT_ID, purpose: 'claim', name: 'Claimed students', owner: { id: ADMIN_ID, name: 'Administrator' } },
  ].map(activity => ({ ...activity, source: activity.purpose === 'testing' ? 'scheduled_testing' : 'ad_hoc_supervision',
    authority: { supervisionContextId: activity.id, contextAuthorityRevision: '7' }, studentCount: 1,
    startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z',
    capabilities: { observe: true, screenshots: true, commands: false, fab: false, liveView: false } }));
  const aggregate = aggregateController();
  let frame = 1;
  const harness = await configureDashboard(page, {
    activeSession: null, observableActivities: () => activities, acknowledgeSessionSubscriptions: true, aggregate,
    dashboardActivity: scheduledActivityResponse(scheduledClassActivity({ name: 'Own unrelated class', startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z' }), { serverTime: TESTING_TIME.toISOString() }),
    screenshotTiles: body => ({ tiles: [{ studentId: STUDENT_ID, bindingVersion: `v3:${body.supervisionContextId}`, screenshot: {
      screenshot: TINY_SCREENSHOT_DATA_URL, bindingVersion: `v3:${body.supervisionContextId}`,
      timestamp: new Date(TESTING_TIME.getTime() + frame * 1000).toISOString(), tabTitle: `Observed capture ${frame}`, tabUrl: 'https://lesson.example.edu',
    } }] }),
  });
  await page.goto(`${baseURL}/classpilot`);
  for (const activity of activities) {
    aggregate.setScopedResponse(success([{ ...testingStudent(STUDENT_ID, activity.id),
      supervisionContext: { id: activity.id, type: 'testing', assignedStaffId: activity.owner.id },
      acceptedCapabilities: { scheduledClassroomV1: true, scopedAuthorityChecksV1: true }, contextAuthorityRevision: '7' }]));
    await page.getByTestId('select-admin-observe').selectOption(activity.id);
    await page.getByTestId('observe-read-only-banner').waitFor();
    assert.match(await page.getByTestId('scheduled-class-banner').innerText(), new RegExp(activity.name));
    assert.doesNotMatch(await page.getByTestId('scheduled-class-banner').innerText(), /Own unrelated class/);
    await page.getByTestId(`screenshot-${STUDENT_ID}`).waitFor();
    assert(harness.observationLeaseRequests.some(request => request.method === 'PUT' && request.pathname.includes(activity.id) && request.contextAuthorityRevision === '7'));
    assert(harness.tileRequests.some(request => request.body.supervisionContextId === activity.id && request.contextAuthorityRevision === '7'));
    assert(harness.websocketMessages.some(message => message.type === 'subscribe-session' && message.supervisionContextId === activity.id && message.accessMode === 'observe'));
    assert.equal(await page.getByTestId('teacher-fab').count(), 0);
    assert.equal(await page.getByRole('button', { name: /End testing|Release all|Release student|Teach Class|End Class/ }).count(), 0);
    frame += 1;
    await harness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID, supervisionContextId: activity.id, contextAuthorityRevision: '7', studentId: STUDENT_ID });
    await page.clock.fastForward(5100);
    await page.getByTestId(`card-student-${STUDENT_ID}`).getByText(`Observed capture ${frame}`, { exact: true }).waitFor();
    await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
    await page.getByTestId('expanded-screenshot-dialog').waitFor();
    await page.keyboard.press('Escape');
  }
  const selectedId = activities[1].id;
  aggregate.setScopedResponse(success([]));
  await harness.sendWebSocketMessage({ type: 'coverage-summary-updated', schoolId: SCHOOL_ID });
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor({ state: 'hidden' });
  await harness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID,
    supervisionContextId: selectedId, contextAuthorityRevision: '7', studentId: STUDENT_ID });
  await page.clock.fastForward(5100);
  assert.equal(await page.getByTestId(`screenshot-${STUDENT_ID}`).count(), 0, 'A released student cannot regain pixels through a delayed notice');
  activities = [];
  await harness.sendWebSocketMessage({ type: 'dashboard-activity-updated', schoolId: SCHOOL_ID, supervisionContextId: selectedId });
  await page.getByTestId(`screenshot-${STUDENT_ID}`).waitFor({ state: 'hidden' });
  assert.equal(await page.getByTestId('select-admin-observe').inputValue(), selectedId);
  await waitUntil(() => harness.websocketMessages.some(message => message.type === 'unsubscribe-session' && message.supervisionContextId === selectedId), 'Ended Observe subscription is released');
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});


test('Observe authority clears on administrator role loss and does not return after role restoration', { timeout: 60_000 }, async context => {
  const entry = `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {MemoryRouter} from 'react-router-dom'; import {QueryClientProvider} from '@tanstack/react-query';
    import {AuthProvider,useAuth} from '/src/contexts/AuthContext.jsx';
    import {LicenseProvider} from '/src/contexts/LicenseContext.jsx'; import {ThemeProvider} from '/src/contexts/ThemeContext.jsx';
    import {queryClient} from '/src/lib/queryClient.js'; import Dashboard from '/src/products/classpilot/pages/Dashboard.jsx'; import '/src/index.css';
    function Bridge(){const auth=useAuth();React.useEffect(()=>{window.__refreshObserveUser=auth.refetchUser;},[auth.refetchUser]);return null;}
    createRoot(document.getElementById('root')).render(React.createElement(QueryClientProvider,{client:queryClient},React.createElement(AuthProvider,null,React.createElement(LicenseProvider,null,React.createElement(ThemeProvider,null,React.createElement(MemoryRouter,null,React.createElement(React.Fragment,null,React.createElement(Bridge),React.createElement(Dashboard))))))));
  `;
  const { browser, baseURL } = await assignedTestingBrowser(context, { plugins: [{
    name: 'observe-role-fixture',
    configureServer(server) { server.middlewares.use(async (req, res, next) => {
      if (req.url !== '/__observe-role') return next();
      res.setHeader('Content-Type', 'text/html');
      res.end(await server.transformIndexHtml(req.url, '<!doctype html><html><body><div id="root"></div><script type="module" src="/__observe-role-entry.jsx"></script></body></html>'));
    }); },
    resolveId(id) { if (id === '/__observe-role-entry.jsx') return '\0observe-role-entry'; },
    load(id) { if (id === '\0observe-role-entry') return entry; },
  }] });
  const page = await browser.newPage();
  let role = 'admin';
  const observed = teachingSession({ id: OBSERVED_SESSION_ID, groupId: OBSERVED_GROUP_ID, teacherId: OTHER_TEACHER_ID });
  const harness = await configureDashboard(page, {
    activeSession: null, allSessions: [observed], acknowledgeSessionSubscriptions: true,
    authentication: () => authResponse(role), expectedWebsocketRole: () => role === 'admin' ? 'school_admin' : 'teacher',
    aggregate: aggregateController({ scoped: success([student()]) }),
  });
  await page.goto(`${baseURL}/__observe-role`);
  await page.getByTestId('select-admin-observe').selectOption(OBSERVED_SESSION_ID);
  await page.getByTestId('observe-read-only-banner').waitFor();
  role = 'teacher'; await page.evaluate(() => window.__refreshObserveUser());
  await page.getByTestId('select-admin-observe').waitFor({ state: 'hidden' });
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor({ state: 'hidden' });
  role = 'admin'; await page.evaluate(() => window.__refreshObserveUser());
  await page.getByTestId('select-admin-observe').waitFor();
  assert.equal(await page.getByTestId('select-admin-observe').inputValue(), '');
  assert.equal(await page.getByTestId('observe-read-only-banner').count(), 0);
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});


async function installHubNavigation(page, state) {
  await page.addInitScript(value => {
    if (location.pathname === '/classpilot') history.replaceState({ ...history.state, usr: value }, '');
  }, state);
}

test('temporary room binds mixed-grade filters, commands, previews and FAB to one authority across bells and reload', { timeout: 120_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  await page.clock.install({ time: TESTING_TIME });
  const room = scheduledTestingActivity({ id: 'mixed-room', name: 'My room', purpose: 'claim', contextType: 'temporary_room',
    source: 'ad_hoc_supervision', teacherId: ADMIN_ID, staffIds: [ADMIN_ID], contextAuthorityRevision: '7', studentCount: 3,
    authority: { supervisionContextId: 'mixed-room' }, startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z' });
  const roomRows = ['3', '4', '5'].map(grade => student({ studentId: `room-grade-${grade}`, studentName: `Grade ${grade} Student`, gradeLevel: grade,
    classes: [{ id: `homeroom-${grade}`, name: `Grade ${grade} Homeroom` }], supervisionState: 'temporary_coverage',
    supervisionContext: { id: room.id, assignedStaffId: ADMIN_ID }, contextAuthorityRevision: '7',
    acceptedCapabilities: { scheduledClassroomV1: true, scopedAuthorityChecksV1: true },
    lastSeenAt: TESTING_TIME.toISOString(), realtimeObservedAt: TESTING_TIME.toISOString() }));
  const regular = scheduledClassActivity({ startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T12:41:00Z' });
  const response = current => ({ ...scheduledActivityResponse(current, { serverTime: TESTING_TIME.toISOString() }), room });
  const harness = await configureDashboard(page, { userRole: 'teacher', aggregate: aggregateController(), acknowledgeSessionSubscriptions: true,
    dashboardActivity: response(regular), coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [], availableStudentCount: 6 },
    screenshotTiles: body => ({ tiles: body.studentIds.map(studentId => ({ studentId, bindingVersion: `room:${studentId}`, screenshot: {
      screenshot: TINY_SCREENSHOT_DATA_URL, bindingVersion: `room:${studentId}`, timestamp: TESTING_TIME.toISOString(),
    } })) }) });
  const rosterReads = [];
  const commands = [];
  const privateReads = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (['/api/teacher/messages', '/api/teacher/raised-hands'].includes(url.pathname)) privateReads.push(url);
  });
  await page.route('**/api/students-aggregated*', async route => {
    const url = new URL(route.request().url()); rosterReads.push(url);
    await route.fulfill({ json: url.searchParams.get('supervisionContextId') === room.id ? roomRows : [student({ studentId: 'normal-class-only', studentName: 'Normal class student' })] });
  });
  await page.route('**/api/commands', async route => {
    const body = route.request().postDataJSON(); commands.push({ body, revision: route.request().headers()['x-classpilot-context-authority-revision'] });
    await route.fulfill({ json: { command: { id: `room-command-${commands.length}`, ...body,
      targets: body.targetStudentIds.map(studentId => ({ studentId, status: 'completed' })) } } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('temporary-room-controls').waitFor();
  await assertPickupView(page, 'claimed');
  assert.deepEqual(await numericSupervisionBadge(page, 'button-view-available-students'), [6], 'Available count loads independently from opening its roster');
  for (const row of roomRows) await page.getByTestId(`card-student-${row.studentId}`).waitFor();
  const roomEvidence = process.env.CLASSPILOT_ACTIVITY_EVIDENCE_DIR;
  if (roomEvidence) {
    mkdirSync(roomEvidence, { recursive: true });
    await page.screenshot({ path: path.join(roomEvidence, 'temporary-room-mixed-grade.png'), fullPage: true });
  }
  assert.equal(await page.getByTestId('card-student-normal-class-only').count(), 0);
  await page.getByRole('button', { name: 'Class tools', exact: true }).waitFor();
  await page.getByLabel('Filter room by grade').selectOption('3');
  await page.getByTestId('card-student-room-grade-4').waitFor({ state: 'hidden' });
  await page.getByTestId('button-open-tab').click();
  await page.getByTestId('input-open-tab-url').fill('https://lesson.example.edu');
  await page.getByTestId('button-confirm-open-tab').click();
  await waitUntil(() => commands.length === 1, 'Filtered room action must dispatch');
  assert.deepEqual(commands[0].body.targetStudentIds, ['room-grade-3']);
  assert.equal(commands[0].body.supervisionContextId, room.id);
  assert.equal(commands[0].body.teachingSessionId, undefined);
  assert.equal(commands[0].revision, '7');
  assert(harness.tileRequests.some(request => request.body.supervisionContextId === room.id && request.contextAuthorityRevision === '7'));
  assert(privateReads.length > 0 && privateReads.every(url => url.searchParams.get('supervisionContextId') === room.id));
  assert(harness.websocketMessages.some(message => message.type === 'subscribe-session' && message.supervisionContextId === room.id));
  harness.setDashboardActivity(response({ ...regular, id: OBSERVED_SESSION_ID, name: 'Next normal class', authority: { teachingSessionId: OBSERVED_SESSION_ID },
    startsAt: '2026-09-14T12:41:00Z', endsAt: '2026-09-14T13:00:00Z' }));
  await page.clock.fastForward(61_000);
  await assertPickupView(page, 'claimed');
  await page.getByTestId('temporary-room-controls').waitFor();
  assert.equal(await page.getByLabel('Filter room by grade').inputValue(), '3');
  await page.reload();
  await assertPickupView(page, 'claimed');
  await page.getByTestId('temporary-room-controls').waitFor();
  await page.getByTestId('button-view-class-students').click();
  await assertPickupView(page, 'class');
  await page.getByTestId('card-student-normal-class-only').waitFor();
  await harness.sendWebSocketMessage({ type: 'dashboard-activity-updated', schoolId: SCHOOL_ID });
  await page.clock.fastForward(5100);
  await assertPickupView(page, 'class');
  assert(rosterReads.some(url => url.searchParams.get('teachingSessionId') === OBSERVED_SESSION_ID));
  await page.getByTestId('button-view-claimed-students').click();
  await page.getByLabel('Filter room by grade').selectOption('3');
  await page.getByRole('button', { name: 'End room', exact: true }).click();
  roomRows.push(student({ ...roomRows[0], studentId: 'room-new-member', studentName: 'New room member', gradeLevel: '6' }));
  await page.evaluate(async () => { const { queryClient } = await import('/src/lib/queryClient.js'); await queryClient.refetchQueries({ queryKey: ['/api/students-aggregated'] }); });
  await page.getByRole('button', { name: 'End room and release all', exact: true }).click();
  await page.getByText('The room roster changed. Close the confirmation and review it again.', { exact: true }).waitFor();
  assert.equal(harness.coverageMutationRequests.length, 0, 'A new member under the same revision cannot broaden an open End room confirmation');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  const releases = [];
  await page.route(`**/api/coverage/contexts/${room.id}/release`, async route => {
    releases.push({ body: route.request().postDataJSON(), revision: route.request().headers()['x-classpilot-context-authority-revision'] });
    harness.setDashboardActivity({ ...scheduledActivityResponse(null, { serverTime: TESTING_TIME.toISOString() }), room: null });
    await route.fulfill({ json: { releasedCount: roomRows.length } });
  });
  await page.getByRole('button', { name: 'End room', exact: true }).click();
  await page.getByRole('button', { name: 'End room and release all', exact: true }).click();
  await waitUntil(() => releases.length === 1, 'Confirmed End room must send its complete frozen roster');
  assert.deepEqual(releases[0].body, { studentIds: [], releaseReason: 'returned_to_class', expectedStudentIds: roomRows.map(row => row.studentId) });
  assert.equal(releases[0].revision, '7');
  await page.getByTestId('temporary-room-controls').waitFor({ state: 'hidden' });
  await assertPickupView(page, 'class');
  assert.deepEqual(harness.pageErrors, []);
});

test('room Send to freezes the selected or all shown filtered students and refuses an empty filter', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const room = scheduledTestingActivity({ id: 'send-room', name: 'My room', purpose: 'claim', contextType: 'temporary_room',
    source: 'ad_hoc_supervision', teacherId: ADMIN_ID, staffIds: [ADMIN_ID], contextAuthorityRevision: '7', studentCount: 3,
    authority: { supervisionContextId: 'send-room' }, startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z' });
  const rows = ['3', '4', '5'].map(grade => student({ studentId: `send-grade-${grade}`, studentName: `Grade ${grade} Student`, gradeLevel: grade,
    supervisionState: 'temporary_coverage', supervisionContext: { id: room.id, assignedStaffId: ADMIN_ID },
    acceptedCapabilities: { scheduledClassroomV1: true, scopedAuthorityChecksV1: true },
    lastSeenAt: TESTING_TIME.toISOString(), realtimeObservedAt: TESTING_TIME.toISOString() }));
  const harness = await configureDashboard(page, { userRole: 'teacher', aggregate: aggregateController({ scoped: success(rows) }),
    dashboardActivity: { ...scheduledActivityResponse(null, { serverTime: TESTING_TIME.toISOString() }), room },
    coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] } });
  const receiver = { id: 'receiver-room', name: 'Receiver room', endsAt: room.endsAt };
  const previews = []; const sends = [];
  await page.route('**/api/coverage/session-options*', route => route.fulfill({ json: { students: rows, groups: [], staff: [], defaultEndsAt: room.endsAt } }));
  await page.route('**/api/coverage/reroute-targets*', route => route.fulfill({ json: { targets: [], roomTargets: [{
    id: 'room:receiver', contextType: 'temporary_room', name: 'Receiver room', assignedStaffId: OTHER_TEACHER_ID,
    assignedStaff: { displayName: 'Receiver Teacher' }, activeContexts: [receiver],
  }] } }));
  await page.route('**/api/coverage/preview', async route => {
    const request = route.request().postDataJSON(); previews.push(request);
    await route.fulfill({ json: { request, reviewToken: 'filtered-room-send-review', destination: { ...receiver,
      purpose: 'claim', assignedStaffId: OTHER_TEACHER_ID, supervisorName: 'Receiver Teacher' }, students: request.studentIds.map(studentId => ({
        studentId, name: rows.find(row => row.studentId === studentId).studentName, eligible: true, currentOwner: 'My room',
      })) } });
  });
  await page.route('**/api/coverage/send', async route => {
    const request = route.request().postDataJSON(); sends.push(request);
    await route.fulfill({ json: { context: receiver, outcomes: request.studentIds.map(studentId => ({ studentId, status: 'assigned' })) } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('temporary-room-controls').waitFor();
  await page.getByTestId('checkbox-select-student-send-grade-4').click();
  await page.getByTestId('button-reroute-selected').click();
  const dialog = page.getByTestId('supervision-session-dialog');
  await dialog.getByRole('checkbox', { name: /Grade 4 Student/ }).waitFor();
  assert.equal(await dialog.getByRole('checkbox').count(), 1, 'An explicit selection takes precedence over the shown room');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByTestId('button-clear-selection').click();
  await page.getByLabel('Filter room by grade').selectOption('3');
  await page.getByTestId('card-student-send-grade-4').waitFor({ state: 'hidden' });
  assert.equal(await page.getByTestId('button-reroute-selected').isEnabled(), true, 'A nonempty filtered room can send with no checked students');
  await page.getByTestId('button-reroute-selected').click();
  await dialog.getByRole('checkbox', { name: /Grade 3 Student/ }).waitFor();
  assert.equal(await dialog.getByRole('checkbox').count(), 1);
  await dialog.getByLabel('Send to', { exact: true }).selectOption('room:receiver');
  await page.getByTestId('review-supervision').click();
  await page.getByTestId('supervision-review').waitFor();
  assert.deepEqual(previews[0].studentIds, ['send-grade-3']);
  assert.equal(previews[0].destinationContextId, receiver.id);
  assert.equal(previews[0].contextType, 'temporary_room');
  // A background filter update cannot replace recipients in an open review.
  await page.getByLabel('Filter room by grade').selectOption('5', { force: true });
  await page.getByTestId('confirm-supervision-review').click();
  await page.getByTestId('supervision-results').waitFor();
  assert.deepEqual(sends[0].studentIds, ['send-grade-3']);
  assert.equal(sends[0].reviewToken, 'filtered-room-send-review');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByTestId('card-student-send-grade-5').waitFor();
  await page.getByPlaceholder('Search student', { exact: true }).fill('Nobody in this room');
  await page.getByTestId('card-student-send-grade-5').waitFor({ state: 'hidden' });
  assert.equal(await page.getByTestId('button-reroute-selected').isDisabled(), true);
  assert.deepEqual(harness.pageErrors, []);
});

test('room removal clears exact private tiles before polling and a late release cannot refresh a replacement room', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const room = scheduledTestingActivity({ id: 'remove-room', name: 'My room', purpose: 'claim', contextType: 'temporary_room',
    source: 'ad_hoc_supervision', teacherId: ADMIN_ID, staffIds: [ADMIN_ID], contextAuthorityRevision: '7', studentCount: 3,
    authority: { supervisionContextId: 'remove-room' }, startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z' });
  const rows = ['3', '4', '5'].map(grade => student({ studentId: `remove-grade-${grade}`, studentName: `Grade ${grade} Student`, gradeLevel: grade,
    supervisionState: 'temporary_coverage', supervisionContext: { id: room.id, assignedStaffId: ADMIN_ID }, contextAuthorityRevision: '7',
    acceptedCapabilities: { scheduledClassroomV1: true, scopedAuthorityChecksV1: true },
    lastSeenAt: TESTING_TIME.toISOString(), realtimeObservedAt: TESTING_TIME.toISOString() }));
  const replacement = { ...room, id: 'replacement-room', studentCount: 1, contextAuthorityRevision: '8', authority: { supervisionContextId: 'replacement-room' } };
  const replacementRows = [{ ...rows[0], studentId: 'replacement-member', studentName: 'Replacement member',
    supervisionContext: { id: replacement.id, assignedStaffId: ADMIN_ID }, contextAuthorityRevision: '8' }];
  let currentRoom = room;
  let roomRows = rows;
  const response = () => ({ ...scheduledActivityResponse(null, { serverTime: TESTING_TIME.toISOString() }), room: currentRoom });
  const harness = await configureDashboard(page, { userRole: 'teacher', aggregate: aggregateController(), acknowledgeSessionSubscriptions: true,
    dashboardActivity: response(), coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] },
    screenshotTiles: body => ({ tiles: body.studentIds.map(studentId => ({ studentId, bindingVersion: `removal:${studentId}`, screenshot: {
      screenshot: TINY_SCREENSHOT_DATA_URL, bindingVersion: `removal:${studentId}`, timestamp: TESTING_TIME.toISOString(),
    } })) }) });
  const reads = [];
  await page.route('**/api/students-aggregated*', route => {
    const contextId = new URL(route.request().url()).searchParams.get('supervisionContextId'); reads.push(contextId);
    return route.fulfill({ json: contextId === room.id ? roomRows : contextId === replacement.id ? replacementRows : [] });
  });
  let releaseLate;
  const held = new Promise(resolve => { releaseLate = resolve; });
  context.after(() => releaseLate());
  let heldRequest = false;
  await page.route(`**/api/coverage/contexts/${room.id}/release`, async route => {
    const ids = route.request().postDataJSON().studentIds;
    assert.equal(route.request().headers()['x-classpilot-context-authority-revision'], '7');
    if (ids.includes(rows[1].studentId)) { heldRequest = true; await held; }
    roomRows = roomRows.filter(row => !ids.includes(row.studentId));
    if (currentRoom.id === room.id) { currentRoom = { ...room, studentCount: roomRows.length }; harness.setDashboardActivity(response()); }
    await route.fulfill({ json: { releasedCount: ids.length } });
  });
  await page.goto(`${baseURL}/classpilot`);
  for (const row of rows) await page.getByTestId(`card-student-${row.studentId}`).waitFor();
  await page.getByTestId(`screenshot-${rows[0].studentId}`).waitFor();
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
  const frozenTime = await page.evaluate(() => Date.now());
  const initialReads = reads.length;
  await page.getByTestId(`button-release-student-${rows[0].studentId}`).click();
  await page.getByTestId(`card-student-${rows[0].studentId}`).waitFor({ state: 'hidden' });
  await waitUntil(() => reads.length > initialReads, 'Room removal immediately reconciles the exact aggregate without a timer or socket');
  assert(reads.slice(initialReads).every(id => id === room.id));
  assert.equal(await page.getByTestId(`screenshot-${rows[0].studentId}`).count(), 0);
  await page.getByTestId(`card-student-${rows[1].studentId}`).waitFor();
  assert.equal(await page.evaluate(() => Date.now()), frozenTime, 'No polling boundary advanced');

  await page.getByTestId(`button-release-student-${rows[1].studentId}`).click();
  await waitUntil(() => heldRequest, 'The old-room release is pending');
  currentRoom = replacement; harness.setDashboardActivity(response());
  await page.evaluate(async () => { const { queryClient } = await import('/src/lib/queryClient.js'); await queryClient.refetchQueries({ queryKey: ['/api/classpilot/dashboard-activity'] }); });
  // TanStack batches observer notifications on a timer. Flush those callbacks
  // after the frozen-clock removal proof, without reaching any polling interval.
  await page.clock.runFor(50);
  await page.getByTestId('card-student-replacement-member').waitFor();
  const beforeLateResponse = [...reads];
  const completed = page.waitForResponse(reply => new URL(reply.url()).pathname === `/api/coverage/contexts/${room.id}/release`);
  releaseLate(); await completed;
  await page.waitForTimeout(300);
  assert.deepEqual(reads, beforeLateResponse, 'A late release marks only its old aggregate stale and never refreshes the replacement room');
  await page.getByTestId('card-student-replacement-member').waitFor();
  assert.equal(await page.getByTestId(`card-student-${rows[1].studentId}`).count(), 0);
  assert.deepEqual(harness.pageErrors, []);
});

test('Supervision hub Open waits for authority and selects the requested owner session among two active sessions', { timeout: 90_000 }, async context => {
  const { createSupervisionDashboardIntent } = await import('../src/products/classpilot/lib/supervisionDashboardNavigation.js');
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const activity = (id, name) => scheduledTestingActivity({ id, name, purpose: 'supervision', source: 'ad_hoc_supervision', teacherId: ADMIN_ID,
    startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z', studentCount: 1,
    authority: { supervisionContextId: id }, contextAuthorityRevision: '7' });
  const first = activity(OWN_TESTING_CONTEXT_ID, 'First supervision');
  const requested = activity(OTHER_TESTING_CONTEXT_ID, 'Clicked supervision');
  await installHubNavigation(page, createSupervisionDashboardIntent({ schoolId: SCHOOL_ID, viewerId: ADMIN_ID,
    contexts: [{ ...requested, assignedStaffId: ADMIN_ID, contextType: 'other', classroomAuthorityRevision: '7' }] }));
  let release;
  const held = new Promise(resolve => { release = resolve; });
  context.after(() => release());
  const activityResponse = { ...scheduledActivityResponse(first, { serverTime: TESTING_TIME.toISOString() }), activities: [first, requested] };
  const aggregate = aggregateController({ scoped: success([{ ...testingStudent(STUDENT_ID, requested.id), purpose: 'supervision', contextAuthorityRevision: '7', acceptedCapabilities: { scheduledClassroomV1: true, scopedAuthorityChecksV1: true } }]) });
  const harness = await configureDashboard(page, { userRole: 'teacher', activeSession: null, aggregate, acknowledgeSessionSubscriptions: true,
    coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] },
    dashboardActivity: async () => { await held; return activityResponse; },
    screenshotTiles: body => ({ tiles: [{ studentId: STUDENT_ID, bindingVersion: `hub:${body.supervisionContextId}`,
      screenshot: { screenshot: TINY_SCREENSHOT_DATA_URL, bindingVersion: `hub:${body.supervisionContextId}`, timestamp: TESTING_TIME.toISOString(), tabTitle: 'Owner session capture' } }] }),
  });
  await page.goto(`${baseURL}/classpilot`);
  await waitUntil(() => harness.activityRequests.length > 0, 'Opening supervision must request current activity authority');
  release();
  try { await page.getByTestId('scheduled-class-banner').getByText(/Clicked supervision/).waitFor(); } catch (error) { assert.fail(`${error.message}: ${JSON.stringify({ errors: harness.pageErrors, activityRequests: harness.activityRequests, rosterRequests: aggregate.requests, text: (await page.locator('body').innerText()).slice(0, 3500) })}`); }
  await assertPickupView(page, 'class');
  await page.getByTestId(`screenshot-${STUDENT_ID}`).waitFor();
  assert(aggregate.requests.some(request => request.supervisionContextId === requested.id), 'Roster reads use the clicked session');
  assert(harness.observationLeaseRequests.some(request => request.method === 'PUT' && request.pathname.includes(requested.id) && request.contextAuthorityRevision === '7'));
  assert(harness.tileRequests.some(request => request.body.supervisionContextId === requested.id && request.contextAuthorityRevision === '7'));
  await page.getByRole('button', { name: 'End supervision', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => Boolean(history.state?.usr?.classpilotSupervisionDashboard)), false);
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('Supervision hub Claim navigation retains neutral Claimed while a regular class remains current', { timeout: 75_000 }, async context => {
  const { createSupervisionDashboardIntent } = await import('../src/products/classpilot/lib/supervisionDashboardNavigation.js');
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const claim = { id: OWN_TESTING_CONTEXT_ID, name: 'Claimed students', purpose: 'claim', contextType: 'direct_pickup',
    source: 'ad_hoc_supervision', assignedStaffId: ADMIN_ID, startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z', activeStudentCount: 1, classroomAuthorityRevision: '2' };
  await installHubNavigation(page, createSupervisionDashboardIntent({ schoolId: SCHOOL_ID, viewerId: ADMIN_ID, contexts: [claim] }));
  const regular = scheduledClassActivity({ startsAt: claim.startsAt, endsAt: claim.endsAt });
  const harness = await configureDashboard(page, { userRole: 'teacher', activeSession: teachingSession(), acknowledgeSessionSubscriptions: true,
    aggregate: aggregateController({ scoped: success([student({ studentId: MOVED_CLASS_STUDENT_ID, studentName: 'Regular class student' })]) }),
    dashboardActivity: scheduledActivityResponse(regular, { serverTime: TESTING_TIME.toISOString() }),
    coverageSummary: { ...ownSupervisionSummary([claim]), ownAdHocContexts: [claim] },
    claimedStudents: [{ ...testingStudent(STUDENT_ID, claim.id), purpose: 'claim', contextName: claim.name, contextAuthorityRevision: '2' }],
  });
  await page.goto(`${baseURL}/classpilot`);
  await assertPickupView(page, 'claimed');
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  assert.equal(await page.getByRole('button', { name: 'End testing', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Release student', exact: true }).waitFor();
  await page.getByTestId('button-view-class-students').click();
  await page.getByTestId(`card-student-${MOVED_CLASS_STUDENT_ID}`).waitFor();
  assert.deepEqual(harness.coverageMutationRequests, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('Supervision hub Observe reauthorizes the selected supervision and keeps previews read-only', { timeout: 90_000 }, async context => {
  const { createObservedActivityDashboardIntent } = await import('../src/products/classpilot/lib/supervisionDashboardNavigation.js');
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const observed = { id: OTHER_TESTING_CONTEXT_ID, name: 'Observed support group', purpose: 'supervision', source: 'ad_hoc_supervision',
    owner: { id: OTHER_TEACHER_ID, name: 'Other Teacher' }, authority: { supervisionContextId: OTHER_TESTING_CONTEXT_ID, contextAuthorityRevision: '9' }, studentCount: 1,
    startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z', capabilities: { observe: true, screenshots: true, commands: false, fab: false, liveView: false } };
  // The stale revision is only a navigation hint: current discovery must win.
  await installHubNavigation(page, createObservedActivityDashboardIntent({ schoolId: SCHOOL_ID, viewerId: ADMIN_ID,
    activity: { ...observed, authority: { ...observed.authority, contextAuthorityRevision: '8' } } }));
  const aggregate = aggregateController({ scoped: success([{ ...testingStudent(STUDENT_ID, observed.id, OTHER_TEACHER_ID), contextAuthorityRevision: '9', acceptedCapabilities: { scheduledClassroomV1: true, scopedAuthorityChecksV1: true } }]) });
  const harness = await configureDashboard(page, { aggregate, activeSession: null, observableActivities: [observed], acknowledgeSessionSubscriptions: true,
    dashboardActivity: scheduledActivityResponse(null, { serverTime: TESTING_TIME.toISOString() }),
    screenshotTiles: { tiles: [{ studentId: STUDENT_ID, bindingVersion: 'observe-hub', screenshot: { screenshot: TINY_SCREENSHOT_DATA_URL, bindingVersion: 'observe-hub', timestamp: TESTING_TIME.toISOString() } }] },
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('observe-read-only-banner').waitFor();
  await page.getByTestId(`screenshot-${STUDENT_ID}`).waitFor();
  assert.equal(await page.getByTestId('select-admin-observe').inputValue(), observed.id);
  assert(harness.tileRequests.some(request => request.body.supervisionContextId === observed.id && request.contextAuthorityRevision === '9'), 'Current server revision replaces navigation hint');
  assert(harness.websocketMessages.some(message => message.type === 'subscribe-session' && message.supervisionContextId === observed.id && message.accessMode === 'observe'));
  await assertObserveEntryPointsUnavailable(page, harness.commandPosts, [STUDENT_ID], harness.coverageMutationRequests);
  assert.deepEqual(harness.pageErrors, []);
});

test('Supervision hub ignores a different-school navigation hint without acquiring its authority', { timeout: 75_000 }, async context => {
  const { createObservedActivityDashboardIntent } = await import('../src/products/classpilot/lib/supervisionDashboardNavigation.js');
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  await installHubNavigation(page, createObservedActivityDashboardIntent({ schoolId: SECOND_SCHOOL_ID, viewerId: ADMIN_ID,
    activity: { id: OTHER_TESTING_CONTEXT_ID, name: 'Wrong-school activity', authority: { supervisionContextId: OTHER_TESTING_CONTEXT_ID, contextAuthorityRevision: '1' } } }));
  const aggregate = aggregateController({ scoped: success([student()]) });
  const harness = await configureDashboard(page, { aggregate, activeSession: teachingSession(), acknowledgeSessionSubscriptions: true,
    dashboardActivity: scheduledActivityResponse(scheduledClassActivity({ startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z' }), { serverTime: TESTING_TIME.toISOString() }) });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
  assert.equal(await page.getByTestId('observe-read-only-banner').count(), 0);
  assert.equal(await page.evaluate(() => Boolean(history.state?.usr?.classpilotSupervisionDashboard)), false);
  assert.equal(aggregate.requests.some(request => request.supervisionContextId === OTHER_TESTING_CONTEXT_ID), false);
  assert.equal(harness.observationLeaseRequests.some(request => request.pathname.includes(OTHER_TESTING_CONTEXT_ID)), false);
  assert.equal(harness.tileRequests.some(request => request.body.supervisionContextId === OTHER_TESTING_CONTEXT_ID), false);
  assert.deepEqual(harness.pageErrors, []);
});


test('private lifecycle: Send echoes the server token and End waits for durable confirmation while retaining history', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context, { privateLifecycleRequired: true });
  const { page, harness, mutations } = fixture;
  fixture.setMessages([storedChatMessage()]); await fixture.refetch('/api/teacher/messages'); await selectConversation(page);
  await replyInput(page).fill(CHAT_REPLY_TEXT); await replyInput(page).press('Enter'); await threadText(page, CHAT_REPLY_TEXT).waitFor();
  const initial = fixture.getLifecycle();
  assert.deepEqual(mutations.find(row => row.pathname.endsWith('/reply')).body.expectedPrivateChatLifecycle, initial);
  let release; const held = new Promise(resolve => { release = resolve; }); context.after(() => release());
  fixture.setCloseResponder(async () => { await held; const token = { ...initial, threadGeneration: 2 }; fixture.setLifecycle(token); return { ok: true, privateChatLifecycle: token }; });
  await endChat(page); await waitUntil(() => mutations.some(row => row.pathname.endsWith('/close-chat')), 'End reaches the native HTTP route');
  await page.getByTestId('chat-private-lifecycle-note').getByText('Ending this chat…', { exact: true }).waitFor();
  assert.equal(await replyInput(page).isDisabled(), true); await threadText(page, storedChatMessage().content).waitFor();
  assert.deepEqual(mutations.find(row => row.pathname.endsWith('/close-chat')).body.expectedPrivateChatLifecycle, initial);
  release(); await page.getByRole('region', { name: /Notifications/ }).getByText('Chat ended', { exact: true }).waitFor();
  await threadText(page, storedChatMessage().content).waitFor();
  await page.locator('[data-testid="chat-composer-input"]:not([disabled])').waitFor();
  await replyInput(page).fill('A new conversation'); await replyInput(page).press('Enter');
  await waitUntil(() => mutations.filter(row => row.pathname.endsWith('/reply')).length === 2, 'fresh user gesture starts the next generation');
  assert.deepEqual(mutations.filter(row => row.pathname.endsWith('/reply'))[1].body.expectedPrivateChatLifecycle, fixture.getLifecycle());
  assert.deepEqual(harness.pageErrors, []);
});

test('private lifecycle: a stale Send refreshes tokens without replaying the write or losing its draft', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context, { privateLifecycleRequired: true }); const { page, harness, mutations, reads } = fixture;
  await selectConversation(page); const original = fixture.getLifecycle(), next = { ...original, schoolEpoch: 2 };
  fixture.setReplyResponder(() => { fixture.setLifecycle(next); return { status: 409, body: { code: 'PRIVATE_CHAT_LIFECYCLE_STALE' } }; });
  const before = reads.length; await replyInput(page).fill('Synthetic retained draft'); await replyInput(page).press('Enter');
  await page.getByRole('region', { name: /Notifications/ }).getByText('This conversation changed. Messages were refreshed; review the chat and send again.', { exact: true }).waitFor();
  await waitUntil(() => reads.length > before, 'the 409 refreshes canonical history');
  assert.equal(mutations.filter(row => row.pathname.endsWith('/reply')).length, 1); assert.equal(await replyInput(page).inputValue(), 'Synthetic retained draft');
  fixture.setReplyResponder(null); await page.locator('[data-testid="chat-composer-input"]:not([disabled])').waitFor(); await replyInput(page).press('Enter');
  await waitUntil(() => mutations.filter(row => row.pathname.endsWith('/reply')).length === 2, 'only the separate gesture retries');
  assert.deepEqual(mutations.filter(row => row.pathname.endsWith('/reply'))[1].body.expectedPrivateChatLifecycle, next); assert.deepEqual(harness.pageErrors, []);
});

test('private lifecycle: offline legacy readiness keeps cleanup and history but blocks new private writes', { timeout: 60_000 }, async context => {
  // An older server's negative boolean also covered stale or absent telemetry;
  // without explicit readiness it cannot establish that an update is needed.
  const fixture = await chatBrowserFixture(context, { privateLifecycleRequired: true, lifecycleSupported: false,
    students: [student({ status: 'offline', isLoggedIn: false, loginState: 'not_logged_in', lastSeenAt: null, realtimeObservedAt: null })] });
  const { page, harness, mutations } = fixture;
  fixture.setMessages([storedChatMessage()]); await fixture.refetch('/api/teacher/messages'); await selectConversation(page);
  const readinessNote = page.getByTestId('chat-private-lifecycle-note');
  await readinessNote.getByText('Private chat is syncing. Refresh messages before replying.', { exact: true }).waitFor();
  assert.doesNotMatch(await readinessNote.textContent(), /update|outdated/i);
  assert.equal(await replyInput(page).isDisabled(), true); assert.equal(await page.getByTestId(`button-message-student-${STUDENT_ID}`).count(), 0);
  await endChat(page); await page.getByRole('region', { name: /Notifications/ }).getByText('Chat ended', { exact: true }).waitFor();
  await threadText(page, storedChatMessage().content).waitFor();
  assert.equal(mutations.filter(row => row.pathname.endsWith('/reply')).length, 0);
  assert.equal(mutations.filter(row => row.pathname.endsWith('/close-chat')).length, 1); assert.deepEqual(harness.pageErrors, []);
});

test('private lifecycle: stale End preserves history and requires a new gesture with the refreshed token', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context, { privateLifecycleRequired: true }); const { page, harness, mutations, reads } = fixture;
  fixture.setMessages([storedChatMessage()]); await fixture.refetch('/api/teacher/messages'); await selectConversation(page);
  const next = { ...fixture.getLifecycle(), activityEpoch: 2 }; const before = reads.length;
  fixture.setCloseResponder(() => { fixture.setLifecycle(next); return { status: 409, body: { code: 'PRIVATE_CHAT_LIFECYCLE_STALE' } }; });
  await endChat(page); await page.getByRole('region', { name: /Notifications/ }).getByText('Chat not ended', { exact: true }).waitFor();
  await waitUntil(() => reads.length > before, 'stale End refreshes metadata'); await threadText(page, storedChatMessage().content).waitFor();
  assert.equal(mutations.filter(row => row.pathname.endsWith('/close-chat')).length, 1);
  fixture.setCloseResponder(null); await endChat(page); await page.getByRole('region', { name: /Notifications/ }).getByText('Chat ended', { exact: true }).waitFor();
  assert.deepEqual(mutations.filter(row => row.pathname.endsWith('/close-chat'))[1].body.expectedPrivateChatLifecycle, next); assert.deepEqual(harness.pageErrors, []);
});



test('private lifecycle: hard-off retires a held reply while the separate frozen announcement stays available', { timeout: 60_000 }, async context => {
  const fixture = await chatBrowserFixture(context, { privateLifecycleRequired: true }); const { page, harness, mutations } = fixture;
  fixture.setMessages([storedChatMessage()]); await fixture.refetch('/api/teacher/messages'); await selectConversation(page);
  const original = fixture.getLifecycle(); let release; const held = new Promise(resolve => { release = resolve; }); context.after(() => release());
  fixture.setReplyResponder(async () => { await held; return { message: { ...storedChatMessage({ id: CHAT_REPLY_ID, senderType: 'teacher', content: CHAT_REPLY_TEXT }), privateChatLifecycle: original } }; });
  const replyResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/teacher/reply' && response.request().method() === 'POST');
  await replyInput(page).fill(CHAT_REPLY_TEXT); await replyInput(page).press('Enter');
  await waitUntil(() => mutations.some(row => row.pathname.endsWith('/reply')), 'the reply POST is held');
  fixture.setLifecycle({ ...original, schoolEpoch: 2 });
  await page.route('**/api/settings', route => route.fulfill({ json: { settings: { activeSessionId: OWN_SESSION_ID, handRaisingEnabled: true, studentMessagingEnabled: false, schoolStudentMessagingEnabled: false, sessionStudentMessagingEnabled: true, blockedDomains: [] } } }));
  await fixture.refetch('/api/settings'); await page.getByTestId('chat-school-off-banner').waitFor();
  assert.equal(await replyInput(page).isDisabled(), true);
  release(); assert.equal(await (await replyResponse).finished(), null);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.getByTestId(`chat-bubble-${CHAT_REPLY_ID}`).count(), 0, 'the retired HTTP completion cannot insert a sent reply into the current generation');
  assert.equal(await page.getByRole('region', { name: /Notifications/ }).getByText('Message sent', { exact: true }).count(), 0);
  await fixture.updateRoster();
  const announcements = [];
  await page.route('**/api/commands', async route => { const body = route.request().postDataJSON(); announcements.push(body); await route.fulfill({ json: { command: { id: 'announcement-hard-off', ...body, targets: body.targetStudentIds.map(studentId => ({ studentId, status: 'sent' })) } } }); });
  assert.equal(await page.getByTestId('chat-broadcast').isEnabled(), true);
  await page.getByTestId('chat-broadcast').click();
  await page.getByTestId('dialog-send-message').waitFor();
  assert.deepEqual(await page.getByTestId('command-recipients-list').locator('li').allInnerTexts(), ['Ada Student']);
  await page.getByTestId('input-send-message').fill('Synthetic separate announcement'); await page.getByTestId('button-confirm-send-message').click();
  await waitUntil(() => announcements.length === 1, 'the independent announcement posts while private chat is off');
  assert.equal(announcements[0].commandType, 'teacher-message'); assert.deepEqual(announcements[0].targetStudentIds, [STUDENT_ID]);
  await page.getByTestId('dialog-send-message').waitFor({ state: 'hidden' });
  await endChat(page); await page.getByRole('region', { name: /Notifications/ }).getByText('Chat ended', { exact: true }).waitFor();
  assert.equal(mutations.find(row => row.pathname.endsWith('/close-chat')).body.expectedPrivateChatLifecycle.schoolEpoch, 2, 'cleanup remains authorized after the private channel closes');
  await threadText(page, storedChatMessage().content).waitFor();
  assert.deepEqual(harness.pageErrors, []);
});

test('temporary room rejects unknown stale timer and poll ACKs but accepts current tenure before HTTP completes', { timeout: 120_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  for (const commandType of ['timer', 'poll']) {
    await context.test(commandType, async subContext => {
      const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
      await page.clock.install({ time: TESTING_TIME });
      const room = scheduledTestingActivity({ id: `ack-room-${commandType}`, name: 'My room', purpose: 'claim', contextType: 'temporary_room',
        source: 'ad_hoc_supervision', teacherId: ADMIN_ID, staffIds: [ADMIN_ID], contextAuthorityRevision: '8', studentCount: 1,
        authority: { supervisionContextId: `ack-room-${commandType}` }, startsAt: '2026-09-14T12:00:00Z', endsAt: '2026-09-14T16:00:00Z' });
      const row = student({ supervisionState: 'temporary_coverage', supervisionContext: { id: room.id, assignedStaffId: ADMIN_ID },
        contextAuthorityRevision: '8', acceptedCapabilities: { scheduledClassroomV1: true, scopedAuthorityChecksV1: true },
        lastSeenAt: TESTING_TIME.toISOString(), realtimeObservedAt: TESTING_TIME.toISOString() });
      const harness = await configureDashboard(page, { userRole: 'teacher', aggregate: aggregateController({ scoped: success([row]) }),
        acknowledgeSessionSubscriptions: true,
        dashboardActivity: { ...scheduledActivityResponse(null, { serverTime: TESTING_TIME.toISOString() }), room },
        coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] } });
      const ack = ({ id, type = commandType, parent = room.id, revision = '8', payload } = {}) => ({
        type: 'classpilot-command-update', schoolId: SCHOOL_ID, commandId: id,
        command: { id, schoolId: SCHOOL_ID, supervisionContextId: parent, commandType: type,
          commandPayload: payload || (type === 'timer' ? { action: 'start', seconds: 300 } : {
            action: 'start', pollId: `${id}-poll`, question: 'Current room poll', options: ['Ready', 'Need help'],
          }), createdAt: TESTING_TIME.toISOString(), expiresAt: new Date(TESTING_TIME.getTime() + 120_000).toISOString(),
          deliveryPolicy: 'transient_action', targets: [{ studentId: STUDENT_ID, status: 'received',
            result: revision === null ? {} : { scheduledContextAuthorityRevision: revision } }] },
        summary: { requested: 1, attempted: 1, received: 1, acknowledged: 1, awaitingAck: 0 },
      });
      let requestBody;
      let responseSent = false;
      let releaseResponse;
      const heldResponse = new Promise(resolve => { releaseResponse = resolve; });
      subContext.after(async () => {
        releaseResponse();
        await page.unrouteAll({ behavior: 'wait' });
        await page.close();
      });
      await page.route('**/api/commands', async route => {
        requestBody = route.request().postDataJSON();
        assert.equal(route.request().headers()['x-classpilot-context-authority-revision'], '8');
        await heldResponse;
        const message = ack({ id: `current-${commandType}`, payload: {
          ...requestBody.commandPayload, ...(commandType === 'poll' ? { pollId: 'current-poll' } : {}),
        } });
        await route.fulfill({ status: 201, json: { command: { ...message.command,
          targets: message.command.targets.map(target => ({ ...target, status: 'sent' })) },
          summary: { requested: 1, attempted: 1, pending: 1, awaitingAck: 1 } } });
        responseSent = true;
      });
      await page.goto(`${baseURL}/classpilot`);
      await page.getByTestId('temporary-room-controls').waitFor();
      await page.getByTestId(`card-student-${STUDENT_ID}`).waitFor();
      await harness.authenticateWebSocket();
      await page.getByRole('button', { name: 'Class tools', exact: true }).click();
      const tab = commandType === 'timer' ? 'Tools' : 'Activities';
      const inactiveName = commandType === 'timer' ? 'Start timer' : 'Create poll';
      const activeName = commandType === 'timer' ? 'Stop timer' : 'View responses (0)';
      await page.getByRole('tab', { name: tab, exact: true }).click();
      await page.getByRole('button', { name: inactiveName, exact: true }).waitFor();
      for (const stale of [
        { id: `old-room-${commandType}`, parent: 'previous-room', revision: '7' },
        { id: `old-coverage-${commandType}`, parent: OWN_TESTING_CONTEXT_ID, revision: '8' },
        { id: `old-revision-${commandType}`, revision: '7' },
        { id: `missing-tenure-${commandType}`, revision: null },
      ]) await harness.sendWebSocketMessage(ack(stale));
      // A matching ACK for the other tool follows on the same socket. Its
      // visible control proves the earlier frames were processed before the
      // negative assertion, without relying on an arbitrary delay.
      const otherType = commandType === 'timer' ? 'poll' : 'timer';
      await harness.sendWebSocketMessage(ack({ id: `ordering-${otherType}`, type: otherType }));
      await page.getByRole('tab', { name: otherType === 'timer' ? 'Tools' : 'Activities', exact: true }).click();
      await page.getByRole('button', { name: otherType === 'timer' ? 'Stop timer' : 'View responses (0)', exact: true }).waitFor();
      await page.getByRole('tab', { name: tab, exact: true }).click();
      assert.equal(await page.getByRole('button', { name: activeName, exact: true }).count(), 0,
        'An unknown ACK from another parent, prior revision or missing tenure must not activate this room tool');
      assert.equal(await page.getByRole('button', { name: inactiveName, exact: true }).isVisible(), true);
      assert.deepEqual(harness.commandPosts, []);
      await page.getByRole('button', { name: inactiveName, exact: true }).click();
      if (commandType === 'timer') {
        await page.getByTestId('button-timer-5min').click();
        await page.getByTestId('button-start-timer').click();
      } else {
        await page.getByTestId('input-poll-question').fill('Current room poll');
        await page.getByTestId('input-poll-option-0').fill('Ready');
        await page.getByTestId('input-poll-option-1').fill('Need help');
        await page.getByTestId('button-create-poll').click();
      }
      await waitUntil(() => Boolean(requestBody), 'The current room command must reach the held HTTP request');
      assert.equal(requestBody.commandType, commandType);
      assert.equal(requestBody.supervisionContextId, room.id);
      assert.equal(requestBody.teachingSessionId, undefined);
      assert.deepEqual(requestBody.targetStudentIds, [STUDENT_ID]);
      await harness.sendWebSocketMessage(ack({ id: `current-${commandType}`, payload: {
        ...requestBody.commandPayload, ...(commandType === 'poll' ? { pollId: 'current-poll' } : {}),
      } }));
      // The mutation dialog still hides the panel from accessibility queries;
      // the underlying control must update before the HTTP response closes it.
      await page.getByRole('button', { name: activeName, exact: true, includeHidden: true }).waitFor({ state: 'attached' });
      assert.equal(responseSent, false, 'Frozen current-tenure ACKs are accepted before HTTP registers the command ID');
      releaseResponse();
      await page.getByTestId(commandType === 'timer' ? 'dialog-timer' : 'dialog-poll').waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: activeName, exact: true }).waitFor();
      assert.equal(responseSent, true);
      assert.deepEqual(harness.pageErrors, []);
    });
  }
});

test('reliability: missing screenshot notifications recover before the active preview becomes stale', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  const time = new Date('2026-10-13T14:00:00Z');
  await page.clock.install({ time });
  const live = teachingSession(); let reads = 0;
  const harness = await configureDashboard(page, { activeSession: live, allSessions: [live],
    acknowledgeSessionSubscriptions: true, transportProbe: true,
    aggregate: aggregateController({ scoped: success([student({ lastSeenAt: time.toISOString(), realtimeObservedAt: time.toISOString(),
      acceptedCapabilities: { scopedAuthorityChecksV1: true, screenshotActiveObservationCadenceV1: true } })]) }),
    screenshotTiles: async body => {
      reads += 1;
      const capturedAt = new Date(await page.evaluate(() => Math.floor(Date.now() / 5000) * 5000)).toISOString();
      return { tiles: body.studentIds.map(studentId => ({ studentId, bindingVersion: 'v2:recovery', screenshot: {
        screenshot: TINY_SCREENSHOT_DATA_URL, timestamp: capturedAt, bindingVersion: 'v2:recovery', tabTitle: `Recovered frame ${reads}`,
      } })) };
    },
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).waitFor();
  const baseline = reads;
  await page.clock.runFor(10_000);
  await waitUntil(() => reads > baseline, 'The eight-second watchdog must replace lost screenshot notifications');
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).waitFor();
  assert(reads <= baseline + 2, 'Recovery must respect the five-second cohort start cap');
  await page.clock.runFor(6_000);
  await waitUntil(() => reads > baseline + 1, 'Recovery continues at five seconds while notifications remain absent');
  assert.equal(await page.getByTestId(`screenshot-retained-${STUDENT_ID}`).count(), 0);
  assert.deepEqual(harness.pageErrors, []);
});

test('reliability: one stalled claimed screenshot cannot block another cohort or restore late pixels', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: TESTING_TIME });
  const contexts = [OWN_TESTING_CONTEXT_ID, OTHER_TESTING_CONTEXT_ID];
  const rows = contexts.map((contextId, index) => ({ ...testingStudent(index ? SIGNED_OUT_STUDENT_ID : STUDENT_ID, contextId),
    contextAuthorityRevision: '7', contextEndsAt: '2026-09-14T16:00:00Z', classroomState: { revision: 3 },
    acceptedCapabilities: { scheduledClassroomV1: true, scopedAuthorityChecksV1: true, screenshotActiveObservationCadenceV1: true },
  }));
  let hold = false, release; const gate = new Promise(resolve => { release = resolve; });
  const reads = new Map();
  try {
    const harness = await configureDashboard(page, { aggregate: aggregateController(), userRole: 'teacher', activeSession: teachingSession(), allSessions: [teachingSession()],
      acknowledgeSessionSubscriptions: true, transportProbe: true,
      claimedStudents: rows, coverageSummary: ownSupervisionSummary(contexts.map(id => ({ id, name: 'Recovery claim' }))),
      screenshotTiles: async body => {
        const id = body.studentIds[0]; reads.set(id, (reads.get(id) || 0) + 1);
        const stale = hold && id === STUDENT_ID;
        if (stale) { hold = false; await gate; }
        const capturedAt = new Date(await page.evaluate(() => Date.now())).toISOString();
        return { tiles: body.studentIds.map(studentId => ({ studentId, bindingVersion: 'v3:recovery', screenshot: {
          screenshot: TINY_SCREENSHOT_DATA_URL, timestamp: capturedAt, bindingVersion: 'v3:recovery', tabTitle: stale ? 'Forbidden late response' : 'Current recovery frame',
        } })) };
      },
    });
    await page.goto(`${baseURL}/classpilot`); await page.getByTestId('button-view-claimed-students').click();
    for (const row of rows) await page.getByTestId(`screenshot-${row.studentId}`).waitFor();
    await page.clock.runFor(5_100);
    const baseline = new Map(reads); hold = true;
    await harness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID, studentId: STUDENT_ID });
    await page.clock.runFor(300);
    await waitUntil(() => reads.get(STUDENT_ID) > baseline.get(STUDENT_ID), 'The first cohort request is held');
    await harness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID, studentId: SIGNED_OUT_STUDENT_ID });
    await page.clock.runFor(300);
    await waitUntil(() => reads.get(SIGNED_OUT_STUDENT_ID) > baseline.get(SIGNED_OUT_STUDENT_ID), 'The other cohort must continue before the stalled read settles');
    await page.clock.runFor(8_100);
    await harness.sendWebSocketMessage({ type: 'screenshot-available', schoolId: SCHOOL_ID, studentId: STUDENT_ID });
    await page.clock.runFor(5_100);
    await waitUntil(() => reads.get(STUDENT_ID) >= baseline.get(STUDENT_ID) + 2, 'The timed-out cohort releases its permit for the latest refresh');
    release(); await page.waitForTimeout(150);
    assert.equal(await page.getByText('Forbidden late response', { exact: true }).count(), 0);
    assert.deepEqual(harness.pageErrors, []);
  } finally { release(); }
});

test('reliability: silent transport reconnects and hidden dashboards stop preview work and health samples', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage(); const time = new Date('2026-10-13T14:00:00Z');
  await page.clock.install({ time });
  const live = teachingSession();
  const harness = await configureDashboard(page, { activeSession: live, allSessions: [live], transportProbe: true,
    acknowledgeSessionSubscriptions: true,
    aggregate: aggregateController({ scoped: success([student({ lastSeenAt: time.toISOString(), realtimeObservedAt: time.toISOString(),
      acceptedCapabilities: { scopedAuthorityChecksV1: true, screenshotActiveObservationCadenceV1: true } })]) }),
    screenshotTiles: async body => ({ tiles: body.studentIds.map(studentId => ({ studentId, bindingVersion: 'v2:visibility', screenshot: {
      screenshot: TINY_SCREENSHOT_DATA_URL, timestamp: time.toISOString(), bindingVersion: 'v2:visibility',
    } })) }),
  });
  const reports = []; await page.route('**/api/classpilot/monitoring/client-health', route => { reports.push(route.request().postDataJSON()); return route.fulfill({ status: 204 }); });
  await page.goto(`${baseURL}/classpilot`); await page.getByTestId(`screenshot-${STUDENT_ID}`).waitFor();
  harness.setRespondTransport(false); await page.clock.runFor(16_000);
  await waitUntil(() => harness.websocketConnections.length >= 2, 'A silent socket must reconnect after the pong deadline');
  harness.setRespondTransport(true);
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  const before = harness.tileRequests.length;
  await page.clock.runFor(65_000); await page.waitForTimeout(100);
  assert.equal(harness.tileRequests.length, before); assert.equal(reports.length, 0);
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('focus')); });
  await page.clock.runFor(1_100);
  await waitUntil(() => harness.tileRequests.length > before, 'Visible return refreshes exact authorized previews immediately');
  await page.clock.runFor(61_000); await waitUntil(() => reports.length === 1, 'A visible dashboard reports one content-free minute');
  assert.deepEqual(Object.keys(reports[0]).sort(), ['counters', 'freshnessBuckets', 'intervalSeconds', 'previewEligibilityV1', 'version']);
  assert.equal(reports[0].previewEligibilityV1.version, 1);
  assert.deepEqual(Object.keys(reports[0].previewEligibilityV1.excludedCounts).sort(), ['backgroundCadence', 'monitoringNotCurrent', 'notObserved', 'readDenied']);
  assert(reports[0].freshnessBuckets.reduce((sum, value) => sum + value, 0) <= 1200);
  assert.equal(JSON.stringify(reports[0]).includes(STUDENT_ID), false);
  assert.deepEqual(harness.pageErrors, []);
});


test('reliability: a large dashboard caps fast recovery at100 students and preserves50-student cohorts', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage({ viewport: { width: 1600, height: 20000 } });
  const time = new Date('2026-10-13T14:00:00Z'); await page.clock.install({ time });
  const live = teachingSession();
  const rows = Array.from({ length: 160 }, (_, index) => student({
    studentId: `00000000-0000-4000-8000-${String(index + 3000).padStart(12, '0')}`,
    studentName: `Recovery Student ${index}`, lastSeenAt: time.toISOString(), realtimeObservedAt: time.toISOString(),
    acceptedCapabilities: { scopedAuthorityChecksV1: true, screenshotActiveObservationCadenceV1: true },
  }));
  const harness = await configureDashboard(page, { activeSession: live, allSessions: [live], transportProbe: true,
    acknowledgeSessionSubscriptions: true, aggregate: aggregateController({ scoped: success(rows) }),
    screenshotTiles: body => ({ tiles: body.studentIds.map(studentId => ({ studentId, screenshot: null })) }),
  });
  await page.goto(`${baseURL}/classpilot`);
  const screenshots = () => harness.tileRequests.filter(request => request.pathname.endsWith('/screenshots'));
  await waitUntil(() => screenshots().length >= 4, 'The full160-student roster loads four bounded cohorts');
  // Initial full reads and viewport-entry work share the five-second queue.
  // Drain that initial work before measuring only the watchdog's fast targets.
  await page.clock.runFor(6_000);
  await page.waitForLoadState('networkidle');
  const baseline = screenshots().length;
  await page.clock.runFor(10_000);
  await waitUntil(() => screenshots().length >= baseline + 2, 'The eight-second recovery watchdog reads the prioritized100 students');
  const recovery = screenshots().slice(baseline);
  assert(recovery.every(request => request.body.studentIds.length <= 50));
  const targets = new Set(recovery.flatMap(request => request.body.studentIds));
  assert.equal(targets.size, 100, 'Fast recovery caps logical students rather than widening to the whole school or grid');
  assert(recovery.every(request => request.body.teachingSessionId === OWN_SESSION_ID));
  assert.deepEqual(harness.pageErrors, []);
});


test('reliability: a late observation PUT is deleted after its caller deadline without revoking a visible successor', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage(); const time = new Date('2026-10-13T14:00:00Z'); await page.clock.install({ time });
  const live = teachingSession(); let firstPut = true, release;
  const gate = new Promise(resolve => { release = resolve; });
  try {
    const harness = await configureDashboard(page, { aggregate: aggregateController({ scoped: success([student({ lastSeenAt: time.toISOString(), realtimeObservedAt: time.toISOString() })]) }),
      activeSession: live, allSessions: [live], acknowledgeSessionSubscriptions: true, transportProbe: true,
      observationLeaseResponse: async method => {
        if (method === 'PUT' && firstPut) { firstPut = false; await gate; }
        return { renewAfterSeconds: 30 };
      },
    });
    await page.goto(`${baseURL}/classpilot`);
    await waitUntil(() => harness.observationLeaseRequests.some(request => request.method === 'PUT'), 'Initial observation begins');
    const original = harness.observationLeaseRequests.find(request => request.method === 'PUT').body.viewerInstanceId;
    await page.clock.runFor(8_100);
    await waitUntil(() => harness.observationLeaseRequests.some(request => request.method === 'DELETE' && request.body.viewerInstanceId === original), 'The caller deadline releases its exact viewer');
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
    await waitUntil(() => harness.observationLeaseRequests.filter(request => request.method === 'PUT').length >= 2, 'Visible return creates an independent current viewer');
    const successor = harness.observationLeaseRequests.filter(request => request.method === 'PUT').at(-1).body.viewerInstanceId;
    assert.notEqual(successor, original);
    const deletedBeforeLate = harness.observationLeaseRequests.filter(request => request.method === 'DELETE' && request.body.viewerInstanceId === original).length;
    release();
    await waitUntil(() => harness.observationLeaseRequests.filter(request => request.method === 'DELETE' && request.body.viewerInstanceId === original).length > deletedBeforeLate,
      'Late raw PUT completion must send a second compensating exact-viewer DELETE');
    assert.equal(harness.observationLeaseRequests.some(request => request.method === 'DELETE' && request.body.viewerInstanceId === successor), false,
      'The current visible successor is never revoked by old cleanup');
    assert.deepEqual(harness.pageErrors, []);
  } finally { release(); }
});


test('reliability: scrolling to an old offscreen preview requests its exact cohort immediately', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const time = new Date('2026-10-13T14:00:00Z'); await page.clock.install({ time });
  const rows = Array.from({ length: 80 }, (_, index) => student({ studentId: `00000000-0000-4000-8000-${String(index + 4000).padStart(12, '0')}`,
    studentName: `Viewport Student ${String(index).padStart(2, '0')}`, lastSeenAt: time.toISOString(), realtimeObservedAt: time.toISOString(),
    acceptedCapabilities: { scopedAuthorityChecksV1: true, screenshotActiveObservationCadenceV1: true },
  }));
  const live = teachingSession();
  const harness = await configureDashboard(page, { activeSession: live, allSessions: [live], transportProbe: true, acknowledgeSessionSubscriptions: true,
    aggregate: aggregateController({ scoped: success(rows) }), screenshotTiles: async body => {
      const capturedAt = new Date(await page.evaluate(() => Date.now())).toISOString();
      return { tiles: body.studentIds.map(studentId => ({ studentId, bindingVersion: 'v2:viewport', screenshot: {
        screenshot: TINY_SCREENSHOT_DATA_URL, timestamp: capturedAt, bindingVersion: 'v2:viewport',
      } })) };
    },
  });
  await page.goto(`${baseURL}/classpilot`);
  const target = rows.at(-1).studentId;
  await page.getByTestId(`screenshot-${rows[0].studentId}`).waitFor();
  await page.clock.runFor(20_000); await page.waitForTimeout(100);
  const before = harness.tileRequests.length;
  await page.getByTestId(`card-student-${target}`).scrollIntoViewIfNeeded();
  await page.clock.runFor(1_000);
  await waitUntil(() => harness.tileRequests.slice(before).some(request => request.pathname.endsWith('/screenshots') && request.body.studentIds.includes(target)),
    'Viewport entry must refresh the old authorized preview without waiting for the next five-second watchdog tick');
  await page.getByTestId(`screenshot-current-${target}`).waitFor();
  assert(harness.tileRequests.slice(before).every(request => request.body.studentIds.length <= 50));
  assert.deepEqual(harness.pageErrors, []);
});

test('reliability: online and authenticated recovery bypass two held old lease PUTs with bounded generations', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage(); const time = new Date('2026-10-13T14:00:00Z'); await page.clock.install({ time });
  const live = teachingSession(); let puts = 0;
  const releases = [];
  const advance = async milliseconds => {
    for (let remaining = milliseconds; remaining > 0; remaining -= 3_000) {
      await page.clock.runFor(Math.min(remaining, 3_000));
      // Let the routed socket's real I/O deliver its pong between virtual
      // clock chunks. This test holds HTTP mutations, not transport probes.
      await page.waitForTimeout(100);
    }
  };
  try {
    const harness = await configureDashboard(page, { aggregate: aggregateController({ scoped: success([student({ lastSeenAt: time.toISOString(), realtimeObservedAt: time.toISOString() })]) }),
      activeSession: live, allSessions: [live], acknowledgeSessionSubscriptions: true, transportProbe: true,
      observationLeaseResponse: async method => {
        if (method === 'PUT' && ++puts <= 2) await new Promise(resolve => releases.push(resolve));
        return { renewAfterSeconds: 30 };
      },
    });
    await page.goto(`${baseURL}/classpilot`);
    await waitUntil(() => puts === 1, 'The first raw PUT remains held');
    await advance(8_100);
    await waitUntil(() => harness.observationLeaseRequests.some(request => request.method === 'DELETE'), 'The first logical deadline releases its exact viewer');
    await advance(10_100);
    await waitUntil(() => puts === 2, 'A second exact viewer retries while the first raw PUT is still held');
    await advance(8_100);
    const oldViewers = harness.observationLeaseRequests.filter(request => request.method === 'PUT').map(request => request.body.viewerInstanceId);
    await page.evaluate(() => window.dispatchEvent(new Event('online'))); await page.clock.runFor(1);
    await waitUntil(() => puts >= 3, 'Online admits fresh current authority despite two old held raw requests');
    let currentViewer = harness.observationLeaseRequests.filter(request => request.method === 'PUT').at(-1).body.viewerInstanceId;
    assert(!oldViewers.includes(currentViewer));
    const countsBeforeReset = puts;
    for (let index = 0; index < 10; index += 1) await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await advance(1_000);
    assert.equal(puts, countsBeforeReset, 'Repeated online signals cannot accumulate draining viewer generations');
    await page.evaluate(() => {
      window.leaseRecoveryEvents = 0;
      window.addEventListener('classpilot-transport-recovered', () => { window.leaseRecoveryEvents += 1; });
    });
    await harness.disconnectWebSocket();
    await advance(3_000);
    await waitUntil(async () => await page.evaluate(() => window.leaseRecoveryEvents > 0), 'A newly authenticated replacement socket signals lease recovery');
    await advance(16_001);
    await waitUntil(() => puts > countsBeforeReset, 'Authenticated recovery admits fresh authority within the twenty-second reset window');
    currentViewer = harness.observationLeaseRequests.filter(request => request.method === 'PUT').at(-1).body.viewerInstanceId;
    const previousDeletes = oldViewers.map(id => harness.observationLeaseRequests.filter(request => request.method === 'DELETE' && request.body.viewerInstanceId === id).length);
    releases.forEach(release => release());
    for (const [index, id] of oldViewers.entries()) await waitUntil(() => harness.observationLeaseRequests.filter(request => request.method === 'DELETE' && request.body.viewerInstanceId === id).length > previousDeletes[index],
      'Each held old mutation receives another exact-viewer DELETE after its raw completion');
    assert.equal(harness.observationLeaseRequests.some(request => request.method === 'DELETE' && request.body.viewerInstanceId === currentViewer), false);
    assert.deepEqual(harness.pageErrors, []);
  } finally { releases.forEach(release => release()); }
});

test('native desktop: a browser-signed-out student uses the existing Dashboard tile and exact native authority', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  const fixedTime = new Date('2026-08-25T13:01:00Z');
  await page.clock.install({ time: fixedTime });
  const live = teachingSession();
  const nativeStudent = student({ isLoggedIn: false, loginState: 'not_logged_in', status: 'offline',
    monitoringState: 'signed_out', commandable: false, realtimeBinding: '', extensionVersion: null,
    activeTabTitle: null, activeTabUrl: null, lastSeenAt: null, realtimeObservedAt: null });
  const harness = await configureDashboard(page, { userRole: 'teacher', activeSession: live, allSessions: [live],
    aggregate: aggregateController({ scoped: success([nativeStudent]) }), acknowledgeSessionSubscriptions: true });
  const sharp = (await import('sharp')).default;
  const screenshot = `data:image/jpeg;base64,${(await sharp({ create: { width: 240, height: 135, channels: 3, background: '#194c63' } }).jpeg().toBuffer()).toString('base64')}`;
  const nativeRequests = [];
  await page.route('**/api/classpilot/native/**', async route => {
    const request = route.request(), url = new URL(request.url()), body = request.postDataJSON();
    nativeRequests.push({ path: url.pathname, method: request.method(), body });
    const now = fixedTime.getTime();
    if (request.method() === 'DELETE') return route.fulfill({ status: 204 });
    if (request.method() === 'PUT') return route.fulfill({ json: { serverTime: fixedTime.toISOString(), expiresAt: new Date(now + 45_000).toISOString(), renewAfterSeconds: 15 } });
    return route.fulfill({ json: { enabled: true, serverTime: fixedTime.toISOString(), tiles: [{ studentId: STUDENT_ID,
      sourceRef: 'native-source-a', bindingRevision: 1, platform: 'windows', sourceLabel: 'One selected display', state: 'available',
      ...(body.selectedSources ? { screenshot, sequence: 1, observedAt: fixedTime.toISOString(), expiresAt: new Date(now + 30_000).toISOString(),
        foregroundApplication: { id: 'synthetic-editor', displayName: 'Synthetic Editor', observedAt: fixedTime.toISOString() } } : {}),
    }] } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`preview-source-desktop-${STUDENT_ID}`).waitFor();
  assert.equal(await page.getByTestId(`card-student-${STUDENT_ID}`).count(), 1);
  assert.equal(await page.getByTestId(`preview-source-desktop-${STUDENT_ID}`).getAttribute('aria-pressed'), 'true');
  await page.getByText('Browser signed out', { exact: true }).waitFor();
  await page.getByText('Browser online', { exact: true }).waitFor();
  assert.equal(nativeRequests.some(request => request.method === 'PUT'), false);
  await page.getByTestId(`view-desktop-${STUDENT_ID}`).click();
  await page.getByTestId(`desktop-image-${STUDENT_ID}`).waitFor();
  assert.equal(await page.getByTestId(`button-manage-tabs-${STUDENT_ID}`).count(), 0);
  const grant = nativeRequests.find(request => request.method === 'PUT');
  assert.equal(grant.body.teachingSessionId, OWN_SESSION_ID);
  assert.deepEqual(grant.body.targets, [{ studentId: STUDENT_ID, sourceRef: 'native-source-a', bindingRevision: 1 }]);
  assert.equal(JSON.stringify(nativeRequests).includes('deviceId'), false);
  assert.equal(harness.tileRequests.some(request => request.pathname.endsWith('/screenshots') && request.body.studentIds.includes(STUDENT_ID)), false);
  await page.getByTestId(`preview-source-browser-${STUDENT_ID}`).click();
  assert.equal(await page.getByTestId(`desktop-image-${STUDENT_ID}`).count(), 0);
  await waitUntil(() => nativeRequests.some(request => request.method === 'DELETE'), 'Changing source must retire the native viewer');
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('native desktop: both enlarged previews switch exact source and native close releases the tile viewer', { timeout: 75_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  const fixedTime = new Date('2026-08-25T13:01:00Z');
  await page.clock.install({ time: fixedTime });
  const live = teachingSession();
  const harness = await configureDashboard(page, { userRole: 'teacher', activeSession: live, allSessions: [live],
    aggregate: aggregateController({ scoped: success([student()]) }), acknowledgeSessionSubscriptions: true,
    screenshotTiles: () => ({ tiles: [{ studentId: STUDENT_ID, bindingVersion: 'v2:source-switch-browser', screenshot: {
      screenshot: TINY_SCREENSHOT_DATA_URL, timestamp: fixedTime.toISOString(), tabTitle: 'Synthetic browser',
      tabUrl: 'https://classroom.example.edu/', bindingVersion: 'v2:source-switch-browser',
    } }] }),
  });
  const sharp = (await import('sharp')).default;
  const jpeg = `data:image/jpeg;base64,${(await sharp({ create: { width: 240, height: 135, channels: 3, background: '#194c63' } }).jpeg().toBuffer()).toString('base64')}`;
  const requests = [];
  await page.route('**/api/classpilot/native/**', async route => {
    const request = route.request(), body = request.postDataJSON();
    requests.push({ method: request.method(), path: new URL(request.url()).pathname, body });
    if (request.method() === 'DELETE') return route.fulfill({ status: 204 });
    if (request.method() === 'PUT') return route.fulfill({ json: { serverTime: fixedTime.toISOString(),
      expiresAt: new Date(fixedTime.getTime() + 45_000).toISOString(), renewAfterSeconds: 15 } });
    return route.fulfill({ json: { enabled: true, serverTime: fixedTime.toISOString(), tiles: [{ studentId: STUDENT_ID,
      sourceRef: 'native-source-a', bindingRevision: 1, platform: 'windows', sourceLabel: 'Selected source', state: 'available',
      ...(body.selectedSources ? { screenshot: jpeg, sequence: 1, observedAt: fixedTime.toISOString(),
        expiresAt: new Date(fixedTime.getTime() + 30_000).toISOString(),
        foregroundApplication: { id: 'synthetic-editor', displayName: 'Synthetic Editor', observedAt: fixedTime.toISOString() } } : {}),
    }] } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`screenshot-${STUDENT_ID}`).waitFor();
  await page.getByTestId(`preview-source-desktop-${STUDENT_ID}`).waitFor();
  assert.equal(await page.getByTestId(`preview-source-browser-${STUDENT_ID}`).getAttribute('aria-pressed'), 'true');
  assert.equal(requests.some(request => request.method === 'PUT'), false);
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  await page.getByTestId('expanded-browser-source-desktop').click();
  await page.getByTestId('expanded-desktop-dialog').waitFor();
  await page.getByTestId('expanded-desktop-preview').locator('img').waitFor();
  assert.equal(await page.getByTestId('expanded-screenshot-dialog').count(), 0);
  assert.equal(requests.filter(request => request.method === 'PUT').length, 1);
  await page.getByTestId('expanded-native-source-browser').click();
  await page.getByTestId('expanded-screenshot-dialog').waitFor();
  assert.equal(await page.getByTestId(`desktop-image-${STUDENT_ID}`).count(), 0);
  await waitUntil(() => requests.some(request => request.method === 'DELETE'), 'Native handoff releases its viewer');
  await page.getByTestId('expanded-browser-source-desktop').click();
  await page.getByTestId('expanded-desktop-preview').locator('img').waitFor();
  assert.equal(requests.filter(request => request.method === 'PUT').length, 2);
  await page.keyboard.press('Escape');
  await page.getByTestId('expanded-desktop-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.getByTestId(`desktop-image-${STUDENT_ID}`).count(), 0);
  assert.equal(await page.getByTestId(`preview-source-desktop-${STUDENT_ID}`).getAttribute('aria-pressed'), 'true');
  await page.getByTestId(`view-desktop-${STUDENT_ID}`).waitFor();
  await waitUntil(() => requests.filter(request => request.method === 'DELETE').length >= 2, 'Native close releases its shared viewer');
  assert.deepEqual(harness.pageErrors, []);
});

test('Windows browsers: one Dashboard tile keeps Chrome, Edge, desktop and exact command/history sources independent', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  const fixedTime = new Date('2026-08-25T13:01:00Z'); await page.clock.install({ time: fixedTime });
  const live = teachingSession();
  const windowsAggregate = aggregateController({ scoped: success([student({ isLoggedIn: false, loginState: 'not_logged_in', status: 'offline',
    monitoringState: 'signed_out', realtimeBinding: '', extensionVersion: null, activeTabTitle: null, activeTabUrl: null })]) });
  const harness = await configureDashboard(page, { userRole: 'teacher', activeSession: live, allSessions: [live],
    aggregate: windowsAggregate,
    acknowledgeSessionSubscriptions: true });
  const sharp = (await import('sharp')).default;
  const jpeg = `data:image/jpeg;base64,${(await sharp({ create: { width: 100, height: 60, channels: 3, background: '#194c63' } }).jpeg().toBuffer()).toString('base64')}`;
  const windowsRequests = [], nativeRequests = [], commands = [], historyRequests = [], policyStatusReads = [];
  let policyExpired = false, legacyOwner = false;
  const policyCommand = { id: 'windows-policy', commandType: 'lock-screen', expiresAt: new Date(fixedTime.getTime() + 3_000).toISOString(),
    targets: ['chrome', 'edge'].map(browserFamily => ({ studentId: STUDENT_ID, sourceRef: `opaque-${browserFamily}`, bindingRevision: 1,
      browserFamily, status: 'sent' })) };
  await page.route('**/api/classpilot/windows/**', async route => {
    const request = route.request(), url = new URL(request.url()), body = request.postDataJSON();
    if (url.pathname.endsWith('/tiles')) {
      windowsRequests.push(body);
      if (legacyOwner) return route.fulfill({ json: { enabled: true, serverTime: fixedTime.toISOString(), tiles: [{ studentId: STUDENT_ID,
        browserSources: [], browserOwner: { transport: 'legacy', realtimeBinding: 'chromebook-current' } }] } });
      return route.fulfill({ json: { enabled: true, serverTime: fixedTime.toISOString(), tiles: [{ studentId: STUDENT_ID,
        browserSources: ['chrome', 'edge'].map(browserFamily => ({ browserFamily, sourceRef: `opaque-${browserFamily}`, bindingRevision: 1,
          isLoggedIn: true, lastSeenAt: fixedTime.toISOString(), clientProtocolVersion: 3, extensionVersion: '1.0.0',
          acceptedCapabilities: { scopedAuthorityChecksV1: true, exactTabCloseV2: true, screenOnlyUnlockV1: true },
          ...(body.selectedSources?.some(target => target.sourceRef === `opaque-${browserFamily}`) ? {
            screenshot: jpeg, screenshotAt: fixedTime.toISOString(), expiresAt: new Date(fixedTime.getTime() + 30_000).toISOString(),
            activeTabTitle: `${browserFamily} current page`, activeTabUrl: `https://${browserFamily}.example/`, activeTabRef: `${browserFamily}-tab`,
            tabSnapshot: { revision: 5, tabs: [{ tabRef: `${browserFamily}-tab`, title: `${browserFamily} current page`, url: `https://${browserFamily}.example/`, active: true }] }, tabSnapshotRevision: 5,
          } : {}) })) }] } });
    }
    if (url.pathname.endsWith('/commands')) {
      commands.push(body);
      if (body.commandType === 'lock-screen') return route.fulfill({ json: { command: policyCommand } });
      return route.fulfill({ json: { command: { id: `windows-command-${commands.length}`, ...body, targets: body.browserTargets.map(target => ({ ...target, browserFamily: 'chrome', status: 'completed' })) }, summary: { requested: 1, completed: 1 } } });
    }
    if (url.pathname.endsWith('/commands/windows-policy')) {
      policyStatusReads.push(policyExpired);
      return route.fulfill({ json: { command: { ...policyCommand, targets: policyCommand.targets.map(target => ({ ...target, status: policyExpired ? 'expired' : 'sent' })) } } });
    }
    if (url.pathname.endsWith('/browsing-history')) {
      historyRequests.push(url);
      return route.fulfill({ json: { state: 'available', timeZone: 'America/New_York', today: '2026-08-25', entries: [{ id: 'windows-history', timestamp: fixedTime.toISOString(), activeTabTitle: 'Windows source history', activeTabUrl: 'https://history.example/' }], nextCursor: null } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.route('**/api/classpilot/native/**', async route => {
    nativeRequests.push({ method: route.request().method(), body: route.request().postDataJSON() });
    return route.fulfill({ json: { enabled: true, serverTime: fixedTime.toISOString(), tiles: [{ studentId: STUDENT_ID, sourceRef: 'native-source', bindingRevision: 1, state: 'available', platform: 'windows' }] } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`preview-source-chrome-${STUDENT_ID}`).waitFor();
  await page.getByTestId(`preview-source-edge-${STUDENT_ID}`).waitFor();
  assert.equal(await page.getByTestId(`card-student-${STUDENT_ID}`).count(), 1);
  assert.equal(windowsRequests.some(body => body.selectedSources?.length), false);
  assert.equal(await page.getByTestId(`button-manage-tabs-${STUDENT_ID}`).count(), 0);
  await page.getByTestId(`preview-source-chrome-${STUDENT_ID}`).click();
  await page.getByTestId(`windows-browser-image-${STUDENT_ID}`).waitFor();
  await page.getByTestId('button-open-tab').click();
  await page.getByTestId('input-open-tab-url').fill('https://lesson.example/');
  await page.getByTestId('button-confirm-open-tab').click();
  await waitUntil(() => commands.length === 1, 'Windows open-tab must reach its dedicated contract');
  assert.deepEqual(commands[0].browserTargets, [{ studentId: STUDENT_ID, sourceRef: 'opaque-chrome', bindingRevision: 1 }]);
  assert.equal(commands[0].teachingSessionId, OWN_SESSION_ID);
  assert.deepEqual(harness.commandPosts, []);
  assert.equal(nativeRequests.some(row => row.method === 'PUT'), false);
  await page.getByTestId(`button-lock-toggle-${STUDENT_ID}`).click();
  await waitUntil(() => commands.length === 2, 'The policy must target both browser children');
  await page.clock.runFor(2_100);
  await waitUntil(() => policyStatusReads.includes(false), 'Read the initial pending policy');
  policyExpired = true;
  await page.clock.runFor(5_100);
  await waitUntil(() => policyStatusReads.includes(true), 'Read the terminal server status after policy expiry');
  const terminalReadCount = policyStatusReads.length;
  await page.clock.runFor(6_000);
  assert.equal(policyStatusReads.length, terminalReadCount, 'A terminal policy does not continue polling');
  await page.getByTestId(`preview-source-edge-${STUDENT_ID}`).click();
  await page.waitForFunction(() => document.querySelector('img[alt*="Edge browser preview"]'));
  await page.getByTestId(`button-student-details-${STUDENT_ID}`).click();
  await page.getByTestId('windows-browser-history-drawer').waitFor();
  await page.getByText('Windows source history', { exact: true }).waitFor();
  assert.equal(historyRequests.length, 1);
  assert.equal(historyRequests[0].searchParams.get('sourceRef'), 'opaque-edge');
  assert.equal(historyRequests[0].searchParams.get('bindingRevision'), '1');
  assert.equal(historyRequests[0].searchParams.has('grouping'), false);
  assert.equal(harness.tileRequests.some(request => request.body.studentIds.includes(STUDENT_ID)), false);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Enlarge Edge for Ada Student', exact: true }).click();
  legacyOwner = true;
  await page.clock.runFor(5_100);
  await page.getByTestId('expanded-windows-browser-dialog').getByText('Waiting for the current Chromebook session to finish refreshing.', { exact: true }).waitFor();
  assert.equal(await page.getByTestId(`windows-browser-image-${STUDENT_ID}`).count(), 0);
  assert.equal(await page.getByTestId(`preview-source-chromebook-${STUDENT_ID}`).count(), 0, 'the old aggregate cannot approve a new source binding');
  windowsAggregate.setScopedResponse(success([student({ realtimeBinding: 'chromebook-current', extensionVersion: '2.9.7',
    clientProtocolVersion: 3, acceptedCapabilities: { scopedAuthorityChecksV1: true, exactTabCloseV2: true, screenOnlyUnlockV1: true } })]));
  await page.evaluate(() => { window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
  await page.getByTestId(`preview-source-chromebook-${STUDENT_ID}`).waitFor();
  assert.equal(harness.tileRequests.some(request => request.body.studentIds.includes(STUDENT_ID)), false, 'current legacy ownership does not silently switch the chosen Windows source');
  await page.getByTestId(`expanded-windows-source-chromebook-${STUDENT_ID}`).click();
  await page.getByTestId('expanded-windows-browser-dialog').waitFor({ state: 'hidden' });
  await waitUntil(() => harness.tileRequests.some(request => request.body.studentIds.includes(STUDENT_ID)), 'explicit handoff re-enables only the current Chromebook tile pipeline');
  assert.equal(await page.getByTestId(`windows-browser-preview-${STUDENT_ID}`).count(), 0);
  await page.getByTestId('button-open-tab').click();
  await page.getByTestId('input-open-tab-url').fill('https://chromebook-lesson.example/');
  await page.getByTestId('button-confirm-open-tab').click();
  await waitUntil(() => harness.commandPosts.length === 1, 'Chromebook commands use the current legacy contract after explicit handoff');
  assert.equal(commands.length, 2, 'the old Windows sources receive no handoff command');
  assert.deepEqual(harness.pageErrors, []);
});

test('Windows browsers: Observe can choose a source but exposes no browser commands', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  const fixedTime = new Date('2026-08-25T13:01:00Z'); await page.clock.install({ time: fixedTime });
  const own = teachingSession(), observed = teachingSession({ id: OBSERVED_SESSION_ID, groupId: OBSERVED_GROUP_ID, teacherId: OTHER_TEACHER_ID });
  const harness = await configureDashboard(page, { userRole: 'admin', activeSession: own, allSessions: [own, observed],
    aggregate: aggregateController({ scoped: success([student()]) }), acknowledgeSessionSubscriptions: true });
  const sharp = (await import('sharp')).default;
  const jpeg = `data:image/jpeg;base64,${(await sharp({ create: { width: 100, height: 60, channels: 3, background: '#194c63' } }).jpeg().toBuffer()).toString('base64')}`;
  const commands = [], reads = [];
  await page.route('**/api/classpilot/windows/**', async route => {
    const body = route.request().postDataJSON();
    if (!route.request().url().endsWith('/tiles')) { commands.push(body); return route.fulfill({ status: 403, json: {} }); }
    reads.push(body);
    return route.fulfill({ json: { enabled: true, serverTime: fixedTime.toISOString(), tiles: [{ studentId: STUDENT_ID,
      browserSources: ['chrome', 'edge'].map(browserFamily => ({ sourceRef: `observe-${browserFamily}`, bindingRevision: 1, browserFamily,
        isLoggedIn: true, lastSeenAt: fixedTime.toISOString(), acceptedCapabilities: { scopedAuthorityChecksV1: true, exactTabCloseV2: true },
        ...(body.selectedSources?.some(row => row.sourceRef === `observe-${browserFamily}`) ? { screenshot: jpeg,
          screenshotAt: fixedTime.toISOString(), expiresAt: new Date(fixedTime.getTime() + 30_000).toISOString() } : {}) })) }] } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('select-admin-observe').selectOption(OBSERVED_SESSION_ID);
  await page.getByTestId('observe-read-only-banner').waitFor();
  await page.getByTestId(`preview-source-edge-${STUDENT_ID}`).click();
  await page.getByTestId(`windows-browser-image-${STUDENT_ID}`).waitFor();
  await assertObserveEntryPointsUnavailable(page, harness.commandPosts, [STUDENT_ID], harness.coverageMutationRequests);
  assert.ok(reads.some(body => body.teachingSessionId === OBSERVED_SESSION_ID && body.selectedSources?.[0]?.sourceRef === 'observe-edge'));
  assert.deepEqual(commands, []);
  assert.deepEqual(harness.pageErrors, []);
});


test('a dashboard theme repaints only the chrome, respects the chosen mode and preserves classroom controls', { timeout: 120_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const measure = async (teacherPreferences, mode = 'dark') => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    await page.addInitScript(value => localStorage.setItem('sp_theme', value), mode);
    await page.clock.install({ time: new Date('2026-09-15T13:11:30Z') });
    const harness = await configureDashboard(page, { aggregate: aggregateController({ scoped: success(offlineTestingRoster()) }),
      userRole: 'teacher', acknowledgeSessionSubscriptions: true,
      dashboardActivity: scheduledActivityResponse(scheduledTestingActivity(), { serverTime: '2026-09-15T13:11:30Z' }),
      coverageSummary: { ...ownSupervisionSummary([]), ownAdHocContexts: [] }, teacherPreferences });
    await page.goto(`${baseURL}/classpilot`);
    await page.getByTestId('card-student-offline-test-22').waitFor();
    if (teacherPreferences?.dashboardThemesEnabled && teacherPreferences.effectiveDashboardTheme) {
      await page.locator('[data-theme]').waitFor();
    } else if (teacherPreferences?.dashboardThemesEnabled) {
      await page.getByTestId('button-dashboard-account').waitFor({ state: 'attached' });
      assert.equal(await page.locator('[data-theme]').count(), 0);
    }
    await page.locator('html.' + mode).waitFor({ state: 'attached' });
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => localStorage.getItem('sp_theme')), mode, 'loading a theme preserves the saved browser mode');
    const tiles = await page.locator('[data-testid^="card-student-"]').evaluateAll(nodes => nodes.map(node => {
      const box = node.getBoundingClientRect();
      return { id: node.dataset.testid, x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height), text: node.innerText };
    }));
    const document_ = await page.evaluate(() => ({
      dark: document.documentElement.classList.contains('dark'),
      titleColor: getComputedStyle(document.querySelector('.dashboard-activity-title')).color,
      consoleMode: getComputedStyle(document.querySelector('.classpilot-dashboard-header')).colorScheme,
      fittedImage: document.querySelector('[data-image-fit="contain"]')
        ? getComputedStyle(document.querySelector('[data-image-fit="contain"]'), '::after').backgroundSize : null,
      theme: document.querySelector('[data-theme]')?.dataset.theme ?? null,
      ornaments: document.querySelectorAll('.tile-ornament').length,
      pageImage: document.querySelector('[data-theme]')?.style.getPropertyValue('--page-image') ?? '',
      leaked: document.querySelectorAll('body > [data-theme], html[data-theme]').length,
      wordmarkFont: getComputedStyle(document.querySelector('.brand-wordmark')).fontFamily,
      headerOrnaments: document.querySelectorAll('[data-testid="header-ornament"]').length,
      headerHeight: Math.round(document.querySelector('[data-class-tools-navigation]').getBoundingClientRect().height),
      notice: document.querySelectorAll('[data-testid="dashboard-theme-notice"]').length,
      noticeText: document.querySelector('[data-testid="dashboard-theme-notice"]')?.innerText ?? '',
      imageFit: document.querySelector('[data-theme]')?.dataset.imageFit ?? null,
      underlay: (() => { const root = document.querySelector('[data-theme]'); return root ? getComputedStyle(root, '::before').position : null; })(),
      // Native select options must stay readable on the popup canvas under a theme.
      classOption: (() => {
        // Probe with a throwaway select inside the themed root: the header's
        // class selector is not mounted in every fixture state.
        const root = document.querySelector('[data-theme]');
        if (!root) return null;
        const select = document.createElement('select'); const option = document.createElement('option'); select.append(option); root.append(select);
        const result = { color: getComputedStyle(option).color, background: getComputedStyle(option).backgroundColor, scheme: getComputedStyle(select).colorScheme };
        select.remove();
        return result;
      })(),
    }));
    const headerUtilities = await page.locator('[data-class-tools-navigation]').evaluate(header => ({
      palette: header.querySelectorAll('[data-testid="button-dashboard-theme"]').length,
      mode: header.querySelectorAll('[data-testid="button-theme-toggle"]').length,
    }));
    assert.deepEqual(harness.commandPosts, []);
    assert.deepEqual(harness.pageErrors, []);
    await page.close();
    return { tiles, document: document_, headerUtilities };
  };
  const plain = await measure(null);
  const theme = { kind: 'preset', preset: 'halloween' };
  const personal = value => ({ schoolId: SCHOOL_ID, revision: 3, maxTabsPerStudent: null, schoolMaxTabsPerStudent: null, effectiveMaxTabsPerStudent: null,
    dashboardTheme: value, effectiveDashboardTheme: value, dashboardThemesEnabled: true, dashboardThemeUploadsEnabled: value.kind === 'image' });
  const themed = await measure(personal(theme));
  assert.equal(plain.document.theme, null);
  assert.notEqual(plain.document.consoleMode, 'light', 'homepage color scheme must stay out of the dark dashboard');
  assert.equal(plain.document.dark, true, 'dark mode applies when no theme is set');
  assert.deepEqual(plain.headerUtilities, { palette: 0, mode: 1 });
  assert.equal(plain.document.ornaments, 0);
  assert.equal(themed.document.theme, 'halloween');
  assert.equal(themed.document.dark, true, 'an active theme honors the saved dark mode');
  assert.deepEqual(themed.headerUtilities, { palette: 0, mode: 1 }, 'the header switches color mode without adding a theme picker');
  assert.equal(themed.document.leaked, 0, 'the theme attribute lives on the dashboard root, never on html or body');
  assert.ok(themed.tiles.length > 0);
  assert.equal(themed.document.ornaments, themed.tiles.length, 'one ornament per tile');
  assert.equal(plain.document.headerOrnaments, 0);
  assert.equal(themed.document.headerOrnaments, 0, 'decoration does not compete with dashboard navigation');
  assert.match(themed.document.wordmarkFont, /Creepster/, 'the preset sets the wordmark in its display face');
  assert.doesNotMatch(plain.document.wordmarkFont, /Creepster/);
  assert.equal(themed.document.headerHeight, plain.document.headerHeight, 'the display face and the mark never change the header height');
  assert.deepEqual(themed.document.classOption, { color: 'rgb(15, 23, 42)', background: 'rgb(255, 255, 255)', scheme: 'light' }, 'select options stay dark on white under a theme');
  const geometry = ({ text: _text, ...rest }) => rest;
  assert.deepEqual(themed.tiles.map(geometry), plain.tiles.map(geometry), 'tile geometry is identical with and without a theme');
  assert.deepEqual(themed.tiles.map(tile => tile.text), plain.tiles.map(tile => tile.text), 'tile copy, badges and status labels are identical');
  const image = { kind: 'image', imageAssetId: '11111111-1111-4111-8111-aaaaaaaaaaaa', fit: 'contain' };
  const uploaded = await measure(personal(image));
  assert.equal(uploaded.document.theme, 'image', 'an uploaded background uses the neutral image look');
  assert.equal(uploaded.document.headerOrnaments, 0, 'an uploaded background gets no preset mark');
  assert.match(uploaded.document.pageImage, /\/api\/classpilot\/teacher\/theme-asset\/11111111-1111-4111-8111-aaaaaaaaaaaa\/content\?schoolId=/, 'the background is fetched through the authenticated asset route with the school in the query');
  assert.deepEqual(uploaded.tiles.map(geometry), plain.tiles.map(geometry), 'an uploaded background changes no tile geometry either');
  assert.equal(uploaded.document.fittedImage, 'contain', 'the sharp layer preserves the whole picture over the blurred copy');
  assert.equal(uploaded.document.imageFit, 'contain', 'the fit choice rides on the themed root');
  assert.equal(uploaded.document.underlay, 'fixed', 'fit draws the blurred copy on a fixed layer behind the page');
  assert.equal(uploaded.document.headerHeight, plain.document.headerHeight);
  assert.equal(themed.document.notice, 0, 'a teacher\'s own choice draws no notice');
  // Compare a theme with itself so existing per-ornament grid clearances are preserved.
  const christmas = { kind: 'preset', preset: 'christmas' };
  for (const [choice, dark] of [[theme, themed], [christmas, await measure(personal(christmas))], [image, uploaded]]) {
    const light = await measure(personal(choice), 'light');
    assert.equal(light.document.dark, false);
    assert.equal(dark.document.dark, true);
    assert.equal(light.document.theme, choice.preset || 'image');
    assert.equal(dark.document.theme, light.document.theme);
    assert.equal(light.document.pageImage, dark.document.pageImage);
    assert.equal(light.document.imageFit, dark.document.imageFit);
    assert.equal(light.document.ornaments, dark.document.ornaments);
    assert.equal(light.document.headerHeight, dark.document.headerHeight);
    assert.notEqual(light.document.titleColor, dark.document.titleColor, 'the mode changes the rendered classroom controls');
    assert.deepEqual(light.tiles, dark.tiles, 'the mode never changes the visible roster, tile layout or labels');
  }
  // The school calendar chose the theme: the one-time notice shows, fixed to the viewport, and nothing moves.
  const schoolTheme = { kind: 'preset', preset: 'halloween', source: 'school' };
  const calendar = { autoCalendar: true, holidays: ['halloween', 'thanksgiving', 'valentines', 'st-patricks'], leadDays: 10, starts: {}, signInGateTheme: true };
  const automatic = await measure({ schoolId: SCHOOL_ID, revision: 0, maxTabsPerStudent: null, schoolMaxTabsPerStudent: null, effectiveMaxTabsPerStudent: null,
    dashboardTheme: null, effectiveDashboardTheme: schoolTheme, schoolTheme, schoolCalendar: calendar, dashboardThemesEnabled: true, dashboardThemeUploadsEnabled: false });
  assert.equal(automatic.document.theme, 'halloween');
  assert.equal(automatic.document.notice, 1, 'the first automatic theme announces itself');
  assert.deepEqual(automatic.headerUtilities, { palette: 0, mode: 1 });
  assert.deepEqual(automatic.tiles.map(geometry), plain.tiles.map(geometry), 'the notice is fixed to the viewport and moves nothing');
  assert.equal(automatic.document.headerHeight, plain.document.headerHeight);
  // A teacher without a saved choice follows the school's theme, including a plain school.
  const inherited = { schoolId: SCHOOL_ID, revision: 0, dashboardTheme: { kind: 'school' }, dashboardThemeDefaulted: true,
    effectiveDashboardTheme: schoolTheme, schoolTheme, schoolCalendar: calendar, dashboardThemesEnabled: true, dashboardThemeUploadsEnabled: false };
  const schoolDefault = await measure(inherited);
  assert.equal(schoolDefault.document.theme, 'halloween');
  assert.equal(schoolDefault.document.notice, 1);
  assert.match(schoolDefault.document.noticeText, /school theme/);
  assert.doesNotMatch(schoolDefault.document.noticeText, /Advent/);
  const schoolPlain = await measure({ ...inherited, effectiveDashboardTheme: null, schoolTheme: null,
    schoolCalendar: { ...calendar, autoCalendar: false, holidays: ['advent', 'christmas'] } });
  assert.equal(schoolPlain.document.theme, null);
  assert.equal(schoolPlain.document.notice, 0);
  assert.equal(schoolPlain.document.dark, true);
  const personalCalendar = { kind: 'preset', preset: 'advent', calendar: true };
  const savedCalendar = await measure({ schoolId: SCHOOL_ID, revision: 1,
    dashboardTheme: personalCalendar, dashboardThemeDefaulted: false, effectiveDashboardTheme: personalCalendar,
    schoolTheme, schoolCalendar: calendar, dashboardThemesEnabled: true, dashboardThemeUploadsEnabled: false });
  assert.equal(savedCalendar.document.notice, 0, 'a deliberately saved theme is not introduced as a default');
  // A locked school with no theme must not fall back to the saved personal default.
  const lockedPlain = await measure({ schoolId: SCHOOL_ID, revision: 0,
    dashboardTheme: personalCalendar, dashboardThemeDefaulted: false, effectiveDashboardTheme: null,
    dashboardThemeLocked: true, schoolTheme: null, schoolCalendar: calendar, dashboardThemesEnabled: true, dashboardThemeUploadsEnabled: false });
  assert.equal(lockedPlain.document.theme, null, 'the school lock suppresses a personal theme');
  assert.equal(lockedPlain.document.dark, true);
  assert.equal(lockedPlain.document.notice, 0);
  // Plain keeps the stored mode and shows no seasonal artwork or notice.
  const none = await measure({ schoolId: SCHOOL_ID, revision: 5, maxTabsPerStudent: null, schoolMaxTabsPerStudent: null, effectiveMaxTabsPerStudent: null,
    dashboardTheme: { kind: 'none' }, effectiveDashboardTheme: null, schoolTheme, schoolCalendar: calendar, dashboardThemesEnabled: true, dashboardThemeUploadsEnabled: false });
  assert.equal(none.document.theme, null);
  assert.equal(none.document.dark, true);
  assert.deepEqual(none.headerUtilities, { palette: 0, mode: 1 });
  assert.equal(none.document.notice, 0);
  assert.deepEqual(none.tiles.map(geometry), plain.tiles.map(geometry));
});

test('dashboard navigation and class actions stay grouped, sticky and reachable across roles and sizes', { timeout: 240_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const now = new Date('2026-09-15T13:11:30Z');
  const switchGroupId = '12121212-1212-4212-8212-121212121212';
  const schoolName = 'Saint Francis de Sales Cincinnati School with a deliberately long school name';
  const className = 'Grade 5 Homeroom with a deliberately long classroom name for the header';
  const screenshots = path.join(APP_ROOT, 'node_modules', '.cache', 'dashboard-header-screenshots');
  mkdirSync(screenshots, { recursive: true });

  const assertReachable = async (page, label, pickerId, startId) => {
    const geometry = await page.evaluate(({ pickerId, startId }) => {
      const box = element => {
        const rect = element.getBoundingClientRect();
        return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
      };
      const header = document.querySelector('[data-class-tools-navigation]');
      const bar = header.querySelector('[data-testid="scheduled-class-banner"]');
      const controls = [...header.querySelectorAll('button,select,a')].filter(element => element.getClientRects().length)
        .map(element => ({ id: element.dataset.testid || element.textContent, ...box(element) }));
      const picker = pickerId && header.querySelector(`[data-testid="${pickerId}"]`);
      const start = startId && header.querySelector(`[data-testid="${startId}"]`);
      return { header: box(header), bar: box(bar), position: getComputedStyle(header).position,
        width: innerWidth, bodyWidth: document.documentElement.scrollWidth, controls,
        pair: picker && start ? { picker: box(picker), start: box(start), together: picker.closest('[data-testid="class-start-controls"],[data-testid="admin-class-start-controls"]')?.contains(start) } : null };
    }, { pickerId, startId });
    assert.equal(geometry.position, 'sticky', `${label}: the entire header remains sticky, including under a theme`);
    assert.ok(geometry.bodyWidth <= geometry.width + 1, `${label}: the document has no horizontal overflow`);
    assert.ok(geometry.bar.y >= geometry.header.y, `${label}: class context belongs to the sticky header`);
    assert.ok(geometry.bar.bottom <= geometry.header.bottom + 1, `${label}: no detached duplicate banner`);
    for (const control of geometry.controls) {
      assert.ok(control.x >= -1 && control.right <= geometry.width + 1, `${label}: reachable control ${control.id}`);
      assert.ok(control.y >= geometry.header.y - 1 && control.bottom <= geometry.header.bottom + 1, `${label}: unclipped control ${control.id}`);
    }
    const mode = geometry.controls.find(control => control.id === 'button-theme-toggle');
    const account = geometry.controls.find(control => control.id === 'button-dashboard-account');
    assert.ok(mode && account && mode.right <= account.x && Math.abs(mode.y - account.y) <= 1,
      label + ': theme switch and account menu are visible side by side');
    if (geometry.pair) {
      assert.equal(geometry.pair.together, true, `${label}: picker and its action share one group`);
      assert.ok(Math.abs(geometry.pair.picker.y - geometry.pair.start.y) <= 2, `${label}: picker and action remain on the same line`);
      assert.ok(geometry.pair.start.x >= geometry.pair.picker.right - 1
        && geometry.pair.start.x - geometry.pair.picker.right <= 24, `${label}: action is adjacent to its selected class`);
    }
  };
  const scenarios = ['admin', 'teacher'].flatMap(role => ['inactive', 'manual', 'automatic'].map(kind => ({ role, kind })));
  scenarios.push({ role: 'admin', kind: 'observe' }, { role: 'teacher', kind: 'supervision' }, { role: 'admin', kind: 'loading' });
  for (const { role, kind } of scenarios) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
    await page.clock.install({ time: now });
    const automatic = kind === 'automatic';
    const live = { ...teachingSession(), ...(automatic ? { lifecycle: { kind: 'scheduled', state: 'active' }, summaryTrigger: 'scheduled_end', scheduledEndAt: '2026-09-15T14:00:00Z' } : {}) };
    const observed = teachingSession({ id: OBSERVED_SESSION_ID, groupId: OBSERVED_GROUP_ID, teacherId: OTHER_TEACHER_ID });
    const authentication = authResponse(role); authentication.memberships[0].schoolName = schoolName;
    const groups = [{ ...GROUPS[0], name: className, scheduleEnabled: automatic }, { id: switchGroupId, teacherId: ADMIN_ID, name: 'Another assigned class' }];
    const themed = kind === 'manual' || kind === 'supervision';
    const theme = { kind: 'preset', preset: 'halloween' };
    const preferences = { schoolId: SCHOOL_ID, revision: 1, dashboardThemesEnabled: true, dashboardThemeUploadsEnabled: false,
      dashboardTheme: themed ? theme : { kind: 'none' }, effectiveDashboardTheme: themed ? theme : null };
    let finishLoading;
    const loading = new Promise(resolve => { finishLoading = resolve; });
    const harness = await configureDashboard(page, {
      aggregate: aggregateController({ school: success([]), scoped: success([]) }), userRole: role, authentication,
      activeSession: kind === 'loading' ? () => loading : ['manual', 'automatic'].includes(kind) ? live : null,
      allSessions: kind === 'inactive' ? [] : [live, observed], acknowledgeSessionSubscriptions: true, teacherPreferences: preferences,
      ...(kind === 'supervision' ? { dashboardActivity: scheduledActivityResponse(scheduledTestingActivity(), { serverTime: now.toISOString() }) } : {}),
    });
    context.after(() => finishLoading(null));
    await page.route('**/api/teacher/groups**', route => route.fulfill({ json: { groups } }));
    await page.goto(`${baseURL}/classpilot`);
    const header = page.locator('[data-class-tools-navigation]');
    const bar = page.getByTestId('scheduled-class-banner');
    await page.getByTestId('button-dashboard-account').waitFor();
    await bar.waitFor();
    if (themed) await page.locator('[data-theme="halloween"]').waitFor();
    assert.equal(await header.getByTestId('button-my-settings').count(), 1, 'Teaching tools remains one direct navigation action');
    assert.equal(await header.getByTestId('button-admin').count(), role === 'admin' ? 1 : 0);
    const mode = header.getByTestId('button-theme-toggle');
    assert.equal(await mode.count(), 1);
    if (kind === 'manual') {
      await mode.click();
      await page.waitForFunction(() => document.documentElement.classList.contains('dark') && localStorage.getItem('sp_theme') === 'dark');
      assert.equal(await mode.getAttribute('aria-label'), 'Switch to light mode');
      assert.equal(await page.locator('[data-theme="halloween"]').count(), 1, 'switching modes keeps the seasonal theme');
      await mode.press('Enter');
      await page.waitForFunction(() => document.documentElement.classList.contains('light') && localStorage.getItem('sp_theme') === 'light');
      assert.equal(await mode.getAttribute('aria-label'), 'Switch to dark mode');
    }
    for (const oldUtility of ['button-dashboard-theme', 'header-ornament', 'button-scroll-header-left', 'button-scroll-header-right']) {
      assert.equal(await header.getByTestId(oldUtility).count(), 0, `${oldUtility} no longer competes with classroom controls`);
    }
    assert.equal(await header.getByTestId('button-logout').count(), 0, 'Sign out is inside the closed account menu');
    if (kind === 'inactive') {
      await bar.getByText('No class active', { exact: true }).waitFor();
      assert.equal(await header.getByTestId('badge-connection-status').count(), 0, 'idle does not claim to refresh forever');
      if (role === 'admin') assert.equal(await header.getByTestId('select-admin-observe').count(), 0, 'a confirmed empty Observe list takes no space');
    }
    if (['manual', 'automatic'].includes(kind)) await bar.getByTestId('dashboard-activity-title').getByText(new RegExp(className)).waitFor();
    if (kind === 'automatic') await page.getByTestId(role === 'admin' ? 'badge-admin-automatic-session' : 'badge-automatic-session').waitFor();
    if (kind === 'supervision') {
      await bar.getByText('Testing: Grade 5 Reading MAP', { exact: true }).waitFor();
      assert.equal(await bar.getByTestId('button-end-session').count(), 0, 'testing never ends an unrelated class');
    }
    const pickerId = role === 'admin' ? 'select-admin-start-session-group' : 'select-start-session-group';
    const startId = role === 'admin' ? 'button-admin-start-session' : 'button-start-session';
    if (kind !== 'supervision') await page.getByTestId(pickerId).selectOption(OWN_GROUP_ID);
    if (kind === 'observe') {
      await page.getByTestId('select-admin-observe').selectOption(OBSERVED_SESSION_ID);
      await page.getByTestId('observe-read-only-banner').waitFor();
      await bar.getByTestId('dashboard-activity-title').getByText(/Biology/).waitFor();
      assert.match(await bar.innerText(), /Read.only/i);
      assert.equal(await bar.getByTestId('button-admin-start-session').count(), 0);
      assert.equal(await bar.getByTestId('button-admin-end-session').count(), 0);
    }
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1920, 1280, 1024, 800, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await assertReachable(page, `${role}/${kind}/${width}`, ['observe','supervision'].includes(kind) ? null : pickerId, startId);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
    await assertReachable(page, `${role}/${kind}/200%`, ['observe','supervision'].includes(kind) ? null : pickerId, startId);
    await page.evaluate(() => { document.documentElement.style.zoom = ''; document.body.style.minHeight = '2200px'; window.scrollTo(0, 500); });
    await waitUntil(async () => Math.abs((await header.boundingBox()).y) <= 1, 'navigation and class controls stay visible when scrolling');
    await assertReachable(page, `${role}/${kind}/scrolled`, ['observe','supervision'].includes(kind) ? null : pickerId, startId);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByTestId('button-dashboard-account').focus();
    await page.getByRole('heading', { level: 1, name: 'ClassPilot', exact: true }).click();
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true, 'clicking static branding leaves focus on the page');
    if (role === 'admin' && kind === 'manual') {
      await page.setViewportSize({ width: 1280, height: 900 });
      await header.screenshot({ path: path.join(screenshots, 'header-desktop.png') });
      await page.setViewportSize({ width: 320, height: 844 });
      await header.screenshot({ path: path.join(screenshots, 'header-mobile.png') });
    }
    finishLoading(null);
    if (kind === 'loading') await bar.getByText('No class active', { exact: true }).waitFor();
    assert.deepEqual(harness.pageErrors, [], `${role}/${kind}: no browser errors`);
    assert.deepEqual(harness.commandPosts, [], 'header selection/layout never sends a student command');
    await page.close();
  }
});

test('dashboard account menu supports keyboard, Appearance navigation and no preference writes', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const writes = [];
  page.on('request', request => { if (request.method() === 'PATCH' && new URL(request.url()).pathname === '/api/classpilot/teacher/preferences') writes.push(request.postDataJSON()); });
  const harness = await configureDashboard(page, { userRole: 'teacher', aggregate: aggregateController(), activeSession: null, allSessions: [] });
  await page.goto(`${baseURL}/classpilot`);
  const account = page.getByTestId('button-dashboard-account');
  await account.waitFor(); await account.focus(); await account.press('Enter');
  await page.getByRole('menu').waitFor();
  await page.getByTestId('account-appearance').waitFor();
  await page.getByTestId('button-logout').waitFor();
  assert.deepEqual(writes, [], 'opening account controls does not save a preference');
  await page.keyboard.press('Escape');
  await waitUntil(() => account.evaluate(element => document.activeElement === element), 'Escape returns focus to the account trigger');
  await account.click(); await page.getByTestId('account-appearance').click();
  await page.waitForURL(url => url.pathname === '/classpilot/my-settings' && url.searchParams.get('section') === 'appearance');
  await page.getByTestId('appearance-color-mode').waitFor();
  assert.deepEqual(writes, [], 'Appearance navigation does not save a preference');
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('dashboard Start begins the selected class once and displays its actual teaching session', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  const harness = await configureDashboard(page, { userRole: 'teacher', aggregate: aggregateController(), activeSession: null, allSessions: [] });
  const starts = [];
  const started = { ...teachingSession(), classNameSnapshot: 'Algebra' };
  await page.route('**/api/sessions/start', async route => {
    starts.push(route.request().postDataJSON());
    harness.setActiveSession(started); harness.setAllSessions([started]);
    await route.fulfill({ json: { session: started } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId('select-start-session-group').selectOption(OWN_GROUP_ID);
  assert.deepEqual(starts, [], 'choosing a class is not a start request');
  await page.getByTestId('button-start-session').click();
  await page.getByTestId('dashboard-activity-title').getByText('Class: Algebra', { exact: true }).waitFor();
  await page.getByTestId('button-end-session').waitFor();
  assert.deepEqual(starts, [{ groupId: OWN_GROUP_ID, expectedActiveSessionId: null }]);
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('dashboard class selection keeps the current class and exact End target through failed and stale switches', { timeout: 90_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  const candidateId = '12121212-1212-4212-8212-121212121212';
  await page.clock.install({ time: new Date('2026-09-15T13:11:30Z') });
  const live = { ...teachingSession(), classNameSnapshot: 'Current Algebra', manualExpiresAt: '2026-09-15T15:00:00Z' };
  const harness = await configureDashboard(page, { userRole: 'teacher', aggregate: aggregateController(), activeSession: live, allSessions: [live], acknowledgeSessionSubscriptions: true,
    dashboardActivity: scheduledActivityResponse(scheduledClassActivity({ name: 'Scheduled Biology', endsAt: '2026-09-15T14:00:00Z', authority: { teachingSessionId: OBSERVED_SESSION_ID } }), { serverTime: '2026-09-15T13:11:30Z' }) });
  await page.route('**/api/teacher/groups**', route => route.fulfill({ json: { groups: [GROUPS[0], { id: candidateId, teacherId: ADMIN_ID, name: 'Candidate Science' }] } }));
  const starts = [], ends = [], resyncs = [];
  await page.route('**/api/sessions/start', async route => { starts.push(route.request().postDataJSON()); await route.fulfill({ status: 409, json: { code: 'CLASS_START_REVIEW_STALE', error: 'The current class changed. Review again.' } }); });
  await page.route('**/api/sessions/*/resync', async route => { resyncs.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() }); await route.fulfill({ json: { added: 0, removed: 0, unchanged: 0 } }); });
  await page.route('**/api/classpilot/teaching-sessions/*/end', async route => { ends.push(new URL(route.request().url()).pathname); harness.setActiveSession(null); await route.fulfill({ json: { success: true, summaryDisposition: 'queued' } }); });
  await page.goto(`${baseURL}/classpilot`);
  const bar = page.getByTestId('scheduled-class-banner');
  await bar.getByText(/Current Algebra/).waitFor();
  await bar.getByText('Scheduled: Scheduled Biology', { exact: true }).waitFor();
  assert.match(await bar.innerText(), /Ends 11:00\s*AM/i, 'the owned manual session supplies its real deadline');
  assert.doesNotMatch(await bar.innerText(), /Ends 10:00\s*AM/i, 'a different canonical meeting cannot supply the owned class deadline');
  const picker = page.getByTestId('select-start-session-group');
  await picker.selectOption(candidateId);
  assert.deepEqual(starts, [], 'selection alone never starts the candidate');
  assert.match(await bar.innerText(), /Current Algebra/);
  const start = page.getByTestId('button-start-session'); await start.click();
  const review = page.getByTestId('dialog-class-start-review'); await review.waitFor();
  await page.getByTestId('button-confirm-class-start-review').click();
  await review.getByRole('alert').getByText('The current class changed. Review again.').waitFor();
  assert.deepEqual(starts, [{ groupId: candidateId, expectedActiveSessionId: live.id }]);
  await review.getByRole('button', { name: 'Cancel', exact: true }).click();
  await waitUntil(() => start.evaluate(element => document.activeElement === element), 'failed switch returns focus to its original trigger');
  assert.match(await bar.innerText(), /Current Algebra/);
  await page.getByTestId('button-class-actions').click();
  await page.getByTestId('button-resync-session').click();
  await waitUntil(() => resyncs.length === 1, 'Resync still uses the current session');
  assert.deepEqual(resyncs, [{ path: `/api/sessions/${live.id}/resync`, body: { acknowledgeOverlap: false } }]);
  assert.deepEqual(starts, [{ groupId: candidateId, expectedActiveSessionId: live.id }]);
  await start.click(); await review.waitFor();
  harness.setActiveSession({ ...live, id: 'abababab-abab-4bab-8bab-abababababab', groupId: candidateId, classNameSnapshot: 'Candidate Science' });
  await page.evaluate(async () => { const { queryClient } = await import('/src/lib/queryClient.js'); await queryClient.invalidateQueries({ queryKey: ['/api/sessions/active'] }); });
  await review.getByRole('button', { name: 'Review again', exact: true }).waitFor();
  assert.equal(await page.getByTestId('button-confirm-class-start-review').isDisabled(), true, 'a changed live session requires another review');
  await review.getByRole('button', { name: 'Cancel', exact: true }).click();
  await waitUntil(() => picker.evaluate(element => document.activeElement === element), 'a disabled action returns focus to its adjacent picker');
  await picker.selectOption(OWN_GROUP_ID);
  assert.equal(starts.length, 1, 'changing the candidate still sends no start request');
  await page.getByTestId('button-end-session').click();
  await page.getByTestId('button-confirm-end-class').click();
  await waitUntil(() => ends.length === 1, 'End uses the current owned session after the candidate changes');
  assert.deepEqual(ends, ['/api/classpilot/teaching-sessions/abababab-abab-4bab-8bab-abababababab/end']);
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('administrator Observe distinguishes loading and retryable errors from a confirmed empty list', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  const harness = await configureDashboard(page, { userRole: 'admin', aggregate: aggregateController(), activeSession: null, allSessions: [] });
  let releaseRead;
  const firstRead = new Promise(resolve => { releaseRead = resolve; });
  let failed = true;
  context.after(() => releaseRead());
  await page.route('**/api/classpilot/observable-activities', async route => {
    await firstRead;
    await route.fulfill(failed ? { status: 503, json: { error: 'Activities are unavailable' } } : { json: { activities: [] } });
  });
  await page.goto(`${baseURL}/classpilot`);
  const header = page.locator('[data-class-tools-navigation]');
  await header.getByText('Loading activities…', { exact: true }).waitFor();
  assert.equal(await header.getByTestId('select-admin-observe').count(), 0);
  releaseRead();
  await header.getByRole('alert').getByText('Activities could not refresh.', { exact: true }).waitFor();
  await header.getByText('Loading activities…', { exact: true }).waitFor({ state: 'hidden' });
  failed = false;
  await header.getByRole('button', { name: 'Retry activities', exact: true }).click();
  await header.getByText('Activities could not refresh.', { exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await header.getByTestId('select-admin-observe').count(), 0, 'a confirmed empty list has no disabled selector');
  assert.deepEqual(harness.commandPosts, []);
  assert.deepEqual(harness.pageErrors, []);
});

test('dashboard next class includes its school-local day when it is not today', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  await page.clock.install({ time: new Date('2026-09-15T13:11:30Z') });
  const harness = await configureDashboard(page, { userRole: 'teacher', aggregate: aggregateController(), activeSession: null,
    dashboardActivity: scheduledActivityResponse(null, { serverTime: '2026-09-15T13:11:30Z', next: {
      source: 'scheduled_class', name: 'Next Biology', startsAt: '2026-09-17T12:30:00Z', endsAt: '2026-09-17T13:00:00Z', status: 'upcoming',
    } }) });
  await page.goto(`${baseURL}/classpilot`);
  const bar = page.getByTestId('scheduled-class-banner');
  await bar.getByText(/Next Biology/).waitFor();
  const text = await bar.innerText();
  assert.match(text, /(Thu|Thursday|Sep(?:tember)? 17|9\/17)/, 'the next day is identified in school time');
  assert.match(text, /8:30\s*AM/i, 'the time uses America/New_York rather than UTC');
  assert.doesNotMatch(text, /12:30\s*PM/i);
  assert.deepEqual(harness.pageErrors, []);
});

test('licensed product sidebars follow the complete header and keep their first controls reachable', { timeout: 180_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const screenshotDirectory = path.join(APP_ROOT, 'node_modules', '.cache', 'sidebar-header-screenshots');
  mkdirSync(screenshotDirectory, { recursive: true });
  const variants = [
    { name: 'PassPilot', passPilot: true, goPilot: false },
    { name: 'GoPilot', passPilot: false, goPilot: true },
    { name: 'both products', passPilot: true, goPilot: true },
    { name: 'active class light', passPilot: true, goPilot: true, preset: 'halloween', mode: 'light' },
    { name: 'active class dark', passPilot: true, goPilot: true, preset: 'christmas', mode: 'dark' },
  ];
  for (const variant of variants) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.clock.install({ time: new Date('2026-09-15T13:11:30Z') });
    const live = variant.preset ? { ...teachingSession(), startTime: '2026-09-15T13:10:00Z', rosterSnapshotCompletedAt: '2026-09-15T13:10:00Z' } : null;
    const userRole = live ? 'teacher' : 'admin';
    const authentication = authResponse(userRole);
    authentication.licenses = { classPilot: true, passPilot: variant.passPilot, goPilot: variant.goPilot };
    const theme = { kind: 'preset', preset: variant.preset };
    if (live) await page.addInitScript(mode => {
      if (!localStorage.getItem('sp_theme')) localStorage.setItem('sp_theme', mode);
    }, variant.mode);
    const harness = await configureDashboard(page, {
      authentication, userRole, aggregate: aggregateController({ scoped: success(live
        ? [student({ lastSeenAt: '2026-09-15T13:11:30Z', realtimeObservedAt: '2026-09-15T13:11:30Z' })]
        : []) }),
      activeSession: live, allSessions: live ? [live] : [], acknowledgeSessionSubscriptions: Boolean(live),
      teacherPreferences: live ? { schoolId: SCHOOL_ID, revision: 1, dashboardTheme: theme, effectiveDashboardTheme: theme, dashboardThemesEnabled: true } : null,
    });
    const productWrites = [];
    await page.route('**/api/passpilot/**', async route => {
      const request = route.request(), url = new URL(request.url());
      if (request.method() !== 'GET') { productWrites.push({ path: url.pathname, method: request.method() }); return route.fulfill({ status: 500, json: { error: 'No product write is expected' } }); }
      if (url.pathname === '/api/passpilot/classes') return route.fulfill({ json: { source: 'classpilot_groups', classes: [
        { id: 'pass-class-a', name: 'Grade 5 Homeroom' }, { id: 'pass-class-b', name: 'Grade 6 Homeroom' },
      ] } });
      if (url.pathname === '/api/passpilot/kiosk/sessions/mine') return route.fulfill({ json: { sessions: [] } });
      if (url.pathname === '/api/passpilot/passes/active') return route.fulfill({ json: { classId: url.searchParams.get('classId'), passes: Array.from({ length: 5 }, (_, index) => ({
        id: `pass-${index}`, destination: 'Restroom', issuedAt: '2026-09-15T13:10:00Z', student: { firstName: 'Pass student', lastName: String(index + 1) },
      })) } });
      return route.fulfill({ status: 404, json: { error: 'Unexpected product read' } });
    });
    await page.route('**/api/gopilot/dismissal/sessions/**', async route => {
      const request = route.request(), url = new URL(request.url());
      if (request.method() !== 'GET') { productWrites.push({ path: url.pathname, method: request.method() }); return route.fulfill({ status: 500, json: { error: 'No product write is expected' } }); }
      if (url.pathname.endsWith('/active')) return route.fulfill({ json: { session: { id: 'dismissal-session', scheduledTime: '2026-09-15T13:30:00Z' } } });
      return route.fulfill({ json: { dismissed: 2, waiting: 4, called: 1, released: 3, held: 1, avg_wait_seconds: 120 } });
    });
    await page.goto(`${baseURL}/classpilot`);
    const navigation = page.locator('[data-class-tools-navigation]');
    const panel = page.getByTestId('classpilot-sidebar');
    const content = page.getByTestId('classpilot-sidebar-content');
    const toggle = page.getByTestId('button-classpilot-sidebar');
    await panel.waitFor();
    const waitForClass = async () => {
      await page.locator('html.' + variant.mode + ' [data-theme="' + variant.preset + '"]').waitFor();
      await page.getByTestId('card-student-' + STUDENT_ID).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('sp_theme')), variant.mode);
      await page.getByTestId('button-end-session').waitFor();
    };
    if (live) await waitForClass();
    const productHeading = content.getByRole('button', { name: variant.passPilot ? /^PassPilot/ : /^GoPilot/ });
    await productHeading.waitFor();
    if (variant.passPilot) {
      await page.getByLabel('Select PassPilot class').selectOption('pass-class-a');
      await content.getByText('Pass student 5', { exact: true }).waitFor();
      await content.getByRole('button', { name: 'Send to Kiosk' }).waitFor();
    }
    if (variant.goPilot) await content.getByText('Dismissed', { exact: true }).waitFor();
    const geometry = () => page.evaluate(() => ({
      navigation: document.querySelector('[data-class-tools-navigation]').getBoundingClientRect().toJSON(),
      panel: document.querySelector('[data-testid="classpilot-sidebar"]').getBoundingClientRect().toJSON(),
      toggle: document.querySelector('[data-testid="button-classpilot-sidebar"]').getBoundingClientRect().toJSON(),
      mainLeft: document.querySelector('main').getBoundingClientRect().left,
      viewportHeight: innerHeight,
    }));
    const hitTest = locator => locator.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return hit === element || element.contains(hit);
    });
    const assertClearance = async label => {
      try {
        await waitUntil(async () => {
          const layout = await geometry();
          return Math.abs(layout.panel.top - layout.navigation.bottom) <= 1
            && Math.abs(layout.toggle.top - layout.navigation.bottom - 16) <= 1;
        }, `${variant.name}/${label}: the panel and toggle follow the entire header`, 5_000);
      } catch (error) {
        error.message += `: ${JSON.stringify(await geometry())}`;
        await page.screenshot({ path: path.join(screenshotDirectory, 'sidebar-clearance-failure.png'), animations: 'disabled' });
        throw error;
      }
      const layout = await geometry();
      assert.equal(layout.panel.width, 320);
      assert.equal(layout.mainLeft, layout.panel.right, 'the class begins at the edge of the sidebar');
      assert.ok(Math.abs(layout.panel.bottom - layout.viewportHeight) <= 1, `${variant.name}/${label}: the panel ends at the viewport bottom`);
      assert.equal(await hitTest(toggle), true, `${variant.name}/${label}: the toggle is not covered`);
      assert.equal(await hitTest(productHeading), true, `${variant.name}/${label}: the first product heading is not covered`);
      if (variant.passPilot) assert.equal(await hitTest(page.getByLabel('Select PassPilot class')), true, `${variant.name}/${label}: the class picker is not covered`);
    };
    for (const width of [1024, 1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await assertClearance(`${width}px`);
      if (variant.name === 'PassPilot' && width === 1280) {
        await page.screenshot({ path: path.join(screenshotDirectory, 'passpilot-desktop.png'), animations: 'disabled' });
        await panel.screenshot({ path: path.join(screenshotDirectory, 'passpilot-sidebar.png'), animations: 'disabled' });
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    const originalHeight = (await navigation.boundingBox()).height;
    // A notice changes the complete header without a viewport resize.
    await navigation.evaluate(element => { element.style.paddingBottom = '80px'; });
    await waitUntil(async () => (await navigation.boundingBox()).height >= originalHeight + 79, 'The header grows before checking sidebar clearance');
    await assertClearance('notice shown without resize');
    if (variant.name === 'PassPilot') await page.screenshot({ path: path.join(screenshotDirectory, 'passpilot-taller-header.png'), animations: 'disabled' });
    await navigation.evaluate(element => { element.style.paddingBottom = ''; });
    await waitUntil(async () => Math.abs((await navigation.boundingBox()).height - originalHeight) < 1, 'The header shrinks after its notice clears');
    await assertClearance('notice cleared without resize');
    await page.evaluate(() => { document.body.style.minHeight = '2200px'; window.scrollTo(0, 500); });
    await waitUntil(() => navigation.evaluate(element => Math.abs(element.getBoundingClientRect().top) <= 1), 'The complete header stays sticky');
    await assertClearance('page scrolled');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.setViewportSize({ width: 1280, height: 340 });
    await assertClearance('short viewport');
    assert.equal(await content.evaluate(element => element.scrollHeight > element.clientHeight), true, 'Product content scrolls inside the remaining viewport');
    await content.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await waitUntil(() => content.evaluate(element => element.scrollTop > 0), 'The product sidebar can scroll to its lower content');
    assert.ok((await content.boundingBox()).y + (await content.boundingBox()).height <= 341);
    await content.evaluate(element => { element.scrollTop = 0; });
    await page.setViewportSize({ width: 1280, height: 900 });
    await toggle.focus(); await page.keyboard.press('Enter');
    await content.waitFor({ state: 'detached' });
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.getByLabel('Select PassPilot class').count(), 0, 'Collapsed mini views are unmounted');
    assert.equal(await panel.getByRole('button').count(), 0, 'A collapsed sidebar has no hidden product controls');
    if (live) {
      await page.reload();
      await waitForClass();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'the sidebar stays collapsed on reload');
      assert.equal(await content.count(), 0);
      assert.equal((await geometry()).mainLeft, 0, 'a collapsed sidebar reserves no width');
      await toggle.focus();
    }
    await page.keyboard.press('Space');
    await content.waitFor();
    await waitUntil(() => panel.evaluate(element => element.getBoundingClientRect().width === 320), 'The expanded panel finishes its width transition');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await toggle.getAttribute('aria-controls'), await panel.getAttribute('id'));
    await assertClearance('keyboard reopened');
    if (live) {
      await page.reload();
      await waitForClass();
      await content.getByText('Pass student 5', { exact: true }).waitFor();
      await content.getByText('Dismissed', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('Select PassPilot class').inputValue(), 'pass-class-a');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true', 'the sidebar stays expanded on reload');
      await assertClearance('active class after reload');
    }
    for (const viewport of [{ width: 1023, height: 900 }, { width: 960, height: 540 }]) {
      // 960 CSS pixels also models a 1920px desktop at real browser 200% zoom.
      await page.setViewportSize(viewport);
      await panel.waitFor({ state: 'hidden' }); await toggle.waitFor({ state: 'hidden' });
      assert.equal((await geometry()).mainLeft, 0, 'a narrow viewport reserves no sidebar width');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    assert.deepEqual(productWrites, [], 'Layout and collapse controls never create product activity');
    assert.deepEqual(harness.commandPosts, []);
    assert.deepEqual(harness.pageErrors, []);
    await page.close();
  }
});

test('Available current pages refresh while the WebSocket remains authenticated', { timeout: 60_000 }, async context => {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  const now = new Date('2026-08-25T13:02:00Z');
  await page.clock.setFixedTime(now);
  const harness = await configureDashboard(page, { aggregate: aggregateController(), transportProbe: true });
  let phase = 'stale';
  let availableReads = 0;
  await page.route('**/api/coverage/available-students', async route => {
    availableReads += 1;
    const observedAt = phase === 'stale' ? '2026-08-25T12:55:00Z' : now.toISOString();
    const rows = [STUDENT_ID, SIGNED_OUT_STUDENT_ID].map((studentId, index) => student({
      studentId, studentName: index ? 'Scheduled student' : 'Available student',
      supervisionState: 'available', supervisionContext: null, classes: [],
      lastSeenAt: observedAt, realtimeObservedAt: observedAt,
      activeTabTitle: `${phase} lesson ${index + 1}`,
      activeTabUrl: `https://lesson.example.edu/${phase}/${index + 1}`,
    }));
    await route.fulfill({ json: { students: [rows[0]], scheduledCoverageGroups: [{
      id: 'available-refresh-conflict', className: 'Scheduled science', teacherName: 'Scheduled teacher',
      students: [rows[1]],
    }] } });
  });
  await page.goto(`${baseURL}/classpilot`);
  await waitUntil(() => harness.websocketConnections.some(connection => connection.authenticationResponses > 0),
    'Available is tested with an authenticated live connection');
  await page.getByTestId('button-view-available-students').click();
  const availableCard = page.getByTestId(`card-available-student-${STUDENT_ID}`);
  const scheduledCard = page.getByTestId(`card-scheduled-coverage-student-${SIGNED_OUT_STUDENT_ID}`);
  await availableCard.getByText('Preview unavailable', { exact: true }).waitFor();
  await scheduledCard.getByText('Preview unavailable', { exact: true }).waitFor();
  phase = 'current';
  await availableCard.getByText('https://lesson.example.edu/current/1', { exact: true }).waitFor({ timeout: 12_500 });
  await scheduledCard.getByText('https://lesson.example.edu/current/2', { exact: true }).waitFor();
  assert.match(await availableCard.innerText(), /current lesson 1/);
  assert.match(await scheduledCard.innerText(), /current lesson 2/);
  assert.equal(await availableCard.getByText('Preview unavailable', { exact: true }).count(), 0);
  assert.equal(await scheduledCard.getByText('Preview unavailable', { exact: true }).count(), 0);

  await page.getByTestId('button-view-class-students').click();
  const readsAfterLeaving = availableReads;
  await page.waitForTimeout(10_500);
  assert.equal(availableReads, readsAfterLeaving, 'Available polling stops after leaving its view');
  assert.deepEqual(harness.commandPosts, [], 'Reviewing current pages never sends student commands');
  assert.deepEqual(harness.pageErrors, []);
});

const sizedPreview = width => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width * 9 / 16}"><rect width="100%" height="100%" fill="#15803d"/></svg>`)}`;

async function expandedDetailFixture(context, detailPreviewResponse) {
  const { browser, baseURL } = await assignedTestingBrowser(context);
  const page = await browser.newPage();
  const initialTime = new Date('2026-08-25T13:01:00Z');
  await page.clock.install({ time: initialTime });
  const row = student({ lastSeenAt: initialTime.toISOString(), realtimeObservedAt: initialTime.toISOString() });
  const aggregate = aggregateController({ scoped: success([row]) });
  const live = teachingSession();
  const harness = await configureDashboard(page, { aggregate, userRole: 'teacher', activeSession: live,
    allSessions: [live], acknowledgeSessionSubscriptions: true, detailPreviewResponse,
    screenshotTiles: { tiles: [{ studentId: STUDENT_ID, bindingVersion: 'v2:detail-preview-binding', screenshot: {
      screenshot: sizedPreview(640), timestamp: initialTime.toISOString(), bindingVersion: 'v2:detail-preview-binding', tabTitle: 'Standard preview',
    } }] },
  });
  await page.goto(`${baseURL}/classpilot`);
  await page.getByTestId(`screenshot-${STUDENT_ID}`).waitFor();
  await harness.authenticateWebSocket();
  const now = new Date(await page.evaluate(() => Date.now()) + 1000);
  await page.clock.pauseAt(now);
  return { page, harness, aggregate, row, now };
}

test('expanded detail preview requests only while open and visible without changing grid pixels', { timeout: 60_000 }, async context => {
  let detailReady = false;
  const { page, harness, now } = await expandedDetailFixture(context, body => ({ studentId: body.studentId,
    bindingVersion: 'detail-v1:detail-preview-binding', detailPreview: { leaseId: 'detail-viewer-lease', expiresInSeconds: 20, renewAfterSeconds: 10 },
    screenshot: detailReady ? { screenshot: sizedPreview(1280), timestamp: now.toISOString(), resolution: 'detail',
      bindingVersion: 'detail-v1:detail-preview-binding', tabTitle: 'Detailed preview' } : null,
  }));
  const detailReads = () => harness.detailPreviewRequests.filter(request => !request.pathname.endsWith('/release'));
  const releases = () => harness.detailPreviewRequests.filter(request => request.pathname.endsWith('/release'));
  assert.equal(detailReads().length, 0, 'grid-only browsing must never request a detail lease');
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  await page.getByTestId('expanded-screenshot-dialog').waitFor();
  await waitUntil(() => detailReads().length > 0, 'Opening the viewer requests the selected student detail lease');
  const first = detailReads()[0].body;
  assert.equal(first.studentId, STUDENT_ID);
  assert.equal(first.teachingSessionId, OWN_SESSION_ID);
  assert.equal(typeof first.viewerInstanceId, 'string');
  assert.equal(first.deviceId, undefined);
  assert.equal(first.studentIds, undefined);
  assert.equal(await page.getByTestId('expanded-screenshot-image').evaluate(image => image.naturalWidth), 640);
  assert.match(await page.getByTestId('expanded-screenshot-quality').textContent(), /Requesting higher-resolution.*standard preview/);
  await page.getByTestId('expanded-screenshot-zoom-100').click();
  detailReady = true;
  await page.clock.fastForward(5100);
  await page.waitForFunction(() => document.querySelector('[data-testid="expanded-screenshot-image"]')?.naturalWidth === 1280);
  assert.ok(detailReads().length >= 2, 'the active viewer renews and reads its detail lease');
  assert.ok(detailReads().every(request => request.body.viewerInstanceId === first.viewerInstanceId));
  assert.equal(await page.getByTestId('expanded-screenshot-image').evaluate(image => image.getBoundingClientRect().width), 1280);
  assert.equal(await page.getByTestId(`screenshot-${STUDENT_ID}`).evaluate(image => image.naturalWidth), 640,
    'detail bytes must never enter the lightweight grid cache');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await waitUntil(() => releases().length > 0, 'A hidden viewer releases its detail lease');
  await page.waitForFunction(() => document.querySelector('[data-testid="expanded-screenshot-image"]')?.naturalWidth !== 1280);
  const beforeHidden = detailReads().length;
  await page.clock.fastForward(11_000);
  assert.equal(detailReads().length, beforeHidden, 'hidden viewers cannot renew or request detail');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.runFor(100);
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).waitFor();
  if (await page.getByTestId('expanded-screenshot-dialog').count() === 0) {
    await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  }
  await waitUntil(() => detailReads().length > beforeHidden, 'The visible viewer starts a fresh detail lease');
  const releasesBeforeClose = releases().length;
  await page.keyboard.press('Escape');
  await page.getByTestId('expanded-screenshot-dialog').waitFor({ state: 'hidden' });
  await waitUntil(() => releases().length > releasesBeforeClose, 'Closing releases the selected detail lease');
  assert.deepEqual(harness.pageErrors, []);
});

test('expanded detail preview rejects late pixels after sign-out', { timeout: 60_000 }, async context => {
  let resolveDetail;
  const held = new Promise(resolve => { resolveDetail = resolve; });
  const { page, harness, aggregate, row, now } = await expandedDetailFixture(context, () => held);
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  await waitUntil(() => harness.detailPreviewRequests.length > 0, 'The detail request starts before sign-out');
  aggregate.setScopedResponse(success([student({ ...row, loginState: 'not_logged_in', isLoggedIn: false, realtimeRevision: 2 })]));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.clock.runFor(100);
  await page.getByTestId('expanded-screenshot-dialog').waitFor({ state: 'hidden' });
  resolveDetail({ studentId: STUDENT_ID, bindingVersion: 'detail-v1:detail-preview-binding', detailPreview: {
    leaseId: 'late-detail-viewer-lease', expiresInSeconds: 20, renewAfterSeconds: 10,
  }, screenshot: { screenshot: sizedPreview(1280), resolution: 'detail', timestamp: now.toISOString(), bindingVersion: 'detail-v1:detail-preview-binding' } });
  await page.waitForTimeout(100);
  assert.equal(await page.getByTestId('expanded-screenshot-image').count(), 0, 'a late response cannot reopen signed-out pixels');
  await waitUntil(() => harness.detailPreviewRequests.some(request => request.pathname.endsWith('/release') && request.body.leaseId === 'late-detail-viewer-lease'),
    'A first grant arriving after sign-out is released with its exact old viewer ID');
  assert.deepEqual(harness.pageErrors, []);
});

test('expanded detail preview retains a standard preview for a client without detail support', { timeout: 60_000 }, async context => {
  const { page, harness } = await expandedDetailFixture(context, body => ({ studentId: body.studentId,
    detailPreview: null, detailPreviewStatus: 'unsupported', screenshot: null }));
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  await page.getByTestId('expanded-screenshot-quality').filter({ hasText: 'not supported' }).waitFor();
  assert.equal(await page.getByTestId('expanded-screenshot-image').evaluate(image => image.naturalWidth), 640);
  const readCount = harness.detailPreviewRequests.length;
  await page.clock.fastForward(11_000);
  assert.equal(harness.detailPreviewRequests.length, readCount, 'a permanently unsupported client is not repeatedly requested');
  assert.deepEqual(harness.pageErrors, []);
});

test('expanded detail preview withholds mismatched bindings and expires detail during a refresh outage', { timeout: 60_000 }, async context => {
  let mode = 'mismatch';
  const { page, harness, now } = await expandedDetailFixture(context, body => mode === 'outage'
    ? { status: 503, body: { code: 'SCREENSHOT_DETAIL_STORE_UNAVAILABLE' } }
    : { studentId: body.studentId, bindingVersion: 'detail-v1:current', detailPreview: {
      leaseId: 'detail-expiry-lease', expiresInSeconds: 20, renewAfterSeconds: 10,
    }, screenshot: { screenshot: sizedPreview(1280), resolution: 'detail', timestamp: now.toISOString(),
      bindingVersion: mode === 'mismatch' ? 'detail-v1:previous' : 'detail-v1:current' } });
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  await waitUntil(() => harness.detailPreviewRequests.length > 0, 'Mismatched detail is requested');
  assert.equal(await page.getByTestId('expanded-screenshot-image').evaluate(image => image.naturalWidth), 640,
    'a dedicated detail prefix still requires the nested and outer binding versions to match');
  mode = 'valid';
  await page.clock.fastForward(5100);
  await page.waitForFunction(() => document.querySelector('[data-testid="expanded-screenshot-image"]')?.naturalWidth === 1280);
  mode = 'outage';
  await page.clock.fastForward(16_000);
  await page.waitForFunction(() => document.querySelector('[data-testid="expanded-screenshot-image"]')?.naturalWidth === 640);
  assert.match(await page.getByTestId('expanded-screenshot-quality').textContent(), /currently unavailable/);
  assert.deepEqual(harness.pageErrors, []);
});

test('expanded detail preview treats an older API unknown route as a standard-preview fallback', { timeout: 60_000 }, async context => {
  const { page, harness } = await expandedDetailFixture(context, () => ({ status: 404, body: { error: 'Not found' } }));
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  await page.getByTestId('expanded-screenshot-quality').filter({ hasText: 'not supported' }).waitFor();
  assert.equal(await page.getByTestId('expanded-screenshot-image').evaluate(image => image.naturalWidth), 640);
  const readCount = harness.detailPreviewRequests.length;
  await page.clock.fastForward(11_000);
  assert.equal(harness.detailPreviewRequests.length, readCount, 'unsupported detail routes are not polled');
  assert.deepEqual(harness.pageErrors, []);
});

test('expanded detail preview releases a delayed hidden generation without revoking its visible successor', { timeout: 60_000 }, async context => {
  let firstResolve;
  const firstResponse = new Promise(resolve => { firstResolve = resolve; });
  let reads = 0;
  const responseFor = async body => ({ studentId: body.studentId, bindingVersion: 'detail-v1:shared-binding',
    detailPreview: { leaseId: 'shared-detail-lease', expiresInSeconds: 20, renewAfterSeconds: 10 }, screenshot: {
      screenshot: sizedPreview(1280), resolution: 'detail', timestamp: await page.evaluate(() => Date.now()), bindingVersion: 'detail-v1:shared-binding',
    } });
  const { page, harness } = await expandedDetailFixture(context, body => ++reads === 1 ? firstResponse : responseFor(body));
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  await waitUntil(() => reads === 1, 'The first visible generation starts its grant');
  const firstViewer = harness.detailPreviewRequests[0].body.viewerInstanceId;
  for (const state of ['hidden', 'visible']) {
    await page.evaluate(state => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
    await page.clock.runFor(100);
  }
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).waitFor();
  if (await page.getByTestId('expanded-screenshot-dialog').count() === 0) {
    await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  }
  await waitUntil(() => reads >= 2, 'Returning starts a fresh viewer generation without waiting for the hidden grant');
  const secondViewer = harness.detailPreviewRequests.find(request => !request.pathname.endsWith('/release')
    && request.body.viewerInstanceId !== firstViewer)?.body.viewerInstanceId;
  assert.ok(secondViewer);
  await page.waitForFunction(() => document.querySelector('[data-testid="expanded-screenshot-image"]')?.naturalWidth === 1280);
  firstResolve(await responseFor({ studentId: STUDENT_ID }));
  await waitUntil(() => harness.detailPreviewRequests.some(request => request.pathname.endsWith('/release')
    && request.body.viewerInstanceId === firstViewer && request.body.leaseId === 'shared-detail-lease'),
  'The late first grant is released using its own viewer identity');
  assert.equal(harness.detailPreviewRequests.some(request => request.pathname.endsWith('/release')
    && request.body.viewerInstanceId === secondViewer), false, 'a delayed release must not target the current viewer');
  assert.equal(await page.getByTestId('expanded-screenshot-image').evaluate(image => image.naturalWidth), 1280);
  assert.deepEqual(harness.pageErrors, []);
});

test('expanded detail preview releases a renewed lease that commits after viewer close', { timeout: 60_000 }, async context => {
  let finishRenew;
  const renewed = new Promise(resolve => { finishRenew = resolve; });
  let reads = 0;
  const { page, harness, now } = await expandedDetailFixture(context, body => ++reads > 1 ? renewed : ({
    studentId: body.studentId, bindingVersion: 'detail-v1:renew-binding',
    detailPreview: { leaseId: 'known-detail-lease', expiresInSeconds: 20, renewAfterSeconds: 10 }, screenshot: {
      screenshot: sizedPreview(1280), resolution: 'detail', timestamp: now.toISOString(), bindingVersion: 'detail-v1:renew-binding',
    },
  }));
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="expanded-screenshot-image"]')?.naturalWidth === 1280);
  await page.clock.fastForward(5100);
  await waitUntil(() => reads === 2, 'A known lease renewal is in flight before close');
  const viewer = harness.detailPreviewRequests[0].body.viewerInstanceId;
  await page.keyboard.press('Escape');
  await page.getByTestId('expanded-screenshot-dialog').waitFor({ state: 'hidden' });
  await waitUntil(() => harness.detailPreviewRequests.some(request => request.pathname.endsWith('/release')
    && request.body.leaseId === 'known-detail-lease'), 'Close immediately releases the known lease');
  finishRenew({ studentId: STUDENT_ID, bindingVersion: 'detail-v1:renew-binding',
    detailPreview: { leaseId: 'post-close-renewed-lease', expiresInSeconds: 20, renewAfterSeconds: 10 }, screenshot: null });
  await waitUntil(() => harness.detailPreviewRequests.some(request => request.pathname.endsWith('/release')
    && request.body.viewerInstanceId === viewer && request.body.leaseId === 'post-close-renewed-lease'),
  'A grant that commits after close is cleaned up even if an earlier lease ID was known');
  assert.equal(await page.getByTestId('expanded-screenshot-image').count(), 0);
  assert.deepEqual(harness.pageErrors, []);
});

test('expanded detail preview recovers from a temporarily unavailable observation without reopening', { timeout: 60_000 }, async context => {
  let ready = false;
  const { page, harness, now } = await expandedDetailFixture(context, body => !ready ? ({
    studentId: body.studentId, detailPreview: null, detailPreviewStatus: 'unavailable', screenshot: null,
  }) : ({ studentId: body.studentId, bindingVersion: 'detail-v1:observation-ready',
    detailPreview: { leaseId: 'recovered-observation-detail-lease', expiresInSeconds: 20, renewAfterSeconds: 10 }, screenshot: {
      screenshot: sizedPreview(1280), resolution: 'detail', timestamp: now.toISOString(), bindingVersion: 'detail-v1:observation-ready',
    } }));
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  await page.waitForFunction(() => /currently unavailable|not supported/.test(
    document.querySelector('[data-testid="expanded-screenshot-quality"]')?.textContent || ''));
  assert.match(await page.getByTestId('expanded-screenshot-quality').textContent(), /currently unavailable/);
  assert.equal(await page.getByTestId('expanded-screenshot-image').evaluate(image => image.naturalWidth), 640);
  ready = true;
  await page.clock.fastForward(5100);
  await page.waitForFunction(() => document.querySelector('[data-testid="expanded-screenshot-image"]')?.naturalWidth === 1280);
  assert.equal(await page.getByTestId('expanded-screenshot-dialog').count(), 1);
  assert.deepEqual(harness.pageErrors, []);
});

test('expanded detail preview retries a timed-out grant with a fresh viewer and cleans up its late response', { timeout: 60_000 }, async context => {
  let finishFirst;
  const held = new Promise(resolve => { finishFirst = resolve; });
  context.after(() => finishFirst({ studentId: STUDENT_ID, detailPreview: null, screenshot: null }));
  let reads = 0;
  const responseFor = async (body, width = 1280) => ({ studentId: body.studentId,
    bindingVersion: 'detail-v1:timeout-binding', detailPreview: {
      leaseId: 'abcdefghijklmnopqrstuvwx12345678', expiresInSeconds: 20, renewAfterSeconds: 10,
    }, screenshot: { screenshot: sizedPreview(width), resolution: 'detail', timestamp: await page.evaluate(() => Date.now()),
      bindingVersion: 'detail-v1:timeout-binding' },
  });
  const { page, harness } = await expandedDetailFixture(context, body => ++reads === 1 ? held : responseFor(body));
  const grants = () => harness.detailPreviewRequests.filter(request => !request.pathname.endsWith('/release'));
  const releases = () => harness.detailPreviewRequests.filter(request => request.pathname.endsWith('/release'));
  await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
  await waitUntil(() => reads === 1, 'The initial detail grant starts');
  const firstViewer = grants()[0].body.viewerInstanceId;
  await page.clock.fastForward(8100);
  await page.getByTestId('expanded-screenshot-quality').filter({ hasText: 'currently unavailable' }).waitFor();
  assert.equal(await page.getByTestId('expanded-screenshot-image').evaluate(image => image.naturalWidth), 640);
  await page.clock.runFor(4000);
  assert.equal(reads, 1, 'timeout retries retain the five-second delay');
  await page.clock.runFor(1100);
  await waitUntil(() => reads >= 2, 'A visible detail preview must retry after a timeout without reopening', 5000);
  const nextViewer = grants()[1].body.viewerInstanceId;
  assert.notEqual(nextViewer, firstViewer, 'the outstanding grant must never share its successor viewer ID');
  await page.waitForFunction(() => document.querySelector('[data-testid="expanded-screenshot-image"]')?.naturalWidth === 1280);
  finishFirst(await responseFor({ studentId: STUDENT_ID }, 1920));
  await waitUntil(() => releases().some(request => request.body.viewerInstanceId === firstViewer
    && request.body.leaseId === 'abcdefghijklmnopqrstuvwx12345678'), 'Late cleanup targets the retired viewer');
  assert.equal(releases().some(request => request.body.viewerInstanceId === nextViewer), false,
    'a late grant cannot revoke its visible successor even when their binding lease is shared');
  assert.equal(await page.getByTestId('expanded-screenshot-image').evaluate(image => image.naturalWidth), 1280,
    'late pixels cannot replace the current detail frame');
  assert.deepEqual(harness.pageErrors, []);
});

for (const transition of ['close', 'hide']) {
  test(`expanded detail preview cancels a pending timeout retry on ${transition}`, { timeout: 60_000 }, async context => {
    let finishFirst;
    const held = new Promise(resolve => { finishFirst = resolve; });
    context.after(() => finishFirst({ studentId: STUDENT_ID, detailPreview: null, screenshot: null }));
    const { page, harness } = await expandedDetailFixture(context, () => held);
    const grants = () => harness.detailPreviewRequests.filter(request => !request.pathname.endsWith('/release'));
    await page.getByTestId(`screenshot-current-${STUDENT_ID}`).click();
    await waitUntil(() => grants().length === 1, 'The detail grant starts before its timeout');
    const retiredViewer = grants()[0].body.viewerInstanceId;
    await page.clock.fastForward(8100);
    await page.getByTestId('expanded-screenshot-quality').filter({ hasText: 'currently unavailable' }).waitFor();
    if (transition === 'close') {
      await page.keyboard.press('Escape');
      await page.getByTestId('expanded-screenshot-dialog').waitFor({ state: 'hidden' });
    } else {
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }
    await page.clock.runFor(6000);
    assert.equal(grants().length, 1, 'a retired or hidden viewer cannot start the scheduled retry');
    finishFirst({ studentId: STUDENT_ID, detailPreview: {
      leaseId: 'abcdefghijklmnopqrstuvwx12345678', expiresInSeconds: 20, renewAfterSeconds: 10,
    }, screenshot: null });
    await waitUntil(() => harness.detailPreviewRequests.some(request => request.pathname.endsWith('/release')
      && request.body.viewerInstanceId === retiredViewer), 'The retired request still releases a late lease');
    assert.deepEqual(harness.pageErrors, []);
  });
}

if (listOnly) console.log('DASHBOARD_TEST_INVENTORY ' + JSON.stringify({ registeredNames, selectedNames, partition }));
