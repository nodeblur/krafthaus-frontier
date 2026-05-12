const { json, asString } = require("../lib/http");
const { resolveClerkSession } = require("../lib/clerk-session");
const { fetchPilotIntakeById } = require("../lib/pilot-intake/storage");
const { finalizeDeferredDecisionDelivery } = require("../lib/finalize-deferred-delivery");
const { getDeliveryEtaIso, getRemainingDeliveryMs, isDecisionDeliveryDue } = require("../lib/decision-delivery-window");
const DECISION_READY_STALE_MS = 2 * 60 * 60 * 1000;

function pickFirst(value) {
  if (Array.isArray(value)) {
    return value.length ? value[0] : "";
  }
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

function normalizeLifecycleStatus(value) {
  const status = asString(value).toLowerCase();
  if (!status) return "submitted";
  return status;
}

function normalizePaymentStatus(value) {
  const status = asString(value).toLowerCase();
  if (!status) return "pending";
  return status;
}

function normalizePacketStage(value) {
  const stage = asString(value).toLowerCase();
  if (!stage) return "draft";
  return stage;
}

function normalizePacketReviewStatus(value) {
  const status = asString(value).toLowerCase();
  if (!status) return "review_required";
  return status;
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function parseTimestamp(value) {
  const date = new Date(asString(value));
  const time = date.getTime();
  return Number.isFinite(time) ? time : 0;
}

function formatEtaLabel(value) {
  const raw = asString(value);
  if (!raw) return "";
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
      timeZoneName: "short",
    }).format(date);
  } catch {
    return raw;
  }
}

function isDecisionReadyStale(item = {}) {
  const anchorMs =
    parseTimestamp(item.packet_last_compiled_at) ||
    parseTimestamp(item.last_update_at) ||
    parseTimestamp(item.packet_confirmed_at) ||
    parseTimestamp(item.submitted_at || item.created_at);
  if (!anchorMs) return false;
  return Date.now() - anchorMs >= DECISION_READY_STALE_MS;
}

function readPacketInfo(item = {}) {
  const snapshot = asObject(item.decision_snapshot);
  const packetState = asObject(snapshot?.packet_state);
  const draftPacket = asObject(item.packet_draft_json) || asObject(packetState?.packet_draft);
  const canonicalPacket = asObject(item.canonical_packet_json) || asObject(packetState?.canonical_packet);
  const packet = canonicalPacket || draftPacket || null;
  const review =
    asObject(item.packet_validation_json) ||
    asObject(packetState?.review) ||
    asObject(packet?.review);
  return {
    packet_id: asString(item.packet_id || packetState?.packet_id || packet?.packet_id),
    stage: normalizePacketStage(item.packet_stage || packetState?.packet_stage || packet?.stage),
    review_status: normalizePacketReviewStatus(item.packet_review_status || packetState?.packet_review_status || review?.status),
    question: asString(packet?.core?.question),
    owner: asString(packet?.owner || packet?.core?.execution?.owner),
    blockers: Array.isArray(review?.blockers) ? review.blockers.map((entry) => asString(entry)).filter(Boolean) : [],
    warnings: Array.isArray(review?.warnings) ? review.warnings.map((entry) => asString(entry)).filter(Boolean) : [],
    missing_fields: Array.isArray(review?.missing_fields)
      ? review.missing_fields.map((entry) => asString(entry)).filter(Boolean)
      : [],
  };
}

function isPaymentCleared(paymentStatus) {
  return ["paid", "waived", "not_required"].includes(normalizePaymentStatus(paymentStatus));
}

function isScopeComplete(status) {
  return ["scope_confirmed", "payment_pending", "payment_confirmed", "in_execution", "delivered", "closed"].includes(
    normalizeLifecycleStatus(status)
  );
}

function isExecutionStarted(status) {
  return ["in_execution", "delivered", "closed"].includes(normalizeLifecycleStatus(status));
}

function isDelivered(status) {
  return ["delivered", "closed"].includes(normalizeLifecycleStatus(status));
}

function buildCurrentStatusMessage(item) {
  const status = normalizeLifecycleStatus(item.lifecycle_status);
  const payment = normalizePaymentStatus(item.payment_status);
  const packet = readPacketInfo(item);
  const etaLabel = formatEtaLabel(getDeliveryEtaIso(item));

  if (status === "submitted") {
    if (packet.review_status === "blocked") {
      return packet.blockers[0]
        ? `Packet review required. ${packet.blockers[0]}`
        : "Packet review required before analysis can start.";
    }
    if (packet.stage === "decided") {
      return isDecisionReadyStale(item)
        ? "Decision run finished, but memo delivery stalled and needs review."
        : "Decision run finished. Memo delivery handoff is next.";
    }
    if (packet.stage === "run_ready" || packet.review_status === "validated") {
      return "Packet locked. Waiting for credit confirmation or execution handoff before the run starts.";
    }
    if (packet.stage === "review_required") {
      return "Packet review is in progress. The run has not started yet.";
    }
    return "Request received. Packet review happens before the run starts.";
  }
  if (status === "scope_confirmed" || status === "payment_pending") {
    return isPaymentCleared(payment)
      ? "Packet locked and credits are available. Execution handoff starts next."
      : "Packet locked. Waiting for credit confirmation before execution starts.";
  }
  if (status === "payment_confirmed") {
    return etaLabel
      ? `Credits confirmed. Decision run is live. Memo release is scheduled for ${etaLabel}.`
      : "Credits confirmed. Decision run is live. Memo release is scheduled exactly 60 minutes after the run starts.";
  }
  if (status === "in_execution") {
    return etaLabel
      ? `Decision run live. Evidence review is complete, and the memo unlocks at ${etaLabel}.`
      : "Decision run live. Evidence review is complete, and the memo unlocks exactly 60 minutes after the run started.";
  }
  if (status === "delivered") {
    return "Ready. Decision memo and audit trace are available.";
  }
  if (status === "closed") {
    return "Closed. Decision memo is complete.";
  }
  if (status === "needs_attention") {
    return "Needs attention. Operator is reviewing updates for this decision request.";
  }

  return "Status is being updated by the operator.";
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
    asString(req?.query?.slug);

  if (!intakeId) {
    return json(res, 400, { ok: false, error: "Missing intakeId" });
  }

  const result = await fetchPilotIntakeById({ intakeId });
  if (!result.ok) {
    return json(res, result.status || 502, {
      ok: false,
      error: result.error || "Unable to load decision status",
    });
  }

  let item = result.item || {};
  const sessionUserId = asString(session.userId);
  const sessionEmail = normalizeEmail(session.email);
  const itemUserId = asString(item.clerk_user_id);
  const itemEmail = normalizeEmail(item.email);
  const ownsByUserId = Boolean(sessionUserId && itemUserId && sessionUserId === itemUserId);
  const ownsByEmail = Boolean(sessionEmail && itemEmail && sessionEmail === itemEmail);
  if (!ownsByUserId && !ownsByEmail) {
    return json(res, 404, {
      ok: false,
      code: "DECISION_NOT_FOUND",
      error: "Decision not found.",
    });
  }

  if (isDecisionDeliveryDue(item)) {
    const proto = asString(pickFirst(req?.headers?.["x-forwarded-proto"])) || "https";
    const host = asString(pickFirst(req?.headers?.["x-forwarded-host"])) || asString(req?.headers?.host);
    const workspaceUrl = host ? `${proto}://${host}/workspace` : "";
    const finalizeResult = await finalizeDeferredDecisionDelivery({
      intakeId,
      item,
      actor: "system",
      workspaceUrl,
    });
    if (finalizeResult.ok && finalizeResult.item) {
      item = finalizeResult.item;
    }
  }
  const lifecycleStatus = normalizeLifecycleStatus(item.lifecycle_status);
  const paymentStatus = normalizePaymentStatus(item.payment_status);
  const packet = readPacketInfo(item);
  const paymentCleared = isPaymentCleared(paymentStatus);
  const scopeComplete = isScopeComplete(lifecycleStatus) || Boolean(asString(item.scope_confirmed_at));
  const executionStarted =
    isExecutionStarted(lifecycleStatus) ||
    Boolean(asString(item.execution_started_at)) ||
    packet.stage === "decided";
  const delivered = isDelivered(lifecycleStatus) || Boolean(asString(item.delivered_at));

  return json(res, 200, {
    ok: true,
    intake: {
      intake_id: asString(item.intake_id),
      lifecycle_status: lifecycleStatus,
      payment_status: paymentStatus,
      payment_link: asString(item.payment_link),
      target_date: asString(item.target_date),
      kpi_brief_count: Number.isFinite(Number(item.kpi_brief_count)) ? Number(item.kpi_brief_count) : 1,
      submitted_at: asString(item.submitted_at || item.created_at),
      packet: {
        packet_id: packet.packet_id,
        stage: packet.stage,
        review_status: packet.review_status,
        question: packet.question,
        owner: packet.owner,
        blockers: packet.blockers,
        warnings: packet.warnings,
        missing_fields: packet.missing_fields,
      },
      scope_confirmed_at: asString(item.scope_confirmed_at),
      payment_confirmed_at: asString(item.payment_confirmed_at),
      execution_started_at: asString(item.execution_started_at),
      delivery_eta_at: getDeliveryEtaIso(item),
      delivery_remaining_ms: Math.max(0, getRemainingDeliveryMs(item)),
      delivered_at: asString(item.delivered_at),
      report_pdf_url: asString(item.report_pdf_url),
      report_pdf_filename: asString(item.report_pdf_filename),
      last_update_at: asString(item.last_update_at),
      lifecycle_timeline: Array.isArray(item.lifecycle_timeline)
        ? item.lifecycle_timeline
            .map((event) => ({
              ts: asString(event?.ts),
              type: asString(event?.type),
              detail: asString(event?.detail),
            }))
            .filter((event) => event.ts && event.type)
            .slice(-24)
        : [],
      milestones: {
        submitted: true,
        packet_compiled: Boolean(packet.packet_id),
        packet_confirmed: packet.stage === "run_ready" || packet.review_status === "validated",
        scope_confirmed: scopeComplete,
        payment_confirmed: paymentCleared,
        execution: executionStarted,
        delivered,
      },
      current_message: buildCurrentStatusMessage(item),
    },
  });
};
