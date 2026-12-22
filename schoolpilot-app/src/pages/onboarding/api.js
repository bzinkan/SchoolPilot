import { useEffect, useState } from 'react';

// A school or billing link grants access to just one application. Never send
// staff cookies, staff bearer tokens or the active school from the app shell.
export async function onboardingRequest(path, token, body, signal) {
  const response = await fetch('/api/onboarding/' + path, {
    method: body ? 'POST' : 'GET',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    signal,
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const message = typeof data?.error === 'string' ? data.error : 'SchoolPilot could not complete that request. Try again.';
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}

export function useOnboardingEnabled() {
  const [enabled, setEnabled] = useState(null);
  useEffect(() => {
    const abort = new AbortController();
    onboardingRequest('config', null, null, abort.signal)
      .then(config => setEnabled(config.enabled === true))
      .catch(() => { if (!abort.signal.aborted) setEnabled(false); });
    return () => abort.abort();
  }, []);
  return enabled;
}

export function dateLabel(value) {
  return value ? new Date(value).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  }) : 'Pending';
}
