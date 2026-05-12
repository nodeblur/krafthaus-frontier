const { asString } = require("./http");
const { createRequestId } = require("./log");

function asObject(value, fallback = {}) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
}

function toStringArray(value, maxLength = 12) {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => asString(entry))
    .filter(Boolean)
    .slice(0, maxLength);
}

function parseConfidence(value, fallback = 0.62) {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value > 1) return Math.max(0, Math.min(1, value / 100));
    return Math.max(0, Math.min(1, value));
  }
  const raw = asString(value);
  if (!raw) return fallback;
  const normalized = raw.replace("%", "");
  const num = Number(normalized);
  if (!Number.isFinite(num)) return fallback;
  if (num > 1) return Math.max(0, Math.min(1, num / 100));
  return Math.max(0, Math.min(1, num));
}

function parseBooleanFlag(value, fallback = false) {
  if (typeof value === "boolean") return value;
  const raw = asString(value).toLowerCase();
  if (!raw) return fallback;
  if (["1", "true", "yes", "y", "on"].includes(raw)) return true;
  if (["0", "false", "no", "n", "off"].includes(raw)) return false;
  return fallback;
}

function pickFirstString(...candidates) {
  for (const candidate of candidates) {
    const value = asString(candidate);
    if (value) return value;
  }
  return "";
}

function parseNumericValue(value, fallback = NaN) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function normalizeForecast(value, fallbackWindowDays = 45) {
  const source = asObject(value, {});
  if (!Object.keys(source).length) return null;
  const p10 = parseNumericValue(
    source.p10 ?? source.low ?? source.lo ?? source.min ?? source.expected_delta_p10_usd_45d,
    NaN
  );
  const p50 = parseNumericValue(
    source.p50 ??
      source.mid ??
      source.base ??
      source.value ??
      source.expected_delta_usd_45d ??
      source.expected_delta_p50_usd_45d,
    NaN
  );
  const p90 = parseNumericValue(
    source.p90 ?? source.high ?? source.hi ?? source.max ?? source.expected_delta_p90_usd_45d,
    NaN
  );
  const hasP50 = Number.isFinite(p50);
  const hasRange = Number.isFinite(p10) && Number.isFinite(p50) && Number.isFinite(p90) && p10 <= p50 && p50 <= p90;
  if (!hasP50 && !hasRange) return null;
  return {
    p10: hasRange ? Number(p10) : null,
    p50: hasP50 ? Number(p50) : null,
    p90: hasRange ? Number(p90) : null,
    window_days: Math.max(1, Math.round(parseNumericValue(source.window_days ?? source.windowDays, fallbackWindowDays))),
    unit: pickFirstString(source.unit, "usd_mrr"),
    source: pickFirstString(
      source.source,
      source.expected_delta_source,
      source.impact_estimate_source,
      source.metric_source,
      source.model,
      source.provider
    ),
    source_ref: pickFirstString(
      source.source_ref,
      source.sourceRef,
      source.expected_delta_source_ref,
      source.impact_estimate_source_ref,
      source.metric_source_ref,
      source.run_id,
      source.runId
    ),
    summary: pickFirstString(
      source.summary,
      source.expected_delta_summary,
      source.impact_estimate_summary,
      source.narrative,
      source.note
    ),
    backed: parseBooleanFlag(
      source.backed ?? source.expected_delta_backed ?? source.impact_estimate_backed,
      false
    ),
  };
}

function normalizeOptionKey(value) {
  return asString(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function riskBias(riskValue) {
  const risk = asString(riskValue).toLowerCase();
  if (risk === "low") return 0.04;
  if (risk === "medium" || risk === "moderate") return 0;
  if (risk === "high") return -0.04;
  return -0.01;
}

function normalizeDecisionRequest(input = {}) {
  const payload = asObject(input);
  const context = asObject(payload.context);
  const requestId = asString(payload.request_id) || createRequestId("khreq");
  const decisionType = asString(payload.decision_type, "generic");
  const prompt = asString(payload.prompt);
  const goal = asString(context.goal);
  const constraints = toStringArray(context.constraints, 12);
  const options = toStringArray(context.options, 8);
  const inputs = asObject(context.inputs, {});

  const errors = [];
  if (!prompt) errors.push("prompt is required");
  if (!goal) errors.push("context.goal is required");
  if (options.length < 2) errors.push("context.options must include at least two options");

  if (errors.length) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      errors,
      value: {
        request_id: requestId,
        decision_type: decisionType,
      },
    };
  }

  return {
    ok: true,
    value: {
      request_id: requestId,
      decision_type: decisionType,
      prompt,
      context: {
        goal,
        constraints,
        options,
        inputs,
      },
    },
  };
}

function normalizeScorecard(scorecard, requestOptions) {
  if (Array.isArray(scorecard) && scorecard.length) {
    return scorecard.slice(0, 8).map((row, idx) => {
      const item = asObject(row);
      const forecast = normalizeForecast(item.forecast || item.expected_delta_forecast || item.impact_forecast);
      const expectedDeltaUsd45d = parseNumericValue(
        item.expected_delta_usd_45d ?? item.expectedDeltaUsd45d ?? item.impact_usd,
        NaN
      );
      return {
        option: pickFirstString(item.option, item.id, requestOptions[idx] || `option_${idx + 1}`),
        score: Number.isFinite(Number(item.score)) ? Number(item.score) : Math.max(0.4, 1 - idx * 0.12),
        confidence: parseConfidence(item.confidence, Math.max(0.5, 0.8 - idx * 0.1)),
        impact: pickFirstString(item.impact, item.expected_impact, item.kpi_impact),
        risk: pickFirstString(item.risk, item.risk_level, "medium"),
        rank: Number.isFinite(Number(item.rank)) ? Number(item.rank) : idx + 1,
        expected_delta_usd_45d: Number.isFinite(expectedDeltaUsd45d) ? Number(expectedDeltaUsd45d) : null,
        expected_delta_backed: parseBooleanFlag(
          item.expected_delta_backed ?? item.impact_estimate_backed,
          forecast?.backed === true
        ),
        expected_delta_source: pickFirstString(
          item.expected_delta_source,
          item.impact_estimate_source,
          forecast?.source
        ),
        expected_delta_source_ref: pickFirstString(
          item.expected_delta_source_ref,
          item.impact_estimate_source_ref,
          forecast?.source_ref
        ),
        expected_delta_summary: pickFirstString(
          item.expected_delta_summary,
          item.impact_estimate_summary,
          forecast?.summary
        ),
        forecast,
      };
    });
  }

  return requestOptions.slice(0, 8).map((option, idx) => ({
    option,
    score: Math.max(0.45, 1 - idx * 0.12),
    confidence: Math.max(0.5, 0.8 - idx * 0.08),
    impact: idx === 0 ? "highest projected impact" : "lower projected impact",
    risk: idx === 0 ? "low" : "medium",
    rank: idx + 1,
  }));
}

function rebalanceFlatScorecard(scorecard, recommendedOption) {
  const rows = Array.isArray(scorecard) ? scorecard.slice(0, 8) : [];
  if (rows.length < 2) return rows;
  const scores = rows.map((row) => Number(row.score)).filter(Number.isFinite);
  if (scores.length !== rows.length) return rows;
  const spread = Math.max(...scores) - Math.min(...scores);
  if (spread > 0.000001) {
    return rows
      .slice()
      .sort((left, right) => Number(right.score) - Number(left.score))
      .map((row, idx) => ({ ...row, rank: idx + 1 }));
  }

  const normalizedRecommended = normalizeOptionKey(recommendedOption);
  return rows
    .map((row, idx) => {
      const confidence = parseConfidence(row.confidence, 0.5);
      const recommendedBoost = normalizeOptionKey(row.option) === normalizedRecommended ? 0.08 : 0;
      const adjustedScore = Number((1 + confidence * 0.25 + riskBias(row.risk) + recommendedBoost).toFixed(4));
      return {
        ...row,
        score: adjustedScore,
        _recommended: recommendedBoost > 0 ? 1 : 0,
        _confidence: confidence,
      };
    })
    .sort((left, right) => {
      if (Number(right.score) !== Number(left.score)) return Number(right.score) - Number(left.score);
      if (Number(right._recommended) !== Number(left._recommended)) return Number(right._recommended) - Number(left._recommended);
      return Number(right._confidence) - Number(left._confidence);
    })
    .map((row, idx) => ({
      option: row.option,
      score: row.score,
      confidence: row.confidence,
      impact: row.impact,
      risk: row.risk,
      rank: idx + 1,
      expected_delta_usd_45d: row.expected_delta_usd_45d ?? null,
      expected_delta_backed: row.expected_delta_backed === true,
      expected_delta_source: row.expected_delta_source || "",
      expected_delta_source_ref: row.expected_delta_source_ref || "",
      expected_delta_summary: row.expected_delta_summary || "",
      forecast: row.forecast || null,
    }));
}

function normalizeCitations(citations) {
  if (!Array.isArray(citations) || !citations.length) return [];
  return citations
    .slice(0, 8)
    .map((entry, idx) => {
      if (typeof entry === "string") {
        const title = asString(entry);
        if (!title) return null;
        return { title, url: "", quote: "", reasoning_lines: [] };
      }
      const item = asObject(entry);
      const title = pickFirstString(item.title, item.name, item.label, `citation_${idx + 1}`);
      const url = asString(item.url);
      const quote = asString(item.quote || item.excerpt || item.snippet);
      const reasoningLines = toStringArray(item.reasoning_lines || item.reasoningLines || item.notes, 4);
      if (!title) return null;
      return { title, url, quote, reasoning_lines: reasoningLines };
    })
    .filter(Boolean);
}

function ensureDecisionResponseSchema(response) {
  const payload = asObject(response);
  const errors = [];

  if (!["ok", "degraded"].includes(asString(payload.status))) errors.push("status must be ok|degraded");
  if (!asString(payload.engine)) errors.push("engine is required");

  const decision = asObject(payload.decision);
  if (!asString(decision.recommended_option)) errors.push("decision.recommended_option is required");
  if (!Number.isFinite(Number(decision.confidence))) errors.push("decision.confidence must be numeric");

  if (!Array.isArray(payload.scorecard)) errors.push("scorecard must be an array");
  if (!Array.isArray(payload.tradeoffs)) errors.push("tradeoffs must be an array");
  if (!Array.isArray(payload.next_actions)) errors.push("next_actions must be an array");
  if (!Array.isArray(payload.citations)) errors.push("citations must be an array");

  const meta = asObject(payload.meta);
  if (!asString(meta.request_id)) errors.push("meta.request_id is required");
  if (!Number.isFinite(Number(meta.latency_ms))) errors.push("meta.latency_ms must be numeric");

  return {
    ok: errors.length === 0,
    errors,
  };
}

function normalizeDecisionResponse(upstreamRaw, options = {}) {
  const upstream = asObject(upstreamRaw);
  const request = asObject(options.request);
  const requestOptions = toStringArray(request.context && request.context.options, 8);
  const requestId = asString(options.requestId || request.request_id);
  const upstreamRequestId =
    pickFirstString(options.upstreamRequestId, upstream.request_id, upstream.meta && upstream.meta.request_id);
  const latencyMs = Number(options.latencyMs);

  const recommendedOption = pickFirstString(
    upstream.decision && upstream.decision.recommended_option,
    upstream.recommended_option,
    upstream.result && upstream.result.recommended_option,
    upstream.verdict,
    upstream.answer,
    requestOptions[0]
  );

  const confidence = parseConfidence(
    (upstream.decision && upstream.decision.confidence) || upstream.confidence || upstream.score || upstream.probability,
    0.62
  );
  const decisionForecast = normalizeForecast(
    (upstream.decision && upstream.decision.forecast) || upstream.forecast || upstream.expected_delta_forecast
  );
  const expectedDeltaUsd45d = parseNumericValue(
    (upstream.decision && upstream.decision.expected_delta_usd_45d) ||
      upstream.expected_delta_usd_45d ||
      upstream.expectedDeltaUsd45d,
    NaN
  );

  const scorecard = rebalanceFlatScorecard(normalizeScorecard(upstream.scorecard, requestOptions), recommendedOption);
  const tradeoffs = toStringArray(upstream.tradeoffs, 8);
  const nextActions = toStringArray(upstream.next_actions || upstream.nextActions, 8);
  const citations = normalizeCitations(upstream.citations);

  const normalized = {
    status: "ok",
    engine: "decide",
    decision: {
      recommended_option: recommendedOption,
      confidence,
      expected_delta_usd_45d: Number.isFinite(expectedDeltaUsd45d) ? Number(expectedDeltaUsd45d) : null,
      expected_delta_backed: parseBooleanFlag(
        (upstream.decision && upstream.decision.expected_delta_backed) || upstream.expected_delta_backed,
        decisionForecast?.backed === true
      ),
      expected_delta_source: pickFirstString(
        upstream.decision && upstream.decision.expected_delta_source,
        upstream.expected_delta_source,
        decisionForecast?.source
      ),
      expected_delta_source_ref: pickFirstString(
        upstream.decision && upstream.decision.expected_delta_source_ref,
        upstream.expected_delta_source_ref,
        decisionForecast?.source_ref
      ),
      expected_delta_summary: pickFirstString(
        upstream.decision && upstream.decision.expected_delta_summary,
        upstream.expected_delta_summary,
        decisionForecast?.summary
      ),
      forecast: decisionForecast,
    },
    scorecard,
    tradeoffs,
    next_actions: nextActions,
    citations,
    meta: {
      request_id: requestId || createRequestId("khresp"),
      latency_ms: Number.isFinite(latencyMs) ? latencyMs : 0,
      upstream_request_id: upstreamRequestId || "",
    },
  };

  const validation = ensureDecisionResponseSchema(normalized);
  if (!validation.ok) {
    return {
      ok: false,
      code: "NORMALIZE_INVALID_RESPONSE",
      errors: validation.errors,
    };
  }

  return {
    ok: true,
    value: normalized,
  };
}

module.exports = {
  normalizeDecisionRequest,
  normalizeDecisionResponse,
  ensureDecisionResponseSchema,
  parseConfidence,
};
