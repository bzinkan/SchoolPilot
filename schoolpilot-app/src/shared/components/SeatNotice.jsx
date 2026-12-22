import { Users } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../../contexts/AuthContext';
import { apiRequest } from '../../lib/queryClient';
import { hasMembershipRole } from '../utils/schoolRoles';
import { seatNoticeText } from '../utils/seatNotice';

/**
 * Tells school admins they have more active students than paid seats. The
 * server decides who may see it; anything but a notice shows nothing.
 */
export default function SeatNotice({ className = 'mb-4' }) {
  const { activeSchoolId, activeMembership, user, loading } = useAuth();
  const enabled = !loading && Boolean(user?.id && activeSchoolId)
    && activeMembership?.schoolId === activeSchoolId
    && hasMembershipRole(activeMembership, 'admin', 'school_admin');
  const { data, isError } = useQuery({
    queryKey: ['seat-notice', activeSchoolId, user?.id, user?.authVersion, activeMembership?.id],
    queryFn: ({ signal }) => apiRequest('GET', `/schools/${activeSchoolId}/seat-notice`, undefined, {
      signal, headers: { 'X-School-Id': activeSchoolId },
    }),
    enabled,
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
  const message = enabled && !isError ? seatNoticeText(data?.notice) : null;
  if (!message) return null;
  return (
    <div role="status" data-testid="seat-notice"
      className={`flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-50 print:hidden ${className}`}>
      <Users className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p>{message}</p>
    </div>
  );
}
