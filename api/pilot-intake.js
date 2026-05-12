const { json, parseJsonBody } = require("../lib/http");
const { resolveClerkSession } = require("../lib/clerk-session");
const { RATE_WINDOW_MS, RATE_MAX_PER_IP, RATE_MAX_PER_EMAIL } = require("../lib/pilot-intake/constants");
const { rateStore, getClientIp, isOriginAllowed, checkRateLimit } = require("../lib/pilot-intake/guards");
const { resolveTargetDate } = require("../lib/pilot-intake/target-date");
const { makeIntakeId, validatePayload } = require("../lib/pilot-intake/validation");
const { persistIntakeRecord, updatePilotIntakePacket } = require("../lib/pilot-intake/storage");
const { compilePilotPacketFromIntake } = require("../lib/pilot-packet-compiler");
const { recordEndpointEvent } = require("../lib/endpoint-metrics-state");

async function resolveOptionalClerkSession(req) {
  try {
    const session = await resolveClerkSession(req);
    return session.ok ? session : null;
  } catch {
    return null;
  }
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const startedAt = Date.now();
  recordEndpointEvent("intake", "started", {
    status_code: 0,
  });

  if (!isOriginAllowed(req)) {
    recordEndpointEvent("intake", "failed", {
      status_code: 403,
      error_code: "origin_not_allowed",
      latency_ms: Date.now() - startedAt,
    });
    return json(res, 403, { ok: false, error: "Origin not allowed" });
  }

  const body = parseJsonBody(req, res);
  if (body == null) {
    recordEndpointEvent("intake", "failed", {
      status_code: 400,
      error_code: "invalid_json",
      latency_ms: Date.now() - startedAt,
    });
    return;
  }

  const validation = validatePayload(body);
  if (!validation.ok) {
    recordEndpointEvent("intake", "failed", {
      status_code: validation.status,
      error_code: "validation_failed",
      latency_ms: Date.now() - startedAt,
    });
    return json(res, validation.status, { ok: false, error: validation.error });
  }

  const clientIp = getClientIp(req);
  const ipLimit = checkRateLimit(rateStore.ip, clientIp, RATE_MAX_PER_IP, RATE_WINDOW_MS);
  if (!ipLimit.ok) {
    const retryAfterSeconds = Math.ceil(ipLimit.retryAfterMs / 1000);
    res.setHeader("Retry-After", String(retryAfterSeconds));
    recordEndpointEvent("intake", "failed", {
      status_code: 429,
      error_code: "rate_limit_ip",
      latency_ms: Date.now() - startedAt,
    });
    return json(res, 429, { ok: false, error: "Rate limit exceeded. Retry later." });
  }

  const emailLimit = checkRateLimit(
    rateStore.email,
    validation.value.email,
    RATE_MAX_PER_EMAIL,
    RATE_WINDOW_MS
  );
  if (!emailLimit.ok) {
    const retryAfterSeconds = Math.ceil(emailLimit.retryAfterMs / 1000);
    res.setHeader("Retry-After", String(retryAfterSeconds));
    recordEndpointEvent("intake", "failed", {
      status_code: 429,
      error_code: "rate_limit_email",
      latency_ms: Date.now() - startedAt,
    });
    return json(res, 429, { ok: false, error: "Rate limit exceeded. Retry later." });
  }

  const intakeId = makeIntakeId();
  const submittedAt = new Date().toISOString();
  const session = await resolveOptionalClerkSession(req);
  const normalizedPayload = {
    ...validation.value,
    targetDate: resolveTargetDate(validation.value.targetDate, submittedAt),
    clerkUserId: session?.userId || "",
  };
  const storageResult = await persistIntakeRecord({
    intakeId,
    submittedAt,
    payload: normalizedPayload,
    clientIp,
    req,
  });

  if (!storageResult.ok) {
    recordEndpointEvent("intake", "failed", {
      status_code: storageResult.status,
      error_code: "storage_failed",
      latency_ms: Date.now() - startedAt,
    });
    return json(res, storageResult.status, { ok: false, error: storageResult.error });
  }

  if (storageResult.stored) {
    console.log("[pilot-intake] stored in supabase", JSON.stringify({ intakeId }));
  } else {
    console.warn("[pilot-intake] accepted without downstream storage");
  }

  const compiled = compilePilotPacketFromIntake({
    intakeId,
    payload: normalizedPayload,
    attachments: Array.isArray(body.attachments) ? body.attachments : [],
  });
  const packetPersistResult = await updatePilotIntakePacket({
    intakeId,
    patch: {
      packet_stage: "review_required",
      packet_version: compiled.packet.schema_version,
      packet_draft_json: compiled.packet,
      packet_validation_json: compiled.review,
      attachment_manifest_json: compiled.attachments,
      packet_review_status: compiled.review.status,
      packet_last_compiled_at: submittedAt,
    },
    actor: "system",
  });

  if (!packetPersistResult.ok) {
    recordEndpointEvent("intake", "failed", {
      status_code: packetPersistResult.status,
      error_code: "packet_persist_failed",
      latency_ms: Date.now() - startedAt,
    });
    return json(res, packetPersistResult.status, { ok: false, error: packetPersistResult.error });
  }

  console.log(
    "[pilot-intake] accepted",
    JSON.stringify({
      intakeId,
      company: normalizedPayload.company,
      decisionType: normalizedPayload.decisionType,
      kpiBriefCount: normalizedPayload.kpiBriefCount,
      optionReadiness: normalizedPayload.optionReadiness,
      targetDate: normalizedPayload.targetDate,
      source: normalizedPayload.source,
    })
  );

  recordEndpointEvent("intake", "ok", {
    status_code: 200,
    latency_ms: Date.now() - startedAt,
    request_id: intakeId,
  });

  return json(res, 200, {
    ok: true,
    intakeId,
    routed: false,
    stored: storageResult.stored,
    mode: storageResult.mode,
    packetId: compiled.packet.packet_id,
    packetStage: compiled.packet.stage,
    packetReviewStatus: compiled.review.status,
    packet: compiled.packet,
    review: compiled.review,
    next: "review",
  });
};
