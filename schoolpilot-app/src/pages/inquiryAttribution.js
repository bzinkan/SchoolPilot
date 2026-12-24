import { createContext } from 'react';

export const InquiryAttribution = createContext(null);

export function adReference({ pathname, search }) {
  if (window.location.origin !== 'https://school-pilot.net' || pathname !== '/') return null;
  if (navigator.globalPrivacyControl || navigator.doNotTrack === '1') return null;

  const params = new URLSearchParams(search);
  if (params.get('utm_source') !== 'chatgpt' ||
      params.get('utm_medium') !== 'cpc' ||
      params.get('utm_campaign') !== 'schoolpilot_chromebooks_hall_passes') return null;
  const refs = params.getAll('oppref');
  // Accept one opaque, URL-safe click ID. Never forward the query string.
  return refs.length === 1 && /^[A-Za-z0-9_-]{20,1536}={0,2}$/.test(refs[0]) ? refs[0] : null;
}
