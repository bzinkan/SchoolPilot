import { matchesActivityAuthority } from './dashboardActivity.js';

export function classroomSubscriptionReady({ transportHealthy, wsAuthenticated, wsConnected, activityId, scopeKey, subscription }) {
  return Boolean(transportHealthy && wsAuthenticated && wsConnected && activityId
    && subscription?.status === 'active' && subscription.sessionId === activityId && subscription.scopeKey === scopeKey);
}

export function acceptsToolsUpdate(message, schoolId, authority, revision) {
  if (!schoolId || message?.schoolId !== schoolId || !matchesActivityAuthority(message, authority)) return false;
  return !authority?.supervisionContextId || (revision != null && String(message.contextAuthorityRevision) === String(revision));
}

// Collapse same-burst notifications without cancelling a running request. If a
// newer change arrived during the read, one trailing read covers all of them.
export function createToolsRefreshQueue(read, delayMs = 125) {
  let timer;
  let running = false;
  let pending;
  function enqueue() {
    if (!pending) {
      let resolve;
      const promise = new Promise(done => { resolve = done; });
      pending = { promise, resolve };
    }
    if (!running && !timer) timer = setTimeout(flush, delayMs);
    return pending.promise;
  }
  async function flush() {
    timer = undefined;
    const job = pending;
    pending = undefined;
    running = true;
    try {
      await read();
    } catch {
      // Query state presents read failures to the teacher. A failed refresh
      // must not reject a command which the server already accepted.
    } finally {
      job.resolve();
      running = false;
      if (pending) enqueue();
    }
  }
  function clear() {
    clearTimeout(timer);
    timer = undefined;
    pending?.resolve();
    pending = undefined;
  }
  return { enqueue, clear };
}

export function currentPromptTotals(state, pollId) {
  if (!pollId || state?.prompt?.id !== pollId) return null;
  const responses = state.responses ?? [];
  const results = (state.prompt.options ?? []).map((_, option) => ({ option, count: 0 }));
  for (const row of responses) {
    if (Number.isInteger(row.selectedOption) && results[row.selectedOption]) results[row.selectedOption].count++;
  }
  return { results, totalResponses: responses.length };
}
