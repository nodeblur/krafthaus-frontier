(function initKrafthausProofUi(global) {
  function createProofController(options = {}) {
    const proofBaselines = options.proofBaselines || {};
    const proofSeedDefaults = options.proofSeedDefaults || {};
    const caseSeedDefaults = options.caseSeedDefaults || {};
    const isMarketingPage = typeof options.isMarketingPage === "function" ? options.isMarketingPage : () => false;
    const isSupabaseConfigured =
      typeof options.isSupabaseConfigured === "function" ? options.isSupabaseConfigured : () => false;
    const supabaseGet =
      typeof options.supabaseGet === "function"
        ? options.supabaseGet
        : async () => {
            throw new Error("Supabase getter not configured");
          };
    const getLocalSubmissions =
      typeof options.getLocalSubmissions === "function" ? options.getLocalSubmissions : () => [];
    const getLocalAlphaVotes = typeof options.getLocalAlphaVotes === "function" ? options.getLocalAlphaVotes : () => [];
    const getLocalSentimentVotes =
      typeof options.getLocalSentimentVotes === "function" ? options.getLocalSentimentVotes : () => [];
    const computeActionRate = typeof options.computeActionRate === "function" ? options.computeActionRate : () => null;
    const parseTimestamp = typeof options.parseTimestamp === "function" ? options.parseTimestamp : () => null;
    const formatDuration = typeof options.formatDuration === "function" ? options.formatDuration : () => "--";
    const formatSignedPercent =
      typeof options.formatSignedPercent === "function" ? options.formatSignedPercent : () => "--";
    const formatPointDelta = typeof options.formatPointDelta === "function" ? options.formatPointDelta : () => "--";
    const formatTimestamp = typeof options.formatTimestamp === "function" ? options.formatTimestamp : () => "";
    const fetchCase = typeof options.fetchCase === "function" ? options.fetchCase : fetch;
    const fetchDecisionMetrics =
      typeof options.fetchDecisionMetrics === "function" ? options.fetchDecisionMetrics : fetch;
    const baseAsString = typeof options.asString === "function" ? options.asString : (value) => String(value || "").trim();
    function asString(value, fallback = "") {
      const text = baseAsString(value);
      return typeof text === "string" && text.trim() ? text.trim() : fallback;
    }

    function parseFirstNumber(value) {
      if (typeof value === "number" && Number.isFinite(value)) return value;
      const raw = asString(value).replace(/,/g, "");
      if (!raw) return NaN;
      const match = raw.match(/-?\d+(?:\.\d+)?/);
      return match ? Number(match[0]) : Number(raw);
    }

    function formatDirectionalPercent(deltaValue, baselineValue) {
      const delta = Number(deltaValue);
      const baseline = Number(baselineValue);
      if (!Number.isFinite(delta) || !Number.isFinite(baseline) || baseline === 0) return "";
      return "Illustrative: estimated directional lift versus baseline.";
    }

    function normalizePercentToken(token) {
      const parsed = parseFirstNumber(token);
      if (!Number.isFinite(parsed)) return "";
      const rounded = Math.max(1, Math.round(Math.abs(parsed)));
      const sign = parsed >= 0 ? "+" : "-";
      return `${sign}${rounded}%`;
    }

    function normalizeImpactText(rawValue, fallback = "Directional KPI improvement estimate versus baseline.") {
      const raw = asString(rawValue);
      if (!raw) return fallback;

      if (/per\s*\$?1,?000\s+baseline\s+revenue/i.test(raw)) {
        return raw;
      }

      const percentMatches = Array.from(raw.matchAll(/[+-]?\d+(?:\.\d+)?\s*%/g)).map((match) =>
        match[0].replace(/\s+/g, "")
      );
      if (percentMatches.length >= 2) {
        const low = normalizePercentToken(percentMatches[0]);
        const high = normalizePercentToken(percentMatches[1]);
        if (low && high) {
          return `Estimated ${low} to ${high} directional lift in target metric versus baseline.`;
        }
        return fallback;
      }
      if (percentMatches.length === 1) {
        return "Illustrative: estimated directional lift versus baseline.";
      }

      if (/\$|usd|mrr/i.test(raw)) {
        return fallback;
      }

      return raw;
    }

    function sanitizeCaseTitle(value) {
      const raw = asString(value);
      if (!raw) return "Sample usage-billing decision snapshot";
      if (/^live\b/i.test(raw) || /anonymized/i.test(raw)) {
        return "Sample usage-billing decision snapshot";
      }
      return raw;
    }

    function sanitizeCaseSummary(value) {
      const raw = asString(value);
      if (!raw) return "De-identified sample case showing one decision from question to recommendation.";
      if (/derived from live|live decide|runtime config/i.test(raw)) {
        return "De-identified sample case showing one decision from question to recommendation.";
      }
      return raw;
    }

    function setProofText(id, text) {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    }

    function formatShortDate(value) {
      const time = Date.parse(asString(value));
      if (!Number.isFinite(time)) return "--";
      try {
        return new Intl.DateTimeFormat(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
        }).format(new Date(time));
      } catch {
        return "--";
      }
    }

    function setDatasetBadge(id, isLive) {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = isLive ? "Live decision dataset" : "Baseline dataset";
      el.classList.toggle("is-live", isLive);
    }

    function setProofDelta(id, text, tone) {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      el.classList.remove("good", "bad", "flat");
      if (tone === "good" || tone === "bad" || tone === "flat") {
        el.classList.add("proof-delta", tone);
      }
    }

    function calculateProofMetrics(snapshot) {
      const submissionTimes = snapshot.submissions
        .map((row) => parseTimestamp(row.created_at))
        .filter((value) => value != null);
      const voteTimes = snapshot.votes
        .map((row) => parseTimestamp(row.created_at))
        .filter((value) => value != null);
      const sentimentTimes = snapshot.sentiments
        .map((row) => parseTimestamp(row.created_at))
        .filter((value) => value != null);

      submissionTimes.sort((a, b) => a - b);
      voteTimes.sort((a, b) => a - b);
      sentimentTimes.sort((a, b) => a - b);

      const startedAt = submissionTimes.length ? submissionTimes[0] : null;
      const latestEvent = [...submissionTimes, ...voteTimes, ...sentimentTimes].sort((a, b) => b - a)[0] ?? null;
      const firstSignalEvent = [...voteTimes, ...sentimentTimes].sort((a, b) => a - b)[0] ?? null;

      const cycleHours =
        startedAt != null && latestEvent != null && latestEvent >= startedAt
          ? (latestEvent - startedAt) / (1000 * 60 * 60)
          : null;
      const signalHours =
        startedAt != null && firstSignalEvent != null && firstSignalEvent >= startedAt
          ? (firstSignalEvent - startedAt) / (1000 * 60 * 60)
          : null;

      const bullish = snapshot.sentiments.filter((vote) => vote.direction === "bullish").length;
      const bearish = snapshot.sentiments.filter((vote) => vote.direction === "bearish").length;
      const totalSentiment = bullish + bearish;
      const confidencePct = totalSentiment ? Math.round((Math.abs(bullish - bearish) / totalSentiment) * 100) : null;
      const actionRatePct = computeActionRate(snapshot.sentiments);

      return {
        cycleHours,
        signalHours,
        confidencePct,
        actionRatePct,
      };
    }

    function renderProofMetrics(metrics, sourceLabel) {
      const hasLiveData =
        metrics.cycleHours != null ||
        metrics.signalHours != null ||
        metrics.confidencePct != null ||
        metrics.actionRatePct != null;

      const resolved = {
        cycleHours: metrics.cycleHours ?? proofSeedDefaults.cycleHours,
        signalHours: metrics.signalHours ?? proofSeedDefaults.signalHours,
        confidencePct: metrics.confidencePct ?? proofSeedDefaults.confidencePct,
        actionRatePct: metrics.actionRatePct ?? proofSeedDefaults.actionRatePct,
      };

      const cycleCurrent = formatDuration(resolved.cycleHours);
      const signalCurrent = formatDuration(resolved.signalHours);
      const confidenceCurrent = `${resolved.confidencePct}%`;
      const actionCurrent = `${resolved.actionRatePct}%`;

      const cycleDeltaPct =
        resolved.cycleHours == null
          ? null
          : ((resolved.cycleHours - proofBaselines.cycleHours) / proofBaselines.cycleHours) * 100;
      const signalDeltaPct =
        resolved.signalHours == null
          ? null
          : ((resolved.signalHours - proofBaselines.signalHours) / proofBaselines.signalHours) * 100;
      const confidenceDeltaPts =
        resolved.confidencePct == null ? null : resolved.confidencePct - proofBaselines.confidencePct;
      const actionDeltaPts = resolved.actionRatePct == null ? null : resolved.actionRatePct - proofBaselines.actionRatePct;

      setProofText("proof-cycle-value", cycleCurrent);
      setProofText("proof-signal-value", signalCurrent);
      setProofText("proof-confidence-value", confidenceCurrent);
      setProofText("proof-action-value", actionCurrent);
      setProofText("proof-mobile-cycle", cycleCurrent);
      setProofText("proof-mobile-signal", signalCurrent);
      setProofText("proof-mobile-confidence", confidenceCurrent);
      setProofText("proof-mobile-action", actionCurrent);
      setProofText("hero-action-value", actionCurrent);
      setProofText("hero-cycle-value", cycleCurrent);

      setProofText("proof-table-cycle-current", cycleCurrent);
      setProofText("proof-table-signal-current", signalCurrent);
      setProofText("proof-table-confidence-current", confidenceCurrent);
      setProofText("proof-table-action-current", actionCurrent);

      const cycleTone =
        cycleDeltaPct == null ? "flat" : cycleDeltaPct < 0 ? "good" : cycleDeltaPct > 0 ? "bad" : "flat";
      const signalTone =
        signalDeltaPct == null ? "flat" : signalDeltaPct < 0 ? "good" : signalDeltaPct > 0 ? "bad" : "flat";
      const confidenceTone =
        confidenceDeltaPts == null ? "flat" : confidenceDeltaPts > 0 ? "good" : confidenceDeltaPts < 0 ? "bad" : "flat";
      const actionTone =
        actionDeltaPts == null ? "flat" : actionDeltaPts > 0 ? "good" : actionDeltaPts < 0 ? "bad" : "flat";

      setProofDelta(
        "proof-table-cycle-delta",
        cycleDeltaPct == null ? "--" : formatSignedPercent(cycleDeltaPct),
        cycleTone
      );
      setProofDelta(
        "proof-table-signal-delta",
        signalDeltaPct == null ? "--" : formatSignedPercent(signalDeltaPct),
        signalTone
      );
      setProofDelta(
        "proof-table-confidence-delta",
        confidenceDeltaPts == null ? "--" : formatPointDelta(confidenceDeltaPts),
        confidenceTone
      );
      setProofDelta(
        "proof-table-action-delta",
        actionDeltaPts == null ? "--" : formatPointDelta(actionDeltaPts),
        actionTone
      );

      if (!hasLiveData) {
        // Keep sample defaults on public pages instead of synthetic precision.
        setProofText("proof-cycle-value", "Typical: about 1 hour");
        setProofText("proof-signal-value", "Usually back in about 1 hour");
        setProofText("proof-mobile-cycle", "Typical: about 1 hour");
        setProofText("proof-mobile-signal", "Usually back in about 1 hour");
      }

      const label = hasLiveData ? sourceLabel : "Baseline dataset";
      setProofText("proof-updated", `${label} • ${formatTimestamp(Date.now())}`);
      setProofText(
        "proof-context-note",
        hasLiveData
          ? "Directional scorecard from the current decision dataset."
          : "Sample values shown below illustrate memo structure and recommendation framing."
      );
      setProofText(
        "hero-proof-source",
        hasLiveData
          ? `${sourceLabel} dataset active.`
          : "Illustrative sample values shown. Live decision metrics replace this after your first live run."
      );
      setProofText(
        "proof-mobile-updated",
        hasLiveData
          ? `${sourceLabel} dataset active.`
          : "Sample values shown for preview. Live decision data appears after your first live run."
      );
      setDatasetBadge("hero-metrics-dataset-badge", hasLiveData);
      setDatasetBadge("hero-packet-dataset-badge", hasLiveData);
    }

    function renderIntakeStats(stats) {
      const countEl = document.getElementById("proof-intake-count");
      const latestEl = document.getElementById("proof-intake-latest");
      const noteEl = document.getElementById("proof-intake-note");
      const heroCountEl = document.getElementById("hero-trust-intake-count");
      const heroDetailEl = document.getElementById("hero-trust-intake-detail");

      if (!stats || !stats.configured) {
        if (countEl) countEl.textContent = "--";
        if (latestEl) latestEl.textContent = "--";
        if (noteEl) noteEl.textContent = "Live decision activity appears here when decision storage is connected.";
        if (heroCountEl) heroCountEl.textContent = "--";
        if (heroDetailEl) heroDetailEl.textContent = "Live count appears when decision storage is connected.";
        return;
      }

      if (countEl) countEl.textContent = String(Number.isFinite(stats.count) ? stats.count : 0);
      if (latestEl) {
        latestEl.textContent = stats.latestSubmittedAt ? formatShortDate(stats.latestSubmittedAt) : "No decisions yet";
      }
      if (heroCountEl) {
        heroCountEl.textContent = String(Number.isFinite(stats.count) ? stats.count : 0);
      }
      if (heroDetailEl) {
        heroDetailEl.textContent = stats.latestSubmittedAt
          ? `Latest decision: ${formatShortDate(stats.latestSubmittedAt)}`
          : "Storage connected. Waiting for first decision.";
      }

      if (noteEl) {
        if ((Number.isFinite(stats.count) ? stats.count : 0) > 0) {
          noteEl.textContent = "Live decision activity from production submissions.";
        } else {
          noteEl.textContent = "Decision storage is connected. First verified decision will appear here.";
        }
      }
    }

    function renderDecisionMetrics(metrics) {
      const startedEl = document.getElementById("proof-engine-started");
      const okEl = document.getElementById("proof-engine-ok");
      const degradedEl = document.getElementById("proof-engine-degraded");
      const failedEl = document.getElementById("proof-engine-failed");
      const p95El = document.getElementById("proof-engine-p95");
      const circuitEl = document.getElementById("proof-engine-circuit");
      const updatedEl = document.getElementById("proof-engine-updated");
      const intakeSummaryEl = document.getElementById("proof-engine-intake-summary");
      const intakeLatencyEl = document.getElementById("proof-engine-intake-latency");
      const pdfSummaryEl = document.getElementById("proof-engine-pdf-summary");
      const pdfLatencyEl = document.getElementById("proof-engine-pdf-latency");
      const noteEl = document.getElementById("proof-engine-note");

      if (
        !startedEl ||
        !okEl ||
        !degradedEl ||
        !failedEl ||
        !p95El ||
        !circuitEl ||
        !updatedEl ||
        !intakeSummaryEl ||
        !intakeLatencyEl ||
        !pdfSummaryEl ||
        !pdfLatencyEl ||
        !noteEl
      ) {
        return;
      }

      if (!metrics || metrics.ok === false) {
        startedEl.textContent = "--";
        okEl.textContent = "--";
        degradedEl.textContent = "--";
        failedEl.textContent = "--";
        p95El.textContent = "--";
        circuitEl.textContent = "--";
        intakeSummaryEl.textContent = "--";
        intakeLatencyEl.textContent = "p95 --";
        pdfSummaryEl.textContent = "--";
        pdfLatencyEl.textContent = "p95 --";
        updatedEl.textContent = "Metrics unavailable";
        noteEl.textContent = "Decision-engine metrics appear here when evaluations run through /api/decision-evaluate.";
        return;
      }

      const totals = metrics.totals || {};
      const latency = metrics.latency || {};
      const circuit = metrics.circuit_breaker || {};
      const windowMinutes = Math.max(1, Math.round(Number(metrics.window_ms || 0) / 60000));
      const p95 = Number(latency.p95_ms);
      const recentFailures = Number(circuit.recent_failures || 0);
      const failureThreshold = Number(circuit.failure_threshold || 0);
      const endpointMetrics = metrics.endpoints && typeof metrics.endpoints === "object" ? metrics.endpoints : {};
      const intakeMetrics = endpointMetrics.intake && typeof endpointMetrics.intake === "object" ? endpointMetrics.intake : null;
      const pdfMetrics = endpointMetrics.pdf && typeof endpointMetrics.pdf === "object" ? endpointMetrics.pdf : null;
      const metricAlerts = Array.isArray(metrics.alerts) ? metrics.alerts : [];

      startedEl.textContent = String(Number.isFinite(Number(totals.started)) ? totals.started : 0);
      okEl.textContent = String(Number.isFinite(Number(totals.ok)) ? totals.ok : 0);
      degradedEl.textContent = String(Number.isFinite(Number(totals.degraded)) ? totals.degraded : 0);
      failedEl.textContent = String(Number.isFinite(Number(totals.failed)) ? totals.failed : 0);
      p95El.textContent = Number.isFinite(p95) && p95 > 0 ? `${Math.round(p95)} ms` : "--";

      if (circuit.open) {
        const remainingSeconds = Math.max(1, Math.ceil(Number(circuit.remaining_ms || 0) / 1000));
        circuitEl.textContent = `Open (${remainingSeconds}s)`;
      } else {
        circuitEl.textContent = `Closed (${recentFailures}/${failureThreshold || 0})`;
      }

      updatedEl.textContent = `Updated • ${formatTimestamp(Date.now())}`;
      const noteParts = [`Server-side decision events over last ${windowMinutes}m: started, ok, degraded, failed.`];

      if (intakeMetrics && intakeMetrics.totals) {
        const intakeTotals = intakeMetrics.totals;
        const intakeP95 = Number(intakeMetrics.latency?.p95_ms || 0);
        const intakeP95Label = Number.isFinite(intakeP95) && intakeP95 > 0 ? `${Math.round(intakeP95)}ms` : "--";
        intakeSummaryEl.textContent = `${Number(intakeTotals.ok || 0)}/${Number(intakeTotals.started || 0)} ok`;
        intakeLatencyEl.textContent = `p95 ${intakeP95Label}`;
        noteParts.push(
          `Decision requests: ${Number(intakeTotals.ok || 0)}/${Number(intakeTotals.started || 0)} ok, p95 ${intakeP95Label}.`
        );
      } else {
        intakeSummaryEl.textContent = "--";
        intakeLatencyEl.textContent = "p95 --";
      }

      if (pdfMetrics && pdfMetrics.totals) {
        const pdfTotals = pdfMetrics.totals;
        const pdfP95 = Number(pdfMetrics.latency?.p95_ms || 0);
        const pdfP95Label = Number.isFinite(pdfP95) && pdfP95 > 0 ? `${Math.round(pdfP95)}ms` : "--";
        pdfSummaryEl.textContent =
          `${Number(pdfTotals.ok || 0)} ok • ${Number(pdfTotals.degraded || 0)} deg • ${Number(pdfTotals.failed || 0)} fail`;
        pdfLatencyEl.textContent = `p95 ${pdfP95Label}`;
        noteParts.push(
          `PDF: ${Number(pdfTotals.ok || 0)} ok, ${Number(pdfTotals.degraded || 0)} degraded, ${Number(pdfTotals.failed || 0)} failed, p95 ${pdfP95Label}.`
        );
      } else {
        pdfSummaryEl.textContent = "--";
        pdfLatencyEl.textContent = "p95 --";
      }

      if (metricAlerts.length) {
        const condensed = metricAlerts
          .slice(0, 2)
          .map((alert) => `${asString(alert.source, "ops")}:${asString(alert.code, "alert")}`)
          .join(", ");
        noteParts.push(`Alert: ${condensed}.`);
      }

      noteEl.textContent = noteParts.join(" ");
    }

    function renderCaseStudy(caseData) {
      const badge = document.getElementById("case-badge");
      const title = document.getElementById("case-title");
      const summary = document.getElementById("case-summary");
      const problem = document.getElementById("case-problem");
      const options = document.getElementById("case-options");
      const recommendation = document.getElementById("case-recommendation");
      const outcome = document.getElementById("case-outcome");
      const votes = document.getElementById("case-votes");
      const lead = document.getElementById("case-lead");
      const verdict = document.getElementById("case-verdict");
      const date = document.getElementById("case-date");
      const disclaimer = document.getElementById("case-disclaimer");

      if (!badge || !title || !summary || !problem || !options || !recommendation || !outcome) {
        return;
      }

      badge.textContent = "Sample decision case";
      title.textContent = sanitizeCaseTitle(caseData.title);
      summary.textContent = sanitizeCaseSummary(caseData.summary);
      problem.textContent = caseData.problem;
      options.textContent = caseData.options;
      recommendation.textContent = caseData.recommendation;
      outcome.textContent = normalizeImpactText(
        caseData.outcome,
        "Illustrative estimate: directional KPI improvement versus baseline."
      );
      if (votes) votes.textContent = caseData.votes;
      if (lead) lead.textContent = caseData.lead;
      if (verdict) verdict.textContent = caseData.verdict;
      if (date) date.textContent = caseData.date;
      if (disclaimer) {
        disclaimer.textContent = "Sample shown for public clarity. Live customer data is not exposed here.";
      }
    }

    function bindSamplePdfLinks(urlValue) {
      const fallbackUrl = "/memo-pdf?live=1";
      const href = asString(urlValue, fallbackUrl);
      const linkIds = ["hero-sample-pdf-link", "proof-sample-pdf-link", "decision-sample-pdf-link"];
      linkIds.forEach((id) => {
        const node = document.getElementById(id);
        if (!node || node.tagName !== "A") return;
        node.setAttribute("href", href);
      });
    }

    function renderHeroPacketPreview(packetData, packetV2FromApi = null) {
      if (!packetData || typeof packetData !== "object") return;

      const ownerDateEl = document.getElementById("hero-packet-owner-date");
      const recommendationEl = document.getElementById("hero-packet-recommendation");
      const expectedMoveEl = document.getElementById("hero-packet-impact");
      const riskChecksEl = document.getElementById("hero-packet-risk");
      const packetJsonEl = document.getElementById("hero-packet-json");

      const packetV2 =
        (packetV2FromApi && typeof packetV2FromApi === "object" && packetV2FromApi) ||
        (packetData.packetV2 && typeof packetData.packetV2 === "object" && packetData.packetV2) ||
        (packetData.packetJson &&
          typeof packetData.packetJson === "object" &&
          asString(packetData.packetJson.schema_version) === "2.0.0" &&
          packetData.packetJson) ||
        null;

      const recommendationCallV2 = asString(packetV2?.core?.recommendation?.call);
      const expectedDeltaV2 = Number(packetV2?.core?.recommendation?.expected_delta_usd_45d);
      const constraintsV2 = Array.isArray(packetV2?.core?.constraints) ? packetV2.core.constraints : [];
      const passedConstraints = constraintsV2.filter((entry) => asString(entry?.status, "pass").toLowerCase() === "pass").length;
      const totalConstraints = constraintsV2.length;
      const baselineFromPacket =
        parseFirstNumber(packetV2?.core?.measurement?.baseline) ||
        parseFirstNumber(packetV2?.measurement?.baseline) ||
        parseFirstNumber(packetV2?.core?.measurement?.baseline_value) ||
        parseFirstNumber(packetData?.metricBaseline);
      const ownerFromPacket = asString(packetV2?.owner || packetData.owner || packetData.ownerName || packetData.ownerDate);
      const ownerOnly = ownerFromPacket.replace(/\s*-\s*\d{4}-\d{2}-\d{2}.*$/, "").trim();
      const normalizedOwner = /revenue\s*ops|rev\s*ops|revops/i.test(ownerOnly) ? "Pricing owner" : ownerOnly;

      if (ownerDateEl) ownerDateEl.textContent = asString(normalizedOwner, ownerDateEl.textContent);
      if (recommendationEl) {
        recommendationEl.textContent = asString(recommendationCallV2 || packetData.recommendedAction, recommendationEl.textContent);
      }
      if (expectedMoveEl) {
        const directionalFromPacket = formatDirectionalPercent(expectedDeltaV2, baselineFromPacket);
        expectedMoveEl.textContent =
          directionalFromPacket ||
          normalizeImpactText(
            packetData.expectedKpiMove,
            "Illustrative estimate: directional KPI improvement versus baseline."
          );
      }
      if (riskChecksEl) {
        riskChecksEl.textContent =
          packetV2 && totalConstraints
            ? `${passedConstraints}/${totalConstraints} constraints passed`
            : asString(packetData.riskChecks, riskChecksEl.textContent);
      }

      if (packetJsonEl) {
        const jsonPayload =
          (packetV2 && typeof packetV2 === "object" && packetV2) ||
          (packetData.packetJson && typeof packetData.packetJson === "object" && packetData.packetJson) ||
          null;
        if (jsonPayload) {
          packetJsonEl.textContent = JSON.stringify(jsonPayload, null, 2);
        }
      }
    }

    async function loadCaseStudy() {
      if (!isMarketingPage()) return;

      try {
        const response = await fetchCase("/api/site-case", { cache: "no-store" });
        if (!response.ok) {
          throw new Error(`Case endpoint failed (${response.status}).`);
        }
        const payload = await response.json();
        if (!payload || payload.ok === false || !payload.case) {
          throw new Error("Case payload invalid.");
        }
        renderCaseStudy({ ...caseSeedDefaults, ...payload.case });
        renderHeroPacketPreview(payload.packet || {}, payload.packetV2 || null);
        bindSamplePdfLinks(payload.latestPdfUrl);
        renderIntakeStats(payload.intakeStats || null);
      } catch {
        renderCaseStudy(caseSeedDefaults);
        renderHeroPacketPreview({});
        bindSamplePdfLinks("/memo-pdf?live=1");
        renderIntakeStats(null);
      }
    }

    async function loadProofMetrics() {
      renderProofMetrics(
        {
          cycleHours: null,
          signalHours: null,
          confidencePct: null,
          actionRatePct: null,
        },
        "Baseline dataset"
      );
    }

    async function loadDecisionMetrics() {
      try {
        const response = await fetchDecisionMetrics("/api/decision-metrics?window_ms=3600000", {
          cache: "no-store",
        });
        if (!response.ok) {
          throw new Error(`Decision metrics endpoint failed (${response.status}).`);
        }
        const payload = await response.json();
        renderDecisionMetrics(payload);
      } catch {
        renderDecisionMetrics(null);
      }
    }

    return {
      calculateProofMetrics,
      renderProofMetrics,
      renderDecisionMetrics,
      renderCaseStudy,
      loadCaseStudy,
      loadProofMetrics,
      loadDecisionMetrics,
    };
  }

  global.KrafthausProofUi = {
    createProofController,
  };
})(window);
