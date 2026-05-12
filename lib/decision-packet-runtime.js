const crypto = require("node:crypto");
const { asString } = require("./http");

function asObject(value, fallback = null) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function toConfidencePct(value, fallback = null) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  if (numeric <= 1) return Math.round(Math.max(0, Math.min(1, numeric)) * 1000) / 10;
  return Math.round(Math.max(0, Math.min(100, numeric)) * 10) / 10;
}

function asNullableNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Number(numeric) : null;
}

function normalizeOptionKey(value) {
  return asString(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function dedupeSources(entries = []) {
  const seen = new Set();
  return entries.filter((entry) => {
    const item = asObject(entry);
    if (!item) return false;
    const name = asString(item.name);
    const url = asString(item.url);
    if (!name && !url) return false;
    const key = `${name}|${url}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildCounterfactuals(options = [], selectedId = "") {
  const selected = options.find((option) => asString(option.id) === asString(selectedId)) || options[0] || null;
  const selectedDelta = asNullableNumber(selected?.expected_delta_usd_45d);
  return options
    .filter((option) => asString(option.id) && asString(option.id) !== asString(selected?.id))
    .slice(0, 3)
    .map((option) => {
      const optionDelta = asNullableNumber(option.expected_delta_usd_45d);
      return {
        option_id: asString(option.id),
        option_label: asString(option.label),
        expected_delta_usd_45d: optionDelta,
        delta_vs_selected_usd_45d:
          selectedDelta == null || optionDelta == null ? null : Number((optionDelta - selectedDelta).toFixed(2)),
        risk: asString(option.risk),
      };
    });
}

function stableHash(payload) {
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function buildRecommendationCall(optionSummary = "") {
  const summary = asString(optionSummary);
  return summary ? `Ship ${summary}.` : "Ship selected option.";
}

function mergeDecisionRunIntoPacket(packetInput = {}, decisionRun = {}, options = {}) {
  const packet = asObject(packetInput);
  const run = asObject(decisionRun);
  if (!packet || !run) return null;

  const nextPacket = JSON.parse(JSON.stringify(packet));
  const core = asObject(nextPacket.core, {});
  const decision = asObject(run.decision, {});
  const runtimeMeta = asObject(run.meta, {});
  const scorecard = asArray(run.scorecard);
  const citations = asArray(run.citations);
  const nowIso = asString(options.decidedAt) || new Date().toISOString();

  const scoreLookup = new Map();
  scorecard.forEach((row) => {
    const item = asObject(row);
    const key = normalizeOptionKey(item?.option);
    if (key) scoreLookup.set(key, item);
  });

  const recommendedOptionText = asString(decision.recommended_option);
  const recommendedKey = normalizeOptionKey(recommendedOptionText);
  const existingOptions = asArray(core.options);
  const nextOptions = existingOptions.map((entry) => {
    const option = asObject(entry, {}) || {};
    const summary = asString(option.summary);
    const label = asString(option.label);
    const id = asString(option.id);
    const matchedRow =
      scoreLookup.get(normalizeOptionKey(summary)) ||
      scoreLookup.get(normalizeOptionKey(label)) ||
      scoreLookup.get(normalizeOptionKey(id)) ||
      null;
    const isWinner =
      Boolean(recommendedKey) &&
      [summary, label, id].some((value) => normalizeOptionKey(value) === recommendedKey);
    const rowForecast = asObject(matchedRow?.forecast);
    const decisionForecast = asObject(decision.forecast);
    const forecast = rowForecast || (isWinner ? decisionForecast : asObject(option.forecast));
    return {
      ...option,
      risk: asString(matchedRow?.risk, asString(option.risk)),
      score:
        matchedRow?.score !== undefined && matchedRow?.score !== null
          ? Number(matchedRow.score)
          : option.score,
      confidence_pct: toConfidencePct(
        matchedRow?.confidence ?? matchedRow?.confidence_pct ?? option.confidence_pct,
        option.confidence_pct ?? null
      ),
      expected_delta_usd_45d:
        matchedRow?.expected_delta_usd_45d !== undefined && matchedRow?.expected_delta_usd_45d !== null
          ? Number(matchedRow.expected_delta_usd_45d)
          : isWinner && decision.expected_delta_usd_45d !== undefined && decision.expected_delta_usd_45d !== null
            ? Number(decision.expected_delta_usd_45d)
            : option.expected_delta_usd_45d ?? null,
      expected_delta_backed:
        matchedRow?.expected_delta_backed === true ||
        (isWinner && decision.expected_delta_backed === true) ||
        option.expected_delta_backed === true,
      expected_delta_source: asString(
        matchedRow?.expected_delta_source,
        asString(
          isWinner ? decision.expected_delta_source : option.expected_delta_source,
          asString(option.expected_delta_source)
        )
      ),
      expected_delta_source_ref: asString(
        matchedRow?.expected_delta_source_ref,
        asString(
          isWinner ? decision.expected_delta_source_ref : option.expected_delta_source_ref,
          asString(option.expected_delta_source_ref)
        )
      ),
      expected_delta_summary: asString(
        matchedRow?.expected_delta_summary,
        asString(
          isWinner ? decision.expected_delta_summary : option.expected_delta_summary,
          asString(option.expected_delta_summary)
        )
      ),
      forecast: forecast
        ? {
            p10: asNullableNumber(forecast.p10),
            p50: asNullableNumber(forecast.p50),
            p90: asNullableNumber(forecast.p90),
            window_days: Number.isFinite(Number(forecast.window_days ?? forecast.windowDays))
              ? Math.round(Number(forecast.window_days ?? forecast.windowDays))
              : 45,
            unit: asString(forecast.unit, "usd_mrr"),
          }
        : null,
    };
  });

  const selectedOption =
    nextOptions.find((option) => normalizeOptionKey(option.summary) === recommendedKey) ||
    nextOptions.find((option) => normalizeOptionKey(option.label) === recommendedKey) ||
    nextOptions.find((option) => normalizeOptionKey(option.id) === recommendedKey) ||
    nextOptions[0] ||
    null;

  const executionOwner = asString(core.execution?.owner || nextPacket.owner);
  const nextActions = asArray(run.next_actions).map((entry) => asString(entry)).filter(Boolean).slice(0, 8);
  const executionSteps =
    asArray(core.execution?.steps).map((entry) => asString(entry)).filter(Boolean).length
      ? asArray(core.execution?.steps).map((entry) => asString(entry)).filter(Boolean).slice(0, 8)
      : nextActions.length
        ? nextActions
        : [buildRecommendationCall(selectedOption?.summary)];

  nextPacket.stage = "decided";
  nextPacket.owner = executionOwner || asString(nextPacket.owner);
  nextPacket.core = {
    ...core,
    options: nextOptions,
    recommendation: {
      option_id: asString(selectedOption?.id || core.recommendation?.option_id),
      option_label: asString(selectedOption?.label || core.recommendation?.option_label),
      call: asString(core.recommendation?.call, buildRecommendationCall(selectedOption?.summary)),
      confidence_pct: toConfidencePct(
        decision.confidence,
        toConfidencePct(core.recommendation?.confidence_pct, 62)
      ),
      expected_delta_usd_45d:
        decision.expected_delta_usd_45d !== undefined && decision.expected_delta_usd_45d !== null
          ? Number(decision.expected_delta_usd_45d)
          : selectedOption?.expected_delta_usd_45d ?? null,
      expected_delta_backed:
        decision.expected_delta_backed === true || selectedOption?.expected_delta_backed === true,
      expected_delta_source: asString(
        decision.expected_delta_source,
        asString(selectedOption?.expected_delta_source)
      ),
      expected_delta_source_ref: asString(
        decision.expected_delta_source_ref,
        asString(selectedOption?.expected_delta_source_ref)
      ),
      expected_delta_summary: asString(
        decision.expected_delta_summary,
        asString(selectedOption?.expected_delta_summary)
      ),
      forecast: asObject(decision.forecast)
        ? {
            p10: asNullableNumber(decision.forecast.p10),
            p50: asNullableNumber(decision.forecast.p50),
            p90: asNullableNumber(decision.forecast.p90),
            window_days: Number.isFinite(Number(decision.forecast.window_days ?? decision.forecast.windowDays))
              ? Math.round(Number(decision.forecast.window_days ?? decision.forecast.windowDays))
              : 45,
            unit: asString(decision.forecast.unit, "usd_mrr"),
          }
        : selectedOption?.forecast || null,
    },
    execution: {
      owner: executionOwner || asString(nextPacket.owner),
      steps: executionSteps,
    },
    counterfactuals: buildCounterfactuals(nextOptions, asString(selectedOption?.id)),
  };

  const existingReview = asObject(nextPacket.review, {});
  nextPacket.review = {
    ...existingReview,
    status: "validated",
    blockers: [],
    missing_fields: [],
  };

  const existingRuntime = asObject(nextPacket.provenance?.runtime, {});
  const existingSources = asArray(nextPacket.provenance?.sources);
  const citationSources = citations
    .map((entry, idx) => {
      const item = asObject(entry);
      const title = asString(item?.title, `citation_${idx + 1}`);
      const url = asString(item?.url);
      if (!title && !url) return null;
      return {
        name: title || url || `citation_${idx + 1}`,
        url,
        fetched_at: nowIso,
      };
    })
    .filter(Boolean);

  nextPacket.provenance = {
    ...(asObject(nextPacket.provenance, {}) || {}),
    runtime: {
      ...existingRuntime,
      provider: asString(existingRuntime.provider, "decidefyi"),
      request_id: asString(runtimeMeta.request_id, asString(existingRuntime.request_id, asString(options.requestId))),
      decided_at: nowIso,
      policy_version: asString(existingRuntime.policy_version, "v1"),
    },
    sources: dedupeSources([...existingSources, ...citationSources]).slice(0, 8),
    attachments: asArray(nextPacket.provenance?.attachments).slice(0, 12),
    generated_by: asString(nextPacket.provenance?.generated_by, "krafthaus/decision-runtime"),
    packet_hash_sha256: "",
  };

  const hashPayload = {
    ...nextPacket,
    provenance: {
      ...nextPacket.provenance,
      packet_hash_sha256: "",
    },
  };
  nextPacket.provenance.packet_hash_sha256 = stableHash(hashPayload);
  return nextPacket;
}

module.exports = {
  mergeDecisionRunIntoPacket,
};
