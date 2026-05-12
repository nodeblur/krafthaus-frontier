const { json, parseJsonBody, asString } = require("../lib/http");
const { resolveClerkSession } = require("../lib/clerk-session");
const { isOriginAllowed } = require("../lib/pilot-intake/guards");
const {
  fetchPilotIntakeById,
  updatePilotIntakeLifecycle,
  updatePilotIntakePacket,
} = require("../lib/pilot-intake/storage");
const { notifyPilotIntake, notifyPilotSubmitter, notifyPilotLifecycle } = require("../lib/pilot-intake/notify");
const { consumeWorkspaceCredit } = require("../lib/workspace-credits");
const { getDeliveryEtaIso } = require("../lib/decision-delivery-window");
const { applyDerivedDecisionOwner } = require("../lib/decision-owner");
const packetValidator = require("./decision-packet-validate");
const decisionEvaluateHandler = require("./decision-evaluate");

function pickFirst(value) {
  if (Array.isArray(value)) return value.length ? value[0] : "";
  return value;
}

function getBaseUrl(req) {
  const proto = asString(pickFirst(req?.headers?.["x-forwarded-proto"])) || "https";
  const host = asString(pickFirst(req?.headers?.["x-forwarded-host"])) || asString(req?.headers?.host);
  if (!host) return "";
  return `${proto}://${host}`;
}

function resolveWorkspaceUrl(req) {
  const fromEnv = asString(process.env.KRAFTHAUS_WORKSPACE_BASE_URL).replace(/\/$/, "");
  if (fromEnv) return fromEnv;
  const baseUrl = getBaseUrl(req);
  if (!baseUrl) return "";
  return `${baseUrl}/workspace`;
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
    source: asString(item.source || "unknown"),
  };
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function normalizeLifecycleStatus(value) {
  return asString(value).toLowerCase() || "submitted";
}

function normalizePaymentStatus(value) {
  return asString(value).toLowerCase() || "pending";
}

function normalizePacketStage(value) {
  return asString(value).toLowerCase() || "draft";
}

function isPaymentCleared(value) {
  return ["paid", "waived", "not_required"].includes(normalizePaymentStatus(value));
}

function isDeliveredItem(item = {}) {
  const lifecycle = normalizeLifecycleStatus(item.lifecycle_status);
  return lifecycle === "delivered" || lifecycle === "closed" || Boolean(asString(item.delivered_at));
}

function appendTimelineEvent(item = {}, type, detail) {
  const timeline = Array.isArray(item.lifecycle_timeline) ? item.lifecycle_timeline.slice(-39) : [];
  timeline.push({
    ts: new Date().toISOString(),
    type: asString(type) || "status_changed",
    detail: asString(detail),
  });
  return timeline.slice(-40);
}

function mergeLifecycleItem(previousItem = {}, updateItem = {}) {
  return {
    ...previousItem,
    ...(updateItem && typeof updateItem === "object" ? updateItem : {}),
  };
}

function buildDecisionSnapshot(previousSnapshot, decisionRun = null) {
  const snapshot = asObject(previousSnapshot) ? { ...previousSnapshot } : {};
  if (decisionRun && decisionRun.ok) {
    snapshot.status = asString(decisionRun.status, "ok");
    snapshot.engine = asString(decisionRun.engine, "decide");
    snapshot.decision = asObject(decisionRun.decision) || {};
    snapshot.scorecard = Array.isArray(decisionRun.scorecard) ? decisionRun.scorecard.slice(0, 6) : [];
    snapshot.tradeoffs = Array.isArray(decisionRun.tradeoffs) ? decisionRun.tradeoffs.slice(0, 8) : [];
    snapshot.next_actions = Array.isArray(decisionRun.next_actions) ? decisionRun.next_actions.slice(0, 8) : [];
    snapshot.citations = Array.isArray(decisionRun.citations) ? decisionRun.citations.slice(0, 8) : [];
    snapshot.meta = asObject(decisionRun.meta) || {};
  }
  snapshot.updated_at = new Date().toISOString();
  return snapshot;
}

function createJsonCaptureResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: "",
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
    },
    end(value = "") {
      this.body = String(value || "");
      return this.body;
    },
  };
}

async function invokeDecisionEvaluation(payload) {
  const req = {
    method: "POST",
    body: payload,
    headers: {},
  };
  const res = createJsonCaptureResponse();
  await decisionEvaluateHandler(req, res);
  let body = {};
  try {
    body = res.body ? JSON.parse(res.body) : {};
  } catch {
    body = { ok: false, error: "Invalid evaluation response." };
  }
  return {
    statusCode: Number(res.statusCode || 0),
    body,
  };
}

async function refreshPilotIntake(intakeId) {
  const result = await fetchPilotIntakeById({ intakeId });
  if (!result.ok) return result;
  return {
    ok: true,
    mode: result.mode,
    item: result.item || {},
  };
}

async function applyLifecycleUpdate({ intakeId, currentItem, patch, actor = "system", timelineEvent = null }) {
  const updatePatch = {
    ...patch,
  };
  if (timelineEvent && typeof timelineEvent === "object") {
    updatePatch.lifecycle_timeline = appendTimelineEvent(
      currentItem,
      timelineEvent.type,
      timelineEvent.detail
    );
  }

  const result = await updatePilotIntakeLifecycle({
    intakeId,
    patch: updatePatch,
    actor,
  });

  if (!result.ok) return result;
  return {
    ok: true,
    item: mergeLifecycleItem(currentItem, result.item),
  };
}

async function resolveOptionalClerkSession(req) {
  try {
    const session = await resolveClerkSession(req);
    return session.ok ? session : null;
  } catch {
    return null;
  }
}

async function automateWorkspaceRun({ req, intakeId, packet, item }) {
  const session = await resolveOptionalClerkSession(req);
  if (!session) {
    return {
      attempted: false,
      lifecycleStatus: normalizeLifecycleStatus(item.lifecycle_status),
      paymentStatus: normalizePaymentStatus(item.payment_status),
      packetStage: normalizePacketStage(item.packet_stage || packet.stage),
      creditsRemaining: null,
      lifecycleNotified: false,
    };
  }

  let currentItem = item;
  const workspaceUrl = resolveWorkspaceUrl(req);
  const company = asString(currentItem.company);
  const email = asString(currentItem.email);
  const kpiBriefCount = Number.isFinite(Number(currentItem.kpi_brief_count)) ? Number(currentItem.kpi_brief_count) : 1;
  const packetId = asString(packet.packet_id || currentItem.packet_id);

  if (isDeliveredItem(currentItem)) {
    return {
      attempted: true,
      delivered: true,
      lifecycleStatus: normalizeLifecycleStatus(currentItem.lifecycle_status),
      paymentStatus: normalizePaymentStatus(currentItem.payment_status),
      packetStage: normalizePacketStage(currentItem.packet_stage || packet.stage),
      creditsRemaining: null,
      lifecycleNotified: false,
    };
  }

  const nowIso = new Date().toISOString();
  let creditResult = {
    ok: true,
    consumed: false,
    idempotent: false,
    creditsRemaining: null,
  };

  if (!isPaymentCleared(currentItem.payment_status)) {
    creditResult = await consumeWorkspaceCredit({
      userId: session.userId,
      email: session.email || email,
      intakeId,
      quantity: 1,
    });

    if (!creditResult.ok && creditResult.code === "INSUFFICIENT_CREDITS") {
      const waitingUpdate = await applyLifecycleUpdate({
        intakeId,
        currentItem,
        actor: "system",
        patch: {
          lifecycle_status: "payment_pending",
          payment_status: "pending",
          scope_confirmed_at: asString(currentItem.scope_confirmed_at) || nowIso,
        },
        timelineEvent: {
          type: "credits_pending",
          detail: "Packet confirmed, but workspace credits are not available yet.",
        },
      });
      if (waitingUpdate.ok) currentItem = waitingUpdate.item;

      const lifecycleNotify = await notifyPilotLifecycle({
        lifecycleType: "scope_confirmed",
        intakeId,
        company,
        kpiBriefCount,
        email,
        workspaceUrl,
      }).catch(() => ({ notified: false }));

      return {
        attempted: true,
        delivered: false,
        lifecycleStatus: "payment_pending",
        paymentStatus: "pending",
        packetStage: "run_ready",
        creditsRemaining: creditResult.creditsRemaining ?? 0,
        lifecycleNotified: Boolean(lifecycleNotify?.notified),
        automationState: "payment_pending",
      };
    }

    if (!creditResult.ok) {
      const blockedUpdate = await applyLifecycleUpdate({
        intakeId,
        currentItem,
        actor: "system",
        patch: {
          lifecycle_status: "needs_attention",
          scope_confirmed_at: asString(currentItem.scope_confirmed_at) || nowIso,
        },
        timelineEvent: {
          type: "credit_check_failed",
          detail: creditResult.error || "Unable to verify workspace credits for auto-run.",
        },
      });
      if (blockedUpdate.ok) currentItem = blockedUpdate.item;
      return {
        attempted: true,
        delivered: false,
        lifecycleStatus: "needs_attention",
        paymentStatus: normalizePaymentStatus(currentItem.payment_status),
        packetStage: normalizePacketStage(currentItem.packet_stage || packet.stage),
        creditsRemaining: null,
        lifecycleNotified: false,
        automationState: "needs_attention",
      };
    }
  }

  const executionUpdate = await applyLifecycleUpdate({
    intakeId,
    currentItem,
    actor: "system",
    patch: {
      lifecycle_status: "in_execution",
      payment_status: isPaymentCleared(currentItem.payment_status) ? currentItem.payment_status : "paid",
      scope_confirmed_at: asString(currentItem.scope_confirmed_at) || nowIso,
      payment_confirmed_at: asString(currentItem.payment_confirmed_at) || nowIso,
      execution_started_at: asString(currentItem.execution_started_at) || nowIso,
    },
    timelineEvent: {
      type: creditResult.consumed ? "credit_consumed" : "execution_started",
      detail: creditResult.consumed
        ? "1 workspace credit consumed and the decision run started automatically."
        : "Decision run started automatically from the confirmed packet.",
    },
  });
  if (!executionUpdate.ok) {
    return {
      attempted: true,
      delivered: false,
      lifecycleStatus: "needs_attention",
      paymentStatus: normalizePaymentStatus(currentItem.payment_status),
      packetStage: normalizePacketStage(currentItem.packet_stage || packet.stage),
      creditsRemaining: creditResult.creditsRemaining,
      lifecycleNotified: false,
      automationState: "needs_attention",
    };
  }
  currentItem = executionUpdate.item;

  await updatePilotIntakePacket({
    intakeId,
    patch: {
      packet_stage: "analysis_running",
      packet_last_compiled_at: new Date().toISOString(),
    },
    actor: "system",
  }).catch(() => null);

  const evaluation = await invokeDecisionEvaluation({
    request_id: `kh-auto-${intakeId}-${Date.now().toString(36)}`,
    intake_id: intakeId,
    packet_id: packetId,
  });

  if (evaluation.statusCode >= 400 || !evaluation.body || evaluation.body.ok === false) {
    const evaluationFailure = await applyLifecycleUpdate({
      intakeId,
      currentItem,
      actor: "system",
      patch: {
        lifecycle_status: "needs_attention",
      },
      timelineEvent: {
        type: "decision_failed",
        detail: asString(evaluation.body?.error) || `Decision evaluation failed (${evaluation.statusCode}).`,
      },
    });
    if (evaluationFailure.ok) currentItem = evaluationFailure.item;
    return {
      attempted: true,
      delivered: false,
      lifecycleStatus: "needs_attention",
      paymentStatus: normalizePaymentStatus(currentItem.payment_status),
      packetStage: "run_ready",
      creditsRemaining: creditResult.creditsRemaining,
      lifecycleNotified: false,
      automationState: "needs_attention",
    };
  }

  const latestAfterRun = await refreshPilotIntake(intakeId);
  if (!latestAfterRun.ok) {
    return {
      attempted: true,
      delivered: false,
      lifecycleStatus: "needs_attention",
      paymentStatus: normalizePaymentStatus(currentItem.payment_status),
      packetStage: "decided",
      creditsRemaining: creditResult.creditsRemaining,
      lifecycleNotified: false,
      automationState: "needs_attention",
    };
  }
  currentItem = latestAfterRun.item;

  const decisionRun = evaluation.body;
  const decisionSnapshot = buildDecisionSnapshot(currentItem.decision_snapshot, decisionRun);
  const degraded = asString(decisionRun.status).toLowerCase() === "degraded";
  if (degraded) {
    const reviewUpdate = await applyLifecycleUpdate({
      intakeId,
      currentItem,
      actor: "system",
      patch: {
        lifecycle_status: "needs_attention",
        decision_snapshot: decisionSnapshot,
      },
      timelineEvent: {
        type: "quality_review_required",
        detail: "Decision run completed in degraded mode and needs operator review before delivery.",
      },
    });
    if (reviewUpdate.ok) currentItem = reviewUpdate.item;
    return {
      attempted: true,
      delivered: false,
      lifecycleStatus: "needs_attention",
      paymentStatus: normalizePaymentStatus(currentItem.payment_status),
      packetStage: "decided",
      creditsRemaining: creditResult.creditsRemaining,
      lifecycleNotified: false,
      automationState: "needs_attention",
    };
  }

  const analysisCompletedUpdate = await applyLifecycleUpdate({
    intakeId,
    currentItem,
    actor: "system",
    patch: {
      lifecycle_status: "in_execution",
      payment_status: isPaymentCleared(currentItem.payment_status) ? currentItem.payment_status : "paid",
      decision_snapshot: decisionSnapshot,
    },
    timelineEvent: {
      type: "analysis_completed",
      detail: "Decision run finished. Memo release stays locked until the full 60-minute ETA has elapsed.",
    },
  });
  if (analysisCompletedUpdate.ok) {
    currentItem = analysisCompletedUpdate.item;
  }

  await updatePilotIntakePacket({
    intakeId,
    patch: {
      packet_stage: "decided",
      packet_last_compiled_at: new Date().toISOString(),
    },
    actor: "system",
  }).catch(() => null);

  const lifecycleNotify = await notifyPilotLifecycle({
    lifecycleType: "payment_confirmed",
    intakeId,
    company,
    kpiBriefCount,
    email,
    workspaceUrl,
  }).catch(() => ({ notified: false }));

  return {
    attempted: true,
    delivered: false,
    lifecycleStatus: "in_execution",
    paymentStatus: normalizePaymentStatus(currentItem.payment_status || "paid"),
    packetStage: "decided",
    creditsRemaining: creditResult.creditsRemaining,
    lifecycleNotified: Boolean(lifecycleNotify?.notified),
    automationState: "analysis_running",
    executionStartedAt: asString(currentItem.execution_started_at) || nowIso,
    deliveryEtaAt: getDeliveryEtaIso({
      ...currentItem,
      execution_started_at: asString(currentItem.execution_started_at) || nowIso,
    }),
  };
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

  if (!isOriginAllowed(req)) {
    return json(res, 403, { ok: false, error: "Origin not allowed" });
  }

  const body = parseJsonBody(req, res);
  if (body == null) return;

  const intakeId = asString(body.intakeId || body.intake_id);
  const packetInput = body.packet && typeof body.packet === "object" ? body.packet : null;
  if (!intakeId || !packetInput) {
    return json(res, 400, { ok: false, error: "Missing intakeId or packet" });
  }

  const validatePacketV2ByStage =
    typeof packetValidator.validatePacketV2ByStage === "function" ? packetValidator.validatePacketV2ByStage : null;
  if (!validatePacketV2ByStage) {
    return json(res, 503, { ok: false, error: "Packet validator is unavailable" });
  }

  const packet = applyDerivedDecisionOwner(
    {
      ...packetInput,
      stage: "run_ready",
      review: packetInput.review && typeof packetInput.review === "object" ? { ...packetInput.review } : {},
    },
    {
      company: asString(packetInput.company),
      decisionType: asString(packetInput.decision_type || packetInput.decisionType),
      metricName: asString(packetInput?.core?.measurement?.metric_name),
    }
  );
  const validation = validatePacketV2ByStage(packet, "run_ready");
  const review = {
    status: validation.errors.length ? "blocked" : "validated",
    blockers: validation.errors.map((entry) => asString(entry.message)).filter(Boolean),
    warnings: Array.isArray(validation.warnings) ? validation.warnings : [],
    missing_fields: validation.errors.map((entry) => asString(entry.path)).filter(Boolean),
    field_origins:
      packet.review && typeof packet.review.field_origins === "object" ? packet.review.field_origins : {},
  };

  packet.review = review;
  if (validation.errors.length) {
    await updatePilotIntakePacket({
      intakeId,
      patch: {
        packet_stage: "review_required",
        packet_version: asString(packet.schema_version),
        packet_draft_json: packet,
        packet_validation_json: review,
        packet_review_status: review.status,
        packet_last_compiled_at: new Date().toISOString(),
      },
      actor: "system",
    }).catch(() => null);

    return json(res, 422, {
      ok: false,
      packetId: asString(packet.packet_id),
      packetStage: "review_required",
      packetReviewStatus: review.status,
      review,
    });
  }

  const persistResult = await updatePilotIntakePacket({
    intakeId,
    patch: {
      packet_stage: "run_ready",
      packet_version: asString(packet.schema_version),
      packet_draft_json: packet,
      packet_validation_json: review,
      canonical_packet_json: packet,
      attachment_manifest_json: Array.isArray(packet.provenance?.attachments) ? packet.provenance.attachments : [],
      packet_review_status: review.status,
      packet_confirmed_at: new Date().toISOString(),
      packet_last_compiled_at: new Date().toISOString(),
    },
    actor: "system",
  });

  if (!persistResult.ok) {
    return json(res, persistResult.status, { ok: false, error: persistResult.error });
  }

  const intakeResult = await fetchPilotIntakeById({ intakeId });
  if (!intakeResult.ok) {
    return json(res, 200, {
      ok: true,
      intakeId,
      packetId: asString(packet.packet_id),
      packetStage: "run_ready",
      packetReviewStatus: review.status,
      review,
      notified: false,
      submitterNotified: false,
    });
  }

  const payload = buildPayloadFromStoredItem(intakeResult.item);
  const submittedAt = asString(intakeResult.item?.submitted_at) || new Date().toISOString();
  const notifyResult = await notifyPilotIntake({
    intakeId,
    submittedAt,
    payload,
    storageResult: {
      stored: true,
      mode: asString(intakeResult.mode || "supabase"),
    },
  });
  const automationResult = await automateWorkspaceRun({
    req,
    intakeId,
    packet,
    item: intakeResult.item || {},
  });

  let submitterNotifyResult = { notified: false };
  if (!automationResult.attempted) {
    submitterNotifyResult = await notifyPilotSubmitter({
      intakeId,
      submittedAt,
      payload,
      workspaceUrl: resolveWorkspaceUrl(req),
    });
  }

  return json(res, 200, {
    ok: true,
    intakeId,
    packetId: asString(packet.packet_id),
    packetStage: automationResult.packetStage || "run_ready",
    packetReviewStatus: review.status,
    review,
    lifecycleStatus: automationResult.lifecycleStatus || normalizeLifecycleStatus(intakeResult.item?.lifecycle_status),
    paymentStatus: automationResult.paymentStatus || normalizePaymentStatus(intakeResult.item?.payment_status),
    creditsRemaining:
      Number.isFinite(Number(automationResult.creditsRemaining)) ? Number(automationResult.creditsRemaining) : null,
    automation: {
      attempted: Boolean(automationResult.attempted),
      delivered: Boolean(automationResult.delivered),
      state: asString(automationResult.automationState),
    },
    executionStartedAt: asString(automationResult.executionStartedAt),
    deliveryEtaAt: asString(automationResult.deliveryEtaAt),
    notified: notifyResult.notified,
    submitterNotified: submitterNotifyResult.notified,
    lifecycleNotified: Boolean(automationResult.lifecycleNotified),
  });
};
