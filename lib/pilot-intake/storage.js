const { asString } = require("../http");
const { resolveTargetDate } = require("./target-date");

function getPilotStorageConfig() {
  const supabaseUrl = asString(process.env.KRAFTHAUS_SUPABASE_URL || process.env.SUPABASE_URL).replace(
    /\/$/,
    ""
  );
  const serviceRoleKey = asString(
    process.env.KRAFTHAUS_SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  );
  const table = asString(process.env.KRAFTHAUS_PILOT_INTAKE_TABLE || "pilot_intakes");
  const configured = Boolean(supabaseUrl && serviceRoleKey);
  const partiallyConfigured = Boolean(supabaseUrl || serviceRoleKey) && !configured;
  return { supabaseUrl, serviceRoleKey, table, configured, partiallyConfigured };
}

function isSafeTableName(value) {
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value);
}

const LIFECYCLE_OPTIONAL_COLUMNS = [
  "lifecycle_status",
  "payment_status",
  "payment_link",
  "scope_confirmed_at",
  "payment_confirmed_at",
  "execution_started_at",
  "delivered_at",
  "report_pdf_url",
  "report_pdf_filename",
  "decision_snapshot",
  "admin_notes",
  "lifecycle_timeline",
  "last_update_by",
  "last_update_at",
];

const PACKET_OPTIONAL_COLUMNS = [
  "packet_stage",
  "packet_version",
  "packet_draft_json",
  "packet_validation_json",
  "canonical_packet_json",
  "attachment_manifest_json",
  "packet_review_status",
  "packet_confirmed_at",
  "packet_last_compiled_at",
];

function asJsonObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function asJsonArray(value) {
  return Array.isArray(value) ? value : [];
}

function getDecisionSnapshotPacketState(snapshot) {
  const state = asJsonObject(snapshot?.packet_state);
  return state || null;
}

function hydratePacketFields(row = {}) {
  const packetState = getDecisionSnapshotPacketState(row.decision_snapshot);
  const packetDraft =
    asJsonObject(row.packet_draft_json) ||
    asJsonObject(packetState?.packet_draft) ||
    null;
  const canonicalPacket =
    asJsonObject(row.canonical_packet_json) ||
    asJsonObject(packetState?.canonical_packet) ||
    null;
  const packetValidation =
    asJsonObject(row.packet_validation_json) ||
    asJsonObject(packetState?.review) ||
    null;
  const attachments = asJsonArray(row.attachment_manifest_json).length
    ? asJsonArray(row.attachment_manifest_json)
    : asJsonArray(packetState?.attachments);
  const packetId =
    asString(canonicalPacket?.packet_id) ||
    asString(packetDraft?.packet_id) ||
    asString(packetState?.packet_id);

  return {
    packet_id: packetId,
    packet_stage:
      asString(row.packet_stage) ||
      asString(packetState?.packet_stage) ||
      "draft",
    packet_version:
      asString(row.packet_version) ||
      asString(packetState?.packet_version) ||
      asString(canonicalPacket?.schema_version || packetDraft?.schema_version) ||
      "",
    packet_review_status:
      asString(row.packet_review_status) ||
      asString(packetState?.packet_review_status) ||
      "review_required",
    packet_confirmed_at:
      asString(row.packet_confirmed_at) ||
      asString(packetState?.packet_confirmed_at),
    packet_last_compiled_at:
      asString(row.packet_last_compiled_at) ||
      asString(packetState?.packet_last_compiled_at),
    packet_draft_json: packetDraft,
    packet_validation_json: packetValidation,
    canonical_packet_json: canonicalPacket,
    attachment_manifest_json: attachments,
  };
}

function buildDecisionSnapshotWithPacketState(previousSnapshot, patchPayload = {}) {
  const snapshot = asJsonObject(previousSnapshot) ? { ...previousSnapshot } : {};
  const previousState = getDecisionSnapshotPacketState(previousSnapshot) || {};
  const nextState = {
    ...previousState,
    packet_id:
      asString(patchPayload.canonical_packet_json?.packet_id) ||
      asString(patchPayload.packet_draft_json?.packet_id) ||
      asString(previousState.packet_id),
    packet_stage: asString(patchPayload.packet_stage) || asString(previousState.packet_stage) || "draft",
    packet_version:
      asString(patchPayload.packet_version) ||
      asString(previousState.packet_version) ||
      asString(patchPayload.canonical_packet_json?.schema_version || patchPayload.packet_draft_json?.schema_version),
    packet_review_status:
      asString(patchPayload.packet_review_status) ||
      asString(previousState.packet_review_status) ||
      "review_required",
    packet_confirmed_at:
      patchPayload.packet_confirmed_at !== undefined
        ? withNullableString(patchPayload.packet_confirmed_at)
        : withNullableString(previousState.packet_confirmed_at),
    packet_last_compiled_at:
      patchPayload.packet_last_compiled_at !== undefined
        ? withNullableString(patchPayload.packet_last_compiled_at)
        : withNullableString(previousState.packet_last_compiled_at),
    packet_draft:
      patchPayload.packet_draft_json !== undefined
        ? asJsonObject(patchPayload.packet_draft_json)
        : asJsonObject(previousState.packet_draft),
    review:
      patchPayload.packet_validation_json !== undefined
        ? asJsonObject(patchPayload.packet_validation_json)
        : asJsonObject(previousState.review),
    canonical_packet:
      patchPayload.canonical_packet_json !== undefined
        ? asJsonObject(patchPayload.canonical_packet_json)
        : asJsonObject(previousState.canonical_packet),
    attachments:
      patchPayload.attachment_manifest_json !== undefined
        ? asJsonArray(patchPayload.attachment_manifest_json)
        : asJsonArray(previousState.attachments),
  };
  snapshot.packet_state = nextState;
  return snapshot;
}

async function insertSupabaseRecord(config, record) {
  const response = await fetch(`${config.supabaseUrl}/rest/v1/${config.table}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: config.serviceRoleKey,
      Authorization: `Bearer ${config.serviceRoleKey}`,
      Prefer: "return=minimal",
    },
    body: JSON.stringify(record),
  });

  if (response.ok) {
    return { ok: true };
  }

  return { ok: false, status: response.status, reason: await response.text() };
}

function parseSupabaseCount(contentRange) {
  const raw = asString(contentRange);
  const match = raw.match(/\/(\d+)$/);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function isMissingColumnError(reason, columnName) {
  const raw = asString(reason);
  const message = raw.toLowerCase();
  const column = columnName.toLowerCase();
  if (!message) return false;

  let parsedCode = "";
  let parsedMessage = "";
  try {
    const parsed = JSON.parse(raw);
    parsedCode = asString(parsed.code).toUpperCase();
    parsedMessage = asString(parsed.message).toLowerCase();
  } catch {
    // Reason may already be plain text.
  }

  const haystack = `${message}\n${parsedMessage}`;
  return (
    (haystack.includes("column") && haystack.includes(column) && haystack.includes("does not exist")) ||
    haystack.includes(`could not find the '${column}' column`) ||
    haystack.includes(`could not find the "${column}" column`) ||
    (parsedCode === "PGRST204" && haystack.includes(column) && haystack.includes("schema cache"))
  );
}

async function insertWithOptionalColumnFallback(config, record, optionalColumns = []) {
  const payload = { ...record };

  while (true) {
    const insertResult = await insertSupabaseRecord(config, payload);
    if (insertResult.ok) {
      return insertResult;
    }

    const missingOptionalColumn = optionalColumns.find(
      (columnName) => payload[columnName] !== undefined && isMissingColumnError(insertResult.reason, columnName)
    );

    if (!missingOptionalColumn) {
      return insertResult;
    }

    console.warn(`[pilot-intake] ${missingOptionalColumn} column missing; retrying insert without it`);
    delete payload[missingOptionalColumn];
  }
}

async function persistIntakeRecord({ intakeId, submittedAt, payload, clientIp, req }) {
  const config = getPilotStorageConfig();
  if (!config.configured) {
    if (config.partiallyConfigured) {
      console.error("[pilot-intake] storage misconfigured: set both Supabase URL and service role key");
      return {
        ok: false,
        status: 503,
        error: "Pilot intake storage is misconfigured. Try again later.",
      };
    }

    return { ok: true, stored: false, mode: "log-only" };
  }

  if (!isSafeTableName(config.table)) {
    console.error("[pilot-intake] invalid storage table name", config.table);
    return {
      ok: false,
      status: 503,
      error: "Pilot intake storage table is misconfigured. Try again later.",
    };
  }

  const record = {
    intake_id: intakeId,
    submitted_at: submittedAt,
    company: payload.company,
    email: payload.email,
    ...(asString(payload.clerkUserId) ? { clerk_user_id: asString(payload.clerkUserId) } : {}),
    decision_type: payload.decisionType,
    kpi_brief_count: payload.kpiBriefCount,
    option_readiness: payload.optionReadiness,
    target_date: resolveTargetDate(payload.targetDate, submittedAt),
    notes: payload.notes,
    source: payload.source,
    client_ip: clientIp,
    origin: asString(req.headers.origin),
    referer: asString(req.headers.referer),
    user_agent: asString(req.headers["user-agent"]),
    mode: "supabase",
    routed: false,
  };

  try {
    const insertResult = await insertWithOptionalColumnFallback(config, record, [
      "clerk_user_id",
      "kpi_brief_count",
      "option_readiness",
    ]);

    if (!insertResult.ok) {
      console.error("[pilot-intake] supabase insert failed", insertResult.status, insertResult.reason);
      return { ok: false, status: 502, error: "Unable to store intake right now. Please retry." };
    }
  } catch (error) {
    console.error("[pilot-intake] supabase insert error", error?.message || error);
    return {
      ok: false,
      status: 502,
      error: "Unable to store intake right now. Please retry.",
    };
  }

  return { ok: true, stored: true, mode: "supabase" };
}

async function fetchPilotIntakeStats() {
  const config = getPilotStorageConfig();
  if (!config.configured) {
    return {
      ok: true,
      configured: false,
      count: 0,
      latestSubmittedAt: null,
      mode: "log-only",
    };
  }

  if (!isSafeTableName(config.table)) {
    console.error("[pilot-intake] invalid storage table name for stats", config.table);
    return {
      ok: false,
      configured: true,
      status: 503,
      error: "Pilot intake storage table is misconfigured.",
    };
  }

  try {
    const countResponse = await fetch(`${config.supabaseUrl}/rest/v1/${config.table}?select=intake_id&limit=1`, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        apikey: config.serviceRoleKey,
        Authorization: `Bearer ${config.serviceRoleKey}`,
        Prefer: "count=exact",
      },
    });

    if (!countResponse.ok) {
      const reason = await countResponse.text();
      console.error("[pilot-intake] supabase count query failed", countResponse.status, reason);
      return {
        ok: false,
        configured: true,
        status: countResponse.status,
        error: "Unable to load intake stats.",
      };
    }

    const count = parseSupabaseCount(countResponse.headers.get("content-range")) ?? 0;

    let latestSubmittedAt = null;
    let latestResponse = await fetch(
      `${config.supabaseUrl}/rest/v1/${config.table}?select=submitted_at,created_at&order=submitted_at.desc.nullslast&limit=1`,
      {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
          apikey: config.serviceRoleKey,
          Authorization: `Bearer ${config.serviceRoleKey}`,
        },
      }
    );

    if (!latestResponse.ok) {
      const reason = await latestResponse.text();
      if (isMissingColumnError(reason, "submitted_at")) {
        latestResponse = await fetch(
          `${config.supabaseUrl}/rest/v1/${config.table}?select=created_at&order=created_at.desc&limit=1`,
          {
            method: "GET",
            headers: {
              "Content-Type": "application/json",
              apikey: config.serviceRoleKey,
              Authorization: `Bearer ${config.serviceRoleKey}`,
            },
          }
        );
      } else {
        console.error("[pilot-intake] supabase latest-intake query failed", latestResponse.status, reason);
        return {
          ok: false,
          configured: true,
          status: latestResponse.status,
          error: "Unable to load intake stats.",
        };
      }
    }

    if (!latestResponse.ok) {
      const reason = await latestResponse.text();
      console.error("[pilot-intake] supabase latest-intake fallback failed", latestResponse.status, reason);
      return {
        ok: false,
        configured: true,
        status: latestResponse.status,
        error: "Unable to load intake stats.",
      };
    }

    const latestRows = await latestResponse.json().catch(() => []);
    if (Array.isArray(latestRows) && latestRows.length) {
      latestSubmittedAt = asString(latestRows[0].submitted_at || latestRows[0].created_at) || null;
    }

    return {
      ok: true,
      configured: true,
      count,
      latestSubmittedAt,
      mode: "supabase",
    };
  } catch (error) {
    console.error("[pilot-intake] supabase stats query error", error?.message || error);
    return {
      ok: false,
      configured: true,
      status: 502,
      error: "Unable to load intake stats.",
    };
  }
}

async function fetchPilotIntakeQueue(options = {}) {
  const config = getPilotStorageConfig();
  if (!config.configured) {
    return {
      ok: true,
      configured: false,
      items: [],
      mode: "log-only",
    };
  }

  if (!isSafeTableName(config.table)) {
    console.error("[pilot-intake] invalid storage table name for queue", config.table);
    return {
      ok: false,
      configured: true,
      status: 503,
      error: "Pilot intake storage table is misconfigured.",
    };
  }

  const limitRaw = Number.parseInt(asString(options.limit, "40"), 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 40;

  const headers = {
    "Content-Type": "application/json",
    apikey: config.serviceRoleKey,
    Authorization: `Bearer ${config.serviceRoleKey}`,
  };

  const fullSelect =
    "intake_id,submitted_at,created_at,company,email,clerk_user_id,decision_type,kpi_brief_count,option_readiness,target_date,notes,source,mode,routed,lifecycle_status,payment_status,payment_link,scope_confirmed_at,payment_confirmed_at,execution_started_at,delivered_at,report_pdf_url,report_pdf_filename,decision_snapshot,admin_notes,lifecycle_timeline,last_update_by,last_update_at,packet_stage,packet_version,packet_draft_json,packet_validation_json,canonical_packet_json,attachment_manifest_json,packet_review_status,packet_confirmed_at,packet_last_compiled_at";
  const packetFallbackSelect =
    "intake_id,submitted_at,created_at,company,email,decision_type,target_date,notes,source,mode,routed,lifecycle_status,payment_status,payment_link,scope_confirmed_at,payment_confirmed_at,execution_started_at,delivered_at,report_pdf_url,report_pdf_filename,decision_snapshot,admin_notes,lifecycle_timeline,last_update_by,last_update_at";
  const fallbackSelect =
    "intake_id,submitted_at,created_at,company,email,decision_type,target_date,notes,source,mode,routed";

  try {
    let response = await fetch(
      `${config.supabaseUrl}/rest/v1/${config.table}?select=${encodeURIComponent(fullSelect)}&order=created_at.desc&limit=${limit}`,
      {
        method: "GET",
        headers,
      }
    );

    if (!response.ok) {
      const reason = await response.text();
      if (
        isMissingColumnError(reason, "clerk_user_id") ||
        isMissingColumnError(reason, "kpi_brief_count") ||
        isMissingColumnError(reason, "option_readiness") ||
        LIFECYCLE_OPTIONAL_COLUMNS.some((columnName) => isMissingColumnError(reason, columnName)) ||
        PACKET_OPTIONAL_COLUMNS.some((columnName) => isMissingColumnError(reason, columnName))
      ) {
        response = await fetch(
          `${config.supabaseUrl}/rest/v1/${config.table}?select=${encodeURIComponent(packetFallbackSelect)}&order=created_at.desc&limit=${limit}`,
          {
            method: "GET",
            headers,
          }
        );
        if (!response.ok) {
          const fallbackReason = await response.text();
          if (
            LIFECYCLE_OPTIONAL_COLUMNS.some((columnName) => isMissingColumnError(fallbackReason, columnName))
          ) {
            response = await fetch(
              `${config.supabaseUrl}/rest/v1/${config.table}?select=${encodeURIComponent(fallbackSelect)}&order=created_at.desc&limit=${limit}`,
              {
                method: "GET",
                headers,
              }
            );
          } else {
            console.error("[pilot-intake] supabase queue packet fallback failed", response.status, fallbackReason);
            return {
              ok: false,
              configured: true,
              status: response.status,
              error: "Unable to load pilot intake queue.",
            };
          }
        }
      } else {
        console.error("[pilot-intake] supabase queue query failed", response.status, reason);
        return {
          ok: false,
          configured: true,
          status: response.status,
          error: "Unable to load pilot intake queue.",
        };
      }
    }

    if (!response.ok) {
      const reason = await response.text();
      console.error("[pilot-intake] supabase queue fallback failed", response.status, reason);
      return {
        ok: false,
        configured: true,
        status: response.status,
        error: "Unable to load pilot intake queue.",
      };
    }

    const rows = await response.json().catch(() => []);
    const items = Array.isArray(rows)
      ? rows.map((row) => ({
          ...hydratePacketFields(row),
          intake_id: asString(row.intake_id),
          submitted_at: asString(row.submitted_at || row.created_at),
          created_at: asString(row.created_at),
          company: asString(row.company),
          email: asString(row.email),
          clerk_user_id: asString(row.clerk_user_id),
          decision_type: asString(row.decision_type),
          kpi_brief_count: Number.isFinite(Number(row.kpi_brief_count)) ? Number(row.kpi_brief_count) : 1,
          option_readiness: asString(row.option_readiness || "ready"),
          target_date: asString(row.target_date),
          notes: asString(row.notes),
          source: asString(row.source),
          mode: asString(row.mode || "supabase"),
          routed: Boolean(row.routed),
          lifecycle_status: asString(row.lifecycle_status || "submitted"),
          payment_status: asString(row.payment_status || "pending"),
          payment_link: asString(row.payment_link),
          scope_confirmed_at: asString(row.scope_confirmed_at),
          payment_confirmed_at: asString(row.payment_confirmed_at),
          execution_started_at: asString(row.execution_started_at),
          delivered_at: asString(row.delivered_at),
          report_pdf_url: asString(row.report_pdf_url),
          report_pdf_filename: asString(row.report_pdf_filename),
          decision_snapshot:
            row.decision_snapshot && typeof row.decision_snapshot === "object" ? row.decision_snapshot : null,
          admin_notes: asString(row.admin_notes),
          lifecycle_timeline: Array.isArray(row.lifecycle_timeline)
            ? row.lifecycle_timeline
                .map((event) => ({
                  ts: asString(event?.ts),
                  type: asString(event?.type),
                  detail: asString(event?.detail),
                }))
                .filter((event) => event.ts && event.type)
            : [],
          last_update_by: asString(row.last_update_by),
          last_update_at: asString(row.last_update_at),
        }))
      : [];

    return {
      ok: true,
      configured: true,
      items,
      mode: "supabase",
    };
  } catch (error) {
    console.error("[pilot-intake] supabase queue query error", error?.message || error);
    return {
      ok: false,
      configured: true,
      status: 502,
      error: "Unable to load pilot intake queue.",
    };
  }
}

async function fetchPilotIntakeById({ intakeId }) {
  const config = getPilotStorageConfig();
  if (!config.configured) {
    return {
      ok: false,
      configured: false,
      status: 503,
      error: "Pilot intake storage is not configured.",
      mode: "log-only",
    };
  }

  if (!isSafeTableName(config.table)) {
    console.error("[pilot-intake] invalid storage table name for lookup", config.table);
    return {
      ok: false,
      configured: true,
      status: 503,
      error: "Pilot intake storage table is misconfigured.",
    };
  }

  const normalizedIntakeId = asString(intakeId);
  if (!normalizedIntakeId) {
    return {
      ok: false,
      configured: true,
      status: 400,
      error: "Missing intake_id",
    };
  }

  const headers = {
    "Content-Type": "application/json",
    apikey: config.serviceRoleKey,
    Authorization: `Bearer ${config.serviceRoleKey}`,
  };

  const fullSelect =
    "intake_id,submitted_at,created_at,company,email,clerk_user_id,decision_type,kpi_brief_count,option_readiness,target_date,notes,source,mode,routed,lifecycle_status,payment_status,payment_link,scope_confirmed_at,payment_confirmed_at,execution_started_at,delivered_at,report_pdf_url,report_pdf_filename,decision_snapshot,admin_notes,lifecycle_timeline,last_update_by,last_update_at,packet_stage,packet_version,packet_draft_json,packet_validation_json,canonical_packet_json,attachment_manifest_json,packet_review_status,packet_confirmed_at,packet_last_compiled_at";
  const packetFallbackSelect =
    "intake_id,submitted_at,created_at,company,email,decision_type,target_date,notes,source,mode,routed,lifecycle_status,payment_status,payment_link,scope_confirmed_at,payment_confirmed_at,execution_started_at,delivered_at,report_pdf_url,report_pdf_filename,decision_snapshot,admin_notes,lifecycle_timeline,last_update_by,last_update_at";
  const fallbackSelect =
    "intake_id,submitted_at,created_at,company,email,decision_type,target_date,notes,source,mode,routed";

  try {
    const filter = `intake_id=eq.${encodeURIComponent(normalizedIntakeId)}`;
    let response = await fetch(
      `${config.supabaseUrl}/rest/v1/${config.table}?select=${encodeURIComponent(fullSelect)}&${filter}&limit=1`,
      {
        method: "GET",
        headers,
      }
    );

    if (!response.ok) {
      const reason = await response.text();
      if (
        isMissingColumnError(reason, "clerk_user_id") ||
        isMissingColumnError(reason, "kpi_brief_count") ||
        isMissingColumnError(reason, "option_readiness") ||
        LIFECYCLE_OPTIONAL_COLUMNS.some((columnName) => isMissingColumnError(reason, columnName)) ||
        PACKET_OPTIONAL_COLUMNS.some((columnName) => isMissingColumnError(reason, columnName))
      ) {
        response = await fetch(
          `${config.supabaseUrl}/rest/v1/${config.table}?select=${encodeURIComponent(packetFallbackSelect)}&${filter}&limit=1`,
          {
            method: "GET",
            headers,
          }
        );
        if (!response.ok) {
          const fallbackReason = await response.text();
          if (
            LIFECYCLE_OPTIONAL_COLUMNS.some((columnName) => isMissingColumnError(fallbackReason, columnName))
          ) {
            response = await fetch(
              `${config.supabaseUrl}/rest/v1/${config.table}?select=${encodeURIComponent(fallbackSelect)}&${filter}&limit=1`,
              {
                method: "GET",
                headers,
              }
            );
          } else {
            console.error("[pilot-intake] supabase intake packet fallback failed", response.status, fallbackReason);
            return {
              ok: false,
              configured: true,
              status: response.status,
              error: "Unable to load intake.",
            };
          }
        }
      } else {
        console.error("[pilot-intake] supabase intake lookup failed", response.status, reason);
        return {
          ok: false,
          configured: true,
          status: response.status,
          error: "Unable to load intake.",
        };
      }
    }

    if (!response.ok) {
      const reason = await response.text();
      console.error("[pilot-intake] supabase intake lookup fallback failed", response.status, reason);
      return {
        ok: false,
        configured: true,
        status: response.status,
        error: "Unable to load intake.",
      };
    }

    const rows = await response.json().catch(() => []);
    if (!Array.isArray(rows) || rows.length === 0) {
      return {
        ok: false,
        configured: true,
        status: 404,
        error: "Intake not found",
      };
    }

    const row = rows[0];
    return {
      ok: true,
      configured: true,
      mode: "supabase",
      item: {
        ...hydratePacketFields(row),
        intake_id: asString(row.intake_id),
        submitted_at: asString(row.submitted_at || row.created_at),
        created_at: asString(row.created_at),
        company: asString(row.company),
        email: asString(row.email),
        clerk_user_id: asString(row.clerk_user_id),
        decision_type: asString(row.decision_type),
        kpi_brief_count: Number.isFinite(Number(row.kpi_brief_count)) ? Number(row.kpi_brief_count) : 1,
        option_readiness: asString(row.option_readiness || "ready"),
        target_date: asString(row.target_date),
        notes: asString(row.notes),
        source: asString(row.source),
        mode: asString(row.mode || "supabase"),
        routed: Boolean(row.routed),
        lifecycle_status: asString(row.lifecycle_status || "submitted"),
        payment_status: asString(row.payment_status || "pending"),
        payment_link: asString(row.payment_link),
        scope_confirmed_at: asString(row.scope_confirmed_at),
        payment_confirmed_at: asString(row.payment_confirmed_at),
        execution_started_at: asString(row.execution_started_at),
        delivered_at: asString(row.delivered_at),
        report_pdf_url: asString(row.report_pdf_url),
        report_pdf_filename: asString(row.report_pdf_filename),
        decision_snapshot:
          row.decision_snapshot && typeof row.decision_snapshot === "object" ? row.decision_snapshot : null,
        admin_notes: asString(row.admin_notes),
        lifecycle_timeline: Array.isArray(row.lifecycle_timeline)
          ? row.lifecycle_timeline
              .map((event) => ({
                ts: asString(event?.ts),
                type: asString(event?.type),
                detail: asString(event?.detail),
              }))
              .filter((event) => event.ts && event.type)
          : [],
        last_update_by: asString(row.last_update_by),
        last_update_at: asString(row.last_update_at),
      },
    };
  } catch (error) {
    console.error("[pilot-intake] supabase intake lookup error", error?.message || error);
    return {
      ok: false,
      configured: true,
      status: 502,
      error: "Unable to load intake.",
    };
  }
}

function withNullableString(value) {
  if (value == null) return null;
  const parsed = asString(value);
  return parsed || null;
}

function sanitizeLifecyclePatch(patch = {}, actor = "") {
  const payload = {};

  if (patch.lifecycle_status !== undefined) payload.lifecycle_status = withNullableString(patch.lifecycle_status);
  if (patch.payment_status !== undefined) payload.payment_status = withNullableString(patch.payment_status);
  if (patch.payment_link !== undefined) payload.payment_link = withNullableString(patch.payment_link);
  if (patch.scope_confirmed_at !== undefined) payload.scope_confirmed_at = withNullableString(patch.scope_confirmed_at);
  if (patch.payment_confirmed_at !== undefined) payload.payment_confirmed_at = withNullableString(patch.payment_confirmed_at);
  if (patch.execution_started_at !== undefined) payload.execution_started_at = withNullableString(patch.execution_started_at);
  if (patch.delivered_at !== undefined) payload.delivered_at = withNullableString(patch.delivered_at);
  if (patch.report_pdf_url !== undefined) payload.report_pdf_url = withNullableString(patch.report_pdf_url);
  if (patch.report_pdf_filename !== undefined) payload.report_pdf_filename = withNullableString(patch.report_pdf_filename);
  if (patch.admin_notes !== undefined) payload.admin_notes = withNullableString(patch.admin_notes);

  if (patch.decision_snapshot !== undefined) {
    payload.decision_snapshot =
      patch.decision_snapshot && typeof patch.decision_snapshot === "object" ? patch.decision_snapshot : null;
  }

  if (patch.lifecycle_timeline !== undefined) {
    payload.lifecycle_timeline = Array.isArray(patch.lifecycle_timeline)
      ? patch.lifecycle_timeline
          .map((event) => ({
            ts: withNullableString(event?.ts) || new Date().toISOString(),
            type: withNullableString(event?.type) || "status_changed",
            detail: withNullableString(event?.detail) || "",
          }))
          .slice(-40)
      : null;
  }

  payload.last_update_by = withNullableString(actor || patch.last_update_by || "admin");
  payload.last_update_at = new Date().toISOString();
  return payload;
}

function sanitizePacketPatch(patch = {}, actor = "") {
  const payload = {};

  if (patch.packet_stage !== undefined) payload.packet_stage = withNullableString(patch.packet_stage);
  if (patch.packet_version !== undefined) payload.packet_version = withNullableString(patch.packet_version);
  if (patch.packet_review_status !== undefined) {
    payload.packet_review_status = withNullableString(patch.packet_review_status);
  }
  if (patch.packet_draft_json !== undefined) {
    payload.packet_draft_json = asJsonObject(patch.packet_draft_json);
  }
  if (patch.packet_validation_json !== undefined) {
    payload.packet_validation_json = asJsonObject(patch.packet_validation_json);
  }
  if (patch.canonical_packet_json !== undefined) {
    payload.canonical_packet_json = asJsonObject(patch.canonical_packet_json);
  }
  if (patch.attachment_manifest_json !== undefined) {
    payload.attachment_manifest_json = asJsonArray(patch.attachment_manifest_json);
  }
  if (patch.packet_confirmed_at !== undefined) {
    payload.packet_confirmed_at = withNullableString(patch.packet_confirmed_at);
  }
  if (patch.packet_last_compiled_at !== undefined) {
    payload.packet_last_compiled_at = withNullableString(patch.packet_last_compiled_at);
  }

  payload.last_update_by = withNullableString(actor || patch.last_update_by || "system");
  payload.last_update_at = new Date().toISOString();
  return payload;
}

async function patchSupabaseRecordByIntakeId(config, intakeId, patchPayload, selectFields) {
  const select = asString(
    selectFields,
    "intake_id,lifecycle_status,payment_status,payment_link,scope_confirmed_at,payment_confirmed_at,execution_started_at,delivered_at,report_pdf_url,report_pdf_filename,decision_snapshot,admin_notes,lifecycle_timeline,last_update_by,last_update_at"
  );
  const response = await fetch(
    `${config.supabaseUrl}/rest/v1/${config.table}?intake_id=eq.${encodeURIComponent(intakeId)}&select=${encodeURIComponent(select)}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        apikey: config.serviceRoleKey,
        Authorization: `Bearer ${config.serviceRoleKey}`,
        Prefer: "return=representation",
      },
      body: JSON.stringify(patchPayload),
    }
  );

  if (!response.ok) {
    return { ok: false, status: response.status, reason: await response.text() };
  }

  const rows = await response.json().catch(() => []);
  if (!Array.isArray(rows) || !rows.length) {
    return { ok: false, status: 404, reason: "Intake not found" };
  }

  return { ok: true, row: rows[0] };
}

async function updatePilotIntakeLifecycle({ intakeId, patch = {}, actor = "admin" }) {
  const config = getPilotStorageConfig();
  if (!config.configured) {
    return {
      ok: false,
      configured: false,
      status: 503,
      error: "Pilot intake storage is not configured.",
      mode: "log-only",
    };
  }

  if (!isSafeTableName(config.table)) {
    console.error("[pilot-intake] invalid storage table name for lifecycle update", config.table);
    return {
      ok: false,
      configured: true,
      status: 503,
      error: "Pilot intake storage table is misconfigured.",
    };
  }

  const normalizedIntakeId = asString(intakeId);
  if (!normalizedIntakeId) {
    return {
      ok: false,
      configured: true,
      status: 400,
      error: "Missing intake_id",
    };
  }

  let payload = sanitizeLifecyclePatch(patch, actor);
  if (!Object.keys(payload).length) {
    return {
      ok: false,
      configured: true,
      status: 400,
      error: "No lifecycle changes provided",
    };
  }

  const missingColumns = [];
  while (true) {
    if (!Object.keys(payload).length) {
      return {
        ok: false,
        configured: true,
        status: 503,
        error: "Lifecycle columns are missing in pilot_intakes table.",
        missingColumns,
      };
    }

    const updateResult = await patchSupabaseRecordByIntakeId(config, normalizedIntakeId, payload);
    if (updateResult.ok) {
      const row = updateResult.row || {};
      return {
        ok: true,
        configured: true,
        mode: "supabase",
        missingColumns,
        item: {
          intake_id: asString(row.intake_id),
          lifecycle_status: asString(row.lifecycle_status || "submitted"),
          payment_status: asString(row.payment_status || "pending"),
          payment_link: asString(row.payment_link),
          scope_confirmed_at: asString(row.scope_confirmed_at),
          payment_confirmed_at: asString(row.payment_confirmed_at),
          execution_started_at: asString(row.execution_started_at),
          delivered_at: asString(row.delivered_at),
          report_pdf_url: asString(row.report_pdf_url),
          report_pdf_filename: asString(row.report_pdf_filename),
          decision_snapshot:
            row.decision_snapshot && typeof row.decision_snapshot === "object" ? row.decision_snapshot : null,
          admin_notes: asString(row.admin_notes),
          lifecycle_timeline: Array.isArray(row.lifecycle_timeline)
            ? row.lifecycle_timeline
                .map((event) => ({
                  ts: asString(event?.ts),
                  type: asString(event?.type),
                  detail: asString(event?.detail),
                }))
                .filter((event) => event.ts && event.type)
            : [],
          last_update_by: asString(row.last_update_by),
          last_update_at: asString(row.last_update_at),
        },
      };
    }

    if (updateResult.status === 404) {
      return {
        ok: false,
        configured: true,
        status: 404,
        error: "Intake not found",
      };
    }

    const missingColumn = Object.keys(payload).find((columnName) =>
      isMissingColumnError(updateResult.reason, columnName)
    );
    if (!missingColumn) {
      console.error(
        "[pilot-intake] supabase lifecycle update failed",
        updateResult.status,
        updateResult.reason
      );
      return {
        ok: false,
        configured: true,
        status: 502,
        error: "Unable to update intake lifecycle.",
      };
    }

    missingColumns.push(missingColumn);
    console.warn(`[pilot-intake] ${missingColumn} column missing; retrying lifecycle update without it`);
    delete payload[missingColumn];
  }
}

async function updatePilotIntakePacket({ intakeId, patch = {}, actor = "system", currentItem = null }) {
  const config = getPilotStorageConfig();
  if (!config.configured) {
    return {
      ok: false,
      configured: false,
      status: 503,
      error: "Pilot intake storage is not configured.",
      mode: "log-only",
    };
  }

  if (!isSafeTableName(config.table)) {
    console.error("[pilot-intake] invalid storage table name for packet update", config.table);
    return {
      ok: false,
      configured: true,
      status: 503,
      error: "Pilot intake storage table is misconfigured.",
    };
  }

  const normalizedIntakeId = asString(intakeId);
  if (!normalizedIntakeId) {
    return {
      ok: false,
      configured: true,
      status: 400,
      error: "Missing intake_id",
    };
  }

  const current =
    currentItem && typeof currentItem === "object"
      ? { ok: true, item: currentItem }
      : await fetchPilotIntakeById({ intakeId: normalizedIntakeId });
  if (!current.ok) {
    return current;
  }

  let payload = sanitizePacketPatch(patch, actor);
  payload.decision_snapshot = buildDecisionSnapshotWithPacketState(current.item?.decision_snapshot, payload);

  const selectFields = "intake_id,decision_snapshot,last_update_by,last_update_at";

  const missingColumns = [];
  while (true) {
    if (!Object.keys(payload).length) {
      return {
        ok: false,
        configured: true,
        status: 400,
        error: "No packet changes provided",
      };
    }

    const updateResult = await patchSupabaseRecordByIntakeId(config, normalizedIntakeId, payload, selectFields);
    if (updateResult.ok) {
      const row = updateResult.row || {};
      return {
        ok: true,
        configured: true,
        mode: "supabase",
        missingColumns,
        item: {
          intake_id: asString(row.intake_id),
          decision_snapshot: asJsonObject(row.decision_snapshot),
          last_update_by: asString(row.last_update_by),
          last_update_at: asString(row.last_update_at),
          ...hydratePacketFields(row),
        },
      };
    }

    if (updateResult.status === 404) {
      return {
        ok: false,
        configured: true,
        status: 404,
        error: "Intake not found",
      };
    }

    const missingColumn = Object.keys(payload).find((columnName) =>
      PACKET_OPTIONAL_COLUMNS.includes(columnName) && isMissingColumnError(updateResult.reason, columnName)
    );
    if (!missingColumn) {
      console.error("[pilot-intake] packet update failed", updateResult.status, updateResult.reason);
      return {
        ok: false,
        configured: true,
        status: 502,
        error: "Unable to update intake packet.",
      };
    }

    missingColumns.push(missingColumn);
    console.warn(`[pilot-intake] ${missingColumn} column missing; retrying packet update without it`);
    delete payload[missingColumn];
  }
}

module.exports = {
  persistIntakeRecord,
  fetchPilotIntakeStats,
  fetchPilotIntakeQueue,
  fetchPilotIntakeById,
  updatePilotIntakeLifecycle,
  updatePilotIntakePacket,
};
