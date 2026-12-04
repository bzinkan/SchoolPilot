import assert from 'node:assert/strict';
import test from 'node:test';
import { currentPageFocusTarget, deriveTileLockControl, exactTabPayload, exactTabCapability,
  exactTabPayloadForStudents, tabActionFeedback, tileFocusLifecycleObserved } from '../src/products/classpilot/lib/focusControls.js';
import * as focusControls from '../src/products/classpilot/lib/focusControls.js';
const row = (studentId = 'a', tabRef = 'opaque-a') => ({ studentId, tabRef, observedRevision: 7, acceptedCapabilities: ['scopedAuthorityChecksV1', 'focusTabV1'] });
const student = (extra = {}) => ({ studentId: 'a', activeTabUrl: 'https://lesson.example.test/page', screenLocked: false,
  acceptedCapabilities: { screenOnlyUnlockV1: true }, classroomState: { revision: 1, restrictions: { screenLock: { active: false }, focus: { active: false } } }, ...extra });
const focused = (extra = {}) => student({ screenLocked: true, classroomState: { revision: 2, restrictions: { screenLock: { active: true } } }, ...extra });


test('website Focus review groups the frozen student names by their latest visible website', () => {
  const snapshot = { ids: ['a', 'b', 'c', 'd'], names: ['Ada', 'Bo', 'Cy', 'Dee'] };
  const students = [
    student({ activeTabUrl: 'https://classroom.google.com/c/lesson?private=1', realtimeBinding: 'before' }),
    student({ studentId: 'b', activeTabUrl: 'https://nextgensms.optionc.com/grades' }),
    student({ studentId: 'c', activeTabUrl: 'https://clever.com/sso' }),
    student({ studentId: 'd', activeTabUrl: 'https://example.org/private' }),
    student({ studentId: 'other', activeTabUrl: 'https://unselected.org/' }),
  ];
  const read = rows => focusControls.reviewClassroomSites({
    snapshot, students: rows, isCurrent: value => value.studentId !== 'd',
  });
  assert.deepEqual(read(students).map(({ name, site }) => [name, site]), [
    ['Ada', 'Google Classroom'], ['Bo', 'OptionC'], ['Cy', 'Clever'], ['Dee', ''],
  ]);
  assert.doesNotMatch(JSON.stringify(read(students)), /private=1|unselected.org/);
  assert.notEqual(focusControls.classroomSiteReviewKey(read(students)),
    focusControls.classroomSiteReviewKey(read([{ ...students[0], realtimeBinding: 'after' }, ...students.slice(1)])));
});


test('focus exclusions narrow the frozen student audience without losing scope or names', () => {
  const snapshot = { ids: ['a', 'b', 'c'], names: ['Ada', 'Bo', 'Cy'], scopeKey: 'class-a', view: 'class', label: 'Selected students' };
  assert.deepEqual(focusControls.checkedRestrictionRecipients(snapshot, ['b', 'out-of-scope']),
    { ...snapshot, ids: ['a', 'c'], names: ['Ada', 'Cy'], label: '' });
  assert.deepEqual(focusControls.checkedRestrictionRecipients(snapshot, snapshot.ids).ids, []);
  assert.deepEqual(snapshot.ids, ['a', 'b', 'c']);
});

test('Flight Path preview distinguishes saved policies, student-specific Classroom work and off-path pages', () => {
  const path = { allowedDomains: ['classroom.google.com'], effectiveAllowedDomains: ['classroom.google.com', 'docs.google.com'],
    resources: [{ type: 'section', hostname: 'nasa.gov', pathPrefix: '/solar-system', includeSubdomains: false }] };
  const snapshot = { ids: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], names: ['Ada', 'Bo', 'Cy', 'Dee', 'Eli', 'Flo', 'Gio', 'Hal'] };
  const students = [
    student({ activeTabUrl: 'https://docs.google.com/document/d/student-work/edit' }),
    student({ studentId: 'b', activeTabUrl: 'https://optionc.com/grades?private=value' }),
    student({ studentId: 'c', activeTabUrl: 'https://reading.example.test/student-work' }),
    student({ studentId: 'd', activeTabUrl: 'https://nasa.gov/solar-system/planets' }),
    student({ studentId: 'e', activeTabUrl: 'https://nasa.gov/solar-system-lookalike' }),
    student({ studentId: 'f', activeTabUrl: 'https://clever.com/login' }),
    student({ studentId: 'g', activeTabUrl: 'https://youtu.be/dQw4w9WgXcQ' }),
    student({ studentId: 'h', activeTabUrl: 'https://youtube.com/watch?v=9bZkp7q19f0' }),
  ];
  const params = { snapshot, students, path, isCurrent: row => row.studentId !== 'f', classroomReviewRequired: true,
    classroomReview: { scopes: [
      { type: 'website', hostname: 'reading.example.test' },
      { type: 'resource', hostname: 'youtube.com', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    ] } };
  const reviewed = focusControls.reviewFlightPathSites(params);
  assert.deepEqual(reviewed.map(({ elsewhere, accessUnverified }) => [elsewhere, accessUnverified]), [
    [false, false], [true, false], [false, true], [false, false], [true, false], [false, false],
    [false, true], [true, false],
  ]);
  assert.doesNotMatch(JSON.stringify(reviewed), /private=value|student-work/);
  assert.equal(focusControls.reviewFlightPathSites({ ...params, classroomReview: null })[1].accessUnverified, true);
  assert.equal(focusControls.flightPathStartingUrl(path), 'https://classroom.google.com/');
  assert.equal(focusControls.flightPathStartingUrl({ resources: path.resources }), 'https://nasa.gov/solar-system');
  assert.equal(focusControls.flightPathStartingUrl({ allowedDomains: ['https://www.Example.org/work'] }), 'https://example.org/');
});

test('current website review changes only when a checked student’s website changes', () => {
  const rows = [{ studentId: 'a', hostname: 'classroom.google.com', current: true },
    { studentId: 'b', hostname: 'clever.com', current: true }];
  const updated = [rows[0], { ...rows[1], hostname: 'optionc.com' }];
  assert.equal(focusControls.classroomSiteReviewKey(rows, ['a']), focusControls.classroomSiteReviewKey(updated, ['a']));
  assert.notEqual(focusControls.classroomSiteReviewKey(rows, ['a', 'b']), focusControls.classroomSiteReviewKey(updated, ['a', 'b']));
});

test('Focus destination preview recognizes website matches and labels actual sign-in state', () => {
  const snapshot = { ids: ['a', 'b', 'c'], names: ['Ada', 'Bo', 'Cy'] };
  const rows = focusControls.reviewClassroomSites({
    snapshot, students: [
      student({ activeTabUrl: 'https://classroom.google.com/c/assignment' }),
      student({ studentId: 'b', activeTabUrl: 'https://clever.com/login' }),
      student({ studentId: 'c', activeTabUrl: 'https://classroom.google.com.other.example/' }),
    ], destination: 'https://www.classroom.google.com/', isCurrent: () => true, isSigningIn: value => value.studentId === 'b',
  });
  assert.deepEqual(rows.map(({ site, elsewhere, signingIn }) => [site, elsewhere, signingIn]), [
    ['Google Classroom', false, false], ['Clever', true, true], ['classroom.google.com.other.example', true, false],
  ]);
});

test('Focus tools explain explicit checkbox selection without changing tile preview behavior', () => {
  const { focusSelectionHint } = focusControls;
  assert.equal(typeof focusSelectionHint, 'function');
  assert.equal(focusSelectionHint(0), 'Select students using their checkboxes for Set Focus or Stop Focus. Clicking a tile opens its preview.');
  assert.equal(focusSelectionHint(1), 'Focus tools target 1 selected student.');
  assert.equal(focusSelectionHint(2), 'Focus tools target 2 selected students.');
  assert.equal(focusSelectionHint(2, 'Reconnect the selected browsers.'), 'Focus tools target 2 selected students. Reconnect the selected browsers.');
});

test('Bring Forward retains exact opaque identity, revisions and negotiated capabilities', () => {
  const payload = exactTabPayload([row('a'), row('b', 'opaque-b')]);
  assert.deepEqual(payload, { tabTargets: [{ studentId: 'a', tabRef: 'opaque-a', observedRevision: 7 }, { studentId: 'b', tabRef: 'opaque-b', observedRevision: 7 }] });
  for (const value of [{ ...row(), acceptedCapabilities: [], extensionCapabilities: ['focusTabV1', 'scopedAuthorityChecksV1'] },
    { ...row(), tabRef: '' }, { ...row(), observedRevision: 0 }]) {
    assert.equal(exactTabCapability(value).enabled, false); assert.throws(() => exactTabPayload([value]));
  }
  assert.throws(() => exactTabPayload([row(), row()])); assert.throws(() => exactTabPayload([]));
  assert.deepEqual(exactTabPayloadForStudents(payload, ['b']), { tabTargets: [payload.tabTargets[1]] });
  for (const ids of [[], ['c'], ['a', 'a']]) assert.throws(() => exactTabPayloadForStudents(payload, ids));
  assert.match(exactTabCapability({ ...row(), acceptedCapabilities: [] }).reason, /^Bring Forward/);
});
test('website Focus uses CURRENT_URL without exact-tab capability or opaque identity', () => {
  const current = student({ activeTabRef: null, tabSnapshotRevision: null, acceptedCapabilities: {} });
  assert.deepEqual(currentPageFocusTarget(current), { enabled: true, reason: '', payload: { url: 'CURRENT_URL' } });
  const control = deriveTileLockControl(current);
  assert.equal(control.action, 'focus-current-page'); assert.equal(control.disabled, false);
  assert.equal(control.label, 'Focus current website'); assert.equal(control.locked, false);
  assert.match(control.description, /Other pages on that website remain available/);
});
test('website shortcut refuses unsafe pages, stale telemetry and unavailable authority', () => {
  for (const activeTabUrl of ['', null, 'chrome://settings', 'about:blank', 'https://person:secret@example.test/'])
    assert.equal(deriveTileLockControl(student({ activeTabUrl })).disabled, true);
  assert.equal(currentPageFocusTarget(student({ studentId: '' })).enabled, false);
  for (const options of [{ focusTelemetryCurrent: false }, { canSetFocus: false }, { actionsDisabled: true }])
    assert.equal(deriveTileLockControl(student(), options).disabled, true);
});
test('one Stop Focus releases website or lingering legacy state with no second menu', () => {
  const active = deriveTileLockControl(focused());
  assert.equal(active.action, 'stop-focus'); assert.equal(active.statusLabel, 'Focus confirmed');
  for (const legacy of [student({ focus: { state: 'active' } }), student({ focus: { state: 'suspended' } }),
    student({ classroomState: { revision: 1, restrictions: { focus: { active: true } } } })]) {
    const control = deriveTileLockControl(legacy, { focusTelemetryCurrent: false, canSetFocus: false });
    assert.equal(control.action, 'stop-focus'); assert.equal(control.disabled, false);
    assert.equal(control.statusLabel, 'Focus cleanup available');
  }
});
test('Stop Focus retains capability and authority gates while current telemetry is unavailable', () => {
  assert.equal(deriveTileLockControl(focused(), { focusTelemetryCurrent: false }).disabled, false);
  assert.equal(deriveTileLockControl(focused({ acceptedCapabilities: {} })).disabled, true);
  assert.equal(deriveTileLockControl(focused(), { canStopFocus: false }).disabled, true);
  assert.equal(deriveTileLockControl(focused(), { actionsDisabled: true }).disabled, true);
  assert.equal(deriveTileLockControl(focused({ acceptedCapabilities: [], capabilities: { screenOnlyUnlockV1: true } })).disabled, false);
});
test('saved Focus requests and transient browser Focus remain distinct', () => {
  assert.equal(deriveTileLockControl(focused({ screenLocked: false })).statusLabel, 'Focus requested; awaiting confirmation');
  assert.equal(deriveTileLockControl(student({ screenLocked: true })).statusLabel, 'Focus confirmed');
});
test('accepted tile start stays clearable until a newer authoritative lifecycle snapshot arrives', () => {
  const operation = { action: 'focus-current-page', focusControlRevision: 1, awaitingFocusLifecycle: true, pending: false,
    outcomes: { focus: { status: 'completed', commandType: 'lock-screen' } } };
  const pending = deriveTileLockControl(student(), { lockOperation: operation });
  assert.equal(pending.locked, true); assert.equal(pending.action, 'stop-focus');
  assert.equal(pending.statusLabel, 'Focus requested; awaiting confirmation');
  assert.equal(tileFocusLifecycleObserved(student(), operation), false);
  assert.equal(tileFocusLifecycleObserved(focused(), operation), true);
  assert.equal(deriveTileLockControl(focused(), { lockOperation: operation }).statusLabel, 'Focus confirmed');
  const cleared = student({ classroomState: { revision: 3, restrictions: { screenLock: { active: false } } } });
  assert.equal(tileFocusLifecycleObserved(cleared, operation), true);
  assert.equal(deriveTileLockControl(cleared, { lockOperation: operation }).locked, false);
});
test('failed starts and obsolete stop acknowledgements cannot invent enforcement or erase newer Focus', () => {
  const failed = { action: 'focus-current-page', awaitingFocusLifecycle: true, outcomes: { focus: { status: 'failed' } } };
  assert.equal(deriveTileLockControl(student(), { lockOperation: failed }).locked, false);
  assert.equal(deriveTileLockControl(student(), { lockOperation: failed }).warning, true);
  assert.equal(deriveTileLockControl(student(), { lockOperation: { pending: true, action: 'focus-current-page' } }).disabled, true);
  const oldStop = { action: 'stop-focus', focusControlRevision: 1, outcomes: { focus: { status: 'completed', commandType: 'unlock-screen' } } };
  assert.equal(deriveTileLockControl(focused(), { lockOperation: oldStop }).locked, true);
  assert.equal(deriveTileLockControl(student({ classroomState: { revision: 3, restrictions: { screenLock: { active: false } } } }), { lockOperation: oldStop }).locked, false);
});
test('transient current-page Focus confirms at the same policy revision and rejects old inactive telemetry', () => {
  const observedAt = Date.now() - 10_000;
  const initial = student({ realtimeObservedAt: observedAt });
  const operation = { action: 'focus-current-page', focusControlRevision: 1, focusObservedAt: observedAt,
    awaitingFocusLifecycle: true, pending: false,
    outcomes: { focus: { status: 'completed', commandType: 'lock-screen', commandId: 'exact-start', result: { currentPage: true } } } };
  assert.equal(tileFocusLifecycleObserved(initial, operation), false);
  assert.equal(deriveTileLockControl(initial, { lockOperation: operation }).statusLabel, 'Focus requested; awaiting confirmation');
  const newerInactive = { ...initial, realtimeObservedAt: observedAt + 1000 };
  assert.equal(tileFocusLifecycleObserved(newerInactive, operation), false, 'inactive telemetry alone cannot erase an accepted transient start');
  const active = { ...initial, screenLocked: true, realtimeObservedAt: observedAt + 2000 };
  assert.equal(tileFocusLifecycleObserved(active, operation), true);
  assert.equal(tileFocusLifecycleObserved(active, operation, false), false, 'stale monitoring is not convergence evidence');
  assert.equal(deriveTileLockControl(active, { lockOperation: operation }).statusLabel, 'Focus confirmed');
  assert.equal(deriveTileLockControl(active, { lockOperation: operation }).pending, false);
  assert.equal(tileFocusLifecycleObserved(active, { ...operation, outcomes: { focus: { status: 'received' } } }), false);
  const confirmed = { ...operation, awaitingFocusLifecycle: false, focusConfirmedObservedAt: observedAt + 2000 };
  assert.equal(deriveTileLockControl(initial, { lockOperation: confirmed }).locked, true, 'an older inactive row cannot undo observed Focus');
  assert.equal(deriveTileLockControl({ ...initial, realtimeObservedAt: observedAt + 3000 }, { lockOperation: confirmed }).locked, false);
});
test('a transient Stop needs fresh release telemetry and never clears a newer Focus', () => {
  const observedAt = Date.now() - 10_000;
  const operation = { action: 'stop-focus', focusControlRevision: 1, focusObservedAt: observedAt,
    outcomes: { focus: { status: 'completed', commandType: 'unlock-screen', commandId: 'exact-stop' } } };
  const inactive = student({ realtimeObservedAt: observedAt });
  assert.equal(deriveTileLockControl(inactive, { lockOperation: operation }).statusLabel, 'Stopping Focus; awaiting confirmation');
  assert.equal(deriveTileLockControl({ ...inactive, realtimeObservedAt: observedAt + 1000 }, { lockOperation: operation }).locked, false);
  const newerFocus = focused({ realtimeObservedAt: observedAt + 2000 });
  assert.equal(deriveTileLockControl(newerFocus, { lockOperation: operation }).statusLabel, 'Focus confirmed');
});
test('Bring Forward feedback keeps received pending until completed', () => {
  assert.match(tabActionFeedback({ targets: [{ status: 'received' }] }).title, /awaiting confirmation/);
  assert.match(tabActionFeedback({ targets: [{ status: 'completed' }] }).title, /device confirmation received/);
  assert.equal(tabActionFeedback({ targets: [{ status: 'failed' }] }).variant, 'destructive');
});
