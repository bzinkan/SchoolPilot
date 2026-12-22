import type Stripe from "stripe";

let clientForTests: Stripe | undefined;

/** Lazily creates a Stripe client; null when Stripe is not configured. */
export async function getStripe(): Promise<Stripe | null> {
  if (clientForTests) return clientForTests;
  const stripeKey = process.env.STRIPE_SECRET_KEY;
  if (!stripeKey) return null;
  const { default: StripeClient } = await import("stripe");
  return new StripeClient(stripeKey);
}

/** Lets tests and local demos use a stand-in, so nothing contacts Stripe. */
export function setStripeClientForTests(client: object | undefined): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("A stand-in Stripe client is not allowed in production");
  }
  clientForTests = client as Stripe | undefined;
}
