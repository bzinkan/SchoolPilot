import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { calculateInvoice, PRODUCT_PRICING } from "../config/pricing.js";
import { schools, productLicenses } from "../schema/core.js";
import { auditLogs } from "../schema/shared.js";
import { onboardingError, type OnboardingState } from "./onboardingPolicy.js";
import type { OnboardingTx } from "./schoolOnboarding.js";

type Pricing = ReturnType<typeof calculateInvoice>;
type AnnualOrder = {
  schoolName: string;
  customerId: string;
  metadata: Record<string, string>;
  pricing: Pricing;
  daysUntilDue: number;
  idempotencyKey?: string;
};

function sameProducts(input: unknown, products: string[]) {
  return Array.isArray(input) && input.length === products.length &&
    new Set(input).size === products.length && products.every(product => input.includes(product));
}

function normalizedName(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").toLowerCase() : "";
}

function poFields(body: unknown) {
  return body && typeof body === "object" ? body as Record<string, unknown> : {};
}

/** The buyer token identifies the purchasing contact. Never trust a posted email. */
export function checkPurchaseOrder(state: OnboardingState, body: unknown): string[] {
  const po = poFields(body);
  const { quote } = state;
  const differences = [];
  if (typeof po.poRef !== "string" || !po.poRef.trim() || po.poRef.length > 80 ||
      /[\r\n\t]/.test(po.poRef)) differences.push("PO number");
  if (po.version !== quote.version) differences.push("quote version");
  if (normalizedName(po.schoolName) !== normalizedName(state.schoolName)) differences.push("school");
  if (!sameProducts(po.products, quote.products)) differences.push("products");
  if (po.studentCount !== quote.studentCount) differences.push("student count");
  if (po.totalCents !== quote.totalCents) differences.push("annual total");
  return differences;
}

// An extra-student invoice that was corrected after it was paid leaves a credit
// on the school's Stripe account, which Stripe takes off its next invoice.
const accountCreditUsed = ({ starting_balance: before, ending_balance: after }: Stripe.Invoice) =>
  Math.max(0, (after ?? 0) - (before ?? 0));

// The webhook signature authenticates the event. Bind it to our persisted invoice
// and customer too, so a manually created Stripe invoice cannot grant a purchase.
export function classifyPaidInvoice(state: OnboardingState, invoice: Stripe.Invoice) {
  const meta = invoice.metadata;
  const customerId = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
  const { quote } = state;
  if (state.decision !== "approved" || !state.verified || !state.emailVerified ||
      !state.schoolId || !state.invoiceId || !state.stripeCustomerId ||
      quote.currency !== "usd" || !meta || meta.schoolId !== state.schoolId || meta.onboardingId !== state.id ||
      state.invoiceQuoteVersion !== quote.version || meta.quoteVersion !== quote.version ||
      meta.studentCount !== String(quote.studentCount) ||
      !sameProducts(meta.products?.split(","), quote.products) ||
      !invoice.id || customerId !== state.stripeCustomerId || invoice.status !== "paid" ||
      invoice.currency !== "usd" || invoice.total !== quote.totalCents ||
      invoice.amount_paid + accountCreditUsed(invoice) !== quote.totalCents ||
      invoice.amount_remaining !== 0) return "reject";
  if (invoice.id === state.invoiceId && meta.purpose === "onboarding") {
    return state.paidAt ? "duplicate" : "purchase";
  }
  if (meta.purpose !== "renewal" || !state.termStart || !state.renewalAt || !state.paidAt) return "reject";
  if (invoice.id === state.lastRenewalInvoiceId && meta.renewalFor === state.lastRenewalFor) return "duplicate";
  return invoice.id === state.renewalInvoiceId && meta.renewalFor === state.renewalAt ? "renewal" : "reject";
}

/** Both the Super Admin invoice and the approved application use the same line builder. */
export async function issueAnnualInvoice(stripe: Stripe, order: AnnualOrder) {
  const { pricing, customerId, metadata, idempotencyKey } = order;
  const options = (operation: string) => idempotencyKey
    ? { idempotencyKey: idempotencyKey + ":" + operation } : undefined;
  const invoice = await stripe.invoices.create({
    customer: customerId,
    auto_advance: false,
    collection_method: "send_invoice",
    days_until_due: order.daysUntilDue,
    metadata,
    custom_fields: [
      { name: "School", value: order.schoolName.slice(0, 30) },
      { name: "Products", value: pricing.lineItems.map(item => item.label).join(", ").slice(0, 30) },
    ],
    ...(metadata.purpose === "onboarding" ? {
      footer: "The annual term starts when the first product goes live. All products share that renewal date.",
    } : {}),
  }, options("draft"));
  const target = { customer: customerId, invoice: invoice.id };
  for (const item of pricing.lineItems) {
    const product = PRODUCT_PRICING[item.product].stripeProductId;
    if (item.baseCents > 0) {
      await stripe.invoiceItems.create({
        ...target, price_data: { product, currency: "usd", unit_amount: item.baseCents },
        quantity: 1, description: item.label + " — Annual Base Fee",
      }, options("base-" + item.product));
    }
    if (item.perStudentTotalCents > 0) {
      await stripe.invoiceItems.create({
        ...target, price_data: { product, currency: "usd", unit_amount: item.perStudentCents },
        quantity: item.studentCount,
        description: item.label + " — Per-Student License ($" + item.perStudentDollars.toFixed(2) + "/student)",
      }, options("seats-" + item.product));
    }
  }
  for (const addon of pricing.addonItems) {
    await stripe.invoiceItems.create({
      ...target, price_data: {
        product: PRODUCT_PRICING.CLASSPILOT.stripeProductId, currency: "usd", unit_amount: addon.unitAmountCents,
      },
      quantity: addon.quantity, description: addon.description,
    }, options("addon-" + addon.key));
  }
  for (const adjustment of pricing.adjustmentItems) {
    await stripe.invoiceItems.create({
      ...target, currency: "usd", amount: adjustment.totalCents, description: adjustment.description,
    }, options(adjustment.key));
  }
  const final = await stripe.invoices.finalizeInvoice(invoice.id, {}, options("finalize"));
  if (idempotencyKey && (final.id !== invoice.id || final.total !== pricing.totalCents ||
      final.currency !== "usd" || !final.hosted_invoice_url)) {
    throw new Error("Unexpected finalized invoice. Check the saved order before sending it.");
  }
  // Nothing is left to send when a credit on the account covered all of it.
  if (final.status !== "paid") await stripe.invoices.sendInvoice(invoice.id, {}, options("send"));
  return final;
}

function approvedOrder(state: OnboardingState) {
  if (!state.schoolId || !state.emailVerified || !state.verified || state.decision !== "approved") {
    onboardingError(403, "SchoolPilot approval is required before purchase.");
  }
  const { products, version, studentCount, totalCents, currency } = state.quote;
  if (!version || !products.length || new Set(products).size !== products.length ||
      !products.every(p => Object.hasOwn(PRODUCT_PRICING, p)) ||
      !Number.isSafeInteger(studentCount) || studentCount < 1 || currency !== "usd") {
    onboardingError(409, "A valid school quote is required.");
  }
  const pricing = calculateInvoice(products, studentCount);
  if (totalCents !== pricing.totalCents) onboardingError(409, "Please request an updated quote.");
  const metadata = { schoolId: state.schoolId, onboardingId: state.id, quoteVersion: version,
    studentCount: String(studentCount), products: products.join(",") };
  return { pricing, metadata, schoolId: state.schoolId };
}

function auditOrder(tx: OnboardingTx, schoolId: string, action: string, metadata: Record<string, unknown>) {
  return tx.insert(auditLogs).values({
    schoolId, userId: "system", action, entityType: "school", entityId: schoolId, metadata,
  });
}

export async function createOnboardingInvoice(state: OnboardingState, tx: OnboardingTx): Promise<void> {
  const { pricing, metadata, schoolId } = approvedOrder(state);
  if (state.invoiceId) {
    if (!state.invoiceUrl || !state.stripeCustomerId || state.invoiceQuoteVersion !== state.quote.version) {
      onboardingError(409, "The existing invoice requires review.");
    }
    return;
  }
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || !process.env.STRIPE_WEBHOOK_SECRET) onboardingError(503, "Invoicing is unavailable. Please try again later.");
  const StripeClient = (await import("stripe")).default;
  const stripe = new StripeClient(key, { timeout: 10000, maxNetworkRetries: 1 });
  const idempotencyKey = "onboarding:" + state.id + ":" + state.quote.version;
  const [school] = await tx.select({ customer: schools.stripeCustomerId }).from(schools)
    .where(and(eq(schools.id, schoolId), isNull(schools.deletedAt))).for("update");
  if (!school || (school.customer && school.customer !== state.stripeCustomerId)) {
    onboardingError(409, "The billing account requires review.");
  }
  let customerId = state.stripeCustomerId;
  let invoice;
  try {
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: state.billingEmail, name: state.schoolName, metadata: { schoolId, onboardingId: state.id },
      }, { idempotencyKey: idempotencyKey + ":customer" });
      customerId = customer.id;
    }
    invoice = await issueAnnualInvoice(stripe, {
      customerId, schoolName: state.schoolName, daysUntilDue: 30, idempotencyKey, pricing,
      metadata: { ...metadata, purpose: "onboarding" },
    });
  } catch {
    onboardingError(502, "Could not confirm the invoice. Please retry this order.");
  }
  await tx.update(schools).set({ stripeCustomerId: customerId, billingEmail: state.billingEmail })
    .where(eq(schools.id, schoolId));
  state.stripeCustomerId = customerId;
  state.invoiceId = invoice.id;
  state.invoiceUrl = invoice.hosted_invoice_url!;
  state.invoiceQuoteVersion = state.quote.version;
  await auditOrder(tx, schoolId, "billing.invoice_sent", {
    ...metadata, invoiceId: invoice.id, amount: pricing.totalCents, adjustmentItems: pricing.adjustmentItems,
  });
}

// Caller verifies the buyer's short-lived, school- and quote-bound access link.
export async function acceptOnboardingPo(state: OnboardingState, tx: OnboardingTx, body: unknown): Promise<void> {
  const { schoolId } = approvedOrder(state);
  const differences = checkPurchaseOrder(state, body);
  if (differences.length) onboardingError(422, "Check the following PO details: " + differences.join(", ") + ".");
  const poRef = String(poFields(body).poRef).trim();
  if (state.poAcceptedAt) {
    if (state.poRef === poRef) return;
    onboardingError(409, "This order already has an accepted PO.");
  }
  if (state.paidAt) onboardingError(409, "This invoice has already been paid.");
  await createOnboardingInvoice(state, tx);
  state.poRef = poRef;
  state.poAcceptedAt = new Date().toISOString();
  await auditOrder(tx, schoolId, "billing.po_accepted", {
    onboardingId: state.id, invoiceId: state.invoiceId, quoteVersion: state.quote.version,
    amount: state.quote.totalCents, acceptedAt: state.poAcceptedAt, actor: "verified_buyer",
  });
}

export async function issueOnboardingRenewal(stripe: Stripe, schoolId: string, email: string,
    products: string[], studentCount: number, pricing: Pricing, daysUntilDue: number, customerId: string | null) {
  const { mutateOnboardingBySchool } = await import("./schoolOnboarding.js");
  return mutateOnboardingBySchool(schoolId, async (state) => {
    const { metadata } = approvedOrder(state);
    if (metadata.schoolId !== schoolId || state.invoiceQuoteVersion !== metadata.quoteVersion ||
        !state.termStart || !state.renewalAt || !state.paidAt || !customerId ||
        customerId !== state.stripeCustomerId || state.billingEmail !== email ||
        !sameProducts(products, state.quote.products) || studentCount !== state.quote.studentCount ||
        pricing.totalCents !== state.quote.totalCents || pricing.addonItems.length) {
      onboardingError(409, "Use the approved onboarding order. Only the unchanged paid plan can be renewed.");
    }
    if (state.renewalInvoiceId) onboardingError(409, "An invoice already exists for this renewal.");
    const invoice = await issueAnnualInvoice(stripe, {
      schoolName: state.schoolName, customerId, pricing, daysUntilDue,
      metadata: { ...metadata, purpose: "renewal", renewalFor: state.renewalAt },
      idempotencyKey: "renewal:" + state.id + ":" + state.renewalAt,
    });
    state.renewalInvoiceId = invoice.id;
    return invoice;
  }, false);
}

// A renewal extends only access already granted. The purchase path leaves all
// dates and license decisions to the onboarding activation transaction. The
// renewal pays for the quoted students only, so the seats return to that count
// and extra students billed for the old term come up again for the new one.
async function renewActiveProducts(tx: OnboardingTx, state: OnboardingState, schoolId: string) {
  const current = new Date(state.renewalAt!);
  const next = new Date(current);
  next.setUTCFullYear(current.getUTCFullYear() + 1);
  if (next.getUTCMonth() !== current.getUTCMonth()) next.setUTCDate(0);
  const [renewed] = await tx.update(schools).set({
    activeUntil: next, maxLicenses: state.quote.studentCount,
  }).where(and(
    eq(schools.id, schoolId), eq(schools.status, "active"), eq(schools.isActive, true),
    isNull(schools.disabledAt), eq(schools.activeUntil, current),
  )).returning({ id: schools.id });
  if (!renewed) onboardingError(409, "The school term changed. Review this renewal.");
  const { supersedeOpenSeatInvoices } = await import("./schoolSeats.js");
  await supersedeOpenSeatInvoices(tx, schoolId, new Date());
  await tx.update(productLicenses).set({ expiresAt: next }).where(and(
    eq(productLicenses.schoolId, schoolId), eq(productLicenses.status, "active"),
    inArray(productLicenses.product, state.quote.products), eq(productLicenses.expiresAt, current),
  ));
  state.lastRenewalFor = state.renewalAt;
  state.lastRenewalInvoiceId = state.renewalInvoiceId;
  delete state.renewalInvoiceId;
  state.renewalAt = next.toISOString();
}

export async function receiveOnboardingPayment(schoolId: string, invoice: Stripe.Invoice) {
  const { mutateOnboardingBySchool } = await import("./schoolOnboarding.js");
  const handled = await mutateOnboardingBySchool(schoolId, async (state, tx) => {
    const kind = classifyPaidInvoice(state, invoice);
    if (kind === "reject" || state.schoolId !== schoolId) {
      onboardingError(409, "This invoice does not match the approved school order.");
    }
    if (kind === "duplicate") return true;
    const paidAt = invoice.status_transitions?.paid_at
      ? new Date(invoice.status_transitions.paid_at * 1000) : new Date();
    const [saved] = await tx.update(schools).set({
      lastPaymentDate: paidAt, lastPaymentAmount: invoice.amount_paid, updatedAt: new Date(),
      totalPaid: sql`COALESCE(${schools.totalPaid}, 0) + ${invoice.amount_paid}`,
    }).where(and(eq(schools.id, schoolId), isNull(schools.deletedAt),
      eq(schools.stripeCustomerId, state.stripeCustomerId!))).returning({ id: schools.id });
    if (!saved) onboardingError(409, "The invoice customer does not match this school.");
    if (kind === "purchase") state.paidAt = paidAt.toISOString();
    else await renewActiveProducts(tx, state, schoolId);
    // The approved order names every app bought, before any of them is live. It
    // never includes after-hours monitoring.
    const { recordPaidOrder } = await import("./schoolYearlyOrders.js");
    await recordPaidOrder(tx, "onboarding", {
      schoolId, stripeInvoiceId: invoice.id, products: state.quote.products,
      studentCount: state.quote.studentCount, afterHours: false,
    });
    await auditOrder(tx, schoolId, "billing.invoice_paid", {
      invoiceId: invoice.id, onboardingId: state.id, quoteVersion: state.quote.version,
      amountPaid: invoice.amount_paid, products: state.quote.products, studentCount: state.quote.studentCount, kind,
    });
    return true;
  });
  if (handled === undefined && (invoice.metadata?.onboardingId || invoice.metadata?.quoteVersion)) {
    onboardingError(409, "The onboarding invoice requires a matching application.");
  }
  return handled === true;
}
