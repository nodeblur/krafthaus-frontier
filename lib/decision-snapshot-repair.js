const { asString } = require("./http");
const {
  fetchPilotIntakeById,
  updatePilotIntakeLifecycle,
  updatePilotIntakePacket,
} = require("./pilot-intake/storage");
const { collectLiveMarketEvidence, normalizeUrl } = require("./live-market-evidence");
const decisionEvaluateHandler = require("../api/decision-evaluate");

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function hasRichDecisionSnapshot(snapshot = {}) {
  const safeSnapshot = asObject(snapshot) || {};
  return Boolean(
    (safeSnapshot.decision && Object.keys(safeSnapshot.decision).length) ||
      (safeSnapshot.meta && Object.keys(safeSnapshot.meta).length) ||
      (Array.isArray(safeSnapshot.scorecard) && safeSnapshot.scorecard.length) ||
      (Array.isArray(safeSnapshot.tradeoffs) && safeSnapshot.tradeoffs.length) ||
      (Array.isArray(safeSnapshot.next_actions) && safeSnapshot.next_actions.length) ||
      (Array.isArray(safeSnapshot.citations) && safeSnapshot.citations.length)
  );
}

function hasStrongEvidenceCitation(entry = {}) {
  const item = asObject(entry) || {};
  return Boolean(
    asString(item.url) ||
      asString(item.quote)
  );
}

function hasStrongExternalEvidenceSnapshot(snapshot = {}) {
  const safeSnapshot = asObject(snapshot) || {};
  const runtimeCitations = asArray(safeSnapshot.citations);
  const marketCitations = asArray(safeSnapshot.market_evidence_citations);
  return marketCitations.some((entry) => hasStrongEvidenceCitation(entry)) || runtimeCitations.some((entry) => hasStrongEvidenceCitation(entry));
}

function readStoredPacket(item = {}) {
  return (
    asObject(item.canonical_packet_json) ||
    asObject(item.packet_draft_json) ||
    asObject(item.decision_snapshot?.packet_state?.canonical_packet) ||
    asObject(item.decision_snapshot?.packet_state?.packet_draft)
  );
}

function buildDecisionSnapshot(previousSnapshot, decisionRun = null) {
  const snapshot = asObject(previousSnapshot) ? { ...previousSnapshot } : {};
  if (decisionRun && decisionRun.ok) {
    snapshot.status = asString(decisionRun.status, "ok");
    snapshot.engine = asString(decisionRun.engine, "decide");
    snapshot.decision = asObject(decisionRun.decision) || {};
    snapshot.scorecard = Array.isArray(decisionRun.scorecard) ? decisionRun.scorecard.slice(0, 6) : [];
    snapshot.tradeoffs = Array.isArray(decisionRun.tradeoffs) ? decisionRun.tradeoffs.slice(0, 8) : [];
    snapshot.next_actions = Array.isArray(decisionRun.next_actions) ? decisionRun.next_actions.slice(0, 8) : [];
    snapshot.citations = Array.isArray(decisionRun.citations) ? decisionRun.citations.slice(0, 8) : [];
    snapshot.meta = asObject(decisionRun.meta) || {};
  }
  snapshot.updated_at = new Date().toISOString();
  return snapshot;
}

function dedupeEvidenceSources(entries = []) {
  const seen = new Set();
  return asArray(entries).filter((entry) => {
    const item = asObject(entry);
    if (!item) return false;
    const name = asString(item.name || item.title);
    const url = asString(item.url);
    if (!name && !url) return false;
    const key = `${name}|${url}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function mergePacketSources(packet = {}, externalEvidence = {}, generatedAt = "") {
  const safePacket = asObject(packet);
  if (!safePacket) return null;
  const provenance = asObject(safePacket.provenance) || {};
  const existingSources = asArray(provenance.sources);
  const externalSources = asArray(externalEvidence.citations)
    .map((entry, idx) => {
      const item = asObject(entry) || {};
      const title = asString(item.title || item.name, `external_source_${idx + 1}`);
      const url = normalizeUrl(item.url || "");
      if (!title && !url) return null;
      return {
        name: title || url || `external_source_${idx + 1}`,
        url,
        fetched_at: asString(item.fetchedAt, generatedAt),
      };
    })
    .filter(Boolean);

  return {
    ...safePacket,
    provenance: {
      ...provenance,
      sources: dedupeEvidenceSources([...existingSources, ...externalSources]).slice(0, 12),
    },
  };
}

function readCompanyUrl(item = {}, packet = {}) {
  const moduleFields = asObject(packet.module?.fields) || {};
  const direct = normalizeUrl(
    asString(packet.company_url || packet.companyUrl || moduleFields.company_url || moduleFields.companyUrl || item.company_url || item.companyUrl)
  );
  if (direct) return direct;
  const sourceUrl = asArray(packet.provenance?.sources)
    .map((entry) => normalizeUrl(entry?.url || ""))
    .find(Boolean);
  return sourceUrl || "";
}

function readRepairContext(item = {}, packet = {}) {
  const options = asArray(packet.core?.options)
    .map((entry) => {
      const itemValue = asObject(entry) || {};
      return asString(itemValue.summary || itemValue.label || itemValue.id);
    })
    .filter(Boolean)
    .slice(0, 8);
  const constraints = asArray(packet.core?.constraints)
    .map((entry) => {
      if (typeof entry === "string") return asString(entry);
      return asString(entry?.text || entry?.label || entry?.value);
    })
    .filter(Boolean)
    .slice(0, 12);

  return {
    companyUrl: readCompanyUrl(item, packet),
    question: asString(packet.core?.question, asString(item.notes)),
    decisionType: asString(packet.decision_type || item.decision_type, "generic"),
    options,
    constraints,
  };
}

function buildRepairContextInputs(externalEvidence = {}) {
  const rollup = asObject(externalEvidence.rollup) || {};
  const stats = asObject(externalEvidence.stats) || {};
  const researchPlan = asObject(externalEvidence.researchPlan) || {};
  const summaryLines = asArray(externalEvidence.summaryLines).map((entry) => asString(entry)).filter(Boolean).slice(0, 6);
  const citations = asArray(externalEvidence.citations).slice(0, 8);
  return {
    external_evidence: {
      enabled: Boolean(externalEvidence.enabled),
      company_url: asString(externalEvidence.companyUrl),
      signal_direction: asString(rollup.signalDirection),
      usage_bias: Number(rollup.usageBias || 0),
      trust_pressure: Number(rollup.trustPressure || 0),
      successful_pages: Number(stats.successfulPages || 0),
      competitor_count: Number(stats.competitorCount || 0),
      market_signal_count: Number(stats.marketSignalCount || 0),
      summary_lines: summaryLines,
      competitor_targets: asArray(researchPlan.competitorTargets).map((entry) => asString(entry)).filter(Boolean).slice(0, 6),
      market_signal_targets: asArray(researchPlan.marketSignalTargets).map((entry) => asString(entry)).filter(Boolean).slice(0, 6),
    },
    external_evidence_summary_lines: summaryLines,
    external_evidence_citations: citations.map((entry) => ({
      title: asString(entry?.title || entry?.name),
      url: normalizeUrl(entry?.url || ""),
      quote: asString(entry?.quote),
      reasoning_lines: asArray(entry?.reasoningLines || entry?.reasoning_lines).map((line) => asString(line)).filter(Boolean).slice(0, 4),
    })),
  };
}

function applyExternalEvidenceToSnapshot(snapshot = {}, externalEvidence = {}, companyUrl = "") {
  const next = asObject(snapshot) ? { ...snapshot } : {};
  const rollup = asObject(externalEvidence.rollup) || {};
  const stats = asObject(externalEvidence.stats) || {};
  const researchPlan = asObject(externalEvidence.researchPlan) || {};
  next.company_url = asString(companyUrl || externalEvidence.companyUrl);
  next.market_evidence_summary = asArray(externalEvidence.summaryLines).map((entry) => asString(entry)).filter(Boolean).slice(0, 6);
  next.market_evidence_citations = asArray(externalEvidence.citations)
    .map((entry) => {
      const item = asObject(entry) || {};
      return {
        title: asString(item.title || item.name),
        url: normalizeUrl(item.url || ""),
        quote: asString(item.quote),
        reasoning_lines: asArray(item.reasoningLines || item.reasoning_lines).map((line) => asString(line)).filter(Boolean).slice(0, 4),
      };
    })
    .filter((entry) => entry.title || entry.url)
    .slice(0, 8);
  next.external_evidence = {
    enabled: Boolean(externalEvidence.enabled),
    company_url: asString(companyUrl || externalEvidence.companyUrl),
    signal_direction: asString(rollup.signalDirection),
    usage_bias: Number(rollup.usageBias || 0),
    trust_pressure: Number(rollup.trustPressure || 0),
    successful_pages: Number(stats.successfulPages || 0),
    competitor_count: Number(stats.competitorCount || 0),
    market_signal_count: Number(stats.marketSignalCount || 0),
    research_plan: researchPlan,
  };
  return next;
}

function createJsonCaptureResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: "",
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
    },
    end(value = "") {
      this.body = String(value || "");
      return this.body;
    },
  };
}

async function invokeDecisionEvaluation({ requestId = "", intakeId = "", packetId = "", extraInputs = null } = {}) {
  const req = {
    method: "POST",
    body: {
      request_id: asString(requestId),
      intake_id: asString(intakeId),
      packet_id: asString(packetId),
      context:
        extraInputs && typeof extraInputs === "object"
          ? {
              inputs: extraInputs,
            }
          : undefined,
    },
    headers: {},
  };
  const res = createJsonCaptureResponse();
  await decisionEvaluateHandler(req, res);
  let body = {};
  try {
    body = res.body ? JSON.parse(res.body) : {};
  } catch {
    body = { ok: false, error: "Invalid evaluation response." };
  }
  return {
    statusCode: Number(res.statusCode || 0),
    body,
  };
}

function normalizeLifecycleStatus(value) {
  return asString(value).toLowerCase() || "submitted";
}

function resolvePreservedPacketStage(item = {}, packet = {}) {
  const lifecycle = normalizeLifecycleStatus(item.lifecycle_status);
  if (lifecycle === "delivered" || lifecycle === "closed" || asString(item.delivered_at)) {
    return "delivered";
  }
  const stage = asString(item.packet_stage || packet.stage).toLowerCase();
  return stage || "decided";
}

function clonePacketWithStage(packet, stage) {
  const safePacket = asObject(packet);
  if (!safePacket) return null;
  return {
    ...safePacket,
    stage: asString(stage, safePacket.stage),
  };
}

async function repairStoredDecisionArtifacts({ intakeId = "", item = null, actor = "system" } = {}) {
  const normalizedIntakeId = asString(intakeId || item?.intake_id);
  if (!normalizedIntakeId) {
    return {
      ok: false,
      repaired: false,
      status: 400,
      error: "Missing intake_id",
    };
  }

  const lookup =
    item && typeof item === "object"
      ? { ok: true, item }
      : await fetchPilotIntakeById({ intakeId: normalizedIntakeId });
  if (!lookup.ok || !lookup.item) {
    return {
      ok: false,
      repaired: false,
      status: lookup.status || 404,
      error: lookup.error || "Unable to load intake.",
    };
  }

  const currentItem = lookup.item;
  if (hasRichDecisionSnapshot(currentItem.decision_snapshot) && hasStrongExternalEvidenceSnapshot(currentItem.decision_snapshot)) {
    return {
      ok: true,
      repaired: false,
      item: currentItem,
    };
  }

  const packet = readStoredPacket(currentItem);
  const packetId = asString(packet?.packet_id);
  if (!packet || !packetId) {
    return {
      ok: false,
      repaired: false,
      status: 409,
      error: "Stored packet is unavailable for repair.",
      item: currentItem,
    };
  }

  const repairContext = readRepairContext(currentItem, packet);
  const externalEvidence = await collectLiveMarketEvidence({
    generatedAt: new Date().toISOString(),
    companyUrl: repairContext.companyUrl,
    question: repairContext.question,
    options: repairContext.options,
    constraints: repairContext.constraints,
    decisionType: repairContext.decisionType,
  }).catch(() => ({
    enabled: false,
    companyUrl: repairContext.companyUrl,
    citations: [],
    summaryLines: [],
    rollup: {},
    stats: {},
    researchPlan: {},
  }));

  const requestId = `kh-snapshot-repair-${normalizedIntakeId}-${Date.now().toString(36)}`;
  const evaluation = await invokeDecisionEvaluation({
    requestId,
    intakeId: normalizedIntakeId,
    packetId,
    extraInputs: buildRepairContextInputs(externalEvidence),
  });
  if (evaluation.statusCode >= 400 || !evaluation.body || evaluation.body.ok === false) {
    return {
      ok: false,
      repaired: false,
      status: evaluation.statusCode || 502,
      error: asString(evaluation.body?.error, "Decision snapshot repair failed."),
      item: currentItem,
    };
  }

  const refreshed = await fetchPilotIntakeById({ intakeId: normalizedIntakeId });
  const workingItem = refreshed.ok && refreshed.item ? refreshed.item : currentItem;
  const refreshedPacket = readStoredPacket(workingItem);
  const preservedStage = resolvePreservedPacketStage(workingItem, refreshedPacket || packet);
  const canonicalPacket = mergePacketSources(clonePacketWithStage(refreshedPacket || packet, preservedStage), externalEvidence, new Date().toISOString());
  const packetDraft = workingItem.packet_draft_json
    ? mergePacketSources(clonePacketWithStage(workingItem.packet_draft_json, preservedStage), externalEvidence, new Date().toISOString())
    : null;

  if (canonicalPacket) {
    await updatePilotIntakePacket({
      intakeId: normalizedIntakeId,
      currentItem: workingItem,
      actor,
      patch: {
        packet_stage: preservedStage,
        packet_version: asString(canonicalPacket.schema_version || workingItem.packet_version),
        packet_review_status: asString(workingItem.packet_review_status || canonicalPacket.review?.status || "validated"),
        packet_validation_json: asObject(workingItem.packet_validation_json) || asObject(canonicalPacket.review),
        canonical_packet_json: canonicalPacket,
        packet_draft_json: packetDraft,
        attachment_manifest_json: Array.isArray(canonicalPacket.provenance?.attachments)
          ? canonicalPacket.provenance.attachments
          : Array.isArray(workingItem.attachment_manifest_json)
            ? workingItem.attachment_manifest_json
            : [],
        packet_last_compiled_at: new Date().toISOString(),
      },
    }).catch(() => null);
  }

  let snapshot = buildDecisionSnapshot(workingItem.decision_snapshot, evaluation.body);
  snapshot = applyExternalEvidenceToSnapshot(snapshot, externalEvidence, repairContext.companyUrl);
  const lifecycleResult = await updatePilotIntakeLifecycle({
    intakeId: normalizedIntakeId,
    actor,
    patch: {
      decision_snapshot: snapshot,
    },
  });

  if (!lifecycleResult.ok) {
    return {
      ok: false,
      repaired: false,
      status: lifecycleResult.status || 502,
      error: lifecycleResult.error || "Unable to persist repaired decision snapshot.",
      item: workingItem,
    };
  }

  const finalLookup = await fetchPilotIntakeById({ intakeId: normalizedIntakeId });
  return {
    ok: Boolean(finalLookup.ok),
    repaired: true,
    item: finalLookup.ok && finalLookup.item ? finalLookup.item : workingItem,
    evaluation: evaluation.body,
  };
}

module.exports = {
  hasRichDecisionSnapshot,
  repairStoredDecisionArtifacts,
};
