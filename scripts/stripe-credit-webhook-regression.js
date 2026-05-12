const assert = require("node:assert/strict");
const {
  createStripeSignatureHeader,
  processStripeCreditEvent,
  verifyStripeWebhookSignature,
} = require("../lib/stripe-credit-webhook");

const webhookSecret = "whsec_test_secret";
const payload = JSON.stringify({
  id: "evt_test_signature",
  type: "checkout.session.completed",
  data: { object: { id: "cs_test_signature" } },
});
const signatureHeader = createStripeSignatureHeader(payload, webhookSecret, 1710000000);
assert.equal(
  verifyStripeWebhookSignature({
    payload,
    signatureHeader,
    secret: webhookSecret,
    nowSeconds: 1710000001,
  }).ok,
  true
);
assert.equal(
  verifyStripeWebhookSignature({
    payload,
    signatureHeader,
    secret: "wrong_secret",
    nowSeconds: 1710000001,
  }).code,
  "STRIPE_SIGNATURE_INVALID"
);

const clerkUser = {
  id: "user_stripeBuyer",
  primary_email_address_id: "email_primary",
  email_addresses: [
    {
      id: "email_primary",
      email_address: "buyer@krafthaus.app",
      verification: { status: "verified" },
    },
  ],
  public_metadata: {
    krafthaus_credits_remaining: 2,
    krafthaus: { credits_remaining: 2 },
  },
  private_metadata: {
    krafthaus_credits_remaining: 2,
    krafthaus: {
      credits_remaining: 2,
      credits_lifetime: 2,
    },
  },
};
const patches = [];
const originalFetch = global.fetch;

global.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.includes("/v1/users/user_stripeBuyer/metadata") && options.method === "PATCH") {
    const patch = JSON.parse(options.body);
    patches.push(patch);
    clerkUser.public_metadata = {
      ...clerkUser.public_metadata,
      ...patch.public_metadata,
    };
    clerkUser.private_metadata = {
      ...clerkUser.private_metadata,
      ...patch.private_metadata,
    };
    return { ok: true, status: 200, text: async () => JSON.stringify({ id: clerkUser.id }) };
  }
  if (target.includes("/v1/users/user_stripeBuyer")) {
    return { ok: true, status: 200, text: async () => JSON.stringify(clerkUser) };
  }
  throw new Error(`Unexpected fetch ${target}`);
};

async function main() {
  const env = {
    CLERK_SECRET_KEY: "sk_test_clerk",
    CLERK_API_URL: "https://api.clerk.test",
  };
  const event = {
    id: "evt_checkout_paid",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_live_paid",
        client_reference_id: "user_stripeBuyer",
        customer_details: { email: "buyer@krafthaus.app" },
        amount_total: 45000,
        currency: "usd",
        payment_status: "paid",
        payment_link: "plink_5credits",
      },
    },
  };

  const first = await processStripeCreditEvent(event, env);
  assert.equal(first.ok, true);
  assert.equal(first.granted, true);
  assert.equal(first.idempotent, false);
  assert.equal(first.credits, 5);
  assert.equal(first.creditsRemaining, 7);
  assert.equal(patches.length, 1);
  assert.equal(patches[0].private_metadata.krafthaus.credits_remaining, 7);
  assert.equal(patches[0].private_metadata.krafthaus.credits_lifetime, 7);
  assert.deepEqual(patches[0].private_metadata.krafthaus.stripe_credit_event_ids, [
    "stripe:checkout_session:cs_live_paid",
  ]);

  const duplicate = await processStripeCreditEvent(event, env);
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.granted, false);
  assert.equal(duplicate.idempotent, true);
  assert.equal(duplicate.creditsRemaining, 7);
  assert.equal(patches.length, 1);

  const unpaid = await processStripeCreditEvent(
    {
      id: "evt_unpaid",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_unpaid",
          client_reference_id: "user_stripeBuyer",
          amount_total: 10000,
          currency: "usd",
          payment_status: "unpaid",
        },
      },
    },
    env
  );
  assert.equal(unpaid.ok, true);
  assert.equal(unpaid.ignored, true);
  assert.equal(unpaid.reason, "checkout_not_paid");
}

main()
  .then(() => {
    global.fetch = originalFetch;
    console.log("PASS stripe-credit-webhook-regression case=signature-and-idempotent-credit-grant");
  })
  .catch((error) => {
    global.fetch = originalFetch;
    console.error(error);
    process.exit(1);
  });
