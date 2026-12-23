/**
 * Where a live share is kept. Requests for one share reach any API task, so in
 * production it lives in Redis and every change is compare-and-set: read the
 * record, apply a rule, save only if nobody saved in between, else start again.
 *
 * Nothing here outlives the share by more than a few minutes. If Redis loses
 * it, the teacher's next report is refused and that page stops sharing.
 */
import { setTimeout as pause } from "node:timers/promises";
import { redisCommand } from "../middleware/rateLimiter.js";
import { nextLook, ScreenShareRefused, type ScreenShare } from "./classpilotScreenShareRules.js";

const KEEP_AFTER_DEADLINE_MS = 10 * 60_000;
const USAGE_TTL_SECONDS = 62 * 24 * 60 * 60;
const MAX_TRIES = 40;

type Stored = { version: number; data: string };

export interface ScreenShareBackend {
  read(key: string): Promise<Stored | null>;
  /** Saves only over the version that was read. Version 0 means "not there yet". */
  write(key: string, expected: number, data: string, expiresAt: number): Promise<boolean>;
  /** Points a teacher at their share and returns the one it replaces. */
  swap(key: string, value: string, ttlMs: number): Promise<string | null>;
  add(key: string, amount: number, ttlSeconds: number): Promise<number>;
  /** A list of names, each with the time it is due. `sooner` never puts one off. */
  schedule(key: string, name: string, at: number, sooner: boolean): Promise<void>;
  unschedule(key: string, name: string): Promise<void>;
  due(key: string, now: number, most: number): Promise<string[]>;
}

const WRITE = `
local current = redis.call('HGET', KEYS[1], 'v')
if (current or '0') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'v', ARGV[2], 'd', ARGV[3])
redis.call('PEXPIREAT', KEYS[1], ARGV[4])
return 1`;
const ADD = `
local total = redis.call('INCRBY', KEYS[1], ARGV[1])
redis.call('EXPIRE', KEYS[1], ARGV[2])
return total`;

export const screenShareUnavailable = () =>
  new ScreenShareRefused("Screen sharing is not available right now. Try again.", 503, "SCREEN_SHARE_UNAVAILABLE");

const production = (args: string[]) => redisCommand(args, { readyTimeoutMs: 1_000, signal: AbortSignal.timeout(3_000) });

export function redisScreenShareBackend(command: (args: string[]) => Promise<unknown> = production): ScreenShareBackend {
  const redis = async (...args: string[]) => {
    try { return await command(args); } catch { throw screenShareUnavailable(); }
  };
  return {
    async read(key) {
      const row = await redis("HMGET", key, "v", "d");
      if (!Array.isArray(row) || row[0] == null || row[1] == null) return null;
      return { version: Number(row[0]), data: String(row[1]) };
    },
    async write(key, expected, data, expiresAt) {
      return Number(await redis(
        "EVAL", WRITE, "1", key, String(expected), String(expected + 1), data, String(Math.ceil(expiresAt)),
      )) === 1;
    },
    async swap(key, value, ttlMs) {
      const old = await redis("SET", key, value, "PX", String(Math.ceil(ttlMs)), "GET");
      return old == null ? null : String(old);
    },
    async add(key, amount, ttlSeconds) {
      return Number(await redis("EVAL", ADD, "1", key, String(Math.round(amount)), String(ttlSeconds)));
    },
    async schedule(key, name, at, sooner) {
      await redis("ZADD", key, ...(sooner ? ["LT"] : []), String(Math.ceil(at)), name);
    },
    async unschedule(key, name) {
      await redis("ZREM", key, name);
    },
    async due(key, now, most) {
      const names = await redis("ZRANGEBYSCORE", key, "-inf", String(now), "LIMIT", "0", String(most));
      return Array.isArray(names) ? names.map(String) : [];
    },
  };
}

/** One process only: local development and tests without Redis. */
export function memoryScreenShareBackend(now: () => number = Date.now): ScreenShareBackend {
  const rows = new Map<string, Stored & { expiresAt: number }>();
  const lists = new Map<string, Map<string, number>>();
  const list = (key: string) => lists.get(key) ?? lists.set(key, new Map()).get(key)!;
  const live = (key: string) => {
    const row = rows.get(key);
    if (row && row.expiresAt > now()) return row;
    rows.delete(key);
    return null;
  };
  return {
    async read(key) {
      const row = live(key);
      return row ? { version: row.version, data: row.data } : null;
    },
    async write(key, expected, data, expiresAt) {
      if ((live(key)?.version ?? 0) !== expected) return false;
      rows.set(key, { version: expected + 1, data, expiresAt });
      return true;
    },
    async swap(key, value, ttlMs) {
      const old = live(key)?.data ?? null;
      rows.set(key, { version: 1, data: value, expiresAt: now() + ttlMs });
      return old;
    },
    async add(key, amount, ttlSeconds) {
      const total = Number(live(key)?.data ?? 0) + Math.round(amount);
      rows.set(key, { version: 1, data: String(total), expiresAt: now() + ttlSeconds * 1000 });
      return total;
    },
    async schedule(key, name, at, sooner) {
      const set = list(key).get(name);
      if (!sooner || set === undefined || at < set) list(key).set(name, at);
    },
    async unschedule(key, name) { list(key).delete(name); },
    async due(key, time, most) {
      return [...list(key)].filter(([, at]) => at <= time).sort((a, b) => a[1] - b[1]).slice(0, most).map(([name]) => name);
    },
  };
}

const prefix = () => `${process.env.REDIS_PREFIX ?? "schoolpilot"}:classpilot:screen-share`;
const shareKey = (shareId: string) => `${prefix()}:share:${shareId}`;
const lookKey = () => `${prefix()}:look`;

export class ScreenShareStore {
  constructor(private readonly backend: ScreenShareBackend) {}

  async create(share: ScreenShare): Promise<void> {
    // On the list first: a share nobody would look at must not exist.
    await this.lookAt(share.id, nextLook(share, share.createdAt)!);
    const saved = await this.backend.write(shareKey(share.id), 0, JSON.stringify(share), share.deadline + KEEP_AFTER_DEADLINE_MS);
    if (!saved) throw screenShareUnavailable();
  }

  async read(shareId: string): Promise<ScreenShare | null> {
    const row = await this.backend.read(shareKey(shareId));
    return row ? (JSON.parse(row.data) as ScreenShare) : null;
  }

  /**
   * `change` may run more than once, so it only touches the record it is given.
   * A refusal it throws saves nothing.
   */
  async update<T>(shareId: string, change: (share: ScreenShare) => T): Promise<{ share: ScreenShare; result: T }> {
    for (let tries = 0; tries < MAX_TRIES; tries += 1) {
      const row = await this.backend.read(shareKey(shareId));
      if (!row) throw new ScreenShareRefused("This share has ended.", 410, "SCREEN_SHARE_ENDED");
      const share = JSON.parse(row.data) as ScreenShare;
      const result = change(share);
      const data = JSON.stringify(share);
      if (data === row.data
        || await this.backend.write(shareKey(shareId), row.version, data, share.deadline + KEEP_AFTER_DEADLINE_MS)) {
        return { share, result };
      }
      await pause(Math.random() * Math.min(50, 5 * (tries + 1)));
    }
    throw screenShareUnavailable();
  }

  /** The list of shares to look at, so one ends on time with nobody asking. */
  async lookAt(shareId: string, at: number, sooner = false): Promise<void> {
    await this.backend.schedule(lookKey(), shareId, at, sooner);
  }
  async forget(shareId: string): Promise<void> {
    await this.backend.unschedule(lookKey(), shareId);
  }
  async due(now: number): Promise<string[]> {
    return this.backend.due(lookKey(), now, 100);
  }

  replaceForTeacher(share: ScreenShare): Promise<string | null> {
    return this.backend.swap(
      `${prefix()}:teacher:${share.schoolId}:${share.teacherId}`, share.id, share.deadline - share.createdAt + KEEP_AFTER_DEADLINE_MS);
  }

  /** Bytes this school's students have received this month, after adding these. */
  addUsage(schoolId: string, bytes: number, now: number): Promise<number> {
    const month = new Date(now).toISOString().slice(0, 7);
    return this.backend.add(`${prefix()}:usage:${schoolId}:${month}`, bytes, USAGE_TTL_SECONDS);
  }
}
