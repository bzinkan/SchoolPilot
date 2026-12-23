import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, unique, varchar } from "drizzle-orm/pg-core";
import { schools } from "./core.js";

export const SEAT_INVOICE_STATUSES = ["prepared", "sending", "sent", "paid", "discarded", "void"] as const;
export type SeatInvoiceStatus = (typeof SEAT_INVOICE_STATUSES)[number];

/**
 * One row while a school has more active students than paid seats. Kept apart
 * from `schools`, whose row teachers can read.
 */
export const schoolSeatOverages = pgTable("school_seat_overages", {
  schoolId: text("school_id").primaryKey().references(() => schools.id),
  overSince: timestamp("over_since", { withTimezone: true }).notNull(),
  // Last month ('YYYY-MM', school-local) whose month-end billing has run.
  closedMonth: text("closed_month"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  check("school_seat_overages_closed_month_check", sql`${table.closedMonth} IS NULL OR ${table.closedMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
]);

export const YEARLY_ORDER_SOURCES = ["invoice", "onboarding", "super_admin"] as const;
export type YearlyOrderSource = (typeof YEARLY_ORDER_SOURCES)[number];

/**
 * What a school bought for the year, newest row last: one for each paid yearly
 * invoice and one each time a super admin confirms or corrects it. The newest
 * row prices the school's extra students.
 */
export const schoolYearlyOrders = pgTable("school_yearly_orders", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  schoolId: text("school_id").notNull().references(() => schools.id),
  source: text("source").$type<YearlyOrderSource>().notNull(),
  // The paid invoice. One that is here already is a repeated Stripe event.
  stripeInvoiceId: text("stripe_invoice_id"),
  // Every app bought, live or not.
  products: text("products").notNull(),
  studentCount: integer("student_count"),
  // NULL when the invoice does not say: a super admin has to confirm it.
  afterHours: boolean("after_hours"),
  recordedBy: text("recorded_by"),
  // The time of the insert, not of the transaction, which may have waited for
  // the school's lock behind a newer one.
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, table => [
  unique("school_yearly_orders_school_invoice_unique").on(table.schoolId, table.stripeInvoiceId),
  index("school_yearly_orders_newest_idx").on(table.schoolId, table.createdAt),
  check("school_yearly_orders_source_check", sql`${table.source} IN ('invoice', 'onboarding', 'super_admin')`),
  check("school_yearly_orders_invoice_check", sql`(${table.source} = 'super_admin') = (${table.stripeInvoiceId} IS NULL)`),
  check("school_yearly_orders_students_check", sql`${table.studentCount} IS NULL OR ${table.studentCount} > 0`),
]);

/**
 * One approved correction that lowered a sent or paid invoice: a Stripe credit
 * note and the invoice's numbers after it. The invoice keeps its own numbers.
 */
export interface SeatInvoiceCredit {
  id: string;
  /** "issuing" until Stripe is known to have made the credit note. */
  state: "issuing" | "issued";
  amountCents: number;
  studentsRemoved: number;
  extraStudents: number;
  monthsLeft: number;
  yearlyCents: number;
  totalCents: number;
  /** Printed on the credit note. */
  reason: string;
  /** True for a paid invoice: the credit comes off the school's next invoice. */
  toBalance: boolean;
  approvedBy: string;
  approvedAt: string;
  issuedAt?: string;
  /** How far the school's paid seats went down with it. */
  seatsRemoved?: number;
  stripeCreditNoteId?: string;
  creditNoteUrl?: string | null;
}

/** Extra-student invoices: prepared at month end, sent only by a super admin. */
export const schoolSeatInvoices = pgTable("school_seat_invoices", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  schoolId: text("school_id").notNull().references(() => schools.id),
  billingMonth: text("billing_month").notNull(),
  status: text("status").$type<SeatInvoiceStatus>().notNull().default("prepared"),
  // What the numbers were when the invoice was prepared.
  seatsPaid: integer("seats_paid").notNull(),
  activeStudents: integer("active_students").notNull(),
  planEndsAt: timestamp("plan_ends_at", { withTimezone: true }),
  products: text("products").notNull(),
  // Students already paid for or billed. The extras are priced on top of these.
  coveredStudents: integer("covered_students").notNull(),
  extraStudents: integer("extra_students").notNull(),
  // NULL when the plan has no end date: a super admin fills it in.
  monthsLeft: integer("months_left"),
  // What the extras add to the yearly price, from calculateInvoice.
  yearlyCents: integer("yearly_cents").notNull(),
  includeAfterHours: boolean("include_after_hours").notNull(),
  totalCents: integer("total_cents"),
  revision: integer("revision").notNull().default(1),
  stripeInvoiceId: text("stripe_invoice_id"),
  stripeInvoiceUrl: text("stripe_invoice_url"),
  sendAttempt: integer("send_attempt").notNull().default(0),
  sendingStartedAt: timestamp("sending_started_at", { withTimezone: true }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  sentBy: text("sent_by"),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  amountPaidCents: integer("amount_paid_cents"),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  // Set when a yearly payment replaced the seat count this invoice was about.
  supersededAt: timestamp("superseded_at", { withTimezone: true }),
  // What issued credits took off, and every credit with who approved it.
  creditedStudents: integer("credited_students").notNull().default(0),
  creditedCents: integer("credited_cents").notNull().default(0),
  credits: jsonb("credits").$type<SeatInvoiceCredit[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  unique("school_seat_invoices_school_month_unique").on(table.schoolId, table.billingMonth),
  unique("school_seat_invoices_stripe_invoice_unique").on(table.stripeInvoiceId),
  index("school_seat_invoices_status_idx").on(table.status, table.billingMonth),
  check("school_seat_invoices_billing_month_check", sql`${table.billingMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
  check("school_seat_invoices_status_check", sql`${table.status} IN ('prepared', 'sending', 'sent', 'paid', 'discarded', 'void')`),
  check("school_seat_invoices_amounts_check", sql`${table.coveredStudents} >= 0 AND ${table.extraStudents} > 0 AND ${table.revision} > 0 AND ${table.sendAttempt} >= 0
    AND (${table.monthsLeft} IS NULL OR ${table.monthsLeft} BETWEEN 1 AND 60)
    AND ${table.yearlyCents} >= 0
    AND (${table.totalCents} IS NULL OR ${table.totalCents} >= 0)
    AND (${table.amountPaidCents} IS NULL OR ${table.amountPaidCents} >= 0)`),
  check("school_seat_invoices_priced_when_sent_check", sql`${table.status} IN ('prepared', 'discarded') OR ${table.totalCents} IS NOT NULL`),
  // Never more than the invoice was for.
  check("school_seat_invoices_credited_check", sql`${table.creditedStudents} BETWEEN 0 AND ${table.extraStudents}
    AND ${table.creditedCents} BETWEEN 0 AND COALESCE(${table.totalCents}, 0)`),
]);

export type SchoolYearlyOrder = typeof schoolYearlyOrders.$inferSelect;
export type SchoolSeatInvoice = typeof schoolSeatInvoices.$inferSelect;
