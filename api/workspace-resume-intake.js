const { json, asString } = require("../lib/http");
const { resolveClerkSession } = require("../lib/clerk-session");
const { fetchPilotIntakeById, updatePilotIntakePacket } = require("../lib/pilot-intake/storage");
const { compilePilotPacketFromIntake } = require("../lib/pilot-packet-compiler");
const { parseNotesContext, parseCompanyDataLines } = require("../lib/pilot-intake/validation");

const INTERNAL_REVIEW_FIELDS = new Set([
  "packet_id",
  "schema_version",
  "created_at",
  "decision_type",
  "classification",
  "company",
  "module",
  "module.kind",
  "module.fields",
  "provenance",
  "provenance.runtime",
  "provenance.runtime.provider",
  "provenance.runtime.request_id",
  "provenance.runtime.decided_at",
  "provenance.packet_hash_sha256",
]);

const INTERNAL_REVIEW_MESSAGE_PATTERNS = [
  /packet_id is required/i,
  /schema_version must be/i,
  /created_at must be iso datetime/i,
  /decision_type is required/i,
  /classification must be/i,
  /company is required/i,
  /module(?:\.kind|\.fields)? .*required/i,
  /module\.kind must match supported classifications/i,
  /provenance(?:\.runtime|\.packet_hash_sha256)? .*required/i,
  /runtime\.provider must be decidefyi/i,
  /request_id is required/i,
  /decided_at must be iso datetime/i,
];

function pickFirst(value) {
  if (Array.isArray(value)) return value[0] || "";
  return value;
}

function getQueryValue(req, key) {
  if (!req || !req.query || typeof req.query !== "object") return "";
  return asString(pickFirst(req.query[key]));
}

function normalizeEmail(value) {
  const email = asString(value).toLowerCase();
  return email.includes("@") ? email : "";
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function buildPayloadFromStoredItem(item = {}) {
  return {
    company: asString(item.company),
    email: asString(item.email),
    decisionType: asString(item.decision_type),
    kpiBriefCount: Number.isFinite(Number(item.kpi_brief_count)) ? Number(item.kpi_brief_count) : 1,
    optionReadiness: asString(item.option_readiness || "ready"),
    targetDate: asString(item.target_date),
    notes: asString(item.notes),
    source: asString(item.source || "resume"),
  };
}

function hasInternalResumeBlockers(review = {}) {
  const missingFields = Array.isArray(review?.missing_fields)
    ? review.missing_fields.map((entry) => asString(entry)).filter(Boolean)
    : [];
  const blockers = Array.isArray(review?.blockers)
    ? review.blockers.map((entry) => asString(entry)).filter(Boolean)
    : [];

  if (missingFields.some((field) => INTERNAL_REVIEW_FIELDS.has(field))) {
    return true;
  }

  return blockers.some((message) =>
    INTERNAL_REVIEW_MESSAGE_PATTERNS.some((pattern) => pattern.test(message))
  );
}

function packetNeedsResumeRebuild(packet = {}, review = {}) {
  const moduleInfo = asObject(packet.module);
  const provenance = asObject(packet.provenance);
  const runtime = asObject(provenance?.runtime);
  if (!packet || !Object.keys(packet).length) return true;
  if (!asString(packet.packet_id)) return true;
  if (!asString(packet.schema_version)) return true;
  if (!asString(packet.created_at)) return true;
  if (!asString(packet.decision_type)) return true;
  if (!asString(packet.classification)) return true;
  if (!asString(packet.company)) return true;
  if (!asString(moduleInfo?.kind)) return true;
  if (!asObject(moduleInfo?.fields)) return true;
  if (!runtime) return true;
  if (!asString(provenance?.packet_hash_sha256)) return true;
  if (hasInternalResumeBlockers(review)) return true;
  return false;
}

async function ensureResumePacket(item = {}) {
  const storedPacket = asObject(item.packet_draft_json) || asObject(item.canonical_packet_json) || {};
  const storedReview = asObject(item.packet_validation_json) || asObject(storedPacket.review) || {};
  const storedAttachments = Array.isArray(item.attachment_manifest_json) ? item.attachment_manifest_json : [];

  if (!packetNeedsResumeRebuild(storedPacket, storedReview)) {
    return {
      item,
      packet: storedPacket,
      review: storedReview,
      attachments: storedAttachments,
      rebuilt: false,
    };
  }

  const compiled = compilePilotPacketFromIntake({
    intakeId: asString(item.intake_id),
    payload: buildPayloadFromStoredItem(item),
    attachments: storedAttachments,
  });
  const compiledAt = new Date().toISOString();
  const patch = {
    packet_stage: "review_required",
    packet_version: asString(compiled.packet?.schema_version),
    packet_draft_json: compiled.packet,
    packet_validation_json: compiled.review,
    attachment_manifest_json: compiled.attachments,
    packet_review_status: asString(compiled.review?.status || "review_required"),
    packet_last_compiled_at: compiledAt,
  };

  try {
    const persistResult = await updatePilotIntakePacket({
      intakeId: asString(item.intake_id),
      patch,
      actor: "system",
      currentItem: item,
    });
    if (!persistResult.ok) {
      console.warn(
        "[workspace-resume] unable to persist rebuilt packet",
        JSON.stringify({ intakeId: asString(item.intake_id), error: persistResult.error || "unknown" })
      );
    }
  } catch (error) {
    console.warn(
      "[workspace-resume] rebuild persist failed",
      JSON.stringify({ intakeId: asString(item.intake_id), error: asString(error?.message || error) })
    );
  }

  return {
    item: {
      ...item,
      ...patch,
    },
    packet: compiled.packet,
    review: compiled.review,
    attachments: compiled.attachments,
    rebuilt: true,
  };
}

function splitResumeContext(context = {}) {
  const rawNotes = asString(context.internal_data_notes || context.internal_data || context.company_data_notes);
  const sections = rawNotes
    .split(/\n{2,}/)
    .map((entry) => asString(entry))
    .filter(Boolean);

  let friction = "";
  let companyData = rawNotes;
  if (sections.length && /^why this is hard:/i.test(sections[0])) {
    friction = sections[0].replace(/^why this is hard:\s*/i, "").trim();
    companyData = sections.slice(1).join("\n\n").trim();
  }

  let companyDataLines = Array.isArray(context.company_data)
    ? context.company_data.map((entry) => asString(entry)).filter(Boolean)
    : parseCompanyDataLines(companyData || rawNotes);
  companyDataLines = companyDataLines.filter((line) => !/^why this is hard:/i.test(line));

  if (!companyData) {
    companyData = companyDataLines.join("\n");
  }

  return {
    friction,
    companyData: asString(companyData),
  };
}

function toConstraintText(packet = {}, context = {}) {
  const explicit = asString(context.constraint);
  if (explicit) return explicit;
  const constraints = Array.isArray(packet?.core?.constraints) ? packet.core.constraints : [];
  return constraints
    .map((entry) => asString(entry?.text))
    .filter(Boolean)
    .join("\n");
}

function toOptionLines(packet = {}, context = {}) {
  if (Array.isArray(context.options) && context.options.length) {
    return context.options.map((entry) => asString(entry)).filter(Boolean).join("\n");
  }
  const options = Array.isArray(packet?.core?.options) ? packet.core.options : [];
  return options
    .map((entry) => asString(entry?.summary))
    .filter(Boolean)
    .join("\n");
}

function toAttachmentResumeEntries(entries = []) {
  return (Array.isArray(entries) ? entries : [])
    .map((entry, index) => {
      const item = asObject(entry) || {};
      const id = asString(item.id) || `att_resume_${index + 1}`;
      const name = asString(item.name) || `attachment-${index + 1}`;
      if (!id && !name) return null;
      return {
        id,
        name,
        kind: asString(item.kind || item.type || "file") || "file",
        status: asString(item.status || "attached") || "attached",
        mimeType: asString(item.mime_type || item.mimeType),
        sizeBytes: Number(item.size_bytes || item.sizeBytes) || 0,
      };
    })
    .filter(Boolean)
    .slice(0, 8);
}

function buildResumePayload(item = {}, session = {}, resolvedState = {}) {
  const packetBase =
    asObject(resolvedState.packet) ||
    asObject(item.packet_draft_json) ||
    asObject(item.canonical_packet_json) ||
    {};
  const attachments = toAttachmentResumeEntries(
    Array.isArray(resolvedState.attachments) ? resolvedState.attachments : item.attachment_manifest_json
  );
  const packet = {
    ...packetBase,
    provenance: {
      ...(asObject(packetBase.provenance) || {}),
      attachments:
        Array.isArray(packetBase?.provenance?.attachments) && packetBase.provenance.attachments.length
          ? packetBase.provenance.attachments
          : attachments,
      },
  };
  const review = asObject(resolvedState.review) || asObject(item.packet_validation_json) || asObject(packet.review) || {};
  const parsedNotes = parseNotesContext(item.notes);
  const context = asObject(parsedNotes.context) || {};
  const resumeContext = splitResumeContext(context);
  const sessionEmail = normalizeEmail(session.email);
  const itemEmail = normalizeEmail(item.email);

  return {
    ok: true,
    intakeId: asString(item.intake_id),
    prefill: {
      company: asString(item.company),
      email: itemEmail && itemEmail !== sessionEmail ? itemEmail : "",
      decisionType: asString(item.decision_type),
      kpiBriefCount: String(Number.isFinite(Number(item.kpi_brief_count)) ? Number(item.kpi_brief_count) : 1),
      optionReadiness: asString(context.option_readiness || item.option_readiness || "needs_shaping"),
      kpiMetric: asString(context.kpi_metric || packet?.core?.measurement?.metric_name),
      kpiBaseline: asString(context.kpi_baseline || packet?.core?.measurement?.baseline),
      kpiTarget: asString(context.kpi_target || packet?.core?.measurement?.target),
      options: toOptionLines(packet, context),
      constraint: toConstraintText(packet, context),
      friction: resumeContext.friction,
      companyData: resumeContext.companyData,
      notes: asString(parsedNotes.question || packet?.core?.question || item.notes),
      source: "resume",
    },
    packet,
    review,
    attachments,
    details: {
      intakeId: asString(item.intake_id),
      company: asString(item.company),
      email: asString(item.email),
      kpiBriefCount: String(Number.isFinite(Number(item.kpi_brief_count)) ? Number(item.kpi_brief_count) : 1),
      optionReadiness: asString(context.option_readiness || item.option_readiness || "needs_shaping"),
      notes: asString(parsedNotes.question || packet?.core?.question || item.notes),
      resumed: true,
      rebuilt: Boolean(resolvedState.rebuilt),
    },
  };
}

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const session = await resolveClerkSession(req);
  if (!session.ok) {
    return json(res, session.status || 401, {
      ok: false,
      code: session.code || "SIGN_IN_REQUIRED",
      error: session.error || "Sign in required.",
    });
  }

  const intakeId =
    getQueryValue(req, "intakeId") ||
    getQueryValue(req, "intake_id") ||
    getQueryValue(req, "id") ||
    getQueryValue(req, "slug");
  if (!intakeId) {
    return json(res, 400, { ok: false, error: "Missing intakeId" });
  }

  const lookup = await fetchPilotIntakeById({ intakeId });
  if (!lookup.ok || !lookup.item) {
    return json(res, lookup.status || 404, {
      ok: false,
      error: lookup.error || "Decision not found.",
    });
  }

  const item = lookup.item;
  const sessionEmail = normalizeEmail(session.email);
  const itemEmail = normalizeEmail(item.email);
  if (!sessionEmail || !itemEmail || sessionEmail !== itemEmail) {
    return json(res, 403, {
      ok: false,
      code: "FORBIDDEN",
      error: "This decision does not belong to the signed-in workspace.",
    });
  }

  const hasStarted =
    Boolean(asString(item.scope_confirmed_at)) ||
    Boolean(asString(item.payment_confirmed_at)) ||
    Boolean(asString(item.execution_started_at)) ||
    Boolean(asString(item.delivered_at));
  const reviewStatus = asString(item.packet_review_status).toLowerCase();
  const packetStage = asString(item.packet_stage).toLowerCase();
  const resumeAllowed =
    !hasStarted && (reviewStatus === "review_required" || reviewStatus === "blocked" || packetStage === "review_required");

  if (!resumeAllowed) {
    return json(res, 409, {
      ok: false,
      code: "REVIEW_RESUME_UNAVAILABLE",
      error: "This packet is no longer in review. Open workspace for the latest state.",
    });
  }

  const resolvedState = await ensureResumePacket(item);
  return json(res, 200, buildResumePayload(resolvedState.item || item, session, resolvedState));
};
