import { and, asc, desc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import db from "../db.js";
import { productLicenses, schools } from "../schema/core.js";
import { students } from "../schema/students.js";
import { safeErrorMetadata } from "../util/safeLogging.js";
import {
  schoolSeatInvoices,
  schoolSeatOverages,
  type SchoolSeatInvoice,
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
} from "./schoolSeatMath.js";

type SeatDatabase = typeof db;

export interface SchoolSeats extends SeatCounts {
  schoolId: string;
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
      billed: sql<number>`COALESCE(sum(${schoolSeatInvoices.extraStudents}) FILTER (WHERE ${schoolSeatInvoices.status} IN ('sending', 'sent')), 0)::int`.as("billed_count"),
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
  const licensed = database
    .select({
      schoolId: productLicenses.schoolId,
      products: sql<string>`string_agg(DISTINCT ${productLicenses.product}, ',' ORDER BY ${productLicenses.product})`.as("licensed_products"),
    })
    .from(productLicenses)
    .where(and(
      eq(productLicenses.status, "active"),
      schoolId ? eq(productLicenses.schoolId, schoolId) : undefined
    ))
    .groupBy(productLicenses.schoolId)
    .as("seat_licenses");

  const rows = await database
    .select({
      schoolId: schools.id,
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
      products: licensed.products,
      overSince: schoolSeatOverages.overSince,
      closedMonth: schoolSeatOverages.closedMonth,
    })
    .from(schools)
    .leftJoin(active, eq(active.schoolId, schools.id))
    .leftJoin(invoiced, eq(invoiced.schoolId, schools.id))
    .leftJoin(licensed, eq(licensed.schoolId, schools.id))
    .leftJoin(schoolSeatOverages, eq(schoolSeatOverages.schoolId, schools.id))
    .where(and(isNull(schools.deletedAt), schoolId ? eq(schools.id, schoolId) : undefined));

  return rows.map((row) => {
    const counts = countSeats({
      hasRecordedPayment: row.lastPaymentDate !== null,
      seatsPaid: row.seatsPaid,
      activeStudents: row.activeStudents ?? 0,
      extrasBilled: row.extrasBilled ?? 0,
      extrasPrepared: row.extrasPrepared ?? 0,
      products: parseSeatProducts(row.products ?? ""),
      monthsLeft: nextSeatBilling(row, now).monthsLeft,
    });
    return {
      ...counts,
      schoolId: row.schoolId,
      overSince: counts.over > 0 ? row.overSince : null,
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
 * for a school with no recorded payment, or for students that add nothing to
 * the yearly price.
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
    if (!seats || !seats.billable || seats.over === 0 || seats.seatsPaid === null) return false;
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
          gt(schoolSeatInvoices.planEndsAt, now),
          lt(schoolSeatInvoices.planEndsAt, seats.planEndsAt)
        ))
        .limit(1);
      if (oldTerm) monthsLeft = 12;
    }
    if (monthsLeft !== null && monthsLeft <= MONTHS_LEFT_TO_RENEWAL) return false;

    const coveredStudents = seats.activeStudents - seats.extrasToBill;
    const yearlyCents = extraSeatsYearlyCents({
      products: seats.products,
      coveredStudents,
      extraStudents: seats.extrasToBill,
      includeAfterHours: false,
    });
    const inserted = await tx
      .insert(schoolSeatInvoices)
      .values({
        schoolId,
        billingMonth,
        seatsPaid: seats.seatsPaid,
        activeStudents: seats.activeStudents,
        planEndsAt: seats.planEndsAt,
        products: seats.products.join(","),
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
      if (seats.over === 0) {
        await database.delete(schoolSeatOverages).where(eq(schoolSeatOverages.schoolId, seats.schoolId));
        continue;
      }
      result.over += 1;
      if (!seats.overSince) {
        await database
          .insert(schoolSeatOverages)
          .values({ schoolId: seats.schoolId, overSince: now, updatedAt: now })
          .onConflictDoNothing();
      }
      if (!seats.billable) continue;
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
    createdAt: invoice.createdAt,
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
 * An unsent invoice is priced on top of the ones before it. When one of those
 * stops covering its students, or covers a different number, the later ones are
 * priced again from what is still covered, so the same step up in the yearly
 * price is never billed twice. Call after the school row is locked.
 */
async function repriceLaterInvoices(
  tx: SeatDatabase,
  schoolId: string,
  billingMonth: string,
  now: Date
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
    if (
      invoice.status !== "prepared"
      || invoice.billingMonth <= billingMonth
      || invoice.coveredStudents === coveredStudents
    ) {
      coveredStudents += invoice.extraStudents;
      continue;
    }
    const extraStudents = Math.max(0, invoice.activeStudents - coveredStudents);
    const yearlyCents = extraSeatsYearlyCents({
      products: parseSeatProducts(invoice.products),
      coveredStudents,
      extraStudents,
      includeAfterHours: invoice.includeAfterHours,
    });
    const totalCents = seatInvoiceTotalCents({ yearlyCents, monthsLeft: invoice.monthsLeft });
    const nothingToSend = extraStudents === 0
      || yearlyCents === 0
      || (totalCents !== null && totalCents < MINIMUM_INVOICE_CENTS);
    await tx
      .update(schoolSeatInvoices)
      .set({
        ...(nothingToSend
          ? { status: "discarded" as const, closedAt: now }
          : { coveredStudents, extraStudents, yearlyCents, totalCents }),
        revision: invoice.revision + 1,
        updatedAt: now,
      })
      .where(eq(schoolSeatInvoices.id, invoice.id));
    if (!nothingToSend) coveredStudents += extraStudents;
  }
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
      await repriceLaterInvoices(tx, invoice.schoolId, invoice.billingMonth, now);
    }
    return saved!;
  });
}

export interface SeatInvoiceChanges {
  extraStudents?: number;
  monthsLeft?: number;
  yearlyCents?: number;
  includeAfterHours?: boolean;
}

/** Changing the students or the add-on prices them again, unless a price came with it. */
export function updateSeatInvoice(id: string, revision: number, changes: SeatInvoiceChanges) {
  return changePreparedInvoice(id, revision, (invoice) => {
    const products = parseSeatProducts(invoice.products);
    const extraStudents = changes.extraStudents ?? invoice.extraStudents;
    const monthsLeft = changes.monthsLeft ?? invoice.monthsLeft;
    const includeAfterHours = changes.includeAfterHours ?? invoice.includeAfterHours;
    if (includeAfterHours && products.length === 0) {
      throw new SeatInvoiceError(400, "NO_AFTER_HOURS_PRICE", "There is no after-hours price for this school");
    }
    const priceAgain = extraStudents !== invoice.extraStudents || includeAfterHours !== invoice.includeAfterHours;
    const yearlyCents = changes.yearlyCents ?? (priceAgain
      ? extraSeatsYearlyCents({ products, coveredStudents: invoice.coveredStudents, extraStudents, includeAfterHours })
      : invoice.yearlyCents);
    const totalCents = seatInvoiceTotalCents({ yearlyCents, monthsLeft });
    if (totalCents !== null && totalCents > MAXIMUM_INVOICE_CENTS) {
      throw new SeatInvoiceError(400, "TOTAL_TOO_LARGE", "The total is too large for one invoice");
    }
    return { extraStudents, monthsLeft, includeAfterHours, yearlyCents, totalCents };
  });
}

export function discardSeatInvoice(id: string, revision: number) {
  return changePreparedInvoice(id, revision, () => ({ status: "discarded", closedAt: new Date() }));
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
  // Webhooks run without a tenant context; bind this school for the rest of the
  // transaction so row-level security lets the update see its rows.
  await tx.execute(sql`SELECT set_config('app.school_id', ${schoolId}, true)`);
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
    const seatsAdded = invoice.supersededAt ? 0 : invoice.extraStudents;
    await tx
      .update(schoolSeatInvoices)
      .set({
        status: "paid",
        paidAt: now,
        closedAt: now,
        amountPaidCents: amount,
        sentAt: invoice.sentAt ?? now,
        sendingStartedAt: null,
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
    await repriceLaterInvoices(tx, input.schoolId, invoice.billingMonth, now);
    return { result: "applied", seatsAdded: 0 };
  });
}
