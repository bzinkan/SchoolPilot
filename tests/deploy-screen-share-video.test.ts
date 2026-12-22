import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import {
  addScreenShareVideo,
  assertScreenShareVideo,
  screenShareSecretArn,
  type TaskDefinition,
} from "../scripts/enable-screen-share-video-runtime.mjs";
import { credentialsFrom } from "../scripts/store-screen-share-credentials.mjs";
import { screenShareVideoSettings } from "../src/config/classpilotScreenShare.js";

const context = { region: "us-east-1", accountId: "123456789012", project: "schoolpilot", environment: "production" };
const SECRET = "CLOUDFLARE_REALTIME_CREDENTIALS";
const SECRET_ARN = `arn:aws:ssm:us-east-1:123456789012:parameter/schoolpilot/production/${SECRET}`;
const request = { containerName: "api", secretArn: SECRET_ARN };
const helperPath = fileURLToPath(new URL("../scripts/enable-screen-share-video-runtime.mjs", import.meta.url));
const deploySource = readFileSync(new URL("../scripts/deploy.sh", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const slice = (from: string, to: string) => {
  const start = deploySource.indexOf(from);
  assert.ok(start > 0, `deploy.sh lost ${from}`);
  return deploySource.slice(start, deploySource.indexOf(to, start));
};

function apiTaskDefinition(): TaskDefinition & { containerDefinitions: NonNullable<TaskDefinition["containerDefinitions"]> } {
  return {
    family: "schoolpilot-production-api",
    containerDefinitions: [{
      name: "api",
      environment: [{ name: "GOOGLE_CLIENT_ID", value: "google-client" }],
      secrets: [{ name: "GOOGLE_CLIENT_SECRET", valueFrom: "arn:google" }],
    }],
  };
}

describe("screen-share video deploy delta", () => {
  it("adds only the credentials reference, once, and keeps everything else", () => {
    assert.equal(screenShareSecretArn(context), SECRET_ARN);
    assert.throws(() => screenShareSecretArn({ ...context, accountId: "1234" }));
    const twice = addScreenShareVideo(addScreenShareVideo(apiTaskDefinition(), request), request);
    const api = twice.containerDefinitions[0]!;
    assert.deepEqual(api.environment, [{ name: "GOOGLE_CLIENT_ID", value: "google-client" }]);
    assert.deepEqual(api.secrets, [
      { name: "GOOGLE_CLIENT_SECRET", valueFrom: "arn:google" },
      { name: SECRET, valueFrom: SECRET_ARN },
    ]);
    assert.doesNotThrow(() => assertScreenShareVideo(twice, request));
  });

  it("refuses an inline value, a missing container, and a lost or changed reference", () => {
    const inline = apiTaskDefinition();
    inline.containerDefinitions[0]!.environment!.push({ name: SECRET, value: "plaintext" });
    assert.throws(() => addScreenShareVideo(inline, request), /inline/);
    assert.throws(() => addScreenShareVideo(apiTaskDefinition(), { ...request, containerName: "scheduler-worker" }), /exactly one/);
    assert.throws(() => assertScreenShareVideo(apiTaskDefinition(), request), /reviewed/);
    const other = addScreenShareVideo(apiTaskDefinition(), { ...request, secretArn: SECRET_ARN.replace("production", "staging") });
    assert.throws(() => assertScreenShareVideo(other, request), /reviewed/);
  });

  it("renders and verifies a task definition file through the commands deploy.sh runs", () => {
    const directory = mkdtempSync(join(tmpdir(), "schoolpilot-screen-share-video-"));
    const file = join(directory, "taskdef.json");
    writeFileSync(file, JSON.stringify(apiTaskDefinition()));
    const run = (command: string, environment = context.environment) => spawnSync(process.execPath, [helperPath, command,
      "--task-definition", file, "--container", "api", "--region", context.region, "--account-id", context.accountId,
      "--project", context.project, "--environment", environment], { encoding: "utf8" });
    try {
      assert.notEqual(run("verify").status, 0);
      assert.equal(run("add").status, 0);
      assert.equal(run("verify").status, 0);
      assert.notEqual(run("verify", "staging").status, 0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("deploy.sh --enable-screen-share-video", () => {
  it("is a one-release backend flag, checked before the image build", () => {
    const validation = slice("validate_screen_share_video_enablement_mode() {", "\n}\n");
    for (const guard of ['"$DEPLOY_BACKEND" != true', '"$DEPLOY_FRONTEND" != false', '"$CONFIRM_PROTECTED_WINDOW_PRODUCTION_MUTATION" == true',
      '"$APPLY_STAFF_IDENTITY_CONTRACTS" == true', '-n "$SAME_IMAGE_NETWORKING_STAGE"', '"$CAPACITY_ACCEPTANCE_RELEASE" == true']) {
      assert.ok(validation.includes(guard), `missing guard ${guard}`);
    }
    const call = deploySource.indexOf("if ! validate_screen_share_video_enablement_mode; then");
    assert.ok(call > 0 && call < deploySource.indexOf("docker build"));
  });

  it("checks the parameter's type without reading its value", () => {
    const preflight = slice("preflight_screen_share_video_secret() {", "\n}\n");
    assert.match(preflight, /MSYS2_ARG_CONV_EXCL="\*" aws ssm describe-parameters/);
    assert.match(preflight, /!= "SecureString"/);
    assert.doesNotMatch(preflight, /--with-decryption|get-parameter/);
    assert.match(deploySource, /preflight_microsoft_sign_in_secret\n\s+preflight_screen_share_video_secret\n/);
  });

  it("reaches the API and emergency revisions before they register, then checks all three", () => {
    const add = deploySource.indexOf('enable-screen-share-video-runtime.mjs" add');
    assert.ok(add > deploySource.indexOf('fs.writeFileSync(".taskdef-new.json"'));
    assert.ok(add < deploySource.indexOf("STANDARD_API_CANDIDATE_TASK_DEFINITION_ARN=$(aws ecs register-task-definition"));
    assert.ok(add < deploySource.indexOf('EMERGENCY_FAMILY="${NAME}-api-emergency"'));
    assert.match(deploySource, /verify_registered_microsoft_sign_in_candidates\n\s+verify_registered_screen_share_video_candidates\n/);
    assert.match(slice("verify_registered_screen_share_video_candidates() {", "\n}\n"), /for label in standard-api emergency-api scheduler-worker/);
  });
});

describe("storing the video credentials", () => {
  const file = ["# comment", `CF_APP_ID=${"a".repeat(32)}`, `CF_APP_SECRET="${"b".repeat(64)}"`,
    `CF_TURN_KEY_ID=${"c".repeat(32)}`, `CF_TURN_KEY_SECRET=${"d".repeat(64)}`, "PORT=3000"].join("\r\n");
  it("stores exactly what the API reads", () => {
    const stored = JSON.stringify(credentialsFrom(file));
    assert.deepEqual(screenShareVideoSettings({ [SECRET]: stored }), {
      appId: "a".repeat(32), appSecret: "b".repeat(64), turnKeyId: "c".repeat(32), turnKeySecret: "d".repeat(64),
    });
  });
  it("names a missing value without repeating any", () => {
    assert.throws(() => credentialsFrom(file.replace(/CF_TURN_KEY_SECRET=.*/, "CF_TURN_KEY_SECRET=short!")), (error: Error) => {
      assert.match(error.message, /CF_TURN_KEY_SECRET$/);
      assert.doesNotMatch(error.message, /short|aaaa|bbbb/);
      return true;
    });
  });
});
