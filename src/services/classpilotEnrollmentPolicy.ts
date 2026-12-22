import { createHmac, randomBytes } from "node:crypto";

type Mode = "assigned" | "shared" | "both";

// Only new managed schools use this format. Keep the mode on the private
// school secret so rotation preserves it without reading an application.
export function newManagedSecret(schoolId: string, mode: Mode) {
  return "O2K." + schoolId + "." + mode + "." + randomBytes(32).toString("base64url");
}

export function managedMode(schoolId: string, secret?: string | null): Mode | undefined {
  const match = /^O2K\.([a-f0-9-]{36})\.(assigned|shared|both)\.[A-Za-z0-9_-]{43}$/.exec(secret || "");
  if (!match || match[1] !== schoolId) return;
  const mode = match[2];
  if (mode === "assigned" || mode === "shared" || mode === "both") return mode;
}

// Neither group receives the school secret or a way to compute the other
// group's policy. Rotating the secret retires both group credentials.
export function enrollmentPolicyKeys(schoolId: string, secret?: string | null): {
  key: string | null; assignedKey?: string; sharedKey?: string;
} {
  const mode = managedMode(schoolId, secret);
  if (!mode || !secret) return { key: secret ?? null };
  const derive = (prefix: string) => prefix + "." + schoolId + "." +
    createHmac("sha256", secret).update("classpilot:" + prefix + ":" + schoolId).digest("base64url");
  const assignedKey = mode === "shared" ? undefined : derive("O2A");
  const sharedKey = mode === "assigned" ? undefined : derive("O2S");
  return { key: assignedKey ?? sharedKey ?? null, assignedKey, sharedKey };
}

export function rotateEnrollmentSecret(schoolId: string, previous?: string | null) {
  const mode = managedMode(schoolId, previous);
  return mode ? newManagedSecret(schoolId, mode) : randomBytes(24).toString("base64url");
}
