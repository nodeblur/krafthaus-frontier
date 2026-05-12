const { asString } = require("../http");

const rateStore =
  globalThis.__krafthausPilotRateStore ||
  (globalThis.__krafthausPilotRateStore = {
    ip: new Map(),
    email: new Map(),
  });

function getClientIp(req) {
  const forwarded = asString(req.headers["x-forwarded-for"]);
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return (
    asString(req.headers["x-real-ip"]) ||
    asString(req.socket?.remoteAddress) ||
    asString(req.connection?.remoteAddress) ||
    "unknown"
  );
}

function parseOrigin(value) {
  const raw = asString(value);
  if (!raw) return "";
  try {
    return new URL(raw).origin.toLowerCase();
  } catch {
    return "";
  }
}

function allowedOrigins(req) {
  const list = new Set();
  const configured = asString(process.env.KRAFTHAUS_ALLOWED_ORIGINS);
  if (configured) {
    configured
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .forEach((entry) => {
        const parsed = parseOrigin(entry);
        if (parsed) list.add(parsed);
      });
  }

  const host = asString(req.headers.host).toLowerCase();
  if (host) {
    const hostWithoutPort = host.split(":")[0];
    list.add(`https://${hostWithoutPort}`);
    if (hostWithoutPort === "localhost" || hostWithoutPort === "127.0.0.1") {
      list.add(`http://${host}`);
      list.add(`http://${hostWithoutPort}`);
      list.add(`https://${host}`);
    }
  }

  list.add("https://krafthaus.vercel.app");
  list.add("https://krafthaus-zeta.vercel.app");
  return list;
}

function isOriginAllowed(req) {
  const originHeader = parseOrigin(req.headers.origin);
  const refererOrigin = parseOrigin(req.headers.referer);
  const requestOrigin = originHeader || refererOrigin;
  if (!requestOrigin) return true;
  return allowedOrigins(req).has(requestOrigin);
}

function checkRateLimit(bucket, key, max, windowMs) {
  if (!key) return { ok: true, remaining: max };
  const now = Date.now();
  const cutoff = now - windowMs;
  const timestamps = bucket.get(key) || [];
  const recent = timestamps.filter((ts) => ts >= cutoff);
  if (recent.length >= max) {
    const retryAfterMs = recent[0] + windowMs - now;
    return {
      ok: false,
      remaining: 0,
      retryAfterMs: Math.max(1000, retryAfterMs),
    };
  }
  recent.push(now);
  bucket.set(key, recent);
  return { ok: true, remaining: Math.max(0, max - recent.length) };
}

module.exports = {
  rateStore,
  getClientIp,
  isOriginAllowed,
  checkRateLimit,
};
