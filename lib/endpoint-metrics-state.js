const { asString } = require("./http");

const DEFAULT_WINDOW_MS = 60 * 60 * 1000;
const MAX_WINDOW_MS = 24 * 60 * 60 * 1000;
const MIN_WINDOW_MS = 60 * 1000;
const DEFAULT_ENDPOINTS = ["intake", "pdf"];

const state = {
  events: [],
};

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(asString(String(value ?? "")), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function clampWindowMs(value) {
  const parsed = parsePositiveInteger(value, DEFAULT_WINDOW_MS);
  return Math.min(Math.max(parsed, MIN_WINDOW_MS), MAX_WINDOW_MS);
}

function sanitizeEndpoint(endpoint) {
  const normalized = asString(endpoint).toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return normalized || "unknown";
}

function sanitizeEvent(eventName) {
  const normalized = asString(eventName).toLowerCase();
  if (["started", "ok", "degraded", "failed"].includes(normalized)) {
    return normalized;
  }
  return "failed";
}

function prune(now = Date.now(), windowMs = DEFAULT_WINDOW_MS) {
  const cutoff = now - clampWindowMs(windowMs);
  if (!state.events.length) return;
  state.events = state.events.filter((entry) => entry.ts >= cutoff);
}

function percentile(values, pct) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = values
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value >= 0)
    .sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const rank = Math.ceil((pct / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, rank))];
}

function asRoundedPercent(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function buildEndpointAlerts(endpoint, summary) {
  const alerts = [];
  const started = Number(summary?.totals?.started || 0);
  const failed = Number(summary?.totals?.failed || 0);
  const degraded = Number(summary?.totals?.degraded || 0);
  const p95 = Number(summary?.latency?.p95_ms || 0);
  const failureRate = Number(summary?.failure_rate_pct || 0);
  const degradedRate = Number(summary?.degraded_rate_pct || 0);

  if (started >= 5 && failureRate >= 20) {
    alerts.push({
      source: endpoint,
      level: "warn",
      code: "high_failure_rate",
      message: `${endpoint} failure rate ${failureRate}% in current window`,
    });
  }

  if (started >= 5 && degradedRate >= 25) {
    alerts.push({
      source: endpoint,
      level: "warn",
      code: "high_degraded_rate",
      message: `${endpoint} degraded rate ${degradedRate}% in current window`,
    });
  }

  if (p95 > 2500 && (started > 0 || failed > 0 || degraded > 0)) {
    alerts.push({
      source: endpoint,
      level: "warn",
      code: "high_latency_p95",
      message: `${endpoint} latency p95 is ${Math.round(p95)}ms`,
    });
  }

  return alerts;
}

function summarizeEndpoint(endpoint, entries = []) {
  const counts = {
    started: 0,
    ok: 0,
    degraded: 0,
    failed: 0,
  };

  const latencies = [];
  entries.forEach((entry) => {
    if (counts[entry.event] != null) {
      counts[entry.event] += 1;
    }
    if (
      (entry.event === "ok" || entry.event === "degraded" || entry.event === "failed") &&
      Number.isFinite(entry.latency_ms)
    ) {
      latencies.push(entry.latency_ms);
    }
  });

  const failureRatePct = asRoundedPercent(counts.failed, counts.started);
  const degradedRatePct = asRoundedPercent(counts.degraded, counts.started);
  const latency = {
    sample_count: latencies.length,
    p95_ms: Math.round(percentile(latencies, 95)),
    p50_ms: Math.round(percentile(latencies, 50)),
  };

  const summary = {
    totals: counts,
    latency,
    failure_rate_pct: failureRatePct,
    degraded_rate_pct: degradedRatePct,
  };

  summary.alerts = buildEndpointAlerts(endpoint, summary);
  return summary;
}

function recordEndpointEvent(endpoint, eventName, meta = {}, now = Date.now()) {
  const latency = Number(meta.latency_ms);
  state.events.push({
    endpoint: sanitizeEndpoint(endpoint),
    event: sanitizeEvent(eventName),
    ts: now,
    latency_ms: Number.isFinite(latency) && latency >= 0 ? latency : null,
    status_code: Number(meta.status_code || 0),
    error_code: asString(meta.error_code),
    request_id: asString(meta.request_id),
  });
  prune(now);
}

function getEndpointMetricsSnapshot(now = Date.now(), options = {}) {
  const windowMs = clampWindowMs(options.windowMs ?? DEFAULT_WINDOW_MS);
  const requestedEndpoints = Array.isArray(options.endpoints) && options.endpoints.length
    ? options.endpoints
    : DEFAULT_ENDPOINTS;
  const endpoints = requestedEndpoints.map((value) => sanitizeEndpoint(value));

  prune(now, windowMs);
  const windowStart = now - windowMs;
  const entries = state.events.filter((entry) => entry.ts >= windowStart);
  const endpointSummaries = {};
  const alerts = [];

  endpoints.forEach((endpoint) => {
    const endpointEntries = entries.filter((entry) => entry.endpoint === endpoint);
    const summary = summarizeEndpoint(endpoint, endpointEntries);
    endpointSummaries[endpoint] = summary;
    if (Array.isArray(summary.alerts) && summary.alerts.length) {
      alerts.push(...summary.alerts);
    }
  });

  return {
    ok: true,
    window_ms: windowMs,
    endpoints: endpointSummaries,
    alerts,
    updated_at: new Date(now).toISOString(),
  };
}

function resetEndpointMetricsState() {
  state.events = [];
}

module.exports = {
  recordEndpointEvent,
  getEndpointMetricsSnapshot,
  resetEndpointMetricsState,
};
