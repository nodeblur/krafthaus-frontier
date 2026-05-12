const { json, asString } = require("../lib/http");
const {
  processStripeCreditEvent,
  readRawRequestBody,
  readStripeWebhookSecret,
  verifyStripeWebhookSignature,
} = require("../lib/stripe-credit-webhook");

async function handler(req, res) {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "POST, OPTIONS");
    res.statusCode = 204;
    return res.end();
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const webhookSecret = readStripeWebhookSecret();
  const rawBody = await readRawRequestBody(req).catch(() => "");
  const signatureHeader = asString(req?.headers?.["stripe-signature"]);
  const signature = verifyStripeWebhookSignature({
    payload: rawBody,
    signatureHeader,
    secret: webhookSecret,
  });

  if (!signature.ok) {
    return json(res, signature.status || 400, {
      ok: false,
      error: signature.error || "Invalid Stripe webhook signature.",
      code: signature.code || "STRIPE_SIGNATURE_INVALID",
    });
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json(res, 400, {
      ok: false,
      error: "Invalid Stripe webhook payload.",
      code: "STRIPE_WEBHOOK_INVALID_JSON",
    });
  }

  const result = await processStripeCreditEvent(event);
  if (!result.ok) {
    return json(res, result.status || 502, {
      ok: false,
      error: result.error || "Unable to process Stripe webhook.",
      code: result.code || "STRIPE_WEBHOOK_PROCESSING_FAILED",
    });
  }

  return json(res, 200, {
    ok: true,
    ignored: Boolean(result.ignored),
    granted: Boolean(result.granted),
    idempotent: Boolean(result.idempotent),
    credits: Number.isFinite(Number(result.credits)) ? Math.round(Number(result.credits)) : undefined,
    credit_event_id: asString(result.creditEventId) || undefined,
  });
}

handler.config = {
  api: {
    bodyParser: false,
  },
};

module.exports = handler;
