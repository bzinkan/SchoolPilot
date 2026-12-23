import { createHash } from "node:crypto";
import type { SchoolPilotMigration } from "./migrationLedger.js";

export const SCHOOL_SEAT_BILLING_SQL = `
SET LOCAL lock_timeout = '10s';
CREATE TABLE IF NOT EXISTS school_seat_overages (
  school_id TEXT PRIMARY KEY REFERENCES schools(id),
  over_since TIMESTAMPTZ NOT NULL,
  closed_month TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT school_seat_overages_closed_month_check
    CHECK (closed_month IS NULL OR closed_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
CREATE TABLE IF NOT EXISTS school_yearly_orders (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id TEXT NOT NULL REFERENCES schools(id),
  source TEXT NOT NULL,
  stripe_invoice_id TEXT,
  products TEXT NOT NULL,
  student_count INTEGER,
  after_hours BOOLEAN,
  recorded_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT school_yearly_orders_school_invoice_unique UNIQUE (school_id, stripe_invoice_id),
  CONSTRAINT school_yearly_orders_source_check CHECK (source IN ('invoice', 'onboarding', 'super_admin')),
  CONSTRAINT school_yearly_orders_invoice_check CHECK ((source = 'super_admin') = (stripe_invoice_id IS NULL)),
  CONSTRAINT school_yearly_orders_students_check CHECK (student_count IS NULL OR student_count > 0)
);
CREATE INDEX IF NOT EXISTS school_yearly_orders_newest_idx ON school_yearly_orders(school_id, created_at);
CREATE TABLE IF NOT EXISTS school_seat_invoices (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id TEXT NOT NULL REFERENCES schools(id),
  billing_month TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'prepared',
  seats_paid INTEGER NOT NULL,
  active_students INTEGER NOT NULL,
  plan_ends_at TIMESTAMPTZ,
  products TEXT NOT NULL,
  covered_students INTEGER NOT NULL,
  extra_students INTEGER NOT NULL,
  months_left INTEGER,
  yearly_cents INTEGER NOT NULL,
  include_after_hours BOOLEAN NOT NULL,
  total_cents INTEGER,
  revision INTEGER NOT NULL DEFAULT 1,
  stripe_invoice_id TEXT,
  stripe_invoice_url TEXT,
  send_attempt INTEGER NOT NULL DEFAULT 0,
  sending_started_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  sent_by TEXT,
  paid_at TIMESTAMPTZ,
  amount_paid_cents INTEGER,
  closed_at TIMESTAMPTZ,
  superseded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT school_seat_invoices_school_month_unique UNIQUE (school_id, billing_month),
  CONSTRAINT school_seat_invoices_stripe_invoice_unique UNIQUE (stripe_invoice_id),
  CONSTRAINT school_seat_invoices_billing_month_check CHECK (billing_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT school_seat_invoices_status_check
    CHECK (status IN ('prepared', 'sending', 'sent', 'paid', 'discarded', 'void')),
  CONSTRAINT school_seat_invoices_amounts_check CHECK (
    covered_students >= 0 AND extra_students > 0 AND revision > 0 AND send_attempt >= 0
    AND (months_left IS NULL OR months_left BETWEEN 1 AND 60)
    AND yearly_cents >= 0
    AND (total_cents IS NULL OR total_cents >= 0)
    AND (amount_paid_cents IS NULL OR amount_paid_cents >= 0)
  ),
  CONSTRAINT school_seat_invoices_priced_when_sent_check
    CHECK (status IN ('prepared', 'discarded') OR total_cents IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS school_seat_invoices_status_idx ON school_seat_invoices(status, billing_month);
ALTER TABLE school_seat_overages ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_seat_overages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON school_seat_overages;
CREATE POLICY tenant_isolation ON school_seat_overages
  USING (school_id = current_setting('app.school_id',true) OR current_setting('app.is_super',true) = 'on')
  WITH CHECK (school_id = current_setting('app.school_id',true) OR current_setting('app.is_super',true) = 'on');
ALTER TABLE school_seat_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_seat_invoices FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON school_seat_invoices;
CREATE POLICY tenant_isolation ON school_seat_invoices
  USING (school_id = current_setting('app.school_id',true) OR current_setting('app.is_super',true) = 'on')
  WITH CHECK (school_id = current_setting('app.school_id',true) OR current_setting('app.is_super',true) = 'on');
ALTER TABLE school_yearly_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_yearly_orders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON school_yearly_orders;
CREATE POLICY tenant_isolation ON school_yearly_orders
  USING (school_id = current_setting('app.school_id',true) OR current_setting('app.is_super',true) = 'on')
  WITH CHECK (school_id = current_setting('app.school_id',true) OR current_setting('app.is_super',true) = 'on');
`;

export const schoolSeatBillingMigration: SchoolPilotMigration = {
  id: "school-seat-billing-20261222",
  checksum: createHash("sha256").update(SCHOOL_SEAT_BILLING_SQL).digest("hex"),
  mode: "transactional",
  apply: async connection => { await connection.query(SCHOOL_SEAT_BILLING_SQL); },
};
