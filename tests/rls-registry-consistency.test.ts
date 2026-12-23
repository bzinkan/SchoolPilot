import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  RLS_GLOBAL_TABLES,
  RLS_CURRENT_PRODUCTION_TABLES,
  RLS_HISTORICAL_OBSERVED_PRODUCTION_TABLES,
  RLS_POST_EXPAND_PRODUCTION_TABLES,
  RLS_REVIEWED_ENABLEMENT_REQUESTS,
  assertRlsRegistryIntegrity,
  isReviewedRlsEnforcementRequest,
} from "../src/db/rlsPolicies.js";

type RegistryInventory = {
  count: number;
  sha256: string;
  tables: string[];
  addedSinceHistoricalObservation?: string[];
};

type Registry = {
  globalTables: string[];
  inventories: {
    historicalObservedProduction: RegistryInventory;
    schoolPilot270PostExpand: RegistryInventory;
    classpilotRoadmapPostExpand: RegistryInventory;
    classpilotSupervisionWorkspacePostExpand: RegistryInventory;
    classpilotSupervisionActivityReportsPostExpand: RegistryInventory;
    classpilotClassToolsPostExpand: RegistryInventory;
    passpilotKioskSchedulePostExpand: RegistryInventory;
    mydeskPostExpand: RegistryInventory;
    mydeskSeatingPostExpand: RegistryInventory;
    mydeskImportsPostExpand: RegistryInventory;
    mydeskWorkspacePostExpand: RegistryInventory;
    schoolDisciplinePostExpand: RegistryInventory;
    studentInformationPostExpand: RegistryInventory;
    classpilotTeacherPreferencesPostExpand: RegistryInventory;
    importProcessingStagesPostExpand: RegistryInventory;
    passpilotRulesPostExpand: RegistryInventory;
    classpilotUsageRollupsPostExpand: RegistryInventory;
    classpilotUsageRollupDaysPostExpand: RegistryInventory;
    passpilotAppointmentsPostExpand: RegistryInventory;
    classpilotPrivateChatLifecyclePostExpand: RegistryInventory;
    classpilotNativeVisibilityPostExpand: RegistryInventory;
    classpilotWindowsBrowserPostExpand: RegistryInventory;
    classpilotTodaySchedulePostExpand: RegistryInventory;
    classpilotAppsPostExpand: RegistryInventory;
    schoolSeatBillingPostExpand: RegistryInventory;
  };
  reviewedEnablementRequests: Record<string, string[]>;
  semanticExceptions: {
    classpilotFabReadmission: {
      intentionallyExcludedTables: string[];
    };
  };
};

const registry = JSON.parse(
  readFileSync(new URL("../src/config/rlsRegistry.json", import.meta.url), "utf8"),
) as Registry;
const terraformVariables = readFileSync(
  new URL("../infra/variables.tf", import.meta.url),
  "utf8",
);
const productionTfvars = readFileSync(
  new URL("../infra/production.tfvars", import.meta.url),
  "utf8",
);
const terraformMain = readFileSync(new URL("../infra/main.tf", import.meta.url), "utf8");
const ciWorkflow = readFileSync(
  new URL("../.github/workflows/ci-build.yml", import.meta.url),
  "utf8",
);

function sha256(tables: readonly string[]): string {
  return createHash("sha256").update(tables.join(",")).digest("hex");
}

function terraformDefaultAllowlist(): string[] {
  const value = terraformVariables.match(
    /variable "rls_enabled_tables"[\s\S]*?default\s*=\s*"([^"]+)"/,
  )?.[1];
  assert.ok(value, "Terraform RLS default must be inspectable");
  return value.split(",");
}

function productionAllowlist(): string[] {
  const value = productionTfvars.match(/^rls_enabled_tables\s*=\s*"([^"]+)"/m)?.[1];
  assert.ok(value, "production.tfvars RLS allowlist must be inspectable");
  return value.split(",");
}

function ciAllowlist(): string[] {
  const value = ciWorkflow.match(/^\s+RLS_ENABLED_TABLES:\s*([^\r\n]+)$/m)?.[1];
  assert.ok(value, "CI RLS allowlist must be inspectable");
  return value.trim().split(",");
}

describe("semantic RLS registry", () => {
  it("seat billing appends one complete reviewed bundle after the immutable app button inventory", () => {
    const target = registry.inventories.schoolSeatBillingPostExpand;
    const tables = ["school_seat_overages", "school_seat_invoices", "school_yearly_orders"];
    assert.deepEqual(target.tables, [...registry.inventories.classpilotAppsPostExpand.tables, ...tables]);
    assert.equal(target.count, 145);
    assert.equal(target.sha256, sha256(target.tables));
    assert.deepEqual(registry.reviewedEnablementRequests.schoolSeatBilling, tables);
    assert.deepEqual(RLS_CURRENT_PRODUCTION_TABLES, target.tables);
    assert.equal(isReviewedRlsEnforcementRequest(tables), true);
    assert.equal(isReviewedRlsEnforcementRequest(tables.slice(0, 2)), false);
    assert.equal(isReviewedRlsEnforcementRequest([...tables].reverse()), false);
  });
  it("app buttons append one complete reviewed bundle after the immutable Today schedule inventory", () => {
    const target = registry.inventories.classpilotAppsPostExpand;
    assert.ok(target, "The app button inventory must be registered");
    const tables = ["classpilot_app_buttons", "classpilot_app_button_preferences"];
    assert.deepEqual(target.tables, [...registry.inventories.classpilotTodaySchedulePostExpand.tables, ...tables]);
    assert.equal(target.count, 142);
    assert.equal(target.sha256, sha256(target.tables));
    assert.deepEqual(registry.reviewedEnablementRequests.classpilotApps, tables);
    assert.equal(isReviewedRlsEnforcementRequest(tables), true);
    assert.equal(isReviewedRlsEnforcementRequest(tables.slice(0, 1)), false);
    assert.equal(isReviewedRlsEnforcementRequest([...tables].reverse()), false);
  });
  it("adds today's two-table admission after the immutable Windows inventory", () => {
    const previous = registry.inventories.classpilotWindowsBrowserPostExpand;
    const current = registry.inventories.classpilotTodaySchedulePostExpand;
    assert.equal(previous.count, 138);
    assert.equal(current.count, 140);
    assert.deepEqual(current.tables, [...previous.tables, "classpilot_today_changes", "classpilot_today_occurrences"]);
    assert.equal(current.sha256, sha256(current.tables));
    assert.deepEqual(RLS_REVIEWED_ENABLEMENT_REQUESTS.classpilotTodaySchedule, ["classpilot_today_changes", "classpilot_today_occurrences"]);
    assert.equal(isReviewedRlsEnforcementRequest(["classpilot_today_changes"]), false);
    assert.equal(isReviewedRlsEnforcementRequest(["classpilot_today_occurrences", "classpilot_today_changes"]), false);
  });
  it("appends the complete Windows bundle after the immutable native inventory", () => {
    const previous=registry.inventories.classpilotNativeVisibilityPostExpand;
    const next=registry.inventories.classpilotWindowsBrowserPostExpand;
    const bundle=["classpilot_windows_guards","classpilot_windows_browsers","classpilot_windows_pairing_proofs","classpilot_windows_commands","classpilot_windows_command_targets","classpilot_windows_browser_events"];
    assert.deepEqual(next.tables,[...previous.tables,...bundle]);
    assert.equal(next.count,138);assert.equal(next.sha256,sha256(next.tables));
    assert.deepEqual(registry.reviewedEnablementRequests.classpilotWindowsBrowser,bundle);
    assert.equal(isReviewedRlsEnforcementRequest(bundle),true);
    assert.equal(isReviewedRlsEnforcementRequest(bundle.slice(0,5)),false);
    assert.equal(isReviewedRlsEnforcementRequest([...bundle].reverse()),false);
  });

  it("appends the native identity bundle without rewriting the private-chat inventory", () => {
    const previous = registry.inventories.classpilotPrivateChatLifecyclePostExpand;
    const next = registry.inventories.classpilotNativeVisibilityPostExpand;
    const bundle = ["classpilot_native_enrollment_tokens", "classpilot_native_installations", "classpilot_native_sessions"];
    assert.deepEqual(next.tables, [...previous.tables, ...bundle]);
    assert.equal(next.count, 132);
    assert.equal(next.sha256, sha256(next.tables));
    assert.deepEqual(registry.reviewedEnablementRequests.classpilotNativeVisibility, bundle);
    assert.equal(isReviewedRlsEnforcementRequest(bundle), true);
    assert.equal(isReviewedRlsEnforcementRequest(bundle.slice(0, 1)), false);
    assert.equal(isReviewedRlsEnforcementRequest([...bundle].reverse()), false);
  });
  it("appends private chat threads after the immutable appointments inventory", () => {
    const previous = registry.inventories.passpilotAppointmentsPostExpand;
    const next = registry.inventories.classpilotPrivateChatLifecyclePostExpand;
    assert.deepEqual(next.tables,[...previous.tables,"classpilot_private_chat_threads"]);
    assert.equal(next.count,129);
    assert.equal(next.sha256,sha256(next.tables));
    assert.deepEqual(registry.reviewedEnablementRequests.classpilotPrivateChatLifecycle,["classpilot_private_chat_threads"]);
    assert.equal(isReviewedRlsEnforcementRequest(["classpilot_private_chat_threads"]),true);
  });
  it("appends only appointments after the immutable computation-ledger inventory", () => {
    const previous = registry.inventories.classpilotUsageRollupDaysPostExpand;
    const next = registry.inventories.passpilotAppointmentsPostExpand;
    assert.deepEqual(next.tables, [...previous.tables, "passpilot_appointments"]);
    assert.equal(next.count, 128);
    assert.equal(next.sha256, sha256(next.tables));
    assert.deepEqual(registry.reviewedEnablementRequests.passpilotAppointments, ["passpilot_appointments"]);
    assert.equal(isReviewedRlsEnforcementRequest(["passpilot_appointments"]), true);
  });
  it("adds only the computation ledger while preserving the reviewed 126-table target", () => {
    const previous = registry.inventories.classpilotUsageRollupsPostExpand;
    const next = registry.inventories.classpilotUsageRollupDaysPostExpand;
    assert.deepEqual(next.tables, [...previous.tables, "classpilot_usage_rollup_days"]);
    assert.equal(next.count, 127);
    assert.equal(next.sha256, sha256(next.tables));
    assert.deepEqual(registry.reviewedEnablementRequests.classpilotUsageRollupDays, ["classpilot_usage_rollup_days"]);
    assert.equal(isReviewedRlsEnforcementRequest(["classpilot_usage_rollup_days"]), true);
  });
  it("adds only the Monitored Browser Time rollup table to the PassPilot rules target", () => {
    const previous = registry.inventories.passpilotRulesPostExpand;
    const next = registry.inventories.classpilotUsageRollupsPostExpand;
    assert.deepEqual(registry.reviewedEnablementRequests.classpilotUsageRollups, ["classpilot_usage_rollups"]);
    assert.deepEqual(next.tables, [...previous.tables, "classpilot_usage_rollups"]);
    assert.equal(previous.count, 125);
    assert.equal(next.count, 126);
    assert.equal(next.sha256, sha256(next.tables));
    assert.equal(next.sha256, "5d85c4a5415e56c680e1b69a8e03d5e7dfa759e768e7390df35d6a0ddd0eb3ba");
    assert.equal(isReviewedRlsEnforcementRequest(["classpilot_usage_rollups"]), true);
  });
  it("adds only the four PassPilot rule tables to the verified 121-table baseline", () => {
    const tables = [
      "passpilot_destination_policies",
      "passpilot_pass_limits",
      "passpilot_encounter_restrictions",
      "passpilot_pass_denials",
    ];
    const previous = registry.inventories.importProcessingStagesPostExpand;
    const next = registry.inventories.passpilotRulesPostExpand;
    assert.deepEqual(registry.reviewedEnablementRequests.passpilotRules, tables);
    assert.deepEqual(next.tables, [...previous.tables, ...tables]);
    assert.equal(previous.count, 121);
    assert.equal(next.count, 125);
    assert.equal(next.sha256, sha256(next.tables));
    assert.equal(isReviewedRlsEnforcementRequest(tables), true);
    assert.equal(isReviewedRlsEnforcementRequest(tables.slice(0, 3)), false);
    assert.equal(isReviewedRlsEnforcementRequest([...tables].reverse()), false);
  });
  it("adds only the durable import stage ledger without replacing the verified preference baseline", () => {
    const previous = registry.inventories.classpilotTeacherPreferencesPostExpand;
    const next = registry.inventories.importProcessingStagesPostExpand;
    assert.deepEqual(registry.reviewedEnablementRequests.importProcessingStages, ["import_processing_stages"]);
    assert.deepEqual(next.tables, [...previous.tables, "import_processing_stages"]);
    assert.equal(next.count, previous.count + 1);
    assert.equal(next.sha256, sha256(next.tables));
    assert.equal(isReviewedRlsEnforcementRequest(["import_processing_stages"]), true);
  });
  it("adds only the school-specific personal preference table to the preserved contact inventory", () => {
    const previous = registry.inventories.studentInformationPostExpand;
    const target = registry.inventories.classpilotTeacherPreferencesPostExpand;
    assert.deepEqual(registry.reviewedEnablementRequests.classpilotTeacherPreferences, ["classpilot_teacher_preferences"]);
    assert.deepEqual(target.tables, [...previous.tables, "classpilot_teacher_preferences"]);
    assert.equal(target.count, previous.count + 1);
    assert.equal(target.sha256, sha256(target.tables));
    assert.equal(isReviewedRlsEnforcementRequest(["classpilot_teacher_preferences"]), true);
  });
  it("preserves the exact historical observation independently of the expansion", () => {
    assert.doesNotThrow(assertRlsRegistryIntegrity);
    const historical = registry.inventories.historicalObservedProduction;
    const postExpand = registry.inventories.schoolPilot270PostExpand;

    assert.equal(historical.count, 72);
    assert.equal(historical.tables.length, 72);
    assert.equal(historical.sha256, "0e5f825a1baae25e0809d54e3ceae4600c25cde785202bfcb4c67664d2ed55f2");
    assert.equal(sha256(historical.tables), historical.sha256);
    assert.deepEqual(RLS_HISTORICAL_OBSERVED_PRODUCTION_TABLES, historical.tables);

    assert.equal(postExpand.count, 75);
    assert.equal(postExpand.tables.length, 75);
    assert.equal(sha256(postExpand.tables), postExpand.sha256);
    assert.deepEqual(RLS_POST_EXPAND_PRODUCTION_TABLES, postExpand.tables);
    assert.deepEqual(postExpand.addedSinceHistoricalObservation, [
      "classpilot_evidence_capture_requests",
      "passpilot_kiosk_devices",
      "passpilot_kiosk_sessions",
    ]);
  });

  it("keeps application globals and reviewed requests registry-backed", () => {
    assert.deepEqual([...RLS_GLOBAL_TABLES], registry.globalTables);
    assert.deepEqual(RLS_REVIEWED_ENABLEMENT_REQUESTS, registry.reviewedEnablementRequests);

    for (const request of Object.values(registry.reviewedEnablementRequests)) {
      assert.equal(isReviewedRlsEnforcementRequest(request), true);
    }
    assert.equal(isReviewedRlsEnforcementRequest(["classpilot_active_hands"]), false);
    assert.equal(
      isReviewedRlsEnforcementRequest(
        registry.reviewedEnablementRequests.classpilotFabReadmission!.slice(0, 3),
      ),
      false,
    );
  });

  it("adds forward My Desk reconciliation while retaining the three original admissions", () => {
    assert.deepEqual(registry.reviewedEnablementRequests.mydesk, ["mydesk_attachments", "mydesk_notes"]);
    assert.deepEqual(registry.reviewedEnablementRequests.mydeskSeating, ["mydesk_seating_charts"]);
    assert.deepEqual(registry.reviewedEnablementRequests.mydeskImports, ["mydesk_import_assets", "mydesk_import_items", "mydesk_imports"]);
    const combined = [
      ...registry.reviewedEnablementRequests.mydesk!,
      ...registry.reviewedEnablementRequests.mydeskSeating!,
      ...registry.reviewedEnablementRequests.mydeskImports!,
    ];
    assert.deepEqual(registry.reviewedEnablementRequests.mydeskReconciliation, combined);
    assert.equal(isReviewedRlsEnforcementRequest(combined), true);
    assert.equal(isReviewedRlsEnforcementRequest(combined.slice(0, 5)), false);
    assert.equal(isReviewedRlsEnforcementRequest([...combined].reverse()), false);
    assert.equal(registry.inventories.mydeskPostExpand.count, 105);
    assert.equal(registry.inventories.mydeskSeatingPostExpand.count, 106);
    assert.equal(registry.inventories.mydeskImportsPostExpand.count, 109);
  });

  it("preserves the intentional active-hands versus FAB bundle distinction", () => {
    const fullInventory = new Set(registry.inventories.schoolPilot270PostExpand.tables);
    const fabBundle = registry.reviewedEnablementRequests.classpilotFabReadmission!;
    const exceptions = registry.semanticExceptions.classpilotFabReadmission
      .intentionallyExcludedTables;

    assert.equal(fullInventory.has("classpilot_active_hands"), true);
    assert.equal(fabBundle.includes("classpilot_active_hands"), false);
    assert.deepEqual(exceptions, ["classpilot_active_hands"]);
    assert.deepEqual(fabBundle, [
      "classpilot_chat_deliveries",
      "poll_responses",
      "polls",
      "session_settings",
    ]);
  });

  it("adopts the verified production inventory without changing the generic rollout baseline", () => {
    const expected = registry.inventories.importProcessingStagesPostExpand.tables;
    assert.deepEqual(terraformDefaultAllowlist(), registry.inventories.schoolPilot270PostExpand.tables);
    const production = productionAllowlist();
    assert.equal(production.length, 121);
    assert.equal(new Set(production).size, 121);
    // Preserve observed runtime CSV order; the registry target has its own immutable order.
    assert.deepEqual(new Set(production), new Set(expected));
    assert.equal(sha256(production), "0e24d7a703856e5038fc13d43c1b8eccaf0632d293aa314635ac4a5164490946",
      "Production CSV must retain the exact 2026-09-28 API157/worker172 paperwork observation order");
    // CI admits the reviewed PassPilot rule bundle and the usage rollup table
    // ahead of production, which keeps the observed 121-table baseline until a
    // later adoption PR.
    assert.deepEqual(ciAllowlist(), registry.inventories.schoolSeatBillingPostExpand.tables);
    assert.deepEqual(registry.inventories.mydeskImportsPostExpand.tables, [
      ...registry.inventories.mydeskSeatingPostExpand.tables,
      ...registry.reviewedEnablementRequests.mydeskImports!,
    ]);
    assert.deepEqual(registry.inventories.mydeskSeatingPostExpand.tables, [
      ...registry.inventories.mydeskPostExpand.tables,
      ...registry.reviewedEnablementRequests.mydeskSeating!,
    ]);
    assert.deepEqual(registry.inventories.mydeskPostExpand.tables, [
      ...registry.inventories.passpilotKioskSchedulePostExpand.tables,
      ...registry.reviewedEnablementRequests.mydesk!,
    ]);
    assert.deepEqual(registry.inventories.classpilotSupervisionWorkspacePostExpand.tables, [
      ...registry.inventories.classpilotRoadmapPostExpand.tables, "classpilot_coverage_group_categories",
    ]);
    assert.deepEqual(registry.inventories.classpilotSupervisionActivityReportsPostExpand.tables, [
      ...registry.inventories.classpilotSupervisionWorkspacePostExpand.tables,
      "classpilot_supervision_report_segments", "classpilot_supervision_student_reports", "classpilot_supervision_summary_deliveries",
    ]);
    assert.deepEqual(registry.inventories.classpilotClassToolsPostExpand.tables, [
      ...registry.inventories.classpilotSupervisionActivityReportsPostExpand.tables,
      ...registry.reviewedEnablementRequests.classpilotClassTools!,
    ]);
    assert.match(terraformMain, /src\/config\/rlsRegistry\.json/);
    assert.match(terraformMain, /check "rls_registry_contract"/);
    assert.match(terraformMain, /setsubtract/);
  });

  it("adds only author preferences and separate school discipline tables to the 109-table baseline", () => {
    const workspace = registry.reviewedEnablementRequests.mydeskWorkspace!;
    const discipline = registry.reviewedEnablementRequests.schoolDiscipline!;
    assert.deepEqual(workspace, ["mydesk_preferences"]);
    assert.deepEqual(discipline, ["school_discipline_records", "school_discipline_versions", "school_discipline_attachments", "school_discipline_access"]);
    assert.deepEqual(registry.reviewedEnablementRequests.mydeskWorkspaceAndDiscipline, [...workspace, ...discipline]);
    const preferences = registry.inventories.mydeskWorkspacePostExpand, all = registry.inventories.schoolDisciplinePostExpand;
    assert.equal(preferences.count, 110);
    assert.equal(all.count, 114);
    assert.deepEqual(preferences.tables, [...registry.inventories.mydeskImportsPostExpand.tables, ...workspace]);
    assert.deepEqual(all.tables, [...preferences.tables, ...discipline]);
    assert.equal(sha256(preferences.tables), preferences.sha256);
    assert.equal(sha256(all.tables), all.sha256);
    assert.equal(isReviewedRlsEnforcementRequest([...workspace, ...discipline]), true);
    assert.equal(isReviewedRlsEnforcementRequest([...discipline, ...workspace]), false);
    assert.equal(isReviewedRlsEnforcementRequest(discipline.slice(0, 3)), false);
  });
  it("admits exactly five student-information tables without changing historical inventories", () => {
    const tables = ["student_contact_profiles", "student_contact_profile_versions", "student_information_imports", "student_information_import_items", "student_information_import_assets"];
    assert.deepEqual(registry.reviewedEnablementRequests.studentInformation, tables);
    const target = registry.inventories.studentInformationPostExpand;
    assert.equal(target.count, 119);
    assert.deepEqual(target.tables, [...registry.inventories.schoolDisciplinePostExpand.tables, ...tables]);
    assert.equal(sha256(target.tables), target.sha256);
    assert.equal(isReviewedRlsEnforcementRequest(tables), true);
    assert.equal(isReviewedRlsEnforcementRequest(tables.slice(0, 4)), false);
    assert.equal(isReviewedRlsEnforcementRequest([...tables].reverse()), false);
  });
});
