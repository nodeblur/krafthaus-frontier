const { json, asString } = require("../lib/http");
const { getDecisionMetricsSnapshot } = require("../lib/decision-engine-state");
const { getEndpointMetricsSnapshot } = require("../lib/endpoint-metrics-state");

function asNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function buildDecisionEndpointSummary(decisionSnapshot) {
  const totals = decisionSnapshot?.totals || {};
  const latency = decisionSnapshot?.latency || {};
  const started = asNumber(totals.started);
  const failed = asNumber(totals.failed);
  const degraded = asNumber(totals.degraded);
  const failureRatePct = started > 0 ? Math.round((failed / started) * 1000) / 10 : 0;
  const degradedRatePct = started > 0 ? Math.round((degraded / started) * 1000) / 10 : 0;
  const p95 = asNumber(latency.p95_ms);
  const alerts = [];

  if (started >= 5 && failureRatePct >= 20) {
    alerts.push({
      source: "decision",
      level: "warn",
      code: "high_failure_rate",
      message: `decision failure rate ${failureRatePct}% in current window`,
    });
  }
  if (started >= 5 && degradedRatePct >= 25) {
    alerts.push({
      source: "decision",
      level: "warn",
      code: "high_degraded_rate",
      message: `decision degraded rate ${degradedRatePct}% in current window`,
    });
  }
  if (p95 > 2500 && started > 0) {
    alerts.push({
      source: "decision",
      level: "warn",
      code: "high_latency_p95",
      message: `decision latency p95 is ${Math.round(p95)}ms`,
    });
  }

  return {
    totals: {
      started,
      ok: asNumber(totals.ok),
      degraded,
      failed,
    },
    latency: {
      sample_count: asNumber(latency.sample_count),
      p95_ms: p95,
      p50_ms: asNumber(latency.p50_ms),
    },
    failure_rate_pct: failureRatePct,
    degraded_rate_pct: degradedRatePct,
    alerts,
  };
}

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const url = new URL(asString(req.url, "/api/decision-metrics"), "http://localhost");
  const requestedWindowMs = Number.parseInt(asString(url.searchParams.get("window_ms"), ""), 10);
  const now = Date.now();
  const snapshot = getDecisionMetricsSnapshot(now, {
    windowMs: Number.isFinite(requestedWindowMs) ? requestedWindowMs : undefined,
  });
  const endpointSnapshot = getEndpointMetricsSnapshot(now, {
    windowMs: Number.isFinite(requestedWindowMs) ? requestedWindowMs : undefined,
    endpoints: ["intake", "pdf"],
  });
  const decisionEndpoint = buildDecisionEndpointSummary(snapshot);
  const endpointAlerts = Array.isArray(endpointSnapshot.alerts) ? endpointSnapshot.alerts : [];
  const decisionAlerts = Array.isArray(decisionEndpoint.alerts) ? decisionEndpoint.alerts : [];

  return json(res, 200, {
    ...snapshot,
    endpoints: {
      decision: decisionEndpoint,
      ...(endpointSnapshot.endpoints || {}),
    },
    alerts: [...decisionAlerts, ...endpointAlerts],
  });
};
