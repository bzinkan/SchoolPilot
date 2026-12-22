import assert from "node:assert/strict";
import test from "node:test";
import { calculateInvoice } from "../src/config/pricing.ts";
import { calculateInvoicePreview } from "../schoolpilot-app/src/shared/utils/pricing.js";

// The API writes the Stripe invoice; the web app shows the preview. A school
// has to read the same name and price in both.
for (const [name, calculate] of [["invoice", calculateInvoice], ["preview", calculateInvoicePreview]]) {
  test(`the ${name} calls the add-on after-hours monitoring at $1 a student`, () => {
    const { addonItems, addonLabel } = calculate(["CLASSPILOT"], 200, { has24x7Monitoring: true });
    assert.deepEqual(addonItems, [{
      key: "24x7_monitoring",
      label: "After-hours monitoring",
      description: "After-hours monitoring add-on ($1.00/student)",
      unitAmountCents: 100,
      quantity: 200,
      totalCents: 20_000,
    }]);
    assert.equal(addonLabel, "After-hours monitoring");
  });
}
