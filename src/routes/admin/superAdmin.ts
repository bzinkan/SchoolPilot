import { Router } from "express";
import { onboardingManagedSchool } from "../../services/schoolOnboarding.js";
import crypto from "crypto";
import { z } from "zod";
import { authenticate } from "../../middleware/authenticate.js";
import { bindTenantContext } from "../../middleware/tenantContext.js";
import {
  getAllSchools,
  getSchoolById,
  createSchoolWithDomainGuard,
  SchoolDomainInUseError,
  updateSchool,
  softDeleteSchool,
  getMembershipsBySchool,
  getStudentsBySchool,
  getStaffBySchool,
  getAllProductLicenses,
  getProductLicenses,
  createProductLicense,
  deleteProductLicenseForSchool,
  deleteMembershipForSchool,
  updateUser,
  getSettingsForSchool,
  upsertSettings,
  getSchoolCounts,
  getSchoolInquiries,
  getEmailDomain,
} from "../../services/storage.js";
import { hashPassword } from "../../util/password.js";
import { sendWelcomeEmail, sendTaxCertificateRequestEmail } from "../../services/email.js";
import { logAudit, logSystemAudit } from "../../services/audit.js";
import {
  createStaffIdentityForSchool,
  sendStaffIdentityError,
} from "../../services/staffIdentity.js";
import { countPreparedSeatInvoices, getSchoolSeats, listOrdersToConfirm, listSchoolSeats, type SchoolSeats } from "../../services/schoolSeats.js";
import { getYearlyOrder } from "../../services/schoolYearlyOrders.js";
import { stopMailpilotMonitoringForSchool } from "../../services/mailpilotProvisioning.js";
import { isValidMicrosoftTenantId } from "../../services/microsoftSignIn.js";
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import multer from "multer";

const router = Router();

function param(req: any, key: string): string {
  return String(req.params[key] ?? "");
}

function requireSuperAdmin(req: any, res: any, next: any) {
  if (!req.authUser?.isSuperAdmin) {
    return res.status(403).json({ error: "Super admin access required" });
  }
  next();
}

// bindTenantContext sets app.is_super='on' for super-admins (req.authUser
// .isSuperAdmin), so every super-admin route bypasses RLS and operates across
// all schools — required for cross-tenant reads like the audit-log viewer and
// per-school management once tables are RLS-enforced.
const auth = [authenticate, requireSuperAdmin, bindTenantContext] as const;

function seatSummary(seats: SchoolSeats | undefined) {
  if (!seats) return null;
  const { seatsPaid, activeStudents, over, overSince, awaitingOrder, extrasBilled, extrasPrepared, extrasToBill, extrasAtNoCost, hasRecordedPayment } = seats;
  return { seatsPaid, activeStudents, over, overSince, awaitingOrder, extrasBilled, extrasPrepared, extrasToBill, extrasAtNoCost, hasRecordedPayment };
}

const TAX_CERT_BUCKET = process.env.TAX_CERT_BUCKET || "schoolpilot-documents";
const s3 = new S3Client({ region: process.env.AWS_REGION || "us-east-1" });
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ["application/pdf", "image/png", "image/jpeg"];
    cb(null, allowed.includes(file.mimetype));
  },
});

// GET /api/super-admin/stats - Dashboard statistics
router.get("/stats", ...auth, async (req, res, next) => {
  try {
    const [schools, counts] = await Promise.all([
      getAllSchools(),
      getSchoolCounts(),
    ]);
    const active = schools.filter((s) => s.status === "active").length;
    const suspended = schools.filter((s) => s.status === "suspended").length;
    const pendingInquiries = (await getSchoolInquiries({ status: "pending" })).length;
    const preparedSeatInvoices = await countPreparedSeatInvoices();
    const ordersToConfirm = (await listOrdersToConfirm()).length;

    let totalStudents = 0;
    for (const school of schools) {
      totalStudents += counts.get(school.id)?.studentCount ?? 0;
    }

    return res.json({
      totalSchools: schools.length,
      activeSchools: active,
      suspendedSchools: suspended,
      totalStudents,
      pendingInquiries,
      preparedSeatInvoices,
      ordersToConfirm,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/schools - List all schools
router.get("/schools", ...auth, async (req, res, next) => {
  try {
    const [schools, licenses, counts, seats] = await Promise.all([
      getAllSchools(),
      getAllProductLicenses(),
      getSchoolCounts(),
      listSchoolSeats(),
    ]);

    // Build a map of schoolId -> active product names
    const licenseMap = new Map<string, string[]>();
    for (const lic of licenses) {
      if (lic.status === "active") {
        const arr = licenseMap.get(lic.schoolId) || [];
        arr.push(lic.product);
        licenseMap.set(lic.schoolId, arr);
      }
    }

    const { search, status } = req.query;

    let filtered = schools;
    if (status && status !== "all") {
      filtered = filtered.filter((s) => s.status === status);
    }
    if (search) {
      const term = (search as string).toLowerCase();
      filtered = filtered.filter(
        (s) =>
          s.name.toLowerCase().includes(term) ||
          (s.domain && s.domain.toLowerCase().includes(term))
      );
    }

    const result = filtered.map((s) => {
      const c = counts.get(s.id) || { adminCount: 0, teacherCount: 0, studentCount: 0 };
      return {
        ...s,
        products: licenseMap.get(s.id) || [],
        adminCount: c.adminCount,
        teacherCount: c.teacherCount,
        studentCount: c.studentCount,
        seats: seatSummary(seats.get(s.id)),
      };
    });

    return res.json({ schools: result });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/schools - Create school with first admin
router.post("/schools", ...auth, async (req, res, next) => {
  try {
    const {
      name,
      domain,
      status,
      maxLicenses,
      maxStudents,
      billingEmail,
      trialDays,
      // Support both naming conventions from frontend
      adminEmail, firstAdminEmail,
      adminFirstName, firstAdminName,
      adminLastName,
      adminPassword, firstAdminPassword,
      products,
      schoolHours,
      passpilotClassModelAcknowledged,
      acknowledgeExistingDomain,
    } = req.body;

    if (!name) {
      return res.status(400).json({ error: "name is required" });
    }
    if (trialDays !== undefined) {
      return res.status(400).json({ error: "trialDays is no longer supported", code: "TRIALS_REMOVED" });
    }
    if (status !== undefined && !["active", "suspended"].includes(status)) {
      return res.status(400).json({ error: "status must be active or suspended", code: "INVALID_SCHOOL_STATUS" });
    }
    if (acknowledgeExistingDomain !== undefined && typeof acknowledgeExistingDomain !== "boolean") {
      return res.status(400).json({
        error: "acknowledgeExistingDomain must be a boolean.",
        code: "INVALID_ACKNOWLEDGEMENT",
      });
    }

    // Validate domain format if provided (must look like a real domain)
    const cleanDomain = domain?.trim().toLowerCase() || null;
    if (cleanDomain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(cleanDomain)) {
      return res.status(400).json({ error: "Invalid domain format (e.g., school.org)" });
    }

    // Resolve field names (frontend sends firstAdmin*, backend originally used admin*)
    const resolvedAdminEmail = adminEmail || firstAdminEmail;
    const resolvedAdminPassword = adminPassword || firstAdminPassword;
    const resolvedAdminFirstName = adminFirstName || firstAdminName;
    const resolvedAdminLastName = adminLastName || "";
    if (resolvedAdminEmail) {
      if (!cleanDomain) {
        return res.status(400).json({
          error: "School domain is required before adding staff accounts.",
          code: "SCHOOL_DOMAIN_REQUIRED",
        });
      }
      const adminDomain = getEmailDomain(String(resolvedAdminEmail));
      if (adminDomain !== cleanDomain) {
        return res.status(400).json({
          error: `Staff email must use the school's Google Workspace domain (${cleanDomain}).`,
          code: "STAFF_EMAIL_DOMAIN_MISMATCH",
          expectedDomain: cleanDomain,
          actualDomain: adminDomain,
        });
      }
    }

    const schoolData: Record<string, unknown> = {
      name,
      domain: cleanDomain,
      status: status || "active",
      billingEmail: billingEmail || null,
    };

    if (maxLicenses !== undefined) schoolData.maxLicenses = maxLicenses;
    if (maxStudents !== undefined) schoolData.maxStudents = maxStudents;
    if (schoolHours?.timezone) schoolData.schoolTimezone = schoolHours.timezone;

    // A live school on the same domain answers 409 with the list unless the
    // super admin acknowledged it. District sibling schools legitimately share
    // a domain; a second school on a live school's domain by accident is what
    // breaks student sign-in there, so it needs an explicit confirmation.
    const { school, sharedDomainWith } = await createSchoolWithDomainGuard(schoolData as any, {
      acknowledgeExistingDomain: acknowledgeExistingDomain === true,
    });

    // Create product licenses if provided
    if (Array.isArray(products) && products.length > 0) {
      for (const product of products) {
        if (["CLASSPILOT", "PASSPILOT", "GOPILOT"].includes(product)) {
          await createProductLicense({ schoolId: school.id, product, status: "active" });
        }
      }
    }

    // Create admin user if provided
    let tempPassword: string | undefined;
    if (resolvedAdminEmail) {
      const adminEmail = resolvedAdminEmail as string;
      const pwd = resolvedAdminPassword || crypto.randomBytes(8).toString("hex");
      tempPassword = pwd;
      // Split name into first/last if provided as a single "firstAdminName" field
      let firstName = resolvedAdminFirstName || "Admin";
      let lastName = resolvedAdminLastName;
      if (firstName && !lastName && firstName.includes(" ")) {
        const parts = firstName.split(" ");
        firstName = parts[0];
        lastName = parts.slice(1).join(" ");
      }

      const identity = await createStaffIdentityForSchool({
        schoolId: school.id,
        email: adminEmail,
        role: "admin",
        password: pwd,
        firstName,
        lastName,
        allowGlobalIdentityAttachment: true,
        audit: {
          userId: req.authUser!.id,
          userRole: "super_admin",
          source: "super_admin.school.create",
        },
        auditAction: "school.staff.created",
      });

      if (identity.createdUser) {
        await sendWelcomeEmail(adminEmail, name, pwd);
      } else {
        tempPassword = undefined;
      }
    }

    // Always create a settings row so every school has one from creation (some
    // features read settings and degrade without it). Merge school-hours config
    // when provided.
    const initialProducts = new Set(
      Array.isArray(products)
        ? products.filter((product: unknown) =>
            typeof product === "string" && ["CLASSPILOT", "PASSPILOT", "GOPILOT"].includes(product)
          )
        : []
    );
    const startsCanonical = passpilotClassModelAcknowledged === true
      && initialProducts.has("PASSPILOT")
      && initialProducts.has("CLASSPILOT");
    await upsertSettings(school.id, {
      schoolName: name,
      passpilotClassSource: startsCanonical ? "classpilot_groups" : "legacy_grades",
      passpilotClassCutoverAt: startsCanonical ? new Date() : null,
      passpilotClassMigrationRevision: startsCanonical ? 1 : 0,
      ...(schoolHours
        ? {
            enableTrackingHours: schoolHours.enabled ?? false,
            trackingStartTime: schoolHours.startTime ?? "08:00",
            trackingEndTime: schoolHours.endTime ?? "15:00",
            schoolTimezone: schoolHours.timezone ?? "America/New_York",
            trackingDays: schoolHours.days ?? ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
            afterHoursMode: schoolHours.afterHoursMode ?? "off",
          }
        : {}),
    });

    await logAudit({
      schoolId: school.id,
      userId: req.authUser!.id,
      userEmail: req.authUser!.email,
      action: "school.created",
      entityType: "school",
      entityId: school.id,
      entityName: name,
      metadata: {
        passpilotClassSource: startsCanonical ? "classpilot_groups" : "legacy_grades",
        passpilotClassModelAcknowledged: startsCanonical,
        domainAcknowledged: acknowledgeExistingDomain === true,
        sharedDomainWith,
      },
    });

    return res.status(201).json({ school, tempPassword });
  } catch (err) {
    if (err instanceof SchoolDomainInUseError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        existingSchools: err.existingSchools,
      });
    }
    if (sendStaffIdentityError(res, err)) return;
    next(err);
  }
});

// GET /api/super-admin/schools/:id - Get school details
router.get("/schools/:id", ...auth, async (req, res, next) => {
  try {
    const school = await getSchoolById(param(req, "id"));
    if (!school) {
      return res.status(404).json({ error: "School not found" });
    }

    const [memberships, students, licenses, schoolSettings, seats, yearlyOrder] = await Promise.all([
      getMembershipsBySchool(school.id),
      getStudentsBySchool(school.id),
      getProductLicenses(school.id),
      getSettingsForSchool(school.id),
      getSchoolSeats(school.id),
      getYearlyOrder(school.id),
    ]);

    // Flatten membership + user data so the frontend can read email/displayName directly
    const flattenMembership = (m: any) => ({
      id: m.id,
      userId: m.userId,
      role: m.role,
      email: m.user?.email,
      firstName: m.user?.firstName,
      lastName: m.user?.lastName,
      displayName: m.user?.displayName
        || [m.user?.firstName, m.user?.lastName].filter(Boolean).join(" ")
        || m.user?.email,
    });

    const admins = memberships.filter((m) => m.role === "admin").map(flattenMembership);
    const teachers = memberships.filter((m) => m.role === "teacher").map(flattenMembership);
    const products = licenses
      .filter((l) => l.status === "active")
      .map((l) => l.product);

    return res.json({
      ...school,
      admins,
      teachers,
      staff: memberships.map(flattenMembership),
      studentCount: students.length,
      seats: seatSummary(seats),
      yearlyOrder,
      products,
      productLicenses: licenses,
      schoolHours: {
        enabled: schoolSettings?.enableTrackingHours ?? false,
        startTime: schoolSettings?.trackingStartTime ?? "08:00",
        endTime: schoolSettings?.trackingEndTime ?? "15:00",
        timezone: schoolSettings?.schoolTimezone ?? school.schoolTimezone ?? "America/New_York",
        days: schoolSettings?.trackingDays ?? ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
        afterHoursMode: schoolSettings?.afterHoursMode ?? "off",
      },
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/super-admin/schools/:id - Update school
router.patch("/schools/:id", ...auth, async (req, res, next) => {
  try {
    const id = param(req, "id");
    const { schoolHours, name, domain, status, billingEmail, schoolTimezone, maxStudents, maxLicenses, planTier, planStatus, activeUntil } = req.body;

    const data: Record<string, unknown> = {};
    if (name !== undefined) data.name = name;
    if (domain !== undefined) {
      const cleanDomain = domain?.trim().toLowerCase() || null;
      if (cleanDomain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(cleanDomain)) {
        return res.status(400).json({ error: "Invalid domain format (e.g., school.org)" });
      }
      data.domain = cleanDomain;
    }
    if (status !== undefined) {
      if (!["active", "suspended"].includes(status)) {
        return res.status(400).json({ error: "status must be active or suspended", code: "INVALID_SCHOOL_STATUS" });
      }
      data.status = status;
    }
    if (billingEmail !== undefined) data.billingEmail = billingEmail;
    if (schoolTimezone !== undefined) data.schoolTimezone = schoolTimezone;
    if (maxStudents !== undefined) data.maxStudents = maxStudents;
    if (maxLicenses !== undefined) {
      const current = await getSchoolById(id);
      // Once a school has paid, payments and its confirmed yearly order set the
      // seats. A form opened before a payment must not put the old number back.
      if (current?.lastPaymentDate) {
        if (maxLicenses !== current.maxLicenses) {
          return res.status(409).json({
            error: "This school has paid, so its seats are changed under Yearly order. Reload the page first.",
            code: "PAID_SEATS",
          });
        }
      } else data.maxLicenses = maxLicenses;
    }
    if (planTier !== undefined) {
      if (!["basic", "pro", "enterprise"].includes(planTier)) {
        return res.status(400).json({ error: "planTier must be basic, pro, or enterprise", code: "INVALID_PLAN_TIER" });
      }
      data.planTier = planTier;
    }
    if (planStatus !== undefined) data.planStatus = planStatus;
    if (activeUntil !== undefined) data.activeUntil = activeUntil ? new Date(activeUntil) : null;

    const updated = await updateSchool(id, data);
    if (!updated) {
      return res.status(404).json({ error: "School not found" });
    }

    // Sync timezone from schoolHours to schools table
    if (schoolHours?.timezone) {
      await updateSchool(id, { schoolTimezone: schoolHours.timezone });
    }

    // Save school hours to settings table
    if (schoolHours) {
      await upsertSettings(id, {
        schoolName: updated.name,
        enableTrackingHours: schoolHours.enabled ?? false,
        trackingStartTime: schoolHours.startTime ?? "08:00",
        trackingEndTime: schoolHours.endTime ?? "15:00",
        schoolTimezone: schoolHours.timezone ?? updated.schoolTimezone ?? "America/New_York",
        trackingDays: schoolHours.days ?? ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
        afterHoursMode: schoolHours.afterHoursMode ?? "off",
      });
    }

    await logAudit({
      schoolId: id,
      userId: req.authUser!.id,
      action: "school.updated",
      entityType: "school",
      entityId: id,
      changes: { ...data, ...(schoolHours ? { schoolHours } : {}) },
    });

    return res.json({ school: updated });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/super-admin/schools/:id - Soft delete school
router.delete("/schools/:id", ...auth, async (req, res, next) => {
  try {
    const id = param(req, "id");
    await softDeleteSchool(id, req.authUser!.id);

    await logAudit({
      schoolId: id,
      userId: req.authUser!.id,
      action: "school.deleted",
      entityType: "school",
      entityId: id,
    });

    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/schools/:id/suspend - Suspend school
router.post("/schools/:id/suspend", ...auth, async (req, res, next) => {
  try {
    const id = param(req, "id");
    const updated = await updateSchool(id, { status: "suspended" });
    if (!updated) {
      return res.status(404).json({ error: "School not found" });
    }

    await logAudit({
      schoolId: id,
      userId: req.authUser!.id,
      action: "school.suspended",
      entityType: "school",
      entityId: id,
    });

    return res.json({ school: updated });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/schools/:id/restore - Restore school
router.post("/schools/:id/restore", ...auth, async (req, res, next) => {
  try {
    const id = param(req, "id");
    const updated = await updateSchool(id, { status: "active", deletedAt: null });
    if (!updated) {
      return res.status(404).json({ error: "School not found" });
    }

    await logAudit({
      schoolId: id,
      userId: req.authUser!.id,
      action: "school.restored",
      entityType: "school",
      entityId: id,
    });

    return res.json({ school: updated });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/schools/:id/admins - Add admin to school
router.post("/schools/:id/admins", ...auth, async (req, res, next) => {
  try {
    const schoolId = param(req, "id");
    const { email, firstName, lastName, displayName, password, confirmDistinctPerson } = req.body;

    if (!email) {
      return res.status(400).json({ error: "email is required" });
    }
    const tempPassword = password || crypto.randomBytes(8).toString("hex");
    const identity = await createStaffIdentityForSchool({
      schoolId,
      email,
      role: "admin",
      password: tempPassword,
      firstName,
      lastName,
      displayName,
      confirmDistinctPerson: confirmDistinctPerson === true,
      allowGlobalIdentityAttachment: true,
      audit: {
        userId: req.authUser!.id,
        userRole: "super_admin",
        source: "super_admin.school.admin.create",
      },
      auditAction: "admin.created",
    });
    const { user } = identity;

    const school = await getSchoolById(schoolId);
    if (school && identity.createdUser) {
      await sendWelcomeEmail(email, school.name, tempPassword);
    }

    return res.status(201).json({
      user: { id: user.id, email: user.email },
      membership: identity.membership,
      ...(identity.createdUser ? { tempPassword } : {}),
    });
  } catch (err) {
    if (sendStaffIdentityError(res, err)) return;
    next(err);
  }
});

// PATCH /api/super-admin/schools/:id/admins/:membershipId - Update admin name
router.patch("/schools/:id/admins/:membershipId", ...auth, async (req, res, next) => {
  try {
    const schoolId = param(req, "id");
    const membershipId = param(req, "membershipId");
    const { firstName, lastName, displayName } = req.body;

    // Find the membership to get the userId
    const memberships = await getMembershipsBySchool(schoolId);
    const membership = memberships.find((m) => m.id === membershipId);
    if (!membership) {
      return res.status(404).json({ error: "Admin not found" });
    }

    // Resolve name
    let resolvedFirst = firstName;
    let resolvedLast = lastName;
    if (!resolvedFirst && displayName) {
      const parts = displayName.trim().split(" ");
      resolvedFirst = parts[0];
      resolvedLast = parts.slice(1).join(" ");
    }

    const data: Record<string, unknown> = {};
    if (resolvedFirst !== undefined) data.firstName = resolvedFirst;
    if (resolvedLast !== undefined) data.lastName = resolvedLast;

    await updateUser(membership.userId, data);

    await logAudit({
      schoolId,
      userId: req.authUser!.id,
      action: "admin.updated",
      entityType: "membership",
      entityId: membershipId,
      changes: data,
    });

    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/super-admin/schools/:id/admins/:membershipId - Remove admin from school
router.delete("/schools/:id/admins/:membershipId", ...auth, async (req, res, next) => {
  try {
    const schoolId = param(req, "id");
    const membershipId = param(req, "membershipId");

    const memberships = await getMembershipsBySchool(schoolId);
    const membership = memberships.find((m) => m.id === membershipId);
    if (!membership) {
      return res.status(404).json({ error: "Admin not found" });
    }

    const removed = await deleteMembershipForSchool(
      membershipId,
      schoolId,
      undefined,
      true
    );
    if (!removed) {
      return res.status(404).json({ error: "Admin not found" });
    }

    await logAudit({
      schoolId,
      userId: req.authUser!.id,
      action: "admin.removed",
      entityType: "membership",
      entityId: membershipId,
    });

    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/schools/:id/impersonate - Impersonate school admin
router.post("/schools/:id/impersonate", ...auth, async (req, res, next) => {
  try {
    const schoolId = param(req, "id");
    const school = await getSchoolById(schoolId);
    if (!school) {
      return res.status(404).json({ error: "School not found" });
    }

    // Find first admin of the school
    const memberships = await getMembershipsBySchool(schoolId);
    const admin = memberships.find((m) => m.role === "admin");
    if (!admin) {
      return res.status(400).json({ error: "No admin found for this school" });
    }

    // Set session impersonation
    if (req.session) {
      (req.session as any).originalUserId = req.authUser!.id;
      (req.session as any).originalAuthVersion = req.authUser!.authVersion;
      (req.session as any).impersonating = true;
      (req.session as any).userId = admin.userId;
      (req.session as any).authVersion = admin.user.authVersion;
      (req.session as any).schoolId = schoolId;
      (req.session as any).role = "admin";
    }

    await logAudit({
      schoolId,
      userId: req.authUser!.id,
      action: "admin.impersonate",
      entityType: "school",
      entityId: schoolId,
      entityName: school.name,
    });

    return res.json({ ok: true, schoolId, schoolName: school.name });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/stop-impersonate - Stop impersonating
router.post("/stop-impersonate", authenticate, async (req, res, next) => {
  try {
    const originalUserId = req.session ? (req.session as any).originalUserId : null;
    if (!req.session || !originalUserId) {
      return res.status(400).json({ error: "No active impersonation session" });
    }

    const impersonatedUserId = (req.session as any).userId || req.authUser?.id || null;
    (req.session as any).userId = originalUserId;
    (req.session as any).authVersion = (req.session as any).originalAuthVersion ?? 1;
    delete (req.session as any).originalUserId;
    delete (req.session as any).originalAuthVersion;
    delete (req.session as any).impersonating;
    delete (req.session as any).schoolId;
    delete (req.session as any).role;

    await new Promise<void>((resolve, reject) => {
      req.session!.save((err) => (err ? reject(err) : resolve()));
    });

    await logSystemAudit({
      userId: originalUserId,
      action: "admin.stop_impersonate",
      entityType: "user",
      entityId: impersonatedUserId ?? undefined,
      metadata: { impersonatedUserId },
    });

    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/schools/:id/products - Add product license
router.post("/schools/:id/products", ...auth, async (req, res, next) => {
  try {
    const schoolId = param(req, "id");
    const { product } = req.body;
    if (!product || !["CLASSPILOT", "PASSPILOT", "GOPILOT"].includes(product)) {
      return res.status(400).json({ error: "product must be CLASSPILOT, PASSPILOT, or GOPILOT" });
    }

    if (await onboardingManagedSchool(schoolId)) {
      return res.status(409).json({ error: "Use the approved onboarding order to activate products for this school." });
    }
    const existing = await getProductLicenses(schoolId);
    if (existing.some((l) => l.product === product && l.status === "active")) {
      return res.status(409).json({ error: `${product} is already active for this school` });
    }

    const license = await createProductLicense({ schoolId, product, status: "active" });

    await logAudit({
      schoolId,
      userId: req.authUser!.id,
      action: "product.added",
      entityType: "product_license",
      entityId: license.id,
      entityName: product,
    });

    return res.status(201).json({ license });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/schools/:id/email-monitoring - Toggle paid MailPilot entitlement
router.post("/schools/:id/email-monitoring", ...auth, async (req, res, next) => {
  try {
    const schoolId = param(req, "id");
    const { enabled } = req.body as { enabled?: boolean };
    if (typeof enabled !== "boolean") {
      return res.status(400).json({ error: "enabled (boolean) required" });
    }

    const school = await getSchoolById(schoolId);
    if (!school) return res.status(404).json({ error: "School not found" });

    // Must have ClassPilot to enable the MailPilot paid add-on.
    if (enabled) {
      const licenses = await getProductLicenses(schoolId);
      const hasClassPilot = licenses.some((l) => l.product === "CLASSPILOT" && l.status === "active");
      if (!hasClassPilot) {
        return res.status(400).json({ error: "School must have ClassPilot license to enable email monitoring" });
      }
    }

    let stopped: number | undefined;
    if (!enabled) {
      const result = await stopMailpilotMonitoringForSchool(schoolId);
      stopped = result.watchesStopped;
    }

    const updated = await updateSchool(schoolId, {
      mailpilotEntitled: enabled,
      ...(enabled ? {} : { classpilotEmailMonitoring: false, mailpilotOrgUnits: null }),
    } as any);

    await logAudit({
      schoolId,
      userId: req.authUser!.id,
      action: enabled ? "mailpilot.addon_enabled" : "mailpilot.addon_disabled",
      entityType: "school",
      entityId: schoolId,
      entityName: school.name,
      metadata: stopped === undefined ? undefined : { watchesStopped: stopped },
    });

    return res.json({ school: updated });
  } catch (err) {
    next(err);
  }
});

const signInMethodsSchema = z.object({
  microsoftSignInEnabled: z.boolean(),
  microsoftTenantId: z.string().trim().toLowerCase().nullable(),
}).strict();

// PUT /api/super-admin/schools/:id/sign-in-methods - Microsoft Entra ID sign-in for one school
router.put("/schools/:id/sign-in-methods", ...auth, async (req, res, next) => {
  try {
    const parsed = signInMethodsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: "Send microsoftSignInEnabled (boolean) and microsoftTenantId (string or null)",
        code: "INVALID_SIGN_IN_METHODS",
      });
    }
    const microsoftTenantId = parsed.data.microsoftTenantId || null;
    if (microsoftTenantId && !isValidMicrosoftTenantId(microsoftTenantId)) {
      return res.status(400).json({
        error: "The Microsoft tenant ID must be the directory (tenant) ID GUID from Microsoft Entra",
        code: "INVALID_MICROSOFT_TENANT_ID",
      });
    }
    if (parsed.data.microsoftSignInEnabled && !microsoftTenantId) {
      return res.status(400).json({
        error: "Enter the school's Microsoft tenant ID before turning on Microsoft sign-in",
        code: "MICROSOFT_TENANT_ID_REQUIRED",
      });
    }

    const schoolId = param(req, "id");
    const school = await getSchoolById(schoolId);
    if (!school) return res.status(404).json({ error: "School not found" });

    const updated = await updateSchool(schoolId, {
      microsoftSignInEnabled: parsed.data.microsoftSignInEnabled,
      microsoftTenantId,
    });

    await logAudit({
      schoolId,
      userId: req.authUser!.id,
      action: "school.sign_in_methods_updated",
      entityType: "school",
      entityId: schoolId,
      entityName: school.name,
      changes: {
        microsoftSignInEnabled: {
          from: school.microsoftSignInEnabled,
          to: parsed.data.microsoftSignInEnabled,
        },
        microsoftTenantId: { from: school.microsoftTenantId, to: microsoftTenantId },
      },
    });

    return res.json({ school: updated });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/super-admin/schools/:id/products/:product - Remove product license
router.delete("/schools/:id/products/:product", ...auth, async (req, res, next) => {
  try {
    const schoolId = param(req, "id");
    const product = param(req, "product").toUpperCase();

    const existing = await getProductLicenses(schoolId);
    const license = existing.find((l) => l.product === product);
    if (!license) {
      return res.status(404).json({ error: "Product license not found" });
    }

    const deleted = await deleteProductLicenseForSchool(schoolId, license.id);
    if (!deleted) {
      return res.status(404).json({ error: "Product license not found" });
    }

    await logAudit({
      schoolId,
      userId: req.authUser!.id,
      action: "product.removed",
      entityType: "product_license",
      entityId: license.id,
      entityName: product,
    });

    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/schools/:id/reset-login - Reset admin password
router.post("/schools/:id/reset-login", ...auth, async (req, res, next) => {
  try {
    const schoolId = param(req, "id");
    const memberships = await getMembershipsBySchool(schoolId);
    const admin = memberships.find((m) => m.role === "admin");
    if (!admin) {
      return res.status(400).json({ error: "No admin found" });
    }

    const tempPassword = crypto.randomBytes(8).toString("hex");
    const hashed = await hashPassword(tempPassword);

    const { updateUser } = await import("../../services/storage.js");
    await updateUser(admin.userId, { password: hashed });

    // Send temp password to admin via email
    const adminEmail = admin.user?.email;
    if (adminEmail) {
      const { sendEmail } = await import("../../services/email.js");
      await sendEmail({
        to: adminEmail,
        subject: "SchoolPilot — Your password has been reset",
        html: `
          <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
            <h2>Password Reset</h2>
            <p>Your SchoolPilot login password has been reset by a super admin.</p>
            <p>Your temporary password is: <strong>${tempPassword}</strong></p>
            <p>Please log in and change your password as soon as possible.</p>
            <p style="margin-top: 24px;">— The SchoolPilot Team</p>
          </div>
        `,
      });
    }

    return res.json({ tempPassword, userId: admin.userId });
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/audit-logs - Get audit logs.
// Cross-tenant read: depends on the `auth` chain binding app.is_super='on' (via
// bindTenantContext) so the audit_logs RLS policy returns all schools' + system
// (NULL-school) rows. If this route is ever moved off that chain, this Proxy-db
// SELECT would silently return 0 rows under RLS deny-by-default.
router.get("/audit-logs", ...auth, async (req, res, next) => {
  try {
    const { schoolId, action, entityType, limit } = req.query;
    const { getAuditLogs } = await import("../../services/audit.js");

    const logs = await getAuditLogs({
      schoolId: schoolId as string,
      action: action as string,
      entityType: entityType as string,
      limit: limit ? parseInt(limit as string) : 100,
    });

    return res.json({ logs });
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/schools/:id/billing - School billing info
router.get("/schools/:id/billing", ...auth, async (req, res, next) => {
  try {
    const { getSchoolById, getProductLicenses } = await import("../../services/storage.js");
    const school = await getSchoolById(param(req, "id"));
    if (!school) return res.status(404).json({ error: "School not found" });
    const licenses = await getProductLicenses(school.id);
    return res.json({
      school: { id: school.id, name: school.name, planTier: school.planTier, status: school.status },
      licenses,
      billing: { stripeCustomerId: school.stripeCustomerId, stripeSubscriptionId: school.stripeSubscriptionId },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/admin-emails - List admin emails
router.get("/admin-emails", ...auth, async (_req, res, next) => {
  try {
    const schools = await getAllSchools();
    const adminEmails: string[] = [];
    const schoolIds = new Set<string>();

    for (const school of schools) {
      const memberships = await getMembershipsBySchool(school.id);
      const admins = memberships.filter((m) => m.role === "admin");
      for (const admin of admins) {
        const email = admin.user?.email;
        if (email && !adminEmails.includes(email)) {
          adminEmails.push(email);
          schoolIds.add(school.id);
        }
      }
    }

    return res.json({ emails: adminEmails, totalAdmins: adminEmails.length, schoolCount: schoolIds.size });
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/broadcast-email - Send broadcast email
router.post("/broadcast-email", ...auth, async (req, res, next) => {
  try {
    const { subject, message } = req.body;
    if (!subject || !message) {
      return res.status(400).json({ error: "subject and message are required" });
    }

    // Gather all admin emails
    const schools = await getAllSchools();
    const adminEmails: string[] = [];
    for (const school of schools) {
      const memberships = await getMembershipsBySchool(school.id);
      const admins = memberships.filter((m) => m.role === "admin");
      for (const admin of admins) {
        const email = admin.user?.email;
        if (email && !adminEmails.includes(email)) {
          adminEmails.push(email);
        }
      }
    }

    if (adminEmails.length === 0) {
      return res.status(400).json({ error: "No admin emails found" });
    }

    const { sendEmail } = await import("../../services/email.js");
    let sent = 0;
    let failed = 0;
    for (const email of adminEmails) {
      const ok = await sendEmail({
        to: email,
        subject,
        html: `
          <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
            ${message}
            <p style="margin-top: 24px; color: #999; font-size: 12px;">— The SchoolPilot Team</p>
          </div>
        `,
      });
      if (ok) sent++;
      else failed++;
    }

    return res.json({ ok: true, sent, failed, totalRecipients: adminEmails.length });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/schools/:id/request-tax-cert - Request tax exemption certificate
router.post("/schools/:id/request-tax-cert", ...auth, async (req, res, next) => {
  try {
    const school = await getSchoolById(param(req, "id"));
    if (!school) return res.status(404).json({ error: "School not found" });

    const email = school.billingEmail;
    if (!email) return res.status(400).json({ error: "No billing email set for this school" });

    await sendTaxCertificateRequestEmail(email, school.name);
    await updateSchool(school.id, {
      taxExemptStatus: "pending",
      taxExemptCertRequestedAt: new Date(),
    });

    await logAudit({
      schoolId: school.id,
      userId: req.authUser!.id,
      action: "billing.tax_cert_requested",
      entityType: "school",
      entityId: school.id,
    });

    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/super-admin/schools/:id/tax-cert - Upload tax exemption certificate
router.post("/schools/:id/tax-cert", ...auth, upload.single("certificate"), async (req, res, next) => {
  try {
    const school = await getSchoolById(param(req, "id"));
    if (!school) return res.status(404).json({ error: "School not found" });

    const file = req.file;
    if (!file) return res.status(400).json({ error: "No file uploaded" });

    const key = `tax-certs/${school.id}/${Date.now()}-${file.originalname}`;
    await s3.send(new PutObjectCommand({
      Bucket: TAX_CERT_BUCKET,
      Key: key,
      Body: file.buffer,
      ContentType: file.mimetype,
    }));

    await updateSchool(school.id, {
      taxExemptStatus: "exempt",
      taxExemptCertUrl: key,
      taxExemptCertUploadedAt: new Date(),
    });

    // Mark Stripe customer as tax-exempt
    if (school.stripeCustomerId) {
      try {
        const stripeKey = process.env.STRIPE_SECRET_KEY;
        if (stripeKey) {
          const Stripe = (await import("stripe")).default;
          const stripe = new Stripe(stripeKey);
          await stripe.customers.update(school.stripeCustomerId, { tax_exempt: "exempt" });
        }
      } catch (stripeErr) {
        console.error("[TaxCert] Failed to update Stripe customer tax status:", stripeErr);
      }
    }

    await logAudit({
      schoolId: school.id,
      userId: req.authUser!.id,
      action: "billing.tax_cert_uploaded",
      entityType: "school",
      entityId: school.id,
      metadata: { filename: file.originalname },
    });

    return res.json({ ok: true, key });
  } catch (err) {
    next(err);
  }
});

// GET /api/super-admin/schools/:id/tax-cert-url - Get pre-signed download URL
router.get("/schools/:id/tax-cert-url", ...auth, async (req, res, next) => {
  try {
    const school = await getSchoolById(param(req, "id"));
    if (!school) return res.status(404).json({ error: "School not found" });
    if (!school.taxExemptCertUrl) return res.status(404).json({ error: "No certificate on file" });

    const url = await getSignedUrl(s3, new GetObjectCommand({
      Bucket: TAX_CERT_BUCKET,
      Key: school.taxExemptCertUrl,
    }), { expiresIn: 900 });

    return res.json({ url });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/super-admin/schools/:id/tax-cert - Remove tax exemption certificate
router.delete("/schools/:id/tax-cert", ...auth, async (req, res, next) => {
  try {
    const school = await getSchoolById(param(req, "id"));
    if (!school) return res.status(404).json({ error: "School not found" });

    if (school.taxExemptCertUrl) {
      await s3.send(new DeleteObjectCommand({
        Bucket: TAX_CERT_BUCKET,
        Key: school.taxExemptCertUrl,
      }));
    }

    await updateSchool(school.id, {
      taxExemptStatus: null,
      taxExemptCertUrl: null,
      taxExemptCertUploadedAt: null,
    });

    // Remove Stripe tax exemption
    if (school.stripeCustomerId) {
      try {
        const stripeKey = process.env.STRIPE_SECRET_KEY;
        if (stripeKey) {
          const Stripe = (await import("stripe")).default;
          const stripe = new Stripe(stripeKey);
          await stripe.customers.update(school.stripeCustomerId, { tax_exempt: "none" });
        }
      } catch (stripeErr) {
        console.error("[TaxCert] Failed to update Stripe customer tax status:", stripeErr);
      }
    }

    await logAudit({
      schoolId: school.id,
      userId: req.authUser!.id,
      action: "billing.tax_cert_removed",
      entityType: "school",
      entityId: school.id,
    });

    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
