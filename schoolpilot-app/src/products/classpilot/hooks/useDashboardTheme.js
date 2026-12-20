import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '../../../lib/queryClient';
import { teacherPreferencesKey } from '../lib/teachingTools';
import { resolveDashboardTheme } from '../../../shared/themes/presets';

// Only the dashboard applies the viewer's artwork. Observing another teacher's
// class never changes whose preferences are read or the browser's color mode.
export function useDashboardTheme({ schoolId, viewerId, enabled = true, timeZone }) {
  const query = useQuery({
    queryKey: teacherPreferencesKey(schoolId, viewerId),
    queryFn: ({ signal }) => apiRequest('GET', '/classpilot/teacher/preferences', undefined, { signal, headers: { 'X-School-Id': schoolId } }),
    select: data => (data && typeof data === 'object' && !Array.isArray(data) ? data : null),
    enabled: Boolean(enabled && schoolId && viewerId),
    staleTime: 60_000,
    retry: false,
  });
  const preferences = query.data ?? null;
  const themesEnabled = preferences?.dashboardThemesEnabled === true;
  // An explicit null effective theme is authoritative (for example, a school
  // lock to a plain dashboard); only older responses omit this field entirely.
  const effectiveTheme = preferences?.effectiveDashboardTheme === undefined ? preferences?.dashboardTheme : preferences.effectiveDashboardTheme;
  const active = resolveDashboardTheme(effectiveTheme,
    { enabled: themesEnabled, timeZone, schoolId, uploadsEnabled: preferences?.dashboardThemeUploadsEnabled === true, calendar: preferences?.schoolCalendar ?? null });
  return { preferences, themesEnabled, active, query };
}
