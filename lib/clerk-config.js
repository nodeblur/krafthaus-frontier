const { asString } = require("./http");

const DEFAULT_CLERK_API_BASE = "https://api.clerk.com";

function clean(value, maxLen = 2000) {
  const raw = asString(value);
  if (!raw) return "";
  return raw.slice(0, Math.max(0, maxLen));
}

function normalizeOrigin(value) {
  const raw = clean(value, 1500);
  if (!raw) return "";
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const parsed = new URL(withScheme);
    return parsed.origin;
  } catch {
    return "";
  }
}

function parseCsvList(raw) {
  if (typeof raw !== "string" || !raw.trim()) return [];
  return raw
    .split(",")
    .map((entry) => clean(entry, 1500))
    .filter(Boolean);
}

function decodePublishableKeyFrontendApi(publishableKey) {
  const raw = clean(publishableKey, 500);
  if (!raw) return "";
  const parts = raw.split("_");
  if (parts.length < 3) return "";
  const encoded = parts.slice(2).join("_");
  if (!encoded) return "";

  const normalizedBase64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalizedBase64.padEnd(Math.ceil(normalizedBase64.length / 4) * 4, "=");

  try {
    const decoded = Buffer.from(padded, "base64").toString("utf8").replace(/\u0000/g, "").trim();
    const hostOrUrl = decoded.split("$")[0];
    return normalizeOrigin(hostOrUrl);
  } catch {
    return "";
  }
}

function normalizeIssuer(value) {
  const origin = normalizeOrigin(value);
  if (origin) return origin;
  return clean(value, 1500).replace(/\/+$/, "");
}

function readPublishableKey(env = process.env) {
  return clean(env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || env.CLERK_PUBLISHABLE_KEY, 500);
}

function readFrontendApiOrigin(env = process.env, publishableKey = "") {
  const explicit =
    normalizeOrigin(env.CLERK_FRONTEND_API_URL) ||
    normalizeOrigin(env.NEXT_PUBLIC_CLERK_FRONTEND_API_URL) ||
    normalizeOrigin(env.CLERK_ISSUER);
  if (explicit) return explicit;
  return decodePublishableKeyFrontendApi(publishableKey);
}

function resolveClerkRuntimeConfig(env = process.env) {
  const publishableKey = readPublishableKey(env);
  const frontendApiUrl = readFrontendApiOrigin(env, publishableKey);
  const signInUrl =
    clean(env.KRAFTHAUS_CLERK_SIGN_IN_URL || env.CLERK_SIGN_IN_URL, 1500) ||
    (frontendApiUrl ? `${frontendApiUrl}/sign-in` : "");
  const jwksUrl = clean(env.CLERK_JWKS_URL, 1500) || (frontendApiUrl ? `${frontendApiUrl}/.well-known/jwks.json` : "");

  const allowedIssuersFromEnv = parseCsvList(env.CLERK_ALLOWED_ISSUERS)
    .map((entry) => normalizeIssuer(entry))
    .filter(Boolean);
  const allowedIssuers = allowedIssuersFromEnv.length
    ? allowedIssuersFromEnv
    : Array.from(new Set([normalizeIssuer(frontendApiUrl), normalizeIssuer(jwksUrl)].filter(Boolean)));

  const apiUrl = clean(env.CLERK_API_URL, 1500).replace(/\/+$/, "") || DEFAULT_CLERK_API_BASE;

  return {
    publishableKey,
    frontendApiUrl,
    signInUrl,
    jwksUrl,
    allowedIssuers,
    apiUrl,
    configured: Boolean(publishableKey && jwksUrl && allowedIssuers.length),
  };
}

module.exports = {
  DEFAULT_CLERK_API_BASE,
  decodePublishableKeyFrontendApi,
  normalizeOrigin,
  readPublishableKey,
  resolveClerkRuntimeConfig,
};
