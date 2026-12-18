import { commandAudienceIsServerDerived } from './dashboardCommandContext.js';

// Source discovery masks isLoggedIn while command eligibility is unconfirmed.
// Treat that placeholder as unknown in both totals and roster ordering.
export function rosterStatus(student, display) {
  return student.windowsDiscoveryPending ? 'updates_unavailable' : display.kind;
}

export function sortRosterByStatus(rows, sort, statuses, isOffTask) {
  if (!sort) return rows;
  const first = [];
  const rest = [];
  for (const row of rows) {
    const matches = statuses.has(row.studentId) && (sort === 'off-task'
      ? isOffTask(row) : statuses.get(row.studentId) === sort);
    (matches ? first : rest).push(row);
  }
  return [...first, ...rest];
}

// Ordinary class search changes the grid only. Temporary rooms already resolve
// the filtered roster. Claimed and Available have independent audience rules.
export function classSearchAudience({
  view, room, observing, query, displayedQuery, roster, shown, group, selected, signOutOnly, selectionLost,
}) {
  const inactive = { pending: false, narrowed: false, needsChoice: false, hidden: 0 };
  if (view !== 'class' || room || observing) return inactive;
  const current = query.trim().toLowerCase();
  const pending = current !== displayedQuery;
  if (!current && !pending) return inactive;
  const total = group ? roster.filter(student => group.has(student.studentId)).length : roster.length;
  const narrowed = shown.length < total;
  const explicit = selected.size > 0 || signOutOnly.size > 0;
  const visible = new Set(shown.map(student => student.studentId));
  const hidden = pending || !explicit ? 0 : [...new Set([...selected, ...signOutOnly])].filter(id => !visible.has(id)).length;
  return {
    pending, narrowed, hidden, total, shown: shown.length,
    needsChoice: (pending || narrowed) && !explicit && !selectionLost,
    audience: group ? 'group' : 'class',
  };
}

export function assertSearchAudience(search, explicitIds, commandType, commandPayload) {
  if (!search.needsChoice || explicitIds?.length || commandAudienceIsServerDerived(commandType, commandPayload)) return;
  throw new Error(search.pending
    ? 'Wait for the search results before choosing students.'
    : 'Select the students shown or choose the whole ' + search.audience + ' before sending.');
}

// Totals reflect saved controls in this assignment. A browser may still be
// applying them, and unknown or expired data cannot confirm an active setting.
export function savedRestrictionCounts(rows, authority, now) {
  const counts = { flightPath: 0, blockList: 0, focus: 0, tabs: 0, attention: 0, unknown: 0 };
  const names = { flightPath: new Set(), blockList: new Set() };
  const seen = new Set();
  for (const row of rows) {
    if (!row.studentId || seen.has(row.studentId)) continue;
    seen.add(row.studentId);
    const state = row.classroomState;
    const matches = authority?.teachingSessionId
      ? state?.teachingSessionId === authority.teachingSessionId && !state.supervisionContextId
      : authority?.supervisionContextId && state?.supervisionContextId === authority.supervisionContextId && !state.teachingSessionId;
    const expired = [state?.scheduledEndAt, state?.hardExpiresAt].some(value => value && Date.parse(value) <= now);
    const restrictions = state?.restrictions;
    if (!matches || expired || !restrictions || row.enforcementHealth === 'expired'
      || row.windowsDiscoveryPending || row.windowsBrowserMode) {
      counts.unknown++;
      continue;
    }
    for (const kind of ['flightPath', 'blockList']) {
      if (restrictions[kind]?.active !== true) continue;
      counts[kind]++;
      const name = restrictions[kind].name;
      names[kind].add(typeof name === 'string' ? name.trim() : '');
    }
    if (restrictions.screenLock?.active === true || restrictions.focus?.active === true) counts.focus++;
    if (Number.isInteger(restrictions.tabLimit) && restrictions.tabLimit > 0) counts.tabs++;
    if (restrictions.attentionMode?.active === true) counts.attention++;
    if (['screenLock', 'attentionMode', 'flightPath', 'blockList'].some(key => typeof restrictions[key]?.active !== 'boolean')
      || !(restrictions.tabLimit === null || Number.isInteger(restrictions.tabLimit))) counts.unknown++;
  }
  for (const [kind, values] of Object.entries(names)) {
    if (values.size === 1 && !values.has('')) counts[kind + 'Name'] = [...values][0];
  }
  return counts;
}
