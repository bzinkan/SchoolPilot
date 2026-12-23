import Stripe from "stripe";

type FakeInvoice = {
  id: string;
  object: "invoice";
  status: "draft" | "open" | "paid" | "void";
  metadata: Record<string, string>;
  amount_paid: number;
  hosted_invoice_url: string | null;
  created: number;
  params: Record<string, unknown>;
};
type FakeLine = { quantity: number; price_data: { unit_amount: number; product: string }; description: string; invoice: string };
type Operation = "customers.create" | "invoices.create" | "invoices.finalizeInvoice" | "invoices.sendInvoice" | "invoiceItems.create";

/**
 * An in-memory stand-in for the parts of Stripe the invoices use. Signature
 * checks are Stripe's own and run locally, so nothing contacts Stripe.
 */
export function createFakeStripe() {
  const real = new Stripe("local-test-key");
  const invoices = new Map<string, FakeInvoice>();
  const lines: FakeLine[] = [];
  const customers: Array<Record<string, unknown>> = [];
  const emailed: string[] = [];
  const repeated = new Map<string, unknown>();
  const failures: Operation[] = [];
  let sequence = 0;
  const run = Date.now().toString(36);

  const find = (id: string) => {
    const invoice = invoices.get(id);
    if (!invoice) throw new Error("No such invoice");
    return invoice;
  };
  const once = async <T>(operation: Operation, key: string | undefined, create: () => T): Promise<T> => {
    const failing = failures.indexOf(operation);
    if (failing >= 0) {
      failures.splice(failing, 1);
      throw new Error(`Stand-in failure: ${operation}`);
    }
    if (key && repeated.has(key)) return repeated.get(key) as T;
    const value = create();
    if (key) repeated.set(key, value);
    return value;
  };
  type Options = { idempotencyKey?: string };

  return {
    webhooks: real.webhooks,
    invoiceStore: invoices,
    emailed,
    customers: {
      created: customers,
      create: (params: Record<string, unknown>, options?: Options) =>
        once("customers.create", options?.idempotencyKey, () => {
          const customer = { id: `cus_${run}_${++sequence}`, ...params };
          customers.push(customer);
          return customer;
        }),
      update: async (id: string, params: Record<string, unknown>) => {
        const customer = customers.find((entry) => entry.id === id);
        if (!customer) throw new Error("No such customer");
        return Object.assign(customer, params);
      },
    },
    invoiceItems: {
      create: (params: FakeLine, options?: Options) =>
        once("invoiceItems.create", options?.idempotencyKey, () => { lines.push(params); return { id: `ii_${++sequence}` }; }),
    },
    invoices: {
      create: (params: { metadata: Record<string, string> } & Record<string, unknown>, options?: Options) =>
        once("invoices.create", options?.idempotencyKey, () => {
          const invoice: FakeInvoice = {
            id: `in_${run}_${++sequence}`, object: "invoice", status: "draft", metadata: params.metadata,
            amount_paid: 0, hosted_invoice_url: null, created: Math.floor(Date.now() / 1000), params,
          };
          invoices.set(invoice.id, invoice);
          return { ...invoice };
        }),
      retrieve: async (id: string) => ({ ...find(id) }),
      del: async (id: string) => {
        if (find(id).status !== "draft") throw new Error("Only drafts can be deleted");
        invoices.delete(id);
        return { id, deleted: true };
      },
      finalizeInvoice: (id: string) => once("invoices.finalizeInvoice", undefined, () => {
        const invoice = find(id);
        invoice.status = "open";
        invoice.hosted_invoice_url = `https://invoice.example.invalid/${id}`;
        return { ...invoice };
      }),
      sendInvoice: (id: string) => once("invoices.sendInvoice", undefined, () => {
        if (find(id).status !== "open") throw new Error("Only open invoices can be sent");
        emailed.push(id);
        return { ...find(id) };
      }),
      voidInvoice: async (id: string) => { find(id).status = "void"; return { ...find(id) }; },
      list: async (params: { customer: string }) => ({
        data: [...invoices.values()].filter((invoice) => invoice.params.customer === params.customer)
          .map((invoice) => ({ ...invoice, total: totalOf(invoice.id), due_date: null, description: invoice.params.description })),
      }),
    },
    failNext: (operation: Operation) => { failures.push(operation); },
    linesOf: (id: string) => lines.filter((line) => line.invoice === id),
    totalOf,
    /** Marks an invoice paid the way a school paying it would. */
    pay: (id: string) => {
      const invoice = find(id);
      invoice.status = "paid";
      invoice.amount_paid = totalOf(id);
      return { ...invoice };
    },
  };

  function totalOf(id: string) {
    return lines.filter((line) => line.invoice === id)
      .reduce((sum, line) => sum + line.quantity * line.price_data.unit_amount, 0);
  }
}
