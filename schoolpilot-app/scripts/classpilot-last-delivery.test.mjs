import test from 'node:test';
import assert from 'node:assert/strict';
import { currentDeliveryRows, deliverySummary, matchesDeliveryUpdate, recordDelivery, retryGroups, retryRequest }
  from '../src/products/classpilot/lib/lastDelivery.js';
import { applyTransientCommandUpdate, trackTransientCommandResponse } from '../src/products/classpilot/lib/commandDeliveryTruth.js';
import { maskedStudent, orderedStudents, roomOptions } from '../src/products/classpilot/lib/rosterProjection.js';

const original = { id: 'control-1', teachingSessionId: 'lesson', commandType: 'apply-flight-path', targets: [
  { studentId: 'A', status: 'completed' },
  { studentId: 'B', status: 'failed', retryEligible: true },
  { studentId: 'C', status: 'sent' },
  { studentId: 'D', status: 'received' },
  { studentId: 'E', status: 'failed' },
] };
const receipt = recordDelivery({ command: original, studentNames: { B: 'Sam' } }, original.commandType, 'class');
test('last action reports every outcome and retries only explicit eligible failures for the original class', () => {
  const rows = currentDeliveryRows(receipt, new Map());
  assert.equal(rows[1].name, 'Sam');
  assert.equal(deliverySummary(rows), '1 confirmed · 2 failed · 1 pending · 1 received');
  const [group] = retryGroups(receipt, rows);
  assert.deepEqual(retryRequest(group), { path: '/classpilot/commands/control-1/retry',
    body: { teachingSessionId: 'lesson', targetScope: 'students', targetStudentIds: ['B'] } });
  assert.deepEqual(retryGroups({ ...receipt, policy: 'transient_action' }, rows), []);
  assert.deepEqual(retryGroups(receipt, rows.map(r => ({ ...r, status: 'completed' }))), []);
  assert.deepEqual(retryGroups(receipt, rows.map(r => ({ ...r, sourceRef: 'edge' }))), []);
  assert.throws(() => retryRequest({ command: original, ids: [] }));
});
test('an early acknowledgement supersedes HTTP results and invalidates the retry confirmation', () => {
  const update = { command: { ...original, targets: original.targets.map(t => ({ ...t, status: 'completed' })) } };
  const observed = applyTransientCommandUpdate(trackTransientCommandResponse(new Map(), update), update);
  const entries = trackTransientCommandResponse(observed, { command: original });
  const rows = currentDeliveryRows(receipt, entries);
  assert.equal(deliverySummary(rows), '5 confirmed');
  assert.deepEqual(retryGroups(receipt, rows), []);
  assert.equal(matchesDeliveryUpdate(receipt, original, update.command), true);
  assert.equal(matchesDeliveryUpdate(receipt, original, { ...original, teachingSessionId: 'different' }), false);
  assert.equal(matchesDeliveryUpdate(receipt, original, { ...original, targets: [] }), false);
  assert.equal(matchesDeliveryUpdate(receipt, original, { ...original, id: 'different' }), false);
});
test('older progress cannot undo acknowledgements while other students finish', () => {
  const old = trackTransientCommandResponse(new Map(), { command: original });
  const targets = original.targets.map((row, index) => ({ ...row, status: index === 2 ? 'completed' : 'sent' }));
  const next = applyTransientCommandUpdate(old, { command: { ...original, targets }, summary: { completed: 1 } });
  assert.equal(deliverySummary(currentDeliveryRows(receipt, next)), '2 confirmed · 2 failed · 1 received');
  assert.equal(next.get(original.id).summary.completed, 2);
  assert.equal(next.get(original.id).summary.failed, 2);
  assert.equal(old.get(original.id).command.targets[2].status, 'sent');
});
test('a Stop Focus acknowledgement for a superseded control is not a confirmed removal', () => {
  const command = { ...original, commandType: 'unlock-screen',
    targets: [{ studentId: 'a', status: 'completed', result: { outcome: 'superseded' } }] };
  const action = recordDelivery({ command }, 'unlock-screen', 'lesson');
  assert.equal(deliverySummary(currentDeliveryRows(action, new Map())), '1 not applied');
});

test('mixed batches retain rejected groups and exact browsers without widening to another source', () => {
  const failedGroup = { studentId: 'X', requestFailed: true, errorMessage: 'Unavailable', status: 'failed' };
  const targets = ['edge', 'chrome'].map(sourceRef => ({ studentId: 'A', sourceRef, bindingRevision: 1, status: 'sent' }));
  const windows = { id: 'windows', transport: 'windows', supervisionContextId: 'room', targets };
  const data = recordDelivery({ commands: [windows], command: { targets: [failedGroup, ...targets] } }, 'open-tab', 'room');
  const newer = { ...targets[0], status: 'completed' };
  const lost = { ...targets[1], bindingRevision: 2, status: 'failed' };
  const rows = currentDeliveryRows(data, new Map([['windows', { command: { targets: [newer, lost] } }]]));
  assert.equal(deliverySummary(rows), '1 request failed · 1 confirmed · 1 pending');
  assert.equal(matchesDeliveryUpdate(data, windows, { ...windows, targets: [newer, lost] }), false);
  assert.deepEqual(retryGroups(data, rows), []);
});
test('room, group and search filters preserve the original objects and last-name order', () => {
  const a = { studentId: 'A', studentName: 'Mina Wells', classId: '1', gradeLevel: '10' };
  const b = { studentId: 'B', studentName: 'Ian Davis', classes: [{ id: '1', name: 'Math' }], gradeLevel: '9' };
  const source = [a, b];
  assert.equal(orderedStudents(source, '')[0], b);
  assert.equal(orderedStudents(source, 'well', new Set(['A']))[0], a);
  assert.deepEqual(orderedStudents(source, '', new Set(['A']), '9'), []);
  assert.deepEqual(orderedStudents(source, '', null, '9', '1'), [b]);
  assert.deepEqual(roomOptions(source), { roomGrades: ['9', '10'], roomClasses: [{ id: '1', name: 'Math' }] });
  assert.equal(source[0], a);
});
test('an unrelated change retains the masked tile and never exposes monitoring fields', () => {
  const student = { studentId: 'a', studentName: 'A', activeTabUrl: 'private', screenshot: 'private', supervisionState: 'temporary_coverage' };
  const first = maskedStudent(student);
  assert.equal(maskedStudent(student), first);
  assert.equal(JSON.stringify(first).includes('private'), false);
  assert.notEqual(maskedStudent({ ...student, supervisionState: 'claimed' }), first);
});
