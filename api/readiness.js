const { json, hasEnv } = require("../lib/http");
const { getRendererReadiness } = require("../lib/pilot-report-render");
const { getStorageConfig } = require("../lib/pilot-report-storage");
const { getDecisionEngineConfig, getCircuitState } = require("../lib/decision-engine-state");
const { getDecisionOutcomeStorageConfig } = require("../lib/decision-outcome-storage");

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const hasStorageUrl = hasEnv("KRAFTHAUS_SUPABASE_URL") || hasEnv("SUPABASE_URL");
  const hasStorageKey =
    hasEnv("KRAFTHAUS_SUPABASE_SERVICE_ROLE_KEY") || hasEnv("SUPABASE_SERVICE_ROLE_KEY");
  const pilotIntakeStorage = hasStorageUrl && hasStorageKey;
  const pilotIntakeStoragePartial = (hasStorageUrl || hasStorageKey) && !pilotIntakeStorage;
  const hasNotifyTo = hasEnv("KRAFTHAUS_NOTIFY_EMAIL_TO");
  const hasNotifyFrom = hasEnv("KRAFTHAUS_NOTIFY_EMAIL_FROM");
  const hasNotifyKey = hasEnv("KRAFTHAUS_RESEND_API_KEY") || hasEnv("RESEND_API_KEY");
  const pilotIntakeNotify = hasNotifyTo && hasNotifyFrom && hasNotifyKey;
  const pilotIntakeNotifyPartial = (hasNotifyTo || hasNotifyFrom || hasNotifyKey) && !pilotIntakeNotify;
  const hasStripePaymentLinks = true;
  const stripeWebhookConfigured = hasEnv("STRIPE_WEBHOOK_SECRET") || hasEnv("KRAFTHAUS_STRIPE_WEBHOOK_SECRET");
  const stripeAutoCreditFulfillment = !hasStripePaymentLinks || stripeWebhookConfigured;
  const rendererReadiness = getRendererReadiness();
  const reportStorage = getStorageConfig();
  const decisionEngineConfig = getDecisionEngineConfig();
  const decisionEngineCircuit = getCircuitState(Date.now(), decisionEngineConfig);
  const decisionOutcomeStorage = getDecisionOutcomeStorageConfig();

  const readiness = {
    pilotIntakeStorage,
    pilotIntakeStoragePartial,
    pilotIntakeNotify,
    pilotIntakeNotifyPartial,
    pilotReportPdf: true,
    pilotReportRenderer: rendererReadiness.preferredRenderer,
    pilotReportPlaywrightAvailable: rendererReadiness.playwrightAvailable,
    pilotReportPlaywrightExecutableExists: rendererReadiness.playwrightExecutableExists,
    pilotReportStorage: reportStorage.configured,
    pilotReportStoragePartial: reportStorage.partial,
    decisionEngineV1Enabled: decisionEngineConfig.enabled,
    decisionEngineCircuitHealthy: !decisionEngineCircuit.open,
    decisionOutcomeStorage: decisionOutcomeStorage.configured,
    decisionOutcomeStoragePartial: decisionOutcomeStorage.partial,
    stripePaymentLinks: hasStripePaymentLinks,
    stripeWebhookConfigured,
    stripeAutoCreditFulfillment,
    allowedOrigins: hasEnv("KRAFTHAUS_ALLOWED_ORIGINS"),
    caseDatasetConfigured:
      hasEnv("KRAFTHAUS_CASE_JSON") ||
      hasEnv("KRAFTHAUS_CASE_TITLE") ||
      hasEnv("KRAFTHAUS_CASE_SUMMARY"),
  };

  const missingOptional = Object.entries(readiness)
    .filter(([, value]) => !value)
    .map(([key]) => key);

  const missingRequired = [];
  if (pilotIntakeStoragePartial) {
    missingRequired.push("pilotIntakeStorageConfigComplete");
  }
  if (!stripeAutoCreditFulfillment) {
    missingRequired.push("stripeWebhookConfigured");
  }

  return json(res, 200, {
    ok: true,
    launchReady: missingRequired.length === 0,
    readiness,
    missingRequired,
    missingOptional,
  });
};
