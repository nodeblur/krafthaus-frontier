const crypto = require("node:crypto");
const { json, parseJsonBody, asString } = require("../lib/http");
const { authorizeAdminRequest } = require("../lib/admin-auth");
const { generateLiveCaseSnapshot } = require("../lib/live-case-generator");
const { insertLiveCaseSnapshot, updateLiveCaseSnapshot } = require("../lib/live-case-storage");
const { buildCheckpointedArtifacts } = require("../lib/live-case-publish");
const { upsertDecisionBrief } = require("../lib/decision-outcome-storage");
const { resolveLiveCasePdfLinks } = require("../lib/report-routes");

function safeEqual(left, right) {
  const a = Buffer.from(asString(left));
  const b = Buffer.from(asString(right));
  if (!a.length || !b.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function asBoolean(value, fallback = false) {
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

function pickFirst(value) {
  if (Array.isArray(value)) {
    return value.length ? value[0] : "";
  }
  return value;
}

function readInput(body, query, keys = []) {
  for (const key of keys) {
    if (body && Object.prototype.hasOwnProperty.call(body, key)) {
      const value = body[key];
      if (value !== undefined && value !== null) return value;
    }
  }
  for (const key of keys) {
    const queryValue = pickFirst(query?.[key]);
    if (queryValue !== undefined && queryValue !== null) return queryValue;
  }
  return "";
}

function parseStringList(value, { limit = 6 } = {}) {
  if (Array.isArray(value)) {
    return value
      .map((entry) => asString(entry))
      .filter(Boolean)
      .slice(0, limit);
  }
  const raw = asString(value);
  if (!raw) return [];
  if (raw.startsWith("[") && raw.endsWith("]")) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .map((entry) => asString(entry))
          .filter(Boolean)
          .slice(0, limit);
      }
    } catch {
      // Fall through to line parsing.
    }
  }
  const split = raw.includes("\n") ? raw.split(/\n+/) : raw.split(",");
  return split
    .map((entry) => asString(entry))
    .filter(Boolean)
    .slice(0, limit);
}

function parseStructuredInput(value) {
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

function parseStrictContracts(body, query) {
  const container = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const nested =
    container.strictContracts && typeof container.strictContracts === "object" && !Array.isArray(container.strictContracts)
      ? container.strictContracts
      : {};
  const readNumber = (keys = [], fallback = 0) => {
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(nested, key)) {
        const numeric = Number(nested[key]);
        if (Number.isFinite(numeric)) return numeric;
      }
      if (Object.prototype.hasOwnProperty.call(container, key)) {
        const numeric = Number(container[key]);
        if (Number.isFinite(numeric)) return numeric;
      }
      const queryValue = pickFirst(query?.[key]);
      const numeric = Number(queryValue);
      if (Number.isFinite(numeric)) return numeric;
    }
    return fallback;
  };

  const minSources = Math.max(1, Math.round(readNumber(["minSources"], 3)));
  const minQuotes = Math.max(1, Math.round(readNumber(["minQuotes"], 3)));
  const freshnessMaxDays = Math.max(1, Math.round(readNumber(["freshnessMaxDays"], 14)));
  const minRelevantPeers = Math.max(1, Math.round(readNumber(["minRelevantPeers"], 2)));
  return {
    minSources,
    minQuotes,
    freshnessMaxDays,
    minRelevantPeers,
  };
}

function compactPdfPayload(payload = {}) {
  const source = payload && typeof payload === "object" ? payload : {};
  return {
    intakeId: asString(source.intakeId || source.intake_id),
    company: asString(source.company),
    owner: asString(source.owner),
    decisionQuestion: asString(source.decisionQuestion || source.decision_question),
    recommendedCall: asString(source.recommendedCall || source.recommended_call),
    confidence: asString(source.confidence),
    expectedImpact: asString(source.expectedImpact || source.expected_impact),
    decisionMarginPoints: Number(source.decisionMarginPoints || source.decision_margin_points || source.scoreSpread || 0),
    evidenceDiversity:
      source.evidenceDiversity && typeof source.evidenceDiversity === "object" ? source.evidenceDiversity : undefined,
    qualityGateStatus: asString(source.qualityGateStatus || source.quality_gate_status),
    generatedAt: asString(source.generatedAt || source.generated_at),
    reportMode: asString(source.reportMode || source.report_mode),
  };
}

function compactSnapshot(snapshot = {}) {
  const source = snapshot && typeof snapshot === "object" ? snapshot : {};
  return {
    snapshotId: asString(source.snapshotId),
    generatedAt: asString(source.generatedAt),
    source: asString(source.source),
    qualityGates: source.qualityGates && typeof source.qualityGates === "object" ? source.qualityGates : null,
    runtimeData:
      source.runtimeData?.pipeline && typeof source.runtimeData.pipeline === "object"
        ? { pipeline: source.runtimeData.pipeline }
        : {},
    packetData:
      source.packetData?.pipeline && typeof source.packetData.pipeline === "object"
        ? { pipeline: source.packetData.pipeline }
        : {},
    pdfPayload: compactPdfPayload(source.pdfPayload),
  };
}

function parseGeneratorOverrides(body, query) {
  const bodyObject = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const nestedOverrides =
    bodyObject.overrides && typeof bodyObject.overrides === "object" && !Array.isArray(bodyObject.overrides)
      ? bodyObject.overrides
      : {};
  const mergedBody = {
    ...nestedOverrides,
    ...bodyObject,
  };

  const question = asString(readInput(mergedBody, query, ["question", "decisionQuestion"]));
  const options = parseStringList(readInput(mergedBody, query, ["options", "decisionOptions"]), { limit: 6 });
  const constraints = parseStringList(readInput(mergedBody, query, ["constraints", "decisionConstraints"]), { limit: 8 });
  const owner = asString(readInput(mergedBody, query, ["owner", "decisionOwner"]));
  const company = asString(readInput(mergedBody, query, ["company"]));
  const companyUrl = asString(readInput(mergedBody, query, ["companyUrl", "company_url", "website", "companyWebsite"]));
  const companyData = parseStringList(
    readInput(mergedBody, query, [
      "companyData",
      "company_data",
      "internalData",
      "internal_data",
      "companyMetrics",
      "company_metrics",
      "internalMetrics",
      "internal_metrics",
    ]),
    { limit: 8 }
  );
  const competitorUrls = parseStringList(
    readInput(mergedBody, query, [
      "competitorUrls",
      "competitorPricingUrls",
      "competitor_pricing_urls",
      "competitors",
      "competitor_urls",
    ]),
    {
      limit: 8,
    }
  );
  const marketSignalUrls = parseStringList(
    readInput(mergedBody, query, [
      "marketSignalUrls",
      "market_signal_urls",
      "marketSignals",
      "market_signals",
    ]),
    {
      limit: 8,
    }
  );
  const kpiTarget = asString(readInput(mergedBody, query, ["kpiTarget"]));
  const title = asString(readInput(mergedBody, query, ["title"]));
  const summary = asString(readInput(mergedBody, query, ["summary"]));
  const goal = asString(readInput(mergedBody, query, ["goal", "decisionGoal"]));
  const decisionType = asString(readInput(mergedBody, query, ["decisionType"]));
  const impactEstimateBacked = asBoolean(readInput(mergedBody, query, ["impactEstimateBacked", "impact_estimate_backed"]), false);
  const impactEstimateSource = asString(readInput(mergedBody, query, ["impactEstimateSource", "impact_estimate_source"]));
  const impactEstimateSummary = asString(readInput(mergedBody, query, ["impactEstimateSummary", "impact_estimate_summary"]));
  const forecast = parseStructuredInput(
    readInput(mergedBody, query, [
      "forecast",
      "impactForecast",
      "impact_forecast",
      "systemForecast",
      "system_forecast",
      "warehouseForecast",
      "warehouse_forecast",
      "metricForecast",
      "metric_forecast",
    ])
  );
  const optionForecasts = parseStructuredInput(
    readInput(mergedBody, query, [
      "optionForecasts",
      "option_forecasts",
      "optionImpactForecasts",
      "option_impact_forecasts",
    ])
  );

  const hasCustomQuestion = Boolean(question);
  const hasCustomOptions = options.length > 0;
  if (hasCustomQuestion !== hasCustomOptions) {
    return {
      ok: false,
      status: 400,
      error: "Custom live-case mode requires both question and options.",
      code: "LIVE_CASE_CUSTOM_INPUT_INCOMPLETE",
    };
  }
  if (hasCustomOptions && (options.length < 2 || options.length > 6)) {
    return {
      ok: false,
      status: 400,
      error: "Custom live-case options must contain 2-6 entries.",
      code: "LIVE_CASE_CUSTOM_OPTIONS_INVALID",
    };
  }

  const overrides = {};
  if (hasCustomQuestion) overrides.question = question;
  if (hasCustomOptions) overrides.options = options;
  if (constraints.length) overrides.constraints = constraints;
  if (owner) overrides.owner = owner;
  if (company) overrides.company = company;
  if (companyUrl) overrides.companyUrl = companyUrl;
  if (companyData.length) overrides.companyData = companyData;
  if (competitorUrls.length) overrides.competitorUrls = competitorUrls;
  if (marketSignalUrls.length) overrides.marketSignalUrls = marketSignalUrls;
  if (kpiTarget) overrides.kpiTarget = kpiTarget;
  if (title) overrides.title = title;
  if (summary) overrides.summary = summary;
  if (goal) overrides.goal = goal;
  if (decisionType) overrides.decisionType = decisionType;
  if (impactEstimateBacked) overrides.impactEstimateBacked = true;
  if (impactEstimateSource) overrides.impactEstimateSource = impactEstimateSource;
  if (impactEstimateSummary) overrides.impactEstimateSummary = impactEstimateSummary;
  if (forecast) overrides.forecast = forecast;
  if (optionForecasts) overrides.optionForecasts = optionForecasts;

  return {
    ok: true,
    customMode: hasCustomQuestion && hasCustomOptions,
    overrides,
  };
}

function authorizeGeneratorRequest(req) {
  const admin = authorizeAdminRequest(req);
  if (admin.ok) {
    return {
      ok: true,
      actor: "admin",
    };
  }

  const cronSecret = asString(process.env.KRAFTHAUS_LIVE_CASE_CRON_SECRET);
  const headerToken = asString(pickFirst(req?.headers?.["x-live-case-cron"]) || pickFirst(req?.headers?.["x-cron-secret"]));
  const queryToken = asString(pickFirst(req?.query?.cron_secret));
  const requestToken = headerToken || queryToken;

  if (cronSecret && safeEqual(requestToken, cronSecret)) {
    return {
      ok: true,
      actor: "cron",
    };
  }

  if (admin.code === "ADMIN_TOKEN_MISSING" && cronSecret) {
    return {
      ok: false,
      status: 401,
      error: "Unauthorized",
      code: "LIVE_CASE_GENERATOR_UNAUTHORIZED",
    };
  }

  return {
    ok: false,
    status: admin.status || 401,
    error: admin.error || "Unauthorized",
    code: admin.code || "LIVE_CASE_GENERATOR_UNAUTHORIZED",
  };
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    res.statusCode = 204;
    return res.end();
  }

  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const auth = authorizeGeneratorRequest(req);
  if (!auth.ok) {
    return json(res, auth.status || 401, {
      ok: false,
      error: auth.error || "Unauthorized",
      code: auth.code || "LIVE_CASE_GENERATOR_UNAUTHORIZED",
    });
  }

  const body = req.method === "POST" ? parseJsonBody(req, res, { emptyValue: {} }) : {};
  if (body == null) return;

  const dryRun = asBoolean(body?.dryRun ?? req?.query?.dryRun, false);
  const requirePaidReady = asBoolean(
    body?.requirePaidReady ?? req?.query?.requirePaidReady,
    asBoolean(process.env.KRAFTHAUS_LIVE_CASE_REQUIRE_PAID_READY, false)
  );
  const reportModeRaw = asString(readInput(body, req?.query || {}, ["reportMode"])).toLowerCase();
  const reportMode = reportModeRaw === "audit" ? "audit" : "memo";
  const includeRuntimeEvaluation = !asBoolean(
    body?.skipRuntimeEvaluation ?? req?.query?.skipRuntimeEvaluation,
    false
  );
  const includeAuditAppendix = asBoolean(
    body?.includeAuditAppendix ?? req?.query?.includeAuditAppendix,
    false
  );
  const includeDiligenceAppendix = asBoolean(
    body?.includeDiligenceAppendix ?? req?.query?.includeDiligenceAppendix,
    true
  );
  const checkpointedPublish = asBoolean(
    body?.checkpointedPublish ?? req?.query?.checkpointedPublish,
    true
  );
  const dumpOnly = asBoolean(body?.dumpOnly ?? req?.query?.dumpOnly, false);
  const forcePaidReady = asBoolean(
    body?.forcePaidReady ?? req?.query?.forcePaidReady,
    auth.actor === "admin" || auth.actor === "cron"
  );
  const forcePaidReadyReason = asString(
    readInput(body, req?.query || {}, ["forcePaidReadyReason", "force_paid_ready_reason"]),
    forcePaidReady ? `operator_assisted_submission_${auth.actor}` : ""
  );
  const parsedOverrides = parseGeneratorOverrides(body, req?.query || {});
  if (!parsedOverrides.ok) {
    return json(res, parsedOverrides.status || 400, {
      ok: false,
      error: parsedOverrides.error || "Invalid request",
      code: parsedOverrides.code || "LIVE_CASE_INVALID_INPUT",
    });
  }
  const compactResponse = asBoolean(body?.compactResponse ?? body?.compact ?? req?.query?.compactResponse ?? req?.query?.compact, dryRun ? false : true);

  const generated = await generateLiveCaseSnapshot({
    includeRuntimeEvaluation,
    includeAuditAppendix,
    includeDiligenceAppendix: checkpointedPublish ? true : includeDiligenceAppendix,
    overrides: parsedOverrides.overrides,
    strictContracts: parseStrictContracts(body, req?.query || {}),
    reportMode,
    forcePaidReady,
    forcePaidReadyReason,
  });

  if (!generated.ok) {
    return json(res, generated.status || 502, {
      ok: false,
      error: generated.error || "Live case generation failed",
      actor: auth.actor,
    });
  }

  const checkpointArtifacts = checkpointedPublish ? buildCheckpointedArtifacts(generated.snapshot) : null;
  const checkpoint = checkpointArtifacts?.checkpoint || null;
  const dumpHash = asString(checkpointArtifacts?.dumpHash);
  const executiveHash = asString(checkpointArtifacts?.executiveHash);
  const nowIso = new Date().toISOString();
  const dumpSnapshot = checkpointedPublish
    ? {
      ...generated.snapshot,
      pdfPayload: checkpointArtifacts.dumpPayload,
      runtimeData: {
        ...(generated.snapshot?.runtimeData && typeof generated.snapshot.runtimeData === "object"
          ? generated.snapshot.runtimeData
          : {}),
        pipeline: {
          ...(generated.snapshot?.runtimeData?.pipeline && typeof generated.snapshot.runtimeData.pipeline === "object"
            ? generated.snapshot.runtimeData.pipeline
            : {}),
          publishFlow: "checkpointed",
          publishStatus: "DUMP_READY",
          dumpStoredAt: nowIso,
          checkpointAt: nowIso,
          checkpoint,
          artifactHashes: {
            dump: dumpHash,
            executive: executiveHash,
          },
        },
      },
      packetData: {
        ...(generated.snapshot?.packetData && typeof generated.snapshot.packetData === "object"
          ? generated.snapshot.packetData
          : {}),
        pipeline: {
          ...(generated.snapshot?.packetData?.pipeline && typeof generated.snapshot.packetData.pipeline === "object"
            ? generated.snapshot.packetData.pipeline
            : {}),
          publishFlow: "checkpointed",
          publishStatus: "DUMP_READY",
          checkpoint,
          artifactHashes: {
            dump: dumpHash,
            executive: executiveHash,
          },
        },
      },
    }
    : generated.snapshot;

  if (checkpointedPublish) {
    generated.diagnostics = {
      ...(generated.diagnostics && typeof generated.diagnostics === "object" ? generated.diagnostics : {}),
      publishFlow: "checkpointed",
      publishStatus: "DUMP_READY",
      checkpointPassed: Boolean(checkpoint?.passed),
      failedCheckpointChecks: Array.isArray(checkpoint?.failedCheckIds) ? checkpoint.failedCheckIds : [],
    };
  }

  const paidReady = Boolean(generated?.diagnostics?.paidReady);
  if (requirePaidReady && !paidReady) {
    return json(res, 422, {
      ok: false,
      error: "Live case did not pass paid-ready quality gates.",
      code: "LIVE_CASE_NOT_PAID_READY",
      actor: auth.actor,
      diagnostics: generated.diagnostics || {},
      qualityGates: generated.snapshot?.qualityGates || generated.snapshot?.pdfPayload?.qualityGates || null,
      snapshot: generated.snapshot,
      customMode: parsedOverrides.customMode,
    });
  }

  const impactEstimateBacked = generated?.snapshot?.pdfPayload?.impactEstimateBacked === true;
  if (!dryRun && !checkpointedPublish && !impactEstimateBacked) {
    return json(res, 422, {
      ok: false,
      error: "Live case is missing a numeric forecast contract.",
      code: "LIVE_CASE_FORECAST_REQUIRED",
      actor: auth.actor,
      diagnostics: generated.diagnostics || {},
      qualityGates: generated.snapshot?.qualityGates || generated.snapshot?.pdfPayload?.qualityGates || null,
      snapshot: generated.snapshot,
      customMode: parsedOverrides.customMode,
    });
  }

  if (dryRun) {
    const responseSnapshot = compactResponse ? compactSnapshot(dumpSnapshot) : dumpSnapshot;
    return json(res, 200, {
      ok: true,
      dryRun: true,
      actor: auth.actor,
      diagnostics: generated.diagnostics || {},
      qualityGates: dumpSnapshot?.qualityGates || dumpSnapshot?.pdfPayload?.qualityGates || null,
      snapshot: responseSnapshot,
      checkpoint,
      decisionPacketV2:
        !compactResponse && dumpSnapshot?.packetData?.packetV2 && typeof dumpSnapshot.packetData.packetV2 === "object"
          ? dumpSnapshot.packetData.packetV2
          : null,
      latestPdfUrl: "",
      latestPdfKind: "",
      latestMemoPdfUrl: "",
      latestAuditPdfUrl: "",
      memoPublished: false,
      reportMode,
      customMode: parsedOverrides.customMode,
    });
  }

  const stored = await insertLiveCaseSnapshot(dumpSnapshot);
  if (!stored.ok) {
    return json(res, stored.status || 502, {
      ok: false,
      error: stored.error || "Unable to store live case snapshot",
      actor: auth.actor,
      diagnostics: generated.diagnostics || {},
      code: stored.code || "LIVE_CASE_STORE_FAILED",
    });
  }

  const storedSnapshotId = asString(stored.snapshot?.snapshotId || dumpSnapshot?.snapshotId);

  if (checkpointedPublish && checkpoint && !checkpoint.passed) {
    const failedSnapshot = {
      ...(stored.snapshot && typeof stored.snapshot === "object" ? stored.snapshot : dumpSnapshot),
      runtimeData: {
        ...((stored.snapshot?.runtimeData && typeof stored.snapshot.runtimeData === "object")
          ? stored.snapshot.runtimeData
          : dumpSnapshot.runtimeData || {}),
        pipeline: {
          ...((stored.snapshot?.runtimeData?.pipeline && typeof stored.snapshot.runtimeData.pipeline === "object")
            ? stored.snapshot.runtimeData.pipeline
            : dumpSnapshot.runtimeData?.pipeline || {}),
          publishStatus: "CHECKPOINT_FAILED",
          checkpointFailedAt: new Date().toISOString(),
          checkpoint,
        },
      },
      packetData: {
        ...((stored.snapshot?.packetData && typeof stored.snapshot.packetData === "object")
          ? stored.snapshot.packetData
          : dumpSnapshot.packetData || {}),
        pipeline: {
          ...((stored.snapshot?.packetData?.pipeline && typeof stored.snapshot.packetData.pipeline === "object")
            ? stored.snapshot.packetData.pipeline
            : dumpSnapshot.packetData?.pipeline || {}),
          publishStatus: "CHECKPOINT_FAILED",
          checkpoint,
        },
      },
    };
    const persistedFailed = storedSnapshotId
      ? await updateLiveCaseSnapshot(storedSnapshotId, failedSnapshot)
      : { ok: false };
    const finalFailedSnapshot =
      persistedFailed.ok && persistedFailed.snapshot ? persistedFailed.snapshot : failedSnapshot;
    const pdfLinks = resolveLiveCasePdfLinks({
      snapshot: finalFailedSnapshot,
      snapshotId: storedSnapshotId,
      live: true,
      reportMode,
    });
    return json(res, 422, {
      ok: false,
      error: "Publish checkpoint failed; executive memo was not published.",
      code: "LIVE_CASE_CHECKPOINT_FAILED",
      actor: auth.actor,
      diagnostics: {
        ...(generated.diagnostics || {}),
        publishStatus: "CHECKPOINT_FAILED",
        checkpointPassed: false,
      },
      checkpoint,
      qualityGates: finalFailedSnapshot?.qualityGates || finalFailedSnapshot?.pdfPayload?.qualityGates || null,
      snapshot: finalFailedSnapshot,
      decisionPacketV2:
        finalFailedSnapshot?.packetData?.packetV2 && typeof finalFailedSnapshot.packetData.packetV2 === "object"
          ? finalFailedSnapshot.packetData.packetV2
          : null,
      latestPdfUrl: pdfLinks.latestPdfUrl,
      latestPdfKind: pdfLinks.latestPdfKind,
      latestMemoPdfUrl: pdfLinks.latestMemoPdfUrl,
      latestAuditPdfUrl: pdfLinks.latestAuditPdfUrl,
      latestDumpPdfUrl: pdfLinks.latestAuditPdfUrl,
      memoPublished: pdfLinks.memoPublished,
      reportMode: "audit",
      customMode: parsedOverrides.customMode,
    });
  }

  let publishedSnapshot = stored.snapshot || dumpSnapshot;
  if (checkpointedPublish && checkpointArtifacts && !dumpOnly) {
    const runtimeData = (publishedSnapshot?.runtimeData && typeof publishedSnapshot.runtimeData === "object")
      ? publishedSnapshot.runtimeData
      : {};
    const packetData = (publishedSnapshot?.packetData && typeof publishedSnapshot.packetData === "object")
      ? publishedSnapshot.packetData
      : {};
    const nextPublished = {
      ...publishedSnapshot,
      pdfPayload: checkpointArtifacts.executivePayload,
      runtimeData: {
        ...runtimeData,
        pipeline: {
          ...(runtimeData.pipeline && typeof runtimeData.pipeline === "object" ? runtimeData.pipeline : {}),
          publishFlow: "checkpointed",
          publishStatus: "PUBLISHED",
          dumpStoredAt: asString(runtimeData?.pipeline?.dumpStoredAt, nowIso),
          checkpointAt: new Date().toISOString(),
          executiveRenderedAt: new Date().toISOString(),
          checkpoint,
          artifactHashes: {
            dump: dumpHash,
            executive: executiveHash,
          },
        },
      },
      packetData: {
        ...packetData,
        pipeline: {
          ...(packetData.pipeline && typeof packetData.pipeline === "object" ? packetData.pipeline : {}),
          publishFlow: "checkpointed",
          publishStatus: "PUBLISHED",
          checkpoint,
          artifactHashes: {
            dump: dumpHash,
            executive: executiveHash,
          },
        },
      },
    };
    const updated = storedSnapshotId ? await updateLiveCaseSnapshot(storedSnapshotId, nextPublished) : { ok: false };
    publishedSnapshot = updated.ok && updated.snapshot ? updated.snapshot : nextPublished;
    generated.diagnostics = {
      ...(generated.diagnostics && typeof generated.diagnostics === "object" ? generated.diagnostics : {}),
      publishStatus: "PUBLISHED",
    };
  }

  if (checkpointedPublish && dumpOnly) {
    generated.diagnostics = {
      ...(generated.diagnostics && typeof generated.diagnostics === "object" ? generated.diagnostics : {}),
      publishStatus: "DUMP_READY",
    };
  }

  if (publishedSnapshot?.pdfPayload && typeof publishedSnapshot.pdfPayload === "object") {
    const pdfPayload = publishedSnapshot.pdfPayload;
    const verdict = asString(pdfPayload.verdict).toLowerCase();
    const briefStatus = verdict === "ship" ? "approved" : "draft";
    const briefSync = await upsertDecisionBrief({
      decision_id: asString(pdfPayload.decision_id || pdfPayload.decisionId || publishedSnapshot.snapshotId),
      status: briefStatus,
      verdict: verdict || "defer",
      decision_type: asString(
        pdfPayload.decisionType ||
          publishedSnapshot?.packetData?.packetV2?.core?.decision_type ||
          publishedSnapshot?.caseData?.decisionType
      ),
      metric_name: asString(pdfPayload?.forecast?.metricName || pdfPayload?.measurementSpec?.metric || "Primary KPI"),
      window_days: Number(pdfPayload?.forecast?.windowDays || 45),
      p10: Number(pdfPayload?.forecast?.p10 || pdfPayload?.forecast_p10 || 0),
      p50: Number(pdfPayload?.forecast?.p50 || pdfPayload?.forecast_p50 || 0),
      p90: Number(pdfPayload?.forecast?.p90 || pdfPayload?.forecast_p90 || 0),
      owner: asString(pdfPayload.owner),
      recommended_option_id: asString(pdfPayload.recommended_option_id || pdfPayload.recommendedOptionId),
      decision_margin_points: Number(pdfPayload.decision_margin_points || pdfPayload.decisionMarginPoints || 0),
      assumptions: Array.isArray(pdfPayload.assumptions) ? pdfPayload.assumptions : [],
      uncertainties: Array.isArray(pdfPayload.uncertainties) ? pdfPayload.uncertainties : [],
    });
    generated.diagnostics = {
      ...(generated.diagnostics && typeof generated.diagnostics === "object" ? generated.diagnostics : {}),
      decisionBriefSync: {
        configured: Boolean(briefSync.configured),
        synced: Boolean(briefSync.ok),
        missingTable: Boolean(briefSync.missingTable),
        error: briefSync.ok ? "" : asString(briefSync.error),
      },
    };
  }

  const pdfLinks = resolveLiveCasePdfLinks({
    snapshot: publishedSnapshot,
    snapshotId: storedSnapshotId,
    live: true,
    reportMode,
  });
  const responseSnapshot = compactResponse ? compactSnapshot(publishedSnapshot) : publishedSnapshot;

  return json(res, 200, {
    ok: true,
    actor: auth.actor,
    diagnostics: generated.diagnostics || {},
    checkpoint,
    qualityGates: publishedSnapshot?.qualityGates || publishedSnapshot?.pdfPayload?.qualityGates || null,
    snapshot: responseSnapshot,
    decisionPacketV2:
      (!compactResponse && publishedSnapshot?.packetData?.packetV2 && typeof publishedSnapshot.packetData.packetV2 === "object"
        ? publishedSnapshot.packetData.packetV2
        : !compactResponse && dumpSnapshot?.packetData?.packetV2 && typeof dumpSnapshot.packetData.packetV2 === "object"
          ? dumpSnapshot.packetData.packetV2
          : null),
    latestPdfUrl: pdfLinks.latestPdfUrl,
    latestPdfKind: pdfLinks.latestPdfKind,
    latestMemoPdfUrl: pdfLinks.latestMemoPdfUrl,
    latestAuditPdfUrl: pdfLinks.latestAuditPdfUrl,
    latestDumpPdfUrl: pdfLinks.latestAuditPdfUrl,
    memoPublished: pdfLinks.memoPublished,
    reportMode,
    publishFlow: checkpointedPublish ? "checkpointed" : "legacy",
    customMode: parsedOverrides.customMode,
  });
};
