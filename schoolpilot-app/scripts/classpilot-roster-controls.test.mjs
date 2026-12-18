import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  assertSearchAudience, classSearchAudience, rosterStatus, savedRestrictionCounts, sortRosterByStatus,
} from '../src/products/classpilot/lib/rosterControls.js';
import {
  classToolsRecipientLabel, planRecipientSend, resolveCommandTargets, snapshotCommandRecipients,
} from '../src/products/classpilot/lib/dashboardCommandContext.js';
import { broadcastButtonLabel } from '../src/products/classpilot/lib/chatRoster.js';
import { projectWindowsBrowserStudent } from '../src/products/classpilot/lib/windowsBrowsers.js';
import { deriveStudentMonitoringDisplay } from '../src/products/classpilot/lib/studentMonitoringDisplay.js';

const roster = ['a', 'b', 'c', 'd'].map(studentId => ({ studentId, studentName: studentId.toUpperCase() }));
const audience = overrides => classSearchAudience({
  view: 'class', query: 'A', displayedQuery: 'a', roster, shown: roster.slice(0, 1),
  selected: new Set(), signOutOnly: new Set(), ...overrides,
});

test('each card brings matching rows first without filtering or replacing command targets', () => {
  const states = new Map([['a', 'signed_out'], ['b', 'online'], ['c', 'idle'], ['d', 'online']]);
  for (const [sort, ids] of [['online', 'bdac'], ['idle', 'cabd'], ['signed_out', 'abcd'], ['off-task', 'dabc']]) {
    const sorted = sortRosterByStatus(roster, sort, states, student => student.studentId === 'd');
    assert.equal(sorted.map(student => student.studentId).join(''), ids);
    assert.deepEqual(sorted.map(student => roster.includes(student)), [true, true, true, true]);
    assert.equal(sortRosterByStatus(roster, null, states), roster);
    assert.equal(roster.map(student => student.studentId).join(''), 'abcd');
  }
  assert.deepEqual(sortRosterByStatus(roster.slice(1), 'signed_out', states), roster.slice(1));
});

test('a pending or failed browser lookup keeps 50 of 100 students unknown until their status is confirmed', () => {
  const now = Date.now();
  const rows = Array.from({ length: 100 }, (_, i) => ({
    studentId: String(i), isLoggedIn: i !== 1, loginState: i === 1 ? 'not_logged_in' : 'logged_in',
    lastSeenAt: new Date(now).toISOString(), activityState: i === 2 ? 'idle' : 'active',
  }));
  const totals = entry => {
    const counts = {};
    for (const [index, row] of rows.entries()) {
      const projected = projectWindowsBrowserStudent(row, index >= 50 ? entry : null);
      const display = deriveStudentMonitoringDisplay(projected, now);
      const kind = rosterStatus(projected, display);
      if (entry?.pending && index >= 50) {
        assert.equal(projected.isLoggedIn, false);
        assert.equal(display.telemetryCurrent, false);
      }
      counts[kind] = (counts[kind] || 0) + 1;
    }
    return counts;
  };
  for (const unavailable of [false, true]) {
    assert.deepEqual(totals({ pending: true, unavailable }), {
      online: 48, signed_out: 1, idle: 1, updates_unavailable: 50,
    });
  }
  assert.deepEqual(totals(null), { online: 98, signed_out: 1, idle: 1 });
});

test('narrowed class searches stop implicit sends, including no matches and deferred searches', () => {
  for (const input of [{}, { shown: [] }, { displayedQuery: '', shown: roster }, { query: '' }]) {
    const search = audience(input);
    assert.equal(search.needsChoice, true);
    for (const type of ['open-tab', 'remove-block-list', 'teacher-message', 'timer', 'poll', 'attention-mode']) {
      assert.throws(() => assertSearchAudience(search, null, type, {}), /search results|students shown/);
      assert.throws(() => assertSearchAudience(search, [], type, {}));
    }
    assert.doesNotThrow(() => assertSearchAudience(search, ['a'], 'open-tab', {}));
  }
  assert.equal(audience({ query: '', displayedQuery: '', shown: roster }).needsChoice, false);
  assert.equal(audience({ shown: roster }).needsChoice, false);
  assert.equal(audience({ selectionLost: true }).needsChoice, false, 'lost selection keeps its stricter refusal');
  assert.equal(audience({ signOutOnly: new Set(['c']) }).needsChoice, false);
  assert.equal(audience({ selected: new Set(['b', 'd']) }).hidden, 2);
  const selected = audience({ selected: new Set(['a']) });
  assert.equal(selected.needsChoice, false);
  assert.equal(selected.hidden, 0);
});

test('search keeps subgroup, supervision and read-only boundaries intact', () => {
  for (const input of [{ view: 'claimed' }, { view: 'available' }, { room: true }, { observing: true }]) {
    assert.equal(audience(input).needsChoice, false);
  }
  const group = new Set(['a', 'b']);
  const narrowed = audience({ group });
  assert.equal(narrowed.total, 2);
  assert.throws(() => assertSearchAudience(narrowed, null, 'remove-flight-path', {}), /whole group/);
  assert.equal(audience({ group, shown: roster.slice(0, 2) }).needsChoice, false);
  const cleared = audience({ group, shown: roster.slice(0, 2), query: '', displayedQuery: '' });
  assert.doesNotThrow(() => assertSearchAudience(cleared, null, 'open-tab', {}));
  const resolved = resolveCommandTargets({ mode: 'owned-class', sessionStudents: roster, selectedSubgroupId: 'one', subgroupStudentIds: [...group] });
  assert.deepEqual(resolved.targetStudentIds, ['a', 'b']);
  assert.equal(resolved.targetScope, 'subgroup');
});

test('already-targeted recipients and the original audience of running tools survive a changed search', () => {
  const search = audience({});
  for (const [type, payload] of [
    ['attention-mode', { active: false }], ['timer', { action: 'stop' }],
    ['lesson-activity', { action: 'end' }], ['poll', { action: 'close' }],
  ]) assert.doesNotThrow(() => assertSearchAudience(search, null, type, payload));
  const target = resolveCommandTargets({ mode: 'owned-class', sessionStudents: roster, selectedStudentIds: ['b', 'd'] });
  const snapshot = snapshotCommandRecipients({ target, students: roster });
  const plan = planRecipientSend({ snapshot, commandableIds: ['a', 'b', 'd'] });
  assert.deepEqual(plan.studentIds, ['b', 'd']);
  assert.doesNotThrow(() => assertSearchAudience(search, plan.studentIds, 'teacher-message', {}));
  assert.deepEqual(planRecipientSend({ snapshot, commandableIds: ['a', 'd'] }).confirmIds, ['d']);
});

test('the tools panel and broadcast button agree when search needs an explicit choice', () => {
  assert.match(classToolsRecipientLabel({ searchChoiceRequired: true, classCount: 30 }), /choose recipients/);
  assert.match(broadcastButtonLabel({ searchChoiceRequired: true }), /Choose recipients/);
  assert.match(classToolsRecipientLabel({ searchChoiceRequired: true, selectedCount: 1 }), /1 selected/);
  assert.match(broadcastButtonLabel({ searchChoiceRequired: true, selectionLost: true }), /Selection cleared/);
});

test('control counts deduplicate students and exclude expired, ambiguous and unrelated classes', () => {
  const restrictions = { screenLock: { active: true }, focus: { active: true }, attentionMode: { active: true },
    flightPath: { active: true }, blockList: { active: true }, tabLimit: 3 };
  const authority = { teachingSessionId: 'science' };
  const student = (id, state = {}, flags = {}) => ({ studentId: id, classroomState: { ...authority, restrictions, ...state }, ...flags });
  const counts = savedRestrictionCounts([
    student('a'), student('a'), student('b', { teachingSessionId: 'english' }),
    student('c', { hardExpiresAt: new Date(100).toISOString() }), student('d', {}, { windowsDiscoveryPending: true }),
    student('e', {}, { windowsBrowserMode: true }), student('f', { supervisionContextId: 'other' }),
  ], authority, 200);
  assert.deepEqual(counts, { focus: 1, attention: 1, flightPath: 1, blockList: 1, tabs: 1, unknown: 5 });
  const scheduled = student('g', { teachingSessionId: null, supervisionContextId: 'coverage' });
  assert.equal(savedRestrictionCounts([scheduled], { supervisionContextId: 'coverage' }, 200).focus, 1);
});

test('restriction summaries name only a shared known setting across students', () => {
  const authority = { teachingSessionId: 'lab' };
  const student = (studentId, name) => ({ studentId, classroomState: { ...authority, restrictions: {
    flightPath: { active: true, name }, blockList: { active: true, name: 'Games' },
  } } });
  for (const name of ['Research', 'Reading', undefined]) {
    const counts = savedRestrictionCounts([student('a', 'Research'), student('b', name)], authority, 200);
    assert.equal(counts.flightPathName, name === 'Research' ? name : undefined);
    assert.equal(counts.blockListName, 'Games');
    assert.equal(counts.flightPath, 2);
  }
});

test('the dashboard guards the shared command resolver and retains the visible controls in their original order', () => {
  const source = readFileSync(new URL('../src/products/classpilot/pages/Dashboard.jsx', import.meta.url), 'utf8');
  const target = source.slice(source.indexOf('const resolveActiveCommandTarget ='), source.indexOf('const getActiveCommandStudents ='));
  assert.match(target, /assertSearchAudience\(rosterSearch, overrideStudentIds, commandType, commandPayload\);\s*const target = resolveCommandTargets/);
  let position = -1;
  for (const testId of ['input-search-students', 'select-subgroup-filter', 'badge-selection-count', 'button-open-tab',
    'button-tabs', 'button-lock-screen', 'button-unlock-screen', 'button-apply-flight-path', 'button-apply-block-list', 'button-sign-out-students']) {
    const next = source.indexOf('data-testid="' + testId + '"');
    assert.ok(next > position, testId);
    position = next;
  }
});
