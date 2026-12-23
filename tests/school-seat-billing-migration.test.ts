import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import { schoolPilot27ExpandMigrations } from "../src/db/migrations27.js";
import { SCHOOL_SEAT_BILLING_SQL, schoolSeatBillingMigration } from "../src/db/schoolSeatBillingMigration.js";
import { SCHOOL_SEAT_CREDITS_SQL, schoolSeatCreditsMigration } from "../src/db/schoolSeatCreditsMigration.js";

const TABLES = ["school_seat_invoices", "school_seat_overages", "school_yearly_orders"];

test("seat billing migrations are additive expand migrations with verified checksums", () => {
  for (const [migration, source] of [[schoolSeatBillingMigration, SCHOOL_SEAT_BILLING_SQL], [schoolSeatCreditsMigration, SCHOOL_SEAT_CREDITS_SQL]] as const) {
    assert.equal(migration.mode, "transactional");
    assert.equal(migration.checksum, createHash("sha256").update(source).digest("hex"));
    assert.equal(schoolPilot27ExpandMigrations.filter((row) => row.id === migration.id).length, 1);
  }
  const position = (id: string) => schoolPilot27ExpandMigrations.findIndex((row) => row.id === id);
  assert.ok(position(schoolSeatBillingMigration.id) < position(schoolSeatCreditsMigration.id));
});

test("seat billing migration repeats safely and isolates schools under a non-owner role", async (context) => {
  const connectionString = process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
  assert.ok(connectionString, "A local privileged bootstrap URL is required");
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(new URL(connectionString).hostname));
  const client = new pg.Client({ connectionString });
  await client.connect();
  const tag = randomUUID().replaceAll("-", "");
  const schema = `seat_billing_${tag}`;
  const role = `seat_billing_rls_${tag}`;
  const schools: [string, string] = [randomUUID(), randomUUID()];
  const insertInvoice = "INSERT INTO school_seat_invoices(school_id,billing_month,seats_paid,active_students,products,covered_students,extra_students,yearly_cents,include_after_hours) VALUES($1,$2,200,212,'PASSPILOT',200,$3,4800,false)";
  const insertOrder = "INSERT INTO school_yearly_orders(school_id,source,stripe_invoice_id,products,student_count,after_hours) VALUES($1,$2,$3,'PASSPILOT',$4,false)";
  try {
    await client.query("BEGIN");
    await client.query(`CREATE SCHEMA ${schema}; SET LOCAL search_path TO ${schema}, public`);
    await client.query("CREATE TABLE schools(id TEXT PRIMARY KEY)");
    await client.query("INSERT INTO schools(id) VALUES($1),($2)", schools);
    await schoolSeatBillingMigration.apply(client);
    for (const school of schools) {
      await client.query("INSERT INTO school_seat_overages(school_id,over_since) VALUES($1,now())", [school]);
      await client.query(insertInvoice, [school, "2026-11", 12]);
      await client.query(insertOrder, [school, "invoice", "in_first", 200]);
    }
    await schoolSeatBillingMigration.apply(client);
    for (let run = 0; run < 2; run += 1) await schoolSeatCreditsMigration.apply(client);
    for (const table of TABLES) {
      assert.equal((await client.query(`SELECT count(*)::int AS count FROM ${table}`)).rows[0].count, 2);
    }

    await client.query(`CREATE ROLE ${role} NOSUPERUSER NOBYPASSRLS NOINHERIT NOLOGIN`);
    await client.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
    await client.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${role}`);
    await client.query(`SET LOCAL ROLE ${role}`);
    await client.query("SELECT set_config('app.is_super','',true),set_config('app.school_id','',true)");
    const rejected = async (code: string, query: string, values: unknown[]) => {
      await client.query("SAVEPOINT expected_failure");
      try { await assert.rejects(client.query(query, values), { code }); }
      finally { await client.query("ROLLBACK TO SAVEPOINT expected_failure"); }
    };

    await context.test("every table forces the policy and deny unscoped reads", async () => {
      const policies = await client.query("SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,p.polqual IS NOT NULL AS using_policy,p.polwithcheck IS NOT NULL AS check_policy FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_policy p ON p.polrelid=c.oid WHERE n.nspname=$1 AND p.polname='tenant_isolation' ORDER BY c.relname", [schema]);
      assert.deepEqual(policies.rows, TABLES.map((relname) => ({ relname, relrowsecurity: true, relforcerowsecurity: true, using_policy: true, check_policy: true })));
      for (const table of TABLES) assert.equal((await client.query(`SELECT * FROM ${table}`)).rowCount, 0);
    });

    await context.test("a school reaches only its own rows", async () => {
      await client.query("SELECT set_config('app.school_id',$1,true)", [schools[0]]);
      for (const table of TABLES) {
        assert.deepEqual((await client.query(`SELECT school_id FROM ${table}`)).rows, [{ school_id: schools[0] }]);
        assert.equal((await client.query(`UPDATE ${table} SET school_id=school_id WHERE school_id=$1`, [schools[1]])).rowCount, 0);
        await rejected("42501", `UPDATE ${table} SET school_id=$1 WHERE school_id=$2`, [schools[1], schools[0]]);
      }
      await rejected("42501", insertInvoice, [schools[1], "2026-12", 3]);
      await rejected("42501", insertOrder, [schools[1], "invoice", "in_second", 200]);
    });

    await context.test("the database holds one invoice a month and refuses impossible rows", async () => {
      await rejected("23505", insertInvoice, [schools[0], "2026-11", 3]);
      await rejected("23514", insertInvoice, [schools[0], "2026-13", 3]);
      await rejected("23514", insertInvoice, [schools[0], "2026-12", 0]);
      await rejected("23514", "UPDATE school_seat_invoices SET months_left=0 WHERE school_id=$1", [schools[0]]);
      await rejected("23514", "UPDATE school_seat_invoices SET status='unknown' WHERE school_id=$1", [schools[0]]);
      // An invoice cannot be sent before it has a total.
      await rejected("23514", "UPDATE school_seat_invoices SET status='sent' WHERE school_id=$1", [schools[0]]);
      // A credit is never more than the invoice was for.
      await rejected("23514", "UPDATE school_seat_invoices SET credited_students=13 WHERE school_id=$1", [schools[0]]);
      await rejected("23514", "UPDATE school_seat_invoices SET credited_cents=1 WHERE school_id=$1", [schools[0]]);
      await rejected("23514", "UPDATE school_seat_invoices SET total_cents=2400,credited_cents=2401 WHERE school_id=$1", [schools[0]]);
      await rejected("23514", "UPDATE school_seat_overages SET closed_month='November' WHERE school_id=$1", [schools[0]]);
      // One yearly invoice is one order, and only a super admin has none.
      await rejected("23505", insertOrder, [schools[0], "invoice", "in_first", 200]);
      await rejected("23514", insertOrder, [schools[0], "invoice", null, 200]);
      await rejected("23514", insertOrder, [schools[0], "super_admin", "in_other", 200]);
      await rejected("23514", insertOrder, [schools[0], "super_admin", null, 0]);
      await client.query(insertOrder, [schools[0], "super_admin", null, 200]);
      await client.query(insertOrder, [schools[0], "super_admin", null, 210]);
    });
  } finally { await client.query("ROLLBACK").catch(() => {}); await client.end(); }
});
