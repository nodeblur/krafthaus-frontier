const { asString } = require("../http");
const { makeReportId } = require("../id-format");
const {
  MAX_COMPANY_LEN,
  MAX_EMAIL_LEN,
  MAX_DECISION_TYPE_LEN,
  MAX_SOURCE_LEN,
  MAX_NOTES_LEN,
  MAX_OPTION_READINESS_LEN,
  MIN_NOTES_LEN,
  MIN_KPI_BRIEF_COUNT,
  MAX_KPI_BRIEF_COUNT,
  allowedDecisionTypes,
  allowedOptionReadiness,
} = require("./constants");

const PILOT_CONTEXT_BLOCK_START = "[KRAFTHAUS_CONTEXT_V1]";
const PILOT_CONTEXT_BLOCK_END = "[/KRAFTHAUS_CONTEXT_V1]";
const MIN_KPI_METRIC_LEN = 3;
const MAX_KPI_METRIC_LEN = 180;
const MIN_KPI_BASELINE_LEN = 2;
const MAX_KPI_BASELINE_LEN = 120;
const MIN_KPI_TARGET_LEN = 3;
const MAX_KPI_TARGET_LEN = 120;
const MIN_CONSTRAINT_LEN = 8;
const MAX_CONSTRAINT_LEN = 280;
const MAX_COMPANY_DATA_NOTE_LEN = 420;
const MAX_COMPANY_DATA_POINT_LEN = 160;
const MAX_COMPANY_DATA_POINT_COUNT = 8;
const MAX_OPTION_LEN = 180;
const MAX_OPTION_COUNT = 6;
const MIN_READY_OPTION_COUNT = 2;

function normalizeEmail(value) {
  return asString(value).toLowerCase();
}

function makeIntakeId() {
  return makeReportId();
}

function hasSuspiciousContent(value) {
  if (!value) return false;
  return /<\s*script|javascript:|data:text\/html|onerror=|onload=|(?:https?:\/\/\S+){3,}/i.test(value);
}

function parseOptionsLines(value) {
  const unique = [];
  asString(value)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .forEach((line) => {
      const normalized = line.replace(/^(?:option\s*)?([a-f])[\)\:\.\-]\s*/i, "").trim();
      if (!normalized) return;
      if (!unique.some((entry) => entry.toLowerCase() === normalized.toLowerCase())) {
        unique.push(normalized);
      }
    });
  return unique;
}

function parseCompanyDataLines(value) {
  return asString(value)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_COMPANY_DATA_POINT_COUNT);
}

function parseNotesContext(notesValue) {
  const raw = asString(notesValue);
  const startIdx = raw.indexOf(PILOT_CONTEXT_BLOCK_START);
  const endIdx = raw.indexOf(PILOT_CONTEXT_BLOCK_END);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    return {
      question: raw,
      context: null,
    };
  }

  const question = raw.slice(0, startIdx).trim();
  const jsonRaw = raw.slice(startIdx + PILOT_CONTEXT_BLOCK_START.length, endIdx).trim();

  try {
    const parsed = JSON.parse(jsonRaw);
    return {
      question: asString(parsed?.decision_question) || question || raw,
      context: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null,
    };
  } catch {
    return {
      question: question || raw,
      context: null,
    };
  }
}

function validatePayload(payload) {
  const company = asString(payload.company);
  const email = normalizeEmail(payload.email);
  const decisionType = asString(payload.decisionType);
  const kpiBriefCountRaw = asString(payload.kpiBriefCount || payload.kpi_brief_count);
  const optionReadiness = asString(payload.optionReadiness || payload.option_readiness || "ready") || "ready";
  const targetDate = asString(payload.targetDate);
  const notes = asString(payload.notes);
  const source = asString(payload.source) || "unknown";
  const website = asString(payload.website);
  const kpiBriefCount = kpiBriefCountRaw ? Number(kpiBriefCountRaw) : MIN_KPI_BRIEF_COUNT;
  const parsedNotes = parseNotesContext(notes);
  const decisionQuestion = asString(parsedNotes.question) || notes;
  const context = parsedNotes.context && typeof parsedNotes.context === "object" ? parsedNotes.context : null;

  if (website) {
    return { ok: false, status: 400, error: "Submission blocked" };
  }

  if (!company || !email || !decisionType || !decisionQuestion) {
    return { ok: false, status: 400, error: "Missing required intake fields" };
  }

  if (
    company.length > MAX_COMPANY_LEN ||
    email.length > MAX_EMAIL_LEN ||
    decisionType.length > MAX_DECISION_TYPE_LEN ||
    source.length > MAX_SOURCE_LEN ||
    notes.length > MAX_NOTES_LEN ||
    optionReadiness.length > MAX_OPTION_READINESS_LEN
  ) {
    return { ok: false, status: 400, error: "One or more fields exceed allowed length" };
  }

  if (decisionQuestion.length < MIN_NOTES_LEN) {
    return { ok: false, status: 400, error: "Decision question is too short" };
  }

  if (!Number.isInteger(kpiBriefCount)) {
    return { ok: false, status: 400, error: "Invalid KPI brief count" };
  }

  if (kpiBriefCount < MIN_KPI_BRIEF_COUNT || kpiBriefCount > MAX_KPI_BRIEF_COUNT) {
    return {
      ok: false,
      status: 400,
      error: `KPI brief count must be between ${MIN_KPI_BRIEF_COUNT} and ${MAX_KPI_BRIEF_COUNT}`,
    };
  }

  if (!/^\S+@\S+\.\S+$/.test(email)) {
    return { ok: false, status: 400, error: "Invalid email address" };
  }

  if (!allowedDecisionTypes.has(decisionType)) {
    return { ok: false, status: 400, error: "Unsupported decision type" };
  }

  if (!allowedOptionReadiness.has(optionReadiness)) {
    return { ok: false, status: 400, error: "Unsupported option readiness value" };
  }

  if (targetDate && !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    return { ok: false, status: 400, error: "Invalid target decision date" };
  }

  if (hasSuspiciousContent(company) || hasSuspiciousContent(decisionQuestion) || hasSuspiciousContent(source)) {
    return { ok: false, status: 400, error: "Submission blocked by abuse guard" };
  }

  let normalizedContext = null;
  let resolvedOptionReadiness = optionReadiness;
  if (context) {
    const contextReadiness = asString(context.option_readiness) || optionReadiness;
    const kpiMetric = asString(context.kpi_metric);
    const kpiBaseline = asString(context.kpi_baseline);
    const kpiTarget = asString(context.kpi_target);
    const constraint = asString(context.constraint);
    const optionsInput = Array.isArray(context.options) ? context.options.join("\n") : asString(context.options);
    const options = parseOptionsLines(optionsInput);
    const companyDataNotes = asString(context.internal_data_notes || context.internal_data || context.company_data_notes);
    const companyDataInput = Array.isArray(context.company_data) ? context.company_data.join("\n") : asString(context.company_data);
    const companyData = parseCompanyDataLines(companyDataInput || companyDataNotes);

    if (!allowedOptionReadiness.has(contextReadiness)) {
      return { ok: false, status: 400, error: "Unsupported option readiness value" };
    }
    if (kpiMetric.length < MIN_KPI_METRIC_LEN) {
      return { ok: false, status: 400, error: "KPI metric is too short" };
    }
    if (kpiMetric.length > MAX_KPI_METRIC_LEN) {
      return { ok: false, status: 400, error: "KPI metric exceeds allowed length" };
    }
    if (kpiBaseline && kpiBaseline.length < MIN_KPI_BASELINE_LEN) {
      return { ok: false, status: 400, error: "KPI baseline is too short" };
    }
    if (kpiBaseline.length > MAX_KPI_BASELINE_LEN) {
      return { ok: false, status: 400, error: "KPI baseline exceeds allowed length" };
    }
    if (kpiTarget && kpiTarget.length < MIN_KPI_TARGET_LEN) {
      return { ok: false, status: 400, error: "KPI target is too short" };
    }
    if (kpiTarget.length > MAX_KPI_TARGET_LEN) {
      return { ok: false, status: 400, error: "KPI target exceeds allowed length" };
    }
    if (constraint.length < MIN_CONSTRAINT_LEN) {
      return { ok: false, status: 400, error: "Constraint is too short" };
    }
    if (constraint.length > MAX_CONSTRAINT_LEN) {
      return { ok: false, status: 400, error: "Constraint exceeds allowed length" };
    }
    if (companyDataNotes.length > MAX_COMPANY_DATA_NOTE_LEN) {
      return { ok: false, status: 400, error: "Internal data notes exceed allowed length" };
    }
    if (companyData.length > MAX_COMPANY_DATA_POINT_COUNT) {
      return { ok: false, status: 400, error: "Too many internal data lines" };
    }
    if (companyData.some((value) => value.length > MAX_COMPANY_DATA_POINT_LEN)) {
      return { ok: false, status: 400, error: "One or more internal data lines exceed allowed length" };
    }
    if (options.some((value) => value.length > MAX_OPTION_LEN)) {
      return { ok: false, status: 400, error: "One or more options exceed allowed length" };
    }
    if (options.length > MAX_OPTION_COUNT) {
      return { ok: false, status: 400, error: "At most 6 options are allowed" };
    }
    if (contextReadiness === "ready" && options.length < MIN_READY_OPTION_COUNT) {
      return { ok: false, status: 400, error: "At least 2 options are required for ready intake" };
    }
    if (
      hasSuspiciousContent(kpiMetric) ||
      hasSuspiciousContent(kpiBaseline) ||
      hasSuspiciousContent(kpiTarget) ||
      hasSuspiciousContent(constraint) ||
      options.some((value) => hasSuspiciousContent(value)) ||
      hasSuspiciousContent(companyDataNotes) ||
      companyData.some((value) => hasSuspiciousContent(value))
    ) {
      return { ok: false, status: 400, error: "Submission blocked by abuse guard" };
    }

    normalizedContext = {
      kpi_metric: kpiMetric,
      kpi_baseline: kpiBaseline,
      kpi_target: kpiTarget,
      option_readiness: contextReadiness,
      options: options.slice(0, MAX_OPTION_COUNT),
      constraint,
      company_data: companyData,
      internal_data_notes: companyDataNotes || companyData.join("\n"),
    };
    resolvedOptionReadiness = contextReadiness;
  }

  return {
    ok: true,
    value: {
      company,
      email,
      decisionType,
      kpiBriefCount,
      optionReadiness: resolvedOptionReadiness,
      targetDate,
      notes,
      decisionQuestion,
      context: normalizedContext,
      source,
    },
  };
}

module.exports = {
  normalizeEmail,
  makeIntakeId,
  parseOptionsLines,
  parseCompanyDataLines,
  parseNotesContext,
  validatePayload,
};
