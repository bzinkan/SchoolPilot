import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type Stripe from "stripe";
import db from "../db.js";
import { PRODUCT_PRICING } from "../config/pricing.js";
import { runWithTenantContext } from "../middleware/tenantContext.js";
import { schools } from "../schema/core.js";
import { schoolSeatInvoices, type SchoolSeatInvoice } from "../schema/schoolSeats.js";
import { safeErrorMetadata } from "../util/safeLogging.js";
import { logAudit } from "./audit.js";
import {
  MAXIMUM_INVOICE_CENTS,
  MINIMUM_INVOICE_CENTS,
  parseSeatProducts,
  seatInvoiceTotalCents,
} from "./schoolSeatMath.js";
import {
  SeatInvoiceError,
  applySeatInvoicePayment,
  voidSeatInvoice,
  type SeatInvoiceOutcome,
} from "./schoolSeats.js";
import { updateSchool } from "./storage.js";

const DAYS_UNTIL_DUE = 30;
/** A send older than this was interrupted and may be picked up again. */
const SEND_LEASE_MS = 5 * 60_000;

/**
 * Deliberately not `schoolId`: every version of the yearly webhook adds a year
 * to the plan of the school named under that key. An older app version ignores
 * these invoices instead.
 */
export const SCHOOL_KEY = "extraSeatsSchoolId";
export const INVOICE_KEY = "extraSeatsInvoiceId";

export const asSystem = <T>(operation: () => Promise<T>) => runWithTenantContext({ isSuper: true }, operation);

export interface SeatInvoiceReference {
  schoolId: string;
  seatInvoiceId: string;
  stripeInvoiceId: string;
}

/** Reads which extra-student invoice a Stripe invoice is, or null for any other. */
export function seatInvoiceReference(
  invoice: { id?: string | null; metadata?: Record<string, string> | null }
): SeatInvoiceReference | null {
  const schoolId = invoice.metadata?.[SCHOOL_KEY];
  const seatInvoiceId = invoice.metadata?.[INVOICE_KEY];
  return schoolId && seatInvoiceId && invoice.id
    ? { schoolId, seatInvoiceId, stripeInvoiceId: invoice.id }
    : null;
}

type SeatInvoiceEvent = "paid" | "payment_failed" | "voided";

/** Applies what Stripe reports about an extra-student invoice, from any source. */
export async function recordSeatInvoiceEvent(
  reference: SeatInvoiceReference,
  event: SeatInvoiceEvent,
  options: { amountPaidCents?: number; actorId?: string } = {}
): Promise<SeatInvoiceOutcome | { result: "noted" }> {
  return runWithTenantContext({ schoolId: reference.schoolId }, async () => {
    const outcome = event === "paid"
      ? await applySeatInvoicePayment({ ...reference, amountPaidCents: options.amountPaidCents ?? 0 })
      : event === "voided"
        ? await voidSeatInvoice(reference)
        : { result: "noted" as const };
    if (outcome.result === "already_applied") return outcome;
    await logAudit({
      schoolId: reference.schoolId,
      userId: options.actorId ?? "system",
      action: outcome.result === "unmatched"
        ? "billing.extra_seats_needs_review"
        : `billing.extra_seats_${event}`,
      entityType: "school_seat_invoice",
      entityId: reference.seatInvoiceId,
      metadata: {
        invoiceId: reference.stripeInvoiceId,
        event,
        ...(event === "paid" ? { amountPaid: options.amountPaidCents ?? 0 } : {}),
        ...(outcome.result === "applied" ? { seatsAdded: outcome.seatsAdded } : {}),
      },
    });
    if (outcome.result === "unmatched") {
      console.warn(JSON.stringify({ event: "stripe_extra_seats_needs_review", type: event }));
    }
    return outcome;
  });
}

export async function readInvoice(id: string): Promise<SchoolSeatInvoice> {
  const [invoice] = await db.select().from(schoolSeatInvoices).where(eq(schoolSeatInvoices.id, id));
  if (!invoice) throw new SeatInvoiceError(404, "NOT_FOUND", "Invoice not found");
  return invoice;
}

interface ClaimedInvoice {
  invoice: SchoolSeatInvoice;
  school: typeof schools.$inferSelect;
}

/** Marks the row as being sent, so two clicks can never make two invoices. */
async function claimForSending(id: string, revision: number): Promise<ClaimedInvoice> {
  const { schoolId } = await asSystem(() => readInvoice(id));
  return asSystem(() => db.transaction(async (tx) => {
    const [school] = await tx.select().from(schools).where(eq(schools.id, schoolId)).for("update");
    const [invoice] = await tx
      .select().from(schoolSeatInvoices).where(eq(schoolSeatInvoices.id, id)).for("update");
    if (!invoice || !school || school.deletedAt) {
      throw new SeatInvoiceError(404, "NOT_FOUND", "Invoice not found");
    }
    const interrupted = invoice.status === "sending"
      && (!invoice.sendingStartedAt || Date.now() - invoice.sendingStartedAt.getTime() > SEND_LEASE_MS);
    if (invoice.status === "sending" && !interrupted) {
      throw new SeatInvoiceError(409, "SENDING", "This invoice is already being sent");
    }
    if (invoice.status !== "prepared" && !interrupted) {
      throw new SeatInvoiceError(409, "NOT_PREPARED", "This invoice is no longer waiting to be sent");
    }
    if (invoice.revision !== revision) {
      throw new SeatInvoiceError(409, "STALE", "This invoice changed. Reload the page and try again");
    }
    // A later invoice is priced on top of this school's earlier ones.
    const [earlier] = await tx
      .select({ billingMonth: schoolSeatInvoices.billingMonth, status: schoolSeatInvoices.status })
      .from(schoolSeatInvoices)
      .where(and(
        eq(schoolSeatInvoices.schoolId, schoolId),
        inArray(schoolSeatInvoices.status, ["prepared", "sending"]),
        isNull(schoolSeatInvoices.supersededAt),
        lt(schoolSeatInvoices.billingMonth, invoice.billingMonth)
      ))
      .orderBy(asc(schoolSeatInvoices.billingMonth))
      .limit(1);
    if (earlier) {
      const step = earlier.status === "prepared" ? "Send or discard" : "Finish sending";
      throw new SeatInvoiceError(409, "EARLIER_FIRST", `${step} this school's ${monthLabel(earlier.billingMonth)} invoice first`);
    }
    if (!school.billingEmail) {
      throw new SeatInvoiceError(400, "NO_BILLING_EMAIL", "Set a billing email for this school first");
    }
    const totalCents = seatInvoiceTotalCents(invoice);
    if (totalCents === null) {
      throw new SeatInvoiceError(400, "NOT_PRICED", "Fill in the months left first");
    }
    if (totalCents < MINIMUM_INVOICE_CENTS) {
      throw new SeatInvoiceError(400, "TOTAL_TOO_SMALL", "Stripe does not collect invoices under $0.50");
    }
    if (totalCents > MAXIMUM_INVOICE_CENTS) {
      throw new SeatInvoiceError(400, "TOTAL_TOO_LARGE", "The total is too large for one invoice");
    }
    const now = new Date();
    const [claimed] = await tx
      .update(schoolSeatInvoices)
      .set({
        status: "sending",
        totalCents,
        sendAttempt: invoice.sendAttempt + 1,
        sendingStartedAt: now,
        revision: invoice.revision + 1,
        updatedAt: now,
      })
      .where(eq(schoolSeatInvoices.id, id))
      .returning();
    return { invoice: claimed!, school };
  }));
}

/** The row while this very attempt is sending it, and no later one took over. */
const thisAttempt = (claimed: SchoolSeatInvoice) => and(
  eq(schoolSeatInvoices.id, claimed.id),
  eq(schoolSeatInvoices.status, "sending"),
  eq(schoolSeatInvoices.sendAttempt, claimed.sendAttempt)
);

function updateSending(
  claimed: SchoolSeatInvoice,
  values: Partial<typeof schoolSeatInvoices.$inferInsert>
): Promise<SchoolSeatInvoice | undefined> {
  return asSystem(async () => {
    const [saved] = await db
      .update(schoolSeatInvoices)
      .set({ ...values, updatedAt: new Date() })
      .where(thisAttempt(claimed))
      .returning();
    return saved;
  });
}

export async function ensureCustomer(stripe: Stripe, school: ClaimedInvoice["school"]): Promise<string> {
  if (school.stripeCustomerId) {
    // Stripe emails the address on its own customer record, which stays behind
    // when a school's billing email changes here.
    await stripe.customers.update(school.stripeCustomerId, { email: school.billingEmail! });
    return school.stripeCustomerId;
  }
  const customer = await stripe.customers.create(
    { email: school.billingEmail!, name: school.name, metadata: { schoolId: school.id } },
    { idempotencyKey: `extra-seats-customer:${school.id}` }
  );
  await updateSchool(school.id, { stripeCustomerId: customer.id });
  return customer.id;
}

function monthLabel(billingMonth: string): string {
  return new Date(`${billingMonth}-15T12:00:00Z`)
    .toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

async function createDraft(stripe: Stripe, { invoice, school }: ClaimedInvoice): Promise<string> {
  const customer = await ensureCustomer(stripe, school);
  const key = `extra-seats:${invoice.id}:${invoice.sendAttempt}`;
  const draft = await stripe.invoices.create({
    customer,
    collection_method: "send_invoice",
    days_until_due: DAYS_UNTIL_DUE,
    // Nothing leaves Stripe by itself, and nothing else is swept into this one.
    auto_advance: false,
    pending_invoice_items_behavior: "exclude",
    description: `Extra students added by the end of ${monthLabel(invoice.billingMonth)}`,
    metadata: {
      [SCHOOL_KEY]: school.id,
      [INVOICE_KEY]: invoice.id,
      extraSeats: String(invoice.extraStudents),
    },
    custom_fields: [{ name: "School", value: school.name.slice(0, 30) }],
  }, { idempotencyKey: `${key}:invoice` });
  const draftId = draft.id!;
  if (!await updateSending(invoice, { stripeInvoiceId: draftId })) {
    await stripe.invoices.del(draftId);
    throw new SeatInvoiceError(409, "STALE", "This invoice changed. Reload the page and try again");
  }

  const products = parseSeatProducts(invoice.products);
  const { coveredStudents, extraStudents, monthsLeft } = invoice;
  const covers = products.map((product): string => PRODUCT_PRICING[product].label);
  if (invoice.includeAfterHours) covers.push("After-hours monitoring");
  // One amount: the difference between two yearly prices is not a price for
  // each student.
  await stripe.invoiceItems.create({
    customer,
    invoice: draftId,
    price_data: {
      product: PRODUCT_PRICING[products[0] ?? "CLASSPILOT"].stripeProductId,
      currency: "usd",
      unit_amount: invoice.totalCents!,
    },
    quantity: 1,
    description: `${extraStudents} extra ${extraStudents === 1 ? "student" : "students"}`
      + ` (${coveredStudents + extraStudents} instead of ${coveredStudents}): ${covers.join(", ")},`
      + ` ${monthsLeft} ${monthsLeft === 1 ? "month" : "months"} left on the yearly plan`,
  }, { idempotencyKey: `${key}:extras` });
  return draftId;
}

/** Back to "prepared" with no Stripe invoice left behind. */
async function releaseDraft(stripe: Stripe, claimed: SchoolSeatInvoice): Promise<void> {
  const row = await asSystem(() => readInvoice(claimed.id));
  if (row.status !== "sending" || row.sendAttempt !== claimed.sendAttempt) return;
  const draftId = row.stripeInvoiceId;
  if (draftId) {
    const current = await stripe.invoices.retrieve(draftId);
    if (current.status !== "draft") return;
    await stripe.invoices.del(draftId);
  }
  await asSystem(() => db
    .update(schoolSeatInvoices)
    .set({
      // A yearly payment that arrived meanwhile closes the invoice for good.
      status: sql`CASE WHEN ${schoolSeatInvoices.supersededAt} IS NULL THEN 'prepared' ELSE 'discarded' END`,
      closedAt: sql`CASE WHEN ${schoolSeatInvoices.supersededAt} IS NULL THEN NULL ELSE now() END`,
      stripeInvoiceId: null,
      sendingStartedAt: null,
      updatedAt: new Date(),
    })
    .where(thisAttempt(claimed)));
}

/** Applies a status Stripe already reached; true when the invoice is settled. */
export async function settleFromStripe(
  invoice: Stripe.Invoice,
  actorId: string
): Promise<boolean> {
  const reference = seatInvoiceReference(invoice);
  if (!reference) return false;
  if (invoice.status === "paid") {
    await recordSeatInvoiceEvent(reference, "paid", { amountPaidCents: invoice.amount_paid, actorId });
    return true;
  }
  if (invoice.status === "void") {
    await recordSeatInvoiceEvent(reference, "voided", { actorId });
    return true;
  }
  return false;
}

/**
 * Creates and emails one prepared invoice. Only ever called by a super admin
 * pressing Send. An interrupted send is picked up where Stripe left it.
 */
export async function sendSeatInvoice(
  stripe: Stripe,
  input: { id: string; revision: number; actorId: string }
): Promise<SchoolSeatInvoice> {
  const claimed = await claimForSending(input.id, input.revision);
  let stripeInvoiceId = claimed.invoice.stripeInvoiceId;
  let finalized = false;
  try {
    if (stripeInvoiceId) {
      const existing = await stripe.invoices.retrieve(stripeInvoiceId);
      const superseded = existing.status === "open" && claimed.invoice.supersededAt !== null;
      const latest = superseded ? await stripe.invoices.voidInvoice(stripeInvoiceId) : existing;
      if (await settleFromStripe(latest, input.actorId)) return await asSystem(() => readInvoice(input.id));
      if (existing.status === "draft") {
        await stripe.invoices.del(stripeInvoiceId);
        stripeInvoiceId = null;
      } else finalized = true;
    }
    if (!finalized) {
      stripeInvoiceId = await createDraft(stripe, claimed);
      const current = await asSystem(() => readInvoice(input.id));
      if (current.supersededAt) {
        throw new SeatInvoiceError(
          409, "SUPERSEDED", "The school paid a yearly invoice meanwhile, so this one was not sent"
        );
      }
      const final = await stripe.invoices.finalizeInvoice(stripeInvoiceId, { auto_advance: false });
      finalized = true;
      if (final.status === "paid") {
        // A credit on the school's Stripe account covered all of it.
        await updateSending(claimed.invoice, { stripeInvoiceUrl: final.hosted_invoice_url ?? null });
        await settleFromStripe(final, input.actorId);
        return await asSystem(() => readInvoice(input.id));
      }
    }
    const sent = await stripe.invoices.sendInvoice(stripeInvoiceId!);
    await updateSending(claimed.invoice, {
      status: "sent",
      stripeInvoiceUrl: sent.hosted_invoice_url ?? null,
      sentAt: new Date(),
      sentBy: input.actorId,
      sendingStartedAt: null,
    });
  } catch (error) {
    if (!finalized) {
      await releaseDraft(stripe, claimed.invoice).catch((releaseError) => {
        console.error("[SeatBilling] Draft cleanup failed:", safeErrorMetadata(releaseError));
      });
    }
    // Whatever is still "sending" can be tried again straight away.
    await updateSending(claimed.invoice, { sendingStartedAt: null });
    if (error instanceof SeatInvoiceError) throw error;
    console.error("[SeatBilling] Invoice send failed:", safeErrorMetadata(error));
    throw new SeatInvoiceError(
      502, "STRIPE_FAILED", "Stripe did not send this invoice. Reload the page and try again"
    );
  }

  const result = await asSystem(() => readInvoice(input.id));
  await logAudit({
    schoolId: result.schoolId,
    userId: input.actorId,
    action: "billing.extra_seats_invoice_sent",
    entityType: "school_seat_invoice",
    entityId: result.id,
    metadata: {
      invoiceId: result.stripeInvoiceId,
      amount: result.totalCents,
      extraStudents: result.extraStudents,
      monthsLeft: result.monthsLeft,
      billingMonth: result.billingMonth,
    },
  });
  return result;
}

/** Asks Stripe about a sent invoice, for when its webhook event never arrived. */
export async function checkSeatInvoice(
  stripe: Stripe,
  input: { id: string; actorId: string }
): Promise<SchoolSeatInvoice> {
  const invoice = await asSystem(() => readInvoice(input.id));
  if (invoice.status !== "sent" || !invoice.stripeInvoiceId) {
    throw new SeatInvoiceError(409, "NOT_SENT", "Only a sent invoice can be checked");
  }
  await settleFromStripe(await stripe.invoices.retrieve(invoice.stripeInvoiceId), input.actorId);
  return asSystem(() => readInvoice(input.id));
}
