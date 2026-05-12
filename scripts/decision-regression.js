#!/usr/bin/env node

const fs = require("fs");
const path = require("path");

const handler = require("../api/decision-evaluate");
const metricsHandler = require("../api/decision-metrics");
const {
  normalizeDecisionRequest,
  normalizeDecisionResponse,
  ensureDecisionResponseSchema,
} = require("../lib/decision-normalizer");
const { buildDecisionFallback } = require("../lib/decision-fallback");
const pilotIntakeStorage = require("../lib/pilot-intake/storage");
const { buildDecisionPacketV2 } = require("../lib/decision-packet-v2");
const {
  resetDecisionEngineState,
  recordUpstreamFailure,
} = require("../lib/decision-engine-state");

const FIXTURE_DIR = path.join(__dirname, "fixtures", "decision");

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: "",
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
    },
    end(value = "") {
      this.body = String(value);
    },
  };
}

function loadFixtures() {
  const entries = fs
    .readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();
  return entries.map((name) => {
    const fullPath = path.join(FIXTURE_DIR, name);
    const fixture = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    return { name, fullPath, fixture };
  });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function runHandlerFixture(fixture) {
  const req = {
    method: "POST",
    body: fixture.request,
  };
  const res = createMockRes();
  await handler(req, res);
  let parsed = null;
  try {
    parsed = res.body ? JSON.parse(res.body) : {};
  } catch {
    parsed = { ok: false, status: "failed", error: "invalid_json_body" };
  }
  return {
    statusCode: Number(res.statusCode || 0),
    body: parsed,
  };
}

async function runDecisionMetricsSnapshot() {
  const req = { method: "GET", url: "/api/decision-metrics?window_ms=3600000" };
  const res = createMockRes();
  await metricsHandler(req, res);
  let parsed = null;
  try {
    parsed = res.body ? JSON.parse(res.body) : {};
  } catch {
    parsed = { ok: false, error: "invalid_json_body" };
  }
  return {
    statusCode: Number(res.statusCode || 0),
    body: parsed,
  };
}

function runSchemaChecks(fixture) {
  const normalizedRequest = normalizeDecisionRequest(fixture.request);
  const expectedHttp = Number(fixture.expect && fixture.expect.http_status);

  if (expectedHttp === 400) {
    assert(!normalizedRequest.ok, "malformed fixture should fail request normalization");
    return;
  }

  assert(normalizedRequest.ok, "valid fixture must pass request normalization");

  const normalizedUpstream = normalizeDecisionResponse(fixture.upstream || {}, {
    request: normalizedRequest.value,
    requestId: normalizedRequest.value.request_id,
    upstreamRequestId: "fixture-upstream",
    latencyMs: 123,
  });
  assert(normalizedUpstream.ok, "upstream normalization should succeed for valid fixture");
  const normalizedValidation = ensureDecisionResponseSchema(normalizedUpstream.value);
  assert(normalizedValidation.ok, "normalized upstream response must match schema");

  const fallback = buildDecisionFallback({
    request: normalizedRequest.value,
    requestId: normalizedRequest.value.request_id,
    upstreamRequestId: "fixture-upstream",
    errorCode: "FIXTURE_DEGRADED",
    latencyMs: 321,
  });
  const fallbackValidation = ensureDecisionResponseSchema(fallback);
  assert(fallbackValidation.ok, "fallback response must match schema");
  assert(fallback.status === "degraded", "fallback status must be degraded");
}

function runFlatScorecardNormalizationCase() {
  const request = normalizeDecisionRequest({
    request_id: "fx-flat-001",
    decision_type: "pricing_packaging",
    prompt: "Choose the best migration policy.",
    context: {
      goal: "Maximize retention while preserving support stability.",
      options: [
        "Charge a 499 dollar onboarding fee for enterprise workspace migrations",
        "Keep migrations free for all customers",
        "Keep free migrations only for annual-plan customers",
      ],
      constraints: ["Retention must not decline."],
    },
  });
  assert(request.ok, "flat-scorecase request should normalize");
  const normalized = normalizeDecisionResponse(
    {
      decision: {
        recommended_option: "Keep free migrations only for annual-plan customers",
        confidence: 0.8,
      },
      scorecard: [
        {
          option: "Charge a 499 dollar onboarding fee for enterprise workspace migrations",
          score: 1,
          confidence: 0.5,
          risk: "medium",
          rank: 1,
        },
        {
          option: "Keep migrations free for all customers",
          score: 1,
          confidence: 0.6,
          risk: "low",
          rank: 2,
        },
        {
          option: "Keep free migrations only for annual-plan customers",
          score: 1,
          confidence: 0.8,
          risk: "low",
          rank: 3,
        },
      ],
      tradeoffs: [],
      next_actions: [],
      citations: [],
    },
    {
      request: request.value,
      requestId: request.value.request_id,
      upstreamRequestId: "fixture-flat-upstream",
      latencyMs: 42,
    }
  );
  assert(normalized.ok, "flat scorecard normalization should succeed");
  const rows = normalized.value.scorecard || [];
  assert(rows.length === 3, "flat scorecard normalization should preserve rows");
  assert(rows[0].option === "Keep free migrations only for annual-plan customers", "recommended option should rank first");
  assert(Number(rows[0].score) > Number(rows[1].score), "recommended option should receive a real positive score lead");
  assert(Number(rows[1].score) > Number(rows[2].score), "remaining options should also be differentiated");
  console.log("PASS behavior=flat-scorecard-normalization");
}

async function runPacketBackedExecutionCase() {
  const originalFetchPilotIntakeById = pilotIntakeStorage.fetchPilotIntakeById;
  const originalUpdatePilotIntakePacket = pilotIntakeStorage.updatePilotIntakePacket;
  let persistedPatch = null;
  const packet = buildDecisionPacketV2({
    packetId: "dpk_packet-regression",
    stage: "run_ready",
    decisionType: "pricing",
    company: "Packet Regression Co",
    owner: "Growth PM",
    question: "Should we keep Starter at $19 or raise it to $24 this sprint?",
    options: [
      { id: "option_a", label: "A", summary: "Keep Starter at $19" },
      { id: "option_b", label: "B", summary: "Raise Starter to $24" },
    ],
    constraints: ["Do not reduce trial volume by more than 10%."],
    measurement: {
      metricName: "Trial-to-paid conversion",
      baseline: "6.8%",
      target: ">= 7.4%",
      window: "45 days",
      successThreshold: ">= 7.4%",
    },
    review: {
      status: "validated",
      blockers: [],
      warnings: [],
      missing_fields: [],
      field_origins: {},
    },
  });

  pilotIntakeStorage.fetchPilotIntakeById = async ({ intakeId }) => ({
    ok: true,
    item: {
      intake_id: intakeId,
      packet_id: packet.packet_id,
      packet_stage: "run_ready",
      packet_review_status: "validated",
      canonical_packet_json: packet,
    },
  });
  pilotIntakeStorage.updatePilotIntakePacket = async ({ patch }) => {
    persistedPatch = patch;
    return { ok: true, item: { packet_stage: patch.packet_stage, canonical_packet_json: patch.canonical_packet_json } };
  };

  try {
    const result = await runHandlerFixture({
      request: {
        request_id: "pkt-regression-run",
        packet_id: packet.packet_id,
      },
    });
    assert(result.statusCode === 200, "packet-backed execution: expected HTTP 200");
    assert(result.body.ok === true, "packet-backed execution: expected ok=true");
    assert(result.body.status === "degraded", "packet-backed execution: expected degraded fallback with local env");
    assert(result.body.meta?.packet_id === packet.packet_id, "packet-backed execution: packet_id must survive in meta");
    assert(result.body.meta?.intake_id === "packet-regression", "packet-backed execution: intake_id must be derived from packet_id");
    assert(result.body.meta?.packet_stage === "decided", "packet-backed execution: packet stage should advance to decided");
    assert(result.body.meta?.packet_persisted === true, "packet-backed execution: packet should be marked persisted");
    assert(persistedPatch && persistedPatch.packet_stage === "decided", "packet-backed execution: expected decided packet persistence");
    assert(
      persistedPatch?.canonical_packet_json?.core?.recommendation?.option_id,
      "packet-backed execution: expected recommendation persisted into canonical packet"
    );
    console.log("PASS behavior=packet-backed-execution");
  } finally {
    pilotIntakeStorage.fetchPilotIntakeById = originalFetchPilotIntakeById;
    pilotIntakeStorage.updatePilotIntakePacket = originalUpdatePilotIntakePacket;
  }
}

async function runPacketBlockedExecutionCase() {
  const originalFetchPilotIntakeById = pilotIntakeStorage.fetchPilotIntakeById;
  const originalUpdatePilotIntakePacket = pilotIntakeStorage.updatePilotIntakePacket;
  let persistCalled = false;
  const packet = buildDecisionPacketV2({
    packetId: "dpk_packet-blocked",
    stage: "review_required",
    decisionType: "pricing",
    company: "Packet Regression Co",
    owner: "Pricing lead",
    question: "Should we keep Starter at $19 or raise it to $24 this sprint?",
    options: [
      { id: "option_a", label: "A", summary: "Keep Starter at $19" },
      { id: "option_b", label: "B", summary: "Raise Starter to $24" },
    ],
    constraints: ["Do not reduce trial volume by more than 10%."],
    measurement: {
      metricName: "Trial-to-paid conversion",
      baseline: "6.8%",
      target: ">= 7.4%",
      window: "45 days",
      successThreshold: ">= 7.4%",
    },
    review: {
      status: "blocked",
      blockers: ["Packet still needs review before analysis can run."],
      warnings: [],
      missing_fields: ["core.question"],
      field_origins: {},
    },
  });

  pilotIntakeStorage.fetchPilotIntakeById = async ({ intakeId }) => ({
    ok: true,
    item: {
      intake_id: intakeId,
      packet_id: packet.packet_id,
      packet_stage: "review_required",
      packet_review_status: "blocked",
      canonical_packet_json: packet,
    },
  });
  pilotIntakeStorage.updatePilotIntakePacket = async () => {
    persistCalled = true;
    return { ok: true };
  };

  try {
    const result = await runHandlerFixture({
      request: {
        request_id: "pkt-regression-blocked",
        packet_id: packet.packet_id,
      },
    });
    assert(result.statusCode === 409, "packet-blocked execution: expected HTTP 409");
    assert(result.body.ok === false, "packet-blocked execution: expected ok=false");
    assert(result.body.error_code === "PACKET_NOT_RUN_READY", "packet-blocked execution: expected PACKET_NOT_RUN_READY");
    assert(persistCalled === false, "packet-blocked execution: should not persist a blocked packet");
    console.log("PASS behavior=packet-blocked-execution");
  } finally {
    pilotIntakeStorage.fetchPilotIntakeById = originalFetchPilotIntakeById;
    pilotIntakeStorage.updatePilotIntakePacket = originalUpdatePilotIntakePacket;
  }
}

async function main() {
  const fixtures = loadFixtures();

  const envBackup = {
    DECIDE_API_BASE_URL: process.env.DECIDE_API_BASE_URL,
    DECIDE_API_KEY: process.env.DECIDE_API_KEY,
    DECISION_ENGINE_V1_ENABLED: process.env.DECISION_ENGINE_V1_ENABLED,
    DECIDE_CIRCUIT_BREAKER_FAILURE_THRESHOLD: process.env.DECIDE_CIRCUIT_BREAKER_FAILURE_THRESHOLD,
    DECIDE_CIRCUIT_BREAKER_WINDOW_MS: process.env.DECIDE_CIRCUIT_BREAKER_WINDOW_MS,
    DECIDE_CIRCUIT_BREAKER_COOLDOWN_MS: process.env.DECIDE_CIRCUIT_BREAKER_COOLDOWN_MS,
  };
  process.env.DECIDE_API_BASE_URL = "";
  process.env.DECIDE_API_KEY = "";
  process.env.DECISION_ENGINE_V1_ENABLED = "true";
  process.env.DECIDE_CIRCUIT_BREAKER_FAILURE_THRESHOLD = "5";
  process.env.DECIDE_CIRCUIT_BREAKER_WINDOW_MS = "180000";
  process.env.DECIDE_CIRCUIT_BREAKER_COOLDOWN_MS = "300000";
  resetDecisionEngineState();

  let passed = 0;
  let failed = 0;
  const failures = [];

  for (const { name, fixture } of fixtures) {
    try {
      runSchemaChecks(fixture);
      const result = await runHandlerFixture(fixture);
      const expectedHttp = Number(fixture.expect && fixture.expect.http_status);
      const expectedStatus = String((fixture.expect && fixture.expect.status) || "degraded");

      assert(result.statusCode === expectedHttp, `${name}: expected HTTP ${expectedHttp}, got ${result.statusCode}`);
      assert(String(result.body.status) === expectedStatus, `${name}: expected status ${expectedStatus}, got ${result.body.status}`);

      if (expectedHttp === 200) {
        assert(result.body.ok === true, `${name}: ok must be true for success path`);
        const schema = ensureDecisionResponseSchema(result.body);
        assert(schema.ok, `${name}: response schema invalid: ${schema.errors.join("; ")}`);
      } else {
        assert(result.body.ok === false, `${name}: ok must be false for failed request`);
      }

      passed += 1;
      console.log(`PASS fixture=${name} status=${result.statusCode} mode=${result.body.status}`);
    } catch (err) {
      failed += 1;
      const message = err && err.message ? err.message : String(err);
      failures.push({ name, message });
      console.error(`FAIL fixture=${name} error=${message}`);
    }
  }

  // Feature flag behavior: disabled engine should force degraded fallback.
  try {
    process.env.DECISION_ENGINE_V1_ENABLED = "false";
    resetDecisionEngineState();
    const disabledFixture = fixtures.find((entry) => entry.name === "short.json");
    const disabledResult = await runHandlerFixture(disabledFixture.fixture);
    assert(disabledResult.statusCode === 200, "disabled flag: expected HTTP 200");
    assert(disabledResult.body.ok === true, "disabled flag: expected ok=true");
    assert(disabledResult.body.status === "degraded", "disabled flag: expected degraded status");
    assert(
      String(disabledResult.body?.meta?.error_code) === "DECISION_ENGINE_V1_DISABLED",
      "disabled flag: expected DECISION_ENGINE_V1_DISABLED"
    );
    passed += 1;
    console.log("PASS behavior=feature-flag-disabled");
  } catch (err) {
    failed += 1;
    const message = err && err.message ? err.message : String(err);
    failures.push({ name: "behavior/feature-flag-disabled", message });
    console.error(`FAIL behavior=feature-flag-disabled error=${message}`);
  } finally {
    process.env.DECISION_ENGINE_V1_ENABLED = "true";
  }

  // Circuit breaker behavior: open breaker should force CIRCUIT_OPEN degraded response.
  try {
    resetDecisionEngineState();
    process.env.DECIDE_CIRCUIT_BREAKER_FAILURE_THRESHOLD = "2";
    process.env.DECIDE_CIRCUIT_BREAKER_WINDOW_MS = "180000";
    process.env.DECIDE_CIRCUIT_BREAKER_COOLDOWN_MS = "300000";
    recordUpstreamFailure("DECIDE_TIMEOUT", 504, Date.now());
    recordUpstreamFailure("DECIDE_TIMEOUT", 504, Date.now());

    const circuitFixture = fixtures.find((entry) => entry.name === "short.json");
    const circuitResult = await runHandlerFixture(circuitFixture.fixture);
    assert(circuitResult.statusCode === 200, "circuit-open: expected HTTP 200");
    assert(circuitResult.body.ok === true, "circuit-open: expected ok=true");
    assert(circuitResult.body.status === "degraded", "circuit-open: expected degraded status");
    assert(
      String(circuitResult.body?.meta?.error_code) === "CIRCUIT_OPEN",
      "circuit-open: expected CIRCUIT_OPEN"
    );
    passed += 1;
    console.log("PASS behavior=circuit-open");
  } catch (err) {
    failed += 1;
    const message = err && err.message ? err.message : String(err);
    failures.push({ name: "behavior/circuit-open", message });
    console.error(`FAIL behavior=circuit-open error=${message}`);
  } finally {
    process.env.DECIDE_CIRCUIT_BREAKER_FAILURE_THRESHOLD = "5";
    resetDecisionEngineState();
  }

  // Metrics endpoint should expose event totals and latency shape.
  try {
    runFlatScorecardNormalizationCase();
    passed += 1;
  } catch (err) {
    failed += 1;
    const message = err && err.message ? err.message : String(err);
    failures.push({ name: "behavior/flat-scorecard-normalization", message });
    console.error(`FAIL behavior=flat-scorecard-normalization error=${message}`);
  }

  try {
    await runPacketBackedExecutionCase();
    passed += 1;
  } catch (err) {
    failed += 1;
    const message = err && err.message ? err.message : String(err);
    failures.push({ name: "behavior/packet-backed-execution", message });
    console.error(`FAIL behavior=packet-backed-execution error=${message}`);
  }

  try {
    await runPacketBlockedExecutionCase();
    passed += 1;
  } catch (err) {
    failed += 1;
    const message = err && err.message ? err.message : String(err);
    failures.push({ name: "behavior/packet-blocked-execution", message });
    console.error(`FAIL behavior=packet-blocked-execution error=${message}`);
  }

  try {
    const metricsResult = await runDecisionMetricsSnapshot();
    assert(metricsResult.statusCode === 200, "decision-metrics: expected HTTP 200");
    assert(metricsResult.body.ok === true, "decision-metrics: expected ok=true");
    assert(metricsResult.body && typeof metricsResult.body.totals === "object", "decision-metrics: totals missing");
    assert(metricsResult.body && typeof metricsResult.body.latency === "object", "decision-metrics: latency missing");
    passed += 1;
    console.log("PASS behavior=decision-metrics-endpoint");
  } catch (err) {
    failed += 1;
    const message = err && err.message ? err.message : String(err);
    failures.push({ name: "behavior/decision-metrics-endpoint", message });
    console.error(`FAIL behavior=decision-metrics-endpoint error=${message}`);
  }

  process.env.DECIDE_API_BASE_URL = envBackup.DECIDE_API_BASE_URL;
  process.env.DECIDE_API_KEY = envBackup.DECIDE_API_KEY;
  process.env.DECISION_ENGINE_V1_ENABLED = envBackup.DECISION_ENGINE_V1_ENABLED;
  process.env.DECIDE_CIRCUIT_BREAKER_FAILURE_THRESHOLD = envBackup.DECIDE_CIRCUIT_BREAKER_FAILURE_THRESHOLD;
  process.env.DECIDE_CIRCUIT_BREAKER_WINDOW_MS = envBackup.DECIDE_CIRCUIT_BREAKER_WINDOW_MS;
  process.env.DECIDE_CIRCUIT_BREAKER_COOLDOWN_MS = envBackup.DECIDE_CIRCUIT_BREAKER_COOLDOWN_MS;
  resetDecisionEngineState();

  console.log("");
  console.log(`Decision regression summary: total=${fixtures.length} passed=${passed} failed=${failed}`);
  if (failures.length) {
    failures.forEach((entry) => {
      console.error(`- ${entry.name}: ${entry.message}`);
    });
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Decision regression runner failed", err);
  process.exit(1);
});
