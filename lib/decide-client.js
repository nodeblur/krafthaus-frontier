const { asString } = require("./http");
const { resolveDecideRuntimeConfig } = require("./decide-runtime-config");

if (typeof window !== "undefined") {
  throw new Error("decide-client must run server-side only");
}

function resolveConfig(config = {}) {
  return resolveDecideRuntimeConfig(config);
}

function buildEndpoint(baseUrl) {
  const trimmed = asString(baseUrl).replace(/\/+$/, "");
  if (!trimmed) return "";
  if (trimmed.endsWith("/api/decide")) return trimmed;
  return `${trimmed}/api/decide`;
}

function parseBody(rawText) {
  if (!rawText) return {};
  try {
    return JSON.parse(rawText);
  } catch {
    return { raw: rawText };
  }
}

function isRetriableStatus(statusCode) {
  const status = Number(statusCode);
  return Number.isFinite(status) && status >= 500;
}

function isRetriableCode(code) {
  return code === "DECIDE_TIMEOUT" || code === "DECIDE_NETWORK_ERROR";
}

async function requestOnce({ endpoint, apiKey, proxyToken, timeoutMs, requestId, payload }) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const headers = {
    "Content-Type": "application/json",
    "X-Request-Id": requestId,
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
    headers["X-API-Key"] = apiKey;
  }
  if (proxyToken) {
    headers["X-Decide-Proxy-Token"] = proxyToken;
  }

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const rawText = await response.text();
    const body = parseBody(rawText);
    const latencyMs = Date.now() - startedAt;
    const upstreamRequestId =
      asString(response.headers?.get?.("x-request-id")) ||
      asString(body.request_id) ||
      asString(body.meta && body.meta.request_id);

    if (!response.ok) {
      return {
        ok: false,
        latencyMs,
        upstreamRequestId,
        statusCode: response.status,
        error: {
          code: `DECIDE_HTTP_${response.status}`,
          message: asString(body.error || body.message, `Decide upstream HTTP ${response.status}`),
          retriable: isRetriableStatus(response.status),
          statusCode: response.status,
        },
      };
    }

    return {
      ok: true,
      latencyMs,
      upstreamRequestId,
      statusCode: response.status,
      data: body,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const code = err && err.name === "AbortError" ? "DECIDE_TIMEOUT" : "DECIDE_NETWORK_ERROR";
    const message = code === "DECIDE_TIMEOUT" ? `Decide request timed out after ${timeoutMs}ms` : "Decide request failed";
    return {
      ok: false,
      latencyMs,
      upstreamRequestId: "",
      statusCode: 0,
      error: {
        code,
        message,
        retriable: isRetriableCode(code),
      },
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function evaluateDecision(payload, options = {}) {
  const config = resolveConfig(options);
  const requestId = asString(options.requestId) || asString(payload && payload.request_id);
  const endpoint = buildEndpoint(config.baseUrl);

  if (!endpoint || (!config.apiKey && !config.proxyToken && !config.allowUnauthenticated)) {
    return {
      ok: false,
      attempts: 0,
      latencyMs: 0,
      error: {
        code: "DECIDE_CONFIG_MISSING",
        message: "Decide API configuration missing",
        retriable: false,
      },
      statusCode: 0,
      upstreamRequestId: "",
    };
  }

  const maxAttempts = Math.max(1, config.retryCount + 1);
  let attempt = 0;
  let totalLatencyMs = 0;
  let last = null;

  while (attempt < maxAttempts) {
    attempt += 1;
    const result = await requestOnce({
      endpoint,
      apiKey: config.apiKey,
      proxyToken: config.proxyToken,
      timeoutMs: config.timeoutMs,
      requestId,
      payload,
    });
    totalLatencyMs += Number(result.latencyMs || 0);
    last = result;

    if (result.ok) {
      return {
        ok: true,
        attempts: attempt,
        latencyMs: totalLatencyMs,
        data: result.data,
        statusCode: result.statusCode,
        upstreamRequestId: result.upstreamRequestId,
      };
    }

    const shouldRetry = attempt < maxAttempts && (result.error?.retriable || isRetriableStatus(result.statusCode));
    if (!shouldRetry) break;
  }

  return {
    ok: false,
    attempts: attempt,
    latencyMs: totalLatencyMs,
    error: {
      code: asString(last?.error?.code, "DECIDE_UPSTREAM_ERROR"),
      message: asString(last?.error?.message, "Decide upstream unavailable"),
      retriable: Boolean(last?.error?.retriable),
    },
    statusCode: Number(last?.statusCode || 0),
    upstreamRequestId: asString(last?.upstreamRequestId),
  };
}

module.exports = {
  evaluateDecision,
  resolveConfig,
  buildEndpoint,
};
