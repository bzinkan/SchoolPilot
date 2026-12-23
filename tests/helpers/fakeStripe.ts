import Stripe from "stripe";

type FakeInvoice = {
  id: string;
  object: "invoice";
  status: "draft" | "open" | "paid" | "void";
  metadata: Record<string, string>;
  amount_paid: number;
  starting_balance: number;
  ending_balance: number | null;
  pre_payment_credit_notes_amount: number;
  post_payment_credit_notes_amount: number;
  hosted_invoice_url: string | null;
  created: number;
  params: Record<string, unknown>;
};
type FakeLine = { quantity: number; price_data: { unit_amount: number; product: string }; description: string; invoice: string };
type FakeCreditNote = {
  id: string; object: "credit_note"; status: "issued" | "void"; invoice: string; amount: number;
  metadata: Record<string, string>; memo?: string; pdf: string; pre_payment_amount: number; post_payment_amount: number;
};
type Operation = "customers.create" | "creditNotes.create" | "invoices.create" | "invoices.finalizeInvoice" | "invoices.sendInvoice" | "invoiceItems.create";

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
  const lostAnswers: Operation[] = [];
  const creditNotes: FakeCreditNote[] = [];
  /** Below zero while Stripe owes the customer, as Stripe keeps it. */
  const balances = new Map<string, number>();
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
    const lost = lostAnswers.indexOf(operation);
    if (lost >= 0) {
      lostAnswers.splice(lost, 1);
      throw new Error(`Stand-in lost answer: ${operation}`);
    }
    return value;
  };
  type Options = { idempotencyKey?: string };
  const refuse = (message: string) => Object.assign(new Error(message), { statusCode: 400, type: "StripeInvalidRequestError" });
  const customerOf = (invoice: FakeInvoice) => String(invoice.params.customer);
  const accountCreditOn = (invoice: FakeInvoice) => (invoice.ending_balance ?? 0) - invoice.starting_balance;
  /** An invoice the way Stripe returns it, with the amounts it works out itself. */
  const shown = (invoice: FakeInvoice) => {
    const total = totalOf(invoice.id);
    const amountDue = total - invoice.pre_payment_credit_notes_amount - (invoice.status === "draft" ? 0 : accountCreditOn(invoice));
    return { ...invoice, total, amount_due: amountDue, amount_remaining: amountDue - invoice.amount_paid };
  };

  return {
    webhooks: real.webhooks,
    invoiceStore: invoices,
    emailed,
    creditNoteStore: creditNotes,
    balanceOf: (customer: string) => balances.get(customer) ?? 0,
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
            amount_paid: 0, starting_balance: 0, ending_balance: null, pre_payment_credit_notes_amount: 0,
            post_payment_credit_notes_amount: 0, hosted_invoice_url: null, created: Math.floor(Date.now() / 1000), params,
          };
          invoices.set(invoice.id, invoice);
          return shown(invoice);
        }),
      retrieve: async (id: string) => shown(find(id)),
      del: async (id: string) => {
        if (find(id).status !== "draft") throw new Error("Only drafts can be deleted");
        invoices.delete(id);
        return { id, deleted: true };
      },
      finalizeInvoice: (id: string) => once("invoices.finalizeInvoice", undefined, () => {
        const invoice = find(id);
        const customer = customerOf(invoice);
        invoice.starting_balance = balances.get(customer) ?? 0;
        invoice.ending_balance = Math.min(0, invoice.starting_balance + totalOf(id));
        balances.set(customer, invoice.ending_balance);
        invoice.status = "open";
        invoice.hosted_invoice_url = `https://invoice.example.invalid/${id}`;
        if (shown(invoice).amount_remaining === 0) invoice.status = "paid";
        return shown(invoice);
      }),
      sendInvoice: (id: string) => once("invoices.sendInvoice", undefined, () => {
        if (find(id).status !== "open") throw new Error("Only open invoices can be sent");
        emailed.push(id);
        return shown(find(id));
      }),
      voidInvoice: async (id: string) => {
        const invoice = find(id);
        if (invoice.status !== "open") throw refuse("Only open invoices can be voided");
        const customer = customerOf(invoice);
        balances.set(customer, (balances.get(customer) ?? 0) - accountCreditOn(invoice));
        invoice.status = "void";
        return shown(invoice);
      },
      list: async (params: { customer: string }) => ({
        data: [...invoices.values()].filter((invoice) => invoice.params.customer === params.customer)
          .map((invoice) => ({ ...shown(invoice), due_date: null, description: invoice.params.description })),
      }),
    },
    creditNotes: {
      create: (params: { invoice: string; amount: number; credit_amount?: number; memo?: string; metadata: Record<string, string> }, options?: Options) =>
        once("creditNotes.create", options?.idempotencyKey, () => {
          const invoice = find(params.invoice);
          if (invoice.status !== "open" && invoice.status !== "paid") throw refuse("Only open or paid invoices can be credited");
          const before = Math.min(params.amount, invoice.status === "open" ? shown(invoice).amount_remaining : 0);
          const after = params.amount - before;
          const credited = invoice.pre_payment_credit_notes_amount + invoice.post_payment_credit_notes_amount;
          if (after !== (params.credit_amount ?? 0)) throw refuse("The credit has to equal the post payment amount");
          if (params.amount < 1 || credited + params.amount > totalOf(invoice.id)) throw refuse("The credit is more than the invoice");
          invoice.pre_payment_credit_notes_amount += before;
          invoice.post_payment_credit_notes_amount += after;
          if (invoice.status === "open" && shown(invoice).amount_remaining === 0) invoice.status = "paid";
          const customer = customerOf(invoice);
          balances.set(customer, (balances.get(customer) ?? 0) - after);
          const id = `cn_${run}_${++sequence}`;
          const note: FakeCreditNote = {
            ...params, id, object: "credit_note", status: "issued", pdf: `https://credit.example.invalid/${id}`,
            pre_payment_amount: before, post_payment_amount: after,
          };
          creditNotes.push(note);
          return note;
        }),
      list: async (params: { invoice: string }) => ({ data: creditNotes.filter((note) => note.invoice === params.invoice) }),
    },
    failNext: (operation: Operation) => { failures.push(operation); },
    /** Stripe does the next one, but its answer never arrives. */
    loseNextAnswer: (operation: Operation) => { lostAnswers.push(operation); },
    linesOf: (id: string) => lines.filter((line) => line.invoice === id),
    totalOf,
    /** Marks an invoice paid the way a school paying it would. */
    pay: (id: string) => {
      const invoice = find(id);
      invoice.amount_paid = shown(invoice).amount_remaining;
      invoice.status = "paid";
      return shown(invoice);
    },
  };

  function totalOf(id: string) {
    return lines.filter((line) => line.invoice === id)
      .reduce((sum, line) => sum + line.quantity * line.price_data.unit_amount, 0);
  }
}
