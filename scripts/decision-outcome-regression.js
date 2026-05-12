#!/usr/bin/env node

const assert = require("node:assert/strict");

const apiPath = require.resolve("../api/decision-outcome");
const storagePath = require.resolve("../lib/decision-outcome-storage");

process.env.KRAFTHAUS_ADMIN_TOKEN = "decision-outcome-regression-token";

require.cache[storagePath] = {
  id: storagePath,
  filename: storagePath,
  loaded: true,
  exports: {
    getDecisionOutcomeStorageConfig: () => ({ configured: true, partial: false }),
    upsertDecisionBrief: async (payload) => ({
      ok: true,
      configured: true,
      brief: {
        decision_id: payload.decision_id,
        status: payload.status,
        verdict: payload.verdict,
        p10: payload.p10,
        p50: payload.p50,
        p90: payload.p90,
      },
    }),
    insertDecisionOutcome: async (payload) => ({
      ok: true,
      configured: true,
      outcome: {
        decision_id: payload.decision_id,
        metric_actual: payload.metric_actual,
        measured_at: payload.measured_at,
      },
    }),
    deriveCalibrationMetrics: ({ metricActual, p10, p50, p90 }) => ({
      forecast_error_abs: Math.abs(Number(metricActual || 0) - Number(p50 || 0)),
      forecast_error_pct: 0,
      range_hit: Number(metricActual || 0) >= Number(p10 || 0) && Number(metricActual || 0) <= Number(p90 || 0),
      direction_hit: true,
    }),
  },
};

delete require.cache[apiPath];
const handler = require(apiPath);

function createResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: "",
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = String(value);
    },
    end(chunk) {
      this.body = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk || "");
    },
  };
}

async function invoke(req) {
  const res = createResponse();
  await handler(req, res);
  let payload = {};
  try {
    payload = JSON.parse(res.body || "{}");
  } catch {
    payload = {};
  }
  return { res, payload };
}

function authHeaders() {
  return {
    authorization: `Bearer ${process.env.KRAFTHAUS_ADMIN_TOKEN}`,
  };
}

async function main() {
  const caseMethod = await invoke({ method: "GET", headers: {}, body: null });
  assert.equal(caseMethod.res.statusCode, 405);
  assert.equal(caseMethod.payload.ok, false);
  console.log("PASS decision-outcome case=method-guard");

  const caseUnauthorized = await invoke({
    method: "POST",
    headers: {},
    body: JSON.stringify({ decision_id: "dec_1" }),
  });
  assert.equal(caseUnauthorized.res.statusCode, 401);
  assert.equal(caseUnauthorized.payload.ok, false);
  assert.equal(caseUnauthorized.payload.code, "ADMIN_UNAUTHORIZED");
  console.log("PASS decision-outcome case=auth-guard");

  const caseInvalid = await invoke({
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ decision_id: "dec_1" }),
  });
  assert.equal(caseInvalid.res.statusCode, 400);
  assert.equal(caseInvalid.payload.ok, false);
  assert.ok(Array.isArray(caseInvalid.payload.errors) && caseInvalid.payload.errors.length >= 1);
  console.log("PASS decision-outcome case=validation");

  const caseMeasuredContract = await invoke({
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      decision_id: "dec_1",
      status: "measured",
      verdict: "ship",
      decision_type: "support-policy",
      metric_actual: 4200,
      window_days_actual: 45,
      measured_at: "2026-03-08T12:00:00.000Z",
      source_ref: "warehouse:run_20260308",
      p10: 1000,
      p90: 5000,
    }),
  });
  assert.equal(caseMeasuredContract.res.statusCode, 400);
  assert.equal(caseMeasuredContract.payload.ok, false);
  assert.ok(
    Array.isArray(caseMeasuredContract.payload.errors) &&
      caseMeasuredContract.payload.errors.some((entry) => String(entry).includes("p50 is required")),
    "measured payload must require p50"
  );
  console.log("PASS decision-outcome case=measured-contract");

  const caseOk = await invoke({
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      decision_id: "dec_1",
      decision_type: "support-policy",
      metric_name: "Expansion MRR from near-capacity paid API accounts",
      owner: "Revenue ops lead",
      verdict: "ship",
      metric_actual: 4200,
      window_days_actual: 45,
      measured_at: "2026-03-08T12:00:00.000Z",
      source_ref: "warehouse:run_20260308",
      p10: 1000,
      p50: 3000,
      p90: 5000,
      status: "measured",
    }),
  });
  assert.equal(caseOk.res.statusCode, 200);
  assert.equal(caseOk.payload.ok, true);
  assert.equal(caseOk.payload.decision_id, "dec_1");
  assert.equal(caseOk.payload.status, "measured");
  assert.ok(caseOk.payload.calibration && typeof caseOk.payload.calibration === "object");
  console.log("PASS decision-outcome case=ok");
}

main().catch((error) => {
  console.error(`FAIL decision-outcome regression error=${error?.message || error}`);
  process.exit(1);
});
