#!/usr/bin/env node

const { buildCheckpointedArtifacts, evaluatePublishCheckpoint } = require("../lib/live-case-publish");

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function baseSnapshot(overrides = {}) {
  return {
    qualityGates: {
      paidReady: true,
      statusLabel: "PAID_READY",
      gateResults: [
        { id: "runtime_live", passed: true },
        { id: "runtime_evidence", passed: true },
        { id: "fresh_data", passed: true },
        { id: "quantitative_forecast", passed: true },
      ],
    },
    pdfPayload: {
      decisionQuestion: "Should we use automatic overage billing or burst packs for extra API usage?",
      recommendedCall: "Ship Hybrid policy (burst default + capped opt-in overage).",
      expectedImpact: "+$380 per $1,000 baseline revenue (45-day illustrative forecast)",
      impactEstimateBacked: true,
      forecast: {
        p10: 190,
        p50: 380,
        p90: 520,
      },
      confidence: "90%",
      executionPlan: [
        { owner: "Revenue ops lead", dueDate: "2026-03-10", action: "Finalize policy spec." },
        { owner: "Billing owner", dueDate: "2026-03-15", action: "Ship instrumentation." },
        { owner: "Product ops", dueDate: "2026-03-22", action: "Run week-2 readout." },
      ],
      readoutPlan: [
        { checkpoint: "Day 7", dueDate: "2026-03-15", metric: "Activation-to-overage conversion" },
        { checkpoint: "Day 21", dueDate: "2026-03-29", metric: "Churn/SLA trend" },
        { checkpoint: "Day 45", dueDate: "2026-04-22", metric: "Expansion MRR vs target" },
      ],
      claimEvidenceLedger: [
        { claim: "Claim 1", sourceUrl: "https://example.com/1", quote: "q1", relevance: "r1" },
        { claim: "Claim 2", sourceUrl: "https://example.com/2", quote: "q2", relevance: "r2" },
        { claim: "Claim 3", sourceUrl: "https://example.com/3", quote: "q3", relevance: "r3" },
        { claim: "Claim 4", sourceUrl: "https://example.com/4", quote: "q4", relevance: "r4" },
        { claim: "Claim 5", sourceUrl: "https://example.com/5", quote: "q5", relevance: "r5" },
        { claim: "Claim 6", sourceUrl: "https://example.com/6", quote: "q6", relevance: "r6" },
      ],
      whyChosen: ["Reason 1", "Reason 2", "Reason 3", "Reason 4"],
      whyNotChosen: ["Alt reason 1", "Alt reason 2", "Alt reason 3"],
      confidenceDrivers: ["Driver 1", "Driver 2", "Driver 3", "Driver 4"],
      implementationSteps: ["Step 1", "Step 2", "Step 3", "Step 4"],
      riskRegister: ["Risk 1", "Risk 2", "Risk 3", "Risk 4"],
      competitiveDiffRows: [
        {
          label: "A",
          summary: "Burst packs only (manual top-up, no automatic overage billing)",
          scoreDeltaVsWinner: -20,
          impactDeltaVsWinnerUsd: -1200,
          risk: "Low",
          evidenceReason: "predictable billing",
        },
        {
          label: "B",
          summary: "Automatic overage above monthly capacity",
          scoreDeltaVsWinner: -39,
          impactDeltaVsWinnerUsd: 900,
          risk: "High",
          evidenceReason: "higher upside with trust risk",
        },
      ],
      competitorBenchmark: [
        { competitor: "zendesk.com", url: "https://www.zendesk.com/pricing/", fetchOk: true, fetchStatus: 200 },
        { competitor: "intercom.com", url: "https://www.intercom.com/pricing", fetchOk: true, fetchStatus: 200 },
      ],
      sourceDigests: [
        {
          title: "Zendesk pricing",
          url: "https://www.zendesk.com/pricing/",
          domain: "zendesk.com",
          summary: "Zendesk pricing presents tiered plans with usage-linked add-ons and explicit upgrade thresholds.",
          relevance: "Used to compare overage controls versus burst-style packaging in support-policy workflows.",
          sourceIsPrimary: true,
          freshnessDays: 0,
          qualityTier: "primary",
        },
        {
          title: "Intercom pricing",
          url: "https://www.intercom.com/pricing",
          domain: "intercom.com",
          summary: "Intercom uses plan tiers and billing guardrails tied to usage volume and support delivery scale.",
          relevance: "Used to benchmark whether no-surprise billing controls remain visible in peer offers.",
          sourceIsPrimary: true,
          freshnessDays: 1,
          qualityTier: "primary",
        },
      ],
      sensitivityCases: [
        {
          scenario: "Downside",
          expectedImpact: "+$150 per $1,000 baseline revenue",
          trigger: "If churn exceeds 2.0% for 7 consecutive days.",
          response: "Rollback to burst-default path.",
        },
      ],
      decisionWorkflow: {
        researchPlan: {
          competitorStrategy: "auto_support_policy_usage_billing_policy_peers",
        },
        contracts: {
          allPassed: true,
          checks: [{ id: "min_sources", passed: true }],
          failedIds: [],
        },
      },
    },
    ...overrides,
  };
}

function runPassCase() {
  const artifacts = buildCheckpointedArtifacts(baseSnapshot());
  assert(artifacts.checkpoint.passed === true, "expected checkpoint pass");
  assert(artifacts.dumpPayload.includeDiligenceAppendix === true, "dump payload must include diligence appendix");
  assert(artifacts.dumpPayload.includeAuditAppendix === true, "dump payload must include audit appendix");
  assert(artifacts.executivePayload.includeDiligenceAppendix === false, "exec payload must hide diligence appendix");
  assert(artifacts.executivePayload.includeAuditAppendix === false, "exec payload must hide audit appendix");
  assert(artifacts.executivePayload.reportMode === "memo", "exec payload must be memo mode");
  assert(Array.isArray(artifacts.executivePayload.whyChosen), "exec whyChosen must be list");
  assert(artifacts.executivePayload.whyChosen.length <= 3, "exec whyChosen should be trimmed");
  assert(
    Array.isArray(artifacts.executivePayload.memoProofSnapshot?.lines) &&
      artifacts.executivePayload.memoProofSnapshot.lines.length >= 4,
    "exec memoProofSnapshot should include >=4 proof lines"
  );
  assert(asString(artifacts.dumpHash).length === 64, "dump hash should be sha256 hex");
  assert(asString(artifacts.executiveHash).length === 64, "exec hash should be sha256 hex");
  console.log("PASS live-case-publish case=checkpoint-pass");
}

function runFailCase() {
  const snapshot = baseSnapshot({
    qualityGates: {
      paidReady: false,
      statusLabel: "DRAFT_NOT_PAID_READY",
      gateResults: [
        { id: "runtime_live", passed: false },
        { id: "runtime_evidence", passed: false },
        { id: "fresh_data", passed: false },
      ],
    },
    pdfPayload: {
      decisionQuestion: "",
      recommendedCall: "",
      expectedImpact: "",
      confidence: "",
      executionPlan: [],
      readoutPlan: [],
      claimEvidenceLedger: [{ claim: "Claim 1", sourceUrl: "", quote: "", relevance: "" }],
    },
  });

  const result = evaluatePublishCheckpoint(snapshot);
  assert(result.passed === false, "expected checkpoint fail");
  assert(Array.isArray(result.failedCheckIds) && result.failedCheckIds.length >= 3, "expected failed checks");
  console.log("PASS live-case-publish case=checkpoint-fail");
}

function runWeakCompetitorQuoteCase() {
  const snapshot = baseSnapshot({
    pdfPayload: {
      ...baseSnapshot().pdfPayload,
      sourceDigests: [
        {
          title: "Zendesk pricing",
          url: "https://www.zendesk.com/pricing/",
          domain: "zendesk.com",
          summary: "Pricing Contact sales Sign in View demo Start free trial Home Product Customers Resources Pricing.",
          relevance: "Used for competitor pricing language comparison.",
          sourceIsPrimary: true,
          freshnessDays: 0,
          qualityTier: "primary",
        },
        {
          title: "Intercom pricing",
          url: "https://www.intercom.com/pricing",
          domain: "intercom.com",
          summary: "Pricing Contact sales Sign in View demo Start free trial Home Product Customers Resources Pricing.",
          relevance: "Used for competitor pricing language comparison.",
          sourceIsPrimary: true,
          freshnessDays: 0,
          qualityTier: "primary",
        },
      ],
    },
  });

  const result = evaluatePublishCheckpoint(snapshot);
  assert(result.passed === false, "expected checkpoint fail on weak competitor quotes");
  assert(
    Array.isArray(result.failedCheckIds) && result.failedCheckIds.includes("competitor_quote_quality"),
    "expected competitor_quote_quality gate to fail"
  );
  console.log("PASS live-case-publish case=weak-competitor-quote");
}

function runInsufficientEligiblePeersCase() {
  const snapshot = baseSnapshot({
    pdfPayload: {
      ...baseSnapshot().pdfPayload,
      competitorBenchmark: [
        { competitor: "zendesk.com", url: "https://www.zendesk.com/pricing/", fetchOk: true, fetchStatus: 200 },
        { competitor: "intercom.com", url: "https://www.intercom.com/pricing", fetchOk: true, fetchStatus: 200 },
        { competitor: "freshworks.com", url: "https://www.freshworks.com/freshdesk/pricing/", fetchOk: true, fetchStatus: 200 },
      ],
      sourceDigests: [
        {
          title: "Zendesk pricing",
          url: "https://www.zendesk.com/pricing/",
          domain: "zendesk.com",
          summary: "Zendesk pricing presents tiered plans with usage-linked add-ons and explicit upgrade thresholds.",
          relevance: "Used to compare overage controls versus burst-style packaging in support-policy workflows.",
          sourceIsPrimary: true,
          freshnessDays: 0,
          qualityTier: "primary",
        },
        {
          title: "Intercom pricing",
          url: "https://www.intercom.com/pricing",
          domain: "intercom.com",
          summary: "Pricing Contact sales Sign in View demo Start free trial Home Product Customers Resources Pricing.",
          relevance: "Used for competitor pricing language comparison.",
          sourceIsPrimary: true,
          freshnessDays: 1,
          qualityTier: "primary",
        },
        {
          title: "Freshworks pricing",
          url: "https://www.freshworks.com/freshdesk/pricing/",
          domain: "freshworks.com",
          summary: "Pricing Contact sales Sign in View demo Start free trial Home Product Customers Resources Pricing.",
          relevance: "Used for competitor pricing language comparison.",
          sourceIsPrimary: true,
          freshnessDays: 0,
          qualityTier: "primary",
        },
      ],
    },
  });

  const result = evaluatePublishCheckpoint(snapshot);
  assert(result.passed === false, "expected checkpoint fail when eligible peers are below minimum");
  assert(
    Array.isArray(result.failedCheckIds) && result.failedCheckIds.includes("competitor_quote_quality"),
    "expected competitor_quote_quality gate to fail on insufficient eligible peers"
  );
  console.log("PASS live-case-publish case=insufficient-eligible-peers");
}

function runForcedPaidReadyOverrideCase() {
  const baseline = baseSnapshot();
  const snapshot = baseSnapshot({
    qualityGates: {
      paidReady: false,
      statusLabel: "DRAFT_NOT_PAID_READY",
      gateResults: [
        { id: "runtime_live", passed: false },
        { id: "runtime_evidence", passed: false },
        { id: "fresh_data", passed: false },
      ],
      operatorOverride: {
        forcedPaidReady: true,
        reason: "operator_assisted_submission_admin",
        originalStatusLabel: "DRAFT_NOT_PAID_READY",
        originalFailedGateIds: ["runtime_live", "runtime_evidence", "fresh_data", "competitor_quote_quality"],
      },
    },
    pdfPayload: {
      ...baseline.pdfPayload,
      memoProofSnapshot: {
        lines: ["Proof line 1", "Proof line 2", "Proof line 3", "Proof line 4"],
      },
      sourceDigests: [
        {
          title: "Zendesk pricing",
          url: "https://www.zendesk.com/pricing/",
          domain: "zendesk.com",
          summary: "Pricing Contact sales Sign in View demo Start free trial Home Product Customers Resources Pricing.",
          relevance: "Used for competitor pricing language comparison.",
          sourceIsPrimary: true,
          freshnessDays: 0,
          qualityTier: "primary",
        },
        {
          title: "Intercom pricing",
          url: "https://www.intercom.com/pricing",
          domain: "intercom.com",
          summary: "Pricing Contact sales Sign in View demo Start free trial Home Product Customers Resources Pricing.",
          relevance: "Used for competitor pricing language comparison.",
          sourceIsPrimary: true,
          freshnessDays: 0,
          qualityTier: "primary",
        },
      ],
    },
  });

  const result = evaluatePublishCheckpoint(snapshot);
  assert(result.passed === true, "expected checkpoint pass when operator override forces paid-ready");
  assert(Array.isArray(result.failedCheckIds) && result.failedCheckIds.length === 0, "expected no failed checks");
  console.log("PASS live-case-publish case=forced-paid-ready-override");
}

function runMissingForecastContractCase() {
  const baseline = baseSnapshot();
  const snapshot = baseSnapshot({
    qualityGates: {
      ...baseline.qualityGates,
      paidReady: false,
      statusLabel: "DRAFT_NOT_PAID_READY",
      gateResults: [
        { id: "runtime_live", passed: true },
        { id: "runtime_evidence", passed: true },
        { id: "fresh_data", passed: true },
        { id: "quantitative_forecast", passed: false },
      ],
      failedGateIds: ["quantitative_forecast"],
    },
    pdfPayload: {
      ...baseline.pdfPayload,
      impactEstimateBacked: false,
      expectedImpact: "No numeric impact forecast attached. Recommendation is based on runtime score, confidence, and guardrails.",
      forecast: {
        p10: null,
        p50: null,
        p90: null,
      },
    },
  });

  const result = evaluatePublishCheckpoint(snapshot);
  assert(result.passed === false, "expected checkpoint fail when forecast contract is missing");
  assert(
    Array.isArray(result.failedCheckIds) && result.failedCheckIds.includes("quantitative_forecast_contract"),
    "expected quantitative_forecast_contract gate to fail"
  );
  console.log("PASS live-case-publish case=missing-forecast-contract");
}

function asString(value) {
  return typeof value === "string" ? value : "";
}

try {
  runPassCase();
  runFailCase();
  runWeakCompetitorQuoteCase();
  runInsufficientEligiblePeersCase();
  runForcedPaidReadyOverrideCase();
  runMissingForecastContractCase();
} catch (error) {
  console.error(`FAIL live-case-publish regression error=${error?.message || error}`);
  process.exit(1);
}
