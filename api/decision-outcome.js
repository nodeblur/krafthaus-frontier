const { json, parseJsonBody, asString } = require("../lib/http");
const {
  getDecisionOutcomeStorageConfig,
  upsertDecisionBrief,
  insertDecisionOutcome,
  deriveCalibrationMetrics,
} = require("../lib/decision-outcome-storage");
const { authorizeAdminRequest } = require("../lib/admin-auth");

function asNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asDateTime(value) {
  const raw = asString(value);
  if (!raw) return "";
  const d = new Date(raw);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toISOString();
}

function normalizeVerdict(value) {
  const verdict = asString(value).toLowerCase();
  if (["ship", "defer", "no_go"].includes(verdict)) return verdict;
  return "";
}

function validatePayload(payload = {}) {
  const errors = [];
  const decisionId = asString(payload.decision_id || payload.decisionId);
  const status = asString(payload.status, "measured").toLowerCase() || "measured";
  const metricActual = asNumber(payload.metric_actual || payload.metricActual, NaN);
  const windowDaysActual = asNumber(payload.window_days_actual || payload.windowDaysActual, NaN);
  const measuredAt = asDateTime(payload.measured_at || payload.measuredAt);
  const sourceRef = asString(payload.source_ref || payload.sourceRef);

  if (!decisionId) errors.push("decision_id is required");
  if (!Number.isFinite(metricActual)) errors.push("metric_actual must be a finite number");
  if (!Number.isFinite(windowDaysActual) || windowDaysActual <= 0) {
    errors.push("window_days_actual must be a positive number");
  }
  if (!measuredAt) errors.push("measured_at must be an ISO datetime");
  if (!sourceRef) errors.push("source_ref is required");

  if (status === "measured") {
    const verdict = normalizeVerdict(payload.verdict);
    const decisionType = asString(payload.decision_type || payload.decisionType);
    const metricName = asString(payload.metric_name || payload.metricName);
    const owner = asString(payload.owner);
    const p10 = asNumber(payload.p10, NaN);
    const p50 = asNumber(payload.p50, NaN);
    const p90 = asNumber(payload.p90, NaN);

    if (!verdict) errors.push("verdict is required for measured outcomes (ship|defer|no_go)");
    if (!decisionType) errors.push("decision_type is required for measured outcomes");
    if (!metricName) errors.push("metric_name is required for measured outcomes");
    if (!owner) errors.push("owner is required for measured outcomes");
    if (!Number.isFinite(p10)) errors.push("p10 is required for measured outcomes");
    if (!Number.isFinite(p50)) errors.push("p50 is required for measured outcomes");
    if (!Number.isFinite(p90)) errors.push("p90 is required for measured outcomes");
    if (Number.isFinite(p10) && Number.isFinite(p50) && Number.isFinite(p90) && !(p10 <= p50 && p50 <= p90)) {
      errors.push("forecast bounds must satisfy p10 <= p50 <= p90");
    }
  }

  return {
    ok: errors.length === 0,
    errors,
  };
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "POST, OPTIONS");
    res.statusCode = 204;
    return res.end();
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const auth = authorizeAdminRequest(req);
  if (!auth.ok) {
    return json(res, auth.status, {
      ok: false,
      error: auth.error,
      code: auth.code,
    });
  }

  const body = parseJsonBody(req, res, { emptyValue: {} });
  if (body == null) return;

  const validation = validatePayload(body);
  if (!validation.ok) {
    return json(res, 400, {
      ok: false,
      error: "Invalid decision outcome payload",
      errors: validation.errors,
    });
  }

  const storageConfig = getDecisionOutcomeStorageConfig();
  if (!storageConfig.configured) {
    return json(res, 503, {
      ok: false,
      error: "Decision outcome storage is not configured.",
      partial: storageConfig.partial,
    });
  }

  const decisionId = asString(body.decision_id || body.decisionId);
  const verdict = normalizeVerdict(body.verdict);
  const metricActual = asNumber(body.metric_actual || body.metricActual, 0);
  const metricUnit = asString(body.metric_unit || body.metricUnit, "usd_mrr");
  const windowDaysActual = Math.max(1, Math.round(asNumber(body.window_days_actual || body.windowDaysActual, 45)));
  const measuredAt = asDateTime(body.measured_at || body.measuredAt);
  const sourceRef = asString(body.source_ref || body.sourceRef);
  const p10 = asNumber(body.p10, 0);
  const p50 = asNumber(body.p50, 0);
  const p90 = asNumber(body.p90, 0);
  const predictionValue = asNumber(body.prediction_value || body.predictionValue, p50);
  const actualOutcome = asNumber(body.actual_outcome || body.actualOutcome, metricActual);
  const forecastError = asNumber(body.forecast_error || body.forecastError, actualOutcome - predictionValue);
  const decisionType = asString(body.decision_type || body.decisionType);
  const loggedAt = asDateTime(body.logged_at || body.loggedAt) || measuredAt;

  const briefUpsert = await upsertDecisionBrief({
    decision_id: decisionId,
    status: asString(body.status, "measured"),
    verdict: verdict || asString(body.verdict, "defer"),
    decision_type: asString(body.decision_type || body.decisionType),
    metric_name: asString(body.metric_name || body.metricName),
    window_days: asNumber(body.window_days || body.windowDays, 45),
    p10,
    p50,
    p90,
    owner: asString(body.owner),
    recommended_option_id: asString(body.recommended_option_id || body.recommendedOptionId),
    decision_margin_points: asNumber(body.decision_margin_points || body.decisionMarginPoints, 0),
    assumptions: Array.isArray(body.assumptions) ? body.assumptions : [],
    uncertainties: Array.isArray(body.uncertainties) ? body.uncertainties : [],
    approved_by: asString(body.approved_by || body.approvedBy),
    approved_at: asString(body.approved_at || body.approvedAt),
  });
  if (!briefUpsert.ok) {
    return json(res, briefUpsert.status || 502, {
      ok: false,
      error: briefUpsert.error || "Unable to upsert decision brief.",
    });
  }

  const outcomeInsert = await insertDecisionOutcome({
    decision_id: decisionId,
    measured_at: measuredAt,
    metric_actual: metricActual,
    metric_unit: metricUnit,
    window_days_actual: windowDaysActual,
    outcome_note: asString(body.outcome_note || body.outcomeNote),
    source_ref: sourceRef,
    entered_by: asString(body.entered_by || body.enteredBy, "api"),
    prediction_value: predictionValue,
    actual_outcome: actualOutcome,
    forecast_error: forecastError,
    decision_type: decisionType,
    logged_at: loggedAt,
    p50,
  });
  if (!outcomeInsert.ok) {
    return json(res, outcomeInsert.status || 502, {
      ok: false,
      error: outcomeInsert.error || "Unable to insert decision outcome.",
    });
  }

  const brief = briefUpsert.brief && typeof briefUpsert.brief === "object" ? briefUpsert.brief : {};
  const metrics = deriveCalibrationMetrics({
    metricActual,
    p10: asNumber(brief.p10, p10),
    p50: asNumber(brief.p50, p50),
    p90: asNumber(brief.p90, p90),
  });

  return json(res, 200, {
    ok: true,
    decision_id: decisionId,
    status: "measured",
    brief,
    outcome: outcomeInsert.outcome || null,
    calibration: metrics,
  });
};
