const { asString } = require("./http");

const DEFAULT_TIMEOUT_MS = 3500;
const DEFAULT_RETRY_COUNT = 1;
const MAX_TIMEOUT_MS = 12000;
const MAX_RETRY_COUNT = 0;

function cleanEnvValue(value, fallback = "") {
  let text = asString(value, fallback);
  if (!text) return fallback;
  while (
    text.length >= 2 &&
    ((text.startsWith("\"") && text.endsWith("\"")) || (text.startsWith("'") && text.endsWith("'")))
  ) {
    text = text.slice(1, -1).trim();
  }
  text = text.replace(/(?:\\r|\\n)+$/g, "").trim();
  return text || fallback;
}

function parsePositiveInteger(value, fallback) {
  const numeric = Number.parseInt(cleanEnvValue(String(value || "")), 10);
  if (!Number.isFinite(numeric) || numeric < 0) return fallback;
  return numeric;
}

function clampInteger(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function parseBooleanFlag(value, fallback = false) {
  const normalized = cleanEnvValue(String(value || "")).toLowerCase();
  if (!normalized) return fallback;
  if (["1", "true", "yes", "y", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "n", "off"].includes(normalized)) return false;
  return fallback;
}

function resolveDecideRuntimeConfig(config = {}) {
  const baseUrl = cleanEnvValue(
    config.baseUrl || process.env.KRAFTHAUS_DECIDE_API_BASE_URL || process.env.DECIDE_API_BASE_URL
  );
  const apiKey = cleanEnvValue(
    config.apiKey ||
      process.env.KRAFTHAUS_DECIDE_API_KEY ||
      process.env.DECIDE_API_KEY ||
      process.env.DECIDE_INTERNAL_API_KEY ||
      process.env.DECIDE_BACKEND_API_KEY
  );
  const proxyToken = cleanEnvValue(
    config.proxyToken || process.env.KRAFTHAUS_DECIDE_PROXY_SHARED_TOKEN || process.env.DECIDE_PROXY_SHARED_TOKEN
  );
  const allowUnauthenticated =
    typeof config.allowUnauthenticated === "boolean"
      ? config.allowUnauthenticated
      : parseBooleanFlag(process.env.DECIDE_ALLOW_UNAUTHENTICATED, false);
  const timeoutMs = clampInteger(
    parsePositiveInteger(config.timeoutMs || process.env.DECIDE_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    1000,
    MAX_TIMEOUT_MS
  );
  const retryCount = clampInteger(
    parsePositiveInteger(config.retryCount || process.env.DECIDE_RETRY_COUNT, DEFAULT_RETRY_COUNT),
    0,
    MAX_RETRY_COUNT
  );

  return {
    baseUrl,
    apiKey,
    proxyToken,
    allowUnauthenticated,
    timeoutMs,
    retryCount,
  };
}

module.exports = {
  cleanEnvValue,
  parsePositiveInteger,
  parseBooleanFlag,
  resolveDecideRuntimeConfig,
};
