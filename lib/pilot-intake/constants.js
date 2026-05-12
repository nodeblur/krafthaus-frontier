const RATE_WINDOW_MS = Number(process.env.KRAFTHAUS_PILOT_RATE_WINDOW_MS || 15 * 60 * 1000);
const RATE_MAX_PER_IP = Number(process.env.KRAFTHAUS_PILOT_RATE_MAX_IP || 8);
const RATE_MAX_PER_EMAIL = Number(process.env.KRAFTHAUS_PILOT_RATE_MAX_EMAIL || 3);
const MAX_COMPANY_LEN = 120;
const MAX_EMAIL_LEN = 160;
const MAX_DECISION_TYPE_LEN = 80;
const MAX_SOURCE_LEN = 120;
const MAX_NOTES_LEN = 2000;
const MAX_OPTION_READINESS_LEN = 40;
const MIN_NOTES_LEN = 16;
const MIN_KPI_BRIEF_COUNT = 1;
const MAX_KPI_BRIEF_COUNT = 25;
const RESEND_EMAIL_ENDPOINT = "https://api.resend.com/emails";

const allowedDecisionTypes = new Set([
  "pricing",
  "pricing-anchor",
  "offer-mix",
  "feature-priority",
  "go-to-market",
  "policy",
  "support-policy",
  "custom",
  "other",
]);

const allowedOptionReadiness = new Set(["ready", "partial", "needs_shaping"]);

module.exports = {
  RATE_WINDOW_MS,
  RATE_MAX_PER_IP,
  RATE_MAX_PER_EMAIL,
  MAX_COMPANY_LEN,
  MAX_EMAIL_LEN,
  MAX_DECISION_TYPE_LEN,
  MAX_SOURCE_LEN,
  MAX_NOTES_LEN,
  MAX_OPTION_READINESS_LEN,
  MIN_NOTES_LEN,
  MIN_KPI_BRIEF_COUNT,
  MAX_KPI_BRIEF_COUNT,
  RESEND_EMAIL_ENDPOINT,
  allowedDecisionTypes,
  allowedOptionReadiness,
};
