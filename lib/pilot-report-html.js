const { asString } = require("./http");

function escapeHtml(value) {
  return asString(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseFirstNumber(value, fallback = 0) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const raw = asString(value);
  if (!raw) return fallback;

  const direct = Number(raw.replace(/,/g, ""));
  if (Number.isFinite(direct)) return direct;

  const text = raw.replace(/[−–—]/g, "-");
  const patterns = [
    /[+-]?\$?\s*\d{1,3}(?:,\d{3})+(?:\.\d+)?\s*[kKmMbB]?/,
    /[+-]?\$+\s*\d+(?:\.\d+)?\s*[kKmMbB]?/,
    /[+-]?\d+(?:\.\d+)?\s*[kKmMbB]?/,
  ];
  let token = "";
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match && match[0]) {
      token = match[0];
      break;
    }
  }
  if (!token) return fallback;

  token = token.replace(/\$/g, "").replace(/\s+/g, "");
  let multiplier = 1;
  const suffix = token.slice(-1).toLowerCase();
  if (suffix === "k") {
    multiplier = 1_000;
    token = token.slice(0, -1);
  } else if (suffix === "m") {
    multiplier = 1_000_000;
    token = token.slice(0, -1);
  } else if (suffix === "b") {
    multiplier = 1_000_000_000;
    token = token.slice(0, -1);
  }
  const numeric = Number(token.replace(/,/g, ""));
  if (!Number.isFinite(numeric)) return fallback;
  return numeric * multiplier;
}

function confidenceBandLabel(value = 0) {
  const pct = Math.round(parseFirstNumber(value, 0));
  if (pct >= 82) return "High";
  if (pct >= 66) return "Medium";
  return "Low";
}

function normalizeEvidenceCategory(value = "") {
  const raw = asString(value).toLowerCase();
  if (["company_data", "company", "internal", "measured", "tier1"].includes(raw)) return "company_data";
  if (["external_benchmark", "external", "benchmark", "competitor", "tier2"].includes(raw)) return "external_benchmark";
  if (["market_signal", "market", "signal", "tier3", "blog"].includes(raw)) return "market_signal";
  if (["model_inference", "model", "runtime", "inference", "tier4", "model_inferred"].includes(raw)) return "model_inference";
  return "";
}

function evidenceTypeLabel(category = "") {
  const normalized = normalizeEvidenceCategory(category);
  if (normalized === "company_data") return "Company data";
  if (normalized === "external_benchmark") return "External benchmark";
  if (normalized === "market_signal") return "Market signal";
  return "Model inference";
}

function evidenceTierLabel(category = "") {
  const normalized = normalizeEvidenceCategory(category);
  if (normalized === "company_data") return "Tier 1 - Company data";
  if (normalized === "external_benchmark") return "Tier 2 - External benchmark";
  if (normalized === "market_signal") return "Tier 3 - Market signal";
  return "Tier 4 - Model inference";
}

function evidenceSourceOrigin(entry = {}) {
  const sourceUrl = asString(entry.sourceUrl || entry.url);
  if (sourceUrl) return sourceUrl;
  const category = normalizeEvidenceCategory(entry.sourceCategory || entry.source_category || entry.evidenceTier || entry.evidence_tier);
  if (category === "model_inference") return "Decide runtime model";
  return asString(entry.sourceType || entry.source_type || entry.sourceTitle || entry.title, "Unknown origin");
}

function renderPacketJson(payload) {
  if (payload.packetV2 && typeof payload.packetV2 === "object") {
    return JSON.stringify(payload.packetV2, null, 2);
  }
  return JSON.stringify(payload.packetSnippet, null, 2);
}

function renderList(items = []) {
  const safeItems = Array.isArray(items) ? items : [];
  return safeItems.map((item) => `<li>${escapeHtml(item)}</li>`).join("");
}

function renderEvidenceList(items = []) {
  const safeItems = Array.isArray(items) ? items : [];
  return safeItems
    .map((item) => {
      const entry = item && typeof item === "object" ? item : {};
      const claim = escapeHtml(asString(entry.claim));
      const title = escapeHtml(asString(entry.title));
      const url = escapeHtml(asString(entry.url));
      const quote = escapeHtml(asString(entry.quote));
      return `<li><strong>Claim:</strong> ${claim}<br/><strong>Source:</strong> ${title}${url ? ` - ${url}` : ""}<br/><strong>Quote:</strong> "${quote}"</li>`;
    })
    .join("");
}

function renderSourceDigestList(items = []) {
  const safeItems = Array.isArray(items) ? items : [];
  return safeItems
    .map((item) => {
      const entry = item && typeof item === "object" ? item : {};
      const title = escapeHtml(asString(entry.title, "source"));
      const url = escapeHtml(asString(entry.url));
      const category = normalizeEvidenceCategory(entry.sourceCategory || entry.source_category || entry.evidenceTier || entry.evidence_tier);
      const typeLabel = escapeHtml(evidenceTypeLabel(category));
      const tierLabel = escapeHtml(evidenceTierLabel(category));
      const origin = escapeHtml(evidenceSourceOrigin(entry));
      const summary = escapeHtml(asString(entry.summary, "Evidence excerpt captured for this packet."));
      const relevance = escapeHtml(asString(entry.relevance, "Used to support this recommendation."));
      const link = url
        ? `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`
        : "";
      return `<li><strong>Source:</strong> ${title}${link ? ` - ${link}` : ""}<br/><strong>Type:</strong> ${typeLabel} | <strong>Tier:</strong> ${tierLabel}<br/><strong>Origin:</strong> ${origin}<br/><strong>Summary:</strong> ${summary}<br/><strong>Relevance:</strong> ${relevance}</li>`;
    })
    .join("");
}

function renderExecutionPlan(items = []) {
  const safeItems = Array.isArray(items) ? items : [];
  return safeItems
    .map((item) => {
      const entry = item && typeof item === "object" ? item : {};
      return `<li><strong>${escapeHtml(asString(entry.dueDate))}</strong> - ${escapeHtml(asString(entry.owner))}: ${escapeHtml(
        asString(entry.action)
      )}</li>`;
    })
    .join("");
}

function renderClaimEvidenceLedgerRows(items = []) {
  const safeItems = Array.isArray(items) ? items : [];
  return safeItems
    .map((item) => {
      const entry = item && typeof item === "object" ? item : {};
      const category = normalizeEvidenceCategory(entry.sourceCategory || entry.source_category || entry.evidenceTier || entry.evidence_tier);
      const evidenceTier = escapeHtml(evidenceTierLabel(category));
      const typeLabel = escapeHtml(evidenceTypeLabel(category));
      const sourceTitle = escapeHtml(asString(entry.sourceTitle || entry.title, "source"));
      const sourceUrl = escapeHtml(asString(entry.sourceUrl || entry.url));
      const origin = escapeHtml(evidenceSourceOrigin(entry));
      const confidence = escapeHtml(asString(entry.supportConfidenceLabel, "Medium"));
      return `<tr>
        <td>${escapeHtml(asString(entry.claim))}</td>
        <td>${evidenceTier}</td>
        <td>${typeLabel}</td>
        <td>${sourceTitle}${sourceUrl ? `<br/><a href="${sourceUrl}" target="_blank" rel="noopener noreferrer">${sourceUrl}</a>` : ""}<br/><span style="color:#5f6f87;">Origin: ${origin}</span></td>
        <td>${escapeHtml(asString(entry.quote))}</td>
        <td>${escapeHtml(asString(entry.relevance))}</td>
        <td>${confidence}</td>
      </tr>`;
    })
    .join("");
}

function renderCompetitorBenchmarkRows(items = []) {
  const safeItems = Array.isArray(items) ? items : [];
  return safeItems
    .map((item) => {
      const entry = item && typeof item === "object" ? item : {};
      const url = escapeHtml(asString(entry.url));
      const fetchOk = typeof entry.fetchOk === "boolean" ? entry.fetchOk : true;
      const fetchStatus = Number.isFinite(Number(entry.fetchStatus)) ? String(Math.round(Number(entry.fetchStatus))) : "";
      const fetchError = escapeHtml(asString(entry.fetchError));
      return `<tr>
        <td>${escapeHtml(asString(entry.competitor))}${url ? `<br/><a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>` : ""}</td>
        <td>${fetchOk ? `ok${fetchStatus ? ` (${fetchStatus})` : ""}` : `failed${fetchStatus ? ` (${fetchStatus})` : ""}${fetchError ? ` - ${fetchError}` : ""}`}</td>
        <td>${escapeHtml(String(entry.usageMentions ?? 0))}</td>
        <td>${escapeHtml(String(entry.burstMentions ?? 0))}</td>
        <td>${escapeHtml(String(entry.trustMentions ?? 0))}</td>
        <td>${escapeHtml(String(entry.demandMentions ?? 0))}</td>
        <td>${escapeHtml(asString(entry.priceSignals, "none found"))}</td>
        <td>${escapeHtml(asString(entry.implication))}</td>
      </tr>`;
    })
    .join("");
}

function renderDecisionModelOptionRows(items = []) {
  const safeItems = Array.isArray(items) ? items : [];
  return safeItems
    .map((item) => {
      const entry = item && typeof item === "object" ? item : {};
      return `<tr>
        <td>${escapeHtml(asString(entry.optionId || entry.label))}</td>
        <td>${escapeHtml(asString(entry.summary))}</td>
        <td>${escapeHtml(String(entry.expectedImpactUsd ?? 0))}</td>
        <td>${escapeHtml(String(entry.confidencePct ?? 0))}%</td>
        <td>${escapeHtml(asString(entry.risk))}</td>
        <td>${escapeHtml(String(entry.policyPenalty ?? 0))}</td>
        <td>${escapeHtml(String(entry.marketAdjustment ?? 0))}</td>
        <td>${escapeHtml(String(entry.score ?? 0))}</td>
      </tr>`;
    })
    .join("");
}

function renderDecisionModelSensitivityRows(items = []) {
  const safeItems = Array.isArray(items) ? items : [];
  return safeItems
    .map((item) => {
      const entry = item && typeof item === "object" ? item : {};
      return `<li><strong>${escapeHtml(asString(entry.scenario))}:</strong> expected impact USD ${escapeHtml(
        String(entry.expectedImpactUsd ?? 0)
      )}. Trigger: ${escapeHtml(asString(entry.trigger))}. Response: ${escapeHtml(asString(entry.response))}</li>`;
    })
    .join("");
}

function renderReadoutPlan(items = []) {
  const safeItems = Array.isArray(items) ? items : [];
  return safeItems
    .map((item) => {
      const entry = item && typeof item === "object" ? item : {};
      return `<li><strong>${escapeHtml(asString(entry.dueDate))}</strong> ${escapeHtml(
        asString(entry.checkpoint)
      )}: ${escapeHtml(asString(entry.metric))}</li>`;
    })
    .join("");
}

function renderSensitivity(items = []) {
  const safeItems = Array.isArray(items) ? items : [];
  return safeItems
    .map((item) => {
      const entry = item && typeof item === "object" ? item : {};
      return `<li><strong>${escapeHtml(asString(entry.scenario))}:</strong> ${escapeHtml(
        asString(entry.expectedImpact)
      )}. Trigger: ${escapeHtml(asString(entry.trigger))}. Response: ${escapeHtml(asString(entry.response))}</li>`;
    })
    .join("");
}

function renderOptionRows(payload) {
  const rows = Array.isArray(payload.options) ? payload.options : [];
  return rows
    .map((option) => {
      const isWinner = option.id === payload.recommendedOptionId;
      return `<tr class="${isWinner ? "winner" : ""}">
        <td>${escapeHtml(option.label)}</td>
        <td>${escapeHtml(option.summary)}</td>
        <td>${escapeHtml(option.expectedImpact)}</td>
        <td>${escapeHtml(option.confidence)}</td>
        <td>${escapeHtml(option.risk)}</td>
        <td>${escapeHtml(String(option.decisionScore || ""))}</td>
        <td>${isWinner ? "WIN" : "ALT"}</td>
      </tr>`;
    })
    .join("");
}

function buildPilotReportHtml(payload) {
  const packetJson = renderPacketJson(payload);
  const reportMode = asString(payload.reportMode, "memo").toLowerCase();
  const analysisTimeSaved = asString(payload.analysisTimeSaved || payload.analysis_time_saved, "4-6 hours");
  const winnerOption = Array.isArray(payload.options)
    ? payload.options.find((option) => option.id === payload.recommendedOptionId) || payload.options[0]
    : null;
  const forecast = payload.forecast && typeof payload.forecast === "object" ? payload.forecast : {};
  const whyNow = Array.isArray(payload.whyNow || payload.why_now) ? (payload.whyNow || payload.why_now) : [];
  const guardrails = Array.isArray(payload.guardrails) ? payload.guardrails : [];
  const rollbackTriggers = Array.isArray(payload.rollbackTriggers || payload.rollback_triggers)
    ? (payload.rollbackTriggers || payload.rollback_triggers)
    : [];
  const whyAlternativesLose = Array.isArray(payload.whyAlternativesLose || payload.why_alternatives_lose)
    ? (payload.whyAlternativesLose || payload.why_alternatives_lose)
    : (Array.isArray(payload.whyNotChosen) ? payload.whyNotChosen : []);
  const uncertaintyDrivers = Array.isArray(payload.uncertaintyDrivers || payload.uncertainty_drivers)
    ? (payload.uncertaintyDrivers || payload.uncertainty_drivers)
    : (Array.isArray(payload.uncertainties) ? payload.uncertainties : []);
  const nextAction = payload.nextAction && typeof payload.nextAction === "object" ? payload.nextAction : {};
  const executionStatus = payload.executionStatus && typeof payload.executionStatus === "object"
    ? payload.executionStatus
    : payload.execution_status && typeof payload.execution_status === "object"
      ? payload.execution_status
      : {};
  const decisionStakes = payload.decisionStakes && typeof payload.decisionStakes === "object"
    ? payload.decisionStakes
    : payload.decision_stakes && typeof payload.decision_stakes === "object"
      ? payload.decision_stakes
      : {};
  const decisionConfidence = payload.decisionConfidence && typeof payload.decisionConfidence === "object"
    ? payload.decisionConfidence
    : payload.decision_confidence && typeof payload.decision_confidence === "object"
      ? payload.decision_confidence
      : {};
  const decisionRiskMatrix = payload.decisionRiskMatrix && typeof payload.decisionRiskMatrix === "object"
    ? payload.decisionRiskMatrix
    : payload.decision_risk_matrix && typeof payload.decision_risk_matrix === "object"
      ? payload.decision_risk_matrix
      : {};
  const outcomeTracking = payload.outcomeTracking && typeof payload.outcomeTracking === "object"
    ? payload.outcomeTracking
    : payload.outcome_tracking && typeof payload.outcome_tracking === "object"
      ? payload.outcome_tracking
      : {};
  const decisionGates = payload.decisionGates && typeof payload.decisionGates === "object"
    ? payload.decisionGates
    : { shipIf: [], deferIf: [], noGoIf: [], diagnostics: [], resultLabel: "Gate result: unknown" };
  const memoValidation = payload.memoValidation && typeof payload.memoValidation === "object"
    ? payload.memoValidation
    : { status: "ok", missing: [] };
  const isAudit = reportMode === "audit";
  const fallbackSourceDigests = Array.isArray(payload.evidenceClaims)
    ? payload.evidenceClaims.map((entry) => ({
      title: asString(entry?.title, "runtime_source"),
      url: asString(entry?.url),
      summary: asString(entry?.quote, "Evidence excerpt captured for this packet."),
      relevance: asString(entry?.claim, "Used to support this recommendation."),
    }))
    : [];
  const sourceDigests = Array.isArray(payload.sourceDigests) && payload.sourceDigests.length
    ? payload.sourceDigests
    : fallbackSourceDigests;
  const claimEvidenceLedger = Array.isArray(payload.claimEvidenceLedger) && payload.claimEvidenceLedger.length
    ? payload.claimEvidenceLedger
    : (Array.isArray(payload.evidenceClaims) ? payload.evidenceClaims.map((entry) => ({
      claim: asString(entry?.claim),
      sourceTitle: asString(entry?.title, "source"),
      sourceUrl: asString(entry?.url),
      quote: asString(entry?.quote),
      relevance: "Mapped to decision claim.",
      supportConfidenceLabel: "Medium",
      supportConfidencePct: 68,
      sourceCategory: asString(entry?.sourceCategory || entry?.source_category || entry?.evidenceTier || entry?.evidence_tier),
    })) : []);
  const derivedEvidenceCounts = claimEvidenceLedger.reduce(
    (acc, entry) => {
      const category = normalizeEvidenceCategory(entry?.sourceCategory || entry?.source_category || entry?.evidenceTier || entry?.evidence_tier);
      const key = category || "model_inference";
      acc[key] += 1;
      return acc;
    },
    { company_data: 0, external_benchmark: 0, market_signal: 0, model_inference: 0 }
  );
  const evidenceDiversity = payload.evidenceDiversity && typeof payload.evidenceDiversity === "object"
    ? payload.evidenceDiversity
    : {
      counts: derivedEvidenceCounts,
      total: claimEvidenceLedger.length,
      summary: "",
    };
  const confidenceDecomposition = payload.confidenceDecomposition && typeof payload.confidenceDecomposition === "object"
    ? payload.confidenceDecomposition
    : {};
  const confidenceDecompositionLines = Array.isArray(payload.confidenceDecompositionLines || payload.confidence_decomposition_lines)
    ? (payload.confidenceDecompositionLines || payload.confidence_decomposition_lines)
    : [
      `Evidence strength: ${confidenceBandLabel(parseFirstNumber(confidenceDecomposition.evidenceConfidencePct, parseFirstNumber(decisionConfidence.percent, 0)))} (${Math.round(parseFirstNumber(confidenceDecomposition.evidenceConfidencePct, parseFirstNumber(decisionConfidence.percent, 0)))}%)`,
      `Market signal alignment: ${confidenceBandLabel(45 + Math.min(5, parseFirstNumber(evidenceDiversity?.counts?.market_signal, 0)) * 10)}`,
      `Model agreement: ${confidenceBandLabel(parseFirstNumber(confidenceDecomposition.modelConfidencePct, parseFirstNumber(decisionConfidence.percent, 0)))} (${Math.round(parseFirstNumber(confidenceDecomposition.modelConfidencePct, parseFirstNumber(decisionConfidence.percent, 0)))}%)`,
      `Data quality: ${confidenceBandLabel(parseFirstNumber(confidenceDecomposition.freshnessConfidencePct, parseFirstNumber(decisionConfidence.percent, 0)))} (${Math.round(parseFirstNumber(confidenceDecomposition.freshnessConfidencePct, parseFirstNumber(decisionConfidence.percent, 0)))}%)`,
    ];
  const decisionCard = payload.decisionCard && typeof payload.decisionCard === "object"
    ? payload.decisionCard
    : payload.decision_card && typeof payload.decision_card === "object"
      ? payload.decision_card
      : {};
  const decisionSnapshot = payload.decisionSnapshot && typeof payload.decisionSnapshot === "object"
    ? payload.decisionSnapshot
    : payload.decision_snapshot && typeof payload.decision_snapshot === "object"
      ? payload.decision_snapshot
      : {};
  const competitorBenchmark = Array.isArray(payload.competitorBenchmark) ? payload.competitorBenchmark : [];
  const decisionModel = payload.decisionModel && typeof payload.decisionModel === "object"
    ? payload.decisionModel
    : {
      formula: "score = (expected_impact_usd / 100) + (confidence_pct * 0.7) - risk_penalty - policy_penalty + market_adjustment",
      assumptions: Array.isArray(payload.assumptions) ? payload.assumptions : [],
      optionBreakdown: [],
      sensitivity: [],
      winner: {},
    };

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Krafthaus Decision Report</title>
  <style>
    :root {
      color-scheme: light;
      --ink: #13223b;
      --muted: #5f6f87;
      --line: #d9e2ef;
      --surface: #f6f8fc;
      --panel: #ffffff;
      --accent: #ff8b3e;
      --accent-soft: #ffe5d3;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
      color: var(--ink);
      background: var(--surface);
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .page {
      width: 100%;
      max-width: 860px;
      margin: 0 auto;
      padding: 36px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 16px;
      padding: 24px;
      margin-bottom: 14px;
      break-inside: avoid;
    }
    .kicker {
      display: inline-block;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #b45309;
      border: 1px solid #f7b78e;
      background: #fff3ea;
      border-radius: 999px;
      padding: 4px 10px;
    }
    h1 {
      margin: 10px 0 6px;
      font-size: 34px;
      line-height: 1.05;
      letter-spacing: -0.03em;
    }
    h2 {
      margin: 0 0 8px;
      font-size: 18px;
      line-height: 1.2;
      letter-spacing: -0.01em;
    }
    p {
      margin: 0;
      line-height: 1.45;
      color: var(--muted);
      font-size: 14px;
    }
    .meta {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      margin-top: 14px;
    }
    .meta-item,
    .grid-item,
    .panel {
      border: 1px solid var(--line);
      border-radius: 10px;
      background: #f9fbff;
      padding: 10px 12px;
    }
    .meta-item span,
    .grid-item span,
    .panel h3 {
      display: block;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #677894;
      font-weight: 700;
      margin: 0 0 5px;
    }
    .meta-item strong,
    .grid-item strong {
      font-size: 15px;
      line-height: 1.35;
      color: var(--ink);
      font-weight: 700;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      margin-top: 6px;
    }
    .exec-header {
      margin-top: 6px;
    }
    .exec-triad {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
    }
    .exec-box {
      border: 1px solid var(--line);
      border-radius: 10px;
      background: #f9fbff;
      padding: 10px 12px;
    }
    .exec-box span {
      display: block;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #677894;
      font-weight: 700;
      margin: 0 0 6px;
    }
    .exec-box strong {
      display: block;
      font-size: 15px;
      line-height: 1.35;
      color: var(--ink);
      font-weight: 700;
    }
    .exec-snapshot {
      margin-top: 8px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: #f9fbff;
      padding: 10px 12px;
    }
    .exec-snapshot p {
      color: var(--ink);
      font-size: 13px;
      line-height: 1.45;
    }
    .table-wrap {
      margin-top: 8px;
      border: 1px solid var(--line);
      border-radius: 12px;
      overflow: hidden;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
      line-height: 1.35;
    }
    thead th {
      text-align: left;
      background: #f4f8ff;
      color: #5b6b84;
      font-size: 11px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      padding: 10px;
      border-bottom: 1px solid var(--line);
    }
    tbody td {
      padding: 9px 10px;
      border-bottom: 1px solid var(--line);
      vertical-align: top;
    }
    tbody tr:last-child td { border-bottom: none; }
    tbody tr.winner td {
      background: var(--accent-soft);
      font-weight: 600;
    }
    .two-col {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      margin-top: 8px;
    }
    .warning {
      border: 1px solid #f7b78e;
      border-radius: 10px;
      background: #fff3ea;
      color: #9a3412;
      padding: 10px 12px;
      font-size: 13px;
      font-weight: 600;
      margin-top: 8px;
    }
    ul {
      margin: 0;
      padding-left: 18px;
    }
    li {
      margin: 0 0 6px;
      color: var(--ink);
      font-size: 13px;
    }
    .final-call {
      margin-top: 10px;
      font-size: 14px;
      color: var(--ink);
      font-weight: 700;
    }
    .page-break {
      break-before: page;
      page-break-before: always;
    }
    .trace {
      margin-top: 8px;
      border: 1px solid #102146;
      border-radius: 10px;
      background: #0e1a37;
      color: #eef3ff;
      padding: 12px;
      font-family: "IBM Plex Mono", "SFMono-Regular", Consolas, monospace;
      font-size: 12px;
      line-height: 1.45;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .footer {
      margin-top: 10px;
      font-size: 12px;
      color: #6c7d98;
    }
    @page {
      size: A4;
      margin: 18mm;
    }
    @media print {
      body { background: #fff; }
      .page { max-width: none; margin: 0; padding: 0; }
    }
    @media (max-width: 760px) {
      .exec-triad { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main class="page">
    <section class="card">
      <span class="kicker">Krafthaus Decision Report</span>
      <h1>Final call and tradeoff memo</h1>
      <p>Decision-first report for one KPI brief: clear call, scoring rationale, execution plan, and runtime audit trace.</p>
      <p><strong>Estimated analysis time saved:</strong> ${escapeHtml(analysisTimeSaved)}</p>
      <div class="meta">
        <div class="meta-item">
          <span>Report ID</span>
          <strong>${escapeHtml(payload.intakeId)}</strong>
        </div>
        <div class="meta-item">
          <span>Generated</span>
          <strong>${escapeHtml(payload.generatedAt)}</strong>
        </div>
        <div class="meta-item">
          <span>Company</span>
          <strong>${escapeHtml(payload.company)}</strong>
        </div>
        <div class="meta-item">
          <span>Owner</span>
          <strong>${escapeHtml(payload.owner)}</strong>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="exec-header">
        <div class="exec-triad">
          <div class="exec-box">
            <span>Decision</span>
            <strong>${escapeHtml(asString(decisionCard.decision, payload.recommendedCall))}</strong>
          </div>
          <div class="exec-box">
            <span>Status</span>
            <strong>${escapeHtml(asString(decisionCard.status, asString(executionStatus.status, "ON HOLD")))}</strong>
          </div>
          <div class="exec-box">
            <span>Next checkpoint</span>
            <strong>${escapeHtml(asString(decisionCard.nextCheckpoint, asString(outcomeTracking.dueDate, "Pending")))}</strong>
          </div>
        </div>
        <div class="exec-snapshot">
          <p>
            <strong style="color:#13223b;">Impact:</strong> ${escapeHtml(asString(decisionSnapshot.impact, asString(decisionStakes.revenueImpactRange)))} |
            <strong style="color:#13223b;">Confidence:</strong> ${escapeHtml(asString(decisionSnapshot.confidence, `${asString(decisionConfidence.label, "Medium")} (${Math.round(parseFirstNumber(decisionConfidence.percent, parseFirstNumber(payload.confidence, 0)))}%)`))} |
            <strong style="color:#13223b;">Risk:</strong> ${escapeHtml(asString(decisionSnapshot.risk, asString(decisionStakes.customerRisk, "Moderate")))} |
            <strong style="color:#13223b;">Strategic leverage:</strong> ${escapeHtml(asString(decisionSnapshot.strategicLeverage, asString(decisionRiskMatrix.strategicLeverage, asString(decisionStakes.strategicImportance, "Medium"))))}
          </p>
        </div>
      </div>
      <h2 style="margin-top:10px;">60-second memo brief</h2>
      ${memoValidation.status === "ok" ? "" : `<div class="warning">Memo validation: insufficient_evidence (${escapeHtml((memoValidation.missing || []).join(", ") || "missing required fields")})</div>`}
      <div class="grid">
        <div class="grid-item">
          <span>1) Decision gates</span>
          <strong>${escapeHtml(asString(decisionGates.resultLabel, "Gate result: unknown"))}</strong>
          <p style="margin-top:6px;"><strong style="color:#13223b;">Ship if:</strong> ${escapeHtml(asString((decisionGates.shipIf || [])[0]))}</p>
          <p style="margin-top:6px;"><strong style="color:#13223b;">Defer if:</strong> ${escapeHtml(asString((decisionGates.deferIf || [])[0]))}</p>
          <p style="margin-top:6px;"><strong style="color:#13223b;">No-go if:</strong> ${escapeHtml(asString((decisionGates.noGoIf || [])[0]))}</p>
        </div>
        <div class="grid-item">
          <span>2) Execution status</span>
          <strong>${escapeHtml(asString(executionStatus.status, "ON HOLD"))}</strong>
          <p style="margin-top:6px;">${escapeHtml(payload.recommendedCall)}</p>
          <p style="margin-top:6px;">${escapeHtml(asString(executionStatus.detail, "Decision awaiting validation."))}</p>
          <p style="margin-top:6px;">Decision margin: ${escapeHtml(
            `+${payload.decisionMarginPoints ?? payload.scoreSpread ?? 0}`
          )} score points vs next-best option</p>
        </div>
        <div class="grid-item">
          <span>3) Decision stakes</span>
          <strong>${escapeHtml(asString(decisionStakes.projectedUplift || decisionStakes.revenueImpactRange, `P10 ${forecast.p10 ?? "n/a"} to P90 ${forecast.p90 ?? "n/a"}`))}</strong>
          <p style="margin-top:6px;">Baseline reference: ${escapeHtml(asString(decisionStakes.baselineReference, "Not provided"))}</p>
          <p style="margin-top:6px;">Forecast horizon: ${escapeHtml(asString(decisionStakes.forecastHorizon, asString(forecast.windowDays, "45") + " days"))}</p>
          <p style="margin-top:6px;">Customer risk: ${escapeHtml(asString(decisionStakes.customerRisk, "Moderate"))}</p>
          <p style="margin-top:6px;">Strategic importance: ${escapeHtml(asString(decisionStakes.strategicImportance, "Medium"))}</p>
        </div>
        <div class="grid-item">
          <span>4) Risk profile matrix</span>
          <p><strong style="color:#13223b;">Reversibility:</strong> ${escapeHtml(asString(decisionRiskMatrix.reversibility, "Medium"))}</p>
          <p style="margin-top:6px;"><strong style="color:#13223b;">Implementation cost:</strong> ${escapeHtml(asString(decisionRiskMatrix.implementationCost || decisionRiskMatrix.implementation_cost, "Medium"))}</p>
          <p style="margin-top:6px;"><strong style="color:#13223b;">Customer impact:</strong> ${escapeHtml(asString(decisionRiskMatrix.customerImpact || decisionRiskMatrix.customer_impact, "Medium"))}</p>
          <p style="margin-top:6px;"><strong style="color:#13223b;">Strategic leverage:</strong> ${escapeHtml(asString(decisionRiskMatrix.strategicLeverage || decisionRiskMatrix.strategic_leverage, asString(decisionStakes.strategicImportance, "Medium")))}</p>
          <p style="margin-top:6px;"><strong style="color:#13223b;">Reason:</strong> ${escapeHtml(asString(decisionRiskMatrix.strategicLeverageReason || decisionRiskMatrix.strategic_leverage_reason, "Sets precedent for similar future decisions."))}</p>
        </div>
        <div class="grid-item">
          <span>5) Expected confidence</span>
          <strong>${escapeHtml(asString(decisionConfidence.label, "Medium"))} (${escapeHtml(
            String(Math.round(parseFirstNumber(decisionConfidence.percent ?? payload.confidence, 0)))
          )}%)</strong>
          <p style="margin-top:6px;"><strong style="color:#13223b;">Derived from:</strong></p>
          <ul>${renderList(confidenceDecompositionLines.slice(0, 4))}</ul>
        </div>
        <div class="grid-item">
          <span>6) Why this call wins now</span>
          <ul>${renderList((whyNow.length ? whyNow : payload.whyChosen || []).slice(0, 3))}</ul>
        </div>
        <div class="grid-item">
          <span>7) Why alternatives lose</span>
          <ul>${renderList((whyAlternativesLose || []).slice(0, 3))}</ul>
        </div>
        <div class="grid-item">
          <span>8) Uncertainty drivers</span>
          <ul>${renderList((uncertaintyDrivers || []).slice(0, 3))}</ul>
          <p style="margin-top:6px;">${escapeHtml(rollbackTriggers[0] ? `Downside trigger: ${rollbackTriggers[0]}` : "Downside trigger not provided.")}</p>
        </div>
        <div class="grid-item">
          <span>9) Next action + outcome loop</span>
          <strong>${escapeHtml(`${asString(nextAction.dueDate, "Pending date")} - ${asString(nextAction.owner, "Decision owner")}`)}</strong>
          <p style="margin-top:6px;">${escapeHtml(asString(nextAction.action, "Define concrete next action."))}</p>
          <p style="margin-top:6px;">${escapeHtml(asString(outcomeTracking.status, "Pending Day-45 readout"))} - ${escapeHtml(
            asString(outcomeTracking.dueDate, "Pending date")
          )}</p>
        </div>
        <div class="grid-item">
          <span>Guardrails</span>
          <ul>${renderList((guardrails || []).slice(0, 3))}</ul>
          <p style="margin-top:6px;">${escapeHtml(rollbackTriggers[0] ? `Rollback trigger: ${rollbackTriggers[0]}` : "Rollback trigger not provided.")}</p>
        </div>
      </div>
    </section>

    ${isAudit ? `
    <section class="card">
      <h2>Decision context</h2>
      <p><strong style="color:#13223b;">Question:</strong> ${escapeHtml(payload.decisionQuestion)}</p>
      <p style="margin-top:6px;"><strong style="color:#13223b;">Decision boundary:</strong> Winning option leads by ${escapeHtml(
        `+${payload.scoreSpread || 0}`
      )} score points vs next-best option.</p>
      <p style="margin-top:6px;"><strong style="color:#13223b;">Risk checks:</strong> ${escapeHtml(payload.riskChecks)}</p>
      <p style="margin-top:6px;"><strong style="color:#13223b;">Company context:</strong></p>
      <ul>${renderList(payload.companyContext || [])}</ul>
    </section>

    <section class="card">
      <h2>Option scorecard</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Opt</th>
              <th>Candidate</th>
              <th>Expected impact</th>
              <th>Confidence</th>
              <th>Risk</th>
              <th>Score</th>
              <th>Call</th>
            </tr>
          </thead>
          <tbody>
            ${renderOptionRows(payload)}
          </tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2>Reasoning behind the call</h2>
      <div class="two-col">
        <div class="panel">
          <h3>Winning logic</h3>
          <ul>${renderList(payload.whyChosen)}</ul>
        </div>
        <div class="panel">
          <h3>Why others lost</h3>
          <ul>${renderList(payload.whyNotChosen)}</ul>
        </div>
      </div>
      <div class="panel" style="margin-top:8px;">
        <h3>Reference-checked sources (summary + relevance)</h3>
        <ul>${renderSourceDigestList(sourceDigests)}</ul>
      </div>
      <p class="final-call">Final recommendation: ${escapeHtml(payload.recommendedCall)}</p>
    </section>

    <section class="card">
      <h2>Value Findings</h2>
      <div class="panel">
        <h3>Evidence mix</h3>
        <p><strong style="color:#13223b;">Company data:</strong> ${escapeHtml(String(evidenceDiversity.counts?.company_data ?? 0))}</p>
        <p style="margin-top:4px;"><strong style="color:#13223b;">External benchmarks:</strong> ${escapeHtml(String(evidenceDiversity.counts?.external_benchmark ?? 0))}</p>
        <p style="margin-top:4px;"><strong style="color:#13223b;">Market signals:</strong> ${escapeHtml(String(evidenceDiversity.counts?.market_signal ?? 0))}</p>
        <p style="margin-top:4px;"><strong style="color:#13223b;">Model inference:</strong> ${escapeHtml(String(evidenceDiversity.counts?.model_inference ?? 0))}</p>
      </div>
      <div class="panel">
        <h3>Claim-by-claim evidence ledger</h3>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Claim</th>
                <th>Tier</th>
                <th>Type</th>
                <th>Source</th>
                <th>Quoted evidence</th>
                <th>Relevance</th>
                <th>Confidence</th>
              </tr>
            </thead>
            <tbody>
              ${renderClaimEvidenceLedgerRows(claimEvidenceLedger)}
            </tbody>
          </table>
        </div>
      </div>
      <div class="panel" style="margin-top:8px;">
        <h3>Competitor benchmark table</h3>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Competitor</th>
                <th>Fetch</th>
                <th>Usage</th>
                <th>Burst</th>
                <th>Trust</th>
                <th>Demand</th>
                <th>Price signals</th>
                <th>Implication</th>
              </tr>
            </thead>
            <tbody>
              ${renderCompetitorBenchmarkRows(competitorBenchmark)}
            </tbody>
          </table>
        </div>
      </div>
      <div class="panel" style="margin-top:8px;">
        <h3>Auditable decision model</h3>
        <p><strong style="color:#13223b;">Scoring formula:</strong> ${escapeHtml(asString(decisionModel.formula))}</p>
        <p style="margin-top:6px;"><strong style="color:#13223b;">Winner edge:</strong> ${escapeHtml(asString(decisionModel?.winner?.optionId, "n/a"))} by ${escapeHtml(
          String(decisionModel?.winner?.edgeVsNextBestScore ?? 0)
        )} score points and USD ${escapeHtml(String(decisionModel?.winner?.edgeVsNextBestImpactUsd ?? 0))} impact edge.</p>
        <p style="margin-top:6px;"><strong style="color:#13223b;">Assumptions:</strong></p>
        <ul>${renderList(decisionModel.assumptions || [])}</ul>
        <div class="table-wrap" style="margin-top:8px;">
          <table>
            <thead>
              <tr>
                <th>Option</th>
                <th>Summary</th>
                <th>Impact USD</th>
                <th>Confidence</th>
                <th>Risk</th>
                <th>Policy penalty</th>
                <th>Market adj.</th>
                <th>Score</th>
              </tr>
            </thead>
            <tbody>
              ${renderDecisionModelOptionRows(decisionModel.optionBreakdown || [])}
            </tbody>
          </table>
        </div>
        <p style="margin-top:8px;"><strong style="color:#13223b;">Sensitivity cases:</strong></p>
        <ul>${renderDecisionModelSensitivityRows(decisionModel.sensitivity || [])}</ul>
      </div>
    </section>

    <section class="card">
      <h2>Execution and measurement plan</h2>
      <div class="two-col">
        <div class="panel">
          <h3>Execution owners + dates</h3>
          <ul>${renderExecutionPlan(payload.executionPlan)}</ul>
        </div>
        <div class="panel">
          <h3>KPI readout plan</h3>
          <ul>
            <li>Metric: ${escapeHtml(payload.measurementSpec.metric)}</li>
            <li>Baseline: ${escapeHtml(payload.measurementSpec.baseline)}</li>
            <li>Target: ${escapeHtml(payload.measurementSpec.target)}</li>
            <li>Window: ${escapeHtml(payload.measurementSpec.window)}</li>
            <li>Success threshold: ${escapeHtml(payload.measurementSpec.successThreshold)}</li>
            <li>Outcome loop: ${escapeHtml(asString(outcomeTracking.status, "Pending Day-45 readout"))} (${escapeHtml(
              asString(outcomeTracking.dueDate, "Pending date")
            )})</li>
          </ul>
          <ul>${renderReadoutPlan(payload.readoutPlan)}</ul>
        </div>
      </div>
      <div class="panel" style="margin-top:8px;">
        <h3>Downside + contingency cases</h3>
        <ul>${renderSensitivity(payload.sensitivityCases)}</ul>
        <ul>${renderList(payload.riskRegister)}</ul>
      </div>
    </section>

    <section class="card page-break">
      <h2>Appendix: Runtime Trace</h2>
      <p>Technical trace excerpt for audit transparency and reproducibility.</p>
      <div class="grid" style="margin-top:8px;">
        <div class="grid-item">
          <span>Provider</span>
          <strong>${escapeHtml(payload.runtimeProvider)}</strong>
        </div>
        <div class="grid-item">
          <span>Request ID</span>
          <strong>${escapeHtml(payload.requestId)}</strong>
        </div>
      </div>
      <pre class="trace">${escapeHtml(packetJson)}</pre>
      <p class="footer">Krafthaus packet output is designed for sign-off, implementation, and post-sprint KPI readout.</p>
    </section>
    ` : ""}
  </main>
</body>
</html>`;
}

module.exports = {
  buildPilotReportHtml,
};
