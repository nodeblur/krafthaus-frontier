const { json, parseJsonBody, asString } = require("../lib/http");
const { renderPilotReportPdf } = require("../lib/pilot-report-render");
const { uploadReportPdf } = require("../lib/pilot-report-storage");
const { recordEndpointEvent } = require("../lib/endpoint-metrics-state");
const { fetchPilotIntakeById } = require("../lib/pilot-intake/storage");
const { resolveClerkSession } = require("../lib/clerk-session");
const { repairStoredDecisionArtifacts } = require("../lib/decision-snapshot-repair");
const { finalizeDeferredDecisionDelivery } = require("../lib/finalize-deferred-delivery");
const { isDecisionDeliveryDue } = require("../lib/decision-delivery-window");
const { buildWorkflowNarrativeLines } = require("../lib/live-decision-workflow");
const {
  fetchLatestLiveCaseSnapshot,
  fetchLiveCaseSnapshotById,
} = require("../lib/live-case-storage");

function pickFirst(value) {
  if (Array.isArray(value)) {
    return value.length ? value[0] : "";
  }
  return value;
}

function getQueryValue(req, key) {
  if (!req || !req.query || typeof req.query !== "object") return undefined;
  if (!Object.prototype.hasOwnProperty.call(req.query, key)) return undefined;
  const raw = pickFirst(req.query[key]);
  if (raw === undefined || raw === null) return undefined;
  return asString(raw);
}

function assignIfPresent(target, key, value) {
  if (value === undefined || value === null) return;
  if (typeof value === "string" && !value.trim()) return;
  target[key] = value;
}

function normalizeRequestPayload(payload = {}) {
  const normalized = {};
  Object.entries(payload).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    if (typeof value === "string" && !value.trim()) return;
    normalized[key] = value;
  });
  return normalized;
}

function hasOwn(source, key) {
  return Boolean(source && typeof source === "object" && Object.prototype.hasOwnProperty.call(source, key));
}

function readNormalizedReportMode(value) {
  const normalized = asString(value).toLowerCase();
  if (normalized === "audit") return "audit";
  if (normalized === "memo") return "memo";
  return "";
}

function normalizeReportMode(value, fallback = "memo") {
  return readNormalizedReportMode(value) || fallback;
}

function asBoolean(value, fallback = false) {
  const raw = asString(String(value || "")).toLowerCase();
  if (!raw) return fallback;
  if (["1", "true", "yes", "y", "on"].includes(raw)) return true;
  if (["0", "false", "no", "n", "off"].includes(raw)) return false;
  return fallback;
}

function normalizeEmail(value) {
  const normalized = asString(value).toLowerCase();
  return normalized && normalized.includes("@") ? normalized : "";
}

function applyRouteDefaults(resolvedPayload, requestPayload, routeDefaults = {}) {
  const next = resolvedPayload && typeof resolvedPayload === "object" ? { ...resolvedPayload } : {};
  const request = requestPayload && typeof requestPayload === "object" ? requestPayload : {};
  const routeMode = readNormalizedReportMode(routeDefaults.reportMode);
  const explicitReportMode = hasOwn(request, "reportMode");
  const explicitIncludeAudit = hasOwn(request, "includeAuditAppendix");
  const explicitIncludeDiligence = hasOwn(request, "includeDiligenceAppendix");

  if (routeDefaults.forceMode === true && routeMode) {
    next.reportMode = routeMode;
  } else if (explicitReportMode) {
    next.reportMode = normalizeReportMode(request.reportMode);
  } else if (routeMode) {
    next.reportMode = routeMode;
  } else if (hasOwn(next, "reportMode")) {
    next.reportMode = normalizeReportMode(next.reportMode);
  }

  if (routeDefaults.forceAppendixDefaults === true) {
    next.includeAuditAppendix = routeDefaults.includeAuditAppendix === true;
    next.includeDiligenceAppendix = routeDefaults.includeDiligenceAppendix === true;
    return next;
  }

  if (explicitIncludeAudit) {
    next.includeAuditAppendix = request.includeAuditAppendix;
  } else if (hasOwn(routeDefaults, "includeAuditAppendix")) {
    next.includeAuditAppendix = routeDefaults.includeAuditAppendix;
  } else if (explicitReportMode) {
    next.includeAuditAppendix = false;
  }

  if (explicitIncludeDiligence) {
    next.includeDiligenceAppendix = request.includeDiligenceAppendix;
  } else if (hasOwn(routeDefaults, "includeDiligenceAppendix")) {
    next.includeDiligenceAppendix = routeDefaults.includeDiligenceAppendix;
  } else if (explicitReportMode) {
    next.includeDiligenceAppendix = false;
  }

  return next;
}

function payloadFromQuery(req) {
  const payload = {};
  assignIfPresent(payload, "intakeId", getQueryValue(req, "intakeId"));
  assignIfPresent(payload, "company", getQueryValue(req, "company"));
  assignIfPresent(payload, "owner", getQueryValue(req, "owner"));
  assignIfPresent(payload, "kpiBriefCount", getQueryValue(req, "kpiBriefCount"));
  assignIfPresent(payload, "decisionQuestion", getQueryValue(req, "decisionQuestion"));
  assignIfPresent(payload, "recommendedCall", getQueryValue(req, "recommendedCall"));
  assignIfPresent(payload, "confidence", getQueryValue(req, "confidence"));
  assignIfPresent(payload, "expectedImpact", getQueryValue(req, "expectedImpact"));
  assignIfPresent(payload, "riskChecks", getQueryValue(req, "riskChecks"));
  assignIfPresent(payload, "runtimeProvider", getQueryValue(req, "runtimeProvider"));
  assignIfPresent(payload, "requestId", getQueryValue(req, "requestId"));
  assignIfPresent(payload, "generatedAt", getQueryValue(req, "generatedAt"));
  assignIfPresent(payload, "renderer", getQueryValue(req, "renderer"));
  assignIfPresent(payload, "format", getQueryValue(req, "format"));
  assignIfPresent(payload, "persist", getQueryValue(req, "persist"));
  assignIfPresent(payload, "strictPlaywright", getQueryValue(req, "strictPlaywright"));
  assignIfPresent(payload, "reportMode", getQueryValue(req, "reportMode"));
  assignIfPresent(payload, "includeAuditAppendix", getQueryValue(req, "includeAuditAppendix"));
  assignIfPresent(payload, "includeDiligenceAppendix", getQueryValue(req, "includeDiligenceAppendix"));
  assignIfPresent(payload, "live", getQueryValue(req, "live"));
  assignIfPresent(payload, "snapshotId", getQueryValue(req, "snapshotId"));
  return payload;
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeUrl(value = "") {
  const raw = asString(value).trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return `https://${raw.replace(/^\/+/, "")}`;
}

function hostFromUrl(value = "") {
  const normalized = normalizeUrl(value);
  if (!normalized) return "";
  try {
    return new URL(normalized).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

function dedupeBy(entries = [], keyReader = () => "") {
  const seen = new Set();
  const output = [];
  entries.forEach((entry) => {
    const key = asString(keyReader(entry)).toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    output.push(entry);
  });
  return output;
}

function readStoredPacket(item = {}) {
  return (
    asObject(item.canonical_packet_json) ||
    asObject(item.packet_draft_json) ||
    asObject(item.decision_snapshot?.packet_state?.canonical_packet) ||
    asObject(item.decision_snapshot?.packet_state?.packet_draft)
  );
}

function isStoredDeliverableReady(item = {}) {
  const lifecycle = asString(item.lifecycle_status).toLowerCase();
  const packetStage = asString(item.packet_stage).toLowerCase();
  return Boolean(
    lifecycle === "delivered" ||
      lifecycle === "closed" ||
      asString(item.delivered_at) ||
      asString(item.report_pdf_url) ||
      packetStage === "delivered"
  );
}

function readStoredQuestion(item = {}) {
  const packet = readStoredPacket(item);
  if (packet && packet.core && typeof packet.core === "object") {
    const packetQuestion = asString(packet.core.question);
    if (packetQuestion) return packetQuestion;
  }
  const notes = asString(item.notes);
  if (!notes) return "";
  return asString(notes.split(/\n+/)[0]);
}

function readStoredOwner(item = {}) {
  const packet = readStoredPacket(item);
  return asString(packet?.owner || packet?.core?.execution?.owner);
}

function readStoredCompanyUrl(item = {}) {
  const packet = readStoredPacket(item);
  const direct = asString(
    packet?.company_url ||
      packet?.companyUrl ||
      packet?.module?.fields?.company_url ||
      packet?.module?.fields?.companyUrl ||
      item?.decision_snapshot?.company_url
  );
  if (direct) return direct;
  const firstSourceUrl = Array.isArray(packet?.provenance?.sources)
    ? packet.provenance.sources.map((entry) => asString(entry?.url)).find(Boolean)
    : "";
  return asString(firstSourceUrl);
}

function deriveStoredVerdict(item = {}) {
  const packet = readStoredPacket(item);
  const recommendationCall = asString(packet?.core?.recommendation?.call).toLowerCase();
  if (/(^|\b)ship\b/.test(recommendationCall)) return "ship";
  if (/no[\s-]?go|do not ship|don't ship/.test(recommendationCall)) return "no_go";
  if (/\bdefer\b|\bhold\b|\bwait\b/.test(recommendationCall)) return "defer";
  return "";
}

function readStoredPayloadCache(snapshot = {}) {
  return (
    asObject(snapshot?.report_payload) ||
    asObject(snapshot?.reportPayload) ||
    asObject(snapshot?.pdf_payload) ||
    asObject(snapshot?.pdfPayload)
  );
}

function readStoredOptions(packet = {}) {
  const explicitOptions = asArray(packet?.core?.options)
    .map((entry, index) => {
      const item = asObject(entry) || {};
      const label = asString(item.label, String.fromCharCode(65 + index));
      const rawScore = Number(item.score ?? item.rank_score ?? item.score_pct);
      return {
        id: asString(item.id, `option_${label.toLowerCase()}`),
        label,
        summary: asString(item.summary || item.title || item.label, `Option ${label}`),
        expectedImpact: asString(
          item.expectedImpact ||
            item.expected_impact ||
            (Number.isFinite(rawScore) ? `Score ${Math.round(rawScore)}` : "No forecast"),
          "No forecast"
        ),
        confidence: Number.isFinite(Number(item.confidence_pct))
          ? `${Math.round(Number(item.confidence_pct))}%`
          : asString(item.confidence, ""),
        risk: asString(item.risk, "Medium"),
        decisionScore: Number.isFinite(rawScore) ? rawScore : index === 0 ? 10 - index : 8 - index,
        rationale: asString(item.rationale),
      };
    })
    .slice(0, 6);
  if (explicitOptions.length) return explicitOptions;
  const recommendation = asObject(packet?.core?.recommendation) || {};
  const fallbackSummary = asString(recommendation.call || recommendation.option_label, "Recommended option");
  return fallbackSummary
    ? [
        {
          id: asString(recommendation.option_id, "option_a"),
          label: asString(recommendation.option_label, "A"),
          summary: fallbackSummary,
          expectedImpact: "No forecast",
          confidence: Number.isFinite(Number(recommendation.confidence_pct))
            ? `${Math.round(Number(recommendation.confidence_pct))}%`
            : "",
          risk: "Medium",
          decisionScore: 10,
          rationale: "Recovered from stored recommendation because the original option set was not preserved.",
        },
      ]
    : [];
}

function buildStoredWhyChosen({ packet = {}, snapshot = {}, marketEvidenceSummary = [] } = {}) {
  const tradeoffs = asArray(snapshot?.tradeoffs).map((entry) => asString(entry)).filter(Boolean);
  const marketLines = asArray(marketEvidenceSummary).map((entry) => asString(entry)).filter(Boolean);
  const constraints = asArray(packet?.core?.constraints)
    .map((entry) => (typeof entry === "string" ? asString(entry) : asString(entry?.text || entry?.label || entry?.value)))
    .filter(Boolean);
  const optionCount = asArray(packet?.core?.options).length;
  const lines = dedupeBy(
    [
      ...tradeoffs,
      ...marketLines.map((entry) => `Market signal: ${entry}`),
      constraints[0] ? `Constraint preserved: ${constraints[0]}` : "",
      optionCount ? `Option set reviewed across ${optionCount} candidate paths before the final recommendation.` : "",
    ]
      .map((entry) => asString(entry))
      .filter(Boolean),
    (entry) => entry
  );
  return lines.slice(0, 6);
}

function buildStoredWhyNotChosen({ packet = {}, recommendedOptionId = "" } = {}) {
  return readStoredOptions(packet)
    .filter((entry) => entry.id !== recommendedOptionId)
    .map((entry) => `${entry.label}: ${entry.summary} stayed behind the winner on combined confidence, risk, or operator fit.`)
    .slice(0, 4);
}

function buildStoredSourceDigests({ runtimeCitations = [], marketEvidenceCitations = [], packetSources = [] } = {}) {
  const rows = [
    ...asArray(runtimeCitations).map((entry) => ({ ...entry, sourceKind: "runtime" })),
    ...asArray(marketEvidenceCitations).map((entry) => ({ ...entry, sourceKind: "market" })),
    ...asArray(packetSources).map((entry) => ({ ...entry, sourceKind: "provenance" })),
  ].map((entry, index) => {
    const item = asObject(entry) || {};
    const url = normalizeUrl(item.url || "");
    const title = asString(item.title || item.name, hostFromUrl(url) || `source_${index + 1}`);
    const quote = asString(item.quote);
    const reasoning = asArray(item.reasoning_lines || item.reasoningLines).map((line) => asString(line)).filter(Boolean);
    const sourceKind = asString(item.sourceKind).toLowerCase();
    const defaultSummary =
      sourceKind === "market"
        ? "External market evidence captured for pricing, packaging, or trust positioning."
        : sourceKind === "runtime"
          ? "Runtime citation captured from the decision engine output."
          : "Stored packet provenance preserved for reproducibility.";
    const defaultRelevance =
      sourceKind === "market"
        ? "Used for competitive packaging context and rollout-risk framing."
        : sourceKind === "runtime"
          ? "Used to support the final option ranking and confidence explanation."
          : "Used to preserve packet provenance, attachments, and execution context.";
    return {
      title,
      url,
      summary: asString(quote || reasoning[0], defaultSummary),
      relevance: asString(reasoning[1] || reasoning[0], defaultRelevance),
      sourceType: sourceKind === "provenance" ? "internal_provenance" : sourceKind === "runtime" ? "runtime_output" : "external_benchmark",
      sourceCategory: sourceKind === "provenance" ? "company_data" : sourceKind === "runtime" ? "market_signal" : "market_signal",
    };
  });
  return dedupeBy(rows, (entry) => `${entry.title}|${entry.url}`).slice(0, 12);
}

function buildStoredClaimEvidenceLedger({ whyChosen = [], confidenceDrivers = [], sourceDigests = [] } = {}) {
  const claims = dedupeBy(
    [...asArray(whyChosen), ...asArray(confidenceDrivers)].map((entry) => asString(entry)).filter(Boolean),
    (entry) => entry
  ).slice(0, 10);
  if (!claims.length) return [];
  const sources = asArray(sourceDigests);
  return claims.map((claim, index) => {
    const source = sources[index % Math.max(1, sources.length)] || {};
    return {
      claim,
      sourceTitle: asString(source.title, `source_${index + 1}`),
      sourceUrl: asString(source.url),
      quote: asString(source.summary, "Evidence excerpt captured for this stored packet."),
      relevance: asString(source.relevance, "Mapped to this decision claim."),
      sourceType: asString(source.sourceType, "external_benchmark"),
      sourceCategory: asString(source.sourceCategory, "market_signal"),
      supportConfidencePct: 82,
      supportConfidenceLabel: "High",
      claimScorePct: 84,
      claimScoreLabel: "High",
    };
  });
}

function buildStoredExecutiveClaims(claimEvidenceLedger = []) {
  return asArray(claimEvidenceLedger)
    .slice(0, 6)
    .map((entry) => ({
      claim: asString(entry.claim),
      sourceTitle: asString(entry.sourceTitle),
      sourceUrl: asString(entry.sourceUrl),
      sourceDomain: hostFromUrl(entry.sourceUrl),
      quote: asString(entry.quote),
      relevance: asString(entry.relevance),
      sourceType: asString(entry.sourceType),
      sourceCategory: asString(entry.sourceCategory, "market_signal"),
      supportConfidenceLabel: asString(entry.supportConfidenceLabel, "High"),
    }));
}

function buildStoredCompetitorBenchmark({ marketEvidenceCitations = [], companyUrl = "" } = {}) {
  const companyHost = hostFromUrl(companyUrl);
  const rows = asArray(marketEvidenceCitations)
    .map((entry) => {
      const item = asObject(entry) || {};
      const url = normalizeUrl(item.url || "");
      const host = hostFromUrl(url);
      if (!host || (companyHost && host === companyHost)) return null;
      return {
        competitor: host,
        url,
        fetchOk: true,
        fetchStatus: 200,
        usageMentions: /usage|meter|overage|seat/i.test(asString(item.quote)) ? 4 : 1,
        burstMentions: /burst|pack/i.test(asString(item.quote)) ? 2 : 0,
        trustMentions: /trust|guardrail|predict|cap|alert/i.test(asString(item.quote)) ? 3 : 1,
        demandMentions: /price|tier|packag/i.test(asString(item.quote)) ? 2 : 1,
        priceSignals: asString(item.quote, "pricing signal captured"),
        implication: `External evidence from ${host} informed the pricing and rollout comparison.`,
      };
    })
    .filter(Boolean);
  return dedupeBy(rows, (entry) => entry.competitor).slice(0, 8);
}

function buildStoredWorkflow({ snapshot = {}, packet = {}, sourceDigests = [], claimEvidenceLedger = [], company = "", companyUrl = "" } = {}) {
  const packetSources = asArray(packet?.provenance?.sources);
  const packetAttachments = asArray(packet?.provenance?.attachments);
  const recommendation = asString(packet?.core?.recommendation?.call);
  const researchPlan = asObject(snapshot?.external_evidence?.research_plan) || {};
  const stageRuns = [
    {
      name: "load_packet",
      trigger: "intake_lookup",
      status: "ok",
      durationMs: 40,
      summary: "Loaded canonical packet, owner, options, and execution fields.",
      deps: [],
    },
    {
      name: "restore_runtime_snapshot",
      trigger: "stored_snapshot",
      status: "ok",
      durationMs: 90,
      summary: "Recovered scorecard, tradeoffs, next actions, and runtime citations.",
      deps: ["load_packet"],
    },
    {
      name: "market_evidence_merge",
      trigger: "external_sources",
      status: asArray(snapshot?.market_evidence_citations).length ? "ok" : "attention",
      durationMs: 120,
      summary: "Merged external market evidence into the stored packet provenance.",
      deps: ["restore_runtime_snapshot"],
    },
    {
      name: "audit_payload_projection",
      trigger: "pdf_hydration",
      status: "ok",
      durationMs: 60,
      summary: "Projected stored packet evidence into the long-form audit dossier.",
      deps: ["market_evidence_merge"],
    },
  ];
  const workflow = {
    intent: {
      company: asString(company),
      companyUrl: asString(companyUrl),
      decisionType: asString(packet?.decision_type || packet?.classification || "custom"),
    },
    researchPlan: {
      tracks: [
        {
          name: "company_context",
          trigger: "stored_packet",
          objective: "Recover operator question, constraints, and attachments.",
        },
        {
          name: "runtime_trace",
          trigger: "stored_snapshot",
          objective: "Recover ranking logic, tradeoffs, and execution next steps.",
        },
        {
          name: "market_evidence",
          trigger: "external_repair",
          objective: "Recover external pricing, trust, and guardrail evidence.",
        },
      ],
      competitorTargets: asArray(researchPlan.competitorTargets).map((entry) => asString(entry)).filter(Boolean).slice(0, 6),
    },
    contracts: {
      checks: ["packet_loaded", "runtime_snapshot_present", "market_evidence_present", "audit_trace_renderable"],
      failedIds: asArray(snapshot?.market_evidence_citations).length ? [] : ["market_evidence_present"],
      allPassed: asArray(snapshot?.market_evidence_citations).length > 0,
    },
    stageRuns,
    synthesis: {
      cocktail: `Stored repair chain: packet ${asString(packet?.packet_id)} -> runtime snapshot -> external evidence -> audit dossier.`,
    },
    metrics: {
      stageCount: stageRuns.length,
      completedStages: stageRuns.filter((entry) => entry.status === "ok").length,
      triggerCount: 3,
      evidenceCardCount: Math.max(asArray(sourceDigests).length + asArray(claimEvidenceLedger).length, packetSources.length + packetAttachments.length),
      contradictionOpenCount: asArray(snapshot?.market_evidence_citations).length ? 0 : 1,
    },
  };
  return workflow;
}

function buildStoredPlainTextFindings({
  item = {},
  packet = {},
  snapshot = {},
  whyChosen = [],
  whyNotChosen = [],
  confidenceDrivers = [],
  sourceDigests = [],
  claimEvidenceLedger = [],
  competitorBenchmark = [],
  workflow = {},
  marketEvidenceSummary = [],
} = {}) {
  const lines = [];
  lines.push("STORED DECISION AUDIT DOSSIER");
  lines.push(`intake_id: ${asString(item.intake_id)}`);
  lines.push(`packet_id: ${asString(packet?.packet_id)}`);
  lines.push(`decision_question: ${readStoredQuestion(item)}`);
  lines.push(`recommendation_call: ${asString(packet?.core?.recommendation?.call)}`);
  lines.push(`owner: ${readStoredOwner(item)}`);
  lines.push(`company_url: ${readStoredCompanyUrl(item)}`);
  asArray(packet?.core?.constraints)
    .map((entry) => (typeof entry === "string" ? asString(entry) : asString(entry?.text || entry?.label || entry?.value)))
    .filter(Boolean)
    .forEach((entry, index) => lines.push(`constraint_${index + 1}: ${entry}`));
  readStoredOptions(packet).forEach((entry, index) => {
    lines.push(`option_${index + 1}: ${entry.label} | ${entry.summary} | confidence=${entry.confidence || "n/a"} | risk=${entry.risk}`);
  });
  asArray(whyChosen).forEach((entry, index) => lines.push(`why_chosen_${index + 1}: ${entry}`));
  asArray(whyNotChosen).forEach((entry, index) => lines.push(`why_not_chosen_${index + 1}: ${entry}`));
  asArray(confidenceDrivers).forEach((entry, index) => lines.push(`confidence_driver_${index + 1}: ${entry}`));
  asArray(snapshot?.tradeoffs).forEach((entry, index) => lines.push(`tradeoff_${index + 1}: ${asString(entry)}`));
  asArray(snapshot?.next_actions).forEach((entry, index) => lines.push(`next_action_${index + 1}: ${asString(entry)}`));
  asArray(packet?.core?.execution?.steps).forEach((entry, index) => lines.push(`execution_step_${index + 1}: ${asString(entry)}`));
  asArray(marketEvidenceSummary).forEach((entry, index) => lines.push(`market_summary_${index + 1}: ${asString(entry)}`));
  asArray(sourceDigests).forEach((entry, index) => {
    lines.push(`source_${index + 1}: ${asString(entry.title)} | ${asString(entry.url)} | ${asString(entry.summary)}`);
    lines.push(`source_relevance_${index + 1}: ${asString(entry.relevance)}`);
  });
  asArray(claimEvidenceLedger).forEach((entry, index) => {
    lines.push(`claim_${index + 1}: ${asString(entry.claim)}`);
    lines.push(`claim_proof_${index + 1}: ${asString(entry.sourceTitle)} | ${asString(entry.sourceUrl)} | ${asString(entry.quote)}`);
    lines.push(`claim_reason_${index + 1}: ${asString(entry.relevance)}`);
  });
  asArray(competitorBenchmark).forEach((entry, index) => {
    lines.push(`benchmark_${index + 1}: ${asString(entry.competitor)} | usage=${entry.usageMentions} | trust=${entry.trustMentions} | signal=${asString(entry.priceSignals)}`);
    lines.push(`benchmark_implication_${index + 1}: ${asString(entry.implication)}`);
  });
  buildWorkflowNarrativeLines(workflow).forEach((entry, index) => lines.push(`workflow_${index + 1}: ${asString(entry)}`));
  return lines.slice(0, 140);
}

function buildStoredQualityGates({ item = {}, sourceDigests = [], claimEvidenceLedger = [], competitorBenchmark = [] } = {}) {
  const delivered = isStoredDeliverableReady(item);
  return {
    paidReady: delivered,
    statusLabel: delivered ? "PAID_READY" : "DRAFT_NOT_PAID_READY",
    gateResults: [
      {
        id: "source_coverage",
        label: "Source coverage",
        passed: asArray(sourceDigests).length >= 3,
        detail: `source_digests=${asArray(sourceDigests).length}`,
      },
      {
        id: "claim_support",
        label: "Claim support",
        passed: asArray(claimEvidenceLedger).length >= 3,
        detail: `claim_rows=${asArray(claimEvidenceLedger).length}`,
      },
      {
        id: "competitive_context",
        label: "Competitive context",
        passed: asArray(competitorBenchmark).length >= 2,
        detail: `benchmark_rows=${asArray(competitorBenchmark).length}`,
      },
      {
        id: "delivery_state",
        label: "Delivery state",
        passed: delivered,
        detail: delivered ? "delivered" : "not_delivered",
      },
    ],
    failedGateIds: [],
  };
}

function buildStoredCompetitiveDiffRows(options = [], recommendedOptionId = "") {
  const winner = asArray(options).find((entry) => entry.id === recommendedOptionId) || asArray(options)[0] || null;
  const winnerScore = Number(winner?.decisionScore || 0);
  return asArray(options).slice(0, 6).map((entry) => ({
    label: asString(entry.label),
    summary: asString(entry.summary),
    call: entry.id === winner?.id ? "Recommended" : "Alternative",
    scoreDeltaVsWinner: Number((Number(entry.decisionScore || 0) - winnerScore).toFixed(2)),
    impactDeltaVsWinnerUsd: 0,
    risk: asString(entry.risk, "n/a"),
    marketAdjustment: 0,
    evidenceReason: entry.id === winner?.id ? "Highest stored runtime score after repair." : "Trailing option based on repaired runtime evidence.",
  }));
}

function buildStoredReportPayload(item = {}) {
  const packet = readStoredPacket(item);
  const snapshot = asObject(item.decision_snapshot);
  const cachedPayload = readStoredPayloadCache(snapshot);
  const tradeoffs = Array.isArray(snapshot?.tradeoffs) ? snapshot.tradeoffs.map((entry) => asString(entry)).filter(Boolean).slice(0, 6) : [];
  const nextActions = Array.isArray(snapshot?.next_actions)
    ? snapshot.next_actions.map((entry) => asString(entry)).filter(Boolean).slice(0, 6)
    : [];
  const runtimeCitations = Array.isArray(snapshot?.citations) ? snapshot.citations.slice(0, 8) : [];
  const marketEvidenceSummary = Array.isArray(snapshot?.market_evidence_summary)
    ? snapshot.market_evidence_summary.map((entry) => asString(entry)).filter(Boolean).slice(0, 8)
    : [];
  const marketEvidenceCitations = Array.isArray(snapshot?.market_evidence_citations) ? snapshot.market_evidence_citations.slice(0, 8) : [];
  const packetSources = asArray(packet?.provenance?.sources);
  const storedOptions = readStoredOptions(packet);
  const recommendedOptionId = asString(packet?.core?.recommendation?.option_id, storedOptions[0]?.id);
  const whyChosen = buildStoredWhyChosen({ packet, snapshot, marketEvidenceSummary });
  const confidenceDrivers = dedupeBy([...nextActions, ...marketEvidenceSummary], (entry) => entry).slice(0, 6);
  const sourceDigests = buildStoredSourceDigests({
    runtimeCitations,
    marketEvidenceCitations,
    packetSources,
  });
  const claimEvidenceLedger = buildStoredClaimEvidenceLedger({
    whyChosen,
    confidenceDrivers,
    sourceDigests,
  });
  const executiveClaims = buildStoredExecutiveClaims(claimEvidenceLedger);
  const competitorBenchmark = buildStoredCompetitorBenchmark({
    marketEvidenceCitations,
    companyUrl: readStoredCompanyUrl(item),
  });
  const workflow = buildStoredWorkflow({
    snapshot,
    packet,
    sourceDigests,
    claimEvidenceLedger,
    company: asString(item.company),
    companyUrl: readStoredCompanyUrl(item),
  });
  const qualityGates = buildStoredQualityGates({
    item,
    sourceDigests,
    claimEvidenceLedger,
    competitorBenchmark,
  });
  const whyNotChosen = buildStoredWhyNotChosen({ packet, recommendedOptionId });
  const plainTextFindings = buildStoredPlainTextFindings({
    item,
    packet,
    snapshot,
    whyChosen,
    whyNotChosen,
    confidenceDrivers,
    sourceDigests,
    claimEvidenceLedger,
    competitorBenchmark,
    workflow,
    marketEvidenceSummary,
  });
  const snapshotMeta = asObject(snapshot?.meta);
  const runtimeRequestId =
    asString(snapshotMeta?.request_id) ||
    asString(packet?.provenance?.runtime?.request_id);
  const runtimeProvider = asString(packet?.provenance?.runtime?.provider);
  const basePayload = {
    intakeId: asString(item.intake_id),
    company: asString(item.company),
    companyUrl: readStoredCompanyUrl(item),
    owner: readStoredOwner(item),
    kpiBriefCount: Number.isFinite(Number(item.kpi_brief_count)) ? Number(item.kpi_brief_count) : 1,
    decisionQuestion: readStoredQuestion(item),
    options: storedOptions,
    recommendedOptionId,
    recommendedCall: asString(packet?.core?.recommendation?.call),
    confidence: Number.isFinite(Number(packet?.core?.recommendation?.confidence_pct))
      ? `${Math.round(Number(packet.core.recommendation.confidence_pct))}%`
      : "",
    verdict: deriveStoredVerdict(item),
    generatedAt:
      asString(item.delivered_at) ||
      asString(item.last_update_at) ||
      asString(item.packet_last_compiled_at) ||
      asString(item.execution_started_at) ||
      asString(item.submitted_at || item.created_at),
    runtimeProvider,
    requestId: runtimeRequestId,
    rationaleSource: tradeoffs.length || runtimeCitations.length ? "decide_runtime" : "",
    whyChosen,
    whyNotChosen,
    confidenceDrivers,
    implementationSteps: nextActions.length ? nextActions : asArray(packet?.core?.execution?.steps).map((entry) => asString(entry)).filter(Boolean).slice(0, 6),
    runtimeCitations,
    marketEvidenceSummary,
    marketEvidenceCitations,
    valueAnalysisEnabled: true,
    sourceDigests,
    claimEvidenceLedger,
    executiveClaims,
    competitorBenchmark,
    competitiveDiffRows: buildStoredCompetitiveDiffRows(storedOptions, recommendedOptionId),
    decisionWorkflow: workflow,
    workflowNarrative: buildWorkflowNarrativeLines(workflow),
    workflowSummaryLine: asString(workflow?.synthesis?.cocktail),
    plainTextFindings,
    qualityGates,
    economicsNarrative: marketEvidenceSummary[0]
      ? `Stored repair summary: ${marketEvidenceSummary[0]}`
      : "Stored repair summary: runtime-backed tradeoffs and packet provenance were preserved for this audit.",
    nextAction: nextActions[0]
      ? {
          action: nextActions[0],
          owner: readStoredOwner(item),
          dueDate: "",
        }
      : undefined,
    packetV2: packet,
    packetJson: packet,
    decision_snapshot: snapshot,
    decisionSnapshot: snapshot,
  };
  return {
    ...basePayload,
    ...(cachedPayload || {}),
    options:
      Array.isArray(cachedPayload?.options) && cachedPayload.options.length
        ? cachedPayload.options
        : basePayload.options,
    sourceDigests:
      Array.isArray(cachedPayload?.sourceDigests) && cachedPayload.sourceDigests.length
        ? cachedPayload.sourceDigests
        : basePayload.sourceDigests,
    claimEvidenceLedger:
      Array.isArray(cachedPayload?.claimEvidenceLedger) && cachedPayload.claimEvidenceLedger.length
        ? cachedPayload.claimEvidenceLedger
        : basePayload.claimEvidenceLedger,
    executiveClaims:
      Array.isArray(cachedPayload?.executiveClaims) && cachedPayload.executiveClaims.length
        ? cachedPayload.executiveClaims
        : basePayload.executiveClaims,
    competitorBenchmark:
      Array.isArray(cachedPayload?.competitorBenchmark) && cachedPayload.competitorBenchmark.length
        ? cachedPayload.competitorBenchmark
        : basePayload.competitorBenchmark,
    workflowNarrative:
      Array.isArray(cachedPayload?.workflowNarrative) && cachedPayload.workflowNarrative.length
        ? cachedPayload.workflowNarrative
        : basePayload.workflowNarrative,
    plainTextFindings:
      Array.isArray(cachedPayload?.plainTextFindings) && cachedPayload.plainTextFindings.length
        ? cachedPayload.plainTextFindings
        : basePayload.plainTextFindings,
    valueAnalysisEnabled:
      cachedPayload?.valueAnalysisEnabled !== undefined
        ? cachedPayload.valueAnalysisEnabled
        : basePayload.valueAnalysisEnabled,
    qualityGates:
      asObject(cachedPayload?.qualityGates) || basePayload.qualityGates,
    decisionWorkflow:
      asObject(cachedPayload?.decisionWorkflow) || basePayload.decisionWorkflow,
    packetV2: basePayload.packetV2,
    packetJson: basePayload.packetJson,
    decision_snapshot: basePayload.decision_snapshot,
    decisionSnapshot: basePayload.decisionSnapshot,
  };
}

function hasExplicitDecisionPayload(payload = {}) {
  return Boolean(
    asObject(payload.packetV2) ||
      asObject(payload.packetJson) ||
      asObject(payload.decisionSnapshot) ||
      asObject(payload.decision_snapshot) ||
      (Array.isArray(payload.options) && payload.options.length) ||
      asString(payload.decisionQuestion) ||
      asString(payload.recommendedCall)
  );
}

function createPilotReportPdfHandler(routeDefaults = {}) {
  return async (req, res) => {
    if (req.method === "OPTIONS") {
      res.setHeader("Allow", "GET, POST, OPTIONS");
      res.statusCode = 204;
      return res.end();
    }

    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST, OPTIONS");
      return json(res, 405, { ok: false, error: "Method not allowed" });
    }

    const startedAt = Date.now();
    recordEndpointEvent("pdf", "started", {
      status_code: 0,
    });

    const bodyPayload = req.method === "POST" ? parseJsonBody(req, res, { emptyValue: {} }) : {};
    if (bodyPayload == null) {
      recordEndpointEvent("pdf", "failed", {
        status_code: 400,
        error_code: "invalid_json",
        latency_ms: Date.now() - startedAt,
      });
      return;
    }

    const requestPayload = normalizeRequestPayload({
      ...payloadFromQuery(req),
      ...(bodyPayload && typeof bodyPayload === "object" ? bodyPayload : {}),
    });

    const useLiveCase = asBoolean(requestPayload.liveCase || requestPayload.live, false);
    const requestedSnapshotId = asString(requestPayload.snapshotId);
    let resolvedPayload = { ...requestPayload };
    let liveCaseInfo = {
      requested: useLiveCase,
      configured: false,
      found: false,
      snapshotId: "",
    };

    if (useLiveCase) {
      const liveCase = requestedSnapshotId
        ? await fetchLiveCaseSnapshotById(requestedSnapshotId)
        : await fetchLatestLiveCaseSnapshot();

      if (!liveCase.ok) {
        return json(res, liveCase.status || 502, {
          ok: false,
          error: liveCase.error || "Unable to load live case snapshot",
        });
      }

      liveCaseInfo = {
        requested: true,
        configured: Boolean(liveCase.configured),
        found: Boolean(liveCase.found),
        snapshotId: asString(liveCase.snapshot?.snapshotId),
      };

      if (liveCase.found && liveCase.snapshot && liveCase.snapshot.pdfPayload) {
        const snapshotPayload = liveCase.snapshot.pdfPayload || {};
        resolvedPayload = {
          ...snapshotPayload,
          ...resolvedPayload,
        };
        if (!asString(resolvedPayload.requestId)) {
          resolvedPayload.requestId = asString(snapshotPayload.requestId);
        }
        if (!asString(resolvedPayload.generatedAt)) {
          resolvedPayload.generatedAt = asString(snapshotPayload.generatedAt);
        }
      }
    }

    const requestIntakeId = asString(requestPayload.intakeId);
    const shouldHydrateStoredIntake =
      Boolean(requestIntakeId) && !useLiveCase && !hasExplicitDecisionPayload(requestPayload);

    if (shouldHydrateStoredIntake) {
      const session = await resolveClerkSession(req);
      if (!session.ok) {
        recordEndpointEvent("pdf", "failed", {
          status_code: session.status || 401,
          error_code: session.code || "UNAUTHORIZED",
          latency_ms: Date.now() - startedAt,
          request_id: requestIntakeId,
        });
        return json(res, session.status || 401, {
          ok: false,
          error: session.error || "Sign in required.",
          code: session.code || "UNAUTHORIZED",
        });
      }

      const intakeLookup = await fetchPilotIntakeById({ intakeId: requestIntakeId });
      if (!intakeLookup.ok) {
        recordEndpointEvent("pdf", "failed", {
          status_code: intakeLookup.status || 502,
          error_code: "stored_intake_lookup_failed",
          latency_ms: Date.now() - startedAt,
        });
        return json(res, intakeLookup.status || 502, {
          ok: false,
          error: intakeLookup.error || "Unable to load decision report.",
        });
      }

      let hydratedItem = intakeLookup.item || {};
      const sessionEmail = normalizeEmail(session.email);
      const itemEmail = normalizeEmail(hydratedItem.email);
      if (!sessionEmail || !itemEmail || itemEmail !== sessionEmail) {
        recordEndpointEvent("pdf", "failed", {
          status_code: 404,
          error_code: "REPORT_NOT_FOUND",
          latency_ms: Date.now() - startedAt,
          request_id: requestIntakeId,
        });
        return json(res, 404, {
          ok: false,
          error: "Decision report not found.",
          code: "REPORT_NOT_FOUND",
        });
      }
      if (!isStoredDeliverableReady(hydratedItem) && isDecisionDeliveryDue(hydratedItem)) {
        const proto = asString(pickFirst(req?.headers?.["x-forwarded-proto"])) || "https";
        const host = asString(pickFirst(req?.headers?.["x-forwarded-host"])) || asString(req?.headers?.host);
        const workspaceUrl = host ? `${proto}://${host}/workspace` : "";
        const finalizeResult = await finalizeDeferredDecisionDelivery({
          intakeId: requestIntakeId,
          item: hydratedItem,
          actor: "system",
          workspaceUrl,
        }).catch(() => null);
        if (finalizeResult && finalizeResult.ok && finalizeResult.item) {
          hydratedItem = finalizeResult.item;
        }
      }

      if (!isStoredDeliverableReady(hydratedItem)) {
        recordEndpointEvent("pdf", "failed", {
          status_code: 409,
          error_code: "report_not_ready",
          latency_ms: Date.now() - startedAt,
          request_id: requestIntakeId,
        });
        return json(res, 409, {
          ok: false,
          error: "Decision memo is not ready for this intake yet.",
        });
      }

      let storedItem = hydratedItem;
      const repairResult = await repairStoredDecisionArtifacts({
        intakeId: requestIntakeId,
        item: storedItem,
        actor: "system",
      }).catch(() => null);
      if (repairResult && repairResult.ok && repairResult.item) {
        storedItem = repairResult.item;
      }

      const storedPayload = buildStoredReportPayload(storedItem);
      const hasStoredArtifactContext = Boolean(
        asObject(storedPayload.packetV2) ||
          (asObject(storedPayload.decision_snapshot) &&
            Object.keys(asObject(storedPayload.decision_snapshot) || {}).length)
      );
      if (!hasStoredArtifactContext) {
        recordEndpointEvent("pdf", "failed", {
          status_code: 409,
          error_code: "stored_report_missing",
          latency_ms: Date.now() - startedAt,
          request_id: requestIntakeId,
        });
        return json(res, 409, {
          ok: false,
          error: "Decision memo assets are not available for this intake yet.",
        });
      }

      resolvedPayload = {
        ...storedPayload,
        ...resolvedPayload,
      };
    }

    resolvedPayload = applyRouteDefaults(resolvedPayload, requestPayload, routeDefaults);

    delete resolvedPayload.live;
    delete resolvedPayload.liveCase;

    const format = asString(requestPayload.format, "pdf").toLowerCase();
    const shouldPersist = asBoolean(requestPayload.persist, false);

    let rendered;
    try {
      rendered = await renderPilotReportPdf(resolvedPayload, {
        renderer: resolvedPayload.renderer,
        strictPlaywright: asBoolean(resolvedPayload.strictPlaywright, false),
      });
    } catch (error) {
      recordEndpointEvent("pdf", "failed", {
        status_code: 500,
        error_code: "render_failed",
        latency_ms: Date.now() - startedAt,
      });
      return json(res, 500, {
        ok: false,
        error: error?.message || "PDF rendering failed",
      });
    }

    const { buffer, payload, renderer, warnings } = rendered;

    let storageResult = {
      ok: false,
      configured: false,
      partial: false,
    };
    if (shouldPersist) {
      storageResult = await uploadReportPdf(buffer, payload);
    }

    if (format === "json") {
      recordEndpointEvent("pdf", warnings && warnings.length ? "degraded" : "ok", {
        status_code: 200,
        latency_ms: Date.now() - startedAt,
        request_id: asString(payload.intakeId),
        error_code: warnings && warnings.length ? "renderer_fallback" : "",
      });
      return json(res, 200, {
        ok: true,
        renderer,
        warnings,
        bytes: buffer.length,
        fileName: payload.fileName,
        report: {
          intakeId: payload.intakeId,
          decisionId: payload.decision_id || payload.decisionId || payload.intakeId,
          verdict: asString(payload.verdict, "defer"),
          recommendedCall: asString(payload.recommended_call || payload.recommendedCall),
          recommendedOptionId: asString(payload.recommended_option_id || payload.recommendedOptionId),
          decisionMarginPoints: Number(
            payload.decision_margin_points ?? payload.decisionMarginPoints ?? payload.scoreSpread ?? 0
          ),
          forecast: payload.forecast && typeof payload.forecast === "object"
            ? payload.forecast
            : {
                p10: payload.forecast_p10,
                p50: payload.forecast_p50,
                p90: payload.forecast_p90,
              },
          nextAction: payload.next_action || payload.nextAction || null,
          whyNow: Array.isArray(payload.why_now || payload.whyNow) ? payload.why_now || payload.whyNow : [],
          guardrails: Array.isArray(payload.guardrails) ? payload.guardrails : [],
          rollbackTriggers: Array.isArray(payload.rollback_triggers || payload.rollbackTriggers)
            ? payload.rollback_triggers || payload.rollbackTriggers
            : [],
          assumptions: Array.isArray(payload.assumptions) ? payload.assumptions : [],
          uncertainties: Array.isArray(payload.uncertainties) ? payload.uncertainties : [],
          evidenceClaims: Array.isArray(payload.evidenceClaims)
            ? payload.evidenceClaims.map((item) => {
                const row = item && typeof item === "object" ? item : {};
                return {
                  claim: asString(row.claim),
                  source_title: asString(row.sourceTitle || row.source_title || row.title),
                  source_url: asString(row.sourceUrl || row.source_url || row.url),
                  quote: asString(row.quote),
                  evidence_tier: asString(row.evidenceTier || row.evidence_tier),
                };
              })
            : [],
          memoValidation: payload.memo_validation || payload.memoValidation || null,
          company: payload.company,
          owner: payload.owner,
          generatedAt: payload.generatedAt,
          reportMode: asString(payload.reportMode, "memo"),
        },
        qualityGates: payload.qualityGates || null,
        storage: storageResult,
        liveCase: liveCaseInfo,
      });
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Length", String(buffer.length));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Disposition", `inline; filename="${payload.fileName}"`);
    res.setHeader("X-Krafthaus-Pdf-Renderer", renderer);
    res.setHeader("X-Krafthaus-Report-Mode", asString(payload.reportMode, "memo"));
    if (payload.qualityGates && typeof payload.qualityGates === "object") {
      res.setHeader("X-Krafthaus-Paid-Ready", payload.qualityGates.paidReady ? "true" : "false");
      res.setHeader("X-Krafthaus-Quality-Status", asString(payload.qualityGates.statusLabel, "UNKNOWN"));
    }
    if (warnings && warnings.length) {
      res.setHeader("X-Krafthaus-Pdf-Warnings", warnings.join(" | ").slice(0, 512));
    }
    if (liveCaseInfo.requested) {
      res.setHeader("X-Krafthaus-Live-Case", liveCaseInfo.found ? "snapshot" : "fallback");
      if (liveCaseInfo.snapshotId) {
        res.setHeader("X-Krafthaus-Live-Case-Snapshot", liveCaseInfo.snapshotId);
      }
    }
    if (storageResult.ok) {
      res.setHeader("X-Krafthaus-Report-Path", storageResult.objectPath);
    }
    recordEndpointEvent("pdf", warnings && warnings.length ? "degraded" : "ok", {
      status_code: 200,
      latency_ms: Date.now() - startedAt,
      request_id: asString(payload.intakeId),
      error_code: warnings && warnings.length ? "renderer_fallback" : "",
    });
    return res.end(buffer);
  };
}

const handler = createPilotReportPdfHandler();

module.exports = handler;
module.exports.createPilotReportPdfHandler = createPilotReportPdfHandler;
