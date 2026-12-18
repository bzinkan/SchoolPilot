import { commandDeliveryPolicy, commandTargetKey as targetKey } from './commandDeliveryTruth.js';

const labels = new Map(Object.entries({
  'open-tab': 'Open URL', 'close-tabs': 'Close tabs', 'activate-tab': 'Switch tab',
  'focus-tab': 'Focus tab', 'lock-screen': 'Set Focus', 'unlock-screen': 'Stop Focus',
  'stop-focus': 'Stop Focus', 'attention-mode': 'Eyes Up', 'apply-flight-path': 'Apply Flight Path',
  'remove-flight-path': 'Remove Flight Path', 'apply-block-list': 'Apply Block List',
  'remove-block-list': 'Remove Block List', 'limit-tabs': 'Tab limit', 'temp-unblock': 'Temporary access',
  'teacher-message': 'Message', 'student-sign-out': 'Sign out', 'lesson-activity': 'Lesson activity',
  timer: 'Timer', poll: 'Poll',
}));

// The HTTP receipt freezes the display audience. Subsequent status events may
// update an existing row, never introduce a new student or a different browser.
export function recordDelivery(data, commandType, scopeKey) {
  const commands = data.commands?.length ? data.commands : data.command?.id ? [data.command] : [];
  const byTarget = new Map();
  for (const command of commands) {
    for (const target of command.targets || []) byTarget.set(targetKey(target), command.id);
  }
  const targets = data.command?.targets ?? data.targets ?? commands.flatMap(command => command.targets || []);
  const rows = targets.map(row => ({
    ...row,
    commandId: row.requestFailed ? null : row.commandId || byTarget.get(targetKey(row)) || data.command?.id,
    name: data.studentNames?.[row.studentId] || 'Student',
  }));
  if (!rows.length) return null;
  return { scopeKey, label: labels.get(commandType) || 'Classroom action', commandType, rows,
    policy: commandDeliveryPolicy(commandType, data),
    commands: commands.map(({ id, teachingSessionId, supervisionContextId, contextAuthorityRevision, transport }) =>
      ({ id, teachingSessionId, supervisionContextId, contextAuthorityRevision, transport })),
  };
}

export function currentDeliveryRows(delivery, entries) {
  const results = new Map();
  for (const { id } of delivery.commands) {
    const targets = entries.get(id)?.command?.targets || [];
    results.set(id, new Map(targets.map(target => [targetKey(target), target])));
  }
  return delivery.rows.map(row => {
    const update = results.get(row.commandId)?.get(targetKey(row));
    const current = update ? { ...update, name: row.name, commandId: row.commandId } : row;
    if (delivery.commandType === 'unlock-screen' && current.status === 'completed'
      && current.result?.outcome !== undefined && current.result.outcome !== 'applied') {
      return { ...current, status: 'not_applied' };
    }
    return current;
  });
}

export function deliveryStatus(row) {
  if (row.requestFailed) return 'Request failed';
  if (row.status === 'unavailable' && row.errorMessage?.startsWith('Unsupported client:')) return 'Unsupported';
  switch (row.status) {
    case 'completed': return 'Confirmed';
    case 'not_applied': return 'Not applied';
    case 'requested': case 'sent': case 'pending': return 'Pending';
    case 'received': return 'Received';
    case 'failed': return 'Failed';
    case 'expired': return 'Expired';
    case 'unavailable': return 'Unavailable';
    default: return 'Unknown';
  }
}

export function deliverySummary(rows) {
  const counts = new Map();
  for (const row of rows) {
    const label = deliveryStatus(row).toLowerCase();
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  return [...counts].map(([label, count]) => count + ' ' + label).join(' · ');
}

// Eligibility is issued by the API and checked again in the retry transaction.
// Keep separate confirmations for each parent command in a mixed class.
export function retryGroups(delivery, rows) {
  if (delivery.policy !== 'persistent_control') return [];
  return delivery.commands.flatMap(command => {
    if (!command.id || command.transport === 'windows'
      || Boolean(command.teachingSessionId) === Boolean(command.supervisionContextId)) return [];
    const targets = rows.filter(row => row.commandId === command.id && row.retryEligible === true
      && row.status === 'failed' && !row.requestFailed && !row.sourceRef);
    if (!targets.length) return [];
    const ids = [...new Set(targets.map(row => row.studentId))].sort();
    if (ids.length !== targets.length || ids.some(id => !id)) return [];
    return [{ command, targets, ids, key: JSON.stringify([command.id, ids]) }];
  });
}

export function retryRequest(group) {
  const { command, ids } = group;
  if (!ids.length) throw new Error('Choose a failed student to retry.');
  const authority = command.teachingSessionId
    ? { teachingSessionId: command.teachingSessionId }
    : { supervisionContextId: command.supervisionContextId };
  return { path: '/classpilot/commands/' + encodeURIComponent(command.id) + '/retry',
    body: { ...authority, targetScope: 'students', targetStudentIds: ids } };
}

export function matchesDeliveryUpdate(receipt, command, next) {
  if (!next || command.id !== next.id || (next.commandType && next.commandType !== receipt.commandType)) return false;
  if (next.teachingSessionId && command.teachingSessionId !== next.teachingSessionId) return false;
  if (next.supervisionContextId && command.supervisionContextId !== next.supervisionContextId) return false;
  const expected = receipt.rows.filter(row => row.commandId === command.id).map(targetKey).sort();
  return expected.length > 0 && JSON.stringify(next.targets?.map(targetKey).sort()) === JSON.stringify(expected);
}
