import { and, desc, eq, sql } from "drizzle-orm";
import db from "../db.js";
import type { ProductKey } from "../config/pricing.js";
import { schools } from "../schema/core.js";
import { schoolYearlyOrders, type SchoolYearlyOrder } from "../schema/schoolSeats.js";
import { auditLogs } from "../schema/shared.js";
import { parseSeatProducts } from "./schoolSeatMath.js";
import { SeatInvoiceError, bindSchoolForTransaction, repriceUnsentInvoices, seatOrder } from "./schoolSeats.js";

type OrderDatabase = typeof db;

/** The yearly webhook reads this from the invoice it sent. */
export const AFTER_HOURS_METADATA_KEY = "afterHoursMonitoring";

/** Null for an invoice that does not say, such as one sent by an older version. */
export function afterHoursFromMetadata(metadata: Record<string, string> | null | undefined): boolean | null {
  const value = metadata?.[AFTER_HOURS_METADATA_KEY];
  return value === "yes" ? true : value === "no" ? false : null;
}

export interface PaidYearlyInvoice {
  schoolId: string;
  stripeInvoiceId: string;
  products: readonly string[];
  studentCount: number | null;
  afterHours: boolean | null;
}

/**
 * Keeps what a paid yearly invoice bought, once for each invoice. Call inside the
 * payment's transaction.
 */
export async function recordPaidOrder(
  tx: Pick<OrderDatabase, "execute" | "insert">,
  source: "invoice" | "onboarding",
  { schoolId, stripeInvoiceId, products, studentCount, afterHours }: PaidYearlyInvoice
): Promise<void> {
  await bindSchoolForTransaction(tx, schoolId);
  await tx.insert(schoolYearlyOrders).values({
    schoolId, source, stripeInvoiceId, products: products.join(","), studentCount, afterHours,
  }).onConflictDoNothing({ target: [schoolYearlyOrders.schoolId, schoolYearlyOrders.stripeInvoiceId] });
}

/**
 * Whether this yearly invoice was applied before. Stripe repeats events, and a
 * repeat must not add its amount again or put the seats back to its own count.
 * Payments from before orders were kept are found in the audit log. Call after
 * the school row is locked.
 */
export async function yearlyInvoiceWasApplied(
  tx: Pick<OrderDatabase, "execute" | "select">,
  schoolId: string,
  stripeInvoiceId: string
): Promise<boolean> {
  await bindSchoolForTransaction(tx, schoolId);
  const [order] = await tx
    .select({ id: schoolYearlyOrders.id })
    .from(schoolYearlyOrders)
    .where(and(eq(schoolYearlyOrders.schoolId, schoolId), eq(schoolYearlyOrders.stripeInvoiceId, stripeInvoiceId)))
    .limit(1);
  if (order) return true;
  const [logged] = await tx
    .select({ id: auditLogs.id })
    .from(auditLogs)
    .where(and(
      eq(auditLogs.schoolId, schoolId),
      eq(auditLogs.action, "billing.invoice_paid"),
      sql`${auditLogs.metadata}->>'invoiceId' = ${stripeInvoiceId}`
    ))
    .limit(1);
  return logged !== undefined;
}

async function newestOrder(
  database: Pick<OrderDatabase, "select">,
  schoolId: string
): Promise<SchoolYearlyOrder | undefined> {
  const [order] = await database
    .select()
    .from(schoolYearlyOrders)
    .where(eq(schoolYearlyOrders.schoolId, schoolId))
    .orderBy(desc(schoolYearlyOrders.createdAt))
    .limit(1);
  return order;
}

/** The newest order as the super admin sees it, or null when none was ever kept. */
export async function getYearlyOrder(schoolId: string) {
  const order = await newestOrder(db, schoolId);
  return order ? yearlyOrderView(order) : null;
}

export function yearlyOrderView(order: SchoolYearlyOrder) {
  return {
    id: order.id,
    source: order.source,
    products: parseSeatProducts(order.products),
    studentCount: order.studentCount,
    afterHours: order.afterHours,
    confirmed: seatOrder(order) !== null,
    createdAt: order.createdAt,
  };
}

export interface OrderConfirmation {
  schoolId: string;
  products: ProductKey[];
  studentCount: number;
  afterHours: boolean;
  /** What the form was filled in from, so an old one cannot undo a payment. */
  seenOrderId: string | null;
  seenSeats: number | null;
  actorId: string;
}

/**
 * A super admin says what a school bought for the year. The student count becomes
 * the paid seats, and unsent extra-student invoices are priced again from it.
 */
export async function confirmYearlyOrder(input: OrderConfirmation): Promise<{
  order: SchoolYearlyOrder;
  previousSeats: number | null;
}> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as OrderDatabase;
    const [school] = await tx.select().from(schools).where(eq(schools.id, input.schoolId)).for("update");
    if (!school || school.deletedAt) throw new SeatInvoiceError(404, "NOT_FOUND", "School not found");
    if (!school.lastPaymentDate) {
      throw new SeatInvoiceError(409, "NO_PAYMENT", "This school has no recorded payment yet");
    }
    const newest = await newestOrder(tx, school.id);
    if ((newest?.id ?? null) !== input.seenOrderId || school.maxLicenses !== input.seenSeats) {
      throw new SeatInvoiceError(409, "STALE", "This school's order changed. Reload the page and try again");
    }
    const now = new Date();
    const [order] = await tx
      .insert(schoolYearlyOrders)
      .values({
        schoolId: school.id,
        source: "super_admin",
        products: input.products.join(","),
        studentCount: input.studentCount,
        afterHours: input.afterHours,
        recordedBy: input.actorId,
      })
      .returning();
    await tx
      .update(schools)
      .set({ maxLicenses: input.studentCount, updatedAt: now })
      .where(eq(schools.id, school.id));
    await repriceUnsentInvoices(tx, school.id, now, { order: seatOrder(order!)! });
    return { order: order!, previousSeats: school.maxLicenses };
  });
}
