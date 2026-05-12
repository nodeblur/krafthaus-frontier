const crypto = require("node:crypto");
const { asString } = require("./http");

function asNumber(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function asInteger(value, fallback = 0) {
  const numeric = asNumber(value, fallback);
  return Math.round(numeric);
}

function asNullableInteger(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric) : null;
}

function readOptionalString(value, fallback = "") {
  if (value === undefined || value === null) return fallback;
  return typeof value === "string" ? value.trim() : asString(value, fallback);
}

function toPercentNumber(value, fallback = 0) {
  const numeric = asNumber(value, fallback);
  if (!Number.isFinite(numeric)) return fallback;
  if (numeric <= 1) return Math.round(numeric * 1000) / 10;
  return Math.round(numeric * 10) / 10;
}

function inferDecisionClassification(decisionType) {
  const type = asString(decisionType).toLowerCase();
  if (!type) return "generic";
  if (/(pricing|price|billing|overage|burst|packaging|monetization|usage)/.test(type)) return "pricing";
  if (/(feature|roadmap|priority|prioritization|delivery|backlog|product)/.test(type)) return "roadmap";
  if (/(gtm|go_to_market|growth|campaign|channel|acquisition|retention|sales)/.test(type)) return "gtm";
  if (/(ops|operation|support|policy|compliance|sla|incident|risk|governance)/.test(type)) return "operations";
  return "generic";
}

function normalizeOptions(rawOptions = []) {
  const source = Array.isArray(rawOptions) ? rawOptions : [];
  return source.slice(0, 6).map((option, idx) => {
    const entry = option && typeof option === "object" ? option : {};
    const label = asString(entry.label) || String.fromCharCode(65 + idx);
    const id = asString(entry.id) || `option_${label.toLowerCase()}`;
    const summary = asString(entry.summary || entry.name || entry.option || entry.title, `Option ${label}`);
    const risk = asString(entry.risk || entry.riskLevel, "Medium");
    const expectedDeltaBacked =
      entry.expected_delta_backed === true ||
      entry.expectedDeltaBacked === true ||
      entry.impactEstimateBacked === true;
    const expectedDeltaUsd45d = asNullableInteger(
      entry.expected_delta_usd_45d ?? entry.expectedImpactUsd ?? entry.expected_delta_usd ?? entry.impact_usd
    );
    const confidencePct = toPercentNumber(entry.confidence_pct ?? entry.confidencePct ?? entry.confidence ?? 0);
    const score = asNumber(entry.score ?? entry.rawScore ?? entry.decisionScore, 0);
    return {
      id,
      label,
      summary,
      risk,
      expected_delta_usd_45d: expectedDeltaUsd45d,
      expected_delta_backed: expectedDeltaBacked,
      expected_delta_source: asString(
        entry.expected_delta_source || entry.expectedDeltaSource || entry.impactEstimateSource
      ),
      expected_delta_source_ref: asString(
        entry.expected_delta_source_ref || entry.expectedDeltaSourceRef || entry.impactEstimateSourceRef
      ),
      expected_delta_summary: asString(
        entry.expected_delta_summary || entry.expectedDeltaSummary || entry.impactEstimateSummary
      ),
      forecast:
        entry.forecast && typeof entry.forecast === "object"
          ? {
              p10: asNullableInteger(entry.forecast.p10),
              p50: asNullableInteger(entry.forecast.p50),
              p90: asNullableInteger(entry.forecast.p90),
              window_days: asInteger(entry.forecast.window_days ?? entry.forecast.windowDays, 45),
              unit: asString(entry.forecast.unit, "usd_mrr"),
            }
          : null,
      confidence_pct: confidencePct,
      score,
      source: readOptionalString(entry.source, ""),
    };
  });
}

function toConstraints(rawConstraints = []) {
  const source = Array.isArray(rawConstraints) ? rawConstraints : [];
  return source
    .map((value) => asString(value))
    .filter(Boolean)
    .slice(0, 12)
    .map((text) => ({
      text,
      status: "pass",
      source: "user_provided",
    }));
}

function toCounterfactuals(options = [], selectedOptionId = "") {
  const selected = options.find((option) => option.id === selectedOptionId) || options[0];
  const selectedDelta = asNullableInteger(selected?.expected_delta_usd_45d);
  return options
    .filter((option) => option.id !== selected?.id)
    .slice(0, 3)
    .map((option) => ({
      option_id: option.id,
      option_label: option.label,
      expected_delta_usd_45d: asNullableInteger(option.expected_delta_usd_45d),
      delta_vs_selected_usd_45d:
        selectedDelta === null || asNullableInteger(option.expected_delta_usd_45d) === null
          ? null
          : asInteger(asNullableInteger(option.expected_delta_usd_45d) - selectedDelta, 0),
      risk: option.risk,
    }));
}

function toPricingModule(moduleContext = {}) {
  const pricing = moduleContext.pricingModel && typeof moduleContext.pricingModel === "object" ? moduleContext.pricingModel : {};
  const metrics = moduleContext.metricsData && typeof moduleContext.metricsData === "object" ? moduleContext.metricsData : {};
  return {
    pricing_model: {
      starter_price_usd: asInteger(pricing?.apiStarter?.monthlyPriceUsd, asInteger(metrics.starterPrice, 0)),
      team_price_usd: asInteger(pricing?.apiTeam?.monthlyPriceUsd, asInteger(metrics.teamPrice, 0)),
      enterprise_price_usd: asInteger(pricing?.apiEnterprise?.monthlyPriceUsd, asInteger(metrics.enterprisePrice, 0)),
      annual_discount_pct: asInteger(pricing?.annualDiscountPct, asInteger(metrics.annualDiscountPct, 0)),
    },
    usage_capacity: {
      starter_included_units: asInteger(pricing?.apiStarter?.includedDecisionsPerMonth, asInteger(metrics.starterCap, 0)),
      team_included_units: asInteger(pricing?.apiTeam?.includedDecisionsPerMonth, asInteger(metrics.teamCap, 0)),
      near_capacity_accounts: asInteger(metrics.nearCapacityAccounts, 0),
    },
    guardrails: {
      logo_churn_cap_pct: 2,
      support_sla_floor_pct: 95,
      no_surprise_billing_required: true,
    },
  };
}

function toRoadmapModule(moduleContext = {}) {
  const metrics = moduleContext.metricsData && typeof moduleContext.metricsData === "object" ? moduleContext.metricsData : {};
  return {
    delivery: {
      team_capacity_weeks: asInteger(moduleContext.teamCapacityWeeks, 6),
      dependency_count: asInteger(moduleContext.dependencyCount, 0),
      confidence_window_days: asInteger(moduleContext.confidenceWindowDays, 45),
    },
    impact: {
      projected_kpi_delta_usd_45d: asInteger(moduleContext.projectedDeltaUsd45d, asInteger(metrics.baselineExpansionMrr, 0)),
    },
  };
}

function toGtmModule(moduleContext = {}) {
  return {
    demand: {
      channel_mix: Array.isArray(moduleContext.channelMix) ? moduleContext.channelMix.slice(0, 6) : [],
      cac_payback_target_months: asNumber(moduleContext.cacPaybackTargetMonths, 12),
      sales_capacity_note: asString(moduleContext.salesCapacityNote, "Current sales and support capacity constraints applied."),
    },
  };
}

function toOperationsModule(moduleContext = {}) {
  return {
    reliability: {
      sla_target_pct: asInteger(moduleContext.slaTargetPct, 95),
      incident_risk_tier: asString(moduleContext.incidentRiskTier, "medium"),
      compliance_flags: Array.isArray(moduleContext.complianceFlags) ? moduleContext.complianceFlags.slice(0, 8) : [],
    },
  };
}

function buildDecisionModule(kind, moduleContext = {}) {
  if (kind === "pricing") return toPricingModule(moduleContext);
  if (kind === "roadmap") return toRoadmapModule(moduleContext);
  if (kind === "gtm") return toGtmModule(moduleContext);
  if (kind === "operations") return toOperationsModule(moduleContext);
  return {
    notes: Array.isArray(moduleContext.notes) ? moduleContext.notes.slice(0, 8).map((entry) => asString(entry)).filter(Boolean) : [],
  };
}

function stableHash(payload) {
  const raw = JSON.stringify(payload);
  return crypto.createHash("sha256").update(raw).digest("hex");
}

function buildDecisionPacketV2(input = {}) {
  const createdAt = asString(input.createdAt) || new Date().toISOString();
  const packetId = asString(input.packetId) || `dpk_${Date.now().toString(36)}`;
  const stage = asString(input.stage, "decided");
  const company = readOptionalString(input.company, "Unknown company");
  const owner = readOptionalString(input.owner, "");
  const decisionType = asString(input.decisionType, "generic_decision");
  const classification = inferDecisionClassification(decisionType);
  const question = readOptionalString(input.question, "");

  const options = normalizeOptions(input.options);
  const recommendedOptionId = asString(input.recommendedOptionId) || options[0]?.id || "";
  const selected = options.find((option) => option.id === recommendedOptionId) || options[0] || null;

  const recommendationCall = asString(
    input.recommendationCall,
    selected ? `Ship ${selected.summary}.` : "Ship selected option."
  );
  const confidencePct = toPercentNumber(input.confidencePct ?? selected?.confidence_pct ?? 0);
  const expectedDeltaUsd45d = asNullableInteger(input.expectedDeltaUsd45d ?? selected?.expected_delta_usd_45d);
  const expectedDeltaBacked =
    input.expectedDeltaBacked === true ||
    selected?.expected_delta_backed === true;

  const measurementInput = input.measurement && typeof input.measurement === "object" ? input.measurement : {};
  const measurement = {
    metric_name: asString(measurementInput.metricName, "Primary KPI"),
    baseline: asString(measurementInput.baseline, ""),
    target: asString(measurementInput.target, ""),
    window: asString(measurementInput.window, "45 days"),
    success_threshold: asString(measurementInput.successThreshold, ""),
  };

  const executionSteps = Array.isArray(input.executionSteps)
    ? input.executionSteps.map((entry) => asString(entry)).filter(Boolean).slice(0, 8)
    : [];
  const constraints = toConstraints(input.constraints);
  const attachments = Array.isArray(input.attachments)
    ? input.attachments
        .map((entry) => {
          const item = entry && typeof entry === "object" ? entry : {};
          const id = asString(item.id);
          const kind = asString(item.kind || item.type);
          const name = asString(item.name);
          const storageUrl = asString(item.storage_url || item.storageUrl || item.url);
          const status = asString(item.status || "uploaded");
          if (!id && !name && !storageUrl) return null;
          return {
            id: id || `att_${Date.now().toString(36)}`,
            kind: kind || "file",
            name: name || kind || "attachment",
            storage_url: storageUrl,
            status,
          };
        })
        .filter(Boolean)
        .slice(0, 12)
    : [];

  const runtimeInput = input.runtime && typeof input.runtime === "object" ? input.runtime : {};
  const runtime = {
    provider: asString(runtimeInput.provider, "decidefyi"),
    request_id: asString(runtimeInput.requestId, `pkt_${packetId}`),
    decided_at: asString(runtimeInput.decidedAt, createdAt),
    policy_version: asString(runtimeInput.policyVersion, "v1"),
  };

  const sources = Array.isArray(input.sources)
    ? input.sources
        .map((entry) => {
          const source = entry && typeof entry === "object" ? entry : {};
          const name = asString(source.name);
          const url = asString(source.url);
          if (!name && !url) return null;
          return {
            name: name || url || "source",
            url,
            fetched_at: asString(source.fetchedAt, createdAt),
          };
        })
        .filter(Boolean)
        .slice(0, 8)
    : [];

  const moduleFields = buildDecisionModule(classification, input.moduleContext || {});
  if (Array.isArray(input.moduleContext?.notes)) {
    moduleFields.notes = input.moduleContext.notes.map((entry) => asString(entry)).filter(Boolean).slice(0, 8);
  }
  const module = {
    kind: classification,
    fields: moduleFields,
  };

  const recommendation = (() => {
    if (input.recommendation === null || stage === "draft" || stage === "review_required" || stage === "run_ready") {
      return null;
    }
    return {
      option_id: selected?.id || recommendedOptionId,
      option_label: selected?.label || "",
      call: recommendationCall,
      confidence_pct: confidencePct,
      expected_delta_usd_45d: expectedDeltaUsd45d,
      expected_delta_backed: expectedDeltaBacked,
      expected_delta_source: asString(input.expectedDeltaSource || selected?.expected_delta_source),
      expected_delta_source_ref: asString(input.expectedDeltaSourceRef || selected?.expected_delta_source_ref),
      expected_delta_summary: asString(input.expectedDeltaSummary || selected?.expected_delta_summary),
      forecast:
        input.forecast && typeof input.forecast === "object"
          ? {
              p10: asNullableInteger(input.forecast.p10),
              p50: asNullableInteger(input.forecast.p50),
              p90: asNullableInteger(input.forecast.p90),
              window_days: asInteger(input.forecast.windowDays ?? input.forecast.window_days, 45),
              unit: asString(input.forecast.unit, "usd_mrr"),
            }
          : selected?.forecast && typeof selected.forecast === "object"
            ? {
                p10: asNullableInteger(selected.forecast.p10),
                p50: asNullableInteger(selected.forecast.p50),
                p90: asNullableInteger(selected.forecast.p90),
                window_days: asInteger(selected.forecast.window_days ?? selected.forecast.windowDays, 45),
                unit: asString(selected.forecast.unit, "usd_mrr"),
              }
            : null,
    };
  })();

  const packet = {
    packet_id: packetId,
    schema_version: asString(input.schemaVersion, "2.1.0"),
    created_at: createdAt,
    stage,
    decision_type: decisionType,
    classification,
    company,
    owner,
    core: {
      question,
      options,
      recommendation,
      constraints,
      measurement,
      execution: {
        owner,
        steps: executionSteps,
      },
      counterfactuals: recommendation ? toCounterfactuals(options, selected?.id || recommendedOptionId) : [],
    },
    module,
    review: input.review && typeof input.review === "object"
      ? {
          status: asString(input.review.status, "review_required"),
          blockers: Array.isArray(input.review.blockers) ? input.review.blockers.map((entry) => asString(entry)).filter(Boolean).slice(0, 20) : [],
          warnings: Array.isArray(input.review.warnings) ? input.review.warnings.map((entry) => asString(entry)).filter(Boolean).slice(0, 20) : [],
          missing_fields: Array.isArray(input.review.missing_fields)
            ? input.review.missing_fields.map((entry) => asString(entry)).filter(Boolean).slice(0, 20)
            : [],
          field_origins:
            input.review.field_origins && typeof input.review.field_origins === "object" ? input.review.field_origins : {},
        }
      : {
          status: stage === "decided" ? "validated" : "review_required",
          blockers: [],
          warnings: [],
          missing_fields: [],
          field_origins: {},
        },
    provenance: {
      runtime,
      sources,
      attachments,
      generated_by: asString(input.generatedBy, "krafthaus/live-case-generator"),
      packet_hash_sha256: "",
    },
  };

  const hashPayload = {
    ...packet,
    provenance: {
      ...packet.provenance,
      packet_hash_sha256: "",
    },
  };
  packet.provenance.packet_hash_sha256 = stableHash(hashPayload);
  return packet;
}

module.exports = {
  inferDecisionClassification,
  buildDecisionModule,
  buildDecisionPacketV2,
};
