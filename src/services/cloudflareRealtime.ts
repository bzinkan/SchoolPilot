/**
 * The only file that knows the video service behind Share my screen. The rest
 * uses the object returned here, so another service can take its place.
 * API shapes: https://developers.cloudflare.com/realtime/sfu/api/
 *
 * It is sent no name, email, student ID or school ID.
 */
import type { ScreenShareVideoSettings } from "../config/classpilotScreenShare.js";

const BASE = "https://rtc.live.cloudflare.com/v1";
const TIMEOUT_MS = 10_000;
/** It waits about 11 seconds for a page that is still connecting before it says so. */
const CLOSE_TIMEOUT_MS = 13_000;

export type IceServer = { urls: string | string[]; username?: string; credential?: string };

type ServiceTrack = { mid?: string; status?: string; errorCode?: string; errorDescription?: string };
type ServiceReply = {
  sessionId?: string;
  sessionDescription?: { type: string; sdp: string };
  tracks?: ServiceTrack[];
  iceServers?: IceServer[] | IceServer;
  errorCode?: string;
  errorDescription?: string;
};

export class VideoServiceError extends Error {
  constructor(message: string, readonly status = 0, readonly serviceCode = "") {
    super(message);
    this.name = "VideoServiceError";
  }
}

export interface ScreenShareVideo {
  newSession(): Promise<string>;
  publish(sessionId: string, offerSdp: string, mid: string, trackName: string): Promise<string>;
  pull(sessionId: string, publisherSessionId: string, trackName: string): Promise<{ offerSdp: string; mid: string }>;
  answer(sessionId: string, answerSdp: string): Promise<void>;
  close(sessionId: string, mid: string): Promise<void>;
  /** Asks the service itself whether anything can still pass on this connection. */
  isClosed(sessionId: string): Promise<boolean>;
  iceServers(seconds: number): Promise<IceServer[]>;
  revokeIce(username: string): Promise<void>;
}

export function cloudflareRealtime(
  settings: ScreenShareVideoSettings,
  { base = BASE, fetchImpl = fetch }: { base?: string; fetchImpl?: typeof fetch } = {},
): ScreenShareVideo {
  async function call(
    method: string, path: string, body?: unknown, secret = settings.appSecret, timeoutMs = TIMEOUT_MS,
  ): Promise<ServiceReply> {
    let response: Response;
    let text: string;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await response.text();
    } catch {
      throw new VideoServiceError("The video service did not answer.");
    }
    let data: ServiceReply = {};
    try {
      data = text ? (JSON.parse(text) as ServiceReply) : {};
    } catch {
      // An error page is not JSON. The status below says enough.
    }
    // A 200 can still carry a failed track, so each one is checked too.
    const failed = data.errorCode ? data : data.tracks?.find((track) => track.errorCode);
    if (!response.ok || failed) {
      throw new VideoServiceError(
        `Video service error ${response.status} ${failed?.errorCode ?? ""}`.trim(),
        response.status,
        failed?.errorCode ?? "",
      );
    }
    return data;
  }

  const app = `/apps/${encodeURIComponent(settings.appId)}`;
  const turnKey = `/turn/keys/${encodeURIComponent(settings.turnKeyId)}/credentials`;
  const session = (id: string) => `${app}/sessions/${encodeURIComponent(id)}`;
  const need = (value: string | undefined): string => {
    if (!value) throw new VideoServiceError("The video service sent an incomplete answer.");
    return value;
  };

  return {
    async newSession() {
      return need((await call("POST", `${app}/sessions/new`)).sessionId);
    },

    async publish(sessionId, offerSdp, mid, trackName) {
      const data = await call("POST", `${session(sessionId)}/tracks/new`, {
        sessionDescription: { type: "offer", sdp: offerSdp },
        tracks: [{ location: "local", mid, trackName }],
      });
      return need(data.sessionDescription?.sdp);
    },

    async pull(sessionId, publisherSessionId, trackName) {
      const data = await call("POST", `${session(sessionId)}/tracks/new`, {
        tracks: [{ location: "remote", sessionId: publisherSessionId, trackName }],
      });
      return { offerSdp: need(data.sessionDescription?.sdp), mid: need(data.tracks?.[0]?.mid) };
    },

    async answer(sessionId, answerSdp) {
      await call("PUT", `${session(sessionId)}/renegotiate`, {
        sessionDescription: { type: "answer", sdp: answerSdp },
      });
    },

    // force stops the picture at once, without the browser's agreement.
    async close(sessionId, mid) {
      await call("PUT", `${session(sessionId)}/tracks/close`, { tracks: [{ mid }], force: true }, settings.appSecret, CLOSE_TIMEOUT_MS);
    },

    // Every connection here carries one picture, so none may still be open.
    async isClosed(sessionId) {
      const { tracks } = await call("GET", session(sessionId), undefined, settings.appSecret, CLOSE_TIMEOUT_MS);
      if (!Array.isArray(tracks)) throw new VideoServiceError("The video service sent an incomplete answer.");
      return tracks.every((track) => track.status === "inactive");
    },

    async iceServers(seconds) {
      const data = await call(
        "POST",
        `${turnKey}/generate-ice-servers`,
        { ttl: Math.max(60, Math.ceil(seconds)) },
        settings.turnKeySecret,
      );
      const servers = [data.iceServers ?? []].flat();
      if (servers.length === 0) throw new VideoServiceError("The video service sent an incomplete answer.");
      return servers;
    },

    async revokeIce(username) {
      await call("POST", `${turnKey}/${encodeURIComponent(username)}/revoke`, undefined, settings.turnKeySecret);
    },
  };
}
