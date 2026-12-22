import assert from "node:assert/strict";
import test from "node:test";
import * as api from "../src/config/pricing.ts";
import * as web from "../schoolpilot-app/src/shared/utils/pricing.js";

const ONE = ["CLASSPILOT"];
const TWO = ["CLASSPILOT", "PASSPILOT"];
const THREE = ["CLASSPILOT", "GOPILOT", "PASSPILOT"];

const dollars = (products, students, options) =>
  api.calculateInvoice(products, students, options).totalCents / 100;

test("a yearly order costs what the price list says", () => {
  for (const [products, students, expected] of [
    // One app: $4 a student, $3 from 1,000 students.
    [ONE, 100, 400],
    [["GOPILOT"], 100, 400],
    [["PASSPILOT"], 100, 400],
    [ONE, 500, 2_000],
    [ONE, 1_000, 3_000],
    [["PASSPILOT"], 2_100, 6_300],
    // Two apps $5 and three apps $6 at every size.
    [TWO, 500, 2_500],
    [TWO, 1_000, 5_000],
    [THREE, 500, 3_000],
    [THREE, 1_000, 6_000],
  ]) {
    assert.equal(dollars(products, students), expected, `${products} for ${students}`);
  }
});

test("the smallest yearly order is $99, add-ons included", () => {
  assert.equal(dollars(ONE, 6), 99);
  assert.equal(dollars(THREE, 6), 99);
  assert.equal(dollars(ONE, 24), 99);
  assert.equal(dollars(ONE, 25), 100);
  // 20 students at $4 plus the $1 add-on is $100, so nothing is added.
  assert.equal(dollars(ONE, 20), 99);
  assert.equal(dollars(ONE, 20, { has24x7Monitoring: true }), 100);
  assert.deepEqual(api.calculateInvoice(ONE, 6).adjustmentItems, [{
    key: "yearly_minimum",
    label: "Yearly minimum",
    description: "Brings the order up to the $99 yearly minimum",
    totalCents: 7_500,
  }]);
  assert.deepEqual(api.calculateInvoice(ONE, 25).adjustmentItems, []);
  // Nothing to order means nothing to pay.
  assert.equal(api.calculateInvoice([], 6).totalCents, 0);
  assert.equal(api.calculateInvoice(ONE, 0).totalCents, 0);
});

test("a smaller school never pays more than a bigger one", () => {
  for (const products of [ONE, TWO, THREE]) {
    let previous = 0;
    for (let students = 1; students <= 1_500; students += 1) {
      const total = dollars(products, students);
      assert.ok(total >= previous, `${products}: ${students} students cost less than ${students - 1}`);
      previous = total;
    }
  }
  assert.equal(dollars(ONE, 750), 3_000);
  assert.deepEqual(api.calculateInvoice(ONE, 750).adjustmentItems, []);
  assert.equal(dollars(ONE, 999), 3_000);
  assert.deepEqual(api.calculateInvoice(ONE, 999).adjustmentItems, [{
    key: "one_app_cap",
    label: "Price cap",
    description: "One-app price cap for schools under 1,000 students",
    totalCents: -99_600,
  }]);
  // The cap is on the app, so add-ons still count in full.
  assert.equal(dollars(ONE, 999, { has24x7Monitoring: true }), 3_999);
});

test("the per-student rate leaves out the yearly minimum and the cap", () => {
  for (const { perStudentRateDollars } of [api, web]) {
    assert.equal(perStudentRateDollars(1, 6), 4);
    assert.equal(perStudentRateDollars(1, 999), 4);
    assert.equal(perStudentRateDollars(1, 1_000), 3);
    assert.equal(perStudentRateDollars(2, 6), 5);
    assert.equal(perStudentRateDollars(2, 5_000), 5);
    assert.equal(perStudentRateDollars(3, 6), 6);
    assert.equal(perStudentRateDollars(3, 5_000), 6);
  }
});

test("the lines on an invoice always add up to its total", () => {
  for (const products of [ONE, TWO, THREE]) {
    for (const students of [1, 6, 24, 25, 333, 750, 751, 999, 1_000, 1_001, 2_100]) {
      for (const options of [undefined, { has24x7Monitoring: true, mailpilotAddonCents: 12_345 }]) {
        const invoice = api.calculateInvoice(products, students, options);
        const lines = invoice.lineItems.reduce((sum, item) => sum + item.perStudentCents * students, 0)
          + invoice.addonItems.reduce((sum, item) => sum + item.unitAmountCents * item.quantity, 0)
          + invoice.adjustmentItems.reduce((sum, item) => sum + item.totalCents, 0);
        assert.equal(lines, invoice.totalCents, `${products} for ${students}`);
      }
    }
  }
});

test("the preview shows the same money as the invoice", () => {
  for (const products of [ONE, ["GOPILOT"], TWO, THREE]) {
    for (let students = 1; students <= 1_200; students += 1) {
      for (const options of [undefined, { has24x7Monitoring: true, mailpilotAddonCents: 12_345 }]) {
        const invoice = api.calculateInvoice(products, students, options);
        const preview = web.calculateInvoicePreview(products, students, options);
        assert.equal(preview.totalCents, invoice.totalCents, `${products} for ${students}`);
        assert.deepEqual(preview.adjustmentItems, invoice.adjustmentItems);
      }
    }
  }
});
