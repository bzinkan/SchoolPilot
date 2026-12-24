import { useContext, useEffect, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { adReference, InquiryAttribution } from './inquiryAttribution';

// Only these public routes share a click reference. Leaving them drops it.
// Do not write it to history state, cookies, browser storage or inquiry URLs.
export default function PublicInquiryJourney() {
  const location = useLocation();
  const { user, token, loading, activeSchoolId, secureStorageError } = useAuth();
  const guest = !loading && !user && !token && !activeSchoolId && !secureStorageError;
  const [reference] = useState(() => guest ? adReference(location) : null);

  useEffect(() => {
    if (reference && !location.hash) window.scrollTo(0, 0);
  }, [reference, location.pathname, location.hash]);

  return (
    <InquiryAttribution.Provider value={guest ? reference : null}>
      <Outlet />
    </InquiryAttribution.Provider>
  );
}

// Preserve full-page navigation for ordinary traffic. Ad arrivals stay in
// the current document only between the marketing pages and the inquiry.
export function PublicLink({ href, ...props }) {
  return useContext(InquiryAttribution) ? <Link to={href} {...props} /> : <a href={href} {...props} />;
}
