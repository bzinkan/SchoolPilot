import { parseClasspilotSchoolScope } from "./classpilotSchoolScope.js";

/**
 * Share my screen (docs/CLASSPILOT_SCREEN_SHARE.md). Off unless
 * CLASSPILOT_SCREEN_SHARE_MODE is exactly "on", the school is named in
 * CLASSPILOT_SCREEN_SHARE_SCHOOL_IDS and the video service is configured.
 *
 * Unlike the shared teaching resources list, an empty list means no school. The
 * picture travels through an outside video service, so a school joins only when
 * someone has named it.
 */
export function isScreenShareEnabled(
  schoolId: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!schoolId || env.CLASSPILOT_SCREEN_SHARE_MODE !== "on") return false;
  const schools = parseClasspilotSchoolScope(env.CLASSPILOT_SCREEN_SHARE_SCHOOL_IDS);
  return Boolean(schools?.has(schoolId)) && screenShareVideoSettings(env) !== null;
}

export type ScreenShareVideoSettings = {
  appId: string;
  appSecret: string;
  turnKeyId: string;
  turnKeySecret: string;
};

/**
 * CLOUDFLARE_REALTIME_CREDENTIALS is one secret holding all four as JSON. All
 * or nothing: without the backup route a strict school network shows no picture.
 */
export function screenShareVideoSettings(
  env: NodeJS.ProcessEnv = process.env,
): ScreenShareVideoSettings | null {
  let value: Partial<Record<keyof ScreenShareVideoSettings, unknown>> | null;
  try { value = JSON.parse(env.CLOUDFLARE_REALTIME_CREDENTIALS || "null"); } catch { return null; }
  const { appId, appSecret, turnKeyId, turnKeySecret } = value ?? {};
  const given = (part: unknown): part is string => typeof part === "string" && part.length > 0;
  if (!given(appId) || !given(appSecret) || !given(turnKeyId) || !given(turnKeySecret)) return null;
  return { appId, appSecret, turnKeyId, turnKeySecret };
}

export const SCREEN_SHARE_LIMITS = Object.freeze({
  viewers: 50,
  /** A share also ends with its class, whichever comes first. */
  minutes: 60,
  gigabytesPerSchoolMonth: 500,
  /**
   * The teacher's page reports every 5 seconds, a student's every 5 to 6. The
   * promise is 45 seconds; this leaves time to notice and to cut the picture.
   */
  teacherSilenceMs: 42_000,
  /** Before anyone can watch: choosing a screen and connecting can be slow. */
  startSilenceMs: 90_000,
  viewerSilenceMs: 42_000,
  /** How long an unopened link works: a sleeping Chromebook opens it late. */
  inviteMinutes: 10,
});
