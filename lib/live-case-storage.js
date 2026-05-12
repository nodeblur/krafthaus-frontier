const { asString } = require("./http");
const { makeSnapshotId } = require("./id-format");

function stripWrappingQuotes(value) {
  let raw = asString(value).trim();
  while (
    raw.length >= 2 &&
    ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")))
  ) {
    raw = raw.slice(1, -1).trim();
  }
  raw = raw.replace(/(?:\\r|\\n)+$/g, "").trim();
  return raw;
}

function normalizeLiveCaseTableName(value, fallback = "live_case_snapshots") {
  const raw = asString(value);
  if (!raw) {
    return { value: fallback, valid: true, source: "default", raw };
  }

  const cleaned = stripWrappingQuotes(raw);
  const schemaMatch = cleaned.match(/^(?:"?([a-zA-Z_][a-zA-Z0-9_]*)"?\.)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?$/);
  if (!schemaMatch) {
    return { value: cleaned, valid: false, source: "env", raw };
  }

  const table = asString(schemaMatch[2]);
  if (!isSafeTableName(table)) {
    return { value: table, valid: false, source: "env", raw };
  }

  return { value: table, valid: true, source: "env", raw };
}

function getLiveCaseStorageConfig() {
  const supabaseUrl = stripWrappingQuotes(
    asString(process.env.KRAFTHAUS_SUPABASE_URL || process.env.SUPABASE_URL)
  ).replace(/\/$/, "");
  const serviceRoleKey = stripWrappingQuotes(
    asString(process.env.KRAFTHAUS_SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)
  );
  const parsedTable = normalizeLiveCaseTableName(asString(process.env.KRAFTHAUS_LIVE_CASE_TABLE), "live_case_snapshots");
  const configured = Boolean(supabaseUrl && serviceRoleKey);
  const partiallyConfigured = Boolean(supabaseUrl || serviceRoleKey) && !configured;
  return {
    supabaseUrl,
    serviceRoleKey,
    table: parsedTable.value,
    tableRaw: parsedTable.raw,
    tableValid: parsedTable.valid,
    tableSource: parsedTable.source,
    configured,
    partiallyConfigured,
  };
}

function isSafeTableName(value) {
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value);
}

function isMissingTableError(reason, tableName) {
  const raw = asString(reason);
  const message = raw.toLowerCase();
  const table = asString(tableName).toLowerCase();
  if (!message) return false;

  let parsedCode = "";
  let parsedMessage = "";
  try {
    const parsed = JSON.parse(raw);
    parsedCode = asString(parsed.code).toUpperCase();
    parsedMessage = asString(parsed.message).toLowerCase();
  } catch {
    // Reason may be plain text.
  }

  const haystack = `${message}\n${parsedMessage}`;
  return (
    parsedCode === "PGRST205" ||
    haystack.includes("could not find the table") ||
    haystack.includes(`public.${table}`) ||
    (table && haystack.includes(table) && haystack.includes("schema cache"))
  );
}

function buildInvalidTableResponse(config, operation) {
  console.error(
    `[live-case-storage] invalid table name for ${operation}; raw=${JSON.stringify(
      config.tableRaw
    )} normalized=${JSON.stringify(config.table)} source=${config.tableSource}`
  );
  return {
    ok: false,
    configured: true,
    status: 503,
    error: "Live case storage table is misconfigured.",
  };
}

function normalizeSnapshotRow(row = {}) {
  const caseData = row.case_data && typeof row.case_data === "object" ? row.case_data : {};
  const packetData = row.packet_data && typeof row.packet_data === "object" ? row.packet_data : {};
  const pdfPayload = row.pdf_payload && typeof row.pdf_payload === "object" ? row.pdf_payload : {};
  const metricsData = row.metrics_data && typeof row.metrics_data === "object" ? row.metrics_data : {};
  const runtimeData = row.runtime_data && typeof row.runtime_data === "object" ? row.runtime_data : {};

  return {
    snapshotId: asString(row.snapshot_id),
    createdAt: asString(row.created_at),
    generatedAt: asString(row.generated_at || row.created_at),
    source: asString(row.source),
    caseData,
    packetData,
    pdfPayload,
    metricsData,
    runtimeData,
  };
}

function snapshotPublishStatus(snapshot = {}) {
  return asString(
    snapshot?.runtimeData?.pipeline?.publishStatus ||
      snapshot?.packetData?.pipeline?.publishStatus ||
      snapshot?.pdfPayload?.publishStatus
  ).toUpperCase();
}

function pickPreferredLatestSnapshot(rows = []) {
  const normalizedRows = (Array.isArray(rows) ? rows : [])
    .map((row) => normalizeSnapshotRow(row))
    .filter((row) => row && typeof row === "object");
  if (!normalizedRows.length) return null;
  const published = normalizedRows.find((row) => snapshotPublishStatus(row) === "PUBLISHED");
  return published || normalizedRows[0];
}

function buildHeaders(config, extra = {}) {
  return {
    "Content-Type": "application/json",
    apikey: config.serviceRoleKey,
    Authorization: `Bearer ${config.serviceRoleKey}`,
    ...extra,
  };
}

async function fetchLatestLiveCaseSnapshot() {
  const config = getLiveCaseStorageConfig();
  if (!config.configured) {
    return {
      ok: true,
      configured: false,
      partial: config.partiallyConfigured,
      found: false,
    };
  }

  if (!config.tableValid) {
    return buildInvalidTableResponse(config, "fetch-latest");
  }

  const select = "snapshot_id,created_at,generated_at,source,case_data,packet_data,pdf_payload,metrics_data,runtime_data";
  const url = `${config.supabaseUrl}/rest/v1/${config.table}?select=${select}&order=created_at.desc&limit=8`;

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: buildHeaders(config),
    });
    if (!response.ok) {
      const reason = await response.text();
      if (isMissingTableError(reason, config.table)) {
        return {
          ok: true,
          configured: true,
          found: false,
          missingTable: true,
        };
      }
      return {
        ok: false,
        configured: true,
        status: response.status,
        error: "Unable to load live case snapshot.",
      };
    }

    const rows = await response.json().catch(() => []);
    const preferred = pickPreferredLatestSnapshot(rows);
    if (!preferred || typeof preferred !== "object") {
      return {
        ok: true,
        configured: true,
        found: false,
      };
    }

    return {
      ok: true,
      configured: true,
      found: true,
      snapshot: preferred,
    };
  } catch (error) {
    return {
      ok: false,
      configured: true,
      status: 502,
      error: asString(error?.message, "Unable to load live case snapshot."),
    };
  }
}

async function fetchLiveCaseSnapshotById(snapshotId) {
  const safeSnapshotId = asString(snapshotId);
  if (!safeSnapshotId) {
    return {
      ok: false,
      configured: false,
      status: 400,
      error: "Missing snapshotId",
    };
  }

  const config = getLiveCaseStorageConfig();
  if (!config.configured) {
    return {
      ok: true,
      configured: false,
      partial: config.partiallyConfigured,
      found: false,
    };
  }

  if (!config.tableValid) {
    return buildInvalidTableResponse(config, "fetch-by-id");
  }

  const select = "snapshot_id,created_at,generated_at,source,case_data,packet_data,pdf_payload,metrics_data,runtime_data";
  const encoded = encodeURIComponent(`eq.${safeSnapshotId}`);
  const url = `${config.supabaseUrl}/rest/v1/${config.table}?select=${select}&snapshot_id=${encoded}&limit=1`;

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: buildHeaders(config),
    });
    if (!response.ok) {
      const reason = await response.text();
      if (isMissingTableError(reason, config.table)) {
        return {
          ok: true,
          configured: true,
          found: false,
          missingTable: true,
        };
      }
      return {
        ok: false,
        configured: true,
        status: response.status,
        error: "Unable to load live case snapshot.",
      };
    }

    const rows = await response.json().catch(() => []);
    const row = Array.isArray(rows) && rows.length ? rows[0] : null;
    if (!row || typeof row !== "object") {
      return {
        ok: true,
        configured: true,
        found: false,
      };
    }

    return {
      ok: true,
      configured: true,
      found: true,
      snapshot: normalizeSnapshotRow(row),
    };
  } catch (error) {
    return {
      ok: false,
      configured: true,
      status: 502,
      error: asString(error?.message, "Unable to load live case snapshot."),
    };
  }
}

async function insertLiveCaseSnapshot(snapshot = {}) {
  const config = getLiveCaseStorageConfig();
  if (!config.configured) {
    return {
      ok: false,
      configured: false,
      partial: config.partiallyConfigured,
      status: 503,
      error: "Live case storage is not configured.",
    };
  }

  if (!config.tableValid) {
    return buildInvalidTableResponse(config, "insert");
  }

  const nowIso = new Date().toISOString();
  const payload = {
    snapshot_id: asString(snapshot.snapshotId || makeSnapshotId()),
    source: asString(snapshot.source || "live_case_generator"),
    generated_at: asString(snapshot.generatedAt || nowIso),
    case_data: snapshot.caseData && typeof snapshot.caseData === "object" ? snapshot.caseData : {},
    packet_data: snapshot.packetData && typeof snapshot.packetData === "object" ? snapshot.packetData : {},
    pdf_payload: snapshot.pdfPayload && typeof snapshot.pdfPayload === "object" ? snapshot.pdfPayload : {},
    metrics_data: snapshot.metricsData && typeof snapshot.metricsData === "object" ? snapshot.metricsData : {},
    runtime_data: snapshot.runtimeData && typeof snapshot.runtimeData === "object" ? snapshot.runtimeData : {},
  };

  try {
    const response = await fetch(`${config.supabaseUrl}/rest/v1/${config.table}`, {
      method: "POST",
      headers: buildHeaders(config, { Prefer: "return=representation" }),
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const reason = await response.text();
      if (isMissingTableError(reason, config.table)) {
        return {
          ok: false,
          configured: true,
          status: 404,
          error: "Live case storage table is missing.",
          code: "LIVE_CASE_TABLE_MISSING",
        };
      }
      return {
        ok: false,
        configured: true,
        status: response.status,
        error: "Unable to store live case snapshot.",
      };
    }

    const rows = await response.json().catch(() => []);
    const row = Array.isArray(rows) && rows.length ? rows[0] : payload;
    return {
      ok: true,
      configured: true,
      snapshot: normalizeSnapshotRow(row),
    };
  } catch (error) {
    return {
      ok: false,
      configured: true,
      status: 502,
      error: asString(error?.message, "Unable to store live case snapshot."),
    };
  }
}

async function updateLiveCaseSnapshot(snapshotId, snapshot = {}) {
  const safeSnapshotId = asString(snapshotId);
  if (!safeSnapshotId) {
    return {
      ok: false,
      configured: false,
      status: 400,
      error: "Missing snapshotId",
    };
  }

  const config = getLiveCaseStorageConfig();
  if (!config.configured) {
    return {
      ok: false,
      configured: false,
      partial: config.partiallyConfigured,
      status: 503,
      error: "Live case storage is not configured.",
    };
  }

  if (!config.tableValid) {
    return buildInvalidTableResponse(config, "update");
  }

  const payload = {
    source: asString(snapshot.source || "live_case_generator"),
    generated_at: asString(snapshot.generatedAt || new Date().toISOString()),
    case_data: snapshot.caseData && typeof snapshot.caseData === "object" ? snapshot.caseData : {},
    packet_data: snapshot.packetData && typeof snapshot.packetData === "object" ? snapshot.packetData : {},
    pdf_payload: snapshot.pdfPayload && typeof snapshot.pdfPayload === "object" ? snapshot.pdfPayload : {},
    metrics_data: snapshot.metricsData && typeof snapshot.metricsData === "object" ? snapshot.metricsData : {},
    runtime_data: snapshot.runtimeData && typeof snapshot.runtimeData === "object" ? snapshot.runtimeData : {},
  };

  const encoded = encodeURIComponent(`eq.${safeSnapshotId}`);
  try {
    const response = await fetch(`${config.supabaseUrl}/rest/v1/${config.table}?snapshot_id=${encoded}`, {
      method: "PATCH",
      headers: buildHeaders(config, { Prefer: "return=representation" }),
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const reason = await response.text();
      if (isMissingTableError(reason, config.table)) {
        return {
          ok: false,
          configured: true,
          status: 404,
          error: "Live case storage table is missing.",
          code: "LIVE_CASE_TABLE_MISSING",
        };
      }
      return {
        ok: false,
        configured: true,
        status: response.status,
        error: "Unable to update live case snapshot.",
      };
    }

    const rows = await response.json().catch(() => []);
    const row = Array.isArray(rows) && rows.length ? rows[0] : null;
    if (!row || typeof row !== "object") {
      return {
        ok: false,
        configured: true,
        status: 404,
        error: "Live case snapshot not found.",
      };
    }

    return {
      ok: true,
      configured: true,
      snapshot: normalizeSnapshotRow(row),
    };
  } catch (error) {
    return {
      ok: false,
      configured: true,
      status: 502,
      error: asString(error?.message, "Unable to update live case snapshot."),
    };
  }
}

module.exports = {
  getLiveCaseStorageConfig,
  fetchLatestLiveCaseSnapshot,
  fetchLiveCaseSnapshotById,
  insertLiveCaseSnapshot,
  updateLiveCaseSnapshot,
};
