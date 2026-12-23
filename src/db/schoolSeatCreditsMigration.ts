import { createHash } from "node:crypto";
import type { SchoolPilotMigration } from "./migrationLedger.js";

/** Columns on an existing tenant table, so its row-level security covers them. */
export const SCHOOL_SEAT_CREDITS_SQL = `
SET LOCAL lock_timeout = '10s';
ALTER TABLE school_seat_invoices
  ADD COLUMN IF NOT EXISTS credited_students INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS credited_cents INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS credits JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE school_seat_invoices DROP CONSTRAINT IF EXISTS school_seat_invoices_credited_check;
ALTER TABLE school_seat_invoices ADD CONSTRAINT school_seat_invoices_credited_check CHECK (
  credited_students BETWEEN 0 AND extra_students
  AND credited_cents BETWEEN 0 AND COALESCE(total_cents, 0)
);
`;

export const schoolSeatCreditsMigration: SchoolPilotMigration = {
  id: "school-seat-credits-20261223",
  checksum: createHash("sha256").update(SCHOOL_SEAT_CREDITS_SQL).digest("hex"),
  mode: "transactional",
  apply: async connection => { await connection.query(SCHOOL_SEAT_CREDITS_SQL); },
};
