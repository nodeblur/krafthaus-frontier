const { json, asString, parseJsonBody } = require("../lib/http");
const {
  SIGNAL_COMPONENT_KEYS,
  normalizePacketForValidation,
  getSignalQuality,
} = require("../lib/packet-schema");

const PACK_TYPES = new Set(["pricing_anchor", "offer_mix", "feature_priority"]);
const RISK_TIERS = new Set(["low", "medium", "high"]);
const DECISION_MODES = new Set(["single_winner_yes_no"]);
const PACKET_V2_CLASSIFICATIONS = new Set(["pricing", "roadmap", "gtm", "operations", "generic"]);
const PACKET_V2_CONSTRAINT_STATUSES = new Set(["pass", "warn", "fail"]);
const PACKET_V2_SCHEMA_VERSIONS = new Set(["2.0.0", "2.1.0"]);
const PACKET_V2_STAGES = new Set(["draft", "review_required", "run_ready", "decided", "delivered"]);
const DECISION_STATES = new Set([
  "draft",
  "collecting_evidence",
  "gate_ready",
  "runtime_decided",
  "actioned",
  "outcome_scored",
  "calibrated",
]);
const VERDICTS = new Set(["yes", "no"]);
const OUTCOME_CLASSES = new Set([
  "SUCCESS",
  "PARTIAL_SUCCESS",
  "NEUTRAL",
  "FAILURE",
  "REVERSED",
  "NOT_ACTIONED",
  "OVERRIDDEN_SUCCESS",
  "OVERRIDDEN_FAILURE",
]);
const REASON_CODES = new Set([
  "EVIDENCE_LOW_VOLUME",
  "EVIDENCE_LOW_SEPARATION",
  "EVIDENCE_SEGMENT_CONFLICT",
  "EVIDENCE_STALE",
  "CONSTRAINT_MARGIN_FLOOR",
  "CONSTRAINT_SUPPORT_LOAD",
  "CONSTRAINT_DELIVERY_CAPACITY",
  "CONSTRAINT_REGULATORY",
  "STRATEGIC_OVERRIDE",
  "RUNTIME_CONFLICT",
  "INTEGRATION_DATA_ERROR",
  "POST_LAUNCH_REGRET",
]);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isIsoDate(value) {
  return DATE_RE.test(asString(value));
}

function isIsoDateTime(value) {
  const raw = asString(value);
  if (!raw) return false;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed);
}

function computeLeadMargin(votesByOption) {
  const votes = Object.values(votesByOption)
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value >= 0)
    .sort((a, b) => b - a);

  if (votes.length < 2) return 0;
  const total = votes.reduce((sum, value) => sum + value, 0);
  if (!total) return 0;
  return ((votes[0] - votes[1]) / total) * 100;
}

function evaluateGate(evidence, gates) {
  const failures = [];

  if (evidence.votes_total < gates.min_votes_total) {
    failures.push({ key: "min_votes_total", actual: evidence.votes_total, required: gates.min_votes_total });
  }
  if (evidence.lead_margin_pp < gates.min_lead_margin_pp) {
    failures.push({ key: "min_lead_margin_pp", actual: evidence.lead_margin_pp, required: gates.min_lead_margin_pp });
  }
  if (evidence.segment_consistency_ratio < gates.min_segment_consistency_ratio) {
    failures.push({
      key: "min_segment_consistency_ratio",
      actual: evidence.segment_consistency_ratio,
      required: gates.min_segment_consistency_ratio,
    });
  }
  if (evidence.freshness_hours > gates.max_freshness_hours) {
    failures.push({ key: "max_freshness_hours", actual: evidence.freshness_hours, required: gates.max_freshness_hours });
  }

  return {
    passed: failures.length === 0,
    failures,
  };
}

function evaluateHardConstraints(packet) {
  const constraints = asObject(packet.constraints) || {};
  const failures = [];

  if (
    isFiniteNumber(constraints.expected_gross_margin_pct) &&
    isFiniteNumber(constraints.gross_margin_floor_pct) &&
    constraints.expected_gross_margin_pct < constraints.gross_margin_floor_pct
  ) {
    failures.push({
      key: "gross_margin_floor_pct",
      actual: constraints.expected_gross_margin_pct,
      required: constraints.gross_margin_floor_pct,
    });
  }

  if (
    isFiniteNumber(constraints.estimated_support_load_delta_pp) &&
    isFiniteNumber(constraints.support_load_cap_pp) &&
    constraints.estimated_support_load_delta_pp > constraints.support_load_cap_pp
  ) {
    failures.push({
      key: "support_load_cap_pp",
      actual: constraints.estimated_support_load_delta_pp,
      required: constraints.support_load_cap_pp,
    });
  }

  if (
    isFiniteNumber(constraints.dev_weeks_estimate) &&
    isFiniteNumber(constraints.dev_weeks_cap) &&
    constraints.dev_weeks_estimate > constraints.dev_weeks_cap
  ) {
    failures.push({
      key: "dev_weeks_cap",
      actual: constraints.dev_weeks_estimate,
      required: constraints.dev_weeks_cap,
    });
  }

  return {
    passed: failures.length === 0,
    failures,
  };
}

function validatePacketV1(packet) {
  const errors = [];

  if (!asObject(packet)) {
    errors.push({ path: "packet", message: "Packet body must be an object" });
    return { errors, gate: null, hardConstraints: null };
  }

  if (!asString(packet.packet_id)) {
    errors.push({ path: "packet_id", message: "packet_id is required" });
  }

  if (asString(packet.schema_version) !== "1.0.0") {
    errors.push({ path: "schema_version", message: "schema_version must be 1.0.0" });
  }

  if (!isIsoDateTime(packet.created_at)) {
    errors.push({ path: "created_at", message: "created_at must be ISO datetime" });
  }

  if (!PACK_TYPES.has(asString(packet.pack_type))) {
    errors.push({ path: "pack_type", message: "pack_type must be one of pricing_anchor, offer_mix, feature_priority" });
  }

  if (!RISK_TIERS.has(asString(packet.risk_tier))) {
    errors.push({ path: "risk_tier", message: "risk_tier must be low, medium, or high" });
  }

  if (!asString(packet.owner_team)) {
    errors.push({ path: "owner_team", message: "owner_team is required" });
  }

  if (!asString(packet.operator_id)) {
    errors.push({ path: "operator_id", message: "operator_id is required" });
  }

  if (!asString(packet.question)) {
    errors.push({ path: "question", message: "question is required" });
  }

  if (!DECISION_MODES.has(asString(packet.decision_mode))) {
    errors.push({ path: "decision_mode", message: "decision_mode must be single_winner_yes_no" });
  }

  if (!isIsoDate(packet.decision_deadline)) {
    errors.push({ path: "decision_deadline", message: "decision_deadline must be YYYY-MM-DD" });
  }

  const options = Array.isArray(packet.options) ? packet.options : null;
  if (!options || options.length < 2 || options.length > 5) {
    errors.push({ path: "options", message: "options must contain 2 to 5 entries" });
  }

  const optionIds = new Set();
  if (options) {
    options.forEach((option, idx) => {
      const raw = asObject(option);
      const id = asString(raw?.id);
      const label = asString(raw?.label);
      if (!id) {
        errors.push({ path: `options[${idx}].id`, message: "id is required" });
      }
      if (!label) {
        errors.push({ path: `options[${idx}].label`, message: "label is required" });
      }
      if (id && optionIds.has(id)) {
        errors.push({ path: `options[${idx}].id`, message: "id must be unique" });
      }
      if (id) optionIds.add(id);
    });
  }

  const evidence = asObject(packet.evidence);
  if (!evidence) {
    errors.push({ path: "evidence", message: "evidence object is required" });
  }

  const signalQuality = asObject(getSignalQuality(packet));

  const gates = asObject(packet.gates);
  if (!gates) {
    errors.push({ path: "gates", message: "gates object is required" });
  }

  const decision = asObject(packet.decision);
  if (!decision) {
    errors.push({ path: "decision", message: "decision object is required" });
  }

  const runtime = asObject(packet.runtime);
  if (!runtime) {
    errors.push({ path: "runtime", message: "runtime object is required" });
  }

  const execution = asObject(packet.execution);
  if (!execution) {
    errors.push({ path: "execution", message: "execution object is required" });
  }

  const outcome = asObject(packet.outcome);
  if (!outcome) {
    errors.push({ path: "outcome", message: "outcome object is required" });
  }

  let gateResult = null;
  if (evidence) {
    if (!Number.isInteger(evidence.votes_total) || evidence.votes_total < 0) {
      errors.push({ path: "evidence.votes_total", message: "votes_total must be a non-negative integer" });
    }

    if (!isFiniteNumber(evidence.lead_margin_pp) || evidence.lead_margin_pp < 0 || evidence.lead_margin_pp > 100) {
      errors.push({ path: "evidence.lead_margin_pp", message: "lead_margin_pp must be a number between 0 and 100" });
    }

    if (!Number.isInteger(evidence.segment_count) || evidence.segment_count < 1) {
      errors.push({ path: "evidence.segment_count", message: "segment_count must be a positive integer" });
    }

    if (
      !isFiniteNumber(evidence.segment_consistency_ratio) ||
      evidence.segment_consistency_ratio < 0 ||
      evidence.segment_consistency_ratio > 1
    ) {
      errors.push({
        path: "evidence.segment_consistency_ratio",
        message: "segment_consistency_ratio must be between 0 and 1",
      });
    }

    if (!isFiniteNumber(evidence.freshness_hours) || evidence.freshness_hours < 0) {
      errors.push({ path: "evidence.freshness_hours", message: "freshness_hours must be a non-negative number" });
    }

    const votesByOption = asObject(evidence.votes_by_option);
    if (!votesByOption) {
      errors.push({ path: "evidence.votes_by_option", message: "votes_by_option must be an object" });
    } else {
      const entries = Object.entries(votesByOption);
      if (!entries.length) {
        errors.push({ path: "evidence.votes_by_option", message: "votes_by_option cannot be empty" });
      }

      let voteSum = 0;
      entries.forEach(([optionId, votes]) => {
        if (!optionIds.has(optionId)) {
          errors.push({ path: `evidence.votes_by_option.${optionId}`, message: "option id not found in options" });
        }
        if (!Number.isInteger(votes) || votes < 0) {
          errors.push({ path: `evidence.votes_by_option.${optionId}`, message: "vote count must be a non-negative integer" });
        } else {
          voteSum += votes;
        }
      });

      if (Number.isInteger(evidence.votes_total) && voteSum !== evidence.votes_total) {
        errors.push({
          path: "evidence.votes_total",
          message: `votes_total (${evidence.votes_total}) must equal sum(votes_by_option) (${voteSum})`,
        });
      }

      if (isFiniteNumber(evidence.lead_margin_pp)) {
        const computedMargin = computeLeadMargin(votesByOption);
        if (Math.abs(computedMargin - evidence.lead_margin_pp) > 0.1) {
          errors.push({
            path: "evidence.lead_margin_pp",
            message: `lead_margin_pp (${evidence.lead_margin_pp}) does not match computed margin (${computedMargin.toFixed(1)})`,
          });
        }
      }
    }
  }

  if (gates) {
    if (!Number.isInteger(gates.min_votes_total) || gates.min_votes_total < 1) {
      errors.push({ path: "gates.min_votes_total", message: "min_votes_total must be a positive integer" });
    }
    if (!isFiniteNumber(gates.min_lead_margin_pp) || gates.min_lead_margin_pp < 0 || gates.min_lead_margin_pp > 100) {
      errors.push({ path: "gates.min_lead_margin_pp", message: "min_lead_margin_pp must be between 0 and 100" });
    }
    if (
      !isFiniteNumber(gates.min_segment_consistency_ratio) ||
      gates.min_segment_consistency_ratio < 0 ||
      gates.min_segment_consistency_ratio > 1
    ) {
      errors.push({
        path: "gates.min_segment_consistency_ratio",
        message: "min_segment_consistency_ratio must be between 0 and 1",
      });
    }
    if (!isFiniteNumber(gates.max_freshness_hours) || gates.max_freshness_hours <= 0) {
      errors.push({ path: "gates.max_freshness_hours", message: "max_freshness_hours must be > 0" });
    }
  }

  if (signalQuality) {
    if (!isFiniteNumber(signalQuality.score) || signalQuality.score < 0 || signalQuality.score > 1) {
      errors.push({ path: "signal_quality.score", message: "signal_quality.score must be between 0 and 1" });
    }

    const components = asObject(signalQuality.components);
    if (!components) {
      errors.push({ path: "signal_quality.components", message: "signal_quality.components must be an object" });
    } else {
      const values = [];
      SIGNAL_COMPONENT_KEYS.forEach((key) => {
        const value = components[key];
        if (!isFiniteNumber(value) || value < 0 || value > 1) {
          errors.push({
            path: `signal_quality.components.${key}`,
            message: `${key} must be a number between 0 and 1`,
          });
          return;
        }
        values.push(value);
      });

      if (values.length === SIGNAL_COMPONENT_KEYS.length && isFiniteNumber(signalQuality.score)) {
        const avg = values.reduce((sum, value) => sum + value, 0) / values.length;
        if (Math.abs(avg - signalQuality.score) > 0.08) {
          errors.push({
            path: "signal_quality.score",
            message: `signal_quality.score (${signalQuality.score}) must align with component average (${avg.toFixed(2)})`,
          });
        }
      }
    }

    if (signalQuality.method_version != null && !asString(signalQuality.method_version)) {
      errors.push({ path: "signal_quality.method_version", message: "method_version must be a non-empty string" });
    }

    if (signalQuality.evaluated_at != null && !isIsoDateTime(signalQuality.evaluated_at)) {
      errors.push({ path: "signal_quality.evaluated_at", message: "evaluated_at must be ISO datetime" });
    }
  }

  if (decision) {
    if (!asString(decision.candidate_option_id)) {
      errors.push({ path: "decision.candidate_option_id", message: "candidate_option_id is required" });
    } else if (!optionIds.has(asString(decision.candidate_option_id))) {
      errors.push({ path: "decision.candidate_option_id", message: "candidate_option_id must match one of options[].id" });
    }

    if (typeof decision.gate_passed !== "boolean") {
      errors.push({ path: "decision.gate_passed", message: "gate_passed must be a boolean" });
    }

    if (!DECISION_STATES.has(asString(decision.state))) {
      errors.push({ path: "decision.state", message: "state is invalid" });
    }
  }

  if (runtime) {
    if (asString(runtime.provider) !== "decidefyi") {
      errors.push({ path: "runtime.provider", message: "runtime.provider must be decidefyi" });
    }

    const request = asObject(runtime.request);
    if (!request) {
      errors.push({ path: "runtime.request", message: "runtime.request is required" });
    } else {
      if (!asString(request.question)) {
        errors.push({ path: "runtime.request.question", message: "runtime.request.question is required" });
      }
      if (asString(request.mode) !== "single") {
        errors.push({ path: "runtime.request.mode", message: "runtime.request.mode must be single" });
      }
      if (!asObject(request.context)) {
        errors.push({ path: "runtime.request.context", message: "runtime.request.context must be an object" });
      }
    }

    const response = asObject(runtime.response);
    if (response) {
      if (!VERDICTS.has(asString(response.verdict))) {
        errors.push({ path: "runtime.response.verdict", message: "runtime.response.verdict must be yes or no" });
      }
      if (!asString(response.request_id)) {
        errors.push({ path: "runtime.response.request_id", message: "runtime.response.request_id is required" });
      }
      if (!isIsoDateTime(response.decided_at)) {
        errors.push({ path: "runtime.response.decided_at", message: "runtime.response.decided_at must be ISO datetime" });
      }
    }
  }

  if (execution) {
    const executionStatus = asString(execution.status);
    if (!["pending", "actioned", "failed"].includes(executionStatus)) {
      errors.push({ path: "execution.status", message: "execution.status must be pending, actioned, or failed" });
    }
    if (execution.actioned_at != null && !isIsoDateTime(execution.actioned_at)) {
      errors.push({ path: "execution.actioned_at", message: "execution.actioned_at must be ISO datetime" });
    }
  }

  if (outcome) {
    const outcomeStatus = asString(outcome.status);
    if (!["open", "closed"].includes(outcomeStatus)) {
      errors.push({ path: "outcome.status", message: "outcome.status must be open or closed" });
    }

    if (outcome.outcome_class != null && !OUTCOME_CLASSES.has(asString(outcome.outcome_class))) {
      errors.push({ path: "outcome.outcome_class", message: "outcome_class is invalid" });
    }

    if (typeof outcome.was_overridden !== "boolean") {
      errors.push({ path: "outcome.was_overridden", message: "was_overridden must be boolean" });
    }

    if (typeof outcome.reversed !== "boolean") {
      errors.push({ path: "outcome.reversed", message: "reversed must be boolean" });
    }

    if (outcome.was_overridden) {
      if (!REASON_CODES.has(asString(outcome.override_reason_code))) {
        errors.push({
          path: "outcome.override_reason_code",
          message: "override_reason_code is required and must be a valid reason code when was_overridden=true",
        });
      }
    }

    if (outcome.reversed) {
      if (!REASON_CODES.has(asString(outcome.reversal_reason_code))) {
        errors.push({
          path: "outcome.reversal_reason_code",
          message: "reversal_reason_code is required and must be a valid reason code when reversed=true",
        });
      }
    }

    if (outcomeStatus === "closed") {
      const missingClosedFields = [];
      if (!OUTCOME_CLASSES.has(asString(outcome.outcome_class))) missingClosedFields.push("outcome_class");
      if (!asString(outcome.primary_kpi_name)) missingClosedFields.push("primary_kpi_name");
      if (!isFiniteNumber(outcome.primary_kpi_baseline)) missingClosedFields.push("primary_kpi_baseline");
      if (!isFiniteNumber(outcome.primary_kpi_observed)) missingClosedFields.push("primary_kpi_observed");
      if (!Number.isInteger(outcome.evaluation_window_days) || outcome.evaluation_window_days < 1) {
        missingClosedFields.push("evaluation_window_days");
      }
      if (!isIsoDateTime(outcome.closed_at)) missingClosedFields.push("closed_at");

      if (missingClosedFields.length) {
        errors.push({
          path: "outcome",
          message: `closed outcomes require fields: ${missingClosedFields.join(", ")}`,
        });
      }
    }
  }

  if (!errors.length && evidence && gates && decision) {
    gateResult = evaluateGate(evidence, gates);
    if (decision.gate_passed !== gateResult.passed) {
      errors.push({
        path: "decision.gate_passed",
        message: `gate_passed (${decision.gate_passed}) must equal evaluated gate (${gateResult.passed})`,
      });
    }
  }

  const hardConstraints = evaluateHardConstraints(packet);
  if (!hardConstraints.passed) {
    hardConstraints.failures.forEach((failure) => {
      errors.push({
        path: `constraints.${failure.key}`,
        message: `${failure.key} failed (actual=${failure.actual}, required=${failure.required})`,
      });
    });
  }

  return { errors, gate: gateResult, hardConstraints };
}

function evaluateHardConstraintsV2(packet) {
  const core = asObject(packet?.core) || {};
  const constraints = Array.isArray(core.constraints) ? core.constraints : [];
  const failures = constraints
    .map((entry, idx) => {
      const raw = asObject(entry) || {};
      const status = asString(raw.status, "pass").toLowerCase();
      if (status !== "fail") return null;
      return {
        key: `constraint_${idx + 1}`,
        actual: status,
        required: "pass|warn",
        detail: asString(raw.text),
      };
    })
    .filter(Boolean);

  return {
    passed: failures.length === 0,
    failures,
  };
}

function collectReviewWarnings(packet) {
  const warnings = Array.isArray(packet?.review?.warnings) ? packet.review.warnings : [];
  return warnings.map((entry) => asString(entry)).filter(Boolean).slice(0, 20);
}

function validatePacketV2ByStage(packet, requestedStage = "") {
  const errors = [];
  const warnings = [];

  if (!asObject(packet)) {
    errors.push({ path: "packet", message: "Packet body must be an object" });
    return { errors, warnings, gate: null, hardConstraints: null, stage: "" };
  }

  const stage = asString(requestedStage || packet.stage || (asString(packet.schema_version) === "2.0.0" ? "decided" : ""));

  if (!asString(packet.packet_id)) {
    errors.push({ path: "packet_id", message: "packet_id is required" });
  }
  if (!PACKET_V2_SCHEMA_VERSIONS.has(asString(packet.schema_version))) {
    errors.push({ path: "schema_version", message: "schema_version must be 2.0.0 or 2.1.0" });
  }
  if (!isIsoDateTime(packet.created_at)) {
    errors.push({ path: "created_at", message: "created_at must be ISO datetime" });
  }
  if (!PACKET_V2_STAGES.has(stage)) {
    errors.push({
      path: "stage",
      message: "stage must be draft, review_required, run_ready, decided, or delivered",
    });
  }
  if (!asString(packet.decision_type)) {
    errors.push({ path: "decision_type", message: "decision_type is required" });
  }
  if (!PACKET_V2_CLASSIFICATIONS.has(asString(packet.classification))) {
    errors.push({
      path: "classification",
      message: "classification must be pricing, roadmap, gtm, operations, or generic",
    });
  }
  if (!asString(packet.company)) {
    errors.push({ path: "company", message: "company is required" });
  }
  const core = asObject(packet.core);
  if (!core) {
    errors.push({ path: "core", message: "core object is required" });
  }

  const optionIds = new Set();
  const options = Array.isArray(core?.options) ? core.options : null;
  const minimumOptionCount = stage === "draft" || stage === "review_required" ? 1 : 2;
  if (!options || options.length < minimumOptionCount || options.length > 6) {
    errors.push({
      path: "core.options",
      message: `core.options must contain ${minimumOptionCount} to 6 entries`,
    });
  } else {
    options.forEach((entry, idx) => {
      const option = asObject(entry) || {};
      const id = asString(option.id);
      if (!id) {
        errors.push({ path: `core.options[${idx}].id`, message: "id is required" });
      } else if (optionIds.has(id)) {
        errors.push({ path: `core.options[${idx}].id`, message: "id must be unique" });
      } else {
        optionIds.add(id);
      }
      if (!asString(option.label)) {
        errors.push({ path: `core.options[${idx}].label`, message: "label is required" });
      }
      if (!asString(option.summary)) {
        errors.push({ path: `core.options[${idx}].summary`, message: "summary is required" });
      }
      if (
        option.confidence_pct != null &&
        (!isFiniteNumber(option.confidence_pct) || option.confidence_pct < 0 || option.confidence_pct > 100)
      ) {
        errors.push({
          path: `core.options[${idx}].confidence_pct`,
          message: "confidence_pct must be between 0 and 100 when provided",
        });
      }
    });
  }

  if (!asString(core?.question)) {
    errors.push({ path: "core.question", message: "core.question is required" });
  }

  const recommendation = asObject(core?.recommendation);
  const recommendationRequired = stage === "decided" || stage === "delivered";
  if (recommendationRequired && !recommendation) {
    errors.push({ path: "core.recommendation", message: "core.recommendation object is required" });
  } else if (recommendation) {
    const selectedId = asString(recommendation.option_id);
    if (!selectedId) {
      errors.push({ path: "core.recommendation.option_id", message: "option_id is required" });
    } else if (optionIds.size && !optionIds.has(selectedId)) {
      errors.push({
        path: "core.recommendation.option_id",
        message: "option_id must match one of core.options[].id",
      });
    }
    if (!asString(recommendation.call)) {
      errors.push({ path: "core.recommendation.call", message: "call is required" });
    }
    if (
      !isFiniteNumber(recommendation.confidence_pct) ||
      recommendation.confidence_pct < 0 ||
      recommendation.confidence_pct > 100
    ) {
      errors.push({
        path: "core.recommendation.confidence_pct",
        message: "confidence_pct must be a number between 0 and 100",
      });
    }
    const deltaBacked = recommendation.expected_delta_backed === true;
    if (deltaBacked && !isFiniteNumber(recommendation.expected_delta_usd_45d)) {
      errors.push({
        path: "core.recommendation.expected_delta_usd_45d",
        message: "expected_delta_usd_45d must be numeric when expected_delta_backed is true",
      });
    }
  }

  const constraints = Array.isArray(core?.constraints) ? core.constraints : [];
  if (["run_ready", "decided", "delivered"].includes(stage) && !constraints.length) {
    errors.push({ path: "core.constraints", message: "at least one constraint is required" });
  }
  constraints.forEach((entry, idx) => {
    const constraint = asObject(entry) || {};
    if (!asString(constraint.text)) {
      errors.push({ path: `core.constraints[${idx}].text`, message: "text is required" });
    }
    const status = asString(constraint.status, "pass").toLowerCase();
    if (!PACKET_V2_CONSTRAINT_STATUSES.has(status)) {
      errors.push({
        path: `core.constraints[${idx}].status`,
        message: "status must be pass, warn, or fail",
      });
    }
  });

  const measurement = asObject(core?.measurement);
  if (!measurement) {
    errors.push({ path: "core.measurement", message: "core.measurement object is required" });
  } else {
    if (!asString(measurement.metric_name)) {
      errors.push({ path: "core.measurement.metric_name", message: "metric_name is required" });
    }
  }

  const execution = asObject(core?.execution);
  if (!execution) {
    errors.push({ path: "core.execution", message: "core.execution object is required" });
  } else {
    if ((stage === "decided" || stage === "delivered") && (!Array.isArray(execution.steps) || !execution.steps.length)) {
      errors.push({ path: "core.execution.steps", message: "steps must contain at least one action" });
    }
  }

  const moduleInfo = asObject(packet.module);
  if (!moduleInfo) {
    errors.push({ path: "module", message: "module object is required" });
  } else {
    if (!PACKET_V2_CLASSIFICATIONS.has(asString(moduleInfo.kind))) {
      errors.push({ path: "module.kind", message: "module.kind must match supported classifications" });
    }
    if (!asObject(moduleInfo.fields)) {
      errors.push({ path: "module.fields", message: "module.fields must be an object" });
    }
  }

  const provenance = asObject(packet.provenance);
  if (!provenance) {
    errors.push({ path: "provenance", message: "provenance object is required" });
  }
  const runtime = asObject(provenance?.runtime);
  if (!runtime) {
    errors.push({ path: "provenance.runtime", message: "provenance.runtime object is required" });
  } else {
    if (asString(runtime.provider) !== "decidefyi") {
      errors.push({ path: "provenance.runtime.provider", message: "runtime.provider must be decidefyi" });
    }
    if (!asString(runtime.request_id)) {
      errors.push({ path: "provenance.runtime.request_id", message: "request_id is required" });
    }
    if (!isIsoDateTime(runtime.decided_at)) {
      errors.push({ path: "provenance.runtime.decided_at", message: "decided_at must be ISO datetime" });
    }
  }
  if (!asString(provenance?.packet_hash_sha256)) {
    errors.push({ path: "provenance.packet_hash_sha256", message: "packet_hash_sha256 is required" });
  }

  const hardConstraints = evaluateHardConstraintsV2(packet);
  const gate = {
    passed:
      hardConstraints.passed &&
      !errors.length &&
      (recommendationRequired ? Boolean(recommendation && asString(recommendation.option_id)) : true),
    failures: hardConstraints.failures.slice(0, 12),
  };

  warnings.push(...collectReviewWarnings(packet));
  return { errors, warnings, gate, hardConstraints, stage };
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Allow", "POST, OPTIONS");
    return res.end();
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const body = parseJsonBody(req, res);
  if (body == null) return;

  const packetInput = body.packet && typeof body.packet === "object" ? body.packet : body;
  const packet = normalizePacketForValidation(packetInput);
  const schemaVersion = asString(packet?.schema_version);
  const isV2 = PACKET_V2_SCHEMA_VERSIONS.has(schemaVersion);
  const stage = asString(body.stage || packet?.stage);
  const { errors, warnings, gate, hardConstraints, stage: resolvedStage } = isV2
    ? validatePacketV2ByStage(packet, stage)
    : validatePacketV1(packet);
  const signalQuality = getSignalQuality(packet);
  const review = isV2
    ? {
        status: errors.length ? "blocked" : resolvedStage === "run_ready" ? "validated" : "review_required",
        blockers: errors.map((entry) => asString(entry.message)).filter(Boolean),
        warnings: Array.isArray(warnings) ? warnings : [],
        missing_fields: errors.map((entry) => asString(entry.path)).filter(Boolean),
      }
    : null;

  if (errors.length) {
    return json(res, 422, {
      ok: false,
      valid: false,
      packet_id: asString(packet?.packet_id) || null,
      schema_version: schemaVersion || null,
      stage: resolvedStage || null,
      gate,
      hardConstraints,
      review,
      error_count: errors.length,
      errors,
    });
  }

  return json(res, 200, {
    ok: true,
    valid: true,
    packet_id: packet.packet_id,
    schema_version: packet.schema_version,
    stage: resolvedStage || null,
    gate,
    hardConstraints,
    review,
    summary: {
      pack_type: isV2 ? packet.classification : packet.pack_type,
      risk_tier: isV2
        ? null
        : packet.risk_tier,
      candidate_option_id: isV2
        ? asString(packet?.core?.recommendation?.option_id)
        : packet.decision.candidate_option_id,
      signal_quality_score: isFiniteNumber(signalQuality?.score) ? signalQuality.score : null,
      runtime_target: isV2 ? asString(packet?.provenance?.runtime?.provider, "decidefyi") : "decidefyi",
      decision_type: isV2 ? asString(packet?.decision_type) : null,
    },
  });
};

module.exports.validatePacketV2ByStage = validatePacketV2ByStage;
