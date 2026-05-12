const { asString } = require("./http");
const { runDag } = require("./dag-runner");

const GENERIC_API_PEER_HOSTS = new Set([
  "openai.com",
  "anthropic.com",
  "cohere.com",
  "replicate.com",
  "together.ai",
]);

const STRICT_CONTRACT_DEFAULTS = {
  minSources: 3,
  minQuotes: 3,
  freshnessMaxDays: 14,
  minRelevantPeers: 2,
};

function asNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toArray(value) {
  return Array.isArray(value) ? value : [];
}

function hostFromUrl(raw) {
  const source = asString(raw);
  if (!source) return "";
  try {
    const parsed = new URL(source);
    return asString(parsed.hostname).replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function toKey(value) {
  return asString(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function inferArchetype({ decisionType = "", question = "" }) {
  const source = `${asString(decisionType)} ${asString(question)}`.toLowerCase();
  if (/(usage|overage|billing|burst|pack|metered|invoice|top[- ]?up)/.test(source)) return "usage_billing_policy";
  if (/(pricing|price|discount|subscription|annual|monthly|quarterly|plan|tier|package|packaging|commitment|fee|migration)/.test(source)) {
    return "pricing_packaging";
  }
  if (/(support|sla|ticket|policy|incident)/.test(source)) return "support_policy";
  return "general_decision";
}

function inferRiskTier(constraints = []) {
  const joined = toArray(constraints).map((item) => asString(item).toLowerCase()).join(" ");
  const highRiskSignals = (joined.match(/\b(churn|sla|compliance|trust|no surprise|margin floor)\b/g) || []).length;
  if (highRiskSignals >= 3) return "high";
  if (highRiskSignals >= 1) return "medium";
  return "standard";
}

function inferResearchTracks({ archetype = "", question = "", options = [], constraints = [], companyUrl = "" }) {
  const text = [question, ...toArray(options), ...toArray(constraints)].map((item) => asString(item)).join(" ").toLowerCase();
  const tracks = [];

  tracks.push({
    id: "company_context",
    name: "Company context research",
    trigger: companyUrl ? "company_url_provided" : "question_context_only",
    objective: "Understand submitter positioning, packaging language, and trust posture.",
  });

  if (/(competitor|market|compare|vs|benchmark|pricing|tier|overage|burst|pack)/.test(text) || archetype !== "general_decision") {
    tracks.push({
      id: "competitive_benchmark",
      name: "Competitive benchmark",
      trigger: "market_comparison_signal",
      objective: "Collect peer pricing and policy signals relevant to this decision type.",
    });
  }

  if (/(churn|sla|risk|guardrail|no surprise|constraint|support)/.test(text)) {
    tracks.push({
      id: "risk_guardrails",
      name: "Risk and guardrail validation",
      trigger: "constraint_risk_signal",
      objective: "Test each option against stated downside constraints and operational risk.",
    });
  }

  tracks.push({
    id: "option_economics",
    name: "Option economics model",
    trigger: "multiple_options_present",
    objective: "Model expected KPI impact, confidence quality, and downside sensitivity per option.",
  });

  tracks.push({
    id: "execution_readout",
    name: "Execution and readout planning",
    trigger: "decision_required_now",
    objective: "Produce owners, dates, and KPI checkpoints tied to recommendation.",
  });

  return tracks;
}

function toDateMs(value) {
  const date = new Date(asString(value));
  return Number.isFinite(date.getTime()) ? date.getTime() : NaN;
}

function sourceFreshnessDays(checkedAt, generatedAt) {
  const checkedMs = toDateMs(checkedAt);
  const generatedMs = toDateMs(generatedAt || new Date().toISOString());
  if (!Number.isFinite(checkedMs) || !Number.isFinite(generatedMs)) return Number.POSITIVE_INFINITY;
  if (checkedMs > generatedMs) return 0;
  return Math.floor((generatedMs - checkedMs) / 86400000);
}

function sourceQualityWeightByTier(tier = "") {
  const normalized = asString(tier).toLowerCase();
  if (normalized === "primary") return 1.0;
  if (normalized === "blog") return 0.74;
  if (normalized === "marketing") return 0.56;
  return 0.48;
}

function inferSourceQualityTier({ url = "", sourceType = "" }) {
  const normalizedType = asString(sourceType).toLowerCase();
  if (normalizedType === "runtime") return "primary";
  const host = hostFromUrl(url);
  const path = (() => {
    try {
      return new URL(asString(url)).pathname.toLowerCase();
    } catch {
      return "";
    }
  })();
  if (
    /\/(docs|documentation|api|reference|pricing|help|support|knowledge-base|policy|policies|terms|security|status)(\/|$)/.test(path)
  ) {
    return "primary";
  }
  if (host.startsWith("blog.") || /\/(blog|news|insights)(\/|$)/.test(path)) return "blog";
  if (path === "/" || /\/(product|products|features|solutions|platform|company|about|customers)(\/|$)/.test(path)) {
    return "marketing";
  }
  return "unknown";
}

function normalizeSourceQualityRows({ sourceDigests = [], generatedAt = "" }) {
  return toArray(sourceDigests)
    .map((entry) => {
      const item = entry && typeof entry === "object" ? entry : {};
      const sourceType = asString(item.sourceType, "market");
      const url = asString(item.url);
      const qualityTierRaw = asString(item.qualityTier);
      const qualityTier = qualityTierRaw || inferSourceQualityTier({ url, sourceType });
      const qualityWeight = asNumber(item.qualityWeight, sourceQualityWeightByTier(qualityTier));
      const summary = asString(item.summary);
      const freshnessDays = Number.isFinite(asNumber(item.freshnessDays, NaN))
        ? asNumber(item.freshnessDays, 0)
        : sourceFreshnessDays(item.checkedAt, generatedAt);
      return {
        title: asString(item.title),
        url,
        sourceType,
        summary,
        relevance: asString(item.relevance),
        checkedAt: asString(item.checkedAt),
        qualityTier: asString(qualityTier, "unknown"),
        qualityWeight: Number(qualityWeight.toFixed(2)),
        sourceIsPrimary: qualityTier === "primary",
        freshnessDays: Number.isFinite(freshnessDays) ? Math.max(0, Math.round(freshnessDays)) : Number.POSITIVE_INFINITY,
      };
    })
    .filter((entry) => asString(entry.title) || asString(entry.url));
}

function isRelevantPeerUrl(url, { marketLens = "", companySegment = "" } = {}) {
  const host = hostFromUrl(url);
  if (!host) return false;
  const lens = asString(marketLens).toLowerCase();
  const segment = asString(companySegment).toLowerCase();
  const genericApiPeer = GENERIC_API_PEER_HOSTS.has(host);
  if (lens === "api_model_pricing") return true;
  if (lens === "usage_billing_policy" || segment === "support_policy") return !genericApiPeer;
  return true;
}

function evaluateStrictContracts({
  sourceQualityRows = [],
  claimEvidenceLedger = [],
  collectorOutput = {},
  marketLens = "",
  companySegment = "",
  thresholds = {},
}) {
  const config = {
    minSources: Math.max(1, Math.round(asNumber(thresholds.minSources, STRICT_CONTRACT_DEFAULTS.minSources))),
    minQuotes: Math.max(1, Math.round(asNumber(thresholds.minQuotes, STRICT_CONTRACT_DEFAULTS.minQuotes))),
    freshnessMaxDays: Math.max(1, Math.round(asNumber(thresholds.freshnessMaxDays, STRICT_CONTRACT_DEFAULTS.freshnessMaxDays))),
    minRelevantPeers: Math.max(1, Math.round(asNumber(thresholds.minRelevantPeers, STRICT_CONTRACT_DEFAULTS.minRelevantPeers))),
  };

  const rows = toArray(sourceQualityRows);
  const sourceCount = rows.filter((entry) => Boolean(asString(entry.url))).length;
  const quoteCount = rows.filter((entry) => Boolean(asString(entry.summary))).length;
  const freshestMaxDays = rows.length
    ? rows.reduce((max, entry) => Math.max(max, asNumber(entry.freshnessDays, Number.POSITIVE_INFINITY)), 0)
    : Number.POSITIVE_INFINITY;
  const competitorTargets = toArray(collectorOutput.competitorTargets).map((entry) => asString(entry)).filter(Boolean);
  const relevantPeerTargets = competitorTargets.filter((url) => isRelevantPeerUrl(url, { marketLens, companySegment }));
  const relevantPeerCount = relevantPeerTargets.length;
  const competitorSuccess = asNumber(collectorOutput.competitorSuccess, 0);

  const decisiveClaims = toArray(claimEvidenceLedger)
    .filter((entry) => Boolean(asString(entry?.claim)))
    .slice(0, 5);
  const primaryCoverage = decisiveClaims.filter((entry) => {
    const item = entry && typeof entry === "object" ? entry : {};
    return Boolean(item.sourceIsPrimary || asString(item.sourceQualityTier).toLowerCase() === "primary");
  }).length;

  const checks = [
    {
      id: "min_sources",
      required: config.minSources,
      actual: sourceCount,
      passed: sourceCount >= config.minSources,
      detail: `sources=${sourceCount}, required>=${config.minSources}`,
    },
    {
      id: "min_quotes",
      required: config.minQuotes,
      actual: quoteCount,
      passed: quoteCount >= config.minQuotes,
      detail: `quotes=${quoteCount}, required>=${config.minQuotes}`,
    },
    {
      id: "freshness_max_days",
      required: config.freshnessMaxDays,
      actual: Number.isFinite(freshestMaxDays) ? freshestMaxDays : -1,
      passed: Number.isFinite(freshestMaxDays) && freshestMaxDays <= config.freshnessMaxDays,
      detail: Number.isFinite(freshestMaxDays)
        ? `max_age_days=${freshestMaxDays}, required<=${config.freshnessMaxDays}`
        : "no_valid_source_timestamps",
    },
    {
      id: "peer_relevance",
      required: config.minRelevantPeers,
      actual: relevantPeerCount,
      passed: relevantPeerCount >= config.minRelevantPeers && competitorSuccess >= config.minRelevantPeers,
      detail: `relevant_peers=${relevantPeerCount}, competitor_success=${competitorSuccess}, required>=${config.minRelevantPeers}`,
    },
    {
      id: "primary_source_per_claim",
      required: decisiveClaims.length,
      actual: primaryCoverage,
      passed: decisiveClaims.length > 0 && primaryCoverage >= decisiveClaims.length,
      detail: `primary_coverage=${primaryCoverage}/${decisiveClaims.length}`,
    },
  ];

  const failedIds = checks.filter((entry) => !entry.passed).map((entry) => entry.id);
  return {
    checks,
    failedIds,
    allPassed: failedIds.length === 0,
    thresholds: config,
    stats: {
      sourceCount,
      quoteCount,
      freshestMaxDays: Number.isFinite(freshestMaxDays) ? freshestMaxDays : -1,
      relevantPeerCount,
      competitorSuccess,
      decisiveClaims: decisiveClaims.length,
      primaryCoverage,
    },
  };
}

function buildEvidenceCards({
  question = "",
  externalEvidence = {},
  runtimeResult = {},
  sourceDigests = [],
  claimEvidenceLedger = [],
}) {
  const cards = [];
  const fallbackClaim = asString(question, "Decision claim");
  let idx = 1;

  toArray(externalEvidence?.citations).forEach((citation) => {
    const item = citation && typeof citation === "object" ? citation : {};
    const title = asString(item.title || item.name, "external_source");
    const url = asString(item.url);
    const quote = asString(item.quote || (Array.isArray(item.reasoningLines) ? item.reasoningLines[0] : ""), "");
    const relevance = asString(
      (Array.isArray(item.reasoningLines) ? item.reasoningLines[1] : "") ||
        "Used to estimate market posture and comparative packaging behavior."
    );
    cards.push({
      id: `ev_${String(idx).padStart(2, "0")}`,
      lane: "market_collector",
      claim: fallbackClaim,
      sourceTitle: title,
      sourceUrl: url,
      sourceDomain: hostFromUrl(url),
      quote,
      relevance,
      freshness: asString(item.fetchedAt),
      confidencePct: quote && relevance && url ? 92 : 68,
    });
    idx += 1;
  });

  toArray(runtimeResult?.citations).forEach((citation) => {
    const item = citation && typeof citation === "object" ? citation : {};
    const title = asString(item.title || item.name, "runtime_source");
    const url = asString(item.url);
    const quote = asString(item.quote || (Array.isArray(item.reasoningLines) ? item.reasoningLines[0] : ""), "");
    const relevance = asString(
      (Array.isArray(item.reasoningLines) ? item.reasoningLines[1] : "") ||
        "Used to support runtime tradeoff reasoning and recommendation confidence."
    );
    cards.push({
      id: `ev_${String(idx).padStart(2, "0")}`,
      lane: "runtime_collector",
      claim: fallbackClaim,
      sourceTitle: title,
      sourceUrl: url,
      sourceDomain: hostFromUrl(url),
      quote,
      relevance,
      freshness: asString(item.fetchedAt),
      confidencePct: quote && relevance && url ? 95 : 72,
    });
    idx += 1;
  });

  toArray(sourceDigests).forEach((digest) => {
    const item = digest && typeof digest === "object" ? digest : {};
    const url = asString(item.url);
    const title = asString(item.title || item.source, "digest_source");
    const quote = asString(item.summary);
    const relevance = asString(item.relevance);
    const id = `ev_${String(idx).padStart(2, "0")}`;
    const existing = cards.some((card) => card.sourceUrl === url && card.sourceTitle === title);
    if (existing) return;
    cards.push({
      id,
      lane: "digest_collector",
      claim: fallbackClaim,
      sourceTitle: title,
      sourceUrl: url,
      sourceDomain: hostFromUrl(url),
      quote,
      relevance,
      freshness: "",
      confidencePct: quote && relevance && url ? 88 : 64,
    });
    idx += 1;
  });

  toArray(claimEvidenceLedger).slice(0, 4).forEach((row) => {
    const item = row && typeof row === "object" ? row : {};
    const url = asString(item.sourceUrl);
    const claim = asString(item.claim);
    if (!claim) return;
    cards.push({
      id: `ev_${String(idx).padStart(2, "0")}`,
      lane: "claim_validator",
      claim,
      sourceTitle: asString(item.sourceTitle || "claim_source"),
      sourceUrl: url,
      sourceDomain: hostFromUrl(url),
      quote: asString(item.quote),
      relevance: asString(item.relevance),
      freshness: "",
      confidencePct: asNumber(item.claimScorePct, 0),
    });
    idx += 1;
  });

  return cards.slice(0, 24);
}

function buildOptionModelRows({ rankedOptions = [], selectedOption = null }) {
  const selectedId = asString(selectedOption?.id);
  return toArray(rankedOptions).map((option) => {
    const item = option && typeof option === "object" ? option : {};
    const impact = asNumber(item.expectedImpactUsd, 0);
    const confidence = asNumber(item.confidencePct, 0);
    const risk = asString(item.risk, "Unknown");
    const marketAdjustment = asNumber(item.evidenceScoreDelta, 0);
    const policyPenalty = asNumber(item.policyPenalty, 0);
    const composite = asNumber(item.rawScore, 0);
    return {
      optionId: asString(item.id),
      label: asString(item.label),
      summary: asString(item.summary),
      selected: asString(item.id) === selectedId,
      expectedImpactUsd: impact,
      confidencePct: confidence,
      risk,
      marketAdjustment,
      policyPenalty,
      compositeScore: composite,
      evidenceReason: asString(item.evidenceReason),
    };
  });
}

function buildContradictionChecks({ selectedOption = null, externalEvidence = {}, constraints = [], runnerUpOption = null }) {
  const checks = [];
  const selectedSummary = asString(selectedOption?.summary).toLowerCase();
  const signalDirection = asString(externalEvidence?.rollup?.signalDirection, "unknown");
  const trustPressure = asNumber(externalEvidence?.rollup?.trustPressure, 0);
  const constraintsText = toArray(constraints).map((entry) => asString(entry).toLowerCase()).join(" ");

  const selectedBurstOnly = /\bburst\b/.test(selectedSummary) && !/\boverage\b|\bhybrid\b|\bopt[- ]?in\b/.test(selectedSummary);
  if (signalDirection === "usage_based_dominant" && selectedBurstOnly) {
    checks.push({
      id: "signal_vs_selection",
      status: "attention",
      detail: "Market language is usage-dominant while selected option is burst-only.",
      action: "Validate whether trust constraints justify this anti-market choice.",
    });
  } else {
    checks.push({
      id: "signal_vs_selection",
      status: "pass",
      detail: "Selected option is aligned or intentionally balanced versus observed market signal.",
      action: "",
    });
  }

  const selectedAutoOverage = /\boverage\b|\bautomatic\b|\bmetered\b/.test(selectedSummary);
  const selectedGuardrailed = /\bcap|alert|guardrail|hybrid|opt[- ]?in\b/.test(selectedSummary);
  const trustSensitive = trustPressure >= 3 || /\bno surprise|churn|sla|guardrail|trust\b/.test(constraintsText);
  if (trustSensitive && selectedAutoOverage && !selectedGuardrailed) {
    checks.push({
      id: "trust_guardrail_conflict",
      status: "attention",
      detail: "Selected option introduces automatic overage without explicit guardrail language.",
      action: "Add spend caps, usage alerts, and opt-in controls before rollout.",
    });
  } else {
    checks.push({
      id: "trust_guardrail_conflict",
      status: "pass",
      detail: "Selected option includes or preserves trust guardrails for downside control.",
      action: "",
    });
  }

  const selectedImpact = asNumber(selectedOption?.expectedImpactUsd, 0);
  const runnerImpact = asNumber(runnerUpOption?.expectedImpactUsd, 0);
  if (runnerImpact > selectedImpact * 1.25) {
    checks.push({
      id: "opportunity_cost",
      status: "attention",
      detail: "Runner-up has materially higher upside than selected option.",
      action: "Run sensitivity test to verify risk-adjusted selection remains correct.",
    });
  } else {
    checks.push({
      id: "opportunity_cost",
      status: "pass",
      detail: "Selected option does not leave major upside unexamined versus next best candidate.",
      action: "",
    });
  }

  return checks;
}

function buildStageRuns({
  archetype = "",
  riskTier = "",
  tracks = [],
  externalEvidence = {},
  evidenceCards = [],
  optionRows = [],
  contradictionChecks = [],
  synthesis = {},
}) {
  const companyPages = toArray(externalEvidence?.companyPages);
  const competitorPages = toArray(externalEvidence?.competitorPages);
  const companySuccess = companyPages.filter((page) => Boolean(page?.ok)).length;
  const competitorSuccess = competitorPages.filter((page) => Boolean(page?.ok)).length;
  const openContradictions = contradictionChecks.filter((check) => asString(check.status) !== "pass").length;

  return [
    {
      id: "intake_normalization",
      name: "Normalize intake",
      trigger: "question_options_constraints_received",
      status: "ok",
      summary: `Intake normalized for archetype=${archetype}, risk_tier=${riskTier}.`,
    },
    {
      id: "intent_router",
      name: "Intent router",
      trigger: "normalized_intake",
      status: "ok",
      summary: `Intent routed to ${archetype} lane with ${tracks.length} downstream research tracks.`,
    },
    {
      id: "research_planner",
      name: "Research planner",
      trigger: "intent_route_selected",
      status: tracks.length >= 3 ? "ok" : "attention",
      summary: `Research plan built with ${tracks.length} tracks.`,
    },
    {
      id: "collectors_execution",
      name: "Collectors execution",
      trigger: "research_plan_ready",
      status: companySuccess + competitorSuccess >= 2 ? "ok" : "attention",
      summary: `Collectors fetched company ${companySuccess}/${companyPages.length} and competitor ${competitorSuccess}/${competitorPages.length} pages.`,
    },
    {
      id: "evidence_card_builder",
      name: "Evidence card builder",
      trigger: "collector_outputs_ready",
      status: evidenceCards.length >= 4 ? "ok" : "attention",
      summary: `Built ${evidenceCards.length} evidence cards with quote/url/relevance fields.`,
    },
    {
      id: "option_modeler",
      name: "Option modeler",
      trigger: "evidence_cards_ready",
      status: optionRows.length >= 2 ? "ok" : "attention",
      summary: `Modeled ${optionRows.length} options with impact/confidence/risk and market adjustments.`,
    },
    {
      id: "contradiction_resolver",
      name: "Contradiction resolver",
      trigger: "option_model_completed",
      status: openContradictions === 0 ? "ok" : "attention",
      summary: `Contradiction checks open=${openContradictions}/${contradictionChecks.length}.`,
    },
    {
      id: "synthesis_compiler",
      name: "Synthesis compiler",
      trigger: "contradiction_checks_completed",
      status: asString(synthesis.recommendationCall) ? "ok" : "attention",
      summary: "Compiled recommendation memo + execution/readout outputs from chained stages.",
    },
  ];
}

function buildSynthesis({
  selectedOption = null,
  runnerUpOption = null,
  tracks = [],
  evidenceCards = [],
  contradictionChecks = [],
  runtimeResult = {},
  strictContracts = {},
}) {
  const selectedSummary = asString(selectedOption?.summary, "selected option");
  const runnerUpSummary = asString(runnerUpOption?.summary, "runner-up option");
  const openContradictions = contradictionChecks.filter((check) => asString(check.status) !== "pass");
  const runtimeLive = Boolean(runtimeResult?.ok);
  const evidenceCount = evidenceCards.length;
  const triggerCount = tracks.length;
  const contractFailures = toArray(strictContracts?.failedIds).map((entry) => asString(entry)).filter(Boolean);
  const contractsPassed = strictContracts?.allPassed === true;
  const cocktail = `${triggerCount} trigger tracks -> ${evidenceCount} evidence cards -> modeled options -> ${Math.max(
    0,
    openContradictions.length
  )} open contradictions -> contracts=${contractsPassed ? "pass" : "fail"} -> final call ${selectedSummary}.`;
  const narrative = [
    `Intent routing selected ${triggerCount} research tracks before scoring.`,
    `Evidence normalization produced ${evidenceCount} cards with source URL, quote, and relevance.`,
    runtimeLive
      ? "Runtime tradeoffs were merged into the final recommendation path."
      : "Runtime tradeoffs were unavailable; fallback logic compiled deterministic rationale.",
    `Selection outcome: ${selectedSummary} over ${runnerUpSummary}.`,
  ];

  if (openContradictions.length) {
    narrative.push(`Open contradictions: ${openContradictions.map((check) => asString(check.id)).join(", ")}.`);
  } else {
    narrative.push("No blocking contradictions remained after guardrail checks.");
  }
  if (contractsPassed) {
    narrative.push("Strict evidence contracts passed.");
  } else if (contractFailures.length) {
    narrative.push(`Strict evidence contract failures: ${contractFailures.join(", ")}.`);
  } else {
    narrative.push("Strict evidence contracts were unavailable.");
  }

  return {
    cocktail,
    narrative,
    recommendationCall: asString(selectedOption?.summary),
    contractsPassed,
    contractFailures,
  };
}

async function buildDecisionWorkflowArtifact(input = {}) {
  const question = asString(input.question);
  const options = toArray(input.options).map((item) => asString(item)).filter(Boolean);
  const constraints = toArray(input.constraints).map((item) => asString(item)).filter(Boolean);
  const decisionType = asString(input.decisionType);
  const company = asString(input.company);
  const companyUrl = asString(input.companyUrl);
  const generatedAt = asString(input.generatedAt) || new Date().toISOString();
  const externalEvidence = input.externalEvidence && typeof input.externalEvidence === "object" ? input.externalEvidence : {};
  const runtimeResult = input.runtimeResult && typeof input.runtimeResult === "object" ? input.runtimeResult : {};
  const rankedOptions = toArray(input.rankedOptions);
  const selectedOption = input.selectedOption && typeof input.selectedOption === "object" ? input.selectedOption : null;
  const runnerUpOption = input.runnerUpOption && typeof input.runnerUpOption === "object" ? input.runnerUpOption : null;
  const sourceDigests = toArray(input.sourceDigests);
  const claimEvidenceLedger = toArray(input.claimEvidenceLedger);
  const strictContracts = input.strictContracts && typeof input.strictContracts === "object" ? input.strictContracts : {};
  const resumeState = input.resumeState && typeof input.resumeState === "object" ? input.resumeState : {};
  const workflowContext = {
    question,
    options,
    constraints,
    decisionType,
    company,
    companyUrl,
    generatedAt,
    externalEvidence,
    runtimeResult,
    rankedOptions,
    selectedOption,
    runnerUpOption,
    sourceDigests,
    claimEvidenceLedger,
    strictContracts,
  };

  const dag = await runDag({
    maxConcurrency: 4,
    context: workflowContext,
    resume: resumeState,
    nodes: [
      {
        id: "intake_normalization",
        name: "Normalize intake",
        deps: [],
        run: ({ context }) => {
          const payload = context && typeof context === "object" ? context : {};
          const countOptions = toArray(payload.options).length;
          const countConstraints = toArray(payload.constraints).length;
          return {
            status: "ok",
            trigger: "question_options_constraints_received",
            summary: `Normalized intake payload with ${countOptions} options and ${countConstraints} constraints.`,
            output: {
              question: asString(payload.question),
              options: toArray(payload.options).map((entry) => asString(entry)).filter(Boolean),
              constraints: toArray(payload.constraints).map((entry) => asString(entry)).filter(Boolean),
              decisionType: asString(payload.decisionType),
              company: asString(payload.company),
              companyUrl: asString(payload.companyUrl),
            },
          };
        },
      },
      {
        id: "intent_router",
        name: "Intent router",
        deps: ["intake_normalization"],
        run: ({ dependencyOutputs }) => {
          const intake = dependencyOutputs.intake_normalization || {};
          const archetype = inferArchetype({
            decisionType: intake.decisionType,
            question: intake.question,
          });
          const riskTier = inferRiskTier(intake.constraints);
          return {
            status: "ok",
            trigger: "normalized_intake",
            summary: `Routed into archetype=${archetype}, risk_tier=${riskTier}.`,
            output: { archetype, riskTier },
          };
        },
      },
      {
        id: "research_planner",
        name: "Research planner",
        deps: ["intent_router", "intake_normalization"],
        run: ({ dependencyOutputs }) => {
          const intent = dependencyOutputs.intent_router || {};
          const intake = dependencyOutputs.intake_normalization || {};
          const tracks = inferResearchTracks({
            archetype: asString(intent.archetype),
            question: asString(intake.question),
            options: toArray(intake.options),
            constraints: toArray(intake.constraints),
            companyUrl: asString(intake.companyUrl),
          });
          return {
            status: tracks.length >= 3 ? "ok" : "attention",
            trigger: "intent_route_selected",
            summary: `Planned ${tracks.length} research trigger tracks.`,
            output: { tracks },
          };
        },
      },
      {
        id: "collect_company_sources",
        name: "Collect company sources",
        deps: ["research_planner"],
        run: ({ context }) => {
          const pages = toArray(context?.externalEvidence?.companyPages);
          const companyTargets = pages.map((page) => asString(page?.url)).filter(Boolean);
          const companySuccess = pages.filter((page) => Boolean(page?.ok)).length;
          const status = companyTargets.length && companySuccess >= 1 ? "ok" : "attention";
          return {
            status,
            trigger: "research_plan_ready",
            summary: `Company fetches ${companySuccess}/${pages.length}.`,
            output: { companyTargets, companySuccess, pages },
          };
        },
      },
      {
        id: "collect_competitor_sources",
        name: "Collect competitor sources",
        deps: ["research_planner"],
        run: ({ context }) => {
          const pages = toArray(context?.externalEvidence?.competitorPages);
          const competitorTargets = pages.map((page) => asString(page?.url)).filter(Boolean);
          const competitorSuccess = pages.filter((page) => Boolean(page?.ok)).length;
          const status = competitorTargets.length >= 2 && competitorSuccess >= 2 ? "ok" : "attention";
          return {
            status,
            trigger: "research_plan_ready",
            summary: `Competitor fetches ${competitorSuccess}/${pages.length}.`,
            output: { competitorTargets, competitorSuccess, pages },
          };
        },
      },
      {
        id: "collectors_rollup",
        name: "Collector rollup",
        deps: ["collect_company_sources", "collect_competitor_sources"],
        run: ({ dependencyOutputs }) => {
          const companySources = dependencyOutputs.collect_company_sources || {};
          const competitorSources = dependencyOutputs.collect_competitor_sources || {};
          const companyTargets = toArray(companySources.companyTargets);
          const competitorTargets = toArray(competitorSources.competitorTargets);
          const companySuccess = asNumber(companySources.companySuccess, 0);
          const competitorSuccess = asNumber(competitorSources.competitorSuccess, 0);
          const totalSuccess = companySuccess + competitorSuccess;
          return {
            status: totalSuccess >= 2 ? "ok" : "attention",
            trigger: "collector_nodes_completed",
            summary: `Collector rollup success=${totalSuccess}.`,
            output: {
              companyTargets,
              competitorTargets,
              companySuccess,
              competitorSuccess,
            },
          };
        },
      },
      {
        id: "runtime_evidence",
        name: "Runtime evidence collector",
        deps: ["intake_normalization"],
        run: ({ context }) => {
          const runtime = context?.runtimeResult && typeof context.runtimeResult === "object" ? context.runtimeResult : {};
          const citationCount = toArray(runtime.citations).length;
          const tradeoffCount = toArray(runtime.tradeoffs).length;
          const nextActionCount = toArray(runtime.nextActions).length;
          const runtimeLive = Boolean(runtime.ok);
          return {
            status: runtimeLive && citationCount >= 1 ? "ok" : "attention",
            trigger: "runtime_response_available",
            summary: `Runtime live=${runtimeLive}, citations=${citationCount}, tradeoffs=${tradeoffCount}, next_actions=${nextActionCount}.`,
            output: {
              runtimeLive,
              citationCount,
              tradeoffCount,
              nextActionCount,
            },
          };
        },
      },
      {
        id: "evidence_card_builder",
        name: "Evidence card builder",
        deps: ["collectors_rollup", "runtime_evidence", "research_planner"],
        run: ({ context }) => {
          const cards = buildEvidenceCards({
            question: asString(context?.question),
            externalEvidence: context?.externalEvidence || {},
            runtimeResult: context?.runtimeResult || {},
            sourceDigests: toArray(context?.sourceDigests),
            claimEvidenceLedger: toArray(context?.claimEvidenceLedger),
          });
          return {
            status: cards.length >= 4 ? "ok" : "attention",
            trigger: "collector_outputs_ready",
            summary: `Built ${cards.length} evidence cards with claim/url/quote/relevance.`,
            output: { cards },
          };
        },
      },
      {
        id: "source_quality_classifier",
        name: "Source quality classifier",
        deps: ["evidence_card_builder"],
        run: ({ context }) => {
          const rows = normalizeSourceQualityRows({
            sourceDigests: toArray(context?.sourceDigests),
            generatedAt: asString(context?.generatedAt),
          });
          const primaryCount = rows.filter((entry) => Boolean(entry?.sourceIsPrimary)).length;
          const averageWeight = rows.length
            ? Number(
                (
                  rows.reduce((sum, row) => sum + asNumber(row?.qualityWeight, sourceQualityWeightByTier(row?.qualityTier)), 0) / rows.length
                ).toFixed(2)
              )
            : 0;
          return {
            status: rows.length >= 1 ? "ok" : "attention",
            trigger: "source_digests_available",
            summary: `Classified ${rows.length} source digests (primary=${primaryCount}, avg_weight=${averageWeight}).`,
            output: {
              rows,
              primaryCount,
              averageWeight,
            },
          };
        },
      },
      {
        id: "option_modeler",
        name: "Option modeler",
        deps: ["evidence_card_builder"],
        run: ({ context }) => {
          const rows = buildOptionModelRows({
            rankedOptions: toArray(context?.rankedOptions),
            selectedOption: context?.selectedOption || null,
          });
          return {
            status: rows.length >= 2 ? "ok" : "attention",
            trigger: "evidence_cards_ready",
            summary: `Modeled ${rows.length} options for impact/confidence/risk.`,
            output: { rows },
          };
        },
      },
      {
        id: "evidence_contracts",
        name: "Strict evidence contracts",
        deps: ["source_quality_classifier", "collectors_rollup", "research_planner", "runtime_evidence"],
        run: ({ context, dependencyOutputs }) => {
          const collectorOutput = dependencyOutputs?.collectors_rollup || {};
          const sourceQualityOutput = dependencyOutputs?.source_quality_classifier || {};
          const marketLens = asString(context?.externalEvidence?.researchPlan?.marketLens);
          const companySegment = asString(context?.externalEvidence?.researchPlan?.companySegment);
          const contracts = evaluateStrictContracts({
            sourceQualityRows: toArray(sourceQualityOutput?.rows),
            claimEvidenceLedger: toArray(context?.claimEvidenceLedger),
            collectorOutput,
            marketLens,
            companySegment,
            thresholds: context?.strictContracts || {},
          });
          const failed = toArray(contracts.failedIds).map((entry) => asString(entry)).filter(Boolean);
          return {
            status: contracts.allPassed ? "ok" : "failed",
            trigger: "collector_and_evidence_ready",
            summary: contracts.allPassed
              ? "Strict evidence contracts passed."
              : `Strict evidence contracts failed: ${failed.join(", ")}.`,
            output: contracts,
          };
        },
      },
      {
        id: "contradiction_resolver",
        name: "Contradiction resolver",
        deps: ["option_modeler"],
        run: ({ context }) => {
          const checks = buildContradictionChecks({
            selectedOption: context?.selectedOption || null,
            runnerUpOption: context?.runnerUpOption || null,
            externalEvidence: context?.externalEvidence || {},
            constraints: toArray(context?.constraints),
          });
          const open = checks.filter((entry) => asString(entry?.status) !== "pass").length;
          return {
            status: open === 0 ? "ok" : "attention",
            trigger: "option_model_ready",
            summary: `Contradiction checks open=${open}/${checks.length}.`,
            output: { checks },
          };
        },
      },
      {
        id: "synthesis_compiler",
        name: "Synthesis compiler",
        deps: ["research_planner", "evidence_card_builder", "contradiction_resolver", "runtime_evidence", "evidence_contracts"],
        runOnFailedDeps: true,
        run: ({ context, dependencyOutputs }) => {
          const tracks = toArray(dependencyOutputs?.research_planner?.tracks);
          const evidenceCards = toArray(dependencyOutputs?.evidence_card_builder?.cards);
          const contradictionChecks = toArray(dependencyOutputs?.contradiction_resolver?.checks);
          const contractOutput = dependencyOutputs?.evidence_contracts || {};
          const synthesis = buildSynthesis({
            selectedOption: context?.selectedOption || null,
            runnerUpOption: context?.runnerUpOption || null,
            tracks,
            evidenceCards,
            contradictionChecks,
            runtimeResult: context?.runtimeResult || {},
            strictContracts: contractOutput,
          });
          return {
            status: asString(synthesis.recommendationCall) ? "ok" : "attention",
            trigger: "predecessor_nodes_completed",
            summary: "Compiled final recommendation synthesis from DAG node outputs.",
            output: { synthesis },
          };
        },
      },
    ],
  });

  const intentOutput = dag.outputs.intent_router || {};
  const tracks = toArray(dag.outputs.research_planner?.tracks);
  const collectorsOutput = dag.outputs.collectors_rollup || {};
  const evidenceCards = toArray(dag.outputs.evidence_card_builder?.cards);
  const sourceQualityRows = toArray(dag.outputs.source_quality_classifier?.rows);
  const optionRows = toArray(dag.outputs.option_modeler?.rows);
  const contradictionChecks = toArray(dag.outputs.contradiction_resolver?.checks);
  const strictEvidenceContracts =
    dag.outputs.evidence_contracts && typeof dag.outputs.evidence_contracts === "object"
      ? dag.outputs.evidence_contracts
      : evaluateStrictContracts({
          sourceQualityRows,
          claimEvidenceLedger,
          collectorOutput: collectorsOutput,
          marketLens: asString(externalEvidence?.researchPlan?.marketLens),
          companySegment: asString(externalEvidence?.researchPlan?.companySegment),
          thresholds: strictContracts,
        });
  const synthesis = dag.outputs.synthesis_compiler?.synthesis || {};
  const stageRuns = toArray(dag.stageRuns);
  const completedStages = stageRuns.filter((stage) => ["ok", "skipped"].includes(asString(stage.status))).length;
  const openContradictions = contradictionChecks.filter((check) => asString(check.status) !== "pass").length;
  const sourceQualityPrimaryCount = sourceQualityRows.filter((entry) => Boolean(entry?.sourceIsPrimary)).length;

  return {
    schemaVersion: "1.0.0",
    generatedAt,
    orchestrator: "krafthaus/live-decision-workflow-dag",
    dag: {
      executionMode: "topological",
      maxConcurrency: asNumber(dag?.metrics?.maxConcurrency, 4),
      waves: asNumber(dag?.metrics?.waves, 0),
      failedNodes: asNumber(dag?.metrics?.failedCount, 0),
      blockedNodes: asNumber(dag?.metrics?.blockedCount, 0),
      skippedNodes: asNumber(dag?.metrics?.skippedCount, 0),
      resumedNodes: asNumber(dag?.metrics?.resumedNodes, 0),
      startedAt: asString(dag?.startedAt),
      completedAt: asString(dag?.completedAt),
      resumeState: dag?.resumeState && typeof dag.resumeState === "object" ? dag.resumeState : {},
    },
    intent: {
      archetype: asString(intentOutput.archetype, inferArchetype({ decisionType, question })),
      riskTier: asString(intentOutput.riskTier, inferRiskTier(constraints)),
      decisionType: asString(decisionType, toKey(asString(intentOutput.archetype))),
      company,
      companyUrl,
    },
    researchPlan: {
      trackCount: tracks.length,
      tracks,
      marketLens: asString(externalEvidence?.researchPlan?.marketLens),
      companySegment: asString(externalEvidence?.researchPlan?.companySegment),
      competitorTargets: toArray(externalEvidence?.researchPlan?.competitorTargets).map((entry) => asString(entry)).filter(Boolean),
    },
    collectors: {
      companyTargets: toArray(collectorsOutput.companyTargets),
      competitorTargets: toArray(collectorsOutput.competitorTargets),
      companySuccess: asNumber(collectorsOutput.companySuccess, 0),
      competitorSuccess: asNumber(collectorsOutput.competitorSuccess, 0),
    },
    sourceQuality: {
      rows: sourceQualityRows,
      primaryCount: sourceQualityPrimaryCount,
      totalCount: sourceQualityRows.length,
      averageWeight: asNumber(dag.outputs.source_quality_classifier?.averageWeight, 0),
    },
    contracts: strictEvidenceContracts,
    evidenceCards,
    optionModelRows: optionRows,
    contradictionChecks,
    stageRuns,
    synthesis,
    metrics: {
      stageCount: stageRuns.length,
      completedStages,
      triggerCount: tracks.length,
      evidenceCardCount: evidenceCards.length,
      contradictionOpenCount: openContradictions,
      runtimeLive: Boolean(runtimeResult?.ok),
      attentionCount: stageRuns.filter((stage) => asString(stage.status) === "attention").length,
      failedCount: stageRuns.filter((stage) => asString(stage.status) === "failed").length,
      blockedCount: stageRuns.filter((stage) => asString(stage.status) === "blocked").length,
      skippedCount: stageRuns.filter((stage) => asString(stage.status) === "skipped").length,
      resumedNodes: asNumber(dag?.metrics?.resumedNodes, 0),
      strictContractsPassed: strictEvidenceContracts?.allPassed === true,
      strictContractFailures: toArray(strictEvidenceContracts?.failedIds).map((entry) => asString(entry)).filter(Boolean),
    },
  };
}

function buildWorkflowNarrativeLines(workflow = {}) {
  const artifact = workflow && typeof workflow === "object" ? workflow : {};
  const lines = [];
  lines.push("CHAINED WORKFLOW ORCHESTRATION");
  const metrics = artifact.metrics && typeof artifact.metrics === "object" ? artifact.metrics : {};
  const stages = toArray(artifact.stageRuns);
  lines.push(
    `Stage completion: ${asNumber(metrics.completedStages, 0)}/${asNumber(metrics.stageCount, stages.length)} | triggers=${asNumber(
      metrics.triggerCount,
      0
    )} | evidence_cards=${asNumber(metrics.evidenceCardCount, 0)} | open_contradictions=${asNumber(metrics.contradictionOpenCount, 0)}`
  );
  if (asNumber(metrics.resumedNodes, 0) > 0 || asNumber(metrics.skippedCount, 0) > 0) {
    lines.push(
      `Resume state: resumed_nodes=${asNumber(metrics.resumedNodes, 0)} | skipped_nodes=${asNumber(metrics.skippedCount, 0)}`
    );
  }
  const contracts = artifact.contracts && typeof artifact.contracts === "object" ? artifact.contracts : {};
  const contractChecks = toArray(contracts.checks);
  if (contractChecks.length) {
    const failedIds = toArray(contracts.failedIds).map((entry) => asString(entry)).filter(Boolean);
    lines.push(
      `Strict contracts: ${contracts.allPassed === true ? "PASS" : "FAIL"} | failed=${
        failedIds.length ? failedIds.join(", ") : "none"
      }`
    );
  }
  const sourceQuality = artifact.sourceQuality && typeof artifact.sourceQuality === "object" ? artifact.sourceQuality : {};
  if (asNumber(sourceQuality.totalCount, 0) > 0) {
    lines.push(
      `Source quality: total=${asNumber(sourceQuality.totalCount, 0)} | primary=${asNumber(
        sourceQuality.primaryCount,
        0
      )} | avg_weight=${asNumber(sourceQuality.averageWeight, 0)}`
    );
  }
  stages.forEach((stage, idx) => {
    const item = stage && typeof stage === "object" ? stage : {};
    const deps = toArray(item.deps).map((entry) => asString(entry)).filter(Boolean);
    const depSuffix = deps.length ? ` deps=${deps.join("+")}` : " deps=root";
    const duration = asNumber(item.durationMs, 0);
    lines.push(
      `Stage ${idx + 1}: ${asString(item.name)} | trigger=${asString(item.trigger)} | status=${asString(item.status)} | duration_ms=${duration}${depSuffix} | ${asString(
        item.summary
      )}`
    );
  });
  const tracks = toArray(artifact.researchPlan?.tracks);
  if (tracks.length) {
    lines.push("Triggered research tracks:");
    tracks.forEach((track, idx) => {
      const item = track && typeof track === "object" ? track : {};
      lines.push(
        `Track ${idx + 1}: ${asString(item.name)} | trigger=${asString(item.trigger)} | objective=${asString(item.objective)}`
      );
    });
  }
  const synthesis = artifact.synthesis && typeof artifact.synthesis === "object" ? artifact.synthesis : {};
  if (asString(synthesis.cocktail)) {
    lines.push(`Workflow cocktail: ${asString(synthesis.cocktail)}`);
  }
  return lines;
}

module.exports = {
  buildDecisionWorkflowArtifact,
  buildWorkflowNarrativeLines,
};
