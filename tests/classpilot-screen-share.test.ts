import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { isScreenShareEnabled, SCREEN_SHARE_LIMITS } from "../src/config/classpilotScreenShare.js";
import { ScreenShareService } from "../src/services/classpilotScreenShare.js";
import {
  openTabAddressForStudent, openTabAddressMatches, screenSharePageUrl, withoutStudentLink,
} from "../src/services/classpilotScreenShareLink.js";
import { publicClasspilotCommand } from "../src/services/classpilotCommandPublic.js";
import { memoryScreenShareBackend, ScreenShareStore } from "../src/services/classpilotScreenShareStore.js";
import { cloudflareRealtime, VideoServiceError, type ScreenShareVideo } from "../src/services/cloudflareRealtime.js";

const OFFER = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\n";
const WATCH_ONLY = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n";
const teacher = { schoolId: "school", teacherId: "teacher" };
const student = (n: number, signIn = "") => ({ studentId: `student-${n}`, studentSessionId: `session-${n}${signIn}` });
const everyone = async (viewers: readonly { studentId: string }[]) => new Set(viewers.map((viewer) => viewer.studentId));
const refused = (status: number, code?: string) => (error: { status?: number; code?: string }) => {
  assert.equal(error.status, status);
  if (code) assert.equal(error.code, code);
  return true;
};

/** Keeps what is open, so a test can ask who can still see the picture. */
class PretendVideo implements ScreenShareVideo {
  sessions = 0;
  open = new Set<string>();
  ice = new Set<string>();
  failCloses = 0;
  refuseCloses = 0;
  /** What the service says of one connection until told otherwise. */
  says = new Map<string, VideoServiceError>();
  beforePull = async () => {};
  beforePublish = async () => {};
  async newSession() { this.sessions += 1; return `video-${this.sessions}`; }
  async publish(sessionId: string, _sdp: string, mid: string) {
    await this.beforePublish(); this.open.add(`${sessionId}/${mid}`); return "answer";
  }
  async pull(sessionId: string) {
    await this.beforePull(); this.open.add(`${sessionId}/0`); return { offerSdp: "offer", mid: "0" };
  }
  async answer() {}
  async close(sessionId: string, mid: string) {
    const said = this.says.get(sessionId);
    if (said) throw said;
    if (this.failCloses > 0) { this.failCloses -= 1; throw new VideoServiceError("busy", 503); }
    if (this.refuseCloses > 0) { this.refuseCloses -= 1; throw new VideoServiceError("not closed", 200, "close_track_error"); }
    if (!this.open.delete(`${sessionId}/${mid}`)) throw new VideoServiceError("gone", 200, "close_track_error");
  }
  async isClosed(sessionId: string) {
    const said = this.says.get(sessionId);
    if (said) throw said;
    return ![...this.open].some((name) => name.startsWith(`${sessionId}/`));
  }
  async iceServers() {
    const username = `ice-${this.ice.size + 1}-${Math.random()}`;
    this.ice.add(username);
    return [{ urls: "turns:relay.example.test:443", username, credential: "test" }];
  }
  async revokeIce(username: string) { if (!this.ice.delete(username)) throw new VideoServiceError("gone", 404); }
}

class AlwaysOn extends ScreenShareService {
  on = true;
  protected override readonly betweenTriesMs = 0;
  protected override schoolIsOn() { return this.on; }
  override connect(ticket: unknown, mayWatch: Parameters<ScreenShareService["connect"]>[1] = async () => true) {
    return super.connect(ticket, mayWatch);
  }
}

/** Cut-offs run on after an answer. Most tests ask what is open once they are done. */
function settling(service: AlwaysOn): AlwaysOn {
  return new Proxy(service, { get(target, name) {
    const value = Reflect.get(target, name, target);
    if (typeof value !== "function" || name === "settled") return typeof value === "function" ? value.bind(target) : value;
    return async (...args: unknown[]) => {
      try { return await value.apply(target, args); } finally { await target.settled(); }
    };
  } });
}

let now = 0;
let video: PretendVideo;
let store: ScreenShareStore;
let service: AlwaysOn;
beforeEach(() => {
  now = Date.parse("2026-12-22T15:00:00Z");
  video = new PretendVideo();
  store = new ScreenShareStore(memoryScreenShareBackend(() => now));
  service = settling(new AlwaysOn(store, video, () => now, () => {}));
});

async function liveShare(owner = teacher) {
  const { shareId } = await service.start({ ...owner, teachingSessionId: "class" });
  await service.publish(owner, shareId, OFFER, "0");
  await service.goLive(owner, shareId);
  return shareId;
}
async function watching(shareId: string, n: number) {
  const [link] = await service.invite(teacher, shareId, [student(n)]);
  const { ticket } = await service.open(link!.code);
  const { attempt } = await service.connect(ticket);
  await service.answer(ticket, attempt, WATCH_ONLY);
  await service.report(ticket, { playing: true, bytes: 1_000 });
  return { ticket, code: link!.code };
}
const statuses = async (shareId: string, allowed: Parameters<ScreenShareService["heartbeat"]>[2] = everyone) =>
  Object.fromEntries((await service.heartbeat(teacher, shareId, allowed)).students.map((row) => [row.studentId, row.status]));

describe("share my screen: switched on by name only", () => {
  const settings = {
    CLASSPILOT_SCREEN_SHARE_MODE: "on", CLASSPILOT_SCREEN_SHARE_SCHOOL_IDS: "school",
    CLOUDFLARE_REALTIME_CREDENTIALS: JSON.stringify({ appId: "a", appSecret: "b", turnKeyId: "c", turnKeySecret: "d" }),
  };
  it("needs the switch, the school's name and every video setting", () => {
    assert.equal(isScreenShareEnabled("school", settings), true);
    assert.equal(isScreenShareEnabled("other", settings), false);
    assert.equal(isScreenShareEnabled(null, settings), false);
    for (const [key, value] of [["CLASSPILOT_SCREEN_SHARE_MODE", "off"], ["CLASSPILOT_SCREEN_SHARE_MODE", "true"],
      ...Object.keys(settings).map((name) => [name, ""]), ["CLOUDFLARE_REALTIME_CREDENTIALS", "not json"],
      ["CLOUDFLARE_REALTIME_CREDENTIALS", '{"appId":"a","appSecret":"b","turnKeyId":"c"}']] as [string, string][]) {
      assert.equal(isScreenShareEnabled("school", { ...settings, [key]: value }), false, `${key}=${value}`);
    }
  });
});

describe("share my screen: who may watch", () => {
  it("lets an invited student in once, and says who is watching", async () => {
    const shareId = await liveShare();
    const [one, two] = await service.invite(teacher, shareId, [student(1), student(2)]);
    assert.deepEqual(await statuses(shareId), { "student-1": "not_opened", "student-2": "not_opened" });
    const { ticket, iceServers } = await service.open(one!.code);
    assert.equal(iceServers.length, 1);
    assert.notEqual(ticket, one!.code);
    await assert.rejects(service.connect(two!.code), refused(403), "a link is not a ticket");
    const { attempt } = await service.connect(ticket);
    await assert.rejects(service.open(one!.code), refused(403), "a link is spent once its page connects");
    assert.deepEqual(await statuses(shareId), { "student-1": "connecting", "student-2": "not_opened" });
    await service.answer(ticket, attempt, WATCH_ONLY);
    assert.deepEqual(await service.report(ticket, { playing: true, bytes: 10 }), { connected: true });
    assert.deepEqual(await statuses(shareId), { "student-1": "watching", "student-2": "not_opened" });
  });

  it("refuses made-up links and stores no usable secret", async () => {
    const shareId = await liveShare();
    const { ticket, code } = await watching(shareId, 1);
    for (const wrong of [undefined, "", "nonsense", `${shareId}.${"A".repeat(43)}`, `${ticket}x`]) {
      await assert.rejects(service.open(wrong), refused(403));
      await assert.rejects(service.connect(wrong), refused(403));
    }
    const kept = JSON.stringify(await store.read(shareId));
    for (const secret of [ticket, code]) assert.equal(kept.includes(secret.split(".")[1]!), false);
  });

  it("never lets a student's page send a picture, or a teacher's page send sound", async () => {
    const shareId = await liveShare();
    const { ticket } = await watching(shareId, 1);
    const { attempt } = await service.connect(ticket);
    for (const direction of ["sendrecv", "sendonly", ""]) {
      await assert.rejects(service.answer(ticket, attempt, WATCH_ONLY.replace("a=recvonly", direction && `a=${direction}`)), refused(400));
    }
    const other = await service.start({ ...teacher, teacherId: "other", teachingSessionId: "class" });
    const owner = { ...teacher, teacherId: "other" };
    for (const offer of [`${OFFER}m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendonly\r\n`, OFFER.replace("video", "audio"), OFFER.replace("sendonly", "sendrecv")]) {
      await assert.rejects(service.publish(owner, other.shareId, offer, "0"), refused(400));
    }
    await service.publish(owner, other.shareId, OFFER, "0");
    await assert.rejects(service.publish(owner, other.shareId, OFFER, "0"), refused(409));
  });

  it("keeps a share to its own teacher and school", async () => {
    const shareId = await liveShare();
    for (const owner of [{ ...teacher, teacherId: "someone" }, { ...teacher, schoolId: "elsewhere" }]) {
      await assert.rejects(service.stop(owner, shareId), refused(410));
      await assert.rejects(service.invite(owner, shareId, [student(1)]), refused(410));
      await assert.rejects(service.heartbeat(owner, shareId, everyone), refused(410));
      await assert.rejects(service.classOf(owner, shareId), refused(410));
    }
    assert.equal((await store.read(shareId))!.state, "live");
  });

  it("cuts off a student who signs out or leaves the class, and only that student", async () => {
    const shareId = await liveShare();
    const gone = await watching(shareId, 1);
    const stays = await watching(shareId, 2);
    assert.equal(video.open.size, 3);
    assert.deepEqual(await statuses(shareId, async () => new Set(["student-2"])), { "student-2": "watching" });
    assert.equal(video.open.size, 2);
    await assert.rejects(service.connect(gone.ticket), refused(403));
    await assert.rejects(service.report(gone.ticket, { playing: true, bytes: 5 }), refused(403));
    assert.deepEqual(await service.report(stays.ticket, { playing: true, bytes: 5 }), { connected: true });
    // Signed in again, the teacher can send it again.
    const [link] = await service.invite(teacher, shareId, [student(1, "-new")]);
    assert.ok((await service.open(link!.code)).ticket);
  });

  it("does not judge a student invited while the check was running", async () => {
    const shareId = await liveShare();
    const during = async () => { await service.invite(teacher, shareId, [student(1)]); return new Set<string>(); };
    assert.deepEqual(await statuses(shareId, during), { "student-1": "not_opened" });
  });

  it("sends a new link only to students who are not watching, and ends the old one", async () => {
    const shareId = await liveShare();
    const { ticket } = await watching(shareId, 1);
    const [first] = await service.invite(teacher, shareId, [student(2)]);
    const again = await service.invite(teacher, shareId, [student(1), student(2)]);
    assert.deepEqual(again.map((link) => link.studentId), ["student-2"]);
    await assert.rejects(service.open(first!.code), refused(403));
    assert.deepEqual(await service.report(ticket, { playing: true, bytes: 5 }), { connected: true });
  });

  it("stops accepting an unopened link after its time", async () => {
    const shareId = await liveShare();
    const [link] = await service.invite(teacher, shareId, [student(1)]);
    for (let minute = 0; minute < SCREEN_SHARE_LIMITS.inviteMinutes * 2; minute += 1) {
      now += 30_000;
      await service.heartbeat(teacher, shareId, everyone);
    }
    await assert.rejects(service.open(link!.code), refused(403));
  });

  it("stops at its number of students", async () => {
    const shareId = await liveShare();
    const full = Array.from({ length: SCREEN_SHARE_LIMITS.viewers }, (_, n) => student(n));
    assert.equal((await service.invite(teacher, shareId, full)).length, SCREEN_SHARE_LIMITS.viewers);
    await assert.rejects(service.invite(teacher, shareId, [student(99)]), refused(409, "SCREEN_SHARE_FULL"));
  });

  it("lets a whole class open at the same moment", async () => {
    const shareId = await liveShare();
    const links = await service.invite(teacher, shareId, Array.from({ length: 30 }, (_, n) => student(n)));
    await Promise.all(links.map(async ({ code }) => {
      const { ticket } = await service.open(code);
      const { attempt } = await service.connect(ticket);
      await service.answer(ticket, attempt, WATCH_ONLY);
      await service.report(ticket, { playing: true, bytes: 100 });
    }));
    assert.deepEqual([...new Set(Object.values(await statuses(shareId)))], ["watching"]);
    assert.equal(video.open.size, 31);
  });
});

describe("share my screen: how it ends", () => {
  const nothingLeft = () => assert.deepEqual([video.open.size, video.ice.size], [0, 0]);

  it("stops for everyone, at the video service too", async () => {
    const shareId = await liveShare();
    const { ticket } = await watching(shareId, 1);
    const [unopened] = await service.invite(teacher, shareId, [student(2)]);
    const result = await service.stop(teacher, shareId);
    assert.deepEqual([result.state, result.endedBecause, result.students.toString()], ["ended", "stopped", "2"]);
    nothingLeft();
    for (const again of [() => service.report(ticket, { playing: true, bytes: 1 }), () => service.connect(ticket), () => service.open(unopened!.code)]) {
      await assert.rejects(again(), refused(410));
    }
    assert.equal((await service.stop(teacher, shareId)).state, "ended");
  });

  it("keeps trying a cut-off the video service did not confirm", async () => {
    const shareId = await liveShare();
    await watching(shareId, 1);
    video.failCloses = 6;
    await service.stop(teacher, shareId);
    assert.equal(video.open.size, 2);
    assert.equal((await store.read(shareId))!.cuts.length, 2);
    now += 5_000;
    await service.heartbeat(teacher, shareId, everyone);
    nothingLeft();
    assert.equal((await store.read(shareId))!.cuts.length, 0);
  });

  it("cuts each picture off once, and tells the class at once however slow that is", async () => {
    const shareId = await liveShare();
    const tickets: string[] = [];
    for (let n = 1; n <= 25; n += 1) tickets.push((await watching(shareId, n)).ticket);
    let letGo = () => {}, asked = 0;
    const slow = new Promise<void>((resolve) => { letGo = resolve; });
    const close = video.close.bind(video);
    video.close = async (sessionId, mid) => { asked += 1; await slow; return close(sessionId, mid); };
    const plain = new AlwaysOn(store, video, () => now, () => {});
    assert.equal((await plain.stop(teacher, shareId)).state, "ended");
    // Another API task hears from the whole class while the first is still at it.
    const other = new AlwaysOn(store, video, () => now, () => {});
    await Promise.all(tickets.map((ticket) => assert.rejects(other.report(ticket, { playing: true, bytes: 1 }), refused(410))));
    await other.settled();
    letGo();
    await plain.settled();
    assert.equal(asked, 26);
    nothingLeft();
    assert.equal((await store.read(shareId))!.cuts.length, 0);
  });

  it("ends within 45 seconds of the teacher's last word, with nobody asking", async () => {
    const shareId = await liveShare();
    await watching(shareId, 1);
    // Two API tasks look every two seconds. No page sends anything.
    const tasks = [service, settling(new AlwaysOn(store, video, () => now, () => {}))];
    const from = now;
    while ((await store.read(shareId))!.state !== "ended" && now - from < 60_000) {
      now += 1_000;
      if ((now - from) % 2_000 === 0) await Promise.all(tasks.map((task) => task.lookAtDue()));
    }
    assert.equal((await store.read(shareId))!.endedBecause, "teacher_left");
    assert.ok(now - from > 40_000 && now - from <= 45_000, `ended after ${now - from} ms`);
    nothingLeft();
    now += 60_000;
    await service.lookAtDue();
    assert.deepEqual(await store.due(now + 86_400_000), [], "a share that is over is looked at no more");
  });

  it("goes on for as long as the teacher's page is heard from", async () => {
    const shareId = await liveShare();
    const { ticket } = await watching(shareId, 1);
    for (let second = 0; second < 300; second += 5) {
      now += 5_000;
      await service.lookAtDue();
      await service.heartbeat(teacher, shareId, everyone);
      assert.deepEqual(await service.report(ticket, { playing: true, bytes: second }), { connected: true });
    }
    assert.equal((await store.read(shareId))!.state, "live");
  });

  it("is not brought back by a late word from the teacher", async () => {
    const late: ((shareId: string) => Promise<unknown>)[] = [
      (shareId) => service.heartbeat(teacher, shareId, everyone),
      (shareId) => service.heartbeat(teacher, shareId, async () => null),
      (shareId) => service.goLive(teacher, shareId),
      (shareId) => service.invite(teacher, shareId, [student(2)]),
    ];
    for (const ask of late) {
      const shareId = await liveShare();
      const { ticket } = await watching(shareId, 1);
      now += SCREEN_SHARE_LIMITS.teacherSilenceMs + 1;
      await ask(shareId).catch(refused(410));
      await service.lookAtDue();
      assert.equal((await store.read(shareId))!.endedBecause, "teacher_left");
      await assert.rejects(service.connect(ticket), refused(410));
      nothingLeft();
    }
  });

  it("gives a slow start its time, and does not keep one that never finished", async () => {
    const { shareId } = await service.start({ ...teacher, teachingSessionId: "class" });
    now += 80_000;
    await service.lookAtDue();
    await service.publish(teacher, shareId, OFFER, "0");
    now += 80_000;
    await service.lookAtDue();
    assert.equal((await store.read(shareId))!.state, "starting");
    now += 11_000;
    await service.lookAtDue();
    assert.equal((await store.read(shareId))!.endedBecause, "teacher_left");
    nothingLeft();
  });

  it("repeats a cut-off the video service did not confirm, with nobody asking", async () => {
    const shareId = await liveShare();
    await watching(shareId, 1);
    video.failCloses = 9;
    await service.stop(teacher, shareId);
    assert.equal(video.open.size, 2);
    for (let second = 0; second < 40; second += 2) { now += 2_000; await service.lookAtDue(); }
    nothingLeft();
    assert.equal((await store.read(shareId))!.cuts.length, 0);
  });

  it("looks after the other shares when one cannot be read", async () => {
    const broken = await liveShare(), fine = await liveShare({ ...teacher, teacherId: "other" });
    const read = store.update.bind(store);
    store.update = (async (shareId: string, rule: never) => {
      if (shareId === broken) throw new Error("unreadable");
      return read(shareId, rule);
    }) as typeof store.update;
    now += SCREEN_SHARE_LIMITS.teacherSilenceMs + 1;
    await assert.rejects(service.lookAtDue(), /unreadable/);
    assert.equal((await store.read(fine))!.state, "ended");
  });

  it("ends with the class, the time limit and a teacher who is gone", async () => {
    const byClass = await liveShare();
    await watching(byClass, 1);
    assert.equal((await service.heartbeat(teacher, byClass, async () => null)).endedBecause, "class_ended");
    nothingLeft();

    const byTime = await liveShare();
    for (let step = 0; step < SCREEN_SHARE_LIMITS.minutes * 2; step += 1) { now += 30_000; await service.heartbeat(teacher, byTime, everyone); }
    assert.equal((await store.read(byTime))!.endedBecause, "time_limit");
    nothingLeft();

    const bySilence = await liveShare();
    const { ticket } = await watching(bySilence, 1);
    now += SCREEN_SHARE_LIMITS.teacherSilenceMs + 1;
    await assert.rejects(service.report(ticket, { playing: true, bytes: 5 }), refused(410));
    assert.equal((await store.read(bySilence))!.endedBecause, "teacher_left");
    nothingLeft();
  });

  it("ends the first share when a teacher starts another", async () => {
    const first = await liveShare();
    const second = await liveShare();
    assert.equal((await store.read(first))!.endedBecause, "replaced");
    assert.equal((await store.read(second))!.state, "live");
    assert.equal(video.open.size, 1);
    await liveShare({ ...teacher, teacherId: "other" });
    assert.equal((await store.read(second))!.state, "live");
  });

  it("ends open shares when the school is switched off", async () => {
    const shareId = await liveShare();
    const { ticket } = await watching(shareId, 1);
    service.on = false;
    await assert.rejects(service.report(ticket, { playing: true, bytes: 5 }), refused(410));
    nothingLeft();

    service.on = true;
    const unwatched = await liveShare();
    service.on = false;
    now += SCREEN_SHARE_LIMITS.teacherSilenceMs - 1_000;
    await service.heartbeat(teacher, unwatched, everyone);
    now += 2_000;
    await service.lookAtDue();
    assert.equal((await store.read(unwatched))!.endedBecause, "stopped");
    nothingLeft();
  });

  it("closes a picture that arrives after Stop", async () => {
    const shareId = await liveShare();
    const [link] = await service.invite(teacher, shareId, [student(1)]);
    const { ticket } = await service.open(link!.code);
    video.beforePull = async () => { await service.stop(teacher, shareId); };
    await assert.rejects(service.connect(ticket), refused(410));
    nothingLeft();

    const { shareId: next } = await service.start({ ...teacher, teachingSessionId: "class" });
    video.beforePublish = async () => { await service.stop(teacher, next); };
    await service.publish(teacher, next, OFFER, "0");
    await assert.rejects(service.goLive(teacher, next), refused(410));
    nothingLeft();
  });
});

describe("share my screen: a student who may no longer watch", () => {
  const without = async () => new Set(["student-2"]);
  /** The connection this student's picture comes through. */
  const theirs = async (shareId: string) => (await store.read(shareId))!.viewers[0]!.connection!.sessionId;

  it("is asked about twice, and stops the whole share when it is still not certain", async () => {
    const shareId = await liveShare();
    const gone = await watching(shareId, 1), stays = await watching(shareId, 2);
    // Both times it says it could not close the picture, and its own list shows it open.
    video.refuseCloses = 2;
    await service.heartbeat(teacher, shareId, without);
    const status = await service.heartbeat(teacher, shareId, without);
    assert.deepEqual([status.state, status.endedBecause], ["ended", "removal_unconfirmed"]);
    for (const { ticket } of [gone, stays]) await assert.rejects(service.connect(ticket), refused(410));
    now += 5_000;
    await service.lookAtDue();
    assert.deepEqual([...video.open], []);
    assert.equal((await store.read(shareId))!.cuts.length, 0);
  });

  it("also stops it when the video service does not answer at all", async () => {
    const shareId = await liveShare();
    await watching(shareId, 1);
    await watching(shareId, 2);
    video.says.set(await theirs(shareId), new VideoServiceError("no answer"));
    await service.heartbeat(teacher, shareId, without);
    assert.equal((await store.read(shareId))!.endedBecause, "removal_unconfirmed");
    assert.equal(video.open.size, 1, "the teacher's own picture and everyone else's are closed");
    video.says.clear();
    now += 5_000;
    await service.lookAtDue();
    assert.equal(video.open.size, 0);
  });

  it("leaves the rest watching when a second try or the service's own list settles it", async () => {
    const shareId = await liveShare();
    await watching(shareId, 1);
    await watching(shareId, 2);
    video.refuseCloses = 1;
    assert.deepEqual(await statuses(shareId, without), { "student-2": "watching" });
    assert.deepEqual([(await store.read(shareId))!.state, (await store.read(shareId))!.cuts.length, video.open.size], ["live", 0, 2]);
  });

  it("does not stop the class for a page that has already gone, but looks once more", async () => {
    const shareId = await liveShare();
    await watching(shareId, 1);
    await watching(shareId, 2);
    const connection = await theirs(shareId);
    video.says.set(connection, new VideoServiceError("disconnected", 410, "session_error"));
    await service.heartbeat(teacher, shareId, without);
    assert.equal((await store.read(shareId))!.state, "live");
    // Its network comes back on the same connection before the second look.
    video.says.clear();
    for (let second = 0; second < 32; second += 2) { now += 2_000; await service.heartbeat(teacher, shareId, without); await service.lookAtDue(); }
    assert.equal([...video.open].some((name) => name.startsWith(connection)), false);
    assert.equal((await store.read(shareId))!.cuts.length, 0);
  });

  it("keeps after a page that had not finished connecting", async () => {
    const shareId = await liveShare();
    await watching(shareId, 1);
    await watching(shareId, 2);
    const connection = await theirs(shareId);
    video.says.set(connection, new VideoServiceError("not ready", 425, "session_error"));
    for (let turn = 0; turn < 40; turn += 1) { await service.heartbeat(teacher, shareId, without); now += 2_000; await service.lookAtDue(); }
    assert.equal((await store.read(shareId))!.state, "live");
    video.says.clear();
    for (let turn = 0; turn < 6; turn += 1) { now += 2_000; await service.heartbeat(teacher, shareId, without); await service.lookAtDue(); }
    assert.equal([...video.open].some((name) => name.startsWith(connection)), false);
  });

  it("does not stop the class over an older connection of a student who may still watch", async () => {
    const shareId = await liveShare();
    const { ticket } = await watching(shareId, 1);
    video.says.set(await theirs(shareId), new VideoServiceError("no answer"));
    const { attempt } = await service.connect(ticket);
    await service.answer(ticket, attempt, WATCH_ONLY);
    assert.deepEqual([(await store.read(shareId))!.state, (await store.read(shareId))!.cuts.length], ["live", 1]);
    // Once that student is out, the older one has to be certain too. The newer closes at once.
    now += 5_000;
    await service.heartbeat(teacher, shareId, async () => new Set());
    assert.equal((await store.read(shareId))!.endedBecause, "removal_unconfirmed");
  });

  it("gets no picture when the page connects again after a sign-out", async () => {
    const shareId = await liveShare();
    const { ticket } = await watching(shareId, 1);
    await watching(shareId, 2);
    const asked: unknown[] = [];
    await assert.rejects(service.connect(ticket, async (share, viewer) => {
      asked.push([share.schoolId, share.teachingSessionId, viewer.studentId, viewer.studentSessionId]); return false;
    }), refused(403));
    assert.deepEqual(asked, [["school", "class", "student-1", "session-1"]]);
    assert.deepEqual(await statuses(shareId), { "student-2": "watching" });
    assert.equal(video.open.size, 2);
  });
});

describe("share my screen: a Chromebook that sleeps", () => {
  it("is sent a new link once it has gone quiet", async () => {
    const shareId = await liveShare();
    await watching(shareId, 1);
    assert.deepEqual(await service.invite(teacher, shareId, [student(1)]), []);
    now += 16_000;
    assert.deepEqual(await statuses(shareId), { "student-1": "left" });
    assert.equal((await service.invite(teacher, shareId, [student(1)])).length, 1);
    assert.equal(video.open.size, 1);
  });

  it("lets go of a silent page, and takes it back when it wakes", async () => {
    const shareId = await liveShare();
    const { ticket } = await watching(shareId, 1);
    now += 20_000;
    assert.deepEqual(await statuses(shareId), { "student-1": "left" });
    now += 30_000;
    await service.heartbeat(teacher, shareId, everyone);
    assert.equal(video.open.size, 1);
    assert.deepEqual(await service.report(ticket, { playing: true, bytes: 9 }), { connected: false });
    const { attempt } = await service.connect(ticket);
    await service.answer(ticket, attempt, WATCH_ONLY);
    await service.report(ticket, { playing: true, bytes: 3 });
    assert.deepEqual(await statuses(shareId), { "student-1": "watching" });
  });

  it("keeps only the newest of two connections", async () => {
    const shareId = await liveShare();
    const { ticket } = await watching(shareId, 1);
    const older = await service.connect(ticket);
    const newer = await service.connect(ticket);
    await assert.rejects(service.answer(ticket, older.attempt, WATCH_ONLY), refused(403));
    await service.answer(ticket, newer.attempt, WATCH_ONLY);
    assert.equal(video.open.size, 2);
  });
});

describe("share my screen: when the network is slow", () => {
  it("lets a page whose answer was lost open its link again, in place of the first", async () => {
    const shareId = await liveShare();
    const [link, late] = await service.invite(teacher, shareId, [student(1), student(2)]);
    const lost = await service.open(link!.code);
    const { ticket } = await service.open(link!.code);
    assert.equal(video.ice.has(lost.iceServers[0]!.username!), false, "the first answer's route is cancelled");
    await assert.rejects(service.connect(lost.ticket), refused(403));
    await service.connect(ticket);
    await assert.rejects(service.open(link!.code), refused(403));
    await service.open(late!.code);
    now += 16_000;
    await assert.rejects(service.open(late!.code), refused(403), "only for a moment");
  });

  it("does not turn students away because the teacher's own start took long", async () => {
    video.beforePublish = async () => { now += 40_000; };
    const { shareId } = await service.start({ ...teacher, teachingSessionId: "class" });
    await service.publish(teacher, shareId, OFFER, "0");
    now += 30_000;
    await service.goLive(teacher, shareId);
    const { ticket } = await watching(shareId, 1);
    now += 30_000;
    assert.deepEqual(await service.report(ticket, { playing: true, bytes: 5 }), { connected: true });
  });

  it("asks again when the video service says it could not close a picture", async () => {
    const shareId = await liveShare();
    await watching(shareId, 1);
    video.refuseCloses = 1;
    await service.stop(teacher, shareId);
    assert.deepEqual([...video.open], []);
  });
});

describe("share my screen: the school's month", () => {
  it("counts what students received, never more than the time allows", async () => {
    const shareId = await liveShare();
    const { ticket } = await watching(shareId, 1);
    now += 5_000;
    await service.report(ticket, { playing: true, bytes: 9e15 });
    assert.equal(await store.addUsage("school", 0, now), 1_000_000);
    for (let again = 1; again <= 50; again += 1) await service.report(ticket, { playing: true, bytes: 9e15 * (again % 2) });
    assert.equal(await store.addUsage("school", 0, now), 1_000_000, "reporting more often claims no more");
  });

  it("ends a share at the limit and starts no other until the next month", async () => {
    const shareId = await liveShare();
    const { ticket } = await watching(shareId, 1);
    await store.addUsage("school", SCREEN_SHARE_LIMITS.gigabytesPerSchoolMonth * 1e9, now);
    now += 5_000;
    await service.report(ticket, { playing: true, bytes: 5_000 });
    assert.equal((await store.read(shareId))!.endedBecause, "data_limit");
    await assert.rejects(service.start({ ...teacher, teachingSessionId: "class" }), refused(429, "SCREEN_SHARE_MONTH_FULL"));
    assert.ok(await service.start({ ...teacher, schoolId: "elsewhere", teachingSessionId: "class" }));
    now = Date.parse("2027-01-05T15:00:00Z");
    assert.ok(await service.start({ ...teacher, teachingSessionId: "class" }));
  });
});

describe("share my screen: each student's own link", () => {
  const page = screenSharePageUrl({ PUBLIC_BASE_URL: "https://app.example.test" });
  const code = `${"0".repeat(8)}-0000-4000-8000-${"0".repeat(12)}.${"a".repeat(43)}`;

  it("is added only to the shared screen page", () => {
    assert.equal(page, "https://app.example.test/classpilot/watch");
    const mine = screenSharePageUrl();
    assert.equal(openTabAddressForStudent(mine, code), `${mine}#${code}`);
    for (const [url, part] of [["https://example.test/", code], [`${mine}?a=1`, code], [mine, ""], [mine, "x"], [mine, `${code}&more`]] as const) {
      assert.throws(() => openTabAddressForStudent(url, part));
    }
  });

  it("is the only difference a delivery may have from the stored command", () => {
    const mine = screenSharePageUrl();
    assert.equal(openTabAddressMatches("https://example.test/a", "https://example.test/a"), true);
    assert.equal(openTabAddressMatches(mine, `${mine}#${code}`), true);
    for (const [stored, sent] of [["https://example.test/a", "https://example.test/b"], ["https://example.test/a", `https://example.test/a#${code}`],
      [mine, `${mine}#other`], [mine, `https://example.test/#${code}`], [mine, undefined], [undefined, undefined]]) {
      assert.equal(openTabAddressMatches(stored, sent), false);
    }
  });
});

describe("share my screen: what a Chromebook reports back", () => {
  it("loses the student's own part and keeps every other address as it is", () => {
    const mine = screenSharePageUrl();
    assert.equal(withoutStudentLink(`${mine}#anything`), mine);
    for (const other of [mine, "https://example.test/a#part", `https://example.test/?u=${mine}#x`, "", null, undefined, 5]) {
      assert.equal(withoutStudentLink(other), other);
    }
  });

  it("loses it wherever it is inside an answer, and nothing else changes", () => {
    const mine = screenSharePageUrl(), link = `${mine}#${"1".repeat(8)}-0000-4000-8000-${"0".repeat(12)}.${"b".repeat(43)}`;
    const answer = { openedUrl: link, tabs: [{ url: link, title: "Screen" }, "https://example.test/#part"], error: `Could not open ${link}: closed`,
      blockedPage: `https://example.test/blocked?from=${encodeURIComponent(link)}&reason=focus`, code: 7, none: null };
    const kept = withoutStudentLink(answer);
    assert.equal(JSON.stringify(kept).includes("b".repeat(43)), false);
    assert.deepEqual(kept, { openedUrl: mine, tabs: [{ url: mine, title: "Screen" }, "https://example.test/#part"], error: `Could not open ${mine}: closed`,
      blockedPage: `https://example.test/blocked?from=${encodeURIComponent(mine)}&reason=focus`, code: 7, none: null });
    assert.equal(answer.openedUrl, link, "the original is left alone");
    const other = { openedUrl: "https://example.test/#part" };
    assert.equal(withoutStudentLink(other), other);
  });

  it("never reaches staff, even from an answer saved some other way", () => {
    const link = `${screenSharePageUrl()}#${"1".repeat(8)}-0000-4000-8000-${"0".repeat(12)}.${"b".repeat(43)}`;
    const shown = publicClasspilotCommand({ commandType: "open-tab", commandPayload: { url: screenSharePageUrl() },
      targets: [{ studentId: "student-1", status: "succeeded", result: { openedUrl: link }, errorMessage: link }] });
    assert.equal(JSON.stringify(shown).includes("b".repeat(43)), false);
    assert.equal(shown.targets[0].studentId, "student-1");
  });
});

describe("share my screen: the video service", () => {
  it("counts a picture as closed only from the service's own list", async () => {
    const asks: string[] = [];
    const says = (status: number, body: unknown) => cloudflareRealtime(settings, { base: "https://video.example.test/v1",
      fetchImpl: async (url, init) => { asks.push(`${init?.method} ${String(url)}`); return reply(status, body); } });
    assert.equal(await says(200, { tracks: [{ mid: "0", status: "active" }] }).isClosed("one"), false);
    assert.equal(await says(200, { tracks: [{ mid: "0" }] }).isClosed("one"), false);
    assert.equal(await says(200, { tracks: [{ mid: "0", status: "inactive" }] }).isClosed("one"), true);
    assert.equal(await says(200, { tracks: [] }).isClosed("one"), true);
    assert.equal(asks[0], "GET https://video.example.test/v1/apps/app/sessions/one");
    await assert.rejects(says(200, {}).isClosed("one"), VideoServiceError);
    await assert.rejects(says(410, { errorCode: "session_error" }).isClosed("one"), refused(410));
    // Its real answer both for a closed picture and for one it could not find.
    await assert.rejects(says(200, { tracks: [{ mid: "0", errorCode: "close_track_error" }] }).close("one", "0"), VideoServiceError);
  });

  const settings = { appId: "app", appSecret: "app-secret", turnKeyId: "key", turnKeySecret: "turn-secret" };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it("is sent no names and uses each secret only where it belongs", async () => {
    const calls: { url: string; auth: string; body: string }[] = [];
    const client = cloudflareRealtime(settings, { base: "https://video.example.test/v1", fetchImpl: async (url, init) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization")!, body: String(init?.body ?? "") });
      return String(url).includes("/turn/") ? reply(201, { iceServers: [{ urls: "stun:a" }] }) : reply(200, { sessionId: "one" });
    } });
    await client.newSession();
    await client.iceServers(5);
    await client.revokeIce("user:name");
    await client.close("one", "0");
    assert.deepEqual(calls.map((call) => [call.url.replace("https://video.example.test/v1", ""), call.auth, call.body]), [
      ["/apps/app/sessions/new", "Bearer app-secret", ""],
      ["/turn/keys/key/credentials/generate-ice-servers", "Bearer turn-secret", '{"ttl":60}'],
      ["/turn/keys/key/credentials/user%3Aname/revoke", "Bearer turn-secret", ""],
      ["/apps/app/sessions/one/tracks/close", "Bearer app-secret", '{"tracks":[{"mid":"0"}],"force":true}'],
    ]);
  });

  it("treats a failed track, an error page and silence as failures", async () => {
    for (const fetchImpl of [
      async () => reply(200, { tracks: [{ errorCode: "not_found_track_error" }], sessionDescription: { sdp: "x" } }),
      async () => new Response("<html>", { status: 502 }),
      async () => { throw new Error("offline"); },
      async () => reply(200, {}),
    ]) {
      const client = cloudflareRealtime(settings, { fetchImpl: fetchImpl as typeof fetch });
      await assert.rejects(client.pull("one", "two", "screen"), VideoServiceError);
    }
  });
});
