const { json, parseJsonBody, asString } = require("../lib/http");
const { authorizeAdminRequest } = require("../lib/admin-auth");
const {
  applyManualWorkspaceCreditAdjustment,
  resolveWorkspaceCreditBalance,
} = require("../lib/workspace-credits");

function pickFirst(value) {
  if (Array.isArray(value)) return value[0] || "";
  return value;
}

function normalizeEmail(value) {
  const email = asString(value).toLowerCase();
  return email.includes("@") ? email : "";
}

function readNonNegativeInteger(value) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : NaN;
}

function formatUserLabel(user = {}, fallback = "") {
  const firstName = asString(user?.first_name || user?.firstName);
  const lastName = asString(user?.last_name || user?.lastName);
  const fullName = [firstName, lastName].filter(Boolean).join(" ");
  return fullName || asString(user?.username) || normalizeEmail(user?.email_address) || fallback;
}

function buildLookupResponse(balanceResult, requested = {}) {
  const user = balanceResult.user || {};
  const resolvedUserId = asString(balanceResult.userId || user.id || requested.userId);
  const resolvedEmail = normalizeEmail(balanceResult.email || requested.email);
  return {
    ok: true,
    user: {
      clerk_user_id: resolvedUserId,
      email: resolvedEmail,
      display_name: formatUserLabel(user, resolvedEmail || resolvedUserId || "Workspace user"),
    },
    credits_remaining: Math.max(0, Number(balanceResult.creditsRemaining) || 0),
    credits_lifetime: Math.max(
      0,
      Number.isFinite(Number(balanceResult.creditsLifetime)) ? Math.round(Number(balanceResult.creditsLifetime)) : 0
    ),
    last_credit_event_id: asString(balanceResult.lastCreditEventId),
    source: asString(balanceResult.source),
    migrated_legacy_credits: Boolean(balanceResult.migratedLegacyCredits),
    requested: {
      clerk_user_id: asString(requested.userId),
      email: normalizeEmail(requested.email),
    },
  };
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "GET, POST, PATCH, OPTIONS");
    res.statusCode = 204;
    return res.end();
  }

  if (!["GET", "POST", "PATCH"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST, PATCH, OPTIONS");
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

  if (req.method === "GET") {
    const requestedUserId = asString(pickFirst(req?.query?.user_id || req?.query?.userId));
    const requestedEmail = normalizeEmail(pickFirst(req?.query?.email));
    if (!requestedUserId && !requestedEmail) {
      return json(res, 400, {
        ok: false,
        error: "Provide user_id or email.",
        code: "IDENTIFIER_REQUIRED",
      });
    }

    const balanceResult = await resolveWorkspaceCreditBalance({
      userId: requestedUserId,
      email: requestedEmail,
    });
    if (!balanceResult.ok) {
      return json(res, balanceResult.status || 502, {
        ok: false,
        error: balanceResult.error || "Unable to load workspace credits.",
        code: balanceResult.code || "WORKSPACE_CREDIT_LOOKUP_FAILED",
      });
    }

    return json(res, 200, buildLookupResponse(balanceResult, { userId: requestedUserId, email: requestedEmail }));
  }

  const body = parseJsonBody(req, res, { emptyValue: {} });
  if (body == null) return;

  const requestedUserId = asString(body.user_id || body.userId);
  const requestedEmail = normalizeEmail(body.email);
  const amount = readNonNegativeInteger(body.amount);
  const mode = asString(body.mode).toLowerCase() === "set" ? "set" : "add";
  const reason = asString(body.reason || body.notes);
  const actor = asString(body.actor || "admin");

  if (!requestedUserId && !requestedEmail) {
    return json(res, 400, {
      ok: false,
      error: "Provide user_id or email.",
      code: "IDENTIFIER_REQUIRED",
    });
  }
  if (!Number.isFinite(amount)) {
    return json(res, 400, {
      ok: false,
      error: "Amount must be a non-negative integer.",
      code: "INVALID_AMOUNT",
    });
  }

  const adjustResult = await applyManualWorkspaceCreditAdjustment({
    userId: requestedUserId,
    email: requestedEmail,
    amount,
    mode,
    reason,
    actor,
  });
  if (!adjustResult.ok) {
    return json(res, adjustResult.status || 502, {
      ok: false,
      error: adjustResult.error || "Unable to update workspace credits.",
      code: adjustResult.code || "WORKSPACE_CREDIT_UPDATE_FAILED",
    });
  }

  const balanceResult = await resolveWorkspaceCreditBalance({
    userId: adjustResult.userId || requestedUserId,
    email: adjustResult.email || requestedEmail,
  });
  if (!balanceResult.ok) {
    return json(res, 200, {
      ok: true,
      user: {
        clerk_user_id: asString(adjustResult.userId || requestedUserId),
        email: normalizeEmail(adjustResult.email || requestedEmail),
        display_name: normalizeEmail(adjustResult.email || requestedEmail) || asString(adjustResult.userId || requestedUserId),
      },
      credits_remaining: Math.max(0, Number(adjustResult.creditsRemaining) || 0),
      credits_lifetime: Math.max(0, Number(adjustResult.creditsLifetime) || 0),
      source: asString(adjustResult.source),
      adjustment: {
        mode,
        amount,
        delta: Math.round(Number(adjustResult.delta) || 0),
        previous_credits: Math.max(0, Number(adjustResult.previousCredits) || 0),
        credit_event_id: asString(adjustResult.creditEventId),
        adjusted_at: asString(adjustResult.adjustedAt),
      },
      warning: "Credits updated, but the follow-up lookup failed.",
    });
  }

  return json(res, 200, {
    ...buildLookupResponse(balanceResult, { userId: requestedUserId, email: requestedEmail }),
    adjustment: {
      mode,
      amount,
      delta: Math.round(Number(adjustResult.delta) || 0),
      previous_credits: Math.max(0, Number(adjustResult.previousCredits) || 0),
      credit_event_id: asString(adjustResult.creditEventId),
      adjusted_at: asString(adjustResult.adjustedAt),
    },
  });
};
