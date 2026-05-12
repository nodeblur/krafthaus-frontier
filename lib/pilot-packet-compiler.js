const { asString } = require("./http");
const { buildDecisionPacketV2 } = require("./decision-packet-v2");
const { deriveDecisionOwner } = require("./decision-owner");
const {
  parseNotesContext,
  parseOptionsLines,
  parseCompanyDataLines,
} = require("./pilot-intake/validation");

const WINDOW_RE = /(\d+\s*(?:hour|hours|day|days|week|weeks|month|months|quarter|quarters|year|years))/i;

function normalizeAttachmentList(attachments = []) {
  if (!Array.isArray(attachments)) return [];
  return attachments
    .map((entry, idx) => {
      const item = entry && typeof entry === "object" ? entry : {};
      const id = asString(item.id) || `att_${idx + 1}`;
      const kind = asString(item.kind || item.type || "file");
      const name = asString(item.name || `${kind}-${idx + 1}`);
      const storageUrl = asString(item.storage_url || item.storageUrl || item.url);
      const status = asString(item.status || "uploaded");
      if (!id && !name && !storageUrl) return null;
      return {
        id,
        kind,
        name,
        storage_url: storageUrl,
        status,
      };
    })
    .filter(Boolean)
    .slice(0, 12);
}

function inferWindow(target = "", targetDate = "") {
  const targetText = asString(target);
  const windowMatch = targetText.match(WINDOW_RE);
  if (windowMatch) return windowMatch[1];
  const normalizedTargetDate = asString(targetDate);
  if (normalizedTargetDate) return `by ${normalizedTargetDate}`;
  return "TBD";
}

function normalizeQuestion(payload = {}) {
  const parsed = parseNotesContext(payload.notes);
  return asString(payload.decisionQuestion || parsed.question || payload.notes);
}

function normalizeContext(payload = {}) {
  const parsed = parseNotesContext(payload.notes);
  const context = payload.context && typeof payload.context === "object" ? payload.context : parsed.context;
  return context && typeof context === "object" ? context : {};
}

function detectOptionArchetype(summary = "") {
  const normalized = asString(summary).toLowerCase();
  if (!normalized) return "directional";
  if (/(hybrid|blend|blended|phased|phase|staged|gradual|rollout|pilot|partial launch)/i.test(normalized)) {
    return "hybrid";
  }
  if (/(status quo|current path|current approach|keep|stay with|maintain|continue|hold)/i.test(normalized)) {
    return "control";
  }
  return "directional";
}

function buildInferredOptionTemplates({ focusLabel = "the target KPI", constraint = "" } = {}) {
  const constraintClause = constraint ? ` while respecting ${constraint}` : "";
  return {
    control: "Keep the current approach as the control and improve execution without changing the core policy.",
    directional: `Commit to the strongest single-direction change to improve ${focusLabel}${constraintClause}.`,
    hybrid: `Ship a phased or hybrid path that captures upside on ${focusLabel}${constraintClause}.`,
  };
}

function buildDraftOptions(context = {}, question = "") {
  const rawOptions = Array.isArray(context.options) ? context.options : parseOptionsLines(context.options);
  const readiness = asString(context.option_readiness) || "ready";
  const metric = asString(context.kpi_metric);
  const constraint = asString(context.constraint);
  const focusLabel = metric || asString(question) || "the target KPI";
  const templates = buildInferredOptionTemplates({
    focusLabel,
    constraint,
  });
  const userOptions = rawOptions.slice(0, 6).map((summary) => ({
    summary: asString(summary),
    source: "user_provided",
  }));

  if (userOptions.length >= 3) {
    return userOptions.map((entry, idx) => ({
      id: `option_${String.fromCharCode(97 + idx)}`,
      label: String.fromCharCode(65 + idx),
      summary: entry.summary,
      source: entry.source,
    }));
  }

  if (readiness === "ready" && userOptions.length >= 2) {
    return userOptions.map((entry, idx) => ({
      id: `option_${String.fromCharCode(97 + idx)}`,
      label: String.fromCharCode(65 + idx),
      summary: entry.summary,
      source: entry.source,
    }));
  }

  const presentArchetypes = new Set(userOptions.map((entry) => detectOptionArchetype(entry.summary)));
  const supplementPriority = userOptions.length >= 2 ? ["hybrid", "control", "directional"] : ["control", "directional", "hybrid"];
  const combinedOptions = [...userOptions];

  supplementPriority.forEach((type) => {
    if (combinedOptions.length >= 3) return;
    if (presentArchetypes.has(type)) return;
    combinedOptions.push({
      summary: templates[type],
      source: "inferred",
    });
    presentArchetypes.add(type);
  });

  while (combinedOptions.length < 3) {
    combinedOptions.push({
      summary: templates.directional,
      source: "inferred",
    });
  }

  return combinedOptions.slice(0, 6).map((entry, idx) => ({
    id: `option_${String.fromCharCode(97 + idx)}`,
    label: String.fromCharCode(65 + idx),
    summary: asString(entry.summary || question),
    source: asString(entry.source) || "inferred",
  }));
}

function buildDraftMeasurement(payload = {}, context = {}) {
  const metricName = asString(context.kpi_metric || payload.kpiMetric);
  const baseline = asString(context.kpi_baseline || payload.kpiBaseline);
  const target = asString(context.kpi_target || payload.kpiTarget);
  return {
    metricName,
    baseline,
    target,
    window: inferWindow(target, payload.targetDate),
    successThreshold: target,
  };
}

function inferFieldOrigins({ payload = {}, context = {}, packet, attachments = [] }) {
  const hasExplicitOwner = Boolean(
    asString(payload.owner || context.owner || context.decision_owner || context.decisionOwner)
  );
  const ownerOrigin = asString(packet?.owner) ? (hasExplicitOwner ? "user_provided" : "inferred") : "missing";
  const origins = {
    company: asString(payload.company) ? "user_provided" : "missing",
    owner: ownerOrigin,
    "core.question": asString(packet?.core?.question) ? "user_provided" : "missing",
    "core.measurement.metric_name": asString(packet?.core?.measurement?.metric_name) ? "user_provided" : "missing",
    "core.measurement.baseline": asString(packet?.core?.measurement?.baseline) ? "user_provided" : "missing",
    "core.measurement.target": asString(packet?.core?.measurement?.target) ? "user_provided" : "missing",
    "core.measurement.window": asString(packet?.core?.measurement?.window) ? "inferred" : "missing",
    "core.execution.owner": asString(packet?.core?.execution?.owner) ? ownerOrigin : "missing",
  };

  const options = Array.isArray(packet?.core?.options) ? packet.core.options : [];
  options.forEach((option, idx) => {
    origins[`core.options[${idx}].summary`] = asString(option?.summary) ? asString(option?.source) || "user_provided" : "missing";
  });

  const constraints = Array.isArray(packet?.core?.constraints) ? packet.core.constraints : [];
  constraints.forEach((constraint, idx) => {
    origins[`core.constraints[${idx}].text`] = asString(constraint?.text) ? "user_provided" : "missing";
  });

  const companyData = Array.isArray(context.company_data)
    ? context.company_data
    : parseCompanyDataLines(context.internal_data_notes || context.internal_data || "");
  if (companyData.length) {
    companyData.forEach((value, idx) => {
      origins[`module.fields.notes[${idx}]`] = asString(value) ? "user_provided" : "missing";
    });
  } else if (attachments.length) {
    origins["module.fields.notes[0]"] = "uploaded_doc";
  } else {
    origins["module.fields.notes[0]"] = "missing";
  }

  return origins;
}

function buildPacketReview(packet, payload = {}, context = {}, attachments = []) {
  const blockers = [];
  const warnings = [];
  const missingFields = [];
  const options = Array.isArray(packet?.core?.options) ? packet.core.options : [];
  const constraints = Array.isArray(packet?.core?.constraints) ? packet.core.constraints : [];
  const companyData = Array.isArray(context.company_data)
    ? context.company_data
    : parseCompanyDataLines(context.internal_data_notes || context.internal_data || "");

  if (!asString(packet?.company)) {
    blockers.push("Company is required.");
    missingFields.push("company");
  }
  if (!asString(packet?.core?.question) || asString(packet.core.question).length < 16) {
    blockers.push("Decision question must be specific enough to evaluate.");
    missingFields.push("core.question");
  }
  if (options.length < 2) {
    blockers.push("At least 2 distinct options are required before the packet can run.");
    missingFields.push("core.options");
  }
  if (options.length > 6) {
    blockers.push("No more than 6 options can be compared in one packet.");
    missingFields.push("core.options");
  }
  if (options.some((option) => asString(option?.source) === "inferred")) {
    warnings.push("Krafthaus drafted part of the comparison set from your question and evidence. Edit it before you confirm if needed.");
  }
  if (!asString(packet?.core?.measurement?.metric_name)) {
    blockers.push("KPI metric is required.");
    missingFields.push("core.measurement.metric_name");
  }
  if (!asString(packet?.core?.measurement?.baseline)) {
    warnings.push("Current baseline is still open. Add one in review if you want the packet anchored to a starting point.");
    missingFields.push("core.measurement.baseline");
  }
  if (!asString(packet?.core?.measurement?.target)) {
    warnings.push("Success target is still open-ended. Add one in review if you want a sharper success frame.");
    missingFields.push("core.measurement.target");
  }
  if (!constraints.length || !asString(constraints[0]?.text)) {
    blockers.push("At least one hard constraint is required.");
    missingFields.push("core.constraints[0].text");
  }
  if (!companyData.length && !attachments.length) {
    warnings.push("Add company data or an attachment so the packet has internal context to reason from.");
  }
  if (asString(packet?.core?.measurement?.target) && !WINDOW_RE.test(asString(packet?.core?.measurement?.target || ""))) {
    warnings.push("Success target does not include a clear time window, so Krafthaus inferred one where possible.");
  }
  if (asString(payload.optionReadiness || context.option_readiness) === "needs_shaping") {
    warnings.push("This run started without a finalized option set, so review the drafted three-way comparison carefully before you confirm.");
  }

  const fieldOrigins = inferFieldOrigins({ payload, context, packet, attachments });
  return {
    status: blockers.length ? "blocked" : "review_required",
    blockers,
    warnings,
    missing_fields: missingFields,
    field_origins: fieldOrigins,
  };
}

function compilePilotPacketFromIntake({ intakeId, payload, attachments = [] }) {
  const normalizedPayload = payload && typeof payload === "object" ? payload : {};
  const context = normalizeContext(normalizedPayload);
  const normalizedAttachments = normalizeAttachmentList(attachments);
  const companyData = Array.isArray(context.company_data)
    ? context.company_data
    : parseCompanyDataLines(context.internal_data_notes || context.internal_data || "");
  const question = normalizeQuestion(normalizedPayload);
  const options = buildDraftOptions(context, question);
  const measurement = buildDraftMeasurement(normalizedPayload, context);
  const derivedOwner = deriveDecisionOwner({
    company: normalizedPayload.company,
    email: normalizedPayload.email,
    decisionType: normalizedPayload.decisionType,
    metricName: measurement.metricName,
    context,
  });
  const draftInput = {
    packetId: asString(intakeId) ? `dpk_${asString(intakeId)}` : "",
    createdAt: new Date().toISOString(),
    schemaVersion: "2.1.0",
    stage: "review_required",
    decisionType: normalizedPayload.decisionType,
    company: normalizedPayload.company,
    owner: derivedOwner,
    question,
    options,
    constraints: [asString(context.constraint)].filter(Boolean),
    measurement,
    executionSteps: [],
    attachments: normalizedAttachments,
    sources: [
      {
        name: "pilot_intake",
        url: asString(normalizedPayload.source),
      },
    ],
    moduleContext: {
      notes: companyData,
    },
    generatedBy: "krafthaus/pilot-packet-compiler",
  };
  const draftPacket = buildDecisionPacketV2(draftInput);
  const review = buildPacketReview(draftPacket, normalizedPayload, context, normalizedAttachments);
  const packet = buildDecisionPacketV2({
    ...draftInput,
    review,
  });
  return {
    packet,
    review,
    attachments: normalizedAttachments,
  };
}

module.exports = {
  compilePilotPacketFromIntake,
  buildPacketReview,
  inferFieldOrigins,
  buildDraftMeasurement,
  buildDraftOptions,
};
