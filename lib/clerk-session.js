const { createRemoteJWKSet, jwtVerify } = require("jose");
const { asString } = require("./http");
const { resolveClerkRuntimeConfig } = require("./clerk-config");

const jwksCache = new Map();
const userEmailCache = new Map();
const USER_EMAIL_CACHE_TTL_MS = 5 * 60 * 1000;
const CLERK_API_TIMEOUT_MS = 4000;

function clean(value, maxLen = 2000) {
  const raw = asString(value);
  if (!raw) return "";
  return raw.slice(0, Math.max(0, maxLen));
}

function readHeader(req, name) {
  if (!req || !req.headers || !name) return "";
  const exact = req.headers[name];
  if (Array.isArray(exact)) return clean(exact[0], 8000);
  if (typeof exact === "string") return clean(exact, 8000);
  const lower = req.headers[String(name).toLowerCase()];
  if (Array.isArray(lower)) return clean(lower[0], 8000);
  if (typeof lower === "string") return clean(lower, 8000);
  return "";
}

function readBearerToken(req) {
  const authHeader = readHeader(req, "authorization");
  if (!authHeader) return "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? clean(match[1], 8000) : "";
}

function parseCookieHeader(req) {
  const header = readHeader(req, "cookie");
  if (!header) return {};
  return header.split(/;\s*/).reduce((acc, part) => {
    const idx = part.indexOf("=");
    if (idx <= 0) return acc;
    const name = clean(part.slice(0, idx), 200);
    const value = clean(part.slice(idx + 1), 8000);
    if (name) {
      acc[name] = value;
    }
    return acc;
  }, {});
}

function readClerkCookieToken(req) {
  const cookies = parseCookieHeader(req);
  const direct =
    clean(cookies.__session, 8000) ||
    clean(cookies.__clerk_db_jwt, 8000) ||
    clean(cookies.__client, 8000);
  if (direct) return direct;

  const tokenLike = Object.values(cookies).find((value) => typeof value === "string" && value.split(".").length === 3);
  return clean(tokenLike, 8000);
}

function normalizeEmail(value) {
  const email = clean(value, 320).toLowerCase();
  if (!email || !email.includes("@")) return "";
  return email;
}

function getJwks(jwksUrl) {
  const normalized = clean(jwksUrl, 1500);
  if (!normalized) return null;
  if (jwksCache.has(normalized)) return jwksCache.get(normalized);
  let jwks;
  try {
    jwks = createRemoteJWKSet(new URL(normalized));
  } catch {
    return null;
  }
  jwksCache.set(normalized, jwks);
  return jwks;
}

function readPrimaryEmailFromClerkUser(payload) {
  if (!payload || typeof payload !== "object") return "";
  const primaryId = clean(payload.primary_email_address_id, 160);
  const list = Array.isArray(payload.email_addresses) ? payload.email_addresses : [];
  if (!list.length) return "";

  const primary = list.find((item) => clean(item?.id, 160) === primaryId);
  if (primary?.email_address) return normalizeEmail(primary.email_address);

  const verified = list.find((item) => clean(item?.verification?.status, 80).toLowerCase() === "verified");
  if (verified?.email_address) return normalizeEmail(verified.email_address);

  return normalizeEmail(list[0]?.email_address);
}

async function fetchEmailFromClerkApi(userId, env = process.env) {
  const normalizedUserId = clean(userId, 160);
  if (!normalizedUserId) return "";

  const cached = userEmailCache.get(normalizedUserId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.email;
  }

  const secretKey = clean(env.CLERK_SECRET_KEY, 500);
  if (!secretKey) return "";

  try {
    const { apiUrl } = resolveClerkRuntimeConfig(env);
    const apiBase = clean(apiUrl, 1500);
    if (!apiBase) return "";
    let timeoutId = null;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const response = await (async () => {
      try {
        if (controller) {
          timeoutId = setTimeout(() => controller.abort(), CLERK_API_TIMEOUT_MS);
        }
        return await fetch(`${apiBase}/v1/users/${encodeURIComponent(normalizedUserId)}`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${secretKey}`,
          },
          signal: controller ? controller.signal : undefined,
        });
      } finally {
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
      }
    })();
    if (!response.ok) return "";
    const payload = await response.json().catch(() => ({}));
    const email = readPrimaryEmailFromClerkUser(payload);
    if (email) {
      userEmailCache.set(normalizedUserId, {
        email,
        expiresAt: Date.now() + USER_EMAIL_CACHE_TTL_MS,
      });
    }
    return email;
  } catch {
    return "";
  }
}

function extractClerkToken(req) {
  return (
    readBearerToken(req) ||
    readHeader(req, "x-clerk-session") ||
    readHeader(req, "x-clerk-token") ||
    readClerkCookieToken(req)
  );
}

async function resolveClerkSession(req, env = process.env) {
  const clerkConfig = resolveClerkRuntimeConfig(env);
  const token = extractClerkToken(req);
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: "SIGN_IN_REQUIRED",
      error: "Sign in required.",
      userId: "",
      email: "",
    };
  }

  if (!clerkConfig.jwksUrl || !clerkConfig.allowedIssuers.length) {
    return {
      ok: false,
      status: 503,
      code: "CLERK_CONFIG_MISSING",
      error: "Clerk auth is not configured.",
      userId: "",
      email: "",
    };
  }

  let payload = {};
  try {
    const jwks = getJwks(clerkConfig.jwksUrl);
    if (!jwks) {
      throw new Error("invalid_jwks_url");
    }
    const verified = await jwtVerify(token, jwks, {
      issuer: clerkConfig.allowedIssuers,
      clockTolerance: 5,
    });
    payload = verified.payload || {};
  } catch {
    return {
      ok: false,
      status: 401,
      code: "CLERK_SESSION_INVALID",
      error: "Invalid Clerk session.",
      userId: "",
      email: "",
    };
  }

  const userId = clean(payload.sub, 160);
  if (!userId) {
    return {
      ok: false,
      status: 401,
      code: "CLERK_SESSION_INVALID",
      error: "Invalid Clerk session.",
      userId: "",
      email: "",
    };
  }

  let email = normalizeEmail(payload.email || payload.primary_email_address || payload.email_address);
  if (!email) {
    email = await fetchEmailFromClerkApi(userId, env);
  }

  return {
    ok: true,
    status: 200,
    code: "OK",
    userId,
    email,
    claims: payload,
  };
}

module.exports = {
  resolveClerkSession,
};
