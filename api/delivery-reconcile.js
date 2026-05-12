const crypto = require("node:crypto");
const { json, asString } = require("../lib/http");
const { authorizeAdminRequest } = require("../lib/admin-auth");
const { fetchPilotIntakeQueue } = require("../lib/pilot-intake/storage");
const { finalizeDeferredDecisionDelivery } = require("../lib/finalize-deferred-delivery");
const { getDeliveryEtaIso, isDecisionDeliveryDue } = require("../lib/decision-delivery-window");

function pickFirst(value) {
  if (Array.isArray(value)) return value[0] || "";
  return value;
}

function safeEqual(left, right) {
  const a = Buffer.from(asString(left));
  const b = Buffer.from(asString(right));
  if (!a.length || !b.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readBearerToken(req) {
  const header = asString(req?.headers?.authorization);
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? asString(match[1]) : "";
}

function readCronSecret() {
  return (
    asString(process.env.CRON_SECRET) ||
    asString(process.env.KRAFTHAUS_DELIVERY_CRON_SECRET) ||
    asString(process.env.KRAFTHAUS_LIVE_CASE_CRON_SECRET)
  );
}

function authorizeDeliveryReconcileRequest(req) {
  const admin = authorizeAdminRequest(req);
  if (admin.ok) return { ok: true, actor: "admin" };

  const cronSecret = readCronSecret();
  const requestToken =
    readBearerToken(req) ||
    asString(pickFirst(req?.headers?.["x-cron-secret"])) ||
    asString(pickFirst(req?.headers?.["x-delivery-cron"])) ||
    asString(pickFirst(req?.query?.cron_secret));

  if (cronSecret && safeEqual(requestToken, cronSecret)) {
    return { ok: true, actor: "cron" };
  }

  if (admin.code === "ADMIN_TOKEN_MISSING" && cronSecret) {
    return {
      ok: false,
      status: 401,
      error: "Unauthorized",
      code: "DELIVERY_RECONCILE_UNAUTHORIZED",
    };
  }

  return {
    ok: false,
    status: admin.status || 401,
    error: admin.error || "Unauthorized",
    code: admin.code || "DELIVERY_RECONCILE_UNAUTHORIZED",
  };
}

function readPositiveInteger(value, fallback = 100) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.max(parsed, 1), 100);
}

function readBoolean(value, fallback = false) {
  const raw = asString(String(value ?? "")).toLowerCase();
  if (!raw) return fallback;
  if (["1", "true", "yes", "y", "on"].includes(raw)) return true;
  if (["0", "false", "no", "n", "off"].includes(raw)) return false;
  return fallback;
}

function getWorkspaceUrl(req) {
  const proto = asString(pickFirst(req?.headers?.["x-forwarded-proto"])) || "https";
  const host = asString(pickFirst(req?.headers?.["x-forwarded-host"])) || asString(req?.headers?.host);
  return host ? `${proto}://${host}/workspace` : "";
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    res.statusCode = 204;
    return res.end();
  }

  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const auth = authorizeDeliveryReconcileRequest(req);
  if (!auth.ok) {
    return json(res, auth.status || 401, {
      ok: false,
      error: auth.error || "Unauthorized",
      code: auth.code || "DELIVERY_RECONCILE_UNAUTHORIZED",
    });
  }

  const limit = readPositiveInteger(pickFirst(req?.query?.limit), 100);
  const dryRun = readBoolean(pickFirst(req?.query?.dry_run || req?.query?.dryRun), false);
  const queue = await fetchPilotIntakeQueue({ limit });
  if (!queue.ok) {
    return json(res, queue.status || 502, {
      ok: false,
      error: queue.error || "Unable to load decision delivery queue.",
      code: "DELIVERY_QUEUE_UNAVAILABLE",
    });
  }

  const workspaceUrl = getWorkspaceUrl(req);
  const items = Array.isArray(queue.items) ? queue.items : [];
  const due = items.filter((item) => isDecisionDeliveryDue(item));
  const finalized = [];
  const failed = [];

  for (const item of due) {
    const intakeId = asString(item.intake_id);
    if (!intakeId) continue;

    if (dryRun) {
      finalized.push({
        intake_id: intakeId,
        finalized: false,
        dry_run: true,
        delivery_eta_at: getDeliveryEtaIso(item),
      });
      continue;
    }

    const result = await finalizeDeferredDecisionDelivery({
      intakeId,
      item,
      actor: auth.actor || "system",
      workspaceUrl,
    }).catch((error) => ({
      ok: false,
      finalized: false,
      error: error?.message || String(error),
    }));

    if (result.ok && result.finalized) {
      finalized.push({
        intake_id: intakeId,
        finalized: true,
        delivery_eta_at: getDeliveryEtaIso(item),
      });
    } else if (!result.ok) {
      failed.push({
        intake_id: intakeId,
        error: asString(result.error, "Unable to finalize delivery."),
      });
    }
  }

  return json(res, 200, {
    ok: failed.length === 0,
    actor: auth.actor,
    dry_run: dryRun,
    scanned: items.length,
    due: due.length,
    would_finalize: dryRun ? finalized.length : 0,
    finalized: dryRun ? 0 : finalized.length,
    failed: failed.length,
    finalized_items: finalized,
    failed_items: failed,
  });
};
