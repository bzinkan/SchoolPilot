import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { apiRequest, queryClient } from '../../../lib/queryClient';
import { activityAuthorityQuery, activityRequestHeaders } from '../lib/dashboardActivity';
import { createToolsRefreshQueue } from '../lib/classroomUpdates';

export function useClassTools({ schoolId, viewerId, authority, authorityRevision, scopeKey, enabled, realtimeHealthy, onError }) {
  const currentScope = useRef(scopeKey);
  useLayoutEffect(() => {
    currentScope.current = scopeKey;
    return () => {
      const queryKey = ['/api/class-tools/state', schoolId, viewerId, scopeKey];
      void queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.removeQueries({ queryKey, exact: true });
    };
  }, [schoolId, viewerId, scopeKey]);
  const rollout = useQuery({ queryKey: ['/api/class-tools/rollout', schoolId, viewerId], enabled: Boolean(enabled && schoolId && viewerId),
    queryFn: async ({ signal }) => apiRequest('GET', '/classpilot/class-tools/rollout', undefined, { signal, headers: activityRequestHeaders(schoolId) }), retry: false, staleTime: 60_000, refetchInterval: 60_000 });
  const configuredPhase = rollout.error ? 0 : rollout.data?.phase ?? 0;
  const queryKey = useMemo(() => ['/api/class-tools/state', schoolId, viewerId, scopeKey], [schoolId, viewerId, scopeKey]);
  const canRead = Boolean(enabled && configuredPhase >= 2 && authority);
  const state = useQuery({ queryKey, enabled: canRead, refetchInterval: realtimeHealthy ? 15000 : 10000,
    refetchIntervalInBackground: false,
    queryFn: async ({ signal }) => apiRequest('GET', `/classpilot/class-tools/state?${activityAuthorityQuery(authority)}`, undefined,
      { signal, headers: activityRequestHeaders(schoolId, authorityRevision) }), retry: false, gcTime: 0 });
  const phase = Math.min(configuredPhase, state.data?.phase ?? configuredPhase);
  const queueRef = useRef(null);
  useLayoutEffect(() => {
    if (!canRead) return;
    let active = true;
    const queue = createToolsRefreshQueue(async () => {
      const filter = { queryKey, exact: true, type: 'active' };
      if (document.visibilityState !== 'visible') {
        await queryClient.invalidateQueries({ ...filter, refetchType: 'none' });
        return;
      }
      // A focus/interval read which predates this update cannot confirm it.
      if (queryClient.isFetching(filter)) {
        await queryClient.refetchQueries(filter, { cancelRefetch: false });
        if (!active || document.visibilityState !== 'visible') return;
      }
      await queryClient.refetchQueries(filter, { cancelRefetch: false });
    });
    queueRef.current = queue;
    return () => {
      active = false;
      queue.clear();
      queueRef.current = null;
    };
  }, [canRead, queryKey]);
  const refresh = useCallback(() => {
    if (currentScope.current !== scopeKey) return;
    if (rollout.error) return queryClient.refetchQueries({
      queryKey: ['/api/class-tools/rollout', schoolId, viewerId], exact: true, type: 'active',
    }, { cancelRefetch: false });
    return queueRef.current?.enqueue();
  }, [rollout.error, schoolId, viewerId, scopeKey]);
  const mutation = useMutation({ mutationFn: async ({ path, data, method = 'POST' }) => {
    const key = scopeKey;
    const response = await apiRequest(method, `/classpilot/class-tools/${path}`, { ...authority, data }, { headers: activityRequestHeaders(schoolId, authorityRevision) });
    if (currentScope.current !== key) throw new Error('Classroom changed. The action remains recorded in its original classroom.');
    return response;
  }, onSuccess: (_, { path }) => path.endsWith('-preview') || path === 'follow-up' ? undefined : refresh(), onError });
  const read = async path => {
    const response = await apiRequest('GET', `/classpilot/class-tools/${path}${path.includes('?') ? '&' : '?'}${activityAuthorityQuery(authority)}`, undefined, { headers: activityRequestHeaders(schoolId, authorityRevision) });
    if (currentScope.current !== scopeKey) throw new Error('Classroom changed. Reopen this tool.');
    return response;
  };
  return { phase, data: enabled && phase >= 2 && !state.error ? state.data : undefined, loading: state.isPending && phase >= 2, error: rollout.error || state.error, refresh, read, pending: mutation.isPending, mutate: mutation.mutateAsync };
}
