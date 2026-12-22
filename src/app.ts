import "dotenv/config";
import crypto from "crypto";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import cookieParser from "cookie-parser";
import { sessionPool, apiPoolReadiness } from "./db.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { myDeskUpstreamErrorBoundary } from "./middleware/mydeskUpstreamErrorBoundary.js";
import { requestId } from "./middleware/requestId.js";
import { guardRequestTransportBeforeBody } from "./middleware/requestTransport.js";
import { studentSignInDiagnostics } from "./services/classpilotStudentSignInDiagnostics.js";
import { sessionIdleTimeout } from "./middleware/sessionIdleTimeout.js";
import { csrfProtection } from "./middleware/csrfProtection.js";
import { apiLimiter } from "./middleware/rateLimiter.js";
import { trackUsageCapacityMiddleware } from "./services/usageCapacityDiagnostics.js";
import { safeCompare } from "./util/safeCompare.js";
import routes from "./routes/index.js";
import monitoringRoutes from "./routes/monitoring.js";
import { buildMonitoringHealthSnapshot } from "./services/monitoringDashboard.js";
import {
  sessionCookieName,
  sessionCookieOptions,
} from "./config/sessionCookie.js";
import { isSensitiveNoStorePath } from "./util/noStorePath.js";
import { beginClasspilotUsageIngress, guardClasspilotUsageIngressMiddleware } from "./services/classpilotUsageRequest.js";
import { createWindowsScreenshotAdmission } from "./services/classpilotWindowsScreenshotAdmission.js";
import { withWindowsBrowser } from "./services/classpilotWindows.js";

const PgStore = connectPgSimple(session);
const isProduction = process.env.NODE_ENV === "production";

export function skipsWebSession(
  req: Pick<express.Request, "path" | "method">
): boolean {
  // Session policy runs before the API compatibility rewriter. Normalize both
  // canonical `/api/classpilot/...` paths and the legacy `/api/...` aliases so
  // the device/student boundary is expressed once.
  let path = req.path.startsWith("/api") ? req.path.slice(4) || "/" : req.path;
  const method = req.method.toUpperCase();
  const indicatorStateRead = method === "GET" && path === "/passpilot/indicators/state";
  const classpilotKioskLaunchTicketRequest =
    method === "POST" && /^\/classpilot\/kiosk\/launch-ticket(?:\/preflight)?\/?$/.test(path);
  if (path.startsWith("/classpilot/")) path = path.slice("/classpilot".length);

  // Only native client endpoints bypass staff cookies. Enrollment carries its
  // one-use secret; all later operations require a purpose-specific bearer.
  // Native teacher leases, reads, and administrator issuance retain web CSRF.
  const nativeClientRequest =
    (method === "POST" && ["/native/enroll", "/native/sessions", "/native/session/renew", "/native/observations"].includes(path.replace(/\/$/, "")))
    || (method === "GET" && path.replace(/\/$/, "") === "/native/policy")
    || (method === "DELETE" && ["/native/session", "/native/observations"].includes(path.replace(/\/$/, "")));
  const windowsClientRequest =
    (method === "POST" && ["/windows/enroll", "/windows/guards", "/windows/guards/renew", "/windows/guards/pairing-proofs", "/windows/browser/pair", "/windows/browser/heartbeat", "/windows/browser/screenshot", "/windows/browser/command-acks", "/windows/browser/action"].includes(path.replace(/\/$/, "")))
    || (method === "DELETE" && path.replace(/\/$/, "") === "/windows/guards");

  const devicePath = path.startsWith("/device/");
  const staffScreenshotRead =
    method === "GET" && /^\/device\/screenshot\/[^/]+\/?$/.test(path);
  const studentPollResponse =
    method === "POST" && /^\/polls\/[^/]+\/respond\/?$/.test(path);
  const rawPublicKioskPath = path.startsWith("/passpilot/kiosk/")
    ? path.slice("/passpilot/kiosk".length)
    : path.startsWith("/kiosk/")
      ? path.slice("/kiosk".length)
      : null;
  const publicKioskPath =
    rawPublicKioskPath && rawPublicKioskPath.length > 1 && rawPublicKioskPath.endsWith("/")
      ? rawPublicKioskPath.slice(0, -1)
      : rawPublicKioskPath;
  const publicKioskRequest = publicKioskPath !== null && (
    (method === "GET" && ["/grades", "/students", "/config", "/snapshot"].includes(publicKioskPath)) ||
    (method === "POST" && [
      "/auth",
      "/launch-ticket/redeem",
      "/session",
      "/session/resume",
      "/lookup",
      "/checkout",
      "/checkin",
      "/client-health",
    ].includes(publicKioskPath))
  );

  return (
    nativeClientRequest ||
    windowsClientRequest ||
    (devicePath && !staffScreenshotRead) ||
    path.startsWith("/extension/") ||
    path.startsWith("/student/") ||
    (method === "POST" && path.startsWith("/screen-share/watch/")) ||
    classpilotKioskLaunchTicketRequest ||
    studentPollResponse ||
    publicKioskRequest ||
    indicatorStateRead ||
    (method === "POST" && path === "/checkin/respond") ||
    path === "/school/status" ||
    (method === "POST" && path === "/register") ||
    (method === "POST" && path === "/register-student")
  );
}

export function createApp() {
  const app = express();

  // Trust proxy depth: in production the chain is CloudFront → ALB → app, so
  // X-Forwarded-For ends with "<viewer>, <cloudfront-edge>" and we must trust
  // 2 hops for req.ip to be the real viewer (1 hop made req.ip the CloudFront
  // edge IP, which broke IP-keyed rate limiting). Locally/dev: 1 hop (Vite proxy).
  app.set(
    "trust proxy",
    Number(process.env.TRUST_PROXY_HOPS ?? (isProduction ? 2 : 1))
  );

  // Correlation id on every request (first, so all downstream logs/errors carry it)
  app.use(requestId);
  app.use(studentSignInDiagnostics);

  // Security headers
  app.use(
    helmet({
      // This process serves JSON rather than application documents. A strict
      // non-document CSP prevents an accidentally rendered error or proxy
      // response from becoming an executable origin.
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      hsts: isProduction
        ? { maxAge: 31536000, includeSubDomains: true, preload: false }
        : false,
      referrerPolicy: { policy: "no-referrer" },
      xFrameOptions: { action: "deny" },
      crossOriginEmbedderPolicy: false, // Allow loading cross-origin resources
    })
  );
  app.use((req, res, next) => {
    res.setHeader(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
    );
    if (isSensitiveNoStorePath(req.path)) {
      res.setHeader("Cache-Control", "no-store");
    }
    next();
  });

  // CORS — allow all configured frontend origins + Capacitor native origins
  const allowlist = (process.env.CORS_ALLOWLIST || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  // Fail fast BEFORE the always-allowed Capacitor origins are added — otherwise
  // the allowlist is never empty and a prod boot without CORS_ALLOWLIST would
  // silently come up with only localhost origins (breaking the real frontend).
  if (isProduction && allowlist.length === 0) {
    throw new Error(
      "FATAL: CORS_ALLOWLIST must be set in production. " +
        "Provide a comma-separated list of allowed origins."
    );
  }

  // Capacitor native app origins (always allowed). Android WebView origin is
  // https://localhost (androidScheme: 'https' in both capacitor configs);
  // capacitor://localhost covers a future iOS build. Plain http://localhost is
  // not used by any client and stays out of the prod allowlist.
  const capacitorOrigins = ["capacitor://localhost", "https://localhost"];
  for (const origin of capacitorOrigins) {
    if (!allowlist.includes(origin)) allowlist.push(origin);
  }

  app.use(
    cors({
      origin: allowlist.length > 0 ? allowlist : true,
      credentials: true,
    })
  );

  app.use(beginClasspilotUsageIngress());
  app.use(cookieParser());

  // Container liveness. Keep this intentionally small and bounded so
  // container replacement does not depend on web sessions or rich probes.
  app.get("/livez", async (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  // ALB readiness is a cached, task-local decision: no sessions, queries or
  // sensitive diagnostics. The route itself never starts a database probe.
  app.get("/readyz", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const { ready } = apiPoolReadiness.status();
    res.status(ready ? 200 : 503).json({ status: ready ? "ok" : "unavailable" });
  });

  // Public health stays cheap for external uptime checks. Detailed operational
  // probes are available only when the caller presents HEALTH_TOKEN.
  app.get("/health", async (req, res) => {
    const expected = process.env.HEALTH_TOKEN;
    const provided = req.get("x-health-token") ?? req.query.token;
    const detailed =
      Boolean(expected) &&
      typeof provided === "string" &&
      safeCompare(provided, expected!);
    if (!detailed) {
      return res.status(200).json({ status: "ok" });
    }

    const snapshot = await buildMonitoringHealthSnapshot({ probeAggregation: detailed });

    const status = snapshot.coreOk && snapshot.alerting.ok ? "ok" : "degraded";
    res.status(snapshot.coreOk ? 200 : 503).json({ status, checks: snapshot.checks });
  });

  // CloudFront → ALB uses HTTP ("http-only" origin protocol), so the ALB sets
  // X-Forwarded-Proto: http. But the viewer → CloudFront link is always HTTPS
  // (ViewerProtocolPolicy: redirect-to-https). Override so express-session
  // correctly marks cookies as secure.
  if (isProduction) {
    app.use((req, _res, next) => {
      req.headers["x-forwarded-proto"] = "https";
      next();
    });
  }

  // Session secret: require in production, random fallback for dev
  if (isProduction && !process.env.SESSION_SECRET) {
    throw new Error(
      "FATAL: SESSION_SECRET environment variable is required in production"
    );
  }
  const sessionSecret =
    process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");

  const webSession = session({
    store: new PgStore({
      pool: sessionPool as any,
      tableName: "session",
      createTableIfMissing: false,
      // sessionIdleTimeout performs one bounded save per minute. Avoid a
      // second write for every 5s/30s dashboard poll while still preserving
      // rolling expiry with at most one minute of skew.
      disableTouch: true,
    }),
    name: sessionCookieName(),
    secret: sessionSecret,
    rolling: true,
    resave: false,
    saveUninitialized: false,
    cookie: sessionCookieOptions(),
  });

  // Session (connect-pg-simple stores sessions in the "session" table).
  // ClassPilot extension/device endpoints authenticate with device JWTs and do
  // not need web sessions. Bypassing the session store here keeps high-frequency
  // screenshot/device traffic from consuming Postgres pool connections before
  // the request reaches device auth.
  app.use(guardClasspilotUsageIngressMiddleware((req, res, next) => {
    if (skipsWebSession(req)) {
      return next();
    }
    return webSession(req, res, next);
  }));

  // A session-store continuation can arrive after dashboard cancellation. Do
  // not hand a disconnected IncomingMessage to raw-body or later middleware.
  app.use(guardRequestTransportBeforeBody);

  // Browser runtime telemetry is intentionally narrow, CSRF-exempt, and capped
  // before the general 1mb JSON parser. It may use session cookies for optional
  // correlation, but it never trusts client-provided identity fields.
  app.use("/api/monitoring", monitoringRoutes);

  // Authenticate Windows screenshot headers before any JSON buffering. Its raw
  // parser marks the body consumed; all other paths retain the Stripe raw body.
  app.use(createWindowsScreenshotAdmission({authenticate:async token=>{
    await withWindowsBrowser(token,undefined,async()=>undefined);
  }}));

  // Capture raw body for Stripe webhooks
  app.use(
    guardClasspilotUsageIngressMiddleware(express.json({
      limit: "1mb",
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    }))
  );
  app.use(guardClasspilotUsageIngressMiddleware(express.urlencoded({ extended: true, limit: "1mb" })));

  // Global API rate limit (Redis-backed, falls back to in-memory). The old
  // "CloudFront masks client IPs" false-429 problem is fixed by trust proxy = 2
  // above, so req.ip is the real viewer again.
  app.use("/api", guardClasspilotUsageIngressMiddleware(trackUsageCapacityMiddleware("api_limiter", apiLimiter)));

  // Client config for Chrome extension (public, no auth)
  app.get("/client-config.json", (_req, res) => {
    res.json({
      baseUrl: process.env.PUBLIC_BASE_URL || "http://localhost:4000",
      wsAvailable: true,
    });
  });
  app.get("/api/client-config", (_req, res) => {
    res.json({
      baseUrl: process.env.PUBLIC_BASE_URL || "http://localhost:4000",
      wsAvailable: true,
    });
  });

  // Enforce tighter idle timeout for elevated roles (admin/super_admin)
  app.use("/api", guardClasspilotUsageIngressMiddleware(sessionIdleTimeout));

  // CSRF protection on cookie-authenticated state-changing requests
  // (JWT bearer requests skip this — they have no CSRF vector)
  app.use("/api", guardClasspilotUsageIngressMiddleware(csrfProtection));

  // Routes
  app.use("/api", routes);
  // The global body parser/session middleware can fail before the private router handles the request.
  app.use("/api/mydesk", myDeskUpstreamErrorBoundary);
  app.use("/api/classpilot/discipline-records", myDeskUpstreamErrorBoundary);
  app.use("/api/classpilot/student-information", myDeskUpstreamErrorBoundary);

  // JSON 404 for unknown API routes — otherwise Express emits an HTML
  // "Cannot GET" page, which CloudFront used to mask as 200 + SPA shell.
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Error handler (must be last)
  app.use(errorHandler);

  return app;
}
