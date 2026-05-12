const { asString } = require("./http");
const { createRequestId } = require("./log");
const { parseConfidence, ensureDecisionResponseSchema } = require("./decision-normalizer");

function asObject(value, fallback = {}) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
}

function toStringArray(value, maxLength = 8) {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => asString(entry))
    .filter(Boolean)
    .slice(0, maxLength);
}

function buildFallbackScorecard(options = []) {
  const safeOptions = toStringArray(options, 8);
  if (!safeOptions.length) {
    return [
      {
        option: "review_required",
        score: 0.5,
        confidence: 0.52,
        impact: "insufficient option data",
        risk: "medium",
        rank: 1,
      },
    ];
  }

  return safeOptions.map((option, idx) => ({
    option,
    score: Math.max(0.42, 0.78 - idx * 0.1),
    confidence: Math.max(0.5, 0.66 - idx * 0.06),
    impact: idx === 0 ? "best available based on provided brief inputs" : "lower relative signal strength",
    risk: idx === 0 ? "medium" : "medium",
    rank: idx + 1,
  }));
}

function buildDecisionFallback(options = {}) {
  const request = asObject(options.request);
  const context = asObject(request.context);
  const requestId = asString(options.requestId || request.request_id) || createRequestId("khdeg");
  const upstreamRequestId = asString(options.upstreamRequestId);
  const latencyMs = Number(options.latencyMs);
  const errorCode = asString(options.errorCode, "UPSTREAM_UNAVAILABLE");
  const fallbackConfidence = parseConfidence(options.confidence, 0.58);
  const scorecard = buildFallbackScorecard(context.options);
  const winner = scorecard[0];

  const degraded = {
    status: "degraded",
    engine: "fallback",
    decision: {
      recommended_option: asString(options.recommendedOption, winner.option),
      confidence: fallbackConfidence,
    },
    scorecard,
    tradeoffs: [
      "Upstream decision engine unavailable during evaluation window.",
      "Recommendation is based on provided brief structure, option set, and deterministic fallback ranking.",
    ],
    next_actions: [
      "Confirm the recommended option with KPI owner before dispatch.",
      "Re-run decision evaluation when upstream engine connectivity is restored.",
      "Proceed only if policy and operational guardrails remain valid for this sprint.",
    ],
    citations: [],
    meta: {
      request_id: requestId,
      latency_ms: Number.isFinite(latencyMs) ? latencyMs : 0,
      upstream_request_id: upstreamRequestId || "",
      error_code: errorCode,
    },
  };

  const validation = ensureDecisionResponseSchema(degraded);
  if (validation.ok) return degraded;

  return {
    status: "degraded",
    engine: "fallback",
    decision: {
      recommended_option: "review_required",
      confidence: 0.51,
    },
    scorecard: [
      {
        option: "review_required",
        score: 0.5,
        confidence: 0.51,
        impact: "manual follow-up required",
        risk: "medium",
        rank: 1,
      },
    ],
    tradeoffs: ["Fallback schema recovery path activated due to malformed fallback payload."],
    next_actions: ["Review intake manually and rerun evaluation."],
    citations: [],
    meta: {
      request_id: requestId,
      latency_ms: Number.isFinite(latencyMs) ? latencyMs : 0,
      upstream_request_id: upstreamRequestId || "",
      error_code: "FALLBACK_SCHEMA_RECOVERY",
    },
  };
}

module.exports = {
  buildDecisionFallback,
};
