const crypto = require("node:crypto");
const { asString } = require("./http");

function getConfiguredAdminToken() {
  return asString(process.env.KRAFTHAUS_ADMIN_TOKEN);
}

function safeEqual(left, right) {
  const a = Buffer.from(asString(left));
  const b = Buffer.from(asString(right));
  if (!a.length || !b.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readBearerToken(req) {
  const authHeader = asString(req?.headers?.authorization);
  if (!authHeader) return "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? asString(match[1]) : "";
}

function readAdminToken(req) {
  const fromBearer = readBearerToken(req);
  if (fromBearer) return fromBearer;
  const fromHeader = asString(req?.headers?.["x-admin-token"]);
  return fromHeader;
}

function authorizeAdminRequest(req) {
  const configuredToken = getConfiguredAdminToken();
  if (!configuredToken) {
    return {
      ok: false,
      status: 503,
      error: "Admin API is not configured.",
      code: "ADMIN_TOKEN_MISSING",
    };
  }

  const requestToken = readAdminToken(req);
  if (!safeEqual(requestToken, configuredToken)) {
    return {
      ok: false,
      status: 401,
      error: "Unauthorized",
      code: "ADMIN_UNAUTHORIZED",
    };
  }

  return { ok: true };
}

module.exports = {
  authorizeAdminRequest,
};

