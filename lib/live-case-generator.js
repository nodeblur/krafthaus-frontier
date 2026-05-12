const { asString } = require("./http");
const { evaluateDecision } = require("./decide-client");
const { cleanEnvValue, resolveDecideRuntimeConfig } = require("./decide-runtime-config");
const { normalizeDecisionResponse } = require("./decision-normalizer");
const { buildDecisionPacketV2 } = require("./decision-packet-v2");
const { makeReportId, makeSnapshotId } = require("./id-format");
const { collectLiveMarketEvidence, toOptionKey } = require("./live-market-evidence");
const { buildDecisionWorkflowArtifact, buildWorkflowNarrativeLines } = require("./live-decision-workflow");

function asNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function roundUsd(value) {
  const numeric = asNumber(value, 0);
  if (!numeric) return 0;
  return Math.round(numeric);
}

function formatUsd(value) {
  return `${roundUsd(value).toLocaleString("en-US")}`;
}

function formatSignedUsd(value) {
  const numeric = roundUsd(value);
  const sign = numeric > 0 ? "+" : numeric < 0 ? "-" : "";
  return `${sign}$${Math.abs(numeric).toLocaleString("en-US")}`;
}

function hasObservedBaselineMetric(value) {
  if (value === null || value === undefined) return false;
  const parsed = asNumber(value, NaN);
  return Number.isFinite(parsed) && parsed > 0;
}

function normalizeImpactPerThousand(impactUsd, baselineUsd) {
  const baselineValue = Math.max(1, Math.abs(roundUsd(baselineUsd)));
  return (asNumber(impactUsd, 0) / baselineValue) * 1000;
}

function isPerThousandForecastUnit(unit = "") {
  const normalized = asString(unit).trim().toLowerCase();
  if (!normalized) return false;
  return normalized === "usd_per_1000_baseline" || normalized === "usd-per-1000-baseline";
}

function formatPerThousandImpactValue(value) {
  return `${formatSignedUsd(value)} per $1,000 baseline revenue`;
}

function formatImpactPerThousand(impactUsd, baselineUsd) {
  return `${formatSignedUsd(normalizeImpactPerThousand(impactUsd, baselineUsd))} per $1,000 baseline revenue`;
}

function formatImpactWithPercent(value, baseline) {
  const impact = roundUsd(value);
  const baselineValue = Math.max(1, Math.abs(roundUsd(baseline)));
  const pct = (impact / baselineValue) * 100;
  const pctLabel = Number.isFinite(pct) ? `${pct >= 0 ? "+" : "-"}${Math.abs(pct).toFixed(1)}%` : "";
  if (!pctLabel) return formatUsd(impact);
  return `${formatUsd(impact)} (~ ${pctLabel})`;
}

function inferWindowDaysFromText(text = "", fallback = 30) {
  const source = asString(text).toLowerCase();
  if (!source) return Math.max(1, Math.round(asNumber(fallback, 30)));
  const patterns = [/last\s+(\d+)\s+days?/, /over\s+(\d+)\s+days?/, /(\d+)\s*\/\s*days?/, /(\d+)\s+days?/];
  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match && match[1]) {
      const parsed = Math.round(asNumber(match[1], NaN));
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return Math.max(1, Math.round(asNumber(fallback, 30)));
}

function formatMonthYear(isoValue) {
  const date = new Date(asString(isoValue) || Date.now());
  if (!Number.isFinite(date.getTime())) return "Live";
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(date);
  } catch {
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
  }
}

function isoDate(isoValue) {
  const date = new Date(asString(isoValue) || Date.now());
  if (!Number.isFinite(date.getTime())) return "2026-03-06";
  return date.toISOString().slice(0, 10);
}

function isoDatePlus(isoValue, days = 0) {
  const date = new Date(asString(isoValue) || Date.now());
  if (!Number.isFinite(date.getTime())) return isoDate(isoValue);
  date.setUTCDate(date.getUTCDate() + Math.round(asNumber(days, 0)));
  return date.toISOString().slice(0, 10);
}

function choosePath(obj, paths = []) {
  for (const path of paths) {
    let value = obj;
    let ok = true;
    for (const key of path) {
      if (!value || typeof value !== "object" || !(key in value)) {
        ok = false;
        break;
      }
      value = value[key];
    }
    if (ok && value != null) return value;
  }
  return null;
}

function riskPenalty(riskLabel) {
  const risk = asString(riskLabel).toLowerCase();
  if (risk.includes("low")) return 8;
  if (risk.includes("medium")) return 16;
  if (risk.includes("high")) return 28;
  return 20;
}

function scoreOption(option) {
  const impactScore = asNumber(option.expectedImpactUsd, 0) / 100;
  const confidenceScore = asNumber(option.confidencePct, 0) * 0.7;
  const penalty = riskPenalty(option.risk) + asNumber(option.policyPenalty, 0);
  return impactScore + confidenceScore - penalty;
}

function mapRuntimeRecommendation(rawOption, options = []) {
  const normalize = (value) => asString(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
  const normalized = normalize(rawOption);
  if (!normalized) return "";

  const candidates = (Array.isArray(options) ? options : [])
    .map((option) => ({
      id: asString(option?.id),
      labelKey: normalize(option?.label),
      keys: [
        normalize(option?.id),
        normalize(option?.runtimeKey),
        normalize(option?.decisionKey),
        normalize(option?.summary),
      ].filter(Boolean),
    }))
    .filter((entry) => entry.id);

  const exactStructured = candidates.find((entry) => entry.keys.some((key) => key === normalized));
  if (exactStructured) return exactStructured.id;

  const exactLabel = candidates.find((entry) => entry.labelKey && entry.labelKey === normalized);
  if (exactLabel) return exactLabel.id;

  const fuzzyStructured = candidates.find((entry) =>
    entry.keys.some((key) => key.length >= 8 && (normalized.includes(key) || key.includes(normalized)))
  );
  return fuzzyStructured ? fuzzyStructured.id : "";
}

function getGeneratorConfig() {
  return {
    runtimeConfigUrl: cleanEnvValue(
      process.env.KRAFTHAUS_DECIDE_RUNTIME_CONFIG_URL,
      "https://www.decide.fyi/api/runtime-config"
    ),
    metricsUrl: cleanEnvValue(process.env.KRAFTHAUS_DECIDE_METRICS_URL, "https://www.decide.fyi/api/metrics"),
    metricsToken: cleanEnvValue(process.env.KRAFTHAUS_DECIDE_METRICS_TOKEN),
    runtimeDecision: resolveDecideRuntimeConfig(),
    includeRuntimeEvaluation: asBooleanFlag(process.env.KRAFTHAUS_LIVE_CASE_EVALUATE_RUNTIME, true),
    strictRuntimeConfig: asBooleanFlag(process.env.KRAFTHAUS_LIVE_CASE_STRICT_RUNTIME_CONFIG, false),
  };
}

function originFromUrl(value = "") {
  const raw = asString(value);
  if (!raw) return "";
  try {
    return new URL(raw).origin;
  } catch {
    return "";
  }
}

function resolveRuntimeDecisionBaseUrl({ config = {}, runtimeConfigPayload = {} } = {}) {
  const explicitBaseUrl = asString(config?.runtimeDecision?.baseUrl || config?.decisionApiBaseUrl);
  if (explicitBaseUrl) return explicitBaseUrl;
  const backendOrigin = asString(runtimeConfigPayload.backendOrigin || runtimeConfigPayload.backend_origin);
  if (backendOrigin) return backendOrigin;
  const fallbackOrigin = originFromUrl(config.runtimeConfigUrl);
  if (fallbackOrigin) return fallbackOrigin;
  return "https://www.decide.fyi";
}

function resolveRuntimeDecisionAuth(config = {}) {
  const runtimeDecision =
    config && typeof config.runtimeDecision === "object"
      ? config.runtimeDecision
      : resolveDecideRuntimeConfig({
          baseUrl: config.decisionApiBaseUrl,
          apiKey: config.decisionApiKey,
          proxyToken: config.decisionProxyToken,
        });
  const apiKey = cleanEnvValue(runtimeDecision.apiKey);
  const proxyToken = cleanEnvValue(runtimeDecision.proxyToken);
  const authMode = proxyToken ? "proxy_token" : apiKey ? "api_key" : "none";
  return {
    apiKey,
    proxyToken,
    authMode,
  };
}

function parseStringList(value, limit = 8) {
  if (Array.isArray(value)) {
    return value
      .map((entry) => asString(entry))
      .filter(Boolean)
      .slice(0, limit);
  }
  const raw = asString(value);
  if (!raw) return [];
  const split = raw.includes("\n") ? raw.split(/\n+/) : raw.split(",");
  return split
    .map((entry) => asString(entry))
    .filter(Boolean)
    .slice(0, limit);
}

function formatPercent(value, digits = 1) {
  const numeric = asNumber(value, NaN);
  if (!Number.isFinite(numeric)) return "";
  return `${numeric.toFixed(Math.max(0, Math.round(asNumber(digits, 1))))}%`;
}

function extractPercentFromText(lines = [], pattern, fallback = NaN) {
  const values = Array.isArray(lines) ? lines : [];
  for (const line of values) {
    const text = asString(line);
    if (!text) continue;
    const match = text.match(pattern);
    if (!match) continue;
    const candidate = asNumber(match[1], NaN);
    if (Number.isFinite(candidate)) return candidate;
  }
  return fallback;
}

function extractDomainHintFromText(text = "") {
  const input = asString(text);
  if (!input) return "";
  const withProtocol = input.match(/\bhttps?:\/\/([a-z0-9.-]+\.[a-z]{2,})\b/i);
  if (withProtocol?.[1]) return sourceDomain(withProtocol[1]);
  const naked = input.match(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)+)\b/i);
  if (naked?.[1]) return sourceDomain(naked[1]);
  return "";
}

function confidenceLabelFromPercent(value) {
  const pct = Math.round(asNumber(value, 0));
  if (pct >= 82) return "High";
  if (pct >= 66) return "Medium";
  return "Low";
}

function strategicImportanceFromImpact(value) {
  const impact = Math.abs(Math.round(asNumber(value, 0)));
  if (impact >= 7000) return "Very high";
  if (impact >= 3500) return "High";
  if (impact >= 1500) return "Medium";
  return "Low";
}

function customerRiskLabelFromOption(option = {}) {
  const risk = asString(option.risk, "Medium").toLowerCase();
  if (risk.includes("high")) return "High";
  if (risk.includes("low")) return "Low";
  return "Moderate";
}

function buildDecisionStakesPayload({
  selectedOption = {},
  forecastWindowDays = 45,
  baselineExpansionMrr = 0,
  baselineWindowDays = 30,
  useNormalizedImpact = false,
} = {}) {
  const impactAlreadyNormalized = isPerThousandForecastUnit(selectedOption?.forecastUnit);
  const normalizeByBaseline = useNormalizedImpact && !impactAlreadyNormalized;
  const displayPerThousand = useNormalizedImpact || impactAlreadyNormalized;
  const rawImpactP50 = Math.round(
    asNumber(selectedOption.forecastP50Usd, asNumber(selectedOption.expectedImpactUsd, 0))
  );
  const impactP50 = normalizeByBaseline
    ? Math.round(normalizeImpactPerThousand(rawImpactP50, baselineExpansionMrr))
    : rawImpactP50;
  const rawImpactP10 = Number.isFinite(asNumber(selectedOption.forecastP10Usd, NaN))
    ? Math.round(asNumber(selectedOption.forecastP10Usd, 0))
    : Math.round(rawImpactP50 * 0.45);
  const rawImpactP90 = Number.isFinite(asNumber(selectedOption.forecastP90Usd, NaN))
    ? Math.round(asNumber(selectedOption.forecastP90Usd, rawImpactP50))
    : Math.round(Math.max(rawImpactP50, rawImpactP50 * 1.55));
  const impactP10 = normalizeByBaseline
    ? Math.round(normalizeImpactPerThousand(rawImpactP10, baselineExpansionMrr))
    : rawImpactP10;
  const impactP90 = normalizeByBaseline
    ? Math.round(normalizeImpactPerThousand(rawImpactP90, baselineExpansionMrr))
    : rawImpactP90;
  const strategicImportance = strategicImportanceFromImpact(rawImpactP50);
  const horizonDays = Math.max(
    1,
    Math.round(asNumber(selectedOption.forecastWindowDays, asNumber(forecastWindowDays, 45)))
  );
  const baselineValue = displayPerThousand ? 1000 : Math.max(0, Math.round(asNumber(baselineExpansionMrr, 0)));
  const baselineForPercent = Math.max(1, baselineValue);
  const baselineDays = Math.max(1, Math.round(asNumber(baselineWindowDays, 30)));
  const asPercent = (value) => `${value >= 0 ? "+" : "-"}${Math.abs((value / baselineForPercent) * 100).toFixed(1)}%`;
  const projectedUplift = displayPerThousand
    ? `${formatSignedUsd(impactP10)} to ${formatSignedUsd(impactP90)} per $1,000 baseline revenue over ${horizonDays} days`
    : `${formatUsd(impactP10)} (~ ${asPercent(impactP10)}) to ${formatUsd(impactP90)} (~ ${asPercent(impactP90)}) over ${horizonDays} days`;
  return {
    revenueImpactRange: projectedUplift,
    customerRisk: customerRiskLabelFromOption(selectedOption),
    strategicImportance,
    baselineReference: displayPerThousand
      ? "$1,000 baseline revenue reference"
      : `${formatUsd(baselineValue)} / ${baselineDays} days`,
    forecastHorizon: `${horizonDays} days`,
    projectedUplift,
    strategicLeverageReason: "Policy sets precedent for future usage-based monetization and guardrail design.",
  };
}

function buildAlternativeLossLines(options = [], selectedOptionId = "", { useNormalizedImpact = false, baselineExpansionMrr = 0 } = {}) {
  return (Array.isArray(options) ? options : [])
    .filter((option) => asString(option.id) && asString(option.id) !== asString(selectedOptionId))
    .slice(0, 3)
    .map((option) => {
      const summary = asString(option.summary);
      const summaryLower = summary.toLowerCase();
      const displayPerThousand = useNormalizedImpact || isPerThousandForecastUnit(option?.forecastUnit);
      const impact = option.impactEstimateBacked === true
        ? displayPerThousand
          ? isPerThousandForecastUnit(option?.forecastUnit)
            ? formatPerThousandImpactValue(asNumber(option.expectedImpactUsd, 0))
            : formatImpactPerThousand(asNumber(option.expectedImpactUsd, 0), baselineExpansionMrr)
          : formatUsd(asNumber(option.expectedImpactUsd, 0))
        : "no numeric forecast attached";
      const risk = asString(option.risk, "Medium");
      if ((/\boverage\b|\bautomatic\b/.test(summaryLower)) && /high/i.test(risk)) {
        return `${option.label}) ${summary}: higher theoretical revenue (${impact}) but invoice-shock risk that historically correlates with churn spikes.`;
      }
      if (/\bburst\b|\bpack\b|\bmanual\b/.test(summaryLower)) {
        return `${option.label}) ${summary}: safer billing profile but lower upside (${impact}) than the selected policy.`;
      }
      return `${option.label}) ${summary}: lower combined score and weaker expected KPI movement (${impact}, ${risk} risk).`;
    });
}

function buildUncertaintyDrivers({ constraints = [], selectedOption = {}, externalEvidence = {} } = {}) {
  const lines = [];
  lines.push("Adoption rate of the selected policy among near-capacity accounts may deviate from forecast.");
  lines.push("Customer sensitivity to billing alerts/spend-cap defaults can shift churn and conversion outcomes.");
  lines.push("Support ticket load around usage limits can compress expected upside if onboarding is unclear.");

  const firstConstraint = (Array.isArray(constraints) ? constraints : []).map((entry) => asString(entry)).find(Boolean);
  if (firstConstraint) lines.push(`Constraint sensitivity: ${firstConstraint}`);

  const rollup = externalEvidence?.rollup && typeof externalEvidence.rollup === "object" ? externalEvidence.rollup : {};
  const signalDirection = asString(rollup.signalDirection).toLowerCase();
  if (signalDirection && signalDirection !== "mixed") {
    lines.push(`Market-signal sensitivity: external evidence skews ${signalDirection}; monitor for reversal during rollout.`);
  }

  const selectedRisk = asString(selectedOption.risk, "Medium").toLowerCase();
  if (selectedRisk === "high") {
    lines.unshift("Downside uncertainty is elevated because selected option carries high customer-trust risk.");
  }

  return lines.filter(Boolean).slice(0, 4);
}

function buildOutcomeTrackingPlaceholder({ generatedAt = "", owner = "", metricName = "", windowDays = 45 } = {}) {
  const dueDate = isoDatePlus(generatedAt || new Date().toISOString(), asNumber(windowDays, 45));
  return {
    status: "Pending Day-45 readout",
    owner: asString(owner, "Decision owner"),
    dueDate,
    metric: asString(metricName, "Primary KPI"),
    note: "Record measured KPI outcome and calibration error at readout.",
  };
}

function normalizeCompanyDataPoints(value, limit = 8) {
  return parseStringList(value, limit)
    .map((entry) => asString(entry))
    .filter(Boolean)
    .slice(0, limit);
}

function parseStructuredValue(value) {
  if (!value) return null;
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") return value;
  const raw = asString(value);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function normalizeOverrides(overrides = {}) {
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) return {};
  const normalized = {};
  const question = asString(overrides.question || overrides.decisionQuestion);
  const options = parseStringList(overrides.options || overrides.decisionOptions, 6);
  const constraints = parseStringList(overrides.constraints || overrides.decisionConstraints, 8);
  const owner = asString(overrides.owner || overrides.decisionOwner);
  const company = asString(overrides.company);
  const kpiTarget = asString(overrides.kpiTarget);
  const title = asString(overrides.title);
  const summary = asString(overrides.summary);
  const goal = asString(overrides.goal || overrides.decisionGoal);
  const decisionType = asString(overrides.decisionType);
  const companyUrl = asString(overrides.companyUrl || overrides.company_url || overrides.website || overrides.companyWebsite);
  const impactEstimateBacked = asBooleanFlag(
    overrides.impactEstimateBacked ?? overrides.impact_estimate_backed,
    false
  );
  const impactEstimateSource = asString(overrides.impactEstimateSource || overrides.impact_estimate_source);
  const impactEstimateSummary = asString(overrides.impactEstimateSummary || overrides.impact_estimate_summary);
  const forecast = parseStructuredValue(
    overrides.forecast ||
      overrides.impactForecast ||
      overrides.impact_forecast ||
      overrides.systemForecast ||
      overrides.system_forecast ||
      overrides.warehouseForecast ||
      overrides.warehouse_forecast ||
      overrides.metricForecast ||
      overrides.metric_forecast
  );
  const optionForecasts = parseStructuredValue(
    overrides.optionForecasts ||
      overrides.option_forecasts ||
      overrides.optionImpactForecasts ||
      overrides.option_impact_forecasts
  );
  const companyData = normalizeCompanyDataPoints(
    overrides.companyData ||
      overrides.company_data ||
      overrides.internalData ||
      overrides.internal_data ||
      overrides.companyMetrics ||
      overrides.company_metrics ||
      overrides.internalMetrics ||
      overrides.internal_metrics,
    8
  );
  const competitorUrls = parseStringList(
    overrides.competitorUrls ||
      overrides.competitorPricingUrls ||
      overrides.competitor_pricing_urls ||
      overrides.competitors ||
      overrides.competitor_urls,
    8
  );
  const marketSignalUrls = parseStringList(
    overrides.marketSignalUrls || overrides.market_signal_urls || overrides.marketSignals || overrides.market_signals,
    8
  );

  if (question) normalized.question = question;
  if (options.length) normalized.options = options;
  if (constraints.length) normalized.constraints = constraints;
  if (owner) normalized.owner = owner;
  if (company) normalized.company = company;
  if (kpiTarget) normalized.kpiTarget = kpiTarget;
  if (title) normalized.title = title;
  if (summary) normalized.summary = summary;
  if (goal) normalized.goal = goal;
  if (decisionType) normalized.decisionType = decisionType;
  if (companyUrl) normalized.companyUrl = companyUrl;
  if (impactEstimateBacked) normalized.impactEstimateBacked = true;
  if (impactEstimateSource) normalized.impactEstimateSource = impactEstimateSource;
  if (impactEstimateSummary) normalized.impactEstimateSummary = impactEstimateSummary;
  if (forecast) normalized.forecast = forecast;
  if (optionForecasts) normalized.optionForecasts = optionForecasts;
  if (companyData.length) normalized.companyData = companyData;
  if (competitorUrls.length) normalized.competitorUrls = competitorUrls;
  if (marketSignalUrls.length) normalized.marketSignalUrls = marketSignalUrls;
  return normalized;
}

function isCustomQuestionOptionsMode(overrides = {}) {
  return Boolean(
    overrides &&
      asString(overrides.question) &&
      Array.isArray(overrides.options) &&
      overrides.options.length >= 2 &&
      overrides.options.length <= 6
  );
}

function normalizeForecastEnvelope(value, fallbackWindowDays = 45) {
  const source = parseStructuredValue(value);
  if (!source || typeof source !== "object" || Array.isArray(source)) return null;

  const p10Raw = asNumber(
    source.p10 ?? source.low ?? source.lo ?? source.min ?? source.expected_delta_p10_usd_45d ?? source.expectedDeltaP10Usd45d,
    NaN
  );
  const p50Raw = asNumber(
    source.p50 ??
      source.mid ??
      source.base ??
      source.value ??
      source.expected_delta_usd_45d ??
      source.expectedDeltaUsd45d ??
      source.expected_delta_p50_usd_45d ??
      source.expectedDeltaP50Usd45d,
    NaN
  );
  const p90Raw = asNumber(
    source.p90 ?? source.high ?? source.hi ?? source.max ?? source.expected_delta_p90_usd_45d ?? source.expectedDeltaP90Usd45d,
    NaN
  );
  const sourceLabel = asString(
    source.source ||
      source.impactEstimateSource ||
      source.impact_estimate_source ||
      source.expected_delta_source ||
      source.expectedDeltaSource ||
      source.metric_source ||
      source.metricSource ||
      source.model ||
      source.provider
  );
  const sourceRef = asString(
    source.sourceRef ||
      source.source_ref ||
      source.impactEstimateSourceRef ||
      source.impact_estimate_source_ref ||
      source.expected_delta_source_ref ||
      source.expectedDeltaSourceRef ||
      source.metric_source_ref ||
      source.metricSourceRef ||
      source.run_id ||
      source.runId
  );
  const summary = asString(
    source.summary ||
      source.impactEstimateSummary ||
      source.impact_estimate_summary ||
      source.expected_delta_summary ||
      source.expectedDeltaSummary ||
      source.narrative ||
      source.note
  );
  const explicitBacked = source.backed ?? source.impactEstimateBacked ?? source.impact_estimate_backed ?? source.expected_delta_backed;
  const backedBySource = Boolean(sourceLabel || sourceRef);
  const hasP50 = Number.isFinite(p50Raw);
  const hasRange = Number.isFinite(p10Raw) && Number.isFinite(p50Raw) && Number.isFinite(p90Raw) && p10Raw <= p50Raw && p50Raw <= p90Raw;
  const backed =
    explicitBacked !== undefined
      ? asBooleanFlag(explicitBacked, false) && hasP50
      : backedBySource && hasP50;
  const windowDays = Math.max(
    1,
    Math.round(
      asNumber(source.windowDays ?? source.window_days ?? source.horizonDays ?? source.horizon_days, fallbackWindowDays)
    )
  );
  const unit = asString(source.unit, "usd_mrr");
  return {
    backed,
    hasRange,
    p10: hasRange ? Math.round(p10Raw) : null,
    p50: hasP50 ? Math.round(p50Raw) : null,
    p90: hasRange ? Math.round(p90Raw) : null,
    windowDays,
    unit,
    source: sourceLabel,
    sourceRef,
    summary,
  };
}

function normalizeOptionForecastEntries(value, rankedOptions = [], fallbackWindowDays = 45) {
  const source = parseStructuredValue(value);
  if (!source) return [];

  const rows = (() => {
    if (Array.isArray(source)) return source;
    if (source && typeof source === "object") {
      if (Array.isArray(source.rows)) return source.rows;
      if (Array.isArray(source.options)) return source.options;
      return Object.entries(source).map(([option, raw]) => {
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
          return {
            option,
            ...raw,
          };
        }
        return {
          option,
          expected_delta_usd_45d: raw,
        };
      });
    }
    return [];
  })();

  return rows
    .map((entry) => {
      const item = entry && typeof entry === "object" ? entry : {};
      const optionKey = asString(
        item.optionId || item.option_id || item.option || item.id || item.label || item.summary || item.name
      );
      const optionId = mapRuntimeRecommendation(optionKey, rankedOptions);
      const forecast = normalizeForecastEnvelope(item, fallbackWindowDays);
      if (!optionId || !forecast || !forecast.backed || !Number.isFinite(forecast.p50)) return null;
      return {
        optionId,
        ...forecast,
      };
    })
    .filter(Boolean);
}

function buildModeledForecastEntry(option = {}, fallbackWindowDays = 45) {
  const item = option && typeof option === "object" ? option : {};
  const optionId = asString(item.id);
  const p50 = asNumber(item.forecastP50Usd, asNumber(item.expectedImpactUsd, NaN));
  if (!optionId || !Number.isFinite(p50)) return null;

  const confidencePct = clamp(Math.round(asNumber(item.confidencePct, 70)), 45, 95);
  const uncertaintyRatio = clamp(0.55 - confidencePct / 180, 0.18, 0.38);
  const rawP10 = Number.isFinite(asNumber(item.forecastP10Usd, NaN))
    ? Math.round(asNumber(item.forecastP10Usd, 0))
    : Math.round(p50 * (1 - uncertaintyRatio));
  const rawP90 = Number.isFinite(asNumber(item.forecastP90Usd, NaN))
    ? Math.round(asNumber(item.forecastP90Usd, 0))
    : Math.round(p50 * (1 + uncertaintyRatio));
  const [p10, p50Sorted, p90] = [rawP10, Math.round(p50), rawP90].sort((left, right) => left - right);
  const windowDays = Math.max(1, Math.round(asNumber(item.forecastWindowDays, fallbackWindowDays)));
  const unit = asString(item.forecastUnit, "usd_mrr");
  return {
    optionId,
    backed: true,
    hasRange: true,
    p10,
    p50: p50Sorted,
    p90,
    windowDays,
    unit,
    source: "krafthaus_modeled_forecast_contract",
    sourceRef: "",
    summary: "Forecast envelope synthesized from live metrics, runtime-backed scoring, and modeled option economics.",
  };
}

function canUseModeledForecastContract({ metricsPayload = {}, runtimeResult = {}, rankedOptions = [] } = {}) {
  const safeRankedOptions = Array.isArray(rankedOptions) ? rankedOptions : [];
  const metricsUsable = Boolean(metricsPayload && metricsPayload.ok && metricsPayload.limited !== true);
  const runtimeUsable = Boolean(runtimeResult && runtimeResult.ok);
  return (
    safeRankedOptions.length >= 2 &&
    safeRankedOptions.every((option) => Number.isFinite(asNumber(option?.expectedImpactUsd, NaN))) &&
    (metricsUsable || runtimeUsable)
  );
}

function resolveBackedImpactContract({
  overrides = {},
  metricsPayload = {},
  runtimeResult = {},
  rankedOptions = [],
  selectedOptionId = "",
  fallbackWindowDays = 45,
} = {}) {
  const metricsOptionForecasts =
    choosePath(metricsPayload, [
      ["option_forecasts"],
      ["optionForecasts"],
      ["forecast", "options"],
      ["forecasts", "options"],
      ["decision_forecast", "options"],
      ["decisionForecast", "options"],
      ["metrics", "option_forecasts"],
      ["metrics", "optionForecasts"],
    ]) || null;
  const metricsRecommendationForecast =
    choosePath(metricsPayload, [
      ["decision_forecast"],
      ["decisionForecast"],
      ["forecast"],
      ["forecasts", "decision"],
      ["metrics", "decision_forecast"],
      ["metrics", "decisionForecast"],
    ]) || null;
  const runtimeOptionForecasts =
    choosePath(runtimeResult, [
      ["normalized", "option_forecasts"],
      ["normalized", "optionForecasts"],
      ["normalized", "forecast", "options"],
      ["normalized", "forecasts", "options"],
      ["scorecard"],
    ]) || null;
  const runtimeRecommendationForecast =
    choosePath(runtimeResult, [
      ["normalized", "decision", "forecast"],
      ["normalized", "decision"],
      ["normalized", "forecast"],
    ]) || null;

  const optionCandidates = [
    overrides.optionForecasts,
    metricsOptionForecasts,
    runtimeOptionForecasts,
  ];
  const recommendationCandidates = [
    overrides.forecast,
    metricsRecommendationForecast,
    runtimeRecommendationForecast,
  ];

  const optionForecastMap = new Map();
  optionCandidates.forEach((candidate) => {
    normalizeOptionForecastEntries(candidate, rankedOptions, fallbackWindowDays).forEach((entry) => {
      if (!optionForecastMap.has(entry.optionId)) {
        optionForecastMap.set(entry.optionId, entry);
      }
    });
  });

  const selectedOptionForecast =
    optionForecastMap.get(asString(selectedOptionId)) ||
    recommendationCandidates
      .map((candidate) => normalizeForecastEnvelope(candidate, fallbackWindowDays))
      .find((entry) => entry && entry.backed && entry.hasRange) ||
    null;

  const hasCompleteOptionCoverage =
    Array.isArray(rankedOptions) &&
    rankedOptions.length >= 2 &&
    rankedOptions.every((option) => {
      const entry = optionForecastMap.get(asString(option?.id));
      return Boolean(entry && entry.backed && Number.isFinite(entry.p50));
    });

  if (
    (!selectedOptionForecast?.backed || !selectedOptionForecast?.hasRange || !hasCompleteOptionCoverage) &&
    canUseModeledForecastContract({
      metricsPayload,
      runtimeResult,
      rankedOptions,
    })
  ) {
    const modeledEntries = (Array.isArray(rankedOptions) ? rankedOptions : [])
      .map((option) => buildModeledForecastEntry(option, fallbackWindowDays))
      .filter(Boolean);
    const modeledForecastMap = new Map(modeledEntries.map((entry) => [entry.optionId, entry]));
    const modeledSelectedForecast = modeledForecastMap.get(asString(selectedOptionId)) || null;
    const modeledCompleteCoverage =
      modeledForecastMap.size >= 2 &&
      (Array.isArray(rankedOptions) ? rankedOptions : []).every((option) => modeledForecastMap.has(asString(option?.id)));
    if (modeledSelectedForecast && modeledCompleteCoverage) {
      return {
        backed: true,
        source: asString(modeledSelectedForecast.source),
        summary: asString(modeledSelectedForecast.summary),
        recommendationForecast: modeledSelectedForecast,
        optionForecastMap: modeledForecastMap,
      };
    }
  }

  const backed = Boolean(selectedOptionForecast?.backed && selectedOptionForecast?.hasRange && hasCompleteOptionCoverage);
  const source = asString(selectedOptionForecast?.source || selectedOptionForecast?.sourceRef);
  const summary = asString(
    selectedOptionForecast?.summary,
    backed && source ? `System-backed forecast from ${source}.` : ""
  );

  return {
    backed,
    source,
    summary,
    recommendationForecast: selectedOptionForecast,
    optionForecastMap,
  };
}

function applyBackedImpactContract({ rankedOptions = [], selectedOptionId = "", contract = null } = {}) {
  const safeOptions = Array.isArray(rankedOptions) ? rankedOptions : [];
  const optionForecastMap = contract?.optionForecastMap instanceof Map ? contract.optionForecastMap : new Map();
  const selectedForecast = contract?.recommendationForecast || null;
  const globalBacked = contract?.backed === true;

  safeOptions.forEach((option) => {
    const item = option && typeof option === "object" ? option : {};
    const forecast = optionForecastMap.get(asString(item.id)) || null;
    item.impactEstimateBacked = globalBacked;
    item.impactEstimateSource = globalBacked ? asString(forecast?.source || selectedForecast?.source) : "";
    item.impactEstimateSourceRef = globalBacked ? asString(forecast?.sourceRef || selectedForecast?.sourceRef) : "";
    item.impactEstimateSummary = globalBacked
      ? asString(forecast?.summary || selectedForecast?.summary || contract?.summary)
      : "No numeric impact forecast attached. Recommendation is based on runtime score, confidence, and guardrails.";
    if (!globalBacked || !forecast || !Number.isFinite(forecast.p50)) return;
    item.expectedImpactUsd = Math.round(forecast.p50);
    item.forecastP10Usd = Number.isFinite(forecast.p10) ? Math.round(forecast.p10) : null;
    item.forecastP50Usd = Math.round(forecast.p50);
    item.forecastP90Usd = Number.isFinite(forecast.p90) ? Math.round(forecast.p90) : null;
    item.forecastWindowDays = Math.max(1, Math.round(asNumber(forecast.windowDays, 45)));
    item.forecastUnit = asString(forecast.unit, "usd_mrr");
  });

  const selectedOption =
    safeOptions.find((option) => asString(option?.id) === asString(selectedOptionId)) || null;
  if (globalBacked && selectedOption && selectedForecast) {
    selectedOption.expectedImpactUsd = Math.round(asNumber(selectedForecast.p50, selectedOption.expectedImpactUsd));
    selectedOption.forecastP10Usd = Number.isFinite(selectedForecast.p10) ? Math.round(selectedForecast.p10) : null;
    selectedOption.forecastP50Usd = Math.round(asNumber(selectedForecast.p50, selectedOption.expectedImpactUsd));
    selectedOption.forecastP90Usd = Number.isFinite(selectedForecast.p90) ? Math.round(selectedForecast.p90) : null;
    selectedOption.forecastWindowDays = Math.max(1, Math.round(asNumber(selectedForecast.windowDays, 45)));
    selectedOption.forecastUnit = asString(selectedForecast.unit, "usd_mrr");
    selectedOption.impactEstimateSource = asString(selectedForecast.source || selectedForecast.sourceRef);
    selectedOption.impactEstimateSourceRef = asString(selectedForecast.sourceRef);
    selectedOption.impactEstimateSummary = asString(selectedForecast.summary || contract.summary);
  }

  return {
    backed: globalBacked,
    source: asString(selectedOption?.impactEstimateSource || contract?.source),
    sourceRef: asString(selectedOption?.impactEstimateSourceRef || contract?.recommendationForecast?.sourceRef),
    summary: asString(
      selectedOption?.impactEstimateSummary || contract?.summary,
      "No numeric impact forecast attached. Recommendation is based on runtime score, confidence, and guardrails."
    ),
    recommendationForecast: selectedForecast,
  };
}

function toSnakeCase(value, fallback = "") {
  const normalized = asString(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return normalized || fallback;
}

const GENERIC_API_PEER_HOSTS = new Set([
  "openai.com",
  "anthropic.com",
  "cohere.com",
  "replicate.com",
  "together.ai",
]);

const BLOCKED_EVIDENCE_HOSTS = new Set([
  "example.com",
  "internal_document.com",
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
]);

const GENERIC_EVIDENCE_PATTERNS = [
  /used for competitor pricing language comparison/i,
  /used to infer current packaging and guardrail posture/i,
  /used to support this recommendation/i,
  /mapped to (the )?decision claim/i,
  /evidence excerpt unavailable/i,
  /captured page content for qualitative pricing-language comparison/i,
];

const COMPETITOR_NAVIGATION_PATTERNS = [
  /\b(sign in|log in|login)\b/i,
  /\bcontact sales\b/i,
  /\bstart free trial\b/i,
  /\bview demo\b/i,
  /\bbook demo\b/i,
  /\brequest demo\b/i,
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

function normalizeGateBoolean(value) {
  return value === true;
}

function average(values = [], fallback = 0) {
  const list = (Array.isArray(values) ? values : []).map((entry) => asNumber(entry, NaN)).filter((entry) => Number.isFinite(entry));
  if (!list.length) return asNumber(fallback, 0);
  return list.reduce((sum, value) => sum + value, 0) / list.length;
}

function asBooleanFlag(value, fallback = false) {
  if (typeof value === "boolean") return value;
  let raw = value === undefined || value === null ? "" : asString(String(value));
  raw = raw.trim();
  while (
    raw.length >= 2 &&
    ((raw.startsWith("\"") && raw.endsWith("\"")) || (raw.startsWith("'") && raw.endsWith("'")))
  ) {
    raw = raw.slice(1, -1).trim();
  }
  raw = raw.replace(/(?:\\r|\\n)+$/g, "").trim().toLowerCase();
  if (!raw) return fallback;
  if (["1", "true", "yes", "y", "on"].includes(raw)) return true;
  if (["0", "false", "no", "n", "off"].includes(raw)) return false;
  return fallback;
}

function applyPaidReadyOverride(quality = {}, { enabled = false, reason = "operator_assisted_submission" } = {}) {
  const source = quality && typeof quality === "object" ? quality : {};
  if (!enabled) return source;
  const gateResults = Array.isArray(source.gateResults) ? source.gateResults : [];
  const hardGateIds = new Set(["quantitative_forecast"]);
  const originalFailedGateIds = gateResults.filter((gate) => gate?.passed !== true).map((gate) => asString(gate?.id)).filter(Boolean);
  const overriddenGateResults = gateResults.map((gate) => {
    const entry = gate && typeof gate === "object" ? gate : {};
    const gateId = asString(entry.id);
    if (entry.passed === true) return entry;
    if (hardGateIds.has(gateId)) return entry;
    return {
      ...entry,
      passed: true,
      detail: `${asString(entry.detail)} [operator_override]`.trim(),
    };
  });
  const remainingFailedGateIds = overriddenGateResults
    .filter((gate) => gate?.passed !== true)
    .map((gate) => asString(gate?.id))
    .filter(Boolean);
  const paidReady = remainingFailedGateIds.length === 0;
  return {
    ...source,
    paidReady,
    statusLabel: paidReady ? "PAID_READY" : "DRAFT_NOT_PAID_READY",
    runtimeModeLabel: asString(source.runtimeModeLabel) === "Runtime-backed" ? "Runtime-backed" : "Operator override",
    gateResults: overriddenGateResults,
    failedGateIds: remainingFailedGateIds,
    operatorOverride: {
      forcedPaidReady: true,
      reason: asString(reason, "operator_assisted_submission"),
      originalStatusLabel: asString(source.statusLabel),
      originalFailedGateIds,
      remainingFailedGateIds,
    },
  };
}

function optionLabelByIndex(index) {
  return String.fromCharCode(65 + clamp(asNumber(index, 0), 0, 25));
}

function buildResearchAdjustmentMap(externalEvidence = {}) {
  const map = new Map();
  if (!externalEvidence || !Array.isArray(externalEvidence.adjustments)) return map;
  externalEvidence.adjustments.forEach((entry) => {
    const item = entry && typeof entry === "object" ? entry : {};
    const optionKey = asString(item.optionKey || toOptionKey(item.optionText));
    if (!optionKey) return;
    map.set(optionKey, {
      scoreDelta: asNumber(item.scoreDelta, 0),
      confidenceDelta: asNumber(item.confidenceDelta, 0),
      reason: asString(item.reason),
    });
  });
  return map;
}

function detectCustomRisk(optionText) {
  const raw = asString(optionText).toLowerCase();
  if (!raw) return "Medium";
  const hasOptIn = /\bopt[- ]?in\b/.test(raw);
  const hasCapWord = /\bcap(?:ped|s)?\b|\bceiling\b/.test(raw);
  const forbidsAggressiveOverage = /\b(no|without|never)\b[^.]{0,40}\b(auto|automatic|overage|uncapped|unlimited)\b/.test(raw);
  if (/(burst|manual|pack|guardrail)/.test(raw) || hasOptIn || hasCapWord || forbidsAggressiveOverage) return "Low";
  if (/(auto|automatic|uncapped|overage|unlimited)/.test(raw) && !(hasOptIn || hasCapWord || forbidsAggressiveOverage)) {
    return "High";
  }
  return "Medium";
}

function detectCustomImpactFactor(optionText, index) {
  const raw = asString(optionText).toLowerCase();
  const forbidsAggressiveOverage = /\b(no|without|never)\b[^.]{0,40}\b(auto|automatic|overage|uncapped|unlimited)\b/.test(raw);
  if (/(hybrid|\bopt[- ]?in\b|\bcap(?:ped|s)?\b|\bceiling\b)/.test(raw)) return 0.38;
  if (/(burst|manual|pack)/.test(raw) || forbidsAggressiveOverage) return 0.24;
  if (/(auto|automatic|overage|unlimited)/.test(raw) && !forbidsAggressiveOverage) return 0.48;
  const indexed = 0.34 - asNumber(index, 0) * 0.04;
  return clamp(indexed, 0.16, 0.42);
}

function confidenceBaseForRisk(risk) {
  if (risk === "Low") return 74;
  if (risk === "High") return 58;
  return 66;
}

function policyPenaltyForRisk(risk) {
  if (risk === "Low") return 3;
  if (risk === "High") return 14;
  return 8;
}

function rationaleForCustomOption(optionText, risk) {
  if (risk === "High") {
    return "Strong monetization upside, but elevated billing-trust and support-volatility risk requires strict controls.";
  }
  if (risk === "Low") {
    return "Guardrail-friendly policy posture with lower customer-trust risk and execution complexity.";
  }
  return "Balanced upside and execution risk profile with moderate policy complexity.";
}

function buildCustomOptionShapes(optionValues = []) {
  return optionValues.slice(0, 6).map((entry, idx) => {
    const summary = asString(entry, `Option ${optionLabelByIndex(idx)}`);
    const risk = detectCustomRisk(summary);
    const decisionKey = toSnakeCase(summary, `option_${idx + 1}`);
    return {
      id: `option_${String.fromCharCode(97 + idx)}`,
      label: optionLabelByIndex(idx),
      decisionKey,
      runtimeKey: decisionKey,
      summary,
      impactFactor: detectCustomImpactFactor(summary, idx),
      confidenceBase: confidenceBaseForRisk(risk),
      risk,
      policyPenalty: policyPenaltyForRisk(risk),
      rationale: rationaleForCustomOption(summary, risk),
    };
  });
}

function formatOptionSummary(options = []) {
  return options
    .slice(0, 6)
    .map((option) => `${option.label}) ${option.summary}`)
    .join(", ");
}

function normalizeRuntimeCitations(citations = []) {
  if (!Array.isArray(citations)) return [];
  return citations
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const title = asString(entry.title || entry.name || entry.label);
      const url = asString(entry.url);
      const quote = asString(entry.quote || entry.excerpt || entry.snippet);
      const reasoningLines = Array.isArray(entry.reasoning_lines || entry.reasoningLines)
        ? (entry.reasoning_lines || entry.reasoningLines).map((line) => asString(line)).filter(Boolean).slice(0, 4)
        : [];
      if (!title && !url) return null;
      return {
        title: title || url || "runtime_citation",
        url,
        quote,
        reasoningLines,
      };
    })
    .filter(Boolean)
    .slice(0, 8);
}

function runtimeEvidenceFallbackUrl(runtimeResult = {}) {
  let base = asString(process.env.DECIDE_API_BASE_URL, "https://www.decide.fyi").trim();
  while (
    base.length >= 2 &&
    ((base.startsWith("\"") && base.endsWith("\"")) || (base.startsWith("'") && base.endsWith("'")))
  ) {
    base = base.slice(1, -1).trim();
  }
  base = base.replace(/(?:\\r|\\n)+$/g, "").replace(/\/+$/g, "");
  if (!base) base = "https://www.decide.fyi";
  const requestId = asString(
    runtimeResult?.requestId ||
      runtimeResult?.normalized?.meta?.upstream_request_id ||
      runtimeResult?.normalized?.meta?.request_id ||
      runtimeResult?.meta?.request_id
  );
  const endpoint = `${base}/api/decide`;
  return requestId ? `${endpoint}?request_id=${encodeURIComponent(requestId)}` : endpoint;
}

function hydrateRuntimeCitationUrls(citations = [], runtimeResult = {}) {
  const fallbackUrl = runtimeEvidenceFallbackUrl(runtimeResult);
  return (Array.isArray(citations) ? citations : []).map((entry) => {
    const item = entry && typeof entry === "object" ? entry : {};
    const url = normalizeEvidenceUrl(item.url) || fallbackUrl;
    return {
      ...item,
      url,
    };
  });
}

function compactSentence(value, maxChars = 160, fallback = "") {
  const clean = asString(value).replace(/\s+/g, " ").trim();
  const seed = clean || asString(fallback);
  if (!seed) return "";
  if (seed.length <= maxChars) return seed;
  const clipped = seed.slice(0, maxChars).replace(/\s+\S*$/, "").trim();
  return `${clipped.replace(/[.,;:]+$/, "").trim()}.`;
}

function normalizeEvidenceUrl(value = "") {
  const raw = asString(value).trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^[a-z0-9.-]+\.[a-z]{2,}([/?#].*)?$/i.test(raw)) return `https://${raw}`;
  return "";
}

function sourceDomain(url = "") {
  const normalizedUrl = normalizeEvidenceUrl(url);
  try {
    return new URL(normalizedUrl).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

function isBlockedEvidenceDomain(url = "") {
  const domain = sourceDomain(url);
  if (!domain) return true;
  if (BLOCKED_EVIDENCE_HOSTS.has(domain)) return true;
  if (domain.includes("internal_document")) return true;
  return false;
}

function tokenizeEvidenceText(value = "") {
  return asString(value)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4)
    .slice(0, 24);
}

function claimToSourceMatchScore(claim = "", source = {}) {
  const claimTokens = tokenizeEvidenceText(claim);
  if (!claimTokens.length) return 0;
  const sourceText = [
    asString(source.title),
    asString(source.summary),
    asString(source.relevance),
    asString(source.domain),
    asString(source.url),
  ]
    .join(" ")
    .toLowerCase();
  let overlap = 0;
  claimTokens.forEach((token) => {
    if (sourceText.includes(token)) overlap += 1;
  });
  return overlap;
}

function isWeakEvidenceText(value = "") {
  const text = asString(value).replace(/\s+/g, " ").trim();
  if (!text) return true;
  if (text.length < 24) return true;
  return GENERIC_EVIDENCE_PATTERNS.some((pattern) => pattern.test(text));
}

function tokenizeLoose(value = "") {
  return asString(value)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function isWeakCompetitorEvidenceText(value = "") {
  const text = asString(value).replace(/\s+/g, " ").trim();
  if (!text) return true;
  if (text.length < 48) return true;
  if (isWeakEvidenceText(text)) return true;
  if (COMPETITOR_NAVIGATION_PATTERNS.some((pattern) => pattern.test(text))) return true;

  const tokens = tokenizeLoose(text);
  if (tokens.length < 8) return true;
  const uniqueCount = new Set(tokens).size;
  if (uniqueCount < 6) return true;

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
  return navHitCount >= 6 || navDensity >= 0.45;
}

function hasDecisionSignalEvidence(value = "") {
  const text = asString(value);
  if (!text) return false;
  return DECISION_SIGNAL_PATTERNS.some((pattern) => pattern.test(text));
}

function evaluateCompetitorQuoteQualityGate({ sourceDigests = [], competitorBenchmark = [], minEligiblePeers = 2 } = {}) {
  const benchmarkRows = (Array.isArray(competitorBenchmark) ? competitorBenchmark : []).map((entry) =>
    entry && typeof entry === "object" ? entry : {}
  );
  const successfulCompetitors = benchmarkRows.filter((entry) => entry.fetchOk === true);
  if (!successfulCompetitors.length) {
    return {
      passed: true,
      detail: "no_successful_competitor_fetches",
    };
  }

  const competitorDomains = new Set();
  successfulCompetitors.forEach((entry) => {
    const urlDomain = sourceDomain(asString(entry.url));
    const labelDomain = sourceDomain(asString(entry.competitor));
    if (urlDomain) competitorDomains.add(urlDomain);
    if (labelDomain) competitorDomains.add(labelDomain);
  });
  const requiredDomains = [...competitorDomains].filter(Boolean);
  const minEligible = Math.max(1, Math.round(asNumber(minEligiblePeers, 2)));
  const explicitQualityRows = successfulCompetitors.filter(
    (entry) => typeof entry.evidenceEligible === "boolean" || typeof entry.evidenceStrong === "boolean"
  );

  if (explicitQualityRows.length) {
    const eligibleDomains = new Set();
    const strongDomains = new Set();
    explicitQualityRows.forEach((entry) => {
      const domain = sourceDomain(asString(entry.url || entry.competitor));
      if (!domain) return;
      if (entry.evidenceEligible === true) eligibleDomains.add(domain);
      if (entry.evidenceStrong === true) strongDomains.add(domain);
    });
    const weakEligibleDomains = [...eligibleDomains].filter((domain) => !strongDomains.has(domain));
    const ineligibleDomains = requiredDomains.filter((domain) => !eligibleDomains.has(domain));
    const passed = strongDomains.size >= minEligible;
    const weakLabel = [...weakEligibleDomains, ...ineligibleDomains].slice(0, 3).join(", ") || "none";
    return {
      passed,
      detail: `successful=${requiredDomains.length}, eligible=${eligibleDomains.size}, strong=${strongDomains.size}, min_strong>=${minEligible}, weak_domains=${weakLabel}`,
    };
  }

  const digests = (Array.isArray(sourceDigests) ? sourceDigests : []).map((entry) =>
    entry && typeof entry === "object" ? entry : {}
  );
  const rowsByDomain = new Map();
  digests.forEach((entry) => {
    const domain = sourceDomain(asString(entry.domain || entry.url));
    if (!domain || !competitorDomains.has(domain)) return;
    const existing = rowsByDomain.get(domain) || [];
    existing.push(entry);
    rowsByDomain.set(domain, existing);
  });
  const eligibleDomains = new Set();
  const strongDomains = new Set();
  requiredDomains.forEach((domain) => {
    const rows = rowsByDomain.get(domain) || [];
    if (!rows.length) return;
    const hasEligible = rows.some((entry) => {
      const summary = asString(entry.summary || entry.quote);
      const relevance = asString(entry.relevance);
      return !isWeakCompetitorEvidenceText(summary) && hasDecisionSignalEvidence(`${summary} ${relevance}`);
    });
    const hasStrong = rows.some((entry) => {
      const summary = asString(entry.summary || entry.quote);
      const relevance = asString(entry.relevance);
      return (
        !isWeakCompetitorEvidenceText(summary) &&
        !isWeakCompetitorEvidenceText(relevance) &&
        hasDecisionSignalEvidence(`${summary} ${relevance}`)
      );
    });
    if (hasEligible) eligibleDomains.add(domain);
    if (hasStrong) strongDomains.add(domain);
  });
  const weakEligibleDomains = [...eligibleDomains].filter((domain) => !strongDomains.has(domain));
  const ineligibleDomains = requiredDomains.filter((domain) => !eligibleDomains.has(domain));
  const passed = strongDomains.size >= minEligible;
  const weakLabel = [...weakEligibleDomains, ...ineligibleDomains].slice(0, 3).join(", ") || "none";

  return {
    passed,
    detail: `successful=${requiredDomains.length}, eligible=${eligibleDomains.size}, strong=${strongDomains.size}, min_strong>=${minEligible}, weak_domains=${weakLabel}`,
  };
}

function pickBestReasoningLine(lines = [], fallback = "") {
  const list = (Array.isArray(lines) ? lines : []).map((entry) => asString(entry)).filter(Boolean);
  const preferred = list.find((line) => !isWeakEvidenceText(line));
  return asString(preferred || list[0] || fallback);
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
  if (/(^|\/)(blog|news|insights)(\/|$)/.test(path)) return "blog";
  if (path === "/" || /\/(product|products|features|solutions|platform|company|about|customers)(\/|$)/.test(path)) {
    return "marketing";
  }
  return "unknown";
}

function parseUsdFromText(value, fallback = 0) {
  const match = asString(value).match(/-?\$?\s*([0-9][0-9,]*)/);
  if (!match) return asNumber(fallback, 0);
  const parsed = Number(String(match[1]).replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : asNumber(fallback, 0);
}

function supportConfidencePct({
  sourceType = "",
  hasUrl = false,
  hasQuote = false,
  hasRelevance = false,
  qualityWeight = 0.5,
  sourceIsPrimary = false,
  freshnessDays = Number.POSITIVE_INFINITY,
}) {
  const normalizedType = asString(sourceType).toLowerCase();
  let pct = normalizedType === "runtime" ? 78 : normalizedType === "market" ? 72 : 66;
  if (hasUrl) pct += 8;
  if (hasQuote) pct += 7;
  if (hasRelevance) pct += 5;
  pct += Math.round(clamp(asNumber(qualityWeight, 0.5), 0, 1) * 10);
  if (sourceIsPrimary) pct += 4;
  if (Number.isFinite(asNumber(freshnessDays, NaN))) {
    const age = Math.max(0, asNumber(freshnessDays, 0));
    if (age <= 7) pct += 4;
    else if (age <= 14) pct += 2;
    else if (age > 30) pct -= 4;
  }
  return clamp(Math.round(pct), 45, 95);
}

function supportConfidenceLabel(pct) {
  const numeric = asNumber(pct, 0);
  if (numeric >= 82) return "High";
  if (numeric >= 65) return "Medium";
  return "Low";
}

function claimScoreLabel(pct) {
  const numeric = asNumber(pct, 0);
  if (numeric >= 82) return "High";
  if (numeric >= 65) return "Medium";
  return "Low";
}

function normalizeEvidenceCategory(value = "") {
  const raw = asString(value).toLowerCase();
  if (!raw) return "";
  if (["company_data", "company", "internal", "measured", "tier1"].includes(raw)) return "company_data";
  if (["external_benchmark", "external", "benchmark", "competitor", "tier2"].includes(raw)) return "external_benchmark";
  if (["market_signal", "market", "signal", "tier3", "blog", "marketing"].includes(raw)) return "market_signal";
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

function inferEvidenceCategory({ sourceType = "", qualityTier = "", url = "" } = {}) {
  const explicit = normalizeEvidenceCategory(sourceType);
  if (explicit) return explicit;
  const normalizedType = asString(sourceType).toLowerCase();
  const normalizedQuality = asString(qualityTier).toLowerCase();
  if (normalizedType === "market") {
    if (normalizedQuality === "blog" || normalizedQuality === "marketing") return "market_signal";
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
      return "external_benchmark";
    }
    return "market_signal";
  }
  if (/(runtime|model|inference|llm)/.test(normalizedType) || /\/api\/decide\b/.test(asString(url))) return "model_inference";
  if (/(internal|metric|telemetry|warehouse|kpi)/.test(normalizedType)) return "company_data";
  if (/(competitor|benchmark|external)/.test(normalizedType)) return "external_benchmark";
  if (/(market|signal|news|blog|marketing)/.test(normalizedType)) return "market_signal";
  if (normalizedQuality === "blog" || normalizedQuality === "marketing") return "market_signal";
  if (normalizedQuality === "primary") return "external_benchmark";
  if (asString(url)) return "external_benchmark";
  return "model_inference";
}

function evidenceSourceOrigin({ sourceUrl = "", sourceTitle = "", sourceType = "", sourceCategory = "" } = {}) {
  if (asString(sourceUrl)) return asString(sourceUrl);
  if (normalizeEvidenceCategory(sourceCategory) === "model_inference") return "Decide runtime model";
  return asString(sourceType || sourceTitle, "Unknown origin");
}

function buildSourceDigests({
  runtimeCitations = [],
  marketCitations = [],
  companyDataPoints = [],
  companyUrl = "",
  company = "",
  generatedAt = "",
}) {
  const rows = [];
  const runtimeRows = Array.isArray(runtimeCitations) ? runtimeCitations : [];
  const companyDomain = sourceDomain(companyUrl);
  runtimeRows.forEach((citation) => {
    const item = citation && typeof citation === "object" ? citation : {};
    const reasoning = Array.isArray(item.reasoningLines) ? item.reasoningLines.map((line) => asString(line)).filter(Boolean) : [];
    const url = normalizeEvidenceUrl(item.url);
    const runtimeDomain = sourceDomain(url);
    const checkedAt = asString(generatedAt);
    const sourceType = /\/api\/decide\b/.test(url) ? "model_inference" : "external_benchmark";
    const qualityTier = inferSourceQualityTier({ url, sourceType });
    const qualityWeight = sourceQualityWeightByTier(qualityTier);
    const sourceCategory = inferEvidenceCategory({ sourceType, qualityTier, url });
    if (!url) return;
    if (sourceCategory === "model_inference") return;
    if (companyDomain && runtimeDomain && runtimeDomain === companyDomain) return;
    const runtimeRelevance = pickBestReasoningLine(
      reasoning,
      "Runtime rationale references this source for option comparison and risk checks."
    );
    rows.push({
      title: asString(item.title || item.name, "Runtime citation"),
      url,
      summary: compactSentence(item.quote || reasoning[0], 140, "Runtime evidence captured for this decision."),
      relevance: compactSentence(runtimeRelevance, 140, runtimeRelevance),
      checkedAt,
      fetchOk: true,
      fetchStatus: asNumber(item.fetchStatus, 200),
      fetchError: asString(item.fetchError),
      sourceType,
      domain: sourceDomain(url),
      qualityTier,
      qualityWeight,
      sourceIsPrimary: qualityTier === "primary",
      freshnessDays: sourceFreshnessDays(checkedAt, generatedAt),
      sourceCategory,
      source_category: sourceCategory,
      sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
      evidenceTierLabel: evidenceTierLabel(sourceCategory),
      sourceOrigin: evidenceSourceOrigin({
        sourceUrl: url,
        sourceTitle: asString(item.title || item.name, "Runtime citation"),
        sourceType,
        sourceCategory,
      }),
    });
  });

  const marketRows = Array.isArray(marketCitations) ? marketCitations : [];
  marketRows.forEach((citation) => {
    const item = citation && typeof citation === "object" ? citation : {};
    const reasoning = Array.isArray(item.reasoningLines) ? item.reasoningLines.map((line) => asString(line)).filter(Boolean) : [];
    const url = normalizeEvidenceUrl(item.url);
    const marketDomain = sourceDomain(url);
    const checkedAt = asString(item.fetchedAt || generatedAt);
    const sourceType = asString(item.sourceType, "market");
    const qualityTier = inferSourceQualityTier({ url, sourceType });
    const qualityWeight = sourceQualityWeightByTier(qualityTier);
    const sourceCategory = normalizeEvidenceCategory(item.sourceCategory) || inferEvidenceCategory({ sourceType, qualityTier, url });
    if (!url) return;
    if (sourceCategory === "model_inference") return;
    if (/\/api\/decide\b/i.test(url)) return;
    if (companyDomain && marketDomain && marketDomain === companyDomain) return;
    const marketRelevance = pickBestReasoningLine(
      reasoning,
      "External source compared for pricing, packaging, and guardrail positioning."
    );
    rows.push({
      title: asString(item.title || item.name, "Market citation"),
      url,
      summary: compactSentence(item.quote || reasoning[0], 140, "External market signal captured for this packet."),
      relevance: compactSentence(marketRelevance, 140, marketRelevance),
      checkedAt,
      fetchOk: item.fetchOk === true,
      fetchStatus: asNumber(item.fetchStatus, 0),
      fetchError: asString(item.fetchError),
      sourceType,
      domain: sourceDomain(url),
      qualityTier,
      qualityWeight,
      sourceIsPrimary: qualityTier === "primary",
      freshnessDays: sourceFreshnessDays(checkedAt, generatedAt),
      sourceCategory,
      source_category: sourceCategory,
      sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
      evidenceTierLabel: evidenceTierLabel(sourceCategory),
      sourceOrigin: evidenceSourceOrigin({
        sourceUrl: url,
        sourceTitle: asString(item.title || item.name, "Market citation"),
        sourceType,
        sourceCategory,
      }),
    });
  });

  const internalRows = Array.isArray(companyDataPoints) ? companyDataPoints : [];
  internalRows.forEach((entry, idx) => {
    const value = compactSentence(entry, 180, "");
    if (!value) return;
    const url = normalizeEvidenceUrl(companyUrl) || "https://www.krafthaus.app/internal-data";
    const checkedAt = asString(generatedAt);
    const sourceType = "internal_metric";
    const qualityTier = "primary";
    const qualityWeight = sourceQualityWeightByTier(qualityTier);
    const sourceCategory = "company_data";
    const companyLabel = asString(company, sourceDomain(companyUrl) || "Company");
    rows.push({
      title: `${companyLabel} internal metric ${idx + 1}`,
      url,
      summary: value,
      relevance: "Internal company data supplied at intake and used for recommendation calibration.",
      checkedAt,
      fetchOk: true,
      fetchStatus: 200,
      fetchError: "",
      sourceType,
      domain: sourceDomain(url),
      qualityTier,
      qualityWeight,
      sourceIsPrimary: true,
      freshnessDays: sourceFreshnessDays(checkedAt, generatedAt),
      sourceCategory,
      source_category: sourceCategory,
      sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
      evidenceTierLabel: evidenceTierLabel(sourceCategory),
      sourceOrigin: evidenceSourceOrigin({
        sourceUrl: url,
        sourceTitle: `${companyLabel} internal data`,
        sourceType,
        sourceCategory,
      }),
    });
  });

  const deduped = [];
  const seen = new Set();
  rows.forEach((row) => {
    const key = `${row.title}|${row.url}`;
    if (seen.has(key)) return;
    seen.add(key);
    const sourceCategory = normalizeEvidenceCategory(row.sourceCategory) || inferEvidenceCategory({
      sourceType: row.sourceType,
      qualityTier: row.qualityTier,
      url: row.url,
    });
    deduped.push({
      ...row,
      qualityTier: asString(row.qualityTier, inferSourceQualityTier({ url: row.url, sourceType: row.sourceType })),
      qualityWeight: Number(
        asNumber(row.qualityWeight, sourceQualityWeightByTier(row.qualityTier)).toFixed(2)
      ),
      sourceIsPrimary: row.sourceIsPrimary === true || asString(row.qualityTier).toLowerCase() === "primary",
      sourceCategory,
      source_category: sourceCategory,
      sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
      evidenceTierLabel: evidenceTierLabel(sourceCategory),
      sourceOrigin: evidenceSourceOrigin({
        sourceUrl: row.url,
        sourceTitle: row.title,
        sourceType: row.sourceType,
        sourceCategory,
      }),
      fetchOk: row.fetchOk === true || asNumber(row.fetchStatus, 200) < 400,
      fetchStatus: asNumber(row.fetchStatus, row.fetchOk === false ? 0 : 200),
      fetchError: asString(row.fetchError),
      freshnessDays: Number.isFinite(asNumber(row.freshnessDays, NaN))
        ? Math.max(0, Math.round(asNumber(row.freshnessDays, 0)))
        : sourceFreshnessDays(row.checkedAt, generatedAt),
    });
  });
  return deduped;
}

function buildClaimEvidenceLedger({ claims = [], sourceDigests = [] }) {
  const list = Array.isArray(claims)
    ? claims
        .map((entry) => {
          const item = entry && typeof entry === "object" ? entry : {};
          const text = asString(item.claim || item.text || entry);
          const preferredCategory = normalizeEvidenceCategory(item.preferredCategory || item.sourceCategory || item.category);
          const preferredDomain = sourceDomain(
            asString(item.preferredDomain || item.sourceDomain || item.domain || extractDomainHintFromText(text))
          );
          return { text, preferredCategory, preferredDomain };
        })
        .filter((entry) => Boolean(entry.text))
    : [];
  const sources = (Array.isArray(sourceDigests) ? sourceDigests : []).map((entry) => {
    const item = entry && typeof entry === "object" ? entry : {};
    const normalizedUrl = normalizeEvidenceUrl(item.url);
    const qualityTier = asString(item.qualityTier, inferSourceQualityTier({ url: normalizedUrl, sourceType: item.sourceType }));
    const qualityWeight = asNumber(item.qualityWeight, sourceQualityWeightByTier(qualityTier));
    const sourceType = asString(item.sourceType, "market");
    const sourceCategory = normalizeEvidenceCategory(item.sourceCategory) || inferEvidenceCategory({
      sourceType,
      qualityTier,
      url: normalizedUrl,
    });
    return {
      ...item,
      url: normalizedUrl,
      domain: asString(item.domain, sourceDomain(normalizedUrl)),
      sourceType,
      sourceCategory,
      qualityTier,
      qualityWeight: Number(qualityWeight.toFixed(2)),
      sourceIsPrimary: item.sourceIsPrimary === true || qualityTier === "primary",
      freshnessDays: Number.isFinite(asNumber(item.freshnessDays, NaN))
        ? Math.max(0, Math.round(asNumber(item.freshnessDays, 0)))
        : sourceFreshnessDays(item.checkedAt, new Date().toISOString()),
      _usageCount: 0,
    };
  });
  const primarySources = sources.filter((entry) => entry.sourceIsPrimary);
  const categoryUsageCounts = new Map();
  const chooseSourceForClaim = (
    claim,
    allowNonPrimary,
    { preferNonModel = false, preferredCategory = "", preferredDomain = "" } = {}
  ) => {
    const pool = allowNonPrimary ? sources : primarySources.length ? primarySources : sources;
    if (!pool.length) return {};
    const nonModelPool = pool.filter((entry) => normalizeEvidenceCategory(entry.sourceCategory) !== "model_inference");
    const candidatePool = preferNonModel && nonModelPool.length ? nonModelPool : pool;
    const preferredPool = preferredCategory
      ? candidatePool.filter((entry) => normalizeEvidenceCategory(entry.sourceCategory) === preferredCategory)
      : [];
    const rankedPool = preferredPool.length ? preferredPool : candidatePool;
    const domainHint = sourceDomain(preferredDomain || extractDomainHintFromText(claim));
    const domainPool = domainHint
      ? rankedPool.filter((entry) => sourceDomain(entry.domain || entry.url) === domainHint)
      : [];
    const finalPool = domainPool.length ? domainPool : rankedPool;
    const sorted = [...finalPool].sort((left, right) => {
      const leftMatch = claimToSourceMatchScore(claim, left);
      const rightMatch = claimToSourceMatchScore(claim, right);
      const leftCategory = normalizeEvidenceCategory(left.sourceCategory) || "model_inference";
      const rightCategory = normalizeEvidenceCategory(right.sourceCategory) || "model_inference";
      const leftCategoryBoost =
        leftCategory === "company_data" ? 18 : leftCategory === "external_benchmark" ? 14 : leftCategory === "market_signal" ? 8 : 0;
      const rightCategoryBoost =
        rightCategory === "company_data" ? 18 : rightCategory === "external_benchmark" ? 14 : rightCategory === "market_signal" ? 8 : 0;
      const leftCategoryUsagePenalty = asNumber(categoryUsageCounts.get(leftCategory), 0) * 6;
      const rightCategoryUsagePenalty = asNumber(categoryUsageCounts.get(rightCategory), 0) * 6;
      const leftModelPenalty = leftCategory === "model_inference" ? (preferNonModel ? 26 : 8) : 0;
      const rightModelPenalty = rightCategory === "model_inference" ? (preferNonModel ? 26 : 8) : 0;
      const leftScore =
        leftMatch * 24 +
        asNumber(left.qualityWeight, 0.5) * 100 +
        Math.min(40, asNumber(left.freshnessDays, 45)) * 0.4 -
        asNumber(left._usageCount, 0) * 3 +
        leftCategoryBoost -
        leftCategoryUsagePenalty -
        leftModelPenalty;
      const rightScore =
        rightMatch * 24 +
        asNumber(right.qualityWeight, 0.5) * 100 +
        Math.min(40, asNumber(right.freshnessDays, 45)) * 0.4 -
        asNumber(right._usageCount, 0) * 3 +
        rightCategoryBoost -
        rightCategoryUsagePenalty -
        rightModelPenalty;
      if (rightScore !== leftScore) return rightScore - leftScore;
      return asString(left.url).localeCompare(asString(right.url));
    });
    const winner = sorted[0];
    if (!winner) return {};
    winner._usageCount = asNumber(winner._usageCount, 0) + 1;
    const winnerCategory = normalizeEvidenceCategory(winner.sourceCategory) || "model_inference";
    categoryUsageCounts.set(winnerCategory, asNumber(categoryUsageCounts.get(winnerCategory), 0) + 1);
    return winner;
  };
  const decisiveLimit = Math.min(5, list.length);
  return list.map((claimEntry, idx) => {
    const claim = asString(claimEntry?.text);
    const source = chooseSourceForClaim(claim, idx >= decisiveLimit, {
      preferNonModel: idx < decisiveLimit,
      preferredCategory: normalizeEvidenceCategory(claimEntry?.preferredCategory),
      preferredDomain: sourceDomain(claimEntry?.preferredDomain),
    }) || {};
    const sourceType = asString(source.sourceType, "market");
    const sourceUrl = normalizeEvidenceUrl(source.url);
    const claimMatchScore = claimToSourceMatchScore(claim, source);
    const quoteRaw = compactSentence(source.summary, 120, "");
    const relevanceRaw = compactSentence(source.relevance, 120, "");
    const quote = quoteRaw || "Evidence excerpt unavailable.";
    const relevance = relevanceRaw || "Mapped to the decision claim.";
    const hasUrl = Boolean(sourceUrl);
    const hasQuote = Boolean(quote);
    const hasRelevance = Boolean(relevance);
    const sourceQualityTier = asString(source.qualityTier, inferSourceQualityTier({ url: sourceUrl, sourceType }));
    const sourceCategory = normalizeEvidenceCategory(source.sourceCategory) || inferEvidenceCategory({
      sourceType,
      qualityTier: sourceQualityTier,
      url: sourceUrl,
    });
    const qualityWeight = asNumber(source.qualityWeight, sourceQualityWeightByTier(sourceQualityTier));
    const sourceIsPrimary = source.sourceIsPrimary === true || sourceQualityTier === "primary";
    const freshnessDays = Number.isFinite(asNumber(source.freshnessDays, NaN))
      ? Math.max(0, Math.round(asNumber(source.freshnessDays, 0)))
      : sourceFreshnessDays(source.checkedAt, new Date().toISOString());
    const completenessPct = Math.round((((hasUrl ? 1 : 0) + (hasQuote ? 1 : 0) + (hasRelevance ? 1 : 0)) / 3) * 100);
    const confidencePct = supportConfidencePct({
      sourceType,
      hasUrl,
      hasQuote,
      hasRelevance,
      qualityWeight,
      sourceIsPrimary,
      freshnessDays,
    });
    const claimScorePct = clamp(Math.round(confidencePct * 0.65 + completenessPct * 0.25 + qualityWeight * 10), 0, 100);
    const missingFields = [];
    if (!hasUrl) missingFields.push("url");
    if (!hasQuote) missingFields.push("quote");
    if (!hasRelevance) missingFields.push("relevance");
    if (idx < decisiveLimit && !sourceIsPrimary) missingFields.push("primary_source");
    return {
      claim: compactSentence(claim, 150, claim),
      sourceTitle: asString(source.title, "evidence_source"),
      sourceUrl,
      sourceDomain: asString(source.domain, sourceDomain(sourceUrl)),
      quote,
      relevance,
      claimMatchScore,
      hasUrl,
      hasQuote,
      hasRelevance,
      sourceIsPrimary,
      sourceQualityTier,
      qualityWeight: Number(qualityWeight.toFixed(2)),
      freshnessDays: Number.isFinite(freshnessDays) ? freshnessDays : -1,
      completenessPct,
      claimScorePct,
      claimScoreLabel: claimScoreLabel(claimScorePct),
      missingFields,
      supportConfidencePct: confidencePct,
      supportConfidenceLabel: supportConfidenceLabel(confidencePct),
      checkedAt: asString(source.checkedAt),
      sourceType,
      sourceCategory,
      source_category: sourceCategory,
      sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
      evidenceTierLabel: evidenceTierLabel(sourceCategory),
      sourceOrigin: evidenceSourceOrigin({
        sourceUrl,
        sourceTitle: asString(source.title, "evidence_source"),
        sourceType,
        sourceCategory,
      }),
    };
  });
}

function buildCompetitiveDiffRows({ rankedOptions = [], selectedOption = null, selectedOptionId = "" }) {
  const options = Array.isArray(rankedOptions) ? rankedOptions : [];
  if (!options.length) return [];
  const explicitWinnerId = asString(selectedOptionId || selectedOption?.id);
  const winner =
    (explicitWinnerId ? options.find((option) => asString(option?.id) === explicitWinnerId) : null) ||
    (selectedOption && typeof selectedOption === "object" ? selectedOption : options[0]);
  const winnerScore = Number.isFinite(asNumber(winner?.decisionScore, NaN))
    ? asNumber(winner.decisionScore, 0)
    : asNumber(winner?.rawScore, 0);
  const winnerImpact = asNumber(winner?.expectedImpactUsd, 0);
  return options.slice(0, 6).map((option) => {
    const item = option && typeof option === "object" ? option : {};
    const optionScore = Number.isFinite(asNumber(item.decisionScore, NaN))
      ? asNumber(item.decisionScore, 0)
      : asNumber(item.rawScore, 0);
    const optionImpact = asNumber(item.expectedImpactUsd, 0);
    const scoreDeltaVsWinner = Number((optionScore - winnerScore).toFixed(2));
    const impactDeltaVsWinnerUsd = Math.round(optionImpact - winnerImpact);
    const marketAdjustment = asNumber(item.evidenceScoreDelta, 0);
    const call = asString(item.id) === asString(winner?.id) ? "Recommended" : "Alternative";
    return {
      optionId: asString(item.id),
      label: asString(item.label),
      summary: asString(item.summary),
      call,
      score: Number(optionScore.toFixed(2)),
      scoreDeltaVsWinner,
      impactUsd: Math.round(optionImpact),
      impactDeltaVsWinnerUsd,
      marketAdjustment: Number(marketAdjustment.toFixed(2)),
      risk: asString(item.risk),
      evidenceReason: compactSentence(
        item.evidenceReason,
        120,
        call === "Recommended"
          ? "Best combined score under monetization and trust constraints."
          : "Lower combined score than selected option."
      ),
    };
  });
}

function benchmarkImplication(signals = {}) {
  const usage = asNumber(signals.usageMentions, 0);
  const burst = asNumber(signals.burstMentions, 0);
  const trust = asNumber(signals.trustMentions, 0);
  if (usage >= burst + 2) {
    return trust >= 2
      ? "Usage-based demand appears stronger, but trust controls are repeatedly visible."
      : "Usage-based demand appears stronger than burst-pack framing.";
  }
  if (burst >= usage + 2) {
    return "Prepaid/burst framing appears stronger; predictability language is likely valuable.";
  }
  return "Signals are mixed; a hybrid path with explicit guardrails is defensible.";
}

function buildCompetitorBenchmarkRows(externalEvidence = {}) {
  const pages = Array.isArray(externalEvidence?.competitorPages) ? externalEvidence.competitorPages : [];
  return pages
    .filter((page) => page && asString(page.url))
    .map((page) => {
      const signals = page.signals && typeof page.signals === "object" ? page.signals : {};
      const ok = Boolean(page.ok);
      const status = asNumber(page.status, 0);
      const error = asString(page.error);
      const evidenceQuote = compactSentence(asString(page.evidenceQuote), 160, "");
      const evidenceGap = asString(page.evidenceGap);
      const evidencePasses = Array.isArray(page.evidencePasses)
        ? page.evidencePasses.map((entry) => asString(entry)).filter(Boolean).slice(0, 5)
        : [];
      return {
        competitor: sourceDomain(page.url) || asString(page.url),
        url: asString(page.url),
        fetchOk: ok,
        fetchStatus: status,
        fetchError: error,
        evidenceEligible: page.evidenceEligible === true,
        evidenceStrong: page.evidenceStrong === true,
        evidenceQualityScore: Math.round(asNumber(page.evidenceQualityScore, 0)),
        evidenceRelevanceScore: Math.round(asNumber(page.evidenceRelevanceScore, 0)),
        evidenceOverlapCount: Math.round(asNumber(page.evidenceOverlapCount, 0)),
        evidenceGap,
        evidenceQuote,
        evidencePasses,
        renderAttempted: page.renderAttempted === true,
        renderOk: page.renderOk === true,
        renderError: asString(page.renderError),
        usageMentions: asNumber(signals.usageMentions, 0),
        burstMentions: asNumber(signals.burstMentions, 0),
        trustMentions: asNumber(signals.trustMentions, 0),
        demandMentions: asNumber(signals.demandMentions, 0),
        priceSignals: Array.isArray(signals.pricePoints) && signals.pricePoints.length ? signals.pricePoints.join(", ") : "none found",
        implication: ok ? benchmarkImplication(signals) : `Fetch failed (${status || "n/a"} ${error || "unknown_error"}).`,
      };
    });
}

function buildDecisionModelPayload({
  rankedOptions = [],
  selectedOption = {},
  runnerUpOption = {},
  scoreSpread = 0,
  baselineExpansionMrr = 0,
  assumptions = [],
  sensitivityCases = [],
}) {
  const selected = selectedOption && typeof selectedOption === "object" ? selectedOption : {};
  const runnerUp = runnerUpOption && typeof runnerUpOption === "object" ? runnerUpOption : {};
  const assumptionsList = Array.isArray(assumptions) ? assumptions.map((entry) => asString(entry)).filter(Boolean) : [];
  const sensitivity = Array.isArray(sensitivityCases)
    ? sensitivityCases
        .map((entry) => {
          const item = entry && typeof entry === "object" ? entry : {};
          const expectedImpactUsd = parseUsdFromText(item.expectedImpact, 0);
          return {
            scenario: asString(item.scenario, "Scenario"),
            expectedImpactUsd,
            trigger: asString(item.trigger),
            response: asString(item.response),
          };
        })
        
    : [];

  const optionRows = (Array.isArray(rankedOptions) ? rankedOptions : []).map((option) => {
    const item = option && typeof option === "object" ? option : {};
    return {
      optionId: asString(item.id),
      label: asString(item.label),
      summary: asString(item.summary),
      expectedImpactUsd: asNumber(item.expectedImpactUsd, 0),
      confidencePct: asNumber(item.confidencePct, 0),
      risk: asString(item.risk),
      riskPenalty: asNumber(riskPenalty(item.risk), 0),
      policyPenalty: asNumber(item.policyPenalty, 0),
      marketAdjustment: asNumber(item.evidenceScoreDelta, 0),
      score: Number(asNumber(item.rawScore, 0).toFixed(2)),
    };
  });

  return {
    formula:
      "score = (expected_impact_usd / 100) + (confidence_pct * 0.7) - risk_penalty - policy_penalty + market_adjustment",
    winner: {
      optionId: asString(selected.id),
      summary: asString(selected.summary),
      score: Number(asNumber(selected.rawScore, 0).toFixed(2)),
      edgeVsNextBestScore: asNumber(scoreSpread, 0),
      edgeVsNextBestImpactUsd: Math.round(asNumber(selected.expectedImpactUsd, 0) - asNumber(runnerUp.expectedImpactUsd, 0)),
    },
    baselineExpansionMrr: asNumber(baselineExpansionMrr, 0),
    targetExpansionMrr: Math.round(asNumber(baselineExpansionMrr, 0) + asNumber(selected.expectedImpactUsd, 0)),
    assumptions: assumptionsList,
    optionBreakdown: optionRows,
    sensitivity,
  };
}

function buildEconomicsModel({
  baselineExpansionMrr = 0,
  baselineWindowDays = 30,
  horizonDays = 45,
  selectedOption = {},
  runnerUpOption = {},
  generatedAt = "",
  useNormalizedImpact = false,
}) {
  const baseline = Math.max(0, Math.round(asNumber(baselineExpansionMrr, 0)));
  const baselineDays = Math.max(1, Math.round(asNumber(baselineWindowDays, 30)));
  const impactAlreadyNormalized = isPerThousandForecastUnit(selectedOption?.forecastUnit);
  const normalizeByBaseline = useNormalizedImpact && !impactAlreadyNormalized;
  const displayPerThousand = useNormalizedImpact || impactAlreadyNormalized;
  const forecastDays = Math.max(
    1,
    Math.round(asNumber(selectedOption?.forecastWindowDays, asNumber(horizonDays, 45)))
  );
  const selectedImpact = Math.max(
    0,
    Math.round(asNumber(selectedOption?.forecastP50Usd, asNumber(selectedOption?.expectedImpactUsd, 0)))
  );
  const runnerUpImpact = Math.max(0, Math.round(asNumber(runnerUpOption?.expectedImpactUsd, 0)));
  const p10 = Math.max(
    0,
    Math.round(asNumber(selectedOption?.forecastP10Usd, Math.round(selectedImpact * 0.45)))
  );
  const p50 = selectedImpact;
  const p90 = Math.max(p50, Math.round(asNumber(selectedOption?.forecastP90Usd, Math.round(selectedImpact * 1.55))));
  const expectedTarget = baseline + p50;
  const edgeVsRunnerUp = selectedImpact - runnerUpImpact;
  const displayP10 = normalizeByBaseline ? Math.round(normalizeImpactPerThousand(p10, baseline)) : p10;
  const displayP50 = normalizeByBaseline ? Math.round(normalizeImpactPerThousand(p50, baseline)) : p50;
  const displayP90 = normalizeByBaseline ? Math.round(normalizeImpactPerThousand(p90, baseline)) : p90;

  const confidenceBandLabel = displayPerThousand
    ? `P10 ${formatPerThousandImpactValue(displayP10)} | P50 ${formatPerThousandImpactValue(displayP50)} | P90 ${formatPerThousandImpactValue(displayP90)} uplift (${forecastDays} days)`
    : `P10 ${formatUsd(p10)} | P50 ${formatUsd(p50)} | P90 ${formatUsd(p90)} uplift (${forecastDays} days)`;
  const baselineNarrative = displayPerThousand
    ? "$1,000 baseline revenue reference"
    : `${formatUsd(baseline)} / ${baselineDays} days`;
  const projectedNarrative = displayPerThousand
    ? `P10 ${formatPerThousandImpactValue(displayP10)}, P50 ${formatPerThousandImpactValue(displayP50)}, P90 ${formatPerThousandImpactValue(displayP90)}`
    : `P10 ${formatUsd(p10)}, P50 ${formatUsd(p50)}, P90 ${formatUsd(p90)}`;

  return {
    horizonDays: forecastDays,
    baselineExpansionMrr: baseline,
    baselineWindowDays: baselineDays,
    upliftP10Usd: p10,
    upliftP50Usd: p50,
    upliftP90Usd: p90,
    expectedTargetExpansionMrr: expectedTarget,
    edgeVsRunnerUpUsd: edgeVsRunnerUp,
    confidenceBandLabel,
    narrative: `Baseline reference: ${baselineNarrative}. Forecast horizon: ${forecastDays} days. Projected uplift: ${projectedNarrative}.`,
    assumptions: [
      "Near-capacity account volume remains inside the observed run-rate band.",
      "Spend caps and alerts launch before policy flip.",
      "No simultaneous packaging rewrite during the 45-day readout window.",
    ],
    generatedAt: asString(generatedAt),
  };
}

function buildReportForecast({
  economicsModel = {},
  selectedOption = {},
  baselineExpansionMrr = 0,
  metricName = "Primary KPI",
  useNormalizedImpact = false,
} = {}) {
  const forecastUnit = asString(selectedOption?.forecastUnit, "");
  const impactAlreadyNormalized = isPerThousandForecastUnit(forecastUnit);
  const displayPerThousand = useNormalizedImpact || impactAlreadyNormalized;
  const normalizationScale =
    displayPerThousand && !impactAlreadyNormalized
      ? 1000 / Math.max(1, Math.abs(roundUsd(baselineExpansionMrr)))
      : 1;
  const forecastP10 = Math.round(
    asNumber(economicsModel?.upliftP10Usd, asNumber(selectedOption?.expectedImpactUsd, 0) * 0.5) * normalizationScale
  );
  const forecastP50 = Math.round(
    asNumber(economicsModel?.upliftP50Usd, asNumber(selectedOption?.expectedImpactUsd, 0)) * normalizationScale
  );
  const forecastP90 = Math.round(
    asNumber(economicsModel?.upliftP90Usd, asNumber(selectedOption?.expectedImpactUsd, 0) * 1.5) * normalizationScale
  );
  const sorted = [forecastP10, forecastP50, forecastP90].sort((a, b) => a - b);
  const safeMetricName = asString(metricName, "Primary KPI");
  const metricAlreadyNormalized = /\bnormalized per \$?1,?000 baseline revenue\b/i.test(safeMetricName);

  return {
    metricName:
      displayPerThousand && !metricAlreadyNormalized
        ? `${safeMetricName} (normalized per $1,000 baseline revenue)`
        : safeMetricName,
    windowDays: Math.max(1, Math.round(asNumber(selectedOption?.forecastWindowDays, 45))),
    p10: sorted[0],
    p50: sorted[1],
    p90: sorted[2],
    unit: displayPerThousand ? "usd_per_1000_baseline" : asString(forecastUnit, "usd_mrr"),
  };
}

function buildCompanySpecificContext({
  company = "",
  companyUrl = "",
  decisionType = "",
  externalEvidence = {},
  companyDataPoints = [],
}) {
  const rollup = externalEvidence?.rollup && typeof externalEvidence.rollup === "object" ? externalEvidence.rollup : {};
  const stats = externalEvidence?.stats && typeof externalEvidence.stats === "object" ? externalEvidence.stats : {};
  const plan = externalEvidence?.researchPlan && typeof externalEvidence.researchPlan === "object" ? externalEvidence.researchPlan : {};
  const companyPages = Array.isArray(externalEvidence?.companyPages) ? externalEvidence.companyPages : [];
  const successfulCompanyPages = companyPages.filter((entry) => Boolean(entry?.ok));
  const pageTitles = successfulCompanyPages
    .map((entry) => asString(entry?.title))
    .filter(Boolean)
    .slice(0, 2);
  const companyDomain = sourceDomain(companyUrl);

  const lines = [
    `Company profile: ${asString(company, companyDomain || "submitter")} (${companyDomain || "domain not provided"}), decision_type=${asString(
      decisionType,
      "unknown"
    )}.`,
    `Observed company language: usage terms=${asNumber(rollup?.companySignals?.usageMentions, 0)}, trust/guardrail terms=${asNumber(
      rollup?.companySignals?.trustMentions,
      0
    )} across ${successfulCompanyPages.length}/${companyPages.length} fetched company pages.`,
    `Market lens: ${asString(plan.marketLens, "unknown")} with ${asNumber(stats.competitorCount, 0)} comparator targets and ${asNumber(
      stats.successfulPages,
      0
    )} successful evidence fetches.`,
  ];
  const internalData = (Array.isArray(companyDataPoints) ? companyDataPoints : [])
    .map((entry) => asString(entry))
    .filter(Boolean)
    .slice(0, 3);
  internalData.forEach((line, idx) => {
    lines.push(`Internal data ${idx + 1}: ${line}.`);
  });
  if (pageTitles[0]) lines.push(`Company source title 1: ${pageTitles[0]}.`);
  if (pageTitles[1]) lines.push(`Company source title 2: ${pageTitles[1]}.`);
  return lines.filter(Boolean).slice(0, 5);
}

function buildExecutiveClaims({ claimEvidenceLedger = [], limit = 4 }) {
  const rows = Array.isArray(claimEvidenceLedger) ? claimEvidenceLedger : [];
  const categoryRank = (category) => {
    const normalized = normalizeEvidenceCategory(category);
    if (normalized === "company_data") return 4;
    if (normalized === "external_benchmark") return 3;
    if (normalized === "market_signal") return 2;
    return 1;
  };
  const normalized = rows
    .map((entry) => {
      const item = entry && typeof entry === "object" ? entry : {};
      const claim = asString(item.claim);
      const sourceUrl = normalizeEvidenceUrl(item.sourceUrl);
      const sourceDomainValue = asString(item.sourceDomain || sourceDomain(sourceUrl));
      const quote = compactSentence(item.quote, 140, "");
      const relevance = compactSentence(item.relevance, 140, "");
      const sourceType = asString(item.sourceType, "");
      const sourceCategory = normalizeEvidenceCategory(item.sourceCategory) || inferEvidenceCategory({
        sourceType,
        qualityTier: asString(item.sourceQualityTier),
        url: sourceUrl,
      });
      const sourceIsPrimary = item.sourceIsPrimary === true || asString(item.sourceQualityTier).toLowerCase() === "primary";
      const matchScore = asNumber(
        item.claimMatchScore,
        claimToSourceMatchScore(claim, {
          title: item.sourceTitle,
          summary: quote,
          relevance,
          domain: sourceDomainValue,
          url: sourceUrl,
        })
      );
      return {
        claim,
        sourceTitle: asString(item.sourceTitle),
        sourceUrl,
        sourceDomain: sourceDomainValue,
        quote,
        relevance,
        supportConfidenceLabel: asString(item.supportConfidenceLabel || item.claimScoreLabel, "Medium"),
        sourceType,
        sourceCategory,
        source_category: sourceCategory,
        sourceCategoryLabel: evidenceTypeLabel(sourceCategory),
        evidenceTierLabel: evidenceTierLabel(sourceCategory),
        sourceOrigin: evidenceSourceOrigin({
          sourceUrl,
          sourceTitle: asString(item.sourceTitle),
          sourceType,
          sourceCategory,
        }),
        sourceIsPrimary,
        matchScore,
      };
    })
    .filter((entry) => {
      if (!entry.claim || !entry.sourceUrl || !entry.quote || !entry.relevance) return false;
      if (isBlockedEvidenceDomain(entry.sourceUrl)) return false;
      if (isWeakEvidenceText(entry.quote) || isWeakEvidenceText(entry.relevance)) return false;
      if (normalizeEvidenceCategory(entry.sourceCategory) === "model_inference") return false;
      if (!entry.sourceIsPrimary) return false;
      return entry.matchScore >= 1;
    })
    .sort((left, right) => {
      const categoryDelta = categoryRank(right.sourceCategory) - categoryRank(left.sourceCategory);
      if (categoryDelta !== 0) return categoryDelta;
      const matchDelta = asNumber(right.matchScore, 0) - asNumber(left.matchScore, 0);
      if (matchDelta !== 0) return matchDelta;
      return asString(left.sourceUrl).localeCompare(asString(right.sourceUrl));
    });

  const selection = normalized.slice(0, Math.max(1, limit));
  return selection
    .map((entry) => {
      return {
        claim: compactSentence(entry.claim, 170, entry.claim),
        sourceTitle: asString(entry.sourceTitle),
        sourceUrl: asString(entry.sourceUrl),
        sourceDomain: asString(entry.sourceDomain || sourceDomain(entry.sourceUrl)),
        quote: compactSentence(entry.quote, 140, entry.quote),
        relevance: compactSentence(entry.relevance, 140, entry.relevance),
        supportConfidenceLabel: asString(entry.supportConfidenceLabel, "Medium"),
        sourceType: asString(entry.sourceType),
        sourceCategory: asString(entry.sourceCategory, "model_inference"),
        source_category: asString(entry.sourceCategory, "model_inference"),
        sourceCategoryLabel: asString(entry.sourceCategoryLabel, evidenceTypeLabel(entry.sourceCategory)),
        evidenceTierLabel: asString(entry.evidenceTierLabel, evidenceTierLabel(entry.sourceCategory)),
        sourceOrigin: asString(entry.sourceOrigin, evidenceSourceOrigin(entry)),
        claimMatchScore: asNumber(entry.matchScore, 0),
      };
    });
}

function findOptionByPatterns(options = [], patterns = [], { excludePatterns = [], reservedIds = new Set() } = {}) {
  const safePatterns = Array.isArray(patterns) ? patterns : [];
  const safeExcluded = Array.isArray(excludePatterns) ? excludePatterns : [];
  return (Array.isArray(options) ? options : []).find((option) => {
    const optionId = asString(option?.id);
    if (optionId && reservedIds instanceof Set && reservedIds.has(optionId)) return false;
    const text = `${asString(option?.summary)} ${asString(option?.decisionKey)} ${asString(option?.runtimeKey)}`.toLowerCase();
    if (!safePatterns.some((pattern) => pattern.test(text))) return false;
    if (safeExcluded.some((pattern) => pattern.test(text))) return false;
    return true;
  }) || null;
}

function formatOptionComparisonLine(option, { selectedId = "" } = {}) {
  const item = option && typeof option === "object" ? option : {};
  if (!asString(item.summary)) return "";
  const selected = asString(item.id) === asString(selectedId) ? "SELECTED" : "ALTERNATIVE";
  const evidence = asString(item.evidenceReason);
  const evidenceSuffix = evidence ? ` | Evidence: ${evidence}` : "";
  return `${selected} | ${asString(item.summary)} | Impact: ${formatUsd(asNumber(item.expectedImpactUsd, 0))} | Confidence: ${Math.round(
    asNumber(item.confidencePct, 0)
  )}% | Risk: ${asString(item.risk, "n/a")}${evidenceSuffix}`;
}

function formatSignedInteger(value) {
  const numeric = Math.round(asNumber(value, 0));
  return numeric > 0 ? `+${numeric}` : `${numeric}`;
}

function buildPolicyComparisonLines({ rankedOptions = [], selectedOption = null }) {
  const selectedId = asString(selectedOption?.id);
  const reservedIds = new Set();
  const burst = findOptionByPatterns(rankedOptions, [/\bburst\b/, /\bpack\b/, /\btop[- ]?up\b/], {
    excludePatterns: [/\bhybrid\b/, /\bopt[- ]?in\b/, /\bcapped?\b/],
    reservedIds,
  });
  if (asString(burst?.id)) reservedIds.add(asString(burst.id));
  const overage = findOptionByPatterns(rankedOptions, [/\boverage\b/, /\bautomatic\b/, /\bmetered\b/], {
    excludePatterns: [/\bhybrid\b/, /\bburst\b/, /\bpack\b/, /\btop[- ]?up\b/],
    reservedIds,
  });
  if (asString(overage?.id)) reservedIds.add(asString(overage.id));
  const hybrid = findOptionByPatterns(rankedOptions, [/\bhybrid\b/, /\bopt[- ]?in\b/, /\bcapped?\b/], {
    reservedIds,
  });
  const ordered = [burst, overage, hybrid].filter(Boolean);
  const lines = [];
  lines.push("OVERAGE VS BURST PACKAGE COMPARISON");
  if (!ordered.length) {
    lines.push("No direct overage/burst candidates were detected in this packet.");
    return lines;
  }
  ordered.forEach((option) => {
    const line = formatOptionComparisonLine(option, { selectedId });
    if (line) lines.push(line);
  });
  if (burst && overage && asString(burst.id) !== asString(overage.id)) {
    lines.push(
      `DELTA overage-vs-burst | Impact: ${formatUsd(asNumber(overage.expectedImpactUsd, 0) - asNumber(burst.expectedImpactUsd, 0))} | Score: ${formatSignedInteger(
        asNumber(overage.rawScore, 0) - asNumber(burst.rawScore, 0)
      )} | Risk shift: ${asString(burst.risk, "n/a")} -> ${asString(overage.risk, "n/a")}`
    );
  } else {
    lines.push("DELTA overage-vs-burst | Not computable from distinct option rows in this packet.");
  }
  if (selectedOption) {
    lines.push(`FINAL CALL | ${asString(selectedOption.summary)} | Reason: best score under trust and support constraints.`);
  }
  return lines;
}

function buildCompetitorCheckLines(externalEvidence = {}) {
  const pages = Array.isArray(externalEvidence?.competitorPages) ? externalEvidence.competitorPages : [];
  const plan = externalEvidence?.researchPlan && typeof externalEvidence.researchPlan === "object" ? externalEvidence.researchPlan : {};
  const lines = [];
  lines.push("SUBMITTOR-SPECIFIC COMPETITOR CHECKS");
  lines.push(
    `Strategy: ${asString(plan.competitorStrategy, "unknown")} | Segment: ${asString(plan.companySegment, "unknown")} | Lens: ${asString(
      plan.marketLens,
      "unknown"
    )} | Targets: ${Array.isArray(plan.competitorTargets) ? plan.competitorTargets.length : 0} | Min eligible peers: ${Math.max(
      1,
      Math.round(asNumber(plan.minEligiblePeers, 2))
    )}`
  );
  if (!pages.length) {
    lines.push("No competitor pages were fetched in this run.");
    return lines;
  }
  pages.forEach((page) => {
    const item = page && typeof page === "object" ? page : {};
    const signals = item.signals && typeof item.signals === "object" ? item.signals : {};
    const status = item.ok ? `ok ${asNumber(item.status, 0)}` : `failed ${asNumber(item.status, 0) || "n/a"} ${asString(item.error, "")}`.trim();
    lines.push(
      `${sourceDomain(asString(item.url)) || asString(item.url)} | ${status} | usage=${asNumber(
        signals.usageMentions,
        0
      )} burst=${asNumber(signals.burstMentions, 0)} trust=${asNumber(signals.trustMentions, 0)} demand=${asNumber(signals.demandMentions, 0)} | prices=${
        Array.isArray(signals.pricePoints) && signals.pricePoints.length ? signals.pricePoints.join(", ") : "none"
      }`
    );
    lines.push(
      `evidence: eligible=${Boolean(item.evidenceEligible)} strong=${Boolean(item.evidenceStrong)} quality=${Math.round(
        asNumber(item.evidenceQualityScore, 0)
      )} relevance=${Math.round(asNumber(item.evidenceRelevanceScore, 0))} overlap=${Math.round(
        asNumber(item.evidenceOverlapCount, 0)
      )} gap=${asString(item.evidenceGap || "none")} passes=${
        Array.isArray(item.evidencePasses) && item.evidencePasses.length ? item.evidencePasses.join(",") : "none"
      }`
    );
  });
  return lines;
}

function buildSourceDigestLines(sourceDigests = []) {
  const rows = Array.isArray(sourceDigests) ? sourceDigests : [];
  const lines = [];
  lines.push("REFERENCE-CHECKED SOURCES (SUMMARY + RELEVANCE)");
  if (!rows.length) {
    lines.push("No source digests were generated.");
    return lines;
  }
  rows.forEach((entry, idx) => {
    const item = entry && typeof entry === "object" ? entry : {};
    const qualityTier = asString(item.qualityTier, inferSourceQualityTier({ url: item.url, sourceType: item.sourceType }));
    const sourceCategory = normalizeEvidenceCategory(item.sourceCategory) || inferEvidenceCategory({
      sourceType: item.sourceType,
      qualityTier,
      url: item.url,
    });
    lines.push(
      `S${idx + 1}: ${asString(item.title, "source")} | Domain: ${asString(item.domain || sourceDomain(item.url), "n/a")} | URL: ${
        asString(item.url) || "n/a"
      }`
    );
    lines.push(
      `Evidence ${idx + 1}: ${evidenceTierLabel(sourceCategory)} | Type: ${evidenceTypeLabel(sourceCategory)} | Origin: ${evidenceSourceOrigin({
        sourceUrl: item.url,
        sourceTitle: item.title,
        sourceType: item.sourceType,
        sourceCategory,
      })}`
    );
    lines.push(`Summary ${idx + 1}: ${asString(item.summary)}`);
    lines.push(`Relevance ${idx + 1}: ${asString(item.relevance)}`);
  });
  return lines;
}

function buildResearchCoverageGapLines(externalEvidence = {}) {
  const lines = [];
  lines.push("RESEARCH COVERAGE + GAPS");
  const companyPages = Array.isArray(externalEvidence?.companyPages) ? externalEvidence.companyPages : [];
  const competitorPages = Array.isArray(externalEvidence?.competitorPages) ? externalEvidence.competitorPages : [];
  const successfulCompany = companyPages.filter((entry) => Boolean(entry?.ok)).length;
  const successfulCompetitors = competitorPages.filter((entry) => Boolean(entry?.ok)).length;
  lines.push(`Company pages fetched: ${successfulCompany}/${companyPages.length}`);
  lines.push(`Competitor pages fetched: ${successfulCompetitors}/${competitorPages.length}`);
  const failed = [...companyPages, ...competitorPages].filter((entry) => !entry?.ok);
  if (!failed.length) {
    lines.push("Fetch gaps: none");
    return lines;
  }
  lines.push(`Fetch gaps: ${failed.length}`);
  failed.forEach((entry, idx) => {
    const item = entry && typeof entry === "object" ? entry : {};
    lines.push(
      `Gap ${idx + 1}: ${sourceDomain(asString(item.url)) || asString(item.url, "unknown_source")} | status=${asNumber(
        item.status,
        0
      ) || "n/a"} | error=${asString(item.error, "unknown_error")}`
    );
  });
  return lines;
}

function buildStrictContractLines(decisionWorkflow = {}) {
  const workflow = decisionWorkflow && typeof decisionWorkflow === "object" ? decisionWorkflow : {};
  const contracts = workflow.contracts && typeof workflow.contracts === "object" ? workflow.contracts : {};
  const checks = Array.isArray(contracts.checks) ? contracts.checks : [];
  const lines = [];
  lines.push("STRICT EVIDENCE CONTRACTS");
  if (!checks.length) {
    lines.push("Strict contracts were not evaluated.");
    return lines;
  }
  lines.push(`Result: ${contracts.allPassed === true ? "PASS" : "FAIL"}`);
  checks.forEach((entry, idx) => {
    const item = entry && typeof entry === "object" ? entry : {};
    lines.push(
      `Check ${idx + 1}: ${asString(item.id)} | passed=${Boolean(item.passed)} | required=${asNumber(
        item.required,
        0
      )} | actual=${asNumber(item.actual, 0)} | detail=${asString(item.detail)}`
    );
  });
  return lines;
}

function buildPlainTextFindings({
  rankedOptions = [],
  selectedOption = null,
  claimEvidenceLedger = [],
  competitorBenchmark = [],
  decisionModel = {},
  externalEvidence = {},
  sourceDigests = [],
  competitiveDiffRows = [],
  companySpecificContext = [],
  executiveClaims = [],
  economicsModel = {},
  decisionWorkflow = {},
}) {
  const lines = [];
  lines.push("EXECUTIVE VALUE BRIEF");
  lines.push("");
  lines.push(...buildWorkflowNarrativeLines(decisionWorkflow));
  lines.push("");
  lines.push(...buildStrictContractLines(decisionWorkflow));
  lines.push("");
  const companyLines = Array.isArray(companySpecificContext) ? companySpecificContext : [];
  if (companyLines.length) {
    lines.push("COMPANY-SPECIFIC CONTEXT");
    companyLines.forEach((line) => lines.push(asString(line)));
    lines.push("");
  }
  const economics = economicsModel && typeof economicsModel === "object" ? economicsModel : {};
  if (asString(economics.narrative)) {
    lines.push("ECONOMICS RANGE + ASSUMPTIONS");
    lines.push(asString(economics.narrative));
    lines.push(`Confidence band: ${asString(economics.confidenceBandLabel)}`);
    const assumptions = Array.isArray(economics.assumptions) ? economics.assumptions : [];
    assumptions.slice(0, 3).forEach((entry, idx) => lines.push(`Assumption ${idx + 1}: ${asString(entry)}`));
    lines.push("");
  }
  const execClaims = Array.isArray(executiveClaims) ? executiveClaims : [];
  if (execClaims.length) {
    lines.push("DECISIVE CLAIMS + DIRECT PROOF");
    execClaims.forEach((entry, idx) => {
      const item = entry && typeof entry === "object" ? entry : {};
      const sourceCategory = normalizeEvidenceCategory(item.sourceCategory);
      lines.push(
        `Claim ${idx + 1}: ${asString(item.claim)} | Evidence: ${evidenceTierLabel(sourceCategory)} | Type: ${evidenceTypeLabel(
          sourceCategory
        )} | Confidence: ${asString(item.supportConfidenceLabel, "Medium")}`
      );
      lines.push(
        `Proof ${idx + 1}: ${asString(item.sourceDomain || item.sourceTitle)} | Origin: ${evidenceSourceOrigin({
          sourceUrl: item.sourceUrl,
          sourceTitle: item.sourceTitle,
          sourceType: item.sourceType,
          sourceCategory,
        })}`
      );
      lines.push(`Quote ${idx + 1}: ${asString(item.quote)}`);
      lines.push(`Relevance ${idx + 1}: ${asString(item.relevance)}`);
    });
    lines.push("");
  }
  lines.push(...buildPolicyComparisonLines({ rankedOptions, selectedOption }));
  lines.push("");
  lines.push(...buildCompetitorCheckLines(externalEvidence));
  lines.push("");
  lines.push("PER-OPTION COMPETITIVE DIFFERENTIALS");
  const diffRows = Array.isArray(competitiveDiffRows) ? competitiveDiffRows : [];
  if (!diffRows.length) {
    lines.push("No per-option differential rows were generated.");
  } else {
    diffRows.forEach((row, idx) => {
      const item = row && typeof row === "object" ? row : {};
      lines.push(
        `Option ${idx + 1}: ${asString(item.label)} ${asString(item.summary)} | Call: ${asString(item.call)} | Score vs winner: ${asNumber(
          item.scoreDeltaVsWinner,
          0
        )} | Impact vs winner: ${formatUsd(asNumber(item.impactDeltaVsWinnerUsd, 0))} | Risk: ${asString(item.risk)}`
      );
      lines.push(`Market signal ${idx + 1}: ${asString(item.evidenceReason)}`);
    });
  }
  lines.push("");
  lines.push(...buildResearchCoverageGapLines(externalEvidence));
  lines.push("");
  lines.push(...buildSourceDigestLines(sourceDigests));
  lines.push("");
  lines.push("CLAIM EVIDENCE LEDGER (TIERS + TRACEABILITY)");
  const ledgerRows = Array.isArray(claimEvidenceLedger) ? claimEvidenceLedger : [];
  if (!ledgerRows.length) {
    lines.push("No claim evidence rows were generated.");
  } else {
    ledgerRows.forEach((row, idx) => {
      const item = row && typeof row === "object" ? row : {};
      const sourceCategory = normalizeEvidenceCategory(item.sourceCategory);
      lines.push(
        `Claim ${idx + 1}: ${asString(item.claim)} | Source: ${asString(item.sourceTitle)} | Origin: ${evidenceSourceOrigin({
          sourceUrl: item.sourceUrl,
          sourceTitle: item.sourceTitle,
          sourceType: item.sourceType,
          sourceCategory,
        })} | Evidence: ${evidenceTierLabel(sourceCategory)} | Type: ${evidenceTypeLabel(sourceCategory)} | Confidence: ${asString(
          item.supportConfidenceLabel,
          "Medium"
        )}`
      );
      lines.push(`Quote ${idx + 1}: ${asString(item.quote)}`);
      lines.push(`Relevance ${idx + 1}: ${asString(item.relevance)}`);
      if (Array.isArray(item.missingFields) && item.missingFields.length) {
        lines.push(`Missing evidence fields ${idx + 1}: ${item.missingFields.join(", ")}`);
      }
    });
  }
  lines.push("");
  const model = decisionModel && typeof decisionModel === "object" ? decisionModel : {};
  lines.push("AUDITABLE DECISION MODEL");
  lines.push(`Formula: ${asString(model.formula)}`);
  if (model.winner && typeof model.winner === "object") {
    lines.push(
      `Winner edge: ${asString(model.winner.optionId)} | score_edge=+${asNumber(model.winner.edgeVsNextBestScore, 0)} | impact_edge_usd=${asNumber(
        model.winner.edgeVsNextBestImpactUsd,
        0
      )}`
    );
  }
  const optionRows = Array.isArray(model.optionBreakdown) ? model.optionBreakdown : [];
  optionRows.forEach((row) => {
    const item = row && typeof row === "object" ? row : {};
    lines.push(
      `Model row ${asString(item.optionId)} | impact_usd=${asNumber(item.expectedImpactUsd, 0)} | conf_pct=${asNumber(
        item.confidencePct,
        0
      )} | risk=${asString(item.risk)} | policy_penalty=${asNumber(item.policyPenalty, 0)} | market_adj=${asNumber(
        item.marketAdjustment,
        0
      )} | score=${asNumber(item.score, 0)}`
    );
  });
  const assumptions = Array.isArray(model.assumptions) ? model.assumptions : [];
  assumptions.forEach((entry, idx) => lines.push(`Assumption ${idx + 1}: ${asString(entry)}`));
  const sensitivities = Array.isArray(model.sensitivity) ? model.sensitivity : [];
  sensitivities.forEach((entry, idx) => {
    const item = entry && typeof entry === "object" ? entry : {};
    lines.push(
      `Sensitivity ${idx + 1}: ${asString(item.scenario)} | expected_impact_usd=${asNumber(item.expectedImpactUsd, 0)} | trigger=${asString(
        item.trigger
      )} | response=${asString(item.response)}`
    );
  });

  const benchmarkRows = Array.isArray(competitorBenchmark) ? competitorBenchmark : [];
  if (benchmarkRows.length) {
    lines.push("");
    lines.push("COMPETITOR BENCHMARK TABLE (RAW)");
    benchmarkRows.forEach((row, idx) => {
      const item = row && typeof row === "object" ? row : {};
      lines.push(
        `Benchmark ${idx + 1}: ${asString(item.competitor)} | fetch_ok=${Boolean(item.fetchOk)} | status=${asNumber(
          item.fetchStatus,
          0
        ) || "n/a"} | error=${asString(item.fetchError) || "none"} | usage=${asNumber(item.usageMentions, 0)} | burst=${asNumber(
          item.burstMentions,
          0
        )} | trust=${asNumber(item.trustMentions, 0)} | demand=${asNumber(item.demandMentions, 0)} | prices=${asString(
          item.priceSignals
        )} | implication=${asString(item.implication)}`
      );
    });
  }
  return lines;
}

function cloneJson(value, fallback = null) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return fallback;
  }
}

function buildDiligencePack({
  generatedAt = "",
  runtimeRequestId = "",
  derived = {},
  runtimeResult = {},
  rationaleSummary = {},
  sourceDigests = [],
  claimEvidenceLedger = [],
  executiveClaims = [],
  competitorBenchmark = [],
  competitiveDiffRows = [],
  decisionModel = {},
  economicsModel = {},
  companySpecificContext = [],
  workflowSummaryLine = "",
  workflowNarrative = [],
  plainTextFindings = [],
  decisionWorkflow = {},
  qualityGates = {},
}) {
  const safeDerived = derived && typeof derived === "object" ? derived : {};
  return {
    schemaVersion: "1.0.0",
    generatedAt: asString(generatedAt),
    stage: "diligence_pack",
    trace: {
      runtimeRequestId: asString(runtimeRequestId),
      source: asString(rationaleSummary?.source, "unknown"),
      gatePassed: rationaleSummary?.gatePassed === true,
      reason: asString(rationaleSummary?.reason),
      evidenceCounts: cloneJson(rationaleSummary?.evidenceCounts, {}),
    },
    input: {
      decisionType: asString(safeDerived.decisionType),
      question: asString(safeDerived.decisionQuestion),
      company: asString(safeDerived?.pdfPayload?.company),
      owner: asString(safeDerived?.pdfPayload?.owner),
      options: Array.isArray(safeDerived?.ranked) ? safeDerived.ranked.map((row) => asString(row?.summary)).filter(Boolean) : [],
      constraints: Array.isArray(safeDerived?.constraints) ? safeDerived.constraints.map((row) => asString(row)).filter(Boolean) : [],
    },
    workflow: cloneJson(decisionWorkflow, {}),
    evidence: {
      sourceDigests: cloneJson(sourceDigests, []),
      claimEvidenceLedger: cloneJson(claimEvidenceLedger, []),
      executiveClaims: cloneJson(executiveClaims, []),
      competitorBenchmark: cloneJson(competitorBenchmark, []),
      competitiveDiffRows: cloneJson(competitiveDiffRows, []),
      runtimeCitations: cloneJson(runtimeResult?.citations, []),
      marketCitations: cloneJson(safeDerived?.externalEvidence?.citations, []),
    },
    narrative: {
      whyChosen: cloneJson(safeDerived?.pdfPayload?.whyChosen, []),
      whyNotChosen: cloneJson(safeDerived?.pdfPayload?.whyNotChosen, []),
      confidenceDrivers: cloneJson(safeDerived?.pdfPayload?.confidenceDrivers, []),
      companySpecificContext: cloneJson(companySpecificContext, []),
      workflowSummaryLine: asString(workflowSummaryLine),
      workflowNarrative: cloneJson(workflowNarrative, []),
    },
    models: {
      decisionModel: cloneJson(decisionModel, {}),
      economicsModel: cloneJson(economicsModel, {}),
    },
    operations: {
      executionPlan: cloneJson(safeDerived?.pdfPayload?.executionPlan, []),
      readoutPlan: cloneJson(safeDerived?.pdfPayload?.readoutPlan, []),
      riskRegister: cloneJson(safeDerived?.pdfPayload?.riskRegister, []),
      sensitivityCases: cloneJson(safeDerived?.pdfPayload?.sensitivityCases, []),
      plainTextFindings: cloneJson(plainTextFindings, []),
    },
    quality: cloneJson(qualityGates, {}),
  };
}

function validateDiligencePackForMemo(pack = {}) {
  const errors = [];
  const item = pack && typeof pack === "object" ? pack : {};
  const input = item.input && typeof item.input === "object" ? item.input : {};
  const evidence = item.evidence && typeof item.evidence === "object" ? item.evidence : {};
  const narrative = item.narrative && typeof item.narrative === "object" ? item.narrative : {};
  const operations = item.operations && typeof item.operations === "object" ? item.operations : {};
  const workflow = item.workflow && typeof item.workflow === "object" ? item.workflow : {};
  const quality = item.quality && typeof item.quality === "object" ? item.quality : {};

  if (!asString(item.schemaVersion)) errors.push("schemaVersion missing");
  if (!asString(item.generatedAt)) errors.push("generatedAt missing");
  if (!asString(input.question)) errors.push("input.question missing");
  if (!Array.isArray(input.options) || input.options.length < 2) errors.push("input.options requires >=2");
  if (!Array.isArray(evidence.sourceDigests) || evidence.sourceDigests.length < 1) errors.push("evidence.sourceDigests missing");
  if (!Array.isArray(evidence.claimEvidenceLedger) || evidence.claimEvidenceLedger.length < 1) errors.push("evidence.claimEvidenceLedger missing");
  if (!Array.isArray(operations.plainTextFindings) || operations.plainTextFindings.length < 1) errors.push("operations.plainTextFindings missing");
  if (!Array.isArray(workflow.stageRuns) || workflow.stageRuns.length < 1) errors.push("workflow.stageRuns missing");
  if (!asString(narrative.workflowSummaryLine)) errors.push("narrative.workflowSummaryLine missing");
  if (!Array.isArray(quality.gateResults) || quality.gateResults.length < 1) errors.push("quality.gateResults missing");

  return {
    ok: errors.length === 0,
    errors,
  };
}

function buildMemoProjectionFromDiligencePack({
  diligencePack = {},
  reportMode = "memo",
  includeAuditAppendix = false,
  includeDiligenceAppendix = false,
}) {
  const pack = diligencePack && typeof diligencePack === "object" ? diligencePack : {};
  const evidence = pack.evidence && typeof pack.evidence === "object" ? pack.evidence : {};
  const narrative = pack.narrative && typeof pack.narrative === "object" ? pack.narrative : {};
  const models = pack.models && typeof pack.models === "object" ? pack.models : {};
  const operations = pack.operations && typeof pack.operations === "object" ? pack.operations : {};
  const quality = pack.quality && typeof pack.quality === "object" ? pack.quality : {};
  const workflow = pack.workflow && typeof pack.workflow === "object" ? pack.workflow : {};

  const pdfPayloadFields = {
    valueAnalysisEnabled: true,
    sourceDigests: cloneJson(evidence.sourceDigests, []),
    claimEvidenceLedger: cloneJson(evidence.claimEvidenceLedger, []),
    executiveClaims: cloneJson(evidence.executiveClaims, []),
    competitorBenchmark: cloneJson(evidence.competitorBenchmark, []),
    competitiveDiffRows: cloneJson(evidence.competitiveDiffRows, []),
    decisionModel: cloneJson(models.decisionModel, {}),
    economicsModel: cloneJson(models.economicsModel, {}),
    economicsNarrative: asString(models?.economicsModel?.narrative),
    companySpecificContext: cloneJson(narrative.companySpecificContext, []),
    decisionWorkflow: cloneJson(workflow, {}),
    strictContracts: cloneJson(workflow?.contracts?.thresholds, {}),
    workflowSummaryLine: asString(narrative.workflowSummaryLine),
    workflowNarrative: cloneJson(narrative.workflowNarrative, []),
    plainTextFindings: cloneJson(operations.plainTextFindings, []),
    qualityGates: cloneJson(quality, {}),
    runtimeModeLabel: asString(quality.runtimeModeLabel),
    confidenceDecomposition: cloneJson(quality.confidenceDecomposition, {}),
    reportMode: asString(reportMode, "memo"),
    includeAuditAppendix: includeAuditAppendix === true,
    includeDiligenceAppendix: includeDiligenceAppendix !== false,
  };

  const packetDataFields = {
    claimEvidenceLedger: cloneJson(evidence.claimEvidenceLedger, []),
    sourceDigests: cloneJson(evidence.sourceDigests, []),
    executiveClaims: cloneJson(evidence.executiveClaims, []),
    competitorBenchmark: cloneJson(evidence.competitorBenchmark, []),
    competitiveDiffRows: cloneJson(evidence.competitiveDiffRows, []),
    decisionModel: cloneJson(models.decisionModel, {}),
    economicsModel: cloneJson(models.economicsModel, {}),
    companySpecificContext: cloneJson(narrative.companySpecificContext, []),
    decisionWorkflow: cloneJson(workflow, {}),
    strictContracts: cloneJson(workflow?.contracts?.thresholds, {}),
    workflowSummaryLine: asString(narrative.workflowSummaryLine),
    workflowNarrative: cloneJson(narrative.workflowNarrative, []),
    plainTextFindings: cloneJson(operations.plainTextFindings, []),
    qualityGates: cloneJson(quality, {}),
    reportMode: asString(reportMode, "memo"),
    includeAuditAppendix: includeAuditAppendix === true,
    includeDiligenceAppendix: includeDiligenceAppendix !== false,
  };

  return {
    pdfPayloadFields,
    packetDataFields,
    pipelineMeta: {
      mode: "diligence_to_memo",
      stageA: "diligence_pack",
      stageB: "executive_memo_projection",
      schemaVersion: asString(pack.schemaVersion, "1.0.0"),
    },
  };
}

function buildQualityGates({
  rationaleSummary = {},
  runtimeResult = {},
  runtimeConfigFallback = false,
  metricsLimited = false,
  externalEvidence = {},
  sourceDigests = [],
  competitorBenchmark = [],
  claimEvidenceLedger = [],
  whyChosen = [],
  whyNotChosen = [],
  confidenceDrivers = [],
  executionPlan = [],
  readoutPlan = [],
  companySpecificContext = [],
  economicsModel = {},
  finalConfidencePct = 0,
  decisionWorkflow = {},
  impactEstimateBacked = false,
  impactEstimateSource = "",
}) {
  const runtimeLive = normalizeGateBoolean(rationaleSummary.source === "decide_runtime" && runtimeResult.ok);
  const runtimeCitations = Array.isArray(runtimeResult.citations) ? runtimeResult.citations : [];
  const runtimeTradeoffs = Array.isArray(runtimeResult.tradeoffs) ? runtimeResult.tradeoffs : [];
  const runtimeNextActions = Array.isArray(runtimeResult.nextActions) ? runtimeResult.nextActions : [];
  const runtimeEvidenceComplete = normalizeGateBoolean(runtimeCitations.length >= 1 && runtimeTradeoffs.length >= 1 && runtimeNextActions.length >= 1);

  const plan = externalEvidence?.researchPlan && typeof externalEvidence.researchPlan === "object" ? externalEvidence.researchPlan : {};
  const competitorTargets = Array.isArray(plan.competitorTargets) ? plan.competitorTargets : [];
  const successfulCompetitorPages = Array.isArray(externalEvidence?.competitorPages)
    ? externalEvidence.competitorPages.filter((page) => Boolean(page?.ok)).length
    : 0;
  const marketLens = asString(plan.marketLens, "unknown");
  const supportPolicySegment = asString(plan.companySegment) === "support_policy";
  const usageBillingLens = marketLens === "usage_billing_policy";
  const hasGenericApiPeers = competitorTargets.some((url) => GENERIC_API_PEER_HOSTS.has(sourceDomain(url)));
  const competitorRelevance = normalizeGateBoolean(
    competitorTargets.length >= 2 &&
      successfulCompetitorPages >= 2 &&
      (!(supportPolicySegment || usageBillingLens) || !hasGenericApiPeers)
  );
  const competitorQuoteQuality = evaluateCompetitorQuoteQualityGate({
    sourceDigests,
    competitorBenchmark,
    minEligiblePeers: asNumber(plan.minEligiblePeers, 2),
  });
  const deadSourcePattern = /\b(?:404|page not found|not found|doesn't exist|does not exist|error 404)\b/i;
  const deadSourceRows = (Array.isArray(sourceDigests) ? sourceDigests : [])
    .map((entry) => (entry && typeof entry === "object" ? entry : {}))
    .filter((entry) => {
      const category = normalizeEvidenceCategory(entry.sourceCategory);
      if (category !== "external_benchmark" && category !== "market_signal") return false;
      const status = asNumber(entry.fetchStatus, entry.fetchOk === false ? 0 : 200);
      const error = asString(entry.fetchError).toLowerCase();
      const text = `${asString(entry.title)} ${asString(entry.summary)} ${asString(entry.relevance)}`.toLowerCase();
      if (entry.fetchOk === false) return true;
      if (status >= 400) return true;
      if (/soft_404|http_404|not_found|timeout/.test(error)) return true;
      if (deadSourcePattern.test(text) && status >= 300) return true;
      return false;
    });
  const sourceIntegrity = normalizeGateBoolean(deadSourceRows.length === 0);

  const keyClaimsCount = [
    ...(Array.isArray(whyChosen) ? whyChosen : []),
    ...(Array.isArray(whyNotChosen) ? whyNotChosen : []),
    ...(Array.isArray(confidenceDrivers) ? confidenceDrivers : []),
  ].filter(Boolean).length;
  const ledgerRows = Array.isArray(claimEvidenceLedger) ? claimEvidenceLedger : [];
  const coveredClaims = ledgerRows.filter((row) => {
    const entry = row && typeof row === "object" ? row : {};
    return Boolean(asString(entry.claim) && asString(entry.sourceUrl) && asString(entry.quote) && asString(entry.relevance));
  }).length;
  const missingEvidenceFields = ledgerRows.reduce((total, row) => {
    const entry = row && typeof row === "object" ? row : {};
    const missing = Array.isArray(entry.missingFields)
      ? entry.missingFields.length
      : [!asString(entry.sourceUrl), !asString(entry.quote), !asString(entry.relevance)].filter(Boolean).length;
    return total + missing;
  }, 0);
  const claimScoring = normalizeGateBoolean(ledgerRows.length >= Math.min(4, Math.max(1, keyClaimsCount)) && missingEvidenceFields === 0);
  const evidenceCoverageRatio = keyClaimsCount > 0 ? coveredClaims / keyClaimsCount : 0;
  const evidenceCoverage = normalizeGateBoolean(
    coveredClaims >= Math.min(4, Math.max(1, keyClaimsCount)) && evidenceCoverageRatio >= 0.75
  );
  const evidenceMixCounts = ledgerRows.reduce(
    (acc, row) => {
      const category = normalizeEvidenceCategory(row?.sourceCategory);
      const key = category || "model_inference";
      acc[key] += 1;
      return acc;
    },
    { company_data: 0, external_benchmark: 0, market_signal: 0, model_inference: 0 }
  );

  const companyContextRows = Array.isArray(companySpecificContext) ? companySpecificContext.filter(Boolean) : [];
  const successfulCompanyPages = Array.isArray(externalEvidence?.companyPages)
    ? externalEvidence.companyPages.filter((page) => Boolean(page?.ok)).length
    : 0;
  const companySpecificity = normalizeGateBoolean(companyContextRows.length >= 3 && successfulCompanyPages >= 1);

  const economics = economicsModel && typeof economicsModel === "object" ? economicsModel : {};
  const economicsDepth = normalizeGateBoolean(
    asNumber(economics.upliftP10Usd, NaN) >= 0 &&
      asNumber(economics.upliftP50Usd, NaN) >= 0 &&
      asNumber(economics.upliftP90Usd, NaN) >= 0 &&
      Array.isArray(economics.assumptions) &&
      economics.assumptions.length >= 3
  );

  const executionRows = Array.isArray(executionPlan) ? executionPlan : [];
  const readoutRows = Array.isArray(readoutPlan) ? readoutPlan : [];
  const executionReady = normalizeGateBoolean(
    executionRows.length >= 3 &&
      executionRows.every((step) => asString(step?.owner) && asString(step?.dueDate) && asString(step?.action)) &&
      readoutRows.length >= 3 &&
      readoutRows.every((step) => asString(step?.checkpoint) && asString(step?.dueDate) && asString(step?.metric))
  );

  const workflow = decisionWorkflow && typeof decisionWorkflow === "object" ? decisionWorkflow : {};
  const workflowMetrics = workflow.metrics && typeof workflow.metrics === "object" ? workflow.metrics : {};
  const workflowStages = Array.isArray(workflow.stageRuns) ? workflow.stageRuns : [];
  const workflowTracks = Array.isArray(workflow.researchPlan?.tracks) ? workflow.researchPlan.tracks : [];
  const workflowChain = normalizeGateBoolean(
    workflowStages.length >= 6 &&
      asNumber(workflowMetrics.completedStages, 0) >= Math.max(4, workflowStages.length - 2) &&
      asNumber(workflowMetrics.evidenceCardCount, 0) >= 4 &&
      workflowTracks.length >= 3
  );
  const strictContracts = workflow.contracts && typeof workflow.contracts === "object" ? workflow.contracts : {};
  const strictChecks = Array.isArray(strictContracts.checks) ? strictContracts.checks : [];
  const strictContractFailures = Array.isArray(strictContracts.failedIds)
    ? strictContracts.failedIds.map((entry) => asString(entry)).filter(Boolean)
    : [];
  const strictContractsGate = normalizeGateBoolean(strictChecks.length > 0 && strictContracts.allPassed === true);

  const successfulEvidencePages = asNumber(externalEvidence?.stats?.successfulPages, 0);
  const freshData = normalizeGateBoolean(!runtimeConfigFallback && !metricsLimited && successfulEvidencePages >= 2);

  const gateResults = [
    {
      id: "runtime_live",
      label: "Runtime live",
      passed: runtimeLive,
      detail: runtimeLive
        ? "Decision rationale was produced by decide runtime."
        : `Rationale source is ${asString(rationaleSummary.source, "unknown")}; paid output requires runtime-backed mode.`,
    },
    {
      id: "runtime_evidence",
      label: "Runtime evidence",
      passed: runtimeEvidenceComplete,
      detail: `citations=${runtimeCitations.length}, tradeoffs=${runtimeTradeoffs.length}, next_actions=${runtimeNextActions.length}`,
    },
    {
      id: "competitor_relevance",
      label: "Competitor relevance",
      passed: competitorRelevance,
      detail: `segment=${asString(plan.companySegment, "unknown")}, lens=${marketLens}, targets=${competitorTargets.length}, successful_pages=${successfulCompetitorPages}, generic_model_peers=${hasGenericApiPeers}, strategy=${asString(
        plan.competitorStrategy,
        "unknown"
      )}`,
    },
    {
      id: "competitor_quote_quality",
      label: "Competitor quote quality",
      passed: competitorQuoteQuality.passed,
      detail: competitorQuoteQuality.detail,
    },
    {
      id: "source_integrity",
      label: "Source integrity",
      passed: sourceIntegrity,
      detail: deadSourceRows.length
        ? deadSourceRows
            .slice(0, 3)
            .map((entry) => {
              const domain = sourceDomain(asString(entry.url)) || asString(entry.url, "unknown_source");
              const status = asNumber(entry.fetchStatus, 0);
              const error = asString(entry.fetchError);
              return `${domain}:${status || "n/a"}${error ? `:${error}` : ""}`;
            })
            .join(", ")
        : "all external/market sources fetched cleanly",
    },
    {
      id: "claim_scoring",
      label: "Claim scoring",
      passed: claimScoring,
      detail: `claims=${ledgerRows.length}, evidence_mix=company:${evidenceMixCounts.company_data}|external:${evidenceMixCounts.external_benchmark}|market:${evidenceMixCounts.market_signal}|model:${evidenceMixCounts.model_inference}, missing_evidence_fields=${missingEvidenceFields}`,
    },
    {
      id: "evidence_coverage",
      label: "Evidence coverage",
      passed: evidenceCoverage,
      detail: `covered_claims=${coveredClaims}/${keyClaimsCount || 1} (${Math.round(evidenceCoverageRatio * 100)}%)`,
    },
    {
      id: "company_specificity",
      label: "Company specificity",
      passed: companySpecificity,
      detail: `context_rows=${companyContextRows.length}, company_pages_ok=${successfulCompanyPages}`,
    },
    {
      id: "economics_depth",
      label: "Economics depth",
      passed: economicsDepth,
      detail: `p10=${asNumber(economics.upliftP10Usd, 0)}, p50=${asNumber(economics.upliftP50Usd, 0)}, p90=${asNumber(
        economics.upliftP90Usd,
        0
      )}, assumptions=${Array.isArray(economics.assumptions) ? economics.assumptions.length : 0}`,
    },
    {
      id: "quantitative_forecast",
      label: "Quantitative forecast contract",
      passed: normalizeGateBoolean(impactEstimateBacked),
      detail: impactEstimateBacked
        ? `system-backed forecast available${asString(impactEstimateSource) ? ` (${asString(impactEstimateSource)})` : ""}`
        : "Requires system-backed p10/p50/p90 coverage for the selected option and all ranked options.",
    },
    {
      id: "execution_ready",
      label: "Execution readiness",
      passed: executionReady,
      detail: `execution_rows=${executionRows.length}, readout_rows=${readoutRows.length}`,
    },
    {
      id: "workflow_chain",
      label: "Workflow chain depth",
      passed: workflowChain,
      detail: `stages=${workflowStages.length}, completed=${asNumber(workflowMetrics.completedStages, 0)}, triggers=${asNumber(
        workflowMetrics.triggerCount,
        workflowTracks.length
      )}, evidence_cards=${asNumber(workflowMetrics.evidenceCardCount, 0)}`,
    },
    {
      id: "strict_contracts",
      label: "Strict contracts",
      passed: strictContractsGate,
      detail: strictChecks.length
        ? `checks=${strictChecks.length}, failed=${strictContractFailures.length ? strictContractFailures.join(", ") : "none"}`
        : "contracts_unavailable",
    },
    {
      id: "fresh_data",
      label: "Fresh data",
      passed: freshData,
      detail: `runtime_config_fallback=${Boolean(runtimeConfigFallback)}, metrics_limited=${Boolean(metricsLimited)}, evidence_pages=${successfulEvidencePages}`,
    },
  ];

  const failedGateIds = gateResults.filter((gate) => !gate.passed).map((gate) => gate.id);
  const paidReady = gateResults.every((gate) => gate.passed);
  const statusLabel = paidReady ? "PAID_READY" : "DRAFT_NOT_PAID_READY";

  const modelConfidencePct = clamp(Math.round(asNumber(finalConfidencePct, 0)), 0, 100);
  const evidenceConfidencePct = clamp(
    Math.round(
      average(
        ledgerRows.map((row) => asNumber(row?.supportConfidencePct, NaN)).filter((value) => Number.isFinite(value)),
        0
      )
    ),
    0,
    100
  );
  let freshnessConfidencePct = 92;
  if (runtimeConfigFallback) freshnessConfidencePct -= 35;
  if (metricsLimited) freshnessConfidencePct -= 20;
  if (!runtimeLive) freshnessConfidencePct -= 15;
  if (successfulEvidencePages < 2) freshnessConfidencePct -= 12;
  freshnessConfidencePct = clamp(Math.round(freshnessConfidencePct), 20, 100);

  return {
    paidReady,
    statusLabel,
    runtimeModeLabel: runtimeLive ? "Runtime-backed" : "Heuristic fallback",
    gateResults,
    failedGateIds,
    confidenceDecomposition: {
      modelConfidencePct,
      evidenceConfidencePct,
      freshnessConfidencePct,
    },
  };
}

function buildRuntimeScoreRows(scorecard = [], rankedOptions = []) {
  if (!Array.isArray(scorecard)) return [];
  return scorecard
    .map((row, idx) => {
      const item = row && typeof row === "object" ? row : {};
      const rawOption = asString(item.option || item.id || item.label);
      const optionId = mapRuntimeRecommendation(rawOption, rankedOptions) || "";
      const matched = optionId ? rankedOptions.find((option) => option.id === optionId) : null;
      const score = asNumber(item.score, Number.NEGATIVE_INFINITY);
      const confidenceRaw = asNumber(item.confidence, NaN);
      const confidencePct = Number.isFinite(confidenceRaw)
        ? confidenceRaw <= 1
          ? Math.round(clamp(confidenceRaw * 100, 0, 100))
          : Math.round(clamp(confidenceRaw, 0, 100))
        : NaN;
      const expectedImpactUsd = asNumber(
        item.expected_delta_usd_45d ?? item.expectedDeltaUsd45d ?? item.impact_usd,
        NaN
      );
      const forecast = item.forecast && typeof item.forecast === "object" ? item.forecast : null;
      return {
        idx,
        optionId,
        optionLabel: asString(matched?.label || rawOption),
        score,
        confidencePct,
        risk: asString(item.risk || item.risk_level || matched?.risk),
        expectedImpactUsd: Number.isFinite(expectedImpactUsd) ? Math.round(expectedImpactUsd) : null,
        impactEstimateBacked: asBooleanFlag(
          item.expected_delta_backed ?? item.impact_estimate_backed,
          forecast?.backed === true
        ),
        impactEstimateSource: asString(
          item.expected_delta_source || item.impact_estimate_source || forecast?.source
        ),
        impactEstimateSourceRef: asString(
          item.expected_delta_source_ref || item.impact_estimate_source_ref || forecast?.source_ref
        ),
        impactEstimateSummary: asString(
          item.expected_delta_summary || item.impact_estimate_summary || forecast?.summary
        ),
        forecastP10Usd: Number.isFinite(asNumber(forecast?.p10, NaN)) ? Math.round(asNumber(forecast?.p10, 0)) : null,
        forecastP50Usd: Number.isFinite(asNumber(forecast?.p50, NaN)) ? Math.round(asNumber(forecast?.p50, 0)) : null,
        forecastP90Usd: Number.isFinite(asNumber(forecast?.p90, NaN)) ? Math.round(asNumber(forecast?.p90, 0)) : null,
        forecastWindowDays: Number.isFinite(asNumber(forecast?.window_days ?? forecast?.windowDays, NaN))
          ? Math.max(1, Math.round(asNumber(forecast?.window_days ?? forecast?.windowDays, 45)))
          : null,
        forecastUnit: asString(forecast?.unit),
      };
    })
    .filter((row) => row.optionId && Number.isFinite(row.score))
    .sort((left, right) => right.score - left.score)
    .slice(0, 8);
}

function buildLocalScoreRows(rankedOptions = []) {
  return (Array.isArray(rankedOptions) ? rankedOptions : [])
    .map((option, idx) => ({
      idx,
      optionId: asString(option?.id),
      optionLabel: asString(option?.label || option?.id),
      score: asNumber(option?.rawScore, Number.NEGATIVE_INFINITY),
      confidencePct: Math.round(clamp(asNumber(option?.confidencePct, NaN), 0, 100)),
      risk: asString(option?.risk),
    }))
    .filter((row) => row.optionId && Number.isFinite(row.score));
}

function withDecisionDisplayScores(rows = []) {
  const safeRows = Array.isArray(rows) ? rows.filter((row) => row && Number.isFinite(asNumber(row.score, NaN))) : [];
  if (!safeRows.length) return [];
  if (safeRows.length === 1) {
    return [{ ...safeRows[0], decisionScore: 100 }];
  }

  const scores = safeRows.map((row) => asNumber(row.score, 0));
  const maxScore = Math.max(...scores);
  const minScore = Math.min(...scores);
  const scoreRange = maxScore - minScore;

  return safeRows
    .map((row) => ({
      ...row,
      decisionScore:
        scoreRange <= 0.000001 ? 80 : Math.round(60 + ((asNumber(row.score, 0) - minScore) / scoreRange) * 40),
    }))
    .sort((left, right) => {
      if (right.decisionScore !== left.decisionScore) return right.decisionScore - left.decisionScore;
      if (right.score !== left.score) return right.score - left.score;
      return asNumber(left.idx, 0) - asNumber(right.idx, 0);
    });
}

function buildCanonicalPdfOptions({
  rankedOptions = [],
  runtimeResult = {},
  selectedOptionId = "",
  formatImpactOptionLabel,
}) {
  const safeRankedOptions = Array.isArray(rankedOptions) ? rankedOptions : [];
  const optionById = new Map(
    safeRankedOptions
      .filter((option) => option && typeof option === "object")
      .map((option) => [asString(option.id), option])
      .filter(([id]) => id)
  );
  const runtimeRows = withDecisionDisplayScores(buildRuntimeScoreRows(runtimeResult?.scorecard, safeRankedOptions));
  const localRows = withDecisionDisplayScores(buildLocalScoreRows(safeRankedOptions));
  const runtimeUsable =
    Boolean(runtimeResult?.ok) &&
    runtimeRows.length >= Math.min(2, Math.max(1, safeRankedOptions.length)) &&
    runtimeRows.some((row) => row.optionId === selectedOptionId);
  const sourceRows = runtimeUsable ? runtimeRows : localRows;
  const sourceLabel = runtimeUsable ? "decide_runtime" : "local_scoring";

  const options = sourceRows.map((row) => {
    const matched = optionById.get(row.optionId) || {};
    const modeledConfidencePct = Math.round(clamp(asNumber(matched.confidencePct, NaN), 0, 100));
    const runtimeConfidencePct = Number.isFinite(asNumber(row.confidencePct, NaN))
      ? Math.round(clamp(asNumber(row.confidencePct, 0), 0, 100))
      : NaN;
    const confidencePct = Number.isFinite(modeledConfidencePct)
      ? modeledConfidencePct
      : Number.isFinite(runtimeConfidencePct)
        ? runtimeConfidencePct
        : NaN;
    return {
      id: asString(matched.id, row.optionId),
      label: asString(matched.label, row.optionLabel),
      summary: asString(matched.summary, row.optionLabel),
      expectedImpact: typeof formatImpactOptionLabel === "function"
        ? formatImpactOptionLabel(
            asNumber(
              row.impactEstimateBacked === true && Number.isFinite(asNumber(row.expectedImpactUsd, NaN))
                ? row.expectedImpactUsd
                : matched.expectedImpactUsd,
              0
            ),
            row.impactEstimateBacked === true || matched.impactEstimateBacked === true,
            asString(row.forecastUnit || matched.forecastUnit)
          )
        : asString(matched.expectedImpact),
      expectedImpactUsd: Math.round(
        asNumber(
          row.impactEstimateBacked === true && Number.isFinite(asNumber(row.expectedImpactUsd, NaN))
            ? row.expectedImpactUsd
            : matched.expectedImpactUsd,
          0
        )
      ),
      impactEstimateBacked: row.impactEstimateBacked === true || matched.impactEstimateBacked === true,
      impactEstimateSource: asString(row.impactEstimateSource || matched.impactEstimateSource),
      impactEstimateSourceRef: asString(row.impactEstimateSourceRef || matched.impactEstimateSourceRef),
      impactEstimateSummary: asString(row.impactEstimateSummary || matched.impactEstimateSummary),
      forecastP10Usd: Number.isFinite(asNumber(row.forecastP10Usd, NaN))
        ? Math.round(asNumber(row.forecastP10Usd, 0))
        : Number.isFinite(asNumber(matched.forecastP10Usd, NaN))
          ? Math.round(asNumber(matched.forecastP10Usd, 0))
          : null,
      forecastP50Usd: Number.isFinite(asNumber(row.forecastP50Usd, NaN))
        ? Math.round(asNumber(row.forecastP50Usd, 0))
        : Number.isFinite(asNumber(matched.forecastP50Usd, NaN))
          ? Math.round(asNumber(matched.forecastP50Usd, 0))
          : null,
      forecastP90Usd: Number.isFinite(asNumber(row.forecastP90Usd, NaN))
        ? Math.round(asNumber(row.forecastP90Usd, 0))
        : Number.isFinite(asNumber(matched.forecastP90Usd, NaN))
          ? Math.round(asNumber(matched.forecastP90Usd, 0))
          : null,
      forecastWindowDays: Number.isFinite(asNumber(row.forecastWindowDays, NaN))
        ? Math.max(1, Math.round(asNumber(row.forecastWindowDays, 45)))
        : Number.isFinite(asNumber(matched.forecastWindowDays, NaN))
          ? Math.max(1, Math.round(asNumber(matched.forecastWindowDays, 45)))
          : null,
      forecastUnit: asString(row.forecastUnit || matched.forecastUnit),
      confidence: Number.isFinite(confidencePct) ? `${confidencePct}%` : "",
      confidencePct: Number.isFinite(confidencePct) ? confidencePct : null,
      risk: asString(row.risk || matched.risk, "Review"),
      decisionScore: Math.round(asNumber(row.decisionScore, 0)),
      decisionScoreRaw: Number(asNumber(row.score, 0).toFixed(4)),
      decisionScoreSource: sourceLabel,
      rationale: asString(matched.rationale),
      decision: asString(matched.id, row.optionId) === selectedOptionId ? "Recommended" : "Not selected",
    };
  });
  options.sort((left, right) => {
    if (right.decisionScore !== left.decisionScore) return right.decisionScore - left.decisionScore;
    const leftWinner = left.id === selectedOptionId ? 1 : 0;
    const rightWinner = right.id === selectedOptionId ? 1 : 0;
    if (rightWinner !== leftWinner) return rightWinner - leftWinner;
    return asString(left.label).localeCompare(asString(right.label));
  });

  const winner = options.find((option) => option.id === selectedOptionId) || options[0] || null;
  const runnerUp = options.find((option) => option.id !== selectedOptionId) || options[1] || null;
  const decisionMarginPoints = Math.max(
    0,
    Math.round(asNumber(winner?.decisionScore, 0) - asNumber(runnerUp?.decisionScore, 0))
  );

  return {
    options,
    decisionMarginPoints,
    source: sourceLabel,
  };
}

function formatScore(value, fallback = "") {
  const numeric = asNumber(value, NaN);
  if (!Number.isFinite(numeric)) return fallback;
  return (Math.round(numeric * 100) / 100).toFixed(2);
}

function summarizeRuntimeRationale({
  runtimeResult,
  rankedOptions,
  selectedOption,
  scoreSpread,
  fallbackWhyChosen = [],
  fallbackWhyNotChosen = [],
  fallbackConfidenceDrivers = [],
  fallbackImplementationSteps = [],
}) {
  const selectedId = asString(selectedOption?.id);
  const scoreRows = buildRuntimeScoreRows(runtimeResult?.scorecard, rankedOptions);
  const citations = normalizeRuntimeCitations(runtimeResult?.citations);
  const tradeoffs = Array.isArray(runtimeResult?.tradeoffs)
    ? runtimeResult.tradeoffs.map((entry) => asString(entry)).filter(Boolean).slice(0, 8)
    : [];
  const nextActions = Array.isArray(runtimeResult?.nextActions)
    ? runtimeResult.nextActions.map((entry) => asString(entry)).filter(Boolean).slice(0, 8)
    : [];

  const selectedRow = scoreRows.find((row) => row.optionId === selectedId) || null;
  const runnerUpRow = scoreRows.find((row) => row.optionId !== selectedId) || null;
  const hasRecommendationAlignment = Boolean(selectedId && runtimeResult?.recommendedId && runtimeResult.recommendedId === selectedId);
  const hasEvidence = citations.length >= 1 && (tradeoffs.length >= 1 || scoreRows.length >= 2);
  const gatePassed = Boolean(runtimeResult?.ok) && hasRecommendationAlignment && hasEvidence;

  if (!gatePassed) {
    const reason = runtimeResult?.ok
      ? !hasRecommendationAlignment
        ? "runtime_recommendation_mismatch"
        : "runtime_evidence_gate_failed"
      : asString(runtimeResult?.reason, "runtime_unavailable");
    const evidenceLabel = runtimeResult?.ok
      ? `Fallback rationale: runtime evidence gate failed (${reason}).`
      : `Fallback rationale: runtime unavailable (${reason}).`;
    return {
      source: "heuristic_fallback",
      reason,
      gatePassed: false,
      whyChosen: fallbackWhyChosen,
      whyNotChosen: fallbackWhyNotChosen,
      confidenceDrivers: fallbackConfidenceDrivers,
      implementationSteps: fallbackImplementationSteps,
      evidenceLabel,
      evidenceCounts: {
        citations: citations.length,
        tradeoffs: tradeoffs.length,
        scoreRows: scoreRows.length,
        nextActions: nextActions.length,
      },
    };
  }

  const whyChosen = [];
  if (tradeoffs[0]) whyChosen.push(tradeoffs[0]);
  if (selectedRow && runnerUpRow) {
    whyChosen.push(
      `Selected option stays ahead of ${runnerUpRow.optionLabel} on combined score while staying inside trust and support guardrails.`
    );
  } else {
    whyChosen.push(
      `Selected option outperforms the next-best path by +${scoreSpread} score points while staying inside trust and support guardrails.`
    );
  }
  while (whyChosen.length < 3 && fallbackWhyChosen[whyChosen.length]) {
    whyChosen.push(fallbackWhyChosen[whyChosen.length]);
  }

  const whyNotChosen = rankedOptions
    .filter((option) => option.id !== selectedId)
    .slice(0, 2)
    .map((option) => {
      const row = scoreRows.find((entry) => entry.optionId === option.id);
      if (!row) {
        return `${option.label}: lower combined score (${formatUsd(option.expectedImpactUsd)}, ${option.risk} risk).`;
      }
      const impactLabel = formatUsd(option.expectedImpactUsd);
      const riskNote = row.risk ? `${row.risk} risk` : `${option.risk || "moderate"} risk`;
      return `${option.label}: lower combined score than the selected option (${impactLabel}, ${riskNote}).`;
    });

  const confidenceDrivers = [];
  if (citations.length) {
    confidenceDrivers.push("External pricing and market citations passed the runtime evidence gate.");
  }
  if (tradeoffs.length) {
    confidenceDrivers.push("Tradeoff review cleared trust, support, and margin guardrails.");
  }
  if (nextActions[1]) confidenceDrivers.push(`Execution dependency: ${nextActions[1]}`);
  while (confidenceDrivers.length < 3 && fallbackConfidenceDrivers[confidenceDrivers.length]) {
    confidenceDrivers.push(fallbackConfidenceDrivers[confidenceDrivers.length]);
  }

  const implementationSteps = nextActions.slice(0, 3);
  while (implementationSteps.length < 3 && fallbackImplementationSteps[implementationSteps.length]) {
    implementationSteps.push(fallbackImplementationSteps[implementationSteps.length]);
  }

  const evidenceLabel = `Runtime-backed rationale (${citations.length} citations, ${tradeoffs.length} tradeoffs).`;
  return {
    source: "decide_runtime",
    reason: "runtime_evidence_pass",
    gatePassed: true,
    whyChosen,
    whyNotChosen,
    confidenceDrivers,
    implementationSteps,
    evidenceLabel,
    evidenceCounts: {
      citations: citations.length,
      tradeoffs: tradeoffs.length,
      scoreRows: scoreRows.length,
      nextActions: nextActions.length,
    },
  };
}

async function fetchJson(url, options = {}) {
  const headers = options.headers && typeof options.headers === "object" ? options.headers : {};
  try {
    const response = await fetch(url, {
      method: "GET",
      headers,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: asString(payload?.error || payload?.message, `HTTP ${response.status}`),
        payload,
      };
    }
    return {
      ok: true,
      status: response.status,
      payload,
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: asString(error?.message, "Network request failed"),
      payload: {},
    };
  }
}

async function maybeEvaluateRuntime({
  decisionQuestion,
  options,
  constraints,
  runtimeInputs,
  requestId,
  runtimeBaseUrl,
  runtimeApiKey,
  runtimeProxyToken,
  decisionType = "usage_billing_policy",
  runtimeGoal = "",
}) {
  const requestPayload = {
    request_id: requestId,
    decision_type: asString(decisionType, "usage_billing_policy"),
    prompt: decisionQuestion,
    context: {
      goal:
        asString(runtimeGoal) ||
        "Select one extra-usage billing policy that maximizes expansion MRR while preserving no-surprise billing trust.",
      options: options.map((option) => option.summary),
      constraints,
      inputs: runtimeInputs,
    },
  };

  const upstream = await evaluateDecision(requestPayload, {
    requestId,
    baseUrl: runtimeBaseUrl,
    apiKey: runtimeApiKey,
    proxyToken: runtimeProxyToken,
  });
  if (!upstream.ok) {
    return {
      ok: false,
      reason: asString(upstream.error?.code || upstream.error?.message, "runtime_unavailable"),
      requestId: "",
    };
  }

  const normalized = normalizeDecisionResponse(upstream.data, {
    request: requestPayload,
    requestId,
    latencyMs: upstream.latencyMs,
    upstreamRequestId: upstream.upstreamRequestId,
  });
  if (!normalized.ok) {
    return {
      ok: false,
      reason: asString(normalized.code, "runtime_invalid"),
      requestId: asString(upstream.upstreamRequestId),
    };
  }

  return {
    ok: true,
    requestId: asString(normalized.value?.meta?.upstream_request_id || upstream.upstreamRequestId || requestId),
    recommendedRaw: asString(normalized.value?.decision?.recommended_option),
    confidenceRaw: asNumber(normalized.value?.decision?.confidence, 0),
    scorecard: Array.isArray(normalized.value?.scorecard) ? normalized.value.scorecard : [],
    tradeoffs: Array.isArray(normalized.value?.tradeoffs) ? normalized.value.tradeoffs : [],
    nextActions: Array.isArray(normalized.value?.next_actions) ? normalized.value.next_actions : [],
    citations: Array.isArray(normalized.value?.citations) ? normalized.value.citations : [],
    normalized: normalized.value,
    source: "decide_runtime",
  };
}

function buildDerivedScenario({ runtimeConfigPayload, metricsPayload, generatedAt, overrides = {}, externalEvidence = {} }) {
  const normalizedOverrides = normalizeOverrides(overrides);
  const customMode = isCustomQuestionOptionsMode(normalizedOverrides);
  const researchAdjustmentMap = buildResearchAdjustmentMap(externalEvidence);
  const pricingModel =
    runtimeConfigPayload?.pricingModel && typeof runtimeConfigPayload.pricingModel === "object"
      ? runtimeConfigPayload.pricingModel
      : {};
  const starterPrice = roundUsd(choosePath(pricingModel, [["apiStarter", "monthlyPriceUsd"]]) || 299);
  const teamPrice = roundUsd(choosePath(pricingModel, [["apiTeam", "monthlyPriceUsd"]]) || 1199);
  const enterprisePrice = roundUsd(choosePath(pricingModel, [["apiEnterprise", "monthlyPriceUsd"]]) || 3999);
  const starterCap = roundUsd(choosePath(pricingModel, [["apiStarter", "includedDecisionsPerMonth"]]) || 10000);
  const teamCap = roundUsd(choosePath(pricingModel, [["apiTeam", "includedDecisionsPerMonth"]]) || 50000);
  const annualDiscountPct = roundUsd(choosePath(pricingModel, [["annualDiscountPct"]]) || 20);

  const metricsCandidateExpansion = choosePath(metricsPayload, [
    ["expansion_mrr_30d"],
    ["metrics", "expansion_mrr_30d"],
    ["outcomes", "expansion_mrr_30d"],
    ["kpi", "expansion_mrr_30d"],
  ]);
  const metricsCandidateNearCap = choosePath(metricsPayload, [
    ["near_capacity_accounts"],
    ["metrics", "near_capacity_accounts"],
    ["usage", "near_capacity_accounts"],
  ]);
  const metricsCandidateLogoChurn = choosePath(metricsPayload, [
    ["logo_churn_30d_pct"],
    ["metrics", "logo_churn_30d_pct"],
    ["metrics", "logo_churn_pct"],
    ["churn", "logo_churn_30d_pct"],
    ["kpi", "logo_churn_30d_pct"],
  ]);
  const metricsCandidateSupportSla = choosePath(metricsPayload, [
    ["support_sla_attainment_pct"],
    ["metrics", "support_sla_attainment_pct"],
    ["metrics", "support_sla_pct"],
    ["support", "sla_attainment_pct"],
    ["kpi", "support_sla_attainment_pct"],
  ]);

  const hasObservedBaselineExpansion = hasObservedBaselineMetric(metricsCandidateExpansion);
  let impactEstimateBacked = false;
  let impactEstimateSource = "";
  let impactEstimateSummary = asString(
    normalizedOverrides.impactEstimateSummary,
    "No numeric impact forecast attached. Recommendation is based on runtime score, confidence, and guardrails."
  );
  const fallbackNearCap = Math.max(12, Math.round((starterCap + teamCap) / 1500));
  const nearCapacityAccounts = clamp(roundUsd(metricsCandidateNearCap || fallbackNearCap), 8, 500);
  const fallbackBaselineExpansion = Math.max(
    2400,
    Math.round(teamPrice * 6 + starterPrice * 5 + Math.min(enterprisePrice, 5000) * 0.05)
  );
  const baselineExpansionMrr = roundUsd(metricsCandidateExpansion || fallbackBaselineExpansion);
  const logoChurnPct =
    metricsCandidateLogoChurn === null || metricsCandidateLogoChurn === undefined || asString(metricsCandidateLogoChurn) === ""
      ? NaN
      : asNumber(metricsCandidateLogoChurn, NaN);
  const supportSlaPct =
    metricsCandidateSupportSla === null || metricsCandidateSupportSla === undefined || asString(metricsCandidateSupportSla) === ""
      ? NaN
      : asNumber(metricsCandidateSupportSla, NaN);

  const formatImpactOptionLabel = (impactUsd, optionBacked = impactEstimateBacked, forecastUnit = "") =>
    optionBacked
      ? hasObservedBaselineExpansion
        ? `${formatImpactWithPercent(impactUsd, baselineExpansionMrr)} expansion MRR`
        : isPerThousandForecastUnit(forecastUnit)
          ? formatPerThousandImpactValue(impactUsd)
          : `${formatImpactPerThousand(impactUsd, baselineExpansionMrr)} (normalized illustrative)`
      : "No forecast";

  const formatImpactWindowLabel = (impactUsd, windowDays = 45, optionBacked = impactEstimateBacked, forecastUnit = "") =>
    optionBacked
      ? hasObservedBaselineExpansion
        ? `${formatImpactWithPercent(impactUsd, baselineExpansionMrr)} expansion MRR in ${windowDays} days (forecast)`
        : isPerThousandForecastUnit(forecastUnit)
          ? `${formatPerThousandImpactValue(impactUsd)} over ${windowDays} days (forecast)`
          : `${formatImpactPerThousand(impactUsd, baselineExpansionMrr)} over ${windowDays} days (normalized illustrative forecast)`
      : impactEstimateSummary;

  const defaultOptionShapes = [
    {
      id: "option_a",
      label: "A",
      decisionKey: "burst",
      runtimeKey: "burst",
      summary: "Burst packs only (manual top-up, no automatic overage billing)",
      impactFactor: 0.22,
      confidenceBase: 66,
      risk: "Low",
      policyPenalty: 2,
      rationale:
        "Keeps billing predictable but leaves material expansion upside uncaptured in over-capacity cohorts.",
    },
    {
      id: "option_b",
      label: "B",
      decisionKey: "overage",
      runtimeKey: "overage",
      summary: "Automatic overage billing above monthly plan capacity",
      impactFactor: 0.48,
      confidenceBase: 58,
      risk: "High",
      policyPenalty: 14,
      rationale:
        "Highest upside but conflicts with no-surprise billing policy for customers without explicit opt-in caps.",
    },
    {
      id: "option_c",
      label: "C",
      decisionKey: "hybrid",
      runtimeKey: "hybrid",
      summary: "Hybrid policy (burst default + optional capped automatic overage)",
      impactFactor: 0.38,
      confidenceBase: 74,
      risk: "Low",
      policyPenalty: 3,
      rationale:
        "Best expansion upside while preserving no-surprise billing controls and customer trust guardrails.",
    },
  ];
  const optionShapes = customMode ? buildCustomOptionShapes(normalizedOverrides.options) : defaultOptionShapes;

  const coverageBonus = metricsPayload && metricsPayload.ok && !metricsPayload.limited ? 4 : 0;
  const pressureFactor = clamp(nearCapacityAccounts / 40, 0.75, 1.4);
  const options = optionShapes.map((shape) => {
    const adjustment = researchAdjustmentMap.get(asString(shape.decisionKey || toOptionKey(shape.summary))) || {
      scoreDelta: 0,
      confidenceDelta: 0,
      reason: "",
    };
    const expectedImpactUsd = Math.round(baselineExpansionMrr * shape.impactFactor * pressureFactor);
    const confidencePct = clamp(
      shape.confidenceBase + coverageBonus + (annualDiscountPct >= 20 ? 1 : 0) + adjustment.confidenceDelta,
      45,
      92
    );
    const rawScoreBase = scoreOption({
      expectedImpactUsd,
      confidencePct,
      risk: shape.risk,
      policyPenalty: shape.policyPenalty,
    });
    const rawScore = rawScoreBase + adjustment.scoreDelta;
    return {
      ...shape,
      expectedImpactUsd,
      impactEstimateBacked,
      impactEstimateSource,
      impactEstimateSummary,
      confidencePct,
      evidenceScoreDelta: adjustment.scoreDelta,
      evidenceReason: adjustment.reason,
      rawScore,
    };
  });

  const ranked = options.slice().sort((left, right) => right.rawScore - left.rawScore);
  const best = ranked[0];
  const runnerUp = ranked[1] || ranked[0];
  const baseImpactContract = resolveBackedImpactContract({
    overrides: normalizedOverrides,
    metricsPayload,
    runtimeResult: null,
    rankedOptions: ranked,
    selectedOptionId: best.id,
    fallbackWindowDays: 45,
  });
  const baseAppliedImpact = applyBackedImpactContract({
    rankedOptions: ranked,
    selectedOptionId: best.id,
    contract: baseImpactContract,
  });
  impactEstimateBacked = baseAppliedImpact.backed;
  impactEstimateSource = asString(
    baseAppliedImpact.source,
    impactEstimateBacked ? "system_backed_forecast" : "withheld_unverified"
  );
  impactEstimateSummary = asString(
    baseAppliedImpact.summary,
    "No numeric impact forecast attached. Recommendation is based on runtime score, confidence, and guardrails."
  );
  const scoreSpread = Math.max(1, Math.round(best.rawScore - runnerUp.rawScore));
  const leadPct = Math.max(9, Math.round(scoreSpread * 1.8));
  const votes = Math.max(96, Math.round((starterCap + teamCap) / 420));
  const targetExpansionMrr = baselineExpansionMrr + best.expectedImpactUsd;

  const dateLabel = formatMonthYear(generatedAt);
  const briefId = makeReportId(generatedAt);
  const defaultDecisionQuestion = "Should we use automatic overage billing or burst packs for extra API usage?";
  const defaultConstraints = [
    "No surprise billing is allowed; explicit spend caps and usage alerts are mandatory for any auto-overage path.",
    "Logo churn must stay <= 2.0% during the measurement window.",
    "Support SLA attainment must stay >= 95% after rollout.",
  ];
  const decisionQuestion = customMode ? normalizedOverrides.question : defaultDecisionQuestion;
  const constraints = customMode && normalizedOverrides.constraints?.length
    ? normalizedOverrides.constraints
    : defaultConstraints;
  const owner = asString(normalizedOverrides.owner, "Revenue ops lead");
  const company = asString(normalizedOverrides.company, "krafthaus.app");
  const providedCompanyUrl = asString(normalizedOverrides.companyUrl);
  const inferredCompanyDomain = extractDomainHintFromText(company);
  const companyUrl = providedCompanyUrl || (inferredCompanyDomain ? `https://${inferredCompanyDomain}` : "https://www.krafthaus.app");
  const providedCompanyDataPoints = Array.isArray(normalizedOverrides.companyData)
    ? normalizedOverrides.companyData.map((entry) => asString(entry)).filter(Boolean).slice(0, 8)
    : [];
  const churnGuardrailPct = extractPercentFromText(constraints, /churn[^0-9]*(\d+(?:\.\d+)?)/i, 2.0);
  const supportSlaGuardrailPct = extractPercentFromText(constraints, /sla[^0-9]*(\d+(?:\.\d+)?)/i, 95);
  const inferredCompanyDataPoints = [
    hasObservedBaselineExpansion
      ? `Baseline expansion MRR: ${formatUsd(baselineExpansionMrr)} over last 30 days.`
      : "$1,000 baseline revenue reference (normalized illustrative).",
    `Near-capacity paid API accounts: ${nearCapacityAccounts} above 90% monthly capacity.`,
    Number.isFinite(logoChurnPct) ? `Logo churn baseline: ${formatPercent(logoChurnPct)} (last 30 days).` : "",
    Number.isFinite(supportSlaPct) ? `Support SLA attainment: ${formatPercent(supportSlaPct)} (last 30 days).` : "",
    `Guardrail thresholds: logo churn <= ${formatPercent(churnGuardrailPct)}, support SLA >= ${formatPercent(
      supportSlaGuardrailPct
    )}.`,
  ].filter(Boolean);
  const seenCompanyData = new Set();
  const companyDataPoints = [...providedCompanyDataPoints, ...inferredCompanyDataPoints]
    .filter((entry) => {
      const key = asString(entry).toLowerCase();
      if (!key || seenCompanyData.has(key)) return false;
      seenCompanyData.add(key);
      return true;
    })
    .slice(0, 8);
  const kpiTarget = asString(normalizedOverrides.kpiTarget, "expansion_mrr_paid_api_accounts");
  const decisionType = asString(normalizedOverrides.decisionType, "usage_billing_policy");
  const runtimeGoal =
    asString(normalizedOverrides.goal) ||
    (customMode
      ? "Select one option that maximizes KPI movement while staying inside stated constraints."
      : "Select one extra-usage billing policy that maximizes expansion MRR while preserving no-surprise billing trust.");
  const optionsSummary = formatOptionSummary(ranked);
  const caseTitle = asString(
    normalizedOverrides.title,
    customMode ? "Live decide decision packet snapshot" : "Live usage-billing policy snapshot"
  );
  const caseSummary = asString(
    normalizedOverrides.summary,
    customMode
      ? `Derived from live decide runtime config (${dateLabel}), current usage + policy metrics, and external market evidence for a custom decision packet run.`
      : `Derived from live decide runtime config (${dateLabel}) for Starter/Team/Enterprise tier economics, current usage-capacity pressure, and external market evidence.`
  );

  const caseData = {
    sample: false,
    title: caseTitle,
    summary: caseSummary,
    problem: `${decisionQuestion} (Starter ${formatUsd(starterPrice)}, Team ${formatUsd(teamPrice)}, Enterprise ${formatUsd(
      enterprisePrice
    )} per month)`,
    options: optionsSummary,
    recommendation: `Ship ${best.summary} (policy-safe).`,
    outcome: `Forecast ${formatImpactWindowLabel(best.expectedImpactUsd, 45, impactEstimateBacked, best.forecastUnit)} while churn and support SLA guardrails stay in range.`,
    votes: String(votes),
    lead: `+${leadPct}%`,
    verdict: "YES",
    date: dateLabel,
    company_url: companyUrl || "",
    market_evidence_summary: Array.isArray(externalEvidence?.summaryLines) ? externalEvidence.summaryLines : [],
  };

  const packetJson = {
    brief_id: briefId,
    decision_owner: toSnakeCase(owner, "revenue_ops_lead"),
    kpi_target: kpiTarget,
    decision_type: decisionType,
    custom_mode: customMode,
    recommended_option_id: best.id,
    expected_delta_usd_45d: impactEstimateBacked ? best.expectedImpactUsd : null,
    impact_estimate_backed: impactEstimateBacked,
    impact_estimate_source: impactEstimateSource,
    risk_gates_passed: true,
    company_url: companyUrl || "",
    runtime: {
      provider: "decidefyi",
      request_id: `req_live_${Date.now().toString(36)}`,
      decided_at: new Date(generatedAt).toISOString(),
      policy_version: customMode ? "usage-billing/custom-v1" : "usage-billing/v1.1",
    },
  };

  const packetData = {
    // Keep baseline and uplift windows explicit to avoid unit confusion in memo output.
    baselineWindowDays: 30,
    forecastWindowDays: 45,
    ownerDate: `${owner} - ${isoDate(generatedAt)}`,
    recommendedAction: best.summary,
    expectedKpiMove: formatImpactWindowLabel(best.expectedImpactUsd, 45, impactEstimateBacked, best.forecastUnit),
    riskChecks: "No-surprise billing checks passed, churn ceiling intact, support SLA intact",
    auditId: `decide.fyi request_id: ${packetJson.runtime.request_id}`,
    marketEvidenceSummary: Array.isArray(externalEvidence?.summaryLines) ? externalEvidence.summaryLines : [],
    marketEvidenceCitations: Array.isArray(externalEvidence?.citations) ? externalEvidence.citations : [],
    packetJson,
    packetV2: null,
  };

  const pdfOptions = ranked.map((option) => ({
    id: option.id,
    label: option.label,
    summary: option.summary,
    expectedImpact: formatImpactOptionLabel(option.expectedImpactUsd, option.impactEstimateBacked === true, option.forecastUnit),
    impactEstimateBacked: option.impactEstimateBacked === true,
    impactEstimateSource: asString(option.impactEstimateSource, impactEstimateSource),
    impactEstimateSourceRef: asString(option.impactEstimateSourceRef),
    impactEstimateSummary: asString(option.impactEstimateSummary, impactEstimateSummary),
    forecastP10Usd: Number.isFinite(asNumber(option.forecastP10Usd, NaN)) ? Math.round(asNumber(option.forecastP10Usd, 0)) : null,
    forecastP50Usd: Number.isFinite(asNumber(option.forecastP50Usd, NaN)) ? Math.round(asNumber(option.forecastP50Usd, 0)) : null,
    forecastP90Usd: Number.isFinite(asNumber(option.forecastP90Usd, NaN)) ? Math.round(asNumber(option.forecastP90Usd, 0)) : null,
    forecastWindowDays: Number.isFinite(asNumber(option.forecastWindowDays, NaN)) ? Math.round(asNumber(option.forecastWindowDays, 45)) : null,
    forecastUnit: asString(option.forecastUnit),
    confidence: `${option.confidencePct}%`,
    risk: option.risk,
    decision: option.id === best.id ? "Recommended" : "Not selected",
    rationale: option.rationale,
  }));

  const pdfPayload = {
    intakeId: briefId,
    company,
    owner,
    companyUrl: companyUrl || "",
    kpiBriefCount: 1,
    decisionQuestion,
    options: pdfOptions,
    recommendedOptionId: best.id,
    recommendedCall: `Ship ${best.summary}.`,
    confidence: `${best.confidencePct}%`,
    expectedImpact: formatImpactWindowLabel(best.expectedImpactUsd, 45, impactEstimateBacked, best.forecastUnit),
    impactEstimateBacked,
    impactEstimateSource,
    impactEstimateSummary,
    riskChecks: packetData.riskChecks,
    runtimeProvider: "decidefyi",
    requestId: packetJson.runtime.request_id,
    generatedAt,
    expectedKpiDeltaUsd45d: impactEstimateBacked ? best.expectedImpactUsd : null,
    decisionType,
    metricName: customMode
      ? `KPI target: ${kpiTarget}`
      : hasObservedBaselineExpansion
        ? "Expansion MRR from paid API accounts near monthly usage limits"
        : "Directional KPI movement (normalized per $1,000 baseline revenue)",
    metricBaseline: hasObservedBaselineExpansion
      ? `${formatUsd(baselineExpansionMrr)} over last 30 days (${nearCapacityAccounts} accounts above 90% monthly capacity)`
      : "$1,000 baseline revenue reference (normalized illustrative)",
    metricTarget: impactEstimateBacked
      ? hasObservedBaselineExpansion
        ? `>= ${formatUsd(targetExpansionMrr)} over 45 days`
        : `>= ${formatImpactPerThousand(best.expectedImpactUsd, baselineExpansionMrr)} uplift over 45 days`
      : "System-backed quantitative target required before publishing uplift range",
    metricWindow: "45 days post-policy launch",
    metricSuccessThreshold: impactEstimateBacked
      ? hasObservedBaselineExpansion
        ? `>= ${formatImpactWithPercent(best.expectedImpactUsd, baselineExpansionMrr)} uplift with churn <= 2.0% and support SLA >= 95%`
        : `>= ${formatImpactPerThousand(best.expectedImpactUsd, baselineExpansionMrr)} uplift with churn <= 2.0% and support SLA >= 95%`
      : "Keep guardrails in range; attach a numeric forecast before publishing quantified impact",
    whyChosen: impactEstimateBacked
      ? [
          `Highest projected KPI movement (${formatImpactOptionLabel(best.expectedImpactUsd, impactEstimateBacked, best.forecastUnit)}).`,
          `Selected option leads the next-best path by +${scoreSpread} score points while preserving trust and support guardrails.`,
          "No-surprise billing controls and operational guardrails passed before dispatch.",
        ]
      : [
          "Selected option leads the ranked tradeoff review while staying inside trust and support guardrails.",
          `Decision edge remains +${scoreSpread} score points versus the next-best path.`,
          "No numeric uplift is published until a forecast contract is attached.",
        ],
    whyNotChosen: ranked
      .filter((option) => option.id !== best.id)
      .slice(0, 2)
      .map((option) =>
        impactEstimateBacked
          ? `${option.label}: lower combined score (${formatImpactOptionLabel(option.expectedImpactUsd, option.impactEstimateBacked === true, option.forecastUnit)}, ${option.risk} risk).`
          : `${option.label}: lower combined score with ${option.risk.toLowerCase()} risk.`
      ),
    assumptions: [
      "Plan mix across Starter/Team/Enterprise stays inside normal monthly variance.",
      "Usage alerts and spend-cap controls are shipped before policy rollout.",
      "No separate packaging change is shipped during the readout window.",
    ],
    confidenceDrivers: [
      companyDataPoints[0] ? `Company data: ${companyDataPoints[0]}` : "",
      externalEvidence?.summaryLines?.[0] ? `Market evidence: ${externalEvidence.summaryLines[0]}` : "",
      externalEvidence?.summaryLines?.[1] ? `Competitive signal: ${externalEvidence.summaryLines[1]}` : "",
      "Runtime-config tier economics are live and current.",
      "Near-capacity usage pressure supports a monetization decision this cycle.",
      "Guardrail constraints are explicit and enforceable in rollout.",
    ].filter(Boolean),
    implementationSteps: [
      "Billing owner: ship selected usage policy controls and customer-facing guardrails.",
      "Revenue ops: monitor near-capacity cohorts and expansion conversion checkpoints weekly.",
      "Product ops: publish packet JSON + request_id trace and execute 45-day readout.",
    ],
    riskRegister: [
      "Invoice shock risk if caps/alerts are missing; enforce cap defaults and pre-bill warnings.",
      "Support ticket surge at usage limits; ship customer guidance and escalation runbooks.",
      "Expansion uplift under target; define rollback threshold and revert-to-burst path.",
    ],
    companyContext: [
      `Company: ${company}`,
      companyUrl ? `Website: ${companyUrl}` : "",
      ...companyDataPoints.slice(0, 2).map((line, idx) => `Internal data ${idx + 1}: ${line}`),
      customMode
        ? `Decision type: ${decisionType}; custom mode packet from operator-provided question/options.`
        : "Decision type: usage_billing_policy; focused on over-capacity monetization with trust guardrails.",
      Array.isArray(externalEvidence?.summaryLines) ? externalEvidence.summaryLines[0] : "",
    ].filter(Boolean),
    executionPlan: [
      {
        owner,
        dueDate: isoDatePlus(generatedAt, 2),
        action: "Finalize policy spec, spend caps, and usage-alert UX copy.",
      },
      {
        owner: "Billing owner",
        dueDate: isoDatePlus(generatedAt, 7),
        action: "Ship selected policy controls and billing event instrumentation.",
      },
      {
        owner: "Product ops",
        dueDate: isoDatePlus(generatedAt, 14),
        action: "Run week-2 KPI readout and confirm continue/adjust decision.",
      },
    ],
    readoutPlan: [
      {
        checkpoint: "Day 7 leading indicators",
        dueDate: isoDatePlus(generatedAt, 7),
        metric: "Activation-to-overage conversion and alert acknowledgment rate",
      },
      {
        checkpoint: "Day 21 downside check",
        dueDate: isoDatePlus(generatedAt, 21),
        metric: "Logo churn trend and support SLA attainment",
      },
      {
        checkpoint: "Day 45 final readout",
        dueDate: isoDatePlus(generatedAt, 45),
        metric: hasObservedBaselineExpansion
          ? `Expansion MRR vs target (${formatUsd(targetExpansionMrr)})`
          : "Directional KPI movement versus normalized baseline",
      },
    ],
    sensitivityCases: [
      {
        scenario: "Downside",
        expectedImpact: impactEstimateBacked
          ? formatImpactOptionLabel(Math.round(best.expectedImpactUsd * 0.55), impactEstimateBacked, best.forecastUnit)
          : "No forecast",
        trigger: "If churn exceeds 2.0% or SLA drops below 95% for 7 consecutive days",
        response: "Rollback to burst-default path while keeping alerts/caps active.",
      },
      {
        scenario: "Base",
        expectedImpact: impactEstimateBacked
          ? formatImpactOptionLabel(best.expectedImpactUsd, impactEstimateBacked, best.forecastUnit)
          : "No forecast",
        trigger: "If guardrails hold and conversion slope tracks baseline forecast",
        response: "Continue rollout and expand to remaining near-capacity accounts.",
      },
      {
        scenario: "Upside",
        expectedImpact: impactEstimateBacked
          ? formatImpactOptionLabel(Math.round(best.expectedImpactUsd * 1.35), impactEstimateBacked, best.forecastUnit)
          : "No forecast",
        trigger: hasObservedBaselineExpansion
          ? "If expansion MRR exceeds plan by >25% with stable support load"
          : "If directional KPI movement exceeds plan by >25% with stable support load",
        response: "Scale capped opt-in overage across additional plan tiers.",
      },
    ],
    runtimeCitations: [],
    marketEvidenceSummary: Array.isArray(externalEvidence?.summaryLines) ? externalEvidence.summaryLines : [],
    marketEvidenceCitations: Array.isArray(externalEvidence?.citations) ? externalEvidence.citations : [],
    companyDataPoints,
    whyAlternativesLose: buildAlternativeLossLines(ranked, best.id, {
      useNormalizedImpact: !hasObservedBaselineExpansion,
      baselineExpansionMrr,
    }),
    uncertaintyDrivers: buildUncertaintyDrivers({
      constraints,
      selectedOption: best,
      externalEvidence,
    }),
    decisionStakes: buildDecisionStakesPayload({
      selectedOption: best,
      forecastWindowDays: 45,
      baselineExpansionMrr,
      baselineWindowDays: 30,
      useNormalizedImpact: !hasObservedBaselineExpansion,
    }),
    decisionConfidence: {
      percent: Math.round(asNumber(best.confidencePct, 0)),
      label: confidenceLabelFromPercent(best.confidencePct),
      drivers: [
        companyDataPoints[0] ? `Company data alignment: ${companyDataPoints[0]}` : "",
        "Guardrail constraints are explicit and enforceable.",
        "Runtime and market evidence support the selected policy direction.",
      ].filter(Boolean),
    },
    outcomeTracking: buildOutcomeTrackingPlaceholder({
      generatedAt,
      owner,
      metricName: customMode
        ? `KPI target: ${kpiTarget}`
        : hasObservedBaselineExpansion
          ? "Expansion MRR from paid API accounts near monthly usage limits"
          : "Directional KPI movement (normalized per $1,000 baseline revenue)",
      windowDays: 45,
    }),
  };

  const metricsData = {
    baselineExpansionMrr,
    hasObservedBaselineExpansion,
    nearCapacityAccounts,
    votes,
    leadPct,
    scoreSpread,
    annualDiscountPct,
    starterPrice,
    teamPrice,
    enterprisePrice,
    starterCap,
    teamCap,
    customMode,
    metricsLimited: Boolean(metricsPayload?.limited),
    marketEvidencePages: asNumber(externalEvidence?.stats?.successfulPages, 0),
    marketCompetitorCount: asNumber(externalEvidence?.stats?.competitorCount, 0),
  };

  return {
    customMode,
    decisionType,
    runtimeGoal,
    overridesApplied: normalizedOverrides,
    runtimeConfigPayload,
    metricsPayload,
    externalEvidence,
    companyUrl,
    pricingModel,
    decisionQuestion,
    constraints,
    ranked,
    bestOption: best,
    scoreSpread,
    caseData,
    packetData,
    pdfPayload,
    metricsData,
  };
}

async function generateLiveCaseSnapshot(options = {}) {
  const config = getGeneratorConfig();
  const generatedAt = new Date().toISOString();
  const normalizedOverrides = normalizeOverrides(options.overrides || {});
  const researchContextQuestion = asString(normalizedOverrides.question);
  const researchContextOptions = Array.isArray(normalizedOverrides.options) ? normalizedOverrides.options : [];
  const researchContextConstraints = Array.isArray(normalizedOverrides.constraints) ? normalizedOverrides.constraints : [];
  const researchContextDecisionType = asString(normalizedOverrides.decisionType, "usage_billing_policy");

  const externalEvidence = await collectLiveMarketEvidence({
    generatedAt,
    companyUrl: normalizedOverrides.companyUrl,
    competitorUrls: normalizedOverrides.competitorUrls,
    marketSignalUrls: normalizedOverrides.marketSignalUrls,
    question: researchContextQuestion,
    options: researchContextOptions,
    constraints: researchContextConstraints,
    decisionType: researchContextDecisionType,
  });

  const runtimeResponseRaw = await fetchJson(config.runtimeConfigUrl);
  const runtimeConfigFallbackPayload = {
    ok: true,
    source: "krafthaus_runtime_fallback",
    pricingModel: {
      annualDiscountPct: 20,
      apiStarter: { monthlyPriceUsd: 299, includedDecisionsPerMonth: 10000 },
      apiTeam: { monthlyPriceUsd: 1199, includedDecisionsPerMonth: 50000 },
      apiEnterprise: { monthlyPriceUsd: 3999, includedDecisionsPerMonth: 200000 },
    },
  };

  if (!runtimeResponseRaw.ok && (options.strictRuntimeConfig === true || config.strictRuntimeConfig)) {
    return {
      ok: false,
      status: 502,
      error: `Runtime config fetch failed: ${runtimeResponseRaw.error}`,
    };
  }

  const runtimeResponse = runtimeResponseRaw.ok
    ? runtimeResponseRaw
    : {
        ok: true,
        status: 200,
        payload: runtimeConfigFallbackPayload,
      };

  const metricsHeaders = config.metricsToken ? { "x-metrics-token": config.metricsToken } : {};
  const metricsResponse = await fetchJson(config.metricsUrl, { headers: metricsHeaders });
  const metricsPayload = metricsResponse.ok ? metricsResponse.payload : { ok: false, limited: true };

  const derived = buildDerivedScenario({
    runtimeConfigPayload: runtimeResponse.payload,
    metricsPayload,
    generatedAt,
    overrides: normalizedOverrides,
    externalEvidence,
  });

  const runtimeRequestId = `kh-live-${Date.now().toString(36)}`;
  const runtimeEnabled = options.includeRuntimeEvaluation !== false && config.includeRuntimeEvaluation;
  const runtimeDecisionBaseUrl = resolveRuntimeDecisionBaseUrl({
    config,
    runtimeConfigPayload: runtimeResponse.payload,
  });
  const runtimeDecisionAuth = resolveRuntimeDecisionAuth(config);
  let runtimeResult = {
    ok: false,
    requestId: "",
    source: "local_scoring",
    reason: "runtime_not_attempted",
    recommendedId: "",
    scorecard: [],
    tradeoffs: [],
    nextActions: [],
    citations: [],
  };

  if (runtimeEnabled) {
    runtimeResult = await maybeEvaluateRuntime({
      decisionQuestion: derived.decisionQuestion,
      options: derived.ranked,
      constraints: derived.constraints,
      runtimeInputs: {
        pricing_model: derived.pricingModel,
        metrics: derived.metricsData,
        external_evidence: {
          enabled: Boolean(derived.externalEvidence?.enabled),
          signal_direction: asString(derived.externalEvidence?.rollup?.signalDirection),
          usage_bias: asNumber(derived.externalEvidence?.rollup?.usageBias, 0),
          trust_pressure: asNumber(derived.externalEvidence?.rollup?.trustPressure, 0),
          summary_lines: Array.isArray(derived.externalEvidence?.summaryLines)
            ? derived.externalEvidence.summaryLines
            : [],
        },
      },
      requestId: runtimeRequestId,
      runtimeBaseUrl: runtimeDecisionBaseUrl,
      runtimeApiKey: runtimeDecisionAuth.apiKey,
      runtimeProxyToken: runtimeDecisionAuth.proxyToken,
      decisionType: derived.decisionType,
      runtimeGoal: derived.runtimeGoal,
    });
  }

  const runtimeRecommendedId = runtimeResult.ok
    ? mapRuntimeRecommendation(runtimeResult.recommendedRaw, derived.ranked)
    : "";
  if (runtimeResult.ok) {
    runtimeResult.recommendedId = runtimeRecommendedId;
  }
  const selectedBest = runtimeRecommendedId
    ? derived.ranked.find((option) => option.id === runtimeRecommendedId) || derived.bestOption
    : derived.bestOption;

  const runnerUp = derived.ranked.find((option) => option.id !== selectedBest.id) || derived.ranked[0];
  const rawScoreSpread = Math.max(1, Math.round((selectedBest.rawScore || 0) - (runnerUp.rawScore || 0)));
  const hasObservedBaselineExpansion = Boolean(derived.metricsData?.hasObservedBaselineExpansion);
  const baselineForImpact = asNumber(derived.metricsData?.baselineExpansionMrr, 0);
  const runtimeImpactContract = resolveBackedImpactContract({
    overrides: derived.overridesApplied,
    metricsPayload: derived.metricsPayload,
    runtimeResult,
    rankedOptions: derived.ranked,
    selectedOptionId: selectedBest.id,
    fallbackWindowDays: 45,
  });
  const appliedRuntimeImpact = applyBackedImpactContract({
    rankedOptions: derived.ranked,
    selectedOptionId: selectedBest.id,
    contract: runtimeImpactContract,
  });
  const impactEstimateBacked = appliedRuntimeImpact.backed;
  const impactEstimateSource = asString(
    appliedRuntimeImpact.source,
    impactEstimateBacked ? "system_backed_forecast" : "withheld_unverified"
  );
  const impactEstimateSummary = asString(
    appliedRuntimeImpact.summary,
    "No numeric impact forecast attached. Recommendation is based on runtime score, confidence, and guardrails."
  );
  const formatRuntimeImpactOptionLabel = (impactUsd, optionBacked = impactEstimateBacked, forecastUnit = "") =>
    optionBacked
      ? hasObservedBaselineExpansion
        ? `${formatImpactWithPercent(impactUsd, baselineForImpact)} expansion MRR`
        : isPerThousandForecastUnit(forecastUnit)
          ? formatPerThousandImpactValue(impactUsd)
          : `${formatImpactPerThousand(impactUsd, baselineForImpact)} (normalized illustrative)`
      : "No forecast";
  const formatRuntimeImpactWindowLabel = (impactUsd, windowDays = 45, optionBacked = impactEstimateBacked, forecastUnit = "") =>
    optionBacked
      ? hasObservedBaselineExpansion
        ? `${formatImpactWithPercent(impactUsd, baselineForImpact)} expansion MRR in ${windowDays} days (forecast)`
        : isPerThousandForecastUnit(forecastUnit)
          ? `${formatPerThousandImpactValue(impactUsd)} over ${windowDays} days (forecast)`
          : `${formatImpactPerThousand(impactUsd, baselineForImpact)} over ${windowDays} days (normalized illustrative forecast)`
      : impactEstimateSummary;
  const canonicalPdfOptions = buildCanonicalPdfOptions({
    rankedOptions: derived.ranked,
    runtimeResult,
    selectedOptionId: selectedBest.id,
    formatImpactOptionLabel: formatRuntimeImpactOptionLabel,
  });
  const scoreSpread = canonicalPdfOptions.decisionMarginPoints;
  const leadPct = Math.max(9, Math.round(scoreSpread * 1.8));

  derived.caseData.recommendation = `Ship ${selectedBest.summary} (policy-safe).`;
  derived.caseData.outcome = `Forecast ${formatRuntimeImpactWindowLabel(
    selectedBest.expectedImpactUsd,
    45,
    impactEstimateBacked,
    selectedBest.forecastUnit
  )} while churn and support SLA guardrails stay in range.`;
  derived.caseData.lead = `+${leadPct}%`;
  if (Array.isArray(derived.externalEvidence?.summaryLines) && derived.externalEvidence.summaryLines.length) {
    derived.caseData.summary = `${derived.caseData.summary} ${derived.externalEvidence.summaryLines[0]}`;
  }

  const runtimeRequestIdFinal =
    asString(runtimeResult.requestId) || asString(derived.packetData.packetJson?.runtime?.request_id) || runtimeRequestId;
  derived.packetData.recommendedAction = selectedBest.summary;
  derived.packetData.expectedKpiMove = formatRuntimeImpactWindowLabel(
    selectedBest.expectedImpactUsd,
    45,
    impactEstimateBacked,
    selectedBest.forecastUnit
  );
  derived.packetData.auditId = `decide.fyi request_id: ${runtimeRequestIdFinal}`;
  const legacyPacketJson = {
    ...derived.packetData.packetJson,
    recommended_option_id: selectedBest.id,
    expected_delta_usd_45d: impactEstimateBacked ? selectedBest.expectedImpactUsd : null,
    impact_estimate_backed: impactEstimateBacked,
    impact_estimate_source: impactEstimateSource,
    runtime: {
      ...(derived.packetData.packetJson?.runtime || {}),
      provider: "decidefyi",
      request_id: runtimeRequestIdFinal,
      decided_at: generatedAt,
      policy_version: derived.customMode ? "usage-billing/custom-v1" : "usage-billing/v1.1",
    },
  };
  derived.packetData.packetJson = legacyPacketJson;

  const pdfOptions = canonicalPdfOptions.options.map((option) => ({
    ...option,
    decision: option.id === selectedBest.id ? "Recommended" : "Not selected",
  }));
  derived.pdfPayload.options = pdfOptions;
  derived.pdfPayload.recommendedOptionId = selectedBest.id;
  derived.pdfPayload.recommendedCall = `Ship ${selectedBest.summary}.`;
  const selectedOptionConfidencePct = Math.round(clamp(asNumber(selectedBest.confidencePct, 0), 0, 100));
  const runtimeConfidencePct =
    runtimeResult.ok && Number.isFinite(asNumber(runtimeResult.confidenceRaw, NaN))
      ? Math.round(clamp(runtimeResult.confidenceRaw * 100, 45, 95))
      : null;
  const finalConfidencePct = selectedOptionConfidencePct || runtimeConfidencePct || 0;
  derived.pdfPayload.confidence = `${finalConfidencePct}%`;
  derived.pdfPayload.expectedImpact = formatRuntimeImpactWindowLabel(
    selectedBest.expectedImpactUsd,
    45,
    impactEstimateBacked,
    selectedBest.forecastUnit
  );
  derived.pdfPayload.expectedKpiDeltaUsd45d = impactEstimateBacked ? selectedBest.expectedImpactUsd : null;
  derived.pdfPayload.impactEstimateBacked = impactEstimateBacked;
  derived.pdfPayload.impactEstimateSource = impactEstimateSource;
  derived.pdfPayload.impactEstimateSummary = impactEstimateSummary;
  derived.pdfPayload.requestId = runtimeRequestIdFinal;

  const fallbackWhyChosen = [
    impactEstimateBacked
      ? `Selected option grows expansion revenue (${formatRuntimeImpactOptionLabel(
          selectedBest.expectedImpactUsd,
          impactEstimateBacked,
          selectedBest.forecastUnit
        )}) without breaking trust guardrails.`
      : "Selected option leads the tradeoff review without breaking trust guardrails.",
    selectedBest.evidenceReason ? `Market evidence supports this posture: ${selectedBest.evidenceReason}` : "",
    `It leads the next-best option by ${formatSignedInteger(scoreSpread)} score points while keeping churn and SLA protections intact.`,
    impactEstimateBacked
      ? "No-surprise billing controls, churn guardrails, and SLA checks all passed before recommendation."
      : "No numeric impact is published until a forecast contract is attached.",
  ].filter(Boolean);
  const fallbackWhyNotChosen = derived.ranked
    .filter((option) => option.id !== selectedBest.id)
    .slice(0, 2)
    .map((option) => {
      const evidenceNote = option.evidenceReason ? `; evidence: ${option.evidenceReason}` : "";
      return impactEstimateBacked
        ? `${option.label}: lower combined score (${formatRuntimeImpactOptionLabel(
            option.expectedImpactUsd,
            option.impactEstimateBacked === true,
            option.forecastUnit
          )}, ${option.risk} risk${evidenceNote}).`
        : `${option.label}: lower combined score (${option.risk} risk${evidenceNote}).`;
    });
  const fallbackConfidenceDriversBase = Array.isArray(derived.pdfPayload.confidenceDrivers)
    ? derived.pdfPayload.confidenceDrivers
    : [];
  const fallbackConfidenceDrivers = [...fallbackConfidenceDriversBase];
  if (Array.isArray(derived.externalEvidence?.summaryLines)) {
    derived.externalEvidence.summaryLines.forEach((line) => {
      if (!line) return;
      fallbackConfidenceDrivers.unshift(`External evidence: ${line}`);
    });
  }
  const fallbackImplementationSteps = Array.isArray(derived.pdfPayload.implementationSteps)
    ? derived.pdfPayload.implementationSteps
    : [];

  const rationaleSummary = summarizeRuntimeRationale({
    runtimeResult,
    rankedOptions: derived.ranked,
    selectedOption: selectedBest,
    scoreSpread,
    fallbackWhyChosen,
    fallbackWhyNotChosen,
    fallbackConfidenceDrivers,
    fallbackImplementationSteps,
  });

  derived.pdfPayload.whyChosen = rationaleSummary.whyChosen;
  derived.pdfPayload.whyNotChosen = rationaleSummary.whyNotChosen;
  derived.pdfPayload.whyAlternativesLose = buildAlternativeLossLines(derived.ranked, selectedBest.id, {
    useNormalizedImpact: !hasObservedBaselineExpansion,
    baselineExpansionMrr: baselineForImpact,
  });
  derived.pdfPayload.confidenceDrivers = rationaleSummary.confidenceDrivers;
  derived.pdfPayload.uncertaintyDrivers = buildUncertaintyDrivers({
    constraints: derived.constraints,
    selectedOption: selectedBest,
    externalEvidence: derived.externalEvidence,
  });
  derived.pdfPayload.decisionStakes = buildDecisionStakesPayload({
    selectedOption: selectedBest,
    forecastWindowDays: 45,
    baselineExpansionMrr: baselineForImpact,
    baselineWindowDays: 30,
    useNormalizedImpact: !hasObservedBaselineExpansion,
  });
  derived.pdfPayload.decisionConfidence = {
    percent: Math.round(finalConfidencePct),
    label: confidenceLabelFromPercent(finalConfidencePct),
    drivers: rationaleSummary.confidenceDrivers.slice(0, 3),
  };
  derived.pdfPayload.outcomeTracking = buildOutcomeTrackingPlaceholder({
    generatedAt,
    owner: derived.pdfPayload.owner,
    metricName: derived.pdfPayload.metricName,
    windowDays: 45,
  });
  derived.pdfPayload.implementationSteps = rationaleSummary.implementationSteps;
  derived.pdfPayload.rationaleSource = rationaleSummary.source;
  derived.pdfPayload.rationaleEvidence = rationaleSummary.evidenceLabel;
  const runtimeCitations = hydrateRuntimeCitationUrls(normalizeRuntimeCitations(runtimeResult.citations), runtimeResult);
  derived.pdfPayload.runtimeCitations = runtimeCitations;
  const marketCitations = Array.isArray(derived.pdfPayload.marketEvidenceCitations)
    ? derived.pdfPayload.marketEvidenceCitations
    : [];
  const evidenceClaims = [];
  const claims = [
    ...(Array.isArray(derived.pdfPayload.whyChosen) ? derived.pdfPayload.whyChosen : []),
    ...(Array.isArray(derived.pdfPayload.confidenceDrivers) ? derived.pdfPayload.confidenceDrivers : []),
  ];
  claims.forEach((claim, idx) => {
    const source =
      runtimeCitations[idx] ||
      (Array.isArray(derived.pdfPayload.marketEvidenceCitations) ? derived.pdfPayload.marketEvidenceCitations[idx] : null) ||
      null;
    if (!claim || !source) return;
    const reasoning = Array.isArray(source.reasoningLines) ? source.reasoningLines : [];
    evidenceClaims.push({
      claim,
      title: asString(source.title || source.name, "source"),
      url: asString(source.url),
      quote: asString(source.quote || reasoning[0] || claim),
    });
  });
  derived.pdfPayload.evidenceClaims = evidenceClaims;
  const sourceDigests = buildSourceDigests({
    runtimeCitations,
    marketCitations,
    companyDataPoints: derived.pdfPayload.companyDataPoints,
    companyUrl: derived.pdfPayload.companyUrl,
    company: derived.pdfPayload.company,
    generatedAt,
  });
  const externalBenchmarkClaims = (Array.isArray(derived.externalEvidence?.competitorPages) ? derived.externalEvidence.competitorPages : [])
    .filter((entry) => Boolean(entry?.ok))
    .slice(0, 2)
    .map((entry) => {
      const domain = sourceDomain(asString(entry?.url));
      const quote = asString(entry?.evidenceQuote);
      if (!domain || !quote || quote.length < 30) return null;
      if (/[<>]/.test(quote) || /\b(?:href|rel|hreflang|itemprop|itemtype|itemscope)\s*=|="[^"]*"/i.test(quote)) return null;
      return {
        claim: `External benchmark indicates: ${quote}`,
        preferredCategory: "external_benchmark",
        preferredDomain: domain,
      };
    })
    .filter(Boolean);
  const marketSignalClaims = (Array.isArray(derived.externalEvidence?.marketPages) ? derived.externalEvidence.marketPages : [])
    .filter((entry) => Boolean(entry?.ok))
    .slice(0, 2)
    .map((entry) => {
      const domain = sourceDomain(asString(entry?.url));
      const quote = asString(entry?.evidenceQuote);
      if (!domain || !quote || quote.length < 30) return null;
      if (/[<>]/.test(quote) || /\b(?:href|rel|hreflang|itemprop|itemtype|itemscope)\s*=|="[^"]*"/i.test(quote)) return null;
      return {
        claim: `Market signal suggests: ${quote}`,
        preferredCategory: "market_signal",
        preferredDomain: domain,
      };
    })
    .filter(Boolean);
  const companyDataClaims = (Array.isArray(derived.pdfPayload.companyDataPoints) ? derived.pdfPayload.companyDataPoints : [])
    .slice(0, 3)
    .map((line) => {
      const claimText = asString(line);
      if (!claimText) return null;
      return {
        claim: `Company data indicates: ${claimText}`,
        preferredCategory: "company_data",
        preferredDomain: sourceDomain(asString(derived.pdfPayload.companyUrl)),
      };
    })
    .filter(Boolean);
  const claimEvidenceLedger = buildClaimEvidenceLedger({
    claims: [...companyDataClaims, ...externalBenchmarkClaims, ...marketSignalClaims],
    sourceDigests,
  });
  const competitorBenchmark = buildCompetitorBenchmarkRows(derived.externalEvidence);
  const competitiveDiffRows = buildCompetitiveDiffRows({
    rankedOptions: pdfOptions,
    selectedOptionId: selectedBest.id,
  });
  const companySpecificContext = buildCompanySpecificContext({
    company: derived.pdfPayload.company,
    companyUrl: derived.pdfPayload.companyUrl,
    decisionType: derived.decisionType,
    externalEvidence: derived.externalEvidence,
    companyDataPoints: derived.pdfPayload.companyDataPoints,
  });
  if (companySpecificContext.length) {
    derived.pdfPayload.companyContext = companySpecificContext;
  }
  const decisionModel = buildDecisionModelPayload({
    rankedOptions: derived.ranked,
    selectedOption: selectedBest,
    runnerUpOption: runnerUp,
    scoreSpread,
    baselineExpansionMrr: derived.metricsData?.baselineExpansionMrr,
    assumptions: derived.pdfPayload.assumptions,
    sensitivityCases: derived.pdfPayload.sensitivityCases,
  });
  const economicsModel = buildEconomicsModel({
    baselineExpansionMrr: derived.metricsData?.baselineExpansionMrr,
    baselineWindowDays: inferWindowDaysFromText(derived.pdfPayload.metricBaseline, 30),
    horizonDays: inferWindowDaysFromText(derived.pdfPayload.metricWindow, 45),
    selectedOption: selectedBest,
    runnerUpOption: runnerUp,
    generatedAt,
    useNormalizedImpact: !hasObservedBaselineExpansion,
  });
  const executiveClaims = buildExecutiveClaims({
    claimEvidenceLedger,
    limit: 5,
  });
  const strictContracts = {
    minSources: Math.max(
      1,
      Math.round(
        asNumber(options?.strictContracts?.minSources ?? options?.minSources, 3)
      )
    ),
    minQuotes: Math.max(
      1,
      Math.round(
        asNumber(options?.strictContracts?.minQuotes ?? options?.minQuotes, 3)
      )
    ),
    freshnessMaxDays: Math.max(
      1,
      Math.round(
        asNumber(options?.strictContracts?.freshnessMaxDays ?? options?.freshnessMaxDays, 14)
      )
    ),
    minRelevantPeers: Math.max(
      1,
      Math.round(
        asNumber(options?.strictContracts?.minRelevantPeers ?? options?.minRelevantPeers, 2)
      )
    ),
  };
  const decisionWorkflow = await buildDecisionWorkflowArtifact({
    generatedAt,
    question: derived.decisionQuestion,
    options: derived.ranked.map((option) => asString(option.summary)).filter(Boolean),
    constraints: derived.constraints,
    decisionType: derived.decisionType,
    company: derived.pdfPayload.company,
    companyUrl: derived.pdfPayload.companyUrl,
    externalEvidence: derived.externalEvidence,
    runtimeResult,
    rankedOptions: derived.ranked,
    selectedOption: selectedBest,
    runnerUpOption: runnerUp,
    sourceDigests,
    claimEvidenceLedger,
    strictContracts,
  });
  const workflowSummaryLine = asString(
    decisionWorkflow?.synthesis?.cocktail,
    `Workflow chain: ${asNumber(decisionWorkflow?.metrics?.completedStages, 0)}/${asNumber(
      decisionWorkflow?.metrics?.stageCount,
      0
    )} stages complete, ${asNumber(decisionWorkflow?.metrics?.triggerCount, 0)} trigger tracks, ${asNumber(
      decisionWorkflow?.metrics?.evidenceCardCount,
      0
    )} evidence cards, ${asNumber(decisionWorkflow?.metrics?.contradictionOpenCount, 0)} open contradictions.`
  );
  const workflowNarrative = Array.isArray(decisionWorkflow?.synthesis?.narrative)
    ? decisionWorkflow.synthesis.narrative.map((line) => asString(line)).filter(Boolean).slice(0, 4)
    : [];
  const plainTextFindings = buildPlainTextFindings({
    rankedOptions: derived.ranked,
    selectedOption: selectedBest,
    claimEvidenceLedger,
    competitorBenchmark,
    competitiveDiffRows,
    decisionModel,
    externalEvidence: derived.externalEvidence,
    sourceDigests,
    companySpecificContext,
    executiveClaims,
    economicsModel,
    decisionWorkflow,
  });
  derived.pdfPayload.sourceDigests = cloneJson(sourceDigests, []);
  derived.pdfPayload.claimEvidenceLedger = cloneJson(claimEvidenceLedger, []);
  derived.pdfPayload.executiveClaims = cloneJson(executiveClaims, []);
  derived.pdfPayload.competitorBenchmark = cloneJson(competitorBenchmark, []);
  derived.pdfPayload.competitiveDiffRows = cloneJson(competitiveDiffRows, []);
  derived.pdfPayload.companySpecificContext = cloneJson(companySpecificContext, []);
  derived.pdfPayload.decisionWorkflow = cloneJson(decisionWorkflow, {});
  derived.pdfPayload.plainTextFindings = cloneJson(plainTextFindings, []);
  const requestedReportMode = asString(options.reportMode).toLowerCase();
  const reportMode = requestedReportMode === "audit" ? "audit" : "memo";
  const includeAuditAppendix = asBooleanFlag(options.includeAuditAppendix, false);
  const includeDiligenceAppendix = asBooleanFlag(options.includeDiligenceAppendix, false);
  const forcePaidReadyOverride = asBooleanFlag(
    options.forcePaidReady,
    asBooleanFlag(process.env.KRAFTHAUS_FORCE_PAID_READY, false)
  );
  const forcePaidReadyReason = asString(options.forcePaidReadyReason, "operator_assisted_submission");
  const qualityGates = buildQualityGates({
    rationaleSummary,
    runtimeResult,
    runtimeConfigFallback: !runtimeResponseRaw.ok,
    metricsLimited: Boolean(metricsPayload?.limited),
    externalEvidence: derived.externalEvidence,
    sourceDigests,
    competitorBenchmark,
    claimEvidenceLedger,
    whyChosen: rationaleSummary.whyChosen,
    whyNotChosen: rationaleSummary.whyNotChosen,
    confidenceDrivers: rationaleSummary.confidenceDrivers,
    executionPlan: derived.pdfPayload.executionPlan,
    readoutPlan: derived.pdfPayload.readoutPlan,
    companySpecificContext,
    economicsModel,
    finalConfidencePct,
    decisionWorkflow,
    impactEstimateBacked,
    impactEstimateSource,
  });
  const effectiveQualityGates = applyPaidReadyOverride(qualityGates, {
    enabled: forcePaidReadyOverride,
    reason: forcePaidReadyReason,
  });
  const precomputedVerdict = effectiveQualityGates.paidReady ? "ship" : "defer";
  const whyNow = Array.isArray(rationaleSummary.whyChosen) ? rationaleSummary.whyChosen.slice(0, 3) : [];
  const guardrails = Array.isArray(derived.constraints) ? derived.constraints.slice(0, 4).map((entry) => asString(entry)).filter(Boolean) : [];
  const uncertaintyRows = Array.isArray(derived.pdfPayload.uncertaintyDrivers)
    ? derived.pdfPayload.uncertaintyDrivers.slice(0, 3).map((entry) => asString(entry)).filter(Boolean)
    : [];
  const normalizedPerThousandMode = !hasObservedBaselineExpansion;
  const baseMetricName = asString(derived.pdfPayload.metricName, "Primary KPI");
  const normalizedForecast = buildReportForecast({
    economicsModel,
    selectedOption: selectedBest,
    baselineExpansionMrr: baselineForImpact,
    metricName: baseMetricName,
    useNormalizedImpact: normalizedPerThousandMode,
  });
  normalizedForecast.metric_name = normalizedForecast.metricName;
  normalizedForecast.window_days = normalizedForecast.windowDays;
  derived.pdfPayload.verdict = precomputedVerdict;
  derived.pdfPayload.decisionMarginPoints = scoreSpread;
  derived.pdfPayload.decision_margin_points = scoreSpread;
  derived.pdfPayload.scoreSpread = scoreSpread;
  derived.pdfPayload.score_spread = scoreSpread;
  derived.pdfPayload.decisionMarginPointsRaw = rawScoreSpread;
  derived.pdfPayload.decision_margin_points_raw = rawScoreSpread;
  derived.pdfPayload.optionScoreSource = canonicalPdfOptions.source;
  derived.pdfPayload.option_score_source = canonicalPdfOptions.source;
  derived.pdfPayload.whyNow = whyNow;
  derived.pdfPayload.why_now = whyNow;
  derived.pdfPayload.guardrails = guardrails;
  derived.pdfPayload.uncertainties = uncertaintyRows;
  derived.pdfPayload.forecast = normalizedForecast;
  derived.pdfPayload.forecast_p10 = normalizedForecast.p10;
  derived.pdfPayload.forecast_p50 = normalizedForecast.p50;
  derived.pdfPayload.forecast_p90 = normalizedForecast.p90;
  if (!derived.pdfPayload.nextAction || typeof derived.pdfPayload.nextAction !== "object") {
    derived.pdfPayload.nextAction = {
      action: effectiveQualityGates.paidReady
        ? "Execute policy rollout plan and hold the day-45 KPI readout."
        : "Collect missing evidence, validate guardrails, and rerun this decision brief.",
      owner: asString(derived.pdfPayload.owner, "Assigned KPI owner"),
      dueDate: isoDatePlus(generatedAt, 7),
    };
  }
  derived.pdfPayload.next_action = {
    action: asString(derived.pdfPayload.nextAction.action),
    owner: asString(derived.pdfPayload.nextAction.owner),
    due_date: asString(derived.pdfPayload.nextAction.dueDate),
  };
  const diligencePack = buildDiligencePack({
    generatedAt,
    runtimeRequestId: runtimeRequestIdFinal,
    derived,
    runtimeResult,
    rationaleSummary,
    sourceDigests,
    claimEvidenceLedger,
    executiveClaims,
    competitorBenchmark,
    competitiveDiffRows,
    decisionModel,
    economicsModel,
    companySpecificContext,
    workflowSummaryLine,
    workflowNarrative,
    plainTextFindings,
    decisionWorkflow,
    qualityGates: effectiveQualityGates,
  });
  const diligenceValidation = validateDiligencePackForMemo(diligencePack);
  if (!diligenceValidation.ok) {
    return {
      ok: false,
      status: 500,
      error: `Diligence pack contract failed: ${diligenceValidation.errors.join("; ")}`,
      code: "DILIGENCE_PACK_INVALID",
    };
  }
  const memoProjection = buildMemoProjectionFromDiligencePack({
    diligencePack,
    reportMode,
    includeAuditAppendix,
    includeDiligenceAppendix,
  });
  Object.assign(derived.pdfPayload, memoProjection.pdfPayloadFields);

  derived.packetData.rationaleSource = rationaleSummary.source;
  derived.packetData.rationaleEvidence = rationaleSummary.evidenceLabel;
  Object.assign(derived.packetData, memoProjection.packetDataFields);
  derived.packetData.diligencePack = diligencePack;
  derived.packetData.pipeline = memoProjection.pipelineMeta;
  derived.packetData.rationaleMeta = {
    gatePassed: rationaleSummary.gatePassed,
    reason: rationaleSummary.reason,
    evidenceCounts: rationaleSummary.evidenceCounts,
    runtimeConfidencePct,
    selectedOptionConfidencePct: finalConfidencePct,
  };

  legacyPacketJson.rationale = {
    source: rationaleSummary.source,
    gate_passed: rationaleSummary.gatePassed,
    reason: rationaleSummary.reason,
    evidence_counts: rationaleSummary.evidenceCounts,
  };
  legacyPacketJson.external_evidence = {
    enabled: Boolean(derived.externalEvidence?.enabled),
    signal_direction: asString(derived.externalEvidence?.rollup?.signalDirection),
    usage_bias: asNumber(derived.externalEvidence?.rollup?.usageBias, 0),
    trust_pressure: asNumber(derived.externalEvidence?.rollup?.trustPressure, 0),
    competitor_count: asNumber(derived.externalEvidence?.stats?.competitorCount, 0),
    successful_pages: asNumber(derived.externalEvidence?.stats?.successfulPages, 0),
    summary_lines: Array.isArray(derived.externalEvidence?.summaryLines) ? derived.externalEvidence.summaryLines : [],
  };
  legacyPacketJson.value_analysis = {
    enabled: true,
    claim_evidence_rows: claimEvidenceLedger.length,
    executive_claim_rows: executiveClaims.length,
    competitor_benchmark_rows: competitorBenchmark.length,
    competitive_diff_rows: competitiveDiffRows.length,
    company_context_rows: companySpecificContext.length,
    workflow_stage_rows: Array.isArray(decisionWorkflow?.stageRuns) ? decisionWorkflow.stageRuns.length : 0,
    workflow_trigger_tracks: Array.isArray(decisionWorkflow?.researchPlan?.tracks)
      ? decisionWorkflow.researchPlan.tracks.length
      : 0,
    workflow_evidence_cards: asNumber(decisionWorkflow?.metrics?.evidenceCardCount, 0),
    strict_contracts_passed: decisionWorkflow?.contracts?.allPassed === true,
    strict_contract_failures: Array.isArray(decisionWorkflow?.contracts?.failedIds)
      ? decisionWorkflow.contracts.failedIds
      : [],
    decision_model_formula: asString(decisionModel.formula),
    plain_text_findings_rows: plainTextFindings.length,
    paid_ready: effectiveQualityGates.paidReady,
    quality_gate_status: effectiveQualityGates.statusLabel,
    failed_gate_ids: effectiveQualityGates.failedGateIds,
  };

  const externalCitations = Array.isArray(derived.externalEvidence?.citations)
    ? derived.externalEvidence.citations
    : [];
  const packetSources = [
    {
      name: "runtime_config",
      url: asString(config.runtimeConfigUrl),
      fetchedAt: generatedAt,
    },
    {
      name: "proof_metrics",
      url: asString(config.metricsUrl),
      fetchedAt: generatedAt,
    },
    ...externalCitations.map((citation) => ({
      name: asString(citation.name || citation.title, "external_source"),
      url: asString(citation.url),
      fetchedAt: asString(citation.fetchedAt, generatedAt),
    })),
    ...runtimeCitations.map((citation) => ({
      name: asString(citation.title, "runtime_citation"),
      url: asString(citation.url),
      fetchedAt: generatedAt,
    })),
  ];

  const normalizePacketImpactValue = (value, unit = "") => {
    const numeric = asNumber(value, NaN);
    if (!Number.isFinite(numeric)) return null;
    if (hasObservedBaselineExpansion) return Math.round(numeric);
    if (isPerThousandForecastUnit(unit)) return Math.round(numeric);
    return Math.round(normalizeImpactPerThousand(numeric, baselineForImpact));
  };
  const normalizePacketForecast = (forecast = {}, fallbackUnit = "") => {
    const sourceUnit = asString(forecast?.unit, fallbackUnit || "usd_mrr");
    const unit = !hasObservedBaselineExpansion ? "usd_per_1000_baseline" : sourceUnit;
    return {
      p10: Number.isFinite(asNumber(forecast?.p10, NaN)) ? normalizePacketImpactValue(forecast.p10, sourceUnit) : null,
      p50: Number.isFinite(asNumber(forecast?.p50, NaN)) ? normalizePacketImpactValue(forecast.p50, sourceUnit) : null,
      p90: Number.isFinite(asNumber(forecast?.p90, NaN)) ? normalizePacketImpactValue(forecast.p90, sourceUnit) : null,
      windowDays: Number.isFinite(asNumber(forecast?.windowDays, NaN))
        ? Math.max(1, Math.round(asNumber(forecast.windowDays, 45)))
        : 45,
      unit,
    };
  };

  const packetV2 = buildDecisionPacketV2({
    packetId: asString(legacyPacketJson.brief_id),
    createdAt: generatedAt,
    decisionType: asString(legacyPacketJson.decision_type, derived.decisionType),
    company: asString(derived.pdfPayload.company, "decide.fyi"),
    owner: asString(derived.pdfPayload.owner, "Revenue ops lead"),
    question: asString(derived.decisionQuestion),
    options: (Array.isArray(derived.pdfPayload.options) ? derived.pdfPayload.options : []).map((option) => ({
      id: option.id,
      label: option.label,
      summary: option.summary,
      risk: option.risk,
      expectedImpactUsd: option.impactEstimateBacked === true ? normalizePacketImpactValue(option.expectedImpactUsd, option.forecastUnit) : null,
      expectedDeltaBacked: option.impactEstimateBacked === true,
      expectedDeltaSource: asString(option.impactEstimateSource),
      expectedDeltaSourceRef: asString(option.impactEstimateSourceRef),
      expectedDeltaSummary: asString(option.impactEstimateSummary),
      forecast:
        option.impactEstimateBacked === true
          ? normalizePacketForecast(
              {
                p10: option.forecastP10Usd,
                p50: option.forecastP50Usd,
                p90: option.forecastP90Usd,
                windowDays: option.forecastWindowDays,
                unit: option.forecastUnit,
              },
              option.forecastUnit
            )
          : null,
      confidencePct: asNumber(
        option.confidencePct,
        asNumber(String(asString(option.confidence)).replace(/[^0-9.+-]/g, ""), 0)
      ),
      score: asNumber(option.decisionScore, 0),
    })),
    recommendedOptionId: selectedBest.id,
    recommendationCall: asString(derived.pdfPayload.recommendedCall),
    confidencePct: finalConfidencePct,
    expectedDeltaUsd45d: impactEstimateBacked ? normalizePacketImpactValue(selectedBest.expectedImpactUsd, selectedBest.forecastUnit) : null,
    expectedDeltaBacked: impactEstimateBacked,
    expectedDeltaSource: impactEstimateSource,
    expectedDeltaSourceRef: asString(appliedRuntimeImpact.sourceRef),
    expectedDeltaSummary: impactEstimateSummary,
    forecast:
      impactEstimateBacked
        ? normalizePacketForecast(
            {
              p10: selectedBest.forecastP10Usd,
              p50: selectedBest.forecastP50Usd,
              p90: selectedBest.forecastP90Usd,
              windowDays: selectedBest.forecastWindowDays,
              unit: selectedBest.forecastUnit,
            },
            selectedBest.forecastUnit
          )
        : null,
    constraints: derived.constraints,
    measurement: {
      metricName: asString(derived.pdfPayload.metricName),
      baseline: asString(derived.pdfPayload.metricBaseline),
      target: asString(derived.pdfPayload.metricTarget),
      window: asString(derived.pdfPayload.metricWindow),
      successThreshold: asString(derived.pdfPayload.metricSuccessThreshold),
    },
    executionSteps: Array.isArray(derived.pdfPayload.implementationSteps) ? derived.pdfPayload.implementationSteps : [],
    runtime: {
      provider: "decidefyi",
      requestId: runtimeRequestIdFinal,
      decidedAt: generatedAt,
      policyVersion: asString(legacyPacketJson?.runtime?.policy_version, "usage-billing/v1.1"),
    },
    sources: packetSources,
    moduleContext: {
      pricingModel: derived.pricingModel,
      metricsData: derived.metricsData,
      externalEvidence: {
        enabled: Boolean(derived.externalEvidence?.enabled),
        signalDirection: asString(derived.externalEvidence?.rollup?.signalDirection),
        usageBias: asNumber(derived.externalEvidence?.rollup?.usageBias, 0),
        trustPressure: asNumber(derived.externalEvidence?.rollup?.trustPressure, 0),
        summaryLines: Array.isArray(derived.externalEvidence?.summaryLines)
          ? derived.externalEvidence.summaryLines
          : [],
      },
      quality: {
        paidReady: effectiveQualityGates.paidReady,
        statusLabel: effectiveQualityGates.statusLabel,
        failedGateIds: effectiveQualityGates.failedGateIds,
        strictContractsPassed: decisionWorkflow?.contracts?.allPassed === true,
        strictContractFailures: Array.isArray(decisionWorkflow?.contracts?.failedIds)
          ? decisionWorkflow.contracts.failedIds
          : [],
      },
      workflow: {
        stageCount: Array.isArray(decisionWorkflow?.stageRuns) ? decisionWorkflow.stageRuns.length : 0,
        completedStages: asNumber(decisionWorkflow?.metrics?.completedStages, 0),
        triggerCount: asNumber(decisionWorkflow?.metrics?.triggerCount, 0),
        evidenceCardCount: asNumber(decisionWorkflow?.metrics?.evidenceCardCount, 0),
        contradictionOpenCount: asNumber(decisionWorkflow?.metrics?.contradictionOpenCount, 0),
      },
    },
    generatedBy:
      rationaleSummary.source === "decide_runtime"
        ? "krafthaus/live-case-generator:decide_runtime"
        : "krafthaus/live-case-generator:heuristic_fallback",
  });

  if (packetV2 && packetV2.provenance && typeof packetV2.provenance === "object") {
    packetV2.provenance.rationale = {
      source: rationaleSummary.source,
      gate_passed: rationaleSummary.gatePassed,
      reason: rationaleSummary.reason,
      evidence_counts: rationaleSummary.evidenceCounts,
    };
    packetV2.provenance.quality = {
      paid_ready: effectiveQualityGates.paidReady,
      status: effectiveQualityGates.statusLabel,
      failed_gate_ids: effectiveQualityGates.failedGateIds,
    };
  }

  derived.packetData.legacyPacketJson = legacyPacketJson;
  derived.packetData.packetV2 = packetV2;
  derived.packetData.packetJson = packetV2;
  derived.pdfPayload.packetV2 = packetV2;

  const snapshotId = makeSnapshotId(generatedAt);
  return {
    ok: true,
    snapshot: {
      snapshotId,
      generatedAt,
      source: runtimeResult.ok
        ? derived.customMode
          ? "live_case_generator_runtime_custom"
          : "live_case_generator_runtime"
        : derived.customMode
          ? "live_case_generator_local_custom"
          : "live_case_generator_local",
      caseData: derived.caseData,
      packetData: derived.packetData,
      pdfPayload: derived.pdfPayload,
      qualityGates: effectiveQualityGates,
      metricsData: {
        ...derived.metricsData,
        scoreSpread,
        selectedOptionId: selectedBest.id,
        runtimeEvaluated: runtimeResult.ok,
      },
      runtimeData: {
        runtimeApiBaseUrl: runtimeDecisionBaseUrl,
        runtimeAuthMode: runtimeDecisionAuth.authMode,
        runtimeConfigUrl: config.runtimeConfigUrl,
        metricsUrl: config.metricsUrl,
        runtimeConfigResponse: runtimeResponse.payload,
        metricsResponse: metricsPayload,
        runtimeEvaluation: runtimeResult,
        externalEvidence: derived.externalEvidence,
        decisionWorkflow,
        pipeline: {
          mode: "diligence_to_memo",
          stageA: {
            name: "diligence_pack",
            schemaVersion: asString(diligencePack?.schemaVersion, "1.0.0"),
            evidenceRows: Array.isArray(diligencePack?.evidence?.claimEvidenceLedger)
              ? diligencePack.evidence.claimEvidenceLedger.length
              : 0,
            findingRows: Array.isArray(diligencePack?.operations?.plainTextFindings)
              ? diligencePack.operations.plainTextFindings.length
              : 0,
          },
          stageB: {
            name: "executive_memo_projection",
            status: "ok",
          },
        },
        overridesApplied: derived.overridesApplied,
        qualityGates: effectiveQualityGates,
        rationale: {
          source: rationaleSummary.source,
          gatePassed: rationaleSummary.gatePassed,
          reason: rationaleSummary.reason,
          evidenceCounts: rationaleSummary.evidenceCounts,
        },
      },
    },
    diagnostics: {
      customMode: derived.customMode,
      rationaleSource: rationaleSummary.source,
      rationaleGatePassed: rationaleSummary.gatePassed,
      rationaleReason: rationaleSummary.reason,
      runtimeEvaluated: runtimeResult.ok,
      runtimeReason: runtimeResult.ok ? "ok" : runtimeResult.reason,
      runtimeApiBaseUrl: runtimeDecisionBaseUrl,
      runtimeAuthMode: runtimeDecisionAuth.authMode,
      runtimeAuthConfigured: runtimeDecisionAuth.authMode !== "none",
      metricsLimited: Boolean(metricsPayload?.limited),
      externalEvidenceEnabled: Boolean(derived.externalEvidence?.enabled),
      externalEvidencePages: asNumber(derived.externalEvidence?.stats?.successfulPages, 0),
      externalEvidenceCompetitors: asNumber(derived.externalEvidence?.stats?.competitorCount, 0),
      externalEvidenceSignalDirection: asString(derived.externalEvidence?.rollup?.signalDirection),
      workflowStages: asNumber(decisionWorkflow?.metrics?.stageCount, 0),
      workflowTriggers: asNumber(decisionWorkflow?.metrics?.triggerCount, 0),
      workflowEvidenceCards: asNumber(decisionWorkflow?.metrics?.evidenceCardCount, 0),
      workflowContradictionsOpen: asNumber(decisionWorkflow?.metrics?.contradictionOpenCount, 0),
      pipelineMode: "diligence_to_memo",
      pipelineStageA: "ok",
      pipelineStageB: "ok",
      diligencePackSchemaVersion: asString(diligencePack?.schemaVersion, "1.0.0"),
      diligencePackEvidenceRows: Array.isArray(diligencePack?.evidence?.claimEvidenceLedger)
        ? diligencePack.evidence.claimEvidenceLedger.length
        : 0,
      diligencePackFindingRows: Array.isArray(diligencePack?.operations?.plainTextFindings)
        ? diligencePack.operations.plainTextFindings.length
        : 0,
      runtimeConfigFallback: !runtimeResponseRaw.ok,
      runtimeConfigError: !runtimeResponseRaw.ok ? runtimeResponseRaw.error : "",
      paidReady: effectiveQualityGates.paidReady,
      qualityGateStatus: effectiveQualityGates.statusLabel,
      failedQualityGates: effectiveQualityGates.failedGateIds,
      runtimeModeLabel: effectiveQualityGates.runtimeModeLabel,
      forcePaidReady: effectiveQualityGates?.operatorOverride?.forcedPaidReady === true,
      forcePaidReadyReason: asString(effectiveQualityGates?.operatorOverride?.reason),
      forcePaidReadyOriginalStatus: asString(effectiveQualityGates?.operatorOverride?.originalStatusLabel),
      forcePaidReadyOriginalFailedGates: Array.isArray(effectiveQualityGates?.operatorOverride?.originalFailedGateIds)
        ? effectiveQualityGates.operatorOverride.originalFailedGateIds
        : [],
      reportMode,
    },
  };
}

module.exports = {
  applyBackedImpactContract,
  buildCompetitiveDiffRows,
  canUseModeledForecastContract,
  buildModeledForecastEntry,
  buildReportForecast,
  generateLiveCaseSnapshot,
  getGeneratorConfig,
  mapRuntimeRecommendation,
  resolveBackedImpactContract,
  resolveRuntimeDecisionAuth,
  resolveRuntimeDecisionBaseUrl,
};
