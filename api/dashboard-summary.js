const { json, asString } = require("../lib/http");
const { resolveClerkSession } = require("../lib/clerk-session");
const { resolveClerkRuntimeConfig } = require("../lib/clerk-config");
const { fetchPilotIntakeById } = require("../lib/pilot-intake/storage");
const { finalizeDeferredDecisionDelivery } = require("../lib/finalize-deferred-delivery");
const { getDeliveryEtaIso, isDecisionDeliveryDue } = require("../lib/decision-delivery-window");
const { resolveWorkspaceCreditBalance } = require("../lib/workspace-credits");

const DEFAULT_DECISION_LIMIT = 0;
const DEFAULT_CREDITS_FALLBACK = 0;
const DECISION_READY_STALE_MS = 2 * 60 * 60 * 1000;
const REVIEW_REQUIRED_STALE_MS = 12 * 60 * 60 * 1000;

function pickFirst(value) {
  if (Array.isArray(value)) return value[0] || "";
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

function readHeader(req, name) {
  if (!req || !req.headers || !name) return "";
  const exact = req.headers[name];
  if (Array.isArray(exact)) return asString(exact[0]);
  if (typeof exact === "string") return asString(exact);
  const lower = req.headers[String(name).toLowerCase()];
  if (Array.isArray(lower)) return asString(lower[0]);
  if (typeof lower === "string") return asString(lower);
  return "";
}

function getSupabaseConfig() {
  const supabaseUrl = asString(process.env.KRAFTHAUS_SUPABASE_URL || process.env.SUPABASE_URL).replace(/\/+$/, "");
  const serviceRoleKey = asString(
    process.env.KRAFTHAUS_SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  );
  const pilotTable = asString(process.env.KRAFTHAUS_PILOT_INTAKE_TABLE, "pilot_intakes");
  const creditsTable = asString(process.env.KRAFTHAUS_CREDIT_WALLET_TABLE, "credit_wallets");
  return {
    supabaseUrl,
    serviceRoleKey,
    pilotTable,
    creditsTable,
    configured: Boolean(supabaseUrl && serviceRoleKey),
  };
}

function safeTableName(value) {
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(asString(value));
}

function buildHeaders(serviceRoleKey) {
  return {
    "Content-Type": "application/json",
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
  };
}

function readInteger(value, fallback = 0) {
  const parsed = Number.parseInt(asString(String(value || "")), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return parsed;
}

function normalizeEmail(value) {
  const email = asString(value).toLowerCase();
  return email.includes("@") ? email : "";
}

function uniqueNonEmptyStrings(values = []) {
  const seen = new Set();
  const items = [];
  values.forEach((value) => {
    const normalized = asString(value).trim();
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    items.push(normalized);
  });
  return items;
}

function isMissingColumnError(reason, columnName) {
  const raw = asString(reason);
  const message = raw.toLowerCase();
  const column = asString(columnName).toLowerCase();
  if (!message || !column) return false;

  let parsedCode = "";
  let parsedMessage = "";
  try {
    const parsed = JSON.parse(raw);
    parsedCode = asString(parsed.code).toUpperCase();
    parsedMessage = asString(parsed.message).toLowerCase();
  } catch {
    // Ignore plain-text responses.
  }

  const haystack = `${message}\n${parsedMessage}`;
  return (
    (haystack.includes("column") && haystack.includes(column) && haystack.includes("does not exist")) ||
    haystack.includes(`could not find the '${column}' column`) ||
    haystack.includes(`could not find the "${column}" column`) ||
    (parsedCode === "PGRST204" && haystack.includes(column) && haystack.includes("schema cache"))
  );
}

function isPaymentCleared(value = "") {
  return ["paid", "waived", "not_required", "confirmed"].includes(asString(value).toLowerCase());
}

function isDeliveredLifecycle(value = "") {
  return ["delivered", "closed"].includes(asString(value).toLowerCase());
}

function appendTimelineEvent(item = {}, type = "status_changed", detail = "") {
  const timeline = Array.isArray(item.lifecycle_timeline) ? item.lifecycle_timeline.slice(-39) : [];
  timeline.push({
    ts: new Date().toISOString(),
    type: asString(type) || "status_changed",
    detail: asString(detail),
  });
  return timeline.slice(-40);
}

function readCreditsFromMetadata(metadata) {
  if (!metadata || typeof metadata !== "object") return null;
  const scoped = metadata && typeof metadata.krafthaus === "object" ? metadata.krafthaus : {};
  const candidates = [
    metadata.krafthaus_credits_remaining,
    metadata.krafthausCreditsRemaining,
    scoped.credits_remaining,
    scoped.creditsRemaining,
  ];
  for (const candidate of candidates) {
    const parsed = Number(candidate);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.round(parsed);
    }
  }
  return null;
}

function extractCreditsFromClerkPayload(payload) {
  return (
    readCreditsFromMetadata(payload?.public_metadata) ??
    readCreditsFromMetadata(payload?.private_metadata) ??
    readCreditsFromMetadata(payload?.unsafe_metadata)
  );
}

async function fetchCreditsFromClerkApi(userId, email = "", env = process.env) {
  const normalizedUserId = asString(userId);
  const normalizedEmail = normalizeEmail(email);
  const secretKey = asString(env.CLERK_SECRET_KEY);
  if (!secretKey) return null;
  if (normalizedUserId) {
    try {
      const { apiUrl } = resolveClerkRuntimeConfig(env);
      const response = await fetch(`${apiUrl}/v1/users/${encodeURIComponent(normalizedUserId)}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${secretKey}`,
        },
      });
      if (response.ok) {
        const payload = await response.json().catch(() => ({}));
        const directCredits = extractCreditsFromClerkPayload(payload);
        if (Number.isFinite(directCredits) && directCredits >= 0) {
          return directCredits;
        }
      }
    } catch {
      // Fall through to email-based lookup below.
    }
  }

  if (!normalizedEmail) return null;

  try {
    const { apiUrl } = resolveClerkRuntimeConfig(env);
    const target = new URL(`${apiUrl}/v1/users`);
    target.searchParams.set("limit", "1");
    target.searchParams.append("email_address[]", normalizedEmail);
    let response = await fetch(target.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${secretKey}`,
      },
    });

    if (!response.ok) {
      const queryTarget = new URL(`${apiUrl}/v1/users`);
      queryTarget.searchParams.set("limit", "1");
      queryTarget.searchParams.set("query", normalizedEmail);
      response = await fetch(queryTarget.toString(), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${secretKey}`,
        },
      });
    }

    if (!response.ok) return null;
    const payload = await response.json().catch(() => []);
    const user = Array.isArray(payload) ? payload[0] : Array.isArray(payload?.data) ? payload.data[0] : null;
    return extractCreditsFromClerkPayload(user);
  } catch {
    return null;
  }
}

function formatShortDate(isoValue) {
  const date = new Date(asString(isoValue));
  if (!Number.isFinite(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function typeToLabel(decisionType = "") {
  const type = asString(decisionType).toLowerCase();
  if (!type) return "Decision request";
  if (type.includes("pricing")) return "Pricing model";
  if (type.includes("refund")) return "Refund policy";
  if (type.includes("trial")) return "Free trial policy";
  if (type.includes("support")) return "Support policy";
  if (type.includes("feature")) return "Feature priority";
  if (type.includes("go-to-market")) return "GTM decision";
  if (type.includes("policy")) return "Policy decision";
  return type
    .split(/[^a-z0-9]+/i)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function notesToLabel(notes = "", fallback = "Decision request") {
  const clean = asString(notes)
    .replace(/\[KRAFTHAUS_CONTEXT_V1\][\s\S]*?\[\/KRAFTHAUS_CONTEXT_V1\]/gi, "")
    .replace(/\[KRAFTHAUS_CONTEXT_V1\][\s\S]*$/gi, "")
    .split(/\n+/)[0]
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return fallback;
  const strippedPrefix = clean.replace(/^kpi\s*\d+\s*:\s*/i, "");
  const questionRemoved = strippedPrefix.replace(/^should\s+we\s+/i, "");
  const clipped = questionRemoved.replace(/[?!.]+$/, "").trim();
  if (!clipped) return fallback;
  return clipped.length > 46 ? `${clipped.slice(0, 43).trim()}...` : clipped;
}

function buildIntakePdfApiUrl(kind = "memo", intakeId = "") {
  const safeIntakeId = asString(intakeId);
  if (!safeIntakeId) return "";
  const routeKind = asString(kind).toLowerCase() === "audit" ? "audit" : "memo";
  return `/api/${routeKind}-pdf?intakeId=${encodeURIComponent(safeIntakeId)}`;
}

function normalizeMemoDeliveryUrl(rawUrl = "", intakeId = "") {
  const fallbackUrl = buildIntakePdfApiUrl("memo", intakeId);
  const parsedUrl = asString(rawUrl);
  if (!parsedUrl) return fallbackUrl;
  try {
    const target = new URL(parsedUrl, "https://www.krafthaus.app");
    if (target.pathname === "/memo-pdf" || target.pathname === "/api/memo-pdf") {
      return fallbackUrl;
    }
    return parsedUrl;
  } catch {
    return fallbackUrl;
  }
}

function parseTimestamp(value) {
  const date = new Date(asString(value));
  const time = date.getTime();
  return Number.isFinite(time) ? time : 0;
}

function isDecisionReadyStale(row = {}) {
  const anchorMs =
    parseTimestamp(row.packet_last_compiled_at) ||
    parseTimestamp(row.last_update_at) ||
    parseTimestamp(row.packet_confirmed_at) ||
    parseTimestamp(row.submitted_at) ||
    parseTimestamp(row.created_at);
  if (!anchorMs) return false;
  return Date.now() - anchorMs >= DECISION_READY_STALE_MS;
}

function isReviewRequiredStale(row = {}) {
  if (asString(row.packet_confirmed_at) || asString(row.execution_started_at) || asString(row.delivered_at)) {
    return false;
  }
  const anchorMs =
    parseTimestamp(row.packet_last_compiled_at) ||
    parseTimestamp(row.last_update_at) ||
    parseTimestamp(row.submitted_at) ||
    parseTimestamp(row.created_at);
  if (!anchorMs) return false;
  return Date.now() - anchorMs >= REVIEW_REQUIRED_STALE_MS;
}

function deriveDashboardDecisionStatus(row = {}) {
  const lifecycle = asString(row.lifecycle_status).toLowerCase();
  const packetStage = asString(row.packet_stage).toLowerCase();
  const packetReviewStatus = asString(row.packet_review_status).toLowerCase();
  const paymentStatus = asString(row.payment_status).toLowerCase();
  const packetConfirmedAt = asString(row.packet_confirmed_at);
  const executionStartedAt = asString(row.execution_started_at);
  const deliveredAt = asString(row.delivered_at);

  if (lifecycle === "delivered" || lifecycle === "closed" || deliveredAt) {
    return "delivered";
  }
  if (lifecycle === "needs_attention" || lifecycle === "failed") {
    return lifecycle;
  }
  if (lifecycle === "in_execution" || packetStage === "analysis_running" || packetStage === "running" || executionStartedAt) {
    return "analysis_running";
  }
  if (packetStage === "decided") {
    return isDecisionReadyStale(row) ? "needs_attention" : "decision_ready";
  }
  if (lifecycle === "payment_confirmed") {
    return "payment_confirmed";
  }
  if (lifecycle === "payment_pending") {
    return "payment_pending";
  }
  if (packetStage === "run_ready" || packetReviewStatus === "validated" || packetConfirmedAt || lifecycle === "scope_confirmed") {
    return paymentStatus === "paid" || paymentStatus === "confirmed" ? "payment_confirmed" : "run_ready";
  }
  if (
    packetStage === "review_required" ||
    packetReviewStatus === "blocked" ||
    packetReviewStatus === "review_required" ||
    lifecycle === "review_required" ||
    lifecycle === "blocked"
  ) {
    return isReviewRequiredStale(row) ? "review_required_stale" : "review_required";
  }
  return lifecycle || "submitted";
}

async function fetchCreditWalletRow(config, headers, query) {
  const select = "clerk_user_id,email,credits_remaining,updated_at";
  const response = await fetch(
    `${config.supabaseUrl}/rest/v1/${config.creditsTable}?select=${encodeURIComponent(select)}&${query}&limit=1`,
    {
      method: "GET",
      headers,
    }
  );

  if (!response.ok) {
    const reason = await response.text().catch(() => "");
    const lowerReason = asString(reason).toLowerCase();
    if (lowerReason.includes("could not find the table")) {
      return { ok: true, row: null, missingTable: true };
    }
    return {
      ok: false,
      status: response.status || 502,
      error: asString(reason, "Unable to load credit wallet."),
    };
  }

  const rows = await response.json().catch(() => []);
  return {
    ok: true,
    row: Array.isArray(rows) ? rows[0] || null : null,
    missingTable: false,
  };
}

async function fetchRecentDecisionRowsForQuery(
  config,
  headers,
  query,
  rowLimit,
  { queryUsesUserId = false } = {}
) {
  const fullSelectFields = [
    "intake_id",
    "clerk_user_id",
    "email",
    "submitted_at",
    "created_at",
    "decision_type",
    "notes",
    "lifecycle_status",
    "payment_status",
    "execution_started_at",
    "delivered_at",
    "report_pdf_url",
    "packet_stage",
    "packet_review_status",
    "packet_confirmed_at",
    "packet_last_compiled_at",
    "last_update_at",
  ];
  const fullSelectWithoutUserId = fullSelectFields.filter((field) => field !== "clerk_user_id");
  const fallbackSelectFields = ["intake_id", "email", "submitted_at", "created_at", "decision_type", "notes"];
  const selectVariants = [fullSelectFields, fullSelectWithoutUserId, fallbackSelectFields];
  const orderBy = "submitted_at.desc.nullslast,created_at.desc";
  let lastFailure = null;
  const limitSuffix = rowLimit > 0 ? `&limit=${rowLimit}` : "";

  for (const fields of selectVariants) {
    const response = await fetch(
      `${config.supabaseUrl}/rest/v1/${config.pilotTable}?select=${encodeURIComponent(
        fields.join(",")
      )}&${query}&order=${orderBy}${limitSuffix}`,
      {
        method: "GET",
        headers,
      }
    );

    if (response.ok) {
      const rows = await response.json().catch(() => []);
      return {
        ok: true,
        rows: Array.isArray(rows) ? rows : [],
      };
    }

    const reason = await response.text().catch(() => "");
    if (queryUsesUserId && isMissingColumnError(reason, "clerk_user_id")) {
      return { ok: true, rows: [], missingUserIdColumn: true };
    }
    if (fields.includes("clerk_user_id") && isMissingColumnError(reason, "clerk_user_id")) {
      continue;
    }

    lastFailure = {
      ok: false,
      status: response.status || 502,
      error: asString(reason, "Unable to load decisions."),
    };
  }

  return lastFailure || { ok: true, rows: [] };
}

function dedupeRecentDecisionRows(rows = []) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const sorted = rows
    .slice()
    .sort((left, right) => {
      const rightTime =
        parseTimestamp(right?.submitted_at) ||
        parseTimestamp(right?.created_at) ||
        parseTimestamp(right?.packet_confirmed_at) ||
        parseTimestamp(right?.execution_started_at) ||
        parseTimestamp(right?.delivered_at);
      const leftTime =
        parseTimestamp(left?.submitted_at) ||
        parseTimestamp(left?.created_at) ||
        parseTimestamp(left?.packet_confirmed_at) ||
        parseTimestamp(left?.execution_started_at) ||
        parseTimestamp(left?.delivered_at);
      if (rightTime !== leftTime) return rightTime - leftTime;
      return asString(right?.intake_id).localeCompare(asString(left?.intake_id));
    });

  const seen = new Set();
  return sorted.filter((row) => {
    const intakeId = asString(row?.intake_id);
    if (!intakeId || seen.has(intakeId)) return false;
    seen.add(intakeId);
    return true;
  });
}

async function fetchRecentDecisionRows(config, { userId = "", emails = [], limit = DEFAULT_DECISION_LIMIT } = {}) {
  if (!config.configured) return { ok: true, rows: [] };
  if (!safeTableName(config.pilotTable)) {
    return { ok: false, status: 503, error: "Pilot intake storage table misconfigured." };
  }
  const normalizedUserId = asString(userId);
  const normalizedEmails = uniqueNonEmptyStrings(emails.map((value) => normalizeEmail(value)));
  if (!normalizedUserId && !normalizedEmails.length) return { ok: true, rows: [] };

  const rowLimit = Math.max(0, Math.min(1000, readInteger(limit, DEFAULT_DECISION_LIMIT)));
  const headers = buildHeaders(config.serviceRoleKey);
  const aggregate = [];

  if (normalizedUserId) {
    const byUserId = await fetchRecentDecisionRowsForQuery(
      config,
      headers,
      `clerk_user_id=eq.${encodeURIComponent(normalizedUserId)}`,
      rowLimit,
      { queryUsesUserId: true }
    );
    if (!byUserId.ok) return byUserId;
    aggregate.push(...byUserId.rows);
  }

  for (const email of normalizedEmails) {
    const byEmail = await fetchRecentDecisionRowsForQuery(
      config,
      headers,
      `email=eq.${encodeURIComponent(email)}`,
      rowLimit
    );
    if (!byEmail.ok) return byEmail;
    aggregate.push(...byEmail.rows);
  }

  return {
    ok: true,
    rows: rowLimit > 0 ? dedupeRecentDecisionRows(aggregate).slice(0, rowLimit) : dedupeRecentDecisionRows(aggregate),
  };
}

async function backfillPilotIntakeClerkUserId(config, { userId = "", email = "" } = {}) {
  const normalizedUserId = asString(userId);
  const normalizedEmail = normalizeEmail(email);
  if (!config.configured || !normalizedUserId || !normalizedEmail) {
    return { ok: true, updated: false };
  }
  if (!safeTableName(config.pilotTable)) {
    return { ok: false, status: 503, error: "Pilot intake storage table misconfigured." };
  }

  const response = await fetch(
    `${config.supabaseUrl}/rest/v1/${config.pilotTable}?email=eq.${encodeURIComponent(
      normalizedEmail
    )}&clerk_user_id=is.null`,
    {
      method: "PATCH",
      headers: {
        ...buildHeaders(config.serviceRoleKey),
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        clerk_user_id: normalizedUserId,
      }),
    }
  );

  if (response.ok) {
    return { ok: true, updated: true };
  }

  const reason = await response.text().catch(() => "");
  if (isMissingColumnError(reason, "clerk_user_id")) {
    return { ok: true, updated: false, missingUserIdColumn: true };
  }

  return {
    ok: false,
    status: response.status || 502,
    error: asString(reason, "Unable to backfill Clerk user IDs for pilot intakes."),
  };
}

function mapDashboardDecisionRow(row = {}, index = 0) {
  const submittedAt = asString(row.submitted_at || row.created_at);
  const labelFromType = typeToLabel(row.decision_type);
  const label = notesToLabel(row.notes, labelFromType || `Decision ${index + 1}`);
  const status = deriveDashboardDecisionStatus(row);
  const delivered = getStatusToken(status) === "delivered";
  const anchors = resolveDashboardDecisionAnchors(row, status);
  return {
    id: asString(row.intake_id, `decision-${index + 1}`),
    title: label,
    date: formatShortDate(anchors.statusAnchorAt || submittedAt),
    createdAt: submittedAt,
    submittedAt: anchors.submittedAt,
    packetConfirmedAt: anchors.packetConfirmedAt,
    executionStartedAt: anchors.executionStartedAt,
    deliveredAt: anchors.deliveredAt,
    statusAnchorAt: anchors.statusAnchorAt,
    monthAnchorAt: anchors.monthAnchorAt,
    sortAt: anchors.sortAt,
    deliveryEtaAt: getDeliveryEtaIso(row),
    memoUrl: delivered ? normalizeMemoDeliveryUrl(row.report_pdf_url, row.intake_id) : "",
    auditUrl: delivered ? buildIntakePdfApiUrl("audit", row.intake_id) : "",
    status,
  };
}

async function fetchRecentDecisions(config, identity = {}, limit = DEFAULT_DECISION_LIMIT) {
  const raw = await fetchRecentDecisionRows(config, {
    userId: identity.userId,
    emails: identity.emails,
    limit,
  });
  if (!raw.ok) return raw;
  const decisions = raw.rows.map((row, index) => mapDashboardDecisionRow(row, index));

  return {
    ok: true,
    items: decisions,
  };
}

async function reconcileDeliveredDecisions({ req, userId = "", emails = [], rows = [] } = {}) {
  const normalizedUserId = asString(userId);
  const normalizedEmails = uniqueNonEmptyStrings(emails.map((value) => normalizeEmail(value)));
  if ((!normalizedUserId && !normalizedEmails.length) || !Array.isArray(rows) || !rows.length) {
    return { reconciled: 0 };
  }

  const workspaceUrl = resolveWorkspaceUrl(req);
  let reconciled = 0;

  for (const row of rows) {
    if (!isDecisionDeliveryDue(row)) continue;
    if (isDeliveredLifecycle(row.lifecycle_status) || asString(row.delivered_at)) continue;

    const intakeId = asString(row.intake_id);
    if (!intakeId) continue;

    const lookup = await fetchPilotIntakeById({ intakeId });
    if (!lookup.ok || !lookup.item) continue;

    const item = lookup.item;
    const itemEmail = normalizeEmail(item.email);
    if (normalizedEmails.length && itemEmail && !normalizedEmails.includes(itemEmail)) continue;
    if (isDeliveredLifecycle(item.lifecycle_status) || asString(item.delivered_at)) continue;

    const finalizeResult = await finalizeDeferredDecisionDelivery({
      intakeId,
      item,
      actor: "system",
      workspaceUrl,
    }).catch(() => ({ ok: false, finalized: false }));
    if (finalizeResult.ok && finalizeResult.finalized) {
      reconciled += 1;
    }
  }

  return { reconciled };
}

async function fetchCreditsRemaining(config, { userId = "", email = "" } = {}) {
  if (!config.configured) return { ok: true, creditsRemaining: DEFAULT_CREDITS_FALLBACK };
  if (!safeTableName(config.creditsTable)) {
    return { ok: false, status: 503, error: "Credit wallet table misconfigured." };
  }

  const headers = buildHeaders(config.serviceRoleKey);
  const normalizedUserId = asString(userId);
  const normalizedEmail = asString(email).toLowerCase();
  if (!normalizedUserId && !normalizedEmail) {
    return { ok: true, creditsRemaining: DEFAULT_CREDITS_FALLBACK };
  }

  let missingTable = false;
  let row = null;

  if (normalizedUserId) {
    const byUserId = await fetchCreditWalletRow(
      config,
      headers,
      `clerk_user_id=eq.${encodeURIComponent(normalizedUserId)}`
    );
    if (!byUserId.ok) return byUserId;
    row = byUserId.row;
    missingTable = missingTable || Boolean(byUserId.missingTable);
  }

  const currentRowEmail = normalizeEmail(row && typeof row === "object" ? row.email : "");
  const shouldQueryByEmail = Boolean(normalizedEmail && (!row || currentRowEmail !== normalizedEmail));

  if (shouldQueryByEmail) {
    const byEmail = await fetchCreditWalletRow(config, headers, `email=eq.${encodeURIComponent(normalizedEmail)}`);
    if (!byEmail.ok) return byEmail;
    missingTable = missingTable || Boolean(byEmail.missingTable);
    if (byEmail.row) {
      row = byEmail.row;
    }
  }

  if (!row || typeof row !== "object") {
    return { ok: true, creditsRemaining: DEFAULT_CREDITS_FALLBACK, updatedAt: "", email: normalizedEmail, missingTable };
  }
  return {
    ok: true,
    creditsRemaining: Math.max(0, readInteger(row.credits_remaining, DEFAULT_CREDITS_FALLBACK)),
    updatedAt: asString(row.updated_at),
    email: normalizeEmail(row.email) || normalizedEmail,
    missingTable,
  };
}

function getStatusToken(value = "") {
  const raw = asString(value).toLowerCase();
  if (!raw) return "submitted";
  if (raw === "delivered" || raw === "paid") return "delivered";
  if (raw === "decision_ready" || raw === "decided") return "ready";
  if (raw === "analysis_running" || raw === "running" || raw === "loading" || raw === "run_ready") return "loading";
  if (raw === "analysis_queued" || raw === "queued") return "queued";
  if (raw === "review_required_stale") return "review_required";
  if (raw === "review_required" || raw === "blocked" || raw === "needs_attention") return "review_required";
  if (raw === "failed") return "failed";
  return raw;
}

function isBillableDashboardDecisionStatus(value = "") {
  const token = getStatusToken(value);
  return token === "loading" || token === "delivered";
}

function resolveDashboardDecisionAnchors(row = {}, status = "") {
  const submittedAt = asString(row.submitted_at || row.created_at);
  const packetConfirmedAt = asString(row.packet_confirmed_at);
  const executionStartedAt = asString(row.execution_started_at);
  const deliveredAt = asString(row.delivered_at);
  const normalizedStatus = asString(status).toLowerCase();
  const statusToken = getStatusToken(normalizedStatus);

  let statusAnchorAt = submittedAt;
  let monthAnchorAt = submittedAt;

  if (statusToken === "delivered") {
    statusAnchorAt = deliveredAt || executionStartedAt || packetConfirmedAt || submittedAt;
    monthAnchorAt = statusAnchorAt;
  } else if (
    normalizedStatus === "analysis_running" ||
    normalizedStatus === "running" ||
    normalizedStatus === "decision_ready" ||
    normalizedStatus === "decided"
  ) {
    statusAnchorAt = executionStartedAt || packetConfirmedAt || submittedAt;
    monthAnchorAt = statusAnchorAt;
  } else if (
    normalizedStatus === "analysis_queued" ||
    normalizedStatus === "queued" ||
    normalizedStatus === "payment_confirmed" ||
    normalizedStatus === "run_ready" ||
    normalizedStatus === "scope_confirmed"
  ) {
    statusAnchorAt = packetConfirmedAt || submittedAt;
    monthAnchorAt = statusAnchorAt;
  }

  return {
    submittedAt,
    packetConfirmedAt,
    executionStartedAt,
    deliveredAt,
    statusAnchorAt,
    monthAnchorAt,
    sortAt: statusAnchorAt || submittedAt,
  };
}

function countDashboardDecisionsThisMonth(items = []) {
  if (!Array.isArray(items) || !items.length) return 0;
  const now = new Date();
  const targetYear = now.getUTCFullYear();
  const targetMonth = now.getUTCMonth();
  let count = 0;

  items.forEach((item) => {
    if (!isBillableDashboardDecisionStatus(item?.status)) return;
    const rawDate = asString(item?.monthAnchorAt || item?.statusAnchorAt || item?.createdAt || item?.date);
    if (!rawDate) return;
    const date = new Date(rawDate);
    if (!Number.isFinite(date.getTime())) return;
    if (date.getUTCFullYear() === targetYear && date.getUTCMonth() === targetMonth) {
      count += 1;
    }
  });

  return count;
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "GET, OPTIONS");
    res.statusCode = 204;
    return res.end();
  }

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const session = await resolveClerkSession(req);
  if (!session.ok) {
    return json(res, session.status || 401, {
      ok: false,
      error: session.error || "Unauthorized",
      code: session.code || "UNAUTHORIZED",
    });
  }

  const resolvedUserId = asString(session.userId);
  const resolvedEmail = normalizeEmail(session.email);

  const config = getSupabaseConfig();
  const creditsResult = await resolveWorkspaceCreditBalance({ userId: resolvedUserId, email: resolvedEmail });
  if (!creditsResult.ok) {
    return json(res, creditsResult.status || 502, {
      ok: false,
      error: "Unable to load dashboard credits.",
    });
  }

  const historyEmails = uniqueNonEmptyStrings([resolvedEmail, creditsResult.email]);
  await backfillPilotIntakeClerkUserId(config, {
    userId: resolvedUserId,
    email: resolvedEmail || creditsResult.email,
  }).catch(() => ({ ok: false }));
  let rawDecisionsResult = await fetchRecentDecisionRows(config, {
    userId: resolvedUserId,
    emails: historyEmails,
    limit: DEFAULT_DECISION_LIMIT,
  });
  if (!rawDecisionsResult.ok) {
    return json(res, rawDecisionsResult.status || 502, {
      ok: false,
      error: "Unable to load dashboard decisions.",
    });
  }

  let creditsRemaining = Number.isFinite(Number(creditsResult.creditsRemaining))
    ? Math.max(0, readInteger(creditsResult.creditsRemaining, DEFAULT_CREDITS_FALLBACK))
    : DEFAULT_CREDITS_FALLBACK;

  const shouldReconcileLegacyDelivery =
    session.ok &&
    rawDecisionsResult.rows.some(
      (row) =>
        !isDeliveredLifecycle(row.lifecycle_status) &&
        !asString(row.delivered_at) &&
        isDecisionDeliveryDue(row)
    );

  if (shouldReconcileLegacyDelivery) {
    const reconcileResult = await reconcileDeliveredDecisions({
      req,
      userId: resolvedUserId,
      emails: historyEmails,
      rows: rawDecisionsResult.rows,
    });
    if (reconcileResult.reconciled > 0) {
      rawDecisionsResult = await fetchRecentDecisionRows(config, {
        userId: resolvedUserId,
        emails: historyEmails,
        limit: DEFAULT_DECISION_LIMIT,
      });
      if (!rawDecisionsResult.ok) {
        return json(res, rawDecisionsResult.status || 502, {
          ok: false,
          error: "Unable to reload dashboard decisions after delivery reconciliation.",
        });
      }
      const refreshedCredits = await resolveWorkspaceCreditBalance({ userId: resolvedUserId, email: resolvedEmail });
      if (refreshedCredits.ok) {
        creditsRemaining = Number.isFinite(Number(refreshedCredits.creditsRemaining))
          ? Math.max(0, readInteger(refreshedCredits.creditsRemaining, DEFAULT_CREDITS_FALLBACK))
          : DEFAULT_CREDITS_FALLBACK;
      }
    }
  }

  const decisions = rawDecisionsResult.rows.map((row, index) => mapDashboardDecisionRow(row, index));
  const decisionsThisMonth = countDashboardDecisionsThisMonth(decisions);

  return json(res, 200, {
    ok: true,
    user: {
      clerk_user_id: resolvedUserId,
      email: resolvedEmail || creditsResult.email || "",
    },
    credits_remaining: Math.max(0, readInteger(creditsRemaining, DEFAULT_CREDITS_FALLBACK)),
    credits_updated_at: creditsResult.updatedAt || null,
    decisions,
    decisions_this_month: decisionsThisMonth,
    client_bridge: false,
  });
};
