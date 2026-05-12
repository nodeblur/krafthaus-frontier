const { json, asString } = require("../lib/http");

const UPTIMEROBOT_V2_MONITORS_ENDPOINT = "https://api.uptimerobot.com/v2/getMonitors";
const DEFAULT_WINDOWS = [30, 90];
const TIMELINE_WINDOW_HOURS = 24;
const TIMELINE_LOG_LIMIT = 200;
const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_FETCH_TIMEOUT_MS = 6500;

function cleanText(value, maxLength = 500) {
  const parsed = asString(value, "");
  if (!parsed) return "";
  return parsed.slice(0, maxLength);
}

function parsePositiveInteger(value) {
  const parsed = Number.parseInt(String(value || "").trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function resolveFetchTimeoutMs() {
  const configured = parsePositiveInteger(process.env.UPTIMEROBOT_FETCH_TIMEOUT_MS);
  if (configured > 0) {
    return Math.min(Math.max(configured, 1000), 20000);
  }
  return DEFAULT_FETCH_TIMEOUT_MS;
}

function parsePositiveIntegerList(raw) {
  if (!raw) return [];
  const values = String(raw)
    .split(/[\s,]+/)
    .map((item) => parsePositiveInteger(item))
    .filter((item) => item > 0);
  return [...new Set(values)];
}

function toNumber(value, fallback = null) {
  const parsed = Number.parseFloat(String(value || "").trim());
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clampRatio(value) {
  if (!Number.isFinite(value)) return null;
  if (value < 0) return 0;
  if (value > 100) return 100;
  return value;
}

function parseCustomRatioString(raw) {
  if (!raw || typeof raw !== "string") return [];
  return raw
    .split(/[-,]/)
    .map((item) => toNumber(item, null))
    .filter((item) => item !== null);
}

function ratioToDowntimeMinutes(ratioPct, days) {
  if (!Number.isFinite(ratioPct) || !Number.isFinite(days) || days <= 0) return null;
  const totalMinutes = days * 24 * 60;
  return Math.max(0, Math.round(totalMinutes * (1 - ratioPct / 100)));
}

function parseUnixTimestampMs(value) {
  const raw = Number.parseInt(String(value || "").trim(), 10);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw > 10 ** 12 ? raw : raw * 1000;
}

function mapUptimeLogTypeToState(typeCode) {
  const type = Number(typeCode);
  if (type === 1) return "down";
  if (type === 2) return "up";
  return null;
}

function normalizeMonitorLogs(logs) {
  if (!Array.isArray(logs)) return [];
  return logs
    .map((log) => {
      const timestampMs = parseUnixTimestampMs(log?.datetime || log?.timestamp || log?.time);
      const typeCode = parsePositiveInteger(log?.type || log?.event_type || log?.status);
      const state = mapUptimeLogTypeToState(typeCode);
      return {
        timestampMs,
        state,
      };
    })
    .filter((entry) => entry.timestampMs > 0 && entry.state)
    .sort((a, b) => a.timestampMs - b.timestampMs);
}

function mapMonitorStatus(code) {
  const statusCode = Number(code);
  if (statusCode === 2) return { label: "Up", tone: "ok", state: "up" };
  if (statusCode === 8) return { label: "Degraded", tone: "warn", state: "degraded" };
  if (statusCode === 9) return { label: "Down", tone: "err", state: "down" };
  if (statusCode === 1) return { label: "Not checked", tone: "warn", state: "unknown" };
  if (statusCode === 0) return { label: "Paused", tone: "warn", state: "paused" };
  return { label: "Unknown", tone: "warn", state: "unknown" };
}

function mapMonitorStatusToTimelineState(code) {
  const statusCode = Number(code);
  if (statusCode === 2) return "up";
  if (statusCode === 8 || statusCode === 9) return "down";
  return "unknown";
}

function getTimelineInitialState({ statusCode, logs, windowStartMs }) {
  const latestBeforeWindow = logs.filter((entry) => entry.timestampMs <= windowStartMs).slice(-1)[0];
  if (latestBeforeWindow?.state) return latestBeforeWindow.state;

  const currentState = mapMonitorStatusToTimelineState(statusCode);
  const firstInWindow = logs.find((entry) => entry.timestampMs > windowStartMs);
  if (!firstInWindow?.state) return currentState;
  if (firstInWindow.state === "up") return "down";
  if (firstInWindow.state === "down") return "up";
  return currentState;
}

function addSegmentMsToBuckets({ fromMs, toMs, state, buckets, windowStartMs }) {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return;
  let cursor = fromMs;
  while (cursor < toMs) {
    const rawIndex = Math.floor((cursor - windowStartMs) / HOUR_MS);
    const bucketIndex = Math.max(0, Math.min(TIMELINE_WINDOW_HOURS - 1, rawIndex));
    const bucketStartMs = windowStartMs + bucketIndex * HOUR_MS;
    const bucketEndMs = bucketStartMs + HOUR_MS;
    const segmentEnd = Math.min(toMs, bucketEndMs);
    const deltaMs = Math.max(0, segmentEnd - cursor);
    if (deltaMs > 0) {
      if (state === "down") buckets[bucketIndex].downMs += deltaMs;
      else if (state !== "up") buckets[bucketIndex].unknownMs += deltaMs;
    }
    cursor = segmentEnd;
  }
}

function buildTimeline24h({ statusCode, logs, nowMs = Date.now() }) {
  const windowStartMs = nowMs - TIMELINE_WINDOW_HOURS * HOUR_MS;
  const inRangeLogs = logs.filter((entry) => entry.timestampMs > windowStartMs && entry.timestampMs <= nowMs);
  const initialState = getTimelineInitialState({ statusCode, logs, windowStartMs });
  const buckets = Array.from({ length: TIMELINE_WINDOW_HOURS }, (_, idx) => ({
    index: idx,
    startMs: windowStartMs + idx * HOUR_MS,
    endMs: windowStartMs + (idx + 1) * HOUR_MS,
    downMs: 0,
    unknownMs: 0,
  }));

  let incidents24h = 0;
  let cursorMs = windowStartMs;
  let state = initialState;

  for (const entry of inRangeLogs) {
    const eventMs = Math.max(windowStartMs, Math.min(nowMs, entry.timestampMs));
    addSegmentMsToBuckets({ fromMs: cursorMs, toMs: eventMs, state, buckets, windowStartMs });
    if (entry.state === "down" && state !== "down") incidents24h += 1;
    state = entry.state;
    cursorMs = eventMs;
  }

  addSegmentMsToBuckets({ fromMs: cursorMs, toMs: nowMs, state, buckets, windowStartMs });

  const totalWindowMs = TIMELINE_WINDOW_HOURS * HOUR_MS;
  const totalDownMs = buckets.reduce((sum, bucket) => sum + bucket.downMs, 0);
  const totalUnknownMs = buckets.reduce((sum, bucket) => sum + bucket.unknownMs, 0);
  const knownWindowMs = Math.max(0, totalWindowMs - totalUnknownMs);
  const ratio24h = knownWindowMs <= 0 ? null : clampRatio(100 * (1 - totalDownMs / totalWindowMs));

  return {
    windowHours: TIMELINE_WINDOW_HOURS,
    incidents24h,
    downtimeMinutes24h: Math.round(totalDownMs / 60000),
    ratio24h,
    buckets: buckets.map((bucket) => {
      const downShare = bucket.downMs / HOUR_MS;
      const unknownShare = bucket.unknownMs / HOUR_MS;
      let status = "up";
      let tone = "ok";
      if (downShare >= 0.5) {
        status = "down";
        tone = "err";
      } else if (downShare > 0) {
        status = "partial";
        tone = "warn";
      } else if (unknownShare >= 0.5) {
        status = "unknown";
        tone = "warn";
      }
      return {
        index: bucket.index,
        startAt: new Date(bucket.startMs).toISOString(),
        endAt: new Date(bucket.endMs).toISOString(),
        status,
        tone,
        downtimeMinutes: Math.round(bucket.downMs / 60000),
      };
    }),
  };
}

function normalizeMonitorPayload(monitor, windows = DEFAULT_WINDOWS, options = {}) {
  const includeTimeline = options.includeTimeline === true;
  const allTimeRatioRaw =
    toNumber(monitor?.all_time_uptime_ratio, null) ??
    toNumber(monitor?.alltimeuptimeratio, null) ??
    toNumber(monitor?.all_time_uptime, null);
  const allTimeRatio = clampRatio(allTimeRatioRaw);
  const customRatios = parseCustomRatioString(cleanText(monitor?.custom_uptime_ratio || monitor?.customuptimeratio, 300));
  const statusCode = parsePositiveInteger(monitor?.status);
  const status = mapMonitorStatus(statusCode);
  const ratioByWindow = {};
  windows.forEach((windowDays, idx) => {
    ratioByWindow[windowDays] = clampRatio(customRatios[idx]);
  });
  const ratio30d = ratioByWindow[30] ?? null;
  const ratio90d = ratioByWindow[90] ?? null;
  const monitorId = parsePositiveInteger(monitor?.id);

  return {
    monitorId,
    monitorName: cleanText(monitor?.friendly_name || monitor?.friendlyname, 220) || `Monitor ${monitorId || "unknown"}`,
    monitorUrl: cleanText(monitor?.url, 500),
    statusCode: statusCode || null,
    statusLabel: status.label,
    statusTone: status.tone,
    statusState: status.state,
    intervalSeconds:
      parsePositiveInteger(monitor?.interval) ||
      parsePositiveInteger(monitor?.interval_seconds) ||
      parsePositiveInteger(monitor?.intervalSeconds) ||
      null,
    ratios: {
      ratio30d,
      ratio90d,
      ratioAllTime: allTimeRatio,
    },
    estimatedDowntimeMinutes: {
      ratio30d: ratioToDowntimeMinutes(ratio30d, 30),
      ratio90d: ratioToDowntimeMinutes(ratio90d, 90),
    },
    timeline24h: includeTimeline
      ? buildTimeline24h({
          statusCode,
          logs: normalizeMonitorLogs(monitor?.logs),
        })
      : null,
  };
}

async function fetchUptimeRobotMonitors({
  apiKey,
  monitorIds = [],
  windows = DEFAULT_WINDOWS,
  includeLogs = false,
  includeTimeline = false,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
}) {
  const normalizedIds = Array.isArray(monitorIds)
    ? monitorIds.map((value) => parsePositiveInteger(value)).filter((value) => value > 0)
    : [];

  const body = new URLSearchParams();
  body.set("api_key", apiKey);
  body.set("format", "json");
  body.set("logs", includeLogs ? "1" : "0");
  if (includeLogs) body.set("logs_limit", String(TIMELINE_LOG_LIMIT));
  body.set("response_times", "0");
  body.set("all_time_uptime_ratio", "1");
  body.set("custom_uptime_ratios", windows.join("-"));
  if (normalizedIds.length > 0) {
    body.set("monitors", normalizedIds.join("-"));
    body.set("limit", String(Math.max(normalizedIds.length, 1)));
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  let response;
  try {
    response = await fetch(UPTIMEROBOT_V2_MONITORS_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
      signal: controller.signal,
    });
  } catch (error) {
    const aborted = error && (error.name === "AbortError" || /aborted|timeout/i.test(String(error.message || "")));
    if (aborted) {
      throw new Error("uptimerobot_timeout");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = cleanText(payload?.error?.message || payload?.message || `uptimerobot_http_${response.status}`, 220);
    throw new Error(message || "uptimerobot_request_failed");
  }

  if (String(payload?.stat || "").toLowerCase() !== "ok") {
    const message = cleanText(payload?.error?.message || payload?.message || "uptimerobot_stat_not_ok", 220);
    throw new Error(message || "uptimerobot_stat_not_ok");
  }

  const monitors = Array.isArray(payload?.monitors) ? payload.monitors : [];
  if (!monitors.length) throw new Error("uptimerobot_monitor_not_found");

  return monitors.map((monitor) => normalizeMonitorPayload(monitor, windows, { includeTimeline }));
}

function summarizeMonitorSuite(monitors) {
  const rows = Array.isArray(monitors) ? monitors : [];
  const summary = {
    total: rows.length,
    up: 0,
    down: 0,
    degraded: 0,
    paused: 0,
    unknown: 0,
    status: "unknown",
  };

  rows.forEach((monitor) => {
    const statusCode = parsePositiveInteger(monitor?.statusCode);
    if (statusCode === 2) summary.up += 1;
    else if (statusCode === 9) summary.down += 1;
    else if (statusCode === 8) summary.degraded += 1;
    else if (statusCode === 0) summary.paused += 1;
    else summary.unknown += 1;
  });

  if (summary.total <= 0) summary.status = "unknown";
  else if (summary.down > 0) summary.status = "down";
  else if (summary.degraded > 0) summary.status = "degraded";
  else if (summary.up === summary.total) summary.status = "healthy";
  else if (summary.paused === summary.total) summary.status = "paused";
  else summary.status = "unknown";

  return summary;
}

function sortSuiteMonitors(monitors) {
  const rows = Array.isArray(monitors) ? [...monitors] : [];
  const scoreForStatus = (code) => {
    const statusCode = parsePositiveInteger(code);
    if (statusCode === 9) return 0;
    if (statusCode === 8) return 1;
    if (statusCode === 1) return 2;
    if (statusCode === 0) return 3;
    if (statusCode === 2) return 4;
    return 5;
  };

  rows.sort((a, b) => {
    const scoreDiff = scoreForStatus(a?.statusCode) - scoreForStatus(b?.statusCode);
    if (scoreDiff !== 0) return scoreDiff;
    const nameA = cleanText(a?.monitorName, 220).toLowerCase();
    const nameB = cleanText(b?.monitorName, 220).toLowerCase();
    if (nameA < nameB) return -1;
    if (nameA > nameB) return 1;
    return 0;
  });

  return rows;
}

module.exports = async function uptimeHandler(req, res) {
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Allow", "GET, OPTIONS");
    return res.end();
  }

  if (req.method !== "GET") {
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");

  const apiKey = cleanText(process.env.UPTIMEROBOT_API_KEY, 2000);
  const primaryMonitorId = parsePositiveInteger(process.env.UPTIMEROBOT_MONITOR_ID);
  const suiteMonitorIds = parsePositiveIntegerList(process.env.UPTIMEROBOT_MONITOR_IDS);
  const fetchTimeoutMs = resolveFetchTimeoutMs();

  if (!apiKey || !primaryMonitorId) {
    return json(
      res,
      503,
      {
        ok: false,
        error: "Uptime monitor is not configured",
        requiredEnv: ["UPTIMEROBOT_API_KEY", "UPTIMEROBOT_MONITOR_ID"],
      },
      { noStore: true }
    );
  }

  const configuredIds = suiteMonitorIds.length ? suiteMonitorIds : [primaryMonitorId];

  try {
    const [primaryResult, suiteResult] = await Promise.allSettled([
      fetchUptimeRobotMonitors({
        apiKey,
        monitorIds: [primaryMonitorId],
        includeLogs: true,
        includeTimeline: true,
        timeoutMs: fetchTimeoutMs,
      }),
      fetchUptimeRobotMonitors({
        apiKey,
        monitorIds: configuredIds,
        includeLogs: false,
        includeTimeline: false,
        timeoutMs: fetchTimeoutMs,
      }),
    ]);

    const warnings = [];
    if (primaryResult.status === "rejected") {
      warnings.push(cleanText(primaryResult.reason?.message || "primary_monitor_fetch_failed", 220));
    }
    if (suiteResult.status === "rejected") {
      warnings.push(cleanText(suiteResult.reason?.message || "monitor_suite_fetch_failed", 220));
    }

    const primaryMonitors = primaryResult.status === "fulfilled" ? primaryResult.value : [];
    const suiteCandidates = suiteResult.status === "fulfilled" ? suiteResult.value : [];
    let primaryMonitor = Array.isArray(primaryMonitors) ? primaryMonitors[0] : null;

    let suiteRows = sortSuiteMonitors(
      Array.from(
        new Map(
          [...(Array.isArray(suiteCandidates) ? suiteCandidates : [])]
            .filter((entry) => entry && parsePositiveInteger(entry.monitorId) > 0)
            .map((entry) => [parsePositiveInteger(entry.monitorId), entry])
        ).values()
      )
    );

    if (!primaryMonitor) {
      primaryMonitor = suiteRows.find((entry) => parsePositiveInteger(entry.monitorId) === primaryMonitorId) || null;
    }

    if (!primaryMonitor) {
      const fallbackPrimary = await fetchUptimeRobotMonitors({
        apiKey,
        monitorIds: [primaryMonitorId],
        includeLogs: false,
        includeTimeline: false,
        timeoutMs: fetchTimeoutMs,
      }).catch((error) => {
        warnings.push(cleanText(error?.message || "primary_monitor_fallback_failed", 220));
        return [];
      });
      primaryMonitor = Array.isArray(fallbackPrimary) ? fallbackPrimary[0] : null;
    }

    if (!primaryMonitor) throw new Error("uptimerobot_primary_monitor_not_found");

    if (!suiteRows.length) {
      suiteRows = [primaryMonitor];
    } else if (!suiteRows.some((entry) => parsePositiveInteger(entry.monitorId) === parsePositiveInteger(primaryMonitor.monitorId))) {
      suiteRows = sortSuiteMonitors([primaryMonitor, ...suiteRows]);
    }

    const suiteIdsPresent = new Set(suiteRows.map((row) => parsePositiveInteger(row.monitorId)).filter((id) => id > 0));
    const missingConfiguredMonitorIds = configuredIds.filter((id) => !suiteIdsPresent.has(id));

    return json(
      res,
      200,
      {
        ok: true,
        provider: "uptimerobot",
        checkedAt: new Date().toISOString(),
        monitor: primaryMonitor,
        suite: {
          ...summarizeMonitorSuite(suiteRows),
          monitorIdsConfigured: true,
          partialData: warnings.length > 0,
          warnings,
          missingConfiguredMonitorIds,
          monitors: suiteRows,
        },
      },
      { noStore: false }
    );
  } catch (error) {
    return json(
      res,
      502,
      {
        ok: false,
        error: "Failed to load uptime monitor",
        message: cleanText(error?.message || "unknown", 220),
        provider: "uptimerobot",
      },
      { noStore: true }
    );
  }
};
