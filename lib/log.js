const { asString } = require("./http");

function createRequestId(prefix = "khdec") {
  const safePrefix = asString(prefix, "khdec").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12) || "khdec";
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${safePrefix}-${stamp}-${rand}`;
}

function toLatencyBucket(latencyMs) {
  const value = Number(latencyMs);
  if (!Number.isFinite(value) || value < 0) return "unknown";
  if (value <= 100) return "le_100";
  if (value <= 250) return "le_250";
  if (value <= 500) return "le_500";
  if (value <= 1000) return "le_1000";
  if (value <= 2500) return "le_2500";
  if (value <= 5000) return "le_5000";
  return "gt_5000";
}

function serializeMeta(meta = {}) {
  const safeMeta = {};
  Object.entries(meta || {}).forEach(([key, value]) => {
    if (value instanceof Error) {
      safeMeta[key] = {
        name: value.name,
        message: value.message,
      };
      return;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      safeMeta[key] = value;
      return;
    }
    if (typeof value === "string") {
      safeMeta[key] = value.slice(0, 400);
      return;
    }
    if (value == null) {
      safeMeta[key] = value;
      return;
    }
    try {
      safeMeta[key] = JSON.stringify(value).slice(0, 600);
    } catch {
      safeMeta[key] = "[unserializable]";
    }
  });
  return safeMeta;
}

function emit(level, event, meta = {}) {
  const payload = {
    level,
    event: asString(event, "event"),
    ts: new Date().toISOString(),
    ...serializeMeta(meta),
  };
  const line = JSON.stringify(payload);
  if (level === "error") {
    console.error(line);
    return;
  }
  if (level === "warn") {
    console.warn(line);
    return;
  }
  console.log(line);
}

function info(event, meta = {}) {
  emit("info", event, meta);
}

function warn(event, meta = {}) {
  emit("warn", event, meta);
}

function error(event, meta = {}) {
  emit("error", event, meta);
}

function metric(event, meta = {}) {
  const latency = Number(meta.latency_ms);
  const payload = {
    kind: "metric",
    latency_bucket: Number.isFinite(latency) ? toLatencyBucket(latency) : undefined,
    ...meta,
  };
  info(event, payload);
}

module.exports = {
  createRequestId,
  toLatencyBucket,
  info,
  warn,
  error,
  metric,
};
