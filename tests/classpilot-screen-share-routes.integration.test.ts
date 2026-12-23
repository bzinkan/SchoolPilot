import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import { WebSocket } from "ws";
import type { School, User } from "../src/schema/core.js";
import type { TeachingSession } from "../src/schema/classpilot.js";
import { teachingSessions } from "../src/schema/classpilot.js";

// The real app, a real database and the real delivery code. The video service
// is a small server here that remembers what is open.

process.env.REDIS_URL = "";
process.env.NODE_ENV = "test";
process.env.JWT_SECRET ||= "screen-share-synthetic-local-tests-only";
process.env.SESSION_SECRET ||= "screen-share-synthetic-local-tests-only";
process.env.PUBLIC_BASE_URL = "https://app.example.test";
Object.assign(process.env, {
  CLASSPILOT_SCREEN_SHARE_MODE: "on",
  CLOUDFLARE_REALTIME_CREDENTIALS: JSON.stringify({ appId: "app", appSecret: "synthetic", turnKeyId: "key", turnKeySecret: "synthetic" }),
});

const OFFER = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\n";
const WATCH_ONLY = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n";
const PAGE = "https://app.example.test/classpilot/watch";

let storage: typeof import("../src/services/storage.js");
let inTenant: typeof import("../src/middleware/tenantContext.js").runWithTenantContext;
let signUserToken: typeof import("../src/services/jwt.js").signUserToken;
let realtime: typeof import("../src/services/classpilotRealtimeStatus.js");
let sockets: typeof import("../src/realtime/ws-broadcast.js");
let school: School, otherSchool: School, owner: User, otherTeacher: User, office: User, session: TeachingSession;
let server: Server, videoServer: Server, origin = "";
const videoOpen = new Set<string>();
const cache = new Map<string, string>();
type Chromebook = { studentId: string; studentSessionId: string; deviceId: string; socket: WebSocket | null; opened: string[] };
const chromebooks: Chromebook[] = [];

async function startVideoServer() {
  let sessions = 0;
  videoServer = createServer(async (req, res) => {
    let text = "";
    for await (const part of req) text += part;
    const body = text ? JSON.parse(text) : {};
    const send = (value: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    const id = /sessions\/([^/]+)\//.exec(req.url!)?.[1];
    if (req.url!.endsWith("/sessions/new")) return send({ sessionId: `video-${++sessions}` });
    if (req.url!.endsWith("/generate-ice-servers")) return send({ iceServers: [{ urls: "turns:relay.example.test:443", username: randomUUID(), credential: "x" }] });
    if (req.url!.endsWith("/tracks/new")) {
      videoOpen.add(id!);
      return send({ sessionDescription: { sdp: "from-video-service" }, tracks: [{ mid: "0" }] });
    }
    if (req.method === "GET") return send({ tracks: [{ mid: "0", status: videoOpen.has(req.url!.split("/").at(-1)!) ? "active" : "inactive" }] });
    if (req.url!.endsWith("/tracks/close")) { videoOpen.delete(id!); return send({ tracks: body.tracks }); }
    return send({});
  });
  await new Promise<void>((resolve) => videoServer.listen(0, "127.0.0.1", resolve));
  process.env.CLOUDFLARE_REALTIME_TEST_BASE = `http://127.0.0.1:${(videoServer.address() as AddressInfo).port}`;
}

/** A signed-in Chromebook that notes every page it is told to open. */
async function chromebook(studentId: string) {
  const deviceId = randomUUID();
  await storage.createDevice({ schoolId: school.id, deviceId, classId: "default", deviceName: "Synthetic Chromebook" });
  const { session: signedIn } = await storage.startStudentSessionWithReplacements(school.id, studentId, deviceId, { authKind: "managed_profile" });
  const opened: string[] = [];
  const nothing = () => {};
  const socket: WebSocket = Object.create(WebSocket.prototype, {
    readyState: { value: WebSocket.OPEN }, close: { value: nothing }, terminate: { value: nothing },
    send: { value: (text: string) => {
      const frame = JSON.parse(text);
      if (frame.command?.type === "open-tab") opened.push(frame.command.data.url);
    } },
  });
  sockets.registerWsClient(socket);
  sockets.authenticateWsClient(socket, { role: "student", schoolId: school.id, deviceId, studentId, studentSessionId: signedIn.id });
  const book = { studentId, studentSessionId: signedIn.id, deviceId, socket, opened };
  chromebooks.push(book);
  await online(book);
  return book;
}
const online = (book: Chromebook) => realtime.writeClasspilotRealtimeStatus({ schoolId: school.id, studentId: book.studentId,
  studentSessionId: book.studentSessionId, deviceId: book.deviceId, heartbeatId: randomUUID(), observedAt: Date.now(),
  acceptedCapabilities: [], extensionCapabilities: [] });

before(async () => {
  const url = new URL(process.env.DATABASE_URL || "");
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(url.hostname), "Use only a disposable local fixture database");
  await startVideoServer();
  storage = await import("../src/services/storage.js");
  ({ runWithTenantContext: inTenant } = await import("../src/middleware/tenantContext.js"));
  ({ signUserToken } = await import("../src/services/jwt.js"));
  realtime = await import("../src/services/classpilotRealtimeStatus.js");
  sockets = await import("../src/realtime/ws-broadcast.js");
  realtime.setClasspilotRealtimeStatusCommandForTests(async (args) => {
    if (args[0] === "MGET") return args.slice(1).map((key) => cache.get(key) ?? null);
    if (args[0] === "EVAL" && args[3] && args[5]?.startsWith("{")) { cache.set(args[3], args[5]); return args[5]; }
    return undefined;
  });
  const suffix = randomUUID().slice(0, 8);
  const domain = `screen-share-${suffix}.example.edu`;
  const newSchool = (name: string) => storage.createSchool({ name: `Synthetic ${name}`, slug: `share-${name}-${suffix}`, domain, status: "active", isActive: true, planStatus: "active" });
  const newUser = (name: string) => storage.createUser({ email: `${name}@${domain}`, firstName: "Synthetic", lastName: name });
  school = await newSchool("one");
  otherSchool = await newSchool("two");
  process.env.CLASSPILOT_SCREEN_SHARE_SCHOOL_IDS = school.id;
  owner = await newUser("owner");
  otherTeacher = await newUser("other");
  office = await newUser("office");
  for (const place of [school, otherSchool]) {
    await storage.createMembership({ schoolId: place.id, userId: owner.id, role: "teacher", status: "active" });
    await storage.createProductLicense({ schoolId: place.id, product: "CLASSPILOT", status: "active" });
    await inTenant({ schoolId: place.id }, () => storage.upsertSettings(place.id, {
      schoolName: place.name, wsSharedKey: "synthetic-only", enableTrackingHours: false, afterHoursMode: "off",
    }));
  }
  await storage.createMembership({ schoolId: school.id, userId: otherTeacher.id, role: "teacher", status: "active" });
  await storage.createMembership({ schoolId: school.id, userId: office.id, role: "office_staff", status: "active" });
  await inTenant({ schoolId: school.id }, async () => {
    const ids: string[] = [];
    for (const lastName of ["First", "Second", "Signed-out"]) {
      ids.push((await storage.createStudent({ schoolId: school.id, firstName: "Synthetic", lastName, status: "active" })).id);
    }
    const group = await storage.createGroup({ schoolId: school.id, teacherId: owner.id, name: "Synthetic class" });
    await storage.addGroupStudents(group.id, ids);
    session = await storage.createTeachingSession({ schoolId: school.id, groupId: group.id, teacherId: owner.id });
    await chromebook(ids[0]!);
    await chromebook(ids[1]!);
    chromebooks.push({ studentId: ids[2]!, studentSessionId: "", deviceId: "", socket: null, opened: [] });
  });
  const { createApp } = await import("../src/app.js");
  server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/classpilot`;
});

after(async () => {
  for (const closing of [server, videoServer]) { closing?.closeAllConnections(); closing?.close(); }
  sockets?.resetWsState();
  realtime?.setClasspilotRealtimeStatusCommandForTests(undefined);
  await (await import("../src/services/errorMonitor.js")).default.disposeAndWait();
  const database = await import("../src/db.js");
  const scheduler = await import("../src/services/schedulerDb.js");
  await Promise.all([database.pool.end(), database.sessionPool.end(), scheduler.schedulerPool.end(), scheduler.schedulerLockPool.end()]);
});

type Reply = { status: number; body: Record<string, any> };
async function send(path: string, authorization: string | null, body?: unknown, schoolId?: string): Promise<Reply> {
  const response = await fetch(`${origin}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(schoolId ? { "x-school-id": schoolId } : {}), ...(authorization ? { authorization } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as Record<string, any> };
}
const staff = (path: string, body?: unknown, actor: User | null = owner, place = school.id) => send(path,
  actor && `Bearer ${signUserToken({ userId: actor.id, email: actor.email, isSuperAdmin: false })}`, body, place);
const page = (step: string, ticket: string | null, body: unknown = {}) =>
  send(`/screen-share/watch/${step}`, ticket && `Bearer ${ticket}`, body);
const ok = (reply: Reply) => { assert.equal(reply.status, 200, JSON.stringify(reply.body)); return reply.body; };
const students = (n = 3) => ({ studentIds: chromebooks.slice(0, n).map((book) => book.studentId) });
const byStudent = (rows: { studentId: string; status: string }[]) =>
  chromebooks.map((book) => rows.find((row) => row.studentId === book.studentId)?.status ?? null);

async function stillOpen() {
  await (await import("../src/services/classpilotScreenShare.js")).screenShareService().settled();
  return videoOpen.size;
}

async function shareScreen() {
  const { shareId } = ok(await staff("/screen-shares", { teachingSessionId: session.id }));
  ok(await staff(`/screen-shares/${shareId}/publish`, { offerSdp: OFFER, mid: "0" }));
  return shareId as string;
}
async function watch(link: string) {
  const { ticket } = ok(await page("open", link.split("#")[1]!));
  const { attempt } = ok(await page("connect", ticket));
  ok(await page("answer", ticket, { attempt, answerSdp: WATCH_ONLY }));
  ok(await page("report", ticket, { playing: true, bytes: 1000 }));
  return ticket as string;
}

test("a class sees the teacher's screen, each through a link of their own, until Stop", async () => {
  assert.deepEqual(ok(await staff("/screen-shares/rollout")), { enabled: true, limits: { students: 50, minutes: 60 } });
  const shareId = await shareScreen();
  const sent = ok(await staff(`/screen-shares/${shareId}/students`, students()));
  assert.deepEqual(byStudent(sent.students), ["sent", "sent", "unavailable"]);
  assert.match(sent.students.find((row: any) => row.status === "unavailable").reason, /not signed in/);

  const [first, second] = chromebooks;
  const links = [first!.opened, second!.opened].map((opened) => { assert.equal(opened.length, 1); return opened[0]!; });
  for (const link of links) assert.match(link, new RegExp(`^${PAGE}#${shareId}\\.[A-Za-z0-9_-]{43}$`));
  assert.notEqual(links[0], links[1]);

  // What staff can read back never holds a student's link.
  const history = JSON.stringify([ok(await staff(`/commands/recent?teachingSessionId=${session.id}`)), sent]);
  assert.ok(history.includes(PAGE));
  for (const link of links) assert.equal(history.includes(link.split("#")[1]!.slice(37)), false);

  const tickets = [await watch(links[0]!), await watch(links[1]!)];
  assert.equal((await page("open", links[0]!.split("#")[1]!)).status, 403);
  assert.equal(await stillOpen(), 3);
  const status = ok(await staff(`/screen-shares/${shareId}/heartbeat`, {}));
  assert.deepEqual([status.state, byStudent(status.students)], ["live", ["watching", "watching", null]]);

  // Sending again reaches only students who are not watching.
  const again = ok(await staff(`/screen-shares/${shareId}/students`, students(2)));
  assert.deepEqual(byStudent(again.students), ["watching", "watching", null]);
  assert.deepEqual([first!.opened.length, second!.opened.length], [1, 1]);

  const stopped = ok(await staff(`/screen-shares/${shareId}/stop`, {}));
  assert.deepEqual([stopped.state, stopped.endedBecause], ["ended", "stopped"]);
  assert.equal(await stillOpen(), 0);
  for (const ticket of tickets) assert.equal((await page("report", ticket, { playing: true, bytes: 1 })).status, 410);
  assert.equal((await staff(`/screen-shares/${shareId}/students`, students(1))).status, 410);
});

test("a Chromebook that reports its link before the page hides it leaves no code behind", async () => {
  const shareId = await shareScreen();
  const [book] = chromebooks;
  book!.opened.length = 0;
  ok(await staff(`/screen-shares/${shareId}/students`, students(1)));
  const link = book!.opened[0]!, secret = link.split("#")[1]!.slice(37);
  const { createStudentToken } = await import("../src/services/deviceJwt.js");
  const device = `Bearer ${createStudentToken({ schoolId: school.id, studentId: book!.studentId, deviceId: book!.deviceId, sessionId: book!.studentSessionId })}`;
  ok(await send("/device/heartbeat", device, { activeTabUrl: link, activeTabTitle: "Synthetic", allOpenTabs: [{ url: link, title: "Synthetic" }] }));

  const { default: db } = await import("../src/db.js");
  const saved = (query: string) => inTenant({ schoolId: school.id }, async () => (await db.execute(query)).rows);
  const [command] = await saved(`select id from classpilot_commands where command_type = 'open-tab' and school_id = '${school.id}' order by created_at desc limit 1`);
  const binding = { schoolId: school.id, studentId: book!.studentId, studentSessionId: book!.studentSessionId, deviceId: book!.deviceId };
  const { receipts } = ok(await send("/device/command-acks", device, { acks: [{ ackId: randomUUID(), commandId: command!.id, ackState: "completed",
    ...binding, result: { openedUrl: link, kept: "yes" } }] }));

  // The ordinary way, over the live connection: here a failure that quotes the address.
  ok(await staff(`/screen-shares/${shareId}/students`, students(1)));
  const second = book!.opened[1]!, secondSecret = second.split("#")[1]!.slice(37);
  const [next] = await saved(`select id from classpilot_commands where command_type = 'open-tab' and school_id = '${school.id}' order by created_at desc limit 1`);
  const kept = await inTenant({ schoolId: school.id }, () => storage.persistClasspilotCommandTargetAck({ ...binding, commandId: next!.id as string,
    ackState: "failed", result: { openedUrl: second, tabs: [{ url: second }] }, errorMessage: `Could not open ${second}` }));
  assert.equal(kept.disposition, "applied");
  const stored = JSON.stringify(await saved(`select * from classpilot_command_targets where command_id = '${next!.id}'`));
  assert.match(stored, /Could not open https:\/\/app\.example\.test\/classpilot\/watch/);
  for (const place of [stored, JSON.stringify(kept)]) assert.equal(place.includes(secondSecret), false);

  const pages = JSON.stringify(await saved(`select active_tab_url from heartbeats where school_id = '${school.id}'`));
  const answers = JSON.stringify(await saved(`select result from classpilot_command_targets where command_id = '${command!.id}'`));
  assert.ok(pages.includes(PAGE), "the page itself is still reported");
  assert.match(answers, /"kept":"yes"/, JSON.stringify(receipts));
  for (const place of [pages, answers, ...cache.values()]) assert.equal(place.includes(secret), false);
  ok(await staff(`/screen-shares/${shareId}/stop`, {}));
});

test("a student who signs out stops seeing the screen, and the rest go on", async () => {
  const [first, second] = chromebooks;
  const shareId = await shareScreen();
  ok(await staff(`/screen-shares/${shareId}/students`, students(2)));
  const tickets = [await watch(first!.opened.at(-1)!), await watch(second!.opened.at(-1)!)];
  // The same student signs in on another Chromebook, which ends this sign-in.
  const before = videoOpen.size;
  const moved = await inTenant({ schoolId: school.id }, () => chromebook(second!.studentId));
  chromebooks.splice(1, 1, moved);
  chromebooks.splice(3);
  const status = ok(await staff(`/screen-shares/${shareId}/heartbeat`, {}));
  assert.deepEqual(byStudent(status.students), ["watching", null, null]);
  assert.equal(await stillOpen(), before - 1);
  assert.equal((await page("report", tickets[1]!, { playing: true, bytes: 1 })).status, 403);
  ok(await page("report", tickets[0]!, { playing: true, bytes: 2000 }));
  assert.equal(ok(await page("connect", tickets[0]!)).attempt > 1, true, "a student still signed in connects again");
  ok(await page("report", tickets[0]!, { playing: true, bytes: 1 }));
  assert.deepEqual(byStudent(ok(await staff(`/screen-shares/${shareId}/students`, students(2))).students), ["watching", "sent", null]);
  await watch(moved.opened.at(-1)!);
  ok(await staff(`/screen-shares/${shareId}/stop`, {}));
});

test("a page that connects again after its student signed out gets no picture", async () => {
  const [first, second] = chromebooks;
  const shareId = await shareScreen();
  ok(await staff(`/screen-shares/${shareId}/students`, students(2)));
  const tickets = [await watch(first!.opened.at(-1)!), await watch(second!.opened.at(-1)!)];
  chromebooks.splice(1, 1, await inTenant({ schoolId: school.id }, () => chromebook(second!.studentId)));
  chromebooks.splice(3);
  // The teacher's page has not reported since, so only the server's own check stands in the way.
  assert.equal((await page("connect", tickets[1]!)).status, 403);
  assert.deepEqual(byStudent(ok(await staff(`/screen-shares/${shareId}/heartbeat`, {})).students), ["watching", null, null]);
  ok(await staff(`/screen-shares/${shareId}/stop`, {}));
});

test("only this class's teacher, in a named school, can share or see a share", async () => {
  const start = { teachingSessionId: session.id };
  assert.equal((await staff("/screen-shares", start, null)).status, 401);
  assert.equal((await staff("/screen-shares", start, otherTeacher)).body.code, "SCREEN_SHARE_NO_CLASS");
  assert.equal((await staff("/screen-shares", start, office)).status, 403);
  assert.equal((await staff("/screen-shares", { teachingSessionId: randomUUID() })).body.code, "SCREEN_SHARE_NO_CLASS");
  assert.equal((await staff("/screen-shares", start, owner, otherSchool.id)).body.code, "SCREEN_SHARE_NOT_ENABLED");
  assert.equal(ok(await staff("/screen-shares/rollout", undefined, owner, otherSchool.id)).enabled, false);
  assert.equal((await staff("/screen-shares", { ...start, extra: true })).status, 400);

  const shareId = await shareScreen();
  for (const [step, body] of [["students", students(1)], ["heartbeat", {}], ["stop", {}], ["publish", { offerSdp: OFFER, mid: "0" }]] as const) {
    assert.equal((await staff(`/screen-shares/${shareId}/${step}`, body, otherTeacher)).status, 410, step);
  }
  const stranger = await inTenant({ schoolId: school.id }, () => storage.createStudent({ schoolId: school.id, firstName: "Synthetic", lastName: "Elsewhere", status: "active" }));
  assert.equal((await staff(`/screen-shares/${shareId}/students`, { studentIds: [stranger.id] })).status, 400);
  for (const ticket of [null, "x", `${shareId}.${"A".repeat(43)}`]) {
    for (const step of ["open", "connect"]) assert.equal((await page(step, ticket)).status, 403);
  }
  ok(await staff(`/screen-shares/${shareId}/stop`, {}));
});

test("the share ends with the class, and Stop always works", async () => {
  const shareId = await shareScreen();
  ok(await staff(`/screen-shares/${shareId}/students`, students(1)));
  const ticket = await watch(chromebooks[0]!.opened.at(-1)!);
  const { db } = await import("../src/db.js");
  await inTenant({ schoolId: school.id }, () => db.update(teachingSessions).set({ endTime: new Date() }).where(eq(teachingSessions.id, session.id)));
  const status = ok(await staff(`/screen-shares/${shareId}/heartbeat`, {}));
  assert.deepEqual([status.state, status.endedBecause], ["ended", "class_ended"]);
  assert.equal(await stillOpen(), 0);
  assert.equal((await page("report", ticket, { playing: true, bytes: 1 })).status, 410);
  assert.equal(ok(await staff(`/screen-shares/${shareId}/stop`, {})).endedBecause, "class_ended");
});
