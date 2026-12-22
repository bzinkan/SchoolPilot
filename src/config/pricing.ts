export const PRODUCT_PRICING = {
  CLASSPILOT: {
    label: "ClassPilot",
    basePriceDollars: 0,
    stripeProductId: process.env.STRIPE_PRODUCT_CLASSPILOT || "prod_U6MPNh7Ygg2xZ5",
  },
  GOPILOT: {
    label: "GoPilot",
    basePriceDollars: 0,
    stripeProductId: process.env.STRIPE_PRODUCT_GOPILOT || "prod_U6MPwHnROzofRz",
  },
  PASSPILOT: {
    label: "PassPilot",
    basePriceDollars: 0,
    stripeProductId: process.env.STRIPE_PRODUCT_PASSPILOT || "prod_U6MPEdSLnMl3Or",
  },
} as const;

export type ProductKey = keyof typeof PRODUCT_PRICING;

// Yearly price per student by number of apps. Whichever app a school buys, one
// app costs the same. Two and three apps cost the same at every school size.
export const PER_STUDENT_BY_PRODUCT_COUNT: Record<number, number> = {
  1: 4,
  2: 5,
  3: 6,
};

// One app costs less per student from this many students.
export const LARGE_SCHOOL_STUDENTS = 1000;
export const LARGE_SCHOOL_ONE_APP_PER_STUDENT = 3;

// Smallest yearly order, add-ons included.
export const MINIMUM_YEARLY_ORDER_DOLLARS = 99;

/**
 * Yearly price per student, all apps together. Pass the school's whole student
 * count. The yearly minimum and the one-app cap belong to the yearly order and
 * are applied in calculateInvoice, not here.
 */
export function perStudentRateDollars(productCount: number, studentCount: number): number {
  if (productCount === 1 && studentCount >= LARGE_SCHOOL_STUDENTS) {
    return LARGE_SCHOOL_ONE_APP_PER_STUDENT;
  }
  return PER_STUDENT_BY_PRODUCT_COUNT[productCount]
    ?? productCount * PER_STUDENT_BY_PRODUCT_COUNT[1]!;
}

// After-hours monitoring add-on: $1/student/year
export const MONITORING_24_7_PER_STUDENT = 1;

// Legacy — kept for compatibility but no longer used
export const BUNDLE_DISCOUNTS: Record<number, number> = {
  2: 0,
  3: 0,
};

export function calculateInvoice(
  products: ProductKey[],
  studentCount: number,
  options?: {
    has24x7Monitoring?: boolean;
    mailpilotAddonCents?: number;
    mailpilotAddonDescription?: string;
  }
) {
  const productCount = products.length;
  const perStudentDollars = perStudentRateDollars(productCount, studentCount) / productCount;

  const lineItems = products.map((key) => {
    const p = PRODUCT_PRICING[key];
    const baseCents = 0;
    const perStudentCents = Math.round(perStudentDollars * 100);
    const perStudentTotalCents = perStudentCents * studentCount;
    return {
      product: key,
      label: p.label,
      baseCents,
      perStudentCents,
      perStudentDollars,
      studentCount,
      perStudentTotalCents,
      subtotalCents: perStudentTotalCents,
    };
  });

  const subtotalCents = lineItems.reduce((sum, item) => sum + item.subtotalCents, 0);

  const addonItems: Array<{
    key: string;
    label: string;
    description: string;
    unitAmountCents: number;
    quantity: number;
    totalCents: number;
  }> = [];

  if (options?.has24x7Monitoring) {
    addonItems.push({
      key: "24x7_monitoring",
      label: "After-hours monitoring",
      description: "After-hours monitoring add-on ($1.00/student)",
      unitAmountCents: MONITORING_24_7_PER_STUDENT * 100,
      quantity: studentCount,
      totalCents: MONITORING_24_7_PER_STUDENT * 100 * studentCount,
    });
  }

  const mailpilotAddonCents = Math.max(0, Math.round(options?.mailpilotAddonCents || 0));
  if (mailpilotAddonCents > 0) {
    const description = options?.mailpilotAddonDescription?.trim() || "MailPilot Email Safety Add-On";
    addonItems.push({
      key: "mailpilot",
      label: description,
      description,
      unitAmountCents: mailpilotAddonCents,
      quantity: 1,
      totalCents: mailpilotAddonCents,
    });
  }

  const addonCents = addonItems.reduce((sum, item) => sum + item.totalCents, 0);

  // Shown as their own lines so the school can see why the total is not simply
  // students times price.
  const adjustmentItems: Array<{
    key: string;
    label: string;
    description: string;
    totalCents: number;
  }> = [];

  // A school just under the large-school size never pays more for one app than
  // a school at that size.
  const oneAppCapCents = LARGE_SCHOOL_STUDENTS * LARGE_SCHOOL_ONE_APP_PER_STUDENT * 100;
  if (productCount === 1 && studentCount < LARGE_SCHOOL_STUDENTS && subtotalCents > oneAppCapCents) {
    adjustmentItems.push({
      key: "one_app_cap",
      label: "Price cap",
      description: `One-app price cap for schools under ${LARGE_SCHOOL_STUDENTS.toLocaleString("en-US")} students`,
      totalCents: oneAppCapCents - subtotalCents,
    });
  }

  const orderCents = adjustmentItems.reduce(
    (sum, item) => sum + item.totalCents,
    subtotalCents + addonCents
  );
  const minimumCents = MINIMUM_YEARLY_ORDER_DOLLARS * 100;
  if (productCount > 0 && studentCount > 0 && orderCents < minimumCents) {
    adjustmentItems.push({
      key: "yearly_minimum",
      label: "Yearly minimum",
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
    addonLabel: addonItems.length === 1 ? addonItems[0]!.label : addonItems.length > 1 ? "Add-ons" : null,
    discountRate: 0,
    discountCents: 0,
    totalCents,
    productCount,
  };
}
