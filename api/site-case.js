const { json, asString } = require("../lib/http");
const { fetchPilotIntakeStats } = require("../lib/pilot-intake/storage");
const { fetchLatestLiveCaseSnapshot } = require("../lib/live-case-storage");
const { extractSnapshotPublishStatus, resolveLiveCasePdfLinks } = require("../lib/report-routes");

const defaultCase = {
  sample: false,
  title: "Illustrative usage-billing decision snapshot",
  summary:
    "De-identified illustrative case showing one decision from question to recommendation.",
  problem: "Should we use automatic overage billing or burst packs for extra API usage?",
  options: "A) Burst packs only, B) Automatic overage billing, C) Hybrid (burst default + capped opt-in overage)",
  recommendation: "Ship hybrid usage policy (policy-safe).",
  outcome: "Estimated +2% to +5% directional lift in target metric versus baseline (illustrative).",
  votes: "Sample",
  lead: "Directional",
  verdict: "Illustrative",
  date: "Sample",
};

function buildCaseFromEnv() {
  const fromJson = process.env.KRAFTHAUS_CASE_JSON;
  if (fromJson) {
    try {
      const parsed = JSON.parse(fromJson);
      if (parsed && typeof parsed === "object") {
        return {
          sample: Boolean(parsed.sample),
          title: asString(parsed.title, defaultCase.title),
          summary: asString(parsed.summary, defaultCase.summary),
          problem: asString(parsed.problem, defaultCase.problem),
          options: asString(parsed.options, defaultCase.options),
          recommendation: asString(parsed.recommendation, defaultCase.recommendation),
          outcome: asString(parsed.outcome, defaultCase.outcome),
          votes: asString(String(parsed.votes ?? ""), defaultCase.votes),
          lead: asString(String(parsed.lead ?? ""), defaultCase.lead),
          verdict: asString(String(parsed.verdict ?? ""), defaultCase.verdict),
          date: asString(String(parsed.date ?? ""), defaultCase.date),
        };
      }
    } catch (error) {
      console.error("[site-case] invalid KRAFTHAUS_CASE_JSON", error?.message || error);
    }
  }

  const envDriven = {
    sample: String(process.env.KRAFTHAUS_CASE_SAMPLE || "true") !== "false",
    title: asString(process.env.KRAFTHAUS_CASE_TITLE, defaultCase.title),
    summary: asString(process.env.KRAFTHAUS_CASE_SUMMARY, defaultCase.summary),
    problem: asString(process.env.KRAFTHAUS_CASE_PROBLEM, defaultCase.problem),
    options: asString(process.env.KRAFTHAUS_CASE_OPTIONS, defaultCase.options),
    recommendation: asString(process.env.KRAFTHAUS_CASE_RECOMMENDATION, defaultCase.recommendation),
    outcome: asString(process.env.KRAFTHAUS_CASE_OUTCOME, defaultCase.outcome),
    votes: asString(process.env.KRAFTHAUS_CASE_VOTES, defaultCase.votes),
    lead: asString(process.env.KRAFTHAUS_CASE_LEAD, defaultCase.lead),
    verdict: asString(process.env.KRAFTHAUS_CASE_VERDICT, defaultCase.verdict),
    date: asString(process.env.KRAFTHAUS_CASE_DATE, defaultCase.date),
  };

  return envDriven;
}

function normalizeIntakeStats(raw) {
  const configured = Boolean(raw && raw.configured);
  if (!raw || raw.ok === false) {
    return {
      configured,
      available: false,
      count: 0,
      latestSubmittedAt: null,
      mode: configured ? "supabase" : "log-only",
    };
  }

  return {
    configured,
    available: configured,
    count: Number.isFinite(raw.count) ? raw.count : 0,
    latestSubmittedAt: asString(raw.latestSubmittedAt) || null,
    mode: asString(raw.mode, configured ? "supabase" : "log-only"),
  };
}

module.exports = async (req, res) => {
  if (req.method && req.method !== "GET") {
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const envCase = buildCaseFromEnv();
  const liveCase = await fetchLatestLiveCaseSnapshot();
  let caseData = envCase;
  let packetData = null;
  let packetV2 = null;
  const defaultPdfLinks = resolveLiveCasePdfLinks({ live: true, reportMode: "memo" });
  let latestPdfUrl = defaultPdfLinks.latestPdfUrl;
  let latestMemoPdfUrl = defaultPdfLinks.latestMemoPdfUrl;
  let latestAuditPdfUrl = defaultPdfLinks.latestAuditPdfUrl;
  let latestPdfKind = defaultPdfLinks.latestPdfKind;
  let memoPublished = defaultPdfLinks.memoPublished;
  let source = "env_or_default";

  if (liveCase.ok && liveCase.found && liveCase.snapshot) {
    source = "live_snapshot";
    caseData = {
      ...defaultCase,
      ...(liveCase.snapshot.caseData && typeof liveCase.snapshot.caseData === "object" ? liveCase.snapshot.caseData : {}),
      sample: false,
    };
    packetData =
      liveCase.snapshot.packetData && typeof liveCase.snapshot.packetData === "object"
        ? liveCase.snapshot.packetData
        : null;
    packetV2 =
      packetData && packetData.packetV2 && typeof packetData.packetV2 === "object"
        ? packetData.packetV2
        : packetData && packetData.packetJson && packetData.packetJson.schema_version === "2.0.0"
          ? packetData.packetJson
          : null;
    const snapshotId = asString(liveCase.snapshot.snapshotId);
    const pdfLinks = resolveLiveCasePdfLinks({
      snapshot: liveCase.snapshot,
      snapshotId,
      live: true,
      reportMode: "memo",
    });
    latestPdfUrl = pdfLinks.latestPdfUrl;
    latestMemoPdfUrl = pdfLinks.latestMemoPdfUrl;
    latestAuditPdfUrl = pdfLinks.latestAuditPdfUrl;
    latestPdfKind = pdfLinks.latestPdfKind;
    memoPublished = pdfLinks.memoPublished;
  } else if (liveCase.ok && !liveCase.found) {
    source = liveCase.configured ? "env_fallback_no_live_snapshot" : "env_fallback_unconfigured";
  } else if (!liveCase.ok) {
    source = "env_fallback_live_snapshot_error";
  }

  const intakeStats = normalizeIntakeStats(await fetchPilotIntakeStats());
  return json(res, 200, {
    ok: true,
    source,
    case: caseData,
    packet: packetData,
    packetV2,
    latestPdfUrl,
    latestMemoPdfUrl,
    latestAuditPdfUrl,
    latestPdfKind,
    memoPublished,
    liveCase: {
      configured: Boolean(liveCase.configured),
      found: Boolean(liveCase.found),
      snapshotId: asString(liveCase.snapshot?.snapshotId),
      generatedAt: asString(liveCase.snapshot?.generatedAt),
      paidReady: Boolean(liveCase.snapshot?.qualityGates?.paidReady || liveCase.snapshot?.pdfPayload?.qualityGates?.paidReady),
      qualityStatus: asString(liveCase.snapshot?.qualityGates?.statusLabel || liveCase.snapshot?.pdfPayload?.qualityGates?.statusLabel),
      publishStatus: extractSnapshotPublishStatus(liveCase.snapshot),
      memoPublished,
      latestPdfKind,
    },
    intakeStats,
  });
};
