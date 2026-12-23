/**
 * One open-tab command goes to the whole class, but each student needs a link
 * of their own. The stored command, which staff can read back, holds only the
 * page's address. The student's one-use part is added to the frame as it is
 * sent, and is never saved.
 */
const LINK_PART = /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/;

export function screenSharePageUrl(env: NodeJS.ProcessEnv = process.env): string {
  return new URL("/classpilot/watch", env.PUBLIC_BASE_URL || "http://localhost:4000").toString();
}

export function openTabAddressForStudent(storedUrl: string, linkPart: string): string {
  if (storedUrl !== screenSharePageUrl() || !LINK_PART.test(linkPart)) {
    throw new Error("Only the shared screen page takes a student's own link");
  }
  return `${storedUrl}#${linkPart}`;
}

/** The student's own part, also where the address is inside a message or another address. */
const LINK_IN_TEXT = /(classpilot(?:\/|%2F)watch(?:\/|%2F)?)(?:#|%23)[0-9a-f-]{36}\.[A-Za-z0-9_-]+/gi;

/** Anything a student's Chromebook reports, without their own part of the link. */
export function withoutStudentLink<T>(reported: T): T {
  if (typeof reported === "string") {
    const page = screenSharePageUrl();
    return (reported.startsWith(`${page}#`) ? page : reported.replace(LINK_IN_TEXT, "$1")) as T;
  }
  if (!reported || typeof reported !== "object") return reported;
  const text = JSON.stringify(reported), clean = text.replace(LINK_IN_TEXT, "$1");
  return clean === text ? reported : JSON.parse(clean) as T;
}

/** What a task may deliver for a stored open-tab command. */
export function openTabAddressMatches(storedUrl: unknown, sentUrl: unknown): boolean {
  if (typeof storedUrl !== "string" || typeof sentUrl !== "string") return false;
  if (sentUrl === storedUrl) return true;
  return storedUrl === screenSharePageUrl()
    && sentUrl.startsWith(`${storedUrl}#`)
    && LINK_PART.test(sentUrl.slice(storedUrl.length + 1));
}
