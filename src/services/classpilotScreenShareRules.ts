/**
 * The rules of a shared screen: who may watch, when it ends, and what has to be
 * cut off. Plain functions on one record. No HTTP, database, Redis or video
 * service in here, so each rule can be tested alone.
 *
 * A viewer can never send a picture: the server passes on no offer from a
 * viewer and refuses an answer that offers to send.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { SCREEN_SHARE_LIMITS } from "../config/classpilotScreenShare.js";

/** An opened link can be asked again this long, in case the reply was lost. */
const REOPEN_MS = 15_000;
/** Twice the most the teacher's page is allowed to send. */
const MOST_BYTES_A_SECOND = 200_000;

export type ScreenShareEnd =
  | "stopped" | "replaced" | "failed" | "class_ended" | "time_limit" | "data_limit" | "teacher_left";
export type Connection = { sessionId: string; mid: string };
/** Something the video service still has to close or cancel. */
/** `tryAt`: some request is on it until then, so a class ending does not repeat the work. */
export type Cut = { id: string; tryAt?: number } & ({ connection: Connection } | { iceUsername: string });

export type Viewer = {
  studentId: string;
  studentSessionId: string;
  /** In the link. Gone once the student's page connects with its ticket. */
  inviteHash: string | null;
  inviteExpiresAt: number;
  ticketHash: string | null;
  attempt: number;
  connection: Connection | null;
  iceUsername: string | null;
  seenAt: number;
  playing: boolean;
  bytes: number;
  /** The teacher or a change of class took this student out of the share. */
  removed: boolean;
};

export type ScreenShare = {
  id: string;
  schoolId: string;
  teacherId: string;
  teachingSessionId: string;
  state: "starting" | "live" | "ended";
  endedBecause: ScreenShareEnd | null;
  createdAt: number;
  deadline: number;
  teacherSeenAt: number;
  publisher: Connection | null;
  publishing: boolean;
  teacherIceUsername: string | null;
  viewers: Viewer[];
  cuts: Cut[];
};

export class ScreenShareRefused extends Error {
  readonly expose = true;
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = "ScreenShareRefused";
  }
}

const ended = () => new ScreenShareRefused("This share has ended.", 410, "SCREEN_SHARE_ENDED");
const notYours = () => new ScreenShareRefused("This link is no longer open.", 403, "SCREEN_SHARE_TICKET_REFUSED");

const hash = (secret: string) => createHash("sha256").update(secret).digest("base64url");
const matches = (secret: string, stored: string | null) => {
  if (!stored) return false;
  const [a, b] = [Buffer.from(hash(secret)), Buffer.from(stored)];
  return a.length === b.length && timingSafeEqual(a, b);
};

/** `<share>.<secret>`: the share finds the record, the secret proves the holder. */
const TICKET = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/;
export function readTicket(value: unknown): { shareId: string; secret: string } {
  const [, shareId, secret] = (typeof value === "string" && TICKET.exec(value)) || [];
  if (!shareId || !secret) throw notYours();
  return { shareId, secret };
}
const newSecret = () => randomBytes(32).toString("base64url");

/** One moving picture and nothing else: no sound and no second picture. */
export function offerIsOneScreen(sdp: string): boolean {
  const parts = sdp.split(/^m=/m).slice(1);
  return parts.length === 1 && parts[0]!.startsWith("video ") && /^a=sendonly\s*$/m.test(parts[0]!);
}

export function answerOnlyReceives(sdp: string): boolean {
  const parts = sdp.split(/^m=/m).slice(1);
  return parts.length > 0
    && !/^a=(sendrecv|sendonly)\s*$/m.test(sdp)
    && parts.every((part) => /^a=(recvonly|inactive)\s*$/m.test(part));
}

export function newShare(
  input: { schoolId: string; teacherId: string; teachingSessionId: string },
  now: number,
): ScreenShare {
  return {
    id: randomUUID(),
    ...input,
    state: "starting",
    endedBecause: null,
    createdAt: now,
    deadline: now + SCREEN_SHARE_LIMITS.minutes * 60_000,
    teacherSeenAt: now,
    publisher: null,
    publishing: false,
    teacherIceUsername: null,
    viewers: [],
    cuts: [],
  };
}

export const secondsLeft = (share: ScreenShare, now: number) => Math.max(0, (share.deadline - now) / 1000);

export function assertOpen(share: ScreenShare): void {
  if (share.state === "ended") throw ended();
}

// ---- Teacher ----

export function beginPublish(share: ScreenShare): void {
  assertOpen(share);
  if (share.publisher || share.publishing) {
    throw new ScreenShareRefused("This share already has a screen.", 409, "SCREEN_SHARE_ALREADY_PUBLISHED");
  }
  share.publishing = true;
}

/** Stop can be pressed while the screen is still being set up: then it is cut. */
export function finishPublish(share: ScreenShare, connection: Connection | null, now: number): void {
  share.publishing = false;
  share.teacherSeenAt = now;
  if (!connection) return;
  if (share.state === "ended") cutConnection(share, connection);
  else share.publisher = connection;
}

export function goLive(share: ScreenShare, now: number): void {
  assertOpen(share);
  if (!share.publisher) throw new ScreenShareRefused("No screen has been shared yet.", 409, "SCREEN_SHARE_NOT_READY");
  share.state = "live";
  share.teacherSeenAt = now;
}

const isWatching = (viewer: Viewer) => !viewer.removed && viewer.connection !== null && viewer.playing;

/**
 * A fresh one-use link for each student who is not already watching. The old
 * link and the old ticket stop working, so a student has one place in a share.
 */
export function invite(
  share: ScreenShare,
  students: readonly { studentId: string; studentSessionId: string }[],
  now: number,
): { studentId: string; code: string }[] {
  assertOpen(share);
  if (share.state !== "live") throw new ScreenShareRefused("No screen has been shared yet.", 409, "SCREEN_SHARE_NOT_READY");
  share.teacherSeenAt = now;
  const links: { studentId: string; code: string }[] = [];
  for (const student of students) {
    let viewer = share.viewers.find((row) => row.studentId === student.studentId);
    const sameSignIn = viewer?.studentSessionId === student.studentSessionId;
    if (viewer && sameSignIn && isWatching(viewer)) continue;
    if (viewer) dropViewer(share, viewer);
    else {
      if (share.viewers.length >= SCREEN_SHARE_LIMITS.viewers) {
        throw new ScreenShareRefused(
          `A screen can be shared with up to ${SCREEN_SHARE_LIMITS.viewers} students.`, 409, "SCREEN_SHARE_FULL");
      }
      viewer = {
        ...student, inviteHash: null, inviteExpiresAt: 0, ticketHash: null, attempt: 0, connection: null,
        iceUsername: null, seenAt: 0, playing: false, bytes: 0, removed: false,
      };
      share.viewers.push(viewer);
    }
    const secret = newSecret();
    Object.assign(viewer, {
      studentSessionId: student.studentSessionId,
      inviteHash: hash(secret),
      inviteExpiresAt: Math.min(share.deadline, now + SCREEN_SHARE_LIMITS.inviteMinutes * 60_000),
      ticketHash: null,
      seenAt: 0,
      removed: false,
    });
    links.push({ studentId: student.studentId, code: `${share.id}.${secret}` });
  }
  return links;
}

/** Students who signed out, changed class or were taken out by the teacher. */
export function removeStudents(share: ScreenShare, keep: (viewer: Viewer) => boolean): void {
  for (const viewer of share.viewers) {
    if (viewer.removed || keep(viewer)) continue;
    dropViewer(share, viewer);
    viewer.removed = true;
  }
}

export function endShare(share: ScreenShare, because: ScreenShareEnd): void {
  if (share.state === "ended") return;
  share.state = "ended";
  share.endedBecause = because;
  for (const viewer of share.viewers) dropViewer(share, viewer);
  if (share.publisher) cutConnection(share, share.publisher);
  if (share.teacherIceUsername) cutIce(share, share.teacherIceUsername);
  share.publisher = null;
  share.teacherIceUsername = null;
}

// ---- Student ----

export function invited(share: ScreenShare, secret: string, now: number): Viewer {
  assertOpen(share);
  const viewer = share.viewers.find((row) => matches(secret, row.inviteHash));
  if (!viewer || viewer.removed || viewer.inviteExpiresAt <= now) throw notYours();
  return viewer;
}

/** The link opens the page again only until that page has connected. */
export function redeem(share: ScreenShare, secret: string, now: number): { viewer: Viewer; ticket: string } {
  const viewer = invited(share, secret, now);
  const next = newSecret();
  if (viewer.iceUsername) cutIce(share, viewer.iceUsername);
  viewer.iceUsername = null;
  viewer.inviteExpiresAt = Math.min(viewer.inviteExpiresAt, now + REOPEN_MS);
  viewer.ticketHash = hash(next);
  viewer.seenAt = now;
  return { viewer, ticket: `${share.id}.${next}` };
}

export function holder(share: ScreenShare, secret: string): Viewer {
  // An ended share says so to anyone, so an old page can close itself.
  assertOpen(share);
  const viewer = share.viewers.find((row) => matches(secret, row.ticketHash));
  if (!viewer || viewer.removed) throw notYours();
  return viewer;
}

export function beginWatch(share: ScreenShare, secret: string): { attempt: number; publisher: Connection } {
  const viewer = holder(share, secret);
  if (share.state !== "live" || !share.publisher) {
    throw new ScreenShareRefused("The share has not started yet.", 425, "SCREEN_SHARE_NOT_READY");
  }
  viewer.inviteHash = null;
  viewer.attempt += 1;
  return { attempt: viewer.attempt, publisher: share.publisher };
}

/**
 * Things can change while the video service answers. The new connection is kept
 * only when this student may still watch and has not asked again since.
 */
export function finishWatch(share: ScreenShare, secret: string, attempt: number, connection: Connection): boolean {
  const viewer = share.viewers.find((row) => matches(secret, row.ticketHash));
  if (!viewer || viewer.removed || share.state !== "live" || viewer.attempt !== attempt) {
    cutConnection(share, connection);
    return false;
  }
  if (viewer.connection) cutConnection(share, viewer.connection);
  viewer.connection = connection;
  viewer.playing = false;
  return true;
}

export function connectionFor(share: ScreenShare, secret: string, attempt: number): Connection {
  const viewer = holder(share, secret);
  if (!viewer.connection || viewer.attempt !== attempt) throw notYours();
  return viewer.connection;
}

/** Returns the bytes received since the last report, for the school's limit. */
export function report(
  share: ScreenShare,
  secret: string,
  { playing, bytes }: { playing: boolean; bytes: number },
  now: number,
): { connected: boolean; newBytes: number } {
  const viewer = holder(share, secret);
  // A new connection counts from nothing again. The number comes from a
  // student's computer, so it can never claim more than the time allows.
  const counted = Math.min(
    bytes >= viewer.bytes ? bytes - viewer.bytes : bytes,
    Math.round((now - viewer.seenAt) / 1000 * MOST_BYTES_A_SECOND),
  );
  viewer.seenAt = now;
  viewer.bytes = bytes;
  viewer.playing = playing && viewer.connection !== null;
  return { connected: viewer.connection !== null, newBytes: counted };
}

// ---- Upkeep, run by the teacher's and the students' own requests ----

export function sweep(share: ScreenShare, now: number): void {
  if (share.state === "ended") return;
  if (now >= share.deadline) return endShare(share, "time_limit");
  if (now - share.teacherSeenAt > SCREEN_SHARE_LIMITS.teacherSilenceMs) return endShare(share, "teacher_left");
  for (const viewer of share.viewers) {
    if (!viewer.connection || now - viewer.seenAt <= SCREEN_SHARE_LIMITS.viewerSilenceMs) continue;
    // A sleeping Chromebook keeps its ticket and connects again when it wakes.
    cutConnection(share, viewer.connection);
    viewer.connection = null;
    viewer.playing = false;
    viewer.attempt += 1;
  }
}

export type StudentView = { studentId: string; status: "watching" | "connecting" | "not_opened" | "left" };

export function studentViews(share: ScreenShare, now: number): StudentView[] {
  return share.viewers.filter((viewer) => !viewer.removed).map((viewer) => ({
    studentId: viewer.studentId,
    status: !viewer.ticketHash ? "not_opened"
      : now - viewer.seenAt > 15_000 ? "left"
        : isWatching(viewer) ? "watching" : "connecting",
  }));
}

export function dropViewer(share: ScreenShare, viewer: Viewer): void {
  if (viewer.connection) cutConnection(share, viewer.connection);
  if (viewer.iceUsername) cutIce(share, viewer.iceUsername);
  Object.assign(viewer, {
    inviteHash: null, ticketHash: null, connection: null, iceUsername: null, playing: false,
    bytes: 0, attempt: viewer.attempt + 1,
  });
}

function cutConnection(share: ScreenShare, connection: Connection): void {
  share.cuts.push({ id: randomUUID(), connection });
}
function cutIce(share: ScreenShare, iceUsername: string): void {
  share.cuts.push({ id: randomUUID(), iceUsername });
}
