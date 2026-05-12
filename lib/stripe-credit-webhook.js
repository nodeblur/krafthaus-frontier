const crypto = require("node:crypto");
const { asString } = require("./http");
const { grantWorkspaceCredits } = require("./workspace-credits");

const DEFAULT_SIGNATURE_TOLERANCE_SECONDS = 5 * 60;
const SUPPORTED_EVENT_TYPES = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
]);
const CREDIT_PLANS = Object.freeze([
  { currency: "usd", amountTotal: 10000, credits: 1 },
  { currency: "usd", amountTotal: 45000, credits: 5 },
  { currency: "usd", amountTotal: 85000, credits: 10 },
]);

function normalizeEmail(value) {
  const email = asString(value).toLowerCase();
  return email.includes("@") ? email : "";
}

function safeEqual(left, right) {
  const a = Buffer.from(asString(left), "hex");
  const b = Buffer.from(asString(right), "hex");
  if (!a.length || !b.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readStripeWebhookSecret(env = process.env) {
  return asString(env.STRIPE_WEBHOOK_SECRET || env.KRAFTHAUS_STRIPE_WEBHOOK_SECRET);
}

function parseStripeSignatureHeader(header = "") {
  const parts = asString(header)
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const parsed = { timestamp: "", signatures: [] };
  parts.forEach((part) => {
    const index = part.indexOf("=");
    if (index <= 0) return;
    const key = part.slice(0, index);
    const value = part.slice(index + 1);
    if (key === "t") parsed.timestamp = asString(value);
    if (key === "v1" && asString(value)) parsed.signatures.push(asString(value));
  });
  return parsed;
}

function verifyStripeWebhookSignature({
  payload = "",
  signatureHeader = "",
  secret = "",
  toleranceSeconds = DEFAULT_SIGNATURE_TOLERANCE_SECONDS,
  nowSeconds = Math.floor(Date.now() / 1000),
} = {}) {
  const webhookSecret = asString(secret);
  if (!webhookSecret) {
    return { ok: false, status: 503, code: "STRIPE_WEBHOOK_SECRET_MISSING", error: "Stripe webhook secret is not configured." };
  }

  const parsed = parseStripeSignatureHeader(signatureHeader);
  const timestamp = Number.parseInt(parsed.timestamp, 10);
  if (!Number.isFinite(timestamp) || !parsed.signatures.length) {
    return { ok: false, status: 400, code: "STRIPE_SIGNATURE_MISSING", error: "Missing Stripe signature." };
  }

  const tolerance = Math.max(0, Number(toleranceSeconds) || 0);
  if (tolerance && Math.abs(Number(nowSeconds) - timestamp) > tolerance) {
    return { ok: false, status: 400, code: "STRIPE_SIGNATURE_STALE", error: "Stale Stripe signature." };
  }

  const signedPayload = `${timestamp}.${asString(payload)}`;
  const expected = crypto.createHmac("sha256", webhookSecret).update(signedPayload, "utf8").digest("hex");
  const matched = parsed.signatures.some((signature) => safeEqual(signature, expected));
  if (!matched) {
    return { ok: false, status: 400, code: "STRIPE_SIGNATURE_INVALID", error: "Invalid Stripe signature." };
  }

  return { ok: true };
}

function createStripeSignatureHeader(payload, secret, timestamp = Math.floor(Date.now() / 1000)) {
  const signedPayload = `${timestamp}.${asString(payload)}`;
  const signature = crypto.createHmac("sha256", asString(secret)).update(signedPayload, "utf8").digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

function readPositiveInteger(value, fallback = NaN) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function readCheckoutEmail(session = {}) {
  return (
    normalizeEmail(session?.customer_details?.email) ||
    normalizeEmail(session?.customer_email) ||
    normalizeEmail(session?.metadata?.email) ||
    normalizeEmail(session?.metadata?.clerk_email)
  );
}

function readCheckoutUserId(session = {}) {
  const candidates = [
    session?.client_reference_id,
    session?.metadata?.clerk_user_id,
    session?.metadata?.user_id,
    session?.metadata?.workspace_user_id,
  ];
  for (const candidate of candidates) {
    const value = asString(candidate);
    if (/^[A-Za-z0-9_-]{1,200}$/.test(value)) return value;
  }
  return "";
}

function readCheckoutCredits(session = {}) {
  const metadataCredits =
    readPositiveInteger(session?.metadata?.krafthaus_credits, NaN) ||
    readPositiveInteger(session?.metadata?.decision_credits, NaN) ||
    readPositiveInteger(session?.metadata?.credits, NaN);
  if (Number.isFinite(metadataCredits)) return metadataCredits;

  const amountTotal = Number(session?.amount_total);
  const currency = asString(session?.currency).toLowerCase();
  const plan = CREDIT_PLANS.find((item) => item.currency === currency && item.amountTotal === amountTotal);
  return plan ? plan.credits : NaN;
}

function getStripeCreditEventId(event = {}, session = {}) {
  const sessionId = asString(session?.id);
  if (sessionId) return `stripe:checkout_session:${sessionId}`;
  const eventId = asString(event?.id);
  return eventId ? `stripe:event:${eventId}` : "";
}

function isPaidCheckoutSession(session = {}, eventType = "") {
  if (eventType === "checkout.session.async_payment_succeeded") return true;
  return asString(session?.payment_status).toLowerCase() === "paid";
}

async function processStripeCreditEvent(event = {}, env = process.env) {
  const eventType = asString(event?.type);
  if (!SUPPORTED_EVENT_TYPES.has(eventType)) {
    return { ok: true, status: 200, ignored: true, reason: "unsupported_event_type", eventType };
  }

  const session = event?.data?.object && typeof event.data.object === "object" ? event.data.object : {};
  if (!isPaidCheckoutSession(session, eventType)) {
    return { ok: true, status: 200, ignored: true, reason: "checkout_not_paid", eventType };
  }

  const credits = readCheckoutCredits(session);
  if (!Number.isFinite(credits)) {
    return {
      ok: false,
      status: 422,
      code: "STRIPE_CREDIT_PLAN_UNKNOWN",
      error: "Unable to map Stripe checkout amount to workspace credits.",
    };
  }

  const userId = readCheckoutUserId(session);
  const email = readCheckoutEmail(session);
  if (!userId && !email) {
    return {
      ok: false,
      status: 422,
      code: "STRIPE_CHECKOUT_IDENTIFIER_MISSING",
      error: "Stripe checkout session is missing client_reference_id and customer email.",
    };
  }

  const creditEventId = getStripeCreditEventId(event, session);
  const grant = await grantWorkspaceCredits(
    {
      userId,
      email,
      amount: credits,
      creditEventId,
      actor: "stripe",
      reason: `Stripe checkout ${asString(session?.id) || asString(event?.id)}`,
      stripe: {
        eventId: asString(event?.id),
        sessionId: asString(session?.id),
        paymentLink: asString(session?.payment_link),
        checkoutEmail: email,
        amountTotal: Number(session?.amount_total),
        currency: asString(session?.currency).toLowerCase(),
      },
    },
    env
  );

  if (!grant.ok) {
    return {
      ...grant,
      status: grant.status || 502,
      code: grant.code || "STRIPE_CREDIT_GRANT_FAILED",
      error: grant.error || "Unable to grant workspace credits from Stripe checkout.",
    };
  }

  return {
    ok: true,
    status: 200,
    granted: Boolean(grant.granted),
    idempotent: Boolean(grant.idempotent),
    credits,
    creditsRemaining: grant.creditsRemaining,
    userId: grant.userId,
    email: grant.email,
    creditEventId: grant.creditEventId,
  };
}

async function readRawRequestBody(req) {
  if (typeof req?.rawBody === "string") return req.rawBody;
  if (Buffer.isBuffer(req?.rawBody)) return req.rawBody.toString("utf8");
  if (typeof req?.body === "string") return req.body;
  if (Buffer.isBuffer(req?.body)) return req.body.toString("utf8");
  if (req?.body && typeof req.body === "object") return JSON.stringify(req.body);

  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

module.exports = {
  createStripeSignatureHeader,
  processStripeCreditEvent,
  readRawRequestBody,
  readStripeWebhookSecret,
  verifyStripeWebhookSignature,
};
