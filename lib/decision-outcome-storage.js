const { asString } = require("./http");

const VALID_STATUSES = new Set(["draft", "approved", "shipped", "measured", "closed"]);

function stripWrappingQuotes(value) {
  let raw = asString(value).trim();
  while (
    raw.length >= 2 &&
    ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")))
  ) {
    raw = raw.slice(1, -1).trim();
  }
  raw = raw.replace(/(?:\\r|\\n)+$/g, "").trim();
  return raw;
}

function normalizeTableName(value, fallback) {
  const raw = asString(value);
  if (!raw) return { value: fallback, valid: true, raw, source: "default" };
  const cleaned = stripWrappingQuotes(raw);
  const match = cleaned.match(/^(?:"?([a-zA-Z_][a-zA-Z0-9_]*)"?\.)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?$/);
  if (!match) return { value: cleaned, valid: false, raw, source: "env" };
  return { value: asString(match[2]), valid: true, raw, source: "env" };
}

function isMissingTableError(reason = "", tableName = "") {
  const text = asString(reason).toLowerCase();
  if (!text) return false;
  const table = asString(tableName).toLowerCase();
  let parsedCode = "";
  let parsedMessage = "";
  try {
    const parsed = JSON.parse(reason);
    parsedCode = asString(parsed.code).toUpperCase();
    parsedMessage = asString(parsed.message).toLowerCase();
  } catch {
    // ignore
  }
  const corpus = `${text}\n${parsedMessage}`;
  return (
    parsedCode === "PGRST205" ||
    corpus.includes("could not find the table") ||
    (table && corpus.includes(table) && corpus.includes("schema cache"))
  );
}

function isMissingColumnError(reason = "") {
  const text = asString(reason).toLowerCase();
  if (!text) return false;
  let parsedCode = "";
  let parsedMessage = "";
  try {
    const parsed = JSON.parse(reason);
    parsedCode = asString(parsed.code).toUpperCase();
    parsedMessage = asString(parsed.message).toLowerCase();
  } catch {
    // ignore
  }
  const corpus = `${text}\n${parsedMessage}`;
  return (
    parsedCode === "PGRST204" ||
    parsedCode === "42703" ||
    corpus.includes("could not find the") && corpus.includes("column") ||
    corpus.includes("column") && corpus.includes("does not exist")
  );
}

function getDecisionOutcomeStorageConfig() {
  const supabaseUrl = stripWrappingQuotes(asString(process.env.KRAFTHAUS_SUPABASE_URL || process.env.SUPABASE_URL)).replace(
    /\/$/,
    ""
  );
  const serviceRoleKey = stripWrappingQuotes(
    asString(process.env.KRAFTHAUS_SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)
  );
  const briefsTable = normalizeTableName(process.env.KRAFTHAUS_DECISION_BRIEFS_TABLE, "decision_briefs");
  const outcomesTable = normalizeTableName(process.env.KRAFTHAUS_DECISION_OUTCOMES_TABLE, "decision_outcomes");
  const configured = Boolean(supabaseUrl && serviceRoleKey);
  const partial = Boolean(supabaseUrl || serviceRoleKey) && !configured;
  return {
    supabaseUrl,
    serviceRoleKey,
    briefsTable: briefsTable.value,
    outcomesTable: outcomesTable.value,
    briefsTableValid: briefsTable.valid,
    outcomesTableValid: outcomesTable.valid,
    briefsTableRaw: briefsTable.raw,
    outcomesTableRaw: outcomesTable.raw,
    configured,
    partial,
  };
}

function buildHeaders(config, extra = {}) {
  return {
    "Content-Type": "application/json",
    apikey: config.serviceRoleKey,
    Authorization: `Bearer ${config.serviceRoleKey}`,
    ...extra,
  };
}

function asNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function asIsoDateTime(value, fallback = new Date().toISOString()) {
  const d = new Date(asString(value) || fallback);
  if (!Number.isFinite(d.getTime())) return new Date(fallback).toISOString();
  return d.toISOString();
}

function normalizedBriefStatus(value) {
  const status = asString(value).toLowerCase();
  if (VALID_STATUSES.has(status)) return status;
  return "draft";
}

function deriveCalibrationMetrics({ metricActual = 0, p10 = 0, p50 = 0, p90 = 0 }) {
  const actual = asNumber(metricActual, 0);
  const mid = asNumber(p50, 0);
  const lo = asNumber(p10, 0);
  const hi = asNumber(p90, 0);
  const forecastError = actual - mid;
  const denom = Math.max(1, Math.abs(mid));
  const sign = (v) => (v > 0 ? 1 : v < 0 ? -1 : 0);
  return {
    forecast_error_abs: Number(Math.abs(forecastError).toFixed(2)),
    forecast_error_pct: Number((forecastError / denom).toFixed(6)),
    range_hit: actual >= lo && actual <= hi,
    direction_hit: sign(actual) === sign(mid),
  };
}

async function upsertDecisionBrief(briefInput = {}) {
  const config = getDecisionOutcomeStorageConfig();
  if (!config.configured) {
    return { ok: true, configured: false, partial: config.partial };
  }
  if (!config.briefsTableValid) {
    return { ok: false, configured: true, status: 503, error: "Decision brief storage table is misconfigured." };
  }

  const decisionId = asString(briefInput.decision_id || briefInput.decisionId);
  if (!decisionId) {
    return { ok: false, configured: true, status: 400, error: "Missing decision_id" };
  }

  const row = {
    decision_id: decisionId,
    updated_at: asIsoDateTime(briefInput.updated_at || briefInput.updatedAt),
    status: normalizedBriefStatus(briefInput.status),
    verdict: asString(briefInput.verdict).toLowerCase() || "defer",
    decision_type: asString(briefInput.decision_type || briefInput.decisionType),
    metric_name: asString(briefInput.metric_name || briefInput.metricName),
    window_days: Math.max(1, Math.round(asNumber(briefInput.window_days || briefInput.windowDays, 45))),
    p10: asNumber(briefInput.p10, 0),
    p50: asNumber(briefInput.p50, 0),
    p90: asNumber(briefInput.p90, 0),
    owner: asString(briefInput.owner),
    recommended_option_id: asString(briefInput.recommended_option_id || briefInput.recommendedOptionId),
    decision_margin_points: asNumber(briefInput.decision_margin_points || briefInput.decisionMarginPoints, 0),
    assumptions: asArray(briefInput.assumptions),
    uncertainties: asArray(briefInput.uncertainties),
    approved_by: asString(briefInput.approved_by || briefInput.approvedBy),
    approved_at: asString(briefInput.approved_at || briefInput.approvedAt)
      ? asIsoDateTime(briefInput.approved_at || briefInput.approvedAt)
      : null,
  };

  try {
    const upsertUrl = `${config.supabaseUrl}/rest/v1/${config.briefsTable}?on_conflict=decision_id`;
    const response = await fetch(upsertUrl, {
      method: "POST",
      headers: buildHeaders(config, {
        Prefer: "resolution=merge-duplicates,return=representation",
      }),
      body: JSON.stringify([row]),
    });
    if (!response.ok) {
      const reason = await response.text();
      if (isMissingTableError(reason, config.briefsTable)) {
        return {
          ok: false,
          configured: true,
          status: 503,
          missingTable: true,
          error: "Decision brief table is missing. Apply latest supabase.sql migration.",
        };
      }
      return {
        ok: false,
        configured: true,
        status: response.status,
        error: "Unable to upsert decision brief.",
      };
    }
    const rows = await response.json().catch(() => []);
    return { ok: true, configured: true, brief: Array.isArray(rows) ? rows[0] || row : row };
  } catch (error) {
    return {
      ok: false,
      configured: true,
      status: 502,
      error: asString(error?.message, "Unable to upsert decision brief."),
    };
  }
}

async function insertDecisionOutcome(input = {}) {
  const config = getDecisionOutcomeStorageConfig();
  if (!config.configured) {
    return { ok: true, configured: false, partial: config.partial };
  }
  if (!config.outcomesTableValid) {
    return { ok: false, configured: true, status: 503, error: "Decision outcome storage table is misconfigured." };
  }

  const decisionId = asString(input.decision_id || input.decisionId);
  if (!decisionId) {
    return { ok: false, configured: true, status: 400, error: "Missing decision_id" };
  }

  const baseRow = {
    decision_id: decisionId,
    measured_at: asIsoDateTime(input.measured_at || input.measuredAt),
    metric_actual: asNumber(input.metric_actual || input.metricActual, 0),
    metric_unit: asString(input.metric_unit || input.metricUnit || "usd_mrr"),
    window_days_actual: Math.max(1, Math.round(asNumber(input.window_days_actual || input.windowDaysActual, 45))),
    outcome_note: asString(input.outcome_note || input.outcomeNote),
    source_ref: asString(input.source_ref || input.sourceRef),
    entered_by: asString(input.entered_by || input.enteredBy || "system"),
  };
  const row = {
    ...baseRow,
    prediction_value: asNumber(input.prediction_value || input.predictionValue, asNumber(input.p50, 0)),
    actual_outcome: asNumber(input.actual_outcome || input.actualOutcome, asNumber(input.metric_actual || input.metricActual, 0)),
    forecast_error: asNumber(
      input.forecast_error || input.forecastError,
      asNumber(input.metric_actual || input.metricActual, 0) - asNumber(input.p50, 0)
    ),
    decision_type: asString(input.decision_type || input.decisionType),
    logged_at: asIsoDateTime(input.logged_at || input.loggedAt || input.measured_at || input.measuredAt),
  };

  async function insertRow(payloadRow) {
    const insertUrl = `${config.supabaseUrl}/rest/v1/${config.outcomesTable}`;
    const response = await fetch(insertUrl, {
      method: "POST",
      headers: buildHeaders(config, {
        Prefer: "return=representation",
      }),
      body: JSON.stringify([payloadRow]),
    });
    return response;
  }

  try {
    let response = await insertRow(row);
    if (!response.ok) {
      let reason = await response.text();
      if (isMissingColumnError(reason)) {
        response = await insertRow(baseRow);
        reason = response.ok ? "" : await response.text();
      }
      if (response.ok) {
        const rows = await response.json().catch(() => []);
        return { ok: true, configured: true, outcome: Array.isArray(rows) ? rows[0] || baseRow : baseRow };
      }
      if (isMissingTableError(reason, config.outcomesTable)) {
        return {
          ok: false,
          configured: true,
          status: 503,
          missingTable: true,
          error: "Decision outcome table is missing. Apply latest supabase.sql migration.",
        };
      }
      return {
        ok: false,
        configured: true,
        status: response.status,
        error: "Unable to insert decision outcome.",
      };
    }
    const rows = await response.json().catch(() => []);
    return { ok: true, configured: true, outcome: Array.isArray(rows) ? rows[0] || row : row };
  } catch (error) {
    return {
      ok: false,
      configured: true,
      status: 502,
      error: asString(error?.message, "Unable to insert decision outcome."),
    };
  }
}

module.exports = {
  getDecisionOutcomeStorageConfig,
  upsertDecisionBrief,
  insertDecisionOutcome,
  deriveCalibrationMetrics,
};
