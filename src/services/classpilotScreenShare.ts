/**
 * Share my screen: joins the rules, the shared record and the video service.
 *
 * SchoolPilot decides who may share and who may watch, and keeps doing so while
 * the share runs. The video service carries the picture and is told no names.
 */
import {
  SCREEN_SHARE_LIMITS, isScreenShareEnabled, screenShareVideoSettings,
} from "../config/classpilotScreenShare.js";
import { cloudflareRealtime, VideoServiceError, type IceServer, type ScreenShareVideo } from "./cloudflareRealtime.js";
import {
  answerOnlyReceives, beginPublish, beginWatch, connectionFor, endShare, finishPublish, finishWatch, goLive, holder,
  invite, invited, newShare, offerIsOneScreen, readTicket, redeem, removeStudents, report, ScreenShareRefused, secondsLeft,
  studentViews, sweep, type Connection, type Cut, type ScreenShare, type ScreenShareEnd, type Viewer,
} from "./classpilotScreenShareRules.js";
import {
  memoryScreenShareBackend, redisScreenShareBackend, ScreenShareStore, screenShareUnavailable,
} from "./classpilotScreenShareStore.js";

export type ShareOwner = { schoolId: string; teacherId: string };
const CUT_TRIES = 3;
const CUT_CLAIM_MS = 35_000; // Longer than three tries can take.
const CUT_RETRY_MS = 5_000;

const usernameOf = (servers: IceServer[]) => servers.find((server) => server.username)?.username ?? null;

export class ScreenShareService {
  private readonly working = new Set<Promise<void>>();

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
    await this.change(owner, shareId, beginPublish);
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
      row.teacherSeenAt = this.now();
      if (before.state !== "ended" && current === null) return endShare(row, "class_ended");
      sweep(row, this.now());
      // Only students this check covered: one added meanwhile waits for the next.
      const checked = new Map(before.viewers.map((viewer) => [viewer.studentId, viewer.studentSessionId]));
      if (current && row.state !== "ended") {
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

  async connect(ticket: unknown) {
    const { shareId, secret } = readTicket(ticket);
    await this.enabled(shareId);
    const { result: { attempt, publisher } } = await this.store.update(shareId, (row) => {
      sweep(row, this.now());
      const viewer = holder(row, secret);
      viewer.seenAt = this.now();
      return beginWatch(row, secret);
    });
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
   * Whatever it does not confirm stays on the record for a later request.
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
    if ([...results.values()].includes(false)) this.warn("The video service did not confirm every cut-off.");
    await this.store.update(shareId, (row) => {
      row.cuts = row.cuts.filter((cut) => !results.get(cut.id));
      for (const cut of row.cuts) if (results.has(cut.id)) cut.tryAt = this.now() + CUT_RETRY_MS;
    });
  }

  /** Resolves when every cut-off now under way has been tried. */
  async settled(): Promise<void> {
    while (this.working.size > 0) await Promise.all(this.working);
  }

  private async cut(cut: Cut): Promise<boolean> {
    for (let tries = 0; tries < CUT_TRIES; tries += 1) {
      try {
        if ("connection" in cut) await this.video.close(cut.connection.sessionId, cut.connection.mid);
        else await this.video.revokeIce(cut.iceUsername);
        return true;
      } catch (error) {
        // Already closed, or already cancelled, is what was wanted. A plain
        // "could not close" is believed only when it is said twice.
        if (!(error instanceof VideoServiceError)) continue;
        if (error.serviceCode === "session_error" || [404, 410].includes(error.status)) return true;
        if (error.serviceCode === "close_track_error" && tries > 0) return true;
      }
    }
    return false;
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
