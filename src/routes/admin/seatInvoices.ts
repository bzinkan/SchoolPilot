import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { PRODUCT_PRICING, type ProductKey } from "../../config/pricing.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requireSuperAdmin } from "../../middleware/requireRole.js";
import { bindTenantContext } from "../../middleware/tenantContext.js";
import { logAudit } from "../../services/audit.js";
import { MAXIMUM_INVOICE_CENTS } from "../../services/schoolSeatMath.js";
import {
  SeatInvoiceError,
  discardSeatInvoice,
  listOrdersToConfirm,
  listSeatInvoices,
  seatInvoiceView,
  updateSeatInvoice,
} from "../../services/schoolSeats.js";
import {
  cancelSeatInvoice,
  correctSeatInvoice,
  finishCorrection,
  previewCorrection,
} from "../../services/seatInvoiceCredits.js";
import { confirmYearlyOrder, yearlyOrderView } from "../../services/schoolYearlyOrders.js";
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
}).strict();
const correctionSchema = revisionSchema.extend({
  // None at all for an invoice that should not have been there.
  extraStudents: z.number().int().min(0).max(100_000).optional(),
  monthsLeft: z.number().int().min(1).max(60).optional(),
  yearlyCents: z.number().int().min(0).max(MAXIMUM_INVOICE_CENTS).optional(),
}).strict();
const approvalSchema = correctionSchema.extend({
  // The credit that was on screen when it was approved.
  creditCents: z.number().int().min(1),
  reason: z.string().trim().min(3).max(200),
}).strict();
const products = Object.keys(PRODUCT_PRICING) as [ProductKey, ...ProductKey[]];
const orderSchema = z.object({
  products: z.array(z.enum(products)).min(1).max(products.length)
    .refine((chosen) => new Set(chosen).size === chosen.length),
  studentCount: z.number().int().min(1).max(100_000),
  afterHours: z.boolean(),
  seenOrderId: z.string().nullable(),
  seenSeats: z.number().int().nullable(),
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
  const [invoices, toConfirm] = await Promise.all([
    listSeatInvoices({ schoolId }),
    schoolId ? [] : listOrdersToConfirm(),
  ]);
  res.json({ invoices, toConfirm });
}));

// What a school bought for the year, confirmed or corrected by hand.
router.put("/yearly-orders/:id", ...auth, handle(async (req, res) => {
  const { order, previousSeats } = await confirmYearlyOrder({
    ...orderSchema.parse(req.body), schoolId: idOf(req), actorId: actorOf(req),
  });
  const { products: apps, studentCount, afterHours } = order;
  await logAudit({
    schoolId: order.schoolId,
    userId: actorOf(req),
    action: "billing.yearly_order_confirmed",
    entityType: "school",
    entityId: order.schoolId,
    changes: { products: apps, afterHours, maxLicenses: { from: previousSeats, to: studentCount } },
  });
  res.json({ order: yearlyOrderView(order) });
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

router.post("/:id/correction-preview", ...auth, handle(async (req, res) => {
  const { revision, ...changes } = correctionSchema.parse(req.body);
  res.json({ correction: await previewCorrection({ id: idOf(req), revision, changes }) });
}));

router.post("/:id/correct", ...authWithoutTenantBinding, handle(async (req, res) => {
  const { revision, creditCents, reason, ...changes } = approvalSchema.parse(req.body);
  const stripe = await getStripe();
  if (!stripe) return res.status(503).json({ error: "Stripe not configured" });
  const invoice = await correctSeatInvoice(stripe, {
    id: idOf(req), revision, changes, amountCents: creditCents, reason, actorId: actorOf(req),
  });
  return res.json({ invoice: seatInvoiceView(invoice) });
}));

router.post("/:id/finish-correction", ...authWithoutTenantBinding, handle(async (req, res) => {
  const stripe = await getStripe();
  if (!stripe) return res.status(503).json({ error: "Stripe not configured" });
  const invoice = await finishCorrection(stripe, { id: idOf(req), actorId: actorOf(req) });
  return res.json({ invoice: seatInvoiceView(invoice) });
}));

router.post("/:id/cancel", ...authWithoutTenantBinding, handle(async (req, res) => {
  const { revision } = revisionSchema.parse(req.body);
  const stripe = await getStripe();
  if (!stripe) return res.status(503).json({ error: "Stripe not configured" });
  const invoice = await cancelSeatInvoice(stripe, { id: idOf(req), revision, actorId: actorOf(req) });
  return res.json({ invoice: seatInvoiceView(invoice) });
}));

export default router;
