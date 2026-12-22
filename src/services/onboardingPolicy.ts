import { createHash, randomBytes, randomUUID } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { z } from "zod";
import { calculateInvoice, type ProductKey } from "../config/pricing.js";

export class OnboardingError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export function onboardingError(status: number, message: string): never {
  throw new OnboardingError(status, message);
}

export const products: ProductKey[] = ["CLASSPILOT", "PASSPILOT", "GOPILOT"];
const domain = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);
const email = z.string().trim().toLowerCase().max(253).email();
const name = z
  .string()
  .trim()
  .min(1)
  .max(150)
  .regex(/^[^\r\n<>]+$/);
const application = z
  .object({
    schoolName: name,
    contactName: name,
    contactEmail: email,
    billingEmail: email,
    domain,
    studentDomain: domain,
    proof: z.string().trim().max(1500).default(""),
    studentCount: z.number().int().min(1).max(100000),
    products: z
      .array(z.enum(["CLASSPILOT", "PASSPILOT", "GOPILOT"]))
      .min(1)
      .max(3),
  })
  .refine(
    (a) =>
      a.contactEmail.endsWith("@" + a.domain) &&
      a.billingEmail.endsWith("@" + a.domain) &&
      new Set(a.products).size === a.products.length,
  );
type Application = z.infer<typeof application>;
export function readApplication(body: unknown): Application {
  const result = application.safeParse(body);
  if (!result.success)
    onboardingError(
      400,
      "Check your school domains, IT and billing emails, student count and product selection.",
    );
  return result.data;
}
function quote(form: Application) {
  const { totalCents, adjustmentItems } = calculateInvoice(form.products, form.studentCount);
  return {
    version: randomUUID() as string,
    products: form.products,
    studentCount: form.studentCount,
    currency: "usd",
    totalCents,
    adjustmentItems,
  };
}
type Decision = "pending" | "information" | "declined" | "approved";
type Access = "buyer" | "applicant";
export interface OnboardingState extends Omit<Application, "products" | "studentCount"> {
  id: string;
  schoolId: string | null;
  adminId?: string;
  needsPassword?: boolean;
  quote: ReturnType<typeof quote>;
  challenge: string;
  emailVerified: boolean;
  verified: boolean;
  decision: Decision;
  message: string;
  revisions: (Application & { at: string; version: string; unconfirmed?: boolean })[];
  decisions: {
    decision: Decision;
    at: string;
    actor: string;
    version: string;
    message: string;
    evidence: string;
  }[];
  accessHashes: { role: Access; digest: string; expires: number }[];
  setup: Record<string, unknown>;
  setupPrivate?: Record<string, unknown>;
  ready: Partial<Record<ProductKey, boolean>>;
  activated: Partial<Record<ProductKey, string>>;
  invoiceUrl?: string;
  invoiceId?: string;
  invoiceQuoteVersion?: string;
  stripeCustomerId?: string;
  poRef?: string;
  poAcceptedAt?: string;
  paidAt?: string;
  termStart?: string;
  renewalAt?: string;
  renewalInvoiceId?: string;
  lastRenewalInvoiceId?: string;
  lastRenewalFor?: string;
}
export function newApplication(form: Application): OnboardingState {
  const { products: selection, studentCount, ...info } = form;
  const saved = quote(form);
  return {
    ...info,
    id: randomUUID(),
    schoolId: null,
    quote: saved,
    challenge: "schoolpilot=" + randomBytes(24).toString("hex"),
    emailVerified: false,
    verified: false,
    decision: "pending",
    message: "",
    revisions: [
      { ...info, products: selection, studentCount, at: new Date().toISOString(), version: saved.version },
    ],
    decisions: [],
    accessHashes: [],
    setup: {},
    ready: {},
    activated: {},
  };
}
export function amendApplication(s: OnboardingState, form: Application) {
  if (
    s.contactEmail !== form.contactEmail ||
    s.schoolId ||
    !["pending", "information"].includes(s.decision)
  )
    onboardingError(409, "This application can no longer be edited.");
  const next = newApplication(form);
  const same = s.domain === form.domain && s.studentDomain === form.studentDomain;
  Object.assign(s, next, {
    id: s.id,
    decisions: s.decisions,
    revisions: [...s.revisions, ...next.revisions],
    emailVerified: s.emailVerified,
    verified: same && s.verified,
    challenge: same ? s.challenge : next.challenge,
  });
}
export function isOwner(
  user: { id: string; isSuperAdmin?: boolean | null } | null | undefined,
  impersonating: boolean,
  ownerId?: string,
) {
  return !!ownerId && !impersonating && user?.isSuperAdmin === true && user.id === ownerId;
}
const decisionForm = z.object({
  version: z.string(),
  decision: z.enum(["approved", "information", "declined"]),
  message: z.string().trim().max(1500).default(""),
  evidence: z.string().trim().max(1500).default(""),
  acknowledgeExistingDomain: z.boolean().default(false),
});
export function review(s: OnboardingState, actor: string, body: unknown) {
  const parsed = decisionForm.safeParse(body);
  if (!parsed.success) onboardingError(400, "Invalid decision.");
  const d = parsed.data;
  if (s.quote.version !== d.version) onboardingError(409, "Review the latest quote before deciding.");
  if (s.decision === "approved" || s.decision === "declined")
    onboardingError(409, "This decision is final.");
  if (d.decision === "approved") {
    if (!s.emailVerified || !d.evidence)
      onboardingError(
        409,
        "Verify the IT contact and record independent evidence of school and purchasing authority.",
      );
    s.verified = true;
  } else if (!d.message) onboardingError(400, "Provide a reason for this decision.");
  s.decision = d.decision;
  s.message = d.message;
  s.decisions.push({
    actor,
    at: new Date().toISOString(),
    version: d.version,
    decision: d.decision,
    message: d.message,
    evidence: d.evidence,
  });
  return d;
}
export async function matchProof(
  s: OnboardingState,
  lookup: (host: string) => Promise<string[][]> = resolveTxt,
) {
  const verified = await Promise.all(
    [...new Set([s.domain, s.studentDomain])].map(async (host) => {
      try {
        return (await lookup("_schoolpilot." + host)).some((record) => record.join("") === s.challenge);
      } catch {
        return false;
      }
    }),
  );
  return verified.every(Boolean);
}

const digest = (token: string) => createHash("sha256").update(token).digest("hex");
export function issueAccess(s: OnboardingState, role: Access, now = Date.now()) {
  const token = [s.id, role, randomBytes(32).toString("base64url")].join(".");
  s.accessHashes = s.accessHashes.filter((g) => g.expires > now).slice(-15);
  s.accessHashes.push({
    role,
    digest: digest(token),
    expires: now + (role === "buyer" ? 1800000 : 86400000),
  });
  return token;
}
export function checkAccess(s: OnboardingState, token: string, now = Date.now()): Access {
  const grant = s.accessHashes.find((g) => g.expires > now && g.digest === digest(token));
  if (!grant || !token.startsWith(s.id + "." + grant.role + "."))
    onboardingError(401, "Request a new access link.");
  return grant.role;
}
export function releaseReady() {
  const allowed = (process.env.SCHOOLPILOT_ONBOARDING_RELEASED_PRODUCTS ?? "")
    .split(",")
    .map((p) => p.trim());
  return products.filter((p) => allowed.includes(p));
}
export function publicApplication(s: OnboardingState, role: Access | "owner") {
  const {
    id,
    schoolId,
    schoolName,
    domain,
    studentDomain,
    contactName,
    contactEmail,
    billingEmail,
    quote,
    verified,
    emailVerified,
    decision,
    message,
    invoiceUrl,
    poRef,
    poAcceptedAt,
    paidAt,
    termStart,
    renewalAt,
    activated,
    ready,
  } = s;
  const purchase = {
    id,
    role,
    schoolName,
    billingEmail,
    quote,
    decision,
    invoiceUrl,
    poRef,
    poAcceptedAt,
    paidAt,
    termStart,
    renewalAt,
  };
  if (role === "buyer") return purchase;
  return {
    ...purchase,
    schoolId,
    domain,
    studentDomain,
    contactName,
    contactEmail,
    verified,
    emailVerified,
    message,
    setup: s.setup,
    releaseReady: releaseReady(),
    ready,
    activated,
    challenge: s.challenge,
    proof: s.proof,
    needsPassword: s.needsPassword === true,
    ...(role === "owner" ? { revisions: s.revisions, decisions: s.decisions } : {}),
  };
}
export function eligibleProducts(s: OnboardingState, released: ProductKey[] = releaseReady()) {
  if (
    !s.schoolId ||
    !s.verified ||
    !s.emailVerified ||
    s.decision !== "approved" ||
    !(s.poAcceptedAt || s.paidAt)
  )
    return [];
  return s.quote.products.filter((p) => !s.activated[p] && s.ready[p] && released.includes(p));
}
export function recordActivation(s: OnboardingState, product: ProductKey, now: Date) {
  if (s.activated[product]) return;
  const at = now.toISOString();
  if (!s.termStart) {
    const anniversary = new Date(now);
    anniversary.setUTCFullYear(now.getUTCFullYear() + 1);
    if (anniversary.getUTCMonth() !== now.getUTCMonth()) anniversary.setUTCDate(0);
    s.termStart = at;
    s.renewalAt = anniversary.toISOString();
  }
  s.activated[product] = at;
}
