const { json, parseJsonBody, asString } = require("../lib/http");
const { authorizeAdminRequest } = require("../lib/admin-auth");
const { fetchPilotIntakeById, updatePilotIntakeLifecycle } = require("../lib/pilot-intake/storage");
const { notifyPilotLifecycle } = require("../lib/pilot-intake/notify");

const ALLOWED_LIFECYCLE_STATUS = new Set([
  "submitted",
  "scope_confirmed",
  "payment_pending",
  "payment_confirmed",
  "in_execution",
  "needs_attention",
  "delivered",
  "closed",
]);

const ALLOWED_PAYMENT_STATUS = new Set(["pending", "paid", "waived", "failed", "refunded", "not_required"]);
const PAYMENT_REQUIRED_CLEAR_STATUSES = new Set(["paid", "waived", "not_required"]);
const EXECUTION_REQUIRED_STATUSES = new Set(["in_execution", "delivered", "closed"]);

function pickFirst(value) {
  if (Array.isArray(value)) {
    return value.length ? value[0] : "";
  }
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

function resolveStripeLinkByBriefCount(kpiBriefCount) {
  const count = Number.parseInt(asString(String(kpiBriefCount || "")), 10);
  if (count === 5) return asString(process.env.KRAFTHAUS_STRIPE_PAYMENT_LINK_5KPI);
  if (count === 10) return asString(process.env.KRAFTHAUS_STRIPE_PAYMENT_LINK_10KPI);
  if (count === 1) return asString(process.env.KRAFTHAUS_STRIPE_PAYMENT_LINK_1KPI);
  return asString(process.env.KRAFTHAUS_STRIPE_PAYMENT_LINK_DEFAULT);
}

function normalizeTimelineEvent(event, fallbackTs) {
  if (!event || typeof event !== "object") return null;
  const type = asString(event.type || "status_changed").toLowerCase();
  const detail = asString(event.detail);
  const ts = asString(event.ts || fallbackTs || new Date().toISOString());
  if (!type) return null;
  return { ts, type, detail };
}

function buildPatchFromBody(body, existingItem) {
  const patch = {};

  if (body.lifecycle_status !== undefined || body.status !== undefined) {
    const lifecycleStatus = asString(body.lifecycle_status || body.status).toLowerCase();
    if (!ALLOWED_LIFECYCLE_STATUS.has(lifecycleStatus)) {
      return { ok: false, status: 400, error: "Invalid lifecycle status" };
    }
    patch.lifecycle_status = lifecycleStatus;
  }

  if (body.payment_status !== undefined || body.paymentStatus !== undefined) {
    const paymentStatus = asString(body.payment_status || body.paymentStatus).toLowerCase();
    if (!ALLOWED_PAYMENT_STATUS.has(paymentStatus)) {
      return { ok: false, status: 400, error: "Invalid payment status" };
    }
    patch.payment_status = paymentStatus;
  }

  if (body.payment_link !== undefined || body.paymentLink !== undefined) {
    patch.payment_link = asString(body.payment_link || body.paymentLink) || null;
  }

  if (body.report_pdf_url !== undefined || body.reportPdfUrl !== undefined) {
    patch.report_pdf_url = asString(body.report_pdf_url || body.reportPdfUrl) || null;
  }

  if (body.report_pdf_filename !== undefined || body.reportPdfFilename !== undefined) {
    patch.report_pdf_filename = asString(body.report_pdf_filename || body.reportPdfFilename) || null;
  }

  if (body.admin_notes !== undefined || body.adminNotes !== undefined) {
    patch.admin_notes = asString(body.admin_notes || body.adminNotes) || null;
  }

  if (body.decision_snapshot !== undefined || body.decisionSnapshot !== undefined) {
    const snapshot = body.decision_snapshot ?? body.decisionSnapshot;
    patch.decision_snapshot = snapshot && typeof snapshot === "object" ? snapshot : null;
  }

  const nowIso = new Date().toISOString();

  const timelineBase = Array.isArray(existingItem?.lifecycle_timeline) ? existingItem.lifecycle_timeline.slice(-39) : [];
  const timelineFromBody = Array.isArray(body.lifecycle_timeline)
    ? body.lifecycle_timeline
        .map((event) => normalizeTimelineEvent(event, nowIso))
        .filter(Boolean)
        .slice(-40)
    : timelineBase;
  const timelineEvent = normalizeTimelineEvent(body.timeline_event || body.timelineEvent, nowIso);
  if (timelineEvent) {
    timelineFromBody.push(timelineEvent);
  }
  if (timelineFromBody.length) {
    patch.lifecycle_timeline = timelineFromBody.slice(-40);
  }

  const effectiveStatus = asString(patch.lifecycle_status || existingItem?.lifecycle_status || "submitted").toLowerCase();
  const effectivePaymentStatus = asString(patch.payment_status || existingItem?.payment_status || "pending").toLowerCase();

  if (effectiveStatus === "scope_confirmed") {
    if (!patch.scope_confirmed_at) {
      patch.scope_confirmed_at = asString(existingItem?.scope_confirmed_at) || nowIso;
    }
    if (!patch.payment_status) {
      patch.payment_status = PAYMENT_REQUIRED_CLEAR_STATUSES.has(effectivePaymentStatus)
        ? effectivePaymentStatus
        : "pending";
    }
    if (!patch.payment_link) {
      patch.payment_link = resolveStripeLinkByBriefCount(existingItem?.kpi_brief_count) || asString(existingItem?.payment_link) || null;
    }
  }

  if (patch.payment_status === "paid" && !patch.payment_confirmed_at) {
    patch.payment_confirmed_at = asString(existingItem?.payment_confirmed_at) || nowIso;
    if (!patch.lifecycle_status && effectiveStatus === "scope_confirmed") {
      patch.lifecycle_status = "payment_confirmed";
    }
  }

  const targetStatus = asString(patch.lifecycle_status || effectiveStatus).toLowerCase();
  const targetPaymentStatus = asString(patch.payment_status || effectivePaymentStatus).toLowerCase();

  if (EXECUTION_REQUIRED_STATUSES.has(targetStatus) && !PAYMENT_REQUIRED_CLEAR_STATUSES.has(targetPaymentStatus)) {
    return {
      ok: false,
      status: 409,
      error: "Payment must be confirmed before moving to execution/delivered states",
      code: "payment_required",
    };
  }

  if (targetStatus === "in_execution" && !patch.execution_started_at) {
    patch.execution_started_at = asString(existingItem?.execution_started_at) || nowIso;
  }

  if (targetStatus === "delivered" && !patch.delivered_at) {
    patch.delivered_at = asString(existingItem?.delivered_at) || nowIso;
  }

  if (!Object.keys(patch).length) {
    return { ok: false, status: 400, error: "No update fields provided" };
  }

  return { ok: true, patch };
}

function inferLifecycleEmailType(body, patch) {
  const requested = asString(body.lifecycle_email_type || body.lifecycleEmailType || body.sendLifecycleEmail).toLowerCase();
  if (requested) return requested;

  const status = asString(patch.lifecycle_status).toLowerCase();
  const payment = asString(patch.payment_status).toLowerCase();

  if (status === "delivered") return "delivered";
  if (status === "scope_confirmed") return "scope_confirmed";
  if (payment === "paid") return "payment_confirmed";
  return "";
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "POST, PATCH, OPTIONS");
    res.statusCode = 204;
    return res.end();
  }

  if (!["POST", "PATCH"].includes(req.method)) {
    res.setHeader("Allow", "POST, PATCH, OPTIONS");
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

  const intakeId = asString(body.intake_id || body.intakeId);
  if (!intakeId) {
    return json(res, 400, { ok: false, error: "Missing intake_id" });
  }

  const lookup = await fetchPilotIntakeById({ intakeId });
  if (!lookup.ok) {
    return json(res, lookup.status || 502, {
      ok: false,
      error: lookup.error || "Unable to load intake",
    });
  }

  const patchBuild = buildPatchFromBody(body, lookup.item || {});
  if (!patchBuild.ok) {
    return json(res, patchBuild.status || 400, {
      ok: false,
      error: patchBuild.error || "Invalid lifecycle update",
      code: patchBuild.code,
    });
  }

  const updateResult = await updatePilotIntakeLifecycle({
    intakeId,
    patch: patchBuild.patch,
    actor: asString(body.actor || "admin"),
  });

  if (!updateResult.ok) {
    return json(res, updateResult.status || 502, {
      ok: false,
      error: updateResult.error || "Unable to update intake lifecycle",
      missingColumns: updateResult.missingColumns || [],
    });
  }

  const lifecycleEmailType = inferLifecycleEmailType(body, patchBuild.patch);
  const shouldNotify = body.notify_customer === false ? false : body.notifyCustomer !== false;

  let lifecycleNotify = { notified: false, mode: "off" };
  if (shouldNotify && lifecycleEmailType) {
    lifecycleNotify = await notifyPilotLifecycle({
      lifecycleType: lifecycleEmailType,
      intakeId,
      company: asString(lookup.item?.company),
      kpiBriefCount: Number(lookup.item?.kpi_brief_count || 1),
      email: asString(lookup.item?.email),
      paymentLink: asString(updateResult.item?.payment_link || patchBuild.patch.payment_link),
      workspaceUrl: resolveWorkspaceUrl(req),
    });
  }

  return json(res, 200, {
    ok: true,
    intakeId,
    item: updateResult.item || {},
    missingColumns: updateResult.missingColumns || [],
    lifecycleEmailType: lifecycleEmailType || null,
    lifecycleEmailNotified: lifecycleNotify.notified,
  });
};
