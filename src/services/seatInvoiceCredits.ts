import { randomUUID } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import type Stripe from "stripe";
import db from "../db.js";
import { schools } from "../schema/core.js";
import {
  schoolSeatInvoices,
  schoolYearlyOrders,
  type SchoolSeatInvoice,
  type SeatInvoiceCredit,
} from "../schema/schoolSeats.js";
import { safeErrorMetadata } from "../util/safeLogging.js";
import { logAudit } from "./audit.js";
import { MINIMUM_INVOICE_CENTS, extraSeatsYearlyCents, seatInvoiceTotalCents } from "./schoolSeatMath.js";
import {
  SeatInvoiceError,
  currentTerms,
  orderOn,
  repriceUnsentInvoices,
  type SeatDatabase,
  type SeatInvoiceChanges,
} from "./schoolSeats.js";
import {
  INVOICE_KEY,
  SCHOOL_KEY,
  asSystem,
  ensureCustomer,
  readInvoice,
  recordSeatInvoiceEvent,
  settleFromStripe,
} from "./seatInvoiceStripe.js";

const CREDIT_KEY = "extraSeatsCreditId";

export interface SeatInvoiceCorrection {
  /** What the invoice is for now, after any earlier correction. */
  billedCents: number;
  /** What it should have been for. */
  correctedCents: number;
  amountCents: number;
  studentsRemoved: number;
  extraStudents: number;
  monthsLeft: number;
  yearlyCents: number;
  toBalance: boolean;
}

const pendingCredit = (invoice: SchoolSeatInvoice) => invoice.credits.find((credit) => credit.state === "issuing");

/** What a correction would credit. Only ever downwards, so nobody is billed by one. */
function workOutCorrection(invoice: SchoolSeatInvoice, changes: SeatInvoiceChanges): SeatInvoiceCorrection {
  const billed = currentTerms(invoice);
  if ((invoice.status !== "sent" && invoice.status !== "paid") || billed.totalCents === null || billed.monthsLeft === null) {
    throw new SeatInvoiceError(409, "NOT_SENT", "Only a sent or paid invoice can be corrected");
  }
  if (pendingCredit(invoice)) {
    throw new SeatInvoiceError(409, "CREDIT_UNFINISHED", "Finish the correction that is already under way first");
  }
  const extraStudents = changes.extraStudents ?? billed.extraStudents;
  if (extraStudents > billed.extraStudents) {
    throw new SeatInvoiceError(
      400, "MORE_STUDENTS", "A correction can only take students off. Any others are billed at the next month end"
    );
  }
  const monthsLeft = changes.monthsLeft ?? billed.monthsLeft;
  const yearlyCents = extraStudents === 0 ? 0 : changes.yearlyCents ?? (extraStudents === billed.extraStudents
    ? billed.yearlyCents
    : extraSeatsYearlyCents({ order: orderOn(invoice), coveredStudents: invoice.coveredStudents, extraStudents }));
  const correctedCents = seatInvoiceTotalCents({ yearlyCents, monthsLeft })!;
  if (correctedCents >= billed.totalCents) {
    throw new SeatInvoiceError(400, "NOT_LOWER", "The corrected total has to be lower than what was billed");
  }
  if (invoice.status === "sent" && correctedCents < MINIMUM_INVOICE_CENTS) throw cancelInstead();
  return {
    billedCents: billed.totalCents,
    correctedCents,
    amountCents: billed.totalCents - correctedCents,
    studentsRemoved: billed.extraStudents - extraStudents,
    extraStudents,
    monthsLeft,
    yearlyCents,
    toBalance: invoice.status === "paid",
  };
}

const cancelInstead = () => new SeatInvoiceError(
  409, "CANCEL_INSTEAD", "That leaves nothing for the school to pay. Cancel the invoice instead"
);
const stale = () => new SeatInvoiceError(409, "STALE", "This invoice changed. Reload the page and try again");

/**
 * How far the paid seats go down with a correction. Not at all for an unpaid
 * invoice, which has added none, or when a yearly order set the seats later.
 */
async function seatsToRemove(database: SeatDatabase, invoice: SchoolSeatInvoice, studentsRemoved: number): Promise<number> {
  if (invoice.status !== "paid" || !invoice.paidAt || invoice.supersededAt || studentsRemoved === 0) return 0;
  const [later] = await database
    .select({ id: schoolYearlyOrders.id })
    .from(schoolYearlyOrders)
    .where(and(eq(schoolYearlyOrders.schoolId, invoice.schoolId), gt(schoolYearlyOrders.createdAt, invoice.paidAt)))
    .limit(1);
  return later ? 0 : studentsRemoved;
}

/** The numbers a super admin approves. Changes nothing and contacts nobody. */
export async function previewCorrection(
  input: { id: string; revision: number; changes: SeatInvoiceChanges }
): Promise<SeatInvoiceCorrection & { seatsRemoved: number }> {
  return asSystem(async () => {
    const invoice = await readInvoice(input.id);
    if (invoice.revision !== input.revision) throw stale();
    const correction = workOutCorrection(invoice, input.changes);
    return { ...correction, seatsRemoved: await seatsToRemove(db, invoice, correction.studentsRemoved) };
  });
}

/** Changes one invoice while its school and it are locked, in the order every seat writer uses. */
async function changeLocked(
  id: string,
  change: (tx: SeatDatabase, invoice: SchoolSeatInvoice, now: Date) => Promise<Partial<typeof schoolSeatInvoices.$inferInsert> | null>
): Promise<SchoolSeatInvoice> {
  const { schoolId } = await asSystem(() => readInvoice(id));
  return asSystem(() => db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as SeatDatabase;
    await tx.select({ id: schools.id }).from(schools).where(eq(schools.id, schoolId)).for("update");
    const byId = eq(schoolSeatInvoices.id, id);
    const [invoice] = await tx.select().from(schoolSeatInvoices).where(byId).for("update");
    if (!invoice) throw new SeatInvoiceError(404, "NOT_FOUND", "Invoice not found");
    const now = new Date();
    const values = await change(tx, invoice, now);
    if (!values) return invoice;
    const [saved] = await tx
      .update(schoolSeatInvoices)
      .set({ ...values, revision: invoice.revision + 1, updatedAt: now })
      .where(byId)
      .returning();
    return saved!;
  }));
}

/** A Stripe call that changes nothing when it fails. */
async function askStripe<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof SeatInvoiceError) throw error;
    console.error("[SeatBilling] Stripe request failed:", safeErrorMetadata(error));
    throw new SeatInvoiceError(502, "STRIPE_FAILED", "Stripe did not answer, so nothing was changed. Try again");
  }
}

/** Stripe answered and refused, so it certainly made nothing. */
function refusedByStripe(error: unknown): boolean {
  const { statusCode, type } = error as { statusCode?: number; type?: string };
  return [400, 401, 402, 403, 404].includes(statusCode ?? 0) && type !== "StripeIdempotencyError";
}

/** The invoice in Stripe, still in the state it has here. One that was paid or voided is updated first. */
async function currentStripeInvoice(stripe: Stripe, invoice: SchoolSeatInvoice, actorId: string): Promise<Stripe.Invoice> {
  const current = await stripe.invoices.retrieve(invoice.stripeInvoiceId!);
  if (invoice.status === "sent" && await settleFromStripe(current, actorId)) {
    throw new SeatInvoiceError(409, "CHANGED", current.status === "paid"
      ? "The school paid this invoice meanwhile. Check the numbers again"
      : "This invoice was already canceled in Stripe");
  }
  return current;
}

/**
 * Lowers a sent or paid invoice with a Stripe credit note. Only ever called by a
 * super admin who approved this exact amount. An unpaid invoice asks for less
 * from then on; for a paid one Stripe takes the credit off the school's next
 * invoice.
 */
export async function correctSeatInvoice(
  stripe: Stripe,
  input: { id: string; revision: number; changes: SeatInvoiceChanges; amountCents: number; reason: string; actorId: string }
): Promise<SchoolSeatInvoice> {
  const invoice = await asSystem(() => readInvoice(input.id));
  if (invoice.revision !== input.revision) throw stale();
  workOutCorrection(invoice, input.changes);
  const inStripe = await askStripe(async () => {
    const current = await currentStripeInvoice(stripe, invoice, input.actorId);
    const [school] = await asSystem(() => db.select().from(schools).where(eq(schools.id, invoice.schoolId)));
    if (school?.billingEmail) await ensureCustomer(stripe, school);
    return current;
  });
  if (inStripe.pre_payment_credit_notes_amount + inStripe.post_payment_credit_notes_amount !== invoice.creditedCents) {
    throw new SeatInvoiceError(409, "CREDITED_IN_STRIPE", "This invoice was already credited in Stripe itself. Finish it there");
  }
  const creditId = randomUUID();
  const claimed = await changeLocked(input.id, async (_tx, locked, now) => {
    if (locked.revision !== input.revision) throw stale();
    const { billedCents: _billed, correctedCents: totalCents, ...correction } = workOutCorrection(locked, input.changes);
    if (correction.amountCents !== input.amountCents) throw stale();
    // A credit on the school's account may already cover part of the invoice.
    if (!correction.toBalance && inStripe.amount_remaining - correction.amountCents < MINIMUM_INVOICE_CENTS) throw cancelInstead();
    return {
      credits: [...locked.credits, {
        ...correction, totalCents, id: creditId, state: "issuing", reason: input.reason,
        approvedBy: input.actorId, approvedAt: now.toISOString(),
      }],
    };
  });
  return issueCredit(stripe, claimed);
}

/**
 * Finishes a correction whose answer from Stripe got lost. It uses the credit
 * note Stripe already made, if there is one, so it never makes a second.
 */
export async function finishCorrection(
  stripe: Stripe,
  input: { id: string; actorId: string }
): Promise<SchoolSeatInvoice> {
  const invoice = await asSystem(() => readInvoice(input.id));
  const credit = pendingCredit(invoice);
  if (!credit) throw new SeatInvoiceError(409, "NOTHING_TO_FINISH", "This correction is already finished");
  const made = await askStripe(async () => {
    const notes = await stripe.creditNotes.list({ invoice: invoice.stripeInvoiceId!, limit: 100 });
    return notes.data.find((note) => note.metadata?.[CREDIT_KEY] === credit.id && note.status !== "void");
  });
  if (made) return recordCredit(invoice, credit, made);
  const current = await askStripe(() => stripe.invoices.retrieve(invoice.stripeInvoiceId!));
  if (current.status !== (credit.toBalance ? "paid" : "open")) {
    // It was approved for an unpaid invoice, which it no longer is.
    await dropCredit(invoice.id, credit.id);
    await settleFromStripe(current, input.actorId);
    throw new SeatInvoiceError(409, "CHANGED", "This invoice was paid or canceled meanwhile, so nothing was credited. Check the numbers again");
  }
  return issueCredit(stripe, invoice);
}

async function issueCredit(stripe: Stripe, invoice: SchoolSeatInvoice): Promise<SchoolSeatInvoice> {
  const credit = pendingCredit(invoice)!;
  let note: Stripe.CreditNote;
  try {
    note = await stripe.creditNotes.create({
      invoice: invoice.stripeInvoiceId!,
      amount: credit.amountCents,
      ...(credit.toBalance ? { credit_amount: credit.amountCents } : {}),
      reason: "order_change",
      memo: credit.reason,
      email_type: "credit_note",
      metadata: { [SCHOOL_KEY]: invoice.schoolId, [INVOICE_KEY]: invoice.id, [CREDIT_KEY]: credit.id },
    }, { idempotencyKey: `extra-seats-credit:${credit.id}` });
  } catch (error) {
    console.error("[SeatBilling] Credit note failed:", safeErrorMetadata(error));
    if (refusedByStripe(error)) {
      await dropCredit(invoice.id, credit.id);
      throw new SeatInvoiceError(502, "STRIPE_REFUSED", "Stripe refused this credit, so nothing was changed. Reload the page and try again");
    }
    throw new SeatInvoiceError(502, "CREDIT_UNFINISHED", "Stripe did not answer, so this correction is not finished yet");
  }
  return recordCredit(invoice, credit, note);
}

const dropCredit = (invoiceId: string, creditId: string) => changeLocked(invoiceId, async (_tx, invoice) => ({
  credits: invoice.credits.filter((credit) => credit.id !== creditId || credit.state === "issued"),
}));

/** Keeps a credit note that Stripe made, once, and takes its students off the seats. */
async function recordCredit(
  invoice: SchoolSeatInvoice,
  credit: SeatInvoiceCredit,
  note: Stripe.CreditNote
): Promise<SchoolSeatInvoice> {
  let seatsRemoved: number | null = null;
  const saved = await changeLocked(invoice.id, async (tx, locked, now) => {
    if (!locked.credits.some((entry) => entry.id === credit.id && entry.state === "issuing")) return null;
    const removed = await seatsToRemove(tx, locked, credit.studentsRemoved);
    seatsRemoved = removed;
    const values = {
      creditedStudents: locked.creditedStudents + credit.studentsRemoved,
      creditedCents: locked.creditedCents + credit.amountCents,
      credits: locked.credits.map((entry): SeatInvoiceCredit => (entry.id === credit.id ? {
        ...entry, state: "issued", issuedAt: now.toISOString(), seatsRemoved: removed,
        stripeCreditNoteId: note.id, creditNoteUrl: note.pdf ?? null,
      } : entry)),
    };
    if (removed > 0) {
      await tx
        .update(schools)
        .set({ maxLicenses: sql`GREATEST(${schools.maxLicenses} - ${removed}, 0)`, updatedAt: now })
        .where(eq(schools.id, locked.schoolId));
    }
    if (credit.studentsRemoved > 0) {
      // Later unsent invoices were priced on top of these students.
      await tx.update(schoolSeatInvoices).set(values).where(eq(schoolSeatInvoices.id, locked.id));
      await repriceUnsentInvoices(tx, locked.schoolId, now, { afterMonth: locked.billingMonth });
    }
    return values;
  });
  if (seatsRemoved !== null) {
    await logAudit({
      schoolId: saved.schoolId,
      userId: credit.approvedBy,
      action: "billing.extra_seats_credit_issued",
      entityType: "school_seat_invoice",
      entityId: saved.id,
      metadata: {
        invoiceId: saved.stripeInvoiceId,
        creditNoteId: note.id,
        amount: credit.amountCents,
        correctedTotal: credit.totalCents,
        studentsRemoved: credit.studentsRemoved,
        seatsRemoved,
        toBalance: credit.toBalance,
        reason: credit.reason,
      },
    });
  }
  return saved;
}

/** Voids an unpaid invoice in Stripe. Its students are billed again at the next month end. */
export async function cancelSeatInvoice(
  stripe: Stripe,
  input: { id: string; revision: number; actorId: string }
): Promise<SchoolSeatInvoice> {
  const invoice = await asSystem(() => readInvoice(input.id));
  if (invoice.status !== "sent") {
    throw new SeatInvoiceError(409, "NOT_SENT", "Only an unpaid invoice can be canceled");
  }
  if (invoice.revision !== input.revision) throw stale();
  if (pendingCredit(invoice)) {
    throw new SeatInvoiceError(409, "CREDIT_UNFINISHED", "Finish the correction that is already under way first");
  }
  const voided = await askStripe(async () => {
    await currentStripeInvoice(stripe, invoice, input.actorId);
    return stripe.invoices.voidInvoice(invoice.stripeInvoiceId!);
  });
  await logAudit({
    schoolId: invoice.schoolId,
    userId: input.actorId,
    action: "billing.extra_seats_invoice_canceled",
    entityType: "school_seat_invoice",
    entityId: invoice.id,
    metadata: { invoiceId: invoice.stripeInvoiceId, amount: currentTerms(invoice).totalCents, billingMonth: invoice.billingMonth },
  });
  await recordSeatInvoiceEvent(
    { schoolId: invoice.schoolId, seatInvoiceId: invoice.id, stripeInvoiceId: voided.id ?? invoice.stripeInvoiceId! },
    "voided",
    { actorId: input.actorId }
  );
  return asSystem(() => readInvoice(input.id));
}
