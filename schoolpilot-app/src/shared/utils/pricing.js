export const PRODUCT_PRICING = {
  CLASSPILOT: { label: 'ClassPilot', basePriceDollars: 0 },
  GOPILOT:    { label: 'GoPilot',    basePriceDollars: 0 },
  PASSPILOT:  { label: 'PassPilot',  basePriceDollars: 0 },
};

// Mirrors src/config/pricing.ts, which writes the invoice. Change both together.
// Yearly price per student by number of apps, the same at every school size...
export const PER_STUDENT_BY_PRODUCT_COUNT = { 1: 4, 2: 5, 3: 6 };

// ...except that one app costs less per student from this many students.
export const LARGE_SCHOOL_STUDENTS = 1000;
export const LARGE_SCHOOL_ONE_APP_PER_STUDENT = 3;

// Smallest yearly order, add-ons included.
export const MINIMUM_YEARLY_ORDER_DOLLARS = 99;

// Yearly price per student, all apps together, for the school's whole student count.
export function perStudentRateDollars(productCount, studentCount) {
  if (productCount === 1 && studentCount >= LARGE_SCHOOL_STUDENTS) {
    return LARGE_SCHOOL_ONE_APP_PER_STUDENT;
  }
  return PER_STUDENT_BY_PRODUCT_COUNT[productCount] ?? productCount * PER_STUDENT_BY_PRODUCT_COUNT[1];
}

// After-hours monitoring add-on: $1/student/year
export const MONITORING_24_7_PER_STUDENT = 1;

// Legacy — kept for compatibility
export const BUNDLE_DISCOUNTS = { 2: 0, 3: 0 };

export function calculateInvoicePreview(products, studentCount, options) {
  const productCount = products.length;
  const perStudentDollars = perStudentRateDollars(productCount, studentCount) / productCount;

  const lineItems = products.map((key) => {
    const p = PRODUCT_PRICING[key];
    if (!p) return null;
    const perStudentCents = Math.round(perStudentDollars * 100);
    const perStudentTotalCents = perStudentCents * studentCount;
    return {
      product: key,
      label: p.label,
      baseCents: 0,
      perStudentDollars,
      perStudentTotalCents,
      subtotalCents: perStudentTotalCents,
    };
  }).filter(Boolean);

  const subtotalCents = lineItems.reduce((sum, item) => sum + item.subtotalCents, 0);
  const addonItems = [];
  if (options?.has24x7Monitoring) {
    addonItems.push({
      key: '24x7_monitoring',
      label: 'After-hours monitoring',
      description: 'After-hours monitoring add-on ($1.00/student)',
      unitAmountCents: MONITORING_24_7_PER_STUDENT * 100,
      quantity: studentCount,
      totalCents: MONITORING_24_7_PER_STUDENT * 100 * studentCount,
    });
  }
  const mailpilotAddonCents = Math.max(0, Math.round(options?.mailpilotAddonCents || 0));
  if (mailpilotAddonCents > 0) {
    const description = options?.mailpilotAddonDescription?.trim() || 'MailPilot Email Safety Add-On';
    addonItems.push({
      key: 'mailpilot',
      label: description,
      description,
      unitAmountCents: mailpilotAddonCents,
      quantity: 1,
      totalCents: mailpilotAddonCents,
    });
  }
  const addonCents = addonItems.reduce((sum, item) => sum + item.totalCents, 0);

  // Shown as their own lines so the total is not a surprise.
  const adjustmentItems = [];
  // A school just under the large-school size never pays more for one app than
  // a school at that size.
  const oneAppCapCents = LARGE_SCHOOL_STUDENTS * LARGE_SCHOOL_ONE_APP_PER_STUDENT * 100;
  if (productCount === 1 && studentCount < LARGE_SCHOOL_STUDENTS && subtotalCents > oneAppCapCents) {
    adjustmentItems.push({
      key: 'one_app_cap',
      label: 'Price cap',
      description: `One-app price cap for schools under ${LARGE_SCHOOL_STUDENTS.toLocaleString('en-US')} students`,
      totalCents: oneAppCapCents - subtotalCents,
    });
  }
  const orderCents = adjustmentItems.reduce((sum, item) => sum + item.totalCents, subtotalCents + addonCents);
  const minimumCents = MINIMUM_YEARLY_ORDER_DOLLARS * 100;
  if (productCount > 0 && studentCount > 0 && orderCents < minimumCents) {
    adjustmentItems.push({
      key: 'yearly_minimum',
      label: 'Yearly minimum',
      description: `Brings the order up to the $${MINIMUM_YEARLY_ORDER_DOLLARS} yearly minimum`,
      totalCents: minimumCents - orderCents,
    });
  }
  const adjustmentCents = adjustmentItems.reduce((sum, item) => sum + item.totalCents, 0);
  const totalCents = subtotalCents + addonCents + adjustmentCents;

  return {
    lineItems,
    addonItems,
    adjustmentItems,
    subtotalCents,
    addonCents,
    addonLabel: addonItems.length === 1 ? addonItems[0].label : addonItems.length > 1 ? 'Add-ons' : null,
    discountRate: 0,
    discountCents: 0,
    totalCents,
  };
}

export function formatCents(cents) {
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
