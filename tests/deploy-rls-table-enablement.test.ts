import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  CLASSPILOT_FAB_RLS_TABLES,
  CLASSPILOT_SCHEDULE_CHANGE_RLS_TABLES,
  CLASSPILOT_SUPERVISION_ACTIVITY_REPORT_RLS_TABLES,
  GOPILOT_CHILD_RLS_TABLES,
  REVIEWED_RLS_TABLE_ENABLEMENTS,
  SCHOOLPILOT_270_ADDITIVE_RLS_TABLES,
  addReviewedRlsTable,
  verifyEnabledRlsCandidates,
  verifyLiveRlsEnablementSources,
} from "../scripts/enforce-deploy-rls-allowlist.mjs";

const targetTable = "passpilot_grade_students";
const deploySource = readFileSync(new URL("../scripts/deploy.sh", import.meta.url), "utf8");
const migrationSource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
const productionRunbook = readFileSync(new URL("../docs/PRODUCTION_DEPLOYMENT.md", import.meta.url), "utf8");
const terraformVariables = readFileSync(new URL("../infra/variables.tf", import.meta.url), "utf8");
const productionTfvars = readFileSync(new URL("../infra/production.tfvars", import.meta.url), "utf8");
const rlsRegistry = JSON.parse(
  readFileSync(new URL("../src/config/rlsRegistry.json", import.meta.url), "utf8"),
) as {
  reviewedEnablementRequests: { classpilotClassTools: string[]; passpilotKioskSchedule: string[]; mydesk: string[]; mydeskSeating: string[]; mydeskImports: string[]; mydeskReconciliation: string[]; mydeskWorkspaceAndDiscipline: string[]; studentInformation: string[]; classpilotTeacherPreferences: string[]; importProcessingStages: string[]; passpilotRules: string[]; classpilotUsageRollups: string[]; classpilotUsageRollupDays: string[]; passpilotAppointments: string[]; classpilotPrivateChatLifecycle:string[]; classpilotApps:string[]; classpilotWindowsBrowser:string[]; classpilotTodaySchedule:string[]; schoolSeatBilling:string[] };
  inventories: {
    historicalObservedProduction: { count: number; tables: string[] };
    schoolPilot270PostExpand: { count: number; tables: string[] };
    classpilotRoadmapPostExpand: { count: number; tables: string[] };
    mydeskImportsPostExpand: { count: number; tables: string[] };
    schoolDisciplinePostExpand: { count: number; tables: string[] };
    studentInformationPostExpand: { count: number; tables: string[] };
    classpilotTeacherPreferencesPostExpand: { count: number; tables: string[] };
    importProcessingStagesPostExpand: { count: number; tables: string[] };
    passpilotRulesPostExpand: { count: number; tables: string[] };
    classpilotUsageRollupsPostExpand: { count: number; tables: string[] };
    classpilotUsageRollupDaysPostExpand: { count: number; tables: string[] };
    passpilotAppointmentsPostExpand: { count: number; tables: string[] };
    classpilotPrivateChatLifecyclePostExpand: { count: number; tables: string[] };
    classpilotNativeVisibilityPostExpand: { count: number; tables: string[] };
    classpilotWindowsBrowserPostExpand: { count: number; tables: string[] };
    classpilotTodaySchedulePostExpand: { count: number; tables: string[] };
    classpilotAppsPostExpand: { count: number; tables: string[] };
    schoolSeatBillingPostExpand: { count: number; tables: string[] };
  };
};

function taskDefinition(
  containerName: "api" | "scheduler-worker",
  tables = ["students", "teaching_sessions"],
  gucEnabled = "true"
) {
  return {
    family: `test-${containerName}`,
    containerDefinitions: [
      {
        name: containerName,
        image: "example.invalid/app@sha256:test",
        environment: [
          { name: "UNCHANGED", value: "preserved" },
          { name: "RLS_GUC_ENABLED", value: gucEnabled },
          { name: "RLS_ENABLED_TABLES", value: tables.join(",") },
        ],
        secrets: [{ name: "DATABASE_URL", valueFrom: "parameter/database" }],
      },
    ],
  };
}

function environmentValue(definition: ReturnType<typeof taskDefinition>, name: string) {
  return definition.containerDefinitions[0].environment.find((entry) => entry.name === name)
    ?.value;
}

describe("one-release RLS table enablement", () => {
  it("seat billing admits its reviewed tables together on API and worker", () => {
    const previous = rlsRegistry.inventories.classpilotAppsPostExpand.tables;
    const tables = ["school_seat_overages", "school_seat_invoices", "school_yearly_orders"];
    assert.deepEqual(rlsRegistry.reviewedEnablementRequests.schoolSeatBilling, tables);
    const table = tables.join(",");
    const api = taskDefinition("api", previous), worker = taskDefinition("scheduler-worker", previous);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table });
    const candidates = [{ taskDefinition: api, containerName: "api" }, { taskDefinition: worker, containerName: "scheduler-worker" }];
    for (const candidate of candidates) addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table });
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table, expectedPreviousTables: previous });
    assert.deepEqual(environmentValue(api, "RLS_ENABLED_TABLES")?.split(","), rlsRegistry.inventories.schoolSeatBillingPostExpand.tables);
    for (const incomplete of [tables[0], tables.slice(0, 2).join(","), [...tables].reverse().join(",")]) {
      assert.throws(() => addReviewedRlsTable(taskDefinition("api", previous), { containerName: "api", table: incomplete }), /reviewed/);
    }
  });
  it("app buttons admit both reviewed tables together on API and worker", () => {
    const previous = rlsRegistry.inventories.classpilotTodaySchedulePostExpand.tables;
    const tables = ["classpilot_app_buttons", "classpilot_app_button_preferences"];
    assert.deepEqual(rlsRegistry.reviewedEnablementRequests.classpilotApps, tables);
    const table = tables.join(",");
    const api = taskDefinition("api", previous), worker = taskDefinition("scheduler-worker", previous);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table });
    const candidates = [{ taskDefinition: api, containerName: "api" }, { taskDefinition: worker, containerName: "scheduler-worker" }];
    for (const candidate of candidates) addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table });
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table, expectedPreviousTables: previous });
    assert.deepEqual(environmentValue(api, "RLS_ENABLED_TABLES")?.split(","), rlsRegistry.inventories.classpilotAppsPostExpand.tables);
    for (const incomplete of [tables[0], tables[1], [...tables].reverse().join(",")]) {
      assert.throws(() => addReviewedRlsTable(taskDefinition("api", previous), { containerName: "api", table: incomplete }), /reviewed/);
    }
  });
  it("admits Today schedule tables atomically after Windows without preloading production", () => {
    const previous = rlsRegistry.inventories.classpilotWindowsBrowserPostExpand.tables;
    const tables = rlsRegistry.reviewedEnablementRequests.classpilotTodaySchedule;
    const table = tables.join(",");
    assert.deepEqual(tables, ["classpilot_today_changes", "classpilot_today_occurrences"]);
    const api = taskDefinition("api", previous), worker = taskDefinition("scheduler-worker", previous);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table });
    const candidates = [{ taskDefinition: api, containerName: "api" }, { taskDefinition: worker, containerName: "scheduler-worker" }];
    for (const candidate of candidates) addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table });
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table, expectedPreviousTables: previous });
    assert.deepEqual(environmentValue(api, "RLS_ENABLED_TABLES")?.split(","), rlsRegistry.inventories.classpilotTodaySchedulePostExpand.tables);
    for (const invalid of [tables.slice(0, 1), tables.slice(1), [...tables].reverse()]) {
      assert.throws(() => addReviewedRlsTable(taskDefinition("api", previous), { containerName: "api", table: invalid.join(",") }), /reviewed/);
    }
    assert.equal(productionTfvars.includes("classpilot_today_changes"), false);
    assert.equal(productionTfvars.includes("classpilot_today_occurrences"), false);
  });
  it("admits Windows browser tables only after native identity and as one ordered bundle",()=>{
    const previous=rlsRegistry.inventories.classpilotNativeVisibilityPostExpand.tables;
    const tables=rlsRegistry.inventories.classpilotWindowsBrowserPostExpand.tables.slice(previous.length),table=tables.join(",");
    const api=taskDefinition("api",previous),worker=taskDefinition("scheduler-worker",previous);
    verifyLiveRlsEnablementSources({apiTaskDefinition:api,workerTaskDefinition:worker,table});
    const candidates=[{taskDefinition:api,containerName:"api"},{taskDefinition:worker,containerName:"scheduler-worker"}];
    for(const candidate of candidates)addReviewedRlsTable(candidate.taskDefinition,{containerName:candidate.containerName,table});
    verifyEnabledRlsCandidates({taskDefinitions:candidates,table,expectedPreviousTables:previous});
    assert.deepEqual(environmentValue(api,"RLS_ENABLED_TABLES")?.split(","),rlsRegistry.inventories.classpilotWindowsBrowserPostExpand.tables);
    assert.throws(()=>addReviewedRlsTable(taskDefinition("api",previous),{containerName:"api",table:tables.slice(0,5).join(",")}),/reviewed/);
  });

  it("admits native identities only as the complete ordered three-table bundle", () => {
    const previous = rlsRegistry.inventories.classpilotPrivateChatLifecyclePostExpand.tables;
    const tables = ["classpilot_native_enrollment_tokens", "classpilot_native_installations", "classpilot_native_sessions"];
    const table = tables.join(",");
    const api = taskDefinition("api", previous), worker = taskDefinition("scheduler-worker", previous);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table });
    const candidates = [{ taskDefinition: api, containerName: "api" }, { taskDefinition: worker, containerName: "scheduler-worker" }];
    for (const candidate of candidates) addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table });
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table, expectedPreviousTables: previous });
    assert.deepEqual(environmentValue(api, "RLS_ENABLED_TABLES")?.split(","), rlsRegistry.inventories.classpilotNativeVisibilityPostExpand.tables);
    assert.throws(() => addReviewedRlsTable(taskDefinition("api", previous), { containerName: "api", table: tables[0] }), /reviewed/);
    assert.throws(() => addReviewedRlsTable(taskDefinition("api", previous), { containerName: "api", table: [...tables].reverse().join(",") }), /reviewed/);
  });
  it("admits only private chat threads after appointments on API and worker", () => {
    const previous = rlsRegistry.inventories.passpilotAppointmentsPostExpand.tables;
    const table = "classpilot_private_chat_threads";
    const api=taskDefinition("api",previous), worker=taskDefinition("scheduler-worker",previous);
    verifyLiveRlsEnablementSources({apiTaskDefinition:api,workerTaskDefinition:worker,table});
    const candidates=[{taskDefinition:api,containerName:"api"},{taskDefinition:worker,containerName:"scheduler-worker"}];
    for(const candidate of candidates) addReviewedRlsTable(candidate.taskDefinition,{containerName:candidate.containerName,table});
    verifyEnabledRlsCandidates({taskDefinitions:candidates,table,expectedPreviousTables:previous});
    assert.deepEqual(environmentValue(api,"RLS_ENABLED_TABLES")?.split(","),rlsRegistry.inventories.classpilotPrivateChatLifecyclePostExpand.tables);
    assert.throws(()=>addReviewedRlsTable(taskDefinition("api",previous),{containerName:"api",table:`${table},chat_messages`}),/reviewed/);
  });
  it("admits only appointments after the successful-computation ledger", () => {
    const previous = rlsRegistry.inventories.classpilotUsageRollupDaysPostExpand.tables;
    const table = "passpilot_appointments";
    const api = taskDefinition("api", previous), worker = taskDefinition("scheduler-worker", previous);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table });
    const candidates = [{ taskDefinition: api, containerName: "api" }, { taskDefinition: worker, containerName: "scheduler-worker" }];
    for (const candidate of candidates) addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table });
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table, expectedPreviousTables: previous });
    assert.deepEqual(environmentValue(api, "RLS_ENABLED_TABLES")?.split(","), rlsRegistry.inventories.passpilotAppointmentsPostExpand.tables);
    assert.throws(() => addReviewedRlsTable(taskDefinition("api", previous), { containerName: "api", table: `${table},passes` }), /reviewed/);
  });
  it("admits only the computation ledger from the aggregate-table target", () => {
    const previous = rlsRegistry.inventories.classpilotUsageRollupsPostExpand.tables;
    const table = rlsRegistry.reviewedEnablementRequests.classpilotUsageRollupDays.join(",");
    assert.equal(table, "classpilot_usage_rollup_days");
    const api = taskDefinition("api", previous), worker = taskDefinition("scheduler-worker", previous);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table });
    const candidates = [{ taskDefinition: api, containerName: "api" }, { taskDefinition: worker, containerName: "scheduler-worker" }];
    for (const candidate of candidates) addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table });
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table, expectedPreviousTables: previous });
    assert.deepEqual(environmentValue(api, "RLS_ENABLED_TABLES")?.split(","), rlsRegistry.inventories.classpilotUsageRollupDaysPostExpand.tables);
    assert.throws(() => addReviewedRlsTable(taskDefinition("api", previous), { containerName: "api", table: `${table},classpilot_usage_rollups` }), /reviewed/);
  });
  it("admits exactly the usage rollup table once the PassPilot rules bundle is serving", () => {
    const tables = rlsRegistry.reviewedEnablementRequests.classpilotUsageRollups;
    assert.deepEqual(tables, ["classpilot_usage_rollups"]);
    const previous = rlsRegistry.inventories.passpilotRulesPostExpand.tables;
    assert.equal(previous.length, 125);
    const table = tables[0]!;
    const api = taskDefinition("api", previous), worker = taskDefinition("scheduler-worker", previous);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table });
    const candidates = [{ taskDefinition: api, containerName: "api" }, { taskDefinition: structuredClone(api), containerName: "api" }, { taskDefinition: worker, containerName: "scheduler-worker" }];
    for (const candidate of candidates) {
      addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table });
      assert.equal(environmentValue(candidate.taskDefinition, "RLS_ENABLED_TABLES"), [...previous, table].join(","));
      assert.equal(environmentValue(candidate.taskDefinition, "UNCHANGED"), "preserved");
    }
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table, expectedPreviousTables: previous });
    assert.deepEqual(environmentValue(api, "RLS_ENABLED_TABLES")?.split(","), rlsRegistry.inventories.classpilotUsageRollupsPostExpand.tables);
    for (const invalid of [`${table},passpilot_pass_denials`, "classpilot_usage_rollup"])
      assert.throws(() => addReviewedRlsTable(taskDefinition("api", previous), { containerName: "api", table: invalid }), /reviewed/);
    assert.throws(() => verifyLiveRlsEnablementSources({ apiTaskDefinition: taskDefinition("api", [...previous, table]), workerTaskDefinition: taskDefinition("scheduler-worker", [...previous, table]), table }), /already enabled/);
  });
  it("admits exactly the four PassPilot rule tables on the verified 121-table serving baseline", () => {
    const tables = rlsRegistry.reviewedEnablementRequests.passpilotRules;
    assert.deepEqual(tables, ["passpilot_destination_policies", "passpilot_pass_limits", "passpilot_encounter_restrictions", "passpilot_pass_denials"]);
    const previous = rlsRegistry.inventories.importProcessingStagesPostExpand.tables;
    assert.equal(previous.length, 121);
    const bundle = tables.join(",");
    const api = taskDefinition("api", previous), worker = taskDefinition("scheduler-worker", previous);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table: bundle });
    const candidates = [{ taskDefinition: api, containerName: "api" }, { taskDefinition: structuredClone(api), containerName: "api" }, { taskDefinition: worker, containerName: "scheduler-worker" }];
    for (const candidate of candidates) {
      addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table: bundle });
      assert.equal(environmentValue(candidate.taskDefinition, "RLS_ENABLED_TABLES"), [...previous, ...tables].join(","));
      assert.equal(environmentValue(candidate.taskDefinition, "UNCHANGED"), "preserved");
    }
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table: bundle, expectedPreviousTables: previous });
    assert.deepEqual(environmentValue(api, "RLS_ENABLED_TABLES")?.split(","), rlsRegistry.inventories.passpilotRulesPostExpand.tables);
    for (const invalid of [tables.slice(0, 3).join(","), [...tables].reverse().join(","), `${bundle},passpilot_pass_limits`])
      assert.throws(() => addReviewedRlsTable(taskDefinition("api", previous), { containerName: "api", table: invalid }), /reviewed/);
    for (const present of [tables.slice(0, 1), tables])
      assert.throws(() => verifyLiveRlsEnablementSources({ apiTaskDefinition: taskDefinition("api", [...previous, ...present]), workerTaskDefinition: taskDefinition("scheduler-worker", [...previous, ...present]), table: bundle }), /already enabled/);
  });
  it("admits only the durable import ledger while preserving the verified serving baseline", () => {
    const previous = rlsRegistry.inventories.classpilotTeacherPreferencesPostExpand.tables;
    const table = rlsRegistry.reviewedEnablementRequests.importProcessingStages.join(",");
    assert.equal(table, "import_processing_stages");
    const api = taskDefinition("api", previous), worker = taskDefinition("scheduler-worker", previous);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table });
    const candidates = [{ taskDefinition: api, containerName: "api" }, { taskDefinition: worker, containerName: "scheduler-worker" }];
    for (const candidate of candidates) addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table });
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table, expectedPreviousTables: previous });
    assert.deepEqual(environmentValue(api, "RLS_ENABLED_TABLES")?.split(","), rlsRegistry.inventories.importProcessingStagesPostExpand.tables);
    assert.throws(() => verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table }), /already enabled/);
  });
  it("admits the personal preference table only after a consistent observed baseline", () => {
    const previous = rlsRegistry.inventories.studentInformationPostExpand.tables;
    const bundle = rlsRegistry.reviewedEnablementRequests.classpilotTeacherPreferences.join(",");
    assert.equal(bundle, "classpilot_teacher_preferences");
    const api = taskDefinition("api", previous), worker = taskDefinition("scheduler-worker", previous);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table: bundle });
    const candidates = [{ taskDefinition: api, containerName: "api" }, { taskDefinition: worker, containerName: "scheduler-worker" }];
    for (const candidate of candidates) {
      addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table: bundle });
      assert.equal(environmentValue(candidate.taskDefinition, "UNCHANGED"), "preserved");
      assert.deepEqual(candidate.taskDefinition.containerDefinitions[0]?.secrets, [{ name: "DATABASE_URL", valueFrom: "parameter/database" }]);
    }
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table: bundle, expectedPreviousTables: previous });
    assert.deepEqual(environmentValue(api, "RLS_ENABLED_TABLES")?.split(","), rlsRegistry.inventories.classpilotTeacherPreferencesPostExpand.tables);
    assert.throws(() => verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table: bundle }), /already enabled/);
  });
  it("admits exactly five contact tables after the historical 114-table workspace admission", () => {
    const tables = rlsRegistry.reviewedEnablementRequests.studentInformation;
    assert.deepEqual(tables, ["student_contact_profiles", "student_contact_profile_versions", "student_information_imports", "student_information_import_items", "student_information_import_assets"]);
    const previous = rlsRegistry.inventories.schoolDisciplinePostExpand.tables;
    assert.equal(previous.length, 114);
    const bundle = tables.join(",");
    const api = taskDefinition("api", previous), worker = taskDefinition("scheduler-worker", previous);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table: bundle });
    const candidates = [{ taskDefinition: api, containerName: "api" }, { taskDefinition: structuredClone(api), containerName: "api" }, { taskDefinition: worker, containerName: "scheduler-worker" }];
    for (const candidate of candidates) {
      addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table: bundle });
      assert.equal(environmentValue(candidate.taskDefinition, "RLS_ENABLED_TABLES"), [...previous, ...tables].join(","));
      assert.equal(environmentValue(candidate.taskDefinition, "UNCHANGED"), "preserved");
      assert.deepEqual(candidate.taskDefinition.containerDefinitions[0]?.secrets, [{ name: "DATABASE_URL", valueFrom: "parameter/database" }]);
    }
    assert.equal(rlsRegistry.inventories.studentInformationPostExpand.count, 119);
    assert.deepEqual(new Set([...previous, ...tables]), new Set(rlsRegistry.inventories.studentInformationPostExpand.tables));
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table: bundle, expectedPreviousTables: previous });
    for (const invalid of [tables.slice(0, 4).join(","), [...tables].reverse().join(","), `${bundle},student_contact_profiles`])
      assert.throws(() => addReviewedRlsTable(taskDefinition("api", previous), { containerName: "api", table: invalid }), /reviewed/);
    for (const present of [tables.slice(0, 1), tables])
      assert.throws(() => verifyLiveRlsEnablementSources({ apiTaskDefinition: taskDefinition("api", [...previous, ...present]), workerTaskDefinition: taskDefinition("scheduler-worker", [...previous, ...present]), table: bundle }), /already enabled/);
  });
  it("admits the five workspace/discipline tables while preserving the verified 109-table baseline", () => {
    const tables = rlsRegistry.reviewedEnablementRequests.mydeskWorkspaceAndDiscipline;
    assert.deepEqual(tables, ["mydesk_preferences", "school_discipline_records", "school_discipline_versions", "school_discipline_attachments", "school_discipline_access"]);
    const bundle = tables.join(","), previous = rlsRegistry.inventories.mydeskImportsPostExpand.tables;
    const api = taskDefinition("api", previous), worker = taskDefinition("scheduler-worker", previous);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table: bundle });
    const candidates = [{ taskDefinition: api, containerName: "api" }, { taskDefinition: structuredClone(api), containerName: "api" }, { taskDefinition: worker, containerName: "scheduler-worker" }];
    for (const candidate of candidates) {
      addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table: bundle });
      assert.equal(environmentValue(candidate.taskDefinition, "RLS_ENABLED_TABLES"), [...previous, ...tables].join(","));
      assert.equal(environmentValue(candidate.taskDefinition, "UNCHANGED"), "preserved");
    }
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table: bundle, expectedPreviousTables: previous });
    for (const invalid of [tables.slice(0, 4).join(","), [...tables].reverse().join(","), `${bundle},mydesk_preferences`])
      assert.throws(() => addReviewedRlsTable(taskDefinition("api", previous), { containerName: "api", table: invalid }), /reviewed/);
    assert.throws(() => verifyLiveRlsEnablementSources({ apiTaskDefinition: taskDefinition("api", [...previous, tables[0]!]), workerTaskDefinition: taskDefinition("scheduler-worker", previous), table: bundle }), /already enabled|match/);
  });
  it("reconciles all six My Desk tables in one forward admission without weakening partial-state guards", () => {
    const tables = rlsRegistry.reviewedEnablementRequests.mydeskReconciliation;
    assert.deepEqual(tables, ["mydesk_attachments", "mydesk_notes", "mydesk_seating_charts",
      "mydesk_import_assets", "mydesk_import_items", "mydesk_imports"]);
    const bundle = tables.join(",");
    const previous = ["students", "teaching_sessions"];
    const api = taskDefinition("api", previous);
    const worker = taskDefinition("scheduler-worker", previous);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table: bundle });
    const candidates = [
      { taskDefinition: api, containerName: "api" },
      { taskDefinition: structuredClone(api), containerName: "api" },
      { taskDefinition: worker, containerName: "scheduler-worker" },
    ];
    for (const candidate of candidates) {
      addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table: bundle });
      assert.equal(environmentValue(candidate.taskDefinition, "RLS_ENABLED_TABLES"), [...previous, ...tables].join(","));
      assert.equal(environmentValue(candidate.taskDefinition, "UNCHANGED"), "preserved");
    }
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table: bundle, expectedPreviousTables: previous });
    for (const invalid of [tables.slice(0, 5).join(","), [...tables].reverse().join(","), `${bundle},mydesk_notes`]) {
      assert.throws(() => addReviewedRlsTable(taskDefinition("api"), { containerName: "api", table: invalid }), /reviewed/);
    }
    for (const present of [tables.slice(0, 1), tables]) {
      assert.throws(() => verifyLiveRlsEnablementSources({
        apiTaskDefinition: taskDefinition("api", [...previous, ...present]),
        workerTaskDefinition: taskDefinition("scheduler-worker", [...previous, ...present]), table: bundle,
      }), /already enabled/);
    }
  });

  it("admits all three import tables together after notebook admission without changing existing gates", () => {
    const tables = rlsRegistry.reviewedEnablementRequests.mydeskImports;
    assert.deepEqual(tables, ["mydesk_import_assets", "mydesk_import_items", "mydesk_imports"]);
    const existing = ["students", "mydesk_attachments", "mydesk_notes", "mydesk_seating_charts"];
    const api = taskDefinition("api", existing), worker = taskDefinition("scheduler-worker", existing);
    const bundle = tables.join(",");
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table: bundle });
    addReviewedRlsTable(api, { containerName: "api", table: bundle });
    addReviewedRlsTable(worker, { containerName: "scheduler-worker", table: bundle });
    verifyEnabledRlsCandidates({ taskDefinitions: [{ taskDefinition: api, containerName: "api" },
      { taskDefinition: worker, containerName: "scheduler-worker" }], table: bundle, expectedPreviousTables: existing });
    for (const invalid of [...tables, tables.slice(0, 2).join(","), [...tables].reverse().join(",")]) {
      assert.throws(() => addReviewedRlsTable(taskDefinition("api", existing), { containerName: "api", table: invalid }), /exact reviewed/);
    }
    assert.equal(environmentValue(api, "UNCHANGED"), "preserved");
  });
  it("admits seating separately while preserving existing notebook settings", () => {
    const tables = rlsRegistry.reviewedEnablementRequests.mydeskSeating;
    assert.deepEqual(tables, ["mydesk_seating_charts"]);
    const existing = ["students", "mydesk_attachments", "mydesk_notes"];
    const api = taskDefinition("api", existing), worker = taskDefinition("scheduler-worker", existing);
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table: tables[0]! });
    addReviewedRlsTable(api, { containerName: "api", table: tables[0]! });
    addReviewedRlsTable(worker, { containerName: "scheduler-worker", table: tables[0]! });
    verifyEnabledRlsCandidates({ taskDefinitions: [{ taskDefinition: api, containerName: "api" },
      { taskDefinition: worker, containerName: "scheduler-worker" }], table: tables[0]!, expectedPreviousTables: existing });
  });
  it("admits both My Desk tables together and rejects partial or reordered requests", () => {
    const tables = rlsRegistry.reviewedEnablementRequests.mydesk;
    assert.deepEqual(tables, ["mydesk_attachments", "mydesk_notes"]);
    const api = taskDefinition("api"), worker = taskDefinition("scheduler-worker");
    const bundle = tables.join(",");
    verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table: bundle });
    addReviewedRlsTable(api, { containerName: "api", table: bundle });
    addReviewedRlsTable(worker, { containerName: "scheduler-worker", table: bundle });
    verifyEnabledRlsCandidates({ taskDefinitions: [
      { taskDefinition: api, containerName: "api" },
      { taskDefinition: worker, containerName: "scheduler-worker" },
    ], table: bundle, expectedPreviousTables: ["students", "teaching_sessions"] });
    for (const invalid of [tables[0]!, tables[1]!, [...tables].reverse().join(",")]) {
      assert.throws(() => addReviewedRlsTable(taskDefinition("api"), { containerName: "api", table: invalid }), /exact reviewed/);
    }
  });

  it("adds only the reviewed table after matching live API/worker admission", () => {
    assert.deepEqual(REVIEWED_RLS_TABLE_ENABLEMENTS, [
      "classpilot_session_summary_deliveries",
      targetTable,
      "classpilot_monitoring_events",
      "classpilot_session_reports",
      "classpilot_session_staff",
      "classpilot_session_student_reports",
      "classpilot_student_control_states",
      ...CLASSPILOT_FAB_RLS_TABLES,
      ...GOPILOT_CHILD_RLS_TABLES,
      ...CLASSPILOT_SCHEDULE_CHANGE_RLS_TABLES,
      "classpilot_evidence_capture_requests",
      "passpilot_kiosk_devices",
      "passpilot_kiosk_sessions",
      ...rlsRegistry.inventories.classpilotRoadmapPostExpand.tables.filter(table =>
        !rlsRegistry.inventories.schoolPilot270PostExpand.tables.includes(table)),
      "classpilot_coverage_group_categories",
      ...CLASSPILOT_SUPERVISION_ACTIVITY_REPORT_RLS_TABLES,
      ...rlsRegistry.reviewedEnablementRequests.classpilotClassTools,
      ...rlsRegistry.reviewedEnablementRequests.passpilotKioskSchedule,
      ...rlsRegistry.reviewedEnablementRequests.mydesk,
      ...rlsRegistry.reviewedEnablementRequests.mydeskSeating,
      ...rlsRegistry.reviewedEnablementRequests.mydeskImports,
      ...rlsRegistry.reviewedEnablementRequests.mydeskWorkspaceAndDiscipline,
      ...rlsRegistry.reviewedEnablementRequests.studentInformation,
      ...rlsRegistry.reviewedEnablementRequests.classpilotTeacherPreferences,
      ...rlsRegistry.reviewedEnablementRequests.importProcessingStages,
      ...rlsRegistry.reviewedEnablementRequests.passpilotRules,
      ...rlsRegistry.reviewedEnablementRequests.classpilotUsageRollups,
      ...rlsRegistry.reviewedEnablementRequests.classpilotUsageRollupDays,
      ...rlsRegistry.reviewedEnablementRequests.passpilotAppointments,
      ...rlsRegistry.reviewedEnablementRequests.classpilotPrivateChatLifecycle,
      ...["classpilot_native_enrollment_tokens", "classpilot_native_installations", "classpilot_native_sessions"],
      ...rlsRegistry.reviewedEnablementRequests.classpilotWindowsBrowser,
      ...rlsRegistry.reviewedEnablementRequests.classpilotTodaySchedule,
      ...rlsRegistry.reviewedEnablementRequests.classpilotApps,
      ...rlsRegistry.reviewedEnablementRequests.schoolSeatBilling,
    ]);
    const api = taskDefinition("api");
    const worker = taskDefinition("scheduler-worker");
    assert.deepEqual(
      verifyLiveRlsEnablementSources({
        apiTaskDefinition: api,
        workerTaskDefinition: worker,
        table: targetTable,
      }),
      { previousTables: ["students", "teaching_sessions"], addedTable: targetTable }
    );

    const standardApi = structuredClone(api);
    const emergencyApi = structuredClone(api);
    const candidateWorker = structuredClone(worker);
    addReviewedRlsTable(standardApi, { containerName: "api", table: targetTable });
    addReviewedRlsTable(emergencyApi, { containerName: "api", table: targetTable });
    addReviewedRlsTable(candidateWorker, {
      containerName: "scheduler-worker",
      table: targetTable,
    });
    verifyEnabledRlsCandidates({
      taskDefinitions: [
        { taskDefinition: standardApi, containerName: "api" },
        { taskDefinition: emergencyApi, containerName: "api" },
        { taskDefinition: candidateWorker, containerName: "scheduler-worker" },
      ],
      table: targetTable,
      expectedPreviousTables: ["students", "teaching_sessions"],
    });

    for (const candidate of [standardApi, emergencyApi, candidateWorker]) {
      assert.equal(environmentValue(candidate, "RLS_GUC_ENABLED"), "true");
      assert.equal(environmentValue(candidate, "UNCHANGED"), "preserved");
      assert.equal(
        environmentValue(candidate, "RLS_ENABLED_TABLES"),
        `students,teaching_sessions,${targetTable}`
      );
      assert.deepEqual(candidate.containerDefinitions[0].secrets, [
        { name: "DATABASE_URL", valueFrom: "parameter/database" },
      ]);
    }
  });

  it("adds the exact reviewed GoPilot child-table bundle atomically", () => {
    const api = taskDefinition("api");
    const worker = taskDefinition("scheduler-worker");
    const bundle = GOPILOT_CHILD_RLS_TABLES.join(",");
    assert.deepEqual(
      verifyLiveRlsEnablementSources({
        apiTaskDefinition: api,
        workerTaskDefinition: worker,
        table: bundle,
      }),
      { previousTables: ["students", "teaching_sessions"], addedTables: GOPILOT_CHILD_RLS_TABLES }
    );
    for (const definition of [api, worker]) {
      addReviewedRlsTable(definition, {
        containerName: definition.containerDefinitions[0].name as "api" | "scheduler-worker",
        table: bundle,
      });
      assert.equal(
        environmentValue(definition, "RLS_ENABLED_TABLES"),
        `students,teaching_sessions,${bundle}`
      );
    }
    verifyEnabledRlsCandidates({
      taskDefinitions: [
        { taskDefinition: api, containerName: "api" },
        { taskDefinition: worker, containerName: "scheduler-worker" },
      ],
      table: bundle,
      expectedPreviousTables: ["students", "teaching_sessions"],
    });
  });

  it("adds the exact reviewed ClassPilot schedule-change bundle atomically", () => {
    const api = taskDefinition("api");
    const worker = taskDefinition("scheduler-worker");
    const bundle = CLASSPILOT_SCHEDULE_CHANGE_RLS_TABLES.join(",");
    assert.deepEqual(
      verifyLiveRlsEnablementSources({
        apiTaskDefinition: api,
        workerTaskDefinition: worker,
        table: bundle,
      }),
      {
        previousTables: ["students", "teaching_sessions"],
        addedTables: CLASSPILOT_SCHEDULE_CHANGE_RLS_TABLES,
      }
    );
    for (const definition of [api, worker]) {
      addReviewedRlsTable(definition, {
        containerName: definition.containerDefinitions[0].name as "api" | "scheduler-worker",
        table: bundle,
      });
      assert.equal(
        environmentValue(definition, "RLS_ENABLED_TABLES"),
        `students,teaching_sessions,${bundle}`
      );
    }
    verifyEnabledRlsCandidates({
      taskDefinitions: [
        { taskDefinition: api, containerName: "api" },
        { taskDefinition: worker, containerName: "scheduler-worker" },
      ],
      table: bundle,
      expectedPreviousTables: ["students", "teaching_sessions"],
    });
    for (const invalid of [
      CLASSPILOT_SCHEDULE_CHANGE_RLS_TABLES[0],
      CLASSPILOT_SCHEDULE_CHANGE_RLS_TABLES.slice(0, 2).join(","),
      [...CLASSPILOT_SCHEDULE_CHANGE_RLS_TABLES].reverse().join(","),
    ]) {
      assert.throws(
        () =>
          verifyLiveRlsEnablementSources({
            apiTaskDefinition: taskDefinition("api"),
            workerTaskDefinition: taskDefinition("scheduler-worker"),
            table: invalid,
          }),
        /must match one exact reviewed singleton or ordered bundle/
      );
    }
  });

  it("adds the complete supervision activity report bundle while preserving prior settings", () => {
    const api = taskDefinition("api");
    const worker = taskDefinition("scheduler-worker");
    const emergency = taskDefinition("api");
    const bundle = CLASSPILOT_SUPERVISION_ACTIVITY_REPORT_RLS_TABLES.join(",");
    assert.deepEqual(CLASSPILOT_SUPERVISION_ACTIVITY_REPORT_RLS_TABLES, [
      "classpilot_supervision_report_segments", "classpilot_supervision_student_reports", "classpilot_supervision_summary_deliveries",
    ]);
    assert.deepEqual(verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table: bundle }), {
      previousTables: ["students", "teaching_sessions"], addedTables: CLASSPILOT_SUPERVISION_ACTIVITY_REPORT_RLS_TABLES,
    });
    const candidates = [
      { taskDefinition: api, containerName: "api" },
      { taskDefinition: emergency, containerName: "api" },
      { taskDefinition: worker, containerName: "scheduler-worker" },
    ];
    for (const candidate of candidates) {
      addReviewedRlsTable(candidate.taskDefinition, { containerName: candidate.containerName, table: bundle });
      assert.equal(environmentValue(candidate.taskDefinition, "RLS_ENABLED_TABLES"), `students,teaching_sessions,${bundle}`);
      assert.equal(environmentValue(candidate.taskDefinition, "UNCHANGED"), "preserved");
      assert.equal(environmentValue(candidate.taskDefinition, "RLS_GUC_ENABLED"), "true");
    }
    verifyEnabledRlsCandidates({ taskDefinitions: candidates, table: bundle, expectedPreviousTables: ["students", "teaching_sessions"] });
    for (const invalid of [
      CLASSPILOT_SUPERVISION_ACTIVITY_REPORT_RLS_TABLES[0],
      CLASSPILOT_SUPERVISION_ACTIVITY_REPORT_RLS_TABLES.slice(0, 2).join(","),
      [...CLASSPILOT_SUPERVISION_ACTIVITY_REPORT_RLS_TABLES].reverse().join(","),
    ]) {
      assert.throws(() => verifyLiveRlsEnablementSources({
        apiTaskDefinition: taskDefinition("api"), workerTaskDefinition: taskDefinition("scheduler-worker"), table: invalid,
      }), /must match one exact reviewed singleton or ordered bundle/);
    }
    assert.throws(() => verifyLiveRlsEnablementSources({ apiTaskDefinition: api, workerTaskDefinition: worker, table: bundle }), /already enabled/);
  });

  it("adds the exact reviewed ClassPilot FAB state bundle atomically", () => {
    const api = taskDefinition("api");
    const worker = taskDefinition("scheduler-worker");
    const bundle = CLASSPILOT_FAB_RLS_TABLES.join(",");
    assert.deepEqual(
      verifyLiveRlsEnablementSources({
        apiTaskDefinition: api,
        workerTaskDefinition: worker,
        table: bundle,
      }),
      {
        previousTables: ["students", "teaching_sessions"],
        addedTables: CLASSPILOT_FAB_RLS_TABLES,
      }
    );
    for (const definition of [api, worker]) {
      addReviewedRlsTable(definition, {
        containerName: definition.containerDefinitions[0].name as "api" | "scheduler-worker",
        table: bundle,
      });
      assert.equal(
        environmentValue(definition, "RLS_ENABLED_TABLES"),
        `students,teaching_sessions,${bundle}`
      );
    }
    verifyEnabledRlsCandidates({
      taskDefinitions: [
        { taskDefinition: api, containerName: "api" },
        { taskDefinition: worker, containerName: "scheduler-worker" },
      ],
      table: bundle,
      expectedPreviousTables: ["students", "teaching_sessions"],
    });
    for (const invalid of [
      CLASSPILOT_FAB_RLS_TABLES[0],
      CLASSPILOT_FAB_RLS_TABLES.slice(0, 3).join(","),
      [...CLASSPILOT_FAB_RLS_TABLES].reverse().join(","),
    ]) {
      assert.throws(
        () => verifyLiveRlsEnablementSources({
          apiTaskDefinition: taskDefinition("api"),
          workerTaskDefinition: taskDefinition("scheduler-worker"),
          table: invalid,
        }),
        /must match one exact reviewed singleton or ordered bundle/
      );
    }
  });

  it("adds the exact SchoolPilot 2.7.0 persistence expansion atomically", () => {
    const api = taskDefinition("api");
    const worker = taskDefinition("scheduler-worker");
    const bundle = SCHOOLPILOT_270_ADDITIVE_RLS_TABLES.join(",");
    assert.deepEqual(SCHOOLPILOT_270_ADDITIVE_RLS_TABLES, [
      "classpilot_evidence_capture_requests",
      "passpilot_kiosk_devices",
      "passpilot_kiosk_sessions",
    ]);
    assert.deepEqual(
      verifyLiveRlsEnablementSources({
        apiTaskDefinition: api,
        workerTaskDefinition: worker,
        table: bundle,
      }),
      {
        previousTables: ["students", "teaching_sessions"],
        addedTables: SCHOOLPILOT_270_ADDITIVE_RLS_TABLES,
      },
    );
    for (const definition of [api, worker]) {
      const containerName = definition.containerDefinitions[0]?.name;
      assert.ok(containerName === "api" || containerName === "scheduler-worker");
      addReviewedRlsTable(definition, {
        containerName,
        table: bundle,
      });
      assert.equal(
        environmentValue(definition, "RLS_ENABLED_TABLES"),
        `students,teaching_sessions,${bundle}`,
      );
    }
    assert.throws(
      () => verifyLiveRlsEnablementSources({
        apiTaskDefinition: taskDefinition("api"),
        workerTaskDefinition: taskDefinition("scheduler-worker"),
        table: SCHOOLPILOT_270_ADDITIVE_RLS_TABLES.slice(0, 2).join(","),
      }),
      /must match one exact reviewed singleton or ordered bundle/,
    );
  });

  it("preserves both kill switches by rejecting unsafe or redundant activation", () => {
    assert.throws(
      () =>
        verifyLiveRlsEnablementSources({
          apiTaskDefinition: taskDefinition("api", undefined, "false"),
          workerTaskDefinition: taskDefinition("scheduler-worker"),
          table: targetTable,
        }),
      /requires RLS_GUC_ENABLED=true on both live services/
    );
    assert.throws(
      () =>
        verifyLiveRlsEnablementSources({
          apiTaskDefinition: taskDefinition("api"),
          workerTaskDefinition: taskDefinition("scheduler-worker", ["students"]),
          table: targetTable,
        }),
      /allowlists must match exactly/
    );
    assert.throws(
      () =>
        verifyLiveRlsEnablementSources({
          apiTaskDefinition: taskDefinition("api", ["students", targetTable]),
          workerTaskDefinition: taskDefinition("scheduler-worker", ["students", targetTable]),
          table: targetTable,
        }),
      /already enabled; omit the one-time/
    );
    assert.throws(
      () =>
        addReviewedRlsTable(taskDefinition("api"), {
          containerName: "api",
          table: "students",
        }),
      /not reviewed/
    );
    const unexpectedCandidate = taskDefinition("api", [
      "students",
      "teaching_sessions",
      "unexpected_table",
      targetTable,
    ]);
    assert.throws(
      () =>
        verifyEnabledRlsCandidates({
          taskDefinitions: [{ taskDefinition: unexpectedCandidate, containerName: "api" }],
          table: targetTable,
          expectedPreviousTables: ["students", "teaching_sessions"],
        }),
      /allowlists drifted/
    );
  });

  it("keeps ordinary deploys unchanged and gates the explicit flag before mutation", () => {
    assert.match(
      deploySource,
      /--enable-rls-table\)[\s\S]*ENABLE_RLS_TABLE="\$2"/
    );
    const validationStart = deploySource.indexOf("validate_rls_table_enablement_mode() {");
    const validationEnd = deploySource.indexOf(
      "validate_classpilot_tile_auth_plan_gate_mode()",
      validationStart
    );
    assert.ok(validationStart >= 0 && validationEnd > validationStart);
    const validation = deploySource.slice(validationStart, validationEnd);
    assert.match(
      validation,
      /enforce-deploy-rls-allowlist\.mjs" validate-request[\s\S]*--table "\$ENABLE_RLS_TABLE"/,
    );
    assert.doesNotMatch(validation, /case "\$ENABLE_RLS_TABLE"/);
    assert.match(validation, /"\$ENV" != "production"/);
    assert.match(validation, /"\$DEPLOY_BACKEND" != true/);
    assert.match(validation, /"\$DEPLOY_FRONTEND" != false/);
    assert.match(
      deploySource,
      /resolve_classpilot_candidate_source_task_definitions[\s\S]*preflight_rls_table_enablement_sources[\s\S]*Building Docker image/
    );
    assert.match(
      deploySource,
      /if \[\[ -n "\$ENABLE_RLS_TABLE" \]\]; then[\s\S]*enforce-deploy-rls-allowlist\.mjs" add[\s\S]*\.taskdef-new\.json/
    );
    assert.match(
      deploySource,
      /register_classpilot_candidate_worker_task_definition[\s\S]*verify_registered_rls_table_enablement_candidates/
    );
    assert.match(
      deploySource,
      /REQUIRE_RLS_TABLE_ENFORCEMENT[\s\S]*--overrides "\$MIGRATION_OVERRIDES"/
    );
    assert.doesNotMatch(deploySource, /RLS_ALLOWLIST_MIGRATION_VERSION/);
  });

  it("makes the migration task prove the table, FORCE RLS, and tenant policy", () => {
    const assertion = readFileSync(new URL("../src/db/rlsEnforcement.ts", import.meta.url), "utf8");
    assert.match(assertion, /isReviewedRlsEnforcementRequest\(tables\)/);
    assert.match(assertion, /environment\.RLS_GUC_ENABLED !== "true"/);
    assert.match(assertion, /enabled\.has\(table\)/);
    assert.match(assertion, /relation\.relrowsecurity/);
    assert.match(assertion, /relation\.relforcerowsecurity/);
    assert.match(assertion, /policy\?\.name === "tenant_isolation"/);
    assert.match(assertion, /policy\.checkExpression === CATALOG_TENANT_PREDICATE/);
    assert.match(assertion, /entry\.policies\.length === 1/);
    const oneOff = migrationSource.slice(migrationSource.indexOf("async function runMigrationsAndExit"),
      migrationSource.indexOf("async function runLegacyMigrationsAndExit"));
    assert.match(oneOff, /await runVersionedMigrations\(\);[\s\S]*await assertRequiredRlsEnforcement\(pool\);[\s\S]*process\.exit\(0\)/);
    assert.doesNotMatch(oneOff, /catch|runStartupMigrations/);
    assert.doesNotMatch(oneOff, /allowNonProductionBootstrapRole/);
    const legacy = migrationSource.slice(migrationSource.indexOf("export async function runStartupMigrations"),
      migrationSource.indexOf("async function runMigrationsAndExit"));
    assert.match(legacy, /NODE_ENV === "production"[\s\S]*LEGACY_STARTUP_MIGRATIONS_FORBIDDEN[\s\S]*allowNonProductionBootstrapRole: true/);
  });

  it("documents the reviewed bundle, adopted production baseline, and kill-switch preservation", () => {
    assert.match(
      productionRunbook,
      /--enable-rls-table passpilot_grade_students/
    );
    assert.match(
      productionRunbook,
      /--enable-rls-table authorized_pickups,custody_alerts,dismissal_changes,dismissal_overrides,dismissal_queue,family_group_students,homeroom_teachers/
    );
    assert.match(
      productionRunbook,
      /--enable-rls-table classpilot_schedule_change_pairs,classpilot_schedule_changes,classpilot_schedule_change_legs/
    );
    assert.match(
      productionRunbook,
      /--enable-rls-table classpilot_chat_deliveries,poll_responses,polls,session_settings/
    );
    assert.match(productionRunbook, /Omit the flag on later deploys/);
    assert.match(productionRunbook, /per-table kill-switch removal then remains removed/);
    const defaultAllowlist = terraformVariables.match(
      /variable "rls_enabled_tables"[\s\S]*?default\s*=\s*"([^"]+)"/
    )?.[1] ?? "";
    const productionAllowlist = productionTfvars.match(
      /^rls_enabled_tables\s*=\s*"([^"]+)"/m
    )?.[1] ?? "";
    for (const table of CLASSPILOT_SCHEDULE_CHANGE_RLS_TABLES) {
      assert.equal(
        productionAllowlist.split(",").includes(table),
        true,
        `${table} must remain in production.tfvars after verified live baseline adoption`
      );
    }
    for (const table of CLASSPILOT_FAB_RLS_TABLES) {
      assert.equal(
        productionAllowlist.split(",").includes(table),
        true,
        `${table} must remain in production.tfvars after verified live baseline adoption`,
      );
    }
    const productionTables = productionAllowlist.split(",");
    assert.equal(productionTables.length, 121);
    assert.equal(new Set(productionTables).size, 121);
    assert.deepEqual(new Set(productionTables), new Set(rlsRegistry.inventories.importProcessingStagesPostExpand.tables));
    assert.deepEqual(defaultAllowlist.split(","), rlsRegistry.inventories.schoolPilot270PostExpand.tables);
    assert.equal(rlsRegistry.inventories.historicalObservedProduction.count, 72);
    assert.equal(rlsRegistry.inventories.historicalObservedProduction.tables.length, 72);
    assert.deepEqual(
      rlsRegistry.inventories.historicalObservedProduction.tables.slice(
        -CLASSPILOT_FAB_RLS_TABLES.length,
      ),
      [...CLASSPILOT_FAB_RLS_TABLES],
    );
    assert.match(productionRunbook, /exact observed 72-table live/);
    assert.match(productionRunbook, /75-table 2\.7\.0/);
    assert.match(productionRunbook, /Do not use the Terraform baseline to bypass/);
  });
});
