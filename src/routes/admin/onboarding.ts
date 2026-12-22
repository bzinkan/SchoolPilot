import { Router, type Request, type Response, type NextFunction } from "express";
import rateLimit from "express-rate-limit";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import db from "../../db.js";
import { schoolInquiries as inquiries } from "../../schema/shared.js";
import { authenticate } from "../../middleware/authenticate.js";
import { sendEmail } from "../../services/email.js";
import {
  changeApplication,
  inquiryFields,
  provision,
  requireCurrentAdmin,
  setFirstPassword,
} from "../../services/schoolOnboarding.js";
import {
  amendApplication,
  checkAccess,
  isOwner,
  issueAccess,
  matchProof,
  newApplication,
  onboardingError,
  OnboardingError,
  publicApplication,
  readApplication,
  review,
  type OnboardingState,
} from "../../services/onboardingPolicy.js";

const router = Router();
const limited = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Try again in a few minutes." },
});
const enabled = () =>
  process.env.SCHOOLPILOT_ONBOARDING_ENABLED === "true" &&
  !!process.env.SCHOOLPILOT_ONBOARDING_OWNER_ID &&
  !!site();
function site() {
  try {
    const url = new URL(process.env.PUBLIC_BASE_URL ?? "");
    if (
      url.protocol === "https:" ||
      (process.env.NODE_ENV !== "production" && ["localhost", "127.0.0.1"].includes(url.hostname))
    )
      return url.origin;
  } catch {
    /* missing configuration keeps new admissions closed */
  }
  return null;
}
function launchLink(s: OnboardingState, role: "applicant" | "buyer") {
  const token = issueAccess(s, role);
  return {
    to: role === "buyer" ? s.billingEmail : s.contactEmail,
    disableClickTracking: true,
    subject:
      role === "buyer" ? "Confirm a SchoolPilot purchase order" : "Continue your SchoolPilot application",
    text:
      "Open this private link to review the details for " +
      s.schoolName +
      ". Do not forward this link. If you did not request it, ignore this message.\n\n" +
      site() +
      "/onboarding#token=" +
      token +
      "\n\nThis link expires in " +
      (role === "buyer" ? "30 minutes." : "24 hours."),
  };
}
function notifyOwner(s: OnboardingState) {
  return sendEmail({
    to: process.env.ADMIN_EMAIL || "bzinkan@school-pilot.net",
    subject: "SchoolPilot application ready for review",
    text:
      "Open Super Admin Inquiries to review " +
      s.schoolName +
      " and verify its IT and purchasing contacts.",
  });
}
function bearer(req: Request) {
  const [scheme, token] = String(req.headers.authorization ?? "").split(" ");
  if (scheme !== "Bearer" || !token || !/^[a-f0-9-]{36}\.(applicant|buyer)\.[\w-]{43}$/.test(token))
    onboardingError(401, "Request a new access link.");
  return { id: token.split(".")[0]!, token };
}
router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
router.get("/config", (_req, res) => {
  res.json({ enabled: enabled() });
});
router.post("/applications", limited, async (req, res, next) => {
  try {
    if (!enabled()) onboardingError(503, "Applications are paused.");
    const form = readApplication(req.body);
    const mail = await db.transaction(async (tx) => {
      const key = [form.domain, form.schoolName.toLowerCase(), form.contactEmail].join(":");
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key},0::bigint))`);
      const [found] = await tx
        .select()
        .from(inquiries)
        .where(
          and(
            isNotNull(inquiries.onboarding),
            eq(inquiries.domain, form.domain),
            eq(inquiries.contactEmail, form.contactEmail),
            sql`lower(${inquiries.schoolName})=${form.schoolName.toLowerCase()}`,
          ),
        )
        .for("update");
      const state = found?.onboarding ?? newApplication(form);
      if (found) {
        if (state.emailVerified || state.schoolId || state.decision !== "pending") {
          // Public submissions may retain proposed details but cannot replace verified terms.
          const submitted = newApplication(form).revisions[0]!;
          state.revisions.push({ ...submitted, unconfirmed: true });
        } else amendApplication(state, form);
      }
      const link = launchLink(state, "applicant");
      if (found) await tx.update(inquiries).set(inquiryFields(state)).where(eq(inquiries.id, found.id));
      else await tx.insert(inquiries).values({ id: state.id, ...inquiryFields(state) });
      return link;
    });
    await Promise.allSettled([sendEmail(mail)]);
    res.status(201).json({ success: true });
  } catch (e) {
    next(e);
  }
});
router.post("/resume", limited, async (req, res, next) => {
  try {
    const email = String(req.body?.contactEmail ?? "")
      .trim()
      .toLowerCase();
    if (!site() || !email || email.length > 253) onboardingError(400, "Enter your IT contact email.");
    const rows = await db
      .select({ id: inquiries.id })
      .from(inquiries)
      .where(and(eq(inquiries.contactEmail, email), isNotNull(inquiries.onboarding)))
      .orderBy(desc(inquiries.createdAt))
      .limit(20);
    // Return the same result whether or not there is an application for this address.
    await Promise.allSettled(
      rows.map(async (row) => {
        const link = await changeApplication(row.id, async (s) => launchLink(s, "applicant"));
        await sendEmail(link);
      }),
    );
    res.json({ success: true });
  } catch (e) {
    next(e);
  }
});

router.post("/review/:id", authenticate, async (req, res, next) => {
  try {
    if (!isOwner(req.authUser, !!req.session?.impersonating, process.env.SCHOOLPILOT_ONBOARDING_OWNER_ID))
      onboardingError(403, "Only the SchoolPilot owner may decide applications.");
    const actor = req.authUser!.id;
    const mail = await changeApplication(
      String(req.params.id),
      async (s, tx) => {
        if (s.decision !== "approved") {
          const d = review(s, actor, req.body);
          if (d.decision === "approved") {
            if (!enabled()) onboardingError(503, "New school approvals are paused.");
            await provision(s, tx, actor, d.acknowledgeExistingDomain);
          }
        } else if (req.body?.decision !== "approved" || s.quote.version !== req.body?.version)
          onboardingError(409, "This school was already approved.");
        else return null;
        const link = launchLink(s, "applicant");
        link.text = "Application decision: " + s.decision + ".\n" + s.message + "\n\n" + link.text;
        return link;
      },
      true,
    );
    if (mail) await Promise.allSettled([sendEmail(mail)]);
    res.json({ success: true });
  } catch (e) {
    next(e);
  }
});

router.get("/application", async (req, res, next) => {
  try {
    const { id, token } = bearer(req);
    const [row] = await db.select().from(inquiries).where(eq(inquiries.id, id));
    const s = row?.onboarding;
    if (!s || s.id !== id || s.schoolId !== row.schoolId)
      onboardingError(401, "Request a new access link.");
    const role = checkAccess(s, token);
    const view = s.schoolId
      ? await changeApplication(
          id,
          async (state, tx) => {
            const verifiedRole = checkAccess(state, token);
            await requireCurrentAdmin(state, tx);
            return publicApplication(state, verifiedRole);
          },
          false,
          s.schoolId,
        )
      : publicApplication(s, role);
    res.json(view);
  } catch (e) {
    next(e);
  }
});

router.post("/verify", limited, async (req, res, next) => {
  try {
    const { id, token } = bearer(req);
    const [row] = await db.select().from(inquiries).where(eq(inquiries.id, id));
    const snapshot = row?.onboarding;
    if (!snapshot || checkAccess(snapshot, token) !== "applicant")
      onboardingError(403, "Applicant access required.");
    const verified = await matchProof(snapshot);
    const notify = await changeApplication(id, async (s) => {
      if (checkAccess(s, token) !== "applicant" || snapshot.quote.version !== s.quote.version)
        onboardingError(409, "Request a new access link.");
      const changed = !s.emailVerified || (verified && !s.verified);
      s.emailVerified = true;
      s.verified ||= verified;
      return changed ? s : null;
    });
    if (notify) await Promise.allSettled([notifyOwner(notify)]);
    res.json({ success: true, verified });
  } catch (e) {
    next(e);
  }
});
router.post("/revise", limited, async (req, res, next) => {
  try {
    const { id, token } = bearer(req);
    const result = await changeApplication(id, async (s) => {
      if (checkAccess(s, token) !== "applicant") onboardingError(403, "Applicant access required.");
      amendApplication(s, readApplication(req.body));
      return { s, token: issueAccess(s, "applicant") };
    });
    if (result.s.emailVerified) await Promise.allSettled([notifyOwner(result.s)]);
    res.json({ success: true, token: result.token });
  } catch (e) {
    next(e);
  }
});
router.post(
  ["/invoice", "/buyer", "/po", "/setup", "/setup/policy", "/setup/classroom", "/password"],
  async (req, res, next) => {
    try {
      const { id, token } = bearer(req);
      const action = req.path.toLowerCase().replace(/\/$/, "");
      const result = await changeApplication(
        id,
        async (s, tx) => {
          const role = checkAccess(s, token);
          if (role !== (action === "/po" ? "buyer" : "applicant"))
            onboardingError(403, "This access link cannot perform that action.");
          await requireCurrentAdmin(s, tx);
          if (action === "/password") {
            await setFirstPassword(s, tx, req.body?.password);
            return { body: { success: true, token: issueAccess(s, "applicant") } };
          }
          if (action === "/setup/classroom") {
            const { configureClassroom } = await import("../../services/onboardingClassrooms.js");
            await configureClassroom(s, tx, req.body);
            return { body: { success: true } };
          }
          if (action === "/setup/policy") {
            const { setupPolicy } = await import("../../services/onboardingSetup.js");
            return { body: await setupPolicy(s, tx) };
          }
          if (action === "/setup") {
            const { applySetup } = await import("../../services/onboardingSetup.js");
            await applySetup(s, tx, req.body);
            return { body: { success: true } };
          }
          if (action === "/buyer") {
            if (s.paidAt || s.poAcceptedAt) onboardingError(409, "The purchase is already confirmed.");
            const last = s.accessHashes.filter((a) => a.role === "buyer").at(-1);
            if (last && last.expires > Date.now() + 1740000)
              onboardingError(429, "Allow a minute for the email to arrive.");
            return { mail: launchLink(s, "buyer"), body: { success: true } };
          }
          if (req.body?.version !== s.quote.version)
            onboardingError(409, "Refresh the quote before continuing.");
          const { acceptOnboardingPo, createOnboardingInvoice } = await import(
            "../../services/onboardingBilling.js"
          );
          if (action === "/po") {
            await acceptOnboardingPo(s, tx, req.body);
          } else {
            await createOnboardingInvoice(s, tx);
          }
          return { body: { success: true, invoiceUrl: s.invoiceUrl } };
        },
        false,
        undefined,
        action === "/setup" || action === "/setup/classroom" || action === "/po",
      );
      if (result.mail && !(await sendEmail(result.mail)))
        onboardingError(503, "Could not send the purchasing link. Try again shortly.");
      res.json(result.body);
    } catch (e) {
      next(e);
    }
  },
);
router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof OnboardingError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (
    err instanceof Error &&
    "expose" in err &&
    err.expose &&
    "status" in err &&
    typeof err.status === "number"
  ) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  next(err);
});
export default router;
