import { Router } from "express";
import { onboardingManagedSchool } from "../services/schoolOnboarding.js";
import { authenticate } from "../middleware/authenticate.js";
import { requireSchoolContext } from "../middleware/requireSchoolContext.js";
import { requireRole, requireSuperAdmin } from "../middleware/requireRole.js";
import { requireActiveSchool } from "../middleware/requireActiveSchool.js";
import { sanitizeSchool } from "../util/sanitizeSchool.js";
import { toSchoolUpdate } from "../util/schoolUpdate.js";
import {
  createSchoolSchema,
  updateSchoolSchema,
  createGradeSchema,
  staffPasswordLoginSchema,
} from "../schema/validation.js";
import {
  getSchoolById,
  createSchoolWithDomainGuard,
  SchoolDomainInUseError,
  updateSchool,
  softDeleteSchool,
  getAllSchools,
  getProductLicenses,
  createProductLicense,
  deleteProductLicenseForSchool,
  getGradesBySchool,
  createGrade,
  getGradeById,
  updateGrade,
  deleteGrade,
  getMembershipByUserAndSchool,
  getTeacherGrades,
  assignTeacherGrade,
  removeTeacherGrade,
  getSchoolBySlugIncludingDeleted,
  upsertSettings,
} from "../services/storage.js";
import {
  getRequestPassPilotRole,
  isPassPilotManager,
  requireLegacyPasspilotClassSource,
  userBelongsToSchool,
} from "../services/passpilotAccess.js";
import { runWithTenantContext } from "../middleware/tenantContext.js";
import { logAudit } from "../services/audit.js";
import { getSchoolSeats } from "../services/schoolSeats.js";
import { buildSeatNotice } from "../services/schoolSeatMath.js";

const router = Router();

// Helper: extract a route param as string
function param(req: { params: Record<string, unknown> }, key: string): string {
  return String(req.params[key] ?? "");
}

function scopedSchoolId(req: any, res: any): string {
  return req.authUser?.isSuperAdmin ? param(req, "schoolId") : res.locals.schoolId;
}

function rejectPasspilotKioskSettingsBypass(req: any, res: any): boolean {
  const body = req.body ?? {};
  if (
    !Object.prototype.hasOwnProperty.call(body, "kioskEnabled")
    && !Object.prototype.hasOwnProperty.call(body, "kioskRequiresApproval")
    && !Object.prototype.hasOwnProperty.call(body, "defaultPassDuration")
    && !Object.prototype.hasOwnProperty.call(body, "kioskPin")
    && !Object.prototype.hasOwnProperty.call(body, "kioskStyle")
  ) {
    return false;
  }
  res.status(409).json({
    error: "PassPilot settings are managed in PassPilot Setup.",
    code: "PASSPILOT_KIOSK_SETTINGS_MANAGED_IN_SETUP",
    managementUrl: "/passpilot/setup?section=settings",
  });
  return true;
}

function rejectGoPilotSettingsBypass(req: any, res: any): boolean {
  const body = req.body ?? {};
  if (
    !Object.prototype.hasOwnProperty.call(body, "dismissalTime") &&
    !Object.prototype.hasOwnProperty.call(body, "dismissalMode")
  ) {
    return false;
  }
  res.status(409).json({
    error: "Dismissal settings are managed in GoPilot Setup.",
    code: "GOPILOT_SETTINGS_MANAGED_IN_SETUP",
    managementUrl: "/gopilot/setup?tab=settings",
  });
  return true;
}

// Staff password sign-in policy has its own audited route so the generic
// school update (admin-only) can never flip it silently.
function rejectStaffPasswordLoginBypass(req: any, res: any): boolean {
  const body = req.body ?? {};
  if (!Object.prototype.hasOwnProperty.call(body, "staffPasswordLoginEnabled")) {
    return false;
  }
  res.status(409).json({
    error: "Staff sign-in policy is managed in ClassPilot Settings.",
    code: "STAFF_PASSWORD_LOGIN_MANAGED_IN_SETTINGS",
    managementUrl: "/classpilot/settings",
  });
  return true;
}

// All school routes require authentication
router.use(authenticate);

// ============================================================================
// School CRUD (admin/super-admin)
// ============================================================================

// GET /api/schools - List all schools (super admin)
router.get("/", requireSuperAdmin, async (req, res, next) => {
  try {
    const search = req.query.search as string | undefined;
    const status = req.query.status as string | undefined;
    const schoolsList = await getAllSchools({ search, status });
    return res.json({ schools: schoolsList });
  } catch (err) {
    next(err);
  }
});

// POST /api/schools - Create school (super admin)
router.post("/", requireSuperAdmin, async (req, res, next) => {
  try {
    const parsed = createSchoolSchema.safeParse(req.body);
    if (!parsed.success) {
      return res
        .status(400)
        .json({ error: parsed.error.issues[0]?.message || "Invalid input" });
    }

    const {
      products,
      timezone,
      passpilotClassModelAcknowledged,
      acknowledgeExistingDomain,
      ...schoolData
    } = parsed.data;

    // See POST /api/super-admin/schools: a live school on the same domain
    // answers 409 with the list until the super admin acknowledges it.
    const { school, sharedDomainWith } = await createSchoolWithDomainGuard(
      {
        ...schoolData,
        schoolTimezone: timezone || "America/New_York",
      },
      { acknowledgeExistingDomain: acknowledgeExistingDomain === true }
    );

    if (products && products.length > 0) {
      for (const product of products) {
        await createProductLicense({
          schoolId: school.id,
          product,
          status: "active",
        });
      }
    }

    const initialProducts = new Set(products ?? []);
    const startsCanonical = passpilotClassModelAcknowledged === true
      && initialProducts.has("PASSPILOT")
      && initialProducts.has("CLASSPILOT");
    await runWithTenantContext({ isSuper: true }, () =>
      upsertSettings(school.id, {
        schoolName: school.name,
        schoolTimezone: school.schoolTimezone,
        passpilotClassSource: startsCanonical ? "classpilot_groups" : "legacy_grades",
        passpilotClassCutoverAt: startsCanonical ? new Date() : null,
        passpilotClassMigrationRevision: startsCanonical ? 1 : 0,
      })
    );

    await logAudit({
      schoolId: school.id,
      userId: req.authUser!.id,
      userEmail: req.authUser!.email,
      action: "school.created",
      entityType: "school",
      entityId: school.id,
      entityName: school.name,
      metadata: {
        passpilotClassSource: startsCanonical ? "classpilot_groups" : "legacy_grades",
        passpilotClassModelAcknowledged: startsCanonical,
        domainAcknowledged: acknowledgeExistingDomain === true,
        sharedDomainWith,
      },
    });

    const licenses = await getProductLicenses(school.id);
    return res.status(201).json({ school, licenses });
  } catch (err) {
    if (err instanceof SchoolDomainInUseError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        existingSchools: err.existingSchools,
      });
    }
    next(err);
  }
});

// GET /api/schools/:schoolId - Get school details
router.get(
  "/:schoolId",
  requireSchoolContext,
  requireRole("admin", "school_admin", "office_staff", "teacher"),
  async (req, res, next) => {
  try {
    const schoolId = scopedSchoolId(req, res);
    let school = await getSchoolById(schoolId);
    if (!school || school.deletedAt) {
      return res.status(404).json({ error: "School not found" });
    }

    // Lazy-generate slug for schools created before auto-slug
    if (!school.slug && school.name) {
      let base = school.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      let slug = base;
      let attempt = 0;
      while (attempt < 10) {
        const existing = await getSchoolBySlugIncludingDeleted(slug);
        if (!existing) break;
        attempt++;
        slug = `${base}-${Math.random().toString(36).slice(2, 6)}`;
      }
      school = (await updateSchool(school.id, { slug })) ?? school;
    }

    const licenses = await getProductLicenses(school.id);
    return res.json({ school: sanitizeSchool(school), licenses });
  } catch (err) {
    next(err);
  }
  }
);

// GET /api/schools/:schoolId/seat-notice - Paid seats against active students
// School admins only. Counts and what happens next, never a price; null when
// the school is within its seats. Going over never blocks anything.
router.get(
  "/:schoolId/seat-notice",
  requireSchoolContext,
  requireActiveSchool,
  requireRole("admin", "school_admin"),
  async (req, res, next) => {
    try {
      const seats = await getSchoolSeats(scopedSchoolId(req, res));
      res.setHeader("Cache-Control", "no-store");
      return res.json({ notice: seats ? buildSeatNotice(seats, new Date()) : null });
    } catch (err) {
      next(err);
    }
  }
);

// PUT /api/schools/:schoolId - Update school
router.put(
  "/:schoolId",
  requireSchoolContext,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      if (rejectPasspilotKioskSettingsBypass(req, res)) return;
      if (rejectGoPilotSettingsBypass(req, res)) return;
      if (rejectStaffPasswordLoginBypass(req, res)) return;
      const parsed = updateSchoolSchema.safeParse(req.body);
      if (!parsed.success) {
        return res
          .status(400)
          .json({ error: parsed.error.issues[0]?.message || "Invalid input" });
      }

      const school = await updateSchool(scopedSchoolId(req, res), await toSchoolUpdate(parsed.data));
      if (!school) {
        return res.status(404).json({ error: "School not found" });
      }

      return res.json({ school: sanitizeSchool(school) });
    } catch (err) {
      next(err);
    }
  }
);

// PATCH /api/schools/:schoolId - Partial update
router.patch(
  "/:schoolId",
  requireSchoolContext,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      if (rejectPasspilotKioskSettingsBypass(req, res)) return;
      if (rejectGoPilotSettingsBypass(req, res)) return;
      if (rejectStaffPasswordLoginBypass(req, res)) return;
      const parsed = updateSchoolSchema.safeParse(req.body);
      if (!parsed.success) {
        return res
          .status(400)
          .json({ error: parsed.error.issues[0]?.message || "Invalid input" });
      }

      const school = await updateSchool(scopedSchoolId(req, res), await toSchoolUpdate(parsed.data));
      if (!school) {
        return res.status(404).json({ error: "School not found" });
      }

      return res.json({ school: sanitizeSchool(school) });
    } catch (err) {
      next(err);
    }
  }
);

// PUT /api/schools/:schoolId/staff-password-login - Staff sign-in policy
// When disabled, staff at this school sign in to the web app with Google only
// (POST /auth/login answers 403 STAFF_PASSWORD_LOGIN_DISABLED). The GoPilot
// staff app keeps password access while the school holds a GoPilot license.
router.put(
  "/:schoolId/staff-password-login",
  requireSchoolContext,
  requireRole("admin", "school_admin"),
  async (req, res, next) => {
    try {
      const parsed = staffPasswordLoginSchema.safeParse(req.body);
      if (!parsed.success) {
        return res
          .status(400)
          .json({ error: parsed.error.issues[0]?.message || "Invalid input" });
      }

      const schoolId = scopedSchoolId(req, res);
      const existing = await getSchoolById(schoolId);
      if (!existing || existing.deletedAt) {
        return res.status(404).json({ error: "School not found" });
      }

      const school = await updateSchool(schoolId, {
        staffPasswordLoginEnabled: parsed.data.enabled,
      });
      if (!school) {
        return res.status(404).json({ error: "School not found" });
      }

      await logAudit({
        schoolId,
        userId: req.authUser!.id,
        userEmail: req.authUser!.email,
        action: "school.staff_password_login.updated",
        entityType: "school",
        entityId: schoolId,
        entityName: school.name,
        changes: {
          staffPasswordLoginEnabled: {
            from: existing.staffPasswordLoginEnabled,
            to: school.staffPasswordLoginEnabled,
          },
        },
      });

      return res.json({ school: sanitizeSchool(school) });
    } catch (err) {
      next(err);
    }
  }
);

// DELETE /api/schools/:schoolId - Soft delete (super admin)
router.delete("/:schoolId", requireSuperAdmin, async (req, res, next) => {
  try {
    const school = await softDeleteSchool(
      param(req, "schoolId"),
      req.authUser?.id
    );
    if (!school) {
      return res.status(404).json({ error: "School not found" });
    }
    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/schools/:schoolId/suspend
router.post("/:schoolId/suspend", requireSuperAdmin, async (req, res, next) => {
  try {
    const school = await updateSchool(param(req, "schoolId"), {
      status: "suspended",
      isActive: false,
    });
    if (!school) {
      return res.status(404).json({ error: "School not found" });
    }
    return res.json({ school: sanitizeSchool(school) });
  } catch (err) {
    next(err);
  }
});

// POST /api/schools/:schoolId/restore
router.post("/:schoolId/restore", requireSuperAdmin, async (req, res, next) => {
  try {
    const school = await updateSchool(param(req, "schoolId"), {
      status: "active",
      isActive: true,
    });
    if (!school) {
      return res.status(404).json({ error: "School not found" });
    }
    return res.json({ school: sanitizeSchool(school) });
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// Product Licenses
// ============================================================================

// GET /api/schools/:schoolId/licenses
router.get(
  "/:schoolId/licenses",
  requireSchoolContext,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      const licenses = await getProductLicenses(scopedSchoolId(req, res));
      return res.json({ licenses });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/schools/:schoolId/licenses
router.post(
  "/:schoolId/licenses",
  requireSuperAdmin,
  async (req, res, next) => {
    try {
      const { product, status } = req.body;
      if (!product || !["PASSPILOT", "GOPILOT", "CLASSPILOT"].includes(product)) {
        return res.status(400).json({ error: "Valid product required" });
      }

      if (await onboardingManagedSchool(param(req, "schoolId"))) {
        return res.status(409).json({ error: "Use the approved onboarding order to activate products for this school." });
      }
      const license = await createProductLicense({
        schoolId: param(req, "schoolId"),
        product,
        status: status || "active",
      });
      return res.status(201).json({ license });
    } catch (err) {
      next(err);
    }
  }
);

// DELETE /api/schools/:schoolId/licenses/:licenseId
router.delete(
  "/:schoolId/licenses/:licenseId",
  requireSuperAdmin,
  async (req, res, next) => {
    try {
      const schoolId = param(req, "schoolId");
      const licenseId = param(req, "licenseId");
      const license = (await getProductLicenses(schoolId)).find((row) => row.id === licenseId);
      if (!license) {
        return res.status(404).json({ error: "License not found" });
      }
      const deleted = await runWithTenantContext({ isSuper: true }, () =>
        deleteProductLicenseForSchool(schoolId, licenseId)
      );
      if (!deleted) {
        return res.status(404).json({ error: "License not found" });
      }
      return res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// Grades (PassPilot classes)
// ============================================================================

// GET /api/schools/:schoolId/grades
router.get(
  "/:schoolId/grades",
  requireSchoolContext,
  requireActiveSchool,
  requireLegacyPasspilotClassSource,
  async (req, res, next) => {
    try {
      const gradesList = (await getGradesBySchool(res.locals.schoolId!))
        .filter((grade) => grade.migrationState !== "history_only");
      return res.json({ grades: gradesList });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/schools/:schoolId/grades
router.post(
  "/:schoolId/grades",
  requireSchoolContext,
  requireActiveSchool,
  requireLegacyPasspilotClassSource,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      const parsed = createGradeSchema.safeParse(req.body);
      if (!parsed.success) {
        return res
          .status(400)
          .json({ error: parsed.error.issues[0]?.message || "Invalid input" });
      }

      const grade = await createGrade({
        schoolId: res.locals.schoolId!,
        ...parsed.data,
      });
      return res.status(201).json({ grade });
    } catch (err) {
      next(err);
    }
  }
);

// PUT /api/schools/:schoolId/grades/:gradeId
router.put(
  "/:schoolId/grades/:gradeId",
  requireSchoolContext,
  requireActiveSchool,
  requireLegacyPasspilotClassSource,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      const existing = await getGradeById(param(req, "gradeId"));
      if (!existing || existing.schoolId !== res.locals.schoolId) {
        return res.status(404).json({ error: "Grade not found" });
      }
      const grade = await updateGrade(param(req, "gradeId"), req.body);
      if (!grade) {
        return res.status(404).json({ error: "Grade not found" });
      }
      return res.json({ grade });
    } catch (err) {
      next(err);
    }
  }
);

// DELETE /api/schools/:schoolId/grades/:gradeId
router.delete(
  "/:schoolId/grades/:gradeId",
  requireSchoolContext,
  requireActiveSchool,
  requireLegacyPasspilotClassSource,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      const existing = await getGradeById(param(req, "gradeId"));
      if (!existing || existing.schoolId !== res.locals.schoolId) {
        return res.status(404).json({ error: "Grade not found" });
      }
      const deleted = await deleteGrade(param(req, "gradeId"));
      if (!deleted) {
        return res.status(404).json({ error: "Grade not found" });
      }
      return res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// Teacher-Grade Assignments
// ============================================================================

// GET /api/schools/:schoolId/teacher-grades/:teacherId
router.get(
  "/:schoolId/teacher-grades/:teacherId",
  requireSchoolContext,
  requireActiveSchool,
  requireLegacyPasspilotClassSource,
  async (req, res, next) => {
    try {
      const teacherId = param(req, "teacherId");
      const role = await getRequestPassPilotRole(req, res);
      if (!isPassPilotManager(role) && teacherId !== req.authUser!.id) {
        return res.status(403).json({ error: "Insufficient permissions" });
      }
      if (!(await userBelongsToSchool(teacherId, res.locals.schoolId!))) {
        return res.status(404).json({ error: "Teacher not found" });
      }
      const assignments = await getTeacherGrades(teacherId);
      // Only expose assignments whose grade belongs to the caller's school.
      const scoped = assignments.filter(
        (a) => a.grade.schoolId === res.locals.schoolId && a.grade.migrationState !== "history_only"
      );
      return res.json({
        assignments: scoped.map((a) => ({
          id: a.teacherGrade.id,
          gradeId: a.teacherGrade.gradeId,
          gradeName: a.grade.name,
          assignedAt: a.teacherGrade.assignedAt,
        })),
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/schools/:schoolId/teacher-grades
router.post(
  "/:schoolId/teacher-grades",
  requireSchoolContext,
  requireActiveSchool,
  requireLegacyPasspilotClassSource,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      const { teacherId, gradeId } = req.body;
      if (!teacherId || !gradeId) {
        return res
          .status(400)
          .json({ error: "teacherId and gradeId required" });
      }

      // Both the grade and the teacher must belong to the caller's school.
      const grade = await getGradeById(gradeId);
      if (!grade || grade.schoolId !== res.locals.schoolId) {
        return res.status(404).json({ error: "Grade not found" });
      }
      const membership = await getMembershipByUserAndSchool(teacherId, res.locals.schoolId!);
      if (!membership) {
        return res.status(404).json({ error: "Teacher not found" });
      }

      const assignment = await assignTeacherGrade(teacherId, gradeId);
      return res.status(201).json({ assignment });
    } catch (err) {
      next(err);
    }
  }
);

// DELETE /api/schools/:schoolId/teacher-grades
router.delete(
  "/:schoolId/teacher-grades",
  requireSchoolContext,
  requireActiveSchool,
  requireLegacyPasspilotClassSource,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      const { teacherId, gradeId } = req.body;
      if (!teacherId || !gradeId) {
        return res
          .status(400)
          .json({ error: "teacherId and gradeId required" });
      }

      // The grade must belong to the caller's school before unassigning.
      const grade = await getGradeById(gradeId);
      if (!grade || grade.schoolId !== res.locals.schoolId) {
        return res.status(404).json({ error: "Grade not found" });
      }

      await removeTeacherGrade(teacherId, gradeId);
      return res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
