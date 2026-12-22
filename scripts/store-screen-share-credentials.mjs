#!/usr/bin/env node

// Stores the video service's four credentials as one SSM SecureString, read
// from a private file so they never appear on a screen or a command line.
//   node scripts/store-screen-share-credentials.mjs --from <env file> --profile <aws profile>
// The file holds CF_APP_ID, CF_APP_SECRET, CF_TURN_KEY_ID and CF_TURN_KEY_SECRET.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const NAMES = { appId: "CF_APP_ID", appSecret: "CF_APP_SECRET", turnKeyId: "CF_TURN_KEY_ID", turnKeySecret: "CF_TURN_KEY_SECRET" };

export function credentialsFrom(text) {
  const lines = new Map(text.split(/\r?\n/).filter((line) => line.includes("=") && !line.startsWith("#"))
    .map((line) => [line.slice(0, line.indexOf("=")).trim(), line.slice(line.indexOf("=") + 1).trim().replace(/^(["'])(.*)\1$/, "$2")]));
  const missing = Object.values(NAMES).filter((name) => !/^[A-Za-z0-9_-]{16,256}$/.test(lines.get(name) || ""));
  if (missing.length) throw new Error(`The file is missing or has an unexpected value for: ${missing.join(", ")}`);
  return Object.fromEntries(Object.entries(NAMES).map(([key, name]) => [key, lines.get(name)]));
}

function main(argv) {
  const option = (name) => { const at = argv.indexOf(name); return at < 0 ? undefined : argv[at + 1]; };
  const from = option("--from"), profile = option("--profile");
  if (!from || !profile) throw new Error("Usage: store-screen-share-credentials.mjs --from <env file> --profile <aws profile>");
  const directory = mkdtempSync(join(tmpdir(), "schoolpilot-screen-share-"));
  try {
    const request = join(directory, "request.json");
    writeFileSync(request, JSON.stringify({
      Name: "/schoolpilot/production/CLOUDFLARE_REALTIME_CREDENTIALS", Type: "SecureString", Overwrite: true,
      Value: JSON.stringify(credentialsFrom(readFileSync(from, "utf8"))),
    }), { mode: 0o600 });
    const { status } = spawnSync("aws", ["ssm", "put-parameter", "--cli-input-json", `file://${request}`,
      "--region", "us-east-1", "--profile", profile, "--no-cli-pager", "--query", "Version", "--output", "text"], { stdio: ["ignore", "inherit", "inherit"] });
    if (status !== 0) throw new Error("AWS did not store the credentials.");
    process.stdout.write("Stored. The number above is the parameter's version.\n");
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try { main(process.argv.slice(2)); } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
