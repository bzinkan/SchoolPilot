import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { activityAuthority, activityAuthorityQuery } from '../lib/dashboardActivity';
import { applyTransientCommandUpdate } from '../lib/commandDeliveryTruth';
import { currentDeliveryRows, matchesDeliveryUpdate, recordDelivery, retryRequest } from '../lib/lastDelivery';

export function useCommandDelivery({ scopeKey, request, authority, entries, snapshot, onStatus, revisionFor }) {
  const [receipt, setReceipt] = useState(null);
  if (receipt && receipt.scopeKey !== scopeKey) setReceipt(null);
  const sequence = useRef(0);
  const latest = useRef(null);
  useLayoutEffect(() => {
    latest.current = null;
    sequence.current += 1;
    return () => { latest.current = null; };
  }, [scopeKey]);

  const begin = () => ++sequence.current;
  function record(data, commandType, serial) {
    // Late HTTP replies must not replace a newer action or reopen the wrong class.
    if (serial !== sequence.current) return;
    const captured = recordDelivery(data, commandType, scopeKey);
    const next = captured && { ...captured, serial };
    latest.current = next;
    setReceipt(next);
  }

  const active = receipt?.scopeKey === scopeKey ? receipt : null;
  const assertCurrent = () => {
    if (!active || latest.current !== active) throw new DOMException('Action changed', 'AbortError');
  };

  async function readStatus(command, signal) {
    const windows = command.transport === 'windows';
    const path = (windows ? '/classpilot/windows/commands/' : '/classpilot/commands/')
      + encodeURIComponent(command.id) + (windows ? '' : '/status');
    const parent = activityAuthority(command) || activityAuthority({ teachingSessionId: command.sessionId }) || authority;
    return request('GET', path + '?' + activityAuthorityQuery(parent), undefined, {
      signal, contextAuthorityRevision: revisionFor({ ...command, ...parent }),
    });
  }

  async function refresh() {
    assertCurrent();
    const atStart = entries.current;
    const statuses = await Promise.allSettled(active.commands.map(command => readStatus(command)));
    assertCurrent();
    let next = entries.current;
    let failed = false;
    statuses.forEach((result, index) => {
      const command = active.commands[index];
      // A socket acknowledgement during this read takes precedence.
      if (atStart.get(command.id) !== entries.current.get(command.id)) return;
      if (result.status !== 'fulfilled' || !matchesDeliveryUpdate(active, command, result.value?.command)) {
        failed = true;
        return;
      }
      next = applyTransientCommandUpdate(next, result.value);
    });
    if (next !== entries.current) onStatus(next);
    if (failed) throw new Error('Some delivery results could not be verified.');
  }

  async function retry(group, onSuccess) {
    assertCurrent();
    const { path, body } = retryRequest(group);
    const serial = begin();
    const result = await request('POST', path, body, { contextAuthorityRevision: revisionFor(group.command) });
    assertCurrent();
    onSuccess(result, active.commandType, serial);
  }

  const rows = useMemo(() => active ? currentDeliveryRows(active, snapshot) : [], [active, snapshot]);
  return { begin, record, readStatus, refresh, retry, active, rows };
}
