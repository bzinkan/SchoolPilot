import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import {
  applySchoolBillingPayment,
  getSchoolById,
  updateSchool,
  getProductLicenses,
} from "../../services/storage.js";
import { logAudit } from "../../services/audit.js";
import { calculateInvoice, PRODUCT_PRICING, type ProductKey } from "../../config/pricing.js";
import { issueAnnualInvoice, issueOnboardingRenewal, receiveOnboardingPayment } from "../../services/onboardingBilling.js";
import { OnboardingError } from "../../services/onboardingPolicy.js";
import { recordSeatInvoiceEvent, seatInvoiceReference } from "../../services/seatInvoiceStripe.js";
import { AFTER_HOURS_METADATA_KEY, afterHoursFromMetadata } from "../../services/schoolYearlyOrders.js";
import { getStripe } from "../../services/stripeClient.js";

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

// POST /api/admin/billing/stripe/webhook - Stripe webhook handler
router.post(
  "/stripe/webhook",
  async (req, res, next) => {
    try {
      const stripe = await getStripe();
      const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

      if (!stripe || !webhookSecret) {
        return res.status(503).json({ error: "Stripe not configured" });
      }

      const sig = req.headers["stripe-signature"] as string;
      const rawBody = (req as any).rawBody;

      if (!rawBody || !sig) {
        return res.status(400).json({ error: "Missing signature or body" });
      }

      let event;
      try {
        event = stripe.webhooks.constructEvent(rawBody, sig, webhookSecret);
      } catch (err: any) {
        console.error("[Stripe] Webhook signature verification failed");
        return res.status(400).json({ error: "Webhook signature invalid" });
      }

      switch (event.type) {
        // Plans are activated by paid invoices only. Stripe keeps a Checkout
        // Session open for up to 24 hours, so one opened before self-serve
        // checkout was removed can still complete. Record it for manual
        // follow-up and leave the school's plan and seats unchanged.
        case "checkout.session.completed": {
          const session = event.data.object as any;
          const schoolId = session.metadata?.schoolId;
          const amountPaid = session.amount_total || 0;

          if (schoolId) {
            await logAudit({
              schoolId,
              userId: "system",
              action: "billing.checkout_needs_review",
              entityType: "school",
              entityId: schoolId,
              metadata: {
                sessionId: session.id,
                amountPaid,
                stripeCustomerId: session.customer ? String(session.customer) : null,
                stripeSubscriptionId: session.subscription ? String(session.subscription) : null,
              },
            });
          }

          console.warn(JSON.stringify({
            event: "stripe_checkout_needs_review",
            amountCents: amountPaid,
            tenantResolved: Boolean(schoolId),
          }));
          break;
        }

        case "invoice.paid": {
          const invoice = event.data.object;
          // Extra-student invoices only add seats. They must never reach the
          // yearly branch below, which extends the plan and resets the seats.
          const extraSeats = seatInvoiceReference(invoice);
          if (extraSeats) {
            await recordSeatInvoiceEvent(extraSeats, "paid", { amountPaidCents: invoice.amount_paid || 0 });
            break;
          }
          const schoolId = invoice.metadata?.schoolId;
          if (schoolId && await receiveOnboardingPayment(schoolId, invoice)) break;
          const studentCount = parseInt(invoice.metadata?.studentCount || "0", 10);
          const amountPaid = invoice.amount_paid || 0;
          const products = (invoice.metadata?.products || "").split(",").filter(Boolean);

          if (schoolId) {
            const now = new Date();
            const activeUntil = new Date(now);
            activeUntil.setFullYear(activeUntil.getFullYear() + 1);

            // Set plan tier based on product count
            const planTier = products.length >= 3 ? "enterprise" : products.length >= 2 ? "pro" : "basic";

            const applied = await applySchoolBillingPayment({
              schoolId,
              paidThrough: activeUntil,
              amountPaid,
              planTier,
              now,
              studentCount: studentCount || undefined,
              stripeSubscriptionId: String(("subscription" in invoice && invoice.subscription) || invoice.id),
              products,
              stripeInvoiceId: invoice.id,
              afterHours: afterHoursFromMetadata(invoice.metadata),
            });
            // Stripe repeats events. The first one did all of this.
            if (applied?.alreadyApplied) break;

            await logAudit({
              schoolId,
              userId: "system",
              action: "billing.invoice_paid",
              entityType: "school",
              entityId: schoolId,
              metadata: { invoiceId: invoice.id, amountPaid, studentCount, products },
            });

            console.log(JSON.stringify({ event: "stripe_invoice_paid", amountCents: amountPaid, productCount: products.length }));
          } else {
            console.log("[Stripe] Invoice paid without a resolved tenant");
          }
          break;
        }

        case "invoice.voided": {
          const extraSeats = seatInvoiceReference(event.data.object as any);
          if (extraSeats) await recordSeatInvoiceEvent(extraSeats, "voided");
          break;
        }

        case "invoice.payment_failed": {
          const invoice = event.data.object as any;
          // The yearly plan is paid for, so the school does not go past due.
          const extraSeats = seatInvoiceReference(invoice);
          if (extraSeats) {
            await recordSeatInvoiceEvent(extraSeats, "payment_failed");
            break;
          }
          const schoolId = invoice.metadata?.schoolId;

          if (schoolId && !invoice.metadata?.onboardingId) {
            await updateSchool(schoolId, { planStatus: "past_due" }, "system");

            await logAudit({
              schoolId,
              userId: "system",
              action: "billing.payment_failed",
              entityType: "school",
              entityId: schoolId,
              metadata: { invoiceId: invoice.id },
            });

            console.log("[Stripe] Payment failed for a resolved tenant");
          }
          break;
        }

        case "customer.subscription.deleted": {
          const subscription = event.data.object as any;
          const schoolId = subscription.metadata?.schoolId;

          if (schoolId) {
            await updateSchool(schoolId, {
              planStatus: "canceled",
              stripeSubscriptionId: null,
            }, "system");

            await logAudit({
              schoolId,
              userId: "system",
              action: "billing.subscription_canceled",
              entityType: "school",
              entityId: schoolId,
            });
          }

          console.log("[Stripe] Subscription cancelled");
          break;
        }
      }

      return res.json({ received: true });
    } catch (err) {
      if (err instanceof OnboardingError) return res.status(err.status).json({ error: err.message });
      next(err);
    }
  }
);

// POST /api/admin/billing/schools/:id/send-invoice - Create and send a Stripe invoice
router.post(
  "/schools/:id/send-invoice",
  authenticate,
  requireSuperAdmin,
  async (req, res, next) => {
    try {
      const stripe = await getStripe();
      if (!stripe) {
        return res.status(503).json({ error: "Stripe not configured" });
      }

      const school = await getSchoolById(param(req, "id"));
      if (!school) {
        return res.status(404).json({ error: "School not found" });
      }

      const {
        studentCount,
        products: requestedProducts,
        daysUntilDue = 30,
        billingEmail,
        has24x7Monitoring,
        mailpilotAddonCents,
        mailpilotAddonDescription,
      } = req.body;

      if (!studentCount || studentCount < 1) {
        return res.status(400).json({ error: "studentCount required" });
      }


      // Determine which products to invoice
      let invoiceProducts: ProductKey[];
      if (Array.isArray(requestedProducts) && requestedProducts.length > 0) {
        invoiceProducts = requestedProducts.filter(
          (p: string) => p in PRODUCT_PRICING
        ) as ProductKey[];
      } else {
        const licenses = await getProductLicenses(school.id);
        invoiceProducts = licenses
          .filter((l) => l.status === "active")
          .map((l) => l.product as ProductKey)
          .filter((p) => p in PRODUCT_PRICING);
      }

      if (invoiceProducts.length === 0) {
        return res.status(400).json({ error: "No active products to invoice for" });
      }

      const email = billingEmail || school.billingEmail;
      if (!email) {
        return res.status(400).json({ error: "billingEmail required (none on school record)" });
      }

      const customMailpilotAddonCents = Math.max(0, Math.round(Number(mailpilotAddonCents || 0)));
      if (customMailpilotAddonCents > 0 && !school.classpilotEmailMonitoring && !school.mailpilotEntitled) {
        return res.status(400).json({ error: "MailPilot add-on can only be invoiced after MailPilot is enabled for the school" });
      }

      // Calculate pricing
      const pricing = calculateInvoice(invoiceProducts, studentCount, {
        has24x7Monitoring: !!has24x7Monitoring,
        mailpilotAddonCents: customMailpilotAddonCents,
        mailpilotAddonDescription,
      });

      let customerId = school.stripeCustomerId;
      let invoice = await issueOnboardingRenewal(stripe, school.id, email, invoiceProducts,
        studentCount, pricing, daysUntilDue, customerId);
      if (invoice === undefined) {
        // Existing schools keep their Super Admin invoice flow.
        if (!customerId) {
          const customer = await stripe.customers.create({
            email, name: school.name, metadata: { schoolId: school.id },
          });
          customerId = customer.id;
          await updateSchool(school.id, { stripeCustomerId: customerId, billingEmail: email });
        }
        invoice = await issueAnnualInvoice(stripe, {
          schoolName: school.name, customerId, pricing, daysUntilDue,
          metadata: {
            schoolId: school.id, studentCount: String(studentCount), products: invoiceProducts.join(","),
            [AFTER_HOURS_METADATA_KEY]: has24x7Monitoring ? "yes" : "no",
          },
        });
      }

      await logAudit({
        schoolId: school.id,
        userId: req.authUser?.id || "system",
        action: "billing.invoice_sent",
        entityType: "school",
        entityId: school.id,
        metadata: {
          invoiceId: invoice.id,
          amount: pricing.totalCents,
          studentCount,
          products: invoiceProducts,
          addonItems: pricing.addonItems,
          adjustmentItems: pricing.adjustmentItems,
          discountRate: pricing.discountRate,
        },
      });

      return res.json({
        success: true,
        invoiceId: invoice.id,
        invoiceUrl: invoice.hosted_invoice_url || "",
        customerId,
        pricing,
      });
    } catch (err) {
      if (err instanceof OnboardingError) return res.status(err.status).json({ error: err.message });
      next(err);
    }
  }
);

// GET /api/admin/billing/schools/:id/billing - Get billing info with Stripe invoices
// Frontend calls: POST /api/super-admin/billing/schools/:id/billing
router.get(
  "/schools/:id/billing",
  authenticate,
  requireSuperAdmin,
  async (req, res, next) => {
    try {
      const school = await getSchoolById(param(req, "id"));
      if (!school) {
        return res.status(404).json({ error: "School not found" });
      }

      const billing = {
        billingEmail: school.billingEmail,
        stripeCustomerId: school.stripeCustomerId,
        planStatus: school.planStatus,
        planTier: school.planTier,
        status: school.status,
        activeUntil: school.activeUntil,
        totalPaid: school.totalPaid,
        lastPaymentAmount: school.lastPaymentAmount,
        lastPaymentDate: school.lastPaymentDate,
      };

      // If Stripe is configured and customer exists, fetch invoices
      const stripe = await getStripe();
      if (stripe && school.stripeCustomerId) {
        try {
          const invoices = await stripe.invoices.list({
            customer: school.stripeCustomerId,
            limit: 50,
          });
          return res.json({
            ...billing,
            invoices: invoices.data.map((inv) => ({
              id: inv.id,
              amount: inv.amount_paid || inv.total,
              status: inv.status,
              created: inv.created,
              hostedUrl: inv.hosted_invoice_url,
              dueDate: inv.due_date,
              paidAt: (inv as any).status_transitions?.paid_at || null,
              description: inv.description || null,
            })),
          });
        } catch {
          // Stripe lookup failed, return without invoices
        }
      }

      return res.json(billing);
    } catch (err) {
      next(err);
    }
  }
);

export default router;
