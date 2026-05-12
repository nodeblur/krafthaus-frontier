const { json, parseJsonBody, asString } = require("../lib/http");
const { evaluateDecision } = require("../lib/decide-client");
const {
  normalizeDecisionRequest,
  normalizeDecisionResponse,
} = require("../lib/decision-normalizer");
const { buildDecisionFallback } = require("../lib/decision-fallback");
const { mergeDecisionRunIntoPacket } = require("../lib/decision-packet-runtime");
const { createRequestId, metric, info, warn, error, toLatencyBucket } = require("../lib/log");
const pilotIntakeStorage = require("../lib/pilot-intake/storage");
const { getClientIp, isOriginAllowed, checkRateLimit } = require("../lib/pilot-intake/guards");
const { authorizeAdminRequest } = require("../lib/admin-auth");
const {
  getDecisionEngineConfig,
  recordDecisionEvent,
  recordUpstreamFailure,
  recordUpstreamSuccess,
  getCircuitState,
} = require("../lib/decision-engine-state");

const RUNNABLE_PACKET_STAGES = new Set(["run_ready", "decided", "delivered"]);
const RATE_WINDOW_MS = Number(process.env.KRAFTHAUS_DECISION_EVAL_RATE_WINDOW_MS || 15 * 60 * 1000);
const RATE_MAX_PER_IP = Number(process.env.KRAFTHAUS_DECISION_EVAL_RATE_MAX_IP || 20);
const decisionEvalRateStore =
  globalThis.__krafthausDecisionEvalRateStore ||
  (globalThis.__krafthausDecisionEvalRateStore = new Map());

function isInternalInvocation(req) {
  return !req?.headers || Object.keys(req.headers).length === 0;
}

function isAdminAuthorized(req) {
  try {
    return authorizeAdminRequest(req).ok === true;
  } catch {
    return false;
  }
}

function guardDecisionEvaluationRequest(req, res) {
  if (isInternalInvocation(req) || isAdminAuthorized(req)) {
    return true;
  }

  if (!isOriginAllowed(req)) {
    json(res, 403, { ok: false, error: "Origin not allowed" });
    return false;
  }

  const clientIp = getClientIp(req);
  const rate = checkRateLimit(decisionEvalRateStore, clientIp, RATE_MAX_PER_IP, RATE_WINDOW_MS);
  if (!rate.ok) {
    const retryAfter = Math.max(1, Math.ceil(rate.retryAfterMs / 1000));
    res.setHeader("Retry-After", String(retryAfter));
    json(res, 429, {
      ok: false,
      error: "Too many decision evaluation requests. Please retry shortly.",
      retry_after_seconds: retryAfter,
    });
    return false;
  }

  return true;
}

function asObject(value, fallback = null) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
}

function toStringList(value, fieldName = "", limit = 8) {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (fieldName) return asString(entry?.[fieldName]);
      return asString(entry);
    })
    .filter(Boolean)
    .slice(0, limit);
}

function toLooseStringList(value, limit = 8) {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === "string") return asString(entry);
      return asString(entry?.text || entry?.label || entry?.value || entry?.summary || entry?.title || entry?.name);
    })
    .filter(Boolean)
    .slice(0, limit);
}

function mergeUniqueStrings(base = [], extra = [], limit = 8) {
  const seen = new Set();
  const merged = [];
  [...base, ...extra].forEach((entry) => {
    const value = asString(entry);
    if (!value) return;
    const key = value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(value);
  });
  return merged.slice(0, limit);
}

function deriveIntakeIdFromPacketId(packetId = "") {
  const raw = asString(packetId);
  if (!raw.startsWith("dpk_")) return "";
  return raw.slice(4);
}

function buildGoalFromPacket(packet = {}) {
  const measurement = asObject(packet?.core?.measurement, {});
  const metricName = asString(measurement.metric_name, "Primary KPI");
  const baseline = asString(measurement.baseline);
  const target = asString(measurement.target);
  const window = asString(measurement.window, "45 days");
  if (baseline && target) {
    return `Move ${metricName} from ${baseline} to ${target} within ${window}.`;
  }
  if (target) {
    return `Hit ${metricName} target ${target} within ${window}.`;
  }
  return `Issue one clear recommendation tied to ${metricName} within ${window}.`;
}

function buildDecisionRequestFromPacket(packet = {}, { requestId = "", intakeId = "" } = {}) {
  const normalizedPacket = asObject(packet, {});
  const measurement = asObject(normalizedPacket.core?.measurement, {});
  const moduleFields = asObject(normalizedPacket.module?.fields, {});
  const companyData = Array.isArray(moduleFields.notes)
    ? moduleFields.notes.map((entry) => asString(entry)).filter(Boolean).slice(0, 8)
    : [];

  return {
    request_id: asString(requestId) || createRequestId("khreq"),
    decision_type: asString(normalizedPacket.decision_type, "generic"),
    prompt: asString(normalizedPacket.core?.question),
    context: {
      goal: buildGoalFromPacket(normalizedPacket),
      constraints: toStringList(normalizedPacket.core?.constraints, "text", 12),
      options: toStringList(normalizedPacket.core?.options, "summary", 8),
      inputs: {
        intake_id: asString(intakeId),
        packet_id: asString(normalizedPacket.packet_id),
        packet_stage: asString(normalizedPacket.stage),
        company: asString(normalizedPacket.company),
        owner: asString(normalizedPacket.owner || normalizedPacket.core?.execution?.owner),
        kpi_metric: asString(measurement.metric_name),
        kpi_baseline: asString(measurement.baseline),
        kpi_target: asString(measurement.target),
        kpi_window: asString(measurement.window),
        company_data: companyData,
        internal_data_notes: companyData.join(" | "),
        attachment_count: Array.isArray(normalizedPacket.provenance?.attachments)
          ? normalizedPacket.provenance.attachments.length
          : 0,
        source_count: Array.isArray(normalizedPacket.provenance?.sources)
          ? normalizedPacket.provenance.sources.length
          : 0,
      },
    },
  };
}

function buildSupplementalEvidencePrompt(inputs = {}) {
  const safeInputs = asObject(inputs, {});
  const nestedEvidence = asObject(safeInputs.external_evidence, {});
  const summaryLines = mergeUniqueStrings(
    toLooseStringList(safeInputs.external_evidence_summary_lines, 6),
    toLooseStringList(nestedEvidence.summary_lines, 6),
    6
  );
  const citationLines = Array.isArray(safeInputs.external_evidence_citations)
    ? safeInputs.external_evidence_citations
        .map((entry) => {
          const item = asObject(entry, {});
          const title = asString(item.title || item.name);
          const url = asString(item.url);
          if (!title && !url) return "";
          return `${title || "source"}${url ? ` - ${url}` : ""}`;
        })
        .filter(Boolean)
        .slice(0, 3)
    : [];
  const blocks = [];
  if (summaryLines.length) {
    blocks.push(`External evidence summary:\n- ${summaryLines.join("\n- ")}`);
  }
  if (citationLines.length) {
    blocks.push(`External evidence sources:\n- ${citationLines.join("\n- ")}`);
  }
  return blocks.join("\n\n");
}

function mergePacketBackedEvaluationInput(baseInput = {}, supplementalPayload = {}) {
  const base = asObject(baseInput, {});
  const supplemental = asObject(supplementalPayload, {});
  const baseContext = asObject(base.context, {});
  const supplementalContext = asObject(supplemental.context, {});
  const mergedInputs = {
    ...(asObject(baseContext.inputs, {}) || {}),
    ...(asObject(supplementalContext.inputs, {}) || {}),
  };
  const mergedConstraints = mergeUniqueStrings(
    toLooseStringList(baseContext.constraints, 12),
    toLooseStringList(supplementalContext.constraints, 12),
    12
  );
  const mergedOptions = mergeUniqueStrings(
    toLooseStringList(baseContext.options, 8),
    toLooseStringList(supplementalContext.options, 8),
    8
  );
  const promptParts = [asString(base.prompt), asString(supplemental.prompt), buildSupplementalEvidencePrompt(mergedInputs)].filter(Boolean);

  return {
    ...base,
    request_id: asString(supplemental.request_id, asString(base.request_id)),
    decision_type: asString(supplemental.decision_type, asString(base.decision_type)),
    prompt: promptParts.join("\n\n"),
    context: {
      goal: asString(baseContext.goal, asString(supplementalContext.goal)),
      constraints: mergedConstraints.length ? mergedConstraints : toLooseStringList(baseContext.constraints, 12),
      options: mergedOptions.length ? mergedOptions : toLooseStringList(baseContext.options, 8),
      inputs: mergedInputs,
    },
  };
}

async function loadPacketForEvaluation({ packetId = "", intakeId = "" } = {}) {
  const normalizedPacketId = asString(packetId);
  if (!normalizedPacketId) {
    return {
      ok: false,
      status: 400,
      code: "PACKET_ID_REQUIRED",
      error: "packet_id is required",
    };
  }

  const resolvedIntakeId = asString(intakeId) || deriveIntakeIdFromPacketId(normalizedPacketId);
  if (!resolvedIntakeId) {
    return {
      ok: false,
      status: 400,
      code: "PACKET_LOOKUP_UNSUPPORTED",
      error: "Unable to resolve intake for packet_id",
    };
  }

  const intakeResult = await pilotIntakeStorage.fetchPilotIntakeById({ intakeId: resolvedIntakeId });
  if (!intakeResult.ok) {
    return {
      ok: false,
      status: intakeResult.status || 404,
      code: intakeResult.status === 404 ? "PACKET_NOT_FOUND" : "PACKET_LOOKUP_FAILED",
      error: intakeResult.error || "Unable to load packet",
    };
  }

  const item = asObject(intakeResult.item, {});
  const packet =
    asObject(item.canonical_packet_json) ||
    asObject(item.packet_draft_json);
  const storedPacketId = asString(item.packet_id || packet?.packet_id);
  const stage = asString(item.packet_stage || packet?.stage).toLowerCase();
  const reviewStatus = asString(item.packet_review_status || packet?.review?.status).toLowerCase();

  if (!packet || !storedPacketId || storedPacketId !== normalizedPacketId) {
    return {
      ok: false,
      status: 404,
      code: "PACKET_NOT_FOUND",
      error: "Packet not found",
    };
  }

  if (!RUNNABLE_PACKET_STAGES.has(stage) && reviewStatus !== "validated") {
    return {
      ok: false,
      status: 409,
      code: "PACKET_NOT_RUN_READY",
      error: "Packet must be confirmed before analysis can run",
    };
  }

  return {
    ok: true,
    intakeId: resolvedIntakeId,
    item,
    packet,
    stage,
    reviewStatus,
  };
}

function attachPacketMeta(payload, packetContext = null, requestId = "", latencyMs = null) {
  if (!packetContext || !packetContext.packet) return payload;
  const source = asObject(payload, {});
  const meta = {
    ...(asObject(source.meta, {}) || {}),
    request_id: asString(source.meta?.request_id || requestId),
    packet_id: asString(packetContext.packet?.packet_id),
    intake_id: asString(packetContext.intakeId),
    packet_stage: asString(packetContext.stage),
    packet_review_status: asString(packetContext.reviewStatus),
  };
  if (Number.isFinite(Number(latencyMs)) && !Number.isFinite(Number(meta.latency_ms))) {
    meta.latency_ms = Number(latencyMs);
  }
  if (packetContext.persisted === true) {
    meta.packet_persisted = true;
  }
  return {
    ...source,
    meta,
    packet:
      packetContext.persisted === true && packetContext.packet && typeof packetContext.packet === "object"
        ? packetContext.packet
        : source.packet,
  };
}

async function persistDecisionRunToPacket(packetContext = null, decisionPayload = null, requestId = "") {
  if (!packetContext || !packetContext.packet || !packetContext.intakeId) {
    return { ok: false, skipped: true };
  }

  const decidedPacket = mergeDecisionRunIntoPacket(packetContext.packet, decisionPayload, {
    requestId,
    decidedAt: new Date().toISOString(),
  });
  if (!decidedPacket) {
    return { ok: false, skipped: true, error: "unable_to_merge_packet" };
  }

  const persistResult = await pilotIntakeStorage.updatePilotIntakePacket({
    intakeId: packetContext.intakeId,
    currentItem: packetContext.item,
    patch: {
      packet_stage: "decided",
      packet_version: asString(decidedPacket.schema_version),
      packet_draft_json: decidedPacket,
      packet_validation_json: decidedPacket.review,
      canonical_packet_json: decidedPacket,
      attachment_manifest_json: Array.isArray(decidedPacket.provenance?.attachments)
        ? decidedPacket.provenance.attachments
        : [],
      packet_review_status: asString(decidedPacket.review?.status, "validated"),
      packet_last_compiled_at: new Date().toISOString(),
    },
    actor: "system",
  });

  if (!persistResult.ok) {
    return {
      ok: false,
      skipped: false,
      error: persistResult.error || "packet_persist_failed",
      status: persistResult.status,
    };
  }

  return {
    ok: true,
    packet: decidedPacket,
    stage: "decided",
    reviewStatus: asString(decidedPacket.review?.status, "validated"),
  };
}

function metricMeta(base = {}) {
  const meta = { ...base };
  if (Number.isFinite(Number(meta.latency_ms))) {
    meta.latency_bucket = toLatencyBucket(Number(meta.latency_ms));
  }
  return meta;
}

function emitMetricEvent(eventName, meta = {}) {
  metric(eventName, metricMeta(meta));
  recordDecisionEvent(eventName, meta);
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

  if (!guardDecisionEvaluationRequest(req, res)) return;

  const body = parseJsonBody(req, res, { emptyValue: {} });
  if (body == null) return;

  const requestId = asString(body.request_id) || createRequestId("khreq");
  const startedAt = Date.now();
  const engineConfig = getDecisionEngineConfig();
  let packetContext = null;
  let decisionType = asString(body.decision_type, "generic");
  let evaluationInput = {
    ...body,
    request_id: requestId,
    decision_type: decisionType,
  };

  try {
    if (asString(body.packet_id)) {
      const loadedPacket = await loadPacketForEvaluation({
        packetId: body.packet_id,
        intakeId: body.intake_id,
      });
      if (!loadedPacket.ok) {
        const latencyMs = Date.now() - startedAt;
        emitMetricEvent("decision_eval_failed", {
          request_id: requestId,
          decision_type: decisionType,
          latency_ms: latencyMs,
          error_code: loadedPacket.code,
        });
        warn("decision_eval_packet_unavailable", {
          request_id: requestId,
          decision_type: decisionType,
          packet_id: asString(body.packet_id),
          error_code: loadedPacket.code,
        });
        return json(res, loadedPacket.status || 400, {
          ok: false,
          status: "failed",
          error_code: loadedPacket.code,
          error: loadedPacket.error,
          meta: {
            request_id: requestId,
            packet_id: asString(body.packet_id),
            intake_id: asString(body.intake_id || deriveIntakeIdFromPacketId(body.packet_id)),
            latency_ms: latencyMs,
          },
        });
      }
      packetContext = loadedPacket;
      evaluationInput = buildDecisionRequestFromPacket(loadedPacket.packet, {
        requestId,
        intakeId: loadedPacket.intakeId,
      });
      evaluationInput = mergePacketBackedEvaluationInput(evaluationInput, body);
      decisionType = asString(evaluationInput.decision_type, decisionType);
    }
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    emitMetricEvent("decision_eval_failed", {
      request_id: requestId,
      decision_type: decisionType,
      latency_ms: latencyMs,
      error_code: "PACKET_LOOKUP_FAILED",
    });
    error("decision_eval_packet_lookup_failed", {
      request_id: requestId,
      decision_type: decisionType,
      packet_id: asString(body.packet_id),
      latency_ms: latencyMs,
      err,
    });
    return json(res, 502, {
      ok: false,
      status: "failed",
      error_code: "PACKET_LOOKUP_FAILED",
      error: "Unable to load packet for evaluation",
      meta: {
        request_id: requestId,
        packet_id: asString(body.packet_id),
        latency_ms: latencyMs,
      },
    });
  }

  emitMetricEvent("decision_eval_started", { request_id: requestId, decision_type: decisionType });
  info("decision_eval_request_received", {
    request_id: requestId,
    decision_type: decisionType,
  });

  try {
    const normalizedRequest = normalizeDecisionRequest(evaluationInput);

    if (!normalizedRequest.ok) {
      const latencyMs = Date.now() - startedAt;
      emitMetricEvent(
        "decision_eval_failed",
        {
          request_id: requestId,
          decision_type: decisionType,
          latency_ms: latencyMs,
          error_code: normalizedRequest.code,
        }
      );
      warn("decision_eval_invalid_request", {
        request_id: requestId,
        decision_type: decisionType,
        errors: normalizedRequest.errors,
      });
      return json(res, 400, attachPacketMeta({
        ok: false,
        status: "failed",
        error_code: normalizedRequest.code,
        errors: normalizedRequest.errors,
        meta: {
          request_id: requestId,
          latency_ms: latencyMs,
        },
      }, packetContext, requestId, latencyMs));
    }

    if (!engineConfig.enabled) {
      const latencyMs = Date.now() - startedAt;
      const degradedDisabled = buildDecisionFallback({
        request: normalizedRequest.value,
        requestId,
        latencyMs,
        errorCode: "DECISION_ENGINE_V1_DISABLED",
      });
      emitMetricEvent("decision_eval_degraded", {
        request_id: requestId,
        decision_type: decisionType,
        latency_ms: latencyMs,
        error_code: "DECISION_ENGINE_V1_DISABLED",
      });
      warn("decision_eval_degraded_disabled", {
        request_id: requestId,
        decision_type: decisionType,
        error_code: "DECISION_ENGINE_V1_DISABLED",
      });
      if (packetContext) {
        const persisted = await persistDecisionRunToPacket(packetContext, degradedDisabled, requestId);
        if (persisted.ok) {
          packetContext = {
            ...packetContext,
            packet: persisted.packet,
            stage: persisted.stage,
            reviewStatus: persisted.reviewStatus,
            persisted: true,
          };
        } else if (!persisted.skipped) {
          warn("decision_eval_packet_persist_failed", {
            request_id: requestId,
            decision_type: decisionType,
            packet_id: asString(packetContext.packet?.packet_id),
            error_code: persisted.error || "packet_persist_failed",
          });
        }
      }
      return json(res, 200, attachPacketMeta({
        ok: true,
        ...degradedDisabled,
      }, packetContext, requestId, latencyMs));
    }

    const breakerState = getCircuitState(Date.now(), engineConfig);
    if (breakerState.open) {
      const latencyMs = Date.now() - startedAt;
      const degradedCircuitOpen = buildDecisionFallback({
        request: normalizedRequest.value,
        requestId,
        latencyMs,
        errorCode: "CIRCUIT_OPEN",
      });
      emitMetricEvent("decision_eval_degraded", {
        request_id: requestId,
        decision_type: decisionType,
        latency_ms: latencyMs,
        error_code: "CIRCUIT_OPEN",
      });
      warn("decision_eval_degraded_circuit_open", {
        request_id: requestId,
        decision_type: decisionType,
        error_code: "CIRCUIT_OPEN",
        breaker_remaining_ms: breakerState.remainingMs,
        breaker_recent_failures: breakerState.failureCount,
      });
      if (packetContext) {
        const persisted = await persistDecisionRunToPacket(packetContext, degradedCircuitOpen, requestId);
        if (persisted.ok) {
          packetContext = {
            ...packetContext,
            packet: persisted.packet,
            stage: persisted.stage,
            reviewStatus: persisted.reviewStatus,
            persisted: true,
          };
        } else if (!persisted.skipped) {
          warn("decision_eval_packet_persist_failed", {
            request_id: requestId,
            decision_type: decisionType,
            packet_id: asString(packetContext.packet?.packet_id),
            error_code: persisted.error || "packet_persist_failed",
          });
        }
      }
      return json(res, 200, attachPacketMeta({
        ok: true,
        ...degradedCircuitOpen,
      }, packetContext, requestId, latencyMs));
    }

    const upstream = await evaluateDecision(normalizedRequest.value, {
      requestId,
    });

    if (upstream.ok) {
      recordUpstreamSuccess(Date.now());
      const normalizedResponse = normalizeDecisionResponse(upstream.data, {
        request: normalizedRequest.value,
        requestId,
        latencyMs: upstream.latencyMs,
        upstreamRequestId: upstream.upstreamRequestId,
      });

      if (normalizedResponse.ok) {
        emitMetricEvent(
          "decision_eval_ok",
          {
            request_id: requestId,
            decision_type: decisionType,
            latency_ms: upstream.latencyMs,
            upstream_request_id: upstream.upstreamRequestId || "",
          }
        );
        info("decision_eval_ok", {
          request_id: requestId,
          decision_type: decisionType,
          upstream_request_id: upstream.upstreamRequestId || "",
          latency_ms: upstream.latencyMs,
        });
        if (packetContext) {
          const persisted = await persistDecisionRunToPacket(packetContext, normalizedResponse.value, requestId);
          if (persisted.ok) {
            packetContext = {
              ...packetContext,
              packet: persisted.packet,
              stage: persisted.stage,
              reviewStatus: persisted.reviewStatus,
              persisted: true,
            };
          } else if (!persisted.skipped) {
            warn("decision_eval_packet_persist_failed", {
              request_id: requestId,
              decision_type: decisionType,
              packet_id: asString(packetContext.packet?.packet_id),
              error_code: persisted.error || "packet_persist_failed",
            });
          }
        }
        return json(res, 200, attachPacketMeta({
          ok: true,
          ...normalizedResponse.value,
        }, packetContext, requestId, upstream.latencyMs));
      }

      const degradedFromNormalize = buildDecisionFallback({
        request: normalizedRequest.value,
        requestId,
        upstreamRequestId: upstream.upstreamRequestId,
        latencyMs: upstream.latencyMs,
        errorCode: normalizedResponse.code,
      });

      const breakerAfterNormalizeFailure = recordUpstreamFailure(
        normalizedResponse.code,
        Number(upstream.statusCode || 0),
        Date.now()
      );
      emitMetricEvent(
        "decision_eval_degraded",
        {
          request_id: requestId,
          decision_type: decisionType,
          latency_ms: upstream.latencyMs,
          upstream_request_id: upstream.upstreamRequestId || "",
          error_code: normalizedResponse.code,
        }
      );
      warn("decision_eval_degraded_normalize", {
        request_id: requestId,
        decision_type: decisionType,
        upstream_request_id: upstream.upstreamRequestId || "",
        error_code: normalizedResponse.code,
        breaker_open: breakerAfterNormalizeFailure.open,
        breaker_recent_failures: breakerAfterNormalizeFailure.failureCount,
        errors: normalizedResponse.errors,
      });
      if (packetContext) {
        const persisted = await persistDecisionRunToPacket(packetContext, degradedFromNormalize, requestId);
        if (persisted.ok) {
          packetContext = {
            ...packetContext,
            packet: persisted.packet,
            stage: persisted.stage,
            reviewStatus: persisted.reviewStatus,
            persisted: true,
          };
        } else if (!persisted.skipped) {
          warn("decision_eval_packet_persist_failed", {
            request_id: requestId,
            decision_type: decisionType,
            packet_id: asString(packetContext.packet?.packet_id),
            error_code: persisted.error || "packet_persist_failed",
          });
        }
      }
      return json(res, 200, attachPacketMeta({
        ok: true,
        ...degradedFromNormalize,
      }, packetContext, requestId, upstream.latencyMs));
    }

    const degraded = buildDecisionFallback({
      request: normalizedRequest.value,
      requestId,
      upstreamRequestId: upstream.upstreamRequestId,
      latencyMs: upstream.latencyMs,
      errorCode: upstream.error?.code || "UPSTREAM_ERROR",
    });

    const breakerAfterFailure = recordUpstreamFailure(
      upstream.error?.code || "UPSTREAM_ERROR",
      Number(upstream.statusCode || 0),
      Date.now()
    );
    emitMetricEvent(
      "decision_eval_degraded",
      {
        request_id: requestId,
        decision_type: decisionType,
        latency_ms: upstream.latencyMs,
        upstream_request_id: upstream.upstreamRequestId || "",
        error_code: degraded.meta.error_code,
      }
    );
    warn("decision_eval_degraded", {
      request_id: requestId,
      decision_type: decisionType,
      upstream_request_id: upstream.upstreamRequestId || "",
      error_code: degraded.meta.error_code,
      upstream_status: upstream.statusCode,
      breaker_open: breakerAfterFailure.open,
      breaker_recent_failures: breakerAfterFailure.failureCount,
    });
    if (packetContext) {
      const persisted = await persistDecisionRunToPacket(packetContext, degraded, requestId);
      if (persisted.ok) {
        packetContext = {
          ...packetContext,
          packet: persisted.packet,
          stage: persisted.stage,
          reviewStatus: persisted.reviewStatus,
          persisted: true,
        };
      } else if (!persisted.skipped) {
        warn("decision_eval_packet_persist_failed", {
          request_id: requestId,
          decision_type: decisionType,
          packet_id: asString(packetContext.packet?.packet_id),
          error_code: persisted.error || "packet_persist_failed",
        });
      }
    }

    return json(res, 200, attachPacketMeta({
      ok: true,
      ...degraded,
    }, packetContext, requestId, upstream.latencyMs));
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    emitMetricEvent(
      "decision_eval_failed",
      {
        request_id: requestId,
        decision_type: decisionType,
        latency_ms: latencyMs,
        error_code: "INTERNAL_ERROR",
      }
    );
    error("decision_eval_failed_internal", {
      request_id: requestId,
      decision_type: decisionType,
      latency_ms: latencyMs,
      err,
    });
    return json(res, 500, attachPacketMeta({
      ok: false,
      status: "failed",
      error_code: "INTERNAL_ERROR",
      error: "Decision evaluation failed",
      meta: {
        request_id: requestId,
        latency_ms: latencyMs,
      },
    }, packetContext, requestId, latencyMs));
  }
};

module.exports.buildDecisionRequestFromPacket = buildDecisionRequestFromPacket;
module.exports.loadPacketForEvaluation = loadPacketForEvaluation;
