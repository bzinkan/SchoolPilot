/**
 * Share my screen: joins the rules, the shared record and the video service.
 *
 * SchoolPilot decides who may share and who may watch, and keeps doing so while
 * the share runs. The video service carries the picture and is told no names.
 */
import { setTimeout as pause } from "node:timers/promises";
import {
  SCREEN_SHARE_LIMITS, isScreenShareEnabled, screenShareVideoSettings,
} from "../config/classpilotScreenShare.js";
import { cloudflareRealtime, VideoServiceError, type IceServer, type ScreenShareVideo } from "./cloudflareRealtime.js";
import {
  answerOnlyReceives, beginPublish, beginWatch, connectionFor, endShare, finishPublish, finishWatch, goLive, holder,
  invite, invited, newShare, nextLook, offerIsOneScreen, readTicket, redeem, removeStudents, report, ScreenShareRefused, secondsLeft,
  studentViews, sweep, type Connection, type Cut, type ScreenShare, type ScreenShareEnd, type Viewer,
} from "./classpilotScreenShareRules.js";
import {
  memoryScreenShareBackend, redisScreenShareBackend, ScreenShareStore, screenShareUnavailable,
} from "./classpilotScreenShareStore.js";

export type ShareOwner = { schoolId: string; teacherId: string };
const LOOK_EVERY_MS = 2_000;
const CUT_TRIES = 2;
const CUT_CLAIM_MS = 60_000; // Longer than both tries, and asking after each, can take.
const CUT_RETRY_MS = 5_000;
const CUT_RETRY_MOST_MS = { open: 60_000, waiting: 10_000 };
/** A page that lost its network can find the same connection again for about this long. */
const GONE_MS = 30_000;

/**
 * What became of a cut-off. "gone": the page has dropped off, for now.
 * "waiting": the page has not connected yet, so nothing reaches it, but it may.
 * "open": the picture may still be getting through.
 */
type CutResult = "closed" | "gone" | "waiting" | "open";
const plainly = (error: unknown): CutResult | null => !(error instanceof VideoServiceError) ? null
  : [404, 410].includes(error.status) ? "gone" : error.status === 425 ? "waiting" : null;

const usernameOf = (servers: IceServer[]) => servers.find((server) => server.username)?.username ?? null;

export class ScreenShareService {
  private readonly working = new Set<Promise<void>>();
  protected readonly betweenTriesMs: number = 1_000;

  constructor(
    private readonly store: ScreenShareStore,
    private readonly video: ScreenShareVideo,
    private readonly now: () => number = Date.now,
    private readonly warn: (message: string) => void = (message) => console.warn(`[ScreenShare] ${message}`),
  ) {}

  // ---- Teacher ----

  async start(owner: ShareOwner & { teachingSessionId: string }) {
    const limit = SCREEN_SHARE_LIMITS.gigabytesPerSchoolMonth * 1e9;
    if (await this.store.addUsage(owner.schoolId, 0, this.now()) >= limit) {
      throw new ScreenShareRefused(
        "Your school has used this month's screen sharing. Contact SchoolPilot support.", 429, "SCREEN_SHARE_MONTH_FULL");
    }
    const share = newShare(owner, this.now());
    const iceServers = await this.iceServers(share);
    share.teacherIceUsername = usernameOf(iceServers);
    await this.store.create(share);
    // One share a teacher: starting in a second window ends the first.
    const previous = await this.store.replaceForTeacher(share);
    if (previous) await this.finish(previous, "replaced").catch(() => this.warn("An earlier share could not be ended yet."));
    return { shareId: share.id, iceServers, secondsLeft: Math.round(secondsLeft(share, this.now())) };
  }

  async publish(owner: ShareOwner, shareId: string, offerSdp: string, mid: string) {
    if (!offerIsOneScreen(offerSdp)) {
      throw new ScreenShareRefused("Only one screen can be shared.", 400, "SCREEN_SHARE_OFFER_INVALID");
    }
    await this.change(owner, shareId, (row) => { sweep(row, this.now()); beginPublish(row); });
    let connection: Connection | null = null;
    try {
      const sessionId = await this.askVideo(() => this.video.newSession());
      const answerSdp = await this.askVideo(() => this.video.publish(sessionId, offerSdp, mid, trackName(shareId)));
      connection = { sessionId, mid };
      return { answerSdp };
    } finally {
      const { share } = await this.change(owner, shareId, (row) => finishPublish(row, connection, this.now()));
      this.settle(share);
    }
  }

  async goLive(owner: ShareOwner, shareId: string) {
    await this.change(owner, shareId, (row) => goLive(row, this.now()));
  }

  /** The ID of the class this share belongs to, for the caller's own checks. */
  async classOf(owner: ShareOwner, shareId: string): Promise<string> {
    return (await this.owned(owner, shareId)).teachingSessionId;
  }

  async invite(owner: ShareOwner, shareId: string, students: { studentId: string; studentSessionId: string }[]) {
    const { share, result } = await this.change(owner, shareId, (row) => invite(row, students, this.now()));
    this.settle(share);
    return result;
  }

  /**
   * The teacher's page calls this every few seconds. `allowed` is asked who may
   * still watch, so a student who signs out or changes class is cut off here.
   */
  async heartbeat(
    owner: ShareOwner,
    shareId: string,
    allowed: (viewers: readonly Pick<Viewer, "studentId" | "studentSessionId">[]) => Promise<ReadonlySet<string> | null>,
  ) {
    const before = await this.owned(owner, shareId);
    const current = before.state === "ended" ? null : await allowed(before.viewers.filter((viewer) => !viewer.removed));
    const { share } = await this.change(owner, shareId, (row) => {
      // Judged before it counts as heard from: a late one revives nothing.
      sweep(row, this.now());
      if (row.state === "ended") return;
      row.teacherSeenAt = this.now();
      if (before.state !== "ended" && current === null) return endShare(row, "class_ended");
      // Only students this check covered: one added meanwhile waits for the next.
      const checked = new Map(before.viewers.map((viewer) => [viewer.studentId, viewer.studentSessionId]));
      if (current) {
        removeStudents(row, (viewer) => checked.get(viewer.studentId) !== viewer.studentSessionId || current.has(viewer.studentId));
      }
    });
    this.settle(share);
    return this.status(share);
  }

  async stop(owner: ShareOwner, shareId: string) {
    const share = await this.finish((await this.owned(owner, shareId)).id, "stopped");
    return {
      ...this.status(share),
      seconds: Math.round((this.now() - share.createdAt) / 1000),
      students: share.viewers.length,
    };
  }

  // ---- Student ----

  async open(link: unknown) {
    const { shareId, secret } = readTicket(link);
    const share = await this.enabled(shareId);
    invited(share, secret, this.now());
    // Asked first: a link starts to run out only once its student can connect.
    const iceServers = await this.iceServers(share);
    const username = usernameOf(iceServers);
    try {
      const { share: opened, result } = await this.store.update(shareId, (row) => {
        sweep(row, this.now());
        const redeemed = redeem(row, secret, this.now());
        redeemed.viewer.iceUsername = username;
        return redeemed;
      });
      this.settle(opened);
      return { ticket: result.ticket, iceServers };
    } catch (error) {
      if (username) await this.video.revokeIce(username).catch(() => {});
      throw error;
    }
  }

  /** `mayWatch` looks the student up again, so a page that wakes up late gets no picture it should not. */
  async connect(
    ticket: unknown,
    mayWatch: (share: Pick<ScreenShare, "schoolId" | "teachingSessionId">, viewer: Pick<Viewer, "studentId" | "studentSessionId">) => Promise<boolean>,
  ) {
    const { shareId, secret } = readTicket(ticket);
    const before = await this.enabled(shareId);
    const allowed = await mayWatch(before, holder(before, secret));
    const { share: current, result: begun } = await this.store.update(shareId, (row) => {
      sweep(row, this.now());
      const viewer = holder(row, secret);
      if (!allowed) { removeStudents(row, (other) => other !== viewer); return null; }
      viewer.seenAt = this.now();
      return beginWatch(row, secret);
    });
    this.settle(current);
    if (!begun) { holder(current, secret); throw screenShareUnavailable(); }
    const { attempt, publisher } = begun;
    const { sessionId, offerSdp, mid } = await this.askVideo(async () => {
      const id = await this.video.newSession();
      return { sessionId: id, ...(await this.video.pull(id, publisher.sessionId, trackName(shareId))) };
    });
    const { share, result: kept } = await this.store.update(shareId, (row) =>
      finishWatch(row, secret, attempt, { sessionId, mid }));
    this.settle(share);
    if (!kept) {
      holder(share, secret);
      throw new ScreenShareRefused("This page asked again. Try again.", 409, "SCREEN_SHARE_SUPERSEDED");
    }
    return { offerSdp, attempt };
  }

  async answer(ticket: unknown, attempt: number, answerSdp: string) {
    const { shareId, secret } = readTicket(ticket);
    const connection = connectionFor(await this.enabled(shareId), secret, attempt);
    if (!answerOnlyReceives(answerSdp)) {
      throw new ScreenShareRefused("A student's page can only watch.", 400, "SCREEN_SHARE_ANSWER_INVALID");
    }
    await this.askVideo(() => this.video.answer(connection.sessionId, answerSdp));
  }

  async report(ticket: unknown, seen: { playing: boolean; bytes: number }) {
    const { shareId, secret } = readTicket(ticket);
    await this.enabled(shareId);
    const { share, result } = await this.store.update(shareId, (row) => {
      sweep(row, this.now());
      if (row.state === "ended") return null;
      return report(row, secret, seen, this.now());
    });
    if (result && result.newBytes > 0) {
      const total = await this.store.addUsage(share.schoolId, result.newBytes, this.now());
      if (total >= SCREEN_SHARE_LIMITS.gigabytesPerSchoolMonth * 1e9) await this.finish(shareId, "data_limit");
    }
    this.settle(share);
    if (!result) holder(share, secret);
    return { connected: result?.connected ?? false };
  }

  // ---- Nobody has to ask ----

  /**
   * Every few seconds, on every task: ends a share on time and repeats what the
   * video service has not confirmed, even when every page has gone quiet.
   */
  async lookAtDue(): Promise<void> {
    let failure: unknown = null;
    // One share that cannot be read must not hold up the others.
    for (const shareId of await this.store.due(this.now())) await this.look(shareId).catch((error: unknown) => { failure = error; });
    if (failure) throw failure;
  }

  private async look(shareId: string): Promise<void> {
    let share: ScreenShare;
    try {
      ({ share } = await this.store.update(shareId, (row) =>
        this.schoolIsOn(row.schoolId) ? sweep(row, this.now()) : endShare(row, "stopped")));
    } catch (error) {
      if (error instanceof ScreenShareRefused && error.status === 410) return this.store.forget(shareId);
      throw error;
    }
    const next = nextLook(share, this.now());
    if (next === null) return this.store.forget(shareId);
    await this.store.lookAt(shareId, next);
    this.settle(share);
  }

  // ---- Inside ----

  private status(share: ScreenShare) {
    return {
      state: share.state,
      endedBecause: share.endedBecause,
      secondsLeft: share.state === "ended" ? 0 : Math.round(secondsLeft(share, this.now())),
      students: studentViews(share, this.now()),
    };
  }

  private async owned(owner: ShareOwner, shareId: string): Promise<ScreenShare> {
    const share = await this.store.read(shareId);
    if (!share || share.schoolId !== owner.schoolId || share.teacherId !== owner.teacherId) {
      throw new ScreenShareRefused("This share has ended.", 410, "SCREEN_SHARE_ENDED");
    }
    return share;
  }

  private async change<T>(owner: ShareOwner, shareId: string, rule: (share: ScreenShare) => T) {
    await this.owned(owner, shareId);
    return this.store.update(shareId, rule);
  }

  /** Turning the switch off for a school stops its open shares too. */
  private async enabled(shareId: string): Promise<ScreenShare> {
    const share = await this.store.read(shareId);
    if (!share) throw new ScreenShareRefused("This share has ended.", 410, "SCREEN_SHARE_ENDED");
    if (this.schoolIsOn(share.schoolId)) return share;
    await this.finish(shareId, "stopped");
    throw new ScreenShareRefused("This share has ended.", 410, "SCREEN_SHARE_ENDED");
  }

  protected schoolIsOn(schoolId: string): boolean {
    return isScreenShareEnabled(schoolId);
  }

  private async finish(shareId: string, because: ScreenShareEnd): Promise<ScreenShare> {
    const { share } = await this.store.update(shareId, (row) => endShare(row, because));
    this.settle(share);
    return share;
  }

  private iceServers(share: ScreenShare): Promise<IceServer[]> {
    return this.askVideo(() => this.video.iceServers(secondsLeft(share, this.now())));
  }

  private async askVideo<T>(ask: () => Promise<T>): Promise<T> {
    try {
      return await ask();
    } catch (error) {
      if (!(error instanceof VideoServiceError)) throw error;
      this.warn(error.message);
      throw screenShareUnavailable();
    }
  }

  /**
   * Closes what the rules decided to cut, while the caller answers: a student
   * is told the share is over at once, however slow the video service is.
   * Whatever it does not confirm stays on the record and is tried again.
   */
  private settle(share: ScreenShare): void {
    if (!share.cuts.some((cut) => this.due(cut))) return;
    const work = this.clearCuts(share.id)
      .catch(() => this.warn("A cut-off could not be saved yet."))
      .finally(() => { this.working.delete(work); });
    this.working.add(work);
  }

  private due(cut: Cut): boolean {
    return (cut.tryAt ?? 0) <= this.now();
  }

  private async clearCuts(shareId: string): Promise<void> {
    const { result: mine } = await this.store.update(shareId, (row) => row.cuts.filter((cut) => this.due(cut)).map((cut) => {
      cut.tryAt = this.now() + CUT_CLAIM_MS;
      return { ...cut };
    }));
    if (mine.length === 0) return;
    const results = new Map(await Promise.all(mine.map(async (cut) => [cut.id, await this.cut(cut)] as const)));
    if ([...results.values()].includes("open")) this.warn("The video service did not confirm every cut-off.");
    const { share } = await this.store.update(shareId, (row) => {
      let uncertain = false;
      row.cuts = row.cuts.filter((cut) => {
        const result = results.get(cut.id);
        if (!result) return true;
        if (result === "closed" || (result === "gone" && cut.gone)) return false;
        cut.gone = result === "gone";
        if (result === "gone") cut.tryAt = this.now() + GONE_MS;
        else {
          cut.tryAt = this.now() + Math.min(CUT_RETRY_MOST_MS[result], CUT_RETRY_MS * 2 ** (cut.failed ?? 0));
          cut.failed = (cut.failed ?? 0) + 1;
        }
        if (result === "open" && "connection" in cut && cut.removal) uncertain = true;
        return true;
      });
      // A student who may no longer watch must not. When that is not certain the
      // screen itself stops, for everyone, and the teacher is told why.
      if (uncertain) endShare(row, "removal_unconfirmed");
    });
    const next = nextLook(share, this.now());
    if (next !== null) await this.store.lookAt(shareId, next, true);
    this.settle(share);
  }

  /** Resolves when every cut-off now under way has been tried. */
  async settled(): Promise<void> {
    while (this.working.size > 0) await Promise.all(this.working);
  }

  /**
   * The service gives one answer, "already closed", for a picture that is closed
   * and for one it did not close. Only its own list of what is open settles it.
   */
  private async cut(cut: Cut): Promise<CutResult> {
    if (!("connection" in cut)) {
      try { await this.video.revokeIce(cut.iceUsername); return "closed"; } catch (error) {
        return plainly(error) === "gone" ? "closed" : "open";
      }
    }
    const { sessionId, mid } = cut.connection;
    for (let tries = 1; tries <= CUT_TRIES; tries += 1) {
      try { await this.video.close(sessionId, mid); return "closed"; } catch (error) {
        const result = plainly(error);
        if (result) return result;
      }
      try { if (await this.video.isClosed(sessionId)) return "closed"; } catch (error) {
        const result = plainly(error);
        if (result) return result;
        // It does not answer at all. Asking a second time only takes longer.
        if (error instanceof VideoServiceError && error.status === 0) return "open";
      }
      if (tries < CUT_TRIES) await pause(this.betweenTriesMs);
    }
    return "open";
  }
}

/** Nothing about the class: the video service sees only this name. */
const trackName = (shareId: string) => `screen-${shareId}`;

let service: ScreenShareService | null = null;
export function screenShareService(): ScreenShareService {
  if (service) return service;
  const settings = screenShareVideoSettings();
  const production = process.env.NODE_ENV === "production";
  if (!settings || (production && !process.env.REDIS_URL)) throw screenShareUnavailable();
  const base = production ? undefined : process.env.CLOUDFLARE_REALTIME_TEST_BASE;
  service = new ScreenShareService(
    new ScreenShareStore(process.env.REDIS_URL ? redisScreenShareBackend() : memoryScreenShareBackend()),
    cloudflareRealtime(settings, base ? { base } : {}),
  );
  return service;
}

let watch: NodeJS.Timeout | null = null;
/** Runs on every task, so no share depends on the one that started it. */
export function startScreenShareWatch(): void {
  if (watch || !screenShareVideoSettings()) return;
  let busy = false, failing = false;
  watch = setInterval(() => {
    if (busy) return;
    busy = true;
    Promise.resolve().then(() => screenShareService().lookAtDue())
      .then(() => { failing = false; }, () => {
        if (!failing) console.warn("[ScreenShare] Open shares could not be looked at. Trying again.");
        failing = true;
      })
      .finally(() => { busy = false; });
  }, LOOK_EVERY_MS);
  watch.unref();
}
export function stopScreenShareWatch(): void {
  if (watch) clearInterval(watch);
  watch = null;
}
