const crypto = require("node:crypto");
const { asString } = require("./http");

function asNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function cloneJson(value, fallback = null) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return fallback;
  }
}

function toList(value) {
  return Array.isArray(value) ? value : [];
}

function compactLine(value, maxChars = 180) {
  const text = asString(value).replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 3)).trim()}...`;
}

function formatSignedInt(value, fallback = "0") {
  const numeric = Math.round(asNumber(value, NaN));
  if (!Number.isFinite(numeric)) return fallback;
  const sign = numeric > 0 ? "+" : "";
  return `${sign}${numeric}`;
}

function formatSignedUsd(value, fallback = "$0") {
  const numeric = Math.round(asNumber(value, NaN));
  if (!Number.isFinite(numeric)) return fallback;
  const sign = numeric > 0 ? "+" : numeric < 0 ? "-" : "";
  return `${sign}$${Math.abs(numeric).toLocaleString("en-US")}`;
}

function takeTopLines(value, limit = 3) {
  return toList(value)
    .map((entry) => asString(entry))
    .filter(Boolean)
    .slice(0, Math.max(1, Math.round(asNumber(limit, 3))));
}

function qualityGatePassed(quality, gateId) {
  const gates = Array.isArray(quality?.gateResults) ? quality.gateResults : [];
  const gate = gates.find((entry) => asString(entry?.id) === asString(gateId));
  return gate ? gate.passed === true : false;
}

function hasNonEmpty(value) {
  return Boolean(asString(value));
}

function claimHasRequiredProof(row = {}) {
  const entry = row && typeof row === "object" ? row : {};
  return hasNonEmpty(entry.claim) && hasNonEmpty(entry.sourceUrl) && hasNonEmpty(entry.quote) && hasNonEmpty(entry.relevance);
}

function hasBackedForecastContract(pdfPayload = {}) {
  const payload = pdfPayload && typeof pdfPayload === "object" ? pdfPayload : {};
  const forecast = payload.forecast && typeof payload.forecast === "object" ? payload.forecast : {};
  const p10 = Number(forecast.p10);
  const p50 = Number(forecast.p50);
  const p90 = Number(forecast.p90);
  return payload.impactEstimateBacked === true && Number.isFinite(p10) && Number.isFinite(p50) && Number.isFinite(p90);
}

const GENERIC_EVIDENCE_PATTERNS = [
  /used for competitor pricing language comparison/i,
  /used to infer current packaging and guardrail posture/i,
  /used to support this recommendation/i,
  /mapped to (the )?decision claim/i,
  /evidence excerpt unavailable/i,
  /captured page content for qualitative pricing-language comparison/i,
  /external market signal captured for this packet/i,
];

const DECISION_SIGNAL_PATTERNS = [
  /\bpricing\b/i,
  /\busage\b/i,
  /\bbilling\b/i,
  /\boverage\b/i,
  /\bburst\b/i,
  /\bpack(s|age)?\b/i,
  /\btop[- ]?up\b/i,
  /\bmetered\b/i,
  /\bpay[- ]as[- ]you[- ]go\b/i,
  /\bcap(s|ped)?\b/i,
  /\balert(s)?\b/i,
  /\bguardrail(s)?\b/i,
  /\btrust\b/i,
  /\bchurn\b/i,
  /\bsla\b/i,
  /\bpolicy\b/i,
];

const NAVIGATION_TEXT_PATTERNS = [
  /\b(sign in|log in|login)\b/i,
  /\bcontact sales\b/i,
  /\bstart free trial\b/i,
  /\bview demo\b/i,
  /\bbook demo\b/i,
  /\brequest demo\b/i,
];

function sourceDomain(value = "") {
  const raw = asString(value).trim();
  if (!raw) return "";
  try {
    const target = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    return new URL(target).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return raw
      .toLowerCase()
      .replace(/^www\./, "")
      .replace(/\/.*$/, "")
      .trim();
  }
}

function tokenizeText(value = "") {
  return asString(value)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function isWeakEvidenceText(value = "") {
  const text = asString(value).replace(/\s+/g, " ").trim();
  if (!text) return true;
  if (text.length < 48) return true;
  if (GENERIC_EVIDENCE_PATTERNS.some((pattern) => pattern.test(text))) return true;
  if (NAVIGATION_TEXT_PATTERNS.some((pattern) => pattern.test(text))) return true;

  const tokens = tokenizeText(text);
  if (tokens.length < 8) return true;
  const uniqueTokens = new Set(tokens);
  if (uniqueTokens.size < 6) return true;

  const navTokens = new Set([
    "home",
    "product",
    "products",
    "customers",
    "resources",
    "pricing",
    "contact",
    "sales",
    "sign",
    "in",
    "view",
    "demo",
    "start",
    "free",
    "trial",
  ]);
  const navHitCount = tokens.filter((token) => navTokens.has(token)).length;
  const navDensity = tokens.length ? navHitCount / tokens.length : 0;
  if (navHitCount >= 6 || navDensity >= 0.45) return true;
  return false;
}

function hasDecisionSignal(value = "") {
  const text = asString(value);
  if (!text) return false;
  return DECISION_SIGNAL_PATTERNS.some((pattern) => pattern.test(text));
}

function evaluateCompetitorQuoteQuality(payload = {}) {
  const benchmarkRows = toList(payload.competitorBenchmark).map((entry) => (entry && typeof entry === "object" ? entry : {}));
  const successfulCompetitors = benchmarkRows.filter((entry) => entry.fetchOk === true);
  if (!successfulCompetitors.length) {
    return {
      passed: true,
      detail: "no_successful_competitor_fetches",
      requiredRows: 0,
      matchedRows: 0,
      strongRows: 0,
      weakDomains: [],
    };
  }

  const competitorDomains = new Set();
  successfulCompetitors.forEach((entry) => {
    const fromUrl = sourceDomain(entry.url);
    const fromName = sourceDomain(entry.competitor);
    if (fromUrl) competitorDomains.add(fromUrl);
    if (fromName) competitorDomains.add(fromName);
  });
  const requiredDomains = [...competitorDomains].filter(Boolean);
  const minEligiblePeers = Math.max(
    1,
    Math.round(asNumber(payload?.decisionWorkflow?.researchPlan?.minEligiblePeers, 2))
  );
  const explicitQualityRows = successfulCompetitors.filter(
    (entry) => typeof entry.evidenceEligible === "boolean" || typeof entry.evidenceStrong === "boolean"
  );

  if (explicitQualityRows.length) {
    const eligibleDomains = new Set();
    const strongDomains = new Set();
    explicitQualityRows.forEach((entry) => {
      const domain = sourceDomain(entry.url || entry.competitor);
      if (!domain) return;
      if (entry.evidenceEligible === true) eligibleDomains.add(domain);
      if (entry.evidenceStrong === true) strongDomains.add(domain);
    });
    const weakEligibleDomains = [...eligibleDomains].filter((domain) => !strongDomains.has(domain));
    const ineligibleDomains = requiredDomains.filter((domain) => !eligibleDomains.has(domain));
    const weakDomains = [...weakEligibleDomains, ...ineligibleDomains].slice(0, 3);
    const passed = eligibleDomains.size >= minEligiblePeers && weakEligibleDomains.length === 0;
    const weakLabel = weakDomains.length ? weakDomains.join(", ") : "none";
    return {
      passed,
      detail: `successful=${requiredDomains.length}, eligible=${eligibleDomains.size}, strong=${strongDomains.size}, min_eligible>=${minEligiblePeers}, weak_domains=${weakLabel}`,
      requiredRows: minEligiblePeers,
      matchedRows: eligibleDomains.size,
      strongRows: strongDomains.size,
      weakDomains,
    };
  }

  const sourceRows = toList(payload.sourceDigests).map((entry) => (entry && typeof entry === "object" ? entry : {}));
  const rowsByDomain = new Map();
  sourceRows.forEach((entry) => {
    const domain = sourceDomain(entry.domain || entry.url);
    if (!domain || !competitorDomains.has(domain)) return;
    const list = rowsByDomain.get(domain) || [];
    list.push(entry);
    rowsByDomain.set(domain, list);
  });
  const eligibleDomains = new Set();
  const strongDomains = new Set();
  requiredDomains.forEach((domain) => {
    const rows = rowsByDomain.get(domain) || [];
    if (!rows.length) return;
    const hasEligible = rows.some((entry) => {
      const quote = asString(entry.summary || entry.quote);
      const relevance = asString(entry.relevance);
      return !isWeakEvidenceText(quote) && hasDecisionSignal(`${quote} ${relevance}`);
    });
    const hasStrong = rows.some((entry) => {
      const quote = asString(entry.summary || entry.quote);
      const relevance = asString(entry.relevance);
      return !isWeakEvidenceText(quote) && !isWeakEvidenceText(relevance) && hasDecisionSignal(`${quote} ${relevance}`);
    });
    if (hasEligible) eligibleDomains.add(domain);
    if (hasStrong) strongDomains.add(domain);
  });
  const weakEligibleDomains = [...eligibleDomains].filter((domain) => !strongDomains.has(domain));
  const ineligibleDomains = requiredDomains.filter((domain) => !eligibleDomains.has(domain));
  const weakDomains = [...weakEligibleDomains, ...ineligibleDomains].slice(0, 3);
  const passed = eligibleDomains.size >= minEligiblePeers && weakEligibleDomains.length === 0;
  const weakLabel = weakDomains.length ? weakDomains.join(", ") : "none";
  return {
    passed,
    detail: `successful=${requiredDomains.length}, eligible=${eligibleDomains.size}, strong=${strongDomains.size}, min_eligible>=${minEligiblePeers}, weak_domains=${weakLabel}`,
    requiredRows: minEligiblePeers,
    matchedRows: eligibleDomains.size,
    strongRows: strongDomains.size,
    weakDomains,
  };
}

function lineFromCompetitiveDelta(payload = {}) {
  const directDelta = toList(payload.plainTextFindings)
    .map((line) => asString(line))
    .find((line) => /delta\s+overage-vs-burst/i.test(line));
  if (directDelta) {
    return compactLine(directDelta.replace(/^[-*\s]+/, ""), 190);
  }

  const rows = toList(payload.competitiveDiffRows).map((entry) => (entry && typeof entry === "object" ? entry : {}));
  const burst = rows.find((row) => /\bburst\b|\bpack\b|\btop-?up\b/.test(asString(row.summary).toLowerCase()));
  const overage = rows.find((row) => /\boverage\b|\bautomatic\b|\bmetered\b/.test(asString(row.summary).toLowerCase()));
  if (!burst || !overage) return "";

  const impactDelta = asNumber(overage.impactDeltaVsWinnerUsd, 0) - asNumber(burst.impactDeltaVsWinnerUsd, 0);
  const scoreDelta = asNumber(overage.scoreDeltaVsWinner, 0) - asNumber(burst.scoreDeltaVsWinner, 0);
  return compactLine(
    `Delta overage-vs-burst: impact ${formatSignedUsd(impactDelta)}, score ${formatSignedInt(scoreDelta)}, risk ${asString(
      burst.risk,
      "n/a"
    )} -> ${asString(overage.risk, "n/a")}.`,
    190
  );
}

function lineFromCompetitorCoverage(payload = {}) {
  const benchmark = toList(payload.competitorBenchmark).map((entry) => (entry && typeof entry === "object" ? entry : {}));
  if (!benchmark.length) return "";
  const success = benchmark.filter((entry) => entry.fetchOk === true).length;
  const failed = benchmark.filter((entry) => entry.fetchOk !== true).map((entry) => asString(entry.competitor)).filter(Boolean);
  const workflow = payload.decisionWorkflow && typeof payload.decisionWorkflow === "object" ? payload.decisionWorkflow : {};
  const researchPlan = workflow.researchPlan && typeof workflow.researchPlan === "object" ? workflow.researchPlan : {};
  const strategyFromPlan = asString(researchPlan.competitorStrategy);
  const strategyFromFindings = toList(payload.plainTextFindings)
    .map((line) => asString(line))
    .reduce((found, line) => {
      if (found) return found;
      const match = line.match(/strategy:\s*([^|]+)/i);
      return match ? asString(match[1]) : "";
    }, "");
  const strategy = strategyFromPlan || strategyFromFindings || "unspecified";
  const gapLabel = failed.length ? failed.slice(0, 2).join(", ") : "none";
  return compactLine(
    `Competitor coverage: strategy=${strategy}, pages=${success}/${benchmark.length}, gaps=${gapLabel}.`,
    190
  );
}

function lineFromStrictContracts(payload = {}) {
  const workflow = payload.decisionWorkflow && typeof payload.decisionWorkflow === "object" ? payload.decisionWorkflow : {};
  const contracts = workflow.contracts && typeof workflow.contracts === "object" ? workflow.contracts : {};
  const checks = toList(contracts.checks);
  if (!checks.length) return "";
  const failed = toList(contracts.failedIds).map((entry) => asString(entry)).filter(Boolean);
  return compactLine(
    `Strict contracts: ${contracts.allPassed === true ? "PASS" : "FAIL"} (${checks.length} checks, failed=${
      failed.length ? failed.join(", ") : "none"
    }).`,
    190
  );
}

function lineFromSourceQuality(payload = {}) {
  const sources = toList(payload.sourceDigests).map((entry) => (entry && typeof entry === "object" ? entry : {}));
  if (!sources.length) return "";
  const primary = sources.filter(
    (entry) => entry.sourceIsPrimary === true || asString(entry.qualityTier).toLowerCase() === "primary"
  ).length;
  const freshnessValues = sources
    .map((entry) => asNumber(entry.freshnessDays, NaN))
    .filter((value) => Number.isFinite(value) && value >= 0);
  const maxFreshness = freshnessValues.length ? Math.max(...freshnessValues) : NaN;
  return compactLine(
    `Source quality: ${sources.length} sources (primary ${primary}), max freshness ${
      Number.isFinite(maxFreshness) ? `${Math.round(maxFreshness)} days` : "unknown"
    }.`,
    190
  );
}

function lineFromDownsideTrigger(payload = {}) {
  const cases = toList(payload.sensitivityCases).map((entry) => (entry && typeof entry === "object" ? entry : {}));
  const downside = cases.find((entry) => /\bdownside\b/i.test(asString(entry.scenario)));
  const target = downside || cases[0] || null;
  if (!target) return "";
  const trigger = compactLine(asString(target.trigger), 120);
  const response = compactLine(asString(target.response), 120);
  if (!trigger && !response) return "";
  return compactLine(`Downside trigger: ${trigger || "n/a"}${response ? ` -> ${response}` : ""}`, 190);
}

function buildMemoProofSnapshot(payload = {}) {
  const safePayload = payload && typeof payload === "object" ? payload : {};
  const lines = [
    lineFromCompetitiveDelta(safePayload),
    lineFromCompetitorCoverage(safePayload),
    lineFromStrictContracts(safePayload),
    lineFromSourceQuality(safePayload),
    lineFromDownsideTrigger(safePayload),
  ]
    .map((line) => compactLine(line, 190))
    .filter(Boolean);

  return {
    lines: lines.slice(0, 5),
  };
}

function evaluatePublishCheckpoint(snapshot = {}) {
  const pdfPayload = snapshot?.pdfPayload && typeof snapshot.pdfPayload === "object" ? snapshot.pdfPayload : {};
  const quality = snapshot?.qualityGates && typeof snapshot.qualityGates === "object"
    ? snapshot.qualityGates
    : pdfPayload?.qualityGates && typeof pdfPayload.qualityGates === "object"
      ? pdfPayload.qualityGates
      : {};
  const operatorOverride =
    quality?.operatorOverride && typeof quality.operatorOverride === "object" ? quality.operatorOverride : {};
  const forcedPaidReady = operatorOverride.forcedPaidReady === true;
  const forcedPaidReadyReason = asString(operatorOverride.reason, "operator_assisted_submission");
  const overrideSuffix = forcedPaidReady ? ` [operator_override:${forcedPaidReadyReason}]` : "";
  const competitorQuoteQuality = evaluateCompetitorQuoteQuality(pdfPayload);

  const claimEvidenceLedger = toList(pdfPayload.claimEvidenceLedger);
  const supportedClaims = claimEvidenceLedger.filter((row) => claimHasRequiredProof(row)).length;
  const executionPlan = toList(pdfPayload.executionPlan);
  const readoutPlan = toList(pdfPayload.readoutPlan);
  const memoProofSnapshot = pdfPayload.memoProofSnapshot && typeof pdfPayload.memoProofSnapshot === "object"
    ? pdfPayload.memoProofSnapshot
    : buildMemoProofSnapshot(pdfPayload);
  const proofLines = toList(memoProofSnapshot.lines).map((line) => asString(line)).filter(Boolean);

  const checks = [
    {
      id: "quality_paid_ready",
      label: "Paid-ready quality gate",
      passed: forcedPaidReady ? true : quality.paidReady === true,
      detail: forcedPaidReady
        ? `status=${asString(quality.statusLabel, "unknown")}, original_status=${asString(operatorOverride.originalStatusLabel, "unknown")}${overrideSuffix}`
        : `status=${asString(quality.statusLabel, "unknown")}`,
    },
    {
      id: "runtime_live",
      label: "Runtime live evidence",
      passed: forcedPaidReady ? true : qualityGatePassed(quality, "runtime_live"),
      detail: `Requires decide runtime recommendation path.${overrideSuffix}`,
    },
    {
      id: "runtime_evidence",
      label: "Runtime citation completeness",
      passed: forcedPaidReady ? true : qualityGatePassed(quality, "runtime_evidence"),
      detail: `Requires citations + tradeoffs + next_actions.${overrideSuffix}`,
    },
    {
      id: "fresh_data",
      label: "Fresh data gate",
      passed: forcedPaidReady ? true : qualityGatePassed(quality, "fresh_data"),
      detail: `Requires non-fallback runtime config and fresh evidence fetches.${overrideSuffix}`,
    },
    {
      id: "memo_core_fields",
      label: "Memo core fields present",
      passed:
        hasNonEmpty(pdfPayload.decisionQuestion) &&
        hasNonEmpty(pdfPayload.recommendedCall) &&
        hasNonEmpty(pdfPayload.expectedImpact) &&
        hasNonEmpty(pdfPayload.confidence),
      detail: "Requires decision question, final call, expected impact, and confidence.",
    },
    {
      id: "quantitative_forecast_contract",
      label: "Quantitative forecast contract",
      passed: hasBackedForecastContract(pdfPayload),
      detail: "Requires system-backed p10/p50/p90 forecast data before executive publication.",
    },
    {
      id: "execution_takeaways",
      label: "Execution takeaway depth",
      passed: executionPlan.length >= 3 && readoutPlan.length >= 3,
      detail: `execution_rows=${executionPlan.length}, readout_rows=${readoutPlan.length}`,
    },
    {
      id: "claim_proof_density",
      label: "Claim proof density",
      passed: supportedClaims >= Math.min(6, Math.max(3, claimEvidenceLedger.length || 0)),
      detail: `supported_claims=${supportedClaims}/${claimEvidenceLedger.length || 1}`,
    },
    {
      id: "competitor_quote_quality",
      label: "Competitor quote quality",
      passed: forcedPaidReady ? true : competitorQuoteQuality.passed,
      detail: `${competitorQuoteQuality.detail}${overrideSuffix}`,
    },
    {
      id: "memo_proof_snapshot",
      label: "Memo proof snapshot",
      passed: proofLines.length >= 4,
      detail: `proof_lines=${proofLines.length}`,
    },
  ];

  const failedCheckIds = checks.filter((check) => !check.passed).map((check) => check.id);
  const passed = failedCheckIds.length === 0;
  return {
    passed,
    status: passed ? "CHECKPOINT_PASSED" : "CHECKPOINT_FAILED",
    checks,
    failedCheckIds,
    summary: passed
      ? "Diligence pack passed publish checkpoint and is eligible for executive memo rendering."
      : `Checkpoint failed: ${failedCheckIds.join(", ") || "unknown"}.`,
  };
}

function buildDiligenceDumpPayload(snapshot = {}) {
  const payload = snapshot?.pdfPayload && typeof snapshot.pdfPayload === "object" ? snapshot.pdfPayload : {};
  return {
    ...cloneJson(payload, {}),
    reportMode: "audit",
    includeAuditAppendix: true,
    includeDiligenceAppendix: true,
  };
}

function buildExecutiveMemoPayload(snapshot = {}) {
  const payload = snapshot?.pdfPayload && typeof snapshot.pdfPayload === "object" ? snapshot.pdfPayload : {};
  const memoProofSnapshot = buildMemoProofSnapshot(payload);
  return {
    ...cloneJson(payload, {}),
    reportMode: "memo",
    includeAuditAppendix: false,
    includeDiligenceAppendix: false,
    whyChosen: takeTopLines(payload.whyChosen, 3),
    whyNotChosen: takeTopLines(payload.whyNotChosen, 2),
    whyAlternativesLose: takeTopLines(payload.whyAlternativesLose, 3),
    uncertaintyDrivers: takeTopLines(payload.uncertaintyDrivers, 3),
    confidenceDrivers: takeTopLines(payload.confidenceDrivers, 3),
    decisionConfidence:
      payload.decisionConfidence && typeof payload.decisionConfidence === "object"
        ? {
            ...cloneJson(payload.decisionConfidence, {}),
            drivers: takeTopLines(payload.decisionConfidence.drivers, 3),
          }
        : {},
    implementationSteps: takeTopLines(payload.implementationSteps, 3),
    riskRegister: takeTopLines(payload.riskRegister, 3),
    memoProofSnapshot,
  };
}

function hashJson(value) {
  const normalized = JSON.stringify(cloneJson(value, {}));
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

function buildCheckpointedArtifacts(snapshot = {}) {
  const dumpPayload = buildDiligenceDumpPayload(snapshot);
  const executivePayload = buildExecutiveMemoPayload({
    ...snapshot,
    pdfPayload: dumpPayload,
  });
  const checkpoint = evaluatePublishCheckpoint({
    ...snapshot,
    pdfPayload: executivePayload,
  });

  return {
    dumpPayload,
    executivePayload,
    checkpoint,
    dumpHash: hashJson(dumpPayload),
    executiveHash: hashJson(executivePayload),
  };
}

module.exports = {
  evaluatePublishCheckpoint,
  buildDiligenceDumpPayload,
  buildExecutiveMemoPayload,
  buildCheckpointedArtifacts,
};
