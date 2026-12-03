import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useDeferredValue } from "react";
import { useQuery, useQueries, useMutation } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Monitor, Users, Activity, Settings as SettingsIcon, LogOut, Calendar, Shield, AlertTriangle, UserCog, Plus, X, GraduationCap, WifiOff, Video, MonitorPlay, TabletSmartphone, Lock, Unlock, Layers, CheckSquare, XSquare, User, UserCheck, List, ShieldBan, Eye, EyeOff, Timer, Clock, BarChart3, Trash2, UsersRound, Filter, Hand, MessageSquareOff, MessageSquare, Send, ClipboardCheck, RefreshCw, ChevronDown } from "lucide-react";
import { Button } from '../../../components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../../components/ui/dropdown-menu';
import { Input } from '../../../components/ui/input';
import { Badge } from '../../../components/ui/badge';
import StudentTile from '../components/StudentTile';
import StudentTileSkeleton from '../components/StudentTileSkeleton';
import VideoPortal from '../components/VideoPortal';
import ScreenshotPreviewDialog from '../components/ScreenshotPreviewDialog';
import { useExpandedScreenshotDetail } from '../hooks/useExpandedScreenshotDetail';
import StudentDetailDrawer from '../components/StudentDetailDrawer';
import WindowsBrowserHistoryDrawer from '../components/WindowsBrowserHistoryDrawer';
import RemoteControlToolbar from '../components/RemoteControlToolbar';
import SupervisionSessionDialog from '../components/SupervisionSessionDialog';
import TemporaryRoomDialog from '../components/TemporaryRoomDialog';
import ClassStartControls from '../components/ClassStartControls';
import DashboardHeader from '../components/DashboardHeader';
import DashboardActivityBar from '../components/DashboardActivityBar';
import DashboardAccountMenu from '../components/DashboardAccountMenu';
import DashboardClassActions from '../components/DashboardClassActions';
import ClassStartReviewDialog from '../components/ClassStartReviewDialog';
import SessionMonitoringReportDialog from '../components/SessionMonitoringReportDialog';
import ClassToolsPanel from '../components/ClassToolsPanel';
import ChatWorkspace from '../components/ChatWorkspace';
import CommandRecipients, { ClassroomSiteReview } from '../components/CommandRecipients';
import { ClassHelp, ClassActivityShortcuts, ClassToolShortcuts } from '../components/ClassToolsContent';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../../components/ui/tabs';
import { Label } from '../../../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../components/ui/select';
import { Textarea } from '../../../components/ui/textarea';
import { useToast } from '../../../hooks/use-toast';
import { useWebRTC } from '../../../hooks/useWebRTC';
import { apiRequest as unboundedApiRequest, queryClient } from '../../../lib/queryClient';
import { getBrowsingActivityTitle } from '../../../lib/browsing-activity';
import { useClassPilotAuth } from '../../../hooks/useClassPilotAuth';
import SchoolDayClosureNotice from '../../../shared/components/SchoolDayClosureNotice';
import { useRestrictionScopePreview } from '../hooks/useRestrictionScopePreview';
import { useStudentClassroomAccessPreview } from '../hooks/useStudentClassroomAccessPreview';
import { classroomFocusPayload, classroomFlightPathPayload, flightPathIncludesClassroom, isClassroomFocusUrl, supportsClassroomFocus } from '../lib/classroomFocus';
import { privateChatLifecycleError, privateChatLifecycleToken, samePrivateChatLifecycle } from '../lib/privateChatLifecycle';
import ClassroomActions from '../components/ClassroomActions';
import AppPicker from '../components/AppPicker';
import AutomaticFlightPathStatus from '../components/AutomaticFlightPathStatus';
import { useAutomaticFlightPathSession } from '../hooks/useAutomaticFlightPathSession';
import { AUTOMATIC_FLIGHT_PATH_SESSION_KEY } from '../lib/automaticFlightPath';
import RestrictionScopeReview from '../components/RestrictionScopeReview';
import StudentClassroomAccessReview from '../components/StudentClassroomAccessReview';
import { teacherPreferencesKey, teacherTabLimitSeed } from '../lib/teachingTools';
import { useRosterGradeSettings } from '../hooks/useRosterGradeSettings';
import { MANUAL_TODAY_QUERY, useManualToday } from '../hooks/useManualToday';
import { activityAuthority, activityAuthorityKey, activityAuthorityQuery, activityLegacyBody, activityParentPath, activityRequestHeaders, activityPurpose, activityPurposeLabel, activityTitle, activityEndLabel, activityEndRequest, activityTransitionKey, normalizeObservableActivities, matchesActivityAuthority, matchesCommandUpdateActivity } from '../lib/dashboardActivity';
import { useScheduledTestingView } from '../lib/useScheduledTestingView';
import { buildAvailableRoster, filterAvailableRoster, NO_AVAILABLE_CLASS, NO_AVAILABLE_GRADE } from '../lib/availableStudents';
import { consumeSupervisionDashboardIntent, hasSupervisionDashboardIntent, withoutSupervisionDashboardIntent } from '../lib/supervisionDashboardNavigation';
import { useLicenses } from '../../../contexts/LicenseContext';
import DashboardThemeNotice from '../components/DashboardThemeNotice';
import { DashboardThemeContext } from '../contexts/DashboardThemeContext';
import { useDashboardTheme } from '../hooks/useDashboardTheme';
import '../dashboardThemes.css';
import ClassPilotSidebar from '../components/ClassPilotSidebar';
import { useAbsentStudents } from '../../../hooks/useAbsentStudents';
import {
  assertTileScreenshotStoreAvailable,
  TILE_BATCH_QUERY_ROOTS,
  TILE_SCREENSHOT_CACHE_GC_MS,
  buildScreenshotCohortPlaceholderData,
  changedTileBindingStudentIds,
  createTileBatchRequests,
  fetchTileBatch,
  indexTileHistory,
  indexTileScreenshots,
  mergeTargetedTileScreenshotResponse,
  normalizedTileControlRevision,
  removeLegacyScreenshotsFromTileBatchData,
  removeStudentsFromTileBatchData,
  retainFreshTileScreenshotsOnNull,
  screenshotCohortPlaceholderData,
  tileBatchRequestShouldPoll,
} from '../lib/tileBatchPolling';
import { createClasspilotScreenshotQueue, classpilotSnapshotRequest, classpilotReconnectDelay, createClasspilotTransportMonitor, selectClasspilotFastStudents } from '../lib/classpilotRecovery';
import {
  purgeAllStudentTileCaches,
  purgeLegacyScreenshotTileCaches,
  reconcileStudentTileBindingCaches,
  scrubStudentTileCaches,
  purgeStudentHistoryTileCaches,
  purgeStudentScreenshotTileCaches,
  purgeStudentTileCaches,
  tileBatchFailureScope,
} from '../lib/tileCachePrivacy';
import { createSubgroupMembersQuery } from '../lib/subgroupMembersQuery';
import {
  applyStudentRealtimeEvents,
  coalesceStudentRealtimeEvents,
  deriveAggregatedStudentsPresentation,
  makeAggregatedStudentsQueryKey,
  mergeAggregatedStudents,
} from '../lib/studentRealtimeCache';
import {
  deriveScreenshotCaptureCadence,
  deriveScreenshotDisplay,
  deriveStudentMonitoringDisplay,
  findNextStudentFreshnessBoundary,
  formatAbsoluteObservedAt,
  lastObservedDomain,
  projectStudentMonitoringDisplays,
  screenshotStaleThresholdMs,
} from '../lib/studentMonitoringDisplay';
import {
  applyTransientCommandUpdate,
  completedStudentIdsFromCommand,
  commandDeliveryFeedback,
  expireTransientCommands,
  findNextTransientExpiry,
  hasPendingTransientAction,
  latestTransientClassroomUiEffect,
  trackTransientCommandResponse,
  transientEntryFeedback,
} from '../lib/commandDeliveryTruth';
import {
  activeTemporaryAllows,
  assertClassroomCommandSelectionIsolation,
  buildSelectionScopeKey,
  buildStudentSignOutCommandRequest,
  classToolsRecipientLabel,
  combineCommandSettlements,
  commandAudienceIsServerDerived,
  commandRecipientsSummary,
  DOMAIN_RESTRICTION_URL_HELP,
  commandSupportsLateSignInRestriction,
  deriveDashboardCapabilities,
  domainRestrictionMessageForStudents,
  effectiveStudentRestrictions,
  exactTabCloseCapability,
  flightPathApplyCapability,
  isLateSignInRestrictionTarget,
  isStudentUrlOffTask,
  lateSignInRestrictionGateEnabled,
  normalizeSessionFabState,
  parseTabSelectionKey,
  partitionCurrentPageWaypointTargets,
  planRecipientSend,
  RECIPIENTS_MISSING_MESSAGE,
  RECIPIENTS_SCOPE_CHANGED_MESSAGE,
  RECIPIENTS_UNAVAILABLE_MESSAGE,
  recipientDialogRefusalMessage,
  recipientSnapshotLabel,
  recipientsRestoredMessage,
  recordSelectionLoss,
  resolveCommandTargets,
  resolveStudentSignOutTargets,
  SELECTION_CLEARED_TARGET_LABEL,
  selectionLossActionLabel,
  selectionLossBlocksFallback,
  selectionLostMessage,
  selectionScopeKeepsBoundary,
  signOutOnlySelectionLabel,
  snapshotCommandRecipients,
  snapshotRecipientNames,
  studentSignOutSelectionBinding,
  studentSupportsCapability,
  studentSupportsScheduledClassroom,
  studentSignOutCommandPayload,
  sessionFabSettingsPayload,
  tabLimitCommandPayload,
  tabSelectionKey,
  toolbarScreenCommand,
  uniqueStudentsById,
} from '../lib/dashboardCommandContext';
import {
  className as scheduleClassName,
  effectiveWindow,
  formatWindow as formatScheduleWindow,
  invalidateScheduleChanges,
  scheduleChangeApi,
  scheduleChangeKeys,
  unwrapToday,
} from '../lib/scheduleChanges';
import { useObservationLease, CLASSPILOT_TRANSPORT_RECOVERED_EVENT } from '../hooks/useObservationLease';
import { useDesktopMetadata } from '../hooks/useDesktopMetadata';
import { useWindowsBrowsers } from '../hooks/useWindowsBrowsers';
import { projectWindowsBrowserStudent, windowsBrowserScopeKey, windowsBrowserSources, windowsBrowserSourceKey,
  partitionWindowsBrowserCommand, WINDOWS_POLICY_COMMANDS, WINDOWS_TAB_COMMANDS, windowsBrowserLabel,
  pendingWindowsCommandOutcomes, readWindowsCommandOutcome, windowsLegacyOwner } from '../lib/windowsBrowsers';
import { desktopSourceKey } from '../lib/nativeDesktop';
import { useClasspilotPreviewRecovery } from '../hooks/useClasspilotPreviewRecovery';
import { useClassTools } from '../hooks/useClassTools';
import { useClasspilotSessionChat } from '../hooks/useClasspilotSessionChat';
import useClasspilotMessageAlert from '../hooks/useClasspilotMessageAlert';
import { chatStudentName, countUnreadByStudent, deriveChatConversations, describeChatReplyError, looksLikeQuestion } from '../lib/chatThreads';
import { broadcastButtonLabel, buildMessagingRoster, longestWaitingUnreadId } from '../lib/chatRoster';
import { compareStudentsByLastName } from '../lib/studentOrder';
import { mergeCommandUpdateIntoBatches, mergeFabSettingsResponse } from '../lib/dashboardCommandContext';
import { checkedRestrictionRecipients, classroomSiteReviewKey, currentPageFocusTarget, flightPathStartingUrl, reviewFlightPathSites, deriveTileLockControl, exactTabPayload, reviewClassroomSites, tabActionFeedback, exactTabPayloadForStudents, exactTabCapability, tileFocusLifecycleObserved, tileFocusTelemetryObservedAt, focusSelectionHint } from '../lib/focusControls';
import { runTileLockAction, tileLockAuthorityKey } from '../lib/tileLockActions';
import {
  classpilotObservationSessionEligible,
  claimedPreviewContextsFromRoster,
  classpilotSessionSubscriptionEligible,
  classpilotSessionAuthorityKey,
  clearTileReadDenials,
  createCoalescedClasspilotRefresh,
  deniedTileStudentIds,
  isClasspilotSessionUnavailable,
  isCurrentScreenshotRead,
  isStudentScreenshotReadEligible,
  isStudentTilePrivacyRevoked,
  recordTileReadDenial,
  retireChangedTileReadDenials,
  tileReadAuthorityMap,
  tileRequestWithoutDeniedStudents,
  unavailableClassCapabilities,
} from '../lib/classpilotReadRecovery';
import { useTileViewport } from '../hooks/useTileViewport';
import { classpilotReconciliationIntervalMs } from '../lib/monitoringReconciliation';
import { reconcileGraceCohort } from '../lib/graceReconciliation';
import { mergeTeachingResourceOptions, teachingResourceBadge } from '../lib/teachingResourceLibrary';

const EMPTY_LIST = Object.freeze([]);
// Own items first, then School Library items (present only while the library
// is on for the school). Module-level so the query result stays referentially stable.
const selectFlightPathOptions = (data) => mergeTeachingResourceOptions(data, 'flightPaths');
// "This resource only" Waypoints appear only while the server reports
// preciseRestrictionResourcesV1 active for the school (roadmap PR 2).
const selectPreciseRestrictionResourcesEnabled = (data) => data?.features?.preciseRestrictionResources === true;
const selectStudentClassroomAccessEnabled = (data) => data?.features?.studentClassroomAccess === true;
const selectBlockListOptions = (data) => mergeTeachingResourceOptions(data, 'blockLists');
const EMPTY_OBJECT = Object.freeze({});
const EMPTY_TILE_MAP = new Map();
const EMPTY_PICKUP_DATA = Object.freeze({
  students: EMPTY_LIST,
  scheduledCoverageGroups: EMPTY_LIST,
});
const EMPTY_LIVE_VIEW = Object.freeze({
  studentId: null,
  studentName: '',
  stream: null,
  pending: false,
  expanded: false,
});
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const apiRequest = (method, path, body, options) => classpilotSnapshotRequest(unboundedApiRequest, method, path, body, options);
const SESSION_SUBSCRIPTION_ACK_TIMEOUT_MS = 5_000;
const SESSION_SUBSCRIPTION_RETRY_MS = Object.freeze([1_000, 2_000, 5_000, 10_000, 30_000]);
const SCREENSHOT_EVENT_COALESCE_MS = 250;
const SCREENSHOT_EVENT_RATE_LIMIT_MS = 250;
// Retain the WebRTC integration without exposing it in the Dashboard.
// Scheduled classrooms also use passive screenshots as their viewing surface.
const LIVE_VIEW_UI_ENABLED = false;
const CLASSROOM_SELECTION_STORAGE_PREFIX = "classpilot:classroom-selection:v1";
const classroomSelectionCache = new Map();

function normalizeAggregatedStudentsResponse(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object' && Array.isArray(data.students)) return data.students;
  throw new Error('Student data response did not match the expected contract.');
}

function normalizedRequestId(value) {
  if (typeof value !== 'string') return null;
  return REQUEST_ID_PATTERN.test(value) ? value : null;
}

function createRealtimeRequestId(prefix = 'session') {
  const random = globalThis.crypto?.randomUUID?.()
    || `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${String(random).replace(/[^A-Za-z0-9._-]/g, '_')}`.slice(0, 128);
}

function realtimeMessageSessionId(message) {
  return message?.teachingSessionId
    || message?.supervisionContextId
    || message?.sessionId
    || message?.data?.teachingSessionId
    || message?.data?.sessionId
    || message?.data?.supervisionContextId
    || null;
}

function requestIdFromError(error) {
  const bodyRequestId = normalizedRequestId(error?.response?.data?.requestId);
  if (bodyRequestId) return bodyRequestId;

  const headers = error?.response?.headers;
  const headerValue = typeof headers?.get === 'function'
    ? headers.get('x-request-id')
    : headers?.['x-request-id'];
  return normalizedRequestId(headerValue);
}

function classroomSelectionStorageKey(scope, userId, schoolId) {
  if (!scope || !userId || !schoolId) return null;
  return `${CLASSROOM_SELECTION_STORAGE_PREFIX}:${scope}:${encodeURIComponent(userId)}:${encodeURIComponent(schoolId)}`;
}

function readClassroomSelection(storageKey) {
  if (!storageKey) return "";
  if (classroomSelectionCache.has(storageKey)) {
    return classroomSelectionCache.get(storageKey);
  }

  try {
    const groupId = globalThis.window?.sessionStorage?.getItem(storageKey) || "";
    classroomSelectionCache.set(storageKey, groupId);
    return groupId;
  } catch {
    return "";
  }
}

function writeClassroomSelection(storageKey, groupId) {
  if (!storageKey) return;

  if (groupId) classroomSelectionCache.set(storageKey, groupId);
  else classroomSelectionCache.delete(storageKey);

  try {
    const storage = globalThis.window?.sessionStorage;
    if (!storage) return;
    if (groupId) storage.setItem(storageKey, groupId);
    else storage.removeItem(storageKey);
  } catch {
    // Keep the in-memory selection for this SPA lifetime when storage is denied.
  }
}

function pendingTransientControls(entries) {
  return {
    timer: hasPendingTransientAction(entries, 'timer'),
    poll: hasPendingTransientAction(entries, 'poll'),
  };
}

function commandStudentNames(rows) {
  return Object.fromEntries(Array.from(rows)
    .filter((student) => student?.studentId)
    .map((student) => [student.studentId, student.studentName || student.studentEmail || 'Student']));
}

function classStartOverlapData(error) {
  const data = error?.response?.data || error?.data || null;
  if (data?.code !== "CLASS_ROSTER_ACTIVE_OVERLAP") return null;
  return data;
}

function classResyncOverlapData(error) {
  const data = error?.response?.data || error?.data || null;
  if (data?.code !== "CLASS_RESYNC_ACTIVE_OVERLAP") return null;
  return data;
}

function resyncSummaryText(data) {
  const parts = [];
  if (data?.addedToSession) parts.push(`${data.addedToSession} added`);
  if (data?.notSignedIn) parts.push(`${data.notSignedIn} not signed in`);
  if (data?.activeElsewhere) parts.push(`${data.activeElsewhere} active elsewhere`);
  return parts.length > 0 ? `Class resynced: ${parts.join(", ")}` : "Class resynced: roster is already up to date";
}

function isScheduledTeachingSession(session) {
  return session?.lifecycle?.kind === "scheduled"
    || session?.lifecycleKind === "scheduled"
    || session?.summaryTrigger === "scheduled_end"
    || session?.lifecycle?.summaryTrigger === "scheduled_end"
    || Boolean(
      (session?.scheduledStartAt || session?.lifecycle?.scheduledStartAt)
      && (session?.scheduledEndAt || session?.lifecycle?.scheduledEndAt),
    );
}

const PAST_SESSION_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const PAST_SESSION_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

function formatPastSessionWindow(session) {
  const start = new Date(session?.startTime);
  if (Number.isNaN(start.getTime())) return "Time unavailable";
  const end = session?.endTime ? new Date(session.endTime) : null;
  const endLabel = end && !Number.isNaN(end.getTime())
    ? PAST_SESSION_TIME_FORMATTER.format(end)
    : "in progress";
  return `${PAST_SESSION_DATE_FORMATTER.format(start)} · ${PAST_SESSION_TIME_FORMATTER.format(start)} – ${endLabel}`;
}

// Report availability is server-derived; the client only decides whether the
// already-mounted Session Summary dialog may be opened for the row.
function pastSessionReportPresentation(session) {
  switch (session?.reportState) {
    case "ready":
      return { label: "Summary ready", action: "Open summary", openable: true };
    case "pending":
      return { label: "Generating…", action: "Open summary", openable: true };
    case "failed":
      return { label: "Summary failed", action: "View details", openable: true };
    case "expired":
      return { label: "Summary expired", action: "Summary expired", openable: false };
    case "none":
    default:
      return { label: "No summary", action: "No summary", openable: false };
  }
}

function formatScheduledSessionEnd(session, fallbackTimezone) {
  const scheduledEndAt = session?.scheduledEndAt || session?.lifecycle?.scheduledEndAt;
  if (!scheduledEndAt) return null;

  const endTime = new Date(scheduledEndAt);
  if (Number.isNaN(endTime.getTime())) return null;

  try {
    return new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
      timeZone: session.scheduledTimezone
        || session.scheduleTimezone
        || session.timezone
        || session.lifecycle?.scheduledTimezone
        || fallbackTimezone,
    }).format(endTime);
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
    }).format(endTime);
  }
}

function sessionEndToastDescription(data, wasScheduled) {
  const result = data?.result ?? data;
  const disposition = result?.summaryDisposition;

  if (disposition === "queued") {
    return wasScheduled
      ? "Scheduled class ended early. The Session Summary is queued for email."
      : "Class ended. The Session Summary is queued for email.";
  }
  if (disposition === "already_queued") {
    return "Class ended. The Session Summary was already queued for email.";
  }
  if (disposition === "not_applicable") {
    return "Class ended. No Session Summary is required for this session.";
  }
  return "Class session has been ended.";
}

function isStudentInTemporarySupervision(student) {
  return student?.supervisionState === "temporary_coverage";
}

function ClaimedContextLease({ context, schoolId, eligible, scope, authorityKey, retryEpoch, onStatus, onDenied }) {
  const status = useObservationLease({
    enabled: true,
    eligible,
    schoolId,
    supervisionContextId: context.id,
    contextAuthorityRevision: context.contextAuthorityRevision,
    scope,
    authorityKey,
    retryEpoch,
    onDenied,
  });
  const contextId = `${context.id}:${context.contextAuthorityRevision}`;
  useEffect(() => {
    onStatus(contextId, status);
    return () => onStatus(contextId, null);
  }, [contextId, status, onStatus]);
  return null;
}

function AvailableStudentActivity({ student, nowMs }) {
  const display = deriveStudentMonitoringDisplay(student, nowMs);
  if (display.telemetryCurrent) {
    return (
      <div className="mt-3 rounded-md bg-muted/40 p-3">
        <p className="truncate text-xs font-medium text-muted-foreground">{getBrowsingActivityTitle(student.activeTabTitle, student.activeTabUrl)}</p>
        <p className="mt-1 truncate text-sm">{student.activeTabUrl || "Signed in to Chrome"}</p>
      </div>
    );
  }

  const domain = lastObservedDomain(student);
  const observedAt = formatAbsoluteObservedAt(display.observedAtMs);
  return (
    <div className="mt-3 rounded-md border border-amber-200 bg-amber-50/70 p-3 dark:border-amber-900 dark:bg-amber-950/20">
      <p className="text-xs font-semibold">Preview unavailable</p>
      <p className="mt-1 text-xs text-muted-foreground">{display.label}</p>
      <p className="mt-2 text-[11px] text-muted-foreground">Last observed at {observedAt}</p>
      {domain && <p className="mt-1 truncate text-[11px] text-muted-foreground">Last observed site: {domain}</p>}
    </div>
  );
}

function formatHeaderMeetingTime(value, timeZone, now) {
  const meeting = new Date(value);
  if (!Number.isFinite(meeting.getTime())) return '';
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const time = new Intl.DateTimeFormat(undefined, { timeZone, hour: 'numeric', minute: '2-digit' }).format(meeting);
  if (day.format(meeting) === day.format(new Date(now))) return time;
  const schoolYear = dateValue => day.formatToParts(dateValue).find(part => part.type === 'year')?.value;
  const date = new Intl.DateTimeFormat(undefined, { timeZone, weekday: 'short', month: 'short', day: 'numeric',
    ...(schoolYear(meeting) !== schoolYear(new Date(now)) ? { year: 'numeric' } : {}) }).format(meeting);
  return `${date} · ${time}`;
}

export default function Dashboard() {
  const navigate = useNavigate();
  const location = useLocation();
  const { currentUser, school, isAdmin, isTeacher, token, logout } = useClassPilotAuth();
  const activeSchoolId = school?.id || currentUser?.schoolId || null;
  // The viewer's own dashboard theme. Presentation only, and never the class owner's.
  const dashboardTheme = useDashboardTheme({ schoolId: activeSchoolId, viewerId: currentUser?.id, enabled: Boolean(isTeacher || isAdmin), timeZone: school?.schoolTimezone || school?.timezone });
  const manualTodayQuery = useManualToday({ schoolId: activeSchoolId, viewerId: currentUser?.id, accessScope: isAdmin ? 'admin' : isTeacher ? 'teacher' : 'none', enabled: isAdmin || isTeacher });
  const classReaderKey = JSON.stringify([activeSchoolId, currentUser?.id || '']);
  const { hasPassPilot, hasGoPilot } = useLicenses();
  const { absentIds } = useAbsentStudents();
  const teacherClassroomSelectionKey = classroomSelectionStorageKey("teacher", currentUser?.id, school?.id);
  const adminClassroomSelectionKey = classroomSelectionStorageKey("admin", currentUser?.id, school?.id);
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    try {
      return localStorage.getItem('classpilot-sidebar-open') !== 'false';
    } catch {
      return true;
    }
  });
  const handleSidebarToggle = () => {
    const next = !sidebarOpen;
    setSidebarOpen(next);
    try { localStorage.setItem('classpilot-sidebar-open', String(next)); } catch { /* ignore */ }
  };
  // My Desk is shelved, so only PassPilot and GoPilot fill the sidebar.
  const showSidebar = (hasPassPilot || hasGoPilot) && sidebarOpen;
  const [selectedStudent, setSelectedStudent] = useState(null);
  const [expandedScreenshot, setExpandedScreenshot] = useState(null);
  const [previewSourceSelections, setPreviewSourceSelections] = useState({});
  const [windowsBrowserSelections, setWindowsBrowserSelections] = useState({});
  const updatePreviewSourceSelection = (studentId, update) => setPreviewSourceSelections(current => {
    const previous = current[studentId];
    const next = typeof update === 'function' ? update(previous) : update;
    return next === previous ? current : { ...current, [studentId]: next };
  });
  const [selectedStudentIds, setSelectedStudentIds] = useState(new Set());
  const [selectedServerSignOutStudentIds, setSelectedServerSignOutStudentIds] = useState(new Set());
  const [selectedStudentBindingSnapshots, setSelectedStudentBindingSnapshots] = useState(new Map());
  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [studentStatusSort, setStudentStatusSort] = useState(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [liveViewState, setLiveViewState] = useState(EMPTY_LIVE_VIEW);
  const [teacherAllowedDomains, setTeacherAllowedDomains] = useState(new Set());
  const teacherAllowedDomainPatterns = useMemo(
    () => Array.from(teacherAllowedDomains),
    [teacherAllowedDomains],
  );
  const [showGradeDialog, setShowGradeDialog] = useState(false);
  const [newGrade, setNewGrade] = useState("");
  const [showOpenTabDialog, setShowOpenTabDialog] = useState(false);
  const [openTabUrl, setOpenTabUrl] = useState("");
  const [showLockScreenDialog, setShowLockScreenDialog] = useState(false);
  const [lockScreenMode, setLockScreenMode] = useState("current");
  const [lockScreenUrl, setLockScreenUrl] = useState("");
  const [lockScreenBoundary, setLockScreenBoundary] = useState("website");
  const reviewedFocusSites = useRef(EMPTY_LIST);
  const [showCloseTabsDialog, setShowCloseTabsDialog] = useState(false);
  const [showStopFocusDialog, setShowStopFocusDialog] = useState(false);
  const [selectedTabsToClose, setSelectedTabsToClose] = useState(new Set());
  const [manageTabsStudentIds, setManageTabsStudentIds] = useState(null);
  const [manageTabsTargetSnapshot, setManageTabsTargetSnapshot] = useState("");
  const [tabLimitDraft, setTabLimitDraft] = useState("");
  const tabLimitDraftSeedRef = useRef({ seeded: true, initial: "" });
  const [showApplyFlightPathDialog, setShowApplyFlightPathDialog] = useState(false);
  const [selectedFlightPathId, setSelectedFlightPathId] = useState("");
  const [showFlightPathViewerDialog, setShowFlightPathViewerDialog] = useState(false);
  const [showApplyBlockListDialog, setShowApplyBlockListDialog] = useState(false);
  const [selectedBlockListId, setSelectedBlockListId] = useState("");
  const [showSendMessageDialog, setShowSendMessageDialog] = useState(false);
  const [sendMessageText, setSendMessageText] = useState("");
  const [showSignOutDialog, setShowSignOutDialog] = useState(false);
  const [signOutTargetSnapshot, setSignOutTargetSnapshot] = useState("");
  const [showBlockListViewerDialog, setShowBlockListViewerDialog] = useState(false);
  const [showAttentionDialog, setShowAttentionDialog] = useState(false);
  const [attentionMessage, setAttentionMessage] = useState("Please look up!");
  const [attentionActive, setAttentionActive] = useState(false);
  const [showTimerDialog, setShowTimerDialog] = useState(false);
  const [timerMinutes, setTimerMinutes] = useState(5);
  const [timerSeconds, setTimerSeconds] = useState(0);
  const [timerMessage, setTimerMessage] = useState("");
  const [timerActive, setTimerActive] = useState(false);
  const [timerSnapshot, setTimerSnapshot] = useState(null);
  const [classToolsReservedWidth, setClassToolsReservedWidth] = useState(0);
  const [showPollDialog, setShowPollDialog] = useState(false);
  const [showPollResultsDialog, setShowPollResultsDialog] = useState(false);
  const [pollQuestion, setPollQuestion] = useState("");
  const [pollOptions, setPollOptions] = useState(["", ""]);
  const [activePoll, setActivePoll] = useState(null);
  const [pollResults, setPollResults] = useState([]);
  const [pollTotalResponses, setPollTotalResponses] = useState(0);
  // Send Message, Attention, Timer, Poll, Open URL, Apply Flight Path, Apply
  // Block List and toolbar Manage Tabs freeze their recipients when they open:
  // { kind, snapshot, unavailableIds, confirmIds, confirmAction, notice }.
  // Sending never re-resolves ticks, a subgroup or the class from live state.
  const [recipientSnapshot, setRecipientSnapshot] = useState(null);
  const recipientSendBusyRef = useRef(null);
  // Ticks (or a chosen group) removed by something other than the teacher: a
  // device stopped reporting, a session changed, the supervision groups shown
  // changed, the class became unavailable: { lostIds, count, scopeKey, reason }.
  // While it stands and nothing is ticked, commands refuse the subgroup, class
  // or claimed fallback instead of silently widening.
  const [selectionLoss, setSelectionLoss] = useState(null);
  const selectedStudentIdsRef = useRef(selectedStudentIds);
  useLayoutEffect(() => { selectedStudentIdsRef.current = selectedStudentIds; }, [selectedStudentIds]);
  const selectionLossScopeRef = useRef(null);
  // The Target badge; it takes focus when the selection-lost notice closes.
  const selectionTargetRef = useRef(null);
  const {
    studentView: selectedStudentView, setStudentView, summaryQueryKey,
    scheduledClassEnabled, scheduledActivity, roomActivity, scheduledTransitionKey,
    refreshDashboardActivity, dashboardActivityError, dashboardActivityLoading, dashboardActivityRefreshing,
    ownSupervisionContexts, displaySupervisionContexts, automaticallyShowingSupervision,
    ownSupervisionStudentCount, availableSupervisionStudentCount, activeCoverageCount, hasOwnSupervisionRoster, supervisionRosterRevision,
    showOwnSupervision, supervisionSummaryError, supervisionSummaryRefreshing,
    pendingSupervisionConfirmation, retrySupervisionSummary, refreshSupervisionSummary,
    studentViewChosen,
  } = useScheduledTestingView({
    schoolId: activeSchoolId, viewerId: currentUser?.id, enabled: isAdmin || isTeacher,
  });
  // Whether staff picked the view shown, for the effect that records a
  // selection lost to an automatic Class/Claimed switch.
  const studentViewChosenRef = useRef(studentViewChosen);
  useLayoutEffect(() => { studentViewChosenRef.current = studentViewChosen; }, [studentViewChosen]);
  // A room is one real supervision authority. Reuse the complete activity
  // workspace so every private read, control and preview has that same parent.
  const roomWorkspace = selectedStudentView === 'claimed' && Boolean(roomActivity);
  const studentView = roomWorkspace ? 'class' : selectedStudentView;
  const workspaceTransitionKey = roomWorkspace ? activityTransitionKey(roomActivity) : scheduledTransitionKey;
  const [roomClaimStudents, setRoomClaimStudents] = useState(null);
  const [roomEndTimeOpen, setRoomEndTimeOpen] = useState(false);
  const roomDialogScopeKey = JSON.stringify([classReaderKey, currentUser?.role, currentUser?.isSuperAdmin]);
  const roomDialogScopeRef = useRef(roomDialogScopeKey);
  roomDialogScopeRef.current = roomDialogScopeKey;
  useLayoutEffect(() => { setRoomClaimStudents(null); setRoomEndTimeOpen(false); }, [roomDialogScopeKey]);
  const [roomGradeFilter, setRoomGradeFilter] = useState('');
  const [roomClassFilter, setRoomClassFilter] = useState('');
  const [availableClassFilter, setAvailableClassFilter] = useState('');
  const [availableGradeFilter, setAvailableGradeFilter] = useState('');
  const [availableSelectionNotice, setAvailableSelectionNotice] = useState('');
  const previousAvailableView = useRef(false);
  useLayoutEffect(() => {
    const wasAvailable = previousAvailableView.current;
    previousAvailableView.current = selectedStudentView === 'available';
    if (!wasAvailable && selectedStudentView !== 'available') return;
    setAvailableClassFilter(''); setAvailableGradeFilter(''); setAvailableSelectionNotice('');
    setSearchQuery('');
    setSelectedStudentIds(new Set());
    setSelectedServerSignOutStudentIds(new Set());
    setSelectedStudentBindingSnapshots(new Map());
  }, [roomDialogScopeKey, selectedStudentView]);
  useLayoutEffect(() => {
    setRoomGradeFilter(''); setRoomClassFilter(''); setRoomEndTimeOpen(false);
  }, [roomActivity?.id]);
  useLayoutEffect(() => { setRoomEndTimeOpen(false); }, [selectedStudentView]);
  const [ownActivitySelection, setOwnActivitySelection] = useState(null);
  const selectedOwnActivityId = ownActivitySelection?.scope === classReaderKey
    && ownActivitySelection.transitionKey === scheduledTransitionKey ? ownActivitySelection.id : null;
  const selectedOwnActivity = selectedOwnActivityId ? scheduledActivity?.activities?.find(activity => (
    activity.id === selectedOwnActivityId && activity.teacherId === currentUser?.id && activity.status === 'active'
  )) : null;
  useEffect(() => {
    if (!selectedOwnActivity?.endsAt) return;
    const deadline = setTimeout(() => {
      setOwnActivitySelection(null);
      void refreshDashboardActivity({ cancelRefetch: true });
    }, Math.min(2147483647, Math.max(0, Date.parse(selectedOwnActivity.endsAt) - Date.now())));
    return () => clearTimeout(deadline);
  }, [selectedOwnActivity?.endsAt, refreshDashboardActivity]);
  const activeSessionQueryKey = useMemo(
    () => ['/api/sessions/active', activeSchoolId, currentUser?.id],
    [activeSchoolId, currentUser?.id],
  );
  const claimedStudentsQueryKey = useMemo(
    () => ['/api/coverage/claimed-students', activeSchoolId, currentUser?.id, scheduledClassEnabled ? 'ad_hoc' : 'mine'],
    [activeSchoolId, currentUser?.id, scheduledClassEnabled],
  );
  const coverageKeysRef = useRef({ summaryQueryKey, claimedStudentsQueryKey });
  const claimedRosterRevisionRef = useRef(null);
  const supervisionScopeRef = useRef(classReaderKey);
  const supervisionNoticeRef = useRef(null);
  const focusSupervisionNoticeRef = useRef(false);
  const previousAutomaticSupervisionRef = useRef(false);
  const [confirmedOwnStart, setConfirmedOwnStart] = useState(null);
  const [showRerouteDialog, setShowRerouteDialog] = useState(false);
  const [selectedSubgroupId, setSelectedSubgroupId] = useState("");
  const selectedSubgroupIdRef = useRef(selectedSubgroupId);
  useLayoutEffect(() => { selectedSubgroupIdRef.current = selectedSubgroupId; }, [selectedSubgroupId]);
  const [raisedHands, setRaisedHands] = useState(new Map());
  const [sessionFabState, setSessionFabState] = useState(null);
  const [startGroupId, setStartGroupId] = useState(() => readClassroomSelection(teacherClassroomSelectionKey));
  const [adminStartGroupId, setAdminStartGroupId] = useState(() => readClassroomSelection(adminClassroomSelectionKey));
  const [classStartOverlap, setClassStartOverlap] = useState(null);
  const [classStartReview, setClassStartReview] = useState(null);
  const [classStartTimingNotice, setClassStartTimingNotice] = useState(null);
  const classStartTriggerRef = useRef(null);
  const [classResyncOverlap, setClassResyncOverlap] = useState(null);
  const [endClassTarget, setEndClassTarget] = useState(null);
  const [endTestingTarget, setEndTestingTarget] = useState(null);
  useLayoutEffect(() => { setEndTestingTarget(null); }, [roomDialogScopeKey]);
  const endTestingBusyRef = useRef(false);
  const activityBannerRef = useRef(null);
  const [sessionReportTarget, setSessionReportTarget] = useState(null);
  const [showPastSessions, setShowPastSessions] = useState(false);
  const [showLogoutDialog, setShowLogoutDialog] = useState(false);
  const [logoutPending, setLogoutPending] = useState(false);
  const [quickClaimStudentId, setQuickClaimStudentId] = useState(null);
  const [tileCommandState, setTileCommandState] = useState({});
  const [tileLockOperations, setTileLockOperations] = useState({});
  const tileLockRequestsRef = useRef(new Map());
  const tileLockStudentsRef = useRef(new Map());
  const tileLockActionRef = useRef(null);
  const dismissedMessageIds = useRef(new Set());
  const dismissedMessagesInitialized = useRef(false);
  if (!dismissedMessagesInitialized.current) {
    dismissedMessagesInitialized.current = true;
    try {
      const saved = localStorage.getItem('classpilot-dismissed-messages');
      if (saved) {
        const ids = JSON.parse(saved);
        ids.forEach(id => dismissedMessageIds.current.add(id));
      }
    } catch {
      // Ignore localStorage errors
    }
  }
  const [, _setReplyingToMessage] = useState(null);
  const [, _setReplyText] = useState("");
  const [adminObservation, setAdminObservation] = useState(null);
  if (adminObservation && (!isAdmin || adminObservation.scopeKey !== classReaderKey)) setAdminObservation(null);
  const scopedAdminObservation = isAdmin && adminObservation?.scopeKey === classReaderKey ? adminObservation : null;
  const adminObservedSessionId = scopedAdminObservation?.activity?.id || null;
  const setAdminObservedSessionId = useCallback((value) => {
    if (!value) setAdminObservation(null);
  }, []);
  const { toast } = useToast();
  const notifiedViolations = useRef(new Set());
  const wsRef = useRef(null);
  const websocketAuthRef = useRef(null);
  const reconnectTimeoutRef = useRef(null);
  const reconnectAttemptsRef = useRef(0);
  const websocketGenerationRef = useRef(0);
  const invalidateTimeoutRef = useRef(null);
  const realtimeFlushTimeoutRef = useRef(null);
  const pendingRealtimeEventsRef = useRef([]);
  const screenshotRefetchTimeoutRef = useRef(null);
  const lastScreenshotRefetchAtRef = useRef(0);
  const pendingScreenshotStudentIdsRef = useRef(new Set());
  const targetedScreenshotFlushRef = useRef(() => Promise.resolve());
  const targetedScreenshotContextRef = useRef(null);
  const targetedScreenshotFenceGenerationRef = useRef({ key: null, generation: 0 });
  const targetedScreenshotAbortControllersRef = useRef(new Set());
  const clientHealthRef = useRef({ freshnessBuckets: [0, 0, 0, 0, 0, 0], counters: { readTimeouts: 0, reconnects: 0, recoveries: 0, eventGapRecoveries: 0 } });
  const [screenshotQueue] = useState(() => createClasspilotScreenshotQueue({
    onSample: sample => { if (sample.outcome === 'timeout') clientHealthRef.current.counters.readTimeouts += 1; },
  }));
  const screenshotQueueRef = useRef(screenshotQueue);
  const recoveryRefreshRef = useRef(() => Promise.resolve());
  const fastScreenshotStudentIdsRef = useRef(new Set());
  const screenshotRecoveryRef = useRef(new Map());
  const [transportHealthy, setTransportHealthy] = useState(false);
  const [connectionPhase, setConnectionPhase] = useState('connecting');
  const studentDetailsOpenerRef = useRef(null);
  const studentDetailsFocusGenerationRef = useRef(0);
  const expandedScreenshotOpenerRef = useRef(null);
  const restoreExpandedScreenshotFocusRef = useRef(false);
  const expandedScreenshotContextGenerationRef = useRef({ key: null, generation: 0 });
  const expandedScreenshotContextKeyRef = useRef('');
  const openStudentDetails = useCallback((student, opener) => {
    studentDetailsFocusGenerationRef.current += 1;
    studentDetailsOpenerRef.current = opener || null;
    setSelectedStudent(student);
  }, []);
  const closeStudentDetails = useCallback(() => {
    const opener = studentDetailsOpenerRef.current;
    const focusGeneration = studentDetailsFocusGenerationRef.current + 1;
    studentDetailsFocusGenerationRef.current = focusGeneration;
    studentDetailsOpenerRef.current = null;
    setSelectedStudent(null);
    requestAnimationFrame(() => {
      if (
        studentDetailsFocusGenerationRef.current === focusGeneration
        && opener?.isConnected
      ) {
        opener.focus();
      }
    });
  }, []);
  const clearStudentDetails = useCallback(() => {
    studentDetailsFocusGenerationRef.current += 1;
    studentDetailsOpenerRef.current = null;
    setSelectedStudent(null);
  }, []);
  const freshnessTimeoutRef = useRef(null);
  const graceReconciliationLatchRef = useRef({ scopeKey: null, cohortActive: false });
  const commandExpiryTimeoutRef = useRef(null);
  const transientCommandOutcomesRef = useRef(new Map());
  const windowsFinalStatusReadsRef = useRef(new Set());
  const knownClassroomCommandIdsRef = useRef(new Set());
  const aggregatedStudentsQueryKeyRef = useRef(null);
  const activeSchoolIdRef = useRef(null);
  const authenticatedSchoolIdRef = useRef(null);
  const sessionSubscriptionAckTimeoutRef = useRef(null);
  const sessionSubscriptionRetryTimeoutRef = useRef(null);
  const sessionSubscriptionAttemptRef = useRef(0);
  const sessionSubscriptionGenerationRef = useRef(0);
  const sessionSubscriptionPendingRef = useRef(null);
  const sessionSubscriptionStateRef = useRef({ status: 'not_applicable', sessionId: null });
  const reconciliationSeedRef = useRef(null);
  if (!reconciliationSeedRef.current) {
    reconciliationSeedRef.current = createRealtimeRequestId('reconcile');
  }
  const studentViewRef = useRef(studentView);
  studentViewRef.current = studentView;
  const [wsAuthenticated, setWsAuthenticated] = useState(false);
  const [sessionSubscriptionState, setSessionSubscriptionState] = useState({
    status: 'not_applicable',
    sessionId: null,
    errorCode: null,
  });
  const [tileGlobalAuthorizationDenied, setTileGlobalAuthorizationDenied] = useState(false);
  const sessionReadDenialsRef = useRef(new Map());
  const lastDeniedSelectionRef = useRef(null);
  const tileReadDenialsRef = useRef(new Set());
  const classReadContextRef = useRef(null);
  const historyReadRetryContextRef = useRef(null);
  const checkedReadRetryRef = useRef(null);
  const screenshotDenialRefreshRef = useRef(null);
  const previousScreenshotReadAuthoritiesRef = useRef(null);
  const coalescedRefreshRef = useRef(createCoalescedClasspilotRefresh());
  const [, setReadDenialVersion] = useState(0);
  const [tileReadDenials, setTileReadDenials] = useState(() => new Set());
  const [readRetryEpoch, setReadRetryEpoch] = useState(0);
  const [readsRetrying, setReadsRetrying] = useState(false);
  const [targetedScreenshotFailureByStudent, setTargetedScreenshotFailureByStudent] = useState(() => new Map());
  const [updatingPreviewStudentIds, setUpdatingPreviewStudentIds] = useState(() => new Set());
  sessionSubscriptionStateRef.current = sessionSubscriptionState;
  const [freshnessVersion, setFreshnessVersion] = useState(0);
  const freshnessNowMs = Date.now();
  const [aggregateReconciliation, setAggregateReconciliation] = useState({
    key: null,
    succeededAtMs: null,
  });
  const [transientCommandVersion, setTransientCommandVersion] = useState(0);
  const [transientPendingControls, setTransientPendingControls] = useState({
    timer: false,
    poll: false,
  });
  const effectiveActivityIdRef = useRef(null);
  const LIVE_VIEW_TIMEOUT_MS = 15 * 60 * 1000;
  const LIVE_VIEW_CONNECT_TIMEOUT_MS = 12000;
  const activeLiveViewStudentIdRef = useRef(null);
  const liveViewGenerationRef = useRef(0);
  const liveViewTimerRef = useRef(null);
  const liveViewConnectTimerRef = useRef(null);

  const queueTargetedScreenshotRefresh = useCallback(function queueTargetedScreenshotRefresh(
    studentIds,
    { immediate = false } = {},
  ) {
    const ids = Array.isArray(studentIds) ? studentIds : [studentIds];
    for (const studentId of ids) {
      if (typeof studentId === 'string' && studentId) {
        pendingScreenshotStudentIdsRef.current.add(studentId);
      }
    }
    if (pendingScreenshotStudentIdsRef.current.size === 0) return;
    if (immediate && screenshotRefetchTimeoutRef.current) {
      clearTimeout(screenshotRefetchTimeoutRef.current);
      screenshotRefetchTimeoutRef.current = null;
    } else if (screenshotRefetchTimeoutRef.current) {
      return;
    }

    const elapsedMs = Date.now() - lastScreenshotRefetchAtRef.current;
    const delayMs = immediate
      ? Math.max(0, SCREENSHOT_EVENT_RATE_LIMIT_MS - elapsedMs)
      : Math.max(
          SCREENSHOT_EVENT_COALESCE_MS,
          SCREENSHOT_EVENT_RATE_LIMIT_MS - elapsedMs,
        );
    screenshotRefetchTimeoutRef.current = setTimeout(() => {
      screenshotRefetchTimeoutRef.current = null;
      const pendingIds = [...pendingScreenshotStudentIdsRef.current];
      pendingScreenshotStudentIdsRef.current.clear();
      if (pendingIds.length === 0) return;
      lastScreenshotRefetchAtRef.current = Date.now();
      void Promise.resolve(targetedScreenshotFlushRef.current(pendingIds)).catch(() => {}).finally(() => {
        // Wake any newer coalesced work without holding other cohorts behind
        // this request. An already armed timer remains the single owner.
        if (pendingScreenshotStudentIdsRef.current.size > 0) queueTargetedScreenshotRefresh(EMPTY_LIST);
      });
    }, delayMs);
  }, []);

  const handleLiveStreamStopped = useCallback((studentId) => {
    if (activeLiveViewStudentIdRef.current !== studentId) return;
    activeLiveViewStudentIdRef.current = null;
    liveViewGenerationRef.current += 1;
    if (liveViewConnectTimerRef.current) clearTimeout(liveViewConnectTimerRef.current);
    liveViewConnectTimerRef.current = null;
    if (liveViewTimerRef.current) clearTimeout(liveViewTimerRef.current);
    liveViewTimerRef.current = null;
    setLiveViewState(EMPTY_LIVE_VIEW);
  }, []);

  // WebRTC hook for live video streaming
  const webrtc = useWebRTC(wsRef, handleLiveStreamStopped);
  const cleanupLiveViews = webrtc.cleanup;
  const stopLiveView = webrtc.stopLiveView;

  const { data: settings } = useQuery({
    queryKey: ['/api/settings'],
    queryFn: () => apiRequest('GET', '/settings'),
    select: (data) => data?.settings ?? data ?? null,
  });

  const { data: flightPaths = EMPTY_LIST } = useQuery({
    queryKey: ['/api/flight-paths', activeSchoolId, currentUser?.id],
    queryFn: ({ signal }) => apiRequest('GET', '/flight-paths', undefined, { signal, headers: { 'X-School-Id': activeSchoolId } }),
    select: selectFlightPathOptions,
  });
  const { data: preciseRestrictionResourcesEnabled = false } = useQuery({
    queryKey: ['/api/flight-paths', activeSchoolId, currentUser?.id],
    queryFn: ({ signal }) => apiRequest('GET', '/flight-paths', undefined, { signal, headers: { 'X-School-Id': activeSchoolId } }),
    select: selectPreciseRestrictionResourcesEnabled,
  });
  const { data: studentClassroomAccessEnabled = false } = useQuery({
    queryKey: ['/api/flight-paths', activeSchoolId, currentUser?.id],
    queryFn: ({ signal }) => apiRequest('GET', '/flight-paths', undefined, { signal, headers: { 'X-School-Id': activeSchoolId } }),
    select: selectStudentClassroomAccessEnabled,
  });

  const { data: blockLists = EMPTY_LIST } = useQuery({
    queryKey: ['/api/block-lists'],
    queryFn: () => apiRequest('GET', '/block-lists'),
    select: selectBlockListOptions,
  });

  const { data: activeSession } = useQuery({
    queryKey: activeSessionQueryKey,
    queryFn: ({ signal }) => apiRequest('GET', '/sessions/active', undefined, {
      signal, headers: { 'X-School-Id': activeSchoolId },
    }),
    select: (data) => data?.session !== undefined ? data.session : data ?? null,
    refetchInterval: 10000,
  });

  const { data: groups = EMPTY_LIST, isSuccess: groupsLoaded } = useQuery({
    queryKey: ['/api/teacher/groups'],
    queryFn: () => apiRequest('GET', '/teacher/groups'),
    select: (data) => Array.isArray(data) ? data : data?.groups ?? [],
  });

  useEffect(() => {
    if (!groupsLoaded || !teacherClassroomSelectionKey) return;
    if (groups.length === 0) {
      writeClassroomSelection(teacherClassroomSelectionKey, "");
      setStartGroupId("");
      return;
    }
    if (groups.some((group) => group.id === startGroupId)) {
      writeClassroomSelection(teacherClassroomSelectionKey, startGroupId);
      return;
    }

    const storedGroupId = readClassroomSelection(teacherClassroomSelectionKey);
    const nextGroupId = groups.some((group) => group.id === storedGroupId)
      ? storedGroupId
      : groups[0].id;
    writeClassroomSelection(teacherClassroomSelectionKey, nextGroupId);
    setStartGroupId(nextGroupId);
  }, [groups, groupsLoaded, startGroupId, teacherClassroomSelectionKey]);

  const {
    data: adminTeachingGroups = EMPTY_LIST,
    isLoading: adminTeachingGroupsLoading,
    isSuccess: adminTeachingGroupsLoaded,
  } = useQuery({
    queryKey: ['/api/teacher/groups', 'mine'],
    queryFn: () => apiRequest('GET', '/teacher/groups?scope=mine'),
    select: (data) => Array.isArray(data) ? data : data?.groups ?? [],
    enabled: isAdmin,
  });

  useEffect(() => {
    if (!isAdmin || !adminTeachingGroupsLoaded || !adminClassroomSelectionKey) return;
    if (adminTeachingGroups.length === 0) {
      writeClassroomSelection(adminClassroomSelectionKey, "");
      setAdminStartGroupId("");
      return;
    }
    if (adminTeachingGroups.some((group) => group.id === adminStartGroupId)) {
      writeClassroomSelection(adminClassroomSelectionKey, adminStartGroupId);
      return;
    }

    const storedGroupId = readClassroomSelection(adminClassroomSelectionKey);
    const nextGroupId = adminTeachingGroups.some((group) => group.id === storedGroupId)
      ? storedGroupId
      : adminTeachingGroups[0].id;
    writeClassroomSelection(adminClassroomSelectionKey, nextGroupId);
    setAdminStartGroupId(nextGroupId);
  }, [adminClassroomSelectionKey, adminStartGroupId, adminTeachingGroups, adminTeachingGroupsLoaded, isAdmin]);

  useQuery({
    queryKey: ['/api/sessions/all'],
    queryFn: () => apiRequest('GET', '/sessions/all'),
    select: (data) => Array.isArray(data) ? data : data?.sessions ?? [],
    enabled: isAdmin,
    // A reporting occurrence can become live without changing its ID, before
    // this observer can subscribe to it. Reconcile the selected class even
    // with a healthy school websocket so that transition cannot be missed.
    refetchInterval: wsAuthenticated && !adminObservedSessionId ? false : 10000,
  });
  const observableActivitiesQueryKey = useMemo(() => ['/api/classpilot/observable-activities', activeSchoolId, currentUser?.id], [activeSchoolId, currentUser?.id]);
  const { data: observableActivities = EMPTY_LIST, isSuccess: observableActivitiesLoaded, isPending: observableActivitiesPending,
    isError: observableActivitiesError, isFetching: observableActivitiesRefreshing, refetch: refreshObservableActivities } = useQuery({
    queryKey: observableActivitiesQueryKey,
    queryFn: ({ signal }) => apiRequest('GET', '/classpilot/observable-activities', undefined, {
      signal, headers: { 'X-School-Id': activeSchoolId },
    }),
    select: normalizeObservableActivities,
    enabled: isAdmin && !!activeSchoolId,
    refetchInterval: 10000,
    retry: false,
  });
  const refreshParentSessions = useCallback(() => (
    coalescedRefreshRef.current(`sessions:${classReaderKey}`, async () => {
      const [active, all] = await Promise.all([
        queryClient.fetchQuery({
          queryKey: activeSessionQueryKey, staleTime: 0,
          queryFn: ({ signal }) => apiRequest('GET', '/sessions/active', undefined, {
            signal, headers: { 'X-School-Id': activeSchoolId },
          }),
        }),
        isAdmin ? queryClient.fetchQuery({
          queryKey: ['/api/sessions/all'], staleTime: 0,
          queryFn: () => apiRequest('GET', '/sessions/all'),
        }) : Promise.resolve(null),
      ]);
      return {
        active: active?.session !== undefined ? active.session : active,
        all: Array.isArray(all) ? all : all?.sessions || EMPTY_LIST,
      };
    })
  ), [activeSchoolId, activeSessionQueryKey, classReaderKey, isAdmin]);

  const staffCoverageEnabled = isAdmin || isTeacher;

  const { data: coverageCapabilities = {} } = useQuery({
    queryKey: ['/api/coverage/capabilities', activeSchoolId, currentUser?.id],
    queryFn: ({ signal }) => apiRequest('GET', '/coverage/capabilities', undefined, {
      signal, headers: { 'X-School-Id': activeSchoolId },
    }),
    enabled: staffCoverageEnabled && !!activeSchoolId && !!currentUser?.id,
  });

  const {
    data: availablePickupData = EMPTY_PICKUP_DATA,
    isPending: availableStudentsLoading,
    isError: availableStudentsError,
    isSuccess: availableStudentsReadSucceeded,
    isFetching: availableStudentsRefreshing,
    dataUpdatedAt: availableStudentsUpdatedAt,
    refetch: refetchAvailableStudents,
  } = useQuery({
    queryKey: ['/api/coverage/available-students', activeSchoolId, currentUser?.id, currentUser?.role, currentUser?.isSuperAdmin],
    queryFn: ({ signal }) => apiRequest('GET', '/coverage/available-students', undefined, {
      signal, headers: { 'X-School-Id': activeSchoolId },
    }),
    select: (data) => ({
      students: data?.students || [],
      scheduledCoverageGroups: data?.scheduledCoverageGroups || [],
      claim: data?.claim || null,
      serverTime: data?.serverTime || null,
      testingNextBoundaryAt: data?.testingNextBoundaryAt || null,
    }),
    enabled: staffCoverageEnabled && !!activeSchoolId && !!currentUser?.id && studentView === 'available',
    // Available has no student telemetry subscription. Keep its current page
    // and presence fresh even while the classroom websocket is connected.
    refetchInterval: 10000,
  });
  const availablePickupStudents = availablePickupData.students;
  const scheduledCoverageGroups = availablePickupData.scheduledCoverageGroups;
  const availableServerTime = Date.parse(availablePickupData.serverTime);
  const availableServerOffset = Number.isFinite(availableServerTime)
    ? availableServerTime - availableStudentsUpdatedAt : 0;
  const availableTestingNowMs = freshnessNowMs + availableServerOffset;
  useEffect(() => {
    if (studentView !== 'available') return;
    const now = Date.now();
    const deadlines = [availablePickupData.testingNextBoundaryAt,
      ...availablePickupStudents.map(student => student.activeTestingGroup?.endsAt)]
      .map(value => Date.parse(value) - availableServerOffset)
      .filter(value => Number.isFinite(value) && value > now);
    if (!deadlines.length) return;
    const timer = setTimeout(() => {
      // Expire cached labels even if the boundary refresh fails or an event is lost.
      setFreshnessVersion(version => version + 1);
      void refetchAvailableStudents({ cancelRefetch: true });
    }, Math.min(2147483647, Math.max(1, Math.min(...deadlines) - now + 5)));
    return () => clearTimeout(timer);
  }, [studentView, availablePickupData.testingNextBoundaryAt, availablePickupStudents, availableServerOffset, refetchAvailableStudents]);
  const availableRoster = useMemo(() => buildAvailableRoster(availablePickupStudents, scheduledCoverageGroups),
    [availablePickupStudents, scheduledCoverageGroups]);
  const availableStudentsReady = availableStudentsReadSucceeded && availableRoster.metadataReady;
  const availableMetadataMissing = !availableStudentsLoading && !availableRoster.metadataReady;
  useEffect(() => {
    if (studentView !== 'available' || !availableStudentsReady) return;
    const availableIds = new Set(availableRoster.students.map(student => student.studentId));
    const removedCount = [...selectedStudentIdsRef.current].filter(studentId => !availableIds.has(studentId)).length;
    if (removedCount === 0) return;
    setSelectedStudentIds(current => new Set([...current].filter(studentId => availableIds.has(studentId))));
    setAvailableSelectionNotice(`${removedCount} selected student${removedCount === 1 ? ' is' : 's are'} no longer available.`);
  }, [availableRoster, availableStudentsReady, availableStudentsUpdatedAt, studentView]);

  const {
    data: allClaimedPickupStudents = EMPTY_LIST,
    isLoading: claimedStudentsLoading,
    isError: claimedStudentsQueryError,
    dataUpdatedAt: claimedStudentsUpdatedAt,
  } = useQuery({
    queryKey: claimedStudentsQueryKey,
    queryFn: ({ signal }) => apiRequest('GET', `/coverage/claimed-students?scope=mine${scheduledClassEnabled ? '&category=ad_hoc' : ''}`, undefined, {
      signal, headers: { 'X-School-Id': activeSchoolId },
    }),
    select: (data) => data?.students || [],
    enabled: staffCoverageEnabled && !!activeSchoolId && !!currentUser?.id && studentView === 'claimed',
    refetchInterval: 10000,
  });
  const rawClaimedPickupStudents = useMemo(() => {
    const contextIds = new Set(displaySupervisionContexts.map(context => context.id));
    return [...new Map(allClaimedPickupStudents.filter(student => (
      // The endpoint is personal, including for admins. Keep a second check
      // when ownership metadata is present, and never use admin canManage.
      (!student.assignedStaff?.id || student.assignedStaff.id === currentUser?.id)
      && (!(hasOwnSupervisionRoster || automaticallyShowingSupervision) || contextIds.has(student.contextId))
    )).map(student => [student.studentId, student])).values()];
  }, [allClaimedPickupStudents, automaticallyShowingSupervision, hasOwnSupervisionRoster, displaySupervisionContexts, currentUser?.id]);
  useEffect(() => {
    const previous = claimedRosterRevisionRef.current;
    claimedRosterRevisionRef.current = { scope: classReaderKey, revision: supervisionRosterRevision };
    if (previous?.scope === classReaderKey && supervisionRosterRevision !== null
      && previous.revision !== supervisionRosterRevision) {
      // A changed summary can remove students without changing the context.
      // Discard the old roster and abort its in-flight read. Disabled queries
      // remain idle; only the visible Claimed view requests a replacement.
      void queryClient.resetQueries({ queryKey: claimedStudentsQueryKey, exact: true });
    }
  }, [classReaderKey, supervisionRosterRevision, claimedStudentsQueryKey]);

  // Admin observe mode logic
  const observedSession = isAdmin && adminObservedSessionId
    ? observableActivities.find(activity => activity.id === adminObservedSessionId && (!activity.endsAt || Date.parse(activity.endsAt) > Date.now()))
    : null;
  const classSelectionKey = `${classReaderKey}:${isAdmin ? adminObservedSessionId || 'own' : 'own'}:${roomWorkspace ? roomActivity.id : 'class'}`;
  const selectedParentSession = isAdmin && adminObservedSessionId ? observedSession : activeSession;
  if (lastDeniedSelectionRef.current
    && (lastDeniedSelectionRef.current.selectionKey !== classSelectionKey
      || (selectedParentSession?.id && selectedParentSession.id !== lastDeniedSelectionRef.current.session?.id))) {
    lastDeniedSelectionRef.current = null;
  }
  const deniedSelection = lastDeniedSelectionRef.current?.selectionKey === classSelectionKey
    ? lastDeniedSelectionRef.current.session
    : null;
  // Keep the explicitly selected authority when an active-list refresh removes
  // it. Falling through to the administrator's own class would change both the
  // displayed students and the available controls without an explicit choice.
  const unavailableObservedSelection = useMemo(() => scopedAdminObservation?.activity
    ? { ...scopedAdminObservation.activity, observationUnavailable: observableActivitiesLoaded } : null, [scopedAdminObservation, observableActivitiesLoaded]);
  const retainedObservedSession = observedSession || unavailableObservedSelection
    || (adminObservedSessionId ? deniedSelection : null);
  // A failed scoped read must not silently become an unscoped school read
  // when the parent refresh removes the ended session from its active list.
  const scheduledAssignment = roomWorkspace ? roomActivity : scheduledClassEnabled ? selectedOwnActivity || scheduledActivity?.current : null;
  const chosenActivity = useMemo(() => scheduledAssignment ? {
    ...(scheduledAssignment.authority?.teachingSessionId === activeSession?.id ? activeSession : {}),
    ...scheduledAssignment,
    groupName: scheduledAssignment.name,
    teacherId: currentUser?.id,
  } : null, [scheduledAssignment, activeSession, currentUser?.id]);
  const effectiveActivity = retainedObservedSession || (scheduledClassEnabled
    ? chosenActivity : activeSession || deniedSelection);
  const effectiveAuthority = useMemo(() => effectiveActivity
    ? activityAuthority(effectiveActivity.authority || { teachingSessionId: effectiveActivity.id }) : null,
  [effectiveActivity]);
  const contextAuthorityRevision = effectiveActivity?.contextAuthorityRevision ?? effectiveActivity?.authority?.contextAuthorityRevision ?? null;
  const effectiveAuthorityKey = JSON.stringify([activityAuthorityKey(effectiveAuthority), contextAuthorityRevision]);
  const activityScopeKey = JSON.stringify([classReaderKey, effectiveAuthorityKey]);
  const commandControlScopeKey = JSON.stringify([activityScopeKey, studentView,
    studentView === 'claimed' ? rawClaimedPickupStudents.map((student) => [student.studentId, student.contextId,
      student.contextAuthorityRevision ?? student.supervisionContext?.contextAuthorityRevision ?? null]).sort() : [], windowsBrowserSelections]);
  const commandControlScopeRef = useRef(commandControlScopeKey);
  const tabCommandUpdatesRef = useRef(new Map());
  const [lastTabActionResult, setLastTabActionResult] = useState(null);
  useLayoutEffect(() => {
    commandControlScopeRef.current = commandControlScopeKey;
    knownClassroomCommandIdsRef.current.clear();
    for (const request of tileLockRequestsRef.current.values()) request.controller.abort();
    tileLockRequestsRef.current.clear();
    setTileLockOperations({});
    tabCommandUpdatesRef.current.clear();
    setLastTabActionResult(null);
    setShowCloseTabsDialog(false);
    setShowStopFocusDialog(false);
    setShowLockScreenDialog(false);
    setRecipientSnapshot((current) => ['manage-tabs', 'stop-focus', 'lock-screen'].includes(current?.kind) ? null : current);
    setSelectedTabsToClose(new Set());
    setManageTabsStudentIds(null);
    setManageTabsTargetSnapshot('');
  }, [commandControlScopeKey]);
  const activityScopeRef = useRef(activityScopeKey);
  useLayoutEffect(() => { activityScopeRef.current = activityScopeKey; }, [activityScopeKey]);
  useLayoutEffect(() => { setShowRerouteDialog(false); }, [activityScopeKey, roomDialogScopeKey]);
  // A lost selection belongs to the school and viewer, the scheduled boundary,
  // the view and, in the Class view, the class (or supervision) authority and
  // revision. A change to any of them resets the ticks itself, so it drops the
  // loss and is never recorded as one, except an automatic Class/Claimed switch
  // (the supervision-groups effect below). The Claimed view's scope leaves out
  // the class session: its students are commanded through their own groups.
  const selectionScopeKey = buildSelectionScopeKey({
    readerKey: classReaderKey, transitionKey: workspaceTransitionKey, view: studentView, authorityKey: effectiveAuthorityKey,
  });
  const selectionScopeKeyRef = useRef(selectionScopeKey);
  useLayoutEffect(() => { selectionScopeKeyRef.current = selectionScopeKey; }, [selectionScopeKey]);
  const activeSelectionLoss = selectionLoss?.scopeKey === selectionScopeKey ? selectionLoss : null;
  const selectionLossActive = selectionLossBlocksFallback(activeSelectionLoss, selectedStudentIds);
  // What the refused fallback would have reached.
  const selectionLossScope = studentView === 'claimed' ? 'claimed' : selectedSubgroupId ? 'group' : 'class';
  const requestActivityApi = useCallback(async (method, path, body, options = {}) => {
    // A Claimed-view preview read is fenced by its own supervision context
    // revision, not the Class activity's.
    const { contextAuthorityRevision: revisionOverride, ...requestOptions } = options;
    try {
      const data = await apiRequest(method, path, body, {
        ...requestOptions,
        headers: { ...requestOptions.headers, ...activityRequestHeaders(activeSchoolId, revisionOverride ?? contextAuthorityRevision) },
      });
      if (activityScopeRef.current !== activityScopeKey) throw new DOMException('Classroom assignment changed', 'AbortError');
      return data;
    } catch (error) {
      if (activityScopeRef.current !== activityScopeKey) throw new DOMException('Classroom assignment changed', 'AbortError');
      if (error?.code === 'CLASSPILOT_READ_TIMEOUT' && !path.startsWith('/classpilot/tiles/')) clientHealthRef.current.counters.readTimeouts += 1;
      throw error;
    }
  }, [activeSchoolId, contextAuthorityRevision, activityScopeKey]);
  const effectiveAuthorityRef = useRef(effectiveAuthority);
  const contextAuthorityRevisionRef = useRef(contextAuthorityRevision);
  const scheduledSupervisionId = effectiveAuthority?.supervisionContextId || null;
  const ownActiveSession = scheduledClassEnabled
    ? (scheduledAssignment?.authority?.teachingSessionId ? chosenActivity : null) : activeSession;
  const { data: scheduledFabSettings } = useQuery({
    queryKey: ['/api/classpilot/activity-settings', activeSchoolId, currentUser?.id, effectiveAuthorityKey],
    queryFn: ({ signal }) => requestActivityApi('GET', activityParentPath(effectiveAuthority, 'settings'), undefined, {
      signal, headers: { 'X-School-Id': activeSchoolId },
    }),
    enabled: Boolean(scheduledSupervisionId) && !retainedObservedSession,
    retry: false,
  });
  const sessionReadAuthorityKey = classpilotSessionAuthorityKey({
    schoolId: activeSchoolId, viewerId: currentUser?.id, session: effectiveActivity,
  });
  const unavailableObservedError = useMemo(() => retainedObservedSession?.observationUnavailable
    ? { response: { status: 404, data: { code: 'CLASSROOM_ACTIVITY_UNAVAILABLE' } } } : null, [retainedObservedSession?.observationUnavailable]);
  const terminalSessionError = sessionReadDenialsRef.current.get(sessionReadAuthorityKey) || unavailableObservedError;
  classReadContextRef.current = {
    authorityKey: sessionReadAuthorityKey, selectionKey: classSelectionKey,
    readerKey: classReaderKey, session: effectiveActivity, view: studentView,
  };
  const dashboardCapabilities = unavailableClassCapabilities(deriveDashboardCapabilities({
    studentView,
    isTeacher,
    isAdmin,
    currentUserId: currentUser?.id,
    activeSession: ownActiveSession,
    scheduledActivity: scheduledAssignment,
    observedSession: retainedObservedSession,
    coverageCommandTypes: coverageCapabilities.commandTypes || coverageCapabilities.allowedCommandTypes,
  }), studentView === 'class' && Boolean(terminalSessionError));
  const classDashboardCapabilities = unavailableClassCapabilities(deriveDashboardCapabilities({
    studentView: 'class',
    isTeacher,
    isAdmin,
    currentUserId: currentUser?.id,
    activeSession: ownActiveSession,
    scheduledActivity: scheduledAssignment,
    observedSession: retainedObservedSession,
    coverageCommandTypes: coverageCapabilities.commandTypes || coverageCapabilities.allowedCommandTypes,
  }), Boolean(terminalSessionError));
  const signOutOnlySelectionActive = selectedServerSignOutStudentIds.size > 0;
  const automaticFlightPathEnabled = dashboardCapabilities.ownedClassSession && studentView === 'class' && !roomWorkspace
    && Boolean(effectiveAuthority?.teachingSessionId);
  const automaticFlightPathQuery = useAutomaticFlightPathSession({
    sessionId: effectiveAuthority?.teachingSessionId, schoolId: activeSchoolId, viewerId: currentUser?.id,
    authorityRevision: contextAuthorityRevision, enabled: automaticFlightPathEnabled, request: requestActivityApi,
  });
  const automaticFlightPathStudents = useMemo(() => new Map(automaticFlightPathEnabled
    ? (automaticFlightPathQuery.data?.students || []).map(student => [student.studentId,
      automaticFlightPathQuery.isError ? { ...student, status: 'status-unavailable' } : student]) : []),
  [automaticFlightPathEnabled, automaticFlightPathQuery.data, automaticFlightPathQuery.isError]);
  useEffect(() => {
    // `/settings` carries the authoritative per-session FAB revision. Its
    // query key is intentionally stable for legacy consumers, so refresh it
    // whenever class ownership moves from none→A, A→B, or A→none.
    // Teacher-granted off-task exceptions are session-local and must not
    // carry into an observed or subsequently owned class.
    setTeacherAllowedDomains(new Set());
    void queryClient.invalidateQueries({ queryKey: ['/api/settings'] });
  }, [effectiveActivity?.id]);
  useEffect(() => {
    const scopeKey = selectionScopeKeyRef.current;
    if (selectionLossScopeRef.current === scopeKey) {
      // The selection's scope is unchanged. Claimed students are commanded
      // through their own supervision groups, so a class session starting or
      // ending under the Claimed view leaves their ticks alone.
      if (studentViewRef.current === 'claimed') return;
      // The class became unavailable (read-only) in the same view: the teacher
      // did not clear these ticks, so they are recorded and stay refused when
      // it comes back.
      const previousIds = [...selectedStudentIdsRef.current];
      if (previousIds.length > 0) {
        setSelectionLoss((current) => recordSelectionLoss(current, {
          previousIds, keptIds: [], scopeKey, reason: 'class-unavailable',
        }));
      }
    } else {
      // A new class, school or command mode starts with no lost selection,
      // except one recorded for the view now shown (an automatic switch).
      setSelectionLoss((current) => (current?.scopeKey === scopeKey ? current : null));
    }
    setSelectedStudentIds(new Set());
    setSelectedServerSignOutStudentIds(new Set());
    setSelectedStudentBindingSnapshots(new Map());
  }, [currentUser?.id, dashboardCapabilities.mode, effectiveActivity?.id, school?.id]);
  useEffect(() => {
    if (!signOutOnlySelectionActive) return;
    setShowOpenTabDialog(false);
    setShowCloseTabsDialog(false);
    setSelectedTabsToClose(new Set());
    setManageTabsStudentIds(null);
    setManageTabsTargetSnapshot("");
    setShowApplyFlightPathDialog(false);
    setShowFlightPathViewerDialog(false);
    setShowApplyBlockListDialog(false);
    setShowBlockListViewerDialog(false);
    setShowSendMessageDialog(false);
    setShowAttentionDialog(false);
    setShowTimerDialog(false);
    setShowPollDialog(false);
    setShowPollResultsDialog(false);
    setShowRerouteDialog(false);
    setShowStopFocusDialog(false);
    setRecipientSnapshot(null);
  }, [signOutOnlySelectionActive]);
  useEffect(() => {
    if (scheduledSupervisionId && dashboardCapabilities.canUseTeacherFab) {
      setSessionFabState(normalizeSessionFabState(mergeFabSettingsResponse(scheduledFabSettings), effectiveAuthority));
      return;
    }
    const sessionId = effectiveActivity?.id || null;
    if (!dashboardCapabilities.canChangeFabSettings || !sessionId || settings?.activeSessionId !== sessionId) {
      setSessionFabState(null);
      return;
    }
    setSessionFabState(normalizeSessionFabState({
      teachingSessionId: settings?.activeSessionId,
      handRaisingEnabled: settings?.handRaisingEnabled,
      studentMessagingEnabled: settings?.studentMessagingEnabled,
      // The session-level channel flag and pause; the school-wide flag is a separate switch.
      chatEnabled: settings?.sessionStudentMessagingEnabled,
      chatPaused: settings?.sessionChatPaused,
      messagesPaused: settings?.sessionMessagesPaused,
      pauseReason: settings?.sessionChatPauseReason,
      revision: settings?.sessionFabRevision,
    }, sessionId));
  }, [
    dashboardCapabilities.canChangeFabSettings,
    dashboardCapabilities.canUseTeacherFab,
    effectiveActivity?.id,
    settings?.activeSessionId,
    settings?.handRaisingEnabled,
    settings?.sessionFabRevision,
    settings?.studentMessagingEnabled,
    settings?.sessionStudentMessagingEnabled,
    settings?.sessionChatPaused,
    settings?.sessionMessagesPaused,
    settings?.sessionChatPauseReason,
    scheduledSupervisionId, scheduledFabSettings, effectiveAuthority,
  ]);
  // Past sessions are fetched only after the teacher opens the popover so the
  // dashboard mount stays request-for-request identical.
  const {
    data: recentTeachingSessions = EMPTY_LIST,
    isLoading: recentTeachingSessionsLoading,
    error: recentTeachingSessionsError,
  } = useQuery({
    queryKey: ['/api/classpilot/teaching-sessions/recent', activeSchoolId],
    queryFn: () => apiRequest('GET', '/classpilot/teaching-sessions/recent?limit=20'),
    select: (data) => (Array.isArray(data?.sessions) ? data.sessions : Array.isArray(data) ? data : EMPTY_LIST),
    enabled: showPastSessions && Boolean(activeSchoolId),
    staleTime: 30_000,
  });
  const { data: todayScheduleChanges = EMPTY_LIST } = useQuery({
    queryKey: scheduleChangeKeys.today(activeSchoolId),
    queryFn: scheduleChangeApi.getToday,
    select: unwrapToday,
    enabled: Boolean(isTeacher && activeSchoolId),
    refetchInterval: 60_000,
  });
  const effectiveActivityId = effectiveActivity?.id || null;
  const sessionSubscriptionEligible = classpilotSessionSubscriptionEligible(effectiveActivity);
  const awaitingLiveSupervision = effectiveActivity?.sessionMode === 'scheduled_report'
    && !effectiveActivity.endTime && !retainedObservedSession;
  const isStudentOwnedByAnotherClass = useCallback((student) => (
    !!effectiveActivityId
    && student?.supervisionContext?.type === "class"
    && student.supervisionContext.id
    && student.supervisionContext.id !== effectiveActivityId
  ), [effectiveActivityId]);
  const isStudentMonitoringSuppressed = useCallback((student) => (
    studentView === 'class'
    && (
      (isStudentInTemporarySupervision(student) && student?.supervisionContext?.id !== scheduledSupervisionId)
      || isStudentOwnedByAnotherClass(student)
    )
  ), [isStudentOwnedByAnotherClass, studentView, scheduledSupervisionId]);
  const adminSchoolMode = isAdmin && !effectiveActivityId && !scheduledClassEnabled && !dashboardActivityLoading;
  useEffect(() => () => {
    // A peer-to-peer stream can outlive signaling. Tear it down whenever the
    // authoritative class context or Live View capability changes, including
    // A→B replacement, A→none session end, and owned-class→Observe.
    cleanupLiveViews();
  }, [cleanupLiveViews, dashboardCapabilities.canUseLiveView, effectiveActivityId]);
  const aggregatedStudentsQueryKey = useMemo(
    () => scheduledSupervisionId ? ['/api/students-aggregated', activeSchoolId, 'supervision', scheduledSupervisionId, contextAuthorityRevision]
      : makeAggregatedStudentsQueryKey(activeSchoolId, effectiveActivityId, adminSchoolMode),
    [activeSchoolId, adminSchoolMode, effectiveActivityId, scheduledSupervisionId, contextAuthorityRevision],
  );
  const aggregatedStudentsScopeKey = JSON.stringify(aggregatedStudentsQueryKey);
  const aggregateReconciliationIntervalMs = useMemo(
    () => classpilotReconciliationIntervalMs(
      `${reconciliationSeedRef.current}:${aggregatedStudentsScopeKey}`,
    ),
    [aggregatedStudentsScopeKey],
  );
  const aggregateReadsEnabled = !terminalSessionError && !dashboardActivityLoading
    && (!scheduledClassEnabled || Boolean(effectiveAuthority));
  const {
    data: cachedStudentsSnapshot,
    isLoading: studentsLoading,
    isError: aggregateQueryError,
    error: aggregateError,
    isFetching: studentsRefreshing,
    refetch: rawRefetchStudents,
  } = useQuery({
    queryKey: aggregatedStudentsQueryKey,
    // Validate before the value enters the cache. A selector error can retain
    // selected data from the prior session key and make unknown targets look known.
    queryFn: async ({ signal }) => {
      const denial = sessionReadDenialsRef.current.get(sessionReadAuthorityKey);
      if (denial) throw denial;
      try {
        const rows = normalizeAggregatedStudentsResponse(await requestActivityApi(
          'GET',
          effectiveActivityId
            ? `/students-aggregated?${activityAuthorityQuery(effectiveAuthority)}`
            : '/students-aggregated',
          undefined, { signal },
        ));
        setAggregateReconciliation({
          key: aggregatedStudentsScopeKey,
          succeededAtMs: Date.now(),
        });
        return rows;
      } catch (error) {
        if (!signal.aborted
          && isClasspilotSessionUnavailable(error, effectiveActivityId)
          && classReadContextRef.current?.authorityKey === sessionReadAuthorityKey
          && !sessionReadDenialsRef.current.has(sessionReadAuthorityKey)) {
          sessionReadDenialsRef.current.set(sessionReadAuthorityKey, error);
          lastDeniedSelectionRef.current = {
            selectionKey: classSelectionKey, session: effectiveActivity,
          };
          setReadDenialVersion((version) => version + 1);
          void refreshParentSessions().catch(() => {});
          if (scheduledClassEnabled) void refreshDashboardActivity({ cancelRefetch: true });
        }
        throw error;
      }
    },
    // WebSocket delivery is the fast path, never the only path. Keeping a
    // stable per-view jitter avoids a school-wide bell-time polling herd.
    enabled: aggregateReadsEnabled,
    retry: (failureCount, error) => !isClasspilotSessionUnavailable(error, effectiveActivityId)
      && error?.response?.status !== 401 && failureCount < 1,
    refetchInterval: terminalSessionError ? false : transportHealthy ? aggregateReconciliationIntervalMs : 10000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 10000,
    structuralSharing: mergeAggregatedStudents,
  });
  const studentsSnapshot = scheduledClassEnabled && !effectiveAuthority ? EMPTY_LIST : terminalSessionError ? undefined : cachedStudentsSnapshot;
  const studentsQueryError = Boolean(terminalSessionError) || aggregateQueryError;
  const studentsError = terminalSessionError || aggregateError;
  const refetchStudents = useCallback(() => (
    coalescedRefreshRef.current(`aggregate:${aggregatedStudentsScopeKey}`, () => (
      !aggregateReadsEnabled || sessionReadDenialsRef.current.has(sessionReadAuthorityKey)
        ? undefined
        : rawRefetchStudents({ cancelRefetch: false })
    ))
  ), [aggregatedStudentsScopeKey, rawRefetchStudents, sessionReadAuthorityKey, aggregateReadsEnabled]);
  useEffect(() => {
    if (!terminalSessionError) return;
    void queryClient.cancelQueries({ queryKey: aggregatedStudentsQueryKey, exact: true });
    queryClient.removeQueries({ queryKey: aggregatedStudentsQueryKey, exact: true });
    void purgeAllStudentTileCaches(queryClient);
  }, [aggregatedStudentsQueryKey, terminalSessionError]);
  const retryClasspilotReads = useCallback(async () => {
    const historyContext = historyReadRetryContextRef.current;
    if (studentViewRef.current === 'claimed' && historyContext?.view === 'claimed') {
      return coalescedRefreshRef.current(`checked-coverage-retry:${historyContext.key}`, async () => {
        setReadsRetrying(true);
        try {
          const response = await queryClient.fetchQuery({
            queryKey: coverageKeysRef.current.claimedStudentsQueryKey, staleTime: 0,
            queryFn: ({ signal, queryKey }) => apiRequest('GET', `/coverage/claimed-students?scope=mine${scheduledClassEnabled ? '&category=ad_hoc' : ''}`, undefined, {
              signal, headers: { 'X-School-Id': queryKey[1] },
            }),
          });
          if (historyReadRetryContextRef.current?.key !== historyContext.key
            || studentViewRef.current !== 'claimed' || !Array.isArray(response?.students)) return;
          // Only rows confirmed by the current claimed roster may retry. A
          // removed row's exact denial survives this refresh and a later view return.
          clearTileReadDenials(tileReadDenialsRef.current, 'history', tileReadAuthorityMap(
            historyContext.authorityContextKey, response.students,
          ));
          setTileReadDenials(new Set(tileReadDenialsRef.current));
          setTileGlobalAuthorizationDenied(false);
        } catch {
          // A failed roster refresh cannot re-arm a denied history request.
        } finally {
          setReadsRetrying(false);
        }
      });
    }
    const context = classReadContextRef.current;
    if (!context?.session?.id) return refetchStudents();
    return coalescedRefreshRef.current(`checked-retry:${context.authorityKey}`, async () => {
      setReadsRetrying(true);
      // Keep this exact selection if the fresh active list no longer contains
      // it. Losing a class during retry must not request the whole school.
      lastDeniedSelectionRef.current = {
        selectionKey: context.selectionKey, session: context.session,
      };
      try {
        if (context.session.accessMode === 'observe') {
          const refreshed = await refreshObservableActivities({ cancelRefetch: true, throwOnError: true });
          const confirmed = refreshed.data?.find(activity => activity.id === context.session.id);
          if (classReadContextRef.current?.selectionKey !== context.selectionKey || !confirmed) return;
          setAdminObservation({ scopeKey: classReaderKey, activity: confirmed });
          if (classpilotSessionAuthorityKey({ schoolId: activeSchoolId, viewerId: currentUser?.id, session: confirmed }) !== context.authorityKey) return;
          sessionReadDenialsRef.current.delete(context.authorityKey);
          setReadDenialVersion(version => version + 1);
          const result = await rawRefetchStudents({ cancelRefetch: true });
          if (result.isError || classReadContextRef.current?.authorityKey !== context.authorityKey) return;
          lastDeniedSelectionRef.current = null;
          checkedReadRetryRef.current?.(context.authorityKey);
          setTileGlobalAuthorizationDenied(false);
          setReadRetryEpoch(epoch => epoch + 1);
          return;
        }
        if (context.session.authority?.supervisionContextId) {
          const refreshedActivity = await refreshDashboardActivity({ cancelRefetch: true, throwOnError: true });
          const confirmed = refreshedActivity.data?.activities?.find(activity => activityAuthorityKey(activity) === activityAuthorityKey(context.session))
            || refreshedActivity.data?.current;
          if (classReadContextRef.current?.authorityKey !== context.authorityKey
            || !confirmed || activityAuthorityKey(confirmed) !== activityAuthorityKey(context.session)
            || confirmed.status !== 'active') return;
          sessionReadDenialsRef.current.delete(context.authorityKey);
          setReadDenialVersion(version => version + 1);
          const result = await rawRefetchStudents({ cancelRefetch: true });
          if (result.isError || classReadContextRef.current?.authorityKey !== context.authorityKey) return;
          lastDeniedSelectionRef.current = null;
          checkedReadRetryRef.current?.(context.authorityKey);
          setTileGlobalAuthorizationDenied(false);
          setReadRetryEpoch(epoch => epoch + 1);
          return;
        }
        const refreshed = await refreshParentSessions();
        if (classReadContextRef.current?.selectionKey !== context.selectionKey
          || classReadContextRef.current?.view !== context.view) return;
        const session = [refreshed.active, ...refreshed.all]
          .find((candidate) => candidate?.id === context.session.id && !candidate.endTime);
        if (!session) {
          sessionReadDenialsRef.current.set(context.authorityKey, {
            response: { status: 404, data: { code: 'CLASSPILOT_SESSION_UNAVAILABLE' } },
          });
          setReadDenialVersion((version) => version + 1);
          return;
        }
        // A changed authority gets its own query/lease lifecycle on render.
        if (classpilotSessionAuthorityKey({
          schoolId: activeSchoolId, viewerId: currentUser?.id, session,
        }) !== context.authorityKey) return;
        sessionReadDenialsRef.current.delete(context.authorityKey);
        setReadDenialVersion((version) => version + 1);
        const result = await rawRefetchStudents({ cancelRefetch: false });
        if (result.isError || classReadContextRef.current?.authorityKey !== context.authorityKey
          || classReadContextRef.current?.view !== context.view) return;
        lastDeniedSelectionRef.current = null;
        checkedReadRetryRef.current?.(context.authorityKey);
        setTileGlobalAuthorizationDenied(false);
        setReadRetryEpoch((epoch) => epoch + 1);
      } catch {
        // The current private/error presentation remains in place. A failed
        // parent refresh grants no reason to replay a denied child request.
      } finally {
        setReadsRetrying(false);
      }
    });
  }, [activeSchoolId, currentUser?.id, rawRefetchStudents, refetchStudents, refreshParentSessions, refreshDashboardActivity, refreshObservableActivities, classReaderKey, scheduledClassEnabled]);
  const lastSuccessfulReconciliationAtMs = aggregateReconciliation.key === aggregatedStudentsScopeKey
    ? aggregateReconciliation.succeededAtMs
    : null;
  const {
    classStudentTargetsUnavailable,
    classStudentDataUnavailable,
    classStudentRefreshFailed,
    classStudentCountsKnown,
  } = deriveAggregatedStudentsPresentation({
    studentsSnapshot,
    isError: studentsQueryError,
    studentView,
  });
  const windowsRoster = useMemo(() => (studentView === 'claimed' ? rawClaimedPickupStudents : studentsSnapshot || EMPTY_LIST)
    .filter(student => !isStudentMonitoringSuppressed(student)), [studentView, rawClaimedPickupStudents, studentsSnapshot, isStudentMonitoringSuppressed]);
  const windowsClaimedContexts = useMemo(() => studentView === 'claimed'
    ? new Map(claimedPreviewContextsFromRoster(displaySupervisionContexts, rawClaimedPickupStudents).map(context => [context.id, context])) : undefined,
  [studentView, displaySupervisionContexts, rawClaimedPickupStudents]);
  const windowsByStudent = useWindowsBrowsers({ enabled: studentView === 'claimed'
    ? windowsClaimedContexts.size > 0 : studentView === 'class' && Boolean(effectiveActivity?.id) && !terminalSessionError,
  students: windowsRoster, schoolId: activeSchoolId, viewerId: currentUser?.id, authority: effectiveAuthority,
  contextAuthorityRevision, claimedContexts: windowsClaimedContexts, selections: windowsBrowserSelections });
  useEffect(() => {
    setWindowsBrowserSelections(current => {
      let next = current;
      for (const [studentId, entry] of windowsByStudent) {
        const sources = windowsBrowserSources(entry.browserSources);
        if (!sources.length) continue;
        const scopeKey = windowsBrowserScopeKey(entry.contextKey, studentId);
        if (current[studentId]?.scopeKey === scopeKey) continue;
        if (next === current) next = { ...current };
        next[studentId] = { scopeKey, ...(sources.length === 1 ? { sourceRef: sources[0].sourceRef,
          bindingRevision: sources[0].bindingRevision, browserFamily: sources[0].browserFamily } : {}) };
      }
      return next;
    });
  }, [windowsByStudent]);
  const students = useMemo(() => (studentsSnapshot || EMPTY_LIST).map(student => projectWindowsBrowserStudent(student,
    windowsByStudent.get(student.studentId), windowsBrowserSelections[student.studentId])), [studentsSnapshot, windowsByStudent, windowsBrowserSelections]);
  const claimedPickupStudents = useMemo(() => rawClaimedPickupStudents.map(student => projectWindowsBrowserStudent(student,
    windowsByStudent.get(student.studentId), windowsBrowserSelections[student.studentId])), [rawClaimedPickupStudents, windowsByStudent, windowsBrowserSelections]);
  const selectWindowsBrowser = (student, source) => {
    const legacyOwner = windowsLegacyOwner(source);
    if (legacyOwner && student.windowsLegacyHandoff?.realtimeBinding === legacyOwner.realtimeBinding) {
      setWindowsBrowserSelections(current => ({ ...current, [student.studentId]: { scopeKey: student.windowsBrowserScopeKey, ...legacyOwner } }));
      return;
    }
    if (!source) {
      setWindowsBrowserSelections(current => current[student.studentId]
        ? { ...current, [student.studentId]: { ...current[student.studentId], active: false } } : current);
      return;
    }
    if (!windowsBrowserSourceKey(source)) return;
    setWindowsBrowserSelections(current => ({ ...current, [student.studentId]: { scopeKey: student.windowsBrowserScopeKey,
      sourceRef: source.sourceRef, bindingRevision: source.bindingRevision, browserFamily: source.browserFamily, active: true } }));
  };
  const studentsRequestId = requestIdFromError(studentsError);
  const selectedStudentRoster = studentView === 'class'
    ? students
    : studentView === 'claimed'
      ? claimedPickupStudents
      : [
          ...scheduledCoverageGroups.flatMap((group) => group.students || EMPTY_LIST),
          ...availablePickupStudents,
        ];
  const selectedStudentRow = selectedStudent
    ? selectedStudentRoster.find((student) => student.studentId === selectedStudent.studentId) || null
    : null;
  const selectedStudentMissingFromRoster = Boolean(selectedStudent && !selectedStudentRow);
  useLayoutEffect(() => {
    if (selectedStudentMissingFromRoster) clearStudentDetails();
  }, [clearStudentDetails, selectedStudentMissingFromRoster]);
  const selectedStudentMonitoringSuppressed = isStudentMonitoringSuppressed(selectedStudentRow);
  const activeLiveViewStudent = liveViewState.studentId
    ? students.find((student) => student.studentId === liveViewState.studentId) || null
    : null;
  const activeLiveViewMonitoringSuppressed = isStudentMonitoringSuppressed(activeLiveViewStudent);
  const monitoringSuppressedStudentIdsKey = JSON.stringify(
    students
      .filter(isStudentMonitoringSuppressed)
      .map((student) => student.studentId)
      .filter(Boolean)
      .sort(),
  );
  const sessionRealtimeHealthy = Boolean(
    transportHealthy && wsAuthenticated && wsConnected && effectiveActivityId
    && sessionSubscriptionState.status === 'active'
    && sessionSubscriptionState.sessionId === effectiveActivityId,
  );
  const monitoringProjectionRef = useRef({ scopeKey: null, displays: null });
  const monitoringDisplaysByStudent = useMemo(() => {
    const previousDisplays = monitoringProjectionRef.current.scopeKey === aggregatedStudentsScopeKey
      ? monitoringProjectionRef.current.displays
      : null;
    const displays = projectStudentMonitoringDisplays(
      students,
      freshnessNowMs,
      {
        lastSuccessfulReconciliationAtMs,
        realtimeHealthy: sessionRealtimeHealthy,
      },
      previousDisplays,
    );
    monitoringProjectionRef.current = {
      scopeKey: aggregatedStudentsScopeKey,
      displays,
    };
    return displays;
  // freshnessVersion is the single dashboard clock tick. Date.now() itself is
  // intentionally not a dependency because it would defeat stable tile props.
  }, [aggregatedStudentsScopeKey, freshnessVersion, lastSuccessfulReconciliationAtMs, sessionRealtimeHealthy, students]); // eslint-disable-line react-hooks/exhaustive-deps
  const monitoringDisplayFor = useCallback((student) => (
    monitoringDisplaysByStudent.get(student?.studentId)
      || deriveStudentMonitoringDisplay(student, Date.now(), {
        lastSuccessfulReconciliationAtMs,
        realtimeHealthy: sessionRealtimeHealthy,
      })
  ), [lastSuccessfulReconciliationAtMs, monitoringDisplaysByStudent, sessionRealtimeHealthy]);

  useEffect(() => {
    if (studentView !== 'class') {
      graceReconciliationLatchRef.current = {
        scopeKey: aggregatedStudentsScopeKey,
        cohortActive: false,
      };
      return;
    }
    const reconnectingStudentIds = [];
    for (const [studentId, display] of monitoringDisplaysByStudent) {
      if (display.kind === 'reconnecting') reconnectingStudentIds.push(studentId);
    }
    graceReconciliationLatchRef.current = reconcileGraceCohort({
      current: graceReconciliationLatchRef.current,
      scopeKey: aggregatedStudentsScopeKey,
      reconnectingStudentIds,
      reconciliationInFlight: studentsRefreshing,
      refetch: () => { void refetchStudents(); },
    });
  }, [
    aggregatedStudentsScopeKey,
    monitoringDisplaysByStudent,
    refetchStudents,
    studentView,
    studentsRefreshing,
  ]);

  useEffect(() => {
    const activeStudentId = activeLiveViewStudentIdRef.current;
    if (!activeStudentId || studentView !== 'class') return;
    if (monitoringDisplaysByStudent.get(activeStudentId)?.telemetryCurrent) return;
    stopLiveView(activeStudentId, wsRef.current);
  }, [monitoringDisplaysByStudent, stopLiveView, studentView]);

  useEffect(() => {
    const reconcileVisibleDashboard = () => {
      if (document.visibilityState === 'hidden') return;
      setFreshnessVersion((version) => version + 1);
      void recoveryRefreshRef.current();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') reconcileVisibleDashboard();
    };
    window.addEventListener('online', reconcileVisibleDashboard);
    window.addEventListener('pageshow', reconcileVisibleDashboard);
    window.addEventListener('focus', reconcileVisibleDashboard);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('online', reconcileVisibleDashboard);
      window.removeEventListener('pageshow', reconcileVisibleDashboard);
      window.removeEventListener('focus', reconcileVisibleDashboard);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [aggregatedStudentsScopeKey, refetchStudents, refreshDashboardActivity]);

  useEffect(() => {
    websocketAuthRef.current = currentUser?.id && token ? {
      role: currentUser.role === 'admin' || currentUser.role === 'school_admin' ? 'school_admin' : 'teacher',
      userId: currentUser.id,
      userToken: token,
      schoolId: currentUser.schoolId,
    } : null;
  }, [currentUser?.id, currentUser?.role, currentUser?.schoolId, token]);
  const activeSessionIsScheduled = isScheduledTeachingSession(activeSession);
  const activeSessionScheduledEnd = formatScheduledSessionEnd(
    activeSession,
    school?.schoolTimezone || school?.timezone,
  );
  const nextScheduledActivity = scheduledClassEnabled ? scheduledActivity?.next : null;
  const headerTimeZone = school?.schoolTimezone || school?.timezone || 'America/New_York';
  const nextActivityLabel = nextScheduledActivity?.name && nextScheduledActivity?.startsAt
    ? `${nextScheduledActivity.name} · ${formatHeaderMeetingTime(nextScheduledActivity.startsAt, headerTimeZone, freshnessNowMs)}`
    : null;

  useLayoutEffect(() => {
    // Replace every piece of event-routing context in one pre-paint step. A
    // socket callback cannot observe session B paired with session A's cache
    // key (or school) while an Observe/teacher context is switching.
    effectiveActivityIdRef.current = effectiveActivityId;
    effectiveAuthorityRef.current = effectiveAuthority;
    contextAuthorityRevisionRef.current = contextAuthorityRevision;
    aggregatedStudentsQueryKeyRef.current = aggregatedStudentsQueryKey;
    activeSchoolIdRef.current = activeSchoolId;
    coverageKeysRef.current = { summaryQueryKey, claimedStudentsQueryKey };
    supervisionScopeRef.current = classReaderKey;
    pendingRealtimeEventsRef.current = [];
    if (realtimeFlushTimeoutRef.current) {
      clearTimeout(realtimeFlushTimeoutRef.current);
      realtimeFlushTimeoutRef.current = null;
    }
  }, [activeSchoolId, aggregatedStudentsQueryKey, effectiveActivityId, summaryQueryKey, claimedStudentsQueryKey, classReaderKey, effectiveAuthority, contextAuthorityRevision]);

  const automaticTestingTargetKey = automaticallyShowingSupervision
    ? displaySupervisionContexts.map((context) => context.id).sort().join(',')
    : '';
  useLayoutEffect(() => {
    if (!scheduledClassEnabled) return;
    setSelectedStudentIds(new Set());
    setSelectedServerSignOutStudentIds(new Set());
    setSelectedStudentBindingSnapshots(new Map());
    setSearchQuery(''); setSelectedSubgroupId('');
    setShowOpenTabDialog(false); setShowLockScreenDialog(false); setShowCloseTabsDialog(false);
    setShowApplyFlightPathDialog(false); setShowFlightPathViewerDialog(false);
    setShowApplyBlockListDialog(false); setShowBlockListViewerDialog(false);
    setShowSendMessageDialog(false); setShowSignOutDialog(false); setShowRerouteDialog(false);
    setShowAttentionDialog(false); setShowTimerDialog(false); setShowPollDialog(false);
    setShowPollResultsDialog(false); setEndTestingTarget(null); setEndClassTarget(null);
    setRaisedHands(new Map());
    setSelectedTabsToClose(new Set()); setManageTabsStudentIds(null); setManageTabsTargetSnapshot('');
    setShowStopFocusDialog(false);
    setRecipientSnapshot(null);
    setSelectionLoss(null);
    clearStudentDetails(); cleanupLiveViews();
    const frame = requestAnimationFrame(() => activityBannerRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [classReaderKey, scheduledClassEnabled, workspaceTransitionKey, clearStudentDetails, cleanupLiveViews]);
  useLayoutEffect(() => {
    // The supervision groups shown changed (one ended, or one was assigned),
    // and with them maybe the view: with no view picked, the Dashboard
    // switches between Class and Claimed by itself. The teacher did not clear
    // these ticks or the chosen group, so they, and a selection already lost,
    // are recorded for the view now shown, and its fallback (every claimed
    // student, or the whole class) is refused. A school or schedule change,
    // or a view staff picked, records nothing.
    const previousScopeKey = selectionLossScopeRef.current;
    const scopeKey = selectionScopeKeyRef.current;
    const automaticViewSwitch = previousScopeKey !== scopeKey && !studentViewChosenRef.current
      && selectionScopeKeepsBoundary(previousScopeKey, scopeKey);
    if (previousScopeKey === scopeKey || automaticViewSwitch) {
      const previousIds = [...selectedStudentIdsRef.current];
      if (selectedSubgroupIdRef.current) previousIds.push(selectedSubgroupIdRef.current);
      setSelectionLoss((current) => recordSelectionLoss(current, {
        previousIds: current?.scopeKey === previousScopeKey ? [...(current.lostIds || []), ...previousIds] : previousIds,
        keptIds: [], scopeKey, reason: 'groups-changed',
      }));
    }
    setSelectedStudentIds(new Set());
    setSelectedServerSignOutStudentIds(new Set());
    setSelectedStudentBindingSnapshots(new Map());
    setSelectedSubgroupId('');
    setSearchQuery('');
    clearStudentDetails();
  }, [classReaderKey, studentView, automaticTestingTargetKey, clearStudentDetails]);

  const openOwnSupervision = useCallback(async (contexts = []) => {
    if (contexts.some(context => context.contextType === 'temporary_room')) {
      setAdminObservedSessionId(null);
      setOwnActivitySelection(null);
      setStudentView('claimed');
      await refreshDashboardActivity({ cancelRefetch: true });
      return;
    }
    if (contexts.some(context => context.scheduledConflictId || context.scheduleProfileApplicationId
      || ['testing', 'coverage', 'supervision'].includes(activityPurpose(context)) && context.purpose !== 'claim')) {
      try {
        const refreshed = await refreshDashboardActivity({ cancelRefetch: true, throwOnError: true });
        if (supervisionScopeRef.current !== classReaderKey) return;
        if (refreshed.data?.enabled === false) {
          setAdminObservedSessionId(null);
          await showOwnSupervision(contexts);
          return;
        }
        const requested = refreshed.data?.activities?.find(activity => contexts.some(context => context.id === activity.id)
          && activity.teacherId === currentUser?.id && activity.status === 'active' && activityAuthority(activity)?.supervisionContextId);
        if (!requested) throw new Error('This supervision is no longer available. Refresh the Supervision hub.');
        setOwnActivitySelection({ scope: classReaderKey, id: requested.id, transitionKey: activityTransitionKey(refreshed.data.current) });
        setAdminObservedSessionId(null);
        setStudentView('class');
      } catch (error) {
        if (supervisionScopeRef.current === classReaderKey) toast({ variant: 'destructive', title: 'Could not open supervision', description: error.response?.data?.error || error.message });
      }
      return;
    }
    setOwnActivitySelection(null);
    if (contexts.length) setConfirmedOwnStart({ scopeKey: classReaderKey, baselineUpdatedAt: claimedStudentsUpdatedAt });
    setAdminObservedSessionId(null);
    setSelectedStudentIds(new Set());
    setSelectedServerSignOutStudentIds(new Set());
    setSelectedStudentBindingSnapshots(new Map());
    setSelectedSubgroupId('');
    setSearchQuery('');
    clearStudentDetails();
    focusSupervisionNoticeRef.current = true;
    void queryClient.invalidateQueries({ queryKey: claimedStudentsQueryKey, exact: true });
    void showOwnSupervision(contexts);
    requestAnimationFrame(() => {
      if (supervisionScopeRef.current === classReaderKey && supervisionNoticeRef.current) {
        supervisionNoticeRef.current.focus();
        focusSupervisionNoticeRef.current = false;
      }
    });
  }, [claimedStudentsQueryKey, claimedStudentsUpdatedAt, classReaderKey, clearStudentDetails, showOwnSupervision, setStudentView, refreshDashboardActivity, setAdminObservedSessionId, currentUser?.id, toast]);

  useEffect(() => {
    // Establish the first scheduled boundary before consuming a navigation
    // choice; initial hydration must not erase an explicit Claimed/Open choice.
    if (!activeSchoolId || !currentUser?.id || dashboardActivityLoading || !hasSupervisionDashboardIntent(location.state)) return;
    const intent = consumeSupervisionDashboardIntent(location.state, {
      schoolId: activeSchoolId, viewerId: currentUser.id, isAdmin,
    });
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true, state: withoutSupervisionDashboardIntent(location.state),
    });
    if (!intent) return;
    if (intent.mode === 'observe' && isAdmin && activityAuthority(intent.activity)) {
      // Keep the requested authority visible even if it has ended. The normal
      // activity and roster reads reauthorize it and fail closed, never fallback.
      setAdminObservation({ scopeKey: classReaderKey, activity: intent.activity });
      setOwnActivitySelection(null);
      setStudentView('class');
      setSelectedStudentIds(new Set());
      setSelectedServerSignOutStudentIds(new Set());
      setSelectedStudentBindingSnapshots(new Map());
      setSelectedSubgroupId('');
      setSearchQuery('');
      clearStudentDetails();
      void refreshObservableActivities();
    } else if (intent.view) {
      setOwnActivitySelection(null);
      setAdminObservedSessionId(null);
      setStudentView(intent.view);
      if (intent.view === 'claimed') void queryClient.resetQueries({ queryKey: claimedStudentsQueryKey, exact: true });
    } else if (intent.contexts) openOwnSupervision(intent.contexts);
  }, [activeSchoolId, currentUser?.id, dashboardActivityLoading, location, navigate, openOwnSupervision, isAdmin, classReaderKey, setStudentView, clearStudentDetails, refreshObservableActivities, setAdminObservedSessionId, claimedStudentsQueryKey]);

  useEffect(() => {
    if (automaticallyShowingSupervision && focusSupervisionNoticeRef.current) {
      supervisionNoticeRef.current?.focus();
      focusSupervisionNoticeRef.current = false;
    }
    if (previousAutomaticSupervisionRef.current && !automaticallyShowingSupervision && studentView === 'class') {
      // Resolve today's authoritative active session, including applied custom
      // times. Never restore the class ID that preceded supervision.
      void queryClient.invalidateQueries({ queryKey: activeSessionQueryKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
    }
    previousAutomaticSupervisionRef.current = automaticallyShowingSupervision;
  }, [automaticallyShowingSupervision, studentView, activeSessionQueryKey]);

  useLayoutEffect(() => {
    // A detail drawer is an authority-bound view. Never let a selected row or
    // its history survive a class, school, viewer mode, view, or subgroup
    // transition and later bind to a coincidentally matching student ID.
    clearStudentDetails();
  }, [
    activeSchoolId,
    clearStudentDetails,
    currentUser?.id,
    dashboardCapabilities.mode,
    effectiveActivityId,
    selectedSubgroupId,
    studentView,
  ]);

  const { data: classroomStateResponse } = useQuery({
    queryKey: ['/api/commands/active-state', activeSchoolId, currentUser?.id, effectiveAuthorityKey],
    queryFn: ({ signal }) => requestActivityApi('GET', `/commands/active-state?${activityAuthorityQuery(effectiveAuthority)}`, undefined, { signal }),
    enabled: !!effectiveActivity?.id && !retainedObservedSession,
    refetchInterval: transportHealthy ? 30000 : 10000,
  });
  const activeClassroomStates = classroomStateResponse?.states ?? EMPTY_LIST;
  const restoredClassroomTransient = scheduledSupervisionId ? classroomStateResponse?.transient : null;
  useEffect(() => {
    if (!restoredClassroomTransient) return;
    const timer = restoredClassroomTransient.timer;
    const timerEnd = Date.parse(timer?.endsAt || '');
    const active = timer?.completedTargetCount > 0 && Number.isFinite(timerEnd) && timerEnd > Date.now();
    setTimerActive(active);
    setTimerSnapshot(active ? timer : null);
    setActivePoll(restoredClassroomTransient.poll?.isActive ? restoredClassroomTransient.poll : null);
    if (!active) return;
    const deadline = setTimeout(() => setTimerActive(false), Math.min(2147483647, Math.max(0, timerEnd - Date.now())));
    return () => clearTimeout(deadline);
  }, [restoredClassroomTransient]);

  useEffect(() => {
    if (!activeLiveViewMonitoringSuppressed) return;
    cleanupLiveViews();
  }, [activeLiveViewMonitoringSuppressed, cleanupLiveViews]);

  const { data: subgroups = EMPTY_LIST } = useQuery({
    queryKey: ['/api/groups', effectiveActivity?.groupId, 'subgroups'],
    queryFn: async () => {
      if (!effectiveActivity?.groupId) return [];
      const data = await apiRequest('GET', `/groups/${effectiveActivity.groupId}/subgroups`);
      return data.subgroups || [];
    },
    enabled: !!effectiveActivity?.groupId,
  });

  useEffect(() => {
    if (
      selectedSubgroupId
      && !subgroups.some((subgroup) => subgroup.id === selectedSubgroupId)
    ) {
      // The chosen group was removed (deleted elsewhere) while the class and
      // view stayed the same, so the teacher's target is recorded as lost: the
      // group itself and any ticks in it. A class change replaces the group
      // list in the same commit as its scope and records nothing.
      const previousIds = [...selectedStudentIdsRef.current, selectedSubgroupId];
      const scopeKey = selectionScopeKeyRef.current;
      if (selectionLossScopeRef.current === scopeKey) {
        setSelectionLoss((current) => recordSelectionLoss(current, {
          previousIds, keptIds: [], scopeKey, reason: 'group-removed',
        }));
      }
      setSelectedSubgroupId("");
      setSelectedStudentIds(new Set());
      setSelectedServerSignOutStudentIds(new Set());
      setSelectedStudentBindingSnapshots(new Map());
    }
  }, [selectedSubgroupId, subgroups]);

  const {
    data: subgroupMemberIds = EMPTY_LIST,
    isFetching: subgroupMembersFetching,
    isError: subgroupMembersError,
    error: subgroupMembersLoadError,
    refetch: refetchSubgroupMembers,
  } = useQuery(createSubgroupMembersQuery({
    groupId: effectiveActivity?.groupId,
    subgroupId: selectedSubgroupId,
    requestApi: apiRequest,
  }));
  const subgroupMembers = useMemo(
    () => new Set(subgroupMemberIds),
    [subgroupMemberIds],
  );
  const subgroupSelectionReady = !selectedSubgroupId
    || (!subgroupMembersFetching && !subgroupMembersError);

  const { data: initialRaisedHands } = useQuery({
    queryKey: ['/api/teacher/raised-hands', activeSchoolId, currentUser?.id, effectiveAuthorityKey],
    queryFn: ({ signal }) => requestActivityApi('GET', `/teacher/raised-hands?${activityAuthorityQuery(effectiveAuthority, true)}`, undefined, { signal }),
    enabled: !!effectiveActivity?.id && dashboardCapabilities.canUseTeacherFab,
    refetchInterval: transportHealthy ? 30000 : 10000,
  });

  const chat = useClasspilotSessionChat({
    schoolId: activeSchoolId,
    viewerId: currentUser?.id,
    sessionId: effectiveAuthority?.teachingSessionId, supervisionContextId: scheduledSupervisionId, contextAuthorityRevision,
    enabled: dashboardCapabilities.canUseTeacherFab && !classStudentTargetsUnavailable
      && !terminalSessionError
      && !(sessionSubscriptionState.status === 'terminal_error'
        && sessionSubscriptionState.sessionId === effectiveActivity?.id),
    wsAuthenticated,
    students,
    dismissedMessageIds,
    privateMessagingEnabled: sessionFabState?.messagingEnabled !== false && settings?.schoolStudentMessagingEnabled !== false,
  });
  const { studentMessages, chatReplies, pendingReplyStudentIds } = chat;
  const unreadByStudent = useMemo(() => countUnreadByStudent(studentMessages), [studentMessages]);
  // A thread the teacher started has no student message to carry a name.
  const chatNameById = useMemo(() => {
    const names = new Map();
    for (const row of students) {
      const id = row.studentId || row.id;
      const name = chatStudentName(row);
      if (id && name) names.set(id, name);
    }
    return names;
  }, [students]);
  const chatConversations = useMemo(
    () => deriveChatConversations(studentMessages, chatReplies, chatNameById),
    [studentMessages, chatReplies, chatNameById],
  );
  useClasspilotMessageAlert(chatConversations.totalUnread);
  const nextUnreadConversationId = longestWaitingUnreadId(chatConversations.conversations);
  // The class's hard messaging switch (a pause still lets the teacher write).
  // While it is off a tile offers no Message; its unread badge still opens a
  // thread that has unread messages, to read.
  const classMessagingEnabled = sessionFabState?.messagingEnabled !== false;
  // The school-wide switch arrives only with the dashboard settings, not in the
  // class state, and applies to scheduled classrooms too. While it is off a
  // private channel shows no chat, so no tile offers Message and the reply box
  // stays off. The server enforces this switch too; announcements are separate.
  // A missing field preserves the legacy on state.
  const schoolMessagingEnabled = settings?.schoolStudentMessagingEnabled !== false;
  const classAndSchoolMessagingEnabled = classMessagingEnabled && schoolMessagingEnabled;
  // The chat drawer is a sibling of the FAB, not a child: the FAB remounts
  // whenever the chat scope changes and would lose the open thread.
  const [chatView, setChatView] = useState({ scopeKey: activityScopeKey, open: false, tab: 'help', studentId: null, nonce: 0 });
  if (chatView.scopeKey !== activityScopeKey) setChatView({ scopeKey: activityScopeKey, open: false, tab: 'help', studentId: null, nonce: 0 });
  const chatViewRef = useRef(chatView);
  useLayoutEffect(() => { chatViewRef.current = { ...chatView, visible: chatView.open && chatView.tab === 'messages' && !selectedStudent }; }, [chatView, selectedStudent]);
  const chatOpenerRef = useRef(null);
  const chatFocusGenerationRef = useRef(0);
  const openChatThread = useCallback((studentId, opener) => {
    chatFocusGenerationRef.current += 1;
    chatOpenerRef.current = opener || null;
    setSelectedStudent(null);
    setChatView((current) => ({ ...current, open: true, tab: 'messages', studentId: studentId ?? current.studentId, nonce: current.nonce + 1 }));
  }, []);
  // A roster row, Find + Enter and "need reply" are open requests like a tile's:
  // the reply box takes focus once. Focus still returns to whatever opened
  // the panel when it closes.
  const openChatThreadFromList = useCallback((studentId) => {
    openChatThread(studentId, chatOpenerRef.current);
  }, [openChatThread]);
  const selectChatConversation = useCallback((studentId) => {
    setChatView((current) => ({ ...current, open: true, tab: 'messages', studentId }));
  }, []);
  const closeChatDrawer = useCallback(() => {
    const opener = chatOpenerRef.current;
    const focusGeneration = chatFocusGenerationRef.current + 1;
    chatFocusGenerationRef.current = focusGeneration;
    chatOpenerRef.current = null;
    setChatView((current) => ({ ...current, open: false }));
    requestAnimationFrame(() => {
      if (chatFocusGenerationRef.current === focusGeneration && opener?.isConnected) opener.focus();
    });
  }, []);

  const classTools = useClassTools({ schoolId: activeSchoolId, viewerId: currentUser?.id, authority: effectiveAuthority, authorityRevision: contextAuthorityRevision,
    scopeKey: activityScopeKey, enabled: dashboardCapabilities.canUseTeacherFab && !classStudentTargetsUnavailable,
    onError: error => toast({ variant: 'destructive', title: 'Class tools', description: error.message }) });

  // Sync initial raised hands to state
  useEffect(() => {
    if (!effectiveActivity?.id) {
      setRaisedHands(new Map());
      return;
    }
    if (initialRaisedHands?.raisedHands) {
      const handsMap = new Map();
      initialRaisedHands.raisedHands.forEach(hand => {
        handsMap.set(hand.studentId, {
          sessionId: hand.sessionId,
          studentId: hand.studentId,
          studentName: hand.studentName,
          studentEmail: hand.studentEmail,
          timestamp: hand.timestamp,
        });
      });
      setRaisedHands(handsMap);
    }
  }, [initialRaisedHands, effectiveActivity?.id]);

  const reconcileRecoveredDashboard = useCallback(() => coalescedRefreshRef.current(`recovery:${activityScopeKey}`, async () => {
    if (document.visibilityState !== 'visible') return;
    const scope = activityScopeKey;
    await Promise.allSettled([
      refreshDashboardActivity({ cancelRefetch: false }), refetchStudents(),
      queryClient.refetchQueries({ queryKey: coverageKeysRef.current.claimedStudentsQueryKey, exact: true, type: 'active' }),
      queryClient.refetchQueries({ queryKey: ['/api/coverage/available-students', activeSchoolId, currentUser?.id], type: 'active' }),
      queryClient.refetchQueries({ queryKey: ['/api/teacher/raised-hands', activeSchoolId, currentUser?.id, effectiveAuthorityKey], exact: true, type: 'active' }),
      queryClient.refetchQueries({ queryKey: ['/api/commands/active-state', activeSchoolId, currentUser?.id, effectiveAuthorityKey], exact: true, type: 'active' }),
    ]);
    if (activityScopeRef.current !== scope || document.visibilityState !== 'visible') return;
    queueTargetedScreenshotRefresh([...fastScreenshotStudentIdsRef.current], { immediate: true });
  }), [activityScopeKey, refreshDashboardActivity, refetchStudents, activeSchoolId, currentUser?.id, effectiveAuthorityKey, queueTargetedScreenshotRefresh]);
  useLayoutEffect(() => { recoveryRefreshRef.current = reconcileRecoveredDashboard; }, [reconcileRecoveredDashboard]);

  // WebSocket connection with automatic reconnection
  useEffect(() => {
    const generation = websocketGenerationRef.current + 1;
    websocketGenerationRef.current = generation;
    const pendingScreenshotStudentIds = pendingScreenshotStudentIdsRef.current;
    const targetedScreenshotAbortControllers = targetedScreenshotAbortControllersRef.current;
    let disposed = false;
    let transportDenied = false;
    let authenticatedOnce = false;
    let lastAuthenticatedSocket = null;
    const isCurrentGeneration = () => !disposed && websocketGenerationRef.current === generation;
    const isCurrentSocket = (socket) => isCurrentGeneration() && wsRef.current === socket;
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
    reconnectAttemptsRef.current = 0;

    const classRealtimeMessageEligibility = (message) => {
      const messageSchoolId = message?.schoolId || message?.data?.schoolId;
      if (
        messageSchoolId
        && String(messageSchoolId) !== String(activeSchoolIdRef.current)
      ) return false;
      const currentSessionId = effectiveActivityIdRef.current;
      const messageSessionId = realtimeMessageSessionId(message);
      // Admin school-wide has no teaching-session subscription. A delayed
      // event from a previously observed class must not mutate that view;
      // only genuinely school-wide/sessionless messages are eligible.
      if (!currentSessionId) return !messageSessionId;
      if (messageSessionId) return matchesActivityAuthority(message, effectiveAuthorityRef.current)
        && (!effectiveAuthorityRef.current?.supervisionContextId
          || String(message.contextAuthorityRevision ?? message.data?.contextAuthorityRevision) === String(contextAuthorityRevisionRef.current));
      const subscription = sessionSubscriptionStateRef.current;
      return subscription.status === 'active'
        && String(subscription.sessionId) === String(currentSessionId)
        && subscription.socketGeneration === generation;
    };

    const coverageRealtimeMessageEligibility = (message) => {
      const messageSchoolId = message?.schoolId || message?.data?.schoolId;
      if (
        messageSchoolId
        && String(messageSchoolId) !== String(activeSchoolIdRef.current)
      ) return false;
      const roster = queryClient.getQueryData(coverageKeysRef.current.claimedStudentsQueryKey);
      const rows = Array.isArray(roster) ? roster : roster?.students || [];
      const studentId = message?.studentId || message?.data?.studentId;
      const student = rows.find(row => row.studentId === studentId);
      if (!student) return false;
      if (!realtimeMessageSessionId(message)) return true; // Existing owner-only legacy delivery.
      return message.supervisionContextId === (student.contextId || student.supervisionContext?.id)
        && String(message.contextAuthorityRevision) === String(student.contextAuthorityRevision);
    };

    const flushRealtimeEvents = () => {
      realtimeFlushTimeoutRef.current = null;
      if (!isCurrentGeneration()) return;
      const queued = pendingRealtimeEventsRef.current;
      pendingRealtimeEventsRef.current = [];
      const queryKey = aggregatedStudentsQueryKeyRef.current;
      if (queued.length === 0) return;
      const currentSessionId = effectiveActivityIdRef.current;
      const classEvents = coalesceStudentRealtimeEvents(queued
        .filter((entry) => (
          entry.socketGeneration === generation
          && String(entry.sessionContextId || '') === String(currentSessionId || '')
          && entry.classEligible && classRealtimeMessageEligibility(entry.message)
        ))
        .map((entry) => entry.message));
      const coverageEvents = coalesceStudentRealtimeEvents(queued
        .filter((entry) => (
          entry.socketGeneration === generation
          && entry.coverageEligible && coverageRealtimeMessageEligibility(entry.message)
        ))
        .map((entry) => entry.message));
      const scope = {
        schoolId: activeSchoolIdRef.current,
        ...effectiveAuthorityRef.current,
        allowSessionlessEvents: true,
      };
      if (queryKey) {
        queryClient.setQueryData(queryKey, (old) => applyStudentRealtimeEvents(old, classEvents, scope));
      }
      // Coverage telemetry is delivered to the assigned staff member, not to a
      // teaching-session subscription. Update only rows already granted by the
      // claimed-students response; socket messages can never add visibility.
      queryClient.setQueryData(coverageKeysRef.current.claimedStudentsQueryKey, (old) => (
        applyStudentRealtimeEvents(old, coverageEvents, { schoolId: scope.schoolId })
      ));
    };

    const queueRealtimeEvent = (message) => {
      if (!isCurrentGeneration()) return;
      pendingRealtimeEventsRef.current.push({
        message,
        socketGeneration: generation,
        sessionContextId: effectiveActivityIdRef.current,
        classEligible: classRealtimeMessageEligibility(message),
        coverageEligible: coverageRealtimeMessageEligibility(message),
      });
      if (realtimeFlushTimeoutRef.current) return;
      realtimeFlushTimeoutRef.current = setTimeout(flushRealtimeEvents, 100);
    };

    const reconcileLegacyRealtime = () => {
      if (invalidateTimeoutRef.current) clearTimeout(invalidateTimeoutRef.current);
      invalidateTimeoutRef.current = setTimeout(() => {
        if (!isCurrentGeneration()) return;
        const queryKey = aggregatedStudentsQueryKeyRef.current;
        if (queryKey) queryClient.invalidateQueries({ queryKey, exact: true });
        queryClient.invalidateQueries({ queryKey: coverageKeysRef.current.claimedStudentsQueryKey, exact: true });
        invalidateTimeoutRef.current = null;
      }, 300);
    };

    const connectWebSocket = () => {
      if (!isCurrentGeneration() || transportDenied || document.visibilityState !== 'visible' || navigator.onLine === false) return;
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }

      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${protocol}//${window.location.host}/ws`;
      console.log('[Dashboard] Connecting to WebSocket (attempt', reconnectAttemptsRef.current + 1, '):', wsUrl);

      try {
        const socket = new WebSocket(wsUrl);
        wsRef.current = socket;
        setConnectionPhase('connecting'); setTransportHealthy(false);
        socket._monitor = createClasspilotTransportMonitor({ socket,
          onHealth: healthy => { if (isCurrentSocket(socket)) setTransportHealthy(healthy); },
          onPhase: phase => { if (isCurrentSocket(socket)) setConnectionPhase(phase); },
          onStable: () => { reconnectAttemptsRef.current = 0; },
          onTimeout: () => { if (isCurrentSocket(socket)) socket.close(4000, 'Monitoring response timeout'); },
        });

        socket.onopen = () => {
          if (!isCurrentSocket(socket)) return;
          console.log("[Dashboard] WebSocket connected successfully");
          setWsConnected(true);
          socket._monitor.opened();
          const auth = websocketAuthRef.current;
          if (auth) {
            socket.send(JSON.stringify({
              type: 'auth',
              ...auth,
            }));
          }


        };

        socket.onmessage = (event) => {
          if (!isCurrentSocket(socket)) return;
          try {
            const message = JSON.parse(event.data);
            socket._monitor.message(message);
            if (
              message.type === 'session-subscription-success'
              || message.type === 'session-subscription-error'
            ) {
              sessionSubscriptionPendingRef.current?.handleMessage?.(message, generation);
            }
            if (message.type === 'auth-success') {
              socket._monitor.authenticated(message);
              if (authenticatedOnce && lastAuthenticatedSocket !== socket) window.dispatchEvent(new Event(CLASSPILOT_TRANSPORT_RECOVERED_EVENT));
              authenticatedOnce = true;
              lastAuthenticatedSocket = socket;
              setWsAuthenticated(true);
              clientHealthRef.current.counters.recoveries += 1;
              void recoveryRefreshRef.current();
              void queryClient.invalidateQueries({ queryKey: [AUTOMATIC_FLIGHT_PATH_SESSION_KEY, activeSchoolIdRef.current] });
              authenticatedSchoolIdRef.current = activeSchoolIdRef.current;
            }
            if (message.type === 'auth-error') {
              setWsAuthenticated(false); setTransportHealthy(false); setConnectionPhase('recovering');
              authenticatedSchoolIdRef.current = null;
              webrtc.cleanup();
            }
            if (message.type === 'classpilot-command-update') {
              const publicCommand = message.command || {};
              const commandId = message.commandId || publicCommand.id;
              const coverageRoster = studentViewRef.current === 'claimed'
                ? queryClient.getQueryData(coverageKeysRef.current.claimedStudentsQueryKey) : null;
              const coverageRows = Array.isArray(coverageRoster) ? coverageRoster : coverageRoster?.students || [];
              if (!matchesCommandUpdateActivity(message, {
                schoolId: activeSchoolIdRef.current,
                authority: effectiveAuthorityRef.current,
                contextAuthorityRevision: contextAuthorityRevisionRef.current,
                knownCommand: knownClassroomCommandIdsRef.current.has(commandId),
                legacyCoverageStudents: coverageRows.filter(student => !student.assignedStaff?.id
                  || student.assignedStaff.id === websocketAuthRef.current?.userId),
              })) return;
              void queryClient.invalidateQueries({ queryKey: [AUTOMATIC_FLIGHT_PATH_SESSION_KEY, activeSchoolIdRef.current] });
              const focusCommandId = message.commandId || publicCommand.id;
              if (focusCommandId && publicCommand.commandType === 'activate-tab') {
                const updates = tabCommandUpdatesRef.current;
                updates.set(focusCommandId, message);
                if (updates.size > 100) updates.delete(updates.keys().next().value);
              }
              setLastTabActionResult((current) => current ? mergeCommandUpdateIntoBatches([current], message)[0] : current);

              const before = transientCommandOutcomesRef.current;
              const tracked = trackTransientCommandResponse(
                before,
                message,
                publicCommand.commandType,
              );
              const after = applyTransientCommandUpdate(tracked, message);
              if (after !== before) {
                transientCommandOutcomesRef.current = after;
                setTransientPendingControls(pendingTransientControls(after));
                setTransientCommandVersion((version) => version + 1);
                const id = message.commandId || publicCommand.id;
                const previousEntry = id ? before.get(id) : null;
                const currentEntry = id ? after.get(id) : null;
                const previousTimerEffect = latestTransientClassroomUiEffect(before, 'timer');
                const currentTimerEffect = latestTransientClassroomUiEffect(after, 'timer');
                if (
                  previousTimerEffect?.commandId !== currentTimerEffect?.commandId
                  || previousTimerEffect?.active !== currentTimerEffect?.active
                ) {
                  setTimerActive(currentTimerEffect?.active === true);
                  setTimerSnapshot(currentTimerEffect?.active ? currentTimerEffect.timer : null);
                }

                const previousPollEffect = latestTransientClassroomUiEffect(before, 'poll');
                const currentPollEffect = latestTransientClassroomUiEffect(after, 'poll');
                if (
                  previousPollEffect?.commandId !== currentPollEffect?.commandId
                  || previousPollEffect?.active !== currentPollEffect?.active
                ) {
                  if (currentPollEffect?.active) {
                    setActivePoll(currentPollEffect.poll);
                    if (previousPollEffect?.poll?.id !== currentPollEffect.poll.id) {
                      setPollResults([]);
                      setPollTotalResponses(0);
                    }
                  } else {
                    setActivePoll(null);
                    setShowPollResultsDialog(false);
                  }
                }
                if (
                  currentEntry
                  && (
                    (!previousEntry && currentEntry.summary.acknowledged > 0)
                    || currentEntry.summary.acknowledged > (previousEntry?.summary.acknowledged || 0)
                    || (currentEntry.summary.completed > (previousEntry?.summary.completed || 0)
                      && (currentEntry.deliveryPolicy === 'durable_message'
                        || currentEntry.summary.failed < (previousEntry?.summary.failed || 0)))
                    || currentEntry.summary.expired > (previousEntry?.summary.expired || 0)
                    || currentEntry.summary.failed > (previousEntry?.summary.failed || 0)
                    || currentEntry.summary.unavailable > (previousEntry?.summary.unavailable || 0)
                  )
                ) {
                  const feedback = transientEntryFeedback(currentEntry, commandStudentNames(tileLockStudentsRef.current.values()));
                  toast(feedback);
                }
              }
            }
            if (message.type === 'student-update') {
              queueRealtimeEvent(message);
              if (!Number.isSafeInteger(Number(message.revision ?? message.realtimeRevision))) {
                reconcileLegacyRealtime();
              }
            }
            if (message.type === 'live-view-requested') {
              if (!LIVE_VIEW_UI_ENABLED) return;
              if (!classRealtimeMessageEligibility(message)) return;
              void webrtc.handleLiveViewRequested(
                message.studentId,
                { authority: activityAuthority(message), contextAuthorityRevision: message.contextAuthorityRevision },
                message.negotiationId,
              ).then((offerSent) => {
                if (!offerSent) webrtc.stopLiveView(message.studentId);
              });
            }
            if (message.type === 'live-view-busy' || message.type === 'live-view-unavailable') {
              if (!LIVE_VIEW_UI_ENABLED) return;
              if (!classRealtimeMessageEligibility(message)) return;
              if (activeLiveViewStudentIdRef.current !== message.studentId) return;
              webrtc.stopLiveView(message.studentId);
              toast({
                title: message.type === 'live-view-busy' ? "Live View In Use" : "Live View Unavailable",
                description: message.type === 'live-view-busy'
                  ? "Another authorized teacher is already viewing this student. Try again after they stop."
                  : "The student device could not accept the live-view request. Try again in a moment.",
                variant: "destructive",
              });
            }
            if (message.type === 'answer') {
              if (!LIVE_VIEW_UI_ENABLED) return;
              if (!classRealtimeMessageEligibility(message)) return;
              webrtc.handleAnswer(message.from, message.sdp, message.negotiationId);
            }
            if (message.type === 'ice') {
              if (!LIVE_VIEW_UI_ENABLED) return;
              if (!classRealtimeMessageEligibility(message)) return;
              webrtc.handleIceCandidate(message.from, message.candidate, message.negotiationId);
            }
            if (message.type === 'hand-raised') {
              if (!classRealtimeMessageEligibility(message)) return;
              const eventSessionId = realtimeMessageSessionId(message);
              setRaisedHands(prev => {
                const newMap = new Map(prev);
                newMap.set(message.data.studentId, {
                  sessionId: eventSessionId,
                  studentId: message.data.studentId,
                  studentName: message.data.studentName,
                  studentEmail: message.data.studentEmail,
                  timestamp: message.data.timestamp,
                });
                return newMap;
              });
              toast({ title: "Hand Raised", description: `${message.data.studentName} is asking for help` });
            }
            if (message.type === 'hand-lowered') {
              if (!classRealtimeMessageEligibility(message)) return;
              setRaisedHands(prev => {
                const newMap = new Map(prev);
                newMap.delete(message.data.studentId);
                return newMap;
              });
            }
            if (message.type === 'hand-dismissed') {
              if (!classRealtimeMessageEligibility(message)) return;
              setRaisedHands(prev => {
                const newMap = new Map(prev);
                newMap.delete(message.studentId || message.data?.studentId);
                return newMap;
              });
            }
            if (message.type === 'student-message') {
              if (!classRealtimeMessageEligibility(message)) return;
              const msgId = message.data.id;
              if (dismissedMessageIds.current.has(msgId)) return;
              const newMsg = {
                id: msgId,
                ...activityLegacyBody(effectiveAuthorityRef.current),
                studentId: message.data.studentId,
                studentName: message.data.studentName,
                studentEmail: message.data.studentEmail,
                message: message.data.message,
                messageType: message.data.messageType,
                timestamp: message.data.timestamp,
                read: false,
              };
              if (!chat.receiveStudentMessage(newMsg)) return;
              const chatViewNow = chatViewRef.current;
              if (chatViewNow.visible && chatViewNow.studentId === message.data.studentId && document.visibilityState === 'visible' && document.hasFocus()) {
                // The teacher is looking at this thread: it reads as seen and needs no toast.
                queueReadReceipts(chat.markRead(newMsg.id));
                return;
              }
              toast({
                title: message.data.messageType === 'question' || looksLikeQuestion(message.data.message) ? "Question" : "Message",
                description: `${message.data.studentName}: ${message.data.message.slice(0, 50)}${message.data.message.length > 50 ? '...' : ''}`,
              });
            }
            if (message.type === 'class-tools-updated') {
              queryClient.invalidateQueries({ queryKey: ['/api/class-tools/state', activeSchoolIdRef.current] });
              queryClient.invalidateQueries({ queryKey: [AUTOMATIC_FLIGHT_PATH_SESSION_KEY, activeSchoolIdRef.current] });
            }
            if (message.type === 'chat-message-delivery') {
              if (!classRealtimeMessageEligibility(message)) return;
              const messageId = message.messageId || message.data?.messageId;
              if (!messageId) return;
              chat.receiveDelivery(messageId, message.deliveryStatus || message.data?.deliveryStatus,
                message.errorMessage || message.data?.errorMessage, message.seenAt || message.data?.seenAt || null);
            }
            if (message.type === 'chat-messages-read') {
              if (!classRealtimeMessageEligibility(message)) return;
              chat.receiveReadReceipt(message.messageIds || message.data?.messageIds, message.readAt || message.data?.readAt);
            }
            if (message.type === 'student-registered') {
              queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
            }
            if (message.type === 'student-signed-out') {
              const classEligible = classRealtimeMessageEligibility(message);
              const coverageEligible = coverageRealtimeMessageEligibility(message);
              if (!classEligible && !coverageEligible) return;
              const scope = {
                schoolId: activeSchoolIdRef.current,
                ...effectiveAuthorityRef.current,
                allowSessionlessEvents: classEligible,
              };
              const queryKey = aggregatedStudentsQueryKeyRef.current;
              const currentClassSnapshot = classEligible && queryKey
                ? queryClient.getQueryData(queryKey)
                : undefined;
              const nextClassSnapshot = classEligible && queryKey
                ? applyStudentRealtimeEvents(currentClassSnapshot, [message], scope)
                : currentClassSnapshot;
              const classMutationAccepted = Boolean(
                classEligible
                && queryKey
                && nextClassSnapshot !== currentClassSnapshot,
              );
              const coverageQueryKey = coverageKeysRef.current.claimedStudentsQueryKey;
              const currentCoverageSnapshot = coverageEligible
                ? queryClient.getQueryData(coverageQueryKey)
                : undefined;
              const nextCoverageSnapshot = coverageEligible
                ? applyStudentRealtimeEvents(currentCoverageSnapshot, [message], {
                    schoolId: scope.schoolId,
                  })
                : currentCoverageSnapshot;
              const coverageMutationAccepted = coverageEligible
                && nextCoverageSnapshot !== currentCoverageSnapshot;
              if (!classMutationAccepted && !coverageMutationAccepted) return;
              if (classMutationAccepted) webrtc.stopLiveView(message.studentId);
              void purgeStudentTileCaches(queryClient, [message.studentId]);
              // A sign-out tombstone is terminal for the current binding. Drop
              // any older queued telemetry for the student, then apply the
              // tombstone immediately only to the independently authorized
              // classroom and/or coverage cache.
              pendingRealtimeEventsRef.current = pendingRealtimeEventsRef.current.filter((queued) => (
                queued.message?.studentId !== message.studentId
              ));
              if (classMutationAccepted) {
                queryClient.setQueryData(queryKey, nextClassSnapshot);
                queryClient.invalidateQueries({ queryKey, exact: true });
              }
              if (coverageMutationAccepted) {
                queryClient.setQueryData(coverageQueryKey, nextCoverageSnapshot);
                queryClient.invalidateQueries({ queryKey: coverageQueryKey, exact: true });
              }
            }
            if (message.type === 'session-ended') {
              const endedOwnSession = Boolean(
                message.sessionId
                && effectiveActivityIdRef.current
                && message.sessionId === effectiveActivityIdRef.current,
              );
              queryClient.invalidateQueries({ queryKey: ['/api/sessions/active'], exact: false });
              queryClient.invalidateQueries({ queryKey: ['/api/sessions/all'], exact: false });
              queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
              queryClient.invalidateQueries({ queryKey: ['/api/groups'], exact: false });
              queryClient.invalidateQueries({ queryKey: ['/api/teacher/groups'], exact: false });
              if (endedOwnSession) {
                webrtc.cleanup();
                const description = message.summaryDisposition === 'already_queued'
                  ? "The class ended. Its Session Summary was already queued for email."
                  : message.summaryDisposition === 'not_applicable'
                    ? "The class ended. No Session Summary was required."
                    : message.reason === 'scheduled_end'
                      ? "The scheduled class ended. Its Session Summary is queued for email."
                      : "The class ended. Its Session Summary is queued for email.";
                toast({ title: "Class Ended", description });
              }
            }
            if (message.type === 'scheduled-class-conflict-updated') {
              queryClient.invalidateQueries({ queryKey: coverageKeysRef.current.summaryQueryKey, exact: true });
              queryClient.invalidateQueries({ queryKey: ['/api/coverage/available-students'] });
              queryClient.invalidateQueries({ queryKey: ['/api/coverage/claimed-students'] });
              queryClient.invalidateQueries({ queryKey: ['/api/sessions/active'], exact: false });
              queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
            }
            if (message.type === 'dashboard-activity-updated') {
              const messageSchoolId = message.schoolId || message.data?.schoolId;
              if (!messageSchoolId || String(messageSchoolId) === String(activeSchoolIdRef.current)) {
                queryClient.invalidateQueries({ queryKey: ['/api/classpilot/dashboard-activity', activeSchoolIdRef.current] });
              }
            }
            if (['coverage-summary-updated', 'dashboard-activity-updated', 'session-ended', 'supervision-context-updated', 'supervision-context-ended'].includes(message.type)) {
              const eventSchoolId = message.schoolId || message.data?.schoolId;
              if (!eventSchoolId || String(eventSchoolId) === String(activeSchoolIdRef.current)) {
                void queryClient.invalidateQueries({ queryKey: ['/api/classpilot/observable-activities', activeSchoolIdRef.current] });
                if (effectiveAuthorityRef.current?.supervisionContextId && (message.type === 'coverage-summary-updated'
                  || message.supervisionContextId === effectiveAuthorityRef.current.supervisionContextId)) {
                  void purgeAllStudentTileCaches(queryClient);
                  const key = aggregatedStudentsQueryKeyRef.current;
                  if (key) void queryClient.resetQueries({ queryKey: key, exact: true });
                }
              }
            }
            if (message.type === 'coverage-summary-updated') {
              queryClient.invalidateQueries({ queryKey: ['/api/classpilot/dashboard-activity', activeSchoolIdRef.current] });
              const messageSchoolId = message.schoolId || message.data?.schoolId;
              if (messageSchoolId && String(messageSchoolId) !== String(activeSchoolIdRef.current)) return;
              queryClient.invalidateQueries({ queryKey: coverageKeysRef.current.summaryQueryKey, exact: true });
              queryClient.invalidateQueries({ queryKey: ['/api/sessions/active'], exact: false });
              if (studentViewRef.current === 'available') {
                queryClient.invalidateQueries({ queryKey: ['/api/coverage/available-students', activeSchoolIdRef.current] });
              }
              if (studentViewRef.current === 'claimed') {
                queryClient.invalidateQueries({ queryKey: coverageKeysRef.current.claimedStudentsQueryKey, exact: true });
              }
            }
            if (message.type === 'schedule-change-updated' || message.type === 'classpilot-schedule-change-updated') {
              void invalidateScheduleChanges(activeSchoolIdRef.current);
              queryClient.invalidateQueries({ queryKey: ['/api/teacher/groups'], exact: false });
              queryClient.invalidateQueries({ queryKey: ['/api/sessions/active'], exact: false });
            }
            if (message.type === 'ai-classification') {
              queueRealtimeEvent(message);
              if (!Number.isSafeInteger(Number(message.revision ?? message.realtimeRevision))) {
                reconcileLegacyRealtime();
              }
            }
            if (message.type === 'safety-alert') {
              if (!classRealtimeMessageEligibility(message)) return;
              const safetyAlertQueryKey = aggregatedStudentsQueryKeyRef.current;
              const safetyAlertRoster = safetyAlertQueryKey
                ? queryClient.getQueryData(safetyAlertQueryKey)
                : undefined;
              const safetyAlertStudent = Array.isArray(safetyAlertRoster) && message.studentId
                ? safetyAlertRoster.find((student) => String(student?.studentId ?? '') === String(message.studentId))
                : undefined;
              const safetyAlertRosterName = safetyAlertStudent
                ? (safetyAlertStudent.studentName
                  || safetyAlertStudent.name
                  || [safetyAlertStudent.firstName, safetyAlertStudent.lastName].filter(Boolean).join(' ').trim()
                  || safetyAlertStudent.email)
                : '';
              const who = message.studentName || safetyAlertRosterName || message.studentEmail || 'A student';
              toast({
                title: "Safety Alert",
                description: `${who} may need attention — ${message.reason || message.classification?.reason || 'flagged content detected'}`,
                variant: "destructive",
              });
              queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
            }
            if (message.type === 'screenshot-available') {
              const eligible = studentViewRef.current === 'claimed'
                ? coverageRealtimeMessageEligibility(message)
                : classRealtimeMessageEligibility(message);
              if (!eligible) return;
              screenshotRecoveryRef.current.delete(message.studentId);
              queueTargetedScreenshotRefresh(message.studentId);
            }
            if (message.type === 'student-event') {
              if (!classRealtimeMessageEligibility(message)) return;
              if (message.eventType === 'blocked_domain') {
                toast({
                  title: "Blocked Site",
                  description: `${message.studentName || 'A student'} attempted to visit a blocked domain`,
                });
              }
            }
          } catch (error) {
            console.error("[Dashboard] WebSocket message error:", error);
          }
        };

        socket.onclose = (event) => {
          socket._monitor?.dispose();
          if (!isCurrentSocket(socket)) return;
          webrtc.cleanup();
          setWsConnected(false); setTransportHealthy(false);
          setConnectionPhase(navigator.onLine === false ? 'offline' : 'recovering');
          setWsAuthenticated(false);
          authenticatedSchoolIdRef.current = null;
          wsRef.current = null;
          if (event.code === 1008) { transportDenied = true; setConnectionPhase('denied'); return; }
          reconnectAttemptsRef.current++;
          clientHealthRef.current.counters.reconnects += 1;
          const delay = classpilotReconnectDelay(reconnectAttemptsRef.current);
          reconnectTimeoutRef.current = setTimeout(connectWebSocket, delay);
        };

        socket.onerror = (error) => {
          if (!isCurrentSocket(socket)) return;
          console.error("[Dashboard] WebSocket error:", error);
          setWsConnected(false);
        };
      } catch (error) {
        if (!isCurrentGeneration()) return;
        console.error("[Dashboard] Failed to create WebSocket:", error);
        setWsConnected(false);
        reconnectAttemptsRef.current++;
        const delay = classpilotReconnectDelay(reconnectAttemptsRef.current);
        reconnectTimeoutRef.current = setTimeout(connectWebSocket, delay);
      }
    };

    const resumeSocket = () => {
      if (document.visibilityState !== 'visible') {
        if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
        wsRef.current?._monitor?.visibility();
        screenshotQueueRef.current.clear();
        return;
      }
      if (navigator.onLine === false) { setTransportHealthy(false); setConnectionPhase('offline'); return; }
      if (wsRef.current && [WebSocket.OPEN, WebSocket.CONNECTING].includes(wsRef.current.readyState)) wsRef.current._monitor?.visibility();
      else connectWebSocket();
    };
    document.addEventListener('visibilitychange', resumeSocket);
    window.addEventListener('online', resumeSocket);
    window.addEventListener('offline', resumeSocket);
    connectWebSocket();

    return () => {
      document.removeEventListener('visibilitychange', resumeSocket);
      window.removeEventListener('online', resumeSocket);
      window.removeEventListener('offline', resumeSocket);
      screenshotQueueRef.current.clear();
      disposed = true;
      if (websocketGenerationRef.current === generation) {
        websocketGenerationRef.current = generation + 1;
      }
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }
      if (invalidateTimeoutRef.current) {
        clearTimeout(invalidateTimeoutRef.current);
        invalidateTimeoutRef.current = null;
      }
      if (realtimeFlushTimeoutRef.current) {
        clearTimeout(realtimeFlushTimeoutRef.current);
        realtimeFlushTimeoutRef.current = null;
      }
      if (screenshotRefetchTimeoutRef.current) {
        clearTimeout(screenshotRefetchTimeoutRef.current);
        screenshotRefetchTimeoutRef.current = null;
      }
      pendingScreenshotStudentIds.clear();
      for (const controller of targetedScreenshotAbortControllers) {
        controller.abort();
      }
      targetedScreenshotAbortControllers.clear();
      pendingRealtimeEventsRef.current = [];
      const socket = wsRef.current;
      if (socket && wsRef.current === socket) {
        socket._monitor?.dispose();
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        socket.close();
        wsRef.current = null;
      }
      if (liveViewTimerRef.current) clearTimeout(liveViewTimerRef.current);
      liveViewTimerRef.current = null;
      if (liveViewConnectTimerRef.current) clearTimeout(liveViewConnectTimerRef.current);
      liveViewConnectTimerRef.current = null;
      webrtc.cleanup();
    };
  // Replace the socket when its authenticated school or viewer changes.
  // Other live values are carried through refs.
  }, [currentUser?.schoolId, currentUser?.id, token]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-authenticate when currentUser becomes available (e.g. token loaded after WS connected)
  useEffect(() => {
    const alreadyAuthenticatedForSchool = wsAuthenticated
      && authenticatedSchoolIdRef.current === currentUser?.schoolId;
    if (!currentUser?.id || !token || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN || alreadyAuthenticatedForSchool) return;
    setWsAuthenticated(false);
    wsRef.current.send(JSON.stringify({
      type: 'auth',
      role: currentUser.role === 'admin' || currentUser.role === 'school_admin' ? 'school_admin' : 'teacher',
      userId: currentUser.id,
      userToken: token,
      schoolId: currentUser.schoolId,
    }));
  }, [currentUser?.id, currentUser?.role, currentUser?.schoolId, token, wsConnected, wsAuthenticated]);

  useEffect(() => {
    const subscriptionGeneration = sessionSubscriptionGenerationRef.current + 1;
    sessionSubscriptionGenerationRef.current = subscriptionGeneration;
    const sessionId = effectiveActivityId;
    const authority = effectiveAuthority;
    const socket = wsRef.current;
    const socketGeneration = websocketGenerationRef.current;
    let stopped = false;

    const clearTimers = () => {
      if (sessionSubscriptionAckTimeoutRef.current) {
        clearTimeout(sessionSubscriptionAckTimeoutRef.current);
        sessionSubscriptionAckTimeoutRef.current = null;
      }
      if (sessionSubscriptionRetryTimeoutRef.current) {
        clearTimeout(sessionSubscriptionRetryTimeoutRef.current);
        sessionSubscriptionRetryTimeoutRef.current = null;
      }
    };
    const publishState = (status, errorCode = null) => {
      if (stopped || sessionSubscriptionGenerationRef.current !== subscriptionGeneration) return;
      const next = { status, sessionId: sessionId || null, errorCode, socketGeneration };
      sessionSubscriptionStateRef.current = next;
      setSessionSubscriptionState(next);
    };

    clearTimers();
    sessionSubscriptionPendingRef.current = null;
    sessionSubscriptionAttemptRef.current = 0;

    if (!sessionId || !sessionSubscriptionEligible) {
      publishState('not_applicable');
      return () => {
        stopped = true;
        clearTimers();
      };
    }
    if (!wsAuthenticated || !wsConnected || !socket || socket.readyState !== WebSocket.OPEN) {
      publishState('retrying');
      return () => {
        stopped = true;
        clearTimers();
      };
    }

    const isCurrentAttempt = () => (
      !stopped
      && sessionSubscriptionGenerationRef.current === subscriptionGeneration
      && websocketGenerationRef.current === socketGeneration
      && wsRef.current === socket
      && effectiveActivityIdRef.current === sessionId
    );
    const scheduleRetry = () => {
      if (!isCurrentAttempt()) return;
      clearTimers();
      sessionSubscriptionPendingRef.current = null;
      const retryIndex = Math.min(
        sessionSubscriptionAttemptRef.current,
        SESSION_SUBSCRIPTION_RETRY_MS.length - 1,
      );
      const delayMs = SESSION_SUBSCRIPTION_RETRY_MS[retryIndex];
      sessionSubscriptionAttemptRef.current += 1;
      publishState('retrying');
      sessionSubscriptionRetryTimeoutRef.current = setTimeout(sendSubscription, delayMs);
    };
    const sendSubscription = () => {
      if (!isCurrentAttempt() || socket.readyState !== WebSocket.OPEN) return;
      clearTimers();
      const requestId = createRealtimeRequestId('subscribe');
      publishState(sessionSubscriptionAttemptRef.current === 0 ? 'pending' : 'retrying');
      const pending = {
        subscriptionGeneration,
        socketGeneration,
        sessionId,
        requestId,
        handleMessage(message, messageSocketGeneration) {
          if (!isCurrentAttempt() || messageSocketGeneration !== socketGeneration) return;
          const acknowledgedSessionId = realtimeMessageSessionId(message);
          if (!acknowledgedSessionId || !matchesActivityAuthority(message, authority)) return;
          const acknowledgedRequestId = message.requestId == null
            ? null
            : normalizedRequestId(message.requestId);
          if (message.requestId != null && !acknowledgedRequestId) return;
          // Old servers ACK by session only. New servers echo the opaque ID so
          // a delayed A→B→A acknowledgement cannot activate the wrong request.
          if (acknowledgedRequestId && acknowledgedRequestId !== requestId) return;
          clearTimers();
          sessionSubscriptionPendingRef.current = null;
          if (message.type === 'session-subscription-success') {
            publishState('active');
            void recoveryRefreshRef.current();
            return;
          }
          const errorCode = typeof message.code === 'string'
            ? message.code
            : typeof message.errorCode === 'string'
              ? message.errorCode
              : 'SUBSCRIPTION_SERVICE_UNAVAILABLE';
          if (
            errorCode === 'SESSION_UNAVAILABLE'
            || errorCode === 'SESSION_ID_REQUIRED'
            || errorCode === 'REQUEST_ID_INVALID'
          ) {
            publishState('terminal_error', errorCode);
            void queryClient.invalidateQueries({ queryKey: ['/api/sessions/active'], exact: false });
            void queryClient.invalidateQueries({ queryKey: ['/api/sessions/all'], exact: false });
            return;
          }
          scheduleRetry();
        },
      };
      sessionSubscriptionPendingRef.current = pending;
      socket.send(JSON.stringify({ type: 'subscribe-session', ...activityLegacyBody(effectiveAuthorityRef.current), contextAuthorityRevision, ...(retainedObservedSession ? { accessMode: 'observe' } : {}), requestId }));
      sessionSubscriptionAckTimeoutRef.current = setTimeout(() => {
        if (sessionSubscriptionPendingRef.current !== pending) return;
        scheduleRetry();
      }, SESSION_SUBSCRIPTION_ACK_TIMEOUT_MS);
    };

    sendSubscription();
    return () => {
      stopped = true;
      clearTimers();
      if (sessionSubscriptionPendingRef.current?.subscriptionGeneration === subscriptionGeneration) {
        sessionSubscriptionPendingRef.current = null;
      }
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
          type: 'unsubscribe-session',
          ...activityLegacyBody(authority), contextAuthorityRevision,
          requestId: createRealtimeRequestId('unsubscribe'),
        }));
      }
    };
  }, [effectiveActivityId, effectiveAuthorityKey, Boolean(retainedObservedSession), sessionSubscriptionEligible, wsAuthenticated, wsConnected]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    knownClassroomCommandIdsRef.current.clear();
    transientCommandOutcomesRef.current = new Map();
    windowsFinalStatusReadsRef.current.clear();
    setTransientPendingControls({ timer: false, poll: false });
    setTimerActive(false);
    setTimerSnapshot(null);
    setActivePoll(null);
    setShowPollResultsDialog(false);
    if (commandExpiryTimeoutRef.current) {
      clearTimeout(commandExpiryTimeoutRef.current);
      commandExpiryTimeoutRef.current = null;
    }
  }, [activeSchoolId, effectiveActivityId, effectiveAuthorityKey]);

  useEffect(() => {
    if (commandExpiryTimeoutRef.current) {
      clearTimeout(commandExpiryTimeoutRef.current);
      commandExpiryTimeoutRef.current = null;
    }
    const expiresAt = findNextTransientExpiry(transientCommandOutcomesRef.current, Date.now());
    if (expiresAt === null) return undefined;

    commandExpiryTimeoutRef.current = setTimeout(() => {
      commandExpiryTimeoutRef.current = null;
      const before = transientCommandOutcomesRef.current;
      const after = expireTransientCommands(before, Date.now());
      if (after !== before) {
        transientCommandOutcomesRef.current = after;
        setTransientPendingControls(pendingTransientControls(after));
        const notified = new Set();
        for (const [id, entry] of after) {
          const previousEntry = before.get(id);
          const batch = entry.feedbackBatch || id;
          if (entry.summary.expired > (previousEntry?.summary.expired || 0) && !notified.has(batch)) {
            notified.add(batch);
            toast(transientEntryFeedback(entry, commandStudentNames(tileLockStudentsRef.current.values())));
          }
        }
      }
      setTransientCommandVersion((version) => version + 1);
    }, Math.max(0, expiresAt - Date.now()));

    return () => {
      if (commandExpiryTimeoutRef.current) {
        clearTimeout(commandExpiryTimeoutRef.current);
        commandExpiryTimeoutRef.current = null;
      }
    };
  }, [transientCommandVersion, toast]);

  // Windows children do not publish into the Chromebook student socket cache.
  // Read only the commands this view issued, keeping their original authority
  // and exact target tuples through acknowledgement and partial failures.
  useEffect(() => {
    const controller = new AbortController();
    let stopped = false;
    let timer;
    let reading = false;
    const scope = commandControlScopeKey;
    const tick = async () => {
      if (stopped || reading || document.visibilityState !== 'visible') return;
      reading = true;
      for (const id of windowsFinalStatusReadsRef.current) if (!transientCommandOutcomesRef.current.has(id)) windowsFinalStatusReadsRef.current.delete(id);
      const entries = pendingWindowsCommandOutcomes(transientCommandOutcomesRef.current, windowsFinalStatusReadsRef.current);
      await Promise.all(entries.map(async entry => {
        try {
          const command = entry.command;
          const authority = command.teachingSessionId ? { teachingSessionId: command.teachingSessionId }
            : { supervisionContextId: command.supervisionContextId };
          const data = await readWindowsCommandOutcome(entry, { finalReads: windowsFinalStatusReadsRef.current, signal: controller.signal,
            read: () => requestActivityApi('GET', `/classpilot/windows/commands/${encodeURIComponent(command.id)}?${activityAuthorityQuery(authority)}`,
              undefined, { signal: controller.signal, contextAuthorityRevision: command.contextAuthorityRevision }) });
          if (stopped || scope !== commandControlScopeRef.current || data?.command?.id !== command.id) return;
          const targetKey = target => JSON.stringify([target.studentId, target.sourceRef, target.bindingRevision]);
          const expected = command.targets.map(targetKey).sort();
          if (JSON.stringify(data.command.targets?.map(targetKey).sort()) !== JSON.stringify(expected)) return;
          const before = transientCommandOutcomesRef.current;
          const previous = before.get(command.id);
          if (JSON.stringify(previous?.command?.targets) === JSON.stringify(data.command.targets)) return;
          const after = applyTransientCommandUpdate(before, data);
          transientCommandOutcomesRef.current = after;
          setTransientPendingControls(pendingTransientControls(after));
          setTransientCommandVersion(version => version + 1);
          setLastTabActionResult(current => current ? mergeCommandUpdateIntoBatches([current], data)[0] : current);
          const timerEffect = latestTransientClassroomUiEffect(after, 'timer');
          const pollEffect = latestTransientClassroomUiEffect(after, 'poll');
          if (command.commandType === 'timer' && timerEffect) { setTimerActive(timerEffect.active === true); setTimerSnapshot(timerEffect.active ? timerEffect.timer : null); }
          if (command.commandType === 'poll' && pollEffect) setActivePoll(pollEffect.active ? pollEffect.poll : null);
          if (data.command.targets.some(target => ['failed', 'unavailable', 'expired'].includes(target.status))) {
            toast(transientEntryFeedback(after.get(command.id), commandStudentNames(tileLockStudentsRef.current.values())));
          }
        } catch { /* A failed status read never retries or resends the command. */ }
      }));
      reading = false;
      if (!stopped && entries.length) timer = setTimeout(tick, 5_000);
    };
    const visible = () => { clearTimeout(timer); if (document.visibilityState === 'visible') timer = setTimeout(tick, 0); };
    timer = setTimeout(tick, 2_000);
    document.addEventListener('visibilitychange', visible);
    return () => { stopped = true; controller.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', visible); };
  }, [commandControlScopeKey, transientCommandVersion, toast]); // eslint-disable-line react-hooks/exhaustive-deps

  // Check if student is off-task
  const isStudentOffTask = (student) => {
    const monitoring = studentView === 'class'
      ? monitoringDisplayFor(student)
      : deriveStudentMonitoringDisplay(student, freshnessNowMs);
    if (!monitoring.telemetryCurrent) return false;
    if (student.cameraActive) return true;
    if (!student.activeTabUrl) return false;
    if (student.status !== 'online') return false;

    // A tile-level "Allow 10 min" is an authoritative, self-expiring teacher
    // allow: it must clear the off-task flag exactly like a session allow.
    const temporaryAllowDomains = activeTemporaryAllows(student, freshnessNowMs).map((allow) => allow.domain);
    return isStudentUrlOffTask({
      student,
      teacherAllowedDomains: temporaryAllowDomains.length > 0
        ? [...teacherAllowedDomainPatterns, ...temporaryAllowDomains]
        : teacherAllowedDomainPatterns,
      schoolAllowedDomains: settings?.allowedDomains || EMPTY_LIST,
      flightPaths,
    });
  };

  const handleAllowDomain = (domain) => {
    setTeacherAllowedDomains(prev => new Set(prev).add(domain));
  };

  const isStudentStructurallyCommandable = (student) => (
    (!isStudentInTemporarySupervision(student) || student?.supervisionContext?.id === scheduledSupervisionId) && !isStudentOwnedByAnotherClass(student)
  );
  const isStudentCommandable = (student, { allowSafetyUnlock = false } = {}) => {
    if (!isStudentStructurallyCommandable(student)) return false;
    if (student.windowsBrowserMode) return !student.windowsBrowserUnavailable && student.windowsBrowserSources.some(source =>
      deriveStudentMonitoringDisplay(source, freshnessNowMs).telemetryCurrent);
    const display = studentView === 'class'
      ? monitoringDisplayFor(student)
      : deriveStudentMonitoringDisplay(student, freshnessNowMs);
    return display.telemetryCurrent || (
      allowSafetyUnlock
      && (student?.screenLocked === true || student?.classroomState?.restrictions?.screenLock?.active === true
        || student?.classroomState?.restrictions?.focus?.active === true
        || ['active', 'suspended'].includes(student?.focus?.state))
      && studentSupportsCapability(student, 'screenOnlyUnlockV1')
    );
  };
  const isStudentServerSignOutEligible = (student) => (
    (dashboardCapabilities.ownedClassSession || dashboardCapabilities.scheduledSupervision)
    && isStudentStructurallyCommandable(student)
    && student?.isLoggedIn === true
    && student?.loginState !== 'not_logged_in'
  );
  const isStudentSafetyUnlockSelectable = (student) => (
    dashboardCapabilities.allows('unlock-screen')
    && student?.isLoggedIn === true
    && student?.loginState !== 'not_logged_in'
    && isStudentCommandable(student, { allowSafetyUnlock: true })
  );
  const isStudentCommandSelectable = (student) => (
    isStudentCommandable(student) || isStudentSafetyUnlockSelectable(student)
  );
  const signOutSelectionBindingFor = (student) => studentSignOutSelectionBinding({
    schoolId: activeSchoolId,
    viewerId: currentUser?.id,
    mode: dashboardCapabilities.mode,
    ...effectiveAuthority,
    student,
  });

  // Selection handlers. Any selection the teacher makes replaces a selection
  // that was lost automatically (selectionLoss).
  const toggleStudentSelection = (studentId) => {
    if (studentView === 'available' && !availableStudentsReady) return;
    const student = filteredStudents.find((row) => row.studentId === studentId);
    if (studentView === "class" && !isStudentCommandSelectable(student)) {
      if (isStudentLateSignInRestrictionEligible(student)) {
        const wasSelected = selectedStudentIds.has(studentId);
        setSelectionLoss(null);
        setSelectedStudentIds((current) => {
          const next = new Set(current);
          if (next.has(studentId)) next.delete(studentId);
          else next.add(studentId);
          return next;
        });
        setSelectedServerSignOutStudentIds((current) => {
          if (!current.has(studentId)) return current;
          const next = new Set(current);
          next.delete(studentId);
          return next;
        });
        setSelectedStudentBindingSnapshots((current) => {
          if (!wasSelected && !current.has(studentId)) return current;
          const next = new Map(current);
          next.delete(studentId);
          return next;
        });
        return;
      }
      if (isStudentServerSignOutEligible(student)) {
        const bindingSnapshot = signOutSelectionBindingFor(student);
        if (!bindingSnapshot) {
          toast({
            variant: "destructive",
            title: "Student session changed",
            description: "Refresh the dashboard and select the student again before signing out.",
          });
          return;
        }
        const wasSelectedForSignOutOnly = selectedServerSignOutStudentIds.has(studentId);
        setSelectionLoss(null);
        setSelectedStudentIds((current) => {
          if (!current.has(studentId)) return current;
          const next = new Set(current);
          next.delete(studentId);
          return next;
        });
        setSelectedServerSignOutStudentIds((current) => {
          const next = new Set(current);
          if (next.has(studentId)) next.delete(studentId);
          else next.add(studentId);
          return next;
        });
        setSelectedStudentBindingSnapshots((current) => {
          const next = new Map(current);
          if (wasSelectedForSignOutOnly) next.delete(studentId);
          else next.set(studentId, bindingSnapshot);
          return next;
        });
        return;
      }
      const structurallyCommandable = isStudentStructurallyCommandable(student);
      toast({
        variant: "destructive",
        title: structurallyCommandable
          ? 'Monitoring is updating'
          : isStudentInTemporarySupervision(student)
            ? "Student is in supervision"
            : "Student moved to another class",
        description: structurallyCommandable
          ? 'Wait for current monitoring to recover before targeting this student.'
          : isStudentInTemporarySupervision(student)
            ? "Return the student to class before using ClassPilot controls."
            : "The most recent active class session controls this student.",
      });
      return;
    }
    if (selectedServerSignOutStudentIds.has(studentId)) {
      setSelectionLoss(null);
      setSelectedServerSignOutStudentIds((current) => {
        if (!current.has(studentId)) return current;
        const next = new Set(current);
        next.delete(studentId);
        return next;
      });
      setSelectedStudentBindingSnapshots((current) => {
        if (!current.has(studentId)) return current;
        const next = new Map(current);
        next.delete(studentId);
        return next;
      });
      return;
    }
    const wasSelected = selectedStudentIds.has(studentId);
    const bindingSnapshot = studentView === 'class'
      ? signOutSelectionBindingFor(student)
      : null;
    setSelectionLoss(null);
    setSelectedStudentIds((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(studentId)) { newSet.delete(studentId); } else { newSet.add(studentId); }
      return newSet;
    });
    setSelectedStudentBindingSnapshots((current) => {
      const next = new Map(current);
      if (wasSelected || !bindingSnapshot) next.delete(studentId);
      else next.set(studentId, bindingSnapshot);
      return next;
    });
  };
  const selectAll = () => {
    if (studentView === 'available') {
      if (!availableStudentsReady) return;
      setSelectedStudentIds(current => new Set([...current, ...filteredStudents.map(student => student.studentId)]));
      setAvailableSelectionNotice('');
      return;
    }
    const allStudentIds = selectAllStudents.map((s) => s.studentId);
    setSelectionLoss(null);
    setSelectedStudentIds(new Set(allStudentIds));
    setSelectedServerSignOutStudentIds(new Set());
    setSelectedStudentBindingSnapshots(new Map(
      studentView === 'class'
        ? selectAllStudents
          .map((student) => [student.studentId, signOutSelectionBindingFor(student)])
          .filter(([, bindingSnapshot]) => bindingSnapshot)
        : EMPTY_LIST,
    ));
  };
  const clearSelection = () => {
    setSelectionLoss(null);
    setAvailableSelectionNotice('');
    setSelectedStudentIds(new Set());
    setSelectedServerSignOutStudentIds(new Set());
    setSelectedStudentBindingSnapshots(new Map());
  };
  // Returning or releasing students unticks only them. The other ticks stay an
  // explicit target, and a selection already lost stays refused.
  const deselectStudents = (studentIds = []) => {
    const removed = new Set(studentIds);
    if (removed.size === 0) return;
    setSelectedStudentIds((prev) => {
      const next = new Set([...prev].filter((studentId) => !removed.has(studentId)));
      return next.size === prev.size ? prev : next;
    });
    setSelectedServerSignOutStudentIds((prev) => {
      const next = new Set([...prev].filter((studentId) => !removed.has(studentId)));
      return next.size === prev.size ? prev : next;
    });
    setSelectedStudentBindingSnapshots((prev) => {
      const next = new Map([...prev].filter(([studentId]) => !removed.has(studentId)));
      return next.size === prev.size ? prev : next;
    });
  };
  // The selection-lost notice. "Choose again" only puts focus on the first
  // student the teacher can tick: commands stay refused until they tick
  // someone, pick a group or choose the whole class. "Use whole class" (or
  // group) accepts the wider target and moves focus to the target it names,
  // since the notice and its buttons go away.
  const focusSelectionTarget = () => {
    selectionTargetRef.current?.focus({ preventScroll: true });
  };
  const chooseStudentsAgain = () => {
    const selectableIds = new Set(selectableStudents.map((student) => student.studentId));
    const checkbox = [...document.querySelectorAll('[data-testid^="checkbox-select-student-"]:not([disabled])')]
      .find((element) => selectableIds.has(element.getAttribute('data-testid').slice('checkbox-select-student-'.length)));
    if (checkbox) checkbox.focus();
    else focusSelectionTarget();
  };
  const acceptSelectionLossFallback = () => {
    focusSelectionTarget();
    setSelectionLoss(null);
  };
  const handleStudentViewChange = (view) => {
    if (dashboardCapabilities.observedOtherClass && view !== 'class') return;
    if (view === 'claimed' && studentView !== 'claimed') {
      void queryClient.resetQueries({ queryKey: claimedStudentsQueryKey, exact: true });
    }
    setOwnActivitySelection(null);
    setStudentView(view);
    setSelectionLoss(null);
    setSelectedStudentIds(new Set());
    setSelectedServerSignOutStudentIds(new Set());
    setSelectedStudentBindingSnapshots(new Map());
    setSearchQuery("");
  };
  const handleAdminObservedSessionChange = (event) => {
    const sessionId = event.target.value || null;
    const activity = observableActivities.find(candidate => candidate.id === sessionId);
    setAdminObservation(activity ? { scopeKey: classReaderKey, activity } : null);
    setOwnActivitySelection(null);
    setSelectedStudentIds(new Set());
    setSelectedServerSignOutStudentIds(new Set());
    setSelectedStudentBindingSnapshots(new Map());
    setSearchQuery("");
    setSelectedSubgroupId("");
    clearStudentDetails();
    if (sessionId) {
      setStudentView('class');
      setShowOpenTabDialog(false);
      setShowCloseTabsDialog(false);
      setSelectedTabsToClose(new Set());
      setManageTabsStudentIds(null);
      setManageTabsTargetSnapshot("");
      setShowApplyFlightPathDialog(false);
      setShowFlightPathViewerDialog(false);
      setShowApplyBlockListDialog(false);
      setShowBlockListViewerDialog(false);
      setShowSendMessageDialog(false);
      setShowSignOutDialog(false);
      setShowAttentionDialog(false);
      setShowTimerDialog(false);
      setShowPollDialog(false);
      setShowPollResultsDialog(false);
      setShowRerouteDialog(false);
      setClassStartOverlap(null);
      setClassStartReview(null);
      setClassStartTimingNotice(null);
      setClassResyncOverlap(null);
      setEndClassTarget(null);
      setRecipientSnapshot(null);
      setShowStopFocusDialog(false);
    }
  };

  // The dashboard owns one live-view negotiation and one enlarged portal.
  // Switching students tears down the previous exact-bound connection first.
  const handleStopLiveView = (studentId = activeLiveViewStudentIdRef.current) => {
    if (!studentId) return;
    webrtc.stopLiveView(studentId, wsRef.current);
    queryClient.invalidateQueries({
      queryKey: [TILE_BATCH_QUERY_ROOTS.screenshots],
      refetchType: 'all',
    });
  };

  const handleStartLiveView = async (studentId, studentName) => {
    if (!LIVE_VIEW_UI_ENABLED) return;
    if (!wsAuthenticated) {
      toast({ title: "Not Ready", description: "Please wait for connection to be established", variant: "destructive" });
      return;
    }

    const previousStudentId = activeLiveViewStudentIdRef.current;
    if (previousStudentId === studentId) return;
    if (previousStudentId) {
      webrtc.stopLiveView(previousStudentId, wsRef.current);
    }

    const generation = liveViewGenerationRef.current + 1;
    liveViewGenerationRef.current = generation;
    activeLiveViewStudentIdRef.current = studentId;
    setLiveViewState({
      studentId,
      studentName: studentName || 'Unknown student',
      stream: null,
      pending: true,
      expanded: false,
    });
    let streamReceived = false;
    if (liveViewConnectTimerRef.current) clearTimeout(liveViewConnectTimerRef.current);
    liveViewConnectTimerRef.current = null;

    try {
      const connection = await webrtc.startLiveView(studentId, { authority: effectiveAuthority, contextAuthorityRevision }, (stream) => {
        if (
          liveViewGenerationRef.current !== generation
          || activeLiveViewStudentIdRef.current !== studentId
        ) {
          stream.getTracks().forEach((track) => track.stop());
          webrtc.stopLiveView(studentId, wsRef.current);
          return;
        }
        streamReceived = true;
        if (liveViewConnectTimerRef.current) clearTimeout(liveViewConnectTimerRef.current);
        liveViewConnectTimerRef.current = null;
        setLiveViewState((current) => current.studentId === studentId
          ? { ...current, stream, pending: false, expanded: true }
          : current);
      });
      if (!connection) {
        handleLiveStreamStopped(studentId);
        toast({ title: "Live View Not Ready", description: "The teacher connection is not ready yet. Try again in a moment.", variant: "destructive" });
        return;
      }
      liveViewConnectTimerRef.current = setTimeout(() => {
        if (
          streamReceived
          || liveViewGenerationRef.current !== generation
          || activeLiveViewStudentIdRef.current !== studentId
        ) return;
        handleStopLiveView(studentId);
        toast({
          title: "Live View Timed Out",
          description: "The request was sent, but no stream arrived. The managed session, extension policy, or network may be blocking live capture; showing the latest screenshot instead.",
          variant: "destructive",
        });
      }, LIVE_VIEW_CONNECT_TIMEOUT_MS);
    } catch (error) {
      webrtc.stopLiveView(studentId, wsRef.current);
      toast({ title: "Live View Failed", description: error?.message || "Could not start live view.", variant: "destructive" });
      return;
    }

    if (liveViewTimerRef.current) clearTimeout(liveViewTimerRef.current);
    liveViewTimerRef.current = setTimeout(() => {
      if (
        liveViewGenerationRef.current !== generation
        || activeLiveViewStudentIdRef.current !== studentId
      ) return;
      handleStopLiveView(studentId);
      toast({ title: "Live View Ended", description: "Auto-stopped after 15 minutes to protect student device" });
    }, LIVE_VIEW_TIMEOUT_MS);
  };

  // A session-scoped aggregate already represents the frozen teaching-session
  // roster. Do not intersect it with mutable current group membership: doing so
  // can hide students added to or removed from the group after class started.
  const sessionFilteredStudents = useMemo(() => students.filter((student) => {
    if (effectiveActivity && isStudentOwnedByAnotherClass(student)) return false;
    return true;
  }), [effectiveActivity, isStudentOwnedByAnotherClass, students]);
  // Class tools → Messages lists this whole class in the grid's order, whatever
  // the grid's search box or subgroup filter shows, with the tiles' presence.
  // A student supervised elsewhere is read-only there: "With {staff}".
  // useAbsentStudents returns a new Set and the chat store new conversations
  // on every render, so the memo keys on primitives: the absent ids, and each
  // thread's student and unread count (all a row takes from a conversation).
  const absentStudentIdsKey = JSON.stringify([...absentIds].sort());
  const rosterThreadsKey = JSON.stringify(chatConversations.conversations
    .map((conversation) => [conversation.studentId, conversation.unreadCount])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const messagingRoster = useMemo(() => {
    const coverageByStudent = new Map();
    for (const student of sessionFilteredStudents) {
      if (!isStudentMonitoringSuppressed(student)) continue;
      // Named as the tile names them: the supervising staff member, else the context.
      coverageByStudent.set(student.studentId, student.supervisionContext?.assignedStaff?.displayName || student.supervisionContext?.name || '');
    }
    return buildMessagingRoster({
      students: sessionFilteredStudents,
      monitoringByStudent: monitoringDisplaysByStudent,
      absentIds: new Set(JSON.parse(absentStudentIdsKey)),
      coverageByStudent,
      conversations: JSON.parse(rosterThreadsKey).map(([studentId, unreadCount]) => ({ studentId, unreadCount })),
    });
  }, [absentStudentIdsKey, isStudentMonitoringSuppressed, monitoringDisplaysByStudent, rosterThreadsKey, sessionFilteredStudents]);
  const lateSignInRestrictionsEnabled = (dashboardCapabilities.ownedClassSession || dashboardCapabilities.scheduledSupervision)
    && lateSignInRestrictionGateEnabled(sessionFilteredStudents);
  const isStudentLateSignInRestrictionEligible = (student) => (
    isLateSignInRestrictionTarget({
      student,
      operatorEnabled: lateSignInRestrictionsEnabled,
      structurallyCommandable: isStudentStructurallyCommandable(student),
    })
  );
  const isStudentCommandableForCommand = (
    student,
    commandType,
    commandPayload = {},
    { allowSafetyUnlock = false } = {},
  ) => {
    if (student.windowsBrowserMode) {
      if (!isStudentStructurallyCommandable(student) || student.windowsBrowserUnavailable) return false;
      if (WINDOWS_TAB_COMMANDS.has(commandType)) return Boolean(student.selectedWindowsBrowser)
        && deriveStudentMonitoringDisplay(student.selectedWindowsBrowser, freshnessNowMs).telemetryCurrent;
      if (WINDOWS_POLICY_COMMANDS.has(commandType)) return student.windowsBrowserSources.some(source => source.isLoggedIn);
    }
    return (
    (!scheduledSupervisionId || ['open-tab', 'close-tabs', 'lock-screen', 'unlock-screen', 'apply-flight-path', 'remove-flight-path', 'apply-block-list', 'remove-block-list', 'teacher-message'].includes(commandType)
      || studentSupportsScheduledClassroom(student))
    && (isStudentCommandable(student, { allowSafetyUnlock: allowSafetyUnlock || (commandType === 'unlock-screen' && commandPayload.screenOnly === true) })
    || (
      commandSupportsLateSignInRestriction(commandType, commandPayload)
      && isStudentLateSignInRestrictionEligible(student)
    ))
    );
  };

  const normalizedSearchQuery = deferredSearchQuery.trim().toLowerCase();
  const matchesStudentSearch = (student) => {
    const query = normalizedSearchQuery;
    return (
      (student.studentName || '').toLowerCase().includes(query) ||
      String(student.studentId || '').toLowerCase().includes(query) ||
      (student.studentEmail || '').toLowerCase().includes(query) ||
      (student.gradeLevel || '').toLowerCase().includes(query) ||
      (student.classId ?? '').toLowerCase().includes(query)
    );
  };

  const filteredClassStudents = sessionFilteredStudents
    .filter((student) => {
      if (roomWorkspace) {
        if (roomGradeFilter && String(student.gradeLevel || '') !== roomGradeFilter) return false;
        if (roomClassFilter && !(student.classes || []).some(group => String(group.id) === roomClassFilter)
          && String(student.classId || '') !== roomClassFilter) return false;
      }
      const matchesSubgroup = !selectedSubgroupId || subgroupMembers.has(student.studentId);
      return matchesStudentSearch(student) && matchesSubgroup;
    })
    .sort(compareStudentsByLastName);
  const availableView = useMemo(() => filterAvailableRoster(availableRoster, {
    classId: availableClassFilter, grade: availableGradeFilter, query: normalizedSearchQuery, nowMs: availableTestingNowMs,
  }, compareStudentsByLastName), [availableRoster, availableClassFilter, availableGradeFilter, normalizedSearchQuery, availableTestingNowMs]);
  const filteredAvailableStudents = availableView.ordinaryStudents;
  const filteredScheduledCoverageGroups = availableView.scheduledGroups;
  const selectedAvailableStudents = availableRoster.students.filter(student => selectedStudentIds.has(student.studentId))
    .sort(compareStudentsByLastName);
  const availableShownIds = new Set(availableView.students.map(student => student.studentId));
  const hiddenAvailableSelectionCount = selectedAvailableStudents.filter(student => !availableShownIds.has(student.studentId)).length;
  const filteredClaimedStudents = claimedPickupStudents
    .filter(matchesStudentSearch)
    .sort(compareStudentsByLastName);
  const filteredStudents = studentView === "available"
    ? availableView.students
    : studentView === "claimed"
      ? filteredClaimedStudents
      : filteredClassStudents;
  const roomRerouteStudents = roomWorkspace && !selectionLossActive
    ? filteredStudents.filter(student => selectedStudentIds.size === 0 || selectedStudentIds.has(student.studentId))
    : EMPTY_LIST;
  const roomGrades = roomWorkspace ? [...new Set(students.map(student => String(student.gradeLevel || '')).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true })) : EMPTY_LIST;
  const roomClasses = roomWorkspace ? [...new Map(students.flatMap(student => student.classes || (student.classId
    ? [{ id: student.classId, name: student.className || student.classId }] : EMPTY_LIST)).map(group => [String(group.id), group])).values()]
    .sort((left, right) => String(left.name).localeCompare(String(right.name))) : EMPTY_LIST;
  useLayoutEffect(() => {
    if (!roomWorkspace) return;
    setSelectedStudentIds(new Set());
    setSelectedServerSignOutStudentIds(new Set());
    setSelectedStudentBindingSnapshots(new Map());
  }, [roomWorkspace, roomGradeFilter, roomClassFilter, searchQuery]);
  const signOutEligibleBindingsKey = JSON.stringify(
    sessionFilteredStudents
      .filter(isStudentServerSignOutEligible)
      .map((student) => ({
        studentId: student.studentId,
        bindingSnapshot: signOutSelectionBindingFor(student),
      }))
      .filter((entry) => entry.bindingSnapshot)
      .sort((left, right) => left.studentId.localeCompare(right.studentId)),
  );
  const signOutEligibleBindingsByStudent = useMemo(
    () => new Map(JSON.parse(signOutEligibleBindingsKey).map((entry) => [
      entry.studentId,
      entry.bindingSnapshot,
    ])),
    [signOutEligibleBindingsKey],
  );
  const lateSignInRestrictionEligibleStudentIdsKey = JSON.stringify(
    sessionFilteredStudents
      .filter(isStudentLateSignInRestrictionEligible)
      .map((student) => student.studentId)
      .sort(),
  );
  const lateSignInRestrictionEligibleStudentIds = useMemo(
    () => new Set(JSON.parse(lateSignInRestrictionEligibleStudentIdsKey)),
    [lateSignInRestrictionEligibleStudentIdsKey],
  );
  const safetyUnlockSelectableStudentIdsKey = JSON.stringify(
    sessionFilteredStudents.filter(isStudentSafetyUnlockSelectable).map((student) => student.studentId).sort(),
  );
  const safetyUnlockSelectableStudentIds = useMemo(
    () => new Set(JSON.parse(safetyUnlockSelectableStudentIdsKey)),
    [safetyUnlockSelectableStudentIdsKey],
  );
  // Ticks of students whose device stopped reporting are dropped. A signed-out
  // student ticked for restrictions that apply after sign-in never reports;
  // the binding check below validates that tick instead. Keep owned Focus
  // cleanup targets selectable; each other command still requires fresh telemetry.
  useEffect(() => {
    if (studentView !== 'class') return;
    const keepTick = (studentId) => (
      monitoringDisplaysByStudent.get(studentId)?.telemetryCurrent
      || lateSignInRestrictionEligibleStudentIds.has(studentId)
      || safetyUnlockSelectableStudentIds.has(studentId)
    );
    setSelectedStudentIds((current) => {
      let changed = false;
      const next = new Set();
      for (const studentId of current) {
        if (keepTick(studentId)) next.add(studentId);
        else changed = true;
      }
      return changed ? next : current;
    });
    // The teacher did not remove these ticks. Record them, so an emptied
    // selection is refused rather than widened to the subgroup or class. A
    // trim during a class, assignment or view change is not a loss: those
    // clear the selection themselves (selectionLossScopeRef, below).
    const previousIds = [...selectedStudentIdsRef.current];
    const keptIds = previousIds.filter(keepTick);
    if (keptIds.length < previousIds.length && selectionLossScopeRef.current === selectionScopeKey) {
      setSelectionLoss((current) => recordSelectionLoss(current, {
        previousIds, keptIds, scopeKey: selectionScopeKey, reason: 'stopped-reporting',
      }));
    }
  }, [lateSignInRestrictionEligibleStudentIds, safetyUnlockSelectableStudentIds, monitoringDisplaysByStudent, selectionScopeKey, studentView]);
  useEffect(() => {
    if (!(dashboardCapabilities.ownedClassSession || dashboardCapabilities.scheduledSupervision) || studentView !== 'class') return;
    const selectedIds = new Set([
      ...selectedStudentIds,
      ...selectedServerSignOutStudentIds,
    ]);
    const invalidStudentIds = new Set([...selectedIds].filter((studentId) => (
      lateSignInRestrictionEligibleStudentIds.has(studentId)
        ? selectedStudentBindingSnapshots.has(studentId)
        : !selectedStudentBindingSnapshots.has(studentId)
          || signOutEligibleBindingsByStudent.get(studentId) !== selectedStudentBindingSnapshots.get(studentId)
    )));
    const hasOrphanedBindingSnapshot = [...selectedStudentBindingSnapshots.keys()]
      .some((studentId) => !selectedIds.has(studentId));
    if (invalidStudentIds.size === 0 && !hasOrphanedBindingSnapshot) return;
    setSelectedStudentIds((current) => {
      const next = new Set([...current].filter((studentId) => !invalidStudentIds.has(studentId)));
      return next.size === current.size ? current : next;
    });
    setSelectedServerSignOutStudentIds((current) => {
      const next = new Set([...current].filter((studentId) => !invalidStudentIds.has(studentId)));
      return next.size === current.size ? current : next;
    });
    setSelectedStudentBindingSnapshots((current) => {
      const next = new Map(
        [...current].filter(([studentId]) => (
          selectedIds.has(studentId) && !invalidStudentIds.has(studentId)
        )),
      );
      return next.size === current.size ? current : next;
    });
    const previousCommandIds = [...selectedStudentIds];
    const keptCommandIds = previousCommandIds.filter((studentId) => !invalidStudentIds.has(studentId));
    if (keptCommandIds.length < previousCommandIds.length && selectionLossScopeRef.current === selectionScopeKey) {
      setSelectionLoss((current) => recordSelectionLoss(current, {
        previousIds: previousCommandIds, keptIds: keptCommandIds, scopeKey: selectionScopeKey, reason: 'session-changed',
      }));
    }
  }, [
    dashboardCapabilities.ownedClassSession, dashboardCapabilities.scheduledSupervision,
    lateSignInRestrictionEligibleStudentIds,
    selectedServerSignOutStudentIds,
    selectedStudentBindingSnapshots,
    selectedStudentIds,
    selectionScopeKey,
    signOutEligibleBindingsByStudent,
    studentView,
  ]);
  // A selection loss is recorded only in the scope it happened in. Declared
  // after every effect that records one: during a class, authority, revision,
  // schedule boundary or view change they see the previous scope here and
  // record nothing, and the old scope's loss is dropped. A loss already
  // recorded for the new scope (an automatic Class/Claimed switch) stays.
  useEffect(() => {
    if (selectionLossScopeRef.current === selectionScopeKey) return;
    selectionLossScopeRef.current = selectionScopeKey;
    setSelectionLoss((current) => (current?.scopeKey === selectionScopeKey ? current : null));
  }, [selectionScopeKey]);
  // Previews follow the claim, for every group the staff member holds. A lease is
  // per context, so each claimed context gets its own; a teacher running two tests
  // sees both rather than neither.
  const claimedPreviewContexts = useMemo(() => (
    studentView === 'claimed'
      ? claimedPreviewContextsFromRoster(displaySupervisionContexts, claimedPickupStudents)
      : EMPTY_LIST
  ), [studentView, displaySupervisionContexts, claimedPickupStudents]);
  const claimedPreviewContextById = useMemo(() => new Map(claimedPreviewContexts.map(context => [context.id, context])), [claimedPreviewContexts]);
  const [claimedLeaseStatuses, setClaimedLeaseStatuses] = useState(EMPTY_OBJECT);
  const recordClaimedLeaseStatus = useCallback((contextId, status) => {
    setClaimedLeaseStatuses(current => {
      if (status === null) {
        if (!(contextId in current)) return current;
        const { [contextId]: _removed, ...rest } = current;
        return rest;
      }
      return current[contextId] === status ? current : { ...current, [contextId]: status };
    });
  }, []);
  const claimedPreviewActive = claimedPreviewContexts.length > 0;
  const refreshDeniedClaimedPreview = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: claimedStudentsQueryKey, exact: true });
    void queryClient.invalidateQueries({ queryKey: summaryQueryKey, exact: true });
  }, [claimedStudentsQueryKey, summaryQueryKey]);
  const observationScope = useMemo(() => {
    // Rapid previews cover the exact frozen class while Class view is open.
    // Search/subgroup filters are presentation-only and must not silently slow
    // the rest of the authorized class back to the background cadence.
    return studentView === 'class' || claimedPreviewActive ? { kind: 'class' } : null;
  }, [studentView, claimedPreviewActive]);
  const refreshDeniedObservationSession = useCallback(() => {
    const context = classReadContextRef.current;
    if (context?.session) lastDeniedSelectionRef.current = {
      selectionKey: context.selectionKey, session: context.session,
    };
    void refreshParentSessions().catch(() => {});
    void refreshObservableActivities({ cancelRefetch: true });
  }, [refreshParentSessions, refreshObservableActivities]);
  const observationLeaseStatus = useObservationLease({
    enabled: studentView === 'class' && Boolean(effectiveActivity?.id),
    eligible: classpilotObservationSessionEligible(effectiveActivity) && !terminalSessionError,
    schoolId: activeSchoolId, contextAuthorityRevision,
    ...effectiveAuthority,
    scope: observationScope,
    authorityKey: sessionReadAuthorityKey,
    retryEpoch: readRetryEpoch,
    onDenied: refreshDeniedObservationSession,
  });
  // In Claimed a student's status is its own context's lease, not one global
  // scalar: one group being denied must not blank another group's tiles.
  const claimedStudentObservationStatus = useCallback(student => {
    const contextId = student?.contextId || student?.supervisionContext?.id || '';
    const context = claimedPreviewContextById.get(contextId);
    if (!context) return 'denied';
    return claimedLeaseStatuses[`${contextId}:${context.contextAuthorityRevision}`] || 'pending';
  }, [claimedLeaseStatuses, claimedPreviewContextById]);
  const claimedAggregateObservationStatus = claimedPreviewActive
    ? (Object.values(claimedLeaseStatuses).find(status => status === 'observed') || 'pending')
    : 'denied';
  const tileScreenshotObservationStatus = studentView === 'claimed'
    ? claimedAggregateObservationStatus
    : observationLeaseStatus;
  useEffect(() => {
    if (
      tileScreenshotObservationStatus !== 'pending'
      && tileScreenshotObservationStatus !== 'denied'
      && tileScreenshotObservationStatus !== 'ineligible'
      && tileScreenshotObservationStatus !== 'paused_unobserved'
    ) return;
    cleanupLiveViews();
  }, [cleanupLiveViews, tileScreenshotObservationStatus]);
  useEffect(() => {
    if (studentView === 'class') return;
    // Class-bound V2 pixels may bridge a temporary dashboard-view change.
    // Legacy pixels still depend on the active observation lease and must be
    // removed as soon as the class view is no longer being observed.
    void purgeLegacyScreenshotTileCaches(queryClient);
  }, [studentView]);
  useEffect(() => {
    if (observationLeaseStatus === 'denied' || observationLeaseStatus === 'ineligible') {
      // A terminal lease denial is an authorization loss for every cached
      // screenshot generation, including exact class-bound V2 pixels.
      void purgeAllStudentTileCaches(queryClient);
      return;
    }
    if (observationLeaseStatus !== 'paused_unobserved') return;
    // A normal view pause may bridge exact class-bound V2 pixels for 120s, but
    // legacy pixels cannot survive without an active observation lease.
    void purgeLegacyScreenshotTileCaches(queryClient);
  }, [observationLeaseStatus]);
  const {
    // `tracking` stays false until the observer has reported once, so the
    // first paint polls every cohort instead of gating on an empty set.
    tracking: viewportTrackingActive,
    nearViewportStudentIds,
    getTileRef,
  } = useTileViewport();
  // The aggregate remains the Class roster while Claimed is open. Preview
  // cohorts must follow the personal claimed roster and its own authorities.
  const screenshotTileQueryStudents = studentView === 'claimed'
    ? (claimedPreviewActive ? claimedPickupStudents : EMPTY_LIST)
    : effectiveActivityId ? students : EMPTY_LIST;
  const desktopRosterStudents = useMemo(() => screenshotTileQueryStudents.filter(student => !isStudentMonitoringSuppressed(student)),
    [screenshotTileQueryStudents, isStudentMonitoringSuppressed]);
  const desktopByStudent = useDesktopMetadata({
    enabled: studentView === 'claimed' ? claimedPreviewActive : studentView === 'class' && Boolean(effectiveActivityId) && !terminalSessionError,
    students: desktopRosterStudents,
    schoolId: activeSchoolId,
    viewerId: currentUser?.id,
    authority: effectiveAuthority,
    contextAuthorityRevision,
    claimedContexts: studentView === 'claimed' ? claimedPreviewContextById : undefined,
  });
  const desktopSourcesEnabled = desktopByStudent.size > 0;
  const historyTileQueryStudents = studentView === 'available'
    ? EMPTY_LIST
    : studentView === 'class' && effectiveActivityId
      // A session-scoped aggregate is the immutable frozen roster. Keep every
      // row in deterministic cohorts; per-student authorization gates and the
      // server decide whether a row may currently return pixels.
      ? students
      : filteredStudents;
  const scheduledClientSupported = student => !(scheduledSupervisionId || studentView === 'claimed') || (
    studentSupportsScheduledClassroom(student)
  );
  const screenshotTileStudentBindingsKey = JSON.stringify(
    screenshotTileQueryStudents
      .map((student) => ({
        studentId: student.studentId,
        realtimeBinding: student.realtimeBinding || '',
        classroomStateRevision: normalizedTileControlRevision(student),
      }))
      .sort((left, right) => left.studentId.localeCompare(right.studentId)),
  );
  // Keep roster/binding privacy tracking above complete. Only outbound live
  // preview work uses this subset; historical reads keep their own authority.
  const eligibleScreenshotStudentBindingsKey = JSON.stringify(
    screenshotTileQueryStudents
      .filter((student) => !student.windowsBrowserMode && !student.windowsDiscoveryPending && scheduledClientSupported(student) && isStudentScreenshotReadEligible(student, isStudentMonitoringSuppressed(student)))
      .map((student) => ({
        studentId: student.studentId,
        realtimeBinding: student.realtimeBinding || '',
        classroomStateRevision: normalizedTileControlRevision(student),
      }))
      .sort((left, right) => left.studentId.localeCompare(right.studentId)),
  );
  const eligibleScreenshotStudentIds = useMemo(() => new Set(
    JSON.parse(eligibleScreenshotStudentBindingsKey).map((student) => student.studentId),
  ), [eligibleScreenshotStudentBindingsKey]);
  const historyTileStudentBindingsKey = JSON.stringify(
    historyTileQueryStudents.filter(student => !student.windowsBrowserMode)
      .map((student) => ({
        studentId: student.studentId,
        realtimeBinding: student.realtimeBinding || '',
        classroomStateRevision: normalizedTileControlRevision(student),
      }))
      .sort((left, right) => left.studentId.localeCompare(right.studentId)),
  );
  // Discovery is a temporary read gate, not removal from historical authority.
  // Keep its identity above so history reconciliation cannot scrub pixel caches.
  const pendingHistoryStudentIds = new Set(historyTileQueryStudents
    .filter(student => student.windowsDiscoveryPending).map(student => student.studentId));
  const eligibleHistoryStudentBindingsKey = JSON.stringify(
    JSON.parse(historyTileStudentBindingsKey).filter(binding => !pendingHistoryStudentIds.has(binding.studentId)),
  );
  const locallyRevokedTileStudentIdsKey = JSON.stringify([...new Set([
    ...JSON.parse(monitoringSuppressedStudentIdsKey),
    ...[...screenshotTileQueryStudents, ...historyTileQueryStudents]
      .filter((student) => isStudentTilePrivacyRevoked(student))
      .map((student) => student.studentId),
  ])].sort());
  const locallyRevokedTileStudentIds = useMemo(
    () => new Set(JSON.parse(locallyRevokedTileStudentIdsKey)),
    [locallyRevokedTileStudentIdsKey],
  );
  const dashboardViewerRole = isAdmin ? 'admin' : isTeacher ? 'teacher' : 'staff';
  const screenshotTileBatchContext = useMemo(() => ({
    schoolId: activeSchoolId || '',
    viewerId: currentUser?.id || '',
    authority: `${dashboardViewerRole}:${classDashboardCapabilities.mode}:class`,
    ...effectiveAuthority, contextAuthorityRevision,
  }), [
    activeSchoolId,
    classDashboardCapabilities.mode,
    currentUser?.id,
    dashboardViewerRole,
    effectiveAuthority, contextAuthorityRevision,
  ]);
  const historyTileBatchContext = useMemo(() => ({
    schoolId: activeSchoolId || '',
    viewerId: currentUser?.id || '',
    authority: `${dashboardViewerRole}:${dashboardCapabilities.mode}:${studentView}`,
    ...(studentView === 'class' ? { ...effectiveAuthority, contextAuthorityRevision } : {}),
  }), [
    activeSchoolId,
    currentUser?.id,
    dashboardCapabilities.mode,
    dashboardViewerRole,
    studentView, effectiveAuthority, contextAuthorityRevision,
  ]);
  const screenshotTileBatchContextKey = JSON.stringify(screenshotTileBatchContext);
  const historyTileBatchContextKey = JSON.stringify(historyTileBatchContext);
  // Comparing Class and Claimed rosters would mistake a tab switch for a
  // release and erase still-authorized cached class previews.
  const screenshotReadAuthorityContextKey = studentView === 'claimed'
    ? `${classReaderKey}:claimed`
    : `${screenshotTileBatchContextKey}:${sessionReadAuthorityKey}`;
  const screenshotReadAuthorities = useMemo(() => tileReadAuthorityMap(
    screenshotReadAuthorityContextKey, screenshotTileQueryStudents,
  ), [screenshotReadAuthorityContextKey, screenshotTileQueryStudents]);
  useLayoutEffect(() => {
    const previous = previousScreenshotReadAuthoritiesRef.current;
    previousScreenshotReadAuthoritiesRef.current = {
      contextKey: screenshotReadAuthorityContextKey, authorities: screenshotReadAuthorities,
    };
    // Once a current row changes authority, its former denial is obsolete.
    // Retiring it also permits a later same-binding login after a confirmed
    // sign-out. View changes alone never clear an unchanged denial.
    if (previous?.contextKey === screenshotReadAuthorityContextKey
      && retireChangedTileReadDenials(
        tileReadDenialsRef.current, 'screenshots', previous.authorities, screenshotReadAuthorities,
      )) setTileReadDenials(new Set(tileReadDenialsRef.current));
  }, [screenshotReadAuthorities, screenshotReadAuthorityContextKey]);
  const historyReadAuthorities = useMemo(() => tileReadAuthorityMap(
    `${historyTileBatchContextKey}:${studentView === 'class' ? sessionReadAuthorityKey : ''}`,
    historyTileQueryStudents,
  ), [historyTileBatchContextKey, historyTileQueryStudents, sessionReadAuthorityKey, studentView]);
  historyReadRetryContextRef.current = {
    view: studentView, key: historyTileBatchContextKey,
    authorityContextKey: `${historyTileBatchContextKey}:${studentView === 'class' ? sessionReadAuthorityKey : ''}`,
  };
  const deniedScreenshotReadIds = useMemo(() => deniedTileStudentIds(
    tileReadDenials, 'screenshots', screenshotReadAuthorities,
  ), [screenshotReadAuthorities, tileReadDenials]);
  const deniedHistoryReadIds = useMemo(() => deniedTileStudentIds(
    tileReadDenials, 'history', historyReadAuthorities,
  ), [historyReadAuthorities, tileReadDenials]);
  const visibleScreenshotReadDenied = [...deniedScreenshotReadIds]
    .some((studentId) => eligibleScreenshotStudentIds.has(studentId));
  const screenshotPlaceholderDeniedIds = useMemo(() => new Set([
    ...locallyRevokedTileStudentIds, ...deniedScreenshotReadIds,
  ]), [deniedScreenshotReadIds, locallyRevokedTileStudentIds]);
  checkedReadRetryRef.current = (authorityKey) => {
    if (authorityKey !== sessionReadAuthorityKey) return;
    clearTileReadDenials(tileReadDenialsRef.current, 'screenshots', screenshotReadAuthorities);
    clearTileReadDenials(tileReadDenialsRef.current, 'history', historyReadAuthorities);
    setTargetedScreenshotFailureByStudent(new Map());
    setTileReadDenials(new Set(tileReadDenialsRef.current));
  };
  screenshotDenialRefreshRef.current = (snapshot) => {
    // This only reconciles authentication truth. It must never call the
    // checked-retry path, which intentionally clears terminal child denials.
    void coalescedRefreshRef.current(`preview-denial:${snapshot.sessionAuthorityKey}`, async () => {
      if (!isCurrentScreenshotRead(snapshot, targetedScreenshotContextRef.current)
        || classReadContextRef.current?.authorityKey !== snapshot.sessionAuthorityKey
        || classReadContextRef.current?.view !== 'class') return;
      await refetchStudents();
    }).catch(() => {});
  };
  const fetchAuthorizedTileBatch = useCallback(async (request, authorities, signal, { refresh = false } = {}) => {
    const screenshotSnapshot = request.kind === 'screenshots' ? targetedScreenshotContextRef.current : null;
    const screenshotReadCurrent = () => request.kind !== 'screenshots' || (
      isCurrentScreenshotRead(screenshotSnapshot, targetedScreenshotContextRef.current)
      && request.body.studentIds.every((id) => authorities.get(id) === screenshotSnapshot.authorities.get(id))
    );
    if (!screenshotReadCurrent()) throw new DOMException('Preview context changed', 'AbortError');
    const allowed = tileRequestWithoutDeniedStudents(request, tileReadDenialsRef.current, authorities);
    if (allowed.body.studentIds.length === 0) return { tiles: [] };
    try {
      const read = (ids, boundedSignal) => {
        if (!screenshotReadCurrent()) throw new DOMException('Preview context changed', 'AbortError');
        const current = tileRequestWithoutDeniedStudents({ ...allowed, body: { ...allowed.body, studentIds: ids } }, tileReadDenialsRef.current, authorities);
        return current.body.studentIds.length ? fetchTileBatch(current, requestActivityApi, boundedSignal, {
          getCachedData: () => queryClient.getQueryData(current.queryKey),
          isCurrent: screenshotReadCurrent,
        }) : Promise.resolve({ tiles: [] });
      };
      const response = request.kind === 'screenshots'
        ? await screenshotQueueRef.current.read({ key: JSON.stringify(request.queryKey), studentIds: allowed.body.studentIds, read, signal,
          priority: allowed.body.studentIds.some(id => fastScreenshotStudentIdsRef.current.has(id)), refresh })
        : await read(allowed.body.studentIds, signal);
      if (!screenshotReadCurrent()) throw new DOMException('Preview context changed', 'AbortError');
      // A simultaneous targeted request may have denied a row while this
      // reconciliation was pending. Its result cannot restore that row.
      return removeStudentsFromTileBatchData(response, deniedTileStudentIds(
        tileReadDenialsRef.current, request.kind, authorities,
      ));
    } catch (error) {
      if (!screenshotReadCurrent()) throw new DOMException('Preview context changed', 'AbortError');
      if (!signal?.aborted && screenshotReadCurrent() && tileBatchFailureScope(error) === 'cohort'
        && recordTileReadDenial(
          tileReadDenialsRef.current, request.kind, authorities, allowed.body.studentIds,
        )) {
        setTileReadDenials(new Set(tileReadDenialsRef.current));
        if (screenshotSnapshot) screenshotDenialRefreshRef.current?.(screenshotSnapshot);
      }
      throw error;
    }
  }, [queryClient, requestActivityApi]);
  useLayoutEffect(() => {
    setTileGlobalAuthorizationDenied(false);
    setUpdatingPreviewStudentIds((current) => (
      current.size === 0 ? current : new Set()
    ));
  }, [screenshotTileBatchContextKey]);
  const previousScreenshotTileBindingsRef = useRef({
    contextKey: null,
    students: EMPTY_LIST,
  });
  const pendingScreenshotTileBindingChangeRef = useRef(null);
  const screenshotTileBindingTransitionKey = `${screenshotReadAuthorityContextKey}\n${screenshotTileStudentBindingsKey}`;
  useLayoutEffect(() => {
    const nextStudents = JSON.parse(screenshotTileStudentBindingsKey);
    const previous = previousScreenshotTileBindingsRef.current;
    previousScreenshotTileBindingsRef.current = {
      contextKey: screenshotReadAuthorityContextKey,
      students: nextStudents,
    };
    pendingScreenshotTileBindingChangeRef.current = null;
    if (previous.contextKey !== screenshotReadAuthorityContextKey) return;
    const changedStudentIds = changedTileBindingStudentIds(previous.students, nextStudents);
    if (changedStudentIds.length === 0) return;
    setUpdatingPreviewStudentIds((current) => {
      const next = new Set(current);
      for (const studentId of changedStudentIds) next.add(studentId);
      return next;
    });
    pendingScreenshotTileBindingChangeRef.current = {
      key: screenshotTileBindingTransitionKey,
      studentIds: changedStudentIds,
    };
    // Fail closed before paint. The passive reconciliation below waits until
    // useQueries owns the replacement queryFn, then refetches the same cohort.
    scrubStudentTileCaches(queryClient, changedStudentIds);
  }, [
    screenshotReadAuthorityContextKey,
    screenshotTileBindingTransitionKey,
    screenshotTileStudentBindingsKey,
  ]);
  const previousHistoryTileBindingsRef = useRef({
    contextKey: null,
    students: EMPTY_LIST,
  });
  const pendingHistoryTileBindingChangeRef = useRef(null);
  const historyTileBindingTransitionKey = `${historyTileBatchContextKey}\n${historyTileStudentBindingsKey}`;
  useLayoutEffect(() => {
    const nextStudents = JSON.parse(historyTileStudentBindingsKey);
    const previous = previousHistoryTileBindingsRef.current;
    previousHistoryTileBindingsRef.current = {
      contextKey: historyTileBatchContextKey,
      students: nextStudents,
    };
    pendingHistoryTileBindingChangeRef.current = null;
    if (previous.contextKey !== historyTileBatchContextKey) return;
    const changedStudentIds = changedTileBindingStudentIds(previous.students, nextStudents);
    if (changedStudentIds.length === 0) return;
    pendingHistoryTileBindingChangeRef.current = {
      key: historyTileBindingTransitionKey,
      studentIds: changedStudentIds,
    };
    scrubStudentTileCaches(queryClient, changedStudentIds);
  }, [
    historyTileBatchContextKey,
    historyTileBindingTransitionKey,
    historyTileStudentBindingsKey,
  ]);
  const classScreenshotTileRequests = useMemo(
    () => createTileBatchRequests(
      JSON.parse(eligibleScreenshotStudentBindingsKey),
      screenshotTileBatchContext,
    ).filter((request) => request.kind === 'screenshots'),
    [eligibleScreenshotStudentBindingsKey, screenshotTileBatchContext],
  );
  const claimedScreenshotTileRequests = useMemo(() => {
    if (studentView !== 'claimed') return EMPTY_LIST;
    const eligible = new Set(JSON.parse(eligibleScreenshotStudentBindingsKey).map(entry => entry.studentId));
    return claimedPreviewContexts.flatMap(context => {
      const status = claimedLeaseStatuses[`${context.id}:${context.contextAuthorityRevision}`];
      if (['denied', 'ineligible', 'paused_unobserved'].includes(status)) return EMPTY_LIST;
      const contextStudents = filteredClaimedStudents.filter(student => (
        (student?.contextId || student?.supervisionContext?.id) === context.id && eligible.has(student.studentId)
      ));
      if (!contextStudents.length) return EMPTY_LIST;
      return createTileBatchRequests(contextStudents, {
        schoolId: activeSchoolId || '',
        viewerId: currentUser?.id || '',
        authority: `${dashboardViewerRole}:${dashboardCapabilities.mode}:claimed`,
        supervisionContextId: context.id,
        contextAuthorityRevision: context.contextAuthorityRevision,
      }).filter(request => request.kind === 'screenshots');
    });
  }, [studentView, claimedPreviewContexts, claimedLeaseStatuses, filteredClaimedStudents,
    eligibleScreenshotStudentBindingsKey, activeSchoolId, currentUser?.id, dashboardViewerRole,
    dashboardCapabilities.mode]);
  const screenshotTileRequests = studentView === 'claimed'
    ? claimedScreenshotTileRequests
    : studentView === 'class'
      && !['denied', 'ineligible', 'paused_unobserved'].includes(observationLeaseStatus)
      ? classScreenshotTileRequests
      : EMPTY_LIST;
  const fastScreenshotStudents = useMemo(() => selectClasspilotFastStudents(screenshotTileQueryStudents, {
    eligibleIds: eligibleScreenshotStudentIds, nearViewportIds: nearViewportStudentIds,
    tracking: viewportTrackingActive, priorityStudentId: selectedStudentRow?.studentId,
  }), [screenshotTileQueryStudents, eligibleScreenshotStudentIds, viewportTrackingActive, nearViewportStudentIds, selectedStudentRow?.studentId]);
  useLayoutEffect(() => { fastScreenshotStudentIdsRef.current = new Set(fastScreenshotStudents.map(student => student.studentId)); }, [fastScreenshotStudents]);
  const historyTileRequests = useMemo(
    () => createTileBatchRequests(
      JSON.parse(eligibleHistoryStudentBindingsKey),
      historyTileBatchContext,
    ).filter((request) => request.kind === 'history'),
    [historyTileBatchContext, eligibleHistoryStudentBindingsKey],
  );
  const observationReadsAllowed = observationLeaseStatus === 'observed'
    || observationLeaseStatus === 'legacy'
    || observationLeaseStatus === 'error';
  const screenshotTileReadsEnabled = studentView === 'claimed'
    ? claimedScreenshotTileRequests.length > 0 && !tileGlobalAuthorizationDenied
    : studentView === 'class' && Boolean(effectiveActivityId)
      && !['denied', 'ineligible', 'paused_unobserved'].includes(observationLeaseStatus)
      && !tileGlobalAuthorizationDenied;
  const legacyScreenshotReadsRevoked = ['denied', 'ineligible', 'paused_unobserved'].includes(
    observationLeaseStatus,
  );
  const historyTileReadsEnabled = studentView !== 'available'
    && observationReadsAllowed
    && !tileGlobalAuthorizationDenied;
  // Exact-bound previews may load while the observation check is pending.
  // Its successful completion must not discard that first authorized response
  // without changing the query key. Revocation still changes enabled state and
  // the generation; rendering retains the existing exact/legacy lease guards.
  const targetedScreenshotFenceKey = `${screenshotTileBindingTransitionKey}\n${eligibleScreenshotStudentBindingsKey}\n${JSON.stringify([...screenshotReadAuthorities])}\n${studentView}\n${screenshotTileReadsEnabled}\n${tileGlobalAuthorizationDenied}
${claimedScreenshotTileRequests.map(request => request.queryKey[1]).join(',')}`;
  if (targetedScreenshotFenceGenerationRef.current.key !== targetedScreenshotFenceKey) {
    targetedScreenshotFenceGenerationRef.current = {
      key: targetedScreenshotFenceKey,
      generation: targetedScreenshotFenceGenerationRef.current.generation + 1,
    };
  }
  targetedScreenshotContextRef.current = {
    fenceKey: targetedScreenshotFenceKey,
    fenceGeneration: targetedScreenshotFenceGenerationRef.current.generation,
    enabled: screenshotTileReadsEnabled
      && (studentView === 'claimed' || !['denied', 'ineligible', 'paused_unobserved'].includes(observationLeaseStatus)),
    authority: effectiveAuthority,
    contextAuthorityRevision,
    sessionAuthorityKey: sessionReadAuthorityKey,
    requests: screenshotTileRequests,
    authorities: screenshotReadAuthorities,
    locallyRevokedStudentIds: locallyRevokedTileStudentIds,
    removeLegacy: legacyScreenshotReadsRevoked,
  };
  targetedScreenshotFlushRef.current = async (studentIds) => {
    const snapshot = targetedScreenshotContextRef.current;
    if (
      !snapshot?.enabled
      || !snapshot.requests.some(request => activityAuthority(request.body))
      || (typeof document !== 'undefined' && document.visibilityState !== 'visible')
    ) return;
    const pendingIds = new Set(studentIds);
    const jobs = snapshot.requests.flatMap((request) => {
      const allowed = tileRequestWithoutDeniedStudents(request, tileReadDenialsRef.current, snapshot.authorities);
      const requestedIds = allowed.body.studentIds.filter((studentId) => (
        pendingIds.has(studentId) && fastScreenshotStudentIdsRef.current.has(studentId) && !snapshot.locallyRevokedStudentIds.has(studentId)
      ));
      if (requestedIds.length === 0) return EMPTY_LIST;
      return [{ request, requestedIds }];
    });

    await Promise.allSettled(jobs.map(async ({ request, requestedIds }) => {
      if (
        targetedScreenshotContextRef.current?.fenceKey !== snapshot.fenceKey
        || targetedScreenshotContextRef.current?.fenceGeneration !== snapshot.fenceGeneration
      ) return;
      requestedIds = tileRequestWithoutDeniedStudents({
        ...request, body: { ...request.body, studentIds: requestedIds },
      }, tileReadDenialsRef.current, snapshot.authorities).body.studentIds;
      if (requestedIds.length === 0) return;
      const controller = new AbortController();
      targetedScreenshotAbortControllersRef.current.add(controller);
      try {
        let response = await fetchAuthorizedTileBatch({ ...request, body: { ...request.body, studentIds: requestedIds } }, snapshot.authorities, controller.signal, { refresh: true });
        assertTileScreenshotStoreAvailable(response);
        if (
          targetedScreenshotContextRef.current?.fenceKey !== snapshot.fenceKey
          || targetedScreenshotContextRef.current?.fenceGeneration !== snapshot.fenceGeneration
        ) return;
        response = removeStudentsFromTileBatchData(
          response,
          new Set([...snapshot.locallyRevokedStudentIds, ...deniedTileStudentIds(
            tileReadDenialsRef.current, 'screenshots', snapshot.authorities,
          )]),
        );
        if (snapshot.removeLegacy) {
          response = removeLegacyScreenshotsFromTileBatchData(response);
        }
        queryClient.setQueryData(request.queryKey, (previous) => (
          mergeTargetedTileScreenshotResponse(
            previous,
            response,
            requestedIds,
            Date.now(),
          )
        ));
        setTargetedScreenshotFailureByStudent((current) => {
          if (!requestedIds.some((studentId) => current.has(studentId))) return current;
          const next = new Map(current);
          for (const studentId of requestedIds) next.delete(studentId);
          return next;
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        if (
          targetedScreenshotContextRef.current?.fenceKey !== snapshot.fenceKey
          || targetedScreenshotContextRef.current?.fenceGeneration !== snapshot.fenceGeneration
        ) return;
        const failureScope = tileBatchFailureScope(error);
        if (failureScope === 'global') {
          setTileGlobalAuthorizationDenied(true);
          await purgeAllStudentTileCaches(queryClient);
        } else if (failureScope === 'cohort') {
          if (recordTileReadDenial(
            tileReadDenialsRef.current, 'screenshots', snapshot.authorities, requestedIds,
          )) {
            setTileReadDenials(new Set(tileReadDenialsRef.current));
            screenshotDenialRefreshRef.current?.(snapshot);
          }
          // Same denial rule as the hard-denied purge effect below: scrub the
          // rejected rows, never replay the request that was just denied.
          await purgeStudentScreenshotTileCaches(queryClient, requestedIds, {
            refetch: false,
          });
          if (!isCurrentScreenshotRead(snapshot, targetedScreenshotContextRef.current)) return;
          const failedAt = Date.now();
          setTargetedScreenshotFailureByStudent((current) => {
            const next = new Map(current);
            for (const studentId of requestedIds) {
              next.set(studentId, { failedAt, hardDenied: true });
            }
            return next;
          });
        } else {
          const failedAt = Date.now();
          setTargetedScreenshotFailureByStudent((current) => {
            const next = new Map(current);
            for (const studentId of requestedIds) {
              next.set(studentId, { failedAt, hardDenied: false });
            }
            return next;
          });
        }
      } finally {
        targetedScreenshotAbortControllersRef.current.delete(controller);
      }
      }));
  };
  useEffect(() => {
    if (screenshotRefetchTimeoutRef.current) {
      clearTimeout(screenshotRefetchTimeoutRef.current);
      screenshotRefetchTimeoutRef.current = null;
    }
    pendingScreenshotStudentIdsRef.current.clear();
    screenshotQueueRef.current.retain(new Set(targetedScreenshotContextRef.current.requests.map(request => JSON.stringify(request.queryKey))));
    screenshotRecoveryRef.current.clear();
    for (const controller of targetedScreenshotAbortControllersRef.current) {
      controller.abort();
    }
    targetedScreenshotAbortControllersRef.current.clear();
    const frame = requestAnimationFrame(() => {
      setTargetedScreenshotFailureByStudent((current) => (
        current.size === 0 ? current : new Map()
      ));
    });
    return () => cancelAnimationFrame(frame);
  }, [targetedScreenshotFenceKey]);
  // Stable callbacks let QueryObserver retain its selected placeholder while
  // the replacement request is pending. Recreate them on every cohort or
  // privacy change so revoked rows can never survive in that placeholder.
  const screenshotPlaceholderFunctions = useMemo(() => screenshotTileRequests.map((request) => (
    (previousData, previousQuery) => {
      const privacy = {
        deniedStudentIds: screenshotPlaceholderDeniedIds,
        removeLegacy: legacyScreenshotReadsRevoked,
      };
      return screenshotCohortPlaceholderData(previousData, previousQuery, request, privacy)
        // A new useQueries observer has no previousData. Carry only exact
        // unchanged tuples from cached cohorts in this same viewing context.
        || buildScreenshotCohortPlaceholderData(
          queryClient.getQueryCache().findAll({
            // The request key normalizes absent parents/revisions. Use that
            // exact cache prefix instead of serializing the raw view context.
            queryKey: request.queryKey.slice(0, 2),
            exact: false,
          }),
          request,
          privacy,
        );
    }
  )), [screenshotTileRequests, screenshotPlaceholderDeniedIds, legacyScreenshotReadsRevoked]);
  const screenshotTileQueries = useQueries({
    queries: screenshotTileRequests.map((request, index) => ({
      queryKey: request.queryKey,
      queryFn: async ({ signal }) => {
        const response = removeStudentsFromTileBatchData(
          await fetchAuthorizedTileBatch(request, screenshotReadAuthorities, signal),
          locallyRevokedTileStudentIds,
        );
        return legacyScreenshotReadsRevoked
          ? removeLegacyScreenshotsFromTileBatchData(response)
          : response;
      },
      select: indexTileScreenshots,
      // One student's login or any teacher command re-keys the whole cohort.
      // Carry the replaced cohort's rows forward so classmates keep their
      // frames instead of the wall flashing "unavailable" until the POST
      // returns. Invariant: only a student whose exact [studentId, binding,
      // controlRevision] tuple is identical in both keys is carried, so a
      // changed binding can never show a frame from its previous authority.
      // The placeholder is observer-local and never enters the cache, so the
      // targeted merge and the privacy scrub/purges still act on real rows.
      placeholderData: screenshotPlaceholderFunctions[index],
      refetchInterval: request.refetchInterval,
      refetchIntervalInBackground: false,
      // Eligibility can return to a recently cached key without a binding
      // change. Revalidate that new observer rather than trusting cached nulls.
      refetchOnMount: 'always',
      refetchOnWindowFocus: 'always',
      refetchOnReconnect: 'always',
      retry: false,
      staleTime: 15000,
      gcTime: TILE_SCREENSHOT_CACHE_GC_MS,
      // This 30-second request is full-class reconciliation. Viewport filtering
      // here would let an offscreen preview stay stale after a missed event.
      enabled: screenshotTileReadsEnabled
        && request.body.studentIds.some((id) => !deniedScreenshotReadIds.has(id)),
      structuralSharing: (previous, incoming) => retainFreshTileScreenshotsOnNull(
        previous,
        incoming,
        Date.now(),
      ),
    })),
  });
  const historyTileQueries = useQueries({
    queries: historyTileRequests.map((request) => ({
      queryKey: request.queryKey,
      queryFn: async ({ signal }) => removeStudentsFromTileBatchData(
        await fetchAuthorizedTileBatch(request, historyReadAuthorities, signal),
        locallyRevokedTileStudentIds,
      ),
      select: indexTileHistory,
      refetchInterval: request.refetchInterval,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: 'always',
      refetchOnReconnect: 'always',
      retry: false,
      staleTime: 15000,
      gcTime: 60000,
      // Tiles stay mounted; the viewport remains the polling gate alone.
      enabled: historyTileReadsEnabled
        && request.body.studentIds.some((id) => !deniedHistoryReadIds.has(id))
        && tileBatchRequestShouldPoll(request, {
        viewportTrackingSupported: viewportTrackingActive,
        nearViewportStudentIds,
        liveViewStudentId: liveViewState.studentId,
      }),
    })),
  });
  useEffect(() => {
    const pending = pendingScreenshotTileBindingChangeRef.current;
    if (!pending || pending.key !== screenshotTileBindingTransitionKey) return;
    pendingScreenshotTileBindingChangeRef.current = null;
    void reconcileStudentTileBindingCaches(queryClient, pending.studentIds);
  }, [screenshotTileBindingTransitionKey]);
  useEffect(() => {
    const pending = pendingHistoryTileBindingChangeRef.current;
    if (!pending || pending.key !== historyTileBindingTransitionKey) return;
    pendingHistoryTileBindingChangeRef.current = null;
    void reconcileStudentTileBindingCaches(queryClient, pending.studentIds);
  }, [historyTileBindingTransitionKey]);
  const previousStudentViewRef = useRef(studentView);
  useEffect(() => {
    const previousStudentView = previousStudentViewRef.current;
    previousStudentViewRef.current = studentView;
    if (studentView !== 'class' || previousStudentView === 'class') return;
    // Reuse the exact cached V2 image for the first paint, then force a
    // background reconciliation even when the cached query is still fresh.
    void queryClient.refetchQueries({
      queryKey: [TILE_BATCH_QUERY_ROOTS.screenshots, screenshotTileBatchContextKey],
      exact: false,
      type: 'active',
    });
  }, [screenshotTileBatchContextKey, studentView]);
  useEffect(() => {
    if (observationLeaseStatus !== 'observed') return;
    // V2 reads do not wait for this lease, but a newly acknowledged lease
    // should reconcile any V1 compatibility rows immediately as well.
    void queryClient.refetchQueries({
      queryKey: [TILE_BATCH_QUERY_ROOTS.screenshots],
      exact: false,
      type: 'active',
    });
  }, [observationLeaseStatus, screenshotTileBatchContextKey]);
  const screenshotsByStudent = useMemo(() => {
    if (screenshotTileQueries.length === 0) return EMPTY_TILE_MAP;
    return new Map(screenshotTileQueries.flatMap((query) => [...(query.data || EMPTY_TILE_MAP)]));
  }, [screenshotTileQueries]);
  useClasspilotPreviewRecovery({ fastScreenshotStudents, screenshotsByStudent, screenshotTileReadsEnabled,
    deniedScreenshotReadIds, studentView, claimedStudentObservationStatus, observationLeaseStatus,
    targetedScreenshotFenceKey, queueTargetedScreenshotRefresh, screenshotRecoveryRef, clientHealthRef,
    activeSchoolId, viewerId: currentUser?.id, token });
  useEffect(() => {
    setUpdatingPreviewStudentIds((current) => {
      if (current.size === 0) return current;
      const next = new Set(current);
      for (const studentId of current) {
        if (screenshotsByStudent.get(studentId)?.screenshot) next.delete(studentId);
      }
      return next.size === current.size ? current : next;
    });
  }, [screenshotsByStudent]);
  const screenshotRefreshStateByStudent = useMemo(() => {
    const refreshState = new Map();
    for (const studentId of deniedScreenshotReadIds) {
      refreshState.set(studentId, { hardDenied: true, transientUnavailable: false });
    }
    for (const [studentId, failure] of targetedScreenshotFailureByStudent) {
      const recoveredByCohort = screenshotTileRequests.some((request, index) => (
        request.body.studentIds.includes(studentId)
        && !screenshotTileQueries[index]?.isError
        && Number(screenshotTileQueries[index]?.dataUpdatedAt) > failure.failedAt
      ));
      if (!recoveredByCohort && !deniedScreenshotReadIds.has(studentId)) {
        refreshState.set(studentId, {
          hardDenied: failure.hardDenied,
          transientUnavailable: !failure.hardDenied,
        });
      }
    }
    screenshotTileRequests.forEach((request, index) => {
      const query = screenshotTileQueries[index];
      if (!query?.isError) return;
      const failureScope = tileBatchFailureScope(query.error);
      const hardDenied = failureScope !== 'transient';
      for (const studentId of request.body.studentIds) {
        if (deniedScreenshotReadIds.has(studentId)) continue;
        refreshState.set(studentId, {
          hardDenied,
          transientUnavailable: !hardDenied,
        });
      }
    });
    return refreshState;
  }, [deniedScreenshotReadIds, screenshotTileQueries, screenshotTileRequests, targetedScreenshotFailureByStudent]);
  const firstPaintPendingStudentIds = useMemo(() => {
    const pendingIds = new Set();
    screenshotTileRequests.forEach((request, index) => {
      // `isLoading` is the first fetch of a cohort that has neither cached nor
      // carried-forward rows. Those tiles render a tile-shaped skeleton so the
      // wall never paints featureless gray boxes, and every later state
      // (success, error, disabled) keeps the real tile mounted.
      if (screenshotTileQueries[index]?.isLoading !== true) return;
      for (const studentId of request.body.studentIds) pendingIds.add(studentId);
    });
    return pendingIds;
  }, [screenshotTileQueries, screenshotTileRequests]);
  const historyByStudent = useMemo(() => {
    if (historyTileQueries.length === 0) return EMPTY_TILE_MAP;
    return new Map(historyTileQueries.flatMap((query) => [...(query.data || EMPTY_TILE_MAP)]));
  }, [historyTileQueries]);
  const hardDeniedScreenshotStudentIds = useMemo(() => {
    const deniedIds = new Set();
    for (const [studentId, refreshState] of screenshotRefreshStateByStudent) {
      if (refreshState.hardDenied) deniedIds.add(studentId);
    }
    screenshotTileRequests.forEach((request, index) => {
      if (tileBatchFailureScope(screenshotTileQueries[index]?.error) === 'transient') return;
      for (const studentId of request.body.studentIds) deniedIds.add(studentId);
    });
    return deniedIds;
  }, [screenshotRefreshStateByStudent, screenshotTileQueries, screenshotTileRequests]);
  const hardDeniedHistoryStudentIds = useMemo(() => {
    const deniedIds = new Set(deniedHistoryReadIds);
    historyTileRequests.forEach((request, index) => {
      if (tileBatchFailureScope(historyTileQueries[index]?.error) === 'transient') return;
      for (const studentId of request.body.studentIds) deniedIds.add(studentId);
    });
    return deniedIds;
  }, [deniedHistoryReadIds, historyTileQueries, historyTileRequests]);
  const tileGlobalAuthorizationFailure = useMemo(() => (
    [...screenshotTileQueries, ...historyTileQueries].some((query) => (
      query?.isError && tileBatchFailureScope(query.error) === 'global'
    ))
  ), [historyTileQueries, screenshotTileQueries]);
  useEffect(() => {
    if (!tileGlobalAuthorizationFailure) return;
    setTileGlobalAuthorizationDenied(true);
    void purgeAllStudentTileCaches(queryClient);
  }, [tileGlobalAuthorizationFailure]);
  const detailHistoryTeachingSessionId = studentView === 'class'
    ? effectiveActivityId
    : null;
  const selectedStudentDisplay = selectedStudentRow
    ? monitoringDisplayFor(selectedStudentRow)
    : null;
  const selectedStudentHardPrivacyRevoked = Boolean(
    isStudentTilePrivacyRevoked(selectedStudentRow, selectedStudentMonitoringSuppressed)
    || tileGlobalAuthorizationDenied,
  );
  const selectedStudentHistoryRevoked = Boolean(
    selectedStudentHardPrivacyRevoked
    || hardDeniedHistoryStudentIds.has(selectedStudentRow?.studentId)
    || observationLeaseStatus === 'denied'
    || observationLeaseStatus === 'ineligible'
    || observationLeaseStatus === 'paused_unobserved'
  );
  const detailHistoryQueryKey = [
    TILE_BATCH_QUERY_ROOTS.history,
    'detail',
    activeSchoolId || 'no-school',
    currentUser?.id || 'no-viewer',
    dashboardCapabilities.mode,
    studentView,
    detailHistoryTeachingSessionId || 'no-session',
    selectedStudentRow?.studentId || 'no-student',
    selectedStudentRow?.realtimeBinding || 'no-binding',
  ];
  const {
    data: urlHistorySnapshot = EMPTY_LIST,
    isError: detailHistoryError,
    error: detailHistoryErrorValue,
  } = useQuery({
    queryKey: detailHistoryQueryKey,
    queryFn: ({ signal }) => fetchAuthorizedTileBatch({
      kind: 'history', endpoint: '/classpilot/tiles/history',
      body: {
        studentIds: [selectedStudentRow.studentId],
        limit: 10,
        ...(detailHistoryTeachingSessionId
          ? effectiveAuthority
          : {}),
      },
    }, historyReadAuthorities, signal),
    select: (data) => data?.tiles?.[0]?.heartbeats || [],
    enabled: Boolean(
      selectedStudentRow?.studentId
      && !selectedStudentRow.windowsBrowserMode
      && !selectedStudentRow.windowsDiscoveryPending
      && !selectedStudentHistoryRevoked
      && studentView !== 'available'
      && (studentView !== 'class' || detailHistoryTeachingSessionId || adminSchoolMode)
    ),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });
  const detailHistoryFailureScope = detailHistoryError
    ? tileBatchFailureScope(detailHistoryErrorValue)
    : 'transient';
  const detailHistoryHardDenied = detailHistoryFailureScope !== 'transient';
  const selectedStudentDetailsRevoked = Boolean(
    selectedStudentMonitoringSuppressed
    || selectedStudentRow?.windowsDiscoveryPending
    || tileGlobalAuthorizationDenied
    || tileGlobalAuthorizationFailure
    || hardDeniedHistoryStudentIds.has(selectedStudentRow?.studentId)
    || detailHistoryHardDenied
    || selectedStudentDisplay?.kind === 'delegated'
  );
  const urlHistory = selectedStudentRow?.windowsDiscoveryPending || selectedStudentHistoryRevoked || detailHistoryHardDenied
    ? EMPTY_LIST
    : urlHistorySnapshot;
  useLayoutEffect(() => {
    if (selectedStudentDetailsRevoked) clearStudentDetails();
  }, [clearStudentDetails, selectedStudentDetailsRevoked]);
  useEffect(() => {
    if (!selectedStudentRow?.studentId) return;
    if (!selectedStudentHistoryRevoked && !detailHistoryHardDenied) return;
    if (detailHistoryFailureScope === 'global') {
      setTileGlobalAuthorizationDenied(true);
      void purgeAllStudentTileCaches(queryClient);
    } else if (selectedStudentHardPrivacyRevoked) {
      void purgeStudentTileCaches(queryClient, [selectedStudentRow.studentId]);
    } else {
      void purgeStudentHistoryTileCaches(queryClient, [selectedStudentRow.studentId]);
    }
  }, [
    detailHistoryFailureScope,
    detailHistoryHardDenied,
    selectedStudentHardPrivacyRevoked,
    selectedStudentHistoryRevoked,
    selectedStudentRow?.studentId,
  ]);
  const expandedScreenshotContextBaseKey = `${screenshotTileBindingTransitionKey}\n${studentView}`;
  if (expandedScreenshotContextGenerationRef.current.key !== expandedScreenshotContextBaseKey) {
    expandedScreenshotContextGenerationRef.current = {
      key: expandedScreenshotContextBaseKey,
      generation: expandedScreenshotContextGenerationRef.current.generation + 1,
    };
  }
  const expandedScreenshotContextKey = `${expandedScreenshotContextBaseKey}\n${expandedScreenshotContextGenerationRef.current.generation}`;
  expandedScreenshotContextKeyRef.current = expandedScreenshotContextKey;
  const expandedScreenshotStudent = expandedScreenshot?.studentId
    ? screenshotTileQueryStudents.find((student) => student.studentId === expandedScreenshot.studentId) || null
    : null;
  const expandedScreenshotMonitoringDisplay = expandedScreenshotStudent
    ? monitoringDisplayFor(expandedScreenshotStudent)
    : null;
  const expandedScreenshotRefreshState = expandedScreenshotStudent
    ? screenshotRefreshStateByStudent.get(expandedScreenshotStudent.studentId)
    : null;
  const expandedScreenshotData = expandedScreenshotStudent
    ? screenshotsByStudent.get(expandedScreenshotStudent.studentId) || null
    : null;
  const expandedScreenshotHardRevoked = Boolean(
    !expandedScreenshotStudent
    || expandedScreenshotStudent.windowsDiscoveryPending
    || expandedScreenshot?.contextKey !== expandedScreenshotContextKey
    || !['class', 'claimed'].includes(studentView)
    || tileGlobalAuthorizationDenied
    || tileGlobalAuthorizationFailure
    || hardDeniedScreenshotStudentIds.has(expandedScreenshotStudent?.studentId)
    || (studentView === 'claimed'
      ? claimedStudentObservationStatus(expandedScreenshotStudent) !== 'observed'
      : observationLeaseStatus === 'denied' || observationLeaseStatus === 'ineligible')
    || isStudentMonitoringSuppressed(expandedScreenshotStudent)
    || ['signed_out', 'delegated'].includes(expandedScreenshotMonitoringDisplay?.kind),
  );
  const expandedScreenshotDisplay = deriveScreenshotDisplay(
    expandedScreenshotHardRevoked ? null : expandedScreenshotData,
    freshnessNowMs,
  );
  const expandedScreenshotPixelsAvailable = (
    expandedScreenshotDisplay.fresh || expandedScreenshotDisplay.retained
  )
    && expandedScreenshotMonitoringDisplay?.kind !== 'signal_lost';
  const expandedScreenshotPrivacyKey = expandedScreenshot && !expandedScreenshotHardRevoked
    ? `${expandedScreenshotContextKey}:${expandedScreenshotStudent.realtimeBinding || ''}:${normalizedTileControlRevision(expandedScreenshotStudent)}:${expandedScreenshotData?.bindingVersion || ''}`
    : null;
  const expandedScreenshotTileRequest = expandedScreenshotPrivacyKey && eligibleScreenshotStudentIds.has(expandedScreenshotStudent.studentId)
    ? screenshotTileRequests.find(request => request.body.studentIds.includes(expandedScreenshotStudent.studentId))
    : null;
  const expandedScreenshotDetail = useExpandedScreenshotDetail({
    privacyKey: expandedScreenshotPrivacyKey,
    schoolId: activeSchoolId,
    request: expandedScreenshotTileRequest ? { body: {
      studentId: expandedScreenshotStudent.studentId,
      ...activityAuthority(expandedScreenshotTileRequest.body),
    }, contextAuthorityRevision: expandedScreenshotTileRequest.contextAuthorityRevision } : null,
  });
  const expandedScreenshotDetailDenied = expandedScreenshotDetail.status === 'denied';
  const expandedDetailDisplay = deriveScreenshotDisplay(expandedScreenshotDetail.screenshot, freshnessNowMs);
  const expandedDetailAvailable = (expandedDetailDisplay.fresh || expandedDetailDisplay.retained)
    && expandedScreenshotMonitoringDisplay?.kind !== 'signal_lost';
  const expandedScreenshotSelection = expandedScreenshot && !expandedScreenshotHardRevoked && !expandedScreenshotDetailDenied
    ? {
        student: expandedScreenshotStudent,
        screenshotData: expandedDetailAvailable ? expandedScreenshotDetail.screenshot
          : expandedScreenshotPixelsAvailable ? expandedScreenshotData : null,
        detailStatus: expandedScreenshotDetail.status,
        refreshUnavailable: expandedScreenshotRefreshState?.transientUnavailable === true
          || expandedScreenshotDetail.status === 'unavailable',
        privacyKey: expandedScreenshotPrivacyKey,
        unavailableMessage: expandedScreenshotMonitoringDisplay?.kind === 'signal_lost'
          ? 'Monitoring signal lost. A current screen preview is unavailable.'
          : expandedScreenshotMonitoringDisplay?.kind === 'updates_unavailable'
            ? 'Monitoring updates are unavailable. Waiting for a current screenshot.'
            : 'Current screenshot unavailable. Waiting for the next authorized capture.',
      }
    : null;
  useEffect(() => {
    if (!expandedScreenshot || !expandedScreenshotHardRevoked && !expandedScreenshotDetailDenied) return undefined;
    expandedScreenshotOpenerRef.current = null;
    restoreExpandedScreenshotFocusRef.current = false;
    const frame = requestAnimationFrame(() => setExpandedScreenshot(null));
    return () => cancelAnimationFrame(frame);
  }, [expandedScreenshot, expandedScreenshotHardRevoked, expandedScreenshotDetailDenied]);
  const openExpandedScreenshot = useCallback((studentId, opener) => {
    expandedScreenshotOpenerRef.current = opener || null;
    restoreExpandedScreenshotFocusRef.current = false;
    setExpandedScreenshot({
      studentId,
      contextKey: expandedScreenshotContextKeyRef.current,
    });
    queueTargetedScreenshotRefresh(studentId, { immediate: true });
  }, [queueTargetedScreenshotRefresh]);
  const tilePrivacyStudents = (() => {
    const studentsById = new Map();
    for (const student of [
      ...(effectiveActivityId ? students : EMPTY_LIST),
      ...filteredStudents,
    ]) {
      if (student?.studentId) studentsById.set(student.studentId, student);
    }
    return [...studentsById.values()];
  })();
  const tileCachePurgeStudentIdsKey = JSON.stringify([...new Set([
    ...((tileGlobalAuthorizationDenied || tileGlobalAuthorizationFailure)
      ? tilePrivacyStudents.map((student) => student.studentId)
      : EMPTY_LIST),
    ...tilePrivacyStudents
      .filter((student) => isStudentTilePrivacyRevoked(student, isStudentMonitoringSuppressed(student)))
      .map((student) => student.studentId),
  ])].sort());
  useEffect(() => {
    // Context and binding changes must evict inactive pixel caches instead of
    // letting an A→B→A navigation resurrect an old authorized preview.
    queryClient.removeQueries({
      queryKey: [TILE_BATCH_QUERY_ROOTS.screenshots],
      exact: false,
      type: 'inactive',
    });
  }, [screenshotTileBatchContextKey]);
  useEffect(() => {
    queryClient.removeQueries({
      queryKey: [TILE_BATCH_QUERY_ROOTS.history],
      exact: false,
      type: 'inactive',
    });
  }, [historyTileBatchContextKey]);
  useEffect(() => {
    void purgeStudentTileCaches(queryClient, JSON.parse(tileCachePurgeStudentIdsKey));
  }, [tileCachePurgeStudentIdsKey]);
  const hardDeniedScreenshotStudentIdsKey = JSON.stringify([...hardDeniedScreenshotStudentIds].sort());
  const hardDeniedHistoryStudentIdsKey = JSON.stringify([...hardDeniedHistoryStudentIds].sort());
  // A denial purge must scrub without re-requesting. The denied cohort would
  // only be denied again, while the scrub's success dispatch clears the query
  // error and flips these keys back, so `refetch: true` here turns one
  // zero-result cohort 404 into an unthrottled request loop. The latches make
  // an unchanged denial set idempotent; a set that changes (including back to
  // empty and then denied again) still purges, so no denied pixel survives.
  const purgedHardDeniedScreenshotKeyRef = useRef(null);
  const purgedHardDeniedHistoryKeyRef = useRef(null);
  useEffect(() => {
    if (purgedHardDeniedScreenshotKeyRef.current === hardDeniedScreenshotStudentIdsKey) return;
    purgedHardDeniedScreenshotKeyRef.current = hardDeniedScreenshotStudentIdsKey;
    void purgeStudentScreenshotTileCaches(
      queryClient,
      JSON.parse(hardDeniedScreenshotStudentIdsKey),
      { refetch: false },
    );
  }, [hardDeniedScreenshotStudentIdsKey]);
  useEffect(() => {
    if (purgedHardDeniedHistoryKeyRef.current === hardDeniedHistoryStudentIdsKey) return;
    purgedHardDeniedHistoryKeyRef.current = hardDeniedHistoryStudentIdsKey;
    void purgeStudentHistoryTileCaches(
      queryClient,
      JSON.parse(hardDeniedHistoryStudentIdsKey),
      { refetch: false },
    );
  }, [hardDeniedHistoryStudentIdsKey]);
  useEffect(() => {
    if (freshnessTimeoutRef.current) {
      clearTimeout(freshnessTimeoutRef.current);
      freshnessTimeoutRef.current = null;
    }
    const now = Date.now();
    const freshnessStudents = studentView === 'claimed'
      ? claimedPickupStudents
      : studentView === 'available'
        ? [
            ...scheduledCoverageGroups.flatMap((group) => group.students || EMPTY_LIST),
            ...availablePickupStudents,
          ]
        : students;
    const boundary = findNextStudentFreshnessBoundary(
      freshnessStudents,
      screenshotsByStudent,
      now,
      studentView === 'class' ? monitoringDisplaysByStudent : null,
      // Observed active-view tiles age out at 15 seconds; schedule that
      // boundary so the tile dims exactly when its 5-second cadence stalls.
      (student) => screenshotStaleThresholdMs(deriveScreenshotCaptureCadence({
        student,
        observationLeaseStatus: tileScreenshotObservationStatus,
      })),
    );
    if (boundary === null) return undefined;

    freshnessTimeoutRef.current = setTimeout(() => {
      freshnessTimeoutRef.current = null;
      setFreshnessVersion((version) => version + 1);
    }, Math.max(1, boundary - now + 5));

    return () => {
      if (freshnessTimeoutRef.current) {
        clearTimeout(freshnessTimeoutRef.current);
        freshnessTimeoutRef.current = null;
      }
    };
  }, [
    availablePickupStudents,
    claimedPickupStudents,
    freshnessVersion,
    monitoringDisplaysByStudent,
    scheduledCoverageGroups,
    screenshotsByStudent,
    studentView,
    students,
    tileScreenshotObservationStatus,
  ]);

  const controllableStudents = filteredStudents.filter(isStudentCommandable);
  const lateSignInRestrictionStudents = studentView === 'class'
    ? filteredStudents.filter(isStudentLateSignInRestrictionEligible)
    : EMPTY_LIST;
  const safetyUnlockSelectionStudents = filteredStudents.filter(isStudentSafetyUnlockSelectable);
  const subgroupCommandsDisabled = studentView === 'class'
    && Boolean(selectedSubgroupId)
    && !subgroupSelectionReady;
  const selectableStudents = dashboardCapabilities.canSelectStudents && !subgroupCommandsDisabled
    ? (studentView === "class"
        ? uniqueStudentsById([...controllableStudents, ...lateSignInRestrictionStudents, ...safetyUnlockSelectionStudents])
        : filteredStudents)
    : EMPTY_LIST;
  // Include safe Focus cleanup even while its browser signal recovers. Other
  // commands still check freshness for every explicitly selected target.
  // Signed-out students may be ticked individually for a saved restriction.
  const selectAllStudents = studentView === 'available'
    ? availableStudentsReady ? filteredStudents : EMPTY_LIST
    : selectableStudents.filter(isStudentCommandSelectable);

  const statsStudents = (studentView === "class" ? sessionFilteredStudents : filteredStudents)
    .filter((student) => !isStudentMonitoringSuppressed(student));
  const statsMonitoringDisplays = statsStudents.map((student) => (
    studentView === 'class'
      ? monitoringDisplayFor(student)
      : deriveStudentMonitoringDisplay(student, freshnessNowMs)
  ));
  const onlineCount = statsMonitoringDisplays.filter((display) => display.kind === 'online').length;
  const idleCount = statsMonitoringDisplays.filter((display) => display.kind === 'idle').length;
  const offlineCount = statsMonitoringDisplays.filter((display) => display.kind === 'signed_out').length;
  const offTaskCount = statsStudents.filter(isStudentOffTask).length;
  const activeStudentStatusSort = studentView === 'available' ? null : studentStatusSort;
  const prioritizedStudentIds = activeStudentStatusSort === null ? null : new Set(
    statsStudents.filter((student, index) => activeStudentStatusSort === 'online'
      ? statsMonitoringDisplays[index].kind === 'online'
      : isStudentOffTask(student)).map((student) => student.studentId),
  );
  // Reorder only the tiles; preserve the existing filtered command/selection scope.
  // Stable sorting keeps the normal alphabetical order within both groups.
  const displayedStudents = prioritizedStudentIds === null ? filteredStudents : [...filteredStudents].sort(
    (left, right) => Number(prioritizedStudentIds.has(right.studentId)) - Number(prioritizedStudentIds.has(left.studentId)),
  );

  const resolveActiveCommandTarget = (
    overrideStudentIds = null,
    {
      allowSafetyUnlock = false,
      commandType = null,
      commandPayload = {},
    } = {},
  ) => {
    if (classStudentTargetsUnavailable) {
      throw new Error('Student targets are unavailable until the class roster finishes loading.');
    }
    if (subgroupCommandsDisabled) {
      throw new Error('Wait for the selected subgroup roster to finish loading before sending commands.');
    }
    const target = resolveCommandTargets({
      mode: dashboardCapabilities.mode,
      sessionStudents: (roomWorkspace && overrideStudentIds === null ? filteredClassStudents : sessionFilteredStudents).map((student) => ({
        ...student,
        commandable: commandType
          ? isStudentCommandableForCommand(
              student,
              commandType,
              commandPayload,
              { allowSafetyUnlock },
            )
          : isStudentCommandable(student, { allowSafetyUnlock }),
      })),
      claimedStudents: claimedPickupStudents.filter((student) => (
        commandType
          ? isStudentCommandableForCommand(student, commandType, commandPayload, { allowSafetyUnlock })
          : isStudentCommandable(student, { allowSafetyUnlock })
      )),
      selectedStudentIds: Array.from(selectedStudentIds),
      selectedSubgroupId: selectedSubgroupId || null,
      subgroupStudentIds: Array.from(subgroupMembers),
      overrideStudentIds,
      // Stopping a timer or closing a poll goes to that tool's original
      // recipients on the server, so a lost selection does not block it.
      selectionLoss: commandType && commandAudienceIsServerDerived(commandType, commandPayload)
        ? null
        : activeSelectionLoss,
    });
    const selectedIds = overrideStudentIds === null
      ? Array.from(selectedStudentIds)
      : overrideStudentIds;
    if (
      Array.isArray(selectedIds)
      && selectedIds.length > 0
      && target.targetStudentIds.length !== new Set(selectedIds).size
    ) {
      throw new Error(RECIPIENTS_UNAVAILABLE_MESSAGE);
    }
    return target;
  };

  const getActiveCommandStudents = (overrideStudentIds = null, options = {}) => {
    try {
      return resolveActiveCommandTarget(overrideStudentIds, options).targetStudents;
    } catch {
      return EMPTY_LIST;
    }
  };
  // Who a classroom dialog's frozen recipients are drawn from (the class, or
  // the claimed students in Claimed view), and which of them can receive a
  // command now.
  const recipientStudents = () => (studentView === 'claimed' ? claimedPickupStudents : sessionFilteredStudents);
  useLayoutEffect(() => {
    const rows = studentView === 'claimed' ? claimedPickupStudents : sessionFilteredStudents;
    tileLockStudentsRef.current = new Map(rows.map((student) => [student.studentId, student]));
    for (const [id, request] of tileLockRequestsRef.current) {
      const student = tileLockStudentsRef.current.get(id);
      if (!student || request.authorityKey !== tileLockAuthorityKey(commandControlScopeKey, student))
        request.controller.abort();
      else if (request.action === 'focus-current-page' && tileFocusLifecycleObserved(student, request, monitoringDisplayFor(student).telemetryCurrent)) {
        request.focusLifecycleObserved = true;
        if (student.screenLocked === true) request.focusConfirmedObservedAt = tileFocusTelemetryObservedAt(student);
      }
    }
    setTileLockOperations((current) => {
      let changed = false;
      const entries = Object.entries(current).flatMap(([id, operation]) => {
        const student = tileLockStudentsRef.current.get(id);
        if (!student || operation.authorityKey !== tileLockAuthorityKey(commandControlScopeKey, student)) {
          changed = true;
          return [];
        }
        if (operation.awaitingFocusLifecycle && tileFocusLifecycleObserved(student, operation, monitoringDisplayFor(student).telemetryCurrent)) {
          changed = true;
          return [[id, { ...operation, awaitingFocusLifecycle: false,
            focusConfirmedObservedAt: student.screenLocked === true
              ? tileFocusTelemetryObservedAt(student) : operation.focusConfirmedObservedAt }]];
        }
        return [[id, operation]];
      });
      return changed ? Object.fromEntries(entries) : current;
    });
  }, [claimedPickupStudents, sessionFilteredStudents, studentView, commandControlScopeKey, monitoringDisplayFor]);
  useEffect(() => () => {
    for (const request of tileLockRequestsRef.current.values()) request.controller.abort();
  }, []);
  const commandableRecipientIds = (commandType, commandPayload = {}) => (
    dashboardCapabilities.mode === 'claimed-coverage'
      ? claimedPickupStudents.filter((student) => isStudentCommandableForCommand(student, commandType, commandPayload))
      : sessionFilteredStudents.filter((student) => (
          isStudentCommandableForCommand(student, commandType, commandPayload)
        ))
  ).map((student) => student.studentId);
  // The roster rows of an open dialog's frozen recipients, in frozen order;
  // with a command, only those who can receive it now. Never anyone else.
  const recipientSnapshotRows = (kind, commandType = null, commandPayload = {}) => {
    if (recipientSnapshot?.kind !== kind) return EMPTY_LIST;
    const rowsById = new Map(recipientStudents().map((student) => [student.studentId, student]));
    const available = commandType ? new Set(commandableRecipientIds(commandType, commandPayload)) : null;
    return recipientSnapshot.snapshot.ids
      .filter((studentId) => !available || available.has(studentId))
      .map((studentId) => rowsById.get(studentId))
      .filter(Boolean);
  };
  const resolveActiveStudentSignOutTarget = (studentIds) => {
    if (classStudentTargetsUnavailable) {
      throw new Error('Student targets are unavailable until the class roster finishes loading.');
    }
    if (subgroupCommandsDisabled) {
      throw new Error('Wait for the selected subgroup roster to finish loading before signing students out.');
    }
    return resolveStudentSignOutTargets({
      mode: dashboardCapabilities.mode,
      sessionStudents: sessionFilteredStudents.map((student) => ({
        ...student,
        signOutEligible: isStudentServerSignOutEligible(student),
        signOutBindingSnapshot: signOutSelectionBindingFor(student),
      })),
      selectedStudentIds: studentIds,
      selectedStudentBindings: studentIds.map((studentId) => ({
        studentId,
        bindingSnapshot: selectedStudentBindingSnapshots.get(studentId),
      })),
    });
  };

  const targetStudents = studentView === "available"
    ? selectedAvailableStudents.length > 0 ? selectedAvailableStudents : filteredStudents
    : getActiveCommandStudents(null, {
        commandType: 'apply-flight-path',
      });
  const selectedLateSignInRestrictionStudentIds = [...selectedStudentIds].filter((studentId) => (
    lateSignInRestrictionEligibleStudentIds.has(studentId)
  ));
  const lateSignInRestrictionSelectionActive = selectedLateSignInRestrictionStudentIds.length > 0;
  const nonRestrictionSelectionActive = signOutOnlySelectionActive
    || lateSignInRestrictionSelectionActive;
  useEffect(() => {
    if (!lateSignInRestrictionSelectionActive) return;
    setShowOpenTabDialog(false);
    setShowCloseTabsDialog(false);
    setSelectedTabsToClose(new Set());
    setManageTabsStudentIds(null);
    setManageTabsTargetSnapshot("");
    setShowSendMessageDialog(false);
    setShowAttentionDialog(false);
    setShowTimerDialog(false);
    setShowPollDialog(false);
    setShowPollResultsDialog(false);
    setShowRerouteDialog(false);
    // Apply Flight Path and Apply Block List stay open for a signed-out
    // selection, so they keep their frozen recipients.
    setRecipientSnapshot((current) => (['flight-path', 'block-list'].includes(current?.kind) ? current : null));
  }, [lateSignInRestrictionSelectionActive]);
  const screenToolbarRosterUnavailable = studentView === 'class'
    ? studentsLoading || studentsQueryError
    : studentView === 'claimed'
      ? claimedStudentsLoading || claimedStudentsQueryError
      : true;
  const lockToolbarCommand = toolbarScreenCommand('lock-screen', selectedStudentIds);
  const explicitlySelectedStudentIds = lockToolbarCommand?.studentIds || EMPTY_LIST;
  const explicitlySelectedStudents = explicitlySelectedStudentIds.length > 0
    ? getActiveCommandStudents(explicitlySelectedStudentIds, {
        commandType: 'lock-screen',
        commandPayload: { url: 'https://late-sign-in-target.invalid/' },
      })
    : EMPTY_LIST;
  const explicitlySelectedUnlockStudents = explicitlySelectedStudentIds.length > 0
    ? getActiveCommandStudents(explicitlySelectedStudentIds, {
        allowSafetyUnlock: true,
        commandType: 'unlock-screen',
      })
    : EMPTY_LIST;
  const exactSelectedTargetsResolved = !screenToolbarRosterUnavailable
    && explicitlySelectedStudentIds.length > 0
    && explicitlySelectedStudents.length === explicitlySelectedStudentIds.length;
  const exactSelectedUnlockTargetsResolved = !screenToolbarRosterUnavailable
    && explicitlySelectedStudentIds.length > 0
    && explicitlySelectedUnlockStudents.length === explicitlySelectedStudentIds.length;
  const selectedTargetsSupportScreenOnlyUnlock = exactSelectedUnlockTargetsResolved
    && explicitlySelectedUnlockStudents.every((student) => (
      isStudentLateSignInRestrictionEligible(student)
      || studentSupportsCapability(student, 'screenOnlyUnlockV1')
    ));
  const restrictionMessageForStudents = (targetStudentRows, preservingMessage) => domainRestrictionMessageForStudents(
    targetStudentRows,
    (student) => (
      studentView === 'class'
        ? monitoringDisplayFor(student).telemetryCurrent
        : deriveStudentMonitoringDisplay(student, freshnessNowMs).telemetryCurrent
    ),
    preservingMessage,
  );
  const activeClassName = roomWorkspace ? roomActivity.name || 'My room' : studentView === "available"
    ? "Available"
    : studentView === "claimed"
      ? "Claimed"
      : effectiveActivity?.name || groups.find(g => g.id === effectiveActivity?.groupId)?.name || (effectiveActivity ? "Active Class" : "Class");
  const subgroupName = selectedSubgroupId ? subgroups.find(s => s.id === selectedSubgroupId)?.name : null;
  const observedViewStudents = dashboardCapabilities.observedOtherClass
    ? sessionFilteredStudents.filter((student) => (
        !selectedSubgroupId || subgroupMembers.has(student.studentId)
      ))
    : EMPTY_LIST;
  const ownedClassBannerStudents = (dashboardCapabilities.ownedClassSession || dashboardCapabilities.scheduledSupervision)
    ? (roomWorkspace ? filteredClassStudents : sessionFilteredStudents).filter((student) => (
        !selectedSubgroupId || subgroupMembers.has(student.studentId)
      ))
    : EMPTY_LIST;
  const bannerStudents = dashboardCapabilities.observedOtherClass
    ? observedViewStudents
    : (dashboardCapabilities.ownedClassSession || dashboardCapabilities.scheduledSupervision)
      ? ownedClassBannerStudents
      : targetStudents;
  const bannerCounts = {
    connected: 0,
    signingIn: 0,
    updating: 0,
    signalLost: 0,
    updatesUnavailable: 0,
    signedOut: 0,
    inSupervision: 0,
  };
  for (const student of bannerStudents) {
    if (
      dashboardCapabilities.observedOtherClass
      && isStudentInTemporarySupervision(student)
    ) {
      bannerCounts.inSupervision += 1;
      continue;
    }

    const display = studentView === 'class'
      ? monitoringDisplayFor(student)
      : deriveStudentMonitoringDisplay(student, freshnessNowMs);
    switch (display.kind) {
      case 'online':
      case 'idle':
        bannerCounts.connected += 1;
        break;
      case 'signing_in':
        bannerCounts.signingIn += 1;
        break;
      case 'signal_lost':
        bannerCounts.signalLost += 1;
        break;
      case 'reconnecting':
        bannerCounts.updating += 1;
        break;
      case 'updates_unavailable':
        bannerCounts.updatesUnavailable += 1;
        break;
      case 'signed_out':
        bannerCounts.signedOut += 1;
        break;
      default:
        break;
    }
  }
  const selectedBannerStudents = recipientStudents().filter((student) => selectedStudentIds.has(student.studentId));
  const claimedTargetContextCount = new Set((selectedStudentIds.size > 0 ? selectedBannerStudents : targetStudents)
    .map((student) => student.contextId).filter(Boolean)).size;
  const claimedSearchDisclosure = studentView === 'claimed' && filteredClaimedStudents.length !== claimedPickupStudents.length
    ? ` · ${filteredClaimedStudents.length} currently shown by search`
    : '';
  const targetBannerLabel = studentView === 'available'
    ? !availableStudentsReady ? 'Available students need a refresh'
      : selectedAvailableStudents.length > 0
        ? `${selectedAvailableStudents.length} selected student${selectedAvailableStudents.length === 1 ? '' : 's'}${hiddenAvailableSelectionCount ? ` · ${hiddenAvailableSelectionCount} hidden by filters` : ''}`
        : `${filteredStudents.length} shown of ${availableRoster.students.length} available students`
    : subgroupCommandsDisabled
    ? `${subgroupName || 'Subgroup'} roster unavailable`
    : selectionLossActive && selectedServerSignOutStudentIds.size === 0
    ? SELECTION_CLEARED_TARGET_LABEL
    : studentView === 'claimed' && selectedStudentIds.size === 0
    ? `${targetStudents.length} claimed student${targetStudents.length === 1 ? '' : 's'} in ${claimedTargetContextCount} supervision group${claimedTargetContextCount === 1 ? '' : 's'}${claimedSearchDisclosure}`
    : selectedStudentIds.size > 0
    ? `${selectedStudentIds.size} selected ${studentView === "class" ? selectedLateSignInRestrictionStudentIds.length > 0 ? "restriction-eligible " : "" : "claimed "}student${selectedStudentIds.size === 1 ? "" : "s"}${selectedLateSignInRestrictionStudentIds.length > 0 ? ` · ${selectedLateSignInRestrictionStudentIds.length} signed out` : ''}${selectedServerSignOutStudentIds.size > 0 ? ` · ${signOutOnlySelectionLabel(selectedServerSignOutStudentIds.size)}` : ''}${studentView === 'claimed' ? ` in ${claimedTargetContextCount} supervision group${claimedTargetContextCount === 1 ? '' : 's'}` : ''}`
    : selectedServerSignOutStudentIds.size > 0
      ? signOutOnlySelectionLabel(selectedServerSignOutStudentIds.size)
    : selectedSubgroupId && studentView === "class"
      ? `${subgroupName || "Subgroup"} - ${ownedClassBannerStudents.length} student${ownedClassBannerStudents.length === 1 ? "" : "s"}`
      : `All ${(dashboardCapabilities.ownedClassSession || dashboardCapabilities.scheduledSupervision) ? ownedClassBannerStudents.length : targetStudents.length} student${((dashboardCapabilities.ownedClassSession || dashboardCapabilities.scheduledSupervision) ? ownedClassBannerStudents.length : targetStudents.length) === 1 ? "" : "s"}`;
  const observedViewLabel = subgroupCommandsDisabled
    ? `${subgroupName || 'Subgroup'} roster unavailable`
    : selectedSubgroupId
      ? `${subgroupName || "Subgroup"} - ${observedViewStudents.length} student${observedViewStudents.length === 1 ? "" : "s"}`
      : `All ${observedViewStudents.length} student${observedViewStudents.length === 1 ? "" : "s"}`;
  const targetConnectionLabel = [
    `${bannerCounts.connected} connected`,
    `${bannerCounts.signingIn} signing in`,
    `${bannerCounts.updating} updating`,
    `${bannerCounts.signalLost} signal lost`,
    `${bannerCounts.updatesUnavailable} updates unavailable`,
    `${bannerCounts.signedOut} signed out`,
  ].join(' · ');
  const observedConnectionLabel = `${targetConnectionLabel}${bannerCounts.inSupervision > 0 ? ` · ${bannerCounts.inSupervision} in supervision` : ''}`;
  const bannerCountsKnown = classStudentCountsKnown
    && (!dashboardCapabilities.observedOtherClass || !subgroupCommandsDisabled);
  const displayedTargetBannerLabel = bannerCountsKnown
    ? dashboardCapabilities.observedOtherClass ? observedViewLabel : targetBannerLabel
    : 'Student data unavailable';
  const displayedTargetConnectionLabel = bannerCountsKnown
    ? dashboardCapabilities.observedOtherClass ? observedConnectionLabel : targetConnectionLabel
    : 'Counts unavailable';
  const selectedSignOutStudentIds = [
    ...new Set([
      ...selectedStudentIds,
      ...selectedServerSignOutStudentIds,
    ]),
  ];
  let selectedSignOutTarget = null;
  if (studentView === "class" && selectedSignOutStudentIds.length > 0) {
    try {
      selectedSignOutTarget = resolveActiveStudentSignOutTarget(selectedSignOutStudentIds);
    } catch {
      selectedSignOutTarget = null;
    }
  }
  const selectedSignOutStudents = selectedSignOutTarget?.targetStudents || EMPTY_LIST;
  const signOutSelectedCount = selectedSignOutStudents.length;
  const signOutSelectionLabel = `${signOutSelectedCount} explicitly selected student${signOutSelectedCount === 1 ? '' : 's'}`;
  const canSignOutSelectedStudents = studentView === "class" && !!effectiveActivity?.id && signOutSelectedCount > 0;
  const canShowStudentWorkspace = isAdmin || (isTeacher && (scheduledClassEnabled || activeSession || studentView !== "class"));
  const canUseRemoteControls = dashboardCapabilities.canUseRemoteControls
    && !classStudentTargetsUnavailable
    && !(
      sessionSubscriptionState.status === 'terminal_error'
      && sessionSubscriptionState.errorCode === 'SESSION_UNAVAILABLE'
    );
  // The Flight Path / Block List chevron menus hold Remove and Status. Their
  // visibility is derived from the same gates as the items they contain rather
  // than assumed from Apply: claimed-coverage mode can allow Apply but not Remove.
  const flightPathMenuAvailable = dashboardCapabilities.allows('remove-flight-path') || studentView === "class";
  const blockListMenuAvailable = dashboardCapabilities.allows('remove-block-list') || studentView === "class";
  const availableGroupSections = availableView.sections;

  const buildCommandRequest = (commandType, commandPayload = {}, options = {}) => {
    assertClassroomCommandSelectionIsolation(
      commandType,
      selectedServerSignOutStudentIds.size,
    );
    if (!dashboardCapabilities.allows(commandType)) {
      throw new Error(dashboardCapabilities.reason || 'This classroom command is not available in the current view.');
    }
    if (!effectiveAuthority) {
      throw new Error("Start or select an active class session before sending classroom commands.");
    }
    if (commandType === 'student-sign-out') {
      const target = resolveActiveStudentSignOutTarget(options.studentIds ?? EMPTY_LIST);
      return {
        request: buildStudentSignOutCommandRequest(
          effectiveAuthority,
          target,
        ),
        target,
      };
    }
    const allowSafetyUnlock = commandType === 'unlock-screen'
      && Array.isArray(options.studentIds)
      && options.studentIds.length > 0;
    const target = resolveActiveCommandTarget(
      options.studentIds ?? null,
      { allowSafetyUnlock, commandType, commandPayload },
    );
    const subgroupTargetIds = new Set(selectedSubgroupId ? subgroupMembers : EMPTY_LIST);
    const intendedRows = target.targetScope === 'subgroup'
      ? sessionFilteredStudents.filter((student) => subgroupTargetIds.has(student.studentId))
      : target.targetScope === 'class'
        ? sessionFilteredStudents
        : target.targetStudents;
    const hasUnavailableCommandTarget = intendedRows.some((student) => (
      isStudentStructurallyCommandable(student)
      && !isStudentCommandableForCommand(
        student,
        commandType,
        commandPayload,
        { allowSafetyUnlock },
      )
    ));
    // `explicitTargets` sends the students resolved now (a one-click Class
    // tools start), never a class or subgroup for the server to resolve later.
    const requestTargetScope = Boolean(scheduledSupervisionId) || options.explicitTargets === true || hasUnavailableCommandTarget
      && (target.targetScope === 'class' || target.targetScope === 'subgroup')
      ? 'students'
      : target.targetScope;
    const request = {
      ...effectiveAuthority,
      targetScope: requestTargetScope,
      commandType,
      commandPayload,
    };
    if (requestTargetScope === 'students') request.targetStudentIds = target.targetStudentIds;
    if (requestTargetScope === 'subgroup') request.subgroupId = target.subgroupId;
    return { request, target };
  };

  // Teacher-level default tab limit. Fetched lazily only while Manage Tabs is
  // open for an owned class so the dashboard mount issues no extra request.
  const { data: teacherSettings } = useQuery({
    queryKey: teacherPreferencesKey(activeSchoolId, currentUser?.id),
    queryFn: ({ signal }) => apiRequest('GET', '/classpilot/teacher/preferences', undefined, { signal, headers: { 'X-School-Id': activeSchoolId } }),
    select: (data) => (data && typeof data === 'object' && !Array.isArray(data) ? data : null),
    enabled: showCloseTabsDialog && dashboardCapabilities.allows('limit-tabs'),
    staleTime: 60_000,
  });
  useEffect(() => {
    if (!showCloseTabsDialog || tabLimitDraftSeedRef.current.seeded || teacherSettings === undefined) return;
    tabLimitDraftSeedRef.current.seeded = true;
    const teacherLimit = teacherTabLimitSeed(teacherSettings);
    const seededDraft = tabLimitDraftSeedRef.current.initial;
    setTabLimitDraft((current) => (current === seededDraft ? String(teacherLimit) : current));
  }, [showCloseTabsDialog, teacherSettings]);

  // A tile's Manage Tabs lists its one student. The toolbar's lists only the
  // recipients frozen when it opened who can still receive a tab command; it
  // never re-resolves the ticks, subgroup or class while it is open.
  const manageTabsStudents = manageTabsStudentIds
    ? getActiveCommandStudents(manageTabsStudentIds)
    : recipientSnapshotRows('manage-tabs', 'close-tabs', { closeAll: true });
  const manageTabsRecipients = !manageTabsStudentIds && recipientSnapshot?.kind === 'manage-tabs'
    ? recipientSnapshot.snapshot
    : null;
  const openTabs = manageTabsStudents
    .flatMap(s => {
      if (!monitoringDisplayFor(s).telemetryCurrent) return [];
      if (s.allOpenTabs && s.allOpenTabs.length > 0) {
        return s.allOpenTabs
          .filter((tab) => tab.url && !tab.url.startsWith('chrome://'))
          .map((tab) => ({
            ...tab,
            title: getBrowsingActivityTitle(tab.title, tab.url),
            studentName: s.studentName,
            studentId: s.studentId,
            observedRevision: tab.observedRevision ?? s.tabSnapshotRevision ?? s.tabSnapshot?.revision,
            clientProtocolVersion: s.clientProtocolVersion,
            capabilities: s.capabilities,
            acceptedCapabilities: s.acceptedCapabilities,
            extensionCapabilities: s.extensionCapabilities,
            active: tab.tabRef && s.activeTabRef ? tab.tabRef === s.activeTabRef : tab.url === s.activeTabUrl,
          }));
      }
      return [];
    })
    .sort((a, b) => a.studentName.localeCompare(b.studentName) || a.title.localeCompare(b.title));

  const openTabsByStudent = openTabs.reduce((groups, tab) => {
    const key = tab.studentId;
    if (!groups[key]) groups[key] = { studentId: tab.studentId, studentName: tab.studentName, tabs: [] };
    groups[key].tabs.push(tab);
    return groups;
  }, {});
  const manageTabsTargetLabel = manageTabsRecipients
    ? manageTabsRecipients.label || 'these students'
    : manageTabsTargetSnapshot || (manageTabsStudentIds?.length === 1
      ? (students.find((student) => student.studentId === manageTabsStudentIds[0])?.studentName || "Selected student")
      : targetBannerLabel);

  // Check for blocked domain violations
  useEffect(() => {
    if (!settings?.blockedDomains || settings.blockedDomains.length === 0) return;
    students.forEach((student) => {
      const studentId = student.studentId;
      if (
        isStudentMonitoringSuppressed(student)
        || !monitoringDisplayFor(student).telemetryCurrent
        || !student.activeTabUrl
      ) {
        const keysToDelete = Array.from(notifiedViolations.current).filter(key => key.startsWith(studentId + '-'));
        keysToDelete.forEach(key => notifiedViolations.current.delete(key));
        return;
      }
      const violationKey = `${studentId}-${student.activeTabUrl}`;
      const isBlocked = settings.blockedDomains.some(blocked => {
        try {
          const hostname = new URL(student.activeTabUrl).hostname.toLowerCase();
          const blockedLower = blocked.toLowerCase().trim();
          return hostname === blockedLower || hostname.endsWith('.' + blockedLower);
        } catch { return false; }
      });
      if (isBlocked) {
        if (!notifiedViolations.current.has(violationKey)) {
          toast({ variant: "destructive", title: "Blocked Domain Accessed", description: `${student.studentName} is accessing a blocked domain: ${student.activeTabUrl}` });
          notifiedViolations.current.add(violationKey);
        }
      } else {
        const keysToDelete = Array.from(notifiedViolations.current).filter(key => key.startsWith(studentId + '-'));
        keysToDelete.forEach(key => notifiedViolations.current.delete(key));
      }
    });
  }, [freshnessNowMs, isStudentMonitoringSuppressed, monitoringDisplayFor, settings, students, toast]);

  useEffect(() => {
    const hasAttention = activeClassroomStates.some((state) => state.stateType === 'attention');
    setAttentionActive(hasAttention);
  }, [activeClassroomStates]);

  const performLogout = async () => {
    setLogoutPending(true);
    await logout();
    window.location.replace("/login");
  };

  const requestLogout = () => {
    if (activeSession) {
      setShowLogoutDialog(true);
      return;
    }
    void performLogout();
  };

  const { query: gradeSettingsQuery, mutation: updateGradesMutation } = useRosterGradeSettings({
    schoolId: activeSchoolId, viewerId: currentUser?.id, enabled: showGradeDialog, canWrite: isAdmin,
    onSaved: () => { setNewGrade(''); toast({ title: 'Grade levels updated' }); },
    onError: description => toast({ variant: 'destructive', title: 'Grade update failed', description }),
  });

  const handleAddGrade = () => {
    if (updateGradesMutation.isPending || !gradeSettingsQuery.data || gradeSettingsQuery.isFetching) return;
    if (!newGrade.trim()) { toast({ variant: "destructive", title: "Invalid Grade", description: "Please enter a grade level" }); return; }
    const currentGrades = gradeSettingsQuery.data?.gradeLevels || [];
    if (currentGrades.includes(newGrade.trim())) { toast({ variant: "destructive", title: "Duplicate Grade", description: "This grade level already exists" }); return; }
    updateGradesMutation.mutate([...currentGrades, newGrade.trim()]);
  };

  const handleDeleteGrade = (grade) => {
    if (updateGradesMutation.isPending || !gradeSettingsQuery.data || gradeSettingsQuery.isFetching) return;
    const currentGrades = gradeSettingsQuery.data?.gradeLevels || [];
    if (currentGrades.length <= 1) { toast({ variant: "destructive", title: "Cannot Delete", description: "You must have at least one grade level" }); return; }
    updateGradesMutation.mutate(currentGrades.filter(g => g !== grade));
  };

  const makeClassStartReview = (group, source = activeSession) => ({
    scope: classReaderKey,
    groupId: group.id,
    groupName: group.name,
    expectedActiveSessionId: source?.id || null,
    previousSessionOwned: source?.teacherId === currentUser?.id,
    previousClassName: source?.classNameSnapshot || groups.find(row => row.id === source?.groupId)?.name || adminTeachingGroups.find(row => row.id === source?.groupId)?.name,
    overlap: null,
    error: '',
  });

  const startSessionMutation = useMutation({
    mutationFn: async (request) => {
      const payload = typeof request === "string" ? { groupId: request } : request;
      return apiRequest('POST', '/sessions/start', payload);
    },
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['/api/sessions/active'], exact: false });
      queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
      queryClient.invalidateQueries({ queryKey: ['/api/groups'], exact: false });
      queryClient.invalidateQueries({ queryKey: ['/api/teacher/groups'], exact: false });
      queryClient.invalidateQueries({ queryKey: [MANUAL_TODAY_QUERY], exact: false });
      queryClient.invalidateQueries({ queryKey: ['/api/classpilot/dashboard-activity'], exact: false });
      setClassStartOverlap(null);
      setClassStartReview(null);
      const request = typeof variables === "string" ? { groupId: variables } : variables;
      const group = [...groups, ...adminTeachingGroups].find(g => g.id === (data.session?.groupId || data.groupId));
      toast({
        title: "Class Started",
        description: request?.acknowledgeOverlap
          ? "Class started. Control moved for students who were active elsewhere."
          : `Now teaching: ${group?.name || 'Unknown Class'}`,
      });
    },
    onError: (error, variables) => {
      const request = typeof variables === 'string' ? { groupId: variables } : variables;
      const failure = error.response?.data;
      const group = [...groups, ...adminTeachingGroups].find(row => row.id === request.groupId);
      if (['MANUAL_TODAY_REQUIRED', 'TODAY_SCHEDULE_CHANGE_REQUIRED'].includes(failure?.code) && group) {
        setClassStartOverlap(null);
        setClassStartReview(null);
        setClassStartTimingNotice({ scope: classReaderKey, groupId: group.id, name: group.name });
        return;
      }
      const data = classStartOverlapData(error);
      if (data) {
        if (Object.hasOwn(request, 'expectedActiveSessionId') && group) {
          setClassStartReview(current => ({ ...(current?.groupId === group.id ? current : makeClassStartReview(group)),
            expectedActiveSessionId: request.expectedActiveSessionId, overlap: data, error: '' }));
          return;
        }
        setClassStartOverlap({ ...data, request });
        return;
      }
      if (classStartReview?.groupId === request.groupId) {
        setClassStartReview(current => current && ({ ...current, error: failure?.error || error.message }));
        void queryClient.invalidateQueries({ queryKey: activeSessionQueryKey, exact: true });
        void manualTodayQuery.refetch();
        return;
      }
      toast({ variant: "destructive", title: "Cannot Start Class", description: error.response?.data?.error || error.message });
    },
  });

  const beginClassStart = (group) => {
    if (!group || startSessionMutation.isPending) return;
    setClassStartTimingNotice(null);
    classStartTriggerRef.current = document.activeElement;
    if (activeSession && activeSession.groupId !== group.id) {
      setClassStartReview(makeClassStartReview(group));
      return;
    }
    startSessionMutation.mutate({ groupId: group.id, expectedActiveSessionId: activeSession?.id || null });
  };

  const endSessionMutation = useMutation({
    mutationFn: async ({ session }) => {
      if (!session?.id) throw new Error("No active class session was found.");
      return apiRequest(
        'POST',
        `/classpilot/teaching-sessions/${encodeURIComponent(session.id)}/end`,
        {},
      );
    },
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['/api/sessions/active'], exact: false });
      queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
      queryClient.invalidateQueries({ queryKey: ['/api/groups'], exact: false });
      queryClient.invalidateQueries({ queryKey: ['/api/teacher/groups'], exact: false });
      queryClient.invalidateQueries({ queryKey: ['/api/classpilot/teaching-sessions/recent'], exact: false });
      setEndClassTarget(null);
      if (variables?.session?.id) {
        setSessionReportTarget({
          id: variables.session.id,
          name: variables.session.classNameSnapshot
            || groups.find((group) => group.id === variables.session.groupId)?.name
            || 'Class',
        });
      }
      toast({
        title: "Class Ended",
        description: sessionEndToastDescription(data, isScheduledTeachingSession(variables?.session)),
      });
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return;
      toast({
        variant: "destructive",
        title: "Could not end class",
        description: error.response?.data?.error || error.message,
      });
    },
  });

  const resyncSessionMutation = useMutation({
    mutationFn: async ({ sessionId, acknowledgeOverlap = false }) => (
      apiRequest('POST', `/sessions/${encodeURIComponent(sessionId)}/resync`, { acknowledgeOverlap })
    ),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['/api/sessions/active'], exact: false });
      queryClient.invalidateQueries({ queryKey: ['/api/sessions/all'] });
      queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
      queryClient.invalidateQueries({ queryKey: ['/api/groups'], exact: false });
      queryClient.invalidateQueries({ queryKey: ['/api/teacher/groups'], exact: false });
      queryClient.invalidateQueries({ queryKey: ['/api/coverage/available-students'] });
      queryClient.invalidateQueries({ queryKey: ['/api/coverage/claimed-students'] });
      queryClient.invalidateQueries({ queryKey: ['/api/coverage/reroute-targets'] });
      setClassResyncOverlap(null);
      toast({ title: "Class resynced", description: resyncSummaryText(data) });
    },
    onError: (error, variables) => {
      const data = classResyncOverlapData(error);
      if (data) {
        setClassResyncOverlap({ ...data, request: variables });
        return;
      }
      toast({ variant: "destructive", title: "Could not resync class", description: error.response?.data?.error || error.message });
    },
  });

  const startScheduledConflictMutation = useMutation({
    mutationFn: async (conflictId) => apiRequest('POST', `/classpilot/scheduled-conflicts/${encodeURIComponent(conflictId)}/start-anyway`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/coverage/available-students'] });
      queryClient.invalidateQueries({ queryKey: ['/api/coverage/claimed-students'] });
      queryClient.invalidateQueries({ queryKey: ['/api/coverage/contexts'] });
      queryClient.invalidateQueries({ queryKey: ['/api/sessions/active'], exact: false });
      queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
      queryClient.invalidateQueries({ queryKey: ['/api/groups'], exact: false });
      queryClient.invalidateQueries({ queryKey: ['/api/teacher/groups'], exact: false });
      toast({ title: "Class Started", description: "Scheduled class started. Temporary scheduled coverage was released." });
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return;
      if (error.response?.data?.code === "SCHEDULED_CONFLICT_EXPIRED") {
        queryClient.invalidateQueries({ queryKey: ['/api/coverage/available-students'] });
        queryClient.invalidateQueries({ queryKey: ['/api/coverage/claimed-students'] });
        queryClient.invalidateQueries({ queryKey: ['/api/coverage/contexts'] });
        toast({
          title: "Scheduled block ended",
          description: "This scheduled block has ended. Students will move with the next class or become available again.",
        });
        return;
      }
      toast({ variant: "destructive", title: "Could not start scheduled class", description: error.response?.data?.error || error.message });
    },
  });

  // Claim is reviewed once for the exact selection, then committed into the
  // actor's single temporary room by TemporaryRoomDialog.
  const claimPickupMutation = { isPending: roomClaimStudents?.scopeKey === roomDialogScopeKey };

  const returnToClassMutation = useMutation({
    retry: false,
    mutationFn: async ({ studentIds, scope }) => apiRequest('POST', '/coverage/return-to-class', { studentIds }, { headers: { 'X-School-Id': scope.schoolId } }),
    onSuccess: (_, variables) => {
      if (supervisionScopeRef.current !== variables.scope.key) return;
      queryClient.invalidateQueries({ queryKey: summaryQueryKey, exact: true });
      queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
      queryClient.invalidateQueries({ queryKey: ['/api/coverage/available-students'] });
      queryClient.invalidateQueries({ queryKey: ['/api/coverage/claimed-students'] });
      queryClient.invalidateQueries({ queryKey: ['/api/coverage/contexts'] });
      deselectStudents(variables?.studentIds);
      toast({ title: "Returned to class", description: "The student can now be monitored in this class session." });
    },
    onError: (error, variables) => {
      if (supervisionScopeRef.current !== variables.scope.key) return;
      toast({ variant: "destructive", title: "Could not return student", description: error.response?.data?.error || error.message });
    },
  });

  const handleClaimStudents = (studentsToClaim, options = {}) => {
    if (dashboardCapabilities.observedOtherClass) return;
    if (studentView === 'available' && !availableStudentsReady) return;
    if (!studentsToClaim.length) {
      toast({ variant: "destructive", title: "Select students first" });
      return;
    }
    setQuickClaimStudentId(options.quickClaimStudentId || null);
    setRoomClaimStudents({ scopeKey: roomDialogScopeKey, students: [...new Map(studentsToClaim.map(student => [student.studentId, student])).values()] });
  };

  const handleStartScheduledConflict = (conflictId) => {
    if (dashboardCapabilities.observedOtherClass) return;
    startScheduledConflictMutation.mutate(conflictId);
  };

  const handleReturnToClass = (student) => {
    if (dashboardCapabilities.observedOtherClass) return;
    if (!activeSession) {
      toast({ variant: "destructive", title: "Start a class first", description: "Only an active class teacher can return a student from supervision." });
      return;
    }
    returnToClassMutation.mutate({ studentIds: [student.studentId], scope: { key: classReaderKey, schoolId: activeSchoolId } });
  };

  const stopImpersonateMutation = useMutation({
    mutationFn: async () => apiRequest('POST', '/super-admin/stop-impersonate', {}),
    onSuccess: () => {
      toast({ title: "Stopped Impersonating", description: "Returned to your super admin account" });
      setTimeout(() => { window.location.href = "/super-admin/schools"; }, 500);
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return; toast({ variant: "destructive", title: "Error", description: error.message }); },
  });

  const refreshScreenshotsForDevices = () => {
    // Screenshot-available events drive exact-student refreshes. Queue one
    // bounded targeted fallback for a missed event; never burst-refetch the
    // whole cohort after a classroom command.
    queueTargetedScreenshotRefresh(
      targetStudents.filter(student => !student.windowsBrowserMode).map((student) => student.studentId).filter(Boolean),
    );
  };

  const decorateCommandResponse = (data, commandType) => {
    const commandId = data?.command?.id;
    for (const id of [commandId, ...(data?.commands || []).map(command => command?.id)].filter(Boolean)) {
      knownClassroomCommandIdsRef.current.add(id);
      if (knownClassroomCommandIdsRef.current.size > 200) {
        knownClassroomCommandIdsRef.current.delete(knownClassroomCommandIdsRef.current.values().next().value);
      }
    }
    const targets = (data?.command?.targets || data?.targets || []).map((target) => ({
      ...target,
      ...(commandId && !target.commandId ? { commandId } : {}),
    }));
    const enrichedData = {
      ...data,
      command: data?.command ? { ...data.command, targets } : data?.command,
    };
    const tracked = trackTransientCommandResponse(
      transientCommandOutcomesRef.current,
      enrichedData,
      commandType,
    );
    if (tracked !== transientCommandOutcomesRef.current) {
      transientCommandOutcomesRef.current = tracked;
      setTransientPendingControls(pendingTransientControls(tracked));
      setTransientCommandVersion((version) => version + 1);
    }
    const studentNames = commandStudentNames([...students, ...claimedPickupStudents]);
    const trackedEntry = [commandId, ...(data?.commands || []).map((command) => command?.id)]
      .map((id) => tracked.get(id)).find(Boolean);
    const textFeedback = trackedEntry
      ? transientEntryFeedback(trackedEntry, studentNames)
      : commandDeliveryFeedback(enrichedData, commandType, studentNames);
    // Name the students whose ClassPilot extension must update before a
    // precise Waypoint or Flight Path can reach them.
    const { unsupportedStudentIds, ...feedbackFields } = textFeedback;
    const deliveryFeedback = targets.some(target => target.sourceRef) ? {
      ...feedbackFields,
      description: <div className="space-y-1" data-testid="browser-command-outcomes">
        <p>{new Set(targets.map(target => target.studentId)).size} student(s) · {targets.length} browser target(s)</p>
        <ul className="list-disc pl-4 text-xs">{targets.map((target, index) => <li key={`${target.studentId}:${target.sourceRef || 'legacy'}:${index}`}>
          {studentNames[target.studentId] || 'Student'} · {target.sourceRef ? windowsBrowserLabel(target) : 'Chromebook'}: {target.status}
          {target.errorMessage || target.error ? ` — ${target.errorMessage || target.error}` : ''}</li>)}</ul>
      </div>,
    } : unsupportedStudentIds?.length > 0
      ? {
          ...feedbackFields,
          description: (
            <div className="space-y-1">
              <p>{textFeedback.description}</p>
              <ul className="list-disc pl-4 text-xs" data-testid="delivery-unsupported-list">
                {unsupportedStudentIds.map((studentId) => (
                  <li key={studentId} data-testid={`delivery-unsupported-${studentId}`}>
                    {studentNames[studentId] || 'Student'}
                  </li>
                ))}
              </ul>
            </div>
          ),
        }
      : feedbackFields;
    const decorated = {
      ...enrichedData,
      deliveryFeedback,
      message: textFeedback.description,
      studentNames,
      targetLabel: targetBannerLabel,
      createdAt: new Date().toISOString(),
    };
    return decorated;
  };

  const dispatchBrowserAwareCommand = async (request, rows, authority, legacyEndpoint, revision = contextAuthorityRevision) => {
    const parts = partitionWindowsBrowserCommand({ request, students: rows, authority, legacyEndpoint,
      preferWindowsTools: commandAudienceIsServerDerived(request.commandType, request.commandPayload)
        && recipientStudents().some(student => student.windowsBrowserMode) });
    const settlements = await Promise.allSettled(parts.map(async part => {
      const data = await requestActivityApi('POST', part.endpoint, part.body, { contextAuthorityRevision: revision });
      return part.windows && data.command ? { ...data, command: { ...data.command, ...authority, transport: 'windows',
        contextAuthorityRevision: revision } } : data;
    }));
    if (parts.length === 1) {
      if (settlements[0].status === 'rejected') throw settlements[0].reason;
      return settlements[0].value;
    }
    return combineCommandSettlements(settlements, parts.map(part => ({ id: authority.supervisionContextId,
      targetStudentIds: part.targetStudentIds })), request.commandType);
  };
  const postClassroomCommand = async (commandType, commandPayload, options = {}) => {
    const { request, target } = buildCommandRequest(commandType, commandPayload, options);
    const commandAuthorityKey = activityAuthorityKey(request);
    const commandScope = activityScopeKey;
    const commandFocusScope = commandControlScopeKey;
    const data = await dispatchBrowserAwareCommand(request, recipientStudents().filter(student => target.targetStudentIds.includes(student.studentId)),
      effectiveAuthority, '/commands').catch((error) => {
      // Preserve the response/code for scoped recovery, while mutation toasts
      // show the server's public refusal instead of Axios's status-only text.
      const reason = error?.response?.data?.error;
      if (error instanceof Error && typeof reason === 'string' && reason.trim()) error.message = reason.trim().slice(0, 500);
      throw error;
    });
    if (commandScope !== activityScopeRef.current || commandFocusScope !== commandControlScopeRef.current
      || commandAuthorityKey !== activityAuthorityKey(effectiveAuthorityRef.current)) {
      throw new Error('The assignment changed while this command was being sent. Its original result remains in the activity history.');
    }
    return decorateCommandResponse({
      ...data,
      request,
      targetStudentIds: target.targetStudentIds,
    }, commandType);
  };

  const postClaimedCommand = async (commandType, commandPayload, options = {}) => {
    const commandScope = activityScopeKey;
    const commandFocusScope = commandControlScopeKey;
    const target = resolveActiveCommandTarget(options.studentIds ?? null, { commandType, commandPayload });
    const settlements = await Promise.allSettled(target.groups.map((group) =>
      dispatchBrowserAwareCommand({
        targetScope: "students",
        targetStudentIds: group.targetStudentIds,
        commandType,
        commandPayload: commandType === 'activate-tab'
          ? exactTabPayloadForStudents(commandPayload, group.targetStudentIds) : commandPayload,
      }, claimedPickupStudents.filter(student => group.targetStudentIds.includes(student.studentId)),
      { supervisionContextId: group.id }, `/coverage/contexts/${group.id}/commands`, claimedPreviewContextById.get(group.id)?.contextAuthorityRevision)
    ));
    if (commandScope !== activityScopeRef.current || commandFocusScope !== commandControlScopeRef.current) {
      throw new Error('The assignment changed while this command was being sent. Its original result remains in the activity history.');
    }
    const combined = combineCommandSettlements(settlements, target.groups, commandType);
    return decorateCommandResponse({
      ...combined,
      targetStudentIds: target.targetStudentIds,
    }, commandType);
  };

  const postActiveCommand = (commandType, commandPayload, options = {}) => {
    assertClassroomCommandSelectionIsolation(
      commandType,
      selectedServerSignOutStudentIds.size,
    );
    if (!dashboardCapabilities.allows(commandType)) {
      throw new Error(dashboardCapabilities.reason || 'This classroom command is not available in the current view.');
    }
    // Every caller names its students: a dialog's frozen list, a tile, or the
    // selection resolved when a one-click action was pressed. A missing list
    // is refused, never resolved from whatever happens to be selected by now.
    if (Array.isArray(options.studentIds) && ['lock-screen', 'unlock-screen'].includes(commandType)
      && options.studentIds.some((id) => {
        const activeRequest = tileLockRequestsRef.current.get(id);
        return activeRequest && activeRequest !== options.lockRequest;
      })) throw new Error('Wait for this student’s lock action to finish.');
    if (!Array.isArray(options.studentIds) || options.studentIds.length === 0) {
      throw new Error(RECIPIENTS_MISSING_MESSAGE);
    }
    return studentView === "claimed"
      ? postClaimedCommand(commandType, commandPayload, options)
      : postClassroomCommand(commandType, commandPayload, options);
  };

  // One-click actions (Remove Flight Path, Remove Block List) go to the
  // visible selection as it is when pressed, as explicit studentIds. A
  // selection that was cleared automatically is refused rather than widened.
  const clickRecipientIds = (commandType, commandPayload = {}) => {
    try {
      assertClassroomCommandSelectionIsolation(commandType, selectedServerSignOutStudentIds.size);
      if (!dashboardCapabilities.allows(commandType)) {
        throw new Error(dashboardCapabilities.reason || 'This classroom command is not available in the current view.');
      }
      return resolveActiveCommandTarget(null, { commandType, commandPayload }).targetStudentIds;
    } catch (error) {
      toast({ variant: 'destructive', title: 'Not available right now', description: error.message });
      return null;
    }
  };

  // Send Message, Attention, Timer, Poll, Open URL, Apply Flight Path, Apply
  // Block List and toolbar Manage Tabs freeze their recipients when they open.
  // A send partitions that frozen list against who can receive the command now
  // and posts explicit studentIds, so a dropped tick, an offline student or a
  // changed subgroup can never widen it. Missing targets never mean broadcast
  // (AGENTS.md).
  const recipientDialogSetters = {
    message: setShowSendMessageDialog,
    attention: setShowAttentionDialog,
    timer: setShowTimerDialog,
    poll: setShowPollDialog,
    'open-tab': setShowOpenTabDialog,
    'flight-path': setShowApplyFlightPathDialog,
    'block-list': setShowApplyBlockListDialog,
    'manage-tabs': setShowCloseTabsDialog,
    'stop-focus': setShowStopFocusDialog,
    'lock-screen': setShowLockScreenDialog,
  };
  const captureRecipientSnapshot = (commandType, commandPayload = {}, overrideStudentIds = null) => snapshotCommandRecipients({
    target: resolveActiveCommandTarget(overrideStudentIds, { commandType, commandPayload }),
    students: recipientStudents(),
    label: recipientSnapshotLabel({
      selectedCount: overrideStudentIds?.length ?? selectedStudentIds.size,
      subgroupName: studentView === 'class' && selectedSubgroupId ? subgroupName || 'Selected group' : null,
      view: roomWorkspace ? 'room' : studentView,
    }),
    scopeKey: activityScopeKey,
    view: studentView,
  });
  const openRecipientDialog = (kind, commandType, commandPayload = {}) => {
    try {
      assertClassroomCommandSelectionIsolation(commandType, selectedServerSignOutStudentIds.size);
      if (!dashboardCapabilities.allows(commandType)) {
        throw new Error(dashboardCapabilities.reason || 'This classroom command is not available in the current view.');
      }
      if (studentView !== 'claimed' && !effectiveAuthority) {
        throw new Error('Start or select an active class session before sending classroom commands.');
      }
      const snapshot = captureRecipientSnapshot(commandType, commandPayload);
      setRecipientSnapshot({ kind, snapshot, unavailableIds: null, confirmIds: null, notice: '' });
      recipientDialogSetters[kind](true);
      return true;
    } catch (error) {
      // Nothing was attempted: say why the dialog did not open, naming any
      // ticked student who can't receive this command.
      const commandable = new Set(commandableRecipientIds(commandType, commandPayload));
      const blockedIds = [...selectedStudentIds].filter((studentId) => !commandable.has(studentId));
      toast({
        variant: 'destructive',
        title: 'Not available right now',
        description: recipientDialogRefusalMessage(error, {
          blockedNames: blockedIds.length > 0
            ? snapshotCommandRecipients({ target: { targetStudentIds: blockedIds }, students: recipientStudents() }).names
            : [],
          view: studentView,
          subgroupSelected: studentView === 'class' && Boolean(selectedSubgroupId),
        }),
      });
      return false;
    }
  };
  const clearRecipientSnapshot = (kind) => {
    setRecipientSnapshot((current) => (current?.kind === kind ? null : current));
  };
  const closeRecipientDialog = (kind) => {
    recipientDialogSetters[kind](false);
    clearRecipientSnapshot(kind);
  };
  const releaseRecipientSend = (kind) => {
    if (recipientSendBusyRef.current === kind) recipientSendBusyRef.current = null;
  };
  // Manage Tabs has several sends (close all, limit, clear limit); a pending
  // "Send to N available" belongs to the one that asked for it.
  const recipientConfirmPending = (kind, action = kind) => (
    recipientSnapshot?.kind === kind && recipientSnapshot.confirmIds?.length > 0
    && (recipientSnapshot.confirmAction ?? kind) === action
  );
  const recipientDialogOpen = {
    message: showSendMessageDialog,
    attention: showAttentionDialog,
    timer: showTimerDialog,
    poll: showPollDialog,
    'open-tab': showOpenTabDialog,
    'flight-path': showApplyFlightPathDialog,
    'block-list': showApplyBlockListDialog,
    'manage-tabs': showCloseTabsDialog,
    'stop-focus': showStopFocusDialog,
    'lock-screen': showLockScreenDialog,
  };
  // `open` hides the list while a closing dialog animates out, so a cleared
  // snapshot is never drawn as "no recipients" after a successful send.
  const recipientDialogProps = (kind) => (recipientSnapshot?.kind === kind ? {
    open: recipientDialogOpen[kind],
    snapshot: recipientSnapshot.snapshot,
    unavailableIds: recipientSnapshot.unavailableIds,
    confirmIds: recipientSnapshot.confirmIds,
    notice: recipientSnapshot.notice,
  } : { open: recipientDialogOpen[kind], snapshot: null });
  const recipientSendLabel = (kind, label, action = kind) => (
    recipientConfirmPending(kind, action) ? `Send to ${recipientSnapshot.confirmIds.length} available` : label
  );
  // Enter in a dialog field never confirms a partial send: it moves focus to
  // the "Send to N available" button, which then needs its own activation.
  // A held Enter repeats keydown, so repeats are ignored in those fields and
  // on every send button; only a fresh press can confirm.
  const focusRecipientSendButton = (event) => {
    event.currentTarget.closest('[role="dialog"]')?.querySelector('[data-recipient-send]')?.focus();
  };
  const ignoreHeldEnter = (event) => {
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
  };
  // The recipient list is a keyboard stop, so a long list can be scrolled.
  // Each dialog still opens in the field marked data-recipient-autofocus.
  const focusRecipientDialogField = (event) => {
    const field = event.currentTarget?.querySelector?.('[data-recipient-autofocus]');
    if (!field) return;
    event.preventDefault();
    field.focus({ preventScroll: true });
    if (field instanceof HTMLInputElement) field.select();
  };
  // Returns { studentIds, frozenCount, recipientLabel, scopeKey } to send, or
  // null after saying in the dialog why nothing was sent. A partial send needs
  // a second, separate activation of "Send to N available" and sends exactly
  // the students that button named (planRecipientSend). `action` names the
  // send in a dialog with more than one (Manage Tabs).
  const takeSnapshotRecipients = (kind, commandType, commandPayload = {}, { repeatGesture = false, action = kind } = {}) => {
    const stored = recipientSnapshot?.kind === kind ? recipientSnapshot : null;
    // The open dialog already shows RECIPIENTS_MISSING_MESSAGE inline.
    if (!stored) return null;
    // Another send's pending confirmation does not confirm this one.
    const entry = stored.confirmIds && (stored.confirmAction ?? kind) !== action
      ? { ...stored, unavailableIds: null, confirmIds: null }
      : stored;
    const snapshot = checkedRestrictionRecipients(entry.snapshot, entry.excludedRecipientIds);
    if (snapshot.scopeKey !== activityScopeRef.current || snapshot.view !== studentView) {
      setRecipientSnapshot({ ...entry, unavailableIds: null, confirmIds: null, notice: RECIPIENTS_SCOPE_CHANGED_MESSAGE });
      return null;
    }
    const step = planRecipientSend({
      snapshot,
      confirmIds: entry.confirmIds,
      commandableIds: commandableRecipientIds(commandType, commandPayload),
      repeatGesture,
    });
    if (step.action === 'ignore') return null;
    if (step.action === 'ask') {
      setRecipientSnapshot({ ...entry, unavailableIds: step.unavailableIds, confirmIds: step.confirmIds, confirmAction: action, notice: '' });
      return null;
    }
    if (step.action === 'restored') {
      setRecipientSnapshot({
        ...entry,
        unavailableIds: null,
        confirmIds: null,
        notice: recipientsRestoredMessage(snapshotRecipientNames(snapshot, step.restoredIds)),
      });
      return null;
    }
    if (entry !== stored || (!entry.confirmIds && (entry.unavailableIds || entry.notice))) {
      setRecipientSnapshot({ ...entry, unavailableIds: null, confirmIds: null, notice: '' });
    }
    return {
      studentIds: [...step.studentIds],
      frozenCount: snapshot.ids.length,
      recipientLabel: snapshot.label,
      scopeKey: snapshot.scopeKey,
    };
  };
  // Inside a mutation: the frozen recipients become explicit studentIds, and
  // nothing is posted once the class has changed since the dialog opened.
  const snapshotRecipientOptions = (recipients) => {
    if (!Array.isArray(recipients?.studentIds) || recipients.studentIds.length === 0) {
      throw new Error(RECIPIENTS_MISSING_MESSAGE);
    }
    if (recipients.scopeKey !== activityScopeRef.current) throw new Error(RECIPIENTS_SCOPE_CHANGED_MESSAGE);
    return { studentIds: [...recipients.studentIds] };
  };
  const recipientDeliveryToast = (feedback, recipients) => {
    const count = recipients?.studentIds?.length || 0;
    if (!count) return feedback;
    const summary = commandRecipientsSummary({ count, frozenCount: recipients.frozenCount, label: recipients.recipientLabel });
    return {
      ...feedback,
      description: !feedback?.description || typeof feedback.description === 'string'
        ? [summary, feedback?.description].filter(Boolean).join(' ')
        : <div className="space-y-1"><p>{summary}</p>{feedback.description}</div>,
    };
  };

  const openTabMutation = useMutation({
    mutationFn: async ({ url, recipients }) => postActiveCommand('open-tab', { url }, snapshotRecipientOptions(recipients)),
    onSuccess: (data, variables) => {
      toast(recipientDeliveryToast(data.deliveryFeedback, variables.recipients)); setShowOpenTabDialog(false); clearRecipientSnapshot('open-tab');
      // Auto-allow the opened domain so it's not flagged as off-task
      try { const d = new URL(variables.url).hostname.toLowerCase().replace(/^www\./, ''); handleAllowDomain(d); } catch { /* ignore invalid URL */ }
      setOpenTabUrl(""); refreshScreenshotsForDevices();
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return; toast({ variant: "destructive", title: "Error", description: error.message }); },
    onSettled: () => { releaseRecipientSend('open-tab'); },
  });

  // Exact tab rows and a tile's Manage Tabs name their students directly; the
  // toolbar's bulk close and tab limit send the dialog's frozen recipients.
  const closeTabsMutation = useMutation({
    mutationFn: async ({ closeAll, tabsToClose, studentIds, recipients }) => {
      const payload = closeAll ? { closeAll: true } : { tabsToClose };
      return postActiveCommand('close-tabs', payload, recipients ? snapshotRecipientOptions(recipients) : { studentIds });
    },
    onSuccess: (data, variables) => {
      toast(variables?.recipients ? recipientDeliveryToast(data.deliveryFeedback, variables.recipients) : data.deliveryFeedback);
      setShowCloseTabsDialog(false);
      setSelectedTabsToClose(new Set());
      setManageTabsStudentIds(null);
      setManageTabsTargetSnapshot("");
      clearRecipientSnapshot('manage-tabs');
      refreshScreenshotsForDevices();
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return; toast({ variant: "destructive", title: "Error", description: error.message }); },
    onSettled: (_data, _error, variables) => { if (variables?.recipients) releaseRecipientSend('manage-tabs'); },
  });

  const bringForwardMutation = useMutation({
    mutationFn: async ({ tab }) => {
      const scope = commandControlScopeKey;
      if (!tab?.studentId) throw new Error('Select a student before sending this command.');
      const data = await postActiveCommand('activate-tab', exactTabPayload([tab]), { studentIds: [tab.studentId] });
      if (scope !== commandControlScopeRef.current) throw new Error('The assignment changed while this command was being sent. Its original result remains in the activity history.');
      return data;
    },
    onSuccess: (data) => {
      const confirmed = [...tabCommandUpdatesRef.current.values()].reduce((current, message) => mergeCommandUpdateIntoBatches([current], message)[0], data);
      toast(tabActionFeedback(confirmed));
      setLastTabActionResult(confirmed);
      void refetchStudents();
    },
    onError: (error) => {
      if (error?.name !== 'AbortError') toast({ variant: 'destructive', title: 'Command unavailable', description: error.message });
    },
  });

  const handleStopFocus = (event) => {
    if (unlockScreenMutation.isPending || recipientSendBusyRef.current === 'stop-focus') return;
    const recipients = takeSnapshotRecipients('stop-focus', 'unlock-screen', { screenOnly: true }, { repeatGesture: event?.detail > 1 });
    if (!recipients) return;
    recipientSendBusyRef.current = 'stop-focus';
    unlockScreenMutation.mutate({ recipients });
  };

  const limitTabsMutation = useMutation({
    mutationFn: async ({ maxTabs, studentIds, recipients }) => postActiveCommand('limit-tabs', { maxTabs }, recipients ? snapshotRecipientOptions(recipients) : { studentIds }),
    onSuccess: (data, variables) => {
      toast(variables?.recipients ? recipientDeliveryToast(data.deliveryFeedback, variables.recipients) : data.deliveryFeedback);
      queryClient.invalidateQueries({ queryKey: ['/api/commands/active-state', activeSchoolId, currentUser?.id, effectiveAuthorityKey] });
      // A clear that went through shows "No limit", unless the teacher has
      // typed another limit since pressing it.
      if (variables?.maxTabs === null) setTabLimitDraft((current) => (current === variables.draft ? '' : current));
      // Manage Tabs stays open with its frozen list; only the last send's
      // alerts are cleared.
      if (variables?.recipients) {
        setRecipientSnapshot((current) => (current?.kind === 'manage-tabs'
          ? { ...current, unavailableIds: null, confirmIds: null, notice: '' }
          : current));
      }
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return; toast({ variant: "destructive", title: "Error", description: error.message }); },
    onSettled: (_data, _error, variables) => { if (variables?.recipients) releaseRecipientSend('manage-tabs'); },
  });

  const lockScreenMutation = useMutation({
    // The Entire website payload stays exactly { url }; only This resource
    // only adds a boundary, and the server derives the resource itself.
    mutationFn: async ({ url, studentIds, boundary, classroomAccess, recipients }) => postActiveCommand(
      'lock-screen',
      classroomAccess ? { url, classroomAccess } : boundary === 'resource' ? { url, boundary } : { url },
      recipients ? snapshotRecipientOptions(recipients) : { studentIds },
    ),
    onSuccess: (data, variables) => {
      const skippedCount = Number(variables.skippedSignedOutCount || 0);
      toast(skippedCount > 0
        ? {
            ...data.deliveryFeedback,
            description: `${data.message} ${skippedCount} signed-out student${skippedCount === 1 ? ' was' : 's were'} skipped because a current page is not available before sign-in.`,
          }
        : data.deliveryFeedback);
      closeRecipientDialog('lock-screen');
      // Keep the existing on-task display for an unchanged audience. The
      // shared domain list would also affect the display for excluded students.
      if (variables.allOriginalRecipients && variables.url !== 'CURRENT_URL' && variables.boundary !== 'resource' && !variables.classroomAccess) {
        try { const d = new URL(variables.url).hostname.toLowerCase().replace(/^www\./, ''); handleAllowDomain(d); } catch { /* ignore invalid URL */ }
      }
      setLockScreenUrl("");
      setLockScreenBoundary("website");
      setLockScreenMode("current");
      refreshScreenshotsForDevices();
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return;
      // This-resource-only links are validated on the server; show its reason.
      toast({ variant: "destructive", title: "Error", description: error?.response?.data?.error || error.message });
    },
    onSettled: () => releaseRecipientSend('lock-screen'),
  });

  const unlockScreenMutation = useMutation({
    mutationFn: async ({ studentIds, recipients } = {}) => postActiveCommand('unlock-screen', { screenOnly: true }, recipients ? snapshotRecipientOptions(recipients) : { studentIds }),
    onSuccess: (data, variables) => {
      if (variables?.recipients) closeRecipientDialog('stop-focus');
      toast(data.deliveryFeedback);
      refreshScreenshotsForDevices();
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return;
      toast({ variant: "destructive", title: "Error", description: error.message });
    },
    onSettled: () => releaseRecipientSend('stop-focus'),
  });

  const handleOpenTab = (event) => {
    if (openTabMutation.isPending || recipientSendBusyRef.current === 'open-tab') return;
    if (!openTabUrl.trim()) { toast({ variant: "destructive", title: "Invalid URL", description: "Please enter a valid URL" }); return; }
    let normalizedUrl = openTabUrl.trim();
    if (!normalizedUrl.match(/^https?:\/\//i)) normalizedUrl = 'https://' + normalizedUrl;
    const recipients = takeSnapshotRecipients('open-tab', 'open-tab', { url: normalizedUrl }, { repeatGesture: event?.detail > 1 });
    if (!recipients) return;
    recipientSendBusyRef.current = 'open-tab';
    openTabMutation.mutate({ url: normalizedUrl, recipients });
  };

  const handleCloseTabs = () => {
    if (selectedTabsToClose.size === 0) { toast({ variant: "destructive", title: "No Tabs Selected", description: "Please select at least one tab to close" }); return; }
    const tabsToClose = [];
    selectedTabsToClose.forEach(compositeKey => {
      const parsed = parseTabSelectionKey(compositeKey);
      if (parsed) tabsToClose.push(parsed);
    });
    if (tabsToClose.length !== selectedTabsToClose.size) {
      toast({ variant: "destructive", title: "Tabs changed", description: "Refresh the tab list and select the tabs again." });
      setSelectedTabsToClose(new Set());
      return;
    }
    closeTabsMutation.mutate({
      tabsToClose,
      studentIds: [...new Set(tabsToClose.map((tab) => tab.studentId))],
    });
    setSelectedTabsToClose(new Set());
  };

  const handleCloseSingleTab = (tab) => {
    const tabKey = tabSelectionKey(tab);
    if (!tabKey || !exactTabCloseCapability(tab).enabled) {
      toast({ variant: "destructive", title: "Extension update required", description: exactTabCloseCapability(tab).reason });
      return;
    }
    closeTabsMutation.mutate({
      tabsToClose: [parseTabSelectionKey(tabKey)],
      studentIds: [tab.studentId],
    });
  };

  // A tile's Manage Tabs names its one student; the toolbar's sends the
  // recipients frozen when it opened. `draft` is the field as it was pressed.
  const sendTabLimit = (maxTabs, event, action) => {
    const draft = tabLimitDraft;
    if (manageTabsStudentIds) {
      limitTabsMutation.mutate({ maxTabs, studentIds: manageTabsStudentIds, draft });
      return;
    }
    if (limitTabsMutation.isPending || recipientSendBusyRef.current === 'manage-tabs') return;
    const recipients = takeSnapshotRecipients('manage-tabs', 'limit-tabs', { maxTabs }, { repeatGesture: event?.detail > 1, action });
    if (!recipients) return;
    recipientSendBusyRef.current = 'manage-tabs';
    limitTabsMutation.mutate({ maxTabs, recipients, draft });
  };

  const handleApplyTabLimit = (event) => {
    const payload = tabLimitCommandPayload(tabLimitDraft);
    if (!payload || payload.maxTabs === null) {
      toast({ variant: "destructive", title: "Invalid tab limit", description: `Enter a whole number between 1 and 100.` });
      return;
    }
    sendTabLimit(payload.maxTabs, event, 'limit-tabs');
  };

  // The field shows "No limit" only once a clear has gone through
  // (limitTabsMutation); a refused, pending or failed clear leaves it alone.
  const handleClearTabLimit = (event) => {
    sendTabLimit(null, event, 'clear-tab-limit');
  };

  const handleCloseAllTabs = (event) => {
    if (closeTabsMutation.isPending || recipientSendBusyRef.current === 'manage-tabs') return;
    if (manageTabsStudentIds) {
      closeTabsMutation.mutate({ closeAll: true, studentIds: manageTabsStudents.map((student) => student.studentId) });
      return;
    }
    const recipients = takeSnapshotRecipients('manage-tabs', 'close-tabs', { closeAll: true }, { repeatGesture: event?.detail > 1, action: 'close-all-tabs' });
    if (!recipients) return;
    recipientSendBusyRef.current = 'manage-tabs';
    closeTabsMutation.mutate({ closeAll: true, recipients });
  };

  const handleLockScreen = () => {
    const command = toolbarScreenCommand('lock-screen', selectedStudentIds);
    if (!command || !exactSelectedTargetsResolved) {
      toast({ variant: "destructive", title: "Select students first", description: "Choose one or more students first." });
      return;
    }
    setLockScreenBoundary("website");
    setLockScreenMode("current");
    setLockScreenUrl("");
    const snapshot = captureRecipientSnapshot('lock-screen', {}, command.studentIds);
    reviewedFocusSites.current = focusSitesFor(snapshot);
    setRecipientSnapshot({ kind: 'lock-screen', snapshot, unavailableIds: null, confirmIds: null, notice: '' });
    setShowLockScreenDialog(true);
  };

  const siteReviewInputs = (snapshot) => ({
    snapshot,
    students: recipientStudents(),
    isCurrent: (student) => !isStudentMonitoringSuppressed(student) && monitoringDisplayFor(student).telemetryCurrent,
    isSigningIn: (student) => monitoringDisplayFor(student).kind === 'signing_in',
  });
  const focusSitesFor = (snapshot, destination) => reviewClassroomSites({ ...siteReviewInputs(snapshot), destination });
  const focusEntry = recipientSnapshot?.kind === 'lock-screen' ? recipientSnapshot : null;
  const focusCheckedSnapshot = focusEntry ? checkedRestrictionRecipients(focusEntry.snapshot, focusEntry.excludedRecipientIds) : null;
  const focusCheckedCount = focusCheckedSnapshot?.ids.length ?? 0;
  const focusCheckedRows = recipientSnapshotRows('lock-screen').filter(student => focusCheckedSnapshot?.ids.includes(student.studentId));
  const waypointDomainRestrictionMessage = restrictionMessageForStudents(focusCheckedRows);
  const focusSignedOutRecipientCount = focusCheckedRows.filter(isStudentLateSignInRestrictionEligible).length;
  const focusSiteRows = showLockScreenDialog && focusEntry
    ? focusSitesFor(focusEntry.snapshot, lockScreenMode === 'url' ? lockScreenUrl : '') : EMPTY_LIST;
  const toggleRestrictionRecipient = (kind, studentId, included) => {
    setRecipientSnapshot(current => {
      if (current?.kind !== kind || !current.snapshot.ids.includes(studentId)) return current;
      const excluded = new Set(current.excludedRecipientIds || []);
      if (included) excluded.delete(studentId);
      else excluded.add(studentId);
      return { ...current, excludedRecipientIds: [...excluded], unavailableIds: null, confirmIds: null, notice: '' };
    });
  };

  const lockScreenEffectiveBoundary = preciseRestrictionResourcesEnabled ? lockScreenBoundary : 'website';
  const classroomFocusRequested = studentClassroomAccessEnabled && lockScreenMode === 'url' && lockScreenEffectiveBoundary === 'website' && isClassroomFocusUrl(lockScreenUrl);
  const classroomFocusTargetIds = focusEntry?.confirmIds || focusCheckedSnapshot?.ids || EMPTY_LIST;
  const classroomFocusRows = recipientSnapshotRows('lock-screen').filter(student => classroomFocusTargetIds.includes(student.studentId));
  const classroomFocusContexts = studentView === 'claimed'
    ? [...new Set(classroomFocusRows.map(student => student.contextId || student.supervisionContext?.id).filter(Boolean))] : EMPTY_LIST;
  const classroomFocusAuthority = studentView === 'claimed'
    ? classroomFocusContexts.length === 1 && classroomFocusRows.length === classroomFocusTargetIds.length
      ? { supervisionContextId: classroomFocusContexts[0] } : null
    : effectiveAuthority;
  const classroomFocusRevision = studentView === 'claimed'
    ? claimedPreviewContextById.get(classroomFocusContexts[0])?.contextAuthorityRevision
      ?? classroomFocusRows[0]?.contextAuthorityRevision ?? classroomFocusRows[0]?.supervisionContext?.contextAuthorityRevision
    : contextAuthorityRevision;
  const classroomFocusUnsupportedNames = classroomFocusTargetIds.filter(id => !supportsClassroomFocus(classroomFocusRows.find(student => student.studentId === id)))
    .map(id => recipientSnapshot?.snapshot.names[recipientSnapshot.snapshot.ids.indexOf(id)] || 'Student unavailable');
  const classroomFocusPreview = useStudentClassroomAccessPreview({ schoolId: activeSchoolId, viewerId: currentUser?.id, mode: 'focus',
    authority: classroomFocusAuthority, contextAuthorityRevision: classroomFocusRevision, targetStudentIds: classroomFocusTargetIds,
    url: classroomFocusRequested ? 'https://classroom.google.com/' : lockScreenUrl.trim(), scopeKey: commandControlScopeKey,
    enabled: showLockScreenDialog && classroomFocusRequested && classroomFocusTargetIds.length > 0 && Boolean(classroomFocusAuthority) && classroomFocusUnsupportedNames.length === 0,
  });
  const waypointPreview = useRestrictionScopePreview({ schoolId: activeSchoolId, viewerId: currentUser?.id,
    enabled: showLockScreenDialog && lockScreenMode === 'url' && !classroomFocusRequested,
    input: { purpose: 'waypoint', boundary: lockScreenEffectiveBoundary, url: lockScreenUrl.trim() },
    context: [preciseRestrictionResourcesEnabled, focusCheckedSnapshot?.ids, activityScopeKey, effectiveAuthorityKey],
  });
  const waypointReviewRequired = lockScreenMode === 'url' && preciseRestrictionResourcesEnabled && !classroomFocusRequested;
  const classroomFocusApplyUnavailable = classroomFocusRequested && (!classroomFocusAuthority
    || classroomFocusUnsupportedNames.length > 0 || classroomFocusPreview.pending || !classroomFocusPreview.preview);
  const selectedFlightPath = flightPaths.find(path => path.id === selectedFlightPathId);
  const selectedFlightPathApplicability = flightPathApplyCapability(selectedFlightPath, { preciseResourcesEnabled: preciseRestrictionResourcesEnabled });
  const flightPathEntry = recipientSnapshot?.kind === 'flight-path' ? recipientSnapshot : null;
  const flightPathCheckedSnapshot = flightPathEntry
    ? checkedRestrictionRecipients(flightPathEntry.snapshot, flightPathEntry.excludedRecipientIds) : null;
  const flightPathCheckedIds = flightPathCheckedSnapshot?.ids || EMPTY_LIST;
  const flightPathRows = recipientSnapshotRows('flight-path');
  const flightPathDomainRestrictionMessage = restrictionMessageForStudents(
    flightPathRows.filter(student => flightPathCheckedIds.includes(student.studentId)),
    'Students already on an allowed page keep it. ClassPilot can bring another allowed tab forward.',
  );
  const flightPathLaunchUrl = flightPathStartingUrl(selectedFlightPath);
  const classroomFlightPathRequested = studentClassroomAccessEnabled && flightPathIncludesClassroom(selectedFlightPath);
  const classroomFlightPathTargetIds = flightPathEntry?.confirmIds || flightPathCheckedIds;
  const classroomFlightPathRows = flightPathRows.filter(student => classroomFlightPathTargetIds.includes(student.studentId));
  const classroomFlightPathContexts = studentView === 'claimed'
    ? [...new Set(classroomFlightPathRows.map(student => student.contextId || student.supervisionContext?.id).filter(Boolean))] : EMPTY_LIST;
  const classroomFlightPathAuthority = studentView === 'claimed'
    ? classroomFlightPathContexts.length === 1 && classroomFlightPathRows.length === classroomFlightPathTargetIds.length
      ? { supervisionContextId: classroomFlightPathContexts[0] } : null
    : effectiveAuthority;
  const classroomFlightPathRevision = studentView === 'claimed'
    ? claimedPreviewContextById.get(classroomFlightPathContexts[0])?.contextAuthorityRevision
      ?? classroomFlightPathRows[0]?.contextAuthorityRevision ?? classroomFlightPathRows[0]?.supervisionContext?.contextAuthorityRevision
    : contextAuthorityRevision;
  const classroomFlightPathUnsupportedNames = classroomFlightPathTargetIds.filter(id => !supportsClassroomFocus(classroomFlightPathRows.find(student => student.studentId === id)))
    .map(id => recipientSnapshot?.snapshot.names[recipientSnapshot.snapshot.ids.indexOf(id)] || 'Student unavailable');
  const classroomFlightPathPreview = useStudentClassroomAccessPreview({ schoolId: activeSchoolId, viewerId: currentUser?.id, mode: 'flight-path',
    authority: classroomFlightPathAuthority, contextAuthorityRevision: classroomFlightPathRevision, targetStudentIds: classroomFlightPathTargetIds,
    flightPathId: selectedFlightPath?.id, expectedFlightPathUpdatedAt: selectedFlightPath?.updatedAt,
    scopeKey: commandControlScopeKey,
    enabled: showApplyFlightPathDialog && classroomFlightPathRequested && classroomFlightPathTargetIds.length > 0
      && Boolean(classroomFlightPathAuthority) && classroomFlightPathUnsupportedNames.length === 0,
  });
  const classroomFlightPathApplyUnavailable = classroomFlightPathRequested && (!classroomFlightPathAuthority
    || classroomFlightPathUnsupportedNames.length > 0 || classroomFlightPathPreview.pending || !classroomFlightPathPreview.preview);
  const flightPathSiteRows = showApplyFlightPathDialog && flightPathEntry
    ? reviewFlightPathSites({ ...siteReviewInputs(flightPathEntry.snapshot), path: selectedFlightPath,
      classroomReviewRequired: classroomFlightPathRequested, classroomReview: classroomFlightPathPreview.preview,
      reviewedStudentIds: classroomFlightPathTargetIds }) : EMPTY_LIST;
  const changeSelectedFlightPath = (id) => {
    setSelectedFlightPathId(id);
    setRecipientSnapshot(current => current?.kind === 'flight-path'
      ? { ...current, unavailableIds: null, confirmIds: null, notice: '' } : current);
  };
  const handleConfirmLockScreen = (event) => {
    if (lockScreenMutation.isPending || recipientSendBusyRef.current === 'lock-screen') return;
    if (!focusCheckedCount) return;
    if (event?.detail > 1 || event?.repeat) return;
    if (lockScreenMode === 'current') {
      const ids = focusCheckedSnapshot.ids;
      if (classroomSiteReviewKey(focusSiteRows, ids) !== classroomSiteReviewKey(reviewedFocusSites.current, ids)) {
        reviewedFocusSites.current = focusSiteRows;
        setRecipientSnapshot(current => current?.kind === 'lock-screen' ? {
          ...current, confirmIds: null, unavailableIds: null,
          notice: 'Current websites changed. Review the list and confirm again.',
        } : current);
        return;
      }
    }
    if (classroomFocusApplyUnavailable || waypointPreview.pending || (waypointReviewRequired && !waypointPreview.preview)) return;
    let url = 'CURRENT_URL';
    let skippedSignedOutCount = 0;
    if (lockScreenMode === "url") {
      if (!lockScreenUrl.trim()) { toast({ variant: "destructive", title: "Invalid URL", description: "Enter a domain or URL to set for Focus" }); return; }
      url = classroomFocusRequested ? 'https://classroom.google.com/' : waypointPreview.preview?.authoring.url || lockScreenUrl.trim();
      if (!url.match(/^https?:\/\//i)) url = 'https://' + url;
    } else {
      const partition = partitionCurrentPageWaypointTargets(
        recipientStudents().filter(student => focusCheckedSnapshot.ids.includes(student.studentId)),
        (student) => monitoringDisplayFor(student).telemetryCurrent,
      );
      skippedSignedOutCount = partition.skippedStudentIds.length;
      if (partition.targetStudentIds.length === 0) {
        toast({
          title: 'No current pages available',
          description: `${skippedSignedOutCount} signed-out student${skippedSignedOutCount === 1 ? ' was' : 's were'} skipped. Choose a specific domain or URL to save Focus before sign-in.`,
        });
        return;
      }
    }
    const boundary = lockScreenMode === "url" ? lockScreenEffectiveBoundary : "website";
    let payload;
    try {
      payload = classroomFocusRequested ? classroomFocusPayload(classroomFocusPreview.preview)
        : boundary === 'resource' ? { url, boundary } : { url };
    } catch (error) {
      classroomFocusPreview.invalidate();
      toast({ variant: 'destructive', title: 'Review Classroom scope again', description: error.message });
      return;
    }
    const recipients = takeSnapshotRecipients('lock-screen', 'lock-screen', payload, { repeatGesture: event?.detail > 1 });
    if (!recipients) return;
    recipientSendBusyRef.current = 'lock-screen';
    lockScreenMutation.mutate({ url, recipients, skippedSignedOutCount, boundary,
      allOriginalRecipients: recipients.studentIds.length === focusEntry.snapshot.ids.length,
      ...(payload.classroomAccess ? { classroomAccess: payload.classroomAccess } : {}) });

  };

  const handleUnlockScreen = () => {
    const command = toolbarScreenCommand('unlock-screen', selectedStudentIds);
    if (!command || !exactSelectedUnlockTargetsResolved) {
      toast({ variant: "destructive", title: "Select students first", description: "Choose one or more students first." });
      return;
    }
    if (!selectedTargetsSupportScreenOnlyUnlock) {
      toast({ variant: "destructive", title: "Extension update required", description: "Every selected student must use a ClassPilot version that supports screen-only unlock." });
      return;
    }
    const snapshot = captureRecipientSnapshot('unlock-screen', { screenOnly: true }, command.studentIds);
    setRecipientSnapshot({ kind: 'stop-focus', snapshot, unavailableIds: null, confirmIds: null, notice: '' });
    setShowStopFocusDialog(true);
  };

  // The toolbar's Manage Tabs (studentIds null) freezes the current target
  // when it opens; a tile's opens for exactly that one student.
  const openManageTabs = (studentIds = null) => {
    if (studentIds === null) {
      if (!openRecipientDialog('manage-tabs', 'close-tabs', { closeAll: true })) return;
    } else {
      clearRecipientSnapshot('manage-tabs');
    }
    const namedStudent = studentIds?.length === 1
      ? [...students, ...claimedPickupStudents].find((student) => student.studentId === studentIds[0])
      : null;
    setManageTabsTargetSnapshot(namedStudent?.studentName || targetBannerLabel);
    setManageTabsStudentIds(studentIds);
    setSelectedTabsToClose(new Set());
    const configuredTabLimit = teacherTabLimitSeed(teacherSettings, settings?.maxTabsPerStudent);
    const tabLimitSeed = configuredTabLimit === "" ? "" : String(configuredTabLimit);
    tabLimitDraftSeedRef.current = { seeded: teacherSettings !== undefined, initial: tabLimitSeed };
    setTabLimitDraft(tabLimitSeed);
    setShowCloseTabsDialog(true);
  };
  const closeManageTabsDialog = () => {
    setShowCloseTabsDialog(false);
    setManageTabsStudentIds(null);
    setManageTabsTargetSnapshot("");
    setSelectedTabsToClose(new Set());
    setTabLimitDraft("");
    clearRecipientSnapshot('manage-tabs');
  };

  const applyFlightPathMutation = useMutation({
    mutationFn: async ({ flightPathId, commandPayload, allowedDomains, flightPathName, recipients }) => {
      const data = await postActiveCommand('apply-flight-path', commandPayload || { flightPathId }, snapshotRecipientOptions(recipients));
      return { ...data, flightPathName, allowedDomains };
    },
    onSuccess: (data, variables) => {
      toast(recipientDeliveryToast(data.deliveryFeedback, variables.recipients));
      setShowApplyFlightPathDialog(false); setSelectedFlightPathId(""); clearRecipientSnapshot('flight-path');
      // A shared Dashboard allow would also affect students left out of this send.
      if (variables.allOriginalRecipients && !variables.commandPayload?.classroomAccess) {
        variables.allowedDomains.filter(domain => typeof domain === 'string')
          .forEach(domain => handleAllowDomain(domain.toLowerCase().replace(/^www\./, '')));
      }
      refreshScreenshotsForDevices();
    },
    onError: async (error) => {
      if (error?.name === 'AbortError') return;
      const code = error?.response?.data?.code;
      if (code === 'FLIGHT_PATH_REVIEW_STALE') {
        await queryClient.invalidateQueries({ queryKey: ['/api/flight-paths', activeSchoolId, currentUser?.id] });
      } else if (code === 'STUDENT_CLASSROOM_ACCESS_REVIEW_STALE') {
        classroomFlightPathPreview.invalidate();
      }
      toast({ variant: "destructive", title: "Error", description: error.message });
    },
    onSettled: () => { releaseRecipientSend('flight-path'); },
  });

  const removeFlightPathMutation = useMutation({
    mutationFn: async ({ studentIds } = {}) => postActiveCommand('remove-flight-path', {}, { studentIds }),
    onSuccess: (data) => {
      toast(data.deliveryFeedback);
      refreshScreenshotsForDevices();
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return;
      toast({ variant: "destructive", title: "Error", description: error.message });
    },
  });

  const handleApplyFlightPath = (event) => {
    if (applyFlightPathMutation.isPending || recipientSendBusyRef.current === 'flight-path' || !flightPathCheckedIds.length) return;
    if (!selectedFlightPathId) { toast({ variant: "destructive", title: "No Flight Path Selected", description: "Please select a flight path to apply" }); return; }
    const flightPath = selectedFlightPath;
    if (!flightPath) { toast({ variant: "destructive", title: "Error", description: "Selected flight path not found" }); return; }
    const applicability = selectedFlightPathApplicability;
    if (!applicability.enabled) {
      toast({ variant: "destructive", title: "Flight Path Cannot Be Applied", description: applicability.reason });
      return;
    }
    if (classroomFlightPathApplyUnavailable) return;
    let commandPayload = { flightPathId: flightPath.id,
      ...(flightPath.updatedAt ? { expectedFlightPathUpdatedAt: flightPath.updatedAt } : {}) };
    try { if (classroomFlightPathRequested) commandPayload = classroomFlightPathPayload(flightPath, classroomFlightPathPreview.preview); }
    catch (error) { classroomFlightPathPreview.invalidate(); toast({ variant: 'destructive', title: 'Review Classroom access again', description: error.message }); return; }
    const recipients = takeSnapshotRecipients('flight-path', 'apply-flight-path', commandPayload, { repeatGesture: event?.detail > 1 });
    if (!recipients) return;
    recipientSendBusyRef.current = 'flight-path';
    applyFlightPathMutation.mutate({ flightPathId: flightPath.id, commandPayload, allowedDomains: flightPath.allowedDomains || [],
      flightPathName: flightPath.flightPathName, recipients,
      allOriginalRecipients: recipients.studentIds.length === flightPathEntry.snapshot.ids.length });
  };

  const handleRemoveFlightPath = (studentId) => { removeFlightPathMutation.mutate({ studentIds: [studentId] }); };
  // Toolbar Remove Flight Path: the visible selection, resolved now.
  const handleRemoveFlightPathFromTarget = () => {
    const studentIds = clickRecipientIds('remove-flight-path');
    if (studentIds) removeFlightPathMutation.mutate({ studentIds });
  };

  const applyBlockListMutation = useMutation({
    mutationFn: async ({ blockListId, recipients }) => postActiveCommand('apply-block-list', { blockListId }, snapshotRecipientOptions(recipients)),
    onSuccess: (data, variables) => {
      toast(recipientDeliveryToast(data.deliveryFeedback, variables.recipients));
      setShowApplyBlockListDialog(false); setSelectedBlockListId(""); clearRecipientSnapshot('block-list');
      refreshScreenshotsForDevices();
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return; toast({ variant: "destructive", title: "Error", description: error.message }); },
    onSettled: () => { releaseRecipientSend('block-list'); },
  });

  const removeBlockListMutation = useMutation({
    mutationFn: async ({ studentIds } = {}) => postActiveCommand('remove-block-list', {}, { studentIds }),
    onSuccess: (data) => {
      toast(data.deliveryFeedback);
      refreshScreenshotsForDevices();
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return; toast({ variant: "destructive", title: "Error", description: error.message }); },
  });

  const handleApplyBlockList = (event) => {
    if (applyBlockListMutation.isPending || recipientSendBusyRef.current === 'block-list') return;
    if (!selectedBlockListId) { toast({ variant: "destructive", title: "No Block List Selected", description: "Please select a block list to apply" }); return; }
    const recipients = takeSnapshotRecipients('block-list', 'apply-block-list', { blockListId: selectedBlockListId }, { repeatGesture: event?.detail > 1 });
    if (!recipients) return;
    recipientSendBusyRef.current = 'block-list';
    applyBlockListMutation.mutate({ blockListId: selectedBlockListId, recipients });
  };

  // Toolbar Remove Block List and Block List Status "Remove": the visible
  // selection (the current target), resolved now.
  const handleRemoveBlockList = () => {
    const studentIds = clickRecipientIds('remove-block-list');
    if (studentIds) removeBlockListMutation.mutate({ studentIds });
  };

  const handleTileCommand = async ({ commandType, commandPayload = {}, studentIds = [] }) => {
    const studentId = studentIds[0];
    if (!studentId) return;
    if (nonRestrictionSelectionActive) {
      toast({
        variant: 'destructive',
        title: 'Clear the current selection',
        description: 'Clear signed-out or sign-out-only selections before using an individual student action.',
      });
      return;
    }
    setTileCommandState((current) => ({ ...current, [studentId]: { pending: true, error: '' } }));
    try {
      const data = await postActiveCommand(commandType, commandPayload, { studentIds });
      toast(data.deliveryFeedback);
      refreshScreenshotsForDevices();
      setTileCommandState((current) => ({ ...current, [studentId]: { pending: false, error: '' } }));
    } catch (error) {
      const message = error?.message || 'The classroom command could not be sent.';
      setTileCommandState((current) => ({ ...current, [studentId]: { pending: false, error: message } }));
      toast({ variant: 'destructive', title: 'Command failed', description: message });
    }
  };

  const handleTileLockAction = async (studentId, action) => {
    if (tileLockRequestsRef.current.has(studentId)) return;
    if (nonRestrictionSelectionActive) {
      toast({ variant: 'destructive', title: 'Clear the current selection',
        description: 'Clear signed-out or sign-out-only selections before using an individual student action.' });
      return;
    }
    const student = tileLockStudentsRef.current.get(studentId);
    if (!student || !isStudentStructurallyCommandable(student)) return;
    const scope = commandControlScopeRef.current;
    const authorityKey = tileLockAuthorityKey(scope, student);
    const controller = new AbortController();
    const focusControlRevision = normalizedTileControlRevision(student);
    const focusObservedAt = tileFocusTelemetryObservedAt(student);
    const request = { authorityKey, controller, action, focusControlRevision, focusObservedAt, focusLifecycleObserved: false };
    const previousOperation = tileLockOperations[studentId];
    const assertCurrent = () => {
      const current = tileLockStudentsRef.current.get(studentId);
      if (controller.signal.aborted || scope !== commandControlScopeRef.current || !current
        || authorityKey !== tileLockAuthorityKey(scope, current))
        throw new DOMException('Classroom assignment changed', 'AbortError');
    };
    const update = (operation) => {
      assertCurrent();
      request.outcomes = operation.outcomes;
      const currentStudent = tileLockStudentsRef.current.get(studentId);
      if (action === 'focus-current-page'
        && tileFocusLifecycleObserved(currentStudent, request, monitoringDisplayFor(currentStudent).telemetryCurrent)) {
        request.focusLifecycleObserved = true;
        if (currentStudent.screenLocked === true) request.focusConfirmedObservedAt = tileFocusTelemetryObservedAt(currentStudent);
      }
      const awaitingFocusLifecycle = action === 'focus-current-page' && !request.focusLifecycleObserved
        && !operation.error && !['failed', 'unavailable', 'expired'].includes(operation.outcomes?.focus?.status);
      setTileLockOperations((current) => ({ ...current, [studentId]: {
        ...operation, authorityKey, focusControlRevision, focusObservedAt,
        focusConfirmedObservedAt: request.focusConfirmedObservedAt, awaitingFocusLifecycle,
      } }));
    };
    tileLockRequestsRef.current.set(studentId, request);
    try {
      const control = deriveTileLockControl(student, {
        lockOperation: previousOperation,
        focusTelemetryCurrent: monitoringDisplayFor(student).telemetryCurrent,
        canSetFocus: dashboardCapabilities.allows('lock-screen') && isStudentCommandableForCommand(student, 'lock-screen', { url: 'CURRENT_URL' }),
        canStopFocus: dashboardCapabilities.allows('unlock-screen')
          && isStudentCommandableForCommand(student, 'unlock-screen', { screenOnly: true }, { allowSafetyUnlock: true }),
      });
      if (control.disabled || control.action !== action) throw new Error(control.reason || 'Refresh the student before changing Focus.');
      const focusTarget = action === 'focus-current-page' ? currentPageFocusTarget(student) : null;
      if (focusTarget && !focusTarget.enabled) throw new Error(focusTarget.reason);
      const result = await runTileLockAction({ action, studentId,
        signal: controller.signal, assertCurrent, onUpdate: update,
        postCommand: async (type, payload, studentIds) => {
          assertCurrent();
          const data = await postActiveCommand(type, payload, { studentIds, lockRequest: request });
          assertCurrent();
          queryClient.invalidateQueries({ queryKey: ['/api/commands/active-state', activeSchoolId, currentUser?.id, effectiveAuthorityKey] });
          return data;
        },
        readCommand: (command, signal) => {
          assertCurrent();
          const authority = activityAuthority(command) || activityAuthority({ teachingSessionId: command.sessionId }) || effectiveAuthority;
          const context = claimedPreviewContextById.get(authority?.supervisionContextId);
          return requestActivityApi('GET', `${command.transport === 'windows' ? '/classpilot/windows/commands' : '/classpilot/commands'}/${encodeURIComponent(command.id)}${command.transport === 'windows' ? '' : '/status'}?${activityAuthorityQuery(authority)}`,
            undefined, { signal, contextAuthorityRevision: context?.contextAuthorityRevision });
        },
      });
      assertCurrent();
      const outcomes = Object.values(result.outcomes);
      const complete = outcomes.length > 0 && outcomes.every((outcome) => outcome.status === 'completed');
      const failed = outcomes.some((outcome) => ['failed', 'unavailable', 'expired'].includes(outcome.status));
      toast({ title: complete ? 'Focus change confirmed' : failed ? 'Focus change not confirmed' : 'Focus change awaiting confirmation',
        variant: failed ? 'destructive' : undefined,
        description: outcomes.map((outcome) => outcome.status + (outcome.error ? ' — ' + outcome.error : '')).join('. ') });
      void refetchStudents();
      queueTargetedScreenshotRefresh([studentId]);
    } catch (error) {
      if (error?.name === 'AbortError') return;
      const message = error?.message || 'The lock action could not be completed.';
      update({ action, pending: false, phase: '', outcomes: {}, error: message });
      toast({ variant: 'destructive', title: 'Lock action unavailable', description: message });
    } finally {
      if (tileLockRequestsRef.current.get(studentId) === request)
        tileLockRequestsRef.current.delete(studentId);
    }
  };
  useLayoutEffect(() => { tileLockActionRef.current = handleTileLockAction; });

  const attentionModeMutation = useMutation({
    // Activation goes to the frozen dialog recipients. Release keeps its
    // original path: the server derives its audience from the activation.
    mutationFn: async ({ active, message, recipients }) => (active
      ? postClassroomCommand('attention-mode', { active, message }, snapshotRecipientOptions(recipients))
      : postClassroomCommand('attention-mode', { active, message })),
    onSuccess: (data, variables) => {
      toast(variables.active ? recipientDeliveryToast(data.deliveryFeedback, variables.recipients) : data.deliveryFeedback);
      queryClient.invalidateQueries({ queryKey: ['/api/commands/active-state', activeSchoolId, currentUser?.id, effectiveAuthorityKey] });
      if (!variables.active) {
        setShowAttentionDialog(false);
        clearRecipientSnapshot('attention');
      } else {
        // The dialog stays open to show the saved state and Release. It keeps
        // its frozen recipients; only the last send's alerts are cleared.
        setRecipientSnapshot((current) => (current?.kind === 'attention'
          ? { ...current, unavailableIds: null, confirmIds: null, notice: '' }
          : current));
      }
      refreshScreenshotsForDevices();
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return; toast({ variant: "destructive", title: "Error", description: error.message }); },
    onSettled: (_data, _error, variables) => { if (variables?.active) releaseRecipientSend('attention'); },
  });

  // A tool started from Class tools (lesson activity, exit ticket, volunteers)
  // goes to the visible selection as it is when pressed, as explicit
  // studentIds; a selection cleared automatically is refused, never widened.
  // Controls for a running tool (end, close, stop) keep its original
  // recipients, which the server derives.
  const runClassToolsCommand = async (type, payload, options = {}) => {
    try {
      const result = await postClassroomCommand(type, payload, {
        ...options,
        explicitTargets: !commandAudienceIsServerDerived(type, payload),
      });
      toast(result.deliveryFeedback);
      await classTools.refresh();
      return result;
    } catch (error) { toast({ variant: 'destructive', title: 'Class tools', description: error.message }); throw error; }
  };
  const openClassPresentation = () => {
    const params = new URLSearchParams({ ...effectiveAuthority, schoolId: activeSchoolId, ...(contextAuthorityRevision !== null ? { revision: String(contextAuthorityRevision) } : {}) });
    window.open(`/classpilot/presentation?${params}`, '_blank', 'noopener,noreferrer');
  };

  const timerMutation = useMutation({
    // Start goes to the frozen dialog recipients. Stop, pause, resume and
    // extend keep their original path; the server derives their audience.
    mutationFn: async ({ recipients, ...payload }) => (payload.action === 'start'
      ? postClassroomCommand('timer', payload, snapshotRecipientOptions(recipients))
      : postClassroomCommand('timer', payload)),
    onSuccess: (data, variables) => {
      toast(variables.action === 'start' ? recipientDeliveryToast(data.deliveryFeedback, variables.recipients) : data.deliveryFeedback);
      if (variables.action === 'start') { setShowTimerDialog(false); clearRecipientSnapshot('timer'); }
      classTools.refresh();
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return; toast({ variant: "destructive", title: "Error", description: error.message }); },
    onSettled: (_data, _error, variables) => { if (variables?.action === 'start') releaseRecipientSend('timer'); },
  });

  const handleAttentionMode = (active, event) => {
    if (!active) { attentionModeMutation.mutate({ active, message: attentionMessage }); return; }
    if (attentionModeMutation.isPending || recipientSendBusyRef.current === 'attention') return;
    const recipients = takeSnapshotRecipients('attention', 'attention-mode', { active: true, message: attentionMessage }, { repeatGesture: event?.detail > 1 });
    if (!recipients) return;
    recipientSendBusyRef.current = 'attention';
    attentionModeMutation.mutate({ active: true, message: attentionMessage, recipients });
  };

  const handleStartTimer = (event) => {
    if (timerMutation.isPending || recipientSendBusyRef.current === 'timer') return;
    const totalSeconds = (timerMinutes * 60) + timerSeconds;
    if (totalSeconds <= 0) { toast({ variant: "destructive", title: "Invalid Timer", description: "Please set a time greater than 0" }); return; }
    const recipients = takeSnapshotRecipients('timer', 'timer', { action: 'start', seconds: totalSeconds, message: timerMessage }, { repeatGesture: event?.detail > 1 });
    if (!recipients) return;
    recipientSendBusyRef.current = 'timer';
    timerMutation.mutate({ action: 'start', seconds: totalSeconds, message: timerMessage, recipients });
  };

  const handleStopTimer = () => { timerMutation.mutate({ action: 'stop' }); };

  const pollMutation = useMutation({
    mutationFn: async ({ question, options, recipients }) => postClassroomCommand('poll', { action: 'start', question, options }, snapshotRecipientOptions(recipients)),
    onSuccess: (data, variables) => {
      toast(recipientDeliveryToast(data.deliveryFeedback, variables.recipients));
      setShowPollDialog(false); setPollQuestion(""); setPollOptions(["", ""]); clearRecipientSnapshot('poll');
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return; toast({ variant: "destructive", title: "Error", description: error.message }); },
    onSettled: () => { releaseRecipientSend('poll'); },
  });

  const closePollMutation = useMutation({
    mutationFn: async ({ pollId }) => postClassroomCommand('poll', { action: 'close', pollId }),
    onSuccess: (data) => { toast(data.deliveryFeedback); },
    onError: (error) => {
      if (error?.name === 'AbortError') return; toast({ variant: "destructive", title: "Error", description: error.message }); },
  });

  const dismissHandMutation = useMutation({
    mutationFn: async (studentId) => requestActivityApi('POST', `/teacher/dismiss-hand/${studentId}`, activityLegacyBody(effectiveAuthority)),
    onSuccess: (_, studentId) => { setRaisedHands(prev => { const newMap = new Map(prev); newMap.delete(studentId); return newMap; }); },
    onError: (error) => {
      if (error?.name === 'AbortError') return; toast({ variant: "destructive", title: "Error", description: error.message }); },
  });

  const replyToMessageMutation = useMutation({
    mutationFn: async ({ sessionId, studentId, message, chatRequest }) => {
      if (!chat.isCurrentReply(chatRequest)) throw new Error('This class chat is no longer available.');
      const data = await apiRequest('POST', '/teacher/reply', { ...activityLegacyBody(chatRequest.authority || sessionId), studentId, message,
        ...(chatRequest.expectedPrivateChatLifecycle ? { expectedPrivateChatLifecycle: chatRequest.expectedPrivateChatLifecycle } : {}) }, {
        headers: activityRequestHeaders(chatRequest.schoolId, chatRequest.contextAuthorityRevision),
      });
      if (chatRequest.expectedPrivateChatLifecycle && !samePrivateChatLifecycle(chatRequest.expectedPrivateChatLifecycle, privateChatLifecycleToken(data?.message?.privateChatLifecycle))) {
        void chat.refreshLifecycle(); throw new Error('The reply confirmation changed. Refresh messages before sending again.');
      }
      return data;
    },
    onSuccess: (data, variables) => {
      const reply = data?.message || {};
      if (!chat.receiveReply(variables.chatRequest, reply, variables.message)) return;
      const failed = reply.deliveryStatus === 'failed';
      // The same words as the bubble: a signed-out student gets it on signing in.
      const waitingFor = monitoringDisplaysByStudent.get(variables.studentId)?.kind === 'signed_out'
        ? chatNameById.get(variables.studentId) || 'the student'
        : null;
      toast({
        title: failed ? "Message not delivered" : "Message sent",
        description: failed
          ? (reply.errorMessage || "No student device was available.")
          : waitingFor ? `It waits until ${waitingFor} signs in.` : "Waiting for the device to confirm.",
        variant: failed ? "destructive" : undefined,
      });
    },
    onError: (error, variables) => {
      // Refresh the authoritative conversation token, but never retry the write.
      if (privateChatLifecycleError(error)) void chat.refreshLifecycle();
      // The composer keeps the draft; the toast says why in plain words.
      if (chat.isCurrentReply(variables.chatRequest)) {
        toast({ variant: "destructive", title: "Message not sent", description: describeChatReplyError(error, chatNameById.get(variables.studentId)) });
      }
    },
    onSettled: (_data, _error, variables) => { chat.finishReply(variables.chatRequest); },
  });

  const sendMessageMutation = useMutation({
    mutationFn: async ({ message, recipients }) => postClassroomCommand('teacher-message', { message }, snapshotRecipientOptions(recipients)),
    onSuccess: (data, variables) => {
      toast(recipientDeliveryToast(data.deliveryFeedback, variables.recipients));
      setShowSendMessageDialog(false); setSendMessageText(""); clearRecipientSnapshot('message');
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return; toast({ variant: "destructive", title: "Error", description: error.message }); },
    onSettled: () => { releaseRecipientSend('message'); },
  });

  const signOutStudentsMutation = useMutation({
    mutationFn: async () => {
      const studentIds = selectedSignOutStudents.map((student) => student.studentId);
      if (studentIds.length === 0) {
        throw new Error("Select at least one student to sign out.");
      }
      return postClassroomCommand('student-sign-out', studentSignOutCommandPayload(), { studentIds });
    },
    onSuccess: (data) => {
      const signedOutStudentIds = completedStudentIdsFromCommand(data);
      for (const studentId of signedOutStudentIds) {
        webrtc.stopLiveView(studentId);
      }
      queryClient.setQueryData(aggregatedStudentsQueryKey, (old) =>
        Array.isArray(old)
          ? old.map((student) => (
            signedOutStudentIds.has(student.studentId)
              ? {
                ...student,
                status: 'offline',
                loginState: 'not_logged_in',
                isLoggedIn: false,
                activeTabTitle: '',
                activeTabUrl: '',
                allOpenTabs: [],
                isSharing: false,
                cameraActive: false,
              }
              : student
          ))
          : old
      );
      queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
      setShowSignOutDialog(false);
      clearSelection();
      toast(data.deliveryFeedback);
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return;
      toast({ variant: "destructive", title: "Could Not Sign Out Students", description: error.message });
    },
  });

  const releaseScopeCurrent = variables => variables.scope === supervisionScopeRef.current
    && (!variables.roomReadScope || variables.roomReadScope.authorityKey === activityScopeRef.current);
  const releaseClaimMutation = useMutation({
    retry: false,
    mutationFn: async ({ students: rows, scope, roomReadScope }) => {
      if (scope !== supervisionScopeRef.current || (!roomWorkspace && studentViewRef.current !== 'claimed')) throw new Error('The room view changed. Refresh before releasing students.');
      if (roomReadScope && roomReadScope.authorityKey !== activityScopeRef.current) throw new Error('The room assignment changed. Refresh before releasing students.');
      const requests = new Map();
      for (const row of rows) {
        const current = (roomWorkspace ? students : claimedPickupStudents).find(student => student.studentId === row.studentId);
        const releaseContextId = roomWorkspace ? scheduledSupervisionId : row.contextId;
        const releaseRevision = roomWorkspace ? contextAuthorityRevision : row.contextAuthorityRevision;
        if (!current || (roomWorkspace ? effectiveAuthorityRef.current?.supervisionContextId !== releaseContextId
          || String(contextAuthorityRevisionRef.current) !== String(releaseRevision)
          : current.contextId !== releaseContextId || String(current.contextAuthorityRevision) !== String(releaseRevision))) {
          throw new Error('Student supervision changed. Refresh before releasing students.');
        }
        const entry = requests.get(releaseContextId) || { revision: releaseRevision, studentIds: [] };
        entry.studentIds.push(row.studentId);
        requests.set(releaseContextId, entry);
      }
      if (!requests.size) throw new Error('No claimed students selected.');
      const results = await Promise.allSettled([...requests].map(([id, entry]) => apiRequest('POST', `/coverage/contexts/${encodeURIComponent(id)}/release`, {
        studentIds: entry.studentIds, releaseReason: 'returned_to_class',
      }, { headers: activityRequestHeaders(activeSchoolId, entry.revision) })));
      const failed = results.filter(result => result.status === 'rejected');
      if (failed.length) throw new Error(`${results.length - failed.length} supervision groups released; ${failed.length} could not be released. Refresh before retrying.`);
    },
    // Only the released students lose their ticks. If that ends a supervision
    // group, the groups-changed effect records the rest as a lost selection.
    onSuccess: (_data, variables) => { if (releaseScopeCurrent(variables)) {
      const releasedIds = new Set(variables.students.map((student) => student.studentId));
      if (variables.roomReadScope) queryClient.setQueryData(variables.roomReadScope.queryKey, rows => Array.isArray(rows) ? rows.filter(student => !releasedIds.has(student.studentId)) : rows);
      deselectStudents([...releasedIds]);
      toast({ title: 'Students released', description: 'Students follow their current scheduled assignments.' });
    } },
    onError: (error, variables) => { if (releaseScopeCurrent(variables)) toast({ variant: 'destructive', title: 'Could not release all students', description: error.response?.data?.error || error.message }); },
    onSettled: (_data, _error, variables) => {
      if (variables.roomReadScope) void queryClient.invalidateQueries({ queryKey: variables.roomReadScope.queryKey, exact: true,
        refetchType: releaseScopeCurrent(variables) ? 'active' : 'none' });
      if (!releaseScopeCurrent(variables)) return;
      // Revoke only the possibly released targets. Remaining exact-bound
      // students retain their previews while the shared read queue reconciles.
      void purgeStudentTileCaches(queryClient, variables.students.map(student => student.studentId), { refetch: false });
      void queryClient.invalidateQueries({ queryKey: claimedStudentsQueryKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: summaryQueryKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: ['/api/coverage/available-students'] });
      void refreshDashboardActivity({ cancelRefetch: true });
    },
  });
  const releasePickupStudents = rows => releaseClaimMutation.mutate({ students: rows, scope: classReaderKey,
    roomReadScope: roomWorkspace ? { queryKey: [...aggregatedStudentsQueryKey], authorityKey: activityScopeKey } : null });

  const endTestingMutation = useMutation({
    retry: false,
    mutationFn: async (target) => {
      if (target.scope !== supervisionScopeRef.current
        || target.contextType === 'temporary_room' && target.dialogScopeKey !== roomDialogScopeRef.current
        || target.contextId !== effectiveAuthorityRef.current?.supervisionContextId) {
        throw new Error('This supervision assignment changed. Close the confirmation and refresh.');
      }
      return apiRequest('POST', `/coverage/contexts/${encodeURIComponent(target.contextId)}/release`,
        activityEndRequest(target, students.map(student => student.studentId)),
        { headers: activityRequestHeaders(target.schoolId, target.contextAuthorityRevision) });
    },
    onSuccess: (_data, target) => {
      if (target.scope !== supervisionScopeRef.current
        || target.contextType === 'temporary_room' && target.dialogScopeKey !== roomDialogScopeRef.current) return;
      setEndTestingTarget(null);
      void refreshDashboardActivity({ cancelRefetch: true });
      void queryClient.invalidateQueries({ queryKey: summaryQueryKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
      toast({ title: `${activityPurposeLabel(target)} ended`, description: 'Students follow their current scheduled assignments.' });
    },
    onError: (error, target) => {
      if (target.scope === supervisionScopeRef.current
        && (target.contextType !== 'temporary_room' || target.dialogScopeKey === roomDialogScopeRef.current)) toast({ variant: 'destructive', title: 'Could not end supervision', description: error.message });
    },
    onSettled: () => { endTestingBusyRef.current = false; },
  });

  const handleSendMessage = (event) => {
    if (sendMessageMutation.isPending || recipientSendBusyRef.current === 'message') return;
    const message = sendMessageText.trim();
    if (!message) { toast({ variant: "destructive", title: "Empty Message", description: "Please enter a message" }); return; }
    const recipients = takeSnapshotRecipients('message', 'teacher-message', { message }, { repeatGesture: event?.detail > 1 });
    if (!recipients) return;
    recipientSendBusyRef.current = 'message';
    sendMessageMutation.mutate({ message, recipients });
  };

  // Read receipts are teacher-side only. They are batched so a burst of
  // arrivals in an open thread costs one request, and a failure only means
  // another tab will not see the read state until its own re-read.
  const pendingReadReceiptsRef = useRef({ ids: new Set(), timer: null });
  const flushReadReceipts = useCallback(() => {
    const pending = pendingReadReceiptsRef.current;
    pending.timer = null;
    const messageIds = [...pending.ids];
    pending.ids.clear();
    if (messageIds.length === 0 || !effectiveAuthorityRef.current) return;
    requestActivityApi('POST', '/teacher/messages/read', { ...activityLegacyBody(effectiveAuthorityRef.current), messageIds })
      .then((data) => { if (Array.isArray(data?.updatedIds)) chat.receiveReadReceipt(data.updatedIds, data.readAt); })
      .catch(() => { /* best effort; history re-reads carry the server state */ });
  }, [chat, requestActivityApi]);
  const queueReadReceipts = useCallback((messageIds) => {
    if (!messageIds?.length) return;
    const pending = pendingReadReceiptsRef.current;
    for (const id of messageIds) pending.ids.add(id);
    if (!pending.timer) pending.timer = setTimeout(flushReadReceipts, 300);
  }, [flushReadReceipts]);
  useEffect(() => () => { if (pendingReadReceiptsRef.current.timer) clearTimeout(pendingReadReceiptsRef.current.timer); }, []);
  const markChatThreadRead = useCallback((studentId) => {
    queueReadReceipts(chat.markThreadRead(studentId));
  }, [chat, queueReadReceipts]);

  // Clearing hides the thread on this dashboard only; the student keeps their
  // copy. Ending also tells the device the chat is over (it clears its thread).
  // A cleared or ended thread is no longer on screen, so it must also stop
  // being the selected one: a later message from that student is new again.
  const dropChatSelection = (studentId) => {
    setChatView((current) => (current.studentId === studentId ? { ...current, studentId: null } : current));
  };
  const clearChatThread = (studentId) => {
    if (chat.closeThread(studentId)) dropChatSelection(studentId);
  };
  const endChat = async (studentId) => {
    const request = chat.beginEnd(studentId);
    if (!request) { toast({ variant: 'destructive', title: 'Chat not ended', description: 'Refresh messages before ending this chat.' }); return; }
    try {
      const data = await apiRequest('POST', '/teacher/close-chat', { ...activityLegacyBody(request.authority), studentId,
        ...(request.expectedPrivateChatLifecycle ? { expectedPrivateChatLifecycle: request.expectedPrivateChatLifecycle } : {}) },
        { headers: activityRequestHeaders(request.schoolId, request.contextAuthorityRevision) });
      if (data?.ok !== true || (request.expectedPrivateChatLifecycle && !privateChatLifecycleToken(data.privateChatLifecycle))) throw new Error('Chat ending could not be confirmed. Refresh messages before trying again.');
      if (!chat.finishEnd(request, data)) return;
      if (!request.expectedPrivateChatLifecycle && chat.closeThread(studentId)) dropChatSelection(studentId);
      toast({ title: 'Chat ended', description: 'Pending private replies expired. Chat history is retained.' });
      void chat.refreshLifecycle();
    } catch (error) {
      if (!chat.finishEnd(request)) return;
      if (privateChatLifecycleError(error)) void chat.refreshLifecycle();
      toast({ variant: 'destructive', title: 'Chat not ended', description: describeChatReplyError(error, chatNameById.get(studentId)) });
    }
  };
  const replyToStudent = (studentId, message) => {
    const chatRequest = chat.beginReply(studentId);
    if (!chatRequest) {
      // Never fail silently: the composer keeps the draft, and this says why.
      toast({ variant: "destructive", title: "Message not sent", description: chat.replyUnavailableReason(studentId) || "Messages aren’t available in this class right now. Refresh the page and try again." });
      return Promise.reject(new Error('This class chat is no longer available.'));
    }
    return replyToMessageMutation.mutateAsync({ sessionId: effectiveActivity?.id, studentId, message, chatRequest });
  };

  const toggleHandRaisingMutation = useMutation({
    mutationFn: async (enabled) => {
      if (!dashboardCapabilities.canChangeFabSettings || !effectiveActivity?.id) throw new Error('Session settings are available only for your active class.');
      return requestActivityApi(scheduledSupervisionId ? 'PATCH' : 'PUT', activityParentPath(effectiveAuthority, 'settings'), sessionFabSettingsPayload(
        sessionFabState,
        { raiseHandEnabled: enabled },
      ), { headers: { 'X-School-Id': activeSchoolId } });
    },
    onSuccess: (data) => {
      const nextState = normalizeSessionFabState(data?.settings || data?.state, effectiveAuthorityRef.current);
      if (nextState) setSessionFabState(nextState);
      queryClient.invalidateQueries({ queryKey: ['/api/settings'] });
      const enabled = nextState?.handRaisingEnabled === true;
      toast({ title: enabled ? "Hand Raising Enabled" : "Hand Raising Disabled", description: enabled ? "Students can now raise their hands" : "Students cannot raise their hands" });
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return;
      const current = error?.response?.data?.current || error?.data?.current;
      const nextState = normalizeSessionFabState(current, effectiveAuthorityRef.current);
      if (nextState) setSessionFabState(nextState);
      queryClient.invalidateQueries({ queryKey: ['/api/settings'] });
      toast({ variant: "destructive", title: "Error", description: error.message });
    },
  });

  const toggleChatPauseMutation = useMutation({
    mutationFn: async (paused) => {
      if (!dashboardCapabilities.canChangeFabSettings || !effectiveActivity?.id) throw new Error('Session settings are available only for your active class.');
      return requestActivityApi(scheduledSupervisionId ? 'PATCH' : 'PUT', activityParentPath(effectiveAuthority, 'settings'), sessionFabSettingsPayload(
        sessionFabState,
        { chatPaused: paused },
      ), { headers: { 'X-School-Id': activeSchoolId } });
    },
    onSuccess: (data) => {
      const nextState = normalizeSessionFabState(mergeFabSettingsResponse(data), effectiveAuthorityRef.current);
      if (nextState) setSessionFabState(nextState);
      queryClient.invalidateQueries({ queryKey: ['/api/settings'] });
      const paused = nextState?.messagesPaused === true;
      toast({ title: paused ? "Messages Paused" : "Messages Resumed", description: paused ? "Students cannot send messages until you resume" : "Students can send messages again" });
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return;
      const current = error?.response?.data?.current || error?.data?.current;
      const nextState = normalizeSessionFabState(current, effectiveAuthorityRef.current);
      if (nextState) setSessionFabState(nextState);
      queryClient.invalidateQueries({ queryKey: ['/api/settings'] });
      toast({ variant: "destructive", title: "Error", description: error.message });
    },
  });

  const toggleStudentMessagingMutation = useMutation({
    mutationFn: async (enabled) => {
      if (!dashboardCapabilities.canChangeFabSettings || !effectiveActivity?.id) throw new Error('Session settings are available only for your active class.');
      return requestActivityApi(scheduledSupervisionId ? 'PATCH' : 'PUT', activityParentPath(effectiveAuthority, 'settings'), sessionFabSettingsPayload(
        sessionFabState,
        { chatEnabled: enabled },
      ), { headers: { 'X-School-Id': activeSchoolId } });
    },
    onSuccess: (data) => {
      const nextState = normalizeSessionFabState(mergeFabSettingsResponse(data), effectiveAuthorityRef.current);
      if (nextState) setSessionFabState(nextState);
      queryClient.invalidateQueries({ queryKey: ['/api/settings'] });
      const enabled = nextState?.messagingEnabled === true;
      // The class switch alone cannot open a chat the school keeps off.
      toast(enabled && !schoolMessagingEnabled
        ? { title: "Class Messaging Enabled", description: "Students still see no chat while messaging is turned off for your school." }
        : { title: enabled ? "Student Messaging Enabled" : "Student Messaging Disabled", description: enabled ? "Students can now send messages" : "Students cannot send messages" });
    },
    onError: (error) => {
      if (error?.name === 'AbortError') return;
      const current = error?.response?.data?.current || error?.data?.current;
      const nextState = normalizeSessionFabState(current, effectiveAuthorityRef.current);
      if (nextState) setSessionFabState(nextState);
      queryClient.invalidateQueries({ queryKey: ['/api/settings'] });
      toast({ variant: "destructive", title: "Error", description: error.message });
    },
  });

  // Poll result reads start only after the device-reported ACK activates the
  // poll. Clearing activePoll on an acknowledged close tears the interval down.
  useEffect(() => {
    const pollId = activePoll?.id;
    if (!pollId) return undefined;
    let cancelled = false;

    const fetchPollResults = async () => {
      try {
        const data = await requestActivityApi('GET', `/polls/${pollId}/results`);
        if (cancelled) return;
        setPollResults(data.results || []);
        setPollTotalResponses(data.totalResponses || 0);
      } catch (err) {
        if (!cancelled) console.error('Error fetching poll results:', err);
      }
    };

    void fetchPollResults();
    const interval = setInterval(fetchPollResults, 2000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [activePoll?.id, requestActivityApi]);

  const handleCreatePoll = (event) => {
    if (pollMutation.isPending || recipientSendBusyRef.current === 'poll') return;
    const validOptions = pollOptions.filter(opt => opt.trim() !== '');
    if (!pollQuestion.trim()) { toast({ variant: "destructive", title: "Invalid Poll", description: "Please enter a question" }); return; }
    if (validOptions.length < 2) { toast({ variant: "destructive", title: "Invalid Poll", description: "Please enter at least 2 options" }); return; }
    const recipients = takeSnapshotRecipients('poll', 'poll', { action: 'start', question: pollQuestion.trim(), options: validOptions }, { repeatGesture: event?.detail > 1 });
    if (!recipients) return;
    recipientSendBusyRef.current = 'poll';
    pollMutation.mutate({ question: pollQuestion.trim(), options: validOptions, recipients });
  };

  const handleClosePoll = () => {
    if (!activePoll) return;
    closePollMutation.mutate({ pollId: activePoll.id });
  };

  const timerDeliveryPending = transientPendingControls.timer;
  const pollDeliveryPending = transientPendingControls.poll;

  const addPollOption = () => { if (pollOptions.length < 5) setPollOptions([...pollOptions, ""]); };
  const removePollOption = (index) => { if (pollOptions.length > 2) setPollOptions(pollOptions.filter((_, i) => i !== index)); };
  const updatePollOption = (index, value) => { const newOptions = [...pollOptions]; newOptions[index] = value; setPollOptions(newOptions); };

  const monitoringTransportUnavailable = studentsQueryError && !sessionRealtimeHealthy;
  const connectionPresentation = awaitingLiveSupervision
    ? { label: 'Awaiting teacher', tone: 'neutral' }
    : !effectiveActivityId
    ? monitoringTransportUnavailable
      ? { label: 'Monitoring updates unavailable', tone: 'unavailable' }
      : { label: 'Refreshing', tone: 'neutral' }
    : connectionPhase === 'offline'
      ? { label: 'Offline', tone: 'unavailable' }
      : connectionPhase === 'denied'
      ? { label: 'Monitoring access unavailable', tone: 'unavailable' }
      : sessionRealtimeHealthy
      ? { label: 'Live updates', tone: 'live' }
      : monitoringTransportUnavailable
        ? { label: 'Monitoring updates unavailable', tone: 'unavailable' }
        : sessionSubscriptionState.status === 'pending'
          ? { label: 'Syncing', tone: 'syncing' }
          : { label: 'Using server refresh', tone: 'syncing' };
  const connectionToneClasses = connectionPresentation.tone === 'live'
    ? 'bg-green-500/15 border border-green-500/30 text-chrome-fg'
    : connectionPresentation.tone === 'unavailable'
      ? 'bg-amber-500/15 border border-amber-500/30 text-chrome-fg'
      : connectionPresentation.tone === 'syncing'
        ? 'bg-amber-400/15 border border-amber-400/30 text-chrome-fg'
        : 'bg-slate-600/30 border border-slate-500/30 text-chrome-fg';
  const connectionDotClasses = connectionPresentation.tone === 'live'
    ? 'bg-green-400 animate-pulse'
    : connectionPresentation.tone === 'unavailable' || connectionPresentation.tone === 'syncing'
      ? 'bg-amber-400'
      : 'bg-slate-400';

  const hasObservedSelection = isAdmin && Boolean(adminObservedSessionId);
  const headerOwnClassName = activeSession?.classNameSnapshot
    || groups.find(group => group.id === activeSession?.groupId)?.name
    || adminTeachingGroups.find(group => group.id === activeSession?.groupId)?.name
    || activeSession?.groupName || 'Active Class';
  const headerAssignment = retainedObservedSession || scheduledAssignment;
  const headerPending = scheduledClassEnabled && !roomWorkspace && scheduledActivity?.pending;
  const headerLoading = scheduledClassEnabled && dashboardActivityLoading && !headerAssignment && !activeSession;
  const headerTeaching = Boolean(activeSession && !scheduledSupervisionId && !hasObservedSelection);
  const headerAssignmentMatchesOwn = scheduledAssignment?.authority?.teachingSessionId === activeSession?.id;
  const headerOtherAssignment = headerTeaching && scheduledAssignment && !headerAssignmentMatchesOwn ? scheduledAssignment : null;
  const headerTitle = hasObservedSelection
    ? retainedObservedSession ? activityTitle(retainedObservedSession) : 'Observed activity unavailable'
    : headerTeaching ? activityTitle({ ...activeSession, name: headerOwnClassName })
      : !headerAssignment && dashboardActivityError ? 'Class assignment unavailable'
        : headerPending ? 'Updating class'
        : headerLoading ? 'Loading class…'
          : scheduledAssignment ? activityTitle(scheduledAssignment)
            : nextScheduledActivity?.status === 'waiting' ? 'Awaiting live supervision' : 'No class active';
  const headerState = hasObservedSelection ? 'Read only'
    : headerTeaching ? 'Teaching'
      : awaitingLiveSupervision ? 'Awaiting live supervision' : null;
  const headerDeadline = headerTeaching
    ? activeSession.manualExpiresAt || (headerAssignmentMatchesOwn ? scheduledAssignment?.endsAt : null)
    : headerAssignment?.endsAt;
  const headerAutomatic = !hasObservedSelection && (headerTeaching ? activeSessionIsScheduled
    : headerAssignment?.source === 'scheduled_class');
  const headerNextAutomatic = nextScheduledActivity?.source === 'scheduled_class';
  const headerManualToday = headerTeaching && manualTodayQuery.data?.classes?.some(row => row.id === activeSession.groupId && row.isManualToday);
  const headerEndLabel = headerTeaching && activeSessionIsScheduled ? activeSessionScheduledEnd
    : headerDeadline ? formatHeaderMeetingTime(headerDeadline, headerTimeZone, freshnessNowMs) : null;
  const showHeaderConnection = connectionPresentation.label !== 'Refreshing' && connectionPresentation.label !== 'Awaiting teacher';
  const canShowClassPicker = (isTeacher || isAdmin) && !scheduledSupervisionId && !hasObservedSelection;
  const canHeaderResync = (isTeacher || isAdmin) && activeSession && !activeSessionIsScheduled && !scheduledSupervisionId && !hasObservedSelection;
  const canHeaderPastSessions = isTeacher && !scheduledSupervisionId;
  const showObservePicker = isAdmin && (observableActivities.length > 0 || hasObservedSelection);
  const headerExtensionWarning = Boolean(scheduledSupervisionId && students.some(student => student.isLoggedIn && !scheduledClientSupported(student)));
  const headerTimingNotice = classStartTimingNotice?.scope === classReaderKey;
  const headerNotices = hasObservedSelection || dashboardActivityError || headerExtensionWarning || headerTimingNotice
    || isTeacher && todayScheduleChanges.length > 0;

  return (
    <DashboardThemeContext.Provider value={dashboardTheme.active}>
    <div className="min-h-screen" data-theme={dashboardTheme.active?.id} data-theme-ornament={dashboardTheme.active?.ornament} data-theme-clearance={dashboardTheme.active?.clearance}
      data-image-fit={dashboardTheme.active?.fit}
      style={dashboardTheme.active ? { '--page-image': `url("${dashboardTheme.active.artwork}")` } : undefined}>
      <DashboardThemeNotice theme={dashboardTheme} schoolId={activeSchoolId} viewerId={currentUser?.id} />
      {/* One observation lease per claimed supervision group. Rendered rather
          than looped in a hook, because a hook cannot be called in a map. */}
      {claimedPreviewContexts.map(context => (
        <ClaimedContextLease
          key={context.id}
          context={context}
          schoolId={activeSchoolId}
          eligible={true}
          scope={observationScope}
          authorityKey={`${classReaderKey}:${context.id}:${context.contextAuthorityRevision}`}
          retryEpoch={readRetryEpoch}
          onStatus={recordClaimedLeaseStatus}
          onDenied={refreshDeniedClaimedPreview}
        />
      ))}
      {/* Navigation and the complete class/activity bar share one sticky boundary. */}
      <DashboardHeader
        brand={<>
          <svg width="40" height="40" viewBox="0 0 48 48" fill="none" className="rounded-xl shadow-lg" aria-hidden="true">
            <rect width="48" height="48" rx="12" fill="var(--brand)" />
            <path d="M12 24L36 14L30 36L24 28L36 14" stroke="var(--brand-fg)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M24 28L26 34" stroke="var(--brand-fg)" strokeWidth="2.5" strokeLinecap="round" />
          </svg>
          <div className="min-w-0">
            <h1 className="brand-wordmark text-lg leading-6 font-bold text-chrome-fg tracking-tight truncate">ClassPilot</h1>
            <p className="text-xs leading-4 text-chrome-muted truncate" title={currentUser?.schoolName || (isAdmin ? 'Admin Dashboard' : 'Teacher Dashboard')}>
              {currentUser?.schoolName || (isAdmin ? 'Admin Dashboard' : 'Teacher Dashboard')}
            </p>
          </div>
        </>}
        navigation={<>
          {(isTeacher || isAdmin) ? <Link to="/classpilot/my-settings" data-testid="button-my-settings"><User className="h-4 w-4" aria-hidden="true" />Teaching tools</Link> : null}
          {isAdmin ? <Link to="/classpilot/admin" data-testid="button-admin"><Shield className="h-4 w-4" aria-hidden="true" />Admin Panel</Link> : null}
        </>}
        account={<DashboardAccountMenu key={classReaderKey} user={currentUser} onSignOut={requestLogout} pending={logoutPending} />}
      >
        <DashboardActivityBar bannerRef={activityBannerRef} title={headerTitle} state={headerState}
          details={<>
            {headerAutomatic || headerManualToday || headerEndLabel ? <p data-testid={headerAutomatic ? (isAdmin ? 'badge-admin-automatic-session' : 'badge-automatic-session') : undefined}>
              {headerAutomatic ? 'Automatic' : headerManualToday ? 'Manual today' : ''}{(headerAutomatic || headerManualToday) && headerEndLabel ? ' · ' : ''}{headerEndLabel ? `Ends ${headerEndLabel}` : ''}
            </p> : null}
            {headerOtherAssignment ? <p>Scheduled: {headerOtherAssignment.name}{headerOtherAssignment.supervisionStatus === 'awaiting_teacher' ? ' · Awaiting live supervision' : ''}</p> : null}
            {!hasObservedSelection && nextActivityLabel ? <p data-testid="badge-next-activity">Next: {nextActivityLabel}{headerNextAutomatic ? ' · Automatic' : ''}</p> : null}
          </>}
          status={showHeaderConnection ? <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium ${connectionToneClasses}`} data-testid="badge-connection-status">
            <span className={`h-2 w-2 rounded-full ${connectionDotClasses}`} aria-hidden="true" />{connectionPresentation.label}
          </div> : null}
          controls={<>
            {canShowClassPicker ? <ClassStartControls admin={isAdmin} groups={isAdmin ? adminTeachingGroups : groups}
              selectedId={isAdmin ? adminStartGroupId : startGroupId} onSelect={isAdmin ? setAdminStartGroupId : setStartGroupId}
              activeSession={activeSession} onStart={group => beginClassStart(group)}
              disabled={dashboardCapabilities.observedOtherClass || isAdmin && adminTeachingGroupsLoading} pending={startSessionMutation.isPending} /> : null}
            {headerTeaching ? <button type="button" onClick={() => setEndClassTarget(activeSession)}
              disabled={endSessionMutation.isPending || isAdmin && dashboardCapabilities.observedOtherClass}
              className="border border-red-700 bg-red-700 text-white hover:bg-red-800 disabled:opacity-50"
              data-testid={isAdmin ? 'button-admin-end-session' : 'button-end-session'}>End Class</button> : null}
            {scheduledSupervisionId && studentView === 'class' && !hasObservedSelection ? <Button variant="outline"
              disabled={endTestingMutation.isPending || roomWorkspace && (classStudentTargetsUnavailable || students.length === 0)}
              onClick={() => setEndTestingTarget({ contextId: scheduledSupervisionId, name: effectiveActivity.name,
                schoolId: activeSchoolId, scope: classReaderKey, contextAuthorityRevision, contextType: effectiveActivity.contextType, purpose: activityPurpose(effectiveActivity),
                ...(roomWorkspace ? { dialogScopeKey: roomDialogScopeKey, expectedStudentIds: students.map(student => student.studentId) } : {}) })}>{activityEndLabel(effectiveActivity)}</Button> : null}
            {hasObservedSelection ? <Button variant="outline" data-testid="button-stop-observing" onClick={() => {
              setAdminObservedSessionId(null); setStudentView('class');
            }}>Stop observing</Button> : studentView !== 'class' ? <Button variant="outline" onClick={() => {
              setAdminObservedSessionId(null); setStudentView('class');
            }}>View current class</Button> : null}
            {canHeaderPastSessions || canHeaderResync ? <DashboardClassActions key={classReaderKey} admin={isAdmin}
              onPastSessions={canHeaderPastSessions ? () => setShowPastSessions(true) : undefined}
              onResync={canHeaderResync ? () => resyncSessionMutation.mutate({ sessionId: activeSession.id }) : undefined}
              resyncDisabled={dashboardCapabilities.observedOtherClass || resyncSessionMutation.isPending} /> : null}
            {currentUser?.impersonating ? <Button variant="destructive" size="sm" onClick={() => stopImpersonateMutation.mutate()} disabled={stopImpersonateMutation.isPending} data-testid="button-stop-impersonating"><UserCog className="mr-2 h-4 w-4" aria-hidden="true" />Stop Impersonating</Button> : null}
          </>}
          observer={isAdmin && (showObservePicker || observableActivitiesPending || observableActivitiesError) ? <div className="dashboard-activity-observe">
            {showObservePicker ? <><Eye className="h-4 w-4 shrink-0" aria-hidden="true" /><select value={adminObservedSessionId || ''} onChange={handleAdminObservedSessionChange}
              aria-label="Observe active ClassPilot activity" data-testid="select-admin-observe">
              <option value="">{hasObservedSelection ? 'Stop observing' : 'Observe activity'}</option>
              {hasObservedSelection && !observedSession ? <option value={adminObservedSessionId}>Activity unavailable</option> : null}
              {observableActivities.map(activity => <option key={activity.id} value={activity.id}>
                {activityPurpose(activity) === 'claim' ? 'Claimed students' : `${activityPurposeLabel(activity)}: ${activity.name}`}{activity.owner?.name ? ` - ${activity.owner.name}` : ''}
              </option>)}
            </select></> : null}
            {observableActivitiesError ? <><span role="alert">Activities could not refresh.</span><Button variant="outline" size="sm" disabled={observableActivitiesRefreshing} onClick={() => void refreshObservableActivities()}>Retry activities</Button></>
              : !showObservePicker && observableActivitiesPending ? <span role="status">Loading activities…</span> : null}
          </div> : null}
          notices={headerNotices ? <>
            {dashboardActivityError && !hasObservedSelection ? <div role="alert"><p>Class assignment could not refresh.</p><Button variant="outline" size="sm" disabled={dashboardActivityRefreshing} onClick={() => void refreshDashboardActivity({ cancelRefetch: true })}>Retry class assignment</Button></div> : null}
            {hasObservedSelection ? <div data-testid="observe-read-only-banner">
              <p className="font-semibold">Observe mode is read-only</p>
              <p>Screen previews and activity can be reviewed. Student controls and Class tools are disabled while observing. Observe does not start or take control of the class.</p>
              {retainedObservedSession?.observationUnavailable ? <p>Activity unavailable. Choose another activity or stop observing.</p> : null}
              {retainedObservedSession?.supervisionStatus === 'awaiting_teacher' ? <p data-testid="observe-awaiting-teacher">The teacher has not started live supervision. You can still review screen previews and activity.</p> : null}
            </div> : null}
            {headerExtensionWarning ? <p className="text-chrome-fg">Extension update required for full classroom tools on some student Chromebooks.</p> : null}
            {headerTimingNotice ? <div role="status" data-testid="class-start-timing-notice">
              {classStartTimingNotice.name} is outside its available class time. Make period changes in Teaching tools.{' '}
              <Link className="font-medium underline" to={`/classpilot/my-settings/today?selectedGroupId=${encodeURIComponent(classStartTimingNotice.groupId)}`}>Open Today’s schedule</Link>
            </div> : null}
            {isTeacher && todayScheduleChanges.length > 0 ? <Link className="inline-flex flex-wrap items-center gap-2 text-sm underline" to="/classpilot/my-settings/schedule-changes" data-testid="today-schedule-change-indicator">
              <Calendar className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span>Schedule changed today · {scheduleClassName(todayScheduleChanges[0])} {formatScheduleWindow(effectiveWindow(todayScheduleChanges[0]))}{todayScheduleChanges.length > 1 ? ` · +${todayScheduleChanges.length - 1} more` : ''}</span><span>View</span>
            </Link> : null}
          </> : null}
        />
      </DashboardHeader>

      {classStartReview?.scope === classReaderKey ? <ClassStartReviewDialog key={`${roomDialogScopeKey}:${classStartReview.groupId}`} review={classStartReview}
        returnFocusRef={classStartTriggerRef}
        currentSessionId={activeSession?.id || null} targetAvailable={[...groups, ...adminTeachingGroups].some(group => group.id === classStartReview.groupId)}
        pending={startSessionMutation.isPending} onClose={() => setClassStartReview(null)}
        onRefresh={() => { const group = [...groups, ...adminTeachingGroups].find(row => row.id === classStartReview.groupId); if (group) setClassStartReview(makeClassStartReview(group)); }}
        onConfirm={() => startSessionMutation.mutate({ groupId: classStartReview.groupId, expectedActiveSessionId: classStartReview.expectedActiveSessionId,
          ...(classStartReview.overlap ? { acknowledgeOverlap: true } : {}),
        })} /> : null}

      {/* Sidebar + Main Content */}
      <ClassPilotSidebar isOpen={sidebarOpen} onToggle={handleSidebarToggle} />
      <main className={showSidebar ? 'lg:ml-80' : ''}>
        <div className="max-w-screen-2xl mx-auto px-6 py-8">
        <SchoolDayClosureNotice product="classpilot" />
        {/* Remote Control Toolbar */}
        {(isAdmin || isTeacher) && (
          <RemoteControlToolbar
            selectedStudentIds={selectedStudentIds}
            onToggleStudent={toggleStudentSelection}
            onClearSelection={clearSelection}
            userRole={isAdmin ? 'admin' : 'teacher'}
            schoolId={activeSchoolId} contextAuthorityRevision={contextAuthorityRevision}
            viewerId={currentUser?.id}
            coverageCount={activeCoverageCount}
            availableCount={availableSupervisionStudentCount}
            claimedCount={roomActivity?.studentCount ?? ownSupervisionStudentCount}
            pickupView={selectedStudentView}
            showCoverageRail={!dashboardCapabilities.observedOtherClass}
            onPickupViewChange={dashboardCapabilities.observedOtherClass ? undefined : handleStudentViewChange}
            onOpenCoverage={!dashboardCapabilities.observedOtherClass ? () => navigate("/classpilot/coverage?tab=live") : undefined}
            canReroute={(roomWorkspace || dashboardCapabilities.ownedClassSession || isAdmin && dashboardCapabilities.scheduledSupervision) && !nonRestrictionSelectionActive}
            rerouteTargetCount={roomWorkspace ? roomRerouteStudents.length : undefined}
            onReroute={(roomWorkspace || dashboardCapabilities.ownedClassSession || isAdmin && dashboardCapabilities.scheduledSupervision) && !nonRestrictionSelectionActive ? () => setShowRerouteDialog({
              scopeKey: roomDialogScopeKey, authorityKey: activityScopeKey,
              students: [...(roomWorkspace ? roomRerouteStudents : selectedStudentRoster.filter(student => selectedStudentIds.has(student.studentId)))],
            }) : undefined}
            canViewHistoricalTelemetry={isAdmin || isTeacher}
          />
        )}

        {automaticallyShowingSupervision ? (
          <div ref={supervisionNoticeRef} tabIndex={-1} className="mb-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100" role="status" data-testid="assigned-testing-notice">
            <p className="font-semibold" data-testid="assigned-supervision-notice">Supervising: {displaySupervisionContexts.map(context => `${context.name} — ends ${new Date(context.endsAt).toLocaleTimeString([], {
              hour: 'numeric', minute: '2-digit', timeZone: school?.schoolTimezone || school?.timezone || 'America/New_York',
            })}`).join('; ')}</p>
            <p className="mt-1" data-testid="supervised-student-counts">{claimedStudentsLoading || claimedStudentsQueryError
              ? 'Student counts are unavailable while the roster loads.'
              : `${claimedPickupStudents.length} supervised · ${claimedPickupStudents.filter(student => ['online', 'idle'].includes(deriveStudentMonitoringDisplay(student, freshnessNowMs).kind)).length} online`} · {school?.schoolTimezone || school?.timezone || 'America/New_York'}</p>
            <p className="mt-1">Showing your supervised students, including those offline. When supervision ends, Class follows your applied schedule. You can switch views at any time.</p>
            {supervisionSummaryError ? <div className="mt-2" role="alert">
              <p>{pendingSupervisionConfirmation ? 'Supervision started; students could not load.' : 'Supervision status could not refresh.'}</p>
              <Button variant="outline" size="sm" className="mt-2" disabled={supervisionSummaryRefreshing} onClick={() => {
                void retrySupervisionSummary();
                void queryClient.invalidateQueries({ queryKey: claimedStudentsQueryKey, exact: true });
              }}>Retry supervision refresh</Button>
            </div> : null}
          </div>
        ) : ownSupervisionContexts.length > 0 ? (
          <div className="mb-6 flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 text-sm" role="status" data-testid="supervision-other-view-notice">
            <p>{ownSupervisionStudentCount === null ? 'Your supervision status needs a refresh.' : `You are supervising ${ownSupervisionStudentCount} students.`}</p>
            <Button variant="outline" size="sm" onClick={() => openOwnSupervision()}>View supervised students</Button>
          </div>
        ) : null}

        {supervisionSummaryError && !automaticallyShowingSupervision ? (
          <div className="mb-6 flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 text-sm" role="alert">
            <p>Supervision counts could not refresh.</p>
            <Button variant="outline" size="sm" disabled={supervisionSummaryRefreshing} onClick={() => void refreshSupervisionSummary()}>Retry supervision refresh</Button>
          </div>
        ) : null}

        {studentView === 'class' && effectiveActivityId ? (
          <p className="mb-4 text-xs text-muted-foreground" data-testid="screenshot-refresh-disclosure">
            {desktopSourcesEnabled
              ? 'Browser previews update automatically while this class is open. Select Desktop or View desktop to observe an available desktop source. Previews are recent screenshots, not live video.'
              : 'Screen previews update automatically while this class is open. They are recent screenshots, not live video.'}
          </p>
        ) : null}

        {/* Stats Cards */}
        {canShowStudentWorkspace && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
            <button
              type="button"
              onClick={() => setStudentStatusSort((current) => current === 'online' ? null : 'online')}
              aria-pressed={activeStudentStatusSort === 'online'}
              disabled={studentView === 'available' || (activeStudentStatusSort !== 'online' && (!classStudentCountsKnown || onlineCount === 0))}
              title={studentView === 'available' ? 'Sorting is available in Class and My room' : activeStudentStatusSort === 'online' ? 'Click again to restore normal order' : 'Show online students first'}
              data-testid="button-sort-online"
              className={`chrome-stat p-5 rounded-xl text-left bg-green-500/10 border border-green-500/20 dark:bg-green-500/10 dark:border-green-500/20 transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-default ${activeStudentStatusSort === 'online' ? 'ring-2 ring-green-500 bg-green-500/20 dark:bg-green-500/20' : 'enabled:cursor-pointer enabled:hover:bg-green-500/20'}`}
            >
              <div className="flex items-center gap-4">
                <div className="h-12 w-12 rounded-xl bg-green-500 flex items-center justify-center"><Users className="h-6 w-6 text-white" /></div>
                <div><p className="text-[28px] font-bold text-foreground" data-testid="text-online-count">{classStudentCountsKnown ? onlineCount : '—'}</p><p className="text-[13px] text-green-500 font-medium">{desktopSourcesEnabled ? 'Browser online' : 'Online Now'}</p></div>
              </div>
            </button>
            <div className="chrome-stat p-5 rounded-xl bg-amber-500/10 border border-amber-500/20 dark:bg-amber-500/10 dark:border-amber-500/20 transition-all duration-300">
              <div className="flex items-center gap-4">
                <div className="h-12 w-12 rounded-xl bg-amber-500 flex items-center justify-center"><Activity className="h-6 w-6 text-slate-900" /></div>
                <div><p className="text-[28px] font-bold text-foreground" data-testid="text-idle-count">{classStudentCountsKnown ? idleCount : '—'}</p><p className="text-[13px] text-amber-500 font-medium">{desktopSourcesEnabled ? 'Browser idle' : 'Idle'}</p></div>
              </div>
            </div>
            <div className="chrome-stat p-5 rounded-xl bg-slate-500/10 border border-slate-500/20 dark:bg-slate-500/10 dark:border-slate-500/20 transition-all duration-300">
              <div className="flex items-center gap-4">
                <div className="h-12 w-12 rounded-xl bg-slate-500 flex items-center justify-center"><WifiOff className="h-6 w-6 text-white" /></div>
                <div><p className="text-[28px] font-bold text-foreground" data-testid="text-offline-count">{classStudentCountsKnown ? offlineCount : '—'}</p><p className="text-[13px] text-muted-foreground font-medium">{desktopSourcesEnabled ? 'Browser signed out' : 'Not logged in'}</p></div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setStudentStatusSort((current) => current === 'off-task' ? null : 'off-task')}
              aria-pressed={activeStudentStatusSort === 'off-task'}
              disabled={studentView === 'available' || (activeStudentStatusSort !== 'off-task' && (!classStudentCountsKnown || offTaskCount === 0))}
              title={studentView === 'available' ? 'Sorting is available in Class and My room' : activeStudentStatusSort === 'off-task' ? 'Click again to restore normal order' : 'Show off-task students first'}
              data-testid="button-sort-offtask"
              className={`chrome-stat p-5 rounded-xl text-left bg-red-500/10 border border-red-500/20 dark:bg-red-500/10 dark:border-red-500/20 transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-default ${activeStudentStatusSort === 'off-task' ? 'ring-2 ring-red-500 bg-red-500/20 dark:bg-red-500/20' : 'enabled:cursor-pointer enabled:hover:bg-red-500/20'}`}
            >
              <div className="flex items-center gap-4">
                <div className="h-12 w-12 rounded-xl bg-red-500 flex items-center justify-center"><AlertTriangle className="h-6 w-6 text-white" /></div>
                <div><p className="text-[28px] font-bold text-foreground" data-testid="text-offtask-count">{classStudentCountsKnown ? offTaskCount : '—'}</p><p className="text-[13px] text-red-500 font-medium">{desktopSourcesEnabled ? 'Browser off-task' : 'Off-Task Alert'}</p></div>
              </div>
            </button>
          </div>
        )}

        {/* Search Bar + Selection Controls */}
        {canShowStudentWorkspace ? (
          <p role="status" className={activeStudentStatusSort ? 'page-heading -mt-3 mb-4 text-xs text-muted-foreground' : 'sr-only'} data-testid="student-sort-status">
            {activeStudentStatusSort === 'online' ? `Showing online students first. Click ${desktopSourcesEnabled ? 'Browser online' : 'Online Now'} again to reset.`
              : activeStudentStatusSort === 'off-task' ? `Showing off-task students first. Click ${desktopSourcesEnabled ? 'Browser off-task' : 'Off-Task Alert'} again to reset.`
                : 'Showing students in normal order.'}
          </p>
        ) : null}

        {canShowStudentWorkspace && (
          <div className="flex items-center justify-between gap-4 flex-wrap mb-5">
            <div className="flex min-w-0 flex-wrap items-end gap-3">
              <input type="text" aria-label="Search students" placeholder="Search student" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} data-testid="input-search-students" className="w-full sm:w-[300px] px-4 py-3 text-sm rounded-lg border border-border bg-card text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-amber-400 transition-colors" />
              {studentView === 'available' ? <>
                <label className="grid min-w-0 max-w-full gap-1 text-xs font-medium">Class
                  <select aria-label="Filter available by class" value={availableClassFilter} onChange={event => setAvailableClassFilter(event.target.value)}
                    disabled={availableStudentsLoading || !availableRoster.metadataReady}
                    className="h-11 max-w-full rounded-lg border border-border bg-card px-3 text-sm text-foreground sm:max-w-[220px]">
                    <option value="">All classes</option>
                    {availableRoster.classOptions.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
                    {availableRoster.hasNoClass || availableClassFilter === NO_AVAILABLE_CLASS ? <option value={NO_AVAILABLE_CLASS}>No class assigned</option> : null}
                    {availableClassFilter && availableClassFilter !== NO_AVAILABLE_CLASS && !availableRoster.classOptions.some(group => group.id === availableClassFilter)
                      ? <option value={availableClassFilter}>Selected class (none available)</option> : null}
                  </select>
                </label>
                <label className="grid gap-1 text-xs font-medium">Grade
                  <select aria-label="Filter available by grade" value={availableGradeFilter} onChange={event => setAvailableGradeFilter(event.target.value)}
                    disabled={availableStudentsLoading || !availableRoster.metadataReady}
                    className="h-11 rounded-lg border border-border bg-card px-3 text-sm text-foreground">
                    <option value="">All grades</option>
                    {availableRoster.grades.map(grade => <option key={grade} value={grade}>{grade}</option>)}
                    {availableRoster.hasNoGrade || availableGradeFilter === NO_AVAILABLE_GRADE ? <option value={NO_AVAILABLE_GRADE}>No grade assigned</option> : null}
                    {availableGradeFilter && availableGradeFilter !== NO_AVAILABLE_GRADE && !availableRoster.grades.includes(availableGradeFilter)
                      ? <option value={availableGradeFilter}>{availableGradeFilter} (none available)</option> : null}
                  </select>
                </label>
                <Button variant="outline" data-testid="button-clear-available-filters" disabled={!availableClassFilter && !availableGradeFilter && !searchQuery}
                  onClick={() => { setAvailableClassFilter(''); setAvailableGradeFilter(''); setSearchQuery(''); }}>Clear filters</Button>
              </> : null}
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <div ref={selectionTargetRef} tabIndex={-1} className="px-4 py-2 rounded-lg bg-amber-400 text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="badge-selection-count">
                <div className="text-[13px] font-semibold">{dashboardCapabilities.observedOtherClass ? 'Viewing' : 'Target'}: {activeClassName} - {displayedTargetBannerLabel}</div>
                <div className="text-[11px] font-medium opacity-80">{desktopSourcesEnabled ? 'Browser: ' : ''}{displayedTargetConnectionLabel}</div>
              </div>
              {!dashboardCapabilities.observedOtherClass ? (
                <>
                  <button
                    onClick={selectAll}
                    disabled={signOutOnlySelectionActive || selectAllStudents.length === 0 || (
                      (studentView === 'available' || selectedStudentIds.size === selectAllStudents.length)
                      && selectAllStudents.every(student => selectedStudentIds.has(student.studentId))
                    )}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[13px] font-medium bg-transparent border border-border text-muted-foreground hover:bg-card transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    data-testid="button-select-all-students"
                  >
                    <Users className="h-4 w-4" /> {studentView === 'available' ? 'Select shown' : 'Select All'} ({selectAllStudents.length})
                  </button>
                  <button onClick={clearSelection} disabled={selectedStudentIds.size === 0 && selectedServerSignOutStudentIds.size === 0} className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[13px] font-medium bg-transparent border border-border text-muted-foreground hover:bg-card transition-colors disabled:opacity-50 disabled:cursor-not-allowed" data-testid="button-clear-selection">
                    Clear Selection
                  </button>
                </>
              ) : null}
            </div>
          </div>
        )}

        {/* Ticks cleared automatically: commands refuse the group or class
            until the teacher chooses students again or accepts the wider target.
            The status region stays mounted so the notice is announced. */}
        {canShowStudentWorkspace && !dashboardCapabilities.observedOtherClass ? (
          <div role="status" data-testid="selection-lost-region">
            {selectionLossActive ? (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100" data-testid="selection-lost-notice">
                <p className="min-w-[200px] flex-1" data-testid="selection-lost-message">{selectionLostMessage(activeSelectionLoss.count, { scope: selectionLossScope, reason: activeSelectionLoss.reason })}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={chooseStudentsAgain} data-testid="button-selection-lost-choose-again">Choose again</Button>
                  <Button type="button" size="sm" variant="outline" onClick={acceptSelectionLossFallback} data-testid="button-selection-lost-use-all">{selectionLossActionLabel(selectionLossScope)}</Button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {automaticFlightPathEnabled ? <AutomaticFlightPathStatus key={activityScopeKey}
          sessionId={effectiveAuthority.teachingSessionId} groupId={effectiveActivity?.groupId}
          className={activeClassName} query={automaticFlightPathQuery} request={requestActivityApi} /> : null}

        {/* Control Buttons */}
        {canUseRemoteControls && studentView !== "available" && (
          <div data-class-tools-toolbar className="mb-4 min-w-0 max-w-full">
            <div role="region" aria-label="Classroom controls" tabIndex={0} className="flex max-w-full flex-nowrap items-center gap-2 overflow-x-auto p-1 [&>*]:shrink-0">
            {dashboardCapabilities.allows('open-tab') && <Button size="sm" variant="outline" onClick={() => openRecipientDialog('open-tab', 'open-tab', { url: '' })} disabled={subgroupCommandsDisabled || nonRestrictionSelectionActive} data-testid="button-open-tab" className="text-blue-600 dark:text-blue-400"><MonitorPlay className="h-4 w-4 mr-2" />Open URL</Button>}
            {dashboardCapabilities.allows('close-tabs') && <Button size="sm" variant="outline" onClick={() => openManageTabs(null)} disabled={subgroupCommandsDisabled || nonRestrictionSelectionActive} data-testid="button-tabs" className="text-blue-600 dark:text-blue-400"><List className="h-4 w-4 mr-2" />Manage Tabs</Button>}
            {dashboardCapabilities.allows('open-tab') && <ClassroomActions
              key={commandControlScopeKey}
              schoolId={activeSchoolId} viewerId={currentUser?.id} scopeKey={commandControlScopeKey}
              students={recipientStudents()}
              captureRecipients={() => captureRecipientSnapshot('open-tab')}
              availableRecipientIds={() => commandableRecipientIds('open-tab')}
              disabled={subgroupCommandsDisabled || nonRestrictionSelectionActive}
              assertCurrent={() => { if (commandControlScopeRef.current !== commandControlScopeKey) throw new DOMException('Classroom assignment changed', 'AbortError'); }}
              postCommand={(type, payload, studentIds) => postActiveCommand(type, payload, { studentIds })}
              readCommand={(command, signal) => {
                const authority = activityAuthority(command) || activityAuthority({ teachingSessionId: command.sessionId }) || effectiveAuthority;
                const context = claimedPreviewContextById.get(authority?.supervisionContextId);
                return requestActivityApi('GET', `${command.transport === 'windows' ? '/classpilot/windows/commands' : '/classpilot/commands'}/${encodeURIComponent(command.id)}${command.transport === 'windows' ? '' : '/status'}?${activityAuthorityQuery(authority)}`, undefined,
                  { signal, contextAuthorityRevision: context?.contextAuthorityRevision });
              }}
            />}
            {dashboardCapabilities.allows('lock-screen') && <Button size="sm" variant="outline" onClick={handleLockScreen} disabled={subgroupCommandsDisabled || signOutOnlySelectionActive || !exactSelectedTargetsResolved || lockScreenMutation.isPending || unlockScreenMutation.isPending} title={exactSelectedTargetsResolved ? 'Focus selected students on their current website or a specific destination' : 'Select one or more students first'} data-testid="button-lock-screen" className="text-amber-600 dark:text-amber-400"><Lock className="h-4 w-4 mr-2" />Set Focus</Button>}
            {dashboardCapabilities.allows('unlock-screen') && <Button size="sm" variant="outline" onClick={handleUnlockScreen} disabled={subgroupCommandsDisabled || signOutOnlySelectionActive || !selectedTargetsSupportScreenOnlyUnlock || lockScreenMutation.isPending || unlockScreenMutation.isPending} title={!exactSelectedUnlockTargetsResolved ? 'Select one or more students first' : selectedTargetsSupportScreenOnlyUnlock ? 'Stop Focus while preserving Flight Paths and other restrictions' : 'ClassPilot extension update required for every selected student'} data-testid="button-unlock-screen" className="text-amber-600 dark:text-amber-400"><Unlock className="h-4 w-4 mr-2" />Stop Focus</Button>}
            {(dashboardCapabilities.allows('apply-flight-path') || flightPathMenuAvailable) && (
              <div className="inline-flex items-center" role="group" aria-label="Flight Path">
                {dashboardCapabilities.allows('apply-flight-path') && <Button size="sm" variant="outline" onClick={() => openRecipientDialog('flight-path', 'apply-flight-path')} disabled={subgroupCommandsDisabled || signOutOnlySelectionActive} data-testid="button-apply-flight-path" className={`relative focus-visible:z-10 text-purple-600 dark:text-purple-400${flightPathMenuAvailable ? ' rounded-r-none' : ''}`}><Layers className="h-4 w-4 mr-2" />Apply Flight Path</Button>}
                {flightPathMenuAvailable && (
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label="More Flight Path actions"
                        title="More Flight Path actions"
                        data-testid="button-flight-path-menu"
                        className={`px-2 text-purple-600 dark:text-purple-400${dashboardCapabilities.allows('apply-flight-path') ? ' -ml-px rounded-l-none' : ''}`}
                      >
                        <ChevronDown className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {dashboardCapabilities.allows('remove-flight-path') && <DropdownMenuItem onSelect={handleRemoveFlightPathFromTarget} disabled={subgroupCommandsDisabled || signOutOnlySelectionActive || removeFlightPathMutation.isPending} data-testid="button-remove-flight-path" className="text-purple-600 dark:text-purple-400"><X />Remove Flight Path</DropdownMenuItem>}
                      {studentView === "class" && <DropdownMenuItem onSelect={() => setShowFlightPathViewerDialog(true)} disabled={signOutOnlySelectionActive} data-testid="button-flight-path-status" className="text-purple-600 dark:text-purple-400"><Eye />Flight Path Status</DropdownMenuItem>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            )}
            {(dashboardCapabilities.allows('apply-block-list') || blockListMenuAvailable) && (
              <div className="inline-flex items-center" role="group" aria-label="Block List">
                {dashboardCapabilities.allows('apply-block-list') && <Button size="sm" variant="outline" onClick={() => openRecipientDialog('block-list', 'apply-block-list')} disabled={subgroupCommandsDisabled || signOutOnlySelectionActive} data-testid="button-apply-block-list" className={`relative focus-visible:z-10 text-red-600 dark:text-red-400${blockListMenuAvailable ? ' rounded-r-none' : ''}`}><ShieldBan className="h-4 w-4 mr-2" />Apply Block List</Button>}
                {blockListMenuAvailable && (
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label="More Block List actions"
                        title="More Block List actions"
                        data-testid="button-block-list-menu"
                        className={`px-2 text-red-600 dark:text-red-400${dashboardCapabilities.allows('apply-block-list') ? ' -ml-px rounded-l-none' : ''}`}
                      >
                        <ChevronDown className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {dashboardCapabilities.allows('remove-block-list') && <DropdownMenuItem onSelect={handleRemoveBlockList} disabled={subgroupCommandsDisabled || signOutOnlySelectionActive || removeBlockListMutation.isPending} data-testid="button-remove-block-list" className="text-red-600 dark:text-red-400"><X />Remove Block List</DropdownMenuItem>}
                      {studentView === "class" && <DropdownMenuItem onSelect={() => setShowBlockListViewerDialog(true)} disabled={signOutOnlySelectionActive} data-testid="button-block-list-status" className="text-red-600 dark:text-red-400"><Shield />Block List Status</DropdownMenuItem>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            )}
            {studentView === "class" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => { setSignOutTargetSnapshot(signOutSelectionLabel); setShowSignOutDialog(true); }}
                disabled={subgroupCommandsDisabled || !canSignOutSelectedStudents || signOutStudentsMutation.isPending}
                data-testid="button-sign-out-students"
                className="border-gray-300 bg-gray-200 text-black hover:bg-gray-300 hover:text-black disabled:cursor-not-allowed disabled:border-gray-200 disabled:bg-gray-200 disabled:text-black/60 disabled:opacity-40"
              >
                <LogOut className="h-4 w-4 mr-2" />
                Student Sign Out
              </Button>
            )}
            </div>
            {(dashboardCapabilities.allows('lock-screen') || dashboardCapabilities.allows('unlock-screen')) && <p role="status" data-testid="focus-selection-hint" className="mt-1 text-xs text-muted-foreground">{focusSelectionHint(explicitlySelectedStudentIds.length,
              lockScreenMutation.isPending || unlockScreenMutation.isPending ? 'Wait for the current Focus action to finish.'
                : signOutOnlySelectionActive ? 'Clear the sign-out-only selection before using Focus tools.'
                  : !exactSelectedUnlockTargetsResolved ? 'Some selected students are unavailable. Refresh the selection before stopping Focus.'
                    : !selectedTargetsSupportScreenOnlyUnlock ? 'One or more selected browsers have not reported support for Stop Focus. Reconnect or update ClassPilot, then try again.' : '')}</p>}
          </div>
        )}

        {studentView === "class" && subgroups.length > 0 && (
          <div className="mb-4 flex items-center gap-2">
            <label className={`inline-flex h-8 items-center gap-2 rounded-md border bg-background px-3 text-xs font-medium shadow-sm ${selectedSubgroupId ? "border-pink-300 text-pink-600 dark:text-pink-400" : "border-input text-pink-600 dark:text-pink-400"}`}>
              <UsersRound className="h-4 w-4" />
              <span className="sr-only">Filter by subgroup</span>
              <select
                value={selectedSubgroupId}
                onChange={(event) => {
                  setSelectionLoss(null);
                  setSelectedSubgroupId(event.target.value);
                  setSelectedStudentIds(new Set());
                  setSelectedServerSignOutStudentIds(new Set());
                  setSelectedStudentBindingSnapshots(new Map());
                }}
                data-testid="select-subgroup-filter"
                aria-label="Filter by subgroup"
                className="max-w-[170px] bg-transparent outline-none"
              >
                <option value="">All Students</option>
                {subgroups.map((subgroup) => (
                  <option key={subgroup.id} value={subgroup.id}>{subgroup.name}</option>
                ))}
              </select>
            </label>
          </div>
        )}

        {classStudentRefreshFailed ? (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100" role="status" data-testid="students-refresh-error">
            <span>
              Showing the last student data because the dashboard refresh failed.
              {studentsRequestId ? <span className="ml-1 font-mono" data-testid="students-refresh-request-id">Request ID: {studentsRequestId}</span> : null}
            </span>
            <Button type="button" size="sm" variant="outline" onClick={retryClasspilotReads} disabled={studentsRefreshing || readsRetrying}><RefreshCw className="mr-2 h-3.5 w-3.5" />Retry</Button>
          </div>
        ) : null}

        {effectiveActivityId && sessionSubscriptionState.status === 'terminal_error' ? (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100" role="status" data-testid="session-subscription-error">
            <span>
              {sessionSubscriptionState.errorCode === 'SESSION_UNAVAILABLE'
                ? 'This class session ended or is no longer available. Student controls remain disabled.'
                : 'Live class updates are unavailable. The dashboard will continue using server refreshes.'}
            </span>
            <Button type="button" size="sm" variant="outline" onClick={retryClasspilotReads} disabled={studentsRefreshing || readsRetrying}>
              <RefreshCw className="mr-2 h-3.5 w-3.5" />Refresh
            </Button>
          </div>
        ) : null}

        {studentView === 'class' && selectedSubgroupId && !subgroupSelectionReady ? (
          <div
            className={`mb-4 flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${subgroupMembersError ? 'border-red-200 bg-red-50 text-red-950 dark:border-red-900 dark:bg-red-950/30 dark:text-red-100' : 'border-blue-200 bg-blue-50 text-blue-950 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-100'}`}
            role={subgroupMembersError ? 'alert' : 'status'}
            data-testid="subgroup-members-status"
          >
            <span>
              {subgroupMembersError
                ? subgroupMembersLoadError?.message || 'The selected subgroup roster could not be loaded. Commands remain disabled.'
                : 'Loading the selected subgroup roster. Commands are disabled until it is ready.'}
            </span>
            {subgroupMembersError ? (
              <Button type="button" size="sm" variant="outline" onClick={() => refetchSubgroupMembers()}>
                <RefreshCw className="mr-2 h-3.5 w-3.5" />Retry
              </Button>
            ) : null}
          </div>
        ) : null}

        {observationLeaseStatus === 'denied' ? (
          <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-200" role="status" data-testid="screenshot-observation-denied">
            {desktopSourcesEnabled ? 'Browser screen-preview' : 'Screen-preview'} authorization is no longer available for this class view. Cached {desktopSourcesEnabled ? 'browser ' : ''}previews and history were cleared.
            <Button type="button" size="sm" variant="outline" className="ml-3" onClick={retryClasspilotReads} disabled={readsRetrying} data-testid="retry-observation-reads">Refresh class</Button>
          </div>
        ) : observationLeaseStatus === 'ineligible' && !terminalSessionError ? (
          <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-200" role="status" data-testid="screenshot-observation-ineligible">
            {desktopSourcesEnabled ? 'Browser previews: ' : ''}{awaitingLiveSupervision
              ? 'This scheduled class is awaiting live supervision. Screen previews will appear automatically when the teacher opens the class. The class has not been closed.'
              : 'Screen previews become available when this class is live and its roster is ready.'}
          </div>
        ) : observationLeaseStatus === 'paused_unobserved' ? (
          <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-200" role="status" data-testid="screenshot-observation-paused">
            {desktopSourcesEnabled ? 'Browser screen previews' : 'Screen previews'} are paused because this class view is not actively observed. Activity reporting continues from heartbeats.
          </div>
        ) : observationLeaseStatus === 'error' ? (
          <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100" role="status" data-testid="screenshot-observation-error">
            {desktopSourcesEnabled ? 'Browser screen-preview' : 'Screen-preview'} observation could not be renewed. Activity reporting continues, but new ambient screenshots are paused.
          </div>
        ) : null}

        {(studentView === 'class'
          ? !terminalSessionError && observationLeaseStatus !== 'denied'
            && (visibleScreenshotReadDenied || deniedHistoryReadIds.size > 0)
          : studentView === 'claimed' && deniedHistoryReadIds.size > 0) ? (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-4 py-3 text-sm" role="status" data-testid="tile-read-denied">
            <span>{desktopSourcesEnabled ? (studentView === 'claimed'
              ? 'Some browser history is no longer available in this coverage view. Refresh coverage to check access again.'
              : 'Some browser previews or history are no longer available in this class. Refresh the class to check access again.') : studentView === 'claimed'
              ? 'Some student history is no longer available in this coverage view. Refresh coverage to check access again.'
              : 'Some student previews or history are no longer available in this class. Refresh the class to check access again.'}</span>
            <Button type="button" size="sm" variant="outline" onClick={retryClasspilotReads} disabled={readsRetrying} data-testid="retry-tile-reads">{studentView === 'claimed' ? 'Refresh coverage' : 'Refresh class'}</Button>
          </div>
        ) : null}

        {roomWorkspace && !dashboardCapabilities.observedOtherClass ? (
          <section className="mb-4 space-y-3 rounded-lg border bg-card p-4" data-testid="temporary-room-controls">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><h2 className="text-lg font-semibold">My room</h2>
                <p className="text-sm text-muted-foreground">{students.length} students · ends {new Date(roomActivity.endsAt).toLocaleTimeString([], {
                  hour: 'numeric', minute: '2-digit', timeZone: school?.timezone || 'America/New_York',
                })}. Students stay with you across scheduled class changes.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => { setAdminObservedSessionId(null); setStudentView('available'); }}>Add students</Button>
                <Button variant="outline" onClick={() => setRoomEndTimeOpen({ scopeKey: roomDialogScopeKey })}>Change end time</Button>
                <Button variant="outline" disabled={selectedStudentIds.size === 0 || releaseClaimMutation.isPending}
                  onClick={() => releasePickupStudents(filteredStudents.filter(student => selectedStudentIds.has(student.studentId)))}>Remove selected</Button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-sm">Grade <select aria-label="Filter room by grade" className="ml-2 rounded-md border bg-background px-2 py-1" value={roomGradeFilter} onChange={event => setRoomGradeFilter(event.target.value)}>
                <option value="">All grades</option>{roomGrades.map(grade => <option key={grade} value={grade}>{grade}</option>)}
              </select></label>
              <label className="text-sm">Class <select aria-label="Filter room by class" className="ml-2 rounded-md border bg-background px-2 py-1" value={roomClassFilter} onChange={event => setRoomClassFilter(event.target.value)}>
                <option value="">All classes</option>{roomClasses.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
              </select></label>
              <p className="text-xs text-muted-foreground">{selectedStudentIds.size ? `Commands target ${selectedStudentIds.size} selected students.` : `Other tools can review all ${filteredStudents.length} shown students. Set Focus and Stop Focus require checkbox selection.`}</p>
            </div>
          </section>
        ) : null}
        {studentView === 'claimed' && !dashboardCapabilities.observedOtherClass ? (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3" data-testid="claimed-students-controls">
            <div><h2 className="text-lg font-semibold page-heading">Claimed students</h2>
              <p className="text-sm text-muted-foreground">Supervisor: {currentUser?.displayName}</p>
              <p className="text-sm text-muted-foreground">These are earlier supervision sessions. <button className="underline" onClick={() => navigate('/classpilot/coverage?tab=live')}>Open Supervision to combine them into My room.</button></p>
              {[...new Map(claimedPickupStudents.filter(student => student.contextEndsAt).map(student => [student.contextId, student])).values()].map(student => (
                <p key={student.contextId} className="text-sm text-muted-foreground">{student.contextName || 'Claimed students'} · ends {new Date(student.contextEndsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: school?.timezone || 'America/New_York' })}</p>
              ))}
            </div>
            <Button variant="outline" disabled={!claimedPickupStudents.length || claimedStudentsQueryError || releaseClaimMutation.isPending}
              onClick={() => releasePickupStudents(claimedPickupStudents)}>Release all</Button>
          </div>
        ) : null}
        {/* Student Tiles */}
        {studentView === "available" ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold page-heading">Available students</h2>
                <p className="text-sm text-muted-foreground">Students available within your supervision permissions, organized by class roster. Roster classes do not indicate which class is meeting now.</p>
                {availablePickupData.claim?.endsAt && <p className="mt-1 text-sm" data-testid="quick-claim-deadline">Claim to {availablePickupData.claim.supervisorName || currentUser?.displayName} · ends {new Date(availablePickupData.claim.endsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: school?.timezone || 'America/New_York' })}. Adding students keeps the current deadline.</p>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  onClick={() => handleClaimStudents(selectedAvailableStudents)}
                  disabled={!availableStudentsReady || selectedAvailableStudents.length === 0 || claimPickupMutation.isPending}
                  data-testid="button-claim-selected-students"
                >
                  <UserCheck className="h-4 w-4 mr-2" />
                  Claim selected ({selectedAvailableStudents.length})
                </Button>
                <Button
                  onClick={() => handleClaimStudents(filteredStudents)}
                  disabled={!availableStudentsReady || filteredStudents.length === 0 || claimPickupMutation.isPending}
                  data-testid="button-claim-all-students"
                >
                  <Users className="h-4 w-4 mr-2" />
                  Claim shown ({filteredStudents.length})
                </Button>
              </div>
            </div>
            {!availableStudentsLoading && availableRoster.metadataReady ? <p className="text-sm text-muted-foreground" data-testid="available-students-summary">
              Showing {filteredStudents.length} of {availableRoster.students.length} available students. Students in multiple class sections count once.
            </p> : null}
            <div role="status" aria-live="polite" data-testid="available-selection-notice" className="text-sm text-muted-foreground">{availableSelectionNotice}</div>
            {selectedAvailableStudents.length > 0 ? (
              <section className="rounded-lg border bg-card p-4" data-testid="available-selection-tray" aria-label="Selected available students">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold">{selectedAvailableStudents.length} selected{hiddenAvailableSelectionCount > 0 ? ` · ${hiddenAvailableSelectionCount} hidden by filters` : ''}</p>
                  <Button size="sm" variant="ghost" onClick={clearSelection}>Clear selected students</Button>
                </div>
                <ul className="flex flex-wrap gap-2">
                  {selectedAvailableStudents.map(student => <li key={student.studentId} className="flex max-w-full items-center gap-2 rounded-md border bg-background py-1 pl-3 pr-1 text-sm">
                    <span className="min-w-0 break-words">{student.studentName}{!availableShownIds.has(student.studentId) ? ' (hidden)' : ''}</span>
                    <button type="button" aria-label={`Remove ${student.studentName} from selection`} onClick={() => deselectStudents([student.studentId])}
                      className="shrink-0 rounded p-1 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="h-4 w-4" /></button>
                  </li>)}
                </ul>
              </section>
            ) : null}
            {availableStudentsError || availableMetadataMissing ? (
              <div role="alert" data-testid="available-students-error" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
                <p>{availableMetadataMissing ? 'Class roster details are unavailable. Refresh before claiming students.'
                  : availableRoster.students.length > 0 ? 'Showing the last available student data because refresh failed. Refresh before claiming students.'
                    : 'Available students could not load. Refresh to try again.'}</p>
                <Button size="sm" variant="outline" disabled={availableStudentsRefreshing} onClick={() => refetchAvailableStudents()} data-testid="retry-available-students"><RefreshCw className="mr-2 h-4 w-4" />Retry</Button>
              </div>
            ) : null}
            {availableStudentsLoading ? (
              <div role="status" data-testid="available-students-loading" className="rounded-lg border bg-card px-4 py-14 text-center text-sm text-muted-foreground">Loading available students…</div>
            ) : availableMetadataMissing ? null : filteredScheduledCoverageGroups.length === 0 && filteredAvailableStudents.length === 0 && !availableStudentsError ? (
              <div className="rounded-lg border bg-card px-4 py-14 text-center">
                <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-xl bg-muted/40">
                  <UserCheck className="h-7 w-7 text-muted-foreground" />
                </div>
                <h3 className="text-lg font-semibold">{availableClassFilter || availableGradeFilter || searchQuery ? 'No available students match these filters' : 'No students available'}</h3>
                <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
                  {availableClassFilter || availableGradeFilter || searchQuery
                    ? 'Adjust Class, Grade, or search to browse other students within your permissions.'
                    : 'Students will appear here when they are available and match one of your supervision permissions.'}
                </p>
                {availableClassFilter || availableGradeFilter || searchQuery ? <Button variant="outline" className="mt-4"
                  onClick={() => { setAvailableClassFilter(''); setAvailableGradeFilter(''); setSearchQuery(''); }}>Clear filters</Button> : null}
              </div>
            ) : (
              <div className="space-y-4">
                {filteredScheduledCoverageGroups.map((section) => (
                  <section key={`scheduled-${section.id}`} className="rounded-lg border border-amber-300 bg-amber-50/80 shadow-sm dark:border-amber-800 dark:bg-amber-950/20" data-testid={`section-scheduled-coverage-${section.id}`}>
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 px-4 py-3 dark:border-amber-900">
                      <div>
                        <h3 className="text-base font-semibold text-foreground">
                          {section.className || section.label} - {section.students.length} available
                        </h3>
                        <p className="text-xs text-muted-foreground">
                          Scheduled Supervision Needed for {section.teacherName || "scheduled teacher"} - reporting active
                          {section.blockStartTime && section.blockEndTime ? ` (${section.blockStartTime}-${section.blockEndTime})` : ""}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {section.canStartClass && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleStartScheduledConflict(section.id)}
                            title="Starts the full class roster, including students hidden by filters."
                            disabled={startScheduledConflictMutation.isPending}
                            data-testid={`button-start-scheduled-coverage-${section.id}`}
                          >
                            Start Class
                          </Button>
                        )}
                        <Button
                          size="sm"
                          onClick={() => handleClaimStudents(section.students)}
                          disabled={!availableStudentsReady || claimPickupMutation.isPending || section.students.length === 0}
                          data-testid={`button-claim-scheduled-coverage-${section.id}`}
                          className="bg-amber-400 text-slate-950 hover:bg-amber-300"
                        >
                          <Users className="h-4 w-4 mr-2" />
                          Claim shown ({section.students.length})
                        </Button>
                      </div>
                      {section.canStartClass && (availableClassFilter || availableGradeFilter || searchQuery) ? <p className="w-full text-xs text-muted-foreground">Start Class uses the full class roster. Claim shown uses the filtered students.</p> : null}
                    </div>
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-4 p-4">
                      {section.students.map((student) => (
                        <div key={`${section.id}-${student.studentId}`} className="rounded-lg border bg-background p-4 shadow-sm" data-testid={`card-scheduled-coverage-student-${student.studentId}`}>
                          <div className="flex items-start gap-3">
                            <input
                              type="checkbox"
                              checked={selectedStudentIds.has(student.studentId)}
                              disabled={!availableStudentsReady}
                              onChange={() => toggleStudentSelection(student.studentId)}
                              className="mt-1 h-4 w-4 rounded border-border"
                              aria-label={`Select ${student.studentName}`}
                            />
                            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-amber-100 text-sm font-semibold text-amber-800">
                              {(student.studentName || "?").split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase()}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="font-semibold text-foreground">{student.studentName}</p>
                                <Badge variant="secondary">{deriveStudentMonitoringDisplay(student, freshnessNowMs).label}</Badge>
                              </div>
                              <p className="text-sm text-muted-foreground">{student.gradeLevel ? `Grade ${student.gradeLevel}` : "No grade"}</p>
                              <AvailableStudentActivity student={student} nowMs={freshnessNowMs} />
                              <div className="mt-3 flex flex-wrap gap-2">
                                <Badge variant="outline">Scheduled Supervision</Badge>
                                <Badge variant="outline">Reporting active</Badge>
                                <Badge variant="outline">{section.className || section.label}</Badge>
                              </div>
                            </div>
                          </div>
                          <div className="mt-4 flex justify-end">
                            <Button
                              size="sm"
                              onClick={() => handleClaimStudents([student], { quickClaimStudentId: student.studentId })}
                              disabled={!availableStudentsReady || claimPickupMutation.isPending}
                              data-testid={`button-claim-scheduled-student-${student.studentId}`}
                              className="bg-amber-400 text-slate-950 hover:bg-amber-300 focus-visible:ring-amber-300 disabled:bg-amber-200 disabled:text-slate-700"
                            >
                              <UserCheck className="h-4 w-4 mr-2" />
                              {claimPickupMutation.isPending && quickClaimStudentId === student.studentId ? "Claiming..." : "Claim"}
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                ))}
                {availableGroupSections.map((section) => (
                  <section key={section.id} className="rounded-lg border bg-card shadow-sm" data-testid={`section-available-${section.id}`}>
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
                      <div>
                        <h3 className="text-base font-semibold text-foreground">
                          {section.label} - {section.students.length} available
                        </h3>
                        {section.description && (
                          <p className="text-xs text-muted-foreground">{section.description}</p>
                        )}
                      </div>
                      <Button
                        size="sm"
                        onClick={() => handleClaimStudents(section.students)}
                        disabled={!availableStudentsReady || claimPickupMutation.isPending || section.students.length === 0}
                        data-testid={`button-claim-section-${section.id}`}
                        className="bg-amber-400 text-slate-950 hover:bg-amber-300"
                      >
                        <Users className="h-4 w-4 mr-2" />
                        Claim shown ({section.students.length})
                      </Button>
                    </div>
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-4 p-4">
                      {section.students.map((student) => (
                        <div key={`${section.id}-${student.studentId}`} className="rounded-lg border bg-background p-4 shadow-sm" data-testid={`card-available-student-${student.studentId}`}>
                          <div className="flex items-start gap-3">
                            <input
                              type="checkbox"
                              checked={selectedStudentIds.has(student.studentId)}
                              disabled={!availableStudentsReady}
                              onChange={() => toggleStudentSelection(student.studentId)}
                              className="mt-1 h-4 w-4 rounded border-border"
                              aria-label={`Select ${student.studentName}`}
                            />
                            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-amber-100 text-sm font-semibold text-amber-800">
                              {(student.studentName || "?").split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase()}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="font-semibold text-foreground">{student.studentName}</p>
                                <Badge variant="secondary">{deriveStudentMonitoringDisplay(student, freshnessNowMs).label}</Badge>
                              </div>
                              <p className="text-sm text-muted-foreground">{student.gradeLevel ? `Grade ${student.gradeLevel}` : "No grade"}</p>
                              <AvailableStudentActivity student={student} nowMs={freshnessNowMs} />
                              {section.testingGroup && (
                                <div className="mt-3 flex flex-wrap gap-2">
                                  <Badge variant="outline" data-testid={`badge-available-testing-${student.studentId}`}>{section.testingGroup.name}</Badge>
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="mt-4 flex justify-end">
                            <Button
                              size="sm"
                              onClick={() => handleClaimStudents([student], { quickClaimStudentId: student.studentId })}
                              disabled={!availableStudentsReady || claimPickupMutation.isPending}
                              data-testid={`button-claim-student-${student.studentId}`}
                              className="bg-amber-400 text-slate-950 hover:bg-amber-300 focus-visible:ring-amber-300 disabled:bg-amber-200 disabled:text-slate-700"
                            >
                              <UserCheck className="h-4 w-4 mr-2" />
                              {claimPickupMutation.isPending && quickClaimStudentId === student.studentId ? "Claiming..." : "Claim"}
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </div>
        ) : studentView === 'class' && dashboardActivityLoading ? (
          <div className="py-20 text-center" role="status">Loading class assignment...</div>
        ) : isTeacher && !scheduledClassEnabled && !activeSession && studentView === "class" ? (
          <div className="py-20 text-center">
            <div className="h-20 w-20 mx-auto mb-6 rounded-2xl bg-muted/30 flex items-center justify-center"><Calendar className="h-10 w-10 text-muted-foreground/50" /></div>
            <h3 className="text-xl font-semibold mb-2">No Active Class Session</h3>
            <p className="text-sm text-muted-foreground max-w-md mx-auto mb-6">Start a class session to view and monitor your students. Click "Start Class" in the top right to select a class period.</p>
            <Button variant="outline" className="mb-4" onClick={() => setStudentView("available")} data-testid="button-open-available-empty">
              <ClipboardCheck className="h-4 w-4 mr-2" />
              View Available
            </Button>
            <Button variant="ghost" className="mb-4 ml-2" onClick={() => setShowPastSessions(true)} data-testid="button-past-sessions-empty">
              <Clock className="h-4 w-4 mr-2" />
              Past sessions
            </Button>
            {groups.length === 0 && <p className="text-xs text-muted-foreground max-w-md mx-auto">You don't have any class groups yet. Contact your administrator to have students assigned to your classes.</p>}
          </div>
        ) : studentView === 'claimed' && claimedStudentsQueryError ? (
          <div className="py-20 text-center" role="alert">
            <h3 className="text-xl font-semibold mb-2">{confirmedOwnStart?.scopeKey === classReaderKey && claimedStudentsUpdatedAt <= confirmedOwnStart.baselineUpdatedAt ? 'Supervision started; students could not load' : 'Supervision students could not load'}</h3>
            <p className="text-sm text-muted-foreground">Refresh to check your current assignments.</p>
            <Button variant="outline" className="mt-4" onClick={() => queryClient.invalidateQueries({ queryKey: claimedStudentsQueryKey, exact: true })}>Try again</Button>
          </div>
        ) : studentView === 'claimed' && claimedStudentsLoading ? (
          <div className="py-20 text-center" role="status">Loading supervision students...</div>
        ) : classStudentDataUnavailable ? (
          <div className="py-20 text-center" role="alert" data-testid="students-query-error">
            <div className="h-20 w-20 mx-auto mb-6 rounded-2xl bg-red-500/10 flex items-center justify-center"><AlertTriangle className="h-10 w-10 text-red-500" /></div>
            <h3 className="text-xl font-semibold mb-2">{terminalSessionError ? 'This class session is no longer available' : 'Student dashboard could not load'}</h3>
            <p className="text-sm text-muted-foreground max-w-md mx-auto">{terminalSessionError ? 'Student controls and previews are paused. Refresh the class to check its current availability.' : 'Student data could not be loaded from the server.'}</p>
            {studentsRequestId ? <p className="mt-2 font-mono text-xs text-muted-foreground" data-testid="students-error-request-id">Request ID: {studentsRequestId}</p> : null}
            <Button type="button" variant="outline" className="mt-6" onClick={retryClasspilotReads} disabled={studentsRefreshing || readsRetrying}><RefreshCw className="mr-2 h-4 w-4" />Try again</Button>
          </div>
        ) : studentView === "class" && studentsLoading ? (
          <div className="py-20 text-center">
            <div className="h-10 w-10 mx-auto mb-4 animate-spin rounded-full border-4 border-muted border-t-primary" />
            <p className="text-sm text-muted-foreground">Loading students...</p>
          </div>
        ) : subgroupCommandsDisabled ? (
          <div className="py-12 text-center text-sm text-muted-foreground">
            The student grid will appear after the selected subgroup roster is ready.
          </div>
        ) : filteredStudents.length === 0 ? (
          <div className="py-20 text-center">
            <div className="h-20 w-20 mx-auto mb-6 rounded-2xl bg-muted/30 flex items-center justify-center"><Monitor className="h-10 w-10 text-muted-foreground/50" /></div>
            <h3 className="text-xl font-semibold mb-2">No students found</h3>
            <p className="text-sm text-muted-foreground max-w-md mx-auto">
              {searchQuery ? "Try adjusting your search query to find students" : "No students are available in this view."}
            </p>
          </div>
        ) : (
          <div data-student-grid style={{ marginRight: classToolsReservedWidth }} className="grid grid-cols-[repeat(auto-fill,minmax(min(224px,100%),1fr))] gap-6 motion-safe:transition-[margin] motion-safe:duration-200">
            {displayedStudents.map((student) => {
              const studentRealtimeKey = student.studentId;
              const supervisedElsewhere = isStudentMonitoringSuppressed(student);
              const monitoringDisplay = supervisedElsewhere
                ? null
                : studentView === 'class'
                  ? monitoringDisplayFor(student)
                  : deriveStudentMonitoringDisplay(student, freshnessNowMs);
              const supervisionStaffName = student.supervisionContext?.assignedStaff?.displayName || "";
              const coverageLabel = studentView === 'class' && scheduledSupervisionId
                && student.supervisionContext?.id === scheduledSupervisionId ? null : student.supervisionState === "temporary_coverage"
                ? `In supervision: ${[
                    student.supervisionContext?.name || "Supervision",
                    supervisionStaffName,
                  ].filter(Boolean).join(" - ")}`
                : student.supervisionState === "claimed"
                  ? student.contextDisplayName || (student.purpose === 'claim' || student.supervisionContext?.purpose === 'claim' ? "Claimed students" : student.contextName || "Claimed students")
                  : student.supervisionState === "online_unassigned"
                    ? "Online Unassigned"
                    : null;
              const supervisionReason = supervisedElsewhere
                ? `${student.studentName || "This student"} is currently claimed by ${supervisionStaffName || student.supervisionContext?.name || "another supervision session"}.`
                : "";
              const returnToClassPending = returnToClassMutation.isPending &&
                returnToClassMutation.variables?.studentIds?.includes(student.studentId);
              const screenshotRefreshState = screenshotRefreshStateByStudent.get(student.studentId);
              const dashboardReadOnly = !canUseRemoteControls;
              const tileActionsDisabled = supervisedElsewhere || dashboardReadOnly;
              const tileActionsDisabledReason = supervisedElsewhere
                ? supervisionReason
                : signOutOnlySelectionActive
                  ? 'Clear the sign-out-only selection before using other ClassPilot controls.'
                  : dashboardCapabilities.reason;
              const signOutOnlySelectionAvailable = isStudentServerSignOutEligible(student)
                && !isStudentCommandSelectable(student);
              const safetyUnlockSelectionAvailable = isStudentSafetyUnlockSelectable(student);
              const persistentRestrictionSelectionAvailable = isStudentLateSignInRestrictionEligible(student);
              const tileStudent = supervisedElsewhere
                ? {
                    studentId: student.studentId,
                    studentName: student.studentName,
                    supervisionState: student.supervisionState,
                    supervisionContext: student.supervisionContext,
                  }
                : student;
              const supportsNegotiatedLiveView = studentSupportsCapability(
                student,
                'liveViewNegotiationV1',
              ) && (!scheduledSupervisionId || studentSupportsScheduledClassroom(student));
              const tileSharedPrivacyRevoked = supervisedElsewhere
                || tileGlobalAuthorizationDenied
                || tileGlobalAuthorizationFailure
                || ['signed_out', 'delegated'].includes(monitoringDisplay?.kind);
              const tileDetailsRevoked = supervisedElsewhere
                || tileGlobalAuthorizationDenied
                || tileGlobalAuthorizationFailure
                || hardDeniedHistoryStudentIds.has(student.studentId)
                || monitoringDisplay?.kind === 'delegated';
              const tileHistoryRevoked = tileSharedPrivacyRevoked
                || hardDeniedHistoryStudentIds.has(student.studentId)
                || observationLeaseStatus === 'pending'
                || observationLeaseStatus === 'denied'
                || observationLeaseStatus === 'ineligible'
                || observationLeaseStatus === 'paused_unobserved';
              // A pixel is only ever shown under the authority that captured it.
              // In Claimed that is this student's own context lease, never the
              // class lease and never another group's - otherwise a class
              // screenshot would leak into a view that never authorized it.
              const claimedTileStatus = studentView === 'claimed'
                ? claimedStudentObservationStatus(student) : null;
              const tileScreenshotRevoked = tileSharedPrivacyRevoked
                || hardDeniedScreenshotStudentIds.has(student.studentId)
                || (studentView === 'claimed'
                  ? claimedTileStatus !== 'observed'
                  : observationLeaseStatus === 'denied'
                    || observationLeaseStatus === 'ineligible'
                    || studentView !== 'class')
                || !scheduledClientSupported(student);
              // This is the tile's 15-second active-view stale cue, and it mirrors the
              // server capture policy exactly: an observed lease AND the student's
              // accepted screenshotActiveObservationCadenceV1. StudentTile's
              // `observationActive` escape hatch is deliberately NOT passed alongside it
              // — a student without that capability still captures on the 30-second
              // background interval, so forcing the 15-second threshold would strand the
              // tile in a permanent amber "Updating…".
              const screenshotCaptureCadence = deriveScreenshotCaptureCadence({
                student,
                observationLeaseStatus: claimedTileStatus ?? tileScreenshotObservationStatus,
              });
              return (
                <div
                  key={student.studentId}
                  ref={getTileRef(student.studentId)}
                  className={`relative min-h-[420px] [content-visibility:auto] [contain-intrinsic-size:420px] ${supervisedElsewhere ? "rounded-lg ring-2 ring-slate-300/70 dark:ring-slate-700/70" : ""}`}
                >
                  {coverageLabel && (
                    <div className={`absolute left-3 top-3 z-10 max-w-[calc(100%-1.5rem)] rounded-md px-2 py-1 text-[11px] font-semibold shadow-sm ${student.supervisionState === "temporary_coverage" || student.supervisionState === "claimed" ? "bg-slate-800 text-white" : "bg-amber-400 text-slate-900"}`}>
                      {coverageLabel}
                    </div>
                  )}
                  {firstPaintPendingStudentIds.has(student.studentId) && !tileScreenshotRevoked ? (
                    <StudentTileSkeleton
                      studentId={student.studentId}
                      studentName={student.studentName}
                    />
                  ) : <StudentTile
                    student={tileStudent}
                    automaticFlightPath={supervisedElsewhere ? null : automaticFlightPathStudents.get(student.studentId)}
                    desktop={supervisedElsewhere ? null : desktopByStudent.get(student.studentId) || null}
                    previewSourceSelection={previewSourceSelections[student.studentId]}
                    onWindowsBrowserSelection={source => selectWindowsBrowser(student, source)}
                    onPreviewSourceSelection={update => updatePreviewSourceSelection(student.studentId, update)}
                    onOpenDetails={tileDetailsRevoked
                      ? undefined
                      : (opener) => openStudentDetails(student, opener)}
                    unreadMessageCount={unreadByStudent.get(student.studentId) || 0}
                    onOpenChat={dashboardCapabilities.canUseTeacherFab && !supervisedElsewhere && chat.available
                      && (classAndSchoolMessagingEnabled || unreadByStudent.has(student.studentId))
                      ? (opener) => openChatThread(student.studentId, opener)
                      : undefined}
                    canStartChat={classAndSchoolMessagingEnabled && chat.canReplyTo(student.studentId)}
                    blockedDomains={supervisedElsewhere ? EMPTY_LIST : settings?.blockedDomains || []}
                    isOffTask={!supervisedElsewhere && isStudentOffTask(student)}
                    isAbsent={!supervisedElsewhere && absentIds.has(student.studentId)}
                    isSelected={!supervisedElsewhere && (
                      selectedStudentIds.has(student.studentId)
                      || selectedServerSignOutStudentIds.has(student.studentId)
                    )}
                    onToggleSelect={!dashboardCapabilities.canSelectStudents || supervisedElsewhere ? undefined : () => toggleStudentSelection(student.studentId)}
                    signOutOnlySelectionAvailable={signOutOnlySelectionAvailable}
                    safetyUnlockSelectionAvailable={safetyUnlockSelectionAvailable}
                    persistentRestrictionSelectionAvailable={persistentRestrictionSelectionAvailable}
                    liveStream={LIVE_VIEW_UI_ENABLED && !supervisedElsewhere && liveViewState.studentId === studentRealtimeKey ? liveViewState.stream : null}
                    liveViewPending={LIVE_VIEW_UI_ENABLED && !supervisedElsewhere && liveViewState.studentId === studentRealtimeKey && liveViewState.pending}
                    onStartLiveView={LIVE_VIEW_UI_ENABLED && dashboardCapabilities.canUseLiveView && supportsNegotiatedLiveView && !supervisedElsewhere && student.isLoggedIn && effectiveActivity?.id ? () => handleStartLiveView(studentRealtimeKey, student.studentName) : undefined}
                    onStopLiveView={LIVE_VIEW_UI_ENABLED && dashboardCapabilities.canUseLiveView && !supervisedElsewhere ? () => handleStopLiveView(studentRealtimeKey) : undefined}
                    onExpandLiveView={LIVE_VIEW_UI_ENABLED ? () => setLiveViewState((current) => (
                      current.studentId === studentRealtimeKey && current.stream
                        ? { ...current, expanded: true }
                        : current
                    )) : undefined}
                    onAllowDomain={tileActionsDisabled ? undefined : handleAllowDomain}
                    onManageTabs={!tileActionsDisabled && (!student.windowsBrowserMode || student.selectedWindowsBrowser) && dashboardCapabilities.allows('close-tabs') ? () => openManageTabs([student.studentId]) : undefined}
                    onCommand={tileActionsDisabled ? undefined : handleTileCommand}
                    onLockAction={tileActionsDisabled ? undefined : (action) => tileLockActionRef.current?.(student.studentId, action)}
                    lockOperation={tileLockOperations[student.studentId]}
                    canSetFocus={dashboardCapabilities.allows('lock-screen') && isStudentCommandableForCommand(student, 'lock-screen', { url: 'CURRENT_URL' })}
                    canStopFocus={dashboardCapabilities.allows('unlock-screen') && isStudentCommandableForCommand(student, 'unlock-screen', { screenOnly: true }, { allowSafetyUnlock: true })}
                    commandPending={tileCommandState[student.studentId]?.pending === true}
                    commandError={supervisedElsewhere ? '' : tileCommandState[student.studentId]?.error || ''}
                    canLockScreen={dashboardCapabilities.allows('lock-screen') && dashboardCapabilities.allows('unlock-screen')}
                    canRemoveFlightPath={dashboardCapabilities.allows('remove-flight-path')}
                    canTempUnblock={dashboardCapabilities.allows('temp-unblock')}
                    actionsDisabled={tileActionsDisabled}
                    actionsDisabledReason={tileActionsDisabledReason}
                    nonSignOutCommandsBlocked={signOutOnlySelectionActive}
                    restrictionSelectionActive={lateSignInRestrictionSelectionActive}
                    monitoringSuppressed={supervisedElsewhere}
                    monitoringSuppressedReason={supervisionReason}
                    supervisionLabel={coverageLabel || ""}
                    onReturnToClass={supervisedElsewhere && (dashboardCapabilities.ownedClassSession || dashboardCapabilities.scheduledSupervision) && activeSession ? () => handleReturnToClass(student) : undefined}
                    returnToClassPending={returnToClassPending}
                    recentHeartbeats={tileHistoryRevoked
                      ? EMPTY_LIST
                      : historyByStudent.get(student.studentId) || EMPTY_LIST}
                    screenshotData={tileScreenshotRevoked || screenshotRefreshState?.hardDenied
                      ? null
                      : screenshotsByStudent.get(student.studentId) || null}
                    onOpenScreenshot={student.windowsBrowserMode || tileScreenshotRevoked || screenshotRefreshState?.hardDenied
                      ? undefined
                      : (opener) => openExpandedScreenshot(student.studentId, opener)}
                    screenshotRefreshUnavailable={screenshotRefreshState?.transientUnavailable === true}
                    screenshotUpdating={updatingPreviewStudentIds.has(student.studentId) && !screenshotRefreshState}
                    flightPaths={supervisedElsewhere ? EMPTY_LIST : flightPaths}
                    monitoringDisplay={monitoringDisplay || undefined}
                    freshnessNowMs={freshnessNowMs}
                    screenshotObservationStatus={claimedTileStatus ?? tileScreenshotObservationStatus}
                    screenshotCaptureCadence={screenshotCaptureCadence}
                    screenshotAuthorizationDenied={tileScreenshotRevoked}
                    screenshotUnavailableReason={!scheduledClientSupported(student)
                      ? 'Screen previews are not enabled for this Chromebook connection. Reconnect or update ClassPilot.' : ''}
                    actionContextKey={`${activeSchoolId || ''}:${effectiveActivity?.id || ''}:${studentView}:${selectedSubgroupId}:${canUseRemoteControls}:${dashboardCapabilities.canUseLiveView}`}
                  />}
                  {(roomWorkspace || studentView === 'claimed') && !dashboardCapabilities.observedOtherClass ? <Button variant="outline" size="sm" className="mt-2 w-full"
                    disabled={releaseClaimMutation.isPending} onClick={() => releasePickupStudents([student])}
                    data-testid={`button-release-student-${student.studentId}`}>{roomWorkspace ? 'Remove from room' : 'Release student'}</Button> : null}
                </div>
              );
            })}
          </div>
        )}
        </div>
      </main>

      {LIVE_VIEW_UI_ENABLED && dashboardCapabilities.canUseLiveView && liveViewState.expanded && liveViewState.stream && !activeLiveViewMonitoringSuppressed ? (
        <VideoPortal
          stream={liveViewState.stream}
          studentName={liveViewState.studentName}
          onClose={() => setLiveViewState((current) => ({ ...current, expanded: false }))}
          onStopLiveView={() => handleStopLiveView(liveViewState.studentId)}
        />
      ) : null}

      {expandedScreenshotSelection ? (
        <ScreenshotPreviewDialog
          key={expandedScreenshotSelection.privacyKey}
          studentName={expandedScreenshotSelection.student.studentName || 'Student'}
          screenshotData={expandedScreenshotSelection.screenshotData}
          freshnessNowMs={freshnessNowMs}
          privacyKey={expandedScreenshotSelection.privacyKey}
          refreshUnavailable={expandedScreenshotSelection.refreshUnavailable}
          detailStatus={expandedScreenshotSelection.detailStatus}
          unavailableMessage={expandedScreenshotSelection.unavailableMessage}
          sourceControls={desktopByStudent.has(expandedScreenshotSelection.student.studentId) ? (
            <div className="flex gap-2" role="group" aria-label="Enlarged preview source">
              <Button size="sm" variant="secondary" aria-pressed data-testid="expanded-browser-source-browser">Browser</Button>
              <Button size="sm" variant="outline" aria-pressed={false} data-testid="expanded-browser-source-desktop"
                onClick={() => {
                  const studentId = expandedScreenshotSelection.student.studentId;
                  const desktop = desktopByStudent.get(studentId);
                  updatePreviewSourceSelection(studentId, current => ({ key: `${desktop.contextKey}:${studentId}`,
                    source: 'desktop', activationId: (current?.activationId || 0) + 1,
                    activationKey: desktopSourceKey(desktop.source), expanded: true }));
                  setExpandedScreenshot(null);
                }}>Desktop</Button>
            </div>
          ) : null}
          onOpenChange={(open) => {
            if (!open) {
              restoreExpandedScreenshotFocusRef.current = true;
              setExpandedScreenshot(null);
            }
          }}
          onReturnFocus={() => {
            if (!restoreExpandedScreenshotFocusRef.current) return;
            restoreExpandedScreenshotFocusRef.current = false;
            const opener = expandedScreenshotOpenerRef.current;
            expandedScreenshotOpenerRef.current = null;
            if (opener?.isConnected) opener.focus();
          }}
        />
      ) : null}

      {/* Student Detail Drawer */}
      {selectedStudentRow && !selectedStudentDetailsRevoked && (
        selectedStudentRow.windowsBrowserMode ? <WindowsBrowserHistoryDrawer student={selectedStudentRow} onClose={closeStudentDetails} /> :
        <StudentDetailDrawer
          schoolId={activeSchoolId} contextAuthorityRevision={contextAuthorityRevision}
          student={selectedStudentRow}
          urlHistory={urlHistory}
          allowedDomains={settings?.allowedDomains || []}
          flightPaths={flightPaths}
          onClose={closeStudentDetails}
          activeClassName={effectiveActivity ? groups.find(g => g.id === effectiveActivity.groupId)?.name : null}
          teachingSessionId={effectiveAuthority?.teachingSessionId} supervisionContextId={scheduledSupervisionId}
          canViewHistoricalUsage={isAdmin}
          canViewChatTranscript={dashboardCapabilities.canUseTeacherFab || isAdmin}
          freshnessNowMs={freshnessNowMs}
        />
      )}


      <Dialog
        open={!!endClassTarget}
        onOpenChange={(open) => {
          if (!open && !endSessionMutation.isPending) setEndClassTarget(null);
        }}
      >
        <DialogContent className="max-w-md" data-testid="dialog-end-class">
          <DialogHeader>
            <DialogTitle>
              {isScheduledTeachingSession(endClassTarget) ? "End scheduled class early?" : "End class?"}
            </DialogTitle>
            <DialogDescription data-testid="text-end-class-consequence">
              {isScheduledTeachingSession(endClassTarget)
                ? "Monitoring and classroom controls will stop now. After a short telemetry-settlement window, the Session Summary will cover the scheduled start through now and be emailed; today’s block will not restart."
                : "Monitoring and classroom controls will stop now. The Session Summary will be generated after a short telemetry-settlement window, then emailed."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setEndClassTarget(null)}
              disabled={endSessionMutation.isPending}
              data-testid="button-cancel-end-class"
            >
              Keep Class Running
            </Button>
            <Button
              variant="destructive"
              onClick={() => endSessionMutation.mutate({ session: endClassTarget })}
              disabled={!endClassTarget?.id || endSessionMutation.isPending}
              data-testid="button-confirm-end-class"
            >
              {endSessionMutation.isPending ? "Ending Class..." : isScheduledTeachingSession(endClassTarget) ? "End Early & Email Summary" : "End Class & Email Summary"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showPastSessions} onOpenChange={setShowPastSessions}>
        <DialogContent className="max-w-2xl" data-testid="dialog-past-sessions">
          <DialogHeader>
            <DialogTitle>Past sessions</DialogTitle>
            <DialogDescription>Your recent class sessions and their Session Summaries.</DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-y-auto">
            {recentTeachingSessionsLoading ? (
              <p className="py-8 text-center text-sm text-muted-foreground">Loading past sessions…</p>
            ) : recentTeachingSessionsError ? (
              <p className="py-8 text-center text-sm text-destructive" role="alert" data-testid="past-sessions-error">
                Past sessions could not be loaded.
              </p>
            ) : recentTeachingSessions.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground" data-testid="past-sessions-empty">No past sessions yet.</p>
            ) : (
              <ul className="divide-y">
                {recentTeachingSessions.map((session) => {
                  const report = pastSessionReportPresentation(session);
                  const sessionName = session.className || 'Class';
                  return (
                    <li key={session.id} className="flex items-center gap-3 py-3" data-testid={`past-session-${session.id}`}>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium">{sessionName}</span>
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                            {isScheduledTeachingSession(session) ? 'Automatic' : 'Manual'}
                          </Badge>
                        </div>
                        <div className="text-xs text-muted-foreground">{formatPastSessionWindow(session)}</div>
                        <div className="text-xs text-muted-foreground" data-testid={`past-session-report-state-${session.id}`}>{report.label}</div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 shrink-0 text-xs"
                        disabled={!report.openable}
                        onClick={() => {
                          setShowPastSessions(false);
                          setSessionReportTarget({ id: session.id, name: session.className || 'Class' });
                        }}
                        data-testid={`button-open-session-report-${session.id}`}
                      >
                        {report.action}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowPastSessions(false)} data-testid="button-close-past-sessions">Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {sessionReportTarget && (
        <SessionMonitoringReportDialog
          target={sessionReportTarget}
          onClose={() => setSessionReportTarget(null)}
        />
      )}

      <Dialog
        open={showLogoutDialog}
        onOpenChange={(open) => {
          if (!logoutPending) setShowLogoutDialog(open);
        }}
      >
        <DialogContent className="max-w-md" data-testid="dialog-logout-active-session">
          <DialogHeader>
            <DialogTitle>Log out with an active class?</DialogTitle>
            <DialogDescription data-testid="text-logout-consequence">
              {activeSessionIsScheduled
                ? `Logging out will not end this scheduled class. The class and active controls will continue until ${activeSessionScheduledEnd || "the scheduled end"}, and the Session Summary will then be emailed automatically.`
                : "Logging out will not end this class or send its Session Summary. Choose End Class first if the class is finished."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowLogoutDialog(false)}
              disabled={logoutPending}
              data-testid="button-cancel-logout"
            >
              Stay Signed In
            </Button>
            <Button
              onClick={() => {
                setShowLogoutDialog(false);
                void performLogout();
              }}
              disabled={logoutPending}
              data-testid="button-confirm-logout"
            >
              {logoutPending ? "Logging Out..." : "Log Out Anyway"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!classStartOverlap} onOpenChange={(open) => { if (!open) setClassStartOverlap(null); }}>
        <DialogContent className="max-w-lg" data-testid="dialog-class-start-overlap">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              Some students are already active in another class
            </DialogTitle>
            <DialogDescription>
              {classStartOverlap?.totalOverlapCount || 0} student{classStartOverlap?.totalOverlapCount === 1 ? "" : "s"} from {classStartOverlap?.selectedClass?.name || "this class"} are currently active in another ClassPilot session. Starting anyway will move control for those students to you.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            {(classStartOverlap?.groups || []).map((group) => (
              <div key={group.sessionId} className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-sm dark:border-amber-900/60 dark:bg-amber-950/20">
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {group.teacherName} - {group.className} - {group.affectedCount} student{group.affectedCount === 1 ? "" : "s"}
                </div>
                {group.affectedStudents?.length > 0 && (
                  <div className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    {group.affectedStudents.map((student) => student.studentName).join(", ")}
                    {group.affectedCount > group.affectedStudents.length ? `, +${group.affectedCount - group.affectedStudents.length} more` : ""}
                  </div>
                )}
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setClassStartOverlap(null)} data-testid="button-cancel-overlap-start">
              Cancel
            </Button>
            <Button
              onClick={() => {
                const groupId = classStartOverlap?.request?.groupId || classStartOverlap?.selectedClass?.id;
                if (!groupId) return;
                startSessionMutation.mutate({ ...classStartOverlap?.request, groupId, acknowledgeOverlap: true });
              }}
              disabled={startSessionMutation.isPending}
              data-testid="button-confirm-overlap-start"
            >
              Start Anyway
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!classResyncOverlap} onOpenChange={(open) => { if (!open) setClassResyncOverlap(null); }}>
        <DialogContent className="max-w-lg" data-testid="dialog-class-resync-overlap">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              Some students are active in another class
            </DialogTitle>
            <DialogDescription>
              {classResyncOverlap?.activeElsewhere || 0} student{classResyncOverlap?.activeElsewhere === 1 ? "" : "s"} from this roster are currently active in another ClassPilot session. Resyncing anyway will move ClassPilot control for those students back to this class.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            {(classResyncOverlap?.conflicts || []).map((group) => (
              <div key={group.sessionId} className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-sm dark:border-amber-900/60 dark:bg-amber-950/20">
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {group.teacherName} - {group.className} - {group.affectedCount} student{group.affectedCount === 1 ? "" : "s"}
                </div>
                {group.affectedStudents?.length > 0 && (
                  <div className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    {group.affectedStudents.map((student) => student.studentName).join(", ")}
                    {group.affectedCount > group.affectedStudents.length ? `, +${group.affectedCount - group.affectedStudents.length} more` : ""}
                  </div>
                )}
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setClassResyncOverlap(null)} data-testid="button-cancel-resync-overlap">
              Cancel
            </Button>
            <Button
              onClick={() => {
                const sessionId = classResyncOverlap?.request?.sessionId || activeSession?.id;
                if (!sessionId) return;
                resyncSessionMutation.mutate({ sessionId, acknowledgeOverlap: true });
              }}
              disabled={resyncSessionMutation.isPending}
              data-testid="button-confirm-resync-overlap"
            >
              Resync Anyway
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Grade Management Dialog */}
      <Dialog open={showGradeDialog} onOpenChange={setShowGradeDialog}>
        <DialogContent data-testid="dialog-manage-grades">
          <DialogHeader><DialogTitle>Manage Grade Levels</DialogTitle><DialogDescription>Add or remove grade levels that appear as filter tabs on the dashboard</DialogDescription></DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Current Grade Levels</Label>
              {gradeSettingsQuery.isError && <p role="alert">Grades could not be loaded. <Button variant="link" onClick={() => gradeSettingsQuery.refetch()}>Retry</Button></p>}
              <div className="flex flex-wrap gap-2">
                {gradeSettingsQuery.data?.gradeLevels?.map((grade) => (
                  <Badge key={grade} variant="secondary" className="text-sm px-3 py-1" data-testid={`badge-grade-${grade}`}>
                    {grade}<button onClick={() => handleDeleteGrade(grade)} className="ml-2 hover:text-destructive" data-testid={`button-delete-grade-${grade}`}><X className="h-3 w-3" /></button>
                  </Badge>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-grade">Add New Grade Level</Label>
              <div className="flex gap-2">
                <Input id="new-grade" disabled={updateGradesMutation.isPending} placeholder="e.g., 5th, K, Pre-K" value={newGrade} onChange={(e) => setNewGrade(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') handleAddGrade(); }} data-testid="input-new-grade" />
                <Button onClick={handleAddGrade} disabled={updateGradesMutation.isPending || !gradeSettingsQuery.data || gradeSettingsQuery.isFetching} data-testid="button-add-grade"><Plus className="h-4 w-4 mr-2" />Add</Button>
              </div>
            </div>
          </div>
          <DialogFooter><Button variant="outline" onClick={() => { setShowGradeDialog(false); setNewGrade(""); }} data-testid="button-close-grade-dialog">Done</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      {roomClaimStudents?.scopeKey === roomDialogScopeKey && <TemporaryRoomDialog open students={roomClaimStudents.students} room={roomActivity} schoolId={activeSchoolId}
        onOpenChange={open => { if (!open) { setRoomClaimStudents(null); setQuickClaimStudentId(null); } }}
        onCommitted={async result => {
          if (roomDialogScopeRef.current !== roomDialogScopeKey) return;
          setRoomClaimStudents(null); setQuickClaimStudentId(null); clearSelection();
          setOwnActivitySelection(null); setAdminObservedSessionId(null); setStudentView('claimed');
          await refreshDashboardActivity({ cancelRefetch: true });
          void queryClient.invalidateQueries({ queryKey: summaryQueryKey, exact: true });
          void queryClient.invalidateQueries({ queryKey: ['/api/students-aggregated'] });
          if (result?.uncertain) toast({ title: 'Room refreshed', description: 'Review your current room before claiming again.' });
        }} />}
      {roomEndTimeOpen?.scopeKey === roomDialogScopeKey && roomActivity && <SupervisionSessionDialog open action="end_time" context={roomActivity}
        onOpenChange={open => setRoomEndTimeOpen(open ? { scopeKey: roomDialogScopeKey } : false)} onSuccess={() => {
          if (roomDialogScopeRef.current !== roomDialogScopeKey) return;
          setRoomEndTimeOpen(false); void refreshDashboardActivity({ cancelRefetch: true });
        }} />}
      {showRerouteDialog?.scopeKey === roomDialogScopeKey && showRerouteDialog.authorityKey === activityScopeKey && !dashboardCapabilities.observedOtherClass && (
        <SupervisionSessionDialog open action="send" onOpenChange={open => { if (!open) setShowRerouteDialog(false); }}
          students={showRerouteDialog.students}
          onSuccess={(result) => {
            if (roomDialogScopeRef.current !== showRerouteDialog.scopeKey || activityScopeRef.current !== showRerouteDialog.authorityKey) return;
            clearSelection();
            if (result?.uncertain) toast({ title: 'Supervision refreshed', description: 'Check current student assignments before sending again.' });
          }} />
      )}

      <Dialog open={showSignOutDialog} onOpenChange={setShowSignOutDialog}>
        <DialogContent data-testid="dialog-sign-out-students">
          <DialogHeader>
            <DialogTitle>Sign out selected students?</DialogTitle>
            <DialogDescription>
              Target: {signOutTargetSnapshot || signOutSelectionLabel}. This will sign {signOutSelectedCount} selected student{signOutSelectedCount === 1 ? "" : "s"} out of ClassPilot on their current Chromebook{signOutSelectedCount === 1 ? "" : "s"}. They will need to sign back in before monitoring, messaging, and hand raising resume.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowSignOutDialog(false)} disabled={signOutStudentsMutation.isPending}>
              Cancel
            </Button>
            <Button
              onClick={() => signOutStudentsMutation.mutate()}
              disabled={!canSignOutSelectedStudents || signOutStudentsMutation.isPending}
              data-testid="button-confirm-sign-out-students"
              className="border border-gray-300 bg-gray-200 text-black hover:bg-gray-300 hover:text-black disabled:opacity-40"
            >
              <LogOut className="h-4 w-4 mr-2" />
              Student Sign Out
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Open Tab Dialog */}
      <Dialog open={showOpenTabDialog} onOpenChange={(open) => (open ? setShowOpenTabDialog(true) : closeRecipientDialog('open-tab'))}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" onOpenAutoFocus={focusRecipientDialogField} data-testid="dialog-open-tab">
          <DialogHeader><DialogTitle>Open Tab on Student Devices</DialogTitle></DialogHeader>
          <CommandRecipients summaryAs={DialogDescription} {...recipientDialogProps('open-tab')} />
          <div className="space-y-4 py-4">
            <AppPicker key={commandControlScopeKey} selectedUrl={openTabUrl} disabled={openTabMutation.isPending}
              onSelect={(app) => setOpenTabUrl(app.launchUrl)} />
            <div className="space-y-2">
              <Label htmlFor="open-tab-url">URL to Open</Label>
              <Input id="open-tab-url" type="url" placeholder="https://example.com" value={openTabUrl} onChange={(e) => setOpenTabUrl(e.target.value)} onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing || openTabMutation.isPending) return;
                if (e.repeat) { e.preventDefault(); return; }
                if (recipientConfirmPending('open-tab')) { e.preventDefault(); focusRecipientSendButton(e); return; }
                handleOpenTab();
              }} data-recipient-autofocus="" data-testid="input-open-tab-url" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => closeRecipientDialog('open-tab')} data-testid="button-cancel-open-tab">Cancel</Button>
            <Button onClick={handleOpenTab} onKeyDown={ignoreHeldEnter} disabled={openTabMutation.isPending} data-recipient-send="" data-testid="button-confirm-open-tab"><MonitorPlay className="h-4 w-4 mr-2" />{recipientSendLabel('open-tab', 'Open Tab')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Waypoint (lock-screen) Dialog */}
      <Dialog open={showLockScreenDialog} onOpenChange={(open) => open ? setShowLockScreenDialog(true) : closeRecipientDialog('lock-screen')}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto" data-testid="dialog-lock-screen">
          <DialogHeader>
            <DialogTitle>Set Focus</DialogTitle>
            <DialogDescription className="space-y-1">
              <span className="block" data-testid="waypoint-domain-preservation-message">
                {waypointDomainRestrictionMessage}
              </span>
            </DialogDescription>
          </DialogHeader>
          <CommandRecipients {...recipientDialogProps('lock-screen')} snapshot={focusCheckedSnapshot} showList={false} />
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm">
                <input type="radio" name="lock-screen-mode" value="current" checked={lockScreenMode === "current"} onChange={() => setLockScreenMode("current")} data-testid="radio-lock-screen-current" />
                Each student's current website
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="radio" name="lock-screen-mode" value="url" checked={lockScreenMode === "url"} onChange={() => setLockScreenMode("url")} data-testid="radio-lock-screen-specific" />
                A specific domain or URL for checked students
              </label>
            </div>
            {lockScreenMode === "current" && focusSignedOutRecipientCount > 0 && (
              <p className="text-xs text-amber-700 dark:text-amber-300" data-testid="waypoint-current-page-skipped-count">
                {focusSignedOutRecipientCount} signed-out student{focusSignedOutRecipientCount === 1 ? '' : 's'} will be skipped because no current page exists before sign-in. Choose a specific URL to save their Focus.
              </p>
            )}
            {lockScreenMode === 'current' && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">Browsing stays on each student’s current website, which may differ across the class. Sign-in pages may be skipped.</p>
              </div>
            )}
            {lockScreenMode === "url" && (
              <div className="space-y-2">
                <AppPicker key={commandControlScopeKey} selectedUrl={lockScreenUrl} disabled={lockScreenMutation.isPending}
                  onSelect={(app) => setLockScreenUrl(app.launchUrl)} />
                <Label htmlFor="lock-screen-url">Domain or URL</Label>
                <Input id="lock-screen-url" type="url" placeholder="ixl.com" value={lockScreenUrl} onChange={(e) => setLockScreenUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (e.repeat) return; if (recipientConfirmPending('lock-screen')) focusRecipientSendButton(e); else handleConfirmLockScreen(e); } }} data-testid="input-lock-screen-url" />
                <p className="text-xs text-muted-foreground">{classroomFocusRequested ? "Classroom includes each student's own courses and assigned websites reviewed below." : preciseRestrictionResourcesEnabled && lockScreenBoundary === 'resource'
                  ? 'The full URL is the landing page. Review below to see the item or Section students can use.'
                  : lockScreenEffectiveBoundary === 'website' && isClassroomFocusUrl(lockScreenUrl)
                    ? 'Classroom includes Google work apps and all files in those apps with ClassPilot extension 3.0.9 or newer. Google Search stays blocked.'
                  : DOMAIN_RESTRICTION_URL_HELP}</p>
                {preciseRestrictionResourcesEnabled && (
                  <fieldset className="space-y-2 pt-1" data-testid="lock-screen-boundary">
                    <legend className="text-sm font-medium">Students can use</legend>
                    <label className="flex items-start gap-2 text-sm">
                      <input type="radio" name="lock-screen-boundary" value="website" checked={lockScreenBoundary === "website"} onChange={() => setLockScreenBoundary("website")} data-testid="radio-lock-screen-boundary-website" />
                      <span>Entire website<span className="block text-xs text-muted-foreground">Students may move anywhere on this site.</span></span>
                    </label>
                    <label className="flex items-start gap-2 text-sm">
                      <input type="radio" name="lock-screen-boundary" value="resource" checked={lockScreenBoundary === "resource"} onChange={() => setLockScreenBoundary("resource")} data-testid="radio-lock-screen-boundary-resource" />
                      <span>This resource only<span className="block text-xs text-muted-foreground">One video, document or form; other links define a Section and paths below it. Review its scope first. Students whose ClassPilot extension needs an update are listed and keep their current restriction.</span></span>
                    </label>
                  </fieldset>
                )}
                {classroomFocusRequested ? <>
                  {!classroomFocusAuthority && <p role="alert" className="text-sm text-destructive">Choose students from one supervision group and open Focus again to review their Classroom access.</p>}
                  {classroomFocusUnsupportedNames.length > 0 && <p role="alert" className="text-sm text-destructive" data-testid="classroom-focus-extension-required">
                    ClassPilot extension update required for {classroomFocusUnsupportedNames.join(', ')} before Classroom Focus can be applied. Their current restrictions stay in place.
                  </p>}
                  {classroomFocusAuthority && classroomFocusUnsupportedNames.length === 0 && <StudentClassroomAccessReview review={classroomFocusPreview} testId="classroom-focus-review" disabled={lockScreenMutation.isPending} />}
                </> : <RestrictionScopeReview review={waypointPreview} disabled={!lockScreenUrl.trim() || lockScreenMutation.isPending} />}
              </div>
            )}
            {focusSiteRows.length > 0 && (
              <ClassroomSiteReview rows={focusSiteRows} excludedIds={focusEntry.excludedRecipientIds}
                unavailableIds={focusEntry.unavailableIds} onIncludeChange={(id, checked) => toggleRestrictionRecipient('lock-screen', id, checked)}
                disabled={lockScreenMutation.isPending} />
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => closeRecipientDialog('lock-screen')} data-testid="button-cancel-lock-screen">Cancel</Button>
            <Button onClick={handleConfirmLockScreen} onKeyDown={ignoreHeldEnter} data-recipient-send="" disabled={!focusCheckedCount || lockScreenMutation.isPending || classroomFocusApplyUnavailable || waypointPreview.pending || (waypointReviewRequired && !waypointPreview.preview)} data-testid="button-confirm-lock-screen"><Lock className="h-4 w-4 mr-2" />{recipientSendLabel('lock-screen', `Set Focus for ${focusCheckedCount} ${focusCheckedCount === 1 ? 'student' : 'students'}`)}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showStopFocusDialog} onOpenChange={(open) => open ? setShowStopFocusDialog(true) : closeRecipientDialog('stop-focus')}>
        <DialogContent data-testid="dialog-stop-focus">
          <DialogHeader><DialogTitle>Stop Focus</DialogTitle><DialogDescription>Stop Focus for exactly these students, including students who reconnect later. Flight Paths and block lists stay in place.</DialogDescription></DialogHeader>
          <CommandRecipients {...recipientDialogProps('stop-focus')} />
          <DialogFooter>
            <Button variant="outline" onClick={() => closeRecipientDialog('stop-focus')}>Cancel</Button>
            <Button disabled={unlockScreenMutation.isPending} onClick={handleStopFocus} onKeyDown={ignoreHeldEnter} data-recipient-send="" data-testid="button-confirm-stop-focus">{recipientSendLabel('stop-focus', 'Stop Focus')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Tabs Dialog */}
      <Dialog open={showCloseTabsDialog} onOpenChange={(open) => (open ? setShowCloseTabsDialog(true) : closeManageTabsDialog())}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-3xl overflow-y-auto" onOpenAutoFocus={focusRecipientDialogField} data-testid="dialog-tabs">
          <DialogHeader><DialogTitle>Manage Tabs ({openTabs.length})</DialogTitle>{manageTabsStudentIds ? <DialogDescription>{manageTabsTargetLabel}</DialogDescription> : null}</DialogHeader>
          {manageTabsStudentIds ? null : <CommandRecipients summaryAs={DialogDescription} offerCancel={false} {...recipientDialogProps('manage-tabs')} />}
          <div className="space-y-4 py-4">
            {openTabs.length === 0 ? (
              <p className="text-sm text-muted-foreground py-8 text-center">No tabs are currently open for this target</p>
            ) : (
              <>
                <div className="flex items-center gap-2 mb-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setSelectedTabsToClose(new Set(openTabs.filter((tab) => exactTabCloseCapability(tab).enabled).map(tabSelectionKey)))} data-recipient-autofocus="" data-testid="button-select-all-tabs" className="h-8"><CheckSquare className="h-3 w-3 mr-1" />Select Exact-Close Tabs</Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => setSelectedTabsToClose(new Set())} data-testid="button-clear-tabs" className="h-8"><XSquare className="h-3 w-3 mr-1" />Clear</Button>
                  <span className="text-xs text-muted-foreground ml-auto">{selectedTabsToClose.size} selected</span>
                </div>
                <div className="border rounded-md max-h-80 overflow-y-auto divide-y">
                  {Object.values(openTabsByStudent).map((group) => (
                    <div key={group.studentId} className="bg-background">
                      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-muted/40">
                        <div className="min-w-0 text-sm font-semibold">{group.studentName || "Unnamed Student"}</div>
                        <Button type="button" variant="ghost" size="sm" className="h-7 text-xs text-destructive hover:text-destructive" onClick={() => closeTabsMutation.mutate({ closeAll: true, studentIds: [group.studentId] })} disabled={closeTabsMutation.isPending}>
                          Close all (bulk)
                        </Button>
                      </div>
                      {group.tabs.map((tab, tabIndex) => {
                        const exactCapability = exactTabCloseCapability(tab);
                        const tabCapability = exactTabCapability(tab);
                        const compositeKey = tabSelectionKey(tab);
                        const hostname = (() => { try { return new URL(tab.url).hostname; } catch { return tab.url; } })();
                        return (
                          <div key={compositeKey || `${tab.studentId}-legacy-${tabIndex}`} className="grid grid-cols-[16px_minmax(0,1fr)_28px] sm:grid-cols-[16px_minmax(0,1fr)_auto_28px] items-center gap-2 p-3 hover:bg-muted/50 group" data-testid={`tab-row-${tab.studentId}-${tab.tabRef || tabIndex}`}>
                            <input type="checkbox" className="h-4 w-4 shrink-0" disabled={!exactCapability.enabled} checked={Boolean(compositeKey && selectedTabsToClose.has(compositeKey))} onChange={(e) => { if (!compositeKey) return; const newSet = new Set(selectedTabsToClose); if (e.target.checked) newSet.add(compositeKey); else newSet.delete(compositeKey); setSelectedTabsToClose(newSet); }} title={exactCapability.reason || 'Select this exact tab'} data-testid={`checkbox-tab-${tab.tabRef || tabIndex}`} />
                            <div className="min-w-0">
                              <div className="flex items-center gap-2"><span className="text-sm font-medium truncate">{tab.title}</span>{tab.active && <Badge variant="secondary" className="text-[10px] px-1.5 py-0">Active</Badge>}</div>
                              <div className="text-xs text-muted-foreground truncate">{hostname}</div>
                              {!exactCapability.enabled ? <div className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">{exactCapability.reason}</div> : null}
                            </div>
                            <div className="col-span-2 col-start-2 row-start-2 sm:col-span-1 sm:col-start-3 sm:row-start-1 flex flex-wrap gap-1">
                              {dashboardCapabilities.allows('activate-tab') && <Button type="button" variant="outline" size="sm" className="h-7 text-xs" disabled={bringForwardMutation.isPending || !tabCapability.enabled} title={tabCapability.reason || 'Bring this exact tab forward once'} onClick={() => bringForwardMutation.mutate({ tab })} data-testid={`button-bring-forward-${tab.tabRef || tabIndex}`}>Bring Forward</Button>}
                            </div>
                            <Button type="button" variant="ghost" size="icon" className="col-start-3 row-start-1 sm:col-start-4 h-7 w-7 shrink-0 opacity-50 group-hover:opacity-100 hover:bg-destructive/10 hover:text-destructive" onClick={() => handleCloseSingleTab(tab)} disabled={closeTabsMutation.isPending || !exactCapability.enabled} title={exactCapability.reason || 'Close this exact tab'} data-testid={`button-close-tab-${tab.tabRef || tabIndex}`}>
                              <X className="h-4 w-4" />
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
          {lastTabActionResult && <div className="rounded-md border p-3 text-sm space-y-1" aria-live="polite" data-testid="tab-command-results">
            <p className="font-medium">{tabActionFeedback(lastTabActionResult).title}</p>
            {(lastTabActionResult.command?.targets || lastTabActionResult.targets || []).map((target) => <p key={`${target.commandId || ''}:${target.studentId}`} data-testid={`tab-result-${target.studentId}`}>
              {lastTabActionResult.studentNames?.[target.studentId] || 'Student'}: {target.status || 'pending'}{target.errorMessage ? ` — ${target.errorMessage}` : ''}
            </p>)}
          </div>}
          {dashboardCapabilities.allows('limit-tabs') && (
            <div className="flex flex-wrap items-end gap-2 rounded-md border border-border/40 bg-muted/20 p-3" data-testid="tab-limit-controls">
              <div className="min-w-[160px] flex-1">
                <Label htmlFor="input-tab-limit" className="text-xs">Tab limit for {manageTabsTargetLabel}</Label>
                <Input
                  id="input-tab-limit"
                  type="number"
                  min={1}
                  max={100}
                  inputMode="numeric"
                  placeholder="No limit"
                  value={tabLimitDraft}
                  onChange={(event) => setTabLimitDraft(event.target.value)}
                  className="mt-1 h-8"
                  data-recipient-autofocus=""
                  data-testid="input-tab-limit"
                />
              </div>
              <Button type="button" size="sm" onClick={handleApplyTabLimit} onKeyDown={ignoreHeldEnter} disabled={limitTabsMutation.isPending || !tabLimitCommandPayload(tabLimitDraft)?.maxTabs} title="Cap how many tabs these students can keep open" data-testid="button-apply-tab-limit">{recipientSendLabel('manage-tabs', 'Limit tabs', 'limit-tabs')}</Button>
              <Button type="button" size="sm" variant="ghost" onClick={handleClearTabLimit} onKeyDown={ignoreHeldEnter} disabled={limitTabsMutation.isPending} title="Remove the tab limit for these students" data-testid="button-clear-tab-limit">{recipientSendLabel('manage-tabs', 'Clear limit', 'clear-tab-limit')}</Button>
            </div>
          )}
          <DialogFooter className="flex-col sm:flex-row gap-2">
            <Button variant="outline" onClick={closeManageTabsDialog} data-testid="button-close-tabs-dialog">Done</Button>
            {selectedTabsToClose.size > 0 && <Button variant="destructive" onClick={handleCloseTabs} disabled={closeTabsMutation.isPending} data-testid="button-close-selected-tabs"><X className="h-4 w-4 mr-2" />Close Selected ({selectedTabsToClose.size})</Button>}
            {openTabs.length > 0 && <Button variant="destructive" onClick={handleCloseAllTabs} onKeyDown={ignoreHeldEnter} disabled={closeTabsMutation.isPending} title="Bulk close remains available for older extension versions" data-testid="button-close-all-tabs"><TabletSmartphone className="h-4 w-4 mr-2" />{recipientSendLabel('manage-tabs', 'Close All Tabs (bulk)', 'close-all-tabs')}</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Apply Flight Path Dialog */}
      <Dialog open={showApplyFlightPathDialog} onOpenChange={(open) => (open ? setShowApplyFlightPathDialog(true) : closeRecipientDialog('flight-path'))}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" onOpenAutoFocus={focusRecipientDialogField} data-testid="dialog-apply-flight-path">
          <DialogHeader>
            <DialogTitle>Apply Flight Path to Students</DialogTitle>
          </DialogHeader>
          <CommandRecipients summaryAs={DialogDescription} {...recipientDialogProps('flight-path')} snapshot={flightPathCheckedSnapshot} showList={false} />
          {flightPathCheckedIds.length > 0 && (
            <p className="text-sm text-muted-foreground" data-testid="flight-path-domain-preservation-message">
              {flightPathDomainRestrictionMessage}
            </p>
          )}
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="flight-path-select">Select Flight Path</Label>
              <Select value={selectedFlightPathId} onValueChange={changeSelectedFlightPath} disabled={applyFlightPathMutation.isPending}>
                <SelectTrigger id="flight-path-select" data-recipient-autofocus="" data-testid="select-flight-path"><SelectValue placeholder="Choose a flight path" /></SelectTrigger>
                <SelectContent>
                  {flightPaths.map((fp) => {
                    const applicability = flightPathApplyCapability(fp, { preciseResourcesEnabled: preciseRestrictionResourcesEnabled });
                    const badge = teachingResourceBadge(fp);
                    return (
                      <SelectItem
                        key={fp.id}
                        value={fp.id}
                        disabled={!applicability.enabled}
                        data-testid={`option-flight-path-${fp.id}`}
                      >
                        {fp.flightPathName}{badge ? <span className="ml-2 text-xs text-muted-foreground" data-testid={`option-flight-path-badge-${fp.id}`}>{badge}</span> : null}{applicability.enabled ? '' : ' (add an allowed website or resource)'}
                      </SelectItem>
                    );
                  })}
                  {flightPaths.length === 0 && <div className="p-2 text-sm text-muted-foreground">No flight paths available</div>}
                </SelectContent>
              </Select>
              {selectedFlightPathId && (() => {
                const fp = selectedFlightPath;
                const effectiveDomains = fp?.effectiveAllowedDomains ?? fp?.allowedDomains ?? [];
                return fp ? (
                  <div className="mt-2 p-3 bg-muted/30 rounded-md">
                    <p className="text-xs font-medium mb-1">Description:</p><p className="text-xs text-muted-foreground mb-2">{fp.description || "No description provided"}</p>
                    {effectiveDomains.length > 0 && <>
                      <p className="text-xs font-medium mb-1">Allowed Domains ({effectiveDomains.length}):</p>
                      <div className="flex flex-wrap gap-1">{effectiveDomains.map((domain, idx) => (<Badge key={idx} variant="secondary" className="text-xs">{domain}</Badge>))}</div>
                    </>}
                    {preciseRestrictionResourcesEnabled && fp.resources?.length > 0 && <p className="mt-2 text-xs text-muted-foreground">
                      Allowed resources ({fp.resources.length})
                    </p>}
                    {!selectedFlightPathApplicability.enabled && <p className="text-xs text-destructive">{selectedFlightPathApplicability.reason}</p>}
                    {flightPathIncludesClassroom(fp) && <p className="mt-2 text-xs text-muted-foreground">{studentClassroomAccessEnabled
                      ? "Classroom includes each student's own Google Classroom courses and reviewed assigned work. Google Search stays blocked."
                      : "Classroom includes Google work apps. Access to assigned outside websites requires your school to activate expanded Classroom access."}</p>}
                  </div>
                ) : null;
              })()}
            </div>
            {flightPathLaunchUrl && (
              <p className="text-xs text-muted-foreground break-all" data-testid="flight-path-starting-page">
                Starting page when no allowed tab is open: {flightPathLaunchUrl}
              </p>
            )}
            {flightPathEntry && (
              <ClassroomSiteReview flightPath rows={flightPathSiteRows} excludedIds={flightPathEntry.excludedRecipientIds}
                unavailableIds={flightPathEntry.unavailableIds} disabled={applyFlightPathMutation.isPending}
                onIncludeChange={(id, checked) => toggleRestrictionRecipient('flight-path', id, checked)} />
            )}
            {classroomFlightPathRequested && flightPathCheckedIds.length > 0 && <>
              {!classroomFlightPathAuthority && <p role="alert" className="text-sm text-destructive">Choose students from one supervision group and open Apply Flight Path again to review Classroom access.</p>}
              {classroomFlightPathUnsupportedNames.length > 0 && <p role="alert" className="text-sm text-destructive" data-testid="classroom-flight-path-extension-required">ClassPilot extension update required for {classroomFlightPathUnsupportedNames.join(', ')} before Classroom access can be applied. Their current restrictions stay in place.</p>}
              {classroomFlightPathAuthority && classroomFlightPathUnsupportedNames.length === 0 && <StudentClassroomAccessReview review={classroomFlightPathPreview} disabled={applyFlightPathMutation.isPending} />}
            </>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => closeRecipientDialog('flight-path')} data-testid="button-cancel-apply-flight-path">Cancel</Button>
            <Button
              onClick={handleApplyFlightPath}
              disabled={
                applyFlightPathMutation.isPending
                || !flightPathCheckedIds.length
                || !selectedFlightPathApplicability.enabled
                || classroomFlightPathApplyUnavailable
              }
              onKeyDown={ignoreHeldEnter} data-recipient-send=""
              data-testid="button-confirm-apply-flight-path"
            ><Layers className="h-4 w-4 mr-2" />{recipientSendLabel('flight-path', 'Apply Flight Path')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Flight Path Viewer Dialog */}
      <Dialog open={showFlightPathViewerDialog} onOpenChange={setShowFlightPathViewerDialog}>
        <DialogContent className="max-w-2xl" data-testid="dialog-flight-path-viewer">
          <DialogHeader><DialogTitle>Flight Path Status</DialogTitle><DialogDescription>View which flight paths students are currently on</DialogDescription></DialogHeader>
          <div className="max-h-[400px] overflow-y-auto">
            <table className="w-full">
              <thead className="border-b sticky top-0 bg-background"><tr><th className="text-left p-2 text-sm font-medium">Student</th><th className="text-left p-2 text-sm font-medium">Flight Path</th><th className="text-left p-2 text-sm font-medium">Status</th><th className="text-left p-2 text-sm font-medium">Actions</th></tr></thead>
              <tbody>
                {students.map((student) => {
                  const lateSignInTarget = isStudentLateSignInRestrictionEligible(student);
                  const effectiveRestrictions = effectiveStudentRestrictions(student);
                  const canClearWaypoint = lateSignInTarget
                    || studentSupportsCapability(student, 'screenOnlyUnlockV1');
                  return (
                    <tr key={student.studentId} className="border-b" data-testid={`row-student-${student.studentId}`}>
                      <td className="p-2 text-sm">{student.studentName}</td>
                      <td className="p-2">{effectiveRestrictions.flightPathActive ? <Badge variant="secondary" className="text-xs" data-testid={`badge-flight-path-${student.studentId}`}>{effectiveRestrictions.flightPathName || 'Active Flight Path'}</Badge> : <span className="text-xs text-muted-foreground">No flight path</span>}</td>
                      <td className="p-2"><Badge variant={student.status === 'online' ? 'default' : student.status === 'idle' ? 'secondary' : 'outline'} className="text-xs" data-testid={`badge-status-${student.studentId}`}>{student.status}</Badge></td>
                      <td className="p-2">
                        {effectiveRestrictions.flightPathActive && (student.isLoggedIn || lateSignInTarget) ? (
                          <Button size="sm" variant="ghost" onClick={() => handleRemoveFlightPath(student.studentId)} disabled={removeFlightPathMutation.isPending} data-testid={`button-remove-flight-path-${student.studentId}`} className="h-7 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"><X className="h-3 w-3 mr-1" />Remove</Button>
                        ) : effectiveRestrictions.screenLockActive && (student.isLoggedIn || lateSignInTarget) ? (
                          <Button size="sm" variant="outline" onClick={() => unlockScreenMutation.mutate({ studentIds: [student.studentId] })} disabled={unlockScreenMutation.isPending || !canClearWaypoint} title={canClearWaypoint ? 'Stop Focus (screen only)' : 'ClassPilot extension 2.6.0 or newer is required'} data-testid={`button-unlock-screen-${student.studentId}`} className="h-7 px-2 text-xs"><Unlock className="h-3 w-3 mr-1" />{canClearWaypoint ? 'Stop Focus' : 'Update Required'}</Button>
                        ) : <span className="text-xs text-muted-foreground">&mdash;</span>}
                      </td>
                    </tr>
                  );
                })}
                {students.length === 0 && <tr><td colSpan={4} className="p-4 text-center text-sm text-muted-foreground">No students found</td></tr>}
              </tbody>
            </table>
          </div>
          <DialogFooter><Button onClick={() => setShowFlightPathViewerDialog(false)} data-testid="button-close-flight-path-viewer">Close</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Apply Block List Dialog */}
      <Dialog open={showApplyBlockListDialog} onOpenChange={(open) => (open ? setShowApplyBlockListDialog(true) : closeRecipientDialog('block-list'))}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" onOpenAutoFocus={focusRecipientDialogField} data-testid="dialog-apply-block-list">
          <DialogHeader><DialogTitle>Apply Block List to Students</DialogTitle></DialogHeader>
          <CommandRecipients summaryAs={DialogDescription} {...recipientDialogProps('block-list')} />
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="block-list-select">Select Block List</Label>
              <Select value={selectedBlockListId} onValueChange={setSelectedBlockListId}>
                <SelectTrigger id="block-list-select" data-recipient-autofocus="" data-testid="select-block-list"><SelectValue placeholder="Choose a block list" /></SelectTrigger>
                <SelectContent>
                  {blockLists.map((bl) => {
                    const badge = teachingResourceBadge(bl);
                    return (
                      <SelectItem key={bl.id} value={bl.id} data-testid={`option-block-list-${bl.id}`}>
                        {bl.name}{badge ? <span className="ml-2 text-xs text-muted-foreground" data-testid={`option-block-list-badge-${bl.id}`}>{badge}</span> : null}
                      </SelectItem>
                    );
                  })}
                  {blockLists.length === 0 && <div className="p-2 text-sm text-muted-foreground">No block lists available. Create one in Teaching tools.</div>}
                </SelectContent>
              </Select>
              {selectedBlockListId && (() => {
                const bl = blockLists.find(b => b.id === selectedBlockListId);
                return bl ? (
                  <div className="mt-2 p-3 bg-muted/30 rounded-md">
                    <p className="text-xs font-medium mb-1">Description:</p><p className="text-xs text-muted-foreground mb-2">{bl.description || "No description provided"}</p>
                    <p className="text-xs font-medium mb-1">Blocked Domains ({bl.blockedDomains?.length || 0}):</p>
                    <div className="flex flex-wrap gap-1">{bl.blockedDomains && bl.blockedDomains.length > 0 ? bl.blockedDomains.map((domain, idx) => (<Badge key={idx} variant="destructive" className="text-xs">{domain}</Badge>)) : <p className="text-xs text-muted-foreground">No domains</p>}</div>
                  </div>
                ) : null;
              })()}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => closeRecipientDialog('block-list')} data-testid="button-cancel-apply-block-list">Cancel</Button>
            <Button onClick={handleApplyBlockList} onKeyDown={ignoreHeldEnter} disabled={applyBlockListMutation.isPending || !selectedBlockListId} data-recipient-send="" data-testid="button-confirm-apply-block-list"><ShieldBan className="h-4 w-4 mr-2" />{recipientSendLabel('block-list', 'Apply Block List')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Block List Viewer Dialog */}
      <Dialog open={showBlockListViewerDialog} onOpenChange={setShowBlockListViewerDialog}>
        <DialogContent className="max-w-2xl" data-testid="dialog-block-list-viewer">
          <DialogHeader><DialogTitle>Block List Status</DialogTitle><DialogDescription>{lateSignInRestrictionsEnabled ? 'Manage teacher-applied block lists. Saved restrictions may remain pending until a signed-out student returns.' : 'Manage active block lists for your online students.'}</DialogDescription></DialogHeader>
          <div className="space-y-4">
            <div className="flex items-center justify-between p-3 bg-muted/30 rounded-md">
              {/* It removes the block list from the current target (ticks, then group, then class), so it names that target. */}
              <div><p className="text-sm font-medium">Remove Block List from the current target</p><p className="text-xs text-muted-foreground"><span data-testid="text-remove-block-list-target">Target: {displayedTargetBannerLabel}.</span> {lateSignInRestrictionsEnabled ? 'This removes the teacher-applied block list from eligible online and signed-out students.' : 'This removes the teacher-applied block list from eligible online students.'}</p></div>
              <Button variant="outline" size="sm" onClick={handleRemoveBlockList} disabled={removeBlockListMutation.isPending} className="text-destructive hover:text-destructive" data-testid="button-remove-all-block-lists"><X className="h-4 w-4 mr-2" />Remove</Button>
            </div>
            <div className="border-t pt-4">
              <p className="text-sm font-medium mb-2">{blockLists.some((bl) => bl.fromSchoolLibrary) ? 'Your Block Lists and School Library' : 'Your Block Lists'}</p>
              {blockLists.length === 0 ? <p className="text-sm text-muted-foreground">No block lists created yet. Create one in Teaching tools.</p> : (
                <div className="space-y-2 max-h-[250px] overflow-y-auto">
                  {blockLists.map((bl) => (
                    <div key={bl.id} className="flex items-center justify-between p-3 border rounded-md" data-testid={`block-list-item-${bl.id}`}>
                      <div className="flex-1">
                        <p className="text-sm font-medium">{bl.name}{teachingResourceBadge(bl) ? <Badge variant="outline" className="ml-2 text-xs" data-testid={`block-list-item-badge-${bl.id}`}>{teachingResourceBadge(bl)}</Badge> : null}</p>
                        <div className="flex flex-wrap gap-1 mt-1">
                          {bl.blockedDomains?.slice(0, 3).map((domain, idx) => (<Badge key={idx} variant="secondary" className="text-xs">{domain}</Badge>))}
                          {(bl.blockedDomains?.length || 0) > 3 && <Badge variant="secondary" className="text-xs">+{(bl.blockedDomains?.length || 0) - 3} more</Badge>}
                        </div>
                      </div>
                      <Button variant="outline" size="sm" onClick={() => { if (!openRecipientDialog('block-list', 'apply-block-list')) return; setSelectedBlockListId(bl.id); setShowBlockListViewerDialog(false); }} data-testid={`button-quick-apply-${bl.id}`}><ShieldBan className="h-4 w-4 mr-2" />Apply</Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <DialogFooter><Button onClick={() => setShowBlockListViewerDialog(false)} data-testid="button-close-block-list-viewer">Close</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Send Message Dialog */}
      <Dialog open={showSendMessageDialog} onOpenChange={(open) => (open ? setShowSendMessageDialog(true) : closeRecipientDialog('message'))}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" onOpenAutoFocus={focusRecipientDialogField} data-testid="dialog-send-message">
          <DialogHeader>
            <DialogTitle>Send Message</DialogTitle>
          </DialogHeader>
          <CommandRecipients summaryAs={DialogDescription} {...recipientDialogProps('message')} />
          <div className="space-y-4">
            <textarea
              className="w-full min-h-[100px] p-3 border rounded-md text-sm resize-none focus:outline-none focus:ring-2 focus:ring-ring"
              placeholder="Type your message..."
              value={sendMessageText}
              onChange={(e) => setSendMessageText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (e.repeat) return;
                if (recipientConfirmPending('message')) focusRecipientSendButton(e);
                else handleSendMessage();
              }}
              data-recipient-autofocus=""
              data-testid="input-send-message"
            />
            <p className="text-xs text-muted-foreground" data-testid="send-message-hint">
              {recipientConfirmPending('message')
                ? `Press Enter to go to "Send to ${recipientSnapshot.confirmIds.length} available", Shift+Enter for new line`
                : 'Press Enter to send, Shift+Enter for new line'}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => closeRecipientDialog('message')}>Cancel</Button>
            <Button onClick={handleSendMessage} onKeyDown={ignoreHeldEnter} disabled={sendMessageMutation.isPending || !sendMessageText.trim()} data-recipient-send="" data-testid="button-confirm-send-message">
              <Send className="h-4 w-4 mr-2" />{recipientSendLabel('message', 'Send Message')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Attention Mode Dialog */}
      <Dialog open={showAttentionDialog} onOpenChange={(open) => (open ? setShowAttentionDialog(true) : closeRecipientDialog('attention'))}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" onOpenAutoFocus={focusRecipientDialogField} data-testid="dialog-attention-mode">
          <DialogHeader><DialogTitle>{attentionActive ? "Attention Restriction Saved" : "Attention Mode"}</DialogTitle>{attentionActive ? <DialogDescription>The attention restriction is saved. Delivery may still be pending for some students.</DialogDescription> : null}</DialogHeader>
          {attentionActive ? null : <CommandRecipients summaryAs={DialogDescription} {...recipientDialogProps('attention')} />}
          {attentionActive ? (
            <div className="space-y-4 py-4">
              <div className="flex items-center justify-center p-6 bg-indigo-50 rounded-lg">
                <div className="text-center">
                  <Eye className="h-12 w-12 mx-auto mb-3 text-indigo-600" />
                  <p className="text-lg font-medium text-indigo-900">"{attentionMessage}"</p>
                  <p className="text-sm text-indigo-600 mt-2">Saved for student screens; device acknowledgements are shown in control health</p>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <Label htmlFor="attention-message">Message to Display</Label>
                <Input id="attention-message" value={attentionMessage} onChange={(e) => setAttentionMessage(e.target.value)} placeholder="Please look up!" data-recipient-autofocus="" data-testid="input-attention-message" />
                <p className="text-xs text-muted-foreground">This message will be shown full-screen on student devices until you release them.</p>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => closeRecipientDialog('attention')} data-testid="button-cancel-attention">{attentionActive ? "Close" : "Cancel"}</Button>
            {attentionActive ? (
              <Button onClick={() => { handleAttentionMode(false); closeRecipientDialog('attention'); }} disabled={attentionModeMutation.isPending} variant="destructive" data-testid="button-release-attention"><EyeOff className="h-4 w-4 mr-2" />Release Students</Button>
            ) : (
              <Button onClick={(event) => handleAttentionMode(true, event)} onKeyDown={ignoreHeldEnter} disabled={attentionModeMutation.isPending} className="bg-indigo-600 hover:bg-indigo-700" data-recipient-send="" data-testid="button-activate-attention"><Eye className="h-4 w-4 mr-2" />{recipientSendLabel('attention', 'Activate Attention Mode')}</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Timer Dialog */}
      <Dialog open={showTimerDialog} onOpenChange={(open) => (open ? setShowTimerDialog(true) : closeRecipientDialog('timer'))}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" onOpenAutoFocus={focusRecipientDialogField} data-testid="dialog-timer">
          <DialogHeader><DialogTitle>Start Timer</DialogTitle></DialogHeader>
          <CommandRecipients summaryAs={DialogDescription} {...recipientDialogProps('timer')} />
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Quick Presets</Label>
              <div className="flex gap-2 flex-wrap">
                <Button variant="outline" size="sm" onClick={() => { setTimerMinutes(1); setTimerSeconds(0); }} data-recipient-autofocus="" data-testid="button-timer-1min">1 min</Button>
                <Button variant="outline" size="sm" onClick={() => { setTimerMinutes(3); setTimerSeconds(0); }} data-testid="button-timer-3min">3 min</Button>
                <Button variant="outline" size="sm" onClick={() => { setTimerMinutes(5); setTimerSeconds(0); }} data-testid="button-timer-5min">5 min</Button>
                <Button variant="outline" size="sm" onClick={() => { setTimerMinutes(10); setTimerSeconds(0); }} data-testid="button-timer-10min">10 min</Button>
                <Button variant="outline" size="sm" onClick={() => { setTimerMinutes(15); setTimerSeconds(0); }} data-testid="button-timer-15min">15 min</Button>
              </div>
            </div>
            <div className="space-y-2">
              <Label>Custom Time</Label>
              <div className="flex items-center gap-2">
                <Input type="number" min="0" max="60" value={timerMinutes} onChange={(e) => setTimerMinutes(Math.max(0, Math.min(60, parseInt(e.target.value) || 0)))} className="w-20" data-testid="input-timer-minutes" />
                <span className="text-sm text-muted-foreground">min</span>
                <Input type="number" min="0" max="59" value={timerSeconds} onChange={(e) => setTimerSeconds(Math.max(0, Math.min(59, parseInt(e.target.value) || 0)))} className="w-20" data-testid="input-timer-seconds" />
                <span className="text-sm text-muted-foreground">sec</span>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="timer-message">Optional Message</Label>
              <Input id="timer-message" value={timerMessage} onChange={(e) => setTimerMessage(e.target.value)} placeholder="e.g., Complete the assignment" data-testid="input-timer-message" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => closeRecipientDialog('timer')} data-testid="button-cancel-timer">Cancel</Button>
            <Button onClick={handleStartTimer} onKeyDown={ignoreHeldEnter} disabled={timerMutation.isPending || timerDeliveryPending} className="bg-teal-600 hover:bg-teal-700" data-recipient-send="" data-testid="button-start-timer"><Timer className="h-4 w-4 mr-2" />{recipientSendLabel('timer', 'Start Timer')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create Poll Dialog */}
      <Dialog open={showPollDialog} onOpenChange={(open) => (open ? setShowPollDialog(true) : closeRecipientDialog('poll'))}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto" onOpenAutoFocus={focusRecipientDialogField} data-testid="dialog-poll">
          <DialogHeader><DialogTitle>Create Poll</DialogTitle></DialogHeader>
          <CommandRecipients summaryAs={DialogDescription} {...recipientDialogProps('poll')} />
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="poll-question">Question</Label>
              <Input id="poll-question" value={pollQuestion} onChange={(e) => setPollQuestion(e.target.value)} placeholder="What do you think about...?" data-recipient-autofocus="" data-testid="input-poll-question" />
            </div>
            <div className="space-y-2">
              <Label>Options (2-5)</Label>
              <div className="space-y-2">
                {pollOptions.map((option, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <span className="w-6 h-6 rounded-full bg-violet-100 dark:bg-violet-900 text-violet-600 dark:text-violet-400 flex items-center justify-center text-sm font-medium flex-shrink-0">{String.fromCharCode(65 + index)}</span>
                    <Input value={option} onChange={(e) => updatePollOption(index, e.target.value)} placeholder={`Option ${String.fromCharCode(65 + index)}`} data-testid={`input-poll-option-${index}`} />
                    {pollOptions.length > 2 && <Button variant="ghost" size="sm" onClick={() => removePollOption(index)} className="text-destructive hover:text-destructive" data-testid={`button-remove-option-${index}`}><Trash2 className="h-4 w-4" /></Button>}
                  </div>
                ))}
              </div>
              {pollOptions.length < 5 && <Button variant="outline" size="sm" onClick={addPollOption} className="w-full mt-2" data-testid="button-add-option"><Plus className="h-4 w-4 mr-2" />Add Option</Button>}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => closeRecipientDialog('poll')} data-testid="button-cancel-poll">Cancel</Button>
            <Button onClick={handleCreatePoll} onKeyDown={ignoreHeldEnter} disabled={pollMutation.isPending || pollDeliveryPending} className="bg-violet-600 hover:bg-violet-700" data-recipient-send="" data-testid="button-create-poll"><BarChart3 className="h-4 w-4 mr-2" />{recipientSendLabel('poll', 'Create Poll')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Poll Results Dialog */}
      <Dialog open={showPollResultsDialog} onOpenChange={setShowPollResultsDialog}>
        <DialogContent className="max-w-lg" data-testid="dialog-poll-results">
          <DialogHeader><DialogTitle>Poll Results</DialogTitle><DialogDescription>{activePoll?.question}</DialogDescription></DialogHeader>
          <div className="space-y-4 py-4">
            <div className="text-center text-2xl font-bold text-violet-600 dark:text-violet-400">{pollTotalResponses} response{pollTotalResponses !== 1 ? 's' : ''}</div>
            <div className="space-y-3">
              {activePoll?.options.map((option, index) => {
                const result = pollResults.find(r => r.option === index);
                const count = result?.count || 0;
                const percentage = pollTotalResponses > 0 ? Math.round((count / pollTotalResponses) * 100) : 0;
                return (
                  <div key={index} className="space-y-1">
                    <div className="flex items-center justify-between text-sm">
                      <div className="flex items-center gap-2">
                        <span className="w-6 h-6 rounded-full bg-violet-100 dark:bg-violet-900 text-violet-600 dark:text-violet-400 flex items-center justify-center text-xs font-medium">{String.fromCharCode(65 + index)}</span>
                        <span>{option}</span>
                      </div>
                      <span className="font-medium">{count} ({percentage}%)</span>
                    </div>
                    <div className="h-4 bg-muted rounded-full overflow-hidden"><div className="h-full bg-gradient-to-r from-violet-500 to-purple-500 rounded-full transition-all duration-500" style={{ width: `${percentage}%` }} /></div>
                  </div>
                );
              })}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowPollResultsDialog(false)} data-testid="button-close-results">Close</Button>
            <Button variant="destructive" onClick={handleClosePoll} disabled={closePollMutation.isPending} data-testid="button-end-poll"><X className="h-4 w-4 mr-2" />End Poll</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* TeacherFab */}
      <Dialog open={Boolean(endTestingTarget) && (endTestingTarget.contextType !== 'temporary_room' || endTestingTarget.dialogScopeKey === roomDialogScopeKey)} onOpenChange={open => { if (!open && !endTestingMutation.isPending) setEndTestingTarget(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{activityEndLabel(endTestingTarget)}: {endTestingTarget?.name}</DialogTitle>
            <DialogDescription>Release all students from this supervision assignment, including offline students. Their next assignment follows the applied schedule. This does not end a regular class.</DialogDescription></DialogHeader>
          <DialogFooter><Button variant="outline" disabled={endTestingMutation.isPending} onClick={() => setEndTestingTarget(null)}>Cancel</Button>
            <Button disabled={endTestingMutation.isPending} onClick={() => {
              if (!endTestingTarget || endTestingBusyRef.current) return;
              endTestingBusyRef.current = true; endTestingMutation.mutate(endTestingTarget);
            }}>{activityEndLabel(endTestingTarget)} and release all</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      {dashboardCapabilities.canUseTeacherFab && !classStudentTargetsUnavailable && (
        <ClassToolsPanel
          key={activityScopeKey}
          storageKey={`classpilot-tools:${activeSchoolId}:${currentUser?.id}`}
          open={chatView.open} tab={chatView.tab} suspended={Boolean(selectedStudentRow && !selectedStudentDetailsRevoked)}
          onOpen={(opener) => { chatOpenerRef.current = opener; setChatView(current => ({ ...current, open: true })); }}
          onNextUnread={(opener) => openChatThread(nextUnreadConversationId, opener)}
          onClose={closeChatDrawer} onTabChange={(tab) => setChatView(current => ({ ...current, tab }))}
          onReserveWidth={setClassToolsReservedWidth}
          contextLabel={effectiveActivity?.groupName || effectiveActivity?.name || groups.find(group => group.id === effectiveActivity?.groupId)?.name || 'Current class'}
          recipientLabel={classToolsRecipientLabel({
            selectedCount: selectedStudentIds.size,
            // A selection the Dashboard cleared refuses the group or class fallback.
            selectionLost: selectionLossActive,
            // Students ticked for sign-out only block every other control.
            signOutOnlyCount: selectedServerSignOutStudentIds.size,
            subgroupSelected: Boolean(selectedSubgroupId),
            subgroupMemberCount: subgroupMembers.size,
            classCount: roomWorkspace ? filteredStudents.length : students.length,
          })}
          helpCount={classTools.data?.help?.length ?? raisedHands.size} unreadConversationCount={chatConversations.conversations.filter(conversation => conversation.unreadCount > 0).length}
          timer={classTools.data?.timer || (timerActive ? timerSnapshot : null)}
          renderMessages={({ width, visible }) => <ChatWorkspace
            width={width} visible={visible}
            onOpenStudentDetails={(studentId, opener) => { const student = students.find(row => (row.studentId || row.id) === studentId); if (student) openStudentDetails(student, opener); }}
          conversations={chatConversations.conversations}
          totalUnread={chatConversations.totalUnread}
          selectedStudentId={chatView.studentId}
          onSelectConversation={selectChatConversation}
          onOpenThread={openChatThreadFromList}
          roster={messagingRoster}
          broadcastLabel={broadcastButtonLabel({
            selectedCount: selectedStudentIds.size,
            // Like the footer, never the group or class a lost selection
            // refuses; a click explains the refusal (SELECTION_LOST).
            selectionLost: selectionLossActive,
            // Nor while a sign-out-only selection blocks the dialog too.
            signOutOnlyCount: selectedServerSignOutStudentIds.size,
            subgroupName: selectedSubgroupId ? subgroupName || 'selected group' : null,
          })}
          onClearThread={clearChatThread}
          onEndChat={endChat}
          onReplyToMessage={replyToStudent}
          pendingReplyStudentIds={pendingReplyStudentIds}
          onMarkThreadRead={markChatThreadRead}
          students={students}
          freshnessNowMs={freshnessNowMs}
          authority={effectiveAuthority}
          studentMessagingEnabled={classMessagingEnabled}
          schoolMessagingEnabled={schoolMessagingEnabled}
          onToggleStudentMessaging={(enabled) => toggleStudentMessagingMutation.mutate(enabled)}
          fabState={sessionFabState}
          onTogglePause={(paused) => toggleChatPauseMutation.mutate(paused)}
          fabSettingsPending={!sessionFabState || toggleHandRaisingMutation.isPending || toggleStudentMessagingMutation.isPending || toggleChatPauseMutation.isPending}
          onSendMessage={subgroupCommandsDisabled || !dashboardCapabilities.allows('teacher-message') ? undefined : () => openRecipientDialog('message', 'teacher-message', { message: '' })}
          focusSignal={chatView.nonce}
          chatAvailable={chat.available}
          canReplyToStudent={chat.canReplyTo}
          canEndChat={chat.canEndChat}
          replyUnavailableReason={chat.replyUnavailableReason}
          />}
          help={<ClassHelp tools={classTools} raisedHands={raisedHands} handRaisingEnabled={sessionFabState?.handRaisingEnabled !== false}
            onToggleHandRaising={(enabled) => toggleHandRaisingMutation.mutate(enabled)}
            pending={!sessionFabState || toggleHandRaisingMutation.isPending} onDismissHand={(studentId) => dismissHandMutation.mutate(studentId)} />}
          activities={<ClassActivityShortcuts tools={classTools} onCommand={runClassToolsCommand} activePoll={activePoll} responseCount={pollTotalResponses}
            flightPaths={flightPaths} getRecipients={() => buildCommandRequest('timer', { action: 'start', seconds: 60 }).target.targetStudentIds}
            onPollClick={() => activePoll ? setShowPollResultsDialog(true) : openRecipientDialog('poll', 'poll', { action: 'start' })}
            onPreset={(preset) => {
              if (!openRecipientDialog('poll', 'poll', { action: 'start' })) return;
              setPollQuestion(preset.question); setPollOptions([...preset.options]);
            }}
            pollPending={nonRestrictionSelectionActive || subgroupCommandsDisabled || pollMutation.isPending || closePollMutation.isPending || pollDeliveryPending} />}
          tools={<ClassToolShortcuts tools={classTools} onCommand={runClassToolsCommand} onPresentation={openClassPresentation} onTimerAction={(payload) => timerMutation.mutate(payload)} timer={classTools.data?.timer || (timerActive ? timerSnapshot : null)} timerActive={timerActive}
            timerPending={nonRestrictionSelectionActive || subgroupCommandsDisabled || timerMutation.isPending || timerDeliveryPending}
            onTimerClick={() => timerActive ? handleStopTimer() : openRecipientDialog('timer', 'timer', { action: 'start' })}
            attentionActive={attentionActive} attentionPending={nonRestrictionSelectionActive || subgroupCommandsDisabled || attentionModeMutation.isPending}
            onAttentionClick={() => attentionActive ? setShowAttentionDialog(true) : openRecipientDialog('attention', 'attention-mode', { active: true, message: attentionMessage })}
            onReleaseAttention={() => handleAttentionMode(false)} />}
        />
      )}
    </div>
    </DashboardThemeContext.Provider>
  );
}
