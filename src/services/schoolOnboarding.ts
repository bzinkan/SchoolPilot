import { randomBytes } from "node:crypto";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import db from "../db.js";
import { runWithTenantContext } from "../middleware/tenantContext.js";
import { schoolInquiries, settings } from "../schema/shared.js";
import { productLicenses, schools, schoolMemberships, users } from "../schema/core.js";
import { createSchoolWithDomainGuard, invalidateClasspilotPassiveAuthorization } from "./storage.js";
import { createStaffIdentityForSchool } from "./staffIdentity.js";
import {
  eligibleProducts,
  onboardingError,
  recordActivation,
  releaseReady,
  type OnboardingState,
} from "./onboardingPolicy.js";
export { onboardingError, type OnboardingState } from "./onboardingPolicy.js";

export type OnboardingTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export function inquiryFields(s: OnboardingState) {
  return {
    schoolName: s.schoolName,
    domain: s.domain,
    contactName: s.contactName,
    contactEmail: s.contactEmail,
    adminItEmail: s.contactEmail,
    billingEmail: s.billingEmail,
    estimatedStudents: String(s.quote.studentCount),
    interestedProducts: s.quote.products.join(","),
    schoolId: s.schoolId,
    onboarding: s,
  };
}

// Reuse the domain guard and staff-identity checks inside this transaction.
// If either fails, the school, membership and owner decision roll back together.
export async function provision(s: OnboardingState, tx: OnboardingTx, actor: string, shared: boolean) {
  if (s.schoolId || !s.emailVerified || !s.verified || s.decision !== "approved")
    onboardingError(409, "Check the application before provisioning.");
  // Acquire both domain locks in a stable order to handle district aliases.
  for (const domain of [...new Set([s.domain, s.studentDomain])].sort()) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${"school-domain:" + domain},0::bigint))`,
    );
  }
  if (!shared) {
    const conflicts = await tx.execute(sql`
      SELECT 1 FROM schools existing
      LEFT JOIN school_inquiries i ON i.school_id=existing.id AND i.onboarding IS NOT NULL
      WHERE existing.deleted_at IS NULL AND
       (existing.domain = ${s.studentDomain} OR i.onboarding->>'studentDomain' IN (${s.domain}, ${s.studentDomain}))
      LIMIT 1`);
    if (conflicts.rows.length)
      onboardingError(409, "Verify the campus and confirm the shared school domain before approval.");
  }
  const database = tx as unknown as typeof db;
  const { school } = await createSchoolWithDomainGuard(
    {
      name: s.schoolName,
      domain: s.domain,
      billingEmail: s.billingEmail,
      maxLicenses: s.quote.studentCount,
      maxStudents: s.quote.studentCount,
      planStatus: "pending",
      status: "active",
    },
    { acknowledgeExistingDomain: shared },
    database,
  );
  const [firstName, ...rest] = s.contactName.split(/\s+/);
  const identity = await createStaffIdentityForSchool({
    database,
    schoolId: school.id,
    role: "admin",
    firstName,
    lastName: rest.join(" "),
    email: s.contactEmail,
    allowGlobalIdentityAttachment: true,
    audit: { userId: actor, userRole: "super_admin", source: "super_admin.onboarding.approve" },
  });
  await tx.insert(settings).values({
    schoolId: school.id,
    schoolName: s.schoolName,
    wsSharedKey: randomBytes(32).toString("hex"),
    enrollmentKey: randomBytes(32).toString("hex"),
    enrollmentKeyRequired: true,
    autoEnrollStudents: false,
    enableTrackingHours: true,
    afterHoursMode: "off",
  });
  s.schoolId = school.id;
  s.adminId = identity.user.id;
  s.needsPassword = identity.createdUser;
}

async function activate(s: OnboardingState, tx: OnboardingTx) {
  if (
    process.env.SCHOOLPILOT_ONBOARDING_ENABLED !== "true" ||
    !s.schoolId ||
    s.decision !== "approved" ||
    !(s.paidAt || s.poAcceptedAt)
  )
    return false;
  if (s.quote.products.every((product) => s.activated[product])) return false;
  const [school] = await tx.select().from(schools).where(eq(schools.id, s.schoolId)).for("update");
  const now = new Date();
  if (
    !school ||
    school.deletedAt ||
    school.disabledAt ||
    !school.isActive ||
    school.status !== "active" ||
    school.planStatus === "canceled" ||
    school.domain !== s.domain ||
    (school.activeUntil && school.activeUntil <= now) ||
    (s.renewalAt && new Date(s.renewalAt) <= now)
  )
    return false;
  // A webhook may settle an invoice even if its original IT contact lost access.
  // Preserve the payment and hold new products until an authorized admin is in place.
  if (!(await currentAdmin(s, tx))) return false;
  const { refreshSetup } = await import("./onboardingSetup.js");
  await refreshSetup(s, tx);
  if (s.ready.CLASSPILOT && !s.activated.CLASSPILOT) {
    // Resolve shared district addresses against sibling rosters without exposing
    // any other school's identity, roster or records to the applicant.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${"school-domain:" + s.studentDomain},0::bigint))`,
    );
    const overlap = await runWithTenantContext({ isSuper: true }, () =>
      db.execute(sql`
      SELECT 1 FROM schools sibling
      LEFT JOIN school_inquiries app ON app.school_id=sibling.id AND app.onboarding IS NOT NULL
      LEFT JOIN settings config ON config.school_id=sibling.id
      WHERE sibling.id<>${s.schoolId} AND sibling.deleted_at IS NULL
        AND ((app.onboarding->>'studentDomain'=${s.studentDomain}
              AND app.onboarding->'activated'->>'CLASSPILOT' IS NOT NULL)
          OR (app.onboarding IS NULL AND sibling.domain=${s.studentDomain}))
        AND (config.auto_enroll_students OR EXISTS (
          SELECT FROM students a JOIN students b ON a.email_lc=b.email_lc
          WHERE a.school_id=${s.schoolId} AND a.status='active'
            AND b.school_id=sibling.id AND b.status='active'
        ))
      LIMIT 1`),
    );
    if (overlap.rows.length) {
      s.ready.CLASSPILOT = false;
      s.setup.domainConflict =
        "This domain has overlapping rosters or automatic enrollment at another campus. Resolve enrollment with your district, then recheck.";
    } else delete s.setup.domainConflict;
  }
  const opening = eligibleProducts(s);
  if (!opening.length) return false;
  for (const product of opening) {
    recordActivation(s, product, now);
    // A pre-existing license is a conflict, never silently reactivate it.
    await tx.insert(productLicenses).values({
      schoolId: s.schoolId,
      product,
      status: "active",
      activatedAt: now,
      expiresAt: new Date(s.renewalAt!),
    });
  }
  await tx
    .update(schools)
    .set({
      activeUntil: new Date(s.renewalAt!),
      planStatus: "active",
      planTier: ["basic", "pro", "enterprise"][s.quote.products.length - 1],
      updatedAt: now,
    })
    .where(eq(schools.id, s.schoolId));
  return true;
}

type Change<T> = (s: OnboardingState, tx: OnboardingTx) => Promise<T>;
export async function changeApplication<T>(
  id: string,
  work: Change<T>,
  owner = false,
  expectedSchool?: string,
  evaluate = false,
): Promise<T> {
  const [ref] = await db
    .select({ schoolId: schoolInquiries.schoolId })
    .from(schoolInquiries)
    .where(and(eq(schoolInquiries.id, id), isNotNull(schoolInquiries.onboarding)));
  if (!ref || (expectedSchool && ref.schoolId !== expectedSchool))
    onboardingError(401, "Request a new access link.");
  const update = () =>
    db.transaction(async (tx) => {
      const [row] = await tx.select().from(schoolInquiries).where(eq(schoolInquiries.id, id)).for("update");
      const s = row?.onboarding;
      if (!s || s.id !== id || s.schoolId !== row.schoolId || ref.schoolId !== row.schoolId)
        onboardingError(409, "Application changed. Please reload.");
      const value = await work(s, tx);
      const opened = evaluate && (await activate(s, tx));
      await tx
        .update(schoolInquiries)
        .set({
          ...inquiryFields(s),
          ...(s.schoolId && !ref.schoolId
            ? { status: "converted", processedAt: new Date(), processedBy: s.decisions.at(-1)?.actor }
            : {}),
        })
        .where(eq(schoolInquiries.id, id));
      return { value, opened };
    });
  // Super scope is only used by the already authenticated owner review.
  const result = owner
    ? await runWithTenantContext({ isSuper: true }, update)
    : ref.schoolId
      ? await runWithTenantContext({ schoolId: ref.schoolId }, update)
      : await update();
  if (result.opened && ref.schoolId) await invalidateClasspilotPassiveAuthorization(ref.schoolId);
  return result.value;
}

export async function mutateOnboardingBySchool<T>(
  schoolId: string,
  work: Change<T>,
  evaluate = true,
): Promise<T | undefined> {
  const [row] = await db
    .select({ id: schoolInquiries.id })
    .from(schoolInquiries)
    .where(and(eq(schoolInquiries.schoolId, schoolId), isNotNull(schoolInquiries.onboarding)));
  if (!row) return undefined;
  return changeApplication(row.id, work, false, schoolId, evaluate);
}

export async function onboardingManagedSchool(id: string) {
  const [row] = await db
    .select({ id: schoolInquiries.id })
    .from(schoolInquiries)
    .where(and(eq(schoolInquiries.schoolId, id), isNotNull(schoolInquiries.onboarding)));
  return !!row;
}

async function currentAdmin(s: OnboardingState, tx: OnboardingTx) {
  if (s.decision !== "approved" || !s.schoolId || !s.verified || !s.emailVerified || !s.adminId)
    return false;
  const [admin] = await tx
    .select({ id: schoolMemberships.id })
    .from(schoolMemberships)
    .innerJoin(schools, eq(schools.id, schoolMemberships.schoolId))
    .innerJoin(users, eq(users.id, schoolMemberships.userId))
    .where(
      and(
        eq(schoolMemberships.userId, s.adminId),
        eq(schoolMemberships.schoolId, s.schoolId),
        eq(schoolMemberships.status, "active"),
        eq(schoolMemberships.role, "admin"),
        eq(schools.domain, s.domain),
        isNull(schools.deletedAt),
        isNull(schools.disabledAt),
        sql`lower(btrim(${users.email}))=${s.contactEmail}`,
        eq(schools.isActive, true),
        eq(schools.status, "active"),
      ),
    )
    .for("share", { of: [schoolMemberships, users] });
  return !!admin;
}

export async function requireCurrentAdmin(s: OnboardingState, tx: OnboardingTx) {
  if (!(await currentAdmin(s, tx)))
    onboardingError(403, "This action requires owner approval and an active IT administrator.");
}

// Release readiness is deployment configuration. Recheck held applications on
// rollout, using the same row lock and evidence checks as a purchase or setup.
export async function retryReadyApplications() {
  const released = releaseReady();
  if (!released.length || process.env.SCHOOLPILOT_ONBOARDING_ENABLED !== "true") return;
  const waiting = await db
    .select({ schoolId: schoolInquiries.schoolId })
    .from(schoolInquiries)
    .where(
      and(
        isNotNull(schoolInquiries.schoolId),
        isNotNull(schoolInquiries.onboarding),
        sql`${schoolInquiries.onboarding}->>'decision' = 'approved'
        AND COALESCE(${schoolInquiries.onboarding}->>'paidAt',${schoolInquiries.onboarding}->>'poAcceptedAt') IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM jsonb_each_text(${schoolInquiries.onboarding}->'ready') flags
          WHERE flags.value='true' AND (${schoolInquiries.onboarding}->'activated'->>flags.key) IS NULL
          AND flags.key IN (SELECT jsonb_array_elements_text(${JSON.stringify(released)}::jsonb))
        )`,
      ),
    );
  for (const row of waiting) {
    try {
      await mutateOnboardingBySchool(row.schoolId!, async (s, tx) => {
        await requireCurrentAdmin(s, tx);
      });
    } catch {
      // One suspended school must not prevent other schools from being retried.
      console.warn(JSON.stringify({ event: "onboarding.recheck_deferred" }));
    }
  }
}

// Only a newly provisioned, single-school administrator may choose a first
// password through an approval link. Never use onboarding as password reset.
export async function setFirstPassword(s: OnboardingState, tx: OnboardingTx, value: unknown) {
  if (!s.needsPassword || !s.adminId || !s.schoolId)
    onboardingError(409, "Use your existing SchoolPilot sign-in.");
  if (
    typeof value !== "string" ||
    value.length < 12 ||
    value.length > 64 ||
    Buffer.byteLength(value) > 72 ||
    !/[a-z]/.test(value) ||
    !/[A-Z]/.test(value) ||
    !/[0-9]/.test(value)
  )
    onboardingError(400, "Choose 12–64 characters with a lowercase letter, uppercase letter and number.");
  const { hashPassword } = await import("../util/password.js");
  const password = await hashPassword(value);
  const [updated] = await tx
    .update(users)
    .set({ password, authVersion: sql`${users.authVersion}+1`, updatedAt: new Date() })
    .where(
      and(
        eq(users.id, s.adminId),
        eq(users.isSuperAdmin, false),
        isNull(users.password),
        isNull(users.googleId),
        isNull(users.microsoftId),
        eq(users.authVersion, 1),
        sql`exists (select 1 from schools where id=${s.schoolId} and staff_password_login_enabled)`,
        sql`not exists (select 1 from school_memberships where user_id=${s.adminId} and school_id<>${s.schoolId})`,
      ),
    )
    .returning({ id: users.id });
  if (!updated) onboardingError(409, "This account already has a sign-in method or is managed centrally.");
  s.needsPassword = false;
  s.accessHashes = s.accessHashes.filter((grant) => grant.role !== "applicant");
}
