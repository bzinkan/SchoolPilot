import { createHash } from "node:crypto";
import type { SchoolPilotMigration } from "./migrationLedger.js";

// Keep the application in the existing pre-tenant intake registry. Application
// links never confer membership or access to a different school's data.
export const ONBOARDING_EXPAND_SQL = `
ALTER TABLE school_inquiries ADD COLUMN IF NOT EXISTS onboarding jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS school_inquiries_onboarding_school_idx
  ON school_inquiries (school_id) WHERE onboarding IS NOT NULL AND school_id IS NOT NULL;
`;
export const onboardingMigration: SchoolPilotMigration = {
  id: "20261222_school_onboarding_expand",
  checksum: createHash("sha256").update(ONBOARDING_EXPAND_SQL).digest("hex"),
  mode: "transactional",
  apply: async (connection) => {
    await connection.query(ONBOARDING_EXPAND_SQL);
  },
};
