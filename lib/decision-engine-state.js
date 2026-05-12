const { asString } = require("./http");

const DEFAULT_METRICS_WINDOW_MS = 60 * 60 * 1000;
const DEFAULT_FAILURE_THRESHOLD = 5;
const DEFAULT_FAILURE_WINDOW_MS = 3 * 60 * 1000;
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;

const state = {
  events: [],
  upstreamFailures: [],
  breakerOpenUntil: 0,
  breakerLastErrorCode: "",
};

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(asString(String(value ?? "")), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function parseBoolean(value, fallback = true) {
  const normalized = asString(String(value ?? "")).toLowerCase();
  if (!normalized) return fallback;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function getDecisionEngineConfig() {
  return {
    enabled: parseBoolean(process.env.DECISION_ENGINE_V1_ENABLED, true),
    metricsWindowMs: parsePositiveInteger(process.env.DECISION_ENGINE_METRICS_WINDOW_MS, DEFAULT_METRICS_WINDOW_MS),
    breakerFailureThreshold: parsePositiveInteger(
      process.env.DECIDE_CIRCUIT_BREAKER_FAILURE_THRESHOLD,
      DEFAULT_FAILURE_THRESHOLD
    ),
    breakerWindowMs: parsePositiveInteger(process.env.DECIDE_CIRCUIT_BREAKER_WINDOW_MS, DEFAULT_FAILURE_WINDOW_MS),
    breakerCooldownMs: parsePositiveInteger(process.env.DECIDE_CIRCUIT_BREAKER_COOLDOWN_MS, DEFAULT_COOLDOWN_MS),
  };
}

function pruneState(now = Date.now(), config = getDecisionEngineConfig()) {
  const maxWindow = Math.max(config.metricsWindowMs, config.breakerWindowMs, config.breakerCooldownMs);
  const cutoff = now - Math.max(maxWindow, DEFAULT_METRICS_WINDOW_MS);

  if (state.events.length) {
    state.events = state.events.filter((entry) => entry.ts >= cutoff);
  }
  if (state.upstreamFailures.length) {
    state.upstreamFailures = state.upstreamFailures.filter((entry) => entry.ts >= now - config.breakerWindowMs);
  }

  if (state.breakerOpenUntil && state.breakerOpenUntil <= now) {
    state.breakerOpenUntil = 0;
    state.breakerLastErrorCode = "";
  }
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

function recordDecisionEvent(eventName, meta = {}, now = Date.now()) {
  const event = asString(eventName);
  if (!event) return;
  const latency = Number(meta.latency_ms);
  state.events.push({
    event,
    ts: now,
    latency_ms: Number.isFinite(latency) && latency >= 0 ? latency : null,
    error_code: asString(meta.error_code),
    request_id: asString(meta.request_id),
    upstream_request_id: asString(meta.upstream_request_id),
  });
  pruneState(now);
}

function isBreakerRelevantFailure(errorCode, statusCode) {
  const code = asString(errorCode);
  const status = Number(statusCode);
  if (code === "DECIDE_CONFIG_MISSING") return false;
  if (code === "CIRCUIT_OPEN") return false;
  if (code === "DECISION_ENGINE_V1_DISABLED") return false;
  if (code === "NORMALIZE_INVALID_RESPONSE") return true;
  if (code === "DECIDE_TIMEOUT" || code === "DECIDE_NETWORK_ERROR") return true;
  if (code.startsWith("DECIDE_HTTP_")) return status >= 500;
  if (status >= 500) return true;
  return false;
}

function recordUpstreamFailure(errorCode, statusCode, now = Date.now()) {
  const config = getDecisionEngineConfig();
  if (!isBreakerRelevantFailure(errorCode, statusCode)) {
    pruneState(now, config);
    return getCircuitState(now, config);
  }

  state.upstreamFailures.push({
    ts: now,
    error_code: asString(errorCode, "UPSTREAM_ERROR"),
    status_code: Number(statusCode || 0),
  });

  pruneState(now, config);

  if (state.upstreamFailures.length >= config.breakerFailureThreshold) {
    state.breakerOpenUntil = now + config.breakerCooldownMs;
    state.breakerLastErrorCode = asString(errorCode, "UPSTREAM_ERROR");
  }

  return getCircuitState(now, config);
}

function recordUpstreamSuccess(now = Date.now()) {
  pruneState(now);
}

function getCircuitState(now = Date.now(), config = getDecisionEngineConfig()) {
  pruneState(now, config);
  const open = Number(state.breakerOpenUntil || 0) > now;
  return {
    open,
    remainingMs: open ? Math.max(0, state.breakerOpenUntil - now) : 0,
    failureCount: state.upstreamFailures.length,
    failureThreshold: config.breakerFailureThreshold,
    windowMs: config.breakerWindowMs,
    cooldownMs: config.breakerCooldownMs,
    lastErrorCode: state.breakerLastErrorCode || "",
  };
}

function getDecisionMetricsSnapshot(now = Date.now(), options = {}) {
  const config = getDecisionEngineConfig();
  const requestedWindowMs = parsePositiveInteger(options.windowMs, config.metricsWindowMs);
  const windowMs = Math.min(Math.max(60 * 1000, requestedWindowMs), 24 * 60 * 60 * 1000);
  pruneState(now, config);

  const windowStart = now - windowMs;
  const entries = state.events.filter((entry) => entry.ts >= windowStart);

  const counts = {
    decision_eval_started: 0,
    decision_eval_ok: 0,
    decision_eval_degraded: 0,
    decision_eval_failed: 0,
  };

  const latencies = [];
  entries.forEach((entry) => {
    if (counts[entry.event] != null) {
      counts[entry.event] += 1;
    }
    if (
      (entry.event === "decision_eval_ok" || entry.event === "decision_eval_degraded" || entry.event === "decision_eval_failed") &&
      Number.isFinite(entry.latency_ms)
    ) {
      latencies.push(entry.latency_ms);
    }
  });

  const circuit = getCircuitState(now, config);

  return {
    ok: true,
    window_ms: windowMs,
    totals: {
      started: counts.decision_eval_started,
      ok: counts.decision_eval_ok,
      degraded: counts.decision_eval_degraded,
      failed: counts.decision_eval_failed,
    },
    latency: {
      sample_count: latencies.length,
      p95_ms: Math.round(percentile(latencies, 95)),
      p50_ms: Math.round(percentile(latencies, 50)),
    },
    circuit_breaker: {
      open: circuit.open,
      remaining_ms: circuit.remainingMs,
      recent_failures: circuit.failureCount,
      failure_threshold: circuit.failureThreshold,
      window_ms: circuit.windowMs,
      cooldown_ms: circuit.cooldownMs,
      last_error_code: circuit.lastErrorCode,
    },
    updated_at: new Date(now).toISOString(),
  };
}

function resetDecisionEngineState() {
  state.events = [];
  state.upstreamFailures = [];
  state.breakerOpenUntil = 0;
  state.breakerLastErrorCode = "";
}

module.exports = {
  getDecisionEngineConfig,
  recordDecisionEvent,
  recordUpstreamFailure,
  recordUpstreamSuccess,
  getCircuitState,
  getDecisionMetricsSnapshot,
  resetDecisionEngineState,
};
