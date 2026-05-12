(function initKrafthausStatusPage(windowObject) {
  const utils = windowObject.KrafthausAppUtils || {};
  const asString = utils.asString || ((value) => (typeof value === "string" ? value.trim() : ""));
  const formatTimestamp = utils.formatTimestamp || ((value) => asString(value));

  const TIMELINE_BAR_COUNT = 48;
  const REVIEW_REQUIRED_STALE_MS = 12 * 60 * 60 * 1000;

  function text(value, fallback = "") {
    const parsed = asString(value);
    return parsed || fallback;
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function ratioText(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return "--";
    return `${numeric.toFixed(3)}%`;
  }

  function intervalText(value) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) return "--";
    if (seconds % 60 === 0) {
      return `${Math.round(seconds / 60)}m`;
    }
    return `${seconds}s`;
  }

  function toneFromStatus(statusCode) {
    const code = Number(statusCode);
    if (code === 2) return "ok";
    if (code === 8 || code === 1 || code === 0) return "warn";
    if (code === 9) return "err";
    return "warn";
  }

  function statusLabelForSummary(status) {
    const normalized = text(status).toLowerCase();
    if (normalized === "healthy") return "Up";
    if (normalized === "down") return "Down";
    if (normalized === "degraded") return "Degraded";
    if (normalized === "paused") return "Paused";
    return "Unknown";
  }

  function setPillState(node, tone, label) {
    if (!node) return;
    node.className = `monitor-pill tone-${tone || "warn"}`;
    node.textContent = label;
  }

  function setNavStatusIndicator(state, label) {
    const indicator = document.getElementById("launch-health-indicator");
    const textNode = indicator?.querySelector("[data-launch-health-text]");
    if (!indicator || !textNode) return;
    indicator.dataset.state = text(state, "checking");
    textNode.textContent = text(label, "Status checking");
  }

  function parseTimestamp(value) {
    const date = new Date(text(value));
    const time = date.getTime();
    return Number.isFinite(time) ? time : 0;
  }

  function readDecisionIntakeId() {
    try {
      const current = new URL(window.location.href);
      const queryValue =
        current.searchParams.get("intakeId") ||
        current.searchParams.get("intake_id") ||
        current.searchParams.get("id") ||
        current.searchParams.get("slug");
      if (text(queryValue)) return text(queryValue);
      const parts = current.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
      if (parts[0] === "status" && parts[1]) return text(parts[1]);
    } catch {
      return "";
    }
    return "";
  }

  function setShellMode(mode) {
    const decisionShell = document.getElementById("decision-status-shell");
    const monitorShell = document.getElementById("status-monitor-shell");
    const contextChip = document.getElementById("status-context-chip");
    const isDecision = mode === "decision";
    if (decisionShell) decisionShell.hidden = !isDecision;
    if (monitorShell) monitorShell.hidden = isDecision;
    if (contextChip) contextChip.textContent = isDecision ? "Decision status" : "Public monitor";
  }

  function humanizeToken(value) {
    return text(value)
      .split(/[^a-z0-9]+/i)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  }

  function formatShortTimestamp(value) {
    return text(value) ? formatTimestamp(value) : "--";
  }

  function isReviewActionNeeded(intake) {
    const submittedAt = parseTimestamp(intake?.submitted_at);
    const lastUpdatedAt = parseTimestamp(intake?.last_update_at);
    const anchor = lastUpdatedAt || submittedAt;
    if (!anchor) return false;
    if (text(intake?.execution_started_at) || text(intake?.delivered_at) || text(intake?.scope_confirmed_at) || text(intake?.payment_confirmed_at)) {
      return false;
    }
    return Date.now() - anchor >= REVIEW_REQUIRED_STALE_MS;
  }

  function deriveDecisionStatusMeta(intake = {}) {
    const lifecycle = text(intake.lifecycle_status).toLowerCase();
    const packetStage = text(intake?.packet?.stage).toLowerCase();
    const reviewStatus = text(intake?.packet?.review_status).toLowerCase();
    const delivered = lifecycle === "delivered" || lifecycle === "closed" || Boolean(text(intake.delivered_at));
    const failed = lifecycle === "failed";
    const needsReview = lifecycle === "needs_attention";
    const live = lifecycle === "in_execution" || Boolean(text(intake.execution_started_at));
    const confirmed =
      Boolean(text(intake.scope_confirmed_at)) ||
      Boolean(text(intake.payment_confirmed_at)) ||
      packetStage === "run_ready" ||
      reviewStatus === "validated";

    if (delivered) return { label: "Ready", tone: "ok" };
    if (needsReview) return { label: "Needs review", tone: "warn" };
    if (failed) return { label: "Failed", tone: "err" };
    if (live) return { label: "Run live", tone: "warn" };
    if (confirmed) return { label: "Confirmed", tone: "warn" };
    if (reviewStatus === "blocked" || isReviewActionNeeded(intake)) return { label: "Action needed", tone: "warn" };
    return { label: "Review", tone: "warn" };
  }

  function buildWorkspaceDecisionHref(intakeId, statusMeta) {
    const normalizedId = text(intakeId);
    if (!normalizedId) return "/workspace";
    if (statusMeta.label === "Action needed" || statusMeta.label === "Review") {
      return `/workspace?resume=${encodeURIComponent(normalizedId)}`;
    }
    if (statusMeta.label === "Needs review") {
      return `/workspace?status=${encodeURIComponent(normalizedId)}`;
    }
    return "";
  }

  function summarizeMissingField(field) {
    const normalized = text(field).toLowerCase();
    if (normalized === "core.measurement.baseline") {
      return {
        title: "Add the current baseline",
        detail: "Set today’s starting point for the KPI so the packet is anchored before the run starts.",
      };
    }
    if (normalized === "core.measurement.target") {
      return {
        title: "Add a success target",
        detail: "Define what winning looks like so the run can evaluate options against a clear target.",
      };
    }
    if (normalized === "core.constraints.non_negotiable") {
      return {
        title: "Add the hard line",
        detail: "Spell out the non-negotiable guardrail before the run starts.",
      };
    }
    return {
      title: `Review ${humanizeToken(normalized.split(".").slice(-1)[0] || normalized)}`,
      detail: humanizeToken(normalized) || "Review the packet details before the run starts.",
    };
  }

  function summarizeWarning(warning) {
    const normalized = text(warning).toLowerCase();
    if (normalized.includes("drafted part of the comparison set") || normalized.includes("drafted three-way comparison")) {
      return {
        title: "Review the drafted options",
        detail: "Krafthaus drafted part of the comparison set from your question and evidence. Edit it if the real choices differ.",
      };
    }
    if (normalized.includes("baseline is still open")) {
      return {
        title: "Optional: add a baseline",
        detail: "A baseline is recommended if you want the packet anchored to today’s starting point.",
      };
    }
    if (normalized.includes("time window")) {
      return {
        title: "Optional: tighten the target window",
        detail: "Add a time window if you want a sharper success target before you confirm the run.",
      };
    }
    if (normalized.includes("finalized option set")) {
      return {
        title: "Finalize the comparison set",
        detail: "Check that the options match the real choices before you confirm the run.",
      };
    }
    return {
      title: "Review before confirm",
      detail: text(warning),
    };
  }

  function buildFixItems(intake, statusMeta) {
    const packet = intake?.packet && typeof intake.packet === "object" ? intake.packet : {};
    const items = [];

    const blockers = Array.isArray(packet.blockers) ? packet.blockers : [];
    blockers.forEach((blocker) => {
      items.push({
        title: "Blocker",
        detail: text(blocker),
      });
    });

    const missingFields = Array.isArray(packet.missing_fields) ? packet.missing_fields : [];
    missingFields.forEach((field) => items.push(summarizeMissingField(field)));

    const warnings = Array.isArray(packet.warnings) ? packet.warnings : [];
    warnings.slice(0, 4).forEach((warning) => items.push(summarizeWarning(warning)));

    if (!items.length) {
      if (statusMeta.label === "Review" || statusMeta.label === "Action needed") {
        items.push({
          title: "Continue review in workspace",
          detail: "This packet has not started yet. Reopen the saved packet in workspace and fix the checklist items there.",
        });
      } else if (statusMeta.label === "Needs review") {
        items.push({
          title: "Open the status timeline",
          detail: "This run has already started. Review the latest delivery state and timeline before taking the next step.",
        });
      } else {
        items.push({
          title: "No open fixes",
          detail: "There is nothing blocking this decision right now.",
        });
      }
    }

    return items;
  }

  function buildDetailItems(intake, statusMeta) {
    const packet = intake?.packet && typeof intake.packet === "object" ? intake.packet : {};
    const items = [
      { title: "Question", detail: text(packet.question, "Decision request") },
      { title: "Decision ID", detail: text(intake.intake_id, "--") },
      { title: "Packet ID", detail: text(packet.packet_id, "--") },
      { title: "Owner", detail: text(packet.owner, "--") },
      { title: "Packet stage", detail: text(humanizeToken(packet.stage), "--") },
      { title: "Review status", detail: text(humanizeToken(packet.review_status), "--") },
      { title: "Current state", detail: statusMeta.label },
      { title: "Target by", detail: text(intake.target_date, "--") },
      { title: "Submitted", detail: formatShortTimestamp(intake.submitted_at) },
      { title: "Last updated", detail: formatShortTimestamp(intake.last_update_at || intake.submitted_at) },
    ];

    if (text(intake.execution_started_at)) {
      items.push({ title: "Run started", detail: formatShortTimestamp(intake.execution_started_at) });
    }
    if (text(intake.delivered_at)) {
      items.push({ title: "Delivered", detail: formatShortTimestamp(intake.delivered_at) });
    }
    return items;
  }

  function buildTimelineItems(intake) {
    const timeline = Array.isArray(intake?.lifecycle_timeline) ? intake.lifecycle_timeline : [];
    return timeline
      .slice(-8)
      .reverse()
      .map((entry) => ({
        title: text(entry?.type, "Status update"),
        detail: [formatShortTimestamp(entry?.ts), text(entry?.detail)].filter(Boolean).join(" · "),
      }))
      .filter((item) => item.title || item.detail);
  }

  function renderList(node, items, emptyTitle, emptyDetail = "") {
    if (!node) return;
    const list = Array.isArray(items) ? items.filter(Boolean) : [];
    if (!list.length) {
      node.innerHTML = `<li><strong>${escapeHtml(emptyTitle)}</strong><span>${escapeHtml(emptyDetail || "Nothing to show.")}</span></li>`;
      return;
    }
    node.innerHTML = list
      .map((item) => {
        const title = escapeHtml(text(item?.title, "Update"));
        const detail = escapeHtml(text(item?.detail, ""));
        return `<li><strong>${title}</strong><span>${detail}</span></li>`;
      })
      .join("");
  }

  function setStatusMessage(node, tone, message) {
    if (!node) return;
    node.className = "status-message";
    if (tone === "ok") node.classList.add("ok");
    else if (tone === "err") node.classList.add("fail");
    else node.classList.add("warn");
    node.textContent = text(message);
  }

  function setStepState(node, state) {
    if (!node) return;
    node.classList.remove("is-complete", "is-current");
    if (state === "complete") node.classList.add("is-complete");
    if (state === "current") node.classList.add("is-current");
  }

  function updateProgress(intake, statusMeta) {
    const delivered = statusMeta.label === "Ready";
    const live = statusMeta.label === "Run live";
    const confirmed = statusMeta.label === "Confirmed" || live || delivered;
    const inReview = statusMeta.label === "Review" || statusMeta.label === "Action needed";

    setStepState(document.getElementById("decision-progress-submitted"), "complete");
    setStepState(document.getElementById("decision-progress-review"), confirmed ? "complete" : inReview ? "current" : "");
    setStepState(document.getElementById("decision-progress-confirmed"), delivered || live ? "complete" : confirmed ? "current" : "");
    setStepState(document.getElementById("decision-progress-execution"), delivered ? "complete" : live ? "current" : "");
    setStepState(document.getElementById("decision-progress-ready"), delivered ? "current" : "");
  }

  function buildPrimaryMessage(intake, statusMeta) {
    if (statusMeta.label === "Action needed") {
      return "This packet has not started. No credit was used. Fix the review items below before the run can start.";
    }
    if (statusMeta.label === "Review") {
      return "This packet is still in review. No credit was used yet.";
    }
    if (statusMeta.label === "Needs review") {
      return text(intake.current_message, "Analysis finished, but delivery needs review before the memo can be released.");
    }
    if (statusMeta.label === "Confirmed") {
      return "This packet is confirmed. Credits and execution handoff happen before the run goes live.";
    }
    if (statusMeta.label === "Run live") {
      return text(intake.current_message, "Decision run live. The memo unlocks after the 60-minute ETA.");
    }
    if (statusMeta.label === "Ready") {
      return "Ready. The memo and audit trace are available now.";
    }
    if (statusMeta.label === "Failed") {
      return text(intake.current_message, "This decision needs manual attention before it can continue.");
    }
    return text(intake.current_message, "Status is updating.");
  }

  function buildNextStep(intake, statusMeta) {
    if (statusMeta.label === "Action needed" || statusMeta.label === "Review") {
      return "Use the checklist below, then continue review in workspace to reopen this saved packet.";
    }
    if (statusMeta.label === "Needs review") {
      return "Open this review in workspace for the latest state, or use the timeline below to inspect what happened.";
    }
    if (statusMeta.label === "Confirmed") {
      return "Stay in workspace while the packet moves into the run handoff.";
    }
    if (statusMeta.label === "Run live") {
      return text(intake.delivery_eta_at)
        ? `The run is live. Memo unlock is scheduled for ${formatShortTimestamp(intake.delivery_eta_at)}.`
        : "The run is live. Memo unlock happens after the 60-minute ETA.";
    }
    if (statusMeta.label === "Ready") {
      return "Open the memo or audit trace below, or jump back to workspace.";
    }
    return "Open workspace to continue.";
  }

  function renderDecisionStatus(payload, intakeId) {
    const intake = payload?.intake && typeof payload.intake === "object" ? payload.intake : {};
    const statusMeta = deriveDecisionStatusMeta(intake);
    const question = text(intake?.packet?.question, "Decision request");
    const timelineItems = buildTimelineItems(intake);
    const message = buildPrimaryMessage(intake, statusMeta);

    setShellMode("decision");
    document.title = `Krafthaus | ${statusMeta.label} | ${text(intakeId)}`;

    const kicker = document.getElementById("decision-status-kicker");
    const title = document.getElementById("decision-status-title");
    const lead = document.getElementById("decision-status-lead");
    const messageNode = document.getElementById("decision-status-message");
    const summaryId = document.getElementById("decision-status-summary-id");
    const summaryState = document.getElementById("decision-status-summary-state");
    const summaryUpdated = document.getElementById("decision-status-summary-updated");
    const fixesTitle = document.getElementById("decision-status-fixes-title");
    const fixesCopy = document.getElementById("decision-status-fixes-copy");
    const fixesList = document.getElementById("decision-status-fixes-list");
    const detailsList = document.getElementById("decision-status-details-list");
    const nextStep = document.getElementById("decision-status-next-step");
    const workspaceLink = document.getElementById("decision-status-workspace-link");
    const memoLink = document.getElementById("decision-status-memo-link");
    const auditLink = document.getElementById("decision-status-audit-link");
    const timelinePanel = document.getElementById("decision-status-timeline-panel");
    const timelineList = document.getElementById("decision-status-timeline");

    if (kicker) kicker.textContent = "Decision status";
    if (title) title.textContent = statusMeta.label;
    if (lead) lead.textContent = question;
    setStatusMessage(messageNode, statusMeta.tone, message);
    if (summaryId) summaryId.textContent = text(intake.intake_id, intakeId);
    if (summaryState) summaryState.textContent = statusMeta.label;
    if (summaryUpdated) summaryUpdated.textContent = formatShortTimestamp(intake.last_update_at || intake.submitted_at);
    if (fixesTitle) fixesTitle.textContent = statusMeta.label === "Ready" ? "What happened" : "What to fix now";
    if (fixesCopy) fixesCopy.textContent = statusMeta.label === "Ready" ? "This run is complete." : "These are the next things to review before the run can continue.";
    renderList(fixesList, buildFixItems(intake, statusMeta), "Nothing blocking this packet", "No current fixes.");
    renderList(detailsList, buildDetailItems(intake, statusMeta), "Packet details unavailable", "");
    if (nextStep) nextStep.textContent = buildNextStep(intake, statusMeta);
    if (workspaceLink) {
      if ((statusMeta.label === "Action needed" || statusMeta.label === "Review") && intakeId) {
        workspaceLink.href = `/workspace?resume=${encodeURIComponent(intakeId)}`;
        workspaceLink.textContent = "Continue review in workspace";
      } else if (statusMeta.label === "Needs review" && intakeId) {
        workspaceLink.href = `/workspace?status=${encodeURIComponent(intakeId)}`;
        workspaceLink.textContent = "Review in workspace";
      } else {
        workspaceLink.href = "/workspace";
        workspaceLink.textContent = "Open workspace";
      }
    }
    if (memoLink) {
      const href = text(intake.report_pdf_url);
      memoLink.hidden = !href;
      if (href) memoLink.href = href;
    }
    if (auditLink) {
      const href = intakeId ? `/api/audit-pdf?intakeId=${encodeURIComponent(intakeId)}` : "";
      auditLink.hidden = statusMeta.label !== "Ready" || !href;
      if (href) auditLink.href = href;
    }

    if (timelinePanel && timelineList) {
      timelinePanel.hidden = timelineItems.length === 0;
      if (!timelinePanel.hidden) {
        renderList(timelineList, timelineItems, "No updates yet", "");
      }
    }

    updateProgress(intake, statusMeta);
  }

  function renderDecisionStatusError(intakeId, errorMessage) {
    setShellMode("decision");
    document.title = `Krafthaus | Decision status`;
    const title = document.getElementById("decision-status-title");
    const lead = document.getElementById("decision-status-lead");
    const messageNode = document.getElementById("decision-status-message");
    const summaryId = document.getElementById("decision-status-summary-id");
    const summaryState = document.getElementById("decision-status-summary-state");
    const summaryUpdated = document.getElementById("decision-status-summary-updated");
    const fixesList = document.getElementById("decision-status-fixes-list");
    const detailsList = document.getElementById("decision-status-details-list");
    const nextStep = document.getElementById("decision-status-next-step");
    const timelinePanel = document.getElementById("decision-status-timeline-panel");

    if (title) title.textContent = "Decision not found";
    if (lead) lead.textContent = `We couldn’t load decision ${text(intakeId, "status")}.`;
    setStatusMessage(messageNode, "err", text(errorMessage, "Unable to load this decision status right now."));
    if (summaryId) summaryId.textContent = text(intakeId, "--");
    if (summaryState) summaryState.textContent = "Unavailable";
    if (summaryUpdated) summaryUpdated.textContent = "--";
    renderList(fixesList, [{ title: "Try again", detail: "Reload the page or open workspace to confirm the decision still exists." }], "", "");
    renderList(detailsList, [{ title: "Decision ID", detail: text(intakeId, "--") }], "", "");
    if (nextStep) nextStep.textContent = "Open workspace to go back to your decision list.";
    if (timelinePanel) timelinePanel.hidden = true;
    updateProgress({}, { label: "Review" });
  }

  async function loadDecisionStatus(intakeId) {
    try {
      const response = await fetch(`/api/intake-status?intakeId=${encodeURIComponent(intakeId)}`, { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload?.ok || !payload?.intake) {
        throw new Error(text(payload?.error, `intake status ${response.status}`));
      }
      const statusMeta = deriveDecisionStatusMeta(payload.intake);
      const workspaceHref = buildWorkspaceDecisionHref(intakeId, statusMeta);
      if (workspaceHref) {
        window.location.replace(workspaceHref);
        return;
      }
      renderDecisionStatus(payload, intakeId);
    } catch (error) {
      renderDecisionStatusError(intakeId, error?.message);
    }
  }

  function resetUptimeTimeline(message) {
    const ratioNode = document.getElementById("uptime-24h-ratio");
    const barsNode = document.getElementById("uptime-24h-bars");
    const summaryNode = document.getElementById("uptime-24h-summary");
    if (ratioNode) ratioNode.textContent = "--";
    if (summaryNode) summaryNode.textContent = message;
    if (!barsNode) return;

    const bars = Array.from({ length: TIMELINE_BAR_COUNT }, () => {
      const bar = document.createElement("span");
      bar.className = "uptime-strip-bar is-unknown";
      return bar;
    });
    barsNode.replaceChildren(...bars);
  }

  function renderUptimeTimeline(timeline) {
    const ratioNode = document.getElementById("uptime-24h-ratio");
    const barsNode = document.getElementById("uptime-24h-bars");
    const summaryNode = document.getElementById("uptime-24h-summary");

    if (!barsNode || !ratioNode || !summaryNode) return;

    if (!timeline || !Array.isArray(timeline.buckets) || timeline.buckets.length === 0) {
      resetUptimeTimeline("No 24h uptime timeline available.");
      return;
    }

    const sourceBuckets = timeline.buckets.slice(-TIMELINE_BAR_COUNT);
    const expandFactor = Math.max(1, Math.ceil(TIMELINE_BAR_COUNT / sourceBuckets.length));
    const expandedBuckets = sourceBuckets
      .flatMap((bucket) => Array.from({ length: expandFactor }, () => bucket))
      .slice(-TIMELINE_BAR_COUNT);
    const bars = expandedBuckets.map((bucket) => {
      const status = text(bucket?.status).toLowerCase();
      const cssStatus = status === "up" || status === "down" || status === "partial" ? status : "unknown";
      const bar = document.createElement("span");
      bar.className = `uptime-strip-bar is-${cssStatus}`;
      const startAt = text(bucket?.startAt);
      const downtimeMinutes = Number(bucket?.downtimeMinutes);
      const minutesText = Number.isFinite(downtimeMinutes) ? `${downtimeMinutes}m down` : "-";
      bar.title = `${startAt || "Hour"} · ${status || "unknown"} · ${minutesText}`;
      return bar;
    });

    while (bars.length < TIMELINE_BAR_COUNT) {
      const filler = document.createElement("span");
      filler.className = "uptime-strip-bar is-unknown";
      bars.unshift(filler);
    }

    ratioNode.textContent = ratioText(timeline?.ratio24h);
    const incidents = Number.isFinite(Number(timeline?.incidents24h)) ? Number(timeline.incidents24h) : 0;
    const downtime = Number.isFinite(Number(timeline?.downtimeMinutes24h)) ? Number(timeline.downtimeMinutes24h) : 0;
    summaryNode.textContent = `${incidents} ${incidents === 1 ? "incident" : "incidents"}, ${downtime}m down`;
    barsNode.replaceChildren(...bars);
  }

  function renderMonitorSuiteTable(monitors) {
    const body = document.getElementById("monitor-suite-table-body");
    if (!body) return;

    const rows = Array.isArray(monitors) ? monitors : [];
    if (!rows.length) {
      body.innerHTML = "<tr><td colspan=\"6\">No monitors available.</td></tr>";
      return;
    }

    body.innerHTML = rows
      .map((monitor) => {
        const name = escapeHtml(text(monitor?.monitorName, "Unnamed monitor"));
        const statusLabel = escapeHtml(text(monitor?.statusLabel, "Unknown"));
        const tone = toneFromStatus(monitor?.statusCode);
        const interval = escapeHtml(intervalText(monitor?.intervalSeconds));
        const ratio30 = escapeHtml(ratioText(monitor?.ratios?.ratio30d));
        const ratio90 = escapeHtml(ratioText(monitor?.ratios?.ratio90d));
        const url = text(monitor?.monitorUrl);
        const endpoint = url
          ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`
          : "-";

        return `
          <tr>
            <td>${name}</td>
            <td><span class="monitor-status-badge tone-${tone}">${statusLabel}</span></td>
            <td>${interval}</td>
            <td>${ratio30}</td>
            <td>${ratio90}</td>
            <td>${endpoint}</td>
          </tr>
        `;
      })
      .join("");
  }

  function renderMonitorSuite(payload) {
    const uptimeState = document.getElementById("uptime-state");
    const uptimeDetail = document.getElementById("uptime-detail");
    const suiteSummary = document.getElementById("monitor-suite-summary");
    const suiteHint = document.getElementById("monitor-suite-hint");

    const monitor = payload?.monitor && typeof payload.monitor === "object" ? payload.monitor : null;
    const suite = payload?.suite && typeof payload.suite === "object" ? payload.suite : null;
    const checkedAt = text(payload?.checkedAt);

    if (!monitor || !suite) {
      throw new Error("monitor suite payload is incomplete");
    }

    const statusText = statusLabelForSummary(suite.status);
    const suiteTone = suite.status === "healthy" ? "ok" : suite.status === "down" ? "err" : "warn";
    setPillState(uptimeState, suiteTone, statusText);
    if (suite.status === "healthy") {
      setNavStatusIndicator("ok", "All systems operational");
    } else if (suite.status === "down") {
      setNavStatusIndicator("down", "System issues detected");
    } else {
      setNavStatusIndicator("warn", "Some systems degraded");
    }

    const ratio30 = ratioText(monitor?.ratios?.ratio30d);
    const ratio90 = ratioText(monitor?.ratios?.ratio90d);
    const ratioAll = ratioText(monitor?.ratios?.ratioAllTime);
    if (uptimeDetail) {
      uptimeDetail.textContent = `${text(monitor.monitorName, "Primary monitor")}: 30d ${ratio30}, 90d ${ratio90}, all-time ${ratioAll}.`;
    }

    renderUptimeTimeline(monitor?.timeline24h);
    renderMonitorSuiteTable(suite?.monitors);

    if (suiteSummary) {
      const checked = checkedAt ? formatTimestamp(checkedAt) : "-";
      suiteSummary.textContent = `Coverage: ${suite.up || 0}/${suite.total || 0} up · down ${suite.down || 0} · degraded ${suite.degraded || 0} · paused ${suite.paused || 0} · unknown ${suite.unknown || 0} · checked ${checked}.`;
    }

    const missing = Array.isArray(suite?.missingConfiguredMonitorIds) ? suite.missingConfiguredMonitorIds : [];
    const warningList = Array.isArray(suite?.warnings)
      ? suite.warnings.map((item) => text(item)).filter(Boolean)
      : [];
    const hasPartialData = suite?.partialData === true || warningList.length > 0;
    if (suiteHint) {
      if (missing.length > 0) {
        suiteHint.hidden = false;
        suiteHint.textContent = `Configured monitor IDs missing from provider response: ${missing.join(", ")}. Verify UPTIMEROBOT_API_KEY uses a main read-only account key.`;
      } else if (hasPartialData) {
        suiteHint.hidden = false;
        suiteHint.textContent = `Partial monitor data loaded. ${warningList.join(" · ") || "One provider request failed."}`;
      } else {
        suiteHint.hidden = true;
        suiteHint.textContent = "";
      }
    }
  }

  async function loadMonitorSuite() {
    const uptimeState = document.getElementById("uptime-state");
    const uptimeDetail = document.getElementById("uptime-detail");
    const suiteSummary = document.getElementById("monitor-suite-summary");
    const suiteHint = document.getElementById("monitor-suite-hint");

    if (!uptimeState || !uptimeDetail || !suiteSummary) return;

    setPillState(uptimeState, "warn", "Checking");
    setNavStatusIndicator("checking", "Status checking");
    uptimeDetail.textContent = "Loading uptime monitor ratios.";
    suiteSummary.textContent = "Loading monitor suite.";
    if (suiteHint) {
      suiteHint.hidden = true;
      suiteHint.textContent = "";
    }
    resetUptimeTimeline("Loading 24h uptime timeline.");

    try {
      const response = await fetch("/api/uptime", { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload?.ok) {
        throw new Error(text(payload?.message || payload?.error, `uptime ${response.status}`));
      }
      renderMonitorSuite(payload);
    } catch (error) {
      setPillState(uptimeState, "warn", "Unavailable");
      setNavStatusIndicator("warn", "Status unavailable");
      uptimeDetail.textContent = `Uptime monitor unavailable: ${text(error?.message, "unknown error")}.`;
      suiteSummary.textContent = "Monitor suite unavailable.";
      resetUptimeTimeline("No uptime timeline available.");
      renderMonitorSuiteTable([]);
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const intakeId = readDecisionIntakeId();
    if (intakeId) {
      window.location.replace(`/workspace?status=${encodeURIComponent(intakeId)}`);
      return;
    }
    setShellMode("monitor");
    loadMonitorSuite();
  });
})(window);
