import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowRight, Backpack, CalendarDays, CheckCircle2, CircleAlert, Clock, GraduationCap, Users } from "lucide-react";
import { apiRequest } from "../../../../lib/queryClient";
import { Button } from "../../../../components/ui/button";
import { formatSchoolDate, schoolYearSummary } from "../../lib/adminSchoolYear";
import AdminOverviewCalendar from "./AdminOverviewCalendar";
import "./AdminOverview.css";

const shortcuts = [
  { title: "Staff accounts", detail: "Manage staff roles and account access.", path: "/classpilot/admin?tab=staff", Icon: Users },
  { title: "Students", detail: "Find a student or update a roster.", path: "/classpilot/students", Icon: Backpack },
  { title: "Classes", detail: "Manage classes and teacher assignments.", path: "/classpilot/admin/classes", Icon: GraduationCap },
  { title: "Calendar", detail: "Set holidays and school closures.", path: "/classpilot/admin/scheduling?section=calendar", Icon: CalendarDays },
];

function zoneLabel(timeZone) {
  try {
    const formatter = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longGeneric" });
    return formatter.formatToParts().find(part => part.type === "timeZoneName")?.value || timeZone;
  } catch {
    return timeZone;
  }
}

function SchoolYear({ data, schoolTimezone }) {
  const year = schoolYearSummary(data.config, data.schoolLocalToday);
  const needsAttention = ["missing", "invalid", "ended"].includes(year.status);
  const StatusIcon = needsAttention || year.status === "unknown" ? CircleAlert : CheckCircle2;
  const timezone = data.schoolTimezone || schoolTimezone;

  return <section className="cp-admin-year" data-warning={needsAttention} aria-label="School year">
    <StatusIcon size={20} aria-hidden="true" />
    <div className="cp-admin-year-info">
      <strong>{year.label}</strong>
      {year.start && <span className="cp-admin-dates">
        <time dateTime={year.start}>{formatSchoolDate(year.start)}</time> – <time dateTime={year.end}>{formatSchoolDate(year.end)}</time>
      </span>}
      {timezone && <span className="cp-admin-zone" title={timezone}>
        <Clock size={15} aria-hidden="true" /><span className="sr-only">School timezone </span>{zoneLabel(timezone)}
      </span>}
      {year.status !== "current" && <p>{year.detail}</p>}
    </div>
    <Link to="/classpilot/admin/scheduling?section=school-year">
      {needsAttention ? "Review school-year dates" : "Open School year"}<ArrowRight size={16} aria-hidden="true" />
    </Link>
  </section>;
}

export default function AdminOverview({ schoolId, viewerId, schoolTimezone }) {
  const scheduling = useQuery({
    queryKey: ["classpilot-school-scheduling", schoolId, viewerId],
    queryFn: ({ signal }) => apiRequest("GET", "/classpilot/admin/scheduling", undefined, { signal }),
    enabled: Boolean(schoolId && viewerId),
    retry: false,
    refetchOnWindowFocus: true,
  });
  const retry = () => scheduling.refetch();
  const ready = scheduling.isSuccess && scheduling.data;

  return <div className="cp-admin-overview" data-testid="admin-overview">
    {scheduling.isPending ? <p className="cp-admin-year" role="status">Loading school-year dates…</p> :
      ready ? <SchoolYear data={scheduling.data} schoolTimezone={schoolTimezone} /> :
        <div role="alert" className="cp-admin-year" data-warning="true">
          <p>School-year dates could not be loaded. This does not mean they are missing.</p>
          <Button variant="outline" onClick={retry}>Retry school-year dates</Button>
        </div>}

    <div className="cp-admin-columns">
      <section aria-labelledby="admin-common-tasks" className="cp-admin-tasks">
        <h2 id="admin-common-tasks">Common tasks</h2>
        {shortcuts.map(({ title, detail, path, Icon }) => <Link key={path} to={path}>
          <span className="cp-admin-task-icon"><Icon size={23} aria-hidden="true" /></span>
          <span><strong>{title}</strong><small>{detail}</small></span>
          <ArrowRight className="ml-auto shrink-0" size={18} aria-hidden="true" />
        </Link>)}
      </section>
      {ready && <AdminOverviewCalendar key={JSON.stringify([schoolId, viewerId])} data={scheduling.data} retry={retry} />}
    </div>
  </div>;
}
