import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import { createClient } from "redis";
import { newShare } from "../src/services/classpilotScreenShareRules.js";

process.env.NODE_ENV = "test";
process.env.REDIS_URL = "";
process.env.REDIS_PREFIX = `synthetic-screen-share-${randomUUID()}`;
process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:5432/test";

const redisUrl = process.env.TEST_REDIS_URL;

it("a class reporting at once from two API tasks loses nothing, and a share expires by itself",
  { skip: !redisUrl && "TEST_REDIS_URL is not set" }, async (t) => {
    const { hostname, protocol } = new URL(redisUrl!);
    assert.ok(protocol === "redis:" && ["localhost", "127.0.0.1", "[::1]"].includes(hostname), "Only an isolated local Redis");
    const clients = [createClient({ url: redisUrl }), createClient({ url: redisUrl })];
    await Promise.all(clients.map((client) => client.connect()));
    t.after(async () => {
      const keys = await clients[0]!.keys(`${process.env.REDIS_PREFIX}:*`);
      if (keys.length) await clients[0]!.del(keys);
      await Promise.all(clients.map((client) => client.quit()));
    });
    const { ScreenShareStore, redisScreenShareBackend } = await import("../src/services/classpilotScreenShareStore.js");
    const tasks = clients.map((client) => new ScreenShareStore(redisScreenShareBackend((args) => client.sendCommand(args))));
    const now = Date.now();
    const share = newShare({ schoolId: "school", teacherId: "teacher", teachingSessionId: "class" }, now);
    await tasks[0]!.create(share);
    await assert.rejects(tasks[1]!.create(share), { status: 503 });

    await Promise.all(Array.from({ length: 50 }, (_, n) => tasks[n % 2]!.update(share.id, (current) => { current.teacherSeenAt += 1; })));
    assert.equal((await tasks[1]!.read(share.id))!.teacherSeenAt, share.teacherSeenAt + 50);

    await assert.rejects(tasks[0]!.update(share.id, (current) => { current.teacherSeenAt = 0; throw new Error("refused"); }), /refused/);
    assert.equal((await tasks[0]!.read(share.id))!.teacherSeenAt, share.teacherSeenAt + 50);

    assert.equal(await tasks[0]!.replaceForTeacher(share), null);
    assert.equal(await tasks[1]!.replaceForTeacher({ ...share, id: "next" }), share.id);
    const totals = await Promise.all(Array.from({ length: 10 }, (_, n) => tasks[n % 2]!.addUsage("school", 1_000, now)));
    assert.equal(Math.max(...totals), 10_000);

    // The one list of shares to look at stays, and each name leaves it when its share is over.
    for (const key of await clients[0]!.keys(`${process.env.REDIS_PREFIX}:*`)) {
      if (!key.endsWith(":look")) assert.ok(await clients[0]!.pTTL(key) > 0, `${key} never expires`);
    }
    const due = now + 42_001;
    assert.deepEqual(await tasks[1]!.due(due - 1), []);
    assert.deepEqual(await tasks[1]!.due(due), [share.id]);
    await tasks[0]!.lookAt(share.id, now + 5_000, true);
    await tasks[1]!.lookAt(share.id, now + 9_000, true);
    assert.deepEqual(await tasks[1]!.due(now + 5_000), [share.id], "a later time never puts off a sooner one");
    await tasks[1]!.lookAt(share.id, now + 9_000);
    assert.deepEqual(await tasks[0]!.due(now + 5_000), []);
    await tasks[0]!.forget(share.id);
    assert.deepEqual(await tasks[1]!.due(now + 9_000), []);
    await assert.rejects(tasks[0]!.update("not-there", () => {}), { status: 410 });
    await clients[1]!.quit();
    await assert.rejects(tasks[1]!.read(share.id), { status: 503 });
    clients.pop();
  });
