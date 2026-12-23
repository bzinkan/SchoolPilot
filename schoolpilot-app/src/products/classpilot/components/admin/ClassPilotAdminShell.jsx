import { useState } from 'react';
import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { ArrowLeft, BookOpen, CalendarDays, ChartNoAxesColumn, ChevronDown, ChevronRight, LayoutDashboard, LogOut, Menu, School, Settings, Users } from 'lucide-react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useClassPilotAuth } from '../../../../hooks/useClassPilotAuth';
import { ThemeToggle } from '../../../../components/ThemeToggle';
import SeatNotice from '../../../../shared/components/SeatNotice';
import { Button } from '../../../../components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '../../../../components/ui/sheet';
import { useAdminNavigation } from '../../hooks/useAdminNavigation';
import { ADMIN_NAVIGATION, adminIdentityKey, adminLegacyDestination, adminNavigationTarget, adminRoute } from '../../lib/adminNavigation';
import AdminNavigationProvider from './AdminNavigationProvider';
import AdminDashboardThemeMenu from './AdminDashboardThemeMenu';
import './ClassPilotAdminShell.css';

const navigationIcons = {
  Overview: LayoutDashboard,
  'People & classes': Users,
  'Calendar & schedules': CalendarDays,
  'School operations': School,
  Reports: ChartNoAxesColumn,
  Settings,
  Help: BookOpen,
};

function Navigation({ active, emailEnabled, mobile = false }) {
  const location = useLocation();
  const [expanded, setExpanded] = useState({ key: location.key, groups: {} });
  return <nav aria-label={mobile ? 'Admin mobile navigation' : 'Admin navigation'} className="cp-admin-navigation">
    {ADMIN_NAVIGATION.map((group, index) => {
      const Icon = navigationIcons[group.label];
      const grouped = group.items.length > 1;
      const selected = group.items.some(item => item.id === active);
      const open = !grouped || ((expanded.key === location.key ? expanded.groups[group.label] : undefined) ?? selected);
      const panelId = `admin-${mobile ? 'mobile' : 'desktop'}-group-${index}`;
      return <div key={group.label}>
        {grouped && <button type="button" aria-expanded={open} aria-controls={panelId}
          onClick={() => setExpanded(previous => ({ key: location.key, groups: { ...(previous.key === location.key ? previous.groups : {}), [group.label]: !open } }))}
          className="cp-admin-group" data-selected={selected}>
          {Icon && <Icon size={18} aria-hidden="true" />}
          {group.label}
          <ChevronDown size={15} className={`ml-auto transition-transform ${open ? '' : '-rotate-90'}`} aria-hidden="true" />
        </button>}
        <ul id={panelId} hidden={!open} className={grouped ? 'cp-admin-subnav' : undefined}>
          {group.items.filter(item => !item.emailOnly || emailEnabled).map(item => {
            const target = adminNavigationTarget(item, location);
            return <li key={item.id}>
              <Link to={target} state={target.state} aria-current={active === item.id ? 'page' : undefined}>
                {!grouped && Icon && <Icon size={18} aria-hidden="true" />}
                {item.label}
              </Link>
            </li>;
          })}
        </ul>
      </div>;
    })}
  </nav>;
}

export function AdminShellFrame({ route, schoolName, displayName, emailEnabled, onLogout, themeMenu = null, children }) {
  const location = useLocation();
  const [menu, setMenu] = useState({ key: location.key, open: false });
  const menuOpen = menu.key === location.key && menu.open;
  const setMenuOpen = open => setMenu({ key: location.key, open });
  const navigation = useAdminNavigation();
  const group = ADMIN_NAVIGATION.find(item => item.items.some(page => page.id === route.id));
  const overview = route.id === 'overview';
  return <div className="school-day cp-admin-frame min-h-screen" data-testid="classpilot-admin-shell">
    <aside className="cp-admin-rail fixed inset-y-0 left-0 z-30 hidden w-[248px] overflow-y-auto lg:block print:hidden">
      <div className="cp-admin-brand">
        <span><School size={22} aria-hidden="true" /></span>Admin Panel
      </div>
      <Navigation active={route.id} emailEnabled={emailEnabled} />
    </aside>
    <div className="min-w-0 lg:pl-[248px] print:pl-0">
      <header className="cp-admin-header print:hidden">
        <div className="cp-admin-mast">
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetTrigger asChild>
              <Button variant="outline" size="icon" className="lg:hidden">
                <Menu aria-hidden="true" /><span className="sr-only">Admin menu</span>
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="school-day cp-admin-rail w-[min(300px,calc(100vw-2rem))] overflow-y-auto p-0">
              <SheetHeader className="border-b px-6 py-5 text-left">
                <SheetTitle className="cp-admin-brand"><span><School size={20} aria-hidden="true" /></span>Admin Panel</SheetTitle>
                <SheetDescription>{schoolName || 'School administration'}</SheetDescription>
              </SheetHeader>
              <Navigation mobile active={route.id} emailEnabled={emailEnabled} />
            </SheetContent>
          </Sheet>
          <div className="cp-admin-heading">
            <p className="truncate">{schoolName || 'School administration'}</p>
            <h1>{route.title}</h1>
          </div>
          <div className="cp-admin-art" aria-hidden="true" />
          <div className="cp-admin-actions">
            <Button variant="outline" className="cp-admin-back" aria-label="Back to ClassPilot" title="Back to ClassPilot"
              onClick={() => { void navigation.navigate('/classpilot'); }}>
              <ArrowLeft aria-hidden="true" /><span>Back to ClassPilot</span>
            </Button>
            <span className="cp-admin-person truncate" title={displayName}>{displayName}</span>
            {themeMenu}
            <ThemeToggle />
            {onLogout && <Button variant="ghost" size="icon" className="cp-admin-exit" aria-label="Sign out" title="Sign out"
              onClick={() => { void navigation.requestAction(onLogout, { id: 'logout' }); }}>
              <LogOut aria-hidden="true" />
            </Button>}
          </div>
        </div>
      </header>
      <main id="admin-main" className={overview ? 'cp-admin-home' : 'mx-auto min-w-0 max-w-[1600px] px-4 py-5 sm:px-6 lg:px-8'}>
        {!overview && <nav aria-label="Breadcrumb" className="mb-5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground print:hidden">
          <Link to="/classpilot/admin" className="rounded hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Admin Panel</Link>
          <ChevronRight className="h-3 w-3" aria-hidden="true" />
          {group?.items.length > 1 && <><span>{group.label}</span><ChevronRight className="h-3 w-3" aria-hidden="true" /></>}
          <span aria-current="page">{route.title}</span>
        </nav>}
        {children}
      </main>
    </div>
  </div>;
}

export function AdminLegacyRedirect() {
  const location = useLocation();
  const destination = adminLegacyDestination(location);
  return destination ? <Navigate replace to={destination} state={destination.state} /> : <Outlet />;
}

export default function ClassPilotAdminLayout() {
  const location = useLocation();
  const { user, activeMembership, activeSchoolId } = useAuth();
  const { currentUser, school, isAdmin, logout } = useClassPilotAuth();
  const route = adminRoute(location);
  const redirect = adminLegacyDestination(location);
  if (redirect) return <Navigate replace to={redirect} state={redirect.state} />;
  // The marker controls presentation only. Teacher and shared-record access
  // continues through the same page/API boundaries without an admin wrapper.
  if (!route || !(isAdmin || currentUser?.isSuperAdmin)) return <Outlet />;
  const scopeKey = adminIdentityKey(user, activeMembership, activeSchoolId);
  return <AdminNavigationProvider key={scopeKey} scopeKey={scopeKey}>
    <AdminShellFrame route={route} schoolName={school?.name} displayName={currentUser?.displayName}
      emailEnabled={currentUser?.mailpilotEntitled} onLogout={logout}
      themeMenu={<AdminDashboardThemeMenu schoolId={activeSchoolId} viewerId={currentUser?.id} timeZone={school?.schoolTimezone || school?.timezone} />}><SeatNotice className={route.id === 'overview' ? 'mt-6' : 'mb-5'} /><Outlet /></AdminShellFrame>
  </AdminNavigationProvider>;
}
