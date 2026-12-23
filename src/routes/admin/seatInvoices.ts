import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { authenticate } from "../../middleware/authenticate.js";
import { requireSuperAdmin } from "../../middleware/requireRole.js";
import { bindTenantContext } from "../../middleware/tenantContext.js";
import { logAudit } from "../../services/audit.js";
import { MAXIMUM_INVOICE_CENTS } from "../../services/schoolSeatMath.js";
import {
  SeatInvoiceError,
  discardSeatInvoice,
  listSeatInvoices,
  seatInvoiceView,
  updateSeatInvoice,
} from "../../services/schoolSeats.js";
import { checkSeatInvoice, sendSeatInvoice } from "../../services/seatInvoiceStripe.js";
import { getStripe } from "../../services/stripeClient.js";

const router = Router();

const auth = [authenticate, requireSuperAdmin, bindTenantContext] as const;
// Sending waits on Stripe, so it takes a database connection only around each
// step instead of holding one for the whole request.
const authWithoutTenantBinding = [authenticate, requireSuperAdmin] as const;

const revisionSchema = z.object({ revision: z.number().int().positive() }).strict();
const changesSchema = revisionSchema.extend({
  extraStudents: z.number().int().min(1).max(100_000).optional(),
  monthsLeft: z.number().int().min(1).max(60).optional(),
  yearlyCents: z.number().int().min(1).max(MAXIMUM_INVOICE_CENTS).optional(),
  includeAfterHours: z.boolean().optional(),
}).strict();

function handle(operation: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return async (req, res, next) => {
    try {
      await operation(req, res);
    } catch (error) {
      if (error instanceof SeatInvoiceError) {
        res.status(error.status).json({ error: error.message, code: error.code });
      } else if (error instanceof z.ZodError) {
        res.status(400).json({ error: "Check the numbers and try again", code: "INVALID" });
      } else next(error);
    }
  };
}

const idOf = (req: Request) => String(req.params.id ?? "");
const actorOf = (req: Request) => req.authUser!.id;

router.get("/", ...auth, handle(async (req, res) => {
  const schoolId = typeof req.query.schoolId === "string" ? req.query.schoolId : undefined;
  res.setHeader("Cache-Control", "no-store");
  res.json({ invoices: await listSeatInvoices({ schoolId }) });
}));

router.patch("/:id", ...auth, handle(async (req, res) => {
  const { revision, ...changes } = changesSchema.parse(req.body);
  const invoice = await updateSeatInvoice(idOf(req), revision, changes);
  await logAudit({
    schoolId: invoice.schoolId,
    userId: actorOf(req),
    action: "billing.extra_seats_invoice_changed",
    entityType: "school_seat_invoice",
    entityId: invoice.id,
    changes,
  });
  res.json({ invoice: seatInvoiceView(invoice) });
}));

router.post("/:id/discard", ...auth, handle(async (req, res) => {
  const { revision } = revisionSchema.parse(req.body);
  const invoice = await discardSeatInvoice(idOf(req), revision);
  await logAudit({
    schoolId: invoice.schoolId,
    userId: actorOf(req),
    action: "billing.extra_seats_invoice_discarded",
    entityType: "school_seat_invoice",
    entityId: invoice.id,
    metadata: { billingMonth: invoice.billingMonth, extraStudents: invoice.extraStudents },
  });
  res.json({ invoice: seatInvoiceView(invoice) });
}));

router.post("/:id/send", ...authWithoutTenantBinding, handle(async (req, res) => {
  const { revision } = revisionSchema.parse(req.body);
  const stripe = await getStripe();
  if (!stripe) return res.status(503).json({ error: "Stripe not configured" });
  const invoice = await sendSeatInvoice(stripe, { id: idOf(req), revision, actorId: actorOf(req) });
  return res.json({ invoice: seatInvoiceView(invoice) });
}));

router.post("/:id/check", ...authWithoutTenantBinding, handle(async (req, res) => {
  const stripe = await getStripe();
  if (!stripe) return res.status(503).json({ error: "Stripe not configured" });
  const invoice = await checkSeatInvoice(stripe, { id: idOf(req), actorId: actorOf(req) });
  return res.json({ invoice: seatInvoiceView(invoice) });
}));

export default router;
