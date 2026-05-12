#!/usr/bin/env node

const assert = require("node:assert/strict");
const { buildDecisionWorkflowArtifact, buildWorkflowNarrativeLines } = require("../lib/live-decision-workflow");
const { inferCompanySegmentFromPages, inferDecisionMarketLens, inferDefaultCompetitorUrls } = require("../lib/live-market-evidence");
const {
  applyBackedImpactContract,
  buildCompetitiveDiffRows,
  buildReportForecast,
  mapRuntimeRecommendation,
  resolveBackedImpactContract,
} = require("../lib/live-case-generator");

async function main() {
  const customPricingQuestion =
    "Should Northstar Clinic offer a 15 percent discount for annual telehealth subscriptions, keep month-to-month pricing only, or offer the discount only to returning patients?";
  const customPricingOptions = [
    "Offer a 15 percent discount for annual telehealth subscriptions",
    "Keep month-to-month pricing only",
    "Offer the annual discount only to returning patients",
  ];
  const inferredLens = inferDecisionMarketLens({
    decisionType: "pricing_policy",
    question: customPricingQuestion,
    options: customPricingOptions,
  });
  assert.equal(inferredLens, "pricing_packaging");
  const supportConstraintLens = inferDecisionMarketLens({
    decisionType: "pricing_policy",
    question: "Should Harbor Desk charge a 499 dollar onboarding fee for enterprise workspace migrations, keep migrations free, or keep free migrations only for annual-plan customers?",
    options: [
      "Charge a 499 dollar onboarding fee for enterprise workspace migrations",
      "Keep migrations free for all customers",
      "Keep free migrations only for annual-plan customers",
    ],
    constraints: [
      "Gross revenue retention must not decline over the next 45 days.",
      "Support SLA attainment must stay above 95 percent.",
      "Sales-assisted conversions cannot fall below baseline during the rollout window.",
    ],
  });
  assert.equal(supportConstraintLens, "pricing_packaging");
  const inferredSegment = inferCompanySegmentFromPages(
    [],
    [
      "Should Ledger Loop charge a 299 dollar implementation fee for annual plan migrations, keep migrations free, or keep free migrations only for customers above a 20-seat commitment?",
      "Gross revenue retention must not decline over the next 45 days.",
      "Support SLA attainment must stay above 95 percent.",
      "Sales-assisted conversion cannot fall below baseline during rollout.",
    ].join(" "),
    ""
  );
  assert.equal(inferredSegment, "unknown");
  const defaultPeers = inferDefaultCompetitorUrls({
    decisionType: "pricing_policy",
    question: customPricingQuestion,
    options: customPricingOptions,
    companySegment: "unknown",
  });
  assert.ok(defaultPeers.length >= 2, "custom pricing packets should auto-seed benchmark peers");
  const mappedRuntimeOption = mapRuntimeRecommendation(
    "Offer the annual-plan discount only above a 20-seat threshold",
    [
      { id: "option_a", label: "A", summary: "Charge a 12 percent annual-plan discount for all team workspaces" },
      { id: "option_b", label: "B", summary: "Keep pure month-to-month pricing for all team workspaces" },
      { id: "option_c", label: "C", summary: "Offer the annual-plan discount only above a 20-seat threshold" },
    ]
  );
  assert.equal(mappedRuntimeOption, "option_c");
  const canonicalDiffRows = buildCompetitiveDiffRows({
    rankedOptions: [
      {
        id: "option_c",
        label: "C",
        summary: "Keep free migrations only for annual-plan customers",
        expectedImpactUsd: 527,
        decisionScore: 100,
        risk: "Low",
      },
      {
        id: "option_b",
        label: "B",
        summary: "Keep migrations free for all customers",
        expectedImpactUsd: 340,
        decisionScore: 64,
        risk: "Low",
      },
      {
        id: "option_a",
        label: "A",
        summary: "Charge a 499 dollar onboarding fee for enterprise workspace migrations",
        expectedImpactUsd: 153,
        decisionScore: 60,
        risk: "Medium",
      },
    ],
    selectedOptionId: "option_c",
  });
  assert.equal(canonicalDiffRows[0].scoreDeltaVsWinner, 0);
  assert.equal(canonicalDiffRows[1].scoreDeltaVsWinner, -36);
  assert.equal(canonicalDiffRows[2].scoreDeltaVsWinner, -40);
  const preservedPerThousandForecast = buildReportForecast({
    economicsModel: {
      upliftP10Usd: 120,
      upliftP50Usd: 220,
      upliftP90Usd: 330,
    },
    selectedOption: {
      expectedImpactUsd: 220,
      forecastP10Usd: 120,
      forecastP50Usd: 220,
      forecastP90Usd: 330,
      forecastWindowDays: 45,
      forecastUnit: "usd_per_1000_baseline",
    },
    baselineExpansionMrr: 8800,
    metricName: "KPI target: expansion_mrr_paid_api_accounts",
    useNormalizedImpact: true,
  });
  assert.equal(preservedPerThousandForecast.p10, 120);
  assert.equal(preservedPerThousandForecast.p50, 220);
  assert.equal(preservedPerThousandForecast.p90, 330);
  assert.equal(preservedPerThousandForecast.unit, "usd_per_1000_baseline");
  const modeledForecastOptions = [
    {
      id: "option_a",
      label: "A",
      summary: "Subscription only",
      expectedImpactUsd: 3022,
      confidencePct: 71,
      risk: "Medium",
    },
    {
      id: "option_b",
      label: "B",
      summary: "Pay per decision",
      expectedImpactUsd: 2667,
      confidencePct: 71,
      risk: "Medium",
    },
    {
      id: "option_c",
      label: "C",
      summary: "Decision credits",
      expectedImpactUsd: 2311,
      confidencePct: 71,
      risk: "Medium",
    },
    {
      id: "option_d",
      label: "D",
      summary: "Hybrid",
      expectedImpactUsd: 3378,
      confidencePct: 73,
      risk: "Low",
    },
  ];
  const modeledContract = resolveBackedImpactContract({
    overrides: {},
    metricsPayload: { ok: true, limited: false },
    runtimeResult: { ok: true },
    rankedOptions: modeledForecastOptions,
    selectedOptionId: "option_d",
    fallbackWindowDays: 45,
  });
  assert.equal(modeledContract.backed, true, "healthy runs should synthesize a modeled forecast contract");
  assert.equal(modeledContract.optionForecastMap.size, 4, "modeled contract should cover every ranked option");
  const modeledApplied = applyBackedImpactContract({
    rankedOptions: modeledForecastOptions.map((option) => ({ ...option })),
    selectedOptionId: "option_d",
    contract: modeledContract,
  });
  assert.equal(modeledApplied.backed, true, "applied modeled contract should mark impact backed");
  assert.equal(
    modeledApplied.source,
    "krafthaus_modeled_forecast_contract",
    "modeled contract should expose explicit synthetic source"
  );
  const noInfraContract = resolveBackedImpactContract({
    overrides: {},
    metricsPayload: { ok: false, limited: true },
    runtimeResult: { ok: false },
    rankedOptions: modeledForecastOptions,
    selectedOptionId: "option_d",
    fallbackWindowDays: 45,
  });
  assert.equal(noInfraContract.backed, false, "missing runtime+metrics should keep forecast contract unbacked");

  const artifact = await buildDecisionWorkflowArtifact({
    generatedAt: "2026-03-07T10:00:00.000Z",
    question: "Should we use automatic overage billing or burst packs for extra API usage?",
    options: [
      "Burst packs only (manual top-up, no automatic overage billing)",
      "Automatic overage above monthly capacity",
      "Hybrid policy (burst default + capped opt-in overage)",
    ],
    constraints: [
      "No surprise billing: spend caps and usage alerts are mandatory.",
      "Logo churn must stay <= 2.0% during the measurement window.",
      "Support SLA attainment must stay >= 95% after rollout.",
    ],
    decisionType: "usage_billing_policy",
    company: "decide.fyi",
    companyUrl: "https://www.decide.fyi",
    externalEvidence: {
      researchPlan: {
        marketLens: "usage_billing_policy",
        companySegment: "support_policy",
        competitorTargets: ["https://stripe.com/billing/pricing", "https://www.chargebee.com/pricing/"],
      },
      companyPages: [{ ok: true, url: "https://www.decide.fyi" }, { ok: true, url: "https://www.decide.fyi/pricing" }],
      competitorPages: [{ ok: true, url: "https://stripe.com/billing/pricing" }, { ok: true, url: "https://www.chargebee.com/pricing/" }],
      citations: [
        {
          title: "decide pricing",
          url: "https://www.decide.fyi/pricing",
          quote: "Choose your tier",
          reasoningLines: ["Packaging context", "Used for pricing posture"],
          fetchedAt: "2026-03-07T10:00:00.000Z",
        },
      ],
      rollup: {
        signalDirection: "mixed_signals",
        trustPressure: 4,
      },
    },
    runtimeResult: {
      ok: true,
      citations: [
        {
          title: "runtime citation",
          url: "https://www.decide.fyi/api/decide",
          quote: "runtime quote",
          reasoningLines: ["Runtime tradeoff support"],
          fetchedAt: "2026-03-07T10:00:00.000Z",
        },
      ],
    },
    rankedOptions: [
      {
        id: "option_c",
        label: "C",
        summary: "Hybrid policy (burst default + capped opt-in overage)",
        expectedImpactUsd: 3378,
        confidencePct: 79,
        risk: "Low",
        evidenceScoreDelta: 3,
        policyPenalty: 3,
        rawScore: 100,
      },
      {
        id: "option_b",
        label: "B",
        summary: "Automatic overage above monthly capacity",
        expectedImpactUsd: 4267,
        confidencePct: 60,
        risk: "High",
        evidenceScoreDelta: -1,
        policyPenalty: 14,
        rawScore: 89,
      },
    ],
    selectedOption: {
      id: "option_c",
      summary: "Hybrid policy (burst default + capped opt-in overage)",
      expectedImpactUsd: 3378,
    },
    runnerUpOption: {
      id: "option_b",
      summary: "Automatic overage above monthly capacity",
      expectedImpactUsd: 4267,
    },
    sourceDigests: [
      {
        title: "decide pricing",
        url: "https://www.decide.fyi/pricing",
        summary: "Pricing tiers and packaging language.",
        relevance: "Used to infer current packaging posture.",
        checkedAt: "2026-03-07T10:00:00.000Z",
      },
      {
        title: "decide support policy",
        url: "https://www.decide.fyi/support/policy",
        summary: "Support policy includes no-surprise guardrails and SLA commitments.",
        relevance: "Used to evaluate trust and downside constraints.",
        checkedAt: "2026-03-07T10:00:00.000Z",
      },
      {
        title: "decide docs usage",
        url: "https://www.decide.fyi/docs/usage-billing",
        summary: "Usage controls, limits, and burst behavior documented for API workloads.",
        relevance: "Used to compare overage and burst policy behavior.",
        checkedAt: "2026-03-07T10:00:00.000Z",
      },
    ],
    claimEvidenceLedger: [
      {
        claim: "Hybrid preserves trust while growing revenue.",
        sourceTitle: "decide pricing",
        sourceUrl: "https://www.decide.fyi/pricing",
        quote: "Choose your tier",
        relevance: "Tiers imply guardrailed monetization.",
        claimScorePct: 92,
        sourceQualityTier: "primary",
      },
      {
        claim: "No-surprise controls must remain active during rollout.",
        sourceTitle: "decide support policy",
        sourceUrl: "https://www.decide.fyi/support/policy",
        quote: "No-surprise billing guardrails are part of support policy.",
        relevance: "Constrains aggressive overage posture.",
        claimScorePct: 89,
        sourceQualityTier: "primary",
      },
      {
        claim: "Usage-based growth depends on near-capacity cohorts.",
        sourceTitle: "decide docs usage",
        sourceUrl: "https://www.decide.fyi/docs/usage-billing",
        quote: "Near-capacity usage segments are monitored for expansion.",
        relevance: "Supports revenue impact assumptions.",
        claimScorePct: 88,
        sourceQualityTier: "primary",
      },
    ],
    strictContracts: {
      minSources: 3,
      minQuotes: 3,
      freshnessMaxDays: 14,
      minRelevantPeers: 2,
    },
  });

  assert.equal(artifact.intent.archetype, "usage_billing_policy");
  assert.ok(artifact.metrics.stageCount >= 6);
  assert.ok(artifact.metrics.triggerCount >= 3);
  assert.ok(artifact.metrics.evidenceCardCount >= 2);
  assert.ok(Array.isArray(artifact.stageRuns) && artifact.stageRuns.length >= 6);
  assert.ok(artifact.stageRuns.some((stage) => stage.id === "collect_company_sources"));
  assert.ok(artifact.stageRuns.some((stage) => stage.id === "collect_competitor_sources"));
  assert.ok(artifact.stageRuns.some((stage) => stage.id === "collectors_rollup"));
  assert.ok(artifact.stageRuns.some((stage) => stage.id === "source_quality_classifier"));
  assert.ok(artifact.stageRuns.some((stage) => stage.id === "evidence_contracts"));
  assert.ok(Array.isArray(artifact.researchPlan.tracks) && artifact.researchPlan.tracks.length >= 3);
  assert.ok(typeof artifact.synthesis.cocktail === "string" && artifact.synthesis.cocktail.length > 0);
  assert.equal(String(artifact?.dag?.executionMode || ""), "topological");
  assert.equal(Boolean(artifact?.contracts?.allPassed), true);
  assert.ok(Array.isArray(artifact?.contracts?.checks) && artifact.contracts.checks.length >= 4);

  const narrativeLines = buildWorkflowNarrativeLines(artifact);
  assert.ok(Array.isArray(narrativeLines) && narrativeLines.length >= 4);
  assert.ok(narrativeLines.some((line) => line.includes("CHAINED WORKFLOW ORCHESTRATION")));
  assert.ok(narrativeLines.some((line) => line.includes("deps=")));
  assert.ok(narrativeLines.some((line) => line.includes("Strict contracts: PASS")));

  console.log("PASS live-workflow case=artifact-shape-and-metrics");
  console.log("PASS live-workflow case=narrative-lines");
  console.log("PASS live-workflow case=custom-pricing-lens-default-peers");
  console.log("PASS live-workflow case=pricing-lens-beats-support-constraints");
  console.log("PASS live-workflow case=pricing-context-does-not-force-support-segment");
  console.log("PASS live-workflow case=runtime-option-mapping");
  console.log("PASS live-workflow case=competitive-diff-rows-use-canonical-scores");
}

main().catch((error) => {
  console.error(`FAIL live-workflow error=${error?.message || error}`);
  process.exit(1);
});
