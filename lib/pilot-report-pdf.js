const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { asString } = require("./http");
const { makeReportId } = require("./id-format");
const { buildDecisionPacketV2 } = require("./decision-packet-v2");
const { buildAbsoluteAuditPdfUrl, buildAbsoluteMemoPdfUrl } = require("./report-routes");

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const LEFT_MARGIN = 48;
const TOP_START = 794;
const BOTTOM_MARGIN = 56;
const BLOCKED_EVIDENCE_DOMAINS = new Set(["example.com", "internal_document.com", "localhost", "127.0.0.1", "0.0.0.0"]);
const GENERIC_EVIDENCE_PATTERNS = [
  /used for competitor pricing language comparison/i,
  /used to infer current packaging and guardrail posture/i,
  /used to support this recommendation/i,
  /mapped to (the )?decision claim/i,
  /evidence excerpt unavailable/i,
  /captured page content for qualitative pricing-language comparison/i,
];
const EVIDENCE_CATEGORY_SEQUENCE = ["company_data", "external_benchmark", "market_signal", "model_inference"];
const EVIDENCE_CATEGORY_META = {
  company_data: {
    tierLabel: "Tier 1 - Company data",
    typeLabel: "Company data",
    shortLabel: "Company",
  },
  external_benchmark: {
    tierLabel: "Tier 2 - External benchmark",
    typeLabel: "External benchmark",
    shortLabel: "External",
  },
  market_signal: {
    tierLabel: "Tier 3 - Market signal",
    typeLabel: "Market signal",
    shortLabel: "Market",
  },
  model_inference: {
    tierLabel: "Tier 4 - Model inference",
    typeLabel: "Model inference",
    shortLabel: "Model",
  },
};
const IMPACT_WITHHELD_TEXT =
  "No numeric impact forecast attached. Recommendation is based on runtime score, confidence, and guardrails.";
const IMPACT_WITHHELD_LABEL = "No forecast";

function toAsciiText(value, fallback = "") {
  const raw = asString(value, fallback)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!raw) return fallback;
  return raw.replace(/[^\x20-\x7E]/g, " ").replace(/\s+/g, " ").trim();
}

function toInteger(value, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(1, Math.round(numeric));
}

function clamp(value, min, max) {
  return Math.min(Math.max(Number(value), min), max);
}

function escapePdfText(value) {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrapText(text, maxChars) {
  const clean = toAsciiText(text);
  if (!clean) return [""];

  const words = clean.split(" ");
  const lines = [];
  let current = "";

  words.forEach((word) => {
    if (!word) return;
    const next = current ? `${current} ${word}` : word;
    if (next.length <= maxChars) {
      current = next;
      return;
    }

    if (current) {
      lines.push(current);
      current = "";
    }

    if (word.length <= maxChars) {
      current = word;
      return;
    }

    let remainder = word;
    while (remainder.length > maxChars) {
      lines.push(remainder.slice(0, maxChars - 1) + "-");
      remainder = remainder.slice(maxChars - 1);
    }
    current = remainder;
  });

  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

function formatUtcStamp(isoValue) {
  const value = asString(isoValue) || new Date().toISOString();
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;

  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mm} UTC`;
}

function toListStrings(value, fallback = []) {
  if (Array.isArray(value)) {
    const list = value.map((entry) => toAsciiText(entry)).filter(Boolean);
    return list.length ? list : fallback;
  }
  const raw = asString(value);
  if (!raw) return fallback;
  const list = raw
    .split(/\n|;/g)
    .map((entry) => toAsciiText(entry))
    .filter(Boolean);
  return list.length ? list : fallback;
}

function parseFirstNumber(value, fallback = 0) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const raw = toAsciiText(value);
  if (!raw) return fallback;

  const directNumeric = Number(raw.replace(/,/g, ""));
  if (Number.isFinite(directNumeric)) return directNumeric;

  const text = raw.replace(/[−–—]/g, "-");
  const patterns = [
    /[+-]\$?\s*\d+(?:,\d{3})*(?:\.\d+)?[kKmMbB]?/,
    /\$?\s*\d{1,3}(?:,\d{3})+(?:\.\d+)?[kKmMbB]?/,
    /[+-]?\$?\s*\d+(?:\.\d+)?[kKmMbB]?/,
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

function extractWindowDaysFromText(value, fallback = 0) {
  const text = toAsciiText(value).toLowerCase();
  if (!text) return fallback;
  const patterns = [
    /last\s+(\d+)\s+days?/,
    /over\s+(\d+)\s+days?/,
    /(\d+)\s*\/\s*days?/,
    /(\d+)\s+days?/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match && match[1]) {
      const parsed = Math.round(parseFirstNumber(match[1], NaN));
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return fallback;
}

function averageConfidence(values = [], fallback = 0) {
  const list = (Array.isArray(values) ? values : [])
    .map((entry) => parseFirstNumber(entry, NaN))
    .filter((entry) => Number.isFinite(entry));
  if (!list.length) return fallback;
  return list.reduce((sum, entry) => sum + entry, 0) / list.length;
}

function riskToScore(value) {
  const raw = toAsciiText(value).toLowerCase();
  if (!raw) return 0.45;
  if (raw.includes("low")) return 1;
  if (raw.includes("medium")) return 0.65;
  if (raw.includes("high")) return 0.25;
  if (raw.includes("block")) return 0.1;
  if (raw.includes("review")) return 0.45;
  return 0.5;
}

function formatDeltaPp(value, fallback = "") {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  const rounded = Math.round(numeric * 10) / 10;
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded}pp`;
}

function formatSignedNumber(value, decimals = 0) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "0";
  const rounded = Number(numeric.toFixed(Math.max(0, decimals)));
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded}`;
}

function formatSignedUsd(value) {
  const numeric = Math.round(parseFirstNumber(value, 0));
  const sign = numeric > 0 ? "+" : "";
  const prefix = numeric < 0 ? "-" : sign;
  return `${prefix}$${Math.abs(numeric).toLocaleString("en-US")}`;
}

function formatUsd(value) {
  const numeric = Math.round(parseFirstNumber(value, 0));
  return `$${Math.abs(numeric).toLocaleString("en-US")}`;
}

function formatSignedPercent(value, decimals = 1) {
  const numeric = parseFirstNumber(value, NaN);
  if (!Number.isFinite(numeric)) return "";
  const rounded = Number(numeric.toFixed(Math.max(0, decimals)));
  const sign = rounded > 0 ? "+" : rounded < 0 ? "-" : "";
  return `${sign}${Math.abs(rounded).toFixed(Math.max(0, decimals))}%`;
}

function formatUsdWithPercent(value, baseline = 0) {
  const usd = Math.round(parseFirstNumber(value, 0));
  const signedUsd = formatSignedUsd(usd);
  const denom = Math.max(1, Math.abs(Math.round(parseFirstNumber(baseline, 0))));
  if (!denom) return signedUsd;
  const pct = (usd / denom) * 100;
  if (!Number.isFinite(pct)) return signedUsd;
  return `${signedUsd} (~ ${formatSignedPercent(pct, 1)})`;
}

function isNormalizedImpactText(value) {
  const raw = toAsciiText(value).toLowerCase();
  if (!raw) return false;
  return /per\s*\$?1,?000\s+baseline\s+revenue/.test(raw)
    || /\/\s*\$?1,?000\b/.test(raw)
    || /\$?1,?000\s+baseline\s+revenue\s+reference/.test(raw)
    || /normalized/.test(raw);
}

function formatPerThousandImpact(value) {
  const usd = Math.round(parseFirstNumber(value, 0));
  return `${formatSignedUsd(usd)} per $1,000 baseline revenue`;
}

function normalizeOptionRows(rawOptions, defaultRecommendedId = "option_a") {
  const fallbackOptions = [
    {
      id: "option_a",
      label: "A",
      summary: "Burst packs only (manual top-up, no automatic overage billing)",
      expectedImpact: "+$220 per $1,000 baseline revenue",
      confidence: "66%",
      risk: "Low",
      decision: "Not selected",
      rationale: "Keeps billing predictable but leaves material expansion upside uncaptured in over-capacity cohorts.",
    },
    {
      id: "option_b",
      label: "B",
      summary: "Automatic overage billing above monthly plan capacity",
      expectedImpact: "+$480 per $1,000 baseline revenue",
      confidence: "58%",
      risk: "High",
      decision: "Not selected",
      rationale: "Highest upside but fails no-surprise billing tolerance for current customer policy constraints.",
    },
    {
      id: "option_c",
      label: "C",
      summary: "Hybrid policy (burst default + optional capped automatic overage)",
      expectedImpact: "+$380 per $1,000 baseline revenue",
      confidence: "74%",
      risk: "Low",
      decision: "Recommended",
      rationale: "Best expansion upside that still satisfies no-surprise billing, churn, and support-SLA guardrails.",
    },
  ];

  const source = Array.isArray(rawOptions) && rawOptions.length ? rawOptions.slice(0, 6) : fallbackOptions;
  let recommendedId = toAsciiText(defaultRecommendedId, "option_a");

  const rows = source.map((option, idx) => {
    const fallbackLabel = String.fromCharCode(65 + idx);
    const fallbackId = `option_${fallbackLabel.toLowerCase()}`;
    if (typeof option === "string") {
      return {
        id: fallbackId,
        label: fallbackLabel,
        summary: toAsciiText(option, `Option ${fallbackLabel}`),
        expectedImpact: "Pending estimate",
        confidence: "Pending",
        risk: "Review",
        decision: idx === 0 ? "Recommended" : "Not selected",
        rationale: "Submitted candidate included in this packet comparison.",
      };
    }

    const entry = option && typeof option === "object" ? option : {};
    const id = toAsciiText(entry.id, fallbackId);
    const decision = toAsciiText(entry.decision, "");
    if (decision.toLowerCase().includes("recommend")) {
      recommendedId = id;
    }

    return {
      id,
      label: toAsciiText(entry.label, fallbackLabel),
      summary: toAsciiText(entry.summary || entry.name || entry.option || entry.title, `Option ${fallbackLabel}`),
      expectedImpact: toAsciiText(entry.expectedImpact || entry.kpiImpact || entry.impact, "Pending estimate"),
      expectedImpactUsd: parseFirstNumber(entry.expectedImpactUsd ?? entry.expected_impact_usd, NaN),
      impactEstimateBacked: asBooleanFlag(entry.impactEstimateBacked ?? entry.impact_estimate_backed, false),
      impactEstimateSource: toAsciiText(entry.impactEstimateSource || entry.impact_estimate_source),
      impactEstimateSourceRef: toAsciiText(entry.impactEstimateSourceRef || entry.impact_estimate_source_ref),
      impactEstimateSummary: toAsciiText(entry.impactEstimateSummary || entry.impact_estimate_summary),
      forecastP10Usd: parseFirstNumber(entry.forecastP10Usd ?? entry.forecast_p10_usd, NaN),
      forecastP50Usd: parseFirstNumber(entry.forecastP50Usd ?? entry.forecast_p50_usd, NaN),
      forecastP90Usd: parseFirstNumber(entry.forecastP90Usd ?? entry.forecast_p90_usd, NaN),
      forecastWindowDays: parseFirstNumber(entry.forecastWindowDays ?? entry.forecast_window_days, NaN),
      forecastUnit: toAsciiText(entry.forecastUnit || entry.forecast_unit),
      confidence: toAsciiText(entry.confidence, "Pending"),
      confidencePct: parseFirstNumber(entry.confidencePct ?? entry.confidence_pct ?? entry.confidence, NaN),
      risk: toAsciiText(entry.risk || entry.riskLevel, "Review"),
      decisionScore: parseFirstNumber(entry.decisionScore ?? entry.decision_score ?? entry.score, NaN),
      decisionScoreRaw: parseFirstNumber(entry.decisionScoreRaw ?? entry.decision_score_raw ?? entry.scoreRaw ?? entry.score_raw, NaN),
      decision: decision || (idx === 0 ? "Recommended" : "Not selected"),
      rationale: toAsciiText(
        entry.rationale,
        idx === 0
          ? "Selected for highest expected KPI lift with acceptable operational risk."
          : "Not selected after tradeoff review against the winning candidate."
      ),
    };
  });

  const explicitWinner = rows.find((row) => row.id === recommendedId);
  if (!explicitWinner) recommendedId = rows[0]?.id || "option_a";

  rows.forEach((row) => {
    const isWinner = row.id === recommendedId;
    if (!asString(row.decision)) {
      row.decision = isWinner ? "Recommended" : "Not selected";
    } else if (isWinner && !row.decision.toLowerCase().includes("recommend")) {
      row.decision = "Recommended";
    } else if (!isWinner && row.decision.toLowerCase().includes("recommend")) {
      row.decision = "Not selected";
    }
  });

  return { rows, recommendedId };
}

function hostFromUrl(value) {
  const raw = asString(value);
  if (!raw) return "";
  try {
    return new URL(raw).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

function ensureHttpUrl(value, fallback = "") {
  const raw = toAsciiText(value);
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^[a-z0-9.-]+\.[a-z]{2,}([/?#].*)?$/i.test(raw)) return `https://${raw}`;
  return toAsciiText(fallback);
}

function isBlockedEvidenceUrl(url = "") {
  const domain = hostFromUrl(ensureHttpUrl(url, ""));
  if (!domain) return true;
  if (BLOCKED_EVIDENCE_DOMAINS.has(domain)) return true;
  if (domain.includes("internal_document")) return true;
  return false;
}

function isGenericEvidenceText(value = "") {
  const text = toAsciiText(value).replace(/\s+/g, " ").trim();
  if (!text) return true;
  if (text.length < 24) return true;
  return GENERIC_EVIDENCE_PATTERNS.some((pattern) => pattern.test(text));
}

function tokenOverlapScore(claim = "", evidence = "") {
  const claimTokens = toAsciiText(claim)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4)
    .slice(0, 24);
  if (!claimTokens.length) return 0;
  const corpus = toAsciiText(evidence).toLowerCase();
  let overlap = 0;
  claimTokens.forEach((token) => {
    if (corpus.includes(token)) overlap += 1;
  });
  return overlap;
}

function isExecutiveClaimReady(entry = {}) {
  const item = entry && typeof entry === "object" ? entry : {};
  const claim = toAsciiText(item.claim);
  const sourceUrl = ensureHttpUrl(item.sourceUrl || item.url || item.link, "");
  const quote = toAsciiText(item.quote);
  const relevance = toAsciiText(item.relevance);
  const overlap = parseFirstNumber(
    item.claimMatchScore,
    tokenOverlapScore(claim, `${quote} ${relevance} ${toAsciiText(item.sourceTitle || item.title)} ${sourceUrl}`)
  );
  const sourceCategory = normalizeEvidenceCategory(item.sourceCategory || item.source_category || item.evidenceTier || item.evidence_tier);
  if (!claim || !sourceUrl || !quote || !relevance) return false;
  if (isBlockedEvidenceUrl(sourceUrl)) return false;
  if (isGenericEvidenceText(quote) || isGenericEvidenceText(relevance)) return false;
  if (sourceCategory === "model_inference") return false;
  if (overlap < 1) return false;
  return true;
}

function isPlaceholderName(value, placeholders = []) {
  const normalized = toAsciiText(value).toLowerCase();
  if (!normalized) return true;
  return placeholders.some((entry) => normalized === entry || normalized.includes(entry));
}

function toIsoDate(isoValue, fallback = new Date().toISOString()) {
  const date = new Date(asString(isoValue) || fallback);
  if (!Number.isFinite(date.getTime())) return new Date(fallback).toISOString().slice(0, 10);
  return date.toISOString().slice(0, 10);
}

function isoDatePlus(isoValue, days = 0) {
  const date = new Date(asString(isoValue) || Date.now());
  if (!Number.isFinite(date.getTime())) return toIsoDate(isoValue);
  date.setUTCDate(date.getUTCDate() + Math.round(Number(days) || 0));
  return date.toISOString().slice(0, 10);
}

function normalizeCitationRows(entries = [], limit = 10) {
  if (!Array.isArray(entries)) return [];
  const rows = entries
    .map((entry, idx) => {
      if (typeof entry === "string") {
        const title = toAsciiText(entry);
        if (!title) return null;
        return { title, url: "", quote: "", reasoningLines: [] };
      }
      const item = entry && typeof entry === "object" ? entry : {};
      const title = toAsciiText(item.title || item.name || `source_${idx + 1}`);
      const url = toAsciiText(item.url || "");
      const quote = toAsciiText(item.quote || item.excerpt || item.snippet || "");
      const reasoningLines = Array.isArray(item.reasoningLines || item.reasoning_lines)
        ? (item.reasoningLines || item.reasoning_lines).map((line) => toAsciiText(line)).filter(Boolean).slice(0, 4)
        : [];
      if (!title && !url) return null;
      return { title: title || url, url, quote, reasoningLines };
    })
    .filter(Boolean)
    .slice(0, limit);

  const deduped = [];
  const seen = new Set();
  rows.forEach((entry) => {
    const key = `${entry.title}|${entry.url}`;
    if (seen.has(key)) return;
    seen.add(key);
    deduped.push(entry);
  });
  return deduped;
}

function normalizeEvidenceTier(value = "") {
  const tier = toAsciiText(value).toLowerCase();
  if (tier === "company_data" || tier === "company" || tier === "internal" || tier === "tier1") return "measured";
  if (tier === "external_benchmark" || tier === "benchmark" || tier === "tier2") return "external";
  if (tier === "market_signal" || tier === "market" || tier === "tier3") return "market_signal";
  if (tier === "model_inference" || tier === "tier4" || tier === "model") return "model_inferred";
  if (tier === "measured") return "measured";
  if (tier === "external") return "external";
  if (tier === "market_signal") return "market_signal";
  if (tier === "model_inferred") return "model_inferred";
  return "";
}

function inferEvidenceTier({ explicitTier = "", sourceType = "", sourceUrl = "", sourceTitle = "" } = {}) {
  const explicit = normalizeEvidenceTier(explicitTier);
  if (explicit) return explicit;

  const type = toAsciiText(sourceType).toLowerCase();
  const url = ensureHttpUrl(sourceUrl, "");
  const title = toAsciiText(sourceTitle).toLowerCase();

  if (
    /(metric|telemetry|observability|warehouse|internal|kpi)/.test(type) ||
    /\/api\/metrics\b/.test(url) ||
    /\b(metric|kpi|telemetry)\b/.test(title)
  ) {
    return "measured";
  }

  if (
    /(runtime|inference|model|llm)/.test(type) ||
    /\/api\/decide\b/.test(url) ||
    /\bruntime\b/.test(title)
  ) {
    return "model_inferred";
  }

  if (/(blog|press|news|community|reddit|forum|social|signal)/.test(type) || /(blog|news|insight|community)/.test(title)) {
    return "market_signal";
  }

  if (url) return "external";
  return "model_inferred";
}

function normalizeEvidenceCategory(value = "") {
  const raw = toAsciiText(value).toLowerCase();
  if (!raw) return "";
  if (["company_data", "company", "internal", "measured", "tier1", "internal_metric", "internal_metrics"].includes(raw)) {
    return "company_data";
  }
  if (["external_benchmark", "external", "benchmark", "competitor", "tier2"].includes(raw)) return "external_benchmark";
  if (["market_signal", "market", "signal", "tier3", "blog"].includes(raw)) return "market_signal";
  if (["model_inference", "model", "runtime", "inference", "tier4", "model_inferred", "llm"].includes(raw)) {
    return "model_inference";
  }
  return "";
}

function evidenceCategoryMeta(category = "") {
  const normalized = normalizeEvidenceCategory(category);
  if (normalized && EVIDENCE_CATEGORY_META[normalized]) return EVIDENCE_CATEGORY_META[normalized];
  return EVIDENCE_CATEGORY_META.model_inference;
}

function evidenceTierLabel(category = "") {
  return evidenceCategoryMeta(category).tierLabel;
}

function evidenceTypeLabel(category = "") {
  return evidenceCategoryMeta(category).typeLabel;
}

function evidenceCategoryShortLabel(category = "") {
  return evidenceCategoryMeta(category).shortLabel;
}

function inferEvidenceCategory({
  explicitCategory = "",
  explicitTier = "",
  sourceType = "",
  sourceUrl = "",
  sourceTitle = "",
  companyHost = "",
} = {}) {
  const explicit = normalizeEvidenceCategory(explicitCategory) || normalizeEvidenceCategory(explicitTier);
  if (explicit) return explicit;

  const tier = normalizeEvidenceTier(explicitTier);
  if (tier === "measured") return "company_data";
  if (tier === "external") return "external_benchmark";
  if (tier === "market_signal") return "market_signal";
  if (tier === "model_inferred") return "model_inference";

  const type = toAsciiText(sourceType).toLowerCase();
  const url = ensureHttpUrl(sourceUrl, "");
  const title = toAsciiText(sourceTitle).toLowerCase();
  const domain = hostFromUrl(url);
  const normalizedCompanyHost = toAsciiText(companyHost).replace(/^www\./i, "").toLowerCase();

  if (/(runtime|inference|model|llm)/.test(type) || /\/api\/decide\b/.test(url)) return "model_inference";
  if (/(metric|telemetry|warehouse|internal|observability|kpi|billing_ledger|event_log|data_warehouse)/.test(type)) {
    return "company_data";
  }
  if (/(competitor|benchmark|peer|external)/.test(type)) return "external_benchmark";
  if (/(market|signal|news|blog|press|community|forum)/.test(type)) return "market_signal";

  if (normalizedCompanyHost && domain && domain === normalizedCompanyHost) {
    if (/\/api\/(metrics|events|internal|analytics)\b/.test(url) || /(metric|telemetry|analytics)/.test(title)) {
      return "company_data";
    }
    return "market_signal";
  }
  if (domain && /\/(blog|news|insights|community|forum)(\/|$)/.test(url)) return "market_signal";
  if (domain) return "external_benchmark";
  return "model_inference";
}

function evidenceSourceOrigin({ sourceUrl = "", sourceTitle = "", sourceCategory = "", sourceType = "" } = {}) {
  const category = normalizeEvidenceCategory(sourceCategory);
  const url = ensureHttpUrl(sourceUrl, "");
  if (url) return url;
  if (category === "model_inference") return "Decide runtime model";
  const type = toAsciiText(sourceType);
  if (type) return type;
  return toAsciiText(sourceTitle, "Unknown origin");
}

function buildEvidenceDiversity(rows = []) {
  const counts = {
    company_data: 0,
    external_benchmark: 0,
    market_signal: 0,
    model_inference: 0,
  };
  const list = Array.isArray(rows) ? rows : [];
  list.forEach((entry) => {
    const item = entry && typeof entry === "object" ? entry : {};
    const category = normalizeEvidenceCategory(item.sourceCategory || item.source_category);
    const key = category || "model_inference";
    counts[key] += 1;
  });
  return {
    total: list.length,
    counts,
    summary: EVIDENCE_CATEGORY_SEQUENCE.map((key) => `${evidenceCategoryShortLabel(key)} ${counts[key]}`).join(" | "),
  };
}

function buildEvidenceClaims({ inputClaims, whyChosen, confidenceDrivers, citationPool, fallbackSourceUrl, companyHost = "" }) {
  const explicit = Array.isArray(inputClaims)
    ? inputClaims
        .map((entry) => {
        const item = entry && typeof entry === "object" ? entry : {};
        const claim = toAsciiText(item.claim || item.statement);
        const title = toAsciiText(item.title || item.sourceTitle || "source");
        const url = ensureHttpUrl(item.url, fallbackSourceUrl);
        const quote = toAsciiText(item.quote || item.excerpt || claim);
        const sourceType = toAsciiText(item.sourceType || item.source_type || "");
        const evidenceTier = inferEvidenceTier({
          explicitTier: item.evidenceTier || item.evidence_tier,
          sourceType,
          sourceUrl: url,
          sourceTitle: title,
        });
        const sourceCategory = inferEvidenceCategory({
          explicitCategory: item.sourceCategory || item.source_category,
          explicitTier: item.evidenceTier || item.evidence_tier || evidenceTier,
          sourceType,
          sourceUrl: url,
          sourceTitle: title,
          companyHost,
        });
        if (!claim) return null;
        return {
          claim,
          title,
          url,
          quote,
          sourceTitle: title,
          sourceUrl: url,
          sourceType,
          sourceCategory,
          source_category: sourceCategory,
          sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
          evidenceTierLabel: evidenceTierLabel(sourceCategory),
          sourceOrigin: evidenceSourceOrigin({ sourceUrl: url, sourceTitle: title, sourceCategory, sourceType }),
          evidenceTier,
          evidence_tier: evidenceTier,
        };
        })
        .filter(Boolean)
        .slice(0, 4)
    : [];
  if (explicit.length) return explicit;

  const companyDomain = toAsciiText(companyHost).replace(/^www\./i, "").toLowerCase();
  return normalizeCitationRows(citationPool, 6)
    .map((source) => {
      const item = source && typeof source === "object" ? source : {};
      const sourceTitle = toAsciiText(item.title || item.name, "runtime_source");
      const sourceUrl = ensureHttpUrl(item.url, fallbackSourceUrl);
      const sourceType = toAsciiText(item.sourceType || item.source_type || "");
      const evidenceTier = inferEvidenceTier({
        explicitTier: item.evidenceTier || item.evidence_tier,
        sourceType,
        sourceUrl,
        sourceTitle,
      });
      const sourceCategory = inferEvidenceCategory({
        explicitCategory: item.sourceCategory || item.source_category,
        explicitTier: item.evidenceTier || item.evidence_tier || evidenceTier,
        sourceType,
        sourceUrl,
        sourceTitle,
        companyHost,
      });
      const sourceDomain = hostFromUrl(sourceUrl);
      const reasoningLines = Array.isArray(item.reasoningLines || item.reasoning_lines)
        ? (item.reasoningLines || item.reasoning_lines).map((line) => toAsciiText(line)).filter(Boolean)
        : [];
      if (!sourceUrl) return null;
      if (sourceCategory === "model_inference") return null;
      if (companyDomain && sourceDomain && sourceDomain === companyDomain) return null;
      const quote = toAsciiText(item.quote || item.excerpt || item.snippet || reasoningLines[0], "");
      const relevance = toAsciiText(
        item.relevance || item.reason || item.reasoning || reasoningLines[1] || reasoningLines[0],
        "Used to support the recommendation and guardrail checks."
      );
      const claim = compactDigestText(
        item.claim || item.statement || reasoningLines[0] || quote || sourceTitle,
        160,
        sourceTitle
      );
      if (!claim || !quote || !relevance) return null;
      return {
        claim,
        title: sourceTitle,
        url: sourceUrl,
        quote,
        sourceTitle,
        sourceUrl,
        sourceType,
        sourceCategory,
        source_category: sourceCategory,
        sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
        evidenceTierLabel: evidenceTierLabel(sourceCategory),
        sourceOrigin: evidenceSourceOrigin({ sourceUrl, sourceTitle, sourceCategory, sourceType }),
        evidenceTier,
        evidence_tier: evidenceTier,
      };
    })
    .filter(Boolean)
    .slice(0, 4);
}

function compactDigestText(value, maxChars = 128, fallback = "") {
  const clean = toAsciiText(value, fallback);
  if (!clean) return fallback;
  if (clean.length <= maxChars) return clean;
  const clipped = clean.slice(0, maxChars).replace(/\s+\S*$/, "").trim();
  return `${clipped.replace(/[.,;:]+$/, "").trim()}.`;
}

function normalizeSourceDigestRows(entries = [], fallbackSourceUrl = "", companyHost = "") {
  if (!Array.isArray(entries)) return [];
  const rows = entries
    .map((entry, idx) => {
      if (typeof entry === "string") {
        const summary = compactDigestText(entry, 120, "Evidence excerpt captured for this packet.");
        const sourceCategory = "model_inference";
        return {
          title: `source_${idx + 1}`,
          url: "",
          summary,
          relevance: "Used as supporting evidence for this decision packet.",
          domain: "",
          sourceType: "model_inference",
          sourceCategory,
          source_category: sourceCategory,
          sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
          evidenceTierLabel: evidenceTierLabel(sourceCategory),
          sourceOrigin: evidenceSourceOrigin({
            sourceUrl: "",
            sourceTitle: `source_${idx + 1}`,
            sourceCategory,
            sourceType: "model_inference",
          }),
        };
      }
      const item = entry && typeof entry === "object" ? entry : {};
      const title = toAsciiText(item.title || item.name || item.source || `source_${idx + 1}`);
      const url = ensureHttpUrl(item.url || item.link || "", fallbackSourceUrl);
      const sourceType = toAsciiText(item.sourceType || item.source_type || item.type || "");
      const inferredTier = inferEvidenceTier({
        explicitTier: item.evidenceTier || item.evidence_tier,
        sourceType,
        sourceUrl: url,
        sourceTitle: title,
      });
      const sourceCategory = inferEvidenceCategory({
        explicitCategory: item.sourceCategory || item.source_category,
        explicitTier: item.evidenceTier || item.evidence_tier || inferredTier,
        sourceType,
        sourceUrl: url,
        sourceTitle: title,
        companyHost,
      });
      const summary = compactDigestText(
        item.summary || item.quote || item.excerpt || item.snippet,
        120,
        "Evidence excerpt captured for this packet."
      );
      const relevance = compactDigestText(
        item.relevance || item.reason || item.reasoning || item.claim,
        120,
        "Used to support the recommendation and guardrail checks."
      );
      if (!title && !url && !summary) return null;
      return {
        title: title || hostFromUrl(url) || `source_${idx + 1}`,
        url,
        summary,
        relevance,
        domain: hostFromUrl(url),
        sourceType: sourceType || sourceCategory,
        sourceCategory,
        source_category: sourceCategory,
        sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
        evidenceTierLabel: evidenceTierLabel(sourceCategory),
        sourceOrigin: evidenceSourceOrigin({
          sourceUrl: url,
          sourceTitle: title || hostFromUrl(url) || `source_${idx + 1}`,
          sourceCategory,
          sourceType: sourceType || sourceCategory,
        }),
      };
    })
    .filter(Boolean);

  const deduped = [];
  const seen = new Set();
  rows.forEach((entry) => {
    const key = `${entry.title}|${entry.url}|${entry.summary}`;
    if (seen.has(key)) return;
    seen.add(key);
    deduped.push(entry);
  });
  return deduped;
}

function buildSourceDigests({
  inputDigests,
  runtimeCitations = [],
  marketEvidenceCitations = [],
  packetSources = [],
  fallbackSourceUrl = "",
  companyHost = "",
}) {
  const explicit = normalizeSourceDigestRows(inputDigests, fallbackSourceUrl, companyHost);
  const companyDomain = toAsciiText(companyHost).replace(/^www\./i, "").toLowerCase();
  const isPublicDigest = (entry = {}) => {
    const item = entry && typeof entry === "object" ? entry : {};
    const sourceCategory = normalizeEvidenceCategory(item.sourceCategory || item.source_category || item.evidenceTier || item.evidence_tier);
    const url = ensureHttpUrl(item.url, "");
    const domain = hostFromUrl(url);
    const sourceKind = toAsciiText(item.sourceKind).toLowerCase();
    if (sourceKind === "provenance") return false;
    if (sourceCategory === "model_inference") return false;
    if (companyDomain && domain && domain === companyDomain && sourceCategory !== "company_data") return false;
    return Boolean(item.title || url || item.summary);
  };
  if (explicit.length) {
    const publicExplicit = explicit.filter(isPublicDigest);
    if (publicExplicit.length) return publicExplicit;
  }

  const seeded = [
    ...normalizeCitationRows(runtimeCitations, 8).map((entry) => ({ ...entry, sourceKind: "runtime" })),
    ...normalizeCitationRows(marketEvidenceCitations, 8).map((entry) => ({ ...entry, sourceKind: "market" })),
    ...normalizeCitationRows(packetSources, 8).map((entry) => ({ ...entry, sourceKind: "provenance" })),
  ];

  const rows = seeded
    .map((entry, idx) => {
      const reasoning = Array.isArray(entry.reasoningLines)
        ? entry.reasoningLines.map((line) => toAsciiText(line)).filter(Boolean)
        : [];
      const url = ensureHttpUrl(entry.url, fallbackSourceUrl);
      const title = toAsciiText(entry.title || entry.name || hostFromUrl(url) || `source_${idx + 1}`);
      const sourceType = toAsciiText(
        entry.sourceType || entry.source_type || (entry.sourceKind === "market" ? "external_benchmark" : "")
      );
      const inferredTier = inferEvidenceTier({
        explicitTier: entry.evidenceTier || entry.evidence_tier,
        sourceType,
        sourceUrl: url,
        sourceTitle: title,
      });
      const sourceCategory = inferEvidenceCategory({
        explicitCategory: entry.sourceCategory || entry.source_category,
        explicitTier: entry.evidenceTier || entry.evidence_tier || inferredTier,
        sourceType,
        sourceUrl: url,
        sourceTitle: title,
        companyHost,
      });
      const summary = compactDigestText(
        entry.quote || reasoning[0],
        120,
        "Evidence excerpt captured for this packet."
      );
      const defaultRelevance =
        entry.sourceKind === "market"
          ? "Used for external pricing and packaging comparison in this decision window."
          : entry.sourceKind === "provenance"
            ? "Used for runtime provenance and reproducibility checks."
            : "Used by decide runtime to support option ranking and guardrail fit.";
      const relevance = compactDigestText(reasoning[1] || reasoning[0], 120, defaultRelevance);
      return {
        title,
        url,
        summary,
        relevance,
        domain: hostFromUrl(url),
        sourceKind: entry.sourceKind,
        sourceType: sourceType || sourceCategory,
        sourceCategory,
        source_category: sourceCategory,
        sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
        evidenceTierLabel: evidenceTierLabel(sourceCategory),
        sourceOrigin: evidenceSourceOrigin({ sourceUrl: url, sourceTitle: title, sourceCategory, sourceType }),
      };
    })
    .filter(isPublicDigest);

  const deduped = [];
  const seen = new Set();
  rows.forEach((entry) => {
    const key = `${entry.title}|${entry.url}`;
    if (seen.has(key)) return;
    seen.add(key);
    deduped.push(entry);
  });
  return deduped;
}

function asBooleanFlag(value, fallback = false) {
  if (typeof value === "boolean") return value;
  const raw = toAsciiText(String(value || "")).toLowerCase();
  if (!raw) return fallback;
  if (["1", "true", "yes", "y", "on"].includes(raw)) return true;
  if (["0", "false", "no", "n", "off"].includes(raw)) return false;
  return fallback;
}

function firstPresentValue(...values) {
  for (const value of values) {
    if (value === undefined || value === null) continue;
    if (typeof value === "string" && !value.trim()) continue;
    return value;
  }
  return undefined;
}

function isQuantitativeImpactText(value = "") {
  const text = toAsciiText(value);
  if (!text) return false;
  if (/withheld|pending system-backed forecast|pending estimate/i.test(text)) return false;
  return (
    /[+-]?\$\s*\d/.test(text) ||
    /\bP10\b|\bP50\b|\bP90\b/i.test(text) ||
    /\bper\s*\$?1,?000\b/i.test(text) ||
    /normalized illustrative/i.test(text)
  );
}

function hasExplicitQuantitativeImpact(input = {}, incomingPacketV2 = null, optionRows = []) {
  const explicitNumbers = [
    input.expectedKpiDeltaUsd45d,
    input.forecast_p10,
    input.forecast_p50,
    input.forecast_p90,
    input.forecast?.p10,
    input.forecast?.p50,
    input.forecast?.p90,
    incomingPacketV2?.core?.recommendation?.expected_delta_usd_45d,
  ];
  if (
    explicitNumbers.some((value) => {
      const numeric = parseFirstNumber(value, NaN);
      return Number.isFinite(numeric) && numeric !== 0;
    })
  ) {
    return true;
  }

  const explicitTexts = [
    input.expectedImpact,
    input.metricTarget,
    input.metricSuccessThreshold,
    ...(Array.isArray(optionRows) ? optionRows.map((option) => option?.expectedImpact) : []),
  ]
    .map((value) => toAsciiText(value))
    .filter(Boolean);

  return explicitTexts.some((value) => {
    return isQuantitativeImpactText(value);
  });
}

function preserveQualitativeImpactText(value = "", fallback = "") {
  const text = toAsciiText(value);
  if (!text) return fallback;
  return isQuantitativeImpactText(text) ? fallback : text;
}

function resolveImpactEstimateContext({ input = {}, incomingPacketV2 = null, optionRows = [] } = {}) {
  const explicitBacked = firstPresentValue(
    incomingPacketV2?.core?.recommendation?.impact_estimate_backed,
    incomingPacketV2?.core?.recommendation?.expected_delta_backed,
    input.impactEstimateBacked,
    input.impact_estimate_backed
  );
  const generatedBy = toAsciiText(incomingPacketV2?.provenance?.generated_by).toLowerCase();
  const backed =
    explicitBacked !== undefined
      ? asBooleanFlag(explicitBacked, false)
      : generatedBy.includes("krafthaus/live-case-generator")
        ? false
        : false;
  const source = toAsciiText(
    firstPresentValue(
      incomingPacketV2?.core?.recommendation?.impact_estimate_source,
      incomingPacketV2?.core?.recommendation?.expected_delta_source,
      input.impactEstimateSource,
      input.impact_estimate_source
    ),
    backed ? "explicit_payload" : "withheld_unverified"
  );
  const summary = toAsciiText(
    firstPresentValue(
      incomingPacketV2?.core?.recommendation?.impact_estimate_summary,
      input.impactEstimateSummary,
      input.impact_estimate_summary
    ),
    IMPACT_WITHHELD_TEXT
  );
  return {
    backed,
    source,
    summary: backed ? summary || "" : summary,
  };
}

function hasQuantitativeImpactEstimate(payload = {}) {
  return asBooleanFlag(firstPresentValue(payload.impactEstimateBacked, payload.impact_estimate_backed), false);
}

function impactEstimateSummaryText(payload = {}) {
  return toAsciiText(
    firstPresentValue(payload.impactEstimateSummary, payload.impact_estimate_summary),
    IMPACT_WITHHELD_TEXT
  );
}

function memoOptionRankingSubtitle(payload = {}) {
  const explicit = toAsciiText(firstPresentValue(payload.optionRankingSubtitle, payload.option_ranking_subtitle));
  if (explicit) return explicit;

  const normalized = asBooleanFlag(firstPresentValue(payload.useNormalizedImpact, payload.use_normalized_impact), false);
  if (normalized) return "Impact normalized per $1,000 baseline revenue";
  if (!hasQuantitativeImpactEstimate(payload)) return "Ranked on score, confidence, and guardrails";
  return "Impact shown against the stated KPI baseline";
}

function scoreLabel(pct) {
  const value = clamp(parseFirstNumber(pct, 0), 0, 100);
  if (value >= 82) return "High";
  if (value >= 65) return "Medium";
  return "Low";
}

function normalizeClaimEvidenceLedger(entries = [], fallbackClaims = [], fallbackSourceUrl = "", companyHost = "") {
  if (Array.isArray(entries) && entries.length) {
    return entries
      .map((entry) => {
        const item = entry && typeof entry === "object" ? entry : {};
        const claim = toAsciiText(item.claim || item.statement);
        const sourceTitle = toAsciiText(item.sourceTitle || item.title || "source");
        const sourceUrl = ensureHttpUrl(item.sourceUrl || item.url || item.link, fallbackSourceUrl);
        const sourceType = toAsciiText(item.sourceType, "market");
        const evidenceTier = inferEvidenceTier({
          explicitTier: item.evidenceTier || item.evidence_tier,
          sourceType,
          sourceUrl,
          sourceTitle,
        });
        const sourceCategory = inferEvidenceCategory({
          explicitCategory: item.sourceCategory || item.source_category,
          explicitTier: item.evidenceTier || item.evidence_tier || evidenceTier,
          sourceType,
          sourceUrl,
          sourceTitle,
          companyHost,
        });
        const quote = compactDigestText(item.quote || item.snippet, 140, "");
        const relevance = compactDigestText(item.relevance || item.reasoning, 140, "");
        const hasUrl = Boolean(sourceUrl);
        const hasQuote = Boolean(quote);
        const hasRelevance = Boolean(relevance);
        const completenessPct = Math.round((((hasUrl ? 1 : 0) + (hasQuote ? 1 : 0) + (hasRelevance ? 1 : 0)) / 3) * 100);
        const supportConfidencePct = clamp(parseFirstNumber(item.supportConfidencePct || item.support_confidence_pct, 70), 0, 100);
        const supportConfidenceLabel = toAsciiText(
          item.supportConfidenceLabel,
          supportConfidencePct >= 82 ? "High" : supportConfidencePct >= 65 ? "Medium" : "Low"
        );
        const claimScorePct = clamp(
          parseFirstNumber(item.claimScorePct || item.claim_score_pct, supportConfidencePct * 0.7 + completenessPct * 0.3),
          0,
          100
        );
        const claimScoreLabel = toAsciiText(item.claimScoreLabel, scoreLabel(claimScorePct));
        const missingFields = Array.isArray(item.missingFields)
          ? item.missingFields.map((field) => toAsciiText(field)).filter(Boolean)
          : [!hasUrl ? "url" : "", !hasQuote ? "quote" : "", !hasRelevance ? "relevance" : ""].filter(Boolean);
        if (!claim) return null;
        return {
          claim,
          sourceTitle,
          sourceUrl,
          sourceDomain: toAsciiText(item.sourceDomain || hostFromUrl(sourceUrl)),
          quote: quote || "Evidence excerpt unavailable.",
          relevance: relevance || "Mapped to decision claim.",
          hasUrl,
          hasQuote,
          hasRelevance,
          completenessPct,
          claimScorePct: Math.round(claimScorePct),
          claimScoreLabel,
          missingFields,
          supportConfidencePct: Math.round(supportConfidencePct),
          supportConfidenceLabel,
          sourceType,
          sourceCategory,
          source_category: sourceCategory,
          sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
          evidenceTierLabel: evidenceTierLabel(sourceCategory),
          sourceOrigin: evidenceSourceOrigin({ sourceUrl, sourceTitle, sourceCategory, sourceType }),
          evidenceTier,
          evidence_tier: evidenceTier,
          checkedAt: toAsciiText(item.checkedAt || item.fetchedAt || ""),
        };
      })
      .filter(Boolean)
      ;
  }

  return (Array.isArray(fallbackClaims) ? fallbackClaims : [])
    .map((entry) => {
      const item = entry && typeof entry === "object" ? entry : {};
      const claim = toAsciiText(item.claim);
      if (!claim) return null;
      const sourceUrl = ensureHttpUrl(item.url, fallbackSourceUrl);
      const sourceType = toAsciiText(item.sourceType, "fallback");
      const evidenceTier = inferEvidenceTier({
        explicitTier: item.evidenceTier || item.evidence_tier,
        sourceType,
        sourceUrl,
        sourceTitle: item.title,
      });
      const sourceCategory = inferEvidenceCategory({
        explicitCategory: item.sourceCategory || item.source_category,
        explicitTier: item.evidenceTier || item.evidence_tier || evidenceTier,
        sourceType,
        sourceUrl,
        sourceTitle: item.title,
        companyHost,
      });
      return {
        claim,
        sourceTitle: toAsciiText(item.title, "source"),
        sourceUrl,
        sourceDomain: hostFromUrl(sourceUrl),
        quote: compactDigestText(item.quote, 140, "Evidence excerpt captured."),
        relevance: "Mapped to decision claim.",
        hasUrl: Boolean(sourceUrl),
        hasQuote: true,
        hasRelevance: true,
        completenessPct: sourceUrl ? 100 : 67,
        claimScorePct: sourceUrl ? 68 : 58,
        claimScoreLabel: sourceUrl ? "Medium" : "Low",
        missingFields: sourceUrl ? [] : ["url"],
        supportConfidencePct: 68,
        supportConfidenceLabel: "Medium",
        sourceType,
        sourceCategory,
        source_category: sourceCategory,
        sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
        evidenceTierLabel: evidenceTierLabel(sourceCategory),
        sourceOrigin: evidenceSourceOrigin({
          sourceUrl,
          sourceTitle: toAsciiText(item.title, "source"),
          sourceCategory,
          sourceType,
        }),
        evidenceTier,
        evidence_tier: evidenceTier,
        checkedAt: "",
      };
    })
    .filter(Boolean);
}

function normalizeCompetitiveDiffRows(entries = [], fallbackOptions = [], recommendedOptionId = "") {
  const inputRows = Array.isArray(entries) ? entries : [];
  if (inputRows.length) {
    return inputRows
      .map((entry) => {
        const item = entry && typeof entry === "object" ? entry : {};
        const label = toAsciiText(item.label || item.optionLabel || item.optionId);
        if (!label) return null;
        return {
          label,
          summary: compactDigestText(item.summary, 72, ""),
          call: toAsciiText(item.call, "Alternative"),
          scoreDeltaVsWinner: Number(parseFirstNumber(item.scoreDeltaVsWinner || item.score_delta_vs_winner, 0).toFixed(2)),
          impactDeltaVsWinnerUsd: Math.round(
            parseFirstNumber(item.impactDeltaVsWinnerUsd || item.impact_delta_vs_winner_usd, 0)
          ),
          risk: toAsciiText(item.risk, "n/a"),
          marketAdjustment: Number(parseFirstNumber(item.marketAdjustment || item.market_adjustment, 0).toFixed(2)),
          evidenceReason: compactDigestText(item.evidenceReason, 72, "No differentiated market signal captured."),
        };
      })
      .filter(Boolean)
      .slice(0, 6);
  }

  const options = Array.isArray(fallbackOptions) ? fallbackOptions : [];
  if (!options.length) return [];
  const winner = options.find((option) => option.id === recommendedOptionId) || options[0];
  const winnerScore = parseFirstNumber(winner?.decisionScore, 0);
  const winnerImpact = parseFirstNumber(winner?.expectedImpact, 0);
  return options.slice(0, 6).map((option) => {
    const scoreDeltaVsWinner = Number((parseFirstNumber(option.decisionScore, 0) - winnerScore).toFixed(2));
    const impactDeltaVsWinnerUsd = Math.round(parseFirstNumber(option.expectedImpact, 0) - winnerImpact);
    return {
      label: toAsciiText(option.label),
      summary: compactDigestText(option.summary, 72, ""),
      call: option.id === winner?.id ? "Recommended" : "Alternative",
      scoreDeltaVsWinner,
      impactDeltaVsWinnerUsd,
      risk: toAsciiText(option.risk, "n/a"),
      marketAdjustment: 0,
      evidenceReason: compactDigestText(option.rationale, 72, "Comparative rationale unavailable."),
    };
  });
}

function normalizeExecutiveClaims(entries = [], fallbackLedger = [], companyHost = "") {
  const source = Array.isArray(entries) && entries.length ? entries : Array.isArray(fallbackLedger) ? fallbackLedger : [];
  const normalized = source
    .map((entry) => {
      const item = entry && typeof entry === "object" ? entry : {};
      const claim = compactDigestText(item.claim, 160, "");
      if (!claim) return null;
      const sourceUrl = ensureHttpUrl(item.sourceUrl || item.url || item.link, "");
      const sourceDomain = toAsciiText(item.sourceDomain || hostFromUrl(sourceUrl) || item.sourceTitle || item.title, "source");
      const quote = compactDigestText(item.quote, 120, "");
      const relevance = compactDigestText(item.relevance, 120, "");
      const sourceType = toAsciiText(item.sourceType || item.source_type, "");
      const inferredTier = inferEvidenceTier({
        explicitTier: item.evidenceTier || item.evidence_tier,
        sourceType,
        sourceUrl,
        sourceTitle: sourceDomain,
      });
      const sourceCategory = inferEvidenceCategory({
        explicitCategory: item.sourceCategory || item.source_category,
        explicitTier: item.evidenceTier || item.evidence_tier || inferredTier,
        sourceType,
        sourceUrl,
        sourceTitle: sourceDomain,
        companyHost,
      });
      const supportConfidenceLabel = toAsciiText(item.supportConfidenceLabel || item.claimScoreLabel, "Medium");
      const claimMatchScore = Math.round(
        parseFirstNumber(
          item.claimMatchScore,
          tokenOverlapScore(claim, `${quote} ${relevance} ${sourceDomain} ${sourceUrl}`)
        )
      );
      return {
        claim,
        sourceDomain,
        sourceUrl,
        quote,
        relevance,
        sourceType,
        sourceCategory,
        source_category: sourceCategory,
        sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
        evidenceTierLabel: evidenceTierLabel(sourceCategory),
        sourceOrigin: evidenceSourceOrigin({ sourceUrl, sourceTitle: sourceDomain, sourceCategory, sourceType }),
        supportConfidenceLabel,
        claimMatchScore,
      };
    })
    .filter(Boolean);
  const categoryRank = (category) => {
    const normalizedCategory = normalizeEvidenceCategory(category);
    if (normalizedCategory === "company_data") return 4;
    if (normalizedCategory === "external_benchmark") return 3;
    if (normalizedCategory === "market_signal") return 2;
    return 1;
  };
  const strong = normalized
    .filter((entry) => isExecutiveClaimReady(entry))
    .sort((left, right) => {
      const categoryDelta = categoryRank(right.sourceCategory) - categoryRank(left.sourceCategory);
      if (categoryDelta !== 0) return categoryDelta;
      const overlapDelta = parseFirstNumber(right.claimMatchScore, 0) - parseFirstNumber(left.claimMatchScore, 0);
      if (overlapDelta !== 0) return overlapDelta;
      return asString(left.sourceUrl).localeCompare(asString(right.sourceUrl));
    });
  return strong.slice(0, 5);
}

function normalizeEconomicsModel(inputModel = {}, fallback = {}) {
  const model = inputModel && typeof inputModel === "object" ? inputModel : {};
  const fallbackBaseline = Math.max(0, Math.round(parseFirstNumber(fallback.baselineExpansionMrr, 0)));
  const fallbackUplift = Math.max(0, Math.round(parseFirstNumber(fallback.expectedKpiDeltaUsd45d, 0)));
  const upliftP50Usd = Math.max(0, Math.round(parseFirstNumber(model.upliftP50Usd || model.uplift_p50_usd, fallbackUplift)));
  const upliftP10Usd = Math.max(0, Math.round(parseFirstNumber(model.upliftP10Usd || model.uplift_p10_usd, Math.round(upliftP50Usd * 0.45))));
  const upliftP90Usd = Math.max(upliftP50Usd, Math.round(parseFirstNumber(model.upliftP90Usd || model.uplift_p90_usd, Math.round(upliftP50Usd * 1.55))));
  const baselineExpansionMrr = Math.max(0, Math.round(parseFirstNumber(model.baselineExpansionMrr || model.baseline_expansion_mrr, fallbackBaseline)));
  const expectedTargetExpansionMrr = Math.max(
    baselineExpansionMrr,
    Math.round(parseFirstNumber(model.expectedTargetExpansionMrr || model.expected_target_expansion_mrr, baselineExpansionMrr + upliftP50Usd))
  );
  const edgeVsRunnerUpUsd = Math.round(parseFirstNumber(model.edgeVsRunnerUpUsd || model.edge_vs_runner_up_usd, 0));
  const horizonDays = Math.max(1, Math.round(parseFirstNumber(model.horizonDays || model.horizon_days, 45)));
  const confidenceBandLabel = compactDigestText(
    model.confidenceBandLabel || model.confidence_band_label,
    140,
    `P10 ${formatSignedUsd(upliftP10Usd)} | P50 ${formatSignedUsd(upliftP50Usd)} | P90 ${formatSignedUsd(upliftP90Usd)} uplift`
  );
  const narrative = compactDigestText(
    model.narrative,
    180,
    `Economics range (${horizonDays} days): P10 ${formatSignedUsd(upliftP10Usd)}, P50 ${formatSignedUsd(
      upliftP50Usd
    )}, P90 ${formatSignedUsd(upliftP90Usd)} uplift over baseline ${formatSignedUsd(baselineExpansionMrr)}.`
  );
  const assumptions = toListStrings(model.assumptions, Array.isArray(fallback.assumptions) ? fallback.assumptions : []).slice(0, 5);
  return {
    horizonDays,
    baselineExpansionMrr,
    upliftP10Usd,
    upliftP50Usd,
    upliftP90Usd,
    expectedTargetExpansionMrr,
    edgeVsRunnerUpUsd,
    confidenceBandLabel,
    narrative,
    assumptions,
  };
}

function normalizeCompetitorBenchmark(entries = []) {
  if (!Array.isArray(entries) || !entries.length) return [];
  return entries
    .map((entry) => {
      const item = entry && typeof entry === "object" ? entry : {};
      const competitor = toAsciiText(item.competitor || item.name || hostFromUrl(item.url));
      if (!competitor) return null;
      return {
        competitor,
        url: ensureHttpUrl(item.url, ""),
        fetchOk: asBooleanFlag(item.fetchOk, true),
        fetchStatus: Math.max(0, Math.round(parseFirstNumber(item.fetchStatus, 0))),
        fetchError: toAsciiText(item.fetchError),
        usageMentions: Math.max(0, Math.round(parseFirstNumber(item.usageMentions, 0))),
        burstMentions: Math.max(0, Math.round(parseFirstNumber(item.burstMentions, 0))),
        trustMentions: Math.max(0, Math.round(parseFirstNumber(item.trustMentions, 0))),
        demandMentions: Math.max(0, Math.round(parseFirstNumber(item.demandMentions, 0))),
        priceSignals: compactDigestText(item.priceSignals || item.price_points || "none found", 80, "none found"),
        implication: compactDigestText(item.implication, 140, "Mixed pricing signals; validate guardrails in rollout."),
      };
    })
    .filter(Boolean);
}

function normalizeDecisionModel(inputModel = {}, fallback = {}) {
  const model = inputModel && typeof inputModel === "object" ? inputModel : {};
  const fallbackOptions = Array.isArray(fallback.options) ? fallback.options : [];
  const fallbackAssumptions = Array.isArray(fallback.assumptions) ? fallback.assumptions : [];
  const fallbackSensitivity = Array.isArray(fallback.sensitivityCases) ? fallback.sensitivityCases : [];

  const optionBreakdown = Array.isArray(model.optionBreakdown)
    ? model.optionBreakdown
        .map((entry) => {
          const item = entry && typeof entry === "object" ? entry : {};
          return {
            optionId: toAsciiText(item.optionId || item.id),
            label: toAsciiText(item.label),
            summary: compactDigestText(item.summary, 100, ""),
            expectedImpactUsd: Math.round(parseFirstNumber(item.expectedImpactUsd || item.expected_impact_usd, 0)),
            confidencePct: Math.round(clamp(parseFirstNumber(item.confidencePct || item.confidence_pct, 0), 0, 100)),
            risk: toAsciiText(item.risk),
            riskPenalty: Number(parseFirstNumber(item.riskPenalty || item.risk_penalty, 0).toFixed(2)),
            policyPenalty: Number(parseFirstNumber(item.policyPenalty || item.policy_penalty, 0).toFixed(2)),
            marketAdjustment: Number(parseFirstNumber(item.marketAdjustment || item.market_adjustment, 0).toFixed(2)),
            score: Number(parseFirstNumber(item.score, 0).toFixed(2)),
          };
        })
        .filter((entry) => entry.optionId || entry.label)
    : fallbackOptions.map((option) => ({
        optionId: toAsciiText(option.id),
        label: toAsciiText(option.label),
        summary: compactDigestText(option.summary, 100, ""),
        expectedImpactUsd: Math.round(parseFirstNumber(option.expectedImpact, 0)),
        confidencePct: Math.round(clamp(parseFirstNumber(option.confidence, 0), 0, 100)),
        risk: toAsciiText(option.risk),
        riskPenalty: 0,
        policyPenalty: 0,
        marketAdjustment: 0,
        score: Number(parseFirstNumber(option.decisionScore, 0).toFixed(2)),
      }));

  const assumptions = (Array.isArray(model.assumptions) && model.assumptions.length ? model.assumptions : fallbackAssumptions)
    .map((entry) => compactDigestText(entry, 140))
    .filter(Boolean);

  const sensitivity = Array.isArray(model.sensitivity)
    ? model.sensitivity
        .map((entry) => {
          const item = entry && typeof entry === "object" ? entry : {};
          return {
            scenario: toAsciiText(item.scenario, "Scenario"),
            expectedImpactUsd: Math.round(parseFirstNumber(item.expectedImpactUsd || item.expected_impact_usd, 0)),
            trigger: compactDigestText(item.trigger, 120, ""),
            response: compactDigestText(item.response, 120, ""),
          };
        })
        .filter((entry) => entry.scenario)
    : fallbackSensitivity.map((entry) => ({
        scenario: toAsciiText(entry?.scenario, "Scenario"),
        expectedImpactUsd: Math.round(parseFirstNumber(entry?.expectedImpact, 0)),
        trigger: compactDigestText(entry?.trigger, 120, ""),
        response: compactDigestText(entry?.response, 120, ""),
      }));

  const winner = model.winner && typeof model.winner === "object" ? model.winner : {};

  return {
    formula: compactDigestText(
      model.formula,
      220,
      "score = (expected_impact_usd / 100) + (confidence_pct * 0.7) - risk_penalty - policy_penalty + market_adjustment"
    ),
    winner: {
      optionId: toAsciiText(winner.optionId || winner.id),
      summary: compactDigestText(winner.summary, 100, ""),
      score: Number(parseFirstNumber(winner.score, 0).toFixed(2)),
      edgeVsNextBestScore: Number(parseFirstNumber(winner.edgeVsNextBestScore || winner.edge_vs_next_best_score, 0).toFixed(2)),
      edgeVsNextBestImpactUsd: Math.round(parseFirstNumber(winner.edgeVsNextBestImpactUsd || winner.edge_vs_next_best_impact_usd, 0)),
    },
    baselineExpansionMrr: Math.round(parseFirstNumber(model.baselineExpansionMrr || model.baseline_expansion_mrr, 0)),
    targetExpansionMrr: Math.round(parseFirstNumber(model.targetExpansionMrr || model.target_expansion_mrr, 0)),
    assumptions,
    optionBreakdown,
    sensitivity,
  };
}

function buildExecutionPlan({ inputPlan, implementationSteps, owner, generatedAt }) {
  if (Array.isArray(inputPlan) && inputPlan.length) {
    const normalized = inputPlan
      .map((entry, idx) => {
        const item = entry && typeof entry === "object" ? entry : {};
        const action = toAsciiText(item.action || item.step);
        if (!action) return null;
        return {
          owner: toAsciiText(item.owner, idx === 0 ? owner : idx === 1 ? "Billing owner" : "Product ops"),
          dueDate: toAsciiText(item.dueDate || item.due || isoDatePlus(generatedAt, [2, 7, 14][idx] || 14)),
          action,
        };
      })
      .filter(Boolean)
      .slice(0, 4);
    if (normalized.length) return normalized;
  }

  const fallbackOwners = [owner, "Billing owner", "Product ops"];
  return (implementationSteps || []).slice(0, 3).map((step, idx) => {
    const rawAction = toAsciiText(step).replace(/^[A-Za-z][A-Za-z /&-]{1,40}:\s*/, "");
    return {
      owner: fallbackOwners[idx] || owner,
      dueDate: isoDatePlus(generatedAt, [2, 7, 14][idx] || 14),
      action: rawAction,
    };
  });
}

function buildReadoutPlan({ inputPlan, measurementSpec, generatedAt }) {
  if (Array.isArray(inputPlan) && inputPlan.length) {
    const normalized = inputPlan
      .map((entry) => {
        const item = entry && typeof entry === "object" ? entry : {};
        const checkpoint = toAsciiText(item.checkpoint || item.name);
        if (!checkpoint) return null;
        return {
          checkpoint,
          dueDate: toAsciiText(item.dueDate || item.due || ""),
          metric: toAsciiText(item.metric || item.measure || ""),
        };
      })
      .filter(Boolean)
      .slice(0, 4);
    if (normalized.length) return normalized;
  }

  const windowDays = Math.max(14, Math.round(parseFirstNumber(measurementSpec.window, 45)));
  return [
    {
      checkpoint: "Day 7 leading indicators",
      dueDate: isoDatePlus(generatedAt, 7),
      metric: measurementSpec.metric,
    },
    {
      checkpoint: "Day 21 downside check",
      dueDate: isoDatePlus(generatedAt, 21),
      metric: "Churn and support SLA guardrails",
    },
    {
      checkpoint: "Final KPI readout",
      dueDate: isoDatePlus(generatedAt, windowDays),
      metric: `Target check: ${measurementSpec.target}`,
    },
  ];
}

function buildSensitivityCases({ inputCases, expectedDeltaUsd45d, nextBestOption, useNormalizedImpact = false }) {
  if (Array.isArray(inputCases) && inputCases.length) {
    const normalized = inputCases
      .map((entry) => {
        const item = entry && typeof entry === "object" ? entry : {};
        const scenario = toAsciiText(item.scenario || item.name);
        if (!scenario) return null;
        return {
          scenario,
          expectedImpact: toAsciiText(item.expectedImpact || item.impact || ""),
          trigger: toAsciiText(item.trigger || ""),
          response: toAsciiText(item.response || item.action || ""),
        };
      })
      .filter(Boolean)
      .slice(0, 4);
    if (normalized.length) return normalized;
  }

  const baseRaw = Math.round(Number(expectedDeltaUsd45d) || 0);
  const base = Math.max(1, baseRaw);
  const downside = Math.round(base * 0.55);
  const upside = Math.round(base * 1.35);
  const fallbackOption = nextBestOption ? toAsciiText(nextBestOption.summary) : "runner-up option";
  const downsideImpactLabel = baseRaw > 0
    ? useNormalizedImpact
      ? formatPerThousandImpact(downside)
      : `+$${downside.toLocaleString("en-US")} expansion MRR`
    : "Lower-than-expected directional uplift versus baseline";
  const baseImpactLabel = baseRaw > 0
    ? useNormalizedImpact
      ? formatPerThousandImpact(base)
      : `+$${base.toLocaleString("en-US")} expansion MRR`
    : "Expected directional uplift versus baseline";
  const upsideImpactLabel = baseRaw > 0
    ? useNormalizedImpact
      ? formatPerThousandImpact(upside)
      : `+$${upside.toLocaleString("en-US")} expansion MRR`
    : "Higher directional uplift versus baseline";
  return [
    {
      scenario: "Downside",
      expectedImpact: downsideImpactLabel,
      trigger: "If churn > 2.0% or support SLA < 95%",
      response: `Rollback to ${fallbackOption}.`,
    },
    {
      scenario: "Base",
      expectedImpact: baseImpactLabel,
      trigger: "If guardrails hold and weekly trajectory matches plan",
      response: "Continue rollout for full measurement window.",
    },
    {
      scenario: "Upside",
      expectedImpact: upsideImpactLabel,
      trigger: "If KPI exceeds target by >25% and support load remains stable",
      response: "Expand policy to broader eligible cohorts.",
    },
  ];
}

function normalizeDecisionWorkflow(inputWorkflow = {}) {
  const workflow = inputWorkflow && typeof inputWorkflow === "object" ? inputWorkflow : {};
  const stageRuns = Array.isArray(workflow.stageRuns)
    ? workflow.stageRuns
        .map((entry) => {
          const item = entry && typeof entry === "object" ? entry : {};
          const id = toAsciiText(item.id);
          const name = toAsciiText(item.name || id);
          if (!name) return null;
          return {
            id: id || toAsciiText(name).toLowerCase().replace(/[^a-z0-9]+/g, "_"),
            name,
            trigger: compactDigestText(item.trigger, 100, "upstream_stage"),
            status: toAsciiText(item.status, "ok"),
            summary: compactDigestText(item.summary, 180, ""),
          };
        })
        .filter(Boolean)
    : [];
  const tracks = Array.isArray(workflow?.researchPlan?.tracks)
    ? workflow.researchPlan.tracks
        .map((entry) => {
          const item = entry && typeof entry === "object" ? entry : {};
          const name = compactDigestText(item.name, 90, "");
          if (!name) return null;
          return {
            name,
            trigger: compactDigestText(item.trigger, 90, ""),
            objective: compactDigestText(item.objective, 140, ""),
          };
        })
        .filter(Boolean)
    : [];
  const metrics = workflow.metrics && typeof workflow.metrics === "object" ? workflow.metrics : {};
  const stageCount = Math.max(stageRuns.length, toInteger(metrics.stageCount, stageRuns.length));
  const completedStages = Math.min(stageCount, Math.max(0, toInteger(metrics.completedStages, stageRuns.length)));
  const triggerCount = Math.max(tracks.length, toInteger(metrics.triggerCount, tracks.length));
  const evidenceCardCount = Math.max(0, toInteger(metrics.evidenceCardCount, 0));
  const contradictionOpenCount = Math.max(0, toInteger(metrics.contradictionOpenCount, 0));
  const synthesis = workflow.synthesis && typeof workflow.synthesis === "object" ? workflow.synthesis : {};
  const cocktail = compactDigestText(synthesis.cocktail, 200, "");
  const narrative = Array.isArray(synthesis.narrative)
    ? synthesis.narrative.map((entry) => compactDigestText(entry, 180, "")).filter(Boolean).slice(0, 4)
    : [];
  const contractsInput = workflow.contracts && typeof workflow.contracts === "object" ? workflow.contracts : {};
  const contractChecks = Array.isArray(contractsInput.checks)
    ? contractsInput.checks
        .map((entry, index) => {
          const item = entry && typeof entry === "object" ? entry : {};
          const id = toAsciiText(item.id || item.name || `contract_${index + 1}`);
          if (!id) return null;
          return {
            id,
            name: compactDigestText(item.name || id, 90, id),
            passed: asBooleanFlag(item.passed, false),
          };
        })
        .filter(Boolean)
    : [];
  const contractFailedIds = Array.isArray(contractsInput.failedIds)
    ? contractsInput.failedIds.map((entry) => toAsciiText(entry)).filter(Boolean)
    : contractChecks.filter((entry) => entry.passed === false).map((entry) => entry.id);

  return {
    stageRuns,
    tracks,
    stageCount,
    completedStages,
    triggerCount,
    evidenceCardCount,
    contradictionOpenCount,
    cocktail,
    narrative,
    contracts: {
      allPassed: contractChecks.length ? contractsInput.allPassed === true : false,
      checks: contractChecks,
      failedIds: contractFailedIds,
    },
  };
}

function normalizeMemoProofSnapshot(inputSnapshot = {}, fallbackPayload = {}) {
  const snapshot = inputSnapshot && typeof inputSnapshot === "object" ? inputSnapshot : {};
  const providedLines = toListStrings(snapshot.lines, []).map((entry) => compactDigestText(entry, 180)).filter(Boolean);
  if (providedLines.length) {
    return {
      lines: providedLines.slice(0, 5),
    };
  }

  const fallback = fallbackPayload && typeof fallbackPayload === "object" ? fallbackPayload : {};
  const lines = [];
  const economicsLine = compactDigestText(fallback.economicsNarrative, 180, "");
  if (economicsLine) lines.push(economicsLine);
  const scoreSpread = parseFirstNumber(fallback.scoreSpread, NaN);
  if (Number.isFinite(scoreSpread)) {
    lines.push(`Decision margin vs next-best option: ${formatSignedNumber(scoreSpread, 0)} score points.`);
  }
  const qualityStatus = toAsciiText(fallback.qualityGateStatus, "");
  if (qualityStatus) lines.push(`Quality checkpoint: ${qualityStatus}.`);
  const confidence = toAsciiText(fallback.confidence, "");
  if (confidence) lines.push(`Runtime confidence: ${confidence}.`);
  return {
    lines: lines.filter(Boolean).slice(0, 5),
  };
}

function normalizeReportMode(value = "") {
  const raw = toAsciiText(value).toLowerCase();
  if (raw === "audit") return "audit";
  return "memo";
}

function deriveGuardrails(input = {}, fallbackRiskChecks = "") {
  const explicit = toListStrings(input.guardrails || input.guardrailChecks, []);
  if (explicit.length) return explicit.slice(0, 3);

  const riskChecks = toAsciiText(fallbackRiskChecks);
  if (!riskChecks) {
    return [
      "No-surprise billing controls remain active.",
      "Churn guardrail stays within threshold.",
      "Support SLA remains above minimum target.",
    ];
  }

  return riskChecks
    .split(/[.;,]/g)
    .map((entry) => toAsciiText(entry))
    .filter(Boolean)
    .slice(0, 3);
}

function deriveRollbackTriggers(input = {}, riskRegister = []) {
  const explicit = toListStrings(input.rollbackTriggers || input.rollback_triggers, []);
  if (explicit.length) return explicit.slice(0, 2);

  const inferred = toListStrings(riskRegister, [])
    .filter((entry) => /trigger|rollback|revert|if /i.test(entry))
    .slice(0, 2);
  if (inferred.length) return inferred;

  return ["Rollback if churn or SLA guardrails are breached for 7 consecutive days."];
}

function deriveUncertainties(input = {}, riskRegister = []) {
  const explicit = toListStrings(input.uncertainties, []);
  if (explicit.length) return explicit.slice(0, 2);

  const inferred = toListStrings(riskRegister, []).slice(0, 2);
  if (inferred.length) return inferred;

  return ["Customer response to pricing/packaging change may vary by segment."];
}

function deriveWhyAlternativesLose(input = {}, fallbackWhyNotChosen = []) {
  const explicit = toListStrings(input.whyAlternativesLose || input.why_alternatives_lose, []);
  if (explicit.length) return explicit.slice(0, 3);
  const fallback = toListStrings(fallbackWhyNotChosen, []);
  if (fallback.length) return fallback.slice(0, 3);
  return ["Alternative options do not meet the combined upside + guardrail threshold."];
}

function deriveUncertaintyDrivers(input = {}, uncertainties = [], riskRegister = []) {
  const explicit = toListStrings(input.uncertaintyDrivers || input.uncertainty_drivers, []);
  if (explicit.length) return explicit.slice(0, 4);

  const drivers = [];
  toListStrings(uncertainties, []).forEach((entry) => {
    if (drivers.length >= 4) return;
    drivers.push(entry);
  });
  toListStrings(riskRegister, []).forEach((entry) => {
    if (drivers.length >= 4) return;
    if (!drivers.some((existing) => existing.toLowerCase() === toAsciiText(entry).toLowerCase())) {
      drivers.push(entry);
    }
  });
  if (!drivers.length) {
    drivers.push("Customer response to packaging changes may vary by segment and timing.");
  }
  return drivers.slice(0, 4);
}

function confidenceBandLabel(value = 0) {
  const pct = Math.round(parseFirstNumber(value, 0));
  if (pct >= 82) return "High";
  if (pct >= 66) return "Medium";
  return "Low";
}

function deriveDecisionConfidence(input = {}, confidence = "", confidenceDrivers = []) {
  const explicit = input.decisionConfidence && typeof input.decisionConfidence === "object" ? input.decisionConfidence : {};
  const options = Array.isArray(input.options) ? input.options : [];
  const recommendedOptionId = toAsciiText(input.recommendedOptionId);
  const selectedOption =
    options.find((entry) => toAsciiText(entry?.id) === recommendedOptionId) ||
    options.find((entry) => toAsciiText(entry?.decision).toLowerCase() === "recommended") ||
    null;
  const selectedOptionConfidencePct = parseFirstNumber(
    selectedOption?.confidencePct || selectedOption?.confidence_pct || selectedOption?.confidence,
    NaN
  );
  const percent = Math.round(
    parseFirstNumber(
      explicit.percent || explicit.pct || explicit.confidence_pct,
      Number.isFinite(selectedOptionConfidencePct) ? selectedOptionConfidencePct : parseFirstNumber(confidence, 0)
    )
  );
  const drivers = toListStrings(explicit.drivers, toListStrings(confidenceDrivers, [])).slice(0, 3);
  return {
    percent: clamp(percent, 0, 100),
    label: toAsciiText(explicit.label, confidenceBandLabel(percent)),
    drivers,
  };
}

function deriveDecisionStakes(input = {}, forecast = {}, recommendedOption = null) {
  const explicit = input.decisionStakes && typeof input.decisionStakes === "object" ? input.decisionStakes : {};
  const quantitativeImpactBacked = hasQuantitativeImpactEstimate(input);
  const withheldText = impactEstimateSummaryText(input);
  const p10 = parseFirstNumber(forecast.p10, 0);
  const p90 = parseFirstNumber(forecast.p90, 0);
  const windowDays = Math.max(1, Math.round(parseFirstNumber(forecast.windowDays, 45)));
  const baselineSourceText = toAsciiText(
    input.metricBaseline || input.measurementSpec?.baseline || input.measurementSpec?.baseline_value,
    ""
  );
  const baseline = Math.max(
    1,
    Math.abs(
      Math.round(
        parseFirstNumber(
          baselineSourceText || 0,
          0
        )
      )
    )
  );
  const baselineWindowDays = Math.max(
    1,
    Math.round(
      parseFirstNumber(
        explicit.baselineWindowDays || explicit.baseline_window_days,
        extractWindowDaysFromText(baselineSourceText, 30)
      )
    )
  );
  const defaultRange = quantitativeImpactBacked
    ? `${formatUsdWithPercent(p10, baseline)} to ${formatUsdWithPercent(p90, baseline)} over ${windowDays} days`
    : withheldText;
  const risk = asString(recommendedOption?.risk).toLowerCase();
  const defaultRisk = risk.includes("high") ? "High" : risk.includes("low") ? "Low" : "Moderate";
  const centralImpact = quantitativeImpactBacked
    ? Math.abs(parseFirstNumber(forecast.p50, parseFirstNumber(recommendedOption?.expectedImpact, 0)))
    : 0;
  const defaultImportance = centralImpact >= 7000 ? "Very high" : centralImpact >= 3500 ? "High" : centralImpact >= 1500 ? "Medium" : "Low";
  const baselineReferenceDefault = `${formatUsd(baseline)} / ${baselineWindowDays} days`;
  const forecastHorizonDefault = `${windowDays} days`;
  return {
    revenueImpactRange: toAsciiText(explicit.revenueImpactRange || explicit.revenue_impact_range, defaultRange),
    customerRisk: toAsciiText(explicit.customerRisk || explicit.customer_risk, defaultRisk),
    strategicImportance: toAsciiText(
      explicit.strategicImportance || explicit.strategic_importance,
      defaultImportance
    ),
    baselineReference: toAsciiText(explicit.baselineReference || explicit.baseline_reference, baselineReferenceDefault),
    forecastHorizon: toAsciiText(explicit.forecastHorizon || explicit.forecast_horizon, forecastHorizonDefault),
    projectedUplift: toAsciiText(explicit.projectedUplift || explicit.projected_uplift, defaultRange),
  };
}

function deriveDecisionRiskMatrix(input = {}, { decisionStakes = {}, recommendedOption = null, executionPlan = [] } = {}) {
  const explicit = input.decisionRiskMatrix && typeof input.decisionRiskMatrix === "object" ? input.decisionRiskMatrix : {};
  const risk = asString(recommendedOption?.risk).toLowerCase();
  const executionSteps = Array.isArray(executionPlan) ? executionPlan : [];
  const strategic = toAsciiText(decisionStakes.strategicImportance, "Medium");
  const customerRisk = toAsciiText(decisionStakes.customerRisk, "Moderate").toLowerCase();

  const defaultReversibility = risk.includes("high") ? "Medium" : "High";
  const defaultImplementationCost =
    executionSteps.length >= 5 ? "High" : executionSteps.length >= 3 ? "Medium" : "Low";
  const defaultCustomerImpact = customerRisk.includes("high") ? "High" : customerRisk.includes("low") ? "Medium" : "Medium";

  return {
    reversibility: toAsciiText(explicit.reversibility, defaultReversibility),
    implementationCost: toAsciiText(explicit.implementationCost || explicit.implementation_cost, defaultImplementationCost),
    customerImpact: toAsciiText(explicit.customerImpact || explicit.customer_impact, defaultCustomerImpact),
    strategicLeverage: toAsciiText(explicit.strategicLeverage || explicit.strategic_leverage, strategic),
    strategicLeverageReason: toAsciiText(
      explicit.strategicLeverageReason || explicit.strategic_leverage_reason,
      ""
    ),
  };
}

function deriveStrategicLeverageReason({ input = {}, decisionQuestion = "", recommendedOption = null } = {}) {
  const explicit = toAsciiText(
    input.strategicLeverageReason ||
      input.strategic_leverage_reason ||
      input.decisionStakes?.strategicLeverageReason ||
      input.decisionStakes?.strategic_leverage_reason ||
      input.decisionRiskMatrix?.strategicLeverageReason ||
      input.decisionRiskMatrix?.strategic_leverage_reason,
    ""
  );
  if (explicit) return explicit;

  const corpus = `${decisionQuestion} ${toAsciiText(recommendedOption?.summary, "")}`.toLowerCase();
  if (/\b(usage|overage|burst|billing|pricing|metered|top[- ]?up|pack)\b/.test(corpus)) {
    return "Policy sets precedent for future usage-based monetization and guardrail design.";
  }
  if (/\b(support|ticket|sla|incident|help ?desk|service desk)\b/.test(corpus)) {
    return "Operational policy sets precedent for future support reliability and trust controls.";
  }
  return "Decision establishes a repeatable operating rule for similar future calls.";
}

function deriveExecutionStatus(verdict = "") {
  const normalized = toAsciiText(verdict, "defer").toLowerCase();
  if (normalized === "ship") {
    return {
      status: "AUTHORIZED",
      detail: "Execution can start immediately under defined guardrails.",
    };
  }
  if (normalized === "no_go") {
    return {
      status: "BLOCKED",
      detail: "Do not ship until hard guardrail violations are resolved.",
    };
  }
  return {
    status: "ON HOLD",
    detail: "Defer launch until evidence quality and uncertainty improve.",
  };
}

function deriveOutcomeTracking(input = {}, { generatedAtDate = "", owner = "", measurementSpec = {} } = {}) {
  const explicit = input.outcomeTracking && typeof input.outcomeTracking === "object" ? input.outcomeTracking : {};
  const windowDays = Math.max(1, Math.round(parseFirstNumber(measurementSpec.window, 45)));
  return {
    status: toAsciiText(explicit.status, "Pending Day-45 readout"),
    owner: toAsciiText(explicit.owner, owner || "Decision owner"),
    dueDate: toIsoDate(explicit.dueDate || explicit.due_date || isoDatePlus(generatedAtDate, windowDays), generatedAtDate),
    metric: toAsciiText(explicit.metric, toAsciiText(measurementSpec.metric, "Primary KPI")),
    note: toAsciiText(
      explicit.note,
      "Record measured KPI outcome and forecast calibration error at readout."
    ),
  };
}

function hasHardGuardrailViolation(guardrails = [], riskChecks = "") {
  const corpus = `${toListStrings(guardrails, []).join(" ")} ${toAsciiText(riskChecks)}`.toLowerCase();
  if (!corpus) return false;
  return (
    /\b(fail|failed|failing|violation|violated|breach|breached|blocked|unsafe|not passed|did not pass)\b/.test(corpus) ||
    /\b(sla)\b.*\b(below|miss|violat|fail)\b/.test(corpus) ||
    /\b(churn)\b.*\b(exceed|above|violat|fail)\b/.test(corpus)
  );
}

function computeVerdict({ guardrails = [], riskChecks = "", decisionMarginPoints = 0, evidenceClaims = [], forecast = {} }) {
  if (hasHardGuardrailViolation(guardrails, riskChecks)) return "no_go";

  const p10 = parseFirstNumber(forecast.p10, 0);
  const p50 = parseFirstNumber(forecast.p50, 0);
  const p90 = parseFirstNumber(forecast.p90, 0);
  const wideSpread = Number.isFinite(p10) && Number.isFinite(p50) && Number.isFinite(p90)
    ? p90 - p10 > 2.5 * Math.max(1, Math.abs(p50))
    : true;

  if (Number(decisionMarginPoints) < 5) return "defer";
  if (!Array.isArray(evidenceClaims) || evidenceClaims.length < 2) return "defer";
  if (wideSpread) return "defer";

  return "ship";
}

function buildDecisionGates({
  guardrails = [],
  riskChecks = "",
  decisionMarginPoints = 0,
  evidenceClaims = [],
  forecast = {},
  verdict = "defer",
} = {}) {
  const p10 = parseFirstNumber(forecast.p10, NaN);
  const p50 = parseFirstNumber(forecast.p50, NaN);
  const p90 = parseFirstNumber(forecast.p90, NaN);
  const hasForecastRange = [p10, p50, p90].every((value) => Number.isFinite(value));
  const wideSpread = hasForecastRange
    ? p90 - p10 > 2.5 * Math.max(1, Math.abs(p50))
    : true;
  const hardGuardrailViolation = hasHardGuardrailViolation(guardrails, riskChecks);
  const marginReady = Number(decisionMarginPoints) >= 5;
  const positiveCentralForecast = Number.isFinite(p50) ? p50 > 0 : false;
  const evidenceRows = Array.isArray(evidenceClaims) ? evidenceClaims : [];
  const fullyBackedEvidenceCount = evidenceRows.filter((entry) => {
    const item = entry && typeof entry === "object" ? entry : {};
    return Boolean(
      toAsciiText(item.sourceUrl || item.url) &&
        toAsciiText(item.quote) &&
        toAsciiText(item.relevance || item.claim)
    );
  }).length;
  const evidenceReady = fullyBackedEvidenceCount >= 2;
  const shipPassed = !hardGuardrailViolation && marginReady && evidenceReady && !wideSpread && positiveCentralForecast;

  const shipIf = [
    "No hard guardrail violation in churn, SLA, and policy checks.",
    "Decision margin is >= +5 score points versus next-best option.",
    "Forecast central case (P50) is positive with an actionable uncertainty band.",
    "At least two source-backed claims include URL, quote, and relevance.",
  ];
  const deferIf = [
    "Opportunity exists but any ship criterion is not yet satisfied.",
    "Forecast spread is too wide or evidence completeness is below threshold.",
    "Decision margin is below +5 score points even if upside exists.",
  ];
  const noGoIf = [
    "Any hard guardrail violation appears in churn/SLA/risk checks.",
    "Central forecast is flat/negative and downside dominates expected upside.",
  ];

  const normalizedVerdict = toAsciiText(verdict, "defer").toLowerCase();
  const gateResult =
    normalizedVerdict === "ship"
      ? shipPassed
      : normalizedVerdict === "no_go"
        ? hardGuardrailViolation || (Number.isFinite(p50) && p50 <= 0)
        : !shipPassed;
  const gateResultLabel = gateResult ? "passed" : "failed";
  const diagnostics = [
    `Current read: margin ${formatSignedNumber(decisionMarginPoints, 0)} points, evidence-backed claims ${fullyBackedEvidenceCount}, forecast P10/P50/P90 ${formatSignedUsd(
      p10
    )} / ${formatSignedUsd(p50)} / ${formatSignedUsd(p90)}.`,
    `Hard guardrail violation: ${hardGuardrailViolation ? "yes" : "no"}; uncertainty band wide: ${wideSpread ? "yes" : "no"}.`,
  ];

  return {
    shipIf,
    deferIf,
    noGoIf,
    diagnostics,
    result: gateResultLabel,
    resultLabel: `Gate result: ${gateResultLabel} (${normalizedVerdict.toUpperCase()})`,
    checks: {
      marginReady,
      evidenceReady,
      positiveCentralForecast,
      wideSpread,
      hardGuardrailViolation,
      fullyBackedEvidenceCount,
    },
  };
}

function deriveNextAction(input = {}, executionPlan = [], generatedAtDate = "") {
  const explicit = input.nextAction && typeof input.nextAction === "object"
    ? input.nextAction
    : input.next_action && typeof input.next_action === "object"
      ? input.next_action
      : null;
  if (explicit) {
    return {
      action: toAsciiText(explicit.action, "Define concrete next step."),
      owner: toAsciiText(explicit.owner, "Decision owner"),
      dueDate: toIsoDate(explicit.dueDate || explicit.due_date || generatedAtDate, generatedAtDate || new Date().toISOString()),
    };
  }

  const firstStep = Array.isArray(executionPlan) ? executionPlan[0] : null;
  if (firstStep && typeof firstStep === "object") {
    return {
      action: toAsciiText(firstStep.action, "Execute decision and begin KPI tracking."),
      owner: toAsciiText(firstStep.owner, "Decision owner"),
      dueDate: toIsoDate(firstStep.dueDate, generatedAtDate || new Date().toISOString()),
    };
  }

  return {
    action: "Collect missing evidence and rerun decision brief.",
    owner: "Decision owner",
    dueDate: toIsoDate(isoDatePlus(generatedAtDate || new Date().toISOString(), 7)),
  };
}

function isSupportedPacketV2(packet = null) {
  return Boolean(packet && typeof packet === "object" && /^2\./.test(asString(packet.schema_version)));
}

function readPacketOptionRows(packet = null) {
  const recommendation =
    packet?.core?.recommendation && typeof packet.core.recommendation === "object" ? packet.core.recommendation : {};
  const recommendedId = toAsciiText(recommendation.option_id);
  const source = Array.isArray(packet?.core?.options) ? packet.core.options.slice(0, 6) : [];
  return source.map((option, idx) => {
    const entry = option && typeof option === "object" ? option : {};
    const fallbackLabel = String.fromCharCode(65 + idx);
    const id = toAsciiText(entry.id, `option_${fallbackLabel.toLowerCase()}`);
    const forecast = entry.forecast && typeof entry.forecast === "object" ? entry.forecast : {};
    const forecastUnit = toAsciiText(forecast.unit).toLowerCase();
    const expectedImpactUsd = parseFirstNumber(entry.expected_delta_usd_45d, NaN);
    const impactEstimateBacked = asBooleanFlag(
      firstPresentValue(entry.expected_delta_backed, entry.impact_estimate_backed, recommendation.expected_delta_backed),
      false
    );
    const expectedImpact = impactEstimateBacked
      ? Number.isFinite(expectedImpactUsd)
        ? forecastUnit.includes("1000")
          ? formatPerThousandImpact(expectedImpactUsd)
          : formatSignedUsd(expectedImpactUsd)
        : "Pending estimate"
      : IMPACT_WITHHELD_LABEL;
    const confidencePct = parseFirstNumber(entry.confidence_pct ?? entry.confidencePct, NaN);
    return {
      id,
      label: toAsciiText(entry.label, fallbackLabel),
      summary: toAsciiText(entry.summary || entry.name || entry.option || entry.title, `Option ${fallbackLabel}`),
      expectedImpact,
      expectedImpactUsd,
      impactEstimateBacked,
      impactEstimateSource: toAsciiText(
        firstPresentValue(entry.expected_delta_source, entry.impact_estimate_source, recommendation.expected_delta_source)
      ),
      impactEstimateSourceRef: toAsciiText(
        firstPresentValue(entry.expected_delta_source_ref, entry.impact_estimate_source_ref, recommendation.expected_delta_source_ref)
      ),
      impactEstimateSummary: toAsciiText(
        firstPresentValue(entry.expected_delta_summary, entry.impact_estimate_summary, recommendation.expected_delta_summary)
      ),
      forecastP10Usd: parseFirstNumber(forecast.p10, NaN),
      forecastP50Usd: parseFirstNumber(forecast.p50, NaN),
      forecastP90Usd: parseFirstNumber(forecast.p90, NaN),
      forecastWindowDays: parseFirstNumber(forecast.window_days ?? forecast.windowDays, NaN),
      forecastUnit: toAsciiText(forecast.unit),
      confidence: Number.isFinite(confidencePct) ? `${Math.round(confidencePct)}%` : "Pending",
      confidencePct,
      risk: toAsciiText(entry.risk, "Review"),
      decisionScore: parseFirstNumber(entry.score, NaN),
      decision: id === recommendedId ? "Recommended" : "Not selected",
      rationale: toAsciiText(
        entry.rationale,
        id === recommendedId
          ? "Selected for strongest expected outcome under the packet guardrails."
          : "Not selected after tradeoff review against the winning candidate."
      ),
    };
  });
}

function readPacketConstraintTexts(packet = null) {
  return (Array.isArray(packet?.core?.constraints) ? packet.core.constraints : [])
    .map((entry) => toAsciiText(entry?.text || entry))
    .filter(Boolean)
    .slice(0, 12);
}

function readPacketExecutionSteps(packet = null) {
  return (Array.isArray(packet?.core?.execution?.steps) ? packet.core.execution.steps : [])
    .map((entry) => toAsciiText(entry))
    .filter(Boolean)
    .slice(0, 8);
}

function validateMemoRequirements(payload = {}) {
  const missing = [];
  const whyNow = toListStrings(payload.whyNow, []);
  const guardrails = toListStrings(payload.guardrails, []);
  const assumptions = toListStrings(payload.assumptions, []);
  const uncertainties = toListStrings(payload.uncertainties, []);
  const nextAction = payload.nextAction && typeof payload.nextAction === "object" ? payload.nextAction : {};
  const forecast = payload.forecast && typeof payload.forecast === "object" ? payload.forecast : {};
  const quantitativeImpactBacked = hasQuantitativeImpactEstimate(payload);
  const hasForecastRange = [forecast.p10, forecast.p50, forecast.p90].every((value) => Number.isFinite(parseFirstNumber(value, NaN)));

  if (quantitativeImpactBacked && !hasForecastRange) missing.push("forecast_range");
  if (!whyNow.length) missing.push("why_now");
  if (!guardrails.length) missing.push("guardrails");
  if (!toAsciiText(nextAction.action) || !toAsciiText(nextAction.owner) || !toAsciiText(nextAction.dueDate)) missing.push("next_action");
  if (!assumptions.length) missing.push("assumptions");
  if (!uncertainties.length) missing.push("uncertainties");

  return {
    status: missing.length ? "insufficient_evidence" : "ok",
    missing,
  };
}

function buildReportPayload(input = {}) {
  const nowIso = new Date().toISOString();
  const intakeId = toAsciiText(input.intakeId, makeReportId(nowIso));
  const kpiBriefCount = toInteger(input.kpiBriefCount, 1);

  const incomingPacketV2 =
    isSupportedPacketV2(input.packetV2)
      ? input.packetV2
      : isSupportedPacketV2(input.packetJson)
        ? input.packetJson
        : null;
  const packetRecommendation =
    incomingPacketV2?.core?.recommendation && typeof incomingPacketV2.core.recommendation === "object"
      ? incomingPacketV2.core.recommendation
      : null;
  const packetMeasurement =
    incomingPacketV2?.core?.measurement && typeof incomingPacketV2.core.measurement === "object"
      ? incomingPacketV2.core.measurement
      : {};
  const packetOptionRows = readPacketOptionRows(incomingPacketV2);
  const packetRecommendedOptionId = toAsciiText(packetRecommendation?.option_id);
  const packetExecutionSteps = readPacketExecutionSteps(incomingPacketV2);
  const packetConstraintTexts = readPacketConstraintTexts(incomingPacketV2);

  const companyUrl = toAsciiText(
    input.companyUrl || input.company_url || incomingPacketV2?.company_url || incomingPacketV2?.module?.fields?.company_url,
    ""
  );
  const companyHost = hostFromUrl(companyUrl);
  const company = (() => {
    const packetCompany = toAsciiText(incomingPacketV2?.company);
    const provided = toAsciiText(input.company);
    if (!isPlaceholderName(packetCompany, ["sample company", "demo company", "test company"])) return packetCompany;
    if (!isPlaceholderName(provided, ["sample company", "demo company", "test company"])) return provided;
    if (companyHost) return companyHost;
    return "Unknown company";
  })();
  const owner = (() => {
    const packetOwner = toAsciiText(incomingPacketV2?.owner);
    const provided = toAsciiText(input.owner);
    if (!isPlaceholderName(packetOwner, ["pm / product ops owner", "decision owner"])) return packetOwner;
    if (!isPlaceholderName(provided, ["pm / product ops owner", "decision owner"])) return provided;
    return "Assigned KPI owner";
  })();
  const decisionQuestion = toAsciiText(
    firstPresentValue(incomingPacketV2?.core?.question, input.decisionQuestion),
    "Should we use automatic overage billing or burst packs for extra API usage?"
  );

  const optionNormalization = normalizeOptionRows(
    packetOptionRows.length ? packetOptionRows : input.options,
    firstPresentValue(packetRecommendedOptionId, input.recommendedOptionId, "option_a")
  );
  const impactEstimate = resolveImpactEstimateContext({
    input,
    incomingPacketV2,
    optionRows: optionNormalization.rows,
  });
  const explicitImpactFields = [
    input.metricBaseline,
    input.metricTarget,
    input.metricSuccessThreshold,
    input.expectedImpact,
    ...optionNormalization.rows.map((option) => option.expectedImpact),
  ]
    .map((entry) => toAsciiText(entry))
    .filter(Boolean);
  const normalizedImpactMode =
    explicitImpactFields.length === 0 || explicitImpactFields.some((entry) => isNormalizedImpactText(entry));
  const scoredOptions = optionNormalization.rows.map((option) => {
    const impact = parseFirstNumber(option.expectedImpact, 0);
    const confidenceNum = parseFirstNumber(option.confidence, 0);
    const riskScore = riskToScore(option.risk);
    const rawScore = impact * 18 + confidenceNum * 0.72 + riskScore * 14;
    return { ...option, impactScore: impact, confidenceScore: confidenceNum, riskScore, rawScore };
  });
  const hasProvidedDecisionScores =
    scoredOptions.length > 0 && scoredOptions.every((option) => Number.isFinite(parseFirstNumber(option.decisionScore, NaN)));

  const rawScores = scoredOptions.map((option) => option.rawScore);
  const maxScore = Math.max(...rawScores);
  const minScore = Math.min(...rawScores);
  const scoreRange = Math.max(1, maxScore - minScore);
  const baselineHint = parseFirstNumber(
    firstPresentValue(packetMeasurement.baseline, packetMeasurement.baseline_value, input.metricBaseline),
    0
  );
  let options = scoredOptions
    .map((option) => ({
      ...option,
      decisionScore: hasProvidedDecisionScores
        ? Math.round(parseFirstNumber(option.decisionScore, 0))
        : Math.round(60 + ((option.rawScore - minScore) / scoreRange) * 40),
      impactLabel: impactEstimate.backed
        ? toAsciiText(
            option.expectedImpact,
            normalizedImpactMode
              ? formatPerThousandImpact(parseFirstNumber(option.expectedImpact, option.impactScore))
              : baselineHint > 0
                ? formatUsdWithPercent(parseFirstNumber(option.expectedImpact, option.impactScore), baselineHint)
                : formatSignedUsd(parseFirstNumber(option.expectedImpact, option.impactScore))
          )
        : IMPACT_WITHHELD_LABEL,
    }))
    .sort((a, b) => {
      if (b.decisionScore !== a.decisionScore) return b.decisionScore - a.decisionScore;
      const aWinner = a.id === optionNormalization.recommendedId ? 1 : 0;
      const bWinner = b.id === optionNormalization.recommendedId ? 1 : 0;
      if (bWinner !== aWinner) return bWinner - aWinner;
      return toAsciiText(a.label).localeCompare(toAsciiText(b.label));
    })
    .map((option, idx) => ({ ...option, rank: idx + 1 }));

  let recommendedOption =
    options.find((option) => option.id === optionNormalization.recommendedId) ||
    options.find((option) => option.rank === 1) ||
    options[0];
  let nextBestOption = options.find((option) => option.id !== recommendedOption?.id) || options[1] || null;
  const computedScoreSpread = Math.max(0, (recommendedOption?.decisionScore || 0) - (nextBestOption?.decisionScore || 0));
  const providedScoreSpread = parseFirstNumber(
    input.decisionMarginPoints ?? input.decision_margin_points ?? input.scoreSpread ?? input.score_spread,
    NaN
  );
  const scoreSpread = Number.isFinite(providedScoreSpread)
    ? Math.max(0, Math.round(providedScoreSpread))
    : computedScoreSpread;

  const recommendedCall = toAsciiText(
    firstPresentValue(packetRecommendation?.call, input.recommendedCall),
    recommendedOption ? `Ship ${recommendedOption.summary}.` : "Ship selected option."
  );
  const confidence = toAsciiText(
    firstPresentValue(
      Number.isFinite(parseFirstNumber(packetRecommendation?.confidence_pct, NaN))
        ? `${Math.round(parseFirstNumber(packetRecommendation?.confidence_pct, 0))}%`
        : "",
      input.confidence
    ),
    `${Math.max(55, Math.round(parseFirstNumber(packetRecommendation?.confidence_pct, 74)))}%`
  );
  const expectedImpactRaw = parseFirstNumber(packetRecommendation?.expected_delta_usd_45d, NaN);
  const hasExpectedImpactValue = impactEstimate.backed && Number.isFinite(expectedImpactRaw) && expectedImpactRaw !== 0;
  const expectedImpactFallbackValue = hasExpectedImpactValue ? Math.max(1, Math.round(expectedImpactRaw)) : 0;
  const recommendedOptionImpactUsd = parseFirstNumber(recommendedOption?.expectedImpactUsd, NaN);
  const expectedImpact = impactEstimate.backed
    ? toAsciiText(
        input.expectedImpact,
        normalizedImpactMode
          ? hasExpectedImpactValue
            ? `${formatPerThousandImpact(expectedImpactFallbackValue)} (45-day illustrative forecast)`
            : "Illustrative estimate: directional KPI improvement versus normalized baseline (45-day forecast)"
          : hasExpectedImpactValue
            ? `${baselineHint > 0 ? formatUsdWithPercent(expectedImpactFallbackValue, baselineHint) : formatSignedUsd(expectedImpactFallbackValue)} expansion MRR (45-day forecast)`
            : "Illustrative estimate: directional KPI improvement versus baseline (45-day forecast)"
      )
    : preserveQualitativeImpactText(input.expectedImpact, impactEstimate.summary);
  const riskChecks = toAsciiText(
    input.riskChecks,
    "No-surprise billing checks passed, churn ceiling intact, support SLA intact"
  );
  const runtimeProvider = toAsciiText(input.runtimeProvider, "decidefyi");
  const requestId = toAsciiText(
    input.requestId || incomingPacketV2?.provenance?.runtime?.request_id,
    `req_${Date.now().toString(36)}`
  );
  const generatedAtRaw = asString(input.generatedAt || incomingPacketV2?.created_at || nowIso);
  const generatedAt = formatUtcStamp(generatedAtRaw);
  const generatedAtDate = toIsoDate(generatedAtRaw, nowIso);
  const expectedKpiDeltaUsd45d = impactEstimate.backed
    ? toInteger(
        input.expectedKpiDeltaUsd45d ?? incomingPacketV2?.core?.recommendation?.expected_delta_usd_45d,
        normalizedImpactMode ? 380 : 0
      )
    : null;

  const packetSnippet = {
    brief_id: intakeId,
    decision_call: recommendedOption?.id || optionNormalization.recommendedId,
    gate_passed: true,
    confidence_spread_pp: Number(scoreSpread || 0),
    expected_kpi_delta_usd_45d: expectedKpiDeltaUsd45d,
    runtime: { provider: runtimeProvider, request_id: requestId },
  };
  packetSnippet.expected_kpi_delta_pp = packetSnippet.expected_kpi_delta_usd_45d;

  const rationaleSource = toAsciiText(input.rationaleSource, "heuristic_fallback");
  const rationaleEvidence = toAsciiText(
    input.rationaleEvidence,
    rationaleSource === "decide_runtime"
      ? "Runtime-backed rationale from decide tradeoffs, scorecard, and citations."
      : "Deterministic fallback rationale from local scoring because runtime evidence was unavailable."
  );

  const packetV2 = incomingPacketV2
    ? JSON.parse(JSON.stringify(incomingPacketV2))
    : buildDecisionPacketV2({
      packetId: intakeId,
      createdAt: nowIso,
      decisionType: asString(input.decisionType, "generic_decision"),
      company,
      owner,
      question: decisionQuestion,
      options: options.map((option) => ({
        id: option.id,
        label: option.label,
        summary: option.summary,
        risk: option.risk,
        expectedImpactUsd: impactEstimate.backed ? parseFirstNumber(option.expectedImpact, 0) : null,
        confidencePct: parseFirstNumber(option.confidence, 0),
        score: option.decisionScore,
      })),
      recommendedOptionId: recommendedOption?.id || optionNormalization.recommendedId,
      recommendationCall: recommendedCall,
      confidencePct: parseFirstNumber(confidence, 0),
      expectedDeltaUsd45d: expectedKpiDeltaUsd45d,
      expectedDeltaBacked: impactEstimate.backed,
      expectedDeltaSource: impactEstimate.source,
      expectedDeltaSummary: impactEstimate.summary,
      forecast: impactEstimate.backed
        ? {
            p10: parseFirstNumber(input.forecast?.p10, parseFirstNumber(input.forecast_p10, NaN)),
            p50: parseFirstNumber(input.forecast?.p50, parseFirstNumber(input.forecast_p50, expectedKpiDeltaUsd45d)),
            p90: parseFirstNumber(input.forecast?.p90, parseFirstNumber(input.forecast_p90, NaN)),
            windowDays: parseFirstNumber(input.forecast?.windowDays || input.forecast?.window_days, 45),
            unit: toAsciiText(input.forecast?.unit, "usd_mrr"),
          }
        : null,
      constraints: packetConstraintTexts.length ? packetConstraintTexts : toListStrings(input.constraints, []),
      measurement: {
        metricName: toAsciiText(firstPresentValue(packetMeasurement.metric_name, input.metricName), "Primary KPI"),
        baseline: toAsciiText(firstPresentValue(packetMeasurement.baseline, input.metricBaseline), ""),
        target: toAsciiText(firstPresentValue(packetMeasurement.target, input.metricTarget), ""),
        window: toAsciiText(firstPresentValue(packetMeasurement.window, input.metricWindow), "45 days"),
        successThreshold: toAsciiText(firstPresentValue(packetMeasurement.success_threshold, input.metricSuccessThreshold), ""),
      },
      executionSteps: packetExecutionSteps.length ? packetExecutionSteps : toListStrings(input.implementationSteps, []),
      runtime: {
        provider: runtimeProvider,
        requestId,
        decidedAt: nowIso,
        policyVersion: asString(input.policyVersion, "v1"),
      },
      moduleContext: input.moduleContext && typeof input.moduleContext === "object" ? input.moduleContext : {},
      generatedBy: "krafthaus/pilot-report-pdf",
    });
  packetV2.company = company;
  packetV2.owner = owner;
  if (!packetV2.core || typeof packetV2.core !== "object") packetV2.core = {};
  packetV2.core.question = decisionQuestion;
  if (!packetV2.core.execution || typeof packetV2.core.execution !== "object") {
    packetV2.core.execution = { owner, steps: [] };
  }
  packetV2.core.execution.owner = owner;
  if (!Array.isArray(packetV2.core.execution.steps) || !packetV2.core.execution.steps.length) {
    packetV2.core.execution.steps = (packetExecutionSteps.length ? packetExecutionSteps : toListStrings(input.implementationSteps, [])).slice(0, 8);
  }
  if (!packetV2.core.measurement || typeof packetV2.core.measurement !== "object") {
    packetV2.core.measurement = {};
  }
  packetV2.core.measurement.metric_name = toAsciiText(
    firstPresentValue(packetV2.core.measurement.metric_name, packetMeasurement.metric_name, input.metricName),
    "Primary KPI"
  );
  packetV2.core.measurement.baseline = toAsciiText(
    firstPresentValue(packetV2.core.measurement.baseline, packetMeasurement.baseline, input.metricBaseline),
    ""
  );
  packetV2.core.measurement.target = toAsciiText(
    firstPresentValue(packetV2.core.measurement.target, packetMeasurement.target, input.metricTarget),
    ""
  );
  packetV2.core.measurement.window = toAsciiText(
    firstPresentValue(packetV2.core.measurement.window, packetMeasurement.window, input.metricWindow),
    "45 days"
  );
  packetV2.core.measurement.success_threshold = toAsciiText(
    firstPresentValue(packetV2.core.measurement.success_threshold, packetMeasurement.success_threshold, input.metricSuccessThreshold),
    ""
  );
  if (!Array.isArray(packetV2.core.constraints) || !packetV2.core.constraints.length) {
    packetV2.core.constraints = (packetConstraintTexts.length ? packetConstraintTexts : toListStrings(input.constraints, []))
      .map((text) => ({ text, status: "pass", source: "user_provided" }))
      .slice(0, 12);
  }
  if (!Array.isArray(packetV2.core.options) || !packetV2.core.options.length) {
    packetV2.core.options = options.map((option) => ({
      id: option.id,
      label: option.label,
      summary: option.summary,
      risk: option.risk,
      expected_delta_usd_45d: impactEstimate.backed ? parseFirstNumber(option.expectedImpactUsd, NaN) : null,
      expected_delta_backed: impactEstimate.backed,
      expected_delta_source: option.impactEstimateSource || impactEstimate.source,
      expected_delta_source_ref: option.impactEstimateSourceRef || "",
      expected_delta_summary: option.impactEstimateSummary || impactEstimate.summary,
      confidence_pct: parseFirstNumber(option.confidencePct ?? option.confidence, 0),
      score: parseFirstNumber(option.decisionScore, NaN),
      forecast:
        impactEstimate.backed && Number.isFinite(parseFirstNumber(option.forecastP50Usd, NaN))
          ? {
              p10: parseFirstNumber(option.forecastP10Usd, NaN),
              p50: parseFirstNumber(option.forecastP50Usd, NaN),
              p90: parseFirstNumber(option.forecastP90Usd, NaN),
              window_days: parseFirstNumber(option.forecastWindowDays, 45),
              unit: toAsciiText(option.forecastUnit, "usd_mrr"),
            }
          : null,
    }));
  }
  if (!packetV2.core.recommendation || typeof packetV2.core.recommendation !== "object") {
    packetV2.core.recommendation = {};
  }
  packetV2.core.recommendation.option_id = toAsciiText(packetV2.core.recommendation.option_id, recommendedOption?.id || optionNormalization.recommendedId);
  packetV2.core.recommendation.option_label = toAsciiText(packetV2.core.recommendation.option_label, recommendedOption?.label || "");
  packetV2.core.recommendation.call = toAsciiText(packetV2.core.recommendation.call, recommendedCall);
  packetV2.core.recommendation.confidence_pct = Math.max(
    0,
    Math.round(parseFirstNumber(packetV2.core.recommendation.confidence_pct, parseFirstNumber(confidence, 0)))
  );
  if (impactEstimate.backed && Number.isFinite(expectedKpiDeltaUsd45d)) {
    packetV2.core.recommendation.expected_delta_usd_45d = Math.round(expectedKpiDeltaUsd45d);
  }
  packetV2.core.recommendation.expected_delta_backed = impactEstimate.backed;
  if (packetV2?.core?.recommendation && typeof packetV2.core.recommendation === "object") {
    packetV2.core.recommendation.impact_estimate_backed = impactEstimate.backed;
    packetV2.core.recommendation.impact_estimate_source = impactEstimate.source;
    packetV2.core.recommendation.impact_estimate_summary = impactEstimate.summary;
    if (!impactEstimate.backed) {
      packetV2.core.recommendation.expected_delta_usd_45d = null;
    }
  }
  if (Array.isArray(packetV2?.core?.options)) {
    packetV2.core.options = packetV2.core.options.map((option) => ({
      ...option,
      impact_estimate_backed: impactEstimate.backed,
      impact_estimate_source: impactEstimate.source,
      expected_delta_usd_45d: impactEstimate.backed ? option.expected_delta_usd_45d : null,
    }));
  }
  if (Array.isArray(packetV2?.core?.counterfactuals)) {
    packetV2.core.counterfactuals = packetV2.core.counterfactuals.map((row) => ({
      ...row,
      expected_delta_usd_45d: impactEstimate.backed ? row.expected_delta_usd_45d : null,
      delta_vs_selected_usd_45d: impactEstimate.backed ? row.delta_vs_selected_usd_45d : null,
    }));
  }

  let whyChosen = toListStrings(input.whyChosen, [
    impactEstimate.backed
      ? `Highest projected KPI movement (${recommendedOption?.impactLabel || recommendedOption?.expectedImpact || ""}).`
      : "Selected option leads the evidence-weighted tradeoff review without publishing a guessed numeric uplift.",
    "Selected option stays ahead of the next-best path while preserving churn and support guardrails.",
    "Risk gates passed for margin, support load, and launch readiness.",
  ]);
  let whyNotChosen = toListStrings(
    input.whyNotChosen,
    options
      .filter((option) => option.id !== (recommendedOption?.id || optionNormalization.recommendedId))
      .map((option) => {
        const summary = toAsciiText(option.summary).toLowerCase();
        const impact = option.impactLabel || option.expectedImpact;
        if ((/\boverage\b|\bautomatic\b|\bmetered\b/.test(summary)) && /\bhigh\b/i.test(toAsciiText(option.risk))) {
          return impactEstimate.backed
            ? `${option.label}: Automatic overage can produce higher theoretical revenue (${impact}) but introduces invoice-shock risk that historically correlates with churn spikes.`
            : `${option.label}: Automatic overage introduces invoice-shock risk that historically correlates with churn spikes.`;
        }
        if (/\bburst\b|\bpack\b|\bmanual\b|\btop[- ]?up\b/.test(summary)) {
          return impactEstimate.backed
            ? `${option.label}: Burst packs reduce invoice-shock risk but cap upside (${impact}) versus the selected guarded policy.`
            : `${option.label}: Burst packs reduce invoice-shock risk but cap upside versus the selected guarded policy.`;
        }
        return impactEstimate.backed
          ? `${option.label}: Lower combined score (${impact}, ${option.risk} risk).`
          : `${option.label}: Lower combined score (${option.risk} risk).`;
      })
      .slice(0, 3)
  );
  if (!impactEstimate.backed) {
    whyChosen = whyChosen.map((line, idx) =>
      isQuantitativeImpactText(line)
        ? idx === 0
          ? "Selected option leads the evidence-weighted tradeoff review without publishing a guessed numeric uplift."
          : impactEstimate.summary
        : line
    );
    whyNotChosen = whyNotChosen.map((line) =>
      isQuantitativeImpactText(line)
        ? line.replace(/\([^)]*\$[^)]*\)/g, "").replace(/\s{2,}/g, " ").trim()
        : line
    );
  }
  const assumptions = toListStrings(input.assumptions, [
    "Plan mix stays inside normal monthly variation.",
    "Usage alerts and spend-cap controls are shipped before rollout.",
  ]);
  const confidenceDrivers = toListStrings(input.confidenceDrivers, [
    "Signal quality checks passed for reliability and freshness.",
    "Confidence margin exceeded decision threshold.",
    "No blocking policy or operations constraints detected.",
  ]);
  const implementationSteps = packetExecutionSteps.length
    ? packetExecutionSteps
    : toListStrings(input.implementationSteps, [
      "Billing owner: ship selected usage policy controls and customer-facing guardrails.",
      "Revenue ops: monitor over-capacity cohorts and expansion conversion checkpoints.",
      "Product ops: publish packet, request_id trace, and 45-day KPI readout.",
    ]);
  const riskRegister = toListStrings(input.riskRegister, [
    "Unexpected invoice shock triggers churn; enforce explicit spend caps and pre-bill alerts.",
    "Support ticket volume rises around usage limits; publish guardrail guidance and escalation routing.",
    "Expansion uplift underperforms forecast; define rollback threshold and revert-to-burst default path.",
  ]);

  const marketEvidenceSummary = toListStrings(input.marketEvidenceSummary, []);
  const marketEvidenceCitations = normalizeCitationRows(input.marketEvidenceCitations, 8);
  const runtimeCitations = normalizeCitationRows(input.runtimeCitations, 8);
  const packetSources = normalizeCitationRows(packetV2?.provenance?.sources, 8);
  const citationPool = [...runtimeCitations, ...marketEvidenceCitations, ...packetSources];

  const measurementSpec = {
    metric: toAsciiText(
      firstPresentValue(packetMeasurement.metric_name, input.metricName),
      normalizedImpactMode
        ? "Directional KPI movement (normalized per $1,000 baseline revenue)"
        : "Primary KPI movement"
    ),
    baseline: toAsciiText(
      firstPresentValue(packetMeasurement.baseline, input.metricBaseline),
      normalizedImpactMode ? "$1,000 baseline revenue reference (normalized illustrative)" : "Baseline KPI value over last 30 days"
    ),
    target: toAsciiText(
      impactEstimate.backed
        ? firstPresentValue(packetMeasurement.target, input.metricTarget)
        : preserveQualitativeImpactText(firstPresentValue(packetMeasurement.target, input.metricTarget)),
      impactEstimate.backed
        ? normalizedImpactMode
          ? ">= +$380 per $1,000 baseline revenue over 45 days"
          : "Target KPI value over 45 days"
        : "System-backed quantitative target required before impact is shown"
    ),
    window: toAsciiText(firstPresentValue(packetMeasurement.window, input.metricWindow), "45 days post-policy launch"),
    successThreshold: toAsciiText(
      impactEstimate.backed
        ? firstPresentValue(packetMeasurement.success_threshold, input.metricSuccessThreshold)
        : preserveQualitativeImpactText(firstPresentValue(packetMeasurement.success_threshold, input.metricSuccessThreshold)),
      impactEstimate.backed
        ? normalizedImpactMode
          ? ">= +$380 per $1,000 baseline revenue with churn <= 2.0% and support SLA >= 95%"
          : "Directional uplift with churn <= 2.0% and support SLA >= 95%"
        : "Keep churn <= 2.0% and support SLA >= 95% while attaching a numeric forecast contract"
    ),
  };

  const executionPlan = buildExecutionPlan({
    inputPlan: input.executionPlan,
    implementationSteps,
    owner,
    generatedAt: generatedAtDate,
  });
  const readoutPlan = buildReadoutPlan({
    inputPlan: input.readoutPlan,
    measurementSpec,
    generatedAt: generatedAtDate,
  });
  let sensitivityCases = buildSensitivityCases({
    inputCases: input.sensitivityCases,
    expectedDeltaUsd45d: expectedKpiDeltaUsd45d,
    nextBestOption,
    useNormalizedImpact: normalizedImpactMode,
  });

  const evidenceClaims = buildEvidenceClaims({
    inputClaims: input.evidenceClaims,
    whyChosen,
    confidenceDrivers,
    citationPool,
    fallbackSourceUrl: "",
    companyHost,
  });
  const sourceDigests = buildSourceDigests({
    inputDigests: input.sourceDigests,
    runtimeCitations,
    marketEvidenceCitations,
    packetSources,
    fallbackSourceUrl: "",
    companyHost,
  });
  const claimEvidenceLedger = normalizeClaimEvidenceLedger(
    input.claimEvidenceLedger,
    evidenceClaims,
    "",
    companyHost
  );
  const evidenceDiversity = buildEvidenceDiversity(claimEvidenceLedger);
  const claimEvidenceStats = {
    totalClaims: claimEvidenceLedger.length,
    fullySupportedClaims: claimEvidenceLedger.filter((row) => row.hasUrl && row.hasQuote && row.hasRelevance).length,
    averageClaimScorePct: Math.round(averageConfidence(claimEvidenceLedger.map((row) => row.claimScorePct), 0)),
    averageSupportConfidencePct: Math.round(averageConfidence(claimEvidenceLedger.map((row) => row.supportConfidencePct), 0)),
  };
  claimEvidenceStats.evidenceDiversity = evidenceDiversity;
  claimEvidenceStats.missingRequiredFields = Math.max(0, claimEvidenceStats.totalClaims - claimEvidenceStats.fullySupportedClaims);
  const executiveClaims = normalizeExecutiveClaims(input.executiveClaims, claimEvidenceLedger, companyHost);
  const competitorBenchmark = normalizeCompetitorBenchmark(input.competitorBenchmark);
  let competitiveDiffRows = normalizeCompetitiveDiffRows(
    input.competitiveDiffRows,
    options,
    recommendedOption?.id || optionNormalization.recommendedId
  );
  let decisionModel = normalizeDecisionModel(input.decisionModel, {
    options,
    assumptions,
    sensitivityCases,
  });
  const valueAnalysisEnabled = asBooleanFlag(input.valueAnalysisEnabled, false);
  const plainTextFindings = Array.isArray(input.plainTextFindings)
    ? input.plainTextFindings.map((entry) => toAsciiText(entry))
    : toListStrings(input.plainTextFindings, []);
  const qualityInput = input.qualityGates && typeof input.qualityGates === "object" ? input.qualityGates : {};
  const qualityGateResults = Array.isArray(qualityInput.gateResults)
    ? qualityInput.gateResults.map((entry) => {
      const item = entry && typeof entry === "object" ? entry : {};
      return {
        id: toAsciiText(item.id),
        label: toAsciiText(item.label, "Gate"),
        passed: asBooleanFlag(item.passed, false),
        detail: toAsciiText(item.detail),
      };
    })
    : [];
  const paidReady = asBooleanFlag(qualityInput.paidReady, false);
  const qualityGateStatus = toAsciiText(qualityInput.statusLabel, paidReady ? "PAID_READY" : "DRAFT_NOT_PAID_READY");
  const failedGateIds = Array.isArray(qualityInput.failedGateIds)
    ? qualityInput.failedGateIds.map((entry) => toAsciiText(entry)).filter(Boolean)
    : qualityGateResults.filter((entry) => !entry.passed).map((entry) => entry.id);
  const runtimeModeLabel = toAsciiText(
    input.runtimeModeLabel || qualityInput.runtimeModeLabel,
    rationaleSource === "decide_runtime" ? "Runtime-backed" : "Heuristic fallback"
  );
  const confidenceInput =
    input.confidenceDecomposition && typeof input.confidenceDecomposition === "object" ? input.confidenceDecomposition : {};
  const confidenceDecomposition = {
    modelConfidencePct: Math.round(clamp(parseFirstNumber(confidenceInput.modelConfidencePct, parseFirstNumber(confidence, 0)), 0, 100)),
    evidenceConfidencePct: Math.round(
      clamp(
        parseFirstNumber(
          confidenceInput.evidenceConfidencePct,
          averageConfidence(claimEvidenceLedger.map((row) => row.claimScorePct), 0)
        ),
        0,
        100
      )
    ),
    freshnessConfidencePct: Math.round(clamp(parseFirstNumber(confidenceInput.freshnessConfidencePct, 70), 0, 100)),
  };
  const reportMode = normalizeReportMode(input.reportMode || (paidReady ? "memo" : "memo"));
  const includeAuditAppendix = asBooleanFlag(input.includeAuditAppendix, reportMode === "audit");
  const includeDiligenceAppendix = asBooleanFlag(input.includeDiligenceAppendix, reportMode === "audit");
  let economicsModel = normalizeEconomicsModel(input.economicsModel, {
    baselineExpansionMrr: parseFirstNumber(measurementSpec.baseline, 0),
    expectedKpiDeltaUsd45d,
    assumptions,
  });
  let economicsNarrative = compactDigestText(input.economicsNarrative || economicsModel.narrative, 180, economicsModel.narrative);

  const companyContextRaw = toListStrings(input.companyContext, [
    `Company: ${company}`,
    companyUrl ? `Website: ${companyUrl}` : "",
    `Decision owner: ${owner}`,
    `Report date: ${generatedAtDate}`,
    marketEvidenceSummary[0] ? `Market context: ${marketEvidenceSummary[0]}` : "",
  ]);
  const companySpecificContext = toListStrings(input.companySpecificContext, companyContextRaw).slice(0, 6);
  const companyContext = companySpecificContext.length ? companySpecificContext : companyContextRaw;
  const decisionWorkflow = normalizeDecisionWorkflow(input.decisionWorkflow);
  const workflowSummaryLine = compactDigestText(
    input.workflowSummaryLine || decisionWorkflow.cocktail,
    220,
    `Workflow chain: ${decisionWorkflow.completedStages}/${decisionWorkflow.stageCount} stages complete, ${decisionWorkflow.triggerCount} trigger tracks, ${decisionWorkflow.evidenceCardCount} evidence cards, ${decisionWorkflow.contradictionOpenCount} open contradictions.`
  );
  const workflowNarrative = toListStrings(
    input.workflowNarrative,
    Array.isArray(decisionWorkflow.narrative) ? decisionWorkflow.narrative : []
  ).slice(0, 4);
  const analysisTimeSaved = deriveAnalysisTimeSavedEstimate({
    explicitValue: input.analysisTimeSaved || input.analysis_time_saved,
    sourceDigests,
    claimEvidenceStats,
    decisionWorkflow,
    options,
  });
  const memoProofSnapshot = normalizeMemoProofSnapshot(input.memoProofSnapshot, {
    economicsNarrative,
    scoreSpread,
    qualityGateStatus,
    confidence,
  });
  const whyNow = toListStrings(input.whyNow || input.why_now, whyChosen).slice(0, 3);
  const guardrails = deriveGuardrails(input, riskChecks);
  const rollbackTriggers = deriveRollbackTriggers(input, riskRegister);
  const uncertainties = deriveUncertainties(input, riskRegister);
  let whyAlternativesLose = deriveWhyAlternativesLose(input, whyNotChosen);
  const uncertaintyDrivers = deriveUncertaintyDrivers(input, uncertainties, riskRegister);
  if (!impactEstimate.backed) {
    whyAlternativesLose = whyAlternativesLose.map((line) =>
      isQuantitativeImpactText(line)
        ? line.replace(/\([^)]*\$[^)]*\)/g, "").replace(/\s{2,}/g, " ").trim()
        : line
    );
  }
  const packetForecast =
    incomingPacketV2?.core?.recommendation?.forecast && typeof incomingPacketV2.core.recommendation.forecast === "object"
      ? incomingPacketV2.core.recommendation.forecast
      : {};
  const forecastInput = input.forecast && typeof input.forecast === "object" ? input.forecast : packetForecast;
  const forecast = {
    metricName: toAsciiText(forecastInput.metric_name || forecastInput.metricName, measurementSpec.metric),
    windowDays: toInteger(forecastInput.window_days || forecastInput.windowDays || economicsModel.horizonDays, 45),
    p10: Math.round(
      parseFirstNumber(forecastInput.p10, parseFirstNumber(input.forecast_p10, parseFirstNumber(economicsModel.upliftP10Usd, 0)))
    ),
    p50: Math.round(
      parseFirstNumber(forecastInput.p50, parseFirstNumber(input.forecast_p50, parseFirstNumber(economicsModel.upliftP50Usd, expectedKpiDeltaUsd45d)))
    ),
    p90: Math.round(
      parseFirstNumber(forecastInput.p90, parseFirstNumber(input.forecast_p90, parseFirstNumber(economicsModel.upliftP90Usd, expectedKpiDeltaUsd45d)))
    ),
    unit: toAsciiText(forecastInput.unit, "usd_mrr"),
  };
  forecast.metric_name = forecast.metricName;
  forecast.window_days = forecast.windowDays;
  let normalizedOptionImpactScale = NaN;
  if (
    normalizedImpactMode &&
    impactEstimate.backed &&
    Number.isFinite(recommendedOptionImpactUsd) &&
    Math.abs(recommendedOptionImpactUsd) > 0
  ) {
    const displayImpactSeed = firstPresentValue(
      Number.isFinite(parseFirstNumber(forecast.p50, NaN)) && Math.abs(parseFirstNumber(forecast.p50, NaN)) > 0
        ? forecast.p50
        : null,
      input.expectedImpact,
      input.expectedKpiDeltaUsd45d,
      input.expected_kpi_delta_usd_45d
    );
    const normalizedWinnerImpactUsd = parseFirstNumber(displayImpactSeed, NaN);
    const candidateScale = normalizedWinnerImpactUsd / recommendedOptionImpactUsd;
    if (Number.isFinite(candidateScale) && candidateScale > 0 && candidateScale < 10 && Math.abs(1 - candidateScale) > 0.05) {
      normalizedOptionImpactScale = candidateScale;
      options = options.map((option) => {
        const rawImpactUsd = parseFirstNumber(option.expectedImpactUsd, NaN);
        if (!Number.isFinite(rawImpactUsd)) return option;
        const normalizedImpactUsd = Math.round(rawImpactUsd * normalizedOptionImpactScale);
        const normalizedImpactLabel = formatPerThousandImpact(normalizedImpactUsd);
        return {
          ...option,
          expectedImpactUsd: normalizedImpactUsd,
          expectedImpact: normalizedImpactLabel,
          impactLabel: normalizedImpactLabel,
        };
      });
      recommendedOption =
        options.find((option) => option.id === optionNormalization.recommendedId) ||
        options.find((option) => option.rank === 1) ||
        options[0];
      nextBestOption = options.find((option) => option.id !== recommendedOption?.id) || options[1] || null;
      if (packetV2?.core?.recommendation && typeof packetV2.core.recommendation === "object") {
        packetV2.core.recommendation.expected_delta_usd_45d = Number.isFinite(
          parseFirstNumber(packetV2.core.recommendation.expected_delta_usd_45d, NaN)
        )
          ? Math.round(parseFirstNumber(packetV2.core.recommendation.expected_delta_usd_45d, 0) * normalizedOptionImpactScale)
          : packetV2.core.recommendation.expected_delta_usd_45d;
        if (packetV2.core.recommendation.forecast && typeof packetV2.core.recommendation.forecast === "object") {
          packetV2.core.recommendation.forecast = {
            ...packetV2.core.recommendation.forecast,
            p10: Number.isFinite(parseFirstNumber(packetV2.core.recommendation.forecast.p10, NaN))
              ? Math.round(parseFirstNumber(packetV2.core.recommendation.forecast.p10, 0) * normalizedOptionImpactScale)
              : packetV2.core.recommendation.forecast.p10,
            p50: Number.isFinite(parseFirstNumber(packetV2.core.recommendation.forecast.p50, NaN))
              ? Math.round(parseFirstNumber(packetV2.core.recommendation.forecast.p50, 0) * normalizedOptionImpactScale)
              : packetV2.core.recommendation.forecast.p50,
            p90: Number.isFinite(parseFirstNumber(packetV2.core.recommendation.forecast.p90, NaN))
              ? Math.round(parseFirstNumber(packetV2.core.recommendation.forecast.p90, 0) * normalizedOptionImpactScale)
              : packetV2.core.recommendation.forecast.p90,
            unit: "usd_per_1000_baseline",
          };
        }
      }
      if (Array.isArray(packetV2?.core?.options)) {
        packetV2.core.options = packetV2.core.options.map((option) => {
          const forecast = option?.forecast && typeof option.forecast === "object" ? option.forecast : null;
          return {
            ...option,
            expected_delta_usd_45d: Number.isFinite(parseFirstNumber(option?.expected_delta_usd_45d, NaN))
              ? Math.round(parseFirstNumber(option.expected_delta_usd_45d, 0) * normalizedOptionImpactScale)
              : option?.expected_delta_usd_45d,
            forecast: forecast
              ? {
                  ...forecast,
                  p10: Number.isFinite(parseFirstNumber(forecast.p10, NaN))
                    ? Math.round(parseFirstNumber(forecast.p10, 0) * normalizedOptionImpactScale)
                    : forecast.p10,
                  p50: Number.isFinite(parseFirstNumber(forecast.p50, NaN))
                    ? Math.round(parseFirstNumber(forecast.p50, 0) * normalizedOptionImpactScale)
                    : forecast.p50,
                  p90: Number.isFinite(parseFirstNumber(forecast.p90, NaN))
                    ? Math.round(parseFirstNumber(forecast.p90, 0) * normalizedOptionImpactScale)
                    : forecast.p90,
                  unit: "usd_per_1000_baseline",
                }
              : forecast,
          };
        });
      }
      const hasExplicitWhyChosen = toListStrings(input.whyChosen, []).length > 0;
      const hasExplicitWhyNotChosen = toListStrings(input.whyNotChosen, []).length > 0;
      const hasExplicitWhyAlternativesLose = toListStrings(
        input.whyAlternativesLose || input.why_alternatives_lose,
        []
      ).length > 0;
      if (!hasExplicitWhyChosen) {
        whyChosen = [
          `Highest projected KPI movement (${recommendedOption?.impactLabel || recommendedOption?.expectedImpact || ""}).`,
          "Selected option stays ahead of the next-best path while preserving churn and support guardrails.",
          "Risk gates passed for margin, support load, and launch readiness.",
        ];
      }
      if (!hasExplicitWhyNotChosen) {
        whyNotChosen = options
          .filter((option) => option.id !== (recommendedOption?.id || optionNormalization.recommendedId))
          .map((option) => {
            const summary = toAsciiText(option.summary).toLowerCase();
            const impact = option.impactLabel || option.expectedImpact;
            if ((/\bburst\b|\bpack\b|\bmanual\b|\btop[- ]?up\b/.test(summary))) {
              return `${option.label}: Burst packs reduce invoice-shock risk but cap upside (${impact}) versus the selected guarded policy.`;
            }
            return `${option.label}: Lower combined score (${impact}, ${option.risk} risk).`;
          })
          .slice(0, 3);
      }
      if (!hasExplicitWhyAlternativesLose) {
        whyAlternativesLose = whyNotChosen.slice(0, 3);
      }
    }
  }
  if (impactEstimate.backed) {
    if (forecast.p90 < forecast.p50) forecast.p90 = forecast.p50;
    if (forecast.p10 > forecast.p50) forecast.p10 = forecast.p50;
  } else {
    forecast.p10 = null;
    forecast.p50 = null;
    forecast.p90 = null;
    forecast.unit = "qualitative_withheld";
  }
  const decisionStakes = deriveDecisionStakes(input, forecast, recommendedOption);
  const decisionConfidence = deriveDecisionConfidence(input, confidence, confidenceDrivers);
  const decisionRiskMatrix = deriveDecisionRiskMatrix(input, {
    decisionStakes,
    recommendedOption,
    executionPlan,
  });
  const baselineForNormalization = Math.max(
    1,
    Math.abs(Math.round(parseFirstNumber(measurementSpec.baseline, baselineHint || expectedKpiDeltaUsd45d || 1)))
  );
  const impactRangeNormalized = impactEstimate.backed
    ? `${formatUsdWithPercent(forecast.p10, baselineForNormalization)} to ${formatUsdWithPercent(
        forecast.p90,
        baselineForNormalization
      )} over ${forecast.windowDays} days`
    : impactEstimate.summary;
  if (impactEstimate.backed && !/%/.test(toAsciiText(decisionStakes.revenueImpactRange))) {
    decisionStakes.revenueImpactRange = impactRangeNormalized;
  }
  if (impactEstimate.backed && !/%/.test(toAsciiText(decisionStakes.projectedUplift))) {
    decisionStakes.projectedUplift = decisionStakes.revenueImpactRange;
  }
  if (!impactEstimate.backed) {
    decisionStakes.revenueImpactRange = impactEstimate.summary;
    decisionStakes.projectedUplift = impactEstimate.summary;
  }
  if (!toAsciiText(decisionStakes.forecastHorizon)) {
    decisionStakes.forecastHorizon = `${forecast.windowDays} days`;
  }
  if (!toAsciiText(decisionStakes.baselineReference)) {
    const inferredBaselineWindow = extractWindowDaysFromText(measurementSpec.baseline, 30);
    const inferredBaselineValue = Math.max(1, Math.abs(Math.round(parseFirstNumber(measurementSpec.baseline, 0))));
    decisionStakes.baselineReference = `${formatUsd(inferredBaselineValue)} / ${inferredBaselineWindow} days`;
  }
  decisionRiskMatrix.strategicLeverageReason =
    toAsciiText(decisionRiskMatrix.strategicLeverageReason, "") ||
    deriveStrategicLeverageReason({
      input,
      decisionQuestion,
      recommendedOption,
    });

  let verdict = toAsciiText(input.verdict, "").toLowerCase();
  if (!["ship", "defer", "no_go"].includes(verdict)) {
    verdict = computeVerdict({
      guardrails,
      riskChecks,
      decisionMarginPoints: scoreSpread,
      evidenceClaims: claimEvidenceLedger,
      forecast,
    });
  }

  const nextAction = deriveNextAction(input, executionPlan, generatedAtDate);
  if (verdict === "defer" && !/collect|rerun|validate|gather/i.test(nextAction.action)) {
    nextAction.action = "Collect missing evidence, validate guardrails, and rerun this decision brief.";
  }
  if (verdict === "no_go" && !/do not|mitigat|hold|rollback|revert/i.test(nextAction.action)) {
    nextAction.action = "Do not ship; execute mitigation plan and revisit only after guardrails recover.";
  }
  const executionStatus = deriveExecutionStatus(verdict);
  const outcomeTracking = deriveOutcomeTracking(input, {
    generatedAtDate,
    owner,
    measurementSpec,
  });
  const verdictLabel = verdict === "no_go" ? "NO-GO" : verdict.toUpperCase();
  const confidencePercent = Math.round(parseFirstNumber(decisionConfidence.percent, parseFirstNumber(confidence, 0)));
  const marketSignalCount = Math.max(0, Math.round(parseFirstNumber(evidenceDiversity?.counts?.market_signal, 0)));
  const evidenceStrengthPct = Math.round(parseFirstNumber(confidenceDecomposition.evidenceConfidencePct, confidencePercent));
  const modelAgreementPct = Math.round(parseFirstNumber(confidenceDecomposition.modelConfidencePct, confidencePercent));
  const dataQualityPct = Math.round(parseFirstNumber(confidenceDecomposition.freshnessConfidencePct, confidencePercent));
  const marketSignalAlignmentPct = clamp(
    Math.round(45 + Math.min(5, marketSignalCount) * 10 + evidenceStrengthPct * 0.2),
    25,
    99
  );
  const confidenceDecompositionLines = [
    `Evidence strength: ${confidenceBandLabel(evidenceStrengthPct)} (${evidenceStrengthPct}%)`,
    `Market signal alignment: ${confidenceBandLabel(marketSignalAlignmentPct)} (${marketSignalAlignmentPct}%, ${marketSignalCount} market-backed claims)`,
    `Model agreement: ${confidenceBandLabel(modelAgreementPct)} (${modelAgreementPct}%)`,
    `Data quality: ${confidenceBandLabel(dataQualityPct)} (${dataQualityPct}%)`,
  ];
  const decisionCard = {
    decision: toAsciiText(recommendedOption?.summary, "Selected option"),
    call: verdictLabel,
    status: toAsciiText(executionStatus.status, "ON HOLD"),
    impact: toAsciiText(decisionStakes.revenueImpactRange, impactRangeNormalized),
    confidence: `${toAsciiText(decisionConfidence.label, confidenceBandLabel(confidencePercent))} (${confidencePercent}%)`,
    risk: toAsciiText(decisionStakes.customerRisk, "Moderate"),
    nextCheckpoint: toAsciiText(outcomeTracking.dueDate, "Pending"),
  };
  const decisionSnapshot = {
    impact: toAsciiText(decisionStakes.revenueImpactRange, impactRangeNormalized),
    confidence: `${toAsciiText(decisionConfidence.label, confidenceBandLabel(confidencePercent))} (${confidencePercent}%)`,
    risk: toAsciiText(decisionStakes.customerRisk, "Moderate"),
    strategicLeverage: toAsciiText(decisionRiskMatrix.strategicLeverage, toAsciiText(decisionStakes.strategicImportance, "Medium")),
    recommendation: verdictLabel,
  };
  const optionsWithNormalizedImpact = options.map((option) => {
    const display = impactEstimate.backed
      ? normalizedImpactMode
        ? toAsciiText(option.impactLabel || option.expectedImpact, "Directional uplift versus baseline")
        : formatUsdWithPercent(parseFirstNumber(option.expectedImpact, option.impactScore), baselineForNormalization)
      : IMPACT_WITHHELD_LABEL;
    return {
      ...option,
      expectedImpact: display,
      impactLabel: display,
    };
  });
  if (!impactEstimate.backed) {
    sensitivityCases = sensitivityCases.map((entry) => ({
      ...entry,
      expectedImpact: IMPACT_WITHHELD_LABEL,
    }));
    competitiveDiffRows = competitiveDiffRows.map((entry) => ({
      ...entry,
      impactDeltaVsWinnerUsd: null,
    }));
    decisionModel = {
      ...decisionModel,
      formula: "Runtime and evidence ranking applied; no numeric impact forecast attached.",
      winner:
        decisionModel && decisionModel.winner && typeof decisionModel.winner === "object"
          ? {
              ...decisionModel.winner,
              edgeVsNextBestImpactUsd: null,
              targetExpansionMrr: null,
            }
          : decisionModel?.winner,
      optionBreakdown: Array.isArray(decisionModel?.optionBreakdown)
        ? decisionModel.optionBreakdown.map((entry) => ({
            ...entry,
            expectedImpactUsd: null,
          }))
        : [],
      sensitivity: Array.isArray(decisionModel?.sensitivity)
        ? decisionModel.sensitivity.map((entry) => ({
            ...entry,
            expectedImpactUsd: null,
          }))
        : [],
    };
    economicsModel = {
      ...economicsModel,
      upliftP10Usd: null,
      upliftP50Usd: null,
      upliftP90Usd: null,
      expectedTargetExpansionMrr: null,
      edgeVsRunnerUpUsd: null,
      confidenceBandLabel: impactEstimate.summary,
      narrative: impactEstimate.summary,
    };
    economicsNarrative = impactEstimate.summary;
  }

  const memoValidation = validateMemoRequirements({
    whyNow,
    guardrails,
    nextAction,
    assumptions,
    uncertainties,
    forecast,
  });
  if (memoValidation.status !== "ok" && verdict !== "no_go") {
    verdict = "defer";
  }
  const decisionGates = buildDecisionGates({
    guardrails,
    riskChecks,
    decisionMarginPoints: scoreSpread,
    evidenceClaims: claimEvidenceLedger,
    forecast,
    verdict,
  });

  const fileSafeId = intakeId.replace(/[^a-zA-Z0-9\-_]/g, "-").slice(0, 48) || "report";

  return {
    intakeId,
    kpiBriefCount,
    company,
    owner,
    companyUrl,
    companyContext,
    companySpecificContext,
    decisionQuestion,
    recommendedCall,
    recommended_call: recommendedCall,
    confidence,
    expectedImpact,
    impactEstimateBacked: impactEstimate.backed,
    impact_estimate_backed: impactEstimate.backed,
    impactEstimateSource: impactEstimate.source,
    impact_estimate_source: impactEstimate.source,
    impactEstimateSummary: impactEstimate.summary,
    impact_estimate_summary: impactEstimate.summary,
    riskChecks,
    decisionId: intakeId,
    decision_id: intakeId,
    verdict,
    decisionMarginPoints: scoreSpread,
    decision_margin_points: scoreSpread,
    whyNow,
    why_now: whyNow,
    guardrails,
    rollbackTriggers,
    rollback_triggers: rollbackTriggers,
    uncertainties,
    nextAction,
    next_action: {
      action: nextAction.action,
      owner: nextAction.owner,
      due_date: nextAction.dueDate,
    },
    executionStatus,
    execution_status: executionStatus,
    decisionStakes,
    decision_stakes: decisionStakes,
    decisionConfidence,
    decision_confidence: decisionConfidence,
    whyAlternativesLose,
    why_alternatives_lose: whyAlternativesLose,
    uncertaintyDrivers,
    uncertainty_drivers: uncertaintyDrivers,
    outcomeTracking,
    outcome_tracking: outcomeTracking,
    forecast,
    forecast_p10: forecast.p10,
    forecast_p50: forecast.p50,
    forecast_p90: forecast.p90,
    decisionGates,
    decision_gates: decisionGates,
    memoValidation,
    memo_validation: memoValidation,
    options: optionsWithNormalizedImpact,
    scoreSpread,
    score_spread: scoreSpread,
    recommendedOptionId: recommendedOption?.id || optionNormalization.recommendedId,
    recommended_option_id: recommendedOption?.id || optionNormalization.recommendedId,
    decisionCard,
    decision_card: decisionCard,
    decisionSnapshot,
    decision_snapshot: decisionSnapshot,
    decisionRiskMatrix,
    decision_risk_matrix: decisionRiskMatrix,
    confidenceDecompositionLines: confidenceDecompositionLines.slice(0, 4),
    confidence_decomposition_lines: confidenceDecompositionLines.slice(0, 4),
    whyChosen,
    whyNotChosen,
    assumptions,
    confidenceDrivers,
    implementationSteps,
    executionPlan,
    readoutPlan,
    riskRegister,
    sensitivityCases,
    evidenceClaims,
    evidence_claims: evidenceClaims.map((entry) => ({
      claim: toAsciiText(entry.claim),
      source_title: toAsciiText(entry.sourceTitle || entry.title),
      source_url: ensureHttpUrl(entry.sourceUrl || entry.url, ""),
      quote: toAsciiText(entry.quote),
      source_type: toAsciiText(entry.sourceType || entry.source_type),
      source_category: toAsciiText(entry.sourceCategory || entry.source_category),
      evidence_tier: toAsciiText(entry.evidenceTier || entry.evidence_tier),
    })),
    claimEvidenceLedger,
    claimEvidenceStats,
    evidenceDiversity,
    executiveClaims,
    sourceDigests,
    competitorBenchmark,
    competitiveDiffRows,
    decisionModel,
    economicsModel,
    economicsNarrative,
    valueAnalysisEnabled,
    plainTextFindings,
    qualityGates: {
      paidReady,
      statusLabel: qualityGateStatus,
      failedGateIds,
      gateResults: qualityGateResults,
    },
    runtimeModeLabel,
    confidenceDecomposition,
    decisionWorkflow,
    workflowSummaryLine,
    workflowNarrative,
    analysisTimeSaved,
    memoProofSnapshot,
    useNormalizedImpact: normalizedImpactMode,
    use_normalized_impact: normalizedImpactMode,
    reportMode,
    __auditPageCount: Number.isFinite(input.__auditPageCount) ? Number(input.__auditPageCount) : undefined,
    includeAuditAppendix,
    includeDiligenceAppendix,
    marketEvidenceSummary,
    marketEvidenceCitations,
    runtimeCitations,
    measurementSpec,
    runtimeProvider,
    requestId,
    snapshotId: toAsciiText(input.snapshotId),
    generatedAt,
    packetSnippet,
    packetV2,
    rationaleSource,
    rationaleEvidence,
    fileName: `krafthaus-decision-${reportMode === "audit" ? "audit" : "memo"}-${fileSafeId}.pdf`,
  };
}

const PDF_COLORS = {
  ink: [0.075, 0.133, 0.231],
  muted: [0.373, 0.435, 0.529],
  mutedStrong: [0.322, 0.384, 0.475],
  line: [0.851, 0.886, 0.937],
  panel: [1, 1, 1],
  panelSoft: [0.965, 0.976, 0.992],
  accent: [0.204, 0.576, 0.314],
  accentSoft: [0.89, 0.957, 0.91],
  dark: [0.055, 0.102, 0.216],
  darkText: [0.933, 0.953, 1],
};

const PDF_PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PDF_IMAGE_ASSET_SPECS = {
  favicon: {
    filePath: path.join(__dirname, "..", "favicon.png"),
    resourceName: "ImFavicon",
  },
  faviconStampGray: {
    filePath: path.join(__dirname, "..", "favicon-stamp-gray.png"),
    resourceName: "ImFaviconStampGray",
  },
  wordmark: {
    filePath: path.join(__dirname, "..", "watermarkslimreal-trim-white.png"),
    resourceName: "ImWordmark",
  },
  wordmarkStampGray: {
    filePath: path.join(__dirname, "..", "watermarkslimreal-stamp-gray.png"),
    resourceName: "ImWordmarkStampGray",
  },
  lockup: {
    filePath: path.join(__dirname, "..", "watermark-lockup-trim-white.png"),
    resourceName: "ImLockup",
  },
  lockupStampGray: {
    filePath: path.join(__dirname, "..", "watermark-lockup-stamp-gray.png"),
    resourceName: "ImLockupStampGray",
  },
};
const PDF_IMAGE_CACHE = new Map();

function fmt(value) {
  return Number(value).toFixed(2).replace(/\.00$/, "");
}

function roundedRectPathCommands(x, y, width, height, radius) {
  const safeRadius = Math.min(Math.max(Number(radius) || 0, 0), Math.min(width, height) / 2);
  if (!safeRadius) {
    return `${fmt(x)} ${fmt(y)} ${fmt(width)} ${fmt(height)} re`;
  }

  const kappa = 0.5522847498;
  const control = safeRadius * kappa;
  const x0 = x;
  const x1 = x + safeRadius;
  const x2 = x + width - safeRadius;
  const x3 = x + width;
  const y0 = y;
  const y1 = y + safeRadius;
  const y2 = y + height - safeRadius;
  const y3 = y + height;

  return [
    `${fmt(x1)} ${fmt(y0)} m`,
    `${fmt(x2)} ${fmt(y0)} l`,
    `${fmt(x2 + control)} ${fmt(y0)} ${fmt(x3)} ${fmt(y1 - control)} ${fmt(x3)} ${fmt(y1)} c`,
    `${fmt(x3)} ${fmt(y2)} l`,
    `${fmt(x3)} ${fmt(y2 + control)} ${fmt(x2 + control)} ${fmt(y3)} ${fmt(x2)} ${fmt(y3)} c`,
    `${fmt(x1)} ${fmt(y3)} l`,
    `${fmt(x1 - control)} ${fmt(y3)} ${fmt(x0)} ${fmt(y2 + control)} ${fmt(x0)} ${fmt(y2)} c`,
    `${fmt(x0)} ${fmt(y1)} l`,
    `${fmt(x0)} ${fmt(y1 - control)} ${fmt(x1 - control)} ${fmt(y0)} ${fmt(x1)} ${fmt(y0)} c`,
    "h",
  ].join("\n");
}

function clampLines(lines, maxLines) {
  if (!Number.isFinite(maxLines) || maxLines <= 0 || lines.length <= maxLines) return lines;
  const safeLines = [...lines.slice(0, maxLines)];
  const last = safeLines[maxLines - 1];
  safeLines[maxLines - 1] = `${last.slice(0, Math.max(0, last.length - 3))}...`;
  return safeLines;
}

function maxCharsForWidth(width, fontSize, mono = false) {
  const factor = mono ? 0.56 : 0.52;
  return Math.max(8, Math.floor(width / (fontSize * factor)));
}

function fitTextSize(text, width, startSize, minSize = 8, mono = false) {
  let size = startSize;
  const clean = toAsciiText(text);
  while (size > minSize) {
    const maxChars = maxCharsForWidth(width, size, mono);
    if (clean.length <= maxChars) return size;
    size -= 0.5;
  }
  return minSize;
}

function estimateTextWidth(text, size, mono = false) {
  const clean = toAsciiText(text);
  const factor = mono ? 0.56 : 0.52;
  return clean.length * size * factor;
}

function maxLinesPerPageBlock(totalFixedHeight, lineHeight, preferred) {
  const availableHeight = TOP_START - BOTTOM_MARGIN;
  const theoreticalMax = Math.floor((availableHeight - totalFixedHeight) / lineHeight);
  return Math.max(1, Math.min(preferred, theoreticalMax));
}

function wrapMonospaceLines(lines, width, size, options = {}) {
  const { safetyChars = 4 } = options;
  const maxChars = Math.max(8, maxCharsForWidth(width, size, true) - safetyChars);
  const wrapped = [];
  (Array.isArray(lines) ? lines : []).forEach((entry) => {
    const text = toAsciiText(entry);
    if (!text) {
      wrapped.push("");
      return;
    }
    wrapText(text, maxChars).forEach((line) => wrapped.push(line));
  });
  return wrapped;
}

function pushCellText(state, x, top, width, height, lines, options = {}) {
  const {
    font = "F1",
    size = 8.8,
    color = PDF_COLORS.ink,
    paddingX = 5,
    lineHeight = size + 0.8,
    topPad = 0,
  } = options;
  const safeLines = (Array.isArray(lines) ? lines : []).filter((line) => line !== undefined && line !== null);
  const renderedLines = safeLines.length ? safeLines : [""];
  const blockHeight = renderedLines.length * lineHeight;
  let baselineY = top - ((height - blockHeight) / 2) - topPad - 1;
  renderedLines.forEach((line) => {
    pushText(state, x + paddingX, baselineY, line, {
      font,
      size,
      color,
    });
    baselineY -= lineHeight;
  });
}

function paethPredictor(left, up, upLeft) {
  const p = left + up - upLeft;
  const pLeft = Math.abs(p - left);
  const pUp = Math.abs(p - up);
  const pUpLeft = Math.abs(p - upLeft);
  if (pLeft <= pUp && pLeft <= pUpLeft) return left;
  if (pUp <= pUpLeft) return up;
  return upLeft;
}

function decodePngScanlines(inflatedData, width, height, bytesPerPixel, sourceLabel = "png") {
  const rowLength = width * bytesPerPixel;
  const expectedLength = (rowLength + 1) * height;
  if (!Buffer.isBuffer(inflatedData) || inflatedData.length !== expectedLength) {
    throw new Error(`PNG scanline length mismatch: ${sourceLabel}`);
  }

  const decoded = Buffer.alloc(rowLength * height);

  for (let row = 0; row < height; row += 1) {
    const srcRowOffset = row * (rowLength + 1);
    const dstRowOffset = row * rowLength;
    const filterType = inflatedData[srcRowOffset];

    for (let col = 0; col < rowLength; col += 1) {
      const raw = inflatedData[srcRowOffset + 1 + col];
      const left = col >= bytesPerPixel ? decoded[dstRowOffset + col - bytesPerPixel] : 0;
      const up = row > 0 ? decoded[dstRowOffset - rowLength + col] : 0;
      const upLeft = row > 0 && col >= bytesPerPixel ? decoded[dstRowOffset - rowLength + col - bytesPerPixel] : 0;

      let value = raw;
      if (filterType === 0) {
        value = raw;
      } else if (filterType === 1) {
        value = (raw + left) & 0xff;
      } else if (filterType === 2) {
        value = (raw + up) & 0xff;
      } else if (filterType === 3) {
        value = (raw + Math.floor((left + up) / 2)) & 0xff;
      } else if (filterType === 4) {
        value = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      } else {
        throw new Error(`Unsupported PNG filter type ${filterType}: ${sourceLabel}`);
      }

      decoded[dstRowOffset + col] = value;
    }
  }

  return decoded;
}

function parseRgbPngForPdf(buffer, sourceLabel = "png") {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || !buffer.slice(0, 8).equals(PDF_PNG_SIGNATURE)) {
    throw new Error(`Unsupported PNG asset (invalid signature): ${sourceLabel}`);
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let compressionMethod = 0;
  let filterMethod = 0;
  let interlaceMethod = 0;
  const idatChunks = [];

  while (offset + 8 <= buffer.length) {
    const chunkLength = buffer.readUInt32BE(offset);
    const chunkType = buffer.toString("ascii", offset + 4, offset + 8);
    offset += 8;
    if (offset + chunkLength + 4 > buffer.length) {
      throw new Error(`Corrupt PNG chunk layout: ${sourceLabel}`);
    }
    const chunkData = buffer.slice(offset, offset + chunkLength);
    offset += chunkLength + 4;

    if (chunkType === "IHDR") {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      compressionMethod = chunkData[10];
      filterMethod = chunkData[11];
      interlaceMethod = chunkData[12];
    } else if (chunkType === "IDAT") {
      idatChunks.push(chunkData);
    } else if (chunkType === "IEND") {
      break;
    }
  }

  if (!width || !height) {
    throw new Error(`PNG missing IHDR: ${sourceLabel}`);
  }
  if (!idatChunks.length) {
    throw new Error(`PNG missing IDAT chunks: ${sourceLabel}`);
  }
  if (bitDepth !== 8 || ![0, 2].includes(colorType)) {
    throw new Error(`PNG must be grayscale or RGB 8-bit (colorType=0|2): ${sourceLabel}`);
  }
  if (compressionMethod !== 0 || filterMethod !== 0 || interlaceMethod !== 0) {
    throw new Error(`PNG must use baseline compression/filter/interlace: ${sourceLabel}`);
  }

  const compressedIdat = Buffer.concat(idatChunks);
  const inflated = zlib.inflateSync(compressedIdat);
  const channelCount = colorType === 0 ? 1 : 3;
  const decoded = decodePngScanlines(inflated, width, height, channelCount, sourceLabel);
  const decodedRgb = channelCount === 3
    ? decoded
    : (() => {
        const rgb = Buffer.alloc(width * height * 3);
        for (let idx = 0; idx < decoded.length; idx += 1) {
          const value = decoded[idx];
          const rgbOffset = idx * 3;
          rgb[rgbOffset] = value;
          rgb[rgbOffset + 1] = value;
          rgb[rgbOffset + 2] = value;
        }
        return rgb;
      })();
  const pdfCompressed = zlib.deflateSync(decodedRgb, { level: 9 });

  return {
    width,
    height,
    compressedDataHex: pdfCompressed.toString("hex"),
  };
}

function getPdfImageAsset(assetKey) {
  if (!assetKey) return null;
  if (PDF_IMAGE_CACHE.has(assetKey)) return PDF_IMAGE_CACHE.get(assetKey);

  const spec = PDF_IMAGE_ASSET_SPECS[assetKey];
  if (!spec || !spec.filePath || !spec.resourceName) {
    PDF_IMAGE_CACHE.set(assetKey, null);
    return null;
  }

  try {
    const filePath = spec.filePath;
    const fileBuffer = fs.readFileSync(filePath);
    const parsed = parseRgbPngForPdf(fileBuffer, path.basename(filePath));
    const asset = {
      key: assetKey,
      filePath,
      resourceName: spec.resourceName,
      width: parsed.width,
      height: parsed.height,
      compressedDataHex: parsed.compressedDataHex,
    };
    PDF_IMAGE_CACHE.set(assetKey, asset);
    return asset;
  } catch (error) {
    PDF_IMAGE_CACHE.set(assetKey, null);
    return null;
  }
}

function startLayout() {
  return {
    pages: [[]],
    pageIndex: 0,
    y: TOP_START,
  };
}

function currentPage(state) {
  return state.pages[state.pageIndex];
}

function ensureSpace(state, requiredHeight) {
  if (state.y - requiredHeight >= BOTTOM_MARGIN) return;
  state.pages.push([]);
  state.pageIndex += 1;
  state.y = TOP_START;
}

function startNewPage(state) {
  state.pages.push([]);
  state.pageIndex += 1;
  state.y = TOP_START;
}

function pushRect(state, x, top, width, height, options = {}) {
  const { fill = null, stroke = null, lineWidth = 1 } = options;
  currentPage(state).push({
    type: "rect",
    x,
    y: top - height,
    width,
    height,
    fill,
    stroke,
    lineWidth,
  });
}

function pushLine(state, x1, y1, x2, y2, options = {}) {
  const { color = PDF_COLORS.line, lineWidth = 1 } = options;
  currentPage(state).push({
    type: "line",
    x1,
    y1,
    x2,
    y2,
    color,
    lineWidth,
  });
}

function pushText(state, x, y, text, options = {}) {
  const { font = "F1", size = 11, color = PDF_COLORS.ink, url = "" } = options;
  currentPage(state).push({
    type: "text",
    x,
    y,
    text: toAsciiText(text),
    font,
    size,
    color,
    url: toAsciiText(url),
  });
}

function pushImage(state, x, top, width, height, assetKey, options = {}) {
  const cleanKey = toAsciiText(assetKey);
  if (!cleanKey) return;
  const cornerRadius = Number(options.cornerRadius);
  currentPage(state).push({
    type: "image",
    assetKey: cleanKey,
    x,
    y: top - height,
    width,
    height,
    cornerRadius: Number.isFinite(cornerRadius) && cornerRadius > 0 ? cornerRadius : 0,
  });
}

function drawLabeledCard(state, x, top, width, height, label, value, options = {}) {
  const {
    background = PDF_COLORS.panelSoft,
    border = PDF_COLORS.line,
    labelColor = PDF_COLORS.muted,
    valueColor = PDF_COLORS.ink,
    valueFont = "F2",
    valueSize = 11,
  } = options;
  pushRect(state, x, top, width, height, { fill: background, stroke: border });
  pushText(state, x + 10, top - 14, label.toUpperCase(), {
    font: "F2",
    size: 8,
    color: labelColor,
  });
  const maxChars = maxCharsForWidth(width - 20, valueSize, valueFont === "F3");
  const lines = clampLines(wrapText(value, maxChars), 2);
  let y = top - 30;
  lines.forEach((line) => {
    pushText(state, x + 10, y, line, {
      font: valueFont,
      size: valueSize,
      color: valueColor,
    });
    y -= valueSize + 2;
  });
}

function deriveRiskStatus(riskChecks) {
  const value = toAsciiText(riskChecks).toLowerCase();
  if (!value) return "Review pending";
  if (
    value.includes("passed") ||
    value.includes("confirmed") ||
    value.includes("within cap") ||
    value.includes("policy-safe")
  ) {
    return "Checks passed";
  }
  if (value.includes("fail") || value.includes("blocked")) {
    return "Attention needed";
  }
  return "Review complete";
}

function drawBriefBrandLockup(state, x, top, options = {}) {
  const compact = options.compact === true;
  const iconSize = compact ? 16 : 18;
  const useWordmarkImage = options.useWordmarkImage === true;
  const useLockupImage = options.useLockupImage === true;
  const hasTitleOption = Object.prototype.hasOwnProperty.call(options, "title");
  const hasSubtitleOption = Object.prototype.hasOwnProperty.call(options, "subtitle");
  const title = toAsciiText(hasTitleOption ? options.title : "Krafthaus Decision Brief");
  const subtitle = toAsciiText(
    hasSubtitleOption ? options.subtitle : "Prepared by Krafthaus - Powered by Decide.fyi Decision API"
  );
  const hasSubtitle = Boolean(subtitle);
  const lockupAsset = useWordmarkImage && useLockupImage ? getPdfImageAsset("lockup") : null;
  const textX = x + iconSize + 8;
  const faviconAsset = getPdfImageAsset("favicon");
  const wordmarkAsset = useWordmarkImage ? getPdfImageAsset("wordmark") : null;

  if (lockupAsset) {
    const lockupHeight = compact ? 20 : 24;
    const lockupWidth = lockupHeight * (lockupAsset.width / lockupAsset.height);
    pushImage(state, x, top - 0.2, lockupWidth, lockupHeight, "lockup");
    if (hasSubtitle) {
      pushText(state, x, top - (compact ? 22.7 : 24.7), subtitle, {
        font: "F1",
        size: compact ? 8.8 : 9.4,
        color: PDF_COLORS.mutedStrong,
      });
      return compact ? 31 : 35;
    }
    return Math.ceil(lockupHeight + 3);
  }

  if (faviconAsset) {
    pushImage(state, x, top, iconSize, iconSize, "favicon", {
      cornerRadius: compact ? 3.6 : 4.2,
    });
  } else {
    pushRect(state, x, top, iconSize, iconSize, {
      fill: PDF_COLORS.dark,
      stroke: PDF_COLORS.dark,
      lineWidth: 0.8,
    });
    pushText(state, x + (compact ? 4.8 : 5.5), top - (compact ? 11.5 : 12.8), "K", {
      font: "F2",
      size: compact ? 9.1 : 10.2,
      color: PDF_COLORS.darkText,
    });
  }

  if (wordmarkAsset) {
    const wordmarkHeight = compact ? 10.8 : 12.6;
    const wordmarkWidth = wordmarkHeight * (wordmarkAsset.width / wordmarkAsset.height);
    pushImage(state, textX, top - 0.5, wordmarkWidth, wordmarkHeight, "wordmark");
  } else {
    pushText(state, textX, top - (compact ? 11.9 : 13.2), title, {
      font: "F2",
      size: compact ? 10.8 : 11.8,
      color: PDF_COLORS.ink,
    });
  }
  if (hasSubtitle) {
    pushText(state, textX, top - (compact ? 22.7 : 24.7), subtitle, {
      font: "F1",
      size: compact ? 8.8 : 9.4,
      color: PDF_COLORS.mutedStrong,
    });
  }

  if (compact) return hasSubtitle ? 27 : 19;
  return hasSubtitle ? 31 : 22;
}

function drawMemoStatusStamp(state, x, top, { status = "", qualityStatus = "" } = {}) {
  const stampWidth = 144;
  const stampHeight = 44;
  const bannerHeight = 18;
  const faviconAsset = getPdfImageAsset("faviconStampGray");
  const wordmarkAsset = getPdfImageAsset("wordmarkStampGray");
  const bannerFill = [0.66, 0.66, 0.66];
  const panelFill = [0.962, 0.962, 0.962];
  const stampGray = [0.23, 0.23, 0.23];
  const statusText = toAsciiText(status || "DECISION ON HOLD").toUpperCase();

  pushRect(state, x, top - 4, stampWidth, bannerHeight, {
    fill: bannerFill,
    stroke: null,
    lineWidth: 0,
  });
  pushText(state, x + 10, top - 16, statusText, {
    font: "F2",
    size: 10.4,
    color: [0.97, 0.97, 0.97],
  });

  const lowerTop = top - bannerHeight - 8;
  pushRect(state, x, lowerTop, stampWidth, 18, {
    fill: panelFill,
    stroke: null,
    lineWidth: 0,
  });

  if (faviconAsset && wordmarkAsset) {
    const iconHeight = 9.8;
    const iconWidth = iconHeight * (faviconAsset.width / faviconAsset.height);
    const iconTop = lowerTop - 4.3;
    const wordmarkHeight = 9.6;
    const wordmarkWidth = wordmarkHeight * (wordmarkAsset.width / wordmarkAsset.height);
    const wordmarkX = x + 14 + iconWidth;
    const wordmarkTop = lowerTop - 4.1;
    pushImage(state, x + 10, iconTop, iconWidth, iconHeight, "faviconStampGray");
    pushImage(state, wordmarkX, wordmarkTop, wordmarkWidth, wordmarkHeight, "wordmarkStampGray");
  } else {
    const iconTop = lowerTop - 3.2;
    const iconSize = 11.5;
    pushRect(state, x + 10, iconTop, iconSize, iconSize, {
      fill: stampGray,
      stroke: stampGray,
      lineWidth: 0.8,
    });
    pushText(state, x + 13.1, iconTop - 8.2, "K", {
      font: "F2",
      size: 6.8,
      color: PDF_COLORS.darkText,
    });
    pushText(state, x + 26, lowerTop - 12.2, "Krafthaus", {
      font: "F2",
      size: 8.8,
      color: stampGray,
    });
  }

  return stampHeight;
}

function drawHeaderSection(state, payload, options = {}) {
  const compact = options.compact === true;
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  if (compact) {
    const compactReportMode = asString(options.reportMode || payload?.reportMode).toLowerCase();
    const titleText = compactReportMode === "audit" ? "KRAFTHAUS DECISION AUDIT" : "KRAFTHAUS DECISION MEMO";
    const titleSize = 17;
    const auditReferenceTitle = "KRAFTHAUS DECISION AUDIT";
    const auditReferenceWidth = estimateTextWidth(auditReferenceTitle, titleSize);
    const titleUnderlineWidth = Math.min(contentWidth, Math.round(auditReferenceWidth + 34));
    const executionStatus =
      payload.executionStatus && typeof payload.executionStatus === "object"
        ? payload.executionStatus
        : payload.execution_status && typeof payload.execution_status === "object"
          ? payload.execution_status
          : deriveExecutionStatus(payload.verdict);
    const stampStatusText = (() => {
      const normalizedStatus = toAsciiText(executionStatus.status, "ON HOLD").toUpperCase();
      if (normalizedStatus === "AUTHORIZED") return "DECISION AUTHORIZED";
      if (normalizedStatus === "BLOCKED") return "DECISION BLOCKED";
      return "DECISION ON HOLD";
    })();
    const timeSavedText = `Estimated internal decision cycle time saved: ${toAsciiText(payload.analysisTimeSaved, "6 hours")}`;
    const sectionHeight = 82;

    ensureSpace(state, sectionHeight + 8);
    const top = state.y;
    drawMemoStatusStamp(state, PAGE_WIDTH - LEFT_MARGIN - 144, top + 8, {
      status: stampStatusText,
      qualityStatus: toAsciiText(payload.qualityGateStatus || payload.qualityGates?.statusLabel, ""),
    });

    const titleY = top - 14;
    pushText(state, LEFT_MARGIN, titleY, titleText, {
      font: "F2",
      size: titleSize,
      color: PDF_COLORS.ink,
    });
    let y = titleY - 8;
    pushRect(state, LEFT_MARGIN, y, titleUnderlineWidth, 3.5, { fill: PDF_COLORS.accent });
    y -= 14;

    pushText(
      state,
      LEFT_MARGIN,
      y,
      timeSavedText,
      {
      font: "F1",
      size: 9,
      color: PDF_COLORS.mutedStrong,
      }
    );

    state.y = top - sectionHeight + 12;
    return;
  }

  const metaGap = 10;
  const metaWidth = (contentWidth - metaGap) / 2;
  const metaHeight = 46;
  const titleText = "KRAFTHAUS DECISION AUDIT";
  const titleSize = 27;
  const titleWidth = estimateTextWidth(titleText, titleSize);
  const titleUnderlineWidth = Math.min(contentWidth, Math.max(220, titleWidth + 24));
  const subtitleText = "Execution-ready decision packet with clear recommendation, confidence, and audit traceability.";
  const subtitleSize = fitTextSize(subtitleText, contentWidth, 12, 10);
  const paidReady = Boolean(payload?.qualityGates?.paidReady);
  const gateStatusText = paidReady ? "PAID READY" : "DRAFT (GATES FAILED)";
  const runtimeModeText = toAsciiText(payload.runtimeModeLabel, "Heuristic fallback");
  const chipHeight = 20;
  const chipGap = 8;
  const sectionHeight = 24 + 8 + 16 + 15 + chipHeight + 12 + 11 + metaHeight * 2 + 8 + 34;

  ensureSpace(state, sectionHeight + 8);
  const top = state.y;
  let y = top;

  y -= 8;
  const brandHeight = drawBriefBrandLockup(state, LEFT_MARGIN, y, {
    compact: false,
    title: "KRAFTHAUS",
    subtitle: "",
    useWordmarkImage: true,
  });
  y -= brandHeight + 16;

  pushText(state, LEFT_MARGIN, y, titleText, {
    font: "F2",
    size: titleSize,
    color: PDF_COLORS.ink,
  });
  y -= 8;
  pushRect(state, LEFT_MARGIN, y, titleUnderlineWidth, 4, { fill: PDF_COLORS.accent });
  y -= 16;

  pushText(state, LEFT_MARGIN, y, subtitleText, {
    font: "F1",
    size: subtitleSize,
    color: PDF_COLORS.muted,
  });
  y -= 14;

  const gateChipText = `Delivery: ${gateStatusText}`;
  const modeChipText = `Evidence mode: ${runtimeModeText}`;
  const gateChipWidth = Math.max(130, estimateTextWidth(gateChipText, 9) + 16);
  const modeChipWidth = Math.max(130, estimateTextWidth(modeChipText, 9) + 16);
  const gateChipFill = paidReady ? [0.894, 0.968, 0.913] : [1, 0.941, 0.902];
  const gateChipTextColor = paidReady ? [0.106, 0.435, 0.216] : [0.706, 0.325, 0.039];
  const gateChipTop = y - 4;
  pushRect(state, LEFT_MARGIN, gateChipTop, gateChipWidth, chipHeight, {
    fill: gateChipFill,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushText(state, LEFT_MARGIN + 8, gateChipTop - 13, gateChipText, {
    font: "F2",
    size: 9,
    color: gateChipTextColor,
  });
  const modeChipX = LEFT_MARGIN + gateChipWidth + chipGap;
  pushRect(state, modeChipX, gateChipTop, modeChipWidth, chipHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushText(state, modeChipX + 8, gateChipTop - 13, modeChipText, {
    font: "F2",
    size: 9,
    color: PDF_COLORS.muted,
  });
  y -= chipHeight + 12;
  pushText(state, LEFT_MARGIN, y, `Estimated internal decision cycle time saved: ${toAsciiText(payload.analysisTimeSaved, "6 hours")}`, {
    font: "F1",
    size: 9,
    color: PDF_COLORS.muted,
  });
  y -= 11;

  y -= 4;
  drawLabeledCard(state, LEFT_MARGIN, y, metaWidth, metaHeight, "Report ID", payload.intakeId);
  drawLabeledCard(state, LEFT_MARGIN + metaWidth + metaGap, y, metaWidth, metaHeight, "Generated", payload.generatedAt);
  y -= metaHeight + 8;
  drawLabeledCard(state, LEFT_MARGIN, y, metaWidth, metaHeight, "Company", payload.company);
  drawLabeledCard(state, LEFT_MARGIN + metaWidth + metaGap, y, metaWidth, metaHeight, "Owner", payload.owner);
  y -= metaHeight;

  state.y = y - 10;
}

function drawMemoOptionRankingSection(state, payload) {
  const options = Array.isArray(payload.options) ? payload.options.slice(0, 5) : [];
  if (!options.length) return;

  const showImpactMetric = hasQuantitativeImpactEstimate(payload);
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const innerX = LEFT_MARGIN + 10;
  const innerWidth = contentWidth - 20;
  const titleLead = "Option ranking";
  const titleSep = " | ";
  const titleSub = memoOptionRankingSubtitle(payload);
  const titleLeadSize = 12.1;
  const titleSubSize = 10.1;
  const rankBadgeWidth = 18;
  const rankBadgeHeight = 12;
  const callBadgeWidth = 28;
  const callBadgeHeight = 14;
  const candidateTextSize = 8.9;
  const candidateLineGap = 8.8;
  const singleLineRowMinHeight = 26;
  const multiLineRowMinHeight = 36;
  const rowTextDownshift = 3.2;
  const rankBadgeTextDownshift = 5.6;
  const callBadgeTextDownshift = 5.4;
  const candidateX = innerX + rankBadgeWidth + 12;
  const callX = innerX + innerWidth - callBadgeWidth - 6;
  const textBlockMetrics = (size, lineCount = 1, lineGap = 0) => {
    const topOffset = size * 0.12;
    const bottomOffset = size * 0.82;
    return {
      topOffset,
      bottomOffset,
      height: topOffset + bottomOffset + Math.max(0, lineCount - 1) * lineGap,
    };
  };
  const baselineFromTop = (top, metrics) => top - metrics.topOffset;
  const centeredContentTop = (top, height, contentHeight) => top - (height - contentHeight) / 2;
  const normalizeImpactLabel = (value) =>
    toAsciiText(value)
      .replace(/\s*\(normalized[^)]*\)/gi, "")
      .replace(/\s*baseline revenue/gi, "")
      .replace(/\s*reference/gi, "")
      .replace(/\bper \$1,000\b/gi, " / $1,000")
      .replace(/\/\s*\$1,000/gi, " / $1,000")
      .replace(/\s+/g, " ")
      .trim();
  const centeredTextBaseline = (top, height, metrics, downshift = 0) =>
    baselineFromTop(centeredContentTop(top, height, metrics.height), metrics) - downshift;
  const preparedRows = options
    .map((option, idx) => {
      const isWinner = option.id === payload.recommendedOptionId;
      const impactLabel = normalizeImpactLabel(option.impactLabel || option.expectedImpact || "Impact n/a");
      const layoutImpactLabel = showImpactMetric ? impactLabel : IMPACT_WITHHELD_LABEL;
      const metricsText = showImpactMetric ? compactDigestText(impactLabel, 18, impactLabel) : "";
      const metricsTextWidth = estimateTextWidth(compactDigestText(layoutImpactLabel, 18, layoutImpactLabel), 8.3);
      const metricsX = callX - 18 - metricsTextWidth;
      const candidateWidth = Math.max(160, metricsX - candidateX - 14);
      const candidateMaxChars = Math.max(28, maxCharsForWidth(candidateWidth, candidateTextSize));
      const candidateLines = wrapText(
        `${toAsciiText(option.label, `Option ${idx + 1}`)}. ${toAsciiText(option.summary, option.recommendedCall || "")}`,
        candidateMaxChars
      );
      const candidateMetrics = textBlockMetrics(candidateTextSize, candidateLines.length, candidateLineGap);
      const impactMetrics = textBlockMetrics(8.3);
      const candidateTextDownshift = candidateLines.length > 1 ? 4.6 : 4.2;
      const rowPaddingY = candidateLines.length > 1 ? 6 : 6;
      const contentHeight = Math.max(candidateMetrics.height, impactMetrics.height, rankBadgeHeight, callBadgeHeight);
      const baselineMinimumRowHeight =
        showImpactMetric && candidateLines.length <= 1 ? singleLineRowMinHeight : multiLineRowMinHeight;
      return {
        idx,
        option,
        isWinner,
        metricsText,
        metricsX,
        candidateLines,
        candidateMetrics,
        candidateTextDownshift,
        impactMetrics,
        contentHeight,
        rowPaddingY,
        minimumRowHeight: Math.max(
          Math.ceil(contentHeight + rowPaddingY * 2 + (candidateLines.length > 1 ? candidateTextDownshift : 0)),
          baselineMinimumRowHeight
        ),
      };
    })
    .sort((a, b) => {
      if (b.isWinner !== a.isWinner) return Number(b.isWinner) - Number(a.isWinner);
      return a.idx - b.idx;
    });
  const uniformRowHeight = Math.max(
    singleLineRowMinHeight,
    ...preparedRows.map((row) => Number(row.minimumRowHeight) || singleLineRowMinHeight)
  );
  const sectionHeight = 20 + 14 + preparedRows.length * uniformRowHeight + 8;

  ensureSpace(state, sectionHeight + 8);
  const top = state.y;
  let y = top;

  pushRect(state, LEFT_MARGIN, y, contentWidth, sectionHeight, {
    fill: PDF_COLORS.panel,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  y -= 18;
  pushText(state, innerX, y, titleLead, {
    font: "F2",
    size: titleLeadSize,
    color: PDF_COLORS.ink,
  });
  const titleSepX = innerX + estimateTextWidth(titleLead, titleLeadSize);
  pushText(state, titleSepX, y, titleSep, {
    font: "F1",
    size: titleLeadSize,
    color: PDF_COLORS.ink,
  });
  pushText(state, titleSepX + estimateTextWidth(titleSep, titleLeadSize), y, titleSub, {
    font: "F1",
    size: titleSubSize,
    color: PDF_COLORS.mutedStrong,
  });
  y -= 12;

  preparedRows.forEach((row, rowIndex) => {
    const {
      idx,
      isWinner,
      metricsText,
      metricsX,
      candidateLines,
      candidateMetrics,
      candidateTextDownshift,
      impactMetrics,
      contentHeight,
      rowPaddingY,
    } = row;
    const rowHeight = uniformRowHeight;
    const rowTextBaseline = centeredTextBaseline(y, rowHeight, impactMetrics, rowTextDownshift);
    const candidateBaselineStart = centeredTextBaseline(y, rowHeight, candidateMetrics, candidateTextDownshift);
    const rankTextMetrics = textBlockMetrics(8.1);
    const rankBadgeTop = centeredContentTop(y, rowHeight, rankBadgeHeight);
    const rankTextBaseline = centeredTextBaseline(rankBadgeTop, rankBadgeHeight, rankTextMetrics, rankBadgeTextDownshift);
    const callTextMetrics = textBlockMetrics(7.8);
    const callBadgeTop = centeredContentTop(y, rowHeight, callBadgeHeight);
    const callTextBaseline = centeredTextBaseline(callBadgeTop, callBadgeHeight, callTextMetrics, callBadgeTextDownshift);

    pushRect(state, innerX, y, innerWidth, rowHeight, {
      fill: isWinner ? PDF_COLORS.accentSoft : rowIndex % 2 ? PDF_COLORS.panelSoft : [0.988, 0.993, 1],
      stroke: PDF_COLORS.line,
      lineWidth: 0.8,
    });
    const rankBadgeX = innerX + 6;
    pushRect(state, rankBadgeX, rankBadgeTop, rankBadgeWidth, rankBadgeHeight, {
      fill: isWinner ? PDF_COLORS.dark : PDF_COLORS.mutedStrong,
      stroke: isWinner ? PDF_COLORS.dark : PDF_COLORS.mutedStrong,
      lineWidth: 0.8,
    });
    const rankText = String(idx + 1);
    const rankTextWidth = estimateTextWidth(rankText, 8.1);
    pushText(
      state,
      rankBadgeX + (rankBadgeWidth - rankTextWidth) / 2,
      rankTextBaseline,
      rankText,
      {
        font: "F2",
        size: 8.1,
        color: PDF_COLORS.darkText,
      }
    );
    candidateLines.forEach((line, lineIdx) => {
      pushText(state, candidateX, candidateBaselineStart - lineIdx * candidateLineGap, line, {
        font: isWinner ? "F2" : "F1",
        size: candidateTextSize,
        color: PDF_COLORS.ink,
      });
    });
    if (showImpactMetric) {
      pushText(state, metricsX, rowTextBaseline, metricsText, {
        font: "F1",
        size: 8.3,
        color: PDF_COLORS.mutedStrong,
      });
    }
    pushRect(state, callX, callBadgeTop, callBadgeWidth, callBadgeHeight, {
      fill: isWinner ? PDF_COLORS.accent : PDF_COLORS.panel,
      stroke: PDF_COLORS.line,
      lineWidth: 0.8,
    });
    pushText(
      state,
      callX + (isWinner ? 5 : 6),
      callTextBaseline,
      isWinner ? "WIN" : "ALT",
      {
        font: "F2",
        size: 7.8,
        color: isWinner ? PDF_COLORS.darkText : PDF_COLORS.mutedStrong,
      }
    );

    y -= rowHeight;
  });

  state.y = top - sectionHeight - 8;
}

function drawExecutiveFirstPage(state, payload) {
  drawMemoMetadataSection(state, payload);
  drawMemoObjectiveSection(state, payload);
  drawMemoOptionRankingSection(state, payload);
  drawLegacyMemoExecutiveSection(state, payload);
  drawMemoDecisionControlsSection(state, payload);
}

function drawMemoMetadataSection(state, payload) {
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const gap = 10;
  const cardWidth = (contentWidth - gap) / 2;
  const cardHeight = 44;
  const sectionHeight = cardHeight * 2 + 8;

  ensureSpace(state, sectionHeight + 8);
  const top = state.y;
  let y = top;

  drawLabeledCard(state, LEFT_MARGIN, y, cardWidth, cardHeight, "Report ID", payload.intakeId, {
    valueSize: 10.2,
  });
  drawLabeledCard(state, LEFT_MARGIN + cardWidth + gap, y, cardWidth, cardHeight, "Generated", formatUtcStamp(payload.generatedAt), {
    valueSize: 10.2,
  });
  y -= cardHeight + 8;
  drawLabeledCard(state, LEFT_MARGIN, y, cardWidth, cardHeight, "Company", payload.company, {
    valueSize: 10.2,
  });
  drawLabeledCard(state, LEFT_MARGIN + cardWidth + gap, y, cardWidth, cardHeight, "Owner", payload.owner, {
    valueSize: 10.2,
  });

  state.y = top - sectionHeight - 8;
}

function drawMemoObjectiveSection(state, payload) {
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const bodyX = LEFT_MARGIN + 10;
  const bodyWidth = contentWidth - 20;
  const objectiveTagWidth = 104;
  const objectiveQuestionLines = wrapText(
    toAsciiText(payload.decisionQuestion),
    maxCharsForWidth(bodyWidth - objectiveTagWidth - 30, 10.4)
  ).slice(0, 4);
  const objectiveHeight = 24 + objectiveQuestionLines.length * 11 + 12;

  ensureSpace(state, objectiveHeight + 8);
  const top = state.y;
  let objectiveY = top - 35;

  pushRect(state, LEFT_MARGIN, top, contentWidth, objectiveHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushRect(state, bodyX + 2, top - 10, 3, objectiveHeight - 20, {
    fill: PDF_COLORS.accent,
    stroke: PDF_COLORS.accent,
    lineWidth: 0.8,
  });
  pushText(state, bodyX + 10, top - 18, "THE OBJECTIVE", {
    font: "F2",
    size: 10.4,
    color: PDF_COLORS.mutedStrong,
  });

  const objectiveTagX = LEFT_MARGIN + contentWidth - objectiveTagWidth - 10;
  pushRect(state, objectiveTagX, top - 7, objectiveTagWidth, 18, {
    fill: PDF_COLORS.panel,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushRect(state, objectiveTagX + 5, top - 9, 3, 14, {
    fill: PDF_COLORS.accent,
    stroke: PDF_COLORS.accent,
    lineWidth: 0.8,
  });
  pushText(state, objectiveTagX + 12, top - 20, "DECISION SIGNAL", {
    font: "F2",
    size: 9.2,
    color: PDF_COLORS.mutedStrong,
  });

  objectiveQuestionLines.forEach((line) => {
    pushText(state, bodyX + 10, objectiveY, line, {
      font: "F1",
      size: 10.7,
      color: PDF_COLORS.mutedStrong,
    });
    objectiveY -= 11;
  });

  state.y = top - objectiveHeight - 8;
}

function drawMemoDecisionControlsSection(state, payload) {
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const innerX = LEFT_MARGIN + 10;
  const innerWidth = contentWidth - 20;
  const cardGap = 8;
  const cardWidth = (innerWidth - cardGap * 2) / 3;
  const cardHeight = 26;
  const strategicColGap = 10;
  const strategicColWidth = (innerWidth - strategicColGap) / 2;
  const strategicLineSize = 7.6;
  const strategicLineHeight = 7.8;

  const forecast = payload.forecast && typeof payload.forecast === "object" ? payload.forecast : {};
  const decisionStakes =
    payload.decisionStakes && typeof payload.decisionStakes === "object"
      ? payload.decisionStakes
      : payload.decision_stakes && typeof payload.decision_stakes === "object"
        ? payload.decision_stakes
        : deriveDecisionStakes(payload, forecast, null);
  const decisionConfidence =
    payload.decisionConfidence && typeof payload.decisionConfidence === "object"
      ? payload.decisionConfidence
      : payload.decision_confidence && typeof payload.decision_confidence === "object"
        ? payload.decision_confidence
        : deriveDecisionConfidence(payload, payload.confidence, payload.confidenceDrivers);
  const outcomeTracking =
    payload.outcomeTracking && typeof payload.outcomeTracking === "object"
      ? payload.outcomeTracking
      : payload.outcome_tracking && typeof payload.outcome_tracking === "object"
        ? payload.outcome_tracking
        : deriveOutcomeTracking(payload, {
            generatedAtDate: toIsoDate(payload.generatedAt),
            owner: payload.owner,
            measurementSpec: payload.measurementSpec || {},
          });
  const decisionMarginPoints = Math.round(
    parseFirstNumber(payload.decisionMarginPoints ?? payload.scoreSpread, 0)
  );
  const confidencePct = Math.max(
    0,
    Math.round(parseFirstNumber(decisionConfidence.percent, parseFirstNumber(payload.confidence, 0)))
  );
  const checkpointText = compactDigestText(
    toAsciiText(
      payload.nextAction?.dueDate ||
        payload.nextAction?.due_date ||
        payload.next_action?.dueDate ||
        payload.next_action?.due_date,
      toAsciiText(outcomeTracking.dueDate, "Pending")
    ),
    28,
    "Pending"
  );
  const controlsText = [
    `Decision edge: ${decisionMarginPoints > 0 ? `+${decisionMarginPoints}` : "0"} points`,
    `Confidence: ${confidencePct}%`,
    `Customer risk: ${toAsciiText(decisionStakes.customerRisk, "Moderate")}`,
    `Next checkpoint: ${checkpointText}`,
  ].join(" | ");
  const totalOptionCount = Array.isArray(payload.options) ? payload.options.length : 0;
  const decisionControlsLabel =
    totalOptionCount > 3
      ? `DECISION CONTROLS | TOP 3 OF ${totalOptionCount} OPTIONS SHOWN`
      : "DECISION CONTROLS";
  const whyChosen = toListStrings(payload.whyChosen, []).slice(0, 2);
  const whyNotChosen = deriveWhyAlternativesLose(payload, payload.whyNotChosen).slice(0, 2);
  const strategicWinLines = (whyChosen.length
    ? whyChosen
    : [
        "Highest projected KPI movement in this packet under active guardrails.",
        "Selected option stays ahead of next-best path while preserving trust constraints.",
      ])
    .map((line) => toAsciiText(line).replace(/\s*\(normalized illustrative\)/gi, "").replace(/\bper \$1,000\b/gi, " / $1,000"))
    .flatMap((line) => wrapText(`- ${line}`, maxCharsForWidth(strategicColWidth - 6, strategicLineSize)).slice(0, 5))
    .slice(0, 8);
  const strategicLoseLines = (whyNotChosen.length
    ? whyNotChosen
    : ["Alternatives score lower on combined impact, confidence, and guardrail fit."])
    .map((line) => toAsciiText(line).replace(/\s*\(normalized illustrative\)/gi, "").replace(/\bper \$1,000\b/gi, " / $1,000"))
    .flatMap((line) => wrapText(`- ${line}`, maxCharsForWidth(strategicColWidth - 6, strategicLineSize)).slice(0, 5))
    .slice(0, 8);
  const optionCards = (totalOptionCount ? payload.options.slice(0, 3) : []).map((option, idx) => {
    const isWinner = option.id === payload.recommendedOptionId;
    const score = Math.round(parseFirstNumber(option.decisionScore, 0));
    const conf = Math.round(parseFirstNumber(option.confidence, 0));
    return {
      title: isWinner ? `${toAsciiText(option.label, String(idx + 1))} WIN` : toAsciiText(option.label, String(idx + 1)),
      detail: `Pts ${score} | ${conf}% | ${toAsciiText(option.risk, "review").toLowerCase()}`,
      tone: isWinner ? "accent" : "neutral",
    };
  });
  const strategicLineCount = Math.max(1, strategicWinLines.length, strategicLoseLines.length);
  const sectionHeight = Math.max(132, 102 + strategicLineCount * strategicLineHeight);

  ensureSpace(state, sectionHeight + 8);
  const top = state.y;
  let y = top;

  pushRect(state, LEFT_MARGIN, y, contentWidth, sectionHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushText(state, innerX, y - 15, decisionControlsLabel, {
    font: "F2",
    size: 8.8,
    color: PDF_COLORS.ink,
  });

  pushText(state, innerX, y - 24, controlsText, {
    font: "F1",
    size: 7.7,
    color: PDF_COLORS.mutedStrong,
  });

  const dividerY = y - 31;
  pushLine(state, innerX, dividerY, innerX + innerWidth, dividerY, {
    color: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  const cardTop = dividerY - 7;
  optionCards.forEach((card, idx) => {
    const cardX = innerX + idx * (cardWidth + cardGap);
    pushRect(state, cardX, cardTop, cardWidth, cardHeight, {
      fill: card.tone === "accent" ? PDF_COLORS.accentSoft : PDF_COLORS.panel,
      stroke: PDF_COLORS.line,
      lineWidth: 0.8,
    });
    pushText(state, cardX + 8, cardTop - 11, toAsciiText(card.title), {
      font: "F2",
      size: 8.4,
      color: PDF_COLORS.ink,
    });
    pushText(state, cardX + 8, cardTop - 21.5, card.detail, {
      font: "F1",
      size: 7.7,
      color: PDF_COLORS.mutedStrong,
    });
  });

  const strategicDividerY = cardTop - cardHeight - 8;
  pushLine(state, innerX, strategicDividerY, innerX + innerWidth, strategicDividerY, {
    color: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  const strategicDividerX = innerX + strategicColWidth + strategicColGap / 2;
  const strategicRightX = innerX + strategicColWidth + strategicColGap;
  const strategicHeaderY = strategicDividerY - 12;
  const strategicBottomY = top - sectionHeight + 10;
  pushLine(state, strategicDividerX, strategicDividerY - 6, strategicDividerX, strategicBottomY, {
    color: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  pushText(state, innerX, strategicHeaderY, "Why this call wins", {
    font: "F2",
    size: 9,
    color: PDF_COLORS.ink,
  });
  pushText(state, strategicRightX, strategicHeaderY, "Why alternatives lose", {
    font: "F2",
    size: 9,
    color: PDF_COLORS.ink,
  });

  let strategicLeftY = strategicHeaderY - 10;
  strategicWinLines.forEach((line) => {
    pushText(state, innerX + 4, strategicLeftY, line, {
      font: "F1",
      size: strategicLineSize,
      color: PDF_COLORS.ink,
    });
    strategicLeftY -= strategicLineHeight;
  });

  let strategicRightY = strategicHeaderY - 10;
  strategicLoseLines.forEach((line) => {
    pushText(state, strategicRightX + 4, strategicRightY, line, {
      font: "F1",
      size: strategicLineSize,
      color: PDF_COLORS.ink,
    });
    strategicRightY -= strategicLineHeight;
  });

  state.y = top - sectionHeight - 8;
}

function drawAtGlanceSection(state, payload) {
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const innerX = LEFT_MARGIN + 12;
  const innerWidth = contentWidth - 24;
  const maxChars = maxCharsForWidth(innerWidth - 20, 9.4);
  const forecast = payload.forecast && typeof payload.forecast === "object" ? payload.forecast : {};
  const whyNow = toListStrings(payload.whyNow || payload.why_now, []);
  const rollback = toListStrings(payload.rollbackTriggers || payload.rollback_triggers, []);
  const whyAlternativesLose = toListStrings(
    payload.whyAlternativesLose || payload.why_alternatives_lose,
    toListStrings(payload.whyNotChosen, [])
  );
  const uncertaintyDrivers = toListStrings(
    payload.uncertaintyDrivers || payload.uncertainty_drivers,
    toListStrings(payload.uncertainties, [])
  );
  const nextAction = payload.nextAction && typeof payload.nextAction === "object" ? payload.nextAction : {};
  const executionStatus =
    (payload.executionStatus && typeof payload.executionStatus === "object"
      ? payload.executionStatus
      : payload.execution_status && typeof payload.execution_status === "object"
        ? payload.execution_status
        : deriveExecutionStatus(payload.verdict)) || {};
  const decisionStakes =
    (payload.decisionStakes && typeof payload.decisionStakes === "object"
      ? payload.decisionStakes
      : payload.decision_stakes && typeof payload.decision_stakes === "object"
        ? payload.decision_stakes
        : deriveDecisionStakes(payload, forecast, null)) || {};
  const decisionConfidence =
    (payload.decisionConfidence && typeof payload.decisionConfidence === "object"
      ? payload.decisionConfidence
      : payload.decision_confidence && typeof payload.decision_confidence === "object"
        ? payload.decision_confidence
        : deriveDecisionConfidence(payload, payload.confidence, payload.confidenceDrivers)) || {};
  const outcomeTracking =
    (payload.outcomeTracking && typeof payload.outcomeTracking === "object"
      ? payload.outcomeTracking
      : payload.outcome_tracking && typeof payload.outcome_tracking === "object"
        ? payload.outcome_tracking
        : deriveOutcomeTracking(payload, {
            generatedAtDate: toIsoDate(payload.generatedAt),
            owner: payload.owner,
            measurementSpec: payload.measurementSpec || {},
          })) || {};
  const memoValidation = payload.memoValidation && typeof payload.memoValidation === "object" ? payload.memoValidation : { status: "ok", missing: [] };
  const evidenceDiversity =
    payload.evidenceDiversity && typeof payload.evidenceDiversity === "object"
      ? payload.evidenceDiversity
      : buildEvidenceDiversity(payload.claimEvidenceLedger);
  const decisionGates =
    payload.decisionGates && typeof payload.decisionGates === "object"
      ? payload.decisionGates
      : { shipIf: [], deferIf: [], noGoIf: [], diagnostics: [], resultLabel: "Gate result: unknown" };
  const decisionRiskMatrix =
    payload.decisionRiskMatrix && typeof payload.decisionRiskMatrix === "object"
      ? payload.decisionRiskMatrix
      : payload.decision_risk_matrix && typeof payload.decision_risk_matrix === "object"
        ? payload.decision_risk_matrix
        : deriveDecisionRiskMatrix(payload, {
            decisionStakes,
            recommendedOption: Array.isArray(payload.options) ? payload.options[0] || null : null,
            executionPlan: Array.isArray(payload.executionPlan) ? payload.executionPlan : [],
          });
  const confidenceDecomposition = payload.confidenceDecomposition && typeof payload.confidenceDecomposition === "object"
    ? payload.confidenceDecomposition
    : {};
  const confidenceDecompositionLines = toListStrings(
    payload.confidenceDecompositionLines || payload.confidence_decomposition_lines,
    [
      `Evidence strength: ${confidenceBandLabel(parseFirstNumber(confidenceDecomposition.evidenceConfidencePct, parseFirstNumber(decisionConfidence.percent, 0)))} (${Math.round(parseFirstNumber(confidenceDecomposition.evidenceConfidencePct, parseFirstNumber(decisionConfidence.percent, 0)))}%)`,
      `Market signal alignment: ${confidenceBandLabel(
        clamp(
          Math.round(45 + Math.min(5, parseFirstNumber(evidenceDiversity?.counts?.market_signal, 0)) * 10 + parseFirstNumber(confidenceDecomposition.evidenceConfidencePct, 70) * 0.2),
          25,
          99
        )
      )}`,
      `Model agreement: ${confidenceBandLabel(parseFirstNumber(confidenceDecomposition.modelConfidencePct, parseFirstNumber(decisionConfidence.percent, 0)))} (${Math.round(parseFirstNumber(confidenceDecomposition.modelConfidencePct, parseFirstNumber(decisionConfidence.percent, 0)))}%)`,
      `Data quality: ${confidenceBandLabel(parseFirstNumber(confidenceDecomposition.freshnessConfidencePct, parseFirstNumber(decisionConfidence.percent, 0)))} (${Math.round(parseFirstNumber(confidenceDecomposition.freshnessConfidencePct, parseFirstNumber(decisionConfidence.percent, 0)))}%)`,
    ]
  ).slice(0, 4);
  const decisionCard =
    payload.decisionCard && typeof payload.decisionCard === "object"
      ? payload.decisionCard
      : payload.decision_card && typeof payload.decision_card === "object"
        ? payload.decision_card
        : {
            decision: toAsciiText(payload.recommendedCall, "Selected option"),
            call: toAsciiText(payload.verdict, "DEFER").toUpperCase(),
            status: toAsciiText(executionStatus.status, "ON HOLD"),
            impact: toAsciiText(decisionStakes.revenueImpactRange, `P10 ${formatSignedUsd(forecast.p10)} to P90 ${formatSignedUsd(forecast.p90)}`),
            confidence: `${toAsciiText(decisionConfidence.label, "Medium")} (${Math.round(
              parseFirstNumber(decisionConfidence.percent, parseFirstNumber(payload.confidence, 0))
            )}%)`,
            risk: toAsciiText(decisionStakes.customerRisk, "Moderate"),
            nextCheckpoint: toAsciiText(outcomeTracking.dueDate, "Pending"),
          };
  const decisionSnapshot =
    payload.decisionSnapshot && typeof payload.decisionSnapshot === "object"
      ? payload.decisionSnapshot
      : payload.decision_snapshot && typeof payload.decision_snapshot === "object"
        ? payload.decision_snapshot
        : {
            impact: toAsciiText(decisionStakes.revenueImpactRange, `P10 ${formatSignedUsd(forecast.p10)} to P90 ${formatSignedUsd(forecast.p90)}`),
            confidence: `${toAsciiText(decisionConfidence.label, "Medium")} (${Math.round(
              parseFirstNumber(decisionConfidence.percent, parseFirstNumber(payload.confidence, 0))
            )}%)`,
            risk: toAsciiText(decisionStakes.customerRisk, "Moderate"),
            strategicLeverage: toAsciiText(decisionRiskMatrix.strategicLeverage, toAsciiText(decisionStakes.strategicImportance, "Medium")),
            recommendation: toAsciiText(payload.verdict, "DEFER").toUpperCase(),
          };
  const shipGateLines = toListStrings(decisionGates.shipIf, []);
  const deferGateLines = toListStrings(decisionGates.deferIf, []);
  const noGoGateLines = toListStrings(decisionGates.noGoIf, []);
  const decisionGateLines = [
    toAsciiText(decisionGates.resultLabel, "Gate result: unknown"),
    shipGateLines[0] ? `Ship if: ${shipGateLines[0]}` : "",
    deferGateLines[0] ? `Defer if: ${deferGateLines[0]}` : "",
    noGoGateLines[0] ? `No-go if: ${noGoGateLines[0]}` : "",
    `Evidence mix: ${toAsciiText(evidenceDiversity.summary, "Company 0 | External 0 | Market 0 | Model 0")}`,
  ].filter((line) => toAsciiText(line));
  const blocks = [
    {
      title: "1) Decision gates",
      lines: decisionGateLines,
    },
    {
      title: "2) Execution status",
      lines: [
        `Execution status: ${toAsciiText(executionStatus.status, "ON HOLD")}`,
        `Call: ${toAsciiText(payload.recommendedCall, "No recommendation available.")}`,
        `Detail: ${toAsciiText(executionStatus.detail, "Decision awaiting additional validation.")}`,
        `Decision margin: +${Math.round(
          parseFirstNumber(payload.decisionMarginPoints ?? payload.scoreSpread, 0)
        )} score points vs next-best option`,
      ],
    },
    {
      title: "3) Decision stakes",
      lines: [
        `Baseline reference: ${toAsciiText(decisionStakes.baselineReference, "Not provided")}`,
        `Forecast horizon: ${toAsciiText(decisionStakes.forecastHorizon, `${Math.max(1, Math.round(parseFirstNumber(forecast.windowDays, 45)))} days`)}`,
        `Projected uplift: ${toAsciiText(
          decisionStakes.projectedUplift || decisionStakes.revenueImpactRange,
          `P10 ${formatSignedUsd(forecast.p10)} to P90 ${formatSignedUsd(forecast.p90)}`
        )}`,
        `Customer risk: ${toAsciiText(decisionStakes.customerRisk, "Moderate")}`,
        `Strategic importance: ${toAsciiText(decisionStakes.strategicImportance, "Medium")}`,
      ],
    },
    {
      title: "4) Risk profile matrix",
      lines: [
        `Reversibility: ${toAsciiText(decisionRiskMatrix.reversibility, "Medium")}`,
        `Implementation cost: ${toAsciiText(decisionRiskMatrix.implementationCost, "Medium")}`,
        `Customer impact: ${toAsciiText(decisionRiskMatrix.customerImpact, "Medium")}`,
        `Strategic leverage: ${toAsciiText(decisionRiskMatrix.strategicLeverage, "Medium")}`,
        `Reason: ${toAsciiText(decisionRiskMatrix.strategicLeverageReason, "Sets precedent for similar future decisions.")}`,
      ],
    },
    {
      title: "5) Expected confidence",
      lines: [
        `Decision confidence: ${toAsciiText(decisionConfidence.label, confidenceBandLabel(decisionConfidence.percent))} (${Math.round(
          parseFirstNumber(decisionConfidence.percent, parseFirstNumber(payload.confidence, 0))
        )}%)`,
        "Derived from:",
        ...confidenceDecompositionLines.map((line) => `- ${line}`),
      ],
    },
    {
      title: "6) Why this call wins now",
      lines: (whyNow.length ? whyNow : toListStrings(payload.whyChosen, [])).slice(0, 3).map((line) => `- ${line}`),
    },
    {
      title: "7) Why alternatives lose",
      lines: (whyAlternativesLose.length
        ? whyAlternativesLose.slice(0, 3).map((line) => `- ${line}`)
        : ["- Alternatives were not selected due to lower combined score and weaker guardrail fit."]),
    },
    {
      title: "8) Uncertainty drivers",
      lines: [
        ...uncertaintyDrivers.slice(0, 3).map((line) => `- ${line}`),
        rollback[0] ? `Downside trigger: ${rollback[0]}` : "",
      ].filter(Boolean),
    },
    {
      title: "9) Next action + outcome loop",
      lines: [
        `${toAsciiText(nextAction.dueDate, "Pending date")} - ${toAsciiText(nextAction.owner, "Decision owner")}: ${toAsciiText(
          nextAction.action,
          "Define concrete next action."
        )}`,
        `${toAsciiText(outcomeTracking.status, "Pending Day-45 readout")} | ${toAsciiText(
          outcomeTracking.dueDate,
          "Pending date"
        )} | ${toAsciiText(outcomeTracking.owner, "Decision owner")}`,
        `Outcome metric: ${toAsciiText(outcomeTracking.metric, "Primary KPI")}`,
      ],
    },
  ];

  const renderedBlocks = blocks.map((block) => {
    const lines = [];
    (block.lines || []).forEach((line) => {
      wrapText(toAsciiText(line), maxChars).forEach((wrapped) => lines.push(wrapped));
    });
    return { title: block.title, lines: lines.slice(0, 10) };
  });

  const executiveCardGap = 8;
  const executiveCardWidth = (innerWidth - executiveCardGap * 2) / 3;
  const executiveLineHeight = 9;
  const executiveCardMaxChars = maxCharsForWidth(executiveCardWidth - 18, 9.2);
  const executiveCards = [
    {
      title: "Decision",
      lines: wrapText(
        toAsciiText(decisionCard.decision, toAsciiText(payload.recommendedCall, "Selected option")),
        executiveCardMaxChars
      ).slice(0, 3),
    },
    {
      title: "Status",
      lines: wrapText(
        toAsciiText(decisionCard.status, toAsciiText(executionStatus.status, "ON HOLD")),
        executiveCardMaxChars
      ).slice(0, 2),
    },
    {
      title: "Next checkpoint",
      lines: wrapText(
        toAsciiText(decisionCard.nextCheckpoint, toAsciiText(outcomeTracking.dueDate, "Pending")),
        executiveCardMaxChars
      ).slice(0, 2),
    },
  ];
  const executiveCardHeight =
    26 + Math.max(1, ...executiveCards.map((card) => Math.max(1, card.lines.length))) * executiveLineHeight;
  const snapshotSummaryLine = [
    `Impact: ${toAsciiText(decisionSnapshot.impact, toAsciiText(decisionStakes.revenueImpactRange, ""))}`,
    `Confidence: ${toAsciiText(decisionSnapshot.confidence, `${toAsciiText(decisionConfidence.label, "Medium")} (${Math.round(parseFirstNumber(decisionConfidence.percent, parseFirstNumber(payload.confidence, 0)))}%)`)}`,
    `Risk: ${toAsciiText(decisionSnapshot.risk, toAsciiText(decisionStakes.customerRisk, "Moderate"))}`,
    `Strategic leverage: ${toAsciiText(decisionSnapshot.strategicLeverage, toAsciiText(decisionRiskMatrix.strategicLeverage, "Medium"))}`,
  ].join(" | ");
  const snapshotSummaryLines = wrapText(snapshotSummaryLine, maxCharsForWidth(innerWidth - 16, 9))
    .slice(0, 3);
  const snapshotSummaryHeight = 22 + Math.max(1, snapshotSummaryLines.length) * 9;

  const warningLines = memoValidation.status === "ok"
    ? []
    : wrapText(
      `Memo validation: insufficient_evidence (${toListStrings(memoValidation.missing, []).join(", ") || "missing required fields"})`,
      maxCharsForWidth(innerWidth - 20, 8.8)
    ).slice(0, 2);

  const sectionHeight =
    12 +
    executiveCardHeight +
    8 +
    snapshotSummaryHeight +
    10 +
    18 +
    12 +
    (warningLines.length ? 22 + warningLines.length * 9 : 0) +
    renderedBlocks.reduce((total, block) => total + 14 + Math.max(1, block.lines.length) * 10 + 6, 0) +
    10;

  ensureSpace(state, sectionHeight + 8);
  const top = state.y;
  let y = top;

  pushRect(state, LEFT_MARGIN, y, contentWidth, sectionHeight, {
    fill: PDF_COLORS.panel,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  y -= 12;
  const executiveTop = y;
  executiveCards.forEach((card, idx) => {
    const cardX = innerX + idx * (executiveCardWidth + executiveCardGap);
    pushRect(state, cardX, executiveTop, executiveCardWidth, executiveCardHeight, {
      fill: PDF_COLORS.panelSoft,
      stroke: PDF_COLORS.line,
      lineWidth: 0.8,
    });
    pushText(state, cardX + 8, executiveTop - 12, toAsciiText(card.title).toUpperCase(), {
      font: "F2",
      size: 8.7,
      color: PDF_COLORS.muted,
    });
    let lineY = executiveTop - 22;
    card.lines.forEach((line) => {
      pushText(state, cardX + 8, lineY, line, {
        font: "F2",
        size: 9.2,
        color: PDF_COLORS.ink,
      });
      lineY -= executiveLineHeight;
    });
  });
  y -= executiveCardHeight + 8;
  pushRect(state, innerX, y, innerWidth, snapshotSummaryHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushText(state, innerX + 8, y - 12, "Decision snapshot", {
    font: "F2",
    size: 8.7,
    color: PDF_COLORS.muted,
  });
  let snapshotY = y - 22;
  snapshotSummaryLines.forEach((line) => {
    pushText(state, innerX + 8, snapshotY, line, {
      font: "F1",
      size: 9,
      color: PDF_COLORS.ink,
    });
    snapshotY -= 9;
  });
  y -= snapshotSummaryHeight + 10;

  y -= 18;
  pushText(state, innerX, y, "60-second decision brief", {
    font: "F2",
    size: 14,
    color: PDF_COLORS.ink,
  });
  y -= 14;

  if (warningLines.length) {
    const warningTop = y;
    const warningHeight = 10 + warningLines.length * 9;
    pushRect(state, innerX, warningTop, innerWidth, warningHeight, {
      fill: [1, 0.941, 0.902],
      stroke: PDF_COLORS.line,
      lineWidth: 0.8,
    });
    let warningY = warningTop - 12;
    warningLines.forEach((line) => {
      pushText(state, innerX + 8, warningY, line, {
        font: "F2",
        size: 8.8,
        color: [0.706, 0.325, 0.039],
      });
      warningY -= 9;
    });
    y -= warningHeight + 8;
  }

  renderedBlocks.forEach((block) => {
    pushText(state, innerX, y, block.title, {
      font: "F2",
      size: 9.8,
      color: PDF_COLORS.ink,
    });
    y -= 11;
    block.lines.forEach((line) => {
      pushText(state, innerX + 8, y, line, {
        font: "F1",
        size: 9.2,
        color: PDF_COLORS.ink,
      });
      y -= 10;
    });
    y -= 4;
  });

  state.y = top - sectionHeight - 10;
}

function drawLegacyMemoExecutiveSection(state, payload) {
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const signalGap = 10;
  const bodyX = LEFT_MARGIN + 10;
  const bodyWidth = contentWidth - 20;
  const signalLeftWidth = (contentWidth - signalGap) / 2;
  const signalRightWidth = signalLeftWidth;
  const strategicColGap = 10;
  const strategicColWidth = (bodyWidth - strategicColGap) / 2;
  const strategicLineSize = 7.6;
  const strategicLineHeight = 7.8;

  const forecast = payload.forecast && typeof payload.forecast === "object" ? payload.forecast : {};
  const decisionStakes =
    payload.decisionStakes && typeof payload.decisionStakes === "object"
      ? payload.decisionStakes
      : payload.decision_stakes && typeof payload.decision_stakes === "object"
        ? payload.decision_stakes
        : deriveDecisionStakes(payload, forecast, null);
  const decisionConfidence =
    payload.decisionConfidence && typeof payload.decisionConfidence === "object"
      ? payload.decisionConfidence
      : payload.decision_confidence && typeof payload.decision_confidence === "object"
        ? payload.decision_confidence
        : deriveDecisionConfidence(payload, payload.confidence, payload.confidenceDrivers);
  const decisionRiskMatrix =
    payload.decisionRiskMatrix && typeof payload.decisionRiskMatrix === "object"
      ? payload.decisionRiskMatrix
      : payload.decision_risk_matrix && typeof payload.decision_risk_matrix === "object"
        ? payload.decision_risk_matrix
        : deriveDecisionRiskMatrix(payload, {
            decisionStakes,
            recommendedOption: Array.isArray(payload.options) ? payload.options[0] || null : null,
            executionPlan: Array.isArray(payload.executionPlan) ? payload.executionPlan : [],
          });
  const outcomeTracking =
    payload.outcomeTracking && typeof payload.outcomeTracking === "object"
      ? payload.outcomeTracking
      : payload.outcome_tracking && typeof payload.outcome_tracking === "object"
        ? payload.outcome_tracking
        : deriveOutcomeTracking(payload, {
            generatedAtDate: toIsoDate(payload.generatedAt),
            owner: payload.owner,
            measurementSpec: payload.measurementSpec || {},
          });
  const executionStatus =
    payload.executionStatus && typeof payload.executionStatus === "object"
      ? payload.executionStatus
      : payload.execution_status && typeof payload.execution_status === "object"
        ? payload.execution_status
        : deriveExecutionStatus(payload.verdict);
  const decisionGates =
    payload.decisionGates && typeof payload.decisionGates === "object"
      ? payload.decisionGates
      : { shipIf: [], deferIf: [], noGoIf: [], diagnostics: [], resultLabel: "Gate result: unknown" };
  const whyChosen = toListStrings(payload.whyChosen, []).slice(0, 2);
  const whyNotChosen = deriveWhyAlternativesLose(payload, payload.whyNotChosen).slice(0, 2);

  const confidencePct = Math.round(
    parseFirstNumber(decisionConfidence.percent, parseFirstNumber(payload.confidence, 0))
  );
  const decisionMarginPoints = Math.round(
    parseFirstNumber(payload.decisionMarginPoints ?? payload.scoreSpread, 0)
  );
  const quantitativeImpactBacked = hasQuantitativeImpactEstimate(payload);
  const withheldImpactSummary = impactEstimateSummaryText(payload);
  const signalHeaderLabel = "DECISION SIGNAL";
  const signalStrength = "Recommendation:";
  const decisionVerdict = toAsciiText(payload.verdict, "DEFER").replace(/_/g, " ").toUpperCase();
  const projectedBase = quantitativeImpactBacked ? formatUsdWithPercent(parseFirstNumber(forecast.p50, 0), 1000) : "";
  const projectedLow = quantitativeImpactBacked ? formatUsdWithPercent(parseFirstNumber(forecast.p10, 0), 1000) : "";
  const projectedHigh = quantitativeImpactBacked ? formatUsdWithPercent(parseFirstNumber(forecast.p90, 0), 1000) : "";
  const verdictHeadline = decisionVerdict;
  const cleanedRecommendationDetail = compactDigestText(
    toAsciiText(payload.recommendedCall, "Recommendation pending.").replace(/^(ship|defer|hold|call)\s+/i, ""),
    64,
    "Recommendation pending."
  );

  const verdictSize = fitTextSize(verdictHeadline, signalLeftWidth - 36, 22, 17);
  const signalBodySize = 8.9;
  const signalBodyLineStep = 10.2;
  const leftSignalBodyLines = wrapText(
    cleanedRecommendationDetail,
    maxCharsForWidth(signalLeftWidth - 20, signalBodySize)
  ).slice(0, 2);
  const rightImpactSeedLines = quantitativeImpactBacked
    ? [
        `LOW: ${projectedLow}`,
        `BASE: ${projectedBase}`,
        `HIGH: ${projectedHigh}`,
        `${toAsciiText(decisionStakes.baselineReference, "$1,000 baseline revenue").replace(/\s*\(normalized[^)]*\)/gi, "").replace(/^Baseline reference:\s*/i, "")}`,
      ]
    : [
        withheldImpactSummary,
        "Decision remains ranked on runtime score, confidence, and guardrail fit.",
      ];
  const rightImpactLines = rightImpactSeedLines
    .flatMap((line) => wrapText(line, maxCharsForWidth(signalRightWidth - 20, 9.2)).slice(0, 2))
    .slice(0, 8);
  const strategicWinLines = (whyChosen.length
    ? whyChosen
    : [
        "Highest projected KPI movement in this packet under active guardrails.",
        "Selected option stays ahead of next-best path while preserving trust constraints.",
      ])
    .map((line) => toAsciiText(line).replace(/\s*\(normalized illustrative\)/gi, "").replace(/\bper \$1,000\b/gi, " / $1,000"))
    .flatMap((line) => wrapText(`- ${line}`, maxCharsForWidth(strategicColWidth - 6, strategicLineSize)).slice(0, 5))
    .slice(0, 8);
  const strategicLoseLines = (whyNotChosen.length
    ? whyNotChosen
    : ["Alternatives score lower on combined impact, confidence, and guardrail fit."])
    .map((line) => toAsciiText(line).replace(/\s*\(normalized illustrative\)/gi, "").replace(/\bper \$1,000\b/gi, " / $1,000"))
    .flatMap((line) => wrapText(`- ${line}`, maxCharsForWidth(strategicColWidth - 6, strategicLineSize)).slice(0, 5))
    .slice(0, 8);

  const signalHeight = Math.max(116, 54 + verdictSize + leftSignalBodyLines.length * signalBodyLineStep + 10);
  const impactHeight = Math.max(100, 30 + rightImpactLines.length * 10);
  const strategicHeight = Math.max(116, 28 + 10 + Math.max(strategicWinLines.length, strategicLoseLines.length) * strategicLineHeight + 12);
  const blockGap = 8;
  const reserveBlock = (height, afterGap = blockGap) => {
    ensureSpace(state, height + 8);
    const top = state.y;
    state.y = top - height - afterGap;
    return top;
  };

  const rowHeight = Math.max(signalHeight, impactHeight);
  const rowTop = reserveBlock(rowHeight);
  pushRect(state, LEFT_MARGIN, rowTop, signalLeftWidth, rowHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushRect(state, LEFT_MARGIN + signalLeftWidth + signalGap, rowTop, signalRightWidth, rowHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushRect(state, LEFT_MARGIN + 6, rowTop - 10, 3, rowHeight - 20, {
    fill: PDF_COLORS.accent,
    stroke: PDF_COLORS.accent,
    lineWidth: 0.8,
  });
  pushText(state, LEFT_MARGIN + 14, rowTop - 18, signalHeaderLabel, {
    font: "F2",
    size: 9.4,
    color: PDF_COLORS.ink,
  });
  const signalHeaderX = LEFT_MARGIN + 14;
  const recommendationY = rowTop - 35;
  pushText(state, signalHeaderX, recommendationY, signalStrength, {
    font: "F2",
    size: 8.8,
    color: PDF_COLORS.mutedStrong,
  });
  const shipY = recommendationY - 27;
  pushText(state, signalHeaderX, shipY, verdictHeadline, {
    font: "F2",
    size: verdictSize,
    color: PDF_COLORS.ink,
  });
  const shipUnderlineWidth = Math.min(signalLeftWidth - 28, estimateTextWidth(verdictHeadline, verdictSize) + 8);
  pushRect(state, signalHeaderX, shipY - 5.5, shipUnderlineWidth, 2.8, {
    fill: PDF_COLORS.accent,
    stroke: PDF_COLORS.accent,
    lineWidth: 0.8,
  });
  let signalY = shipY - verdictSize - 10;
  leftSignalBodyLines.forEach((line) => {
    pushText(state, signalHeaderX, signalY, line, {
      font: "F1",
      size: signalBodySize,
      color: PDF_COLORS.mutedStrong,
    });
    signalY -= signalBodyLineStep;
  });
  const impactX = LEFT_MARGIN + signalLeftWidth + signalGap;
  pushText(state, impactX + 10, rowTop - 18, "RISK-ADJUSTED IMPACT", {
    font: "F2",
    size: 9.4,
    color: PDF_COLORS.ink,
  });
  let impactY = rowTop - 40;
  rightImpactLines.forEach((line, index) => {
    pushText(state, impactX + 10, impactY, line, {
      font: "F1",
      size: 8.9,
      color: PDF_COLORS.ink,
    });
    impactY -= index === 2 ? 17.2 : 9.2;
  });

}

function drawMemoStrategicCaseSection(state, payload) {
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const bodyX = LEFT_MARGIN + 10;
  const bodyWidth = contentWidth - 20;
  const strategicColGap = 10;
  const strategicColWidth = (bodyWidth - strategicColGap) / 2;
  const strategicLineSize = 7.6;
  const strategicLineHeight = 7.8;
  const whyChosen = toListStrings(payload.whyChosen, []).slice(0, 2);
  const whyNotChosen = deriveWhyAlternativesLose(payload, payload.whyNotChosen).slice(0, 2);
  const strategicWinLines = (whyChosen.length
    ? whyChosen
    : [
        "Highest projected KPI movement in this packet under active guardrails.",
        "Selected option stays ahead of next-best path while preserving trust constraints.",
      ])
    .map((line) => toAsciiText(line).replace(/\s*\(normalized illustrative\)/gi, "").replace(/\bper \$1,000\b/gi, " / $1,000"))
    .flatMap((line) => wrapText(`- ${line}`, maxCharsForWidth(strategicColWidth - 6, strategicLineSize)).slice(0, 5))
    .slice(0, 8);
  const strategicLoseLines = (whyNotChosen.length
    ? whyNotChosen
    : ["Alternatives score lower on combined impact, confidence, and guardrail fit."])
    .map((line) => toAsciiText(line).replace(/\s*\(normalized illustrative\)/gi, "").replace(/\bper \$1,000\b/gi, " / $1,000"))
    .flatMap((line) => wrapText(`- ${line}`, maxCharsForWidth(strategicColWidth - 6, strategicLineSize)).slice(0, 5))
    .slice(0, 8);
  const strategicHeight = Math.max(116, 28 + 10 + Math.max(strategicWinLines.length, strategicLoseLines.length) * strategicLineHeight + 12);

  ensureSpace(state, strategicHeight + 16);
  const strategicTop = state.y;
  state.y = strategicTop - strategicHeight - 8;
  pushRect(state, LEFT_MARGIN, strategicTop, contentWidth, strategicHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushText(state, bodyX, strategicTop - 14, "STRATEGIC CASE", {
    font: "F2",
    size: 10,
    color: PDF_COLORS.ink,
  });
  const strategicDividerX = bodyX + strategicColWidth + strategicColGap / 2;
  pushLine(state, strategicDividerX, strategicTop - 30, strategicDividerX, strategicTop - strategicHeight + 12, {
    color: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  let strategicY = strategicTop - 30;
  pushText(state, bodyX, strategicY, "Why this call wins", {
    font: "F2",
    size: 9,
    color: PDF_COLORS.ink,
  });
  strategicY -= 10;
  strategicWinLines.forEach((line) => {
    pushText(state, bodyX + 4, strategicY, line, {
      font: "F1",
      size: strategicLineSize,
      color: PDF_COLORS.ink,
    });
    strategicY -= strategicLineHeight;
  });
  let strategicRightY = strategicTop - 30;
  const strategicRightX = bodyX + strategicColWidth + strategicColGap;
  pushText(state, strategicRightX, strategicRightY, "Why alternatives lose", {
    font: "F2",
    size: 9,
    color: PDF_COLORS.ink,
  });
  strategicRightY -= 10;
  strategicLoseLines.forEach((line) => {
    pushText(state, strategicRightX + 4, strategicRightY, line, {
      font: "F1",
      size: strategicLineSize,
      color: PDF_COLORS.ink,
    });
    strategicRightY -= strategicLineHeight;
  });
}

function drawAuditPageMapPage(payload, entries = []) {
  const state = startLayout();
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const innerX = LEFT_MARGIN + 12;
  const innerWidth = contentWidth - 24;
  const safeEntries = (Array.isArray(entries) ? entries : []).filter(
    (entry) => entry && toAsciiText(entry.title) && Number.isFinite(entry.page)
  );
  const rowHeight = 26;
  const panelHeight = 30 + safeEntries.length * rowHeight + 10;
  const sectionHeight = 18 + 12 + 10 + panelHeight + 12;
  const top = state.y;
  let y = top;

  pushRect(state, LEFT_MARGIN, y, contentWidth, sectionHeight, {
    fill: PDF_COLORS.panel,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  y -= 18;
  pushText(state, innerX, y, "PAGE MAP", {
    font: "F2",
    size: 14,
    color: PDF_COLORS.ink,
  });
  y -= 12;
  pushText(state, innerX, y, "Quick navigation across the executive audit and supporting diligence.", {
    font: "F1",
    size: 8.9,
    color: PDF_COLORS.muted,
  });
  y -= 10;

  pushRect(state, innerX, y, innerWidth, panelHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  let rowTop = y - 10;
  safeEntries.forEach((entry, idx) => {
    if (idx > 0) {
      pushLine(state, innerX + 10, rowTop + 1, innerX + innerWidth - 10, rowTop + 1, {
        color: PDF_COLORS.line,
        lineWidth: 0.8,
      });
    }
    pushText(state, innerX + 10, rowTop - 12, toAsciiText(entry.title), {
      font: "F2",
      size: 9.2,
      color: PDF_COLORS.ink,
    });
    if (toAsciiText(entry.detail)) {
      pushText(state, innerX + 10, rowTop - 22, toAsciiText(entry.detail), {
        font: "F1",
        size: 7.9,
        color: PDF_COLORS.muted,
      });
    }
    const pageLabel = `Page ${entry.page}`;
    const pageLabelWidth = estimateTextWidth(pageLabel, 8.7);
    pushText(state, innerX + innerWidth - 10 - pageLabelWidth, rowTop - 16, pageLabel, {
      font: "F2",
      size: 8.7,
      color: PDF_COLORS.mutedStrong,
    });
    rowTop -= rowHeight;
  });

  return state.pages[0];
}

function drawEvidenceDifferentialSection(state, payload) {
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const innerX = LEFT_MARGIN + 12;
  const innerWidth = contentWidth - 24;
  const gap = 8;
  const statCardHeight = 50;
  const statCardWidth = (innerWidth - gap * 2) / 3;
  const tableHeaderHeight = 19;
  const rowHeight = 34;
  const quantitativeImpactBacked = hasQuantitativeImpactEstimate(payload);
  const rows = Array.isArray(payload.competitiveDiffRows) ? payload.competitiveDiffRows.slice(0, 6) : [];
  const safeRows = rows.length
    ? rows
    : [
      {
        label: "n/a",
        call: "Unavailable",
        scoreDeltaVsWinner: 0,
        impactDeltaVsWinnerUsd: 0,
        risk: "n/a",
        evidenceReason: "Per-option differential rows were not generated for this packet.",
      },
    ];
  const stats = payload.claimEvidenceStats && typeof payload.claimEvidenceStats === "object" ? payload.claimEvidenceStats : {};
  const totalClaims = Math.max(0, Math.round(parseFirstNumber(stats.totalClaims, 0)));
  const fullySupportedClaims = Math.max(0, Math.round(parseFirstNumber(stats.fullySupportedClaims, 0)));
  const missingRequiredFields = Math.max(0, Math.round(parseFirstNumber(stats.missingRequiredFields, totalClaims - fullySupportedClaims)));
  const evidenceDiversity =
    payload.evidenceDiversity && typeof payload.evidenceDiversity === "object"
      ? payload.evidenceDiversity
      : stats.evidenceDiversity && typeof stats.evidenceDiversity === "object"
        ? stats.evidenceDiversity
        : buildEvidenceDiversity(payload.claimEvidenceLedger);
  const economicsPreviewLine = asString(payload.economicsNarrative);
  const economicsLineRows = economicsPreviewLine ? 1 : 0;
  const sectionHeight = 18 + 12 + statCardHeight + 12 + 10 + economicsLineRows * 10 + 8 + tableHeaderHeight + rowHeight * safeRows.length + 14;
  ensureSpace(state, sectionHeight + 8);
  const startPage = state.pageIndex + 1;

  const top = state.y;
  let y = top;
  pushRect(state, LEFT_MARGIN, y, contentWidth, sectionHeight, {
    fill: PDF_COLORS.panel,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  y -= 18;
  pushText(state, innerX, y, "Evidence quality + competitive differentials", {
    font: "F2",
    size: 13,
    color: PDF_COLORS.ink,
  });
  y -= 12;

  drawLabeledCard(
    state,
    innerX,
    y,
    statCardWidth,
    statCardHeight,
    "Evidence mix",
    toAsciiText(evidenceDiversity.summary, "Company 0 | External 0 | Market 0 | Model 0"),
    {
      background: PDF_COLORS.panelSoft,
      valueSize: 9.7,
    }
  );
  drawLabeledCard(
    state,
    innerX + statCardWidth + gap,
    y,
    statCardWidth,
    statCardHeight,
    "Fully supported claims",
    `${fullySupportedClaims}/${totalClaims}`,
    {
      background: PDF_COLORS.panelSoft,
      valueSize: 12,
    }
  );
  drawLabeledCard(
    state,
    innerX + (statCardWidth + gap) * 2,
    y,
    statCardWidth,
    statCardHeight,
    "Missing required fields",
    String(missingRequiredFields),
    {
      background: missingRequiredFields > 0 ? PDF_COLORS.accentSoft : PDF_COLORS.panelSoft,
      valueSize: 12,
    }
  );

  y -= statCardHeight + 12;
  pushText(state, innerX, y, "Paid-ready gate requires URL + quote + relevance on every claim.", {
    font: "F1",
    size: 8.8,
    color: PDF_COLORS.muted,
  });
  y -= 10;
  const economicsLine = asString(payload.economicsNarrative);
  if (economicsLine) {
    const line = clampLines(wrapText(economicsLine, maxCharsForWidth(innerWidth, 8.4)), 2)[0];
    if (line) {
      pushText(state, innerX, y, line, {
        font: "F1",
        size: 8.4,
        color: PDF_COLORS.muted,
      });
      y -= 10;
    }
  }
  y -= 4;

  const colWidths = [28, 74, 84, 84, 48, innerWidth - (28 + 74 + 84 + 84 + 48)];
  const colLabels = ["Opt", "Call", "Score vs win", "Impact vs win", "Risk", "Market evidence signal"];
  let cursorX = innerX;
  pushRect(state, innerX, y, innerWidth, tableHeaderHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  colLabels.forEach((label, idx) => {
    pushText(state, cursorX + 5, y - 12, label.toUpperCase(), {
      font: "F2",
      size: 7.8,
      color: PDF_COLORS.muted,
    });
    cursorX += colWidths[idx];
  });
  y -= tableHeaderHeight;

  safeRows.forEach((row, idx) => {
    const item = row && typeof row === "object" ? row : {};
    const isWinner = toAsciiText(item.call).toLowerCase().includes("recommend");
    pushRect(state, innerX, y, innerWidth, rowHeight, {
      fill: isWinner ? PDF_COLORS.accentSoft : idx % 2 ? PDF_COLORS.panel : [0.988, 0.993, 1],
      stroke: PDF_COLORS.line,
      lineWidth: 0.8,
    });

    const columns = [
      toAsciiText(item.label, "n/a"),
      toAsciiText(item.call, "Alternative"),
      formatSignedNumber(item.scoreDeltaVsWinner, 2),
      quantitativeImpactBacked ? formatSignedUsd(item.impactDeltaVsWinnerUsd) : "Withheld",
      toAsciiText(item.risk, "n/a"),
      compactDigestText(item.evidenceReason, 72, "No differentiated market signal captured."),
    ];
    cursorX = innerX;
    columns.forEach((value, colIdx) => {
      const width = colWidths[colIdx];
      const maxChars = maxCharsForWidth(width - 12, 8.5);
      const wrapped = wrapText(value, maxChars);
      const lines = colIdx === 5 ? wrapped.slice(0, 2) : wrapped.slice(0, 1);
      pushCellText(state, cursorX, y, width, rowHeight, lines, {
        font: colIdx <= 2 || isWinner ? "F2" : "F1",
        size: 8.5,
        color: PDF_COLORS.ink,
        paddingX: 5,
        lineHeight: 8.9,
      });
      cursorX += width;
    });

    y -= rowHeight;
  });

  state.y = top - sectionHeight - 10;
  return startPage;
}

function drawRecommendationSection(state, payload) {
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const innerX = LEFT_MARGIN + 12;
  const innerWidth = contentWidth - 24;
  const executionStatus = payload.executionStatus && typeof payload.executionStatus === "object"
    ? payload.executionStatus
    : payload.execution_status && typeof payload.execution_status === "object"
      ? payload.execution_status
      : deriveExecutionStatus(payload.verdict);
  const deliveryStatus = Boolean(payload?.qualityGates?.paidReady) ? "PAID_READY" : "DRAFT_NOT_PAID_READY";
  const trustLabel = `Execution status: ${toAsciiText(executionStatus.status, "ON HOLD")} | Delivery status: ${deliveryStatus} | Evidence mode: ${toAsciiText(
    payload.runtimeModeLabel,
    "Heuristic fallback"
  )} | Spread: +${
    payload.scoreSpread || 0
  } points`;
  const questionLines = wrapText(`Decision question: ${payload.decisionQuestion}`, maxCharsForWidth(innerWidth, 10.8));
  const callLines = wrapText(`Final call: ${payload.recommendedCall}`, maxCharsForWidth(innerWidth, 10.8));
  const riskLines = wrapText(`Risk boundary: ${payload.riskChecks}`, maxCharsForWidth(innerWidth, 9.8));
  const economicsLine = asString(payload.economicsNarrative)
    ? wrapText(asString(payload.economicsNarrative), maxCharsForWidth(innerWidth, 9.4))
    : [];
  const trustLines = wrapText(trustLabel, maxCharsForWidth(innerWidth, 9.4));
  const workflowSummaryLine = asString(payload.workflowSummaryLine);
  const workflowSummaryRows = workflowSummaryLine
    ? wrapText(workflowSummaryLine, maxCharsForWidth(innerWidth, 9.2)).slice(0, 2)
    : [];
  const workflowNarrativeRows = Array.isArray(payload.workflowNarrative)
    ? payload.workflowNarrative
        .slice(0, 2)
        .flatMap((line) => wrapText(asString(line), maxCharsForWidth(innerWidth, 9.1)).slice(0, 2))
    : [];
  const sectionHeight = 16 + 12 + questionLines.length * 12 + 6 + callLines.length * 12 + 6 + riskLines.length * 11 + 6 + trustLines.length * 11 +
    (workflowSummaryRows.length ? 6 + workflowSummaryRows.length * 10 : 0) +
    (workflowNarrativeRows.length ? 4 + workflowNarrativeRows.length * 10 : 0) +
    (economicsLine.length ? 6 + economicsLine.length * 10 : 0) + 12;
  ensureSpace(state, sectionHeight + 8);
  const startPage = state.pageIndex + 1;
  const top = state.y;
  let y = top;

  pushRect(state, LEFT_MARGIN, y, contentWidth, sectionHeight, {
    fill: PDF_COLORS.panel,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  y -= 18;
  pushText(state, innerX, y, "Executive call narrative", {
    font: "F2",
    size: 13,
    color: PDF_COLORS.ink,
  });
  y -= 14;

  questionLines.forEach((line) => {
    pushText(state, innerX, y, line, {
      font: "F1",
      size: 10.8,
      color: PDF_COLORS.ink,
    });
    y -= 12;
  });
  y -= 4;
  callLines.forEach((line) => {
    pushText(state, innerX, y, line, {
      font: "F2",
      size: 10.8,
      color: PDF_COLORS.ink,
    });
    y -= 12;
  });
  y -= 4;
  riskLines.forEach((line) => {
    pushText(state, innerX, y, line, {
      font: "F1",
      size: 9.8,
      color: PDF_COLORS.muted,
    });
    y -= 11;
  });
  y -= 4;
  trustLines.forEach((line) => {
    pushText(state, innerX, y, line, {
      font: "F2",
      size: 9.4,
      color: PDF_COLORS.muted,
    });
    y -= 11;
  });
  if (workflowSummaryRows.length) {
    y -= 4;
    workflowSummaryRows.forEach((line) => {
      pushText(state, innerX, y, line, {
        font: "F2",
        size: 9.2,
        color: PDF_COLORS.ink,
      });
      y -= 10;
    });
  }
  if (workflowNarrativeRows.length) {
    y -= 2;
    workflowNarrativeRows.forEach((line) => {
      pushText(state, innerX, y, line, {
        font: "F1",
        size: 9.1,
        color: PDF_COLORS.muted,
      });
      y -= 10;
    });
  }
  if (economicsLine.length) {
    y -= 4;
    economicsLine.forEach((line) => {
      pushText(state, innerX, y, line, {
        font: "F1",
        size: 9.4,
        color: PDF_COLORS.muted,
      });
      y -= 10;
    });
  }

  state.y = top - sectionHeight - 10;
  return startPage;
}

function drawMemoProofSnapshotSection(state, payload) {
  const snapshot = payload.memoProofSnapshot && typeof payload.memoProofSnapshot === "object" ? payload.memoProofSnapshot : {};
  const proofLines = (Array.isArray(snapshot.lines) ? snapshot.lines : [])
    .map((line) => toAsciiText(line))
    .filter(Boolean)
    .slice(0, 5);
  if (!proofLines.length) return;

  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const innerX = LEFT_MARGIN + 12;
  const innerWidth = contentWidth - 24;
  const renderedLines = [];
  proofLines.forEach((line) => {
    wrapText(`- ${line}`, maxCharsForWidth(innerWidth - 16, 9.1))
      .slice(0, 2)
      .forEach((wrapped) => renderedLines.push(wrapped));
  });
  if (!renderedLines.length) return;

  const sectionHeight = 18 + 12 + 10 + renderedLines.length * 9.6 + 12;
  ensureSpace(state, sectionHeight + 8);
  const top = state.y;
  let y = top;
  pushRect(state, LEFT_MARGIN, y, contentWidth, sectionHeight, {
    fill: PDF_COLORS.panel,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  y -= 18;
  pushText(state, innerX, y, "Proof snapshot", {
    font: "F2",
    size: 13,
    color: PDF_COLORS.ink,
  });
  y -= 12;
  pushText(state, innerX, y, "Lifted from diligence checkpoint for executive review.", {
    font: "F1",
    size: 8.8,
    color: PDF_COLORS.muted,
  });
  y -= 12;

  renderedLines.forEach((line) => {
    pushText(state, innerX, y, line, {
      font: "F1",
      size: 9.1,
      color: PDF_COLORS.ink,
    });
    y -= 9.6;
  });

  state.y = top - sectionHeight - 10;
}

function drawExecutiveClaimsSection(state, payload) {
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const innerX = LEFT_MARGIN + 12;
  const innerWidth = contentWidth - 24;
  const companyHost = hostFromUrl(payload.companyUrl || "");
  const companyLines = Array.isArray(payload.companySpecificContext) ? payload.companySpecificContext.slice(0, 4) : [];
  const claims = normalizeExecutiveClaims(
    Array.isArray(payload.executiveClaims) ? payload.executiveClaims : [],
    [],
    companyHost
  ).slice(0, 4);
  const fallbackClaims = Array.isArray(payload.claimEvidenceLedger)
    ? normalizeExecutiveClaims([], payload.claimEvidenceLedger, companyHost).slice(0, 4)
    : [];
  const executiveClaims = claims.length ? claims : fallbackClaims;

  const companyTextLines = [];
  companyLines.forEach((line) => {
    wrapText(`- ${toAsciiText(line)}`, maxCharsForWidth(innerWidth - 16, 9.2)).forEach((wrapped) => companyTextLines.push(wrapped));
  });
  if (!companyTextLines.length) companyTextLines.push("- Company-specific context was not available in this run.");

  const claimTextLines = [];
  executiveClaims.forEach((entry, idx) => {
    const item = entry && typeof entry === "object" ? entry : {};
    const sourceCategory = normalizeEvidenceCategory(item.sourceCategory || item.source_category || item.evidenceTier || item.evidence_tier);
    const tierLabel = evidenceTierLabel(sourceCategory);
    const typeLabel = evidenceTypeLabel(sourceCategory);
    const origin = evidenceSourceOrigin({
      sourceUrl: item.sourceUrl,
      sourceTitle: item.sourceTitle || item.sourceDomain,
      sourceCategory,
      sourceType: item.sourceType,
    });
    const confidence = toAsciiText(item.supportConfidenceLabel, "Medium");
    const headline = `${idx + 1}) ${toAsciiText(item.claim)}`;
    wrapText(headline, maxCharsForWidth(innerWidth - 16, 9.4)).forEach((line) => claimTextLines.push(line));
    wrapText(
      `Evidence: ${tierLabel} | Type: ${typeLabel} | Confidence: ${confidence}`,
      maxCharsForWidth(innerWidth - 16, 8.8)
    )
      .slice(0, 2)
      .forEach((line) => claimTextLines.push(line));
    wrapText(
      `Source: ${toAsciiText(item.sourceTitle || item.sourceDomain || "source")} | Origin: ${toAsciiText(origin)}`,
      maxCharsForWidth(innerWidth - 16, 8.8)
    )
      .slice(0, 2)
      .forEach((line) => claimTextLines.push(line));
    wrapText(`Quote: "${toAsciiText(item.quote)}"`, maxCharsForWidth(innerWidth - 16, 8.8))
      .slice(0, 2)
      .forEach((line) => claimTextLines.push(line));
    wrapText(`Relevance: ${toAsciiText(item.relevance)}`, maxCharsForWidth(innerWidth - 16, 8.8))
      .slice(0, 2)
      .forEach((line) => claimTextLines.push(line));
    claimTextLines.push("");
  });
  if (!claimTextLines.length) claimTextLines.push("No source-backed executive claims were generated.");

  const companyHeight = Math.max(58, 28 + companyTextLines.length * 9.6);
  const claimsHeight = Math.max(82, 30 + claimTextLines.length * 9.2);
  const sectionHeight = 18 + 12 + companyHeight + 8 + claimsHeight + 12;
  ensureSpace(state, sectionHeight + 8);
  const startPage = state.pageIndex + 1;

  const top = state.y;
  let y = top;
  pushRect(state, LEFT_MARGIN, y, contentWidth, sectionHeight, {
    fill: PDF_COLORS.panel,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  y -= 18;
  pushText(state, innerX, y, "Company context + decisive proof", {
    font: "F2",
    size: 13,
    color: PDF_COLORS.ink,
  });
  y -= 12;

  pushRect(state, innerX, y, innerWidth, companyHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushText(state, innerX + 8, y - 16, "COMPANY-SPECIFIC CONTEXT", {
    font: "F2",
    size: 8.2,
    color: PDF_COLORS.muted,
  });
  let companyY = y - 27;
  companyTextLines.forEach((line) => {
    pushText(state, innerX + 8, companyY, line, {
      font: "F1",
      size: 9.1,
      color: PDF_COLORS.ink,
    });
    companyY -= 9.6;
  });

  y -= companyHeight + 8;
  pushRect(state, innerX, y, innerWidth, claimsHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushText(state, innerX + 8, y - 16, "TOP DECISIVE CLAIMS WITH DIRECT SOURCE PROOF", {
    font: "F2",
    size: 8.2,
    color: PDF_COLORS.muted,
  });
  let claimY = y - 27;
  claimTextLines.forEach((line) => {
    const detailLine =
      line.startsWith("Evidence:") ||
      line.startsWith("Source:") ||
      line.startsWith("Quote:") ||
      line.startsWith("Relevance:");
    pushText(state, innerX + 8, claimY, line || " ", {
      font: detailLine ? "F1" : "F2",
      size: detailLine ? 8.7 : 9.2,
      color: detailLine ? PDF_COLORS.muted : PDF_COLORS.ink,
    });
    claimY -= line ? 9.2 : 4.5;
  });

  state.y = top - sectionHeight - 10;
  return startPage;
}

function drawOptionScorecardSection(state, payload) {
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const innerX = LEFT_MARGIN + 12;
  const innerWidth = contentWidth - 24;
  const headerHeight = 20;
  const rowHeight = 34;
  const maxRows = Math.min(6, Array.isArray(payload.options) ? payload.options.length : 0);
  const showImpactColumn = hasQuantitativeImpactEstimate(payload);
  const sectionHeight = 18 + 14 + 10 + headerHeight + rowHeight * maxRows + 12;
  ensureSpace(state, sectionHeight + 8);
  const top = state.y;
  let y = top;

  pushRect(state, LEFT_MARGIN, y, contentWidth, sectionHeight, {
    fill: PDF_COLORS.panel,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  y -= 18;
  pushText(state, innerX, y, "Option ranking", {
    font: "F2",
    size: 14,
    color: PDF_COLORS.ink,
  });
  y -= 14;
  const summaryText = hasQuantitativeImpactEstimate(payload)
    ? "Options ranked by forecast impact, confidence quality, and risk exposure."
    : "Options ranked by decision score, confidence quality, and risk exposure.";
  const summarySize = fitTextSize(summaryText, innerWidth, 10, 8.5);
  pushText(state, innerX, y, summaryText, {
    font: "F1",
    size: summarySize,
    color: PDF_COLORS.muted,
  });
  y -= 12;
  y -= 2;

  const colWidths = showImpactColumn ? [30, 178, 72, 54, 46, 52, 48] : [30, 250, 54, 46, 52, 48];
  const colLabels = showImpactColumn
    ? ["Opt", "Candidate", "Impact", "Conf", "Risk", "Score", "Call"]
    : ["Opt", "Candidate", "Conf", "Risk", "Score", "Call"];
  let cursorX = innerX;

  pushRect(state, innerX, y, innerWidth, headerHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  colLabels.forEach((label, idx) => {
    const width = colWidths[idx];
    pushText(state, cursorX + 6, y - 14, label.toUpperCase(), {
      font: "F2",
      size: 8,
      color: PDF_COLORS.muted,
    });
    cursorX += width;
  });
  y -= headerHeight;

  const options = Array.isArray(payload.options) ? payload.options.slice(0, maxRows) : [];
  options.forEach((option, idx) => {
    const isWinner = option.id === payload.recommendedOptionId;
    pushRect(state, innerX, y, innerWidth, rowHeight, {
      fill: isWinner ? PDF_COLORS.accentSoft : idx % 2 ? PDF_COLORS.panel : [0.988, 0.993, 1],
      stroke: PDF_COLORS.line,
      lineWidth: 0.8,
    });

    const columns = showImpactColumn
      ? [
          option.label,
          option.summary,
          option.impactLabel || option.expectedImpact,
          option.confidence,
          option.risk,
          `${option.decisionScore || 0}`,
          isWinner ? "WIN" : "ALT",
        ]
      : [
          option.label,
          option.summary,
          option.confidence,
          option.risk,
          `${option.decisionScore || 0}`,
          isWinner ? "WIN" : "ALT",
        ];
    cursorX = innerX;
    columns.forEach((value, colIdx) => {
      const width = colWidths[colIdx];
      const maxChars = maxCharsForWidth(width - 12, 10);
      const lines = clampLines(wrapText(value, maxChars), colIdx === 1 || (showImpactColumn && colIdx === 2) ? 2 : 1);
      let valueY = y - 14;
      lines.forEach((line) => {
        pushText(state, cursorX + 6, valueY, line, {
          font: colIdx >= (showImpactColumn ? 5 : 4) || isWinner ? "F2" : "F1",
          size: 10,
          color: PDF_COLORS.ink,
        });
        valueY -= 11;
      });
      cursorX += width;
    });

    y -= rowHeight;
  });

  state.y = top - sectionHeight - 10;
}

function appendKeyValueLines(lines, key, value, maxChars = 96) {
  const safeKey = toAsciiText(key);
  const normalizedValue = toAsciiText(value);
  if (!safeKey) return;
  if (!normalizedValue) {
    lines.push(`${safeKey}:`);
    return;
  }
  const firstPrefix = `${safeKey}: `;
  const firstMax = Math.max(12, maxChars - firstPrefix.length);
  const wrapped = wrapText(normalizedValue, firstMax);
  if (!wrapped.length) {
    lines.push(firstPrefix.trim());
    return;
  }
  lines.push(`${firstPrefix}${wrapped[0]}`);
  wrapped.slice(1).forEach((line) => {
    lines.push(`  ${line}`);
  });
}

function buildValueAppendixLines(payload) {
  if (!payload.valueAnalysisEnabled) return [];
  const lines = [];
  const quantitativeImpactBacked = hasQuantitativeImpactEstimate(payload);
  const withheldImpactSummary = impactEstimateSummaryText(payload);
  lines.push("--- value_output ---");

  const plainTextFindings = Array.isArray(payload.plainTextFindings) ? payload.plainTextFindings : [];
  lines.push(`plain_text_findings_rows: ${plainTextFindings.length}`);
  plainTextFindings.forEach((line, idx) => {
    appendKeyValueLines(lines, `finding_${idx + 1}`, line, 96);
  });

  const ledgerRows = Array.isArray(payload.claimEvidenceLedger) ? payload.claimEvidenceLedger : [];
  lines.push(`claim_evidence_rows: ${ledgerRows.length}`);
  ledgerRows.forEach((row, idx) => {
    const item = row && typeof row === "object" ? row : {};
    const sourceTitle = toAsciiText(item.sourceTitle || item.title, "source");
    const sourceDomain = toAsciiText(item.sourceDomain || hostFromUrl(item.sourceUrl || item.url));
    const sourceUrl = ensureHttpUrl(item.sourceUrl || item.url, "");
    const sourceCategory = normalizeEvidenceCategory(item.sourceCategory || item.source_category || item.evidenceTier || item.evidence_tier);
    const supportConfidence = `${toAsciiText(item.supportConfidenceLabel, "Medium")}`;
    appendKeyValueLines(lines, `claim_${idx + 1}`, item.claim, 96);
    appendKeyValueLines(lines, `source_${idx + 1}`, `${sourceTitle}${sourceDomain ? ` (${sourceDomain})` : ""}`, 96);
    appendKeyValueLines(
      lines,
      `source_meta_${idx + 1}`,
      `type=${evidenceTypeLabel(sourceCategory)} tier=${evidenceTierLabel(sourceCategory)} origin=${evidenceSourceOrigin({
        sourceUrl,
        sourceTitle,
        sourceCategory,
        sourceType: item.sourceType,
      })}`,
      96
    );
    appendKeyValueLines(lines, `quote_${idx + 1}`, item.quote, 96);
    appendKeyValueLines(lines, `relevance_${idx + 1}`, item.relevance, 96);
    if (sourceUrl) appendKeyValueLines(lines, `url_${idx + 1}`, sourceUrl, 96);
    lines.push(`support_${idx + 1}: ${supportConfidence}`);
  });

  const benchmarkRows = Array.isArray(payload.competitorBenchmark) ? payload.competitorBenchmark : [];
  lines.push(`competitor_benchmark_rows: ${benchmarkRows.length}`);
  benchmarkRows.forEach((row, idx) => {
    const item = row && typeof row === "object" ? row : {};
    const fetchOk = asBooleanFlag(item.fetchOk, true);
    const fetchStatus = Math.max(0, Math.round(parseFirstNumber(item.fetchStatus, 0)));
    const fetchError = toAsciiText(item.fetchError, "");
    const usage = Math.max(0, Math.round(parseFirstNumber(item.usageMentions, 0)));
    const burst = Math.max(0, Math.round(parseFirstNumber(item.burstMentions, 0)));
    const trust = Math.max(0, Math.round(parseFirstNumber(item.trustMentions, 0)));
    const demand = Math.max(0, Math.round(parseFirstNumber(item.demandMentions, 0)));
    appendKeyValueLines(
      lines,
      `benchmark_${idx + 1}`,
      `${toAsciiText(item.competitor, "competitor")} fetch_ok=${fetchOk} status=${fetchStatus || "n/a"}${
        fetchError ? ` error=${fetchError}` : ""
      } u=${usage} b=${burst} t=${trust} d=${demand} prices=${toAsciiText(item.priceSignals, "none")}`,
      96
    );
    appendKeyValueLines(lines, `implication_${idx + 1}`, item.implication, 96);
    if (item.url) appendKeyValueLines(lines, `benchmark_url_${idx + 1}`, item.url, 96);
  });

  const model = payload.decisionModel && typeof payload.decisionModel === "object" ? payload.decisionModel : {};
  const execClaims = Array.isArray(payload.executiveClaims) ? payload.executiveClaims : [];
  lines.push(`executive_claim_rows: ${execClaims.length}`);
  execClaims.forEach((entry, idx) => {
    const item = entry && typeof entry === "object" ? entry : {};
    const sourceCategory = normalizeEvidenceCategory(item.sourceCategory || item.source_category || item.evidenceTier || item.evidence_tier);
    appendKeyValueLines(
      lines,
      `exec_claim_${idx + 1}`,
      `${toAsciiText(item.claim)} | type=${evidenceTypeLabel(sourceCategory)} | tier=${evidenceTierLabel(sourceCategory)} | confidence=${toAsciiText(
        item.supportConfidenceLabel,
        "Medium"
      )}`,
      96
    );
    appendKeyValueLines(
      lines,
      `exec_proof_${idx + 1}`,
      `${toAsciiText(item.sourceDomain)} ${toAsciiText(item.sourceUrl)} | origin=${evidenceSourceOrigin({
        sourceUrl: item.sourceUrl,
        sourceTitle: item.sourceTitle || item.sourceDomain,
        sourceCategory,
        sourceType: item.sourceType,
      })}`,
      96
    );
  });

  const economics = payload.economicsModel && typeof payload.economicsModel === "object" ? payload.economicsModel : {};
  if (economics && Object.keys(economics).length) {
    lines.push(
      quantitativeImpactBacked
        ? `economics_range: p10=${Math.round(parseFirstNumber(economics.upliftP10Usd, 0))} p50=${Math.round(
            parseFirstNumber(economics.upliftP50Usd, 0)
          )} p90=${Math.round(parseFirstNumber(economics.upliftP90Usd, 0))} baseline=${Math.round(
            parseFirstNumber(economics.baselineExpansionMrr, 0)
          )}`
        : `economics_range: no_numeric_forecast_attached (${withheldImpactSummary})`
    );
    appendKeyValueLines(lines, "economics_narrative", payload.economicsNarrative || economics.narrative, 96);
  }

  appendKeyValueLines(lines, "decision_model_formula", model.formula, 96);
  if (model.winner && typeof model.winner === "object") {
    lines.push(
      `winner_edge: ${toAsciiText(model.winner.optionId, "option")} score_edge=+${Number(
        parseFirstNumber(model.winner.edgeVsNextBestScore, 0).toFixed(2)
      )} impact_edge_usd=${
        quantitativeImpactBacked
          ? Math.round(parseFirstNumber(model.winner.edgeVsNextBestImpactUsd, 0))
          : "no_numeric_forecast_attached"
      }`
    );
  }
  const optionRows = Array.isArray(model.optionBreakdown) ? model.optionBreakdown : [];
  optionRows.forEach((row, idx) => {
    const item = row && typeof row === "object" ? row : {};
    lines.push(
      `model_opt_${idx + 1}: ${toAsciiText(item.optionId || item.label, "option")} impact_usd=${
        quantitativeImpactBacked ? Math.round(parseFirstNumber(item.expectedImpactUsd, 0)) : "no_numeric_forecast_attached"
      } conf_pct=${Math.round(clamp(parseFirstNumber(item.confidencePct, 0), 0, 100))} risk=${toAsciiText(
        item.risk,
        "n/a"
      )} policy_penalty=${Number(parseFirstNumber(item.policyPenalty, 0).toFixed(2))} market_adj=${Number(
        parseFirstNumber(item.marketAdjustment, 0).toFixed(2)
      )} score=${Number(parseFirstNumber(item.score, 0).toFixed(2))}`
    );
    if (item.summary) appendKeyValueLines(lines, `model_opt_summary_${idx + 1}`, item.summary, 96);
  });

  const assumptions = Array.isArray(model.assumptions) ? model.assumptions : [];
  assumptions.forEach((assumption, idx) => {
    appendKeyValueLines(lines, `assumption_${idx + 1}`, assumption, 96);
  });
  const sensitivityRows = Array.isArray(model.sensitivity) ? model.sensitivity : [];
  sensitivityRows.forEach((row, idx) => {
    const item = row && typeof row === "object" ? row : {};
    lines.push(`sensitivity_${idx + 1}: ${toAsciiText(item.scenario, "Scenario")} expected_impact_usd=${
      quantitativeImpactBacked ? Math.round(parseFirstNumber(item.expectedImpactUsd, 0)) : "no_numeric_forecast_attached"
    }`);
    appendKeyValueLines(lines, `sensitivity_trigger_${idx + 1}`, item.trigger, 96);
    appendKeyValueLines(lines, `sensitivity_response_${idx + 1}`, item.response, 96);
  });

  return lines;
}

function readDecisionSnapshotPayload(payload = {}) {
  if (payload.decisionSnapshot && typeof payload.decisionSnapshot === "object") {
    return payload.decisionSnapshot;
  }
  if (payload.decision_snapshot && typeof payload.decision_snapshot === "object") {
    return payload.decision_snapshot;
  }
  return {};
}

function hasRichDecisionSnapshot(snapshot = {}) {
  const safeSnapshot = snapshot && typeof snapshot === "object" ? snapshot : {};
  return Boolean(
    (safeSnapshot.decision && typeof safeSnapshot.decision === "object" && Object.keys(safeSnapshot.decision).length) ||
      (safeSnapshot.meta && typeof safeSnapshot.meta === "object" && Object.keys(safeSnapshot.meta).length) ||
      (Array.isArray(safeSnapshot.scorecard) && safeSnapshot.scorecard.length) ||
      (Array.isArray(safeSnapshot.tradeoffs) && safeSnapshot.tradeoffs.length) ||
      (Array.isArray(safeSnapshot.next_actions) && safeSnapshot.next_actions.length) ||
      (Array.isArray(safeSnapshot.citations) && safeSnapshot.citations.length)
  );
}

function shouldUseExpandedPacketAuditTrace(payload = {}) {
  const packetV2 = payload.packetV2 && typeof payload.packetV2 === "object" ? payload.packetV2 : null;
  if (!packetV2) return false;

  const snapshot = readDecisionSnapshotPayload(payload);
  if (hasRichDecisionSnapshot(snapshot)) return false;

  const hasExpandedEvidence =
    Boolean(payload.valueAnalysisEnabled) ||
    (Array.isArray(payload.claimEvidenceLedger) && payload.claimEvidenceLedger.length > 0) ||
    (Array.isArray(payload.runtimeCitations) && payload.runtimeCitations.length > 0) ||
    (Array.isArray(payload.marketEvidenceCitations) && payload.marketEvidenceCitations.length > 0) ||
    (Array.isArray(payload.sourceDigests) && payload.sourceDigests.length > 0) ||
    (Array.isArray(payload.plainTextFindings) && payload.plainTextFindings.length > 0);

  return !hasExpandedEvidence;
}

function buildExpandedPacketAuditTraceLines(payload = {}, width) {
  const packetV2 = payload.packetV2 && typeof payload.packetV2 === "object" ? payload.packetV2 : null;
  if (!packetV2) return [];

  let packetJson = "";
  try {
    packetJson = JSON.stringify(packetV2, null, 2);
  } catch {
    packetJson = "";
  }
  if (!packetJson) return [];

  return wrapMonospaceLines(packetJson.split("\n"), width, 9, { safetyChars: 8 });
}

function drawPlainTextFindingsSection(
  state,
  payload,
  {
    heading = "Plain-text findings",
    headingContinued = "Plain-text findings (continued)",
    subtitle = "Untruncated operator-readable output (no layout clipping).",
  } = {}
) {
  const findingRows = Array.isArray(payload.plainTextFindings) ? payload.plainTextFindings : [];
  if (!findingRows.length) return;

  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const innerX = LEFT_MARGIN + 12;
  const innerWidth = contentWidth - 24;
  const displayLines = wrapMonospaceLines(findingRows, innerWidth - 20, 9.2, { safetyChars: 6 });
  const maxLinesPerBlock = maxLinesPerPageBlock(76, 10, 62);
  let blockIndex = 0;
  let startPage = 0;
  const queue = displayLines.slice();
  while (queue.length) {
    const chunk = queue.splice(0, maxLinesPerBlock);
    const linesHeight = Math.max(14, chunk.length * 10 + 8);
    const sectionHeight = 18 + 12 + 12 + 8 + linesHeight + 10;
    ensureSpace(state, sectionHeight + 8);
    if (!startPage) startPage = state.pageIndex + 1;

    const top = state.y;
    let y = top;
    pushRect(state, LEFT_MARGIN, y, contentWidth, sectionHeight, {
      fill: PDF_COLORS.panel,
      stroke: PDF_COLORS.line,
      lineWidth: 0.8,
    });

    y -= 18;
    pushText(state, innerX, y, blockIndex === 0 ? heading : headingContinued, {
      font: "F2",
      size: 13,
      color: PDF_COLORS.ink,
    });
    y -= 12;
    pushText(state, innerX, y, subtitle, {
      font: "F1",
      size: 8.4,
      color: PDF_COLORS.muted,
    });
    y -= 10;

    pushRect(state, innerX, y, innerWidth, linesHeight, {
      fill: PDF_COLORS.panelSoft,
      stroke: PDF_COLORS.line,
      lineWidth: 0.8,
    });
    let lineY = y - 14;
    chunk.forEach((line) => {
      pushText(state, innerX + 10, lineY, line || " ", {
        font: "F3",
        size: 9.2,
        color: PDF_COLORS.ink,
      });
      lineY -= 10;
    });

    state.y = top - sectionHeight - 12;
    blockIndex += 1;
  }
  return startPage;
}

function drawRuntimeSection(state, payload) {
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const packetV2 = payload.packetV2 && typeof payload.packetV2 === "object" ? payload.packetV2 : null;
  const quantitativeImpactBacked = hasQuantitativeImpactEstimate(payload);
  const withheldImpactSummary = impactEstimateSummaryText(payload);
  const recommendationV2 =
    packetV2 && packetV2.core && packetV2.core.recommendation && typeof packetV2.core.recommendation === "object"
      ? packetV2.core.recommendation
      : null;
  const runtimeV2 =
    packetV2 && packetV2.provenance && packetV2.provenance.runtime && typeof packetV2.provenance.runtime === "object"
      ? packetV2.provenance.runtime
      : null;
  const useExpandedPacketAuditTrace = shouldUseExpandedPacketAuditTrace(payload);
  const appendixWidth = contentWidth - 44;
  let packetLines = useExpandedPacketAuditTrace ? buildExpandedPacketAuditTraceLines(payload, appendixWidth) : [];
  if (!packetLines.length) {
    packetLines = packetV2
      ? [
          `packet_id: ${asString(packetV2.packet_id)}`,
          `schema: ${asString(packetV2.schema_version)}`,
          `decision_type: ${asString(packetV2.decision_type)}`,
          `winner: ${asString(recommendationV2?.option_id)}`,
          `confidence_pct: ${String(recommendationV2?.confidence_pct ?? "")}`,
          `expected_delta_usd_45d: ${
            quantitativeImpactBacked
              ? String(recommendationV2?.expected_delta_usd_45d ?? "")
              : `no_numeric_forecast_attached (${withheldImpactSummary})`
          }`,
          `request_id: ${asString(runtimeV2?.request_id, payload.requestId)}`,
        ]
      : [
          `brief_id: ${payload.packetSnippet.brief_id}`,
          `decision_call: ${payload.packetSnippet.decision_call}`,
          `gate_passed: ${String(payload.packetSnippet.gate_passed)}`,
          `confidence_spread_pp: ${String(payload.packetSnippet.confidence_spread_pp)}`,
          `expected_kpi_delta_usd_45d: ${
            quantitativeImpactBacked
              ? String(payload.packetSnippet.expected_kpi_delta_usd_45d ?? "")
              : `no_numeric_forecast_attached (${withheldImpactSummary})`
          }`,
          `request_id: ${payload.requestId}`,
        ];
    packetLines = wrapMonospaceLines([...packetLines, ...buildValueAppendixLines(payload)], appendixWidth, 9, {
      safetyChars: 8,
    });
  }
  const noteText = useExpandedPacketAuditTrace
    ? "Full stored packet JSON included because this run did not preserve the richer runtime scorecard/citation trace."
    : "Audit excerpt included for transparency. Full packet fields are preserved in JSON/export output.";
  const noteSize = fitTextSize(noteText, contentWidth - 24, 9, 7.5);
  const maxLinesPerBlock = maxLinesPerPageBlock(113, 11, 54);
  let blockIndex = 0;
  let startPage = 0;
  const queue = packetLines.slice();

  while (queue.length) {
    const chunk = queue.splice(0, maxLinesPerBlock);
    const codeHeight = 14 + chunk.length * 11 + 10;
    const sectionHeight = 14 + 16 + 14 + 14 + 8 + codeHeight + 8 + 11 + 10;

    ensureSpace(state, sectionHeight + 8);
    if (!startPage) startPage = state.pageIndex + 1;
    const top = state.y;
    let y = top;

    pushRect(state, LEFT_MARGIN, y, contentWidth, sectionHeight, {
      fill: PDF_COLORS.panel,
      stroke: PDF_COLORS.line,
      lineWidth: 0.8,
    });

    y -= 18;
    pushText(state, LEFT_MARGIN + 12, y, blockIndex === 0 ? "Appendix: Audit trace" : "Appendix: Audit trace (continued)", {
      font: "F2",
      size: 14,
      color: PDF_COLORS.ink,
    });
    y -= 18;

    pushText(state, LEFT_MARGIN + 12, y, `Provider: ${payload.runtimeProvider}`, {
      font: "F1",
      size: 11,
      color: PDF_COLORS.ink,
    });
    y -= 14;
    pushText(state, LEFT_MARGIN + 12, y, `Request ID: ${payload.requestId}`, {
      font: "F1",
      size: 11,
      color: PDF_COLORS.ink,
    });
    y -= 10;

    pushRect(state, LEFT_MARGIN + 12, y, contentWidth - 24, codeHeight, {
      fill: PDF_COLORS.dark,
      stroke: PDF_COLORS.dark,
    });
    let codeY = y - 14;
    chunk.forEach((line) => {
      pushText(state, LEFT_MARGIN + 20, codeY, line, {
        font: "F3",
        size: 9,
        color: PDF_COLORS.darkText,
      });
      codeY -= 11;
    });

    const noteY = top - sectionHeight + 18;
    pushText(state, LEFT_MARGIN + 12, noteY, noteText, {
      font: "F1",
      size: noteSize,
      color: PDF_COLORS.muted,
    });

    state.y = top - sectionHeight - 12;
    blockIndex += 1;
  }
  return startPage;
}

function drawDecisionAnalysisSection(state, payload) {
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const innerX = LEFT_MARGIN + 12;
  const innerWidth = contentWidth - 24;
  const gap = 8;
  const colWidth = (innerWidth - gap) / 2;
  const rationaleSourceLine = toAsciiText(
    payload.rationaleEvidence,
    `Rationale source: ${toAsciiText(payload.rationaleSource, "heuristic_fallback")}`
  );
  const sourceLineSize = fitTextSize(rationaleSourceLine, innerWidth, 8.5, 7.5);
  const sourceLineHeight = sourceLineSize + 4;
  const leftItems = Array.isArray(payload.whyChosen) ? payload.whyChosen : [];
  const rightItems = Array.isArray(payload.whyNotChosen) ? payload.whyNotChosen : [];

  const leftLines = [];
  leftItems.forEach((item) => {
    const wrapped = wrapText(`- ${toAsciiText(item)}`, maxCharsForWidth(colWidth - 20, 10));
    wrapped.forEach((line) => leftLines.push(line));
    leftLines.push("");
  });
  if (!leftLines.length) leftLines.push("- No winning logic was provided.");

  const rightLines = [];
  rightItems.forEach((item) => {
    const wrapped = wrapText(`- ${toAsciiText(item)}`, maxCharsForWidth(colWidth - 20, 10));
    wrapped.forEach((line) => rightLines.push(line));
    rightLines.push("");
  });
  if (!rightLines.length) rightLines.push("- No alternative-loss rationale was provided.");

  const leftBodyLines = Math.max(1, leftLines.length);
  const rightBodyLines = Math.max(1, rightLines.length);
  const cardHeight = Math.max(120, 34 + Math.max(leftBodyLines, rightBodyLines) * 11);

  const sourceDigests = Array.isArray(payload.sourceDigests) ? payload.sourceDigests : [];
  const fallbackDigests = Array.isArray(payload.evidenceClaims)
    ? payload.evidenceClaims.map((entry) => ({
      title: toAsciiText(entry?.title, "runtime_source"),
      url: toAsciiText(entry?.url),
      summary: compactDigestText(entry?.quote, 120, "Evidence excerpt captured for this packet."),
      relevance: compactDigestText(entry?.claim, 120, "Used to support this recommendation."),
      domain: hostFromUrl(entry?.url),
      sourceType: toAsciiText(entry?.sourceType || entry?.source_type, "model_inference"),
      sourceCategory: normalizeEvidenceCategory(entry?.sourceCategory || entry?.source_category || entry?.evidenceTier || entry?.evidence_tier),
    }))
    : [];
  const digestRows = (sourceDigests.length ? sourceDigests : fallbackDigests).filter((entry) => {
    const sourceCategory = normalizeEvidenceCategory(entry?.sourceCategory || entry?.source_category || entry?.evidenceTier || entry?.evidence_tier);
    return sourceCategory !== "model_inference";
  });
  const digestLines = [];
  if (!digestRows.length) {
    digestLines.push("No source digest was available for this packet run.");
  } else {
    digestRows.forEach((entry, idx) => {
      const title = toAsciiText(entry.title, `source_${idx + 1}`);
      const sourceUrl = ensureHttpUrl(entry.url, "");
      const sourceDomain = toAsciiText(entry.domain || hostFromUrl(sourceUrl), sourceUrl);
      const sourceCategory = normalizeEvidenceCategory(entry.sourceCategory || entry.source_category || entry.evidenceTier || entry.evidence_tier);
      const tierLabel = evidenceTierLabel(sourceCategory);
      const typeLabel = evidenceTypeLabel(sourceCategory);
      const origin = evidenceSourceOrigin({
        sourceUrl,
        sourceTitle: title,
        sourceCategory,
        sourceType: entry.sourceType || entry.source_type,
      });
      wrapText(`S${idx + 1}: ${title} (${sourceDomain})`, maxCharsForWidth(innerWidth - 20, 7.3)).forEach((line) =>
        digestLines.push(line)
      );
      wrapText(`Type: ${typeLabel} | Tier: ${tierLabel}`, maxCharsForWidth(innerWidth - 20, 7.2)).forEach((line) =>
        digestLines.push(line)
      );
      wrapText(`Origin: ${toAsciiText(origin)}`, maxCharsForWidth(innerWidth - 20, 7.2)).forEach((line) => digestLines.push(line));
      wrapText(
        `Summary: ${compactDigestText(entry.summary, 320, "Evidence excerpt captured.")}`,
        maxCharsForWidth(innerWidth - 20, 7.2)
      ).forEach((line) => digestLines.push(line));
      wrapText(
        `Relevance: ${compactDigestText(entry.relevance, 320, "Supports recommendation confidence.")}`,
        maxCharsForWidth(innerWidth - 20, 7.2)
      ).forEach((line) => digestLines.push(line));
      if (sourceUrl) {
        wrapText(`URL: ${sourceUrl}`, maxCharsForWidth(innerWidth - 20, 7.1)).forEach((line) => digestLines.push(line));
      }
      digestLines.push("");
    });
  }
  const digestQueue = digestLines.slice();
  const firstChunkSize = 28;
  const continuationChunkSize = 42;
  const firstChunk = digestQueue.splice(0, firstChunkSize);
  const notesHeight = Math.max(62, 30 + Math.max(1, firstChunk.length) * 8);
  const footerPad = 18;
  const sectionHeight = 18 + 12 + sourceLineHeight + cardHeight + 8 + notesHeight + footerPad;

  ensureSpace(state, sectionHeight + 8);
  const startPage = state.pageIndex + 1;
  const top = state.y;
  let y = top;

  pushRect(state, LEFT_MARGIN, y, contentWidth, sectionHeight, {
    fill: PDF_COLORS.panel,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  y -= 18;
  pushText(state, innerX, y, "Rationale", {
    font: "F2",
    size: 13,
    color: PDF_COLORS.ink,
  });
  y -= 13;
  pushText(state, innerX, y, rationaleSourceLine, {
    font: "F1",
    size: sourceLineSize,
    color: PDF_COLORS.muted,
  });
  y -= sourceLineHeight;

  pushRect(state, innerX, y, colWidth, cardHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushRect(state, innerX + colWidth + gap, y, colWidth, cardHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  pushText(state, innerX + 10, y - 20, "WINNING LOGIC", {
    font: "F2",
    size: 9,
    color: PDF_COLORS.muted,
  });
  pushText(state, innerX + colWidth + gap + 10, y - 20, "WHY ALTERNATIVES NOT SELECTED", {
    font: "F2",
    size: 9,
    color: PDF_COLORS.muted,
  });

  let leftY = y - 34;
  leftLines.forEach((line) => {
    pushText(state, innerX + 10, leftY, line || " ", {
      font: "F1",
      size: 10,
      color: PDF_COLORS.ink,
    });
    leftY -= line ? 11 : 4;
  });

  let rightY = y - 34;
  rightLines.forEach((line) => {
    pushText(state, innerX + colWidth + gap + 10, rightY, line || " ", {
      font: "F1",
      size: 10,
      color: PDF_COLORS.ink,
    });
    rightY -= line ? 11 : 4;
  });

  y -= cardHeight + 8;
  pushRect(state, innerX, y, innerWidth, notesHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushText(state, innerX + 10, y - 18, "REFERENCE-CHECKED SOURCES (SUMMARY + RELEVANCE)", {
    font: "F2",
    size: 7.6,
    color: PDF_COLORS.muted,
  });

  let evidenceY = y - 30;
  firstChunk.forEach((line) => {
    pushText(state, innerX + 10, evidenceY, line || " ", {
      font: line.startsWith("S") ? "F2" : "F1",
      size: line.startsWith("S") ? 7.3 : 7.2,
      color: line.startsWith("S") ? PDF_COLORS.ink : PDF_COLORS.muted,
    });
    evidenceY -= line ? 8 : 4;
  });

  y -= notesHeight + 18;
  pushText(state, innerX, y, `Final recommendation: ${payload.recommendedCall}`, {
    font: "F2",
    size: 10,
    color: PDF_COLORS.ink,
  });

  state.y = top - sectionHeight - 12;

  while (digestQueue.length) {
    const chunk = digestQueue.splice(0, continuationChunkSize);
    const continuedNotesHeight = Math.max(62, 30 + Math.max(1, chunk.length) * 8);
    const continuedSectionHeight = 18 + 12 + continuedNotesHeight + 12;
    ensureSpace(state, continuedSectionHeight + 8);
    const continuedTop = state.y;
    let continuedY = continuedTop;

    pushRect(state, LEFT_MARGIN, continuedY, contentWidth, continuedSectionHeight, {
      fill: PDF_COLORS.panel,
      stroke: PDF_COLORS.line,
      lineWidth: 0.8,
    });

    continuedY -= 18;
    pushText(state, innerX, continuedY, "Reference-checked sources (continued)", {
      font: "F2",
      size: 13,
      color: PDF_COLORS.ink,
    });
    continuedY -= 12;

    pushRect(state, innerX, continuedY, innerWidth, continuedNotesHeight, {
      fill: PDF_COLORS.panelSoft,
      stroke: PDF_COLORS.line,
      lineWidth: 0.8,
    });
    let continuedLineY = continuedY - 18;
    chunk.forEach((line) => {
      pushText(state, innerX + 10, continuedLineY, line || " ", {
        font: line.startsWith("S") ? "F2" : "F1",
        size: line.startsWith("S") ? 7.3 : 7.2,
        color: line.startsWith("S") ? PDF_COLORS.ink : PDF_COLORS.muted,
      });
      continuedLineY -= line ? 8 : 4;
    });

    state.y = continuedTop - continuedSectionHeight - 12;
  }
  return startPage;
}

function drawExecutionMeasurementSection(state, payload) {
  const contentWidth = PAGE_WIDTH - LEFT_MARGIN * 2;
  const innerX = LEFT_MARGIN + 12;
  const innerWidth = contentWidth - 24;
  const gap = 8;
  const colWidth = (innerWidth - gap) / 2;
  const executionLines = [];
  (payload.executionPlan || []).forEach((step) => {
    const entry = step && typeof step === "object" ? step : {};
    const lineText = `${toAsciiText(entry.dueDate)} - ${toAsciiText(entry.owner)}: ${toAsciiText(entry.action)}`;
    wrapText(`- ${lineText}`, maxCharsForWidth(colWidth - 20, 9.2)).forEach((line) => executionLines.push(line));
    executionLines.push("");
  });
  if (!executionLines.length) executionLines.push("- Execution plan not provided.");

  const readoutRows = (payload.readoutPlan || []).map((entry) => {
    const item = entry && typeof entry === "object" ? entry : {};
    return `${toAsciiText(item.dueDate)} ${toAsciiText(item.checkpoint)}: ${toAsciiText(item.metric)}`;
  });
  const outcomeTracking = payload.outcomeTracking && typeof payload.outcomeTracking === "object"
    ? payload.outcomeTracking
    : payload.outcome_tracking && typeof payload.outcome_tracking === "object"
      ? payload.outcome_tracking
      : {};
  const measurementRows = [
    `Metric: ${payload.measurementSpec.metric}`,
    `Baseline -> Target: ${payload.measurementSpec.baseline} -> ${payload.measurementSpec.target}`,
    `Window: ${payload.measurementSpec.window}`,
    `Outcome loop: ${toAsciiText(outcomeTracking.status, "Pending Day-45 readout")}`,
    `Outcome owner/date: ${toAsciiText(outcomeTracking.owner, "Decision owner")} / ${toAsciiText(
      outcomeTracking.dueDate,
      "Pending date"
    )}`,
    outcomeTracking.note ? `Outcome note: ${toAsciiText(outcomeTracking.note)}` : "",
    ...readoutRows,
  ].filter(Boolean);
  const measurementLines = [];
  measurementRows.forEach((row) => {
    wrapText(row, maxCharsForWidth(colWidth - 20, 9.2)).forEach((line) => measurementLines.push(line));
    measurementLines.push("");
  });
  if (!measurementLines.length) measurementLines.push("- KPI readout plan not provided.");

  const topCardHeight = Math.max(108, 30 + Math.max(executionLines.length, measurementLines.length) * 10);
  const sensitivityEntries = (payload.sensitivityCases || []).map((entry) => {
    const item = entry && typeof entry === "object" ? entry : {};
    const scenario = toAsciiText(item.scenario, "Scenario");
    const impact = toAsciiText(item.expectedImpact);
    const trigger = toAsciiText(item.trigger);
    const response = toAsciiText(item.response);
    const composed = `- ${scenario}: ${impact}. Trigger: ${trigger}. Response: ${response}`;
    const size = fitTextSize(composed, innerWidth - 20, 8.3, 7.4);
    const lines = wrapText(composed, maxCharsForWidth(innerWidth - 20, size));
    return { lines, size };
  });
  const riskEntries = (payload.riskRegister || []).map((risk) => {
    const bullet = `- Risk: ${risk}`;
    const size = fitTextSize(bullet, innerWidth - 20, 8.3, 7.4);
    const lines = wrapText(bullet, maxCharsForWidth(innerWidth - 20, size));
    return { lines, size };
  });
  const contingencyEntries = [...sensitivityEntries, ...riskEntries];
  const riskTextHeight = contingencyEntries.reduce((total, entry, idx) => {
    const linesHeight = entry.lines.length * (entry.size + 1);
    const gapHeight = idx < contingencyEntries.length - 1 ? 2 : 0;
    return total + linesHeight + gapHeight;
  }, 0);
  const bottomCardHeight = Math.max(72, 24 + riskTextHeight + 10);
  const sectionHeight = 18 + 12 + topCardHeight + 8 + bottomCardHeight + 10;

  ensureSpace(state, sectionHeight + 8);
  const startPage = state.pageIndex + 1;
  const top = state.y;
  let y = top;

  pushRect(state, LEFT_MARGIN, y, contentWidth, sectionHeight, {
    fill: PDF_COLORS.panel,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  y -= 18;
  pushText(state, innerX, y, "Implementation plan", {
    font: "F2",
    size: 13,
    color: PDF_COLORS.ink,
  });
  y -= 12;

  pushRect(state, innerX, y, colWidth, topCardHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushRect(state, innerX + colWidth + gap, y, colWidth, topCardHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });

  pushText(state, innerX + 10, y - 20, "EXECUTION OWNERS + DATES", {
    font: "F2",
    size: 9,
    color: PDF_COLORS.muted,
  });
  let leftY = y - 34;
  executionLines.forEach((line) => {
    pushText(state, innerX + 10, leftY, line || " ", {
      font: "F1",
      size: 9.2,
      color: PDF_COLORS.ink,
    });
    leftY -= line ? 10 : 4;
  });

  pushText(state, innerX + colWidth + gap + 10, y - 20, "KPI READOUT PLAN", {
    font: "F2",
    size: 9,
    color: PDF_COLORS.muted,
  });
  let rightY = y - 34;
  measurementLines.forEach((line) => {
    pushText(state, innerX + colWidth + gap + 10, rightY, line || " ", {
      font: "F1",
      size: 9.2,
      color: PDF_COLORS.ink,
    });
    rightY -= line ? 10 : 4;
  });

  y -= topCardHeight + 8;
  pushRect(state, innerX, y, innerWidth, bottomCardHeight, {
    fill: PDF_COLORS.panelSoft,
    stroke: PDF_COLORS.line,
    lineWidth: 0.8,
  });
  pushText(state, innerX + 10, y - 20, "DOWNSIDE + CONTINGENCY CASES", {
    font: "F2",
    size: 9,
    color: PDF_COLORS.muted,
  });
  let riskY = y - 30;
  contingencyEntries.forEach((entry, idx) => {
    entry.lines.forEach((line) => {
      pushText(state, innerX + 10, riskY, line, {
        font: "F1",
        size: entry.size,
        color: PDF_COLORS.ink,
      });
      riskY -= entry.size + 1;
    });
    if (idx < contingencyEntries.length - 1) riskY -= 2;
  });

  state.y = top - sectionHeight - 12;
  return startPage;
}

function buildAuditPdfUrl(payload) {
  if (!payload || !payload.snapshotId) return "";
  return buildAbsoluteAuditPdfUrl({
    snapshotId: toAsciiText(payload.snapshotId),
    live: true,
  });
}

function buildMemoPdfUrl(payload) {
  if (!payload || !payload.snapshotId) return "";
  return buildAbsoluteMemoPdfUrl({
    snapshotId: toAsciiText(payload.snapshotId),
    live: true,
  });
}

function countResearchedSources(payload) {
  const sourceDigests = Array.isArray(payload?.sourceDigests)
    ? payload.sourceDigests.filter((entry) => {
        const sourceCategory = normalizeEvidenceCategory(entry?.sourceCategory || entry?.source_category || entry?.evidenceTier || entry?.evidence_tier);
        const sourceUrl = ensureHttpUrl(entry?.url || entry?.sourceUrl, "");
        const sourceKind = toAsciiText(entry?.sourceKind).toLowerCase();
        return Boolean(entry) && sourceCategory !== "model_inference" && sourceKind !== "provenance" && !/\/api\/decide\b/.test(sourceUrl);
      })
    : [];
  if (sourceDigests.length) return sourceDigests.length;
  const claimEvidenceLedger = Array.isArray(payload?.claimEvidenceLedger) ? payload.claimEvidenceLedger : [];
  const uniqueSources = new Set(
    claimEvidenceLedger
      .map((entry) => toAsciiText(entry?.sourceTitle || entry?.title || entry?.sourceUrl || entry?.url))
      .filter(Boolean)
  );
  return uniqueSources.size;
}

function resolveSupportedClaimsSummary(payload) {
  const stats = payload?.claimEvidenceStats && typeof payload.claimEvidenceStats === "object" ? payload.claimEvidenceStats : {};
  const totalClaims = Math.max(
    0,
    Math.round(
      parseFirstNumber(
        stats.totalClaims,
        Array.isArray(payload?.claimEvidenceLedger) ? payload.claimEvidenceLedger.length : 0
      )
    )
  );
  const fullySupportedClaims = Math.max(
    0,
    Math.round(
      parseFirstNumber(
        stats.fullySupportedClaims,
        Array.isArray(payload?.claimEvidenceLedger)
          ? payload.claimEvidenceLedger.filter((row) => row?.hasUrl && row?.hasQuote && row?.hasRelevance).length
          : 0
      )
    )
  );

  if (!totalClaims) return "";
  return `${fullySupportedClaims}/${totalClaims} supported claims`;
}

function countPassedStrictContracts(payload) {
  const memoProofLines =
    payload?.memoProofSnapshot && Array.isArray(payload.memoProofSnapshot.lines)
      ? payload.memoProofSnapshot.lines.map((line) => toAsciiText(line))
      : [];
  const strictContractsLine = memoProofLines.find((line) => /strict contracts:/i.test(line));
  if (strictContractsLine) {
    const match = strictContractsLine.match(/\((\d+)\s+checks/i);
    if (match) return Number(match[1]);
  }
  const gateResults = Array.isArray(payload?.qualityGates?.gateResults) ? payload.qualityGates.gateResults : [];
  const passedCount = gateResults.filter((entry) => entry && entry.passed === true && /strict|contract/i.test(toAsciiText(entry.label || entry.id))).length;
  return passedCount;
}

function resolveStrictContractsSummary(payload) {
  const workflowContracts =
    payload?.decisionWorkflow && payload.decisionWorkflow.contracts && typeof payload.decisionWorkflow.contracts === "object"
      ? payload.decisionWorkflow.contracts
      : {};
  const workflowChecks = Array.isArray(workflowContracts.checks) ? workflowContracts.checks.filter(Boolean) : [];
  const workflowFailedIds = Array.isArray(workflowContracts.failedIds)
    ? workflowContracts.failedIds.map((entry) => toAsciiText(entry)).filter(Boolean)
    : [];
  if (workflowChecks.length) {
    const passed = workflowContracts.allPassed === true;
    const passedCount = passed ? workflowChecks.length : Math.max(0, workflowChecks.length - workflowFailedIds.length);
    return {
      status: passed ? "PASS" : "FAIL",
      checks: workflowChecks.length,
      passedChecks: passedCount,
      failedIds: workflowFailedIds,
      footerText: passed ? `strict contracts: PASS (${workflowChecks.length} checks)` : "strict contracts: FAIL",
    };
  }

  const memoProofLines =
    payload?.memoProofSnapshot && Array.isArray(payload.memoProofSnapshot.lines)
      ? payload.memoProofSnapshot.lines.map((line) => toAsciiText(line)).filter(Boolean)
      : [];
  const strictContractsLine = memoProofLines.find((line) => /strict contracts:/i.test(line));
  if (!strictContractsLine) {
    const passedCount = countPassedStrictContracts(payload);
    if (passedCount > 0) {
      return {
        status: "PASS",
        checks: passedCount,
        passedChecks: passedCount,
        failedIds: [],
        footerText: `strict contracts: PASS (${passedCount} checks)`,
      };
    }
    return {
      status: "",
      checks: 0,
      passedChecks: 0,
      failedIds: [],
      footerText: "",
    };
  }

  const statusMatch = strictContractsLine.match(/strict contracts:\s*(PASS|FAIL)/i);
  const checksMatch = strictContractsLine.match(/\((\d+)\s+checks/i);
  const failedMatch = strictContractsLine.match(/failed[=\s:]+([^).,]+)/i);
  const status = statusMatch ? toAsciiText(statusMatch[1]).toUpperCase() : "";
  const checks = checksMatch ? Number(checksMatch[1]) : 0;
  const failedIds =
    failedMatch && failedMatch[1]
      ? failedMatch[1]
          .split(",")
          .map((entry) => toAsciiText(entry))
          .filter((entry) => entry && entry.toLowerCase() !== "none")
      : [];

  if (status === "PASS") {
    return {
      status,
      checks,
      passedChecks: checks || 0,
      failedIds,
      footerText: `strict contracts: PASS (${checks || 0} checks)`,
    };
  }
  if (status === "FAIL") {
    return {
      status,
      checks,
      passedChecks: Math.max(0, (checks || 0) - failedIds.length),
      failedIds,
      footerText: "strict contracts: FAIL",
    };
  }

  return {
    status: "",
    checks: 0,
    passedChecks: 0,
    failedIds: [],
    footerText: "",
  };
}

function deriveAnalysisTimeSavedEstimate({
  explicitValue = "",
  sourceDigests = [],
  claimEvidenceStats = {},
  decisionWorkflow = {},
  options = [],
} = {}) {
  const explicit = toAsciiText(explicitValue);
  if (explicit) return explicit;

  const sourceCount = Array.isArray(sourceDigests) ? sourceDigests.length : 0;
  const totalClaims = Math.max(0, Math.round(parseFirstNumber(claimEvidenceStats.totalClaims, 0)));
  const supportedClaims = Math.max(0, Math.round(parseFirstNumber(claimEvidenceStats.fullySupportedClaims, 0)));
  const evidenceCardCount = Math.max(0, Math.round(parseFirstNumber(decisionWorkflow.evidenceCardCount, 0)));
  const stageCount = Math.max(0, Math.round(parseFirstNumber(decisionWorkflow.completedStages || decisionWorkflow.stageCount, 0)));
  const contradictionCount = Math.max(0, Math.round(parseFirstNumber(decisionWorkflow.contradictionOpenCount, 0)));
  const optionCount = Array.isArray(options) ? options.length : 0;

  const maxClaimLoad = Math.max(totalClaims, supportedClaims);
  const heavyPacket =
    sourceCount >= 12 ||
    maxClaimLoad >= 12 ||
    evidenceCardCount >= 18 ||
    (sourceCount >= 10 && maxClaimLoad >= 10) ||
    (stageCount >= 10 && contradictionCount > 0);
  if (heavyPacket) return "8 hours";

  const mediumPacket =
    sourceCount >= 6 ||
    maxClaimLoad >= 6 ||
    evidenceCardCount >= 10 ||
    stageCount >= 8 ||
    optionCount >= 4;
  if (mediumPacket) return "6 hours";

  return "4 hours";
}

function countAuditPacketPages(payload) {
  if (Number.isFinite(payload?.__auditPageCount) && payload.__auditPageCount > 0) return payload.__auditPageCount;
  if (!payload) return 0;
  const auditPages = buildReportPages({
    ...payload,
    reportMode: "audit",
    includeAuditAppendix: true,
    includeDiligenceAppendix: true,
    __suppressFooters: true,
    __suppressMemoWatermark: true,
  });
  const total = Array.isArray(auditPages) ? auditPages.length : 0;
  if (payload && typeof payload === "object") payload.__auditPageCount = total;
  return total;
}

function countMemoPacketPages(payload) {
  if (Number.isFinite(payload?.__memoPageCount) && payload.__memoPageCount > 0) return payload.__memoPageCount;
  if (!payload) return 0;
  const memoPages = buildReportPages({
    ...payload,
    reportMode: "memo",
    includeAuditAppendix: false,
    includeDiligenceAppendix: false,
    __suppressFooters: true,
    __suppressMemoWatermark: true,
  });
  const total = Array.isArray(memoPages) ? memoPages.length : 0;
  if (payload && typeof payload === "object") payload.__memoPageCount = total;
  return total;
}

function estimateMemoFooterTextWidth(text, size) {
  const clean = toAsciiText(text);
  return clean.length * size * 0.43;
}

function appendPageFooters(pages, payload) {
  const totalPages = pages.length;
  const isMemo = asString(payload?.reportMode).toLowerCase() === "memo";
  const footerBaseSize = isMemo ? 6.8 : 9;
  const footerBottomPadding = 10;
  const footerTopRuleGap = 9;
  const footerY = Math.round((BOTTOM_MARGIN + footerBottomPadding) / 2);
  const ruleY = footerY + footerTopRuleGap;
  const footerRightEdge = PAGE_WIDTH - LEFT_MARGIN;
  const auditPdfUrl = buildAuditPdfUrl(payload);
  const memoPdfUrl = buildMemoPdfUrl(payload);
  const supportedClaimsSummary = resolveSupportedClaimsSummary(payload);
  const strictContractsSummary = resolveStrictContractsSummary(payload);
  const auditPageCount = isMemo ? countAuditPacketPages(payload) : 0;
  const memoPageCount = isMemo ? 0 : countMemoPacketPages(payload);
  const leftText = "Powered by decide.fyi Decision API";
  pages.forEach((pageElements, index) => {
    const memoStrictContractsPart =
      strictContractsSummary.status && strictContractsSummary.checks > 0
        ? `${strictContractsSummary.passedChecks || 0}/${strictContractsSummary.checks} strict contract checks: ${
            strictContractsSummary.status === "PASS" ? "PASSED" : "FAILED"
          }`
        : "";
    const memoFooterParts = [
      `See full ${auditPageCount || 0}-page audit packet`,
      supportedClaimsSummary,
      memoStrictContractsPart,
    ].filter(Boolean);
    const auditFooterParts = [
      `Page ${index + 1} / ${totalPages}`,
      `Open ${memoPageCount || 0}-page executive memo`,
    ].filter(Boolean);
    const rightText = isMemo
      ? memoFooterParts.join(" | ")
      : auditFooterParts.join(" | ");
    const footerSize = footerBaseSize;
    const rightWidth = isMemo ? estimateMemoFooterTextWidth(rightText, footerSize) : estimateTextWidth(rightText, footerSize);
    const rightX = footerRightEdge - rightWidth + (isMemo ? 2 : 0);
    const leftLine = leftText;
    const leftX = LEFT_MARGIN;
    pageElements.push({
      type: "line",
      x1: LEFT_MARGIN,
      y1: ruleY,
      x2: footerRightEdge,
      y2: ruleY,
      color: PDF_COLORS.line,
      lineWidth: 0.8,
    });
    pageElements.push({
      type: "text",
      x: leftX,
      y: footerY,
      text: leftLine,
      font: "F1",
      size: footerSize,
      color: PDF_COLORS.muted,
    });
    pageElements.push({
      type: "text",
      x: rightX,
      y: footerY,
      text: rightText,
      font: "F1",
      size: footerSize,
      color: [0.176, 0.361, 0.773],
      url: isMemo ? auditPdfUrl : memoPdfUrl,
    });
  });
}

function appendMemoWatermark(pages, payload) {
  return;
}

function pruneHeaderOnlyLeadPage(pages = [], reportMode = "") {
  if (!Array.isArray(pages) || pages.length < 2 || asString(reportMode).toLowerCase() !== "memo") return pages;
  const firstPage = pages[0] || [];
  const secondPage = pages[1] || [];
  const firstTexts = firstPage
    .filter((entry) => entry && entry.type === "text")
    .map((entry) => asString(entry.text).toLowerCase())
    .filter(Boolean);
  const secondTexts = secondPage
    .filter((entry) => entry && entry.type === "text")
    .map((entry) => asString(entry.text).toLowerCase())
    .filter(Boolean);

  const firstHasHeader = firstTexts.some((line) => line.includes("krafthaus decision report") || line.includes("krafthaus decision memo"));
  const firstHasMemoBody = firstTexts.some(
    (line) =>
      line.includes("60-second memo brief") ||
      line.includes("60-second decision brief") ||
      line.includes("the objective") ||
      line.includes("decision question")
  );
  const secondHasMemoBody = secondTexts.some(
    (line) =>
      line.includes("60-second memo brief") ||
      line.includes("60-second decision brief") ||
      line.includes("the objective") ||
      line.includes("decision question")
  );

  if (firstHasHeader && !firstHasMemoBody && secondHasMemoBody) {
    pages.shift();
  }
  return pages;
}

function buildReportPages(payload) {
  const state = startLayout();
  const reportMode = asString(payload.reportMode).toLowerCase();
  const suppressFooters = payload && payload.__suppressFooters === true;
  const suppressMemoWatermark = payload && payload.__suppressMemoWatermark === true;
  const useSharedExecutiveFirstPage = reportMode === "memo" || reportMode === "audit";
  drawHeaderSection(state, payload, {
    compact: useSharedExecutiveFirstPage,
    reportMode,
  });
  if (reportMode === "memo") {
    drawExecutiveFirstPage(state, payload);
    if (payload.includeAuditAppendix) {
      drawRuntimeSection(state, payload);
    }
  } else {
    drawExecutiveFirstPage(state, payload);
    startNewPage(state);
    const pageMapPageIndex = state.pageIndex;
    const pageMapEntries = [
      {
        title: "Executive audit overview",
        detail: "Shared page-one decision summary.",
        page: 1,
      },
      {
        title: "Page Map",
        detail: "Section-level navigator for the audit packet.",
        page: 2,
      },
    ];
    startNewPage(state);
    pageMapEntries.push({
      title: "At-a-glance audit snapshot",
      detail: "Decision gates, confidence stack, outcome loop, and risk matrix.",
      page: drawAtGlanceSection(state, payload),
    });
    pageMapEntries.push({
      title: "Evidence quality + competitive differentials",
      detail: "Evidence mix, claim completeness, and option-level score deltas.",
      page: drawEvidenceDifferentialSection(state, payload),
    });
    pageMapEntries.push({
      title: "Option scorecard",
      detail: "Option ranking, score spread, and sensitivity context.",
      page: drawOptionScorecardSection(state, payload),
    });
    pageMapEntries.push({
      title: "Executive call narrative",
      detail: "Decision question, final call, and delivery status.",
      page: drawRecommendationSection(state, payload),
    });
    pageMapEntries.push({
      title: "Company context + decisive proof",
      detail: "Company-specific context and source-backed executive claims.",
      page: drawExecutiveClaimsSection(state, payload),
    });
    pageMapEntries.push({
      title: "Rationale",
      detail: "Winning logic, alternatives, and reference-checked sources.",
      page: drawDecisionAnalysisSection(state, payload),
    });
    pageMapEntries.push({
      title: "Implementation plan",
      detail: "Execution owners, KPI readouts, and contingency cases.",
      page: drawExecutionMeasurementSection(state, payload),
    });
    if (payload.valueAnalysisEnabled && payload.includeDiligenceAppendix) {
      pageMapEntries.push({
        title: "Diligence appendix",
        detail: "Expanded workflow, research chain, and model traces.",
        page: drawPlainTextFindingsSection(state, payload, {
          heading: "Diligence appendix",
          headingContinued: "Diligence appendix (continued)",
          subtitle: "Expanded research chain, competitor checks, claim scoring, and model traces.",
        }),
      });
    }
    if (payload.includeAuditAppendix) {
      if (payload.valueAnalysisEnabled && !payload.includeDiligenceAppendix) {
        pageMapEntries.push({
          title: "Plain-text findings",
          detail: "Untruncated operator-readable output.",
          page: drawPlainTextFindingsSection(state, payload, {
            heading: "Plain-text findings",
            headingContinued: "Plain-text findings (continued)",
            subtitle: "Untruncated operator-readable output (no layout clipping).",
          }),
        });
      }
      pageMapEntries.push({
        title: "Audit trace",
        detail: "Provider request details and packet excerpt.",
        page: drawRuntimeSection(state, payload),
      });
    }
    state.pages[pageMapPageIndex] = drawAuditPageMapPage(payload, pageMapEntries);
  }
  pruneHeaderOnlyLeadPage(state.pages, reportMode);
  if (reportMode === "memo" && !suppressMemoWatermark) {
    appendMemoWatermark(state.pages, payload);
  }
  if (!suppressFooters) {
    appendPageFooters(state.pages, payload);
  }
  return state.pages;
}

function pageCommands(elements, imageResourceLookup = new Map()) {
  return elements
    .map((element) => {
      if (element.type === "rect") {
        const cmds = [];
        if (element.fill) cmds.push(`${element.fill.map(fmt).join(" ")} rg`);
        if (element.stroke) cmds.push(`${element.stroke.map(fmt).join(" ")} RG`);
        if (Number.isFinite(element.lineWidth)) cmds.push(`${fmt(element.lineWidth)} w`);
        cmds.push(`${fmt(element.x)} ${fmt(element.y)} ${fmt(element.width)} ${fmt(element.height)} re`);
        if (element.fill && element.stroke) cmds.push("B");
        else if (element.fill) cmds.push("f");
        else cmds.push("S");
        return `q\n${cmds.join("\n")}\nQ`;
      }

      if (element.type === "line") {
        return `q\n${element.color.map(fmt).join(" ")} RG\n${fmt(element.lineWidth || 1)} w\n${fmt(element.x1)} ${fmt(
          element.y1
        )} m\n${fmt(element.x2)} ${fmt(element.y2)} l\nS\nQ`;
      }

      if (element.type === "image") {
        const asset = imageResourceLookup.get(toAsciiText(element.assetKey));
        const resourceName = asset ? toAsciiText(asset.resourceName) : "";
        if (!resourceName) return "";
        const drawCommands = `${fmt(element.width)} 0 0 ${fmt(element.height)} ${fmt(element.x)} ${fmt(element.y)} cm\n/${resourceName} Do`;
        const cornerRadius = Number(element.cornerRadius);
        if (Number.isFinite(cornerRadius) && cornerRadius > 0) {
          const clipPath = roundedRectPathCommands(element.x, element.y, element.width, element.height, cornerRadius);
          return `q\n${clipPath}\nW n\n${drawCommands}\nQ`;
        }
        return `q\n${drawCommands}\nQ`;
      }

      const escaped = escapePdfText(toAsciiText(element.text));
      return `BT\n/${element.font || "F1"} ${fmt(element.size || 11)} Tf\n${(element.color || PDF_COLORS.ink)
        .map(fmt)
        .join(" ")} rg\n1 0 0 1 ${fmt(element.x)} ${fmt(element.y)} Tm\n(${escaped}) Tj\nET`;
    })
    .join("\n");
}

function serializePdf(objects, rootId) {
  const parts = ["%PDF-1.4\n%Krafthaus\n"];
  const offsets = [0];
  let cursor = Buffer.byteLength(parts[0], "utf8");

  for (let i = 0; i < objects.length; i += 1) {
    const objectNumber = i + 1;
    const chunk = `${objectNumber} 0 obj\n${objects[i]}\nendobj\n`;
    offsets[objectNumber] = cursor;
    parts.push(chunk);
    cursor += Buffer.byteLength(chunk, "utf8");
  }

  const xrefStart = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n`;
  xref += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root ${rootId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  parts.push(xref, trailer);
  return Buffer.from(parts.join(""), "utf8");
}

function buildPdfFromPages(pages) {
  const objects = [];
  const addObject = (body) => {
    objects.push(body);
    return objects.length;
  };

  const imageKeys = new Set();
  (Array.isArray(pages) ? pages : []).forEach((pageElements) => {
    if (!Array.isArray(pageElements)) return;
    pageElements.forEach((element) => {
      if (!element || element.type !== "image") return;
      const key = toAsciiText(element.assetKey);
      if (key) imageKeys.add(key);
    });
  });

  const catalogId = addObject("");
  const pagesId = addObject("");
  const fontRegularId = addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const fontBoldId = addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
  const fontMonoId = addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>");
  const imageResourceLookup = new Map();

  imageKeys.forEach((assetKey) => {
    const asset = getPdfImageAsset(assetKey);
    if (!asset) return;
    const streamData = `${asset.compressedDataHex}>\n`;
    const streamLength = Buffer.byteLength(streamData, "ascii");
    const imageObjectId = addObject(
      `<< /Type /XObject /Subtype /Image /Width ${asset.width} /Height ${asset.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCIIHexDecode /FlateDecode] /Length ${streamLength} >>\nstream\n${streamData}endstream`
    );
    imageResourceLookup.set(asset.key, {
      ...asset,
      objectId: imageObjectId,
    });
  });

  const xObjectEntries = Array.from(imageResourceLookup.values()).map(
    (asset) => `/${asset.resourceName} ${asset.objectId} 0 R`
  );
  const xObjectResource = xObjectEntries.length ? ` /XObject << ${xObjectEntries.join(" ")} >>` : "";

  const pageRefs = [];
  pages.forEach((pageElements) => {
    const contentStream = pageCommands(pageElements, imageResourceLookup);
    const contentLength = Buffer.byteLength(contentStream, "utf8");
    const contentId = addObject(`<< /Length ${contentLength} >>\nstream\n${contentStream}\nendstream`);
    const annotationIds = [];

    pageElements.forEach((element) => {
      const url = toAsciiText(element?.url);
      if (!url || element?.type !== "text") return;
      const text = toAsciiText(element.text);
      const fontSize = Number(element.size) || 11;
      const width = estimateTextWidth(text, fontSize);
      const rectX1 = fmt(element.x);
      const rectY1 = fmt(Math.max(0, element.y - 2));
      const rectX2 = fmt(element.x + width);
      const rectY2 = fmt(Math.min(PAGE_HEIGHT, element.y + fontSize + 2));
      const annotationId = addObject(
        `<< /Type /Annot /Subtype /Link /Rect [${rectX1} ${rectY1} ${rectX2} ${rectY2}] /Border [0 0 0] /A << /S /URI /URI (${escapePdfText(url)}) >> >>`
      );
      annotationIds.push(annotationId);
    });
    const annotsResource = annotationIds.length
      ? ` /Annots [${annotationIds.map((id) => `${id} 0 R`).join(" ")}]`
      : "";

    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R /F3 ${fontMonoId} 0 R >>${xObjectResource} >> /Contents ${contentId} 0 R${annotsResource} >>`
    );

    pageRefs.push(pageId);
  });

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageRefs
    .map((id) => `${id} 0 R`)
    .join(" ")}] /Count ${pageRefs.length} >>`;

  return serializePdf(objects, catalogId);
}

function buildPilotReportPdf(payloadInput = {}) {
  const payload = buildReportPayload(payloadInput);
  const pages = buildReportPages(payload);
  const buffer = buildPdfFromPages(pages);
  return { buffer, payload };
}

module.exports = {
  buildPilotReportPdf,
  buildReportPayload,
  buildReportPages,
};
