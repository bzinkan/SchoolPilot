import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { currentPromptTotals } from '../lib/classroomUpdates';

// The classroom state already contains responses. Keep the legacy aggregate
// endpoint for the fallback dialog only. The projector has its own private-data-free API.
export function useClassroomPollResults({ state, pollId, scopeKey, visible, request }) {
  const current = useMemo(() => currentPromptTotals(state, pollId), [state, pollId]);
  const fallback = useQuery({
    queryKey: ['/api/polls/results', scopeKey, pollId],
    enabled: Boolean(visible && pollId && !current),
    queryFn: ({ signal }) => request('GET', `/polls/${encodeURIComponent(pollId)}/results`, undefined, { signal }),
    refetchInterval: 2_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: 'always',
    retry: false,
    gcTime: 0,
  });
  const totals = current ?? (visible ? fallback.data : null);
  return {
    pollResults: totals?.results ?? [],
    pollTotalResponses: totals?.totalResponses ?? 0,
    pollResultsUnavailable: Boolean(visible && pollId && !current && fallback.isError),
  };
}
