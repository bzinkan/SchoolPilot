import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  varchar,
  timestamp,
  boolean,
  integer,
  index,
  unique,
  uniqueIndex,
  jsonb,
  uuid,
  check,
} from "drizzle-orm/pg-core";
import type { SchoolAppearance } from "../services/classpilotThemes.js";

// ============================================================================
// Settings - School-wide settings (from ClassPilot, extended for all products)
// ============================================================================
export type InstructionalCalendarMonthSettings = {
  revision: number;
  nonInstructionalDates: string[];
  updatedAt: string;
  updatedBy: string | null;
};

export type InstructionalCalendarSettings = Record<
  string,
  InstructionalCalendarMonthSettings
>;

export const settings = pgTable("settings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  schoolId: text("school_id").notNull().unique(),
  schoolName: text("school_name").notNull(),
  wsSharedKey: text("ws_shared_key").notNull(),
  retentionHours: text("retention_hours").notNull().default("720"),
  blockedDomains: text("blocked_domains")
    .array()
    .default(sql`'{}'::text[]`),
  allowedDomains: text("allowed_domains")
    .array()
    .default(sql`'{}'::text[]`),
  ipAllowlist: text("ip_allowlist")
    .array()
    .default(sql`'{}'::text[]`),
  gradeLevels: text("grade_levels")
    .array()
    .default(sql`'{6,7,8,9,10,11,12}'::text[]`),
  maxTabsPerStudent: text("max_tabs_per_student"),
  activeFlightPathId: text("active_flight_path_id"),
  enableTrackingHours: boolean("enable_tracking_hours").default(false),
  trackingStartTime: text("tracking_start_time").default("08:00"),
  trackingEndTime: text("tracking_end_time").default("15:00"),
  schoolTimezone: text("school_timezone").default("America/New_York"),
  trackingDays: text("tracking_days")
    .array()
    .default(
      sql`'{Monday,Tuesday,Wednesday,Thursday,Friday}'::text[]`
    ),
  afterHoursMode: text("after_hours_mode")
    .notNull()
    .default("off")
    .$type<"off" | "limited" | "full">(),
  handRaisingEnabled: boolean("hand_raising_enabled").default(true),
  studentMessagingEnabled: boolean("student_messaging_enabled").default(true),
  allowTeacherManualToday: boolean("allow_teacher_manual_today").notNull().default(false),
  privateChatEpoch: integer("private_chat_epoch").notNull().default(1),
  privateChatLifecycleRequired: boolean("private_chat_lifecycle_required").notNull().default(false),
  pauseChatDuringTesting: boolean("pause_chat_during_testing").notNull().default(true),
  aiSafetyEmailsEnabled: boolean("ai_safety_emails_enabled").default(true),
  centralEmailRecipientUserId: text("central_email_recipient_user_id"),
  autoBlockUnsafeUrls: boolean("auto_block_unsafe_urls").default(true),
  parentTransparencyEnabled: boolean("parent_transparency_enabled").default(false),
  parentDigestCadence: text("parent_digest_cadence")
    .notNull()
    .default("weekly")
    .$type<"weekly">(),
  parentDigestIncludesSafety: boolean("parent_digest_includes_safety").default(false),
  parentDigestIncludesPassDismissal: boolean("parent_digest_includes_pass_dismissal").default(true),
  parentDigestLastSentAt: timestamp("parent_digest_last_sent_at"),
  // Device enrollment secret — when enrollmentKeyRequired is true, the
  // unauthenticated /extension/register endpoint requires the matching key
  // (placed in the school's managed Chrome extension policy). Off by default so
  // existing deployments are unaffected. See docs/SECURITY-device-enrollment-secret-spec.md
  enrollmentKey: text("enrollment_key"),
  enrollmentKeyRequired: boolean("enrollment_key_required").notNull().default(false),
  sharedChromebookSignInEnabled: boolean("shared_chromebook_sign_in_enabled").notNull().default(false),
  sharedChromebookLoginMethod: text("shared_chromebook_login_method")
    .notNull()
    .default("name_pin")
    .$type<"email_id" | "name_pin">(),
  sharedChromebookPinLoginEnabled: boolean("shared_chromebook_pin_login_enabled").notNull().default(false),
  // When false (default), device registration only succeeds for students an IT
  // admin has already imported — an unknown email is rejected, never auto-created.
  // A school can opt into zero-touch auto-enrollment by setting this true.
  autoEnrollStudents: boolean("auto_enroll_students").notNull().default(false),
  passpilotClassSource: text("passpilot_class_source")
    .notNull()
    .default("legacy_grades")
    .$type<"legacy_grades" | "classpilot_groups">(),
  passpilotClassCutoverAt: timestamp("passpilot_class_cutover_at", {
    withTimezone: true,
  }),
  passpilotClassMigrationRevision: integer("passpilot_class_migration_revision")
    .notNull()
    .default(0),
  passpilotCanonicalWritesAt: timestamp("passpilot_canonical_writes_at", {
    withTimezone: true,
  }),
  instructionalCalendar: jsonb("instructional_calendar")
    .notNull()
    .default(sql`'{}'::jsonb`)
    .$type<InstructionalCalendarSettings>(),
  classpilotScheduleChangesTeacherRequestsEnabled: boolean(
    "classpilot_schedule_changes_teacher_requests_enabled"
  ).notNull().default(false),
  classpilotScheduleChangesAdminApprovalRequired: boolean(
    "classpilot_schedule_changes_admin_approval_required"
  ).notNull().default(true),
  classpilotScheduleChangesSameDayCutoff: text(
    "classpilot_schedule_changes_same_day_cutoff"
  ).notNull().default("07:00"),
  classpilotScheduleChangesSameDayCutoffEnforced: boolean(
    "classpilot_schedule_changes_same_day_cutoff_enforced"
  ).notNull().default(true),
  classpilotScheduleChangesReasonRequired: boolean(
    "classpilot_schedule_changes_reason_required"
  ).notNull().default(true),
  classpilotScheduleChangesRevision: integer(
    "classpilot_schedule_changes_revision"
  ).notNull().default(0),
  classpilotSsoPolicy: jsonb("classpilot_sso_policy")
    .notNull()
    .default(sql`'{"schemaVersion":1,"enabled":false,"defaultProfileId":"clever","attemptTtlSeconds":300,"profiles":[{"id":"clever","name":"Clever","startUrl":"https://clever.com/","hostRules":[{"hostname":"accounts.google.com","includeSubdomains":false},{"hostname":"clever.com","includeSubdomains":true}]},{"id":"google","name":"Google","startUrl":"https://accounts.google.com/","hostRules":[{"hostname":"accounts.google.com","includeSubdomains":false}]}]}'::jsonb`)
    .$type<unknown>(),
  classpilotSsoPolicyRevision: integer("classpilot_sso_policy_revision")
    .notNull()
    .default(0),
  // ClassPilot dashboard appearance governance; null means every default.
  appearance: jsonb("appearance").$type<SchoolAppearance | null>(),
}, (table) => [
  check(
    "settings_cp_appearance_object_check",
    sql`${table.appearance} IS NULL OR jsonb_typeof(${table.appearance}) = 'object'`
  ),
  check(
    "settings_passpilot_class_source_check",
    sql`${table.passpilotClassSource} IN ('legacy_grades', 'classpilot_groups')`
  ),
  check(
    "settings_passpilot_class_migration_revision_check",
    sql`${table.passpilotClassMigrationRevision} >= 0`
  ),
  check(
    "settings_cp_schedule_change_cutoff_check",
    sql`${table.classpilotScheduleChangesSameDayCutoff} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`
  ),
  check(
    "settings_cp_schedule_change_revision_check",
    sql`${table.classpilotScheduleChangesRevision} >= 0`
  ),
  check(
    "settings_cp_sso_policy_object_check",
    sql`jsonb_typeof(${table.classpilotSsoPolicy}) = 'object'`
  ),
  check(
    "settings_cp_sso_policy_revision_check",
    sql`${table.classpilotSsoPolicyRevision} >= 0`
  ),
]);

export type Settings = typeof settings.$inferSelect;
export type InsertSettings = typeof settings.$inferInsert;

// ============================================================================
// Google OAuth Tokens - Shared across products
// ============================================================================
export const googleOAuthTokens = pgTable("google_oauth_tokens", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: text("user_id").notNull().unique(),
  refreshToken: text("refresh_token").notNull(), // Encrypted
  scope: text("scope"),
  tokenType: text("token_type"),
  connectedEmail: text("connected_email"),
  connectedDomain: text("connected_domain"),
  expiryDate: timestamp("expiry_date"),
  createdAt: timestamp("created_at").notNull().default(sql`now()`),
  updatedAt: timestamp("updated_at").notNull().default(sql`now()`),
});

export type GoogleOAuthToken = typeof googleOAuthTokens.$inferSelect;
export type InsertGoogleOAuthToken = typeof googleOAuthTokens.$inferInsert;

// ============================================================================
// Google Roster Connector - IT-managed Domain-Wide Delegation for imports
// ============================================================================
export type GoogleClassroomAccessApproval = {
  schemaVersion: 1;
  approvalId: string;
  approvedByUserId: string;
  approvedAt: string;
  schoolId: string;
  domain: string;
  serviceAccountClientId: string;
  delegatedAdminEmail: string;
};
export const googleRosterConnectors = pgTable(
  "google_roster_connectors",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    schoolId: text("school_id").notNull().unique(),
    domain: text("domain").notNull(),
    delegatedAdminEmail: text("delegated_admin_email"),
    serviceAccountClientId: text("service_account_client_id"),
    approvedScopes: text("approved_scopes")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    classroomAccessApproval: jsonb("classroom_access_approval").$type<GoogleClassroomAccessApproval | null>(),
    authMode: text("auth_mode").notNull().default("service_account_key"),
    status: text("status")
      .notNull()
      .default("unverified")
      .$type<"unverified" | "verified" | "disabled" | "error">(),
    verifiedAt: timestamp("verified_at"),
    lastSyncAt: timestamp("last_sync_at"),
    disabledAt: timestamp("disabled_at"),
    lastError: text("last_error"),
    connectedByUserId: text("connected_by_user_id"),
    createdAt: timestamp("created_at").notNull().default(sql`now()`),
    updatedAt: timestamp("updated_at").notNull().default(sql`now()`),
  },
  (table) => ({
    schoolIdx: index("google_roster_connectors_school_idx").on(table.schoolId),
    statusIdx: index("google_roster_connectors_status_idx").on(table.schoolId, table.status),
  })
);

export type GoogleRosterConnector = typeof googleRosterConnectors.$inferSelect;
export type InsertGoogleRosterConnector = typeof googleRosterConnectors.$inferInsert;

// ============================================================================
// Classroom Courses - Google Classroom sync
// ============================================================================
export const classroomCourses = pgTable(
  "classroom_courses",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    schoolId: text("school_id").notNull(),
    googleCourseId: text("google_course_id").notNull(),
    name: text("name").notNull(),
    section: text("section"),
    room: text("room"),
    descriptionHeading: text("description_heading"),
    ownerId: text("owner_id"),
    gradeId: text("grade_id"), // FK to grades if mapped to a local class
    lastSyncedAt: timestamp("last_synced_at"),
    createdAt: timestamp("created_at").notNull().default(sql`now()`),
  },
  (table) => [
    index("classroom_courses_school_id_idx").on(table.schoolId),
    uniqueIndex("classroom_courses_school_google_unique").on(
      table.schoolId,
      table.googleCourseId
    ),
  ]
);

export type ClassroomCourse = typeof classroomCourses.$inferSelect;
export type InsertClassroomCourse = typeof classroomCourses.$inferInsert;

// ============================================================================
// Classroom Course Students - Enrollment tracking
// ============================================================================
export const classroomCourseStudents = pgTable(
  "classroom_course_students",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    schoolId: text("school_id").notNull(),
    courseId: text("course_id").notNull(),
    studentId: text("student_id").notNull(),
    googleUserId: text("google_user_id"),
    studentEmailLc: text("student_email_lc"),
    createdAt: timestamp("created_at").notNull().default(sql`now()`),
    lastSeenAt: timestamp("last_seen_at").notNull().default(sql`now()`),
  },
  (table) => [
    unique("classroom_course_students_enrollment_unique").on(
      table.schoolId,
      table.courseId,
      table.studentId
    ),
    index("classroom_course_students_school_course_idx").on(
      table.schoolId,
      table.courseId
    ),
    index("classroom_course_students_school_student_idx").on(
      table.schoolId,
      table.studentId
    ),
  ]
);

export type ClassroomCourseStudent =
  typeof classroomCourseStudents.$inferSelect;
export type InsertClassroomCourseStudent =
  typeof classroomCourseStudents.$inferInsert;

// ============================================================================
// Audit Logs - Unified across all products (from ClassPilot)
// ============================================================================
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    // Nullable: system-level events like failed-login-for-unknown-user
    // don't belong to a specific school.
    schoolId: text("school_id"),
    // Nullable: failed-login attempts may not have a user record.
    userId: text("user_id"),
    userEmail: text("user_email"),
    userRole: text("user_role"),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    entityName: text("entity_name"),
    changes: jsonb("changes"),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at").notNull().default(sql`now()`),
  },
  (table) => [
    index("audit_logs_school_id_idx").on(table.schoolId),
    index("audit_logs_created_at_idx").on(table.createdAt),
    index("audit_logs_action_idx").on(table.action),
    index("audit_logs_user_id_idx").on(table.userId),
  ]
);

export type AuditLog = typeof auditLogs.$inferSelect;
export type InsertAuditLog = typeof auditLogs.$inferInsert;

// ============================================================================
// Security Events - Breach detection monitor findings
// Populated by the security monitor (runs every 5 min). Any detection here
// should be reviewed by a human — automatic actions are intentionally limited.
// ============================================================================
export const securityEvents = pgTable(
  "security_events",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    // Detection metadata
    detectedAt: timestamp("detected_at").notNull().default(sql`now()`),
    eventType: text("event_type").notNull(),
    // "failed_auth_spike" | "cross_school_access" | "bulk_export" |
    // "off_hours_admin" | "pii_in_error_log" | "unusual_student_query" | "rate_limit_abuse"
    severity: text("severity").notNull(), // "low" | "medium" | "high" | "critical"
    // What triggered it
    schoolId: text("school_id"),
    userId: text("user_id"),
    userEmail: text("user_email"),
    ipAddress: text("ip_address"),
    // Evidence / context
    summary: text("summary").notNull(),
    details: jsonb("details"), // { count, threshold, sampleQuery, etc. }
    // Response tracking
    status: text("status").notNull().default("open"), // open | investigating | resolved | false_positive
    resolvedAt: timestamp("resolved_at"),
    resolvedBy: text("resolved_by"),
    resolutionNotes: text("resolution_notes"),
    // Alerting state
    alertSent: boolean("alert_sent").notNull().default(false),
  },
  (table) => [
    index("security_events_detected_at_idx").on(table.detectedAt),
    index("security_events_event_type_idx").on(table.eventType),
    index("security_events_severity_idx").on(table.severity),
    index("security_events_status_idx").on(table.status),
    index("security_events_school_id_idx").on(table.schoolId),
  ]
);

export type SecurityEvent = typeof securityEvents.$inferSelect;
export type InsertSecurityEvent = typeof securityEvents.$inferInsert;

// ============================================================================
// Auth Lockouts — email-keyed, global (no school_id), persists across restarts.
// Written via raw SQL in services/accountLockout.ts and created by startup SQL
// in index.ts; defined here so drizzle-kit push doesn't propose dropping it.
// ============================================================================
export const authLockouts = pgTable(
  "auth_lockouts",
  {
    emailLc: text("email_lc").primaryKey(),
    failedAttempts: integer("failed_attempts").notNull().default(0),
    firstFailAt: timestamp("first_fail_at").notNull().default(sql`now()`),
    lockedUntil: timestamp("locked_until"),
    updatedAt: timestamp("updated_at").notNull().default(sql`now()`),
  },
  (table) => [index("auth_lockouts_locked_until_idx").on(table.lockedUntil)]
);

export type AuthLockout = typeof authLockouts.$inferSelect;

// ============================================================================
// Error Logs - Durable record of every error the ErrorMonitor sees.
// The ErrorMonitor keeps only a 5-minute in-memory window for alerting; this
// table is the persistent, queryable copy so a developer can pinpoint exactly
// which request / user / school / line failed long after it happened.
// Lives in the school's own database (not a third-party) — same FERPA posture
// as audit_logs. Purged on a retention schedule by the scheduler.
// ============================================================================
export const errorLogs = pgTable(
  "error_logs",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    category: text("category").notNull(), // ErrorCategory: api_error, fatal_process_error, etc.
    message: text("message").notNull(),
    stack: text("stack"),
    // Request correlation — ties this error to a specific request + actor
    requestId: text("request_id"),
    method: text("method"),
    path: text("path"),
    statusCode: integer("status_code"),
    schoolId: text("school_id"),
    userId: text("user_id"),
    // Any extra context passed to trackError() (job name, recipient, etc.)
    context: jsonb("context"),
    createdAt: timestamp("created_at").notNull().default(sql`now()`),
  },
  (table) => [
    index("error_logs_created_at_idx").on(table.createdAt),
    index("error_logs_category_idx").on(table.category),
    index("error_logs_request_id_idx").on(table.requestId),
    index("error_logs_school_id_idx").on(table.schoolId),
  ]
);

export type ErrorLog = typeof errorLogs.$inferSelect;
export type InsertErrorLog = typeof errorLogs.$inferInsert;

// ============================================================================
// Import Runs - Durable outcome of every roster import (Workspace / Classroom
// / direct). Answers "did the import work, and if not, which rows failed and
// why" — including the silent case where Google returns 0 users (wrong OU /
// missing permission). Lives in the school's own DB (same posture as
// audit_logs, which already stores user emails). Purged on a retention
// schedule by the scheduler.
// ============================================================================
export const importRuns = pgTable(
  "import_runs",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    schoolId: text("school_id").notNull(),
    userId: text("user_id"), // who triggered the import
    requestId: text("request_id"), // correlation id (ties to logs)
    source: text("source").notNull(), // workspace_directory | workspace_direct | classroom
    scope: text("scope"), // OU path / course id(s) / "all" — non-PII descriptor
    totalFound: integer("total_found").notNull().default(0),
    imported: integer("imported").notNull().default(0),
    updated: integer("updated").notNull().default(0),
    skipped: integer("skipped").notNull().default(0),
    // Per-row failures: [{ email, reason }] — capped. Roster data the school
    // owns (same as students.email / audit_logs.userEmail).
    failures: jsonb("failures"),
    // Non-PII flags, e.g. ["google_returned_zero_users"].
    warnings: jsonb("warnings"),
    createdAt: timestamp("created_at").notNull().default(sql`now()`),
  },
  (table) => [
    index("import_runs_school_created_idx").on(table.schoolId, table.createdAt),
    index("import_runs_created_at_idx").on(table.createdAt),
  ]
);

export type ImportRun = typeof importRuns.$inferSelect;
export type InsertImportRun = typeof importRuns.$inferInsert;

// ============================================================================
// ClassPilot Competitive Safety Spine
// ============================================================================
export const studentSafetyCases = pgTable(
  "student_safety_cases",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    schoolId: text("school_id").notNull(),
    studentId: text("student_id").notNull(),
    title: text("title").notNull(),
    severity: text("severity").notNull().default("medium"),
    status: text("status").notNull().default("open"),
    openedBy: text("opened_by"),
    closedBy: text("closed_by"),
    openedAt: timestamp("opened_at").notNull().default(sql`now()`),
    closedAt: timestamp("closed_at"),
    summary: text("summary"),
    metadata: jsonb("metadata"),
    revision: integer("revision").notNull().default(0),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedBy: text("acknowledged_by"),
    assignedTo: text("assigned_to"),
    resolutionNote: text("resolution_note"),
    mergedInto: text("merged_into"),
  },
  (table) => [
    index("student_safety_cases_school_status_idx").on(table.schoolId, table.status),
    index("student_safety_cases_student_idx").on(table.studentId),
    index("student_safety_cases_opened_idx").on(table.openedAt),
    unique("student_safety_cases_school_id_unique").on(table.schoolId, table.id),
    unique("safety_case_student_parent_idx").on(table.schoolId, table.id, table.studentId),
    uniqueIndex("safety_one_open_case_idx").on(table.schoolId, table.studentId).where(sql`${table.status} = 'open'`),
  ]
);

export const studentTimelineEvents = pgTable(
  "student_timeline_events",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    schoolId: text("school_id").notNull(),
    studentId: text("student_id").notNull(),
    caseId: text("case_id"),
    eventType: text("event_type").notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id"),
    title: text("title").notNull(),
    summary: text("summary"),
    severity: text("severity"),
    actorUserId: text("actor_user_id"),
    metadata: jsonb("metadata"),
    occurredAt: timestamp("occurred_at").notNull().default(sql`now()`),
    createdAt: timestamp("created_at").notNull().default(sql`now()`),
  },
  (table) => [
    index("student_timeline_events_school_occurred_idx").on(table.schoolId, table.occurredAt),
    index("student_timeline_events_student_occurred_idx").on(table.studentId, table.occurredAt),
    index("student_timeline_events_case_idx").on(table.caseId),
    index("student_timeline_events_type_idx").on(table.eventType),
  ]
);

export const classpilotAiDecisions = pgTable(
  "classpilot_ai_decisions",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    schoolId: text("school_id").notNull(),
    studentId: text("student_id"),
    deviceId: text("device_id"),
    heartbeatId: text("heartbeat_id"),
    url: text("url"),
    title: text("title"),
    domain: text("domain"),
    category: text("category"),
    contentCategory: text("content_category"),
    safetyAlert: text("safety_alert"),
    confidence: integer("confidence"),
    reasoning: text("reasoning"),
    matchedRule: text("matched_rule"),
    actionTaken: text("action_taken"),
    teacherIntentSource: text("teacher_intent_source"),
    reviewStatus: text("review_status"),
    reviewNote: text("review_note"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at"),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at").notNull().default(sql`now()`),
  },
  (table) => [
    index("classpilot_ai_decisions_school_created_idx").on(table.schoolId, table.createdAt),
    index("classpilot_ai_decisions_student_created_idx").on(table.studentId, table.createdAt),
    index("classpilot_ai_decisions_heartbeat_idx").on(table.heartbeatId),
    index("classpilot_ai_decisions_review_idx").on(table.reviewStatus),
  ]
);

export const evidenceArtifacts = pgTable(
  "evidence_artifacts",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    schoolId: text("school_id").notNull(),
    studentId: text("student_id").notNull(),
    // Internal authority metadata. Public evidence-packet serializers omit it.
    deviceId: text("device_id"),
    studentSessionId: varchar("student_session_id"),
    bindingVersion: text("binding_version"),
    caseId: text("case_id"),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id"),
    artifactType: text("artifact_type").notNull(),
    status: text("status").notNull().default("available"),
    label: text("label"),
    contentType: text("content_type"),
    content: text("content"),
    metadata: jsonb("metadata"),
    capturedAt: timestamp("captured_at").notNull().default(sql`now()`),
    createdBy: text("created_by"),
  },
  (table) => [
    index("evidence_artifacts_school_student_idx").on(table.schoolId, table.studentId),
    index("evidence_artifacts_exact_binding_idx").on(
      table.schoolId,
      table.studentId,
      table.studentSessionId,
      table.capturedAt
    ),
    index("evidence_artifacts_exact_authority_idx").on(
      table.schoolId,
      table.deviceId,
      table.studentId,
      table.studentSessionId,
      table.capturedAt
    ),
    index("evidence_artifacts_case_idx").on(table.caseId),
    index("evidence_artifacts_source_idx").on(table.sourceType, table.sourceId),
    index("evidence_artifacts_purge_idx")
      .on(table.capturedAt)
      .where(sql`artifact_type = 'screenshot' AND content IS NOT NULL`),
    check(
      "evidence_artifacts_screenshot_exact_authority_check",
      sql`${table.artifactType} <> 'screenshot' OR (
        ${table.deviceId} IS NOT NULL
        AND ${table.studentSessionId} IS NOT NULL
        AND ${table.bindingVersion} IS NOT NULL
        AND ${table.capturedAt} IS NOT NULL
      )`
    ),
  ]
);

export type StudentSafetyCase = typeof studentSafetyCases.$inferSelect;
export type InsertStudentSafetyCase = typeof studentSafetyCases.$inferInsert;
export type StudentTimelineEvent = typeof studentTimelineEvents.$inferSelect;
export type InsertStudentTimelineEvent = typeof studentTimelineEvents.$inferInsert;
export type ClasspilotAiDecision = typeof classpilotAiDecisions.$inferSelect;
export type InsertClasspilotAiDecision = typeof classpilotAiDecisions.$inferInsert;
export type EvidenceArtifact = typeof evidenceArtifacts.$inferSelect;
export type InsertEvidenceArtifact = typeof evidenceArtifacts.$inferInsert;

// ============================================================================
// School Inquiries - Public informational intake for setup/sales follow-up
// ============================================================================
export const schoolInquiries = pgTable(
  "school_inquiries",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    schoolName: text("school_name").notNull(),
    onboarding: jsonb("onboarding").$type<import("../services/onboardingPolicy.js").OnboardingState>(),
    domain: text("domain"),
    contactName: text("contact_name").notNull(),
    contactEmail: text("contact_email").notNull(),
    contactPhone: text("contact_phone"),
    preferredContactMethod: text("preferred_contact_method"),
    adminItEmail: text("admin_it_email"),
    billingEmail: text("billing_email"),
    estimatedStudents: text("estimated_students"),
    interestedProducts: text("interested_products"), // Comma-separated PASSPILOT | GOPILOT | CLASSPILOT
    questions: text("questions"),
    status: text("status").notNull().default("pending"), // pending | contacted | converted | closed
    notes: text("notes"),
    schoolId: text("school_id"), // FK once provisioned
    createdAt: timestamp("created_at").notNull().default(sql`now()`),
    processedAt: timestamp("processed_at"),
    processedBy: text("processed_by"),
  },
  (table) => [
    uniqueIndex("school_inquiries_onboarding_school_idx").on(table.schoolId)
      .where(sql`${table.onboarding} is not null and ${table.schoolId} is not null`),
    index("school_inquiries_status_idx").on(table.status),
    index("school_inquiries_email_idx").on(table.contactEmail),
  ]
);

export type SchoolInquiry = typeof schoolInquiries.$inferSelect;
export type InsertSchoolInquiry = typeof schoolInquiries.$inferInsert;

// ============================================================================
// Express Sessions - For connect-pg-simple session store
// ============================================================================
export const expressSessions = pgTable(
  "session",
  {
    sid: varchar("sid").primaryKey(),
    sess: jsonb("sess").notNull(),
    expire: timestamp("expire").notNull(),
  },
  (table) => [index("session_expire_idx").on(table.expire)]
);
