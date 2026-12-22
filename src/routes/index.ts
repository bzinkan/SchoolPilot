import studentInformationRoutes from "./studentInformation.js";
import { Router, type Request, type Response, type NextFunction } from "express";
import myDeskRoutes from "./mydesk.js";
import schoolDisciplineRoutes from "./schoolDiscipline.js";
import authRoutes from "./auth.js";
import schoolRoutes from "./schools.js";
import { createSchoolDayStatusRouter } from "./schoolDayStatus.js";
import studentRoutes from "./students.js";
import userRoutes from "./users.js";
import staffAssignmentLifecycleRoutes from "./staffAssignmentLifecycle.js";
import passRoutes from "./passpilot/passes.js";
import kioskRoutes from "./passpilot/kiosk.js";
import passpilotClassRoutes from "./passpilot/classes.js";
import passpilotIndicatorRoutes from "./passpilot/indicators.js";
import passpilotClassMigrationRoutes from "./passpilot/classMigration.js";
import passpilotSettingsRoutes, {
  passpilotActiveGradeLevelsCompatibilityRouter,
  passpilotLegacySettingsCompatibilityRouter,
} from "./passpilot/settings.js";
import passpilotRulesRoutes from "./passpilot/rules.js";
import passpilotAppointmentRoutes from "./passpilot/appointments.js";
import passpilotReportRoutes from "./passpilot/reports.js";
import passpilotSchoolYearRoutes from "./passpilot/schoolYear.js";
import homeroomRoutes from "./gopilot/homerooms.js";
import dismissalRoutes from "./gopilot/dismissal.js";
import changeRoutes from "./gopilot/changes.js";
import pickupRoutes from "./gopilot/pickups.js";
import busRouteRoutes from "./gopilot/busRoutes.js";
import familyRoutes from "./gopilot/families.js";
import gopilotSettingsRoutes from "./gopilot/settings.js";
import gopilotStudentRoutes from "./gopilot/students.js";
import gopilotInstructionalCalendarRoutes from "./gopilot/instructionalCalendar.js";
import deviceRoutes from "./classpilot/devices.js";
import nativeRoutes from "./classpilot/native.js";
import windowsRoutes from "./classpilot/windows.js";
import monitoringRoutes from "./classpilot/monitoring.js";
import clientHealthRoutes from "./classpilot/clientHealth.js";
import teachingSessionRoutes from "./classpilot/sessions.js";
import groupRoutes from "./classpilot/groups.js";
import adminClassRoutes from "./classpilot/adminClasses.js";
import flightPathRoutes from "./classpilot/flightPaths.js";
import classpilotAppsRoutes from "./classpilot/apps.js";
import classToolsRoutes from "./classpilot/classTools.js";
import chatRoutes from "./classpilot/chat.js";
import dashboardRoutes from "./classpilot/dashboard.js";
import classpilotSettingsRoutes from "./classpilot/settings.js";
import competitiveRoutes from "./classpilot/competitive.js";
import safetyCenterRoutes from "./classpilot/safetyCenter.js";
import schedulingRoutes from "./classpilot/scheduling.js";
import scheduleProfileRoutes from "./classpilot/scheduleProfiles.js";
import monitoringInterruptionRoutes from "./classpilot/monitoringInterruptions.js";
import rosterIntegrationRoutes from "./classpilot/rosterIntegrations.js";
import studentBrowsingHistoryRoutes from "./classpilot/studentBrowsingHistory.js";
import commandsRoutes from "./classpilot/commands.js";
import screenShareRoutes from "./classpilot/screenShare.js";
import coverageRoutes from "./classpilot/coverage.js";
import scheduledSupervisionRoutes from "./classpilot/scheduledSupervision.js";
import scheduledConflictRoutes from "./classpilot/scheduledConflicts.js";
import instructionalCalendarRoutes from "./classpilot/instructionalCalendar.js";
import monitoringEventRoutes from "./classpilot/monitoringEvents.js";
import classpilotAdminUsageRoutes from "./classpilot/adminUsage.js";
import scheduleChangeRoutes from "./classpilot/scheduleChanges.js";
import todayScheduleRoutes from "./classpilot/todaySchedule.js";
import liveViewTelemetryRoutes from "./classpilot/liveViewTelemetry.js";
import classpilotSsoPolicyRoutes from "./classpilot/ssoPolicy.js";
import dashboardActivityRoutes from "./classpilot/dashboardActivity.js";
import superAdminRoutes from "./admin/superAdmin.js";
import superAdminMonitoringRoutes from "./admin/monitoring.js";
import superAdminSoc2Routes from "./admin/soc2.js";
import onboardingRoutes from "./admin/onboarding.js";
import schoolInquiryRoutes from "./admin/schoolInquiries.js";
import billingRoutes from "./admin/billing.js";
import seatInvoiceRoutes from "./admin/seatInvoices.js";
import attendanceRoutes from "./admin/attendance.js";
import googleOAuthRoutes from "./google/oauth.js";
import googleRosterConnectorRoutes from "./google/rosterConnector.js";
import googleClassroomAccessRoutes from "./google/classroomAccess.js";
import googleClassroomRoutes from "./google/classroom.js";
import googleDirectoryRoutes from "./google/directory.js";
import googleWorkspaceAuditRoutes from "./google/workspaceAudit.js";
import compatRoutes from "./compat.js";
import aiChatRoutes from "./chat.js";
import mailpilotPubsubRoutes from "./mailpilot/pubsub.js";
import mailpilotAlertsRoutes from "./mailpilot/alerts.js";
import mailpilotSetupRoutes from "./mailpilot/setup.js";

const router = Router();

// ============================================================================
// URL Rewrite Middleware
// Runs before all route handlers to map frontend paths to canonical server paths.
// Each frontend app was built standalone and uses its own URL conventions.
// ============================================================================
router.use((req: Request, res: Response, next: NextFunction) => {
  // Product context is routing metadata, never a client assertion. Strip the
  // retired header before matching aliases and record context only in Express
  // locals, which cannot be supplied over HTTP.
  delete req.headers["x-gopilot-setup"];
  const p = req.path;
  const m = req.method;

  // --- Auth aliases (ClassPilot & PassPilot call without /auth prefix) ---
  if (p === "/login" && m === "POST") { req.url = "/auth" + req.url; return next(); }
  if (p === "/logout" && m === "POST") { req.url = "/auth" + req.url; return next(); }
  if (p === "/csrf" && m === "GET") { req.url = "/auth" + req.url; return next(); }
  if (p === "/me" && m === "GET") { req.url = "/auth" + req.url; return next(); }

  // PUT /me → /users/me (GoPilot profile update)
  if (p === "/me" && m === "PUT") { req.url = "/users" + req.url; return next(); }
  // /me/* → /users/me/* (GoPilot: /me/children, /me/join-school, /me/memberships)
  if (p.startsWith("/me/")) { req.url = "/users" + req.url; return next(); }

  // --- Super admin billing routes (must come before generic super-admin rewrite) ---
  // /super-admin/schools/:id/(send-invoice|billing) → /admin/billing/schools/:id/...
  if (p.match(/^\/super-admin\/schools\/[^/]+\/(send-invoice|billing)$/)) {
    req.url = "/admin/billing" + req.url.slice("/super-admin".length);
    return next();
  }

  // --- Attendance management ---
  if (p === "/attendance" || p.startsWith("/attendance/")) {
    req.url = "/admin/attendance" + req.url.slice("/attendance".length);
    return next();
  }

  // --- School admin routes handled by compat (must come before super-admin rewrite) ---
  if (p === "/admin/audit-logs" || p === "/admin/cleanup-students" ||
      p.startsWith("/admin/classroom/") || p.match(/^\/admin\/teachers\/[^/]+$/) ) {
    req.url = "/compat" + req.url;
    return next();
  }

  // --- Super admin prefix (all frontends use /super-admin, server uses /admin) ---
  if (p === "/super-admin" || p.startsWith("/super-admin/")) {
    req.url = "/admin" + req.url.slice("/super-admin".length);
    return next();
  }

  // --- Google integration aliases ---
  // PassPilot & ClassPilot: /directory/* → /google/directory/*
  if (p === "/directory" || p.startsWith("/directory/")) {
    req.url = "/google/directory" + req.url.slice("/directory".length);
    return next();
  }
  // PassPilot & ClassPilot: /classroom/* → /google/classroom/*
  if (p === "/classroom" || p.startsWith("/classroom/")) {
    req.url = "/google/classroom" + req.url.slice("/classroom".length);
    return next();
  }
  // GoPilot: /google/courses → /google/classroom/courses
  if (p === "/google/courses" || p.startsWith("/google/courses/")) {
    req.url = "/google/classroom/courses" + req.url.slice("/google/courses".length);
    return next();
  }
  // GoPilot: /google/sync → /google/classroom/sync
  if (p === "/google/sync" && m === "POST") {
    req.url = "/google/classroom/sync";
    return next();
  }
  // GoPilot: /google/workspace/* → /google/directory/*
  if (p.startsWith("/google/workspace/")) {
    res.locals.goPilotSetup = true;
    req.url = "/google/directory" + req.url.slice("/google/workspace".length);
    return next();
  }

  // --- ClassPilot teaching sessions (must run before GoPilot /sessions) ---
  if (p === "/sessions/start" && m === "POST") {
    req.url = "/classpilot/teaching-sessions/start";
    return next();
  }
  if (p === "/sessions/end" && m === "POST") {
    req.url = "/classpilot/teaching-sessions/end";
    return next();
  }
  if (p.startsWith("/sessions/") && p.endsWith("/resync") && m === "POST") {
    req.url = "/classpilot/teaching-sessions" + req.url.slice("/sessions".length);
    return next();
  }
  if (p === "/sessions/active" && m === "GET") {
    req.url = "/classpilot/teaching-sessions/active";
    return next();
  }
  if (p === "/sessions/all" && m === "GET") {
    req.url = "/classpilot/sessions/all";
    return next();
  }

  // --- GoPilot /dismissal/* → /gopilot/dismissal/* ---
  if (p.startsWith("/dismissal/")) {
    req.url = "/gopilot" + req.url;
    return next();
  }

  // --- GoPilot /sessions/sessions* → /gopilot/dismissal/sessions* (legacy doubled prefix) ---
  if (p.startsWith("/sessions/sessions")) {
    req.url = "/gopilot/dismissal" + req.url.slice("/sessions".length);
    return next();
  }
  // --- GoPilot /sessions/queue/* → /gopilot/dismissal/queue/* ---
  if (p.startsWith("/sessions/queue/")) {
    req.url = "/gopilot/dismissal" + req.url.slice("/sessions".length);
    return next();
  }

  // --- ClassPilot extension endpoints (no prefix) ---
  if (p === "/school/status") { req.url = "/classpilot" + req.url; return next(); }
  if (p === "/register" && m === "POST") { req.url = "/classpilot" + req.url; return next(); }

  // --- ClassPilot route aliases (frontends call without /classpilot prefix) ---
  if (p === "/devices" || p.startsWith("/devices/")) { req.url = "/classpilot" + req.url; return next(); }
  if (p.startsWith("/device/")) { req.url = "/classpilot" + req.url; return next(); }
  if (p.startsWith("/remote/")) { req.url = "/classpilot" + req.url; return next(); }
  if (p === "/heartbeats" || p.startsWith("/heartbeats/")) { req.url = "/classpilot" + req.url; return next(); }
  if (p.startsWith("/extension/")) { req.url = "/classpilot" + req.url; return next(); }
  if (p === "/register-student") { req.url = "/classpilot" + req.url; return next(); }
  if (p.startsWith("/roster/")) { req.url = "/classpilot" + req.url; return next(); }
  // Temporary compatibility alias for already-cached Student Data clients.
  // Keep this exact: new sub-routes use their canonical /classpilot prefix.
  if (p === "/student-data" && m === "GET") { req.url = "/classpilot" + req.url; return next(); }
  if (p.startsWith("/student-analytics")) { req.url = "/classpilot" + req.url; return next(); }
  if (p === "/groups" || p.startsWith("/groups/")) {
    req.url = "/classpilot/groups" + req.url.slice("/groups".length);
    return next();
  }
  if (p.startsWith("/subgroups/")) {
    req.url = "/classpilot/groups" + req.url;
    return next();
  }
  if (p === "/flight-paths" || p.startsWith("/flight-paths/")) {
    req.url = "/classpilot/flight-paths" + req.url.slice("/flight-paths".length);
    return next();
  }
  if (p === "/block-lists" || p.startsWith("/block-lists/")) {
    req.url = "/classpilot/flight-paths/block-lists" + req.url.slice("/block-lists".length);
    return next();
  }
  if (p.startsWith("/chat/")) { req.url = "/classpilot" + req.url; return next(); }
  if (p === "/commands" || p.startsWith("/commands/")) { req.url = "/classpilot" + req.url; return next(); }
  if (p === "/coverage" || p.startsWith("/coverage/")) { req.url = "/classpilot" + req.url; return next(); }
  if (p.startsWith("/student/")) { req.url = "/classpilot" + req.url; return next(); }
  if (p.startsWith("/polls/")) { req.url = "/classpilot" + req.url; return next(); }
  if (p.startsWith("/checkin/")) { req.url = "/classpilot" + req.url; return next(); }
  if (p === "/dashboard-tabs" || p.startsWith("/dashboard-tabs/")) {
    req.url = "/classpilot/teacher" + req.url;
    return next();
  }
  // /teacher/* → /classpilot/teacher/* (for chat and dashboard routes)
  if (p.startsWith("/teacher/")) { req.url = "/classpilot" + req.url; return next(); }
  // /settings → ClassPilot teacher settings
  if (p === "/settings" || p.startsWith("/settings/")) {
    req.url = "/classpilot/teacher" + req.url;
    return next();
  }

  // --- GoPilot school-scoped Google routes ---
  // /schools/:uuid/google/<sub> → set X-School-Id header and rewrite to correct Google route
  const googleSchoolMatch = p.match(
    /^\/schools\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/google\/(.+?)(\?.*)?$/i
  );
  if (googleSchoolMatch) {
    const schoolId = googleSchoolMatch[1]!;
    const sub = googleSchoolMatch[2]!;
    req.headers["x-school-id"] = schoolId;
    const googleMap: Record<string, string> = {
      "auth-url": "/google/auth-url",
      "status": "/google/status",
      "disconnect": "/google/disconnect",
      "roster-connector/setup-info": "/google/roster-connector/setup-info",
      "roster-connector/status": "/google/roster-connector/status",
      "roster-connector/verify": "/google/roster-connector/verify",
      "roster-connector": "/google/roster-connector",
      "courses": "/google/classroom/courses",
      "sync": "/google/classroom/sync",
      "org-units": "/google/directory/orgunits",
      "workspace-users": "/google/directory/users",
      "import-users": "/google/directory/import",
      "import-staff": "/google/directory/import-staff",
      "import-org-units": "/google/directory/import-orgunits",
    };
    const mapped = googleMap[sub];
    if (mapped) {
      res.locals.goPilotSetup = true;
      const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
      req.url = mapped + qs;
      return next();
    }
  }

  // --- GoPilot school-scoped routes ---
  // /schools/:uuid/<resource> → set X-School-Id header and rewrite to canonical path
  const schoolMatch = p.match(
    /^\/schools\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(homerooms|students|staff|family-groups|sessions|members|settings|invite|custody-alerts|parent-requests|parents|bus-routes)(\/.*)?$/i
  );
  if (schoolMatch) {
    const schoolId = schoolMatch[1]!;
    const resource = schoolMatch[2]!;
    const rest = schoolMatch[3] ?? "";
    req.headers["x-school-id"] = schoolId;
    // Downstream compatibility routes use this server-owned marker to apply
    // GoPilot's effective-role policy instead of generic base-role auth.
    res.locals.goPilotSetup = true;
    const map: Record<string, string> = {
      "homerooms": "/homerooms",
      "students": "/gopilot/students",
      "staff": "/users/staff",
      "family-groups": "/gopilot/family-groups",
      "sessions": "/gopilot/dismissal/sessions",
      "members": "/users/members",
      "settings": "/compat/school-settings",
      "invite": "/compat/invite",
      "custody-alerts": "/gopilot/pickups/custody-alerts",
      "parent-requests": "/compat/parent-requests",
      "parents": "/compat/parents",
      "bus-routes": "/gopilot/bus-routes",
    };
    const newBase = map[resource];
    if (newBase) {
      const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
      req.url = newBase + rest + qs;
      return next();
    }
  }

  // --- GoPilot root-level aliases ---
  // /pickups/:id → /gopilot/pickups/:id
  if (p.startsWith("/pickups/")) {
    req.url = "/gopilot/pickups" + req.url.slice("/pickups".length);
    return next();
  }
  // /changes/:id → /gopilot/changes/:id
  if (p.startsWith("/changes/")) {
    req.url = "/gopilot/changes" + req.url.slice("/changes".length);
    return next();
  }
  // /family-groups → /gopilot/family-groups
  if (p === "/family-groups" || p.startsWith("/family-groups/")) {
    req.url = "/gopilot" + req.url;
    return next();
  }
  // /queue/* → dismissal queue
  if (p.startsWith("/queue/")) {
    req.url = "/gopilot/dismissal" + req.url;
    return next();
  }
  // /students/:id/pickups → /gopilot/pickups/student/:id
  const pickupMatch = p.match(/^\/students\/([^/]+)\/pickups$/);
  if (pickupMatch) {
    const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
    req.url = `/gopilot/pickups/student/${pickupMatch[1]}${qs}`;
    return next();
  }
  // /students/:id/custody-alerts → /gopilot/pickups/student/:id/custody-alert
  const custodyMatch = p.match(/^\/students\/([^/]+)\/custody-alerts?$/);
  if (custodyMatch) {
    const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
    req.url = `/gopilot/pickups/student/${custodyMatch[1]}/custody-alert${qs}`;
    return next();
  }

  next();
});

// ============================================================================
// Route Mounts
// ============================================================================

// Auth routes (login, register, /me, logout)
router.use("/auth", authRoutes);

// School management (CRUD, settings, licenses, grades)
router.use("/schools", schoolRoutes);

// Bounded current-day calendar notice, authorized separately for each product.
router.use("/classpilot/school-day-status", createSchoolDayStatusRouter("classpilot"));
router.use("/passpilot/school-day-status", createSchoolDayStatusRouter("passpilot"));
router.use("/gopilot/school-day-status", createSchoolDayStatusRouter("gopilot"));

// Student management (CRUD, bulk, CSV import)
router.use("/students", studentRoutes);

// User/staff management (profile, staff CRUD, memberships)
router.use("/users", userRoutes);
router.use("/users", staffAssignmentLifecycleRoutes);

// PassPilot - Hall passes
router.use("/passpilot/passes", passRoutes);
router.use("/passpilot/kiosk", kioskRoutes);
router.use("/passpilot/classes", passpilotClassRoutes);
router.use("/passpilot/indicators", passpilotIndicatorRoutes);
router.use("/passpilot/admin/class-migration", passpilotClassMigrationRoutes);
router.use("/passpilot/admin/settings", passpilotSettingsRoutes);
// Steps aside (unknown-route 404) unless PASSPILOT_RULES_MODE is on and admitted.
router.use("/passpilot/admin/rules", passpilotRulesRoutes);
router.use("/passpilot/appointments", passpilotAppointmentRoutes);
router.use("/passpilot/reports", passpilotReportRoutes);
router.use("/passpilot/school-year", passpilotSchoolYearRoutes);
// Compatibility alias used by the existing PassPilot web client. Keep this
// pointed at the same strict handler; do not reintroduce the legacy broad
// school-update schema here.
router.use("/admin/settings", passpilotActiveGradeLevelsCompatibilityRouter);
router.use("/admin/settings", passpilotLegacySettingsCompatibilityRouter);
router.use("/admin/settings", passpilotSettingsRoutes);
router.use("/passes", passRoutes);
router.use("/kiosk", kioskRoutes);

// GoPilot - Dismissal management (canonical mounts)
router.use("/gopilot/homerooms", homeroomRoutes);
router.use("/gopilot/dismissal", dismissalRoutes);
router.use("/gopilot/dismissal", changeRoutes);
router.use("/gopilot", changeRoutes);
router.use("/gopilot/pickups", pickupRoutes);
router.use("/gopilot/bus-routes", busRouteRoutes);
router.use("/gopilot/settings", gopilotSettingsRoutes);
router.use("/gopilot/students", gopilotStudentRoutes);
router.use("/gopilot/instructional-calendar", gopilotInstructionalCalendarRoutes);
router.use("/gopilot", familyRoutes);

// GoPilot root-level aliases (dismissal sessions/queue, changes, homerooms)
router.use("/homerooms", homeroomRoutes);
router.use("/", dismissalRoutes);
router.use("/", changeRoutes);

// ClassPilot - Classroom monitoring & management
router.use("/classpilot/native", nativeRoutes);
router.use("/classpilot/windows", windowsRoutes);
router.use("/classpilot", deviceRoutes);
router.use("/classpilot", liveViewTelemetryRoutes);
router.use("/classpilot", monitoringRoutes);
router.use("/classpilot", clientHealthRoutes);
router.use("/classpilot/teaching-sessions", teachingSessionRoutes);
router.use("/classpilot/admin/classes", adminClassRoutes);
// Steps aside (unknown-route 404) unless CLASSPILOT_DIGITAL_USAGE_MODE is on and admitted.
router.use("/classpilot/admin/usage", classpilotAdminUsageRoutes);
router.use("/classpilot/admin/scheduling", schedulingRoutes);
router.use("/classpilot/admin/schedule-profiles", scheduleProfileRoutes);
router.use("/classpilot/monitoring-interruptions", monitoringInterruptionRoutes);
router.use("/classpilot/safety-center", safetyCenterRoutes);
router.use("/classpilot/roster-integrations", rosterIntegrationRoutes);
router.use("/classpilot/students", studentBrowsingHistoryRoutes);
router.use("/classpilot/admin/instructional-calendar", instructionalCalendarRoutes);
router.use("/classpilot/admin/sso-policy", classpilotSsoPolicyRoutes);
router.use("/classpilot/groups", groupRoutes);
router.use("/classpilot/flight-paths", flightPathRoutes);
router.use("/classpilot/apps", classpilotAppsRoutes);
router.use("/classpilot", chatRoutes);
router.use("/classpilot", classToolsRoutes);
router.use("/classpilot", commandsRoutes);
router.use("/classpilot", screenShareRoutes);
router.use("/classpilot", coverageRoutes);
router.use("/classpilot", scheduledSupervisionRoutes);
router.use("/classpilot", dashboardActivityRoutes);
router.use("/classpilot", scheduledConflictRoutes);
router.use("/classpilot/teacher", dashboardRoutes);
router.use("/classpilot", classpilotSettingsRoutes);
router.use("/classpilot/discipline-records", schoolDisciplineRoutes);
router.use("/classpilot/student-information", studentInformationRoutes);
router.use("/classpilot", competitiveRoutes);
router.use("/classpilot", monitoringEventRoutes);
router.use("/classpilot/schedule-changes", scheduleChangeRoutes);
router.use("/classpilot/today-schedule", todayScheduleRoutes);

// Admin - Super admin panel
router.use("/admin/monitoring", superAdminMonitoringRoutes);
router.use("/admin/soc2", superAdminSoc2Routes);
router.use("/admin/seat-invoices", seatInvoiceRoutes);
router.use("/admin", superAdminRoutes);
router.use("/onboarding", onboardingRoutes);
router.use("/admin/inquiries", schoolInquiryRoutes);
router.use("/admin/school-inquiries", schoolInquiryRoutes);
router.use("/admin/billing", billingRoutes);
router.use("/admin/attendance", attendanceRoutes);

// Google integrations
router.use("/google", googleOAuthRoutes);
router.use("/google/roster-connector/classroom-access", googleClassroomAccessRoutes);
router.use("/google/roster-connector", googleRosterConnectorRoutes);
router.use("/google/classroom", googleClassroomRoutes);
router.use("/google/directory", googleDirectoryRoutes);
router.use("/google/workspace-audit", googleWorkspaceAuditRoutes);

// AI Chat assistant (must be before compat catch-all)
router.use("/ai-chat", aiChatRoutes);

// MailPilot — ClassPilot Email Safety Monitoring (add-on)
// Pub/Sub webhook is public (bearer-token auth); setup + alerts require admin.
router.use("/mailpilot/pubsub", mailpilotPubsubRoutes);
router.use("/mailpilot", mailpilotSetupRoutes);
router.use("/mailpilot", mailpilotAlertsRoutes);

// Compatibility routes for missing features
router.use("/mydesk", myDeskRoutes);
router.use("/compat", compatRoutes);

// Compatibility aliases (grades, teachers, admin features)
router.use("/", compatRoutes);

export default router;
