import { and, asc, desc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import db from "../db.js";
import { schools } from "../schema/core.js";
import { students } from "../schema/students.js";
import { safeErrorMetadata } from "../util/safeLogging.js";
import {
  schoolSeatInvoices,
  schoolSeatOverages,
  schoolYearlyOrders,
  type SchoolSeatInvoice,
  type SchoolYearlyOrder,
} from "../schema/schoolSeats.js";
import {
  MAXIMUM_INVOICE_CENTS,
  MINIMUM_INVOICE_CENTS,
  MONTHS_LEFT_TO_RENEWAL,
  countSeats,
  dueBillingMonth,
  extraSeatsYearlyCents,
  nextSeatBilling,
  parseSeatProducts,
  seatInvoiceTotalCents,
  wholeMonthsLeft,
  type SeatCounts,
  type SeatOrder,
} from "./schoolSeatMath.js";

export type SeatDatabase = typeof db;

export interface SchoolSeats extends SeatCounts {
  schoolId: string;
  schoolName: string;
  /** When the school first went over, while it still is. */
  overSince: Date | null;
  closedMonth: string | null;
  planEndsAt: Date | null;
  timeZone: string | null;
  /** False for a school whose plan is stopped: nothing is prepared for it. */
  billable: boolean;
}

export class SeatInvoiceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "SeatInvoiceError";
  }
}

/** The part of a yearly order that prices extra students, once all of it is known. */
export function seatOrder(row: Pick<SchoolYearlyOrder, "products" | "afterHours">): SeatOrder | null {
  const products = parseSeatProducts(row.products);
  return products.length > 0 && row.afterHours !== null ? { products, afterHours: row.afterHours } : null;
}

async function loadSeats(database: SeatDatabase, now: Date, schoolId?: string): Promise<SchoolSeats[]> {
  const active = database
    .select({ schoolId: students.schoolId, count: sql<number>`count(*)::int`.as("active_count") })
    .from(students)
    .where(and(
      eq(students.status, "active"),
      schoolId ? eq(students.schoolId, schoolId) : undefined
    ))
    .groupBy(students.schoolId)
    .as("seat_students");
  // A sent invoice covers its students until it is paid (and the seats go up),
  // voided, or replaced by a yearly payment with its own student count.
  const invoiced = database
    .select({
      schoolId: schoolSeatInvoices.schoolId,
      billed: sql<number>`COALESCE(sum(${schoolSeatInvoices.extraStudents} - ${schoolSeatInvoices.creditedStudents}) FILTER (WHERE ${schoolSeatInvoices.status} IN ('sending', 'sent')), 0)::int`.as("billed_count"),
      prepared: sql<number>`COALESCE(sum(${schoolSeatInvoices.extraStudents}) FILTER (WHERE ${schoolSeatInvoices.status} = 'prepared'), 0)::int`.as("prepared_count"),
    })
    .from(schoolSeatInvoices)
    .where(and(
      inArray(schoolSeatInvoices.status, ["prepared", "sending", "sent"]),
      isNull(schoolSeatInvoices.supersededAt),
      schoolId ? eq(schoolSeatInvoices.schoolId, schoolId) : undefined
    ))
    .groupBy(schoolSeatInvoices.schoolId)
    .as("seat_invoices");
  const ordered = database
    .selectDistinctOn([schoolYearlyOrders.schoolId], {
      schoolId: schoolYearlyOrders.schoolId,
      products: schoolYearlyOrders.products,
      afterHours: schoolYearlyOrders.afterHours,
    })
    .from(schoolYearlyOrders)
    .where(schoolId ? eq(schoolYearlyOrders.schoolId, schoolId) : undefined)
    .orderBy(schoolYearlyOrders.schoolId, desc(schoolYearlyOrders.createdAt))
    .as("seat_orders");

  const rows = await database
    .select({
      schoolId: schools.id,
      schoolName: schools.name,
      seatsPaid: schools.maxLicenses,
      lastPaymentDate: schools.lastPaymentDate,
      planEndsAt: schools.activeUntil,
      planStatus: schools.planStatus,
      status: schools.status,
      isActive: schools.isActive,
      timeZone: schools.schoolTimezone,
      activeStudents: active.count,
      extrasBilled: invoiced.billed,
      extrasPrepared: invoiced.prepared,
      products: ordered.products,
      afterHours: ordered.afterHours,
      overSince: schoolSeatOverages.overSince,
      closedMonth: schoolSeatOverages.closedMonth,
    })
    .from(schools)
    .leftJoin(active, eq(active.schoolId, schools.id))
    .leftJoin(invoiced, eq(invoiced.schoolId, schools.id))
    .leftJoin(ordered, eq(ordered.schoolId, schools.id))
    .leftJoin(schoolSeatOverages, eq(schoolSeatOverages.schoolId, schools.id))
    .where(and(isNull(schools.deletedAt), schoolId ? eq(schools.id, schoolId) : undefined));

  return rows.map((row) => {
    const counts = countSeats({
      hasRecordedPayment: row.lastPaymentDate !== null,
      seatsPaid: row.seatsPaid,
      activeStudents: row.activeStudents ?? 0,
      extrasBilled: row.extrasBilled ?? 0,
      extrasPrepared: row.extrasPrepared ?? 0,
      order: seatOrder({ products: row.products ?? "", afterHours: row.afterHours }),
      monthsLeft: nextSeatBilling(row, now).monthsLeft,
    });
    return {
      ...counts,
      schoolId: row.schoolId,
      schoolName: row.schoolName,
      overSince: counts.over > 0 || counts.awaitingOrder > 0 ? row.overSince : null,
      closedMonth: row.closedMonth,
      planEndsAt: row.planEndsAt,
      timeZone: row.timeZone,
      billable: row.isActive && row.status !== "suspended" && row.planStatus !== "canceled",
    };
  });
}

/**
 * The one answer to "is this school over its seats": seats paid for, active
 * students, how many over, and how many of those are already billed. Never over
 * for a school with no recorded payment or no confirmed yearly order, or for
 * students that add nothing to the yearly price.
 */
export async function getSchoolSeats(
  schoolId: string,
  database: SeatDatabase = db,
  now = new Date()
): Promise<SchoolSeats | undefined> {
  return (await loadSeats(database, now, schoolId))[0];
}

/** The same answer for every school. Needs super-admin or worker scope. */
export async function listSchoolSeats(
  database: SeatDatabase = db
): Promise<Map<string, SchoolSeats>> {
  return new Map((await loadSeats(database, new Date())).map((seats) => [seats.schoolId, seats]));
}

/** Schools with students beyond their seats whose yearly order nobody confirmed. */
export async function listOrdersToConfirm() {
  return [...(await listSchoolSeats()).values()]
    .filter((seats) => seats.awaitingOrder > 0)
    .map(({ schoolId, schoolName, seatsPaid, activeStudents }) => ({ schoolId, schoolName, seatsPaid, activeStudents }))
    .sort((a, b) => a.schoolName.localeCompare(b.schoolName));
}

/**
 * Bills one school's month: at most one prepared invoice per school and month,
 * covering only extra students that no open invoice covers.
 */
async function closeSeatMonth(
  database: SeatDatabase,
  schoolId: string,
  billingMonth: string,
  now: Date
): Promise<boolean> {
  return database.transaction(async (rawTx) => {
    const tx = rawTx as unknown as SeatDatabase;
    // Same first lock as every payment writer, so a payment cannot change the
    // seats between the count and the invoice.
    await tx.select({ id: schools.id }).from(schools).where(eq(schools.id, schoolId)).for("update");
    const seats = await getSchoolSeats(schoolId, tx, now);
    if (!seats || !seats.billable || seats.over === 0 || seats.seatsPaid === null || !seats.order) return false;
    await tx
      .update(schoolSeatOverages)
      .set({ closedMonth: billingMonth, updatedAt: now })
      .where(eq(schoolSeatOverages.schoolId, schoolId));
    if (seats.extrasToBill === 0) return false;

    let monthsLeft = seats.planEndsAt
      ? wholeMonthsLeft(billingMonth, seats.planEndsAt, seats.timeZone)
      : null;
    if (seats.planEndsAt && monthsLeft !== null && monthsLeft > 12) {
      // A renewal paid early leaves the old term running. Extras already billed
      // to the end of that term owe only the new year.
      const [oldTerm] = await tx
        .select({ id: schoolSeatInvoices.id })
        .from(schoolSeatInvoices)
        .where(and(
          eq(schoolSeatInvoices.schoolId, schoolId),
          inArray(schoolSeatInvoices.status, ["sending", "sent", "paid"]),
          gt(schoolSeatInvoices.extraStudents, schoolSeatInvoices.creditedStudents),
          gt(schoolSeatInvoices.planEndsAt, now),
          lt(schoolSeatInvoices.planEndsAt, seats.planEndsAt)
        ))
        .limit(1);
      if (oldTerm) monthsLeft = 12;
    }
    if (monthsLeft !== null && monthsLeft <= MONTHS_LEFT_TO_RENEWAL) return false;

    const coveredStudents = seats.activeStudents - seats.extrasToBill;
    const yearlyCents = extraSeatsYearlyCents({
      order: seats.order, coveredStudents, extraStudents: seats.extrasToBill,
    });
    const inserted = await tx
      .insert(schoolSeatInvoices)
      .values({
        schoolId,
        billingMonth,
        seatsPaid: seats.seatsPaid,
        activeStudents: seats.activeStudents,
        planEndsAt: seats.planEndsAt,
        products: seats.order.products.join(","),
        includeAfterHours: seats.order.afterHours,
        coveredStudents,
        extraStudents: seats.extrasToBill,
        monthsLeft,
        yearlyCents,
        totalCents: seatInvoiceTotalCents({ yearlyCents, monthsLeft }),
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: [schoolSeatInvoices.schoolId, schoolSeatInvoices.billingMonth] })
      .returning({ id: schoolSeatInvoices.id });
    return inserted.length > 0;
  });
}

export interface SeatBillingScan {
  over: number;
  prepared: number;
  failed: number;
}

/**
 * Worker job, safe to repeat: keeps the date each school first went over, and
 * on the last day of a school's own month prepares its extra-student invoice.
 * It never sends anything.
 */
export async function runSeatBillingScan(
  database: SeatDatabase,
  now = new Date()
): Promise<SeatBillingScan> {
  const result: SeatBillingScan = { over: 0, prepared: 0, failed: 0 };
  for (const seats of await loadSeats(database, now)) {
    try {
      if (seats.over === 0 && seats.awaitingOrder === 0) {
        await database.delete(schoolSeatOverages).where(eq(schoolSeatOverages.schoolId, seats.schoolId));
        continue;
      }
      if (seats.over > 0) result.over += 1;
      if (!seats.overSince) {
        await database
          .insert(schoolSeatOverages)
          .values({ schoolId: seats.schoolId, overSince: now, updatedAt: now })
          .onConflictDoNothing();
      }
      // Until its order is confirmed the month stays open, so confirming it during
      // the catch-up days still bills the month that just ended.
      if (!seats.billable || seats.over === 0) continue;
      const month = dueBillingMonth({
        now,
        timeZone: seats.timeZone,
        overSince: seats.overSince ?? now,
        closedMonth: seats.closedMonth,
      });
      if (month && await closeSeatMonth(database, seats.schoolId, month, now)) result.prepared += 1;
    } catch (error) {
      // One school's failure must not hold up the others; the hourly run retries.
      console.error("[SeatBilling] School scan failed:", safeErrorMetadata(error));
      result.failed += 1;
    }
  }
  return result;
}

export async function listSeatInvoices(options: { schoolId?: string } = {}) {
  const [rows, seats] = await Promise.all([
    db
      .select({ invoice: schoolSeatInvoices, schoolName: schools.name, billingEmail: schools.billingEmail })
      .from(schoolSeatInvoices)
      .innerJoin(schools, eq(schools.id, schoolSeatInvoices.schoolId))
      .where(options.schoolId ? eq(schoolSeatInvoices.schoolId, options.schoolId) : undefined)
      .orderBy(
        sql`CASE ${schoolSeatInvoices.status} WHEN 'prepared' THEN 0 WHEN 'sending' THEN 1 WHEN 'sent' THEN 2 ELSE 3 END`,
        desc(schoolSeatInvoices.billingMonth),
        schools.name
      )
      .limit(500),
    listSchoolSeats(),
  ]);
  return rows.map(({ invoice, schoolName, billingEmail }) => {
    const current = seats.get(invoice.schoolId);
    return {
      ...seatInvoiceView(invoice),
      schoolName,
      billingEmail,
      current: current
        ? { seatsPaid: current.seatsPaid, activeStudents: current.activeStudents, over: current.over }
        : null,
    };
  });
}

export function seatInvoiceView(invoice: SchoolSeatInvoice) {
  return {
    id: invoice.id,
    schoolId: invoice.schoolId,
    billingMonth: invoice.billingMonth,
    status: invoice.status,
    seatsPaid: invoice.seatsPaid,
    activeStudents: invoice.activeStudents,
    planEndsAt: invoice.planEndsAt,
    products: parseSeatProducts(invoice.products),
    coveredStudents: invoice.coveredStudents,
    extraStudents: invoice.extraStudents,
    monthsLeft: invoice.monthsLeft,
    yearlyCents: invoice.yearlyCents,
    includeAfterHours: invoice.includeAfterHours,
    totalCents: invoice.totalCents,
    revision: invoice.revision,
    invoiceUrl: invoice.stripeInvoiceUrl,
    sentAt: invoice.sentAt,
    paidAt: invoice.paidAt,
    amountPaidCents: invoice.amountPaidCents,
    closedAt: invoice.closedAt,
    superseded: invoice.supersededAt !== null,
    // The numbers after its corrections. The ones above are what was sent.
    corrected: currentTerms(invoice),
    credits: invoice.credits.map(({ id, state, amountCents, studentsRemoved, seatsRemoved, reason, toBalance, approvedAt, issuedAt, creditNoteUrl }) => (
      { id, state, amountCents, studentsRemoved, seatsRemoved, reason, toBalance, approvedAt, issuedAt, creditNoteUrl }
    )),
    createdAt: invoice.createdAt,
  };
}

/** Students an invoice still stands for, without the ones a correction took off. */
export const billedStudents = (invoice: SchoolSeatInvoice) => invoice.extraStudents - invoice.creditedStudents;

/** An invoice's numbers after its issued corrections. */
export function currentTerms(invoice: SchoolSeatInvoice) {
  const last = invoice.credits.filter((credit) => credit.state === "issued").at(-1) ?? invoice;
  return {
    extraStudents: billedStudents(invoice),
    monthsLeft: last.monthsLeft,
    yearlyCents: last.yearlyCents,
    totalCents: invoice.totalCents === null ? null : invoice.totalCents - invoice.creditedCents,
  };
}

export async function countPreparedSeatInvoices(): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(schoolSeatInvoices)
    .where(eq(schoolSeatInvoices.status, "prepared"));
  return row?.count ?? 0;
}

/**
 * An unsent invoice is priced on top of the ones before it, and from the school's
 * yearly order. When an earlier one stops covering its students or covers a
 * different number, or the order or the paid seats are corrected, the unsent
 * ones are priced again from what is still covered, so the same step up in the
 * yearly price is never billed twice. Call after the school row is locked.
 */
export async function repriceUnsentInvoices(
  tx: SeatDatabase,
  schoolId: string,
  now: Date,
  change: { afterMonth: string } | { order: SeatOrder }
): Promise<void> {
  const [school] = await tx
    .select({ seatsPaid: schools.maxLicenses })
    .from(schools)
    .where(eq(schools.id, schoolId));
  const open = await tx
    .select()
    .from(schoolSeatInvoices)
    .where(and(
      eq(schoolSeatInvoices.schoolId, schoolId),
      inArray(schoolSeatInvoices.status, ["prepared", "sending", "sent"]),
      isNull(schoolSeatInvoices.supersededAt)
    ))
    .orderBy(asc(schoolSeatInvoices.billingMonth))
    .for("update");
  let coveredStudents = school?.seatsPaid ?? 0;
  for (const invoice of open) {
    const order = "order" in change ? change.order : orderOn(invoice);
    const products = order.products.join(",");
    const outOfDate = invoice.coveredStudents !== coveredStudents
      || invoice.products !== products
      || invoice.includeAfterHours !== order.afterHours;
    const inReach = "order" in change || invoice.billingMonth > change.afterMonth;
    if (invoice.status !== "prepared" || !inReach || !outOfDate) {
      coveredStudents += billedStudents(invoice);
      continue;
    }
    const extraStudents = Math.max(0, invoice.activeStudents - coveredStudents);
    const yearlyCents = extraSeatsYearlyCents({ order, coveredStudents, extraStudents });
    const totalCents = seatInvoiceTotalCents({ yearlyCents, monthsLeft: invoice.monthsLeft });
    const nothingToSend = extraStudents === 0
      || yearlyCents === 0
      || (totalCents !== null && totalCents < MINIMUM_INVOICE_CENTS);
    await tx
      .update(schoolSeatInvoices)
      .set({
        ...(nothingToSend
          ? { status: "discarded" as const, closedAt: now }
          : { coveredStudents, extraStudents, products, includeAfterHours: order.afterHours, yearlyCents, totalCents }),
        revision: invoice.revision + 1,
        updatedAt: now,
      })
      .where(eq(schoolSeatInvoices.id, invoice.id));
    if (!nothingToSend) coveredStudents += extraStudents;
  }
}

/** The order an invoice was priced from. */
export function orderOn(invoice: SchoolSeatInvoice): SeatOrder {
  return { products: parseSeatProducts(invoice.products), afterHours: invoice.includeAfterHours };
}

async function changePreparedInvoice(
  id: string,
  revision: number,
  change: (invoice: SchoolSeatInvoice) => Partial<typeof schoolSeatInvoices.$inferInsert>
): Promise<SchoolSeatInvoice> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as SeatDatabase;
    const byId = eq(schoolSeatInvoices.id, id);
    const [owner] = await tx
      .select({ schoolId: schoolSeatInvoices.schoolId })
      .from(schoolSeatInvoices)
      .where(byId);
    if (owner) await tx.select({ id: schools.id }).from(schools).where(eq(schools.id, owner.schoolId)).for("update");
    const [invoice] = await tx.select().from(schoolSeatInvoices).where(byId).for("update");
    if (!invoice) throw new SeatInvoiceError(404, "NOT_FOUND", "Invoice not found");
    if (invoice.status !== "prepared") {
      throw new SeatInvoiceError(409, "NOT_PREPARED", "This invoice is no longer waiting to be sent");
    }
    if (invoice.revision !== revision) {
      throw new SeatInvoiceError(409, "STALE", "This invoice changed. Reload the page and try again");
    }
    const now = new Date();
    const [saved] = await tx
      .update(schoolSeatInvoices)
      .set({ ...change(invoice), revision: invoice.revision + 1, updatedAt: now })
      .where(byId)
      .returning();
    if (saved!.status !== "prepared" || saved!.extraStudents !== invoice.extraStudents) {
      await repriceUnsentInvoices(tx, invoice.schoolId, now, { afterMonth: invoice.billingMonth });
    }
    return saved!;
  });
}

export interface SeatInvoiceChanges {
  extraStudents?: number;
  monthsLeft?: number;
  yearlyCents?: number;
}

/** Changing the students prices them again, unless a price came with it. */
export function updateSeatInvoice(id: string, revision: number, changes: SeatInvoiceChanges) {
  return changePreparedInvoice(id, revision, (invoice) => {
    const extraStudents = changes.extraStudents ?? invoice.extraStudents;
    const monthsLeft = changes.monthsLeft ?? invoice.monthsLeft;
    const yearlyCents = changes.yearlyCents ?? (extraStudents === invoice.extraStudents
      ? invoice.yearlyCents
      : extraSeatsYearlyCents({ order: orderOn(invoice), coveredStudents: invoice.coveredStudents, extraStudents }));
    const totalCents = seatInvoiceTotalCents({ yearlyCents, monthsLeft });
    if (totalCents !== null && totalCents > MAXIMUM_INVOICE_CENTS) {
      throw new SeatInvoiceError(400, "TOTAL_TOO_LARGE", "The total is too large for one invoice");
    }
    return { extraStudents, monthsLeft, yearlyCents, totalCents };
  });
}

export function discardSeatInvoice(id: string, revision: number) {
  return changePreparedInvoice(id, revision, () => ({ status: "discarded", closedAt: new Date() }));
}

/**
 * Webhooks run without a tenant context. This binds one school for the rest of
 * the transaction, so row-level security lets it reach that school's rows.
 */
export async function bindSchoolForTransaction(tx: Pick<SeatDatabase, "execute">, schoolId: string): Promise<void> {
  await tx.execute(sql`SELECT set_config('app.school_id', ${schoolId}, true)`);
}

/**
 * A yearly payment sets the seats to its own student count, so open extra
 * invoices no longer describe the school: a prepared one is dropped, and a sent
 * one can still be paid but no longer adds seats or covers anyone. Call inside
 * the payment's transaction, after it locked the school row.
 */
export async function supersedeOpenSeatInvoices(
  tx: Pick<SeatDatabase, "execute" | "update">,
  schoolId: string,
  now: Date
): Promise<void> {
  await bindSchoolForTransaction(tx, schoolId);
  const open = and(eq(schoolSeatInvoices.schoolId, schoolId), isNull(schoolSeatInvoices.supersededAt));
  await tx
    .update(schoolSeatInvoices)
    .set({
      status: "discarded",
      supersededAt: now,
      closedAt: now,
      revision: sql`${schoolSeatInvoices.revision} + 1`,
      updatedAt: now,
    })
    .where(and(open, eq(schoolSeatInvoices.status, "prepared")));
  await tx
    .update(schoolSeatInvoices)
    .set({ supersededAt: now, updatedAt: now })
    .where(and(open, inArray(schoolSeatInvoices.status, ["sending", "sent"])));
}

export type SeatInvoiceOutcome =
  | { result: "applied"; seatsAdded: number }
  | { result: "already_applied" }
  | { result: "unmatched" };

/** Locks the school first, then the invoice: the order every seat writer uses. */
async function withSentSeatInvoice(
  input: { schoolId: string; seatInvoiceId: string; stripeInvoiceId: string },
  apply: (tx: SeatDatabase, invoice: SchoolSeatInvoice) => Promise<SeatInvoiceOutcome>
): Promise<SeatInvoiceOutcome> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as SeatDatabase;
    await tx.select({ id: schools.id }).from(schools).where(eq(schools.id, input.schoolId)).for("update");
    const [invoice] = await tx
      .select()
      .from(schoolSeatInvoices)
      .where(and(
        eq(schoolSeatInvoices.id, input.seatInvoiceId),
        eq(schoolSeatInvoices.schoolId, input.schoolId)
      ))
      .for("update");
    if (!invoice || invoice.stripeInvoiceId !== input.stripeInvoiceId) return { result: "unmatched" };
    return apply(tx, invoice);
  });
}

/**
 * Adds the paid extra students to the school's seats and records the amount.
 * The plan's end date, tier, status and product licenses are not touched.
 * Runs once per invoice however often Stripe repeats the event.
 */
export function applySeatInvoicePayment(input: {
  schoolId: string;
  seatInvoiceId: string;
  stripeInvoiceId: string;
  amountPaidCents: number;
  now?: Date;
}): Promise<SeatInvoiceOutcome> {
  const now = input.now ?? new Date();
  const amount = Math.max(0, Math.trunc(input.amountPaidCents || 0));
  return withSentSeatInvoice(input, async (tx, invoice) => {
    if (invoice.status === "paid") return { result: "already_applied" };
    if (invoice.status !== "sending" && invoice.status !== "sent") return { result: "unmatched" };
    const seatsAdded = invoice.supersededAt ? 0 : billedStudents(invoice);
    await tx
      .update(schoolSeatInvoices)
      .set({
        status: "paid",
        paidAt: now,
        closedAt: now,
        amountPaidCents: amount,
        sentAt: invoice.sentAt ?? now,
        sendingStartedAt: null,
        // A correction being checked right now was worked out for an unpaid one.
        revision: invoice.revision + 1,
        updatedAt: now,
      })
      .where(eq(schoolSeatInvoices.id, invoice.id));
    await tx
      .update(schools)
      .set({
        maxLicenses: sql`${schools.maxLicenses} + ${seatsAdded}`,
        lastPaymentAmount: amount,
        lastPaymentDate: now,
        totalPaid: sql`COALESCE(${schools.totalPaid}, 0) + ${amount}`,
        updatedAt: now,
      })
      .where(eq(schools.id, input.schoolId));
    return { result: "applied", seatsAdded };
  });
}

/** A voided invoice covers nobody, so its students are counted again next month. */
export function voidSeatInvoice(input: {
  schoolId: string;
  seatInvoiceId: string;
  stripeInvoiceId: string;
  now?: Date;
}): Promise<SeatInvoiceOutcome> {
  const now = input.now ?? new Date();
  return withSentSeatInvoice(input, async (tx, invoice) => {
    if (invoice.status === "void") return { result: "already_applied" };
    if (invoice.status !== "sending" && invoice.status !== "sent") return { result: "unmatched" };
    await tx
      .update(schoolSeatInvoices)
      .set({ status: "void", closedAt: now, sendingStartedAt: null, updatedAt: now })
      .where(eq(schoolSeatInvoices.id, invoice.id));
    await repriceUnsentInvoices(tx, input.schoolId, now, { afterMonth: invoice.billingMonth });
    return { result: "applied", seatsAdded: 0 };
  });
}
