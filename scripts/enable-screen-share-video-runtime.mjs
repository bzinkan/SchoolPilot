#!/usr/bin/env node

// One-release deploy delta for Share my screen: the API gains a reference to
// the video service's credentials. Emergency and worker revisions inherit it,
// and later deploys carry it forward. The value itself is never read here.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const SCREEN_SHARE_SECRET_NAME = "CLOUDFLARE_REALTIME_CREDENTIALS";

export function screenShareSecretArn({ region, accountId, project, environment }) {
  if (!/^[a-z]{2}-[a-z]+-\d$/.test(region || "") || !/^\d{12}$/.test(accountId || "") ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(project || "") ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(environment || "")) {
    throw new Error("Invalid region, account, project, or environment for the screen-share credentials");
  }
  return `arn:aws:ssm:${region}:${accountId}:parameter/${project}/${environment}/${SCREEN_SHARE_SECRET_NAME}`;
}

function onlyContainer(taskDefinition, containerName) {
  const matches = (taskDefinition?.containerDefinitions || []).filter((entry) => entry?.name === containerName);
  if (matches.length !== 1) {
    throw new Error(`Task definition must contain exactly one ${containerName} container; found ${matches.length}`);
  }
  if ((matches[0].environment || []).some((entry) => entry?.name === SCREEN_SHARE_SECRET_NAME)) {
    throw new Error(`${containerName} must never carry ${SCREEN_SHARE_SECRET_NAME} as inline environment data`);
  }
  return matches[0];
}

export function addScreenShareVideo(taskDefinition, { containerName, secretArn }) {
  const container = onlyContainer(taskDefinition, containerName);
  container.secrets = [
    ...(container.secrets || []).filter((entry) => entry?.name !== SCREEN_SHARE_SECRET_NAME),
    { name: SCREEN_SHARE_SECRET_NAME, valueFrom: secretArn },
  ];
  return taskDefinition;
}

export function assertScreenShareVideo(taskDefinition, { containerName, secretArn }) {
  const found = (onlyContainer(taskDefinition, containerName).secrets || []).filter((entry) => entry?.name === SCREEN_SHARE_SECRET_NAME);
  if (found.length !== 1 || found[0].valueFrom !== secretArn) {
    throw new Error(`${containerName} must reference exactly the reviewed ${SCREEN_SHARE_SECRET_NAME} parameter`);
  }
}

function main([command, ...rest]) {
  const options = {};
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index], value = rest[index + 1];
    if (!key?.startsWith("--") || value === undefined || Object.hasOwn(options, key.slice(2))) {
      throw new Error(`Invalid or repeated argument: ${key}`);
    }
    options[key.slice(2)] = value;
  }
  const request = {
    containerName: options.container,
    secretArn: screenShareSecretArn({
      region: options.region, accountId: options["account-id"], project: options.project, environment: options.environment,
    }),
  };
  const path = options["task-definition"];
  const taskDefinition = JSON.parse(readFileSync(path, "utf8"));
  if (command === "add") writeFileSync(path, JSON.stringify(addScreenShareVideo(taskDefinition, request)));
  else if (command === "verify") assertScreenShareVideo(taskDefinition, request);
  else throw new Error("Usage: enable-screen-share-video-runtime.mjs add|verify --task-definition <file> --container <name> ...");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try { main(process.argv.slice(2)); } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
