(function initKrafthausAdmin() {
  const STORAGE_KEY = "krafthaus_admin_token_v1";
  const MIN_AUTO_READY_CONFIDENCE = 70;
  const DRAFT_SYNC_DEBOUNCE_MS = 500;
  const HOUR_MS = 60 * 60 * 1000;

  const STATUS_VALUES = [
    "submitted",
    "scope_confirmed",
    "payment_pending",
    "payment_confirmed",
    "in_execution",
    "needs_attention",
    "delivered",
    "closed",
  ];
  const STATUS_LABELS = {
    submitted: "Submitted",
    scope_confirmed: "Scope confirmed",
    payment_pending: "Payment pending",
    payment_confirmed: "Payment confirmed",
    in_execution: "In execution",
    needs_attention: "Needs attention",
    delivered: "Delivered",
    closed: "Closed",
  };

  const PAYMENT_STATUS_VALUES = ["pending", "paid", "waived", "failed", "refunded", "not_required"];
  const PAYMENT_LABELS = {
    pending: "Pending",
    paid: "Paid",
    waived: "Waived",
    failed: "Failed",
    refunded: "Refunded",
    not_required: "Not required",
  };

  const LANE_LABELS = {
    ready: "Ready lane",
    option_shaping: "Option shaping",
  };

  const PACKET_STAGE_LABELS = {
    draft: "Packet draft",
    review_required: "Packet review",
    run_ready: "Run ready",
    decided: "Decision ready",
    delivered: "Packet delivered",
  };

  const PACKET_REVIEW_LABELS = {
    review_required: "Review required",
    blocked: "Blocked",
    validated: "Validated",
  };

  const TEMPLATE_LIBRARY = {
    auto: {
      label: "Auto from request",
      build(item, inferOptionsFromNotes) {
        return {
          goal: `Issue one clear ${asString(item.decision_type) || "kpi"} recommendation tied to one owner and execution window.`,
          options: inferOptionsFromNotes(item.notes, item.decision_type),
        };
      },
    },
    pricing_anchor: {
      label: "Pricing anchor template",
      build() {
        return {
          goal: "Select one pricing anchor that maximizes conversion while staying policy-safe on margin and launch capacity.",
          options: [
            "$15 monthly starter anchor",
            "$20 monthly starter anchor",
            "$15 starter + annual default",
          ],
        };
      },
    },
    onboarding_gate: {
      label: "Onboarding gate template",
      build() {
        return {
          goal: "Pick one onboarding gate that improves activation without increasing drop-off risk.",
          options: ["Required checklist gate", "Optional quick-start path", "Hybrid soft gate with reminders"],
        };
      },
    },
    retention_offer: {
      label: "Retention offer template",
      build() {
        return {
          goal: "Select one retention offer that improves save-rate while protecting gross margin.",
          options: ["10% save offer", "One-month extension", "Feature-bundle save offer"],
        };
      },
    },
    feature_priority: {
      label: "Feature priority template",
      build() {
        return {
          goal: "Choose one feature priority move with highest KPI impact and lowest execution risk this cycle.",
          options: ["Ship feature A", "Ship feature B", "Ship feature C"],
        };
      },
    },
  };

  const SCENARIO_LIBRARY = {
    pricing_anchor: {
      label: "Pricing anchor (ready lane)",
      company: "Scenario · Pricing anchor",
      decisionType: "pricing-anchor",
      owner: "PM / Product Ops owner",
      kpiBriefCount: 1,
      optionReadiness: "ready",
      question: "Should we keep Starter at $15 or move to $20 this sprint?",
      goal: "Select one pricing anchor that maximizes conversion while protecting margin and launch capacity.",
      constraints: ["Margin floor must hold", "Launch within this sprint", "Support load must stay within current capacity"],
      options: ["$15 monthly starter anchor", "$20 monthly starter anchor", "$15 starter + annual default"],
    },
    onboarding_gate: {
      label: "Onboarding gate (ready lane)",
      company: "Scenario · Onboarding gate",
      decisionType: "onboarding-gate",
      owner: "Growth PM",
      kpiBriefCount: 1,
      optionReadiness: "ready",
      question: "Should we require setup checklist completion before activation or keep optional quick start?",
      goal: "Choose one onboarding gate that improves activation without increasing drop-off risk.",
      constraints: ["No engineering scope increase over current sprint", "No drop in first-session completion below baseline", "Support escalation volume must stay stable"],
      options: ["Required setup checklist", "Optional quick-start flow", "Hybrid soft gate with reminders"],
    },
    retention_offer: {
      label: "Retention offer (ready lane)",
      company: "Scenario · Retention offer",
      decisionType: "retention-offer",
      owner: "Lifecycle owner",
      kpiBriefCount: 1,
      optionReadiness: "ready",
      question: "Which save offer should trigger when annual renewal cancellation intent appears?",
      goal: "Pick one retention offer that improves save-rate while preserving margin.",
      constraints: ["Offer must be executable with existing billing tooling", "Gross margin cannot drop below policy threshold", "Decision must ship this cycle"],
      options: ["10% save offer", "One-month extension", "Feature-bundle save offer"],
    },
    feature_priority: {
      label: "Feature priority (ready lane)",
      company: "Scenario · Feature priority",
      decisionType: "feature-priority",
      owner: "Product lead",
      kpiBriefCount: 1,
      optionReadiness: "ready",
      question: "Which feature move should we prioritize to improve trial-to-paid this cycle?",
      goal: "Choose one feature priority move with the highest KPI impact and lowest execution risk.",
      constraints: ["Single sprint implementation", "No launch-blocking dependencies", "KPI impact measurable within the first test window"],
      options: ["Ship feature A", "Ship feature B", "Ship feature C"],
    },
    option_shaping: {
      label: "Option-shaping draft (needs shaping)",
      company: "Scenario · Option shaping",
      decisionType: "pricing-anchor",
      owner: "PM / Product Ops owner",
      kpiBriefCount: 1,
      optionReadiness: "needs-shaping",
      question: "We need help turning one draft direction into a valid option set before decision run.",
      goal: "Shape 2-6 executable options from draft direction, then issue one recommendation.",
      constraints: ["Target date is fixed", "Maintain policy-safe margin", "Use current launch capacity only"],
      options: ["Draft direction only"],
    },
  };

  const EVENT_LABELS = {
    intake_received: "Decision request received",
    template_applied: "Template applied",
    decision_started: "Decision run started",
    decision_ok: "Decision run complete",
    decision_degraded: "Decision run complete (degraded)",
    decision_failed: "Decision run failed",
    quality_review_required: "Quality review required",
    quality_confirmed: "Quality review confirmed",
    shaping_seeded: "Option shaping seeded",
    pdf_generated: "PDF generated",
    email_copied: "Client email drafted",
    json_copied: "Decision JSON copied",
    delivery_macro: "One-click delivery complete",
    status_changed: "Queue status updated",
  };

  const queueEl = document.getElementById("admin-queue");
  const tokenInput = document.getElementById("admin-token");
  const connectBtn = document.getElementById("admin-connect");
  const refreshBtn = document.getElementById("admin-refresh");
  const searchInput = document.getElementById("admin-search");
  const scenarioTemplateSelect = document.getElementById("admin-scenario-template");
  const addScenarioBtn = document.getElementById("admin-add-scenario");
  const creditUserIdInput = document.getElementById("admin-credit-user-id");
  const creditEmailInput = document.getElementById("admin-credit-email");
  const creditModeSelect = document.getElementById("admin-credit-mode");
  const creditAmountInput = document.getElementById("admin-credit-amount");
  const creditReasonInput = document.getElementById("admin-credit-reason");
  const creditLookupBtn = document.getElementById("admin-credit-lookup");
  const creditApplyBtn = document.getElementById("admin-credit-apply");
  const creditStatusEl = document.getElementById("admin-credit-status");
  const statusEl = document.getElementById("admin-status");
  const worklineEl = document.getElementById("admin-workline");
  const queueSummaryEl = document.getElementById("admin-queue-summary");
  const filterRowEl = document.getElementById("admin-filter-row");
  const liveCaseQuestionInput = document.getElementById("admin-live-question");
  const liveCaseOptionsInput = document.getElementById("admin-live-options");
  const liveCaseConstraintsInput = document.getElementById("admin-live-constraints");
  const liveCaseCompetitorsInput = document.getElementById("admin-live-competitors");
  const liveCaseCompanyDataInput = document.getElementById("admin-live-company-data");
  const liveCaseDecisionTypeInput = document.getElementById("admin-live-decision-type");
  const liveCaseOwnerInput = document.getElementById("admin-live-owner");
  const liveCaseCompanyInput = document.getElementById("admin-live-company");
  const liveCaseCompanyUrlInput = document.getElementById("admin-live-company-url");
  const liveCaseSkipRuntimeInput = document.getElementById("admin-live-skip-runtime");
  const generateLiveCaseBtn = document.getElementById("admin-generate-live-case");
  const generateLiveCaseDryBtn = document.getElementById("admin-generate-live-case-dry");
  const liveCaseStatusEl = document.getElementById("admin-live-case-status");
  const liveCasePdfLink = document.getElementById("admin-live-case-pdf-link");
  const liveCaseProofLink = document.getElementById("admin-live-case-proof-link");
  const liveCaseJsonLink = document.getElementById("admin-live-case-json-link");

  if (
    !queueEl ||
    !tokenInput ||
    !connectBtn ||
    !refreshBtn ||
    !statusEl ||
    !queueSummaryEl ||
    !filterRowEl ||
    !searchInput ||
    !scenarioTemplateSelect ||
    !addScenarioBtn ||
    !creditUserIdInput ||
    !creditEmailInput ||
    !creditModeSelect ||
    !creditAmountInput ||
    !creditReasonInput ||
    !creditLookupBtn ||
    !creditApplyBtn ||
    !creditStatusEl ||
    !worklineEl ||
    !liveCaseQuestionInput ||
    !liveCaseOptionsInput ||
    !liveCaseConstraintsInput ||
    !liveCaseCompetitorsInput ||
    !liveCaseCompanyDataInput ||
    !liveCaseDecisionTypeInput ||
    !liveCaseOwnerInput ||
    !liveCaseCompanyInput ||
    !liveCaseCompanyUrlInput ||
    !liveCaseSkipRuntimeInput ||
    !generateLiveCaseBtn ||
    !generateLiveCaseDryBtn ||
    !liveCaseStatusEl ||
    !liveCasePdfLink ||
    !liveCaseProofLink ||
    !liveCaseJsonLink
  ) {
    return;
  }

  const utils = window.KrafthausAppUtils || {};
  const asString = utils.asString || ((value) => (typeof value === "string" ? value.trim() : ""));
  const formatTimestamp = utils.formatTimestamp || ((value) => asString(value));
  const formatDateYmd = utils.formatDateYmd || ((value) => asString(value));

  function text(value, fallback = "") {
    const parsed = asString(value);
    return parsed || fallback;
  }

  function toYmd(value) {
    if (!value) return "";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function isLocalOnlyItem(item) {
    return Boolean(item && item.local_only);
  }

  function isLocalOnlyIntake(intakeId) {
    return isLocalOnlyItem(findItem(intakeId));
  }

  const state = {
    token: "",
    items: [],
    filter: "all",
    searchTerm: "",
    runByIntakeId: {},
    statusByIntakeId: {},
    timelineByIntakeId: {},
    draftByIntakeId: {},
    updatingByIntakeId: {},
    reviewConfirmedByIntakeId: {},
    draftSaveTimers: {},
    liveCaseBusy: false,
    liveCasePdfObjectUrl: "",
  };

  function escapeHtml(value) {
    return asString(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function setBannerStatus(message, tone = "") {
    statusEl.textContent = message;
    statusEl.className = `admin-status${tone ? ` ${tone}` : ""}`;
  }

  function authHeaders() {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${state.token}`,
    };
  }

  function normalizeEmail(value) {
    const email = asString(value).toLowerCase();
    return email.includes("@") ? email : "";
  }

  function setCreditStatus(message, tone = "") {
    creditStatusEl.textContent = asString(message);
    creditStatusEl.className = `admin-status admin-tools-note${tone ? ` ${tone}` : ""}`;
  }

  function setCreditBusy(busy) {
    const nextBusy = Boolean(busy);
    creditLookupBtn.disabled = nextBusy;
    creditApplyBtn.disabled = nextBusy;
  }

  function readCreditLookupInput() {
    return {
      userId: asString(creditUserIdInput.value),
      email: normalizeEmail(creditEmailInput.value),
    };
  }

  function describeResolvedCreditUser(payload = {}) {
    const user = payload?.user && typeof payload.user === "object" ? payload.user : {};
    const displayName = asString(user.display_name);
    const clerkUserId = asString(user.clerk_user_id);
    const email = normalizeEmail(user.email);
    return displayName || email || clerkUserId || "Workspace user";
  }

  function hydrateCreditInputsFromPayload(payload = {}) {
    const user = payload?.user && typeof payload.user === "object" ? payload.user : {};
    const clerkUserId = asString(user.clerk_user_id);
    const email = normalizeEmail(user.email);
    if (clerkUserId) {
      creditUserIdInput.value = clerkUserId;
    }
    if (email) {
      creditEmailInput.value = email;
    }
  }

  async function lookupCreditWallet(options = {}) {
    if (!state.token) {
      setCreditStatus("Enter admin token before looking up a credit wallet.", "warn");
      return null;
    }

    const { userId, email } = readCreditLookupInput();
    if (!userId && !email) {
      setCreditStatus("Enter a Clerk user ID or an email address first.", "warn");
      return null;
    }

    const query = new URLSearchParams();
    if (userId) query.set("user_id", userId);
    if (email) query.set("email", email);

    setCreditBusy(true);
    if (!options.silent) {
      setCreditStatus("Looking up workspace credits...", "");
    }

    try {
      const response = await fetch(`/api/admin-credit-wallet?${query.toString()}`, {
        method: "GET",
        headers: authHeaders(),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload?.ok) {
        setCreditStatus(
          `Credit lookup failed: ${asString(payload?.error) || `HTTP ${response.status}`}`,
          "fail"
        );
        return null;
      }

      hydrateCreditInputsFromPayload(payload);
      const balance = Math.max(0, Math.round(Number(payload.credits_remaining) || 0));
      const label = describeResolvedCreditUser(payload);
      const source = asString(payload.source);
      const sourceLabel = source ? ` Source: ${source}.` : "";
      const migrated = payload.migrated_legacy_credits ? " Legacy credits were migrated during lookup." : "";
      setCreditStatus(`${label} currently has ${balance} credits.${sourceLabel}${migrated}`, "ok");
      return payload;
    } catch (error) {
      setCreditStatus(`Credit lookup failed: ${asString(error?.message) || "network error"}`, "fail");
      return null;
    } finally {
      setCreditBusy(false);
    }
  }

  async function applyCreditAdjustment() {
    if (!state.token) {
      setCreditStatus("Enter admin token before changing credits.", "warn");
      return;
    }

    const { userId, email } = readCreditLookupInput();
    const amount = Number.parseInt(asString(creditAmountInput.value || ""), 10);
    const mode = asString(creditModeSelect.value || "add").toLowerCase() === "set" ? "set" : "add";
    const reason = asString(creditReasonInput.value);

    if (!userId && !email) {
      setCreditStatus("Enter a Clerk user ID or an email address first.", "warn");
      return;
    }
    if (!Number.isFinite(amount) || amount < 0) {
      setCreditStatus("Enter a non-negative whole number of credits.", "warn");
      return;
    }

    setCreditBusy(true);
    setCreditStatus(mode === "set" ? "Setting workspace balance..." : "Applying credit top-up...", "");

    try {
      const response = await fetch("/api/admin-credit-wallet", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          user_id: userId,
          email,
          amount,
          mode,
          reason,
          actor: "admin_ui",
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload?.ok) {
        setCreditStatus(
          `Credit update failed: ${asString(payload?.error) || `HTTP ${response.status}`}`,
          "fail"
        );
        return;
      }

      hydrateCreditInputsFromPayload(payload);
      const label = describeResolvedCreditUser(payload);
      const balance = Math.max(0, Math.round(Number(payload.credits_remaining) || 0));
      const delta = Math.round(Number(payload?.adjustment?.delta) || 0);
      const deltaLabel = delta > 0 ? `+${delta}` : String(delta);
      setCreditStatus(
        `${label} updated. Balance is now ${balance} credits (${mode === "set" ? "set" : deltaLabel}).`,
        "ok"
      );
      void loadQueue();
    } catch (error) {
      setCreditStatus(`Credit update failed: ${asString(error?.message) || "network error"}`, "fail");
    } finally {
      setCreditBusy(false);
    }
  }

  function setLiveCaseStatus(message, tone = "") {
    liveCaseStatusEl.textContent = asString(message);
    liveCaseStatusEl.className = `admin-status admin-tools-note${tone ? ` ${tone}` : ""}`;
  }

  function setLiveCaseBusy(busy) {
    const nextBusy = Boolean(busy);
    state.liveCaseBusy = nextBusy;
    generateLiveCaseBtn.disabled = nextBusy;
    generateLiveCaseDryBtn.disabled = nextBusy;
  }

  function releaseLiveCasePdfObjectUrl() {
    if (!state.liveCasePdfObjectUrl) return;
    try {
      URL.revokeObjectURL(state.liveCasePdfObjectUrl);
    } catch {
      // no-op
    }
    state.liveCasePdfObjectUrl = "";
  }

  function setLiveCaseLinks({
    latestPdfUrl = "",
    latestMemoPdfUrl = "",
    latestAuditPdfUrl = "",
    latestPdfKind = "",
    snapshotId = "",
    previewPdfUrl = "",
    dryRun = false,
  } = {}) {
    const previewHref = asString(previewPdfUrl);
    const liveHref = asString(latestPdfUrl);
    const memoHref = asString(latestMemoPdfUrl);
    const auditHref = asString(latestAuditPdfUrl);
    const pdfKind = asString(latestPdfKind).toLowerCase() === "audit" ? "audit" : "memo";
    const pdfHref = previewHref || liveHref;
    if (previewHref) {
      releaseLiveCasePdfObjectUrl();
      state.liveCasePdfObjectUrl = previewHref;
    } else {
      releaseLiveCasePdfObjectUrl();
    }
    if (pdfHref) {
      liveCasePdfLink.href = pdfHref;
      liveCasePdfLink.textContent = previewHref
        ? "Open dry-run PDF preview"
        : snapshotId
          ? `Open live ${pdfKind} PDF (${snapshotId})`
          : `Open live ${pdfKind} PDF`;
      liveCasePdfLink.title = previewHref
        ? ""
        : pdfKind === "audit" && !memoHref
          ? "Executive memo unavailable; audit packet is the latest published artifact."
          : pdfKind === "audit" && memoHref
            ? `Memo available: ${memoHref}`
            : auditHref
              ? `Audit pack: ${auditHref}`
              : "";
      liveCasePdfLink.hidden = false;
    } else {
      liveCasePdfLink.hidden = true;
      liveCasePdfLink.removeAttribute("href");
    }
    liveCaseProofLink.href = "/";
    liveCaseJsonLink.href = "/api/site-case";
  }

  async function buildDryRunPdfPreviewUrl(pdfPayload) {
    const payload = pdfPayload && typeof pdfPayload === "object" ? pdfPayload : null;
    if (!payload) return "";
    const response = await fetch("/api/memo-pdf", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({}));
      throw new Error(asString(errorBody?.error, `HTTP ${response.status}`));
    }
    const blob = await response.blob();
    if (!blob || !blob.size) throw new Error("PDF preview was empty");
    return URL.createObjectURL(blob);
  }

  function confidenceLabel(value) {
    const pct = confidencePercent(value);
    if (!Number.isFinite(pct)) return "--";
    return `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
  }

  function confidencePercent(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return NaN;
    return parsed <= 1 ? parsed * 100 : parsed;
  }

  function confidenceBandLabel(percent) {
    const pct = Math.round(Number.isFinite(percent) ? percent : 0);
    if (pct >= 82) return "High";
    if (pct >= 66) return "Medium";
    return "Low";
  }

  function parseCompanyDataFromContext(context) {
    if (!context || typeof context !== "object") return [];
    const fromList = Array.isArray(context.company_data)
      ? context.company_data.map((entry) => asString(entry)).filter(Boolean)
      : [];
    if (fromList.length) return fromList.slice(0, 8);
    return asString(context.internal_data_notes || context.internal_data || "")
      .split(/\n+/)
      .map((line) => asString(line))
      .filter(Boolean)
      .slice(0, 8);
  }

  function parseUsdLike(value, fallback = 0) {
    const match = asString(value).match(/-?\$?\s*([0-9][0-9,]*)/);
    if (!match) return fallback;
    const parsed = Number(String(match[1]).replace(/,/g, ""));
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function signedUsd(value) {
    const numeric = Math.round(Number(value) || 0);
    const sign = numeric > 0 ? "+" : numeric < 0 ? "-" : "";
    return `${sign}$${Math.abs(numeric).toLocaleString("en-US")}`;
  }

  const INTAKE_CONTEXT_BLOCK_START = "[KRAFTHAUS_CONTEXT_V1]";
  const INTAKE_CONTEXT_BLOCK_END = "[/KRAFTHAUS_CONTEXT_V1]";

  function parseIntakeContextFromNotes(notesValue) {
    const raw = asString(notesValue);
    const startIdx = raw.indexOf(INTAKE_CONTEXT_BLOCK_START);
    const endIdx = raw.indexOf(INTAKE_CONTEXT_BLOCK_END);
    if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
      return {
        question: raw,
        context: null,
      };
    }

    const question = raw.slice(0, startIdx).trim();
    const jsonRaw = raw.slice(startIdx + INTAKE_CONTEXT_BLOCK_START.length, endIdx).trim();
    try {
      const parsed = JSON.parse(jsonRaw);
      return {
        question: asString(parsed?.decision_question) || question || raw,
        context: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null,
      };
    } catch {
      return {
        question: question || raw,
        context: null,
      };
    }
  }

  function inferOptionsFromNotes(notes, decisionType, contextOverride = null) {
    const parsed = parseIntakeContextFromNotes(notes);
    const context = contextOverride || parsed.context;
    if (context && Array.isArray(context.options) && context.options.length) {
      return context.options
        .map((option) => asString(option))
        .filter(Boolean)
        .slice(0, 6);
    }

    const rawText = parsed.question || asString(notes);
    const fromLabeled = [];
    if (rawText) {
      const lines = rawText.split(/\n+/).map((line) => line.trim()).filter(Boolean);
      lines.forEach((line) => {
        const labeled = line.match(/^(?:option\s*)?([a-f])[\)\:\.\-]\s*(.+)$/i);
        if (labeled && labeled[2]) fromLabeled.push(labeled[2].trim());
      });
      if (fromLabeled.length >= 2) return fromLabeled.slice(0, 6);

      const sentence = rawText.replace(/\s+/g, " ");
      const orMatch = sentence.match(/should we\s+(.+?)\s+or\s+(.+?)(?:\?|\.|$)/i);
      if (orMatch && orMatch[1] && orMatch[2]) {
        return [orMatch[1].trim(), orMatch[2].trim()].slice(0, 6);
      }
    }

    const normalizedType = asString(decisionType).toLowerCase();
    if (normalizedType.includes("pricing")) return ["$15 monthly starter anchor", "$20 monthly starter anchor"];
    if (normalizedType.includes("onboarding")) return ["Required onboarding checklist", "Optional quick-start flow"];
    if (normalizedType.includes("retention")) return ["10% save offer", "1 month extension"];
    return ["Option A", "Option B"];
  }

  function normalizeStatus(value) {
    const parsed = asString(value).toLowerCase();
    return STATUS_VALUES.includes(parsed) ? parsed : "submitted";
  }

  function normalizePaymentStatus(value) {
    const parsed = asString(value).toLowerCase();
    return PAYMENT_STATUS_VALUES.includes(parsed) ? parsed : "pending";
  }

  function paymentAllowsExecution(paymentStatus) {
    const status = normalizePaymentStatus(paymentStatus);
    return status === "paid" || status === "waived" || status === "not_required";
  }

  function normalizePacketStage(value) {
    const parsed = asString(value).toLowerCase();
    if (!parsed) return "draft";
    return parsed;
  }

  function normalizePacketReviewStatus(value) {
    const parsed = asString(value).toLowerCase();
    if (!parsed) return "review_required";
    return parsed;
  }

  function readSnapshotFromItem(item) {
    if (!item || typeof item !== "object") return null;
    return item.decision_snapshot && typeof item.decision_snapshot === "object" ? item.decision_snapshot : null;
  }

  function readPacketStateFromItem(item) {
    const snapshot = readSnapshotFromItem(item);
    const packetState = snapshot?.packet_state && typeof snapshot.packet_state === "object" ? snapshot.packet_state : null;
    const draftPacket =
      item?.packet_draft_json && typeof item.packet_draft_json === "object"
        ? item.packet_draft_json
        : packetState?.packet_draft && typeof packetState.packet_draft === "object"
          ? packetState.packet_draft
          : null;
    const canonicalPacket =
      item?.canonical_packet_json && typeof item.canonical_packet_json === "object"
        ? item.canonical_packet_json
        : packetState?.canonical_packet && typeof packetState.canonical_packet === "object"
          ? packetState.canonical_packet
          : null;
    const packet = canonicalPacket || draftPacket || null;
    const review =
      item?.packet_validation_json && typeof item.packet_validation_json === "object"
        ? item.packet_validation_json
        : packetState?.review && typeof packetState.review === "object"
          ? packetState.review
          : packet?.review && typeof packet.review === "object"
            ? packet.review
            : null;
    return {
      packet,
      question: text(packet?.core?.question),
      owner: text(packet?.owner || packet?.core?.execution?.owner),
      options: Array.isArray(packet?.core?.options) ? packet.core.options.map((entry) => text(entry?.summary)).filter(Boolean) : [],
      constraints: Array.isArray(packet?.core?.constraints)
        ? packet.core.constraints.map((entry) => text(entry?.text)).filter(Boolean)
        : [],
      stage: normalizePacketStage(item?.packet_stage || packetState?.packet_stage || packet?.stage),
      reviewStatus: normalizePacketReviewStatus(item?.packet_review_status || packetState?.packet_review_status || review?.status),
      blockers: Array.isArray(review?.blockers) ? review.blockers.map((entry) => text(entry)).filter(Boolean) : [],
      warnings: Array.isArray(review?.warnings) ? review.warnings.map((entry) => text(entry)).filter(Boolean) : [],
    };
  }

  function packetStageLabel(value) {
    const key = normalizePacketStage(value);
    return PACKET_STAGE_LABELS[key] || "Packet draft";
  }

  function packetReviewLabel(value) {
    const key = normalizePacketReviewStatus(value);
    return PACKET_REVIEW_LABELS[key] || "Review required";
  }

  function readRunFromSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object" || !snapshot.decision || typeof snapshot.decision !== "object") {
      return null;
    }
    return {
      ok: true,
      status: text(snapshot.status, "ok"),
      engine: text(snapshot.engine, "decide"),
      decision: snapshot.decision,
      scorecard: Array.isArray(snapshot.scorecard) ? snapshot.scorecard : [],
      tradeoffs: Array.isArray(snapshot.tradeoffs) ? snapshot.tradeoffs : [],
      next_actions: Array.isArray(snapshot.next_actions) ? snapshot.next_actions : [],
      citations: Array.isArray(snapshot.citations) ? snapshot.citations : [],
      meta: snapshot.meta && typeof snapshot.meta === "object" ? snapshot.meta : {},
    };
  }

  function readDraftFromSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object") return {};
    const draft = snapshot.admin_draft;
    if (!draft || typeof draft !== "object" || Array.isArray(draft)) return {};
    return {
      question: text(draft.question),
      owner: text(draft.owner),
      constraints: text(draft.constraints),
      goal: text(draft.goal),
      options: text(draft.options),
      template: text(draft.template),
    };
  }

  function buildSnapshotForPersist(intakeId, decisionRun = null) {
    const item = findItem(intakeId);
    const previous = readSnapshotFromItem(item);
    const snapshot = previous ? { ...previous } : {};
    const run = decisionRun && decisionRun.ok ? decisionRun : state.runByIntakeId[intakeId];
    if (run && run.ok) {
      snapshot.status = text(run.status, "ok");
      snapshot.engine = text(run.engine, "decide");
      snapshot.decision = run.decision && typeof run.decision === "object" ? run.decision : {};
      snapshot.scorecard = Array.isArray(run.scorecard) ? run.scorecard.slice(0, 6) : [];
      snapshot.tradeoffs = Array.isArray(run.tradeoffs) ? run.tradeoffs.slice(0, 8) : [];
      snapshot.next_actions = Array.isArray(run.next_actions) ? run.next_actions.slice(0, 8) : [];
      snapshot.citations = Array.isArray(run.citations) ? run.citations.slice(0, 8) : [];
      snapshot.meta = run.meta && typeof run.meta === "object" ? run.meta : {};
    }
    snapshot.admin_draft = { ...getDraft(intakeId) };
    snapshot.quality_review_confirmed = Boolean(state.reviewConfirmedByIntakeId[intakeId]);
    snapshot.updated_at = new Date().toISOString();
    return snapshot;
  }

  function hydrateItemDerivedState(item) {
    const intakeId = asString(item?.intake_id);
    if (!intakeId) return;
    state.statusByIntakeId[intakeId] = normalizeStatus(item.lifecycle_status || "submitted");

    if (Array.isArray(item.lifecycle_timeline) && item.lifecycle_timeline.length) {
      state.timelineByIntakeId[intakeId] = item.lifecycle_timeline
        .map((event) => ({
          ts: asString(event.ts),
          type: asString(event.type),
          detail: asString(event.detail),
        }))
        .filter((event) => event.ts && event.type)
        .slice(-24);
    } else {
      state.timelineByIntakeId[intakeId] = [
        {
          ts: asString(item.submitted_at || item.created_at) || new Date().toISOString(),
          type: "intake_received",
          detail: "Decision request captured and available in admin queue.",
        },
      ];
    }

    const snapshot = readSnapshotFromItem(item);
    const run = readRunFromSnapshot(snapshot);
    if (run) {
      state.runByIntakeId[intakeId] = run;
    } else {
      delete state.runByIntakeId[intakeId];
    }

    const draft = readDraftFromSnapshot(snapshot);
    if (Object.keys(draft).length) {
      state.draftByIntakeId[intakeId] = draft;
    } else {
      delete state.draftByIntakeId[intakeId];
    }

    if (snapshot && snapshot.quality_review_confirmed) {
      state.reviewConfirmedByIntakeId[intakeId] = true;
    } else {
      delete state.reviewConfirmedByIntakeId[intakeId];
    }
  }

  function getQueueStatus(intakeId) {
    const mapped = asString(state.statusByIntakeId[intakeId]);
    if (mapped) return normalizeStatus(mapped);
    const item = findItem(intakeId);
    return normalizeStatus(item?.lifecycle_status || "submitted");
  }

  function setQueueStatus(intakeId, status, options = {}) {
    if (!intakeId) return;
    const next = normalizeStatus(status);
    const prev = getQueueStatus(intakeId);
    if (prev === next && !options.force) return;
    state.statusByIntakeId[intakeId] = next;
    const item = findItem(intakeId);
    if (item) {
      item.lifecycle_status = next;
    }
  }

  function isReviewConfirmed(intakeId) {
    return Boolean(state.reviewConfirmedByIntakeId[intakeId]);
  }

  function setReviewConfirmed(intakeId, value, options = {}) {
    if (!intakeId) return;
    if (value) {
      state.reviewConfirmedByIntakeId[intakeId] = true;
    } else {
      delete state.reviewConfirmedByIntakeId[intakeId];
    }
    if (options.persist !== false) {
      queueDraftSnapshotPersist(intakeId, { card: options.card });
    }
  }

  function getDraft(intakeId) {
    const stored = state.draftByIntakeId[intakeId];
    if (!stored || typeof stored !== "object") return {};
    return stored;
  }

  function setDraftField(intakeId, field, value, options = {}) {
    if (!intakeId || !field) return;
    const previous = getDraft(intakeId);
    state.draftByIntakeId[intakeId] = { ...previous, [field]: asString(value) };
    if (options.persist !== false) {
      queueDraftSnapshotPersist(intakeId, { card: options.card });
    }
  }

  function initializeQueueState() {
    Object.values(state.draftSaveTimers).forEach((timerId) => clearTimeout(timerId));
    state.draftSaveTimers = {};
    state.statusByIntakeId = {};
    state.timelineByIntakeId = {};
    state.draftByIntakeId = {};
    state.reviewConfirmedByIntakeId = {};
    state.runByIntakeId = {};
    state.items.forEach((item) => hydrateItemDerivedState(item));
  }

  function parseOptions(raw) {
    return asString(raw)
      .split(/\n|,/)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .slice(0, 6);
  }

  function parseMultiline(raw, limit = 8) {
    return asString(raw)
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, limit);
  }

  async function generateLiveCaseFromAdmin({ dryRun = false } = {}) {
    if (!state.token) {
      setLiveCaseStatus("Enter admin token first, then connect before generating a live case.", "warn");
      return;
    }
    if (state.liveCaseBusy) return;

    const question = asString(liveCaseQuestionInput.value);
    const rawOptions = asString(liveCaseOptionsInput.value);
    const options = rawOptions.includes("\n") ? parseMultiline(rawOptions, 6) : parseOptions(rawOptions);
    const constraints = parseMultiline(liveCaseConstraintsInput.value, 8);
    const competitorUrls = parseMultiline(liveCaseCompetitorsInput.value, 8);
    const companyData = parseMultiline(liveCaseCompanyDataInput.value, 8);
    const decisionType = asString(liveCaseDecisionTypeInput.value, "usage_billing_policy");
    const owner = asString(liveCaseOwnerInput.value, "Revenue ops lead");
    const company = asString(liveCaseCompanyInput.value, "decide.fyi");
    const companyUrl = asString(liveCaseCompanyUrlInput.value);
    const skipRuntimeEvaluation = Boolean(liveCaseSkipRuntimeInput.checked);

    if (!question) {
      setLiveCaseStatus("Live case blocked: add a decision question.", "fail");
      return;
    }
    if (options.length < 2 || options.length > 6) {
      setLiveCaseStatus("Live case blocked: provide 2-6 options, one per line.", "fail");
      return;
    }

    const normalizedType = decisionType.toLowerCase();
    const goal = /(pricing|price|billing|overage|usage|packaging|monetization)/.test(normalizedType)
      ? "Select one extra-usage billing policy that maximizes expansion MRR while preserving no-surprise billing trust."
      : "Select one option that maximizes KPI movement while staying inside stated constraints.";

    const payload = {
      dryRun,
      checkpointedPublish: true,
      skipRuntimeEvaluation,
      question,
      options,
      constraints,
      owner,
      company,
      companyUrl,
      companyData,
      competitorUrls,
      decisionType,
      goal,
    };

    setLiveCaseBusy(true);
    setLiveCaseStatus(dryRun ? "Running live-case dry run..." : "Generating and storing live case snapshot...", "");

    let response;
    let data;
    try {
      response = await fetch("/api/generate-live-case", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      data = await response.json().catch(() => ({}));
    } catch (error) {
      setLiveCaseStatus(`Live case request failed: ${asString(error?.message) || "network error"}`, "fail");
      setLiveCaseBusy(false);
      return;
    }

    if (!response.ok || !data?.ok) {
      setLiveCaseStatus(`Live case request failed: ${asString(data?.error) || `HTTP ${response.status}`}`, "fail");
      setLiveCaseBusy(false);
      return;
    }

    const snapshotId = asString(data?.snapshot?.snapshotId);
    const latestPdfUrl = dryRun ? "" : asString(data?.latestPdfUrl);
    const latestMemoPdfUrl = dryRun ? "" : asString(data?.latestMemoPdfUrl);
    const latestAuditPdfUrl = dryRun ? "" : asString(data?.latestAuditPdfUrl);
    const latestPdfKind = dryRun ? "" : asString(data?.latestPdfKind);
    const memoPublished = dryRun ? false : Boolean(data?.memoPublished);
    const runtimeEvaluated = Boolean(data?.diagnostics?.runtimeEvaluated);
    const paidReady = Boolean(data?.diagnostics?.paidReady);
    const qualityStatus = asString(data?.diagnostics?.qualityGateStatus);
    const failedQualityGates = Array.isArray(data?.diagnostics?.failedQualityGates)
      ? data.diagnostics.failedQualityGates.map((entry) => asString(entry)).filter(Boolean)
      : [];
    const publishStatus = asString(data?.diagnostics?.publishStatus || data?.snapshot?.runtimeData?.pipeline?.publishStatus);
    const failedCheckpointChecks = Array.isArray(data?.diagnostics?.failedCheckpointChecks)
      ? data.diagnostics.failedCheckpointChecks.map((entry) => asString(entry)).filter(Boolean)
      : Array.isArray(data?.checkpoint?.failedCheckIds)
        ? data.checkpoint.failedCheckIds.map((entry) => asString(entry)).filter(Boolean)
        : [];
    const researchEnabled = Boolean(data?.diagnostics?.externalEvidenceEnabled);
    const researchPages = Number(data?.diagnostics?.externalEvidencePages || 0);
    const signalDirection = asString(data?.diagnostics?.externalEvidenceSignalDirection);
    const workflowStages = Number(data?.diagnostics?.workflowStages || 0);
    const workflowTriggers = Number(data?.diagnostics?.workflowTriggers || 0);
    const workflowEvidenceCards = Number(data?.diagnostics?.workflowEvidenceCards || 0);
    const workflowContradictionsOpen = Number(data?.diagnostics?.workflowContradictionsOpen || 0);
    let previewPdfUrl = "";
    if (dryRun) {
      try {
        previewPdfUrl = await buildDryRunPdfPreviewUrl(data?.snapshot?.pdfPayload || {});
      } catch (error) {
        setLiveCaseStatus(`Dry run succeeded but preview PDF failed: ${asString(error?.message) || "unknown error"}`, "warn");
      }
    }
    setLiveCaseLinks({
      latestPdfUrl,
      latestMemoPdfUrl,
      latestAuditPdfUrl,
      latestPdfKind,
      snapshotId,
      previewPdfUrl,
      dryRun,
    });
    const pdfStatus = previewPdfUrl
      ? "preview ready"
      : latestPdfUrl
        ? latestPdfKind === "audit" && !memoPublished
          ? "audit packet only"
          : latestPdfKind === "audit"
            ? "audit packet ready"
            : "executive memo ready"
        : "";
    setLiveCaseStatus(
      `${
        dryRun ? "Dry run complete (not stored)." : "Live snapshot stored."
      } Snapshot: ${snapshotId || "n/a"} · Runtime: ${runtimeEvaluated ? "decide live" : "local scoring"}${
        qualityStatus ? ` · Quality: ${qualityStatus}${failedQualityGates.length ? ` (${failedQualityGates.join(", ")})` : ""}` : ""
      }${
        paidReady ? " · Paid-ready" : " · Draft"
      }${
        researchEnabled ? ` · Research: ${researchPages} pages (${signalDirection || "signals"})` : ""
      }${
        workflowStages > 0
          ? ` · Workflow: ${workflowStages} stages, ${workflowTriggers} triggers, ${workflowEvidenceCards} evidence cards, ${workflowContradictionsOpen} contradictions`
          : ""
      }${
        publishStatus ? ` · Publish: ${publishStatus}${failedCheckpointChecks.length ? ` (${failedCheckpointChecks.join(", ")})` : ""}` : ""
      }${
        pdfStatus ? ` · PDF: ${pdfStatus}` : ""
      }`,
      "ok"
    );
    setLiveCaseBusy(false);
  }

  function defaultConstraints(item) {
    return [
      `Target date: ${asString(item.target_date) || "not provided"}`,
      `Decision analyses requested: ${String(item.kpi_brief_count || 1)}`,
      "Use submitted option set only",
    ];
  }

  function chooseTemplateKeyFromDecisionType(decisionType) {
    const normalized = asString(decisionType).toLowerCase();
    if (normalized.includes("pricing")) return "pricing_anchor";
    if (normalized.includes("onboarding")) return "onboarding_gate";
    if (normalized.includes("retention")) return "retention_offer";
    if (normalized.includes("feature")) return "feature_priority";
    return "auto";
  }

  function detectLane(item, optionsCount) {
    const parsed = parseIntakeContextFromNotes(item?.notes);
    const readiness = asString(item.option_readiness || parsed.context?.option_readiness).toLowerCase();
    const shapingHint = /(need|draft|shape|help|unclear|unknown)/.test(readiness);
    if (optionsCount < 2 || optionsCount > 6 || shapingHint) return "option_shaping";
    return "ready";
  }

  function buildScenarioNotes(question, options = []) {
    const lines = [question];
    options.slice(0, 6).forEach((option, idx) => {
      lines.push(`${String.fromCharCode(65 + idx)}) ${option}`);
    });
    return lines.join("\n");
  }

  function buildScenarioDraft(scenario, targetDate) {
    return {
      question: text(scenario.question),
      owner: text(scenario.owner, "PM / Product Ops owner"),
      constraints: (Array.isArray(scenario.constraints) ? scenario.constraints : []).join("\n"),
      goal: text(scenario.goal),
      options: (Array.isArray(scenario.options) ? scenario.options : []).join("\n"),
      template: chooseTemplateKeyFromDecisionType(scenario.decisionType),
      target_date: targetDate,
    };
  }

  function createLocalScenarioItem(templateKey) {
    const scenario = SCENARIO_LIBRARY[templateKey] || SCENARIO_LIBRARY.pricing_anchor;
    const now = new Date();
    const intakeId = `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const targetDate = toYmd(new Date(now.getTime() + 7 * 24 * HOUR_MS));
    const submittedAt = now.toISOString();
    const draft = buildScenarioDraft(scenario, targetDate);
    const notes = buildScenarioNotes(draft.question, Array.isArray(scenario.options) ? scenario.options : []);
    return {
      intake_id: intakeId,
      submitted_at: submittedAt,
      created_at: submittedAt,
      company: text(scenario.company, "Scenario"),
      email: "local+scenario@krafthaus.app",
      decision_type: text(scenario.decisionType, "pricing-anchor"),
      kpi_brief_count: Number.parseInt(String(scenario.kpiBriefCount || 1), 10) || 1,
      option_readiness: text(scenario.optionReadiness, "ready"),
      target_date: targetDate,
      notes,
      source: "admin_scenario_lab",
      mode: "local",
      routed: false,
      lifecycle_status: "submitted",
      payment_status: "not_required",
      payment_link: null,
      local_only: true,
      lifecycle_timeline: [
        {
          ts: submittedAt,
          type: "intake_received",
          detail: `Local scenario created from "${scenario.label}".`,
        },
      ],
      decision_snapshot: {
        admin_draft: draft,
        updated_at: submittedAt,
      },
    };
  }

  function addLocalScenario(templateKey) {
    const item = createLocalScenarioItem(templateKey);
    state.items = [item, ...state.items];
    hydrateItemDerivedState(item);
    state.filter = "all";
    renderQueue();
    setBannerStatus(`Local scenario added: ${item.intake_id}`, "ok");
  }

  function removeLocalScenario(intakeId) {
    const target = asString(intakeId);
    if (!target) return;
    state.items = state.items.filter((item) => asString(item.intake_id) !== target);
    delete state.runByIntakeId[target];
    delete state.statusByIntakeId[target];
    delete state.timelineByIntakeId[target];
    delete state.draftByIntakeId[target];
    delete state.updatingByIntakeId[target];
    delete state.reviewConfirmedByIntakeId[target];
    if (state.draftSaveTimers[target]) {
      clearTimeout(state.draftSaveTimers[target]);
      delete state.draftSaveTimers[target];
    }
    renderQueue();
    setBannerStatus(`Local scenario removed: ${target}`, "ok");
  }

  function matchesSearch(item) {
    const term = asString(state.searchTerm).toLowerCase();
    if (!term) return true;
    const intakeId = asString(item.intake_id);
    const draft = getDraft(intakeId);
    const parsedNotes = parseIntakeContextFromNotes(item.notes);
    const packetState = readPacketStateFromItem(item);
    const haystack = [
      asString(item.company),
      asString(item.email),
      intakeId,
      asString(item.decision_type),
      asString(parsedNotes.question || item.notes),
      asString(draft.question),
      asString(packetState.question),
      asString(packetState.owner),
      asString(draft.options),
      packetState.options.join(" "),
      asString(draft.goal),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(term);
  }

  function qualityReviewState(decisionRun, intakeId) {
    if (!decisionRun || !decisionRun.ok) return { required: false, reason: "" };
    const degraded = asString(decisionRun.status).toLowerCase() === "degraded";
    const confidence = confidencePercent(decisionRun?.decision?.confidence);
    const lowConfidence = Number.isFinite(confidence) && confidence < MIN_AUTO_READY_CONFIDENCE;
    if (!degraded && !lowConfidence) return { required: false, reason: "" };
    if (isReviewConfirmed(intakeId)) return { required: false, reason: "" };
    if (degraded) return { required: true, reason: "degraded engine result" };
    return { required: true, reason: `confidence ${Math.round(confidence)}% below ${MIN_AUTO_READY_CONFIDENCE}%` };
  }

  function statusText(item) {
    const run = state.runByIntakeId[item.intake_id];
    const packetState = readPacketStateFromItem(item);
    if (run && run.ok) {
      const mode = run.status === "degraded" ? "Degraded decision" : "Decision ready";
      return `${mode} • ${text(run.decision?.recommended_option, "review required")} (${confidenceLabel(
        run.decision?.confidence
      )})`;
    }
    if (packetState.reviewStatus === "blocked") {
      return `Packet blocked • ${text(packetState.blockers[0], "review required before run")}`;
    }
    if (packetState.stage === "run_ready" || packetState.reviewStatus === "validated") {
      return "Packet ready • waiting for operator execution handoff";
    }
    if (packetState.stage === "review_required") {
      return "Packet compiled • operator review required";
    }
    return "No decision run yet";
  }

  function nextActionMeta(actionKey) {
    const map = {
      scope: { label: "Confirm scope", hint: "Send scope confirmation and payment handoff." },
      payment: { label: "Mark paid", hint: "Confirm payment before execution handoff." },
      run: { label: "Run decision", hint: "Generate recommendation and confidence output." },
      review: { label: "Confirm quality", hint: "Operator must confirm degraded/low-confidence run." },
      execution: { label: "Start execution", hint: "Mark execution start once payment and scope are ready." },
      deliver: { label: "Deliver + notify", hint: "Finalize packet and send client delivery notification." },
      pdf: { label: "Generate PDF", hint: "Export operator-ready report for local scenario." },
      none: { label: "No action", hint: "Queue item is complete." },
    };
    return map[actionKey] || map.none;
  }

  function deriveNextAction(item, status, paymentStatus, run, lane, packetState = {}) {
    const intakeId = asString(item?.intake_id);
    const localOnly = isLocalOnlyItem(item);
    const reviewState = qualityReviewState(run, intakeId);
    const paymentReady = paymentAllowsExecution(paymentStatus);
    const packetBlocked = normalizePacketReviewStatus(packetState.reviewStatus) === "blocked";
    const packetValidated =
      normalizePacketReviewStatus(packetState.reviewStatus) === "validated" ||
      normalizePacketStage(packetState.stage) === "run_ready";

    if (status === "closed" || status === "delivered") {
      return { action: "none", reason: "Queue item complete." };
    }

    if (localOnly) {
      if (packetBlocked) return { action: "review", reason: "Local scenario packet still has blockers before analysis can run." };
      if (!run || !run.ok) return { action: "run", reason: "Local scenario has no decision run yet." };
      if (reviewState.required) return { action: "review", reason: `Quality review required (${reviewState.reason}).` };
      return { action: "pdf", reason: "Local scenario ready for report export." };
    }

    if (packetBlocked) {
      return { action: "review", reason: `Packet blocked. ${text(packetState.blockers?.[0], "Resolve packet blockers before continuing.")}` };
    }

    if (lane === "option_shaping" && (!run || !run.ok)) {
      return { action: "run", reason: "Option-shaping request needs seeded decision run." };
    }

    if (status === "submitted") {
      if (!packetValidated) {
        return { action: "review", reason: "Packet has not been confirmed yet." };
      }
      return { action: "scope", reason: "Scope confirmation SLA starts from submission." };
    }

    if (!paymentReady && (status === "scope_confirmed" || status === "payment_pending")) {
      return { action: "payment", reason: "Payment confirmation needed before execution." };
    }

    if (!run || !run.ok) {
      if (!packetValidated) {
        return { action: "review", reason: "Packet review needs completion before decision run." };
      }
      return { action: "run", reason: "No decision output yet." };
    }

    if (reviewState.required) {
      return { action: "review", reason: `Quality review required (${reviewState.reason}).` };
    }

    if (!paymentReady) {
      return { action: "payment", reason: "Payment status is not paid/waived/not required." };
    }

    if (status === "payment_confirmed" || status === "needs_attention") {
      return { action: "execution", reason: "Queue item is ready to enter execution state." };
    }

    if (status === "in_execution" || status === "scope_confirmed") {
      return { action: "deliver", reason: "Run completed and item is ready for delivery handoff." };
    }

    return { action: "none", reason: "No immediate action required." };
  }

  function optionTemplateMarkup(selectedValue = "auto") {
    return Object.keys(TEMPLATE_LIBRARY)
      .map((key) => `<option value="${escapeHtml(key)}"${key === selectedValue ? " selected" : ""}>${escapeHtml(TEMPLATE_LIBRARY[key].label)}</option>`)
      .join("");
  }

  function timelineMarkup(intakeId) {
    const timeline = Array.isArray(state.timelineByIntakeId[intakeId]) ? state.timelineByIntakeId[intakeId] : [];
    if (!timeline.length) {
      return `<div class="admin-timeline"><h4>Audit timeline</h4><ul><li><strong>No events yet.</strong><span>Run a decision to start trace history.</span></li></ul></div>`;
    }

    const rows = timeline
      .slice(-6)
      .reverse()
      .map((event) => {
        const label = EVENT_LABELS[event.type] || "Event";
        return `<li><strong>${escapeHtml(label)}${event.detail ? ` · ${escapeHtml(event.detail)}` : ""}</strong><span>${escapeHtml(
          formatTimestamp(event.ts)
        )}</span></li>`;
      })
      .join("");

    return `<div class="admin-timeline"><h4>Audit timeline</h4><ul>${rows}</ul></div>`;
  }

  function formatDurationShort(ms) {
    const absMs = Math.max(0, Math.abs(Number(ms) || 0));
    const totalMinutes = Math.max(1, Math.round(absMs / 60000));
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
  }

  function calculateSlaState(item, status) {
    const now = Date.now();
    const resolvedStatus = normalizeStatus(status);
    const deliveredAt = Date.parse(asString(item.delivered_at));
    if (resolvedStatus === "delivered" || resolvedStatus === "closed") {
      const deliveredTs = Number.isFinite(deliveredAt)
        ? deliveredAt
        : Date.parse(asString(item.last_update_at || item.submitted_at || item.created_at));
      const detail = Number.isFinite(deliveredTs) ? `Delivered ${formatTimestamp(new Date(deliveredTs).toISOString())}` : "Delivered";
      return {
        phaseLabel: "SLA",
        badge: "Complete",
        detail,
        tone: "ok",
        className: "sla-ok",
      };
    }

    const isScopePhase = resolvedStatus === "submitted" || resolvedStatus === "payment_pending";
    const baseTsRaw = isScopePhase
      ? asString(item.submitted_at || item.created_at)
      : asString(item.scope_confirmed_at || item.submitted_at || item.created_at);
    const baseMs = Date.parse(baseTsRaw);
    if (!Number.isFinite(baseMs)) {
      return {
        phaseLabel: isScopePhase ? "Scope SLA" : "Delivery SLA",
        badge: "Unknown",
        detail: "Missing timestamp for SLA tracking",
        tone: "warn",
        className: "sla-warn",
      };
    }

    const targetHours = isScopePhase ? 24 : 7 * 24;
    const phaseLabel = isScopePhase ? "Scope SLA" : "Delivery SLA";
    const targetMs = baseMs + targetHours * HOUR_MS;
    const remainingMs = targetMs - now;
    const overdue = remainingMs < 0;
    const warnThresholdMs = isScopePhase ? 6 * HOUR_MS : 24 * HOUR_MS;
    let tone = overdue ? "risk" : remainingMs <= warnThresholdMs ? "warn" : "ok";
    if (resolvedStatus === "needs_attention" && tone === "ok") tone = "warn";
    const className = tone === "risk" ? "sla-risk" : tone === "warn" ? "sla-warn" : "sla-ok";

    return {
      phaseLabel,
      badge: overdue ? `${formatDurationShort(remainingMs)} overdue` : `${formatDurationShort(remainingMs)} left`,
      detail: `Target ${formatTimestamp(new Date(targetMs).toISOString())}`,
      tone,
      className,
    };
  }

  function updateFilterControls() {
    const counts = { all: state.items.length };
    let riskCount = 0;
    let warningCount = 0;
    let localCount = 0;
    const nextCounts = {
      scope: 0,
      payment: 0,
      run: 0,
      review: 0,
      execution: 0,
      deliver: 0,
      pdf: 0,
    };
    STATUS_VALUES.forEach((status) => {
      counts[status] = 0;
    });
    state.items.forEach((item) => {
      const status = getQueueStatus(item.intake_id);
      counts[status] = (counts[status] || 0) + 1;
      if (isLocalOnlyItem(item)) localCount += 1;
      const sla = calculateSlaState(item, status);
      if (sla.tone === "risk") riskCount += 1;
      if (sla.tone === "warn") warningCount += 1;
      const paymentStatus = normalizePaymentStatus(item.payment_status);
      const run = state.runByIntakeId[item.intake_id];
      const packetState = readPacketStateFromItem(item);
      const parsed = parseIntakeContextFromNotes(item.notes);
      const lane = detectLane(
        item,
        parseOptions(
          text(
            getDraft(item.intake_id).options,
            inferOptionsFromNotes(item.notes, item.decision_type, parsed.context).join("\n")
          )
        ).length
      );
      const next = deriveNextAction(item, status, paymentStatus, run, lane, packetState);
      if (nextCounts[next.action] !== undefined) nextCounts[next.action] += 1;
    });

    filterRowEl.querySelectorAll(".admin-filter").forEach((button) => {
      const filter = asString(button.dataset.filter || "all");
      const base = STATUS_LABELS[filter] || "All";
      const count = counts[filter] || 0;
      button.textContent = `${base} (${count})`;
      button.classList.toggle("is-active", filter === state.filter);
    });

    const label = STATUS_LABELS[state.filter] ? STATUS_LABELS[state.filter].toLowerCase() : "all";
    const searchText = asString(state.searchTerm);
    const searchSegment = searchText ? ` • search "${searchText}"` : "";
    queueSummaryEl.textContent = `Showing ${state.filter === "all" ? "all" : label} requests • total ${state.items.length} • local tests ${localCount} • SLA at risk ${riskCount} • warning ${warningCount}${searchSegment}`;
    queueSummaryEl.className = `admin-status${riskCount ? " fail" : warningCount ? " warn" : ""}`;
    worklineEl.textContent =
      `Next actions • scope ${nextCounts.scope} • payment ${nextCounts.payment} • run ${nextCounts.run} • review ${nextCounts.review} • execution ${nextCounts.execution} • deliver ${nextCounts.deliver} • local-pdf ${nextCounts.pdf}`;
    worklineEl.className = `admin-status queue-workline${nextCounts.review ? " warn" : nextCounts.scope + nextCounts.run + nextCounts.deliver ? " ok" : ""}`;
  }

  function visibleItems() {
    return state.items.filter((item) => {
      if (state.filter !== "all" && getQueueStatus(item.intake_id) !== state.filter) return false;
      return matchesSearch(item);
    });
  }

  function renderQueue() {
    updateFilterControls();
    const items = visibleItems();
    if (!items.length) {
      queueEl.innerHTML =
        `<article class="admin-panel"><p class="admin-status">No requests match this view.${state.searchTerm ? " Clear search or switch filters." : " Switch filters or refresh queue."}</p></article>`;
      return;
    }

    queueEl.innerHTML = items
      .map((item) => {
        const intakeId = asString(item.intake_id);
        const parsedNotes = parseIntakeContextFromNotes(item.notes);
        const packetState = readPacketStateFromItem(item);
        const inferredOptions = inferOptionsFromNotes(item.notes, item.decision_type, parsedNotes.context).join("\n");
        const defaultGoal = `Issue one clear ${text(item.decision_type, "kpi")} recommendation tied to a single KPI owner and dispatch window.`;
        const draft = getDraft(intakeId);
        const questionValue = text(draft.question, packetState.question || parsedNotes.question || asString(item.notes));
        const ownerValue = text(draft.owner, packetState.owner || "PM / Product Ops owner");
        const constraintsValue = text(
          draft.constraints,
          packetState.constraints.length ? packetState.constraints.join("\n") : defaultConstraints(item).join("\n")
        );
        const goalValue = text(draft.goal, defaultGoal);
        const optionValue = text(draft.options, packetState.options.length ? packetState.options.join("\n") : inferredOptions);
        const parsedOptions = parseOptions(optionValue);
        const lane = detectLane(item, parsedOptions.length);
        const status = getQueueStatus(intakeId);
        const sla = calculateSlaState(item, status);
        const paymentStatus = normalizePaymentStatus(item.payment_status);
        const localOnly = isLocalOnlyItem(item);
        const paymentBlocked = !paymentAllowsExecution(paymentStatus);
        const run = state.runByIntakeId[intakeId];
        const nextStep = deriveNextAction(item, status, paymentStatus, run, lane, packetState);
        const nextMeta = nextActionMeta(nextStep.action);
        const runMode = run && run.ok ? `${text(run.status, "ok")} • ${text(run.engine, "decide")}` : "No run yet";
        const reviewState = qualityReviewState(run, intakeId);
        const shouldShowShaping = lane === "option_shaping";
        const canConfirmReview = run && run.ok && reviewState.required;
        const runTone = run && run.ok ? (reviewState.required ? "warn" : run.status === "degraded" ? "warn" : "ok") : "";
        const packetBlockerCount = Array.isArray(packetState.blockers) ? packetState.blockers.length : 0;
        const packetWarningCount = Array.isArray(packetState.warnings) ? packetState.warnings.length : 0;

        return `
          <article class="admin-item ${escapeHtml(sla.className)}" data-intake-id="${escapeHtml(intakeId)}">
            <div class="admin-item-head">
              <div>
                <h3 class="admin-item-title">${escapeHtml(item.company || "Unknown company")} · ${escapeHtml(intakeId)}</h3>
                <p class="admin-item-sub">${escapeHtml(item.email)} · submitted ${escapeHtml(
                  formatTimestamp(item.submitted_at || item.created_at)
                )}</p>
              </div>
              <div class="admin-row">
                ${localOnly ? '<span class="admin-pill local-test">Local test</span>' : ""}
                <span class="admin-pill lane lane-${escapeHtml(lane)}">${escapeHtml(LANE_LABELS[lane])}</span>
                <span class="admin-pill packet packet-${escapeHtml(packetState.stage)}">${escapeHtml(packetStageLabel(packetState.stage))}</span>
                <span class="admin-pill review-status review-${escapeHtml(packetState.reviewStatus)}">${escapeHtml(packetReviewLabel(packetState.reviewStatus))}</span>
                <span class="admin-pill ${escapeHtml(status)}">${escapeHtml(STATUS_LABELS[status])}</span>
                <span class="admin-pill sla ${escapeHtml(sla.className)}">${escapeHtml(`${sla.phaseLabel}: ${sla.badge}`)}</span>
              </div>
            </div>
            <p class="admin-item-sla ${escapeHtml(sla.tone)}">${escapeHtml(sla.detail)}</p>

            <div class="admin-kv">
              <div><span>Decision type</span><strong>${escapeHtml(item.decision_type || "-")}</strong></div>
              <div><span>Decision analyses</span><strong>${escapeHtml(String(item.kpi_brief_count || 1))}</strong></div>
              <div><span>Target date</span><strong>${escapeHtml(formatDateYmd(item.target_date) || "-")}</strong></div>
              <div><span>Options detected</span><strong>${escapeHtml(String(parsedOptions.length))}</strong></div>
              <div><span>Packet review</span><strong>${escapeHtml(packetBlockerCount ? `${packetBlockerCount} blocker${packetBlockerCount === 1 ? "" : "s"}` : packetWarningCount ? `${packetWarningCount} warning${packetWarningCount === 1 ? "" : "s"}` : packetReviewLabel(packetState.reviewStatus))}</strong></div>
            </div>

            <p class="admin-notes">${escapeHtml(packetState.question || parsedNotes.question || item.notes || "-")}</p>

            <div class="admin-row">
              <div class="admin-field compact">
                <label>Lifecycle status</label>
                <select class="admin-queue-status">
                  ${STATUS_VALUES.map(
                    (value) =>
                      `<option value="${escapeHtml(value)}"${status === value ? " selected" : ""}>${escapeHtml(
                        STATUS_LABELS[value]
                      )}</option>`
                  ).join("")}
                </select>
              </div>
              <div class="admin-field compact">
                <label>Payment status</label>
                <select class="admin-payment-status">
                  ${PAYMENT_STATUS_VALUES.map(
                    (value) =>
                      `<option value="${escapeHtml(value)}"${paymentStatus === value ? " selected" : ""}>${escapeHtml(
                        PAYMENT_LABELS[value]
                      )}</option>`
                  ).join("")}
                </select>
              </div>
              <div class="admin-field compact">
                <label>Payment link</label>
                <input
                  class="admin-payment-link"
                  type="url"
                  value="${escapeHtml(asString(item.payment_link))}"
                  placeholder="https://buy.stripe.com/..."
                />
              </div>
              <div class="admin-field compact">
                <label>Template</label>
                <select class="admin-template">
                  ${optionTemplateMarkup(text(draft.template, "auto"))}
                </select>
              </div>
              <button class="admin-btn ghost admin-apply-template" type="button">Apply template</button>
            </div>

            <div class="admin-edit-grid">
              <div class="admin-field">
                <label>Decision question (required)</label>
                <input class="admin-question" type="text" value="${escapeHtml(questionValue)}"/>
              </div>
              <div class="admin-field">
                <label>KPI owner (required)</label>
                <input class="admin-owner" type="text" value="${escapeHtml(ownerValue)}"/>
              </div>
              <div class="admin-field span-2">
                <label>Goal (editable before run)</label>
                <input class="admin-goal" type="text" value="${escapeHtml(goalValue)}"/>
              </div>
              <div class="admin-field">
                <label>Constraints (required, one per line)</label>
                <textarea class="admin-constraints">${escapeHtml(constraintsValue)}</textarea>
              </div>
              <div class="admin-field">
                <label>Options (2-6, one per line)</label>
                <textarea class="admin-options">${escapeHtml(optionValue)}</textarea>
              </div>
            </div>

            <div class="admin-actions">
              ${
                nextStep.action !== "none"
                  ? `<div class="admin-next-step"><p class="admin-next-step-note"><strong>Next best action:</strong> ${escapeHtml(nextMeta.hint)} ${escapeHtml(nextStep.reason)}</p><button class="admin-btn admin-next-step-btn" type="button" data-next-action="${escapeHtml(nextStep.action)}">${escapeHtml(nextMeta.label)}</button></div>`
                  : ""
              }
              <button class="admin-btn admin-run" type="button">Run decision</button>
              ${shouldShowShaping ? '<button class="admin-btn secondary admin-shape-run" type="button">Seed + run shaping</button>' : ""}
              ${canConfirmReview ? '<button class="admin-btn secondary admin-confirm-review" type="button">Confirm quality review</button>' : ""}
              ${localOnly ? "" : '<button class="admin-btn secondary admin-scope-confirm" type="button">Confirm scope</button>'}
              ${localOnly ? "" : '<button class="admin-btn secondary admin-mark-paid" type="button">Mark paid</button>'}
              ${localOnly ? "" : `<button class="admin-btn secondary admin-start-execution" type="button"${paymentBlocked ? " disabled" : ""}>Start execution</button>`}
              <button class="admin-btn secondary admin-pdf" type="button">Generate PDF</button>
              ${localOnly ? "" : `<button class="admin-btn admin-deliver" type="button"${paymentBlocked ? " disabled" : ""}>Deliver + notify client</button>`}
              <button class="admin-btn ghost admin-copy" type="button">Copy decision JSON</button>
              ${localOnly ? "" : '<button class="admin-btn ghost admin-client-email" type="button">Copy client email</button>'}
              ${localOnly ? '<button class="admin-btn ghost admin-remove-local" type="button">Remove test scenario</button>' : '<button class="admin-btn ghost admin-close-intake" type="button">Close request</button>'}
            </div>

            <p class="admin-result${runTone ? ` ${runTone}` : ""}" data-role="result">
Run status: ${escapeHtml(runMode)}${reviewState.required ? ` • quality review required (${escapeHtml(reviewState.reason)})` : ""}\nLifecycle: ${escapeHtml(
          STATUS_LABELS[status]
        )} • Payment: ${escapeHtml(PAYMENT_LABELS[paymentStatus])}\nPacket: ${escapeHtml(packetStageLabel(packetState.stage))} • ${escapeHtml(packetReviewLabel(packetState.reviewStatus))}${packetState.blockers[0] ? ` • ${escapeHtml(packetState.blockers[0])}` : ""}${localOnly ? "\nLocal scenario: no lifecycle emails or database writes." : ""}
            </p>

            ${timelineMarkup(intakeId)}
          </article>
        `;
      })
      .join("");
  }

  function findItem(intakeId) {
    return state.items.find((item) => item.intake_id === intakeId) || null;
  }

  function normalizeDecisionType(value) {
    return text(value, "generic").replace(/-/g, "_") || "generic";
  }

  function readOptionsFromCard(card) {
    const optionsField = card.querySelector(".admin-options");
    return parseOptions(optionsField?.value || "");
  }

  function readConstraintsFromCard(card) {
    const constraintsField = card.querySelector(".admin-constraints");
    return asString(constraintsField?.value || "")
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 8);
  }

  function readQuestionFromCard(card) {
    return asString(card.querySelector(".admin-question")?.value || "");
  }

  function readOwnerFromCard(card) {
    return asString(card.querySelector(".admin-owner")?.value || "");
  }

  function setResult(card, message, tone = "") {
    const resultEl = card.querySelector('[data-role="result"]');
    if (!resultEl) return;
    resultEl.className = `admin-result${tone ? ` ${tone}` : ""}`;
    resultEl.textContent = message;
  }

  function getRenderedCardByIntakeId(intakeId) {
    const cards = queueEl.querySelectorAll(".admin-item");
    for (const card of cards) {
      if (asString(card.dataset.intakeId) === intakeId) return card;
    }
    return null;
  }

  function mergeUpdatedItem(intakeId, updated = {}) {
    const idx = state.items.findIndex((item) => asString(item.intake_id) === intakeId);
    if (idx === -1) return;
    const next = { ...state.items[idx], ...updated };
    state.items[idx] = next;
    hydrateItemDerivedState(next);
  }

  function applyLocalTimelinePatch(item, timelineEvent, timelineOverride) {
    if (Array.isArray(timelineOverride)) {
      return timelineOverride
        .map((event) => ({
          ts: text(event?.ts, new Date().toISOString()),
          type: text(event?.type, "status_changed"),
          detail: text(event?.detail),
        }))
        .slice(-40);
    }
    const existing = Array.isArray(item.lifecycle_timeline) ? item.lifecycle_timeline.slice(-39) : [];
    if (timelineEvent && typeof timelineEvent === "object") {
      existing.push({
        ts: text(timelineEvent.ts, new Date().toISOString()),
        type: text(timelineEvent.type, "status_changed"),
        detail: text(timelineEvent.detail),
      });
    }
    return existing;
  }

  function applyLocalPatch(intakeId, patch = {}) {
    const item = findItem(intakeId);
    if (!item) return { ok: false, error: "missing_item" };
    const next = { ...item };
    if (patch.lifecycle_status !== undefined) next.lifecycle_status = normalizeStatus(patch.lifecycle_status);
    if (patch.payment_status !== undefined) next.payment_status = normalizePaymentStatus(patch.payment_status);
    if (patch.payment_link !== undefined) next.payment_link = asString(patch.payment_link) || null;
    if (patch.report_pdf_url !== undefined) next.report_pdf_url = asString(patch.report_pdf_url) || null;
    if (patch.report_pdf_filename !== undefined) next.report_pdf_filename = asString(patch.report_pdf_filename) || null;
    if (patch.scope_confirmed_at !== undefined) next.scope_confirmed_at = asString(patch.scope_confirmed_at) || null;
    if (patch.payment_confirmed_at !== undefined) next.payment_confirmed_at = asString(patch.payment_confirmed_at) || null;
    if (patch.execution_started_at !== undefined) next.execution_started_at = asString(patch.execution_started_at) || null;
    if (patch.delivered_at !== undefined) next.delivered_at = asString(patch.delivered_at) || null;
    if (patch.decision_snapshot !== undefined) {
      next.decision_snapshot =
        patch.decision_snapshot && typeof patch.decision_snapshot === "object" ? patch.decision_snapshot : null;
    }
    if (patch.admin_notes !== undefined) next.admin_notes = asString(patch.admin_notes) || null;
    next.lifecycle_timeline = applyLocalTimelinePatch(next, patch.timeline_event, patch.lifecycle_timeline);
    next.last_update_at = new Date().toISOString();
    next.last_update_by = "admin_ui_local";
    mergeUpdatedItem(intakeId, next);
    return { ok: true, item: findItem(intakeId) };
  }

  async function updateLifecycleViaApi(intakeId, patch, options = {}) {
    const card = options.card || getRenderedCardByIntakeId(intakeId);
    const pendingMessage = asString(options.pendingMessage);
    if (pendingMessage && card) {
      setResult(card, pendingMessage, "");
    }

    if (isLocalOnlyIntake(intakeId)) {
      const localUpdate = applyLocalPatch(intakeId, patch || {});
      if (!localUpdate.ok) {
        if (card) {
          setResult(card, `Lifecycle update failed: ${localUpdate.error || "local update error"}`, "fail");
        }
        return { ok: false, error: localUpdate.error || "local_update_failed" };
      }
      if (options.render !== false) {
        renderQueue();
      }
      const refreshedCard = options.render === false ? card : getRenderedCardByIntakeId(intakeId);
      if (asString(options.successMessage) && refreshedCard) {
        setResult(refreshedCard, options.successMessage, "ok");
      }
      return { ok: true, payload: { ok: true, item: localUpdate.item, localOnly: true } };
    }

    let response;
    let payload;
    try {
      response = await fetch("/api/admin-intake-update", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          intake_id: intakeId,
          actor: "admin_ui",
          ...patch,
        }),
      });
      payload = await response.json();
    } catch (err) {
      if (card) {
        setResult(card, `Lifecycle update failed: ${asString(err?.message) || "network error"}`, "fail");
      }
      return { ok: false, error: "network_error" };
    }

    if (!response.ok || !payload?.ok) {
      const message = asString(payload?.error) || `HTTP ${response.status}`;
      if (card) {
        setResult(card, `Lifecycle update failed: ${message}`, "fail");
      }
      return { ok: false, error: message, code: asString(payload?.code) };
    }

    if (payload.item && typeof payload.item === "object") {
      mergeUpdatedItem(intakeId, payload.item);
    }
    if (options.render !== false) {
      renderQueue();
    }
    const refreshedCard = options.render === false ? card : getRenderedCardByIntakeId(intakeId);
    if (asString(options.successMessage) && refreshedCard) {
      setResult(refreshedCard, options.successMessage, "ok");
    }
    if (Array.isArray(payload.missingColumns) && payload.missingColumns.length && refreshedCard) {
      setResult(
        refreshedCard,
        `${asString(options.successMessage, "Lifecycle updated.")}\nMissing columns ignored: ${payload.missingColumns.join(", ")}`,
        "warn"
      );
    }
    return { ok: true, payload };
  }

  async function appendTimelineEvent(intakeId, type, detail, options = {}) {
    return updateLifecycleViaApi(
      intakeId,
      {
        timeline_event: { type, detail },
        notify_customer: false,
      },
      {
        card: options.card || getRenderedCardByIntakeId(intakeId),
        render: options.render,
        successMessage: "",
      }
    );
  }

  async function persistDraftSnapshot(intakeId, options = {}) {
    const item = findItem(intakeId);
    if (!item) return { ok: false, error: "missing_item" };
    const snapshot = buildSnapshotForPersist(intakeId);
    return updateLifecycleViaApi(
      intakeId,
      {
        decision_snapshot: snapshot,
        notify_customer: false,
      },
      {
        card: options.card || getRenderedCardByIntakeId(intakeId),
        render: false,
        successMessage: "",
      }
    );
  }

  function queueDraftSnapshotPersist(intakeId, options = {}) {
    if (!intakeId) return;
    if (state.draftSaveTimers[intakeId]) {
      clearTimeout(state.draftSaveTimers[intakeId]);
    }
    state.draftSaveTimers[intakeId] = setTimeout(() => {
      delete state.draftSaveTimers[intakeId];
      persistDraftSnapshot(intakeId, options);
    }, DRAFT_SYNC_DEBOUNCE_MS);
  }

  async function flushDraftSnapshotPersist(intakeId, options = {}) {
    if (!intakeId) return;
    if (state.draftSaveTimers[intakeId]) {
      clearTimeout(state.draftSaveTimers[intakeId]);
      delete state.draftSaveTimers[intakeId];
    }
    return persistDraftSnapshot(intakeId, options);
  }

  async function applyTemplateToCard(card) {
    const intakeId = asString(card.dataset.intakeId);
    const item = findItem(intakeId);
    if (!item) return;

    const templateKey = asString(card.querySelector(".admin-template")?.value || "auto");
    const template = TEMPLATE_LIBRARY[templateKey] || TEMPLATE_LIBRARY.auto;
    const templateData = template.build(item, inferOptionsFromNotes);

    const goalInput = card.querySelector(".admin-goal");
    const optionsTextarea = card.querySelector(".admin-options");
    if (goalInput) goalInput.value = asString(templateData.goal);
    if (optionsTextarea) optionsTextarea.value = (Array.isArray(templateData.options) ? templateData.options : []).join("\n");

    setDraftField(intakeId, "template", templateKey, { card });
    setDraftField(intakeId, "goal", asString(templateData.goal), { card });
    setDraftField(intakeId, "options", (Array.isArray(templateData.options) ? templateData.options : []).join("\n"), { card });
    await appendTimelineEvent(intakeId, "template_applied", template.label, { card, render: false });
    setResult(card, `Template applied: ${template.label}`, "ok");
  }

  async function runDecisionForCard(card) {
    const intakeId = asString(card.dataset.intakeId);
    const item = findItem(intakeId);
    if (!item) return;

    const packetState = readPacketStateFromItem(item);
    const packetId = text(packetState.packet?.packet_id);
    const packetReady =
      Boolean(packetId) &&
      (packetState.reviewStatus === "validated" ||
        packetState.stage === "run_ready" ||
        packetState.stage === "decided" ||
        packetState.stage === "delivered");
    const question = readQuestionFromCard(card);
    const owner = readOwnerFromCard(card);
    const constraints = readConstraintsFromCard(card);
    const options = readOptionsFromCard(card);
    const parsedNotes = parseIntakeContextFromNotes(item.notes);
    const intakeContext = parsedNotes.context && typeof parsedNotes.context === "object" ? parsedNotes.context : {};
    const companyData = parseCompanyDataFromContext(intakeContext);
    if (!question) {
      setResult(card, "Decision run blocked: add a decision question first.", "fail");
      return;
    }
    if (!owner) {
      setResult(card, "Decision run blocked: add a KPI owner first.", "fail");
      return;
    }
    if (!constraints.length) {
      setResult(card, "Decision run blocked: add at least one constraint.", "fail");
      return;
    }
    if (options.length < 2) {
      setResult(card, "Decision run blocked: provide at least 2 options in the options box.", "fail");
      return;
    }
    if (options.length > 6) {
      setResult(card, "Decision run blocked: keep option set to 2-6 options.", "fail");
      return;
    }

    const goal = asString(card.querySelector(".admin-goal")?.value);
    if (packetId && !packetReady) {
      setResult(card, "Decision run blocked: confirm the packet before running analysis.", "fail");
      return;
    }

    const requestPayload = packetReady
      ? {
          request_id: `adm-${intakeId}-${Date.now().toString(36)}`,
          decision_type: normalizeDecisionType(item.decision_type),
          packet_id: packetId,
          intake_id: intakeId,
        }
      : {
          request_id: `adm-${intakeId}-${Date.now().toString(36)}`,
          decision_type: normalizeDecisionType(item.decision_type),
          prompt: question,
          context: {
            goal: goal || "Issue one clear recommendation with execution-ready rationale.",
            constraints,
            options,
            inputs: {
              intake_id: intakeId,
              company: asString(item.company),
              email: asString(item.email),
              owner,
              source: asString(item.source || "admin"),
              option_readiness: asString(item.option_readiness || "ready"),
              kpi_metric: asString(intakeContext.kpi_metric),
              kpi_baseline: asString(intakeContext.kpi_baseline),
              kpi_target: asString(intakeContext.kpi_target),
              company_data: companyData,
              internal_data_notes: companyData.join(" | "),
            },
          },
        };

    setDraftField(intakeId, "question", question, { card });
    setDraftField(intakeId, "owner", owner, { card });
    setDraftField(intakeId, "constraints", constraints.join("\n"), { card });
    setDraftField(intakeId, "goal", goal, { card });
    setDraftField(intakeId, "options", options.join("\n"), { card });
    setReviewConfirmed(intakeId, false, { card, persist: false });
    await flushDraftSnapshotPersist(intakeId, { card });
    setQueueStatus(intakeId, "in_execution");
    await updateLifecycleViaApi(
      intakeId,
      {
        lifecycle_status: "in_execution",
        timeline_event: { type: "decision_started", detail: "Operator triggered decision engine run." },
        notify_customer: false,
      },
      { card, successMessage: "" }
    );
    let activeCard = getRenderedCardByIntakeId(intakeId) || card;
    setResult(activeCard, packetReady ? "Running confirmed packet..." : "Running decision engine...", "");

    let response;
    let data;
    try {
      response = await fetch("/api/decision-evaluate", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify(requestPayload),
      });
      data = await response.json();
    } catch (err) {
      setQueueStatus(intakeId, "needs_attention");
      await updateLifecycleViaApi(
        intakeId,
        {
          lifecycle_status: "needs_attention",
          timeline_event: { type: "decision_failed", detail: asString(err?.message) || "network error" },
          notify_customer: false,
        },
        { card: activeCard, successMessage: "" }
      );
      activeCard = getRenderedCardByIntakeId(intakeId) || activeCard || card;
      setResult(activeCard, `Decision run failed: ${asString(err?.message) || "network error"}`, "fail");
      return;
    }

    if (!response.ok || !data || !data.ok) {
      const message = asString(data?.error) || `HTTP ${response.status}`;
      setQueueStatus(intakeId, "needs_attention");
      await updateLifecycleViaApi(
        intakeId,
        {
          lifecycle_status: "needs_attention",
          timeline_event: { type: "decision_failed", detail: message },
          notify_customer: false,
        },
        { card: activeCard, successMessage: "" }
      );
      activeCard = getRenderedCardByIntakeId(intakeId) || activeCard || card;
      setResult(activeCard, `Decision run failed: ${message}`, "fail");
      return;
    }

    state.runByIntakeId[intakeId] = data;
    if (packetReady && data?.meta?.packet_stage) {
      mergeUpdatedItem(intakeId, {
        packet_stage: text(data.meta.packet_stage, "decided"),
        packet_review_status: text(data.meta.packet_review_status, "validated"),
        canonical_packet_json:
          data.packet && typeof data.packet === "object" ? data.packet : item.canonical_packet_json || null,
      });
    }
    const recommendation = text(data?.decision?.recommended_option, "review required");
    const confidence = confidenceLabel(data?.decision?.confidence);
    const engine = text(data.engine, "decide");
    const mode = text(data.status, "ok");
    const reviewState = qualityReviewState(data, intakeId);
    const tone = reviewState.required ? "warn" : mode === "degraded" ? "warn" : "ok";
    if (reviewState.required) {
      setQueueStatus(intakeId, "needs_attention");
      await updateLifecycleViaApi(
        intakeId,
        {
          lifecycle_status: "needs_attention",
          decision_snapshot: buildSnapshotForPersist(intakeId, data),
          timeline_event: {
            type: "quality_review_required",
            detail: `PDF blocked until operator confirms: ${reviewState.reason}.`,
          },
          notify_customer: false,
        },
        { card: activeCard, successMessage: "" }
      );
    } else {
      const stableStatus = paymentAllowsExecution(item.payment_status) ? "payment_confirmed" : "scope_confirmed";
      setQueueStatus(intakeId, stableStatus);
      await updateLifecycleViaApi(
        intakeId,
        {
          lifecycle_status: stableStatus,
          decision_snapshot: buildSnapshotForPersist(intakeId, data),
          timeline_event: {
            type: mode === "degraded" ? "decision_degraded" : "decision_ok",
            detail: `Recommended: ${recommendation} (${confidence}) via ${engine}.`,
          },
          notify_customer: false,
        },
        { card: activeCard, successMessage: "" }
      );
    }
    activeCard = getRenderedCardByIntakeId(intakeId) || activeCard || card;
    setResult(
      activeCard,
      reviewState.required
        ? `Run complete (${mode} • ${engine})\nRecommended: ${recommendation}\nConfidence: ${confidence}\nNeeds operator quality confirmation before PDF delivery.`
        : `Run complete (${mode} • ${engine})\nRecommended: ${recommendation}\nConfidence: ${confidence}`,
      tone
    );
  }

  function buildReportPayload(item, decisionRun, draft = {}) {
    const scorecard = Array.isArray(decisionRun?.scorecard) ? decisionRun.scorecard.slice(0, 6) : [];
    const mappedOptions = scorecard.map((row, idx) => ({
      id: `option_${idx + 1}`,
      label: String.fromCharCode(65 + idx),
      summary: text(row.option, `Option ${idx + 1}`),
      expectedImpact: text(row.impact, "Projected KPI impact"),
      confidence: confidenceLabel(row.confidence),
      risk: text(row.risk, "Medium"),
    }));

    if (mappedOptions.length < 2) {
      inferOptionsFromNotes(item.notes, item.decision_type)
        .slice(0, 3)
        .forEach((option, idx) => {
          mappedOptions.push({
            id: `option_${idx + 1}`,
            label: String.fromCharCode(65 + idx),
            summary: text(option, `Option ${idx + 1}`),
            expectedImpact: idx === 0 ? "Projected KPI impact" : "Lower projected KPI impact",
            confidence: `${72 - idx * 8}%`,
            risk: idx === 0 ? "Low" : "Medium",
          });
        });
    }

    const recommendedName = text(decisionRun?.decision?.recommended_option, mappedOptions[0]?.summary);
    const recommendedIndex = Math.max(0, mappedOptions.findIndex((option) => option.summary === recommendedName));
    const winner = mappedOptions[recommendedIndex] || mappedOptions[0];
    const parsedNotes = parseIntakeContextFromNotes(item.notes);
    const context = parsedNotes.context && typeof parsedNotes.context === "object" ? parsedNotes.context : {};
    const companyData = parseCompanyDataFromContext(context);
    const confidencePct = confidencePercent(decisionRun?.decision?.confidence);
    const confidenceDrivers = Array.isArray(decisionRun?.next_actions)
      ? decisionRun.next_actions.slice(0, 3).map((entry) => asString(entry)).filter(Boolean)
      : [];
    const winnerImpactUsd = parseUsdLike(winner?.expectedImpact, 0);
    const runnerUp = mappedOptions.find((option) => option.id !== winner?.id) || mappedOptions[1] || null;
    const runnerUpImpactUsd = parseUsdLike(runnerUp?.expectedImpact, 0);
    const whyAlternativesLose = mappedOptions
      .filter((option) => option.id !== winner.id)
      .slice(0, 3)
      .map((option) => {
        const optionImpact = parseUsdLike(option.expectedImpact, 0);
        if (/high/i.test(option.risk) && /overage|automatic/i.test(option.summary)) {
          return `${option.label}) ${option.summary}: high churn/invoice-shock risk despite upside (${signedUsd(optionImpact)}).`;
        }
        if (/burst|manual|pack/i.test(option.summary)) {
          return `${option.label}) ${option.summary}: safer billing profile but lower upside than selected path (${signedUsd(optionImpact)}).`;
        }
        return `${option.label}) ${option.summary}: lower combined score and weaker expected KPI movement (${signedUsd(optionImpact)}, ${option.risk} risk).`;
      });
    const uncertaintyDrivers = [
      "Adoption rate for the selected policy can deviate by cohort.",
      "Customer sensitivity to billing alerts/spend caps may shift churn behavior.",
      "Support ticket volume at usage limits can compress expected upside.",
    ];
    if (!companyData.length) {
      uncertaintyDrivers.push("Internal churn/MRR/usage data was not provided in the request, increasing calibration uncertainty.");
    }
    const strategicImportance = Math.abs(winnerImpactUsd) >= 7000 ? "Very high" : Math.abs(winnerImpactUsd) >= 3500 ? "High" : "Medium";
    const decisionStakes = {
      revenueImpactRange: `${signedUsd(Math.round(winnerImpactUsd * 0.45))} to ${signedUsd(
        Math.round(Math.max(winnerImpactUsd, winnerImpactUsd * 1.55))
      )} over 45 days`,
      customerRisk: /high/i.test(winner?.risk) ? "High" : /low/i.test(winner?.risk) ? "Low" : "Moderate",
      strategicImportance,
    };
    const decisionConfidence = {
      percent: Number.isFinite(confidencePct) ? Math.round(confidencePct) : 0,
      label: confidenceBandLabel(confidencePct),
      drivers: confidenceDrivers.length
        ? confidenceDrivers
        : [
            "Decision spread and guardrail checks from runtime evaluation.",
            "Evidence-backed tradeoffs from selected and alternative options.",
          ],
    };
    const outcomeTracking = {
      status: "Pending Day-45 readout",
      owner: text(draft.owner, "PM / Product Ops owner"),
      dueDate: asString(item.target_date),
      metric: asString(context.kpi_metric || context.kpi_target || "Primary KPI"),
      note: "Record measured KPI outcome and forecast calibration error at readout.",
    };
    const companySpecificContext = [
      `Company: ${asString(item.company)}`,
      asString(context.kpi_metric) ? `KPI metric: ${asString(context.kpi_metric)}` : "",
      asString(context.kpi_baseline) ? `KPI baseline: ${asString(context.kpi_baseline)}` : "",
      asString(context.kpi_target) ? `KPI target: ${asString(context.kpi_target)}` : "",
      ...companyData.slice(0, 3).map((line, idx) => `Internal data ${idx + 1}: ${line}`),
    ].filter(Boolean);

    return {
      intakeId: item.intake_id,
      company: item.company,
      owner: text(draft.owner, "PM / Product Ops owner"),
      kpiBriefCount: item.kpi_brief_count || 1,
      decisionQuestion: text(draft.question, parsedNotes.question || item.notes),
      recommendedCall: `Ship ${winner.summary}.`,
      confidence: confidenceLabel(decisionRun?.decision?.confidence),
      expectedImpact: winner.expectedImpact,
      riskChecks: text(decisionRun?.tradeoffs?.[0], "Risk checks and guardrails reviewed for this brief."),
      runtimeProvider: decisionRun?.engine === "decide" ? "decidefyi" : "fallback",
      requestId: asString(decisionRun?.meta?.upstream_request_id || decisionRun?.meta?.request_id || item.intake_id),
      options: mappedOptions,
      recommendedOptionId: winner.id,
      whyChosen: Array.isArray(decisionRun?.tradeoffs) ? decisionRun.tradeoffs.slice(0, 3) : [],
      confidenceDrivers,
      whyAlternativesLose,
      uncertaintyDrivers,
      decisionStakes,
      decisionConfidence,
      outcomeTracking,
      companySpecificContext,
    };
  }

  function parseFileNameFromDisposition(value, fallback = "krafthaus-decision-report.pdf") {
    const raw = asString(value);
    const match = raw.match(/filename="?([^"]+)"?/i);
    return match ? asString(match[1]) : fallback;
  }

  function triggerDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function generatePdfForCard(card, options = {}) {
    const intakeId = asString(card.dataset.intakeId);
    const item = findItem(intakeId);
    if (!item) return;

    const decisionRun = state.runByIntakeId[intakeId];
    if (!decisionRun || !decisionRun.ok) {
      if (!options.silent) setResult(card, "Generate PDF blocked: run decision first.", "fail");
      return { ok: false, error: "run_missing" };
    }

    const reviewState = qualityReviewState(decisionRun, intakeId);
    if (reviewState.required) {
      if (!options.silent) {
        setResult(card, `Generate PDF blocked: quality review required (${reviewState.reason}).`, "warn");
      }
      return { ok: false, error: "quality_review_required" };
    }

    const reportPayload = buildReportPayload(item, decisionRun, getDraft(intakeId));
    if (!options.silent) setResult(card, "Generating PDF...", "");

    let response;
    try {
      response = await fetch("/api/memo-pdf", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify(reportPayload),
      });
    } catch (err) {
      await appendTimelineEvent(intakeId, "decision_failed", `PDF error: ${asString(err?.message) || "network error"}`, {
        card,
        render: false,
      });
      if (!options.silent) setResult(card, `PDF generation failed: ${asString(err?.message) || "network error"}`, "fail");
      return { ok: false, error: "network_error" };
    }

    if (!response.ok) {
      const message = await response.text().catch(() => "");
      await appendTimelineEvent(intakeId, "decision_failed", `PDF error: ${asString(message) || `HTTP ${response.status}`}`, {
        card,
        render: false,
      });
      if (!options.silent) setResult(card, `PDF generation failed: ${asString(message) || `HTTP ${response.status}`}`, "fail");
      return { ok: false, error: "pdf_http_error" };
    }

    const blob = await response.blob();
    const fileName = parseFileNameFromDisposition(response.headers.get("content-disposition"), `${intakeId}.pdf`);
    triggerDownload(blob, fileName);
    await appendTimelineEvent(intakeId, "pdf_generated", fileName, { card, render: false });
    if (!options.silent) setResult(card, `PDF ready: ${fileName}\nDelivered locally for operator review.`, "ok");
    return { ok: true, fileName };
  }

  async function generatePersistedPdfForCard(card, options = {}) {
    const intakeId = asString(card.dataset.intakeId);
    const item = findItem(intakeId);
    if (!item) return { ok: false, error: "missing_item" };

    const decisionRun = state.runByIntakeId[intakeId];
    if (!decisionRun || !decisionRun.ok) {
      if (!options.silent) setResult(card, "Persisted report blocked: run decision first.", "fail");
      return { ok: false, error: "run_missing" };
    }

    const reviewState = qualityReviewState(decisionRun, intakeId);
    if (reviewState.required) {
      if (!options.silent) setResult(card, `Persisted report blocked: quality review required (${reviewState.reason}).`, "warn");
      return { ok: false, error: "quality_review_required" };
    }

    const payload = {
      ...buildReportPayload(item, decisionRun, getDraft(intakeId)),
      format: "json",
      persist: true,
    };

    let response;
    let data;
    try {
      response = await fetch("/api/memo-pdf", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      data = await response.json();
    } catch (err) {
      if (!options.silent) setResult(card, `Persisted report failed: ${asString(err?.message) || "network error"}`, "fail");
      return { ok: false, error: "network_error" };
    }

    if (!response.ok || !data?.ok) {
      if (!options.silent) {
        setResult(card, `Persisted report failed: ${asString(data?.error) || `HTTP ${response.status}`}`, "fail");
      }
      return { ok: false, error: "persist_failed" };
    }

    const storage = data.storage && typeof data.storage === "object" ? data.storage : {};
    const reportUrl = asString(storage.signedUrl);
    const fileName = asString(data.fileName || payload.intakeId || "krafthaus-decision-report.pdf");
    if (!options.silent) {
      setResult(
        card,
        reportUrl
          ? `Persisted report ready: ${fileName}\nSigned URL generated for client delivery.`
          : `Report generated: ${fileName}\nStorage URL not configured, so delivery remains operator-managed.`,
        reportUrl ? "ok" : "warn"
      );
    }
    return { ok: true, fileName, reportUrl, warnings: Array.isArray(data.warnings) ? data.warnings : [] };
  }

  async function confirmScopeForCard(card) {
    const intakeId = asString(card.dataset.intakeId);
    const item = findItem(intakeId);
    if (!item) return;
    const paymentLink = asString(card.querySelector(".admin-payment-link")?.value);
    const update = await updateLifecycleViaApi(
      intakeId,
      {
        lifecycle_status: "scope_confirmed",
        payment_status: paymentAllowsExecution(item.payment_status) ? normalizePaymentStatus(item.payment_status) : "pending",
        payment_link: paymentLink || null,
        timeline_event: { type: "status_changed", detail: "Scope confirmed by operator." },
        notify_customer: true,
      },
      {
        card,
        pendingMessage: "Confirming scope and preparing payment handoff...",
        successMessage: "Scope confirmed. Client update email sent (if email config is active).",
      }
    );
    if (update.ok) {
      setBannerStatus(`Scope confirmed for ${intakeId}.`, "ok");
    }
  }

  async function markPaidForCard(card) {
    const intakeId = asString(card.dataset.intakeId);
    const item = findItem(intakeId);
    if (!item) return;
    const status = getQueueStatus(intakeId);
    const lifecycleStatus = status === "submitted" ? "payment_confirmed" : status === "scope_confirmed" ? "payment_confirmed" : status;
    const update = await updateLifecycleViaApi(
      intakeId,
      {
        payment_status: "paid",
        lifecycle_status: lifecycleStatus,
        timeline_event: { type: "status_changed", detail: "Payment confirmed by operator." },
        notify_customer: true,
      },
      {
        card,
        pendingMessage: "Marking payment confirmed...",
        successMessage: "Payment confirmed. Client update email sent (if email config is active).",
      }
    );
    if (update.ok) {
      setBannerStatus(`Payment marked paid for ${intakeId}.`, "ok");
    }
  }

  async function startExecutionForCard(card) {
    const intakeId = asString(card.dataset.intakeId);
    const item = findItem(intakeId);
    if (!item) return;
    if (!paymentAllowsExecution(item.payment_status)) {
      setResult(card, "Start execution blocked: payment must be paid, waived, or not required.", "warn");
      return;
    }
    const update = await updateLifecycleViaApi(
      intakeId,
      {
        lifecycle_status: "in_execution",
        timeline_event: { type: "status_changed", detail: "Execution started by operator." },
        notify_customer: false,
      },
      {
        card,
        pendingMessage: "Starting execution...",
        successMessage: "Execution started.",
      }
    );
    if (update.ok) {
      setBannerStatus(`Execution started for ${intakeId}.`, "ok");
    }
  }

  async function closeIntakeForCard(card) {
    const intakeId = asString(card.dataset.intakeId);
    const update = await updateLifecycleViaApi(
      intakeId,
      {
        lifecycle_status: "closed",
        timeline_event: { type: "status_changed", detail: "Intake closed by operator." },
        notify_customer: false,
      },
      {
        card,
        pendingMessage: "Closing request...",
        successMessage: "Intake closed.",
      }
    );
    if (update.ok) {
      setBannerStatus(`Request ${intakeId} closed.`, "ok");
    }
  }

  function buildClientEmailDraft(item, decisionRun) {
    const recommendation = text(decisionRun?.decision?.recommended_option, "Review recommended option in attached brief");
    const confidence = confidenceLabel(decisionRun?.decision?.confidence);
    const tradeoffs = Array.isArray(decisionRun?.tradeoffs) ? decisionRun.tradeoffs.slice(0, 3).filter(Boolean) : [];
    const nextActions = Array.isArray(decisionRun?.next_actions) ? decisionRun.next_actions.slice(0, 3).filter(Boolean) : [];
    const subject = `Krafthaus decision brief ready · ${text(item.company, "Your team")} · ${text(item.intake_id)}`;
    const bodyLines = [
      `Hi ${text(item.company, "team")},`,
      "",
      `Your Krafthaus decision brief is ready for decision ${text(item.intake_id)}.`,
      "",
      `Recommended call: ${recommendation}`,
      `Confidence: ${confidence}`,
      "",
      tradeoffs.length ? "Why this call:" : "",
      ...tradeoffs.map((row) => `- ${row}`),
      "",
      nextActions.length ? "Suggested next actions:" : "",
      ...nextActions.map((row) => `- ${row}`),
      "",
      "Attached deliverable:",
      "- Krafthaus Decision Report (PDF)",
      "",
      "Reply if you want us to run the next decision analysis in the same cycle.",
      "",
      "Best,",
      "Krafthaus",
    ].filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""));

    return `Subject: ${subject}\n\n${bodyLines.join("\n")}`;
  }

  async function copyClientEmailForCard(card, options = {}) {
    const intakeId = asString(card.dataset.intakeId);
    const item = findItem(intakeId);
    const decisionRun = state.runByIntakeId[intakeId];
    if (!item || !decisionRun || !decisionRun.ok) {
      if (!options.silent) setResult(card, "Copy email blocked: run decision first.", "warn");
      return { ok: false, error: "run_missing" };
    }
    const reviewState = qualityReviewState(decisionRun, intakeId);
    if (reviewState.required) {
      if (!options.silent) setResult(card, `Copy email blocked: quality review required (${reviewState.reason}).`, "warn");
      return { ok: false, error: "quality_review_required" };
    }

    const draft = buildClientEmailDraft(item, decisionRun);
    try {
      await navigator.clipboard.writeText(draft);
    } catch {
      if (!options.silent) setResult(card, "Clipboard copy failed in this browser context.", "fail");
      return { ok: false, error: "clipboard_failed" };
    }

    if (!options.skipTimelineSync) {
      await updateLifecycleViaApi(
        intakeId,
        {
          timeline_event: { type: "email_copied", detail: "Client-ready email draft copied to clipboard." },
          notify_customer: false,
        },
        {
          card,
          successMessage: options.silent ? "" : "Client email draft copied to clipboard.",
        }
      );
    } else if (!options.silent) {
      setResult(card, "Client email draft copied to clipboard.", "ok");
    }
    return { ok: true, draft };
  }

  async function seedShapingFields(card, item, intakeId) {
    const templateSelect = card.querySelector(".admin-template");
    if (!templateSelect) return;

    const targetTemplate = chooseTemplateKeyFromDecisionType(item.decision_type);
    templateSelect.value = targetTemplate;
    await applyTemplateToCard(card);

    const refreshedCard = getRenderedCardByIntakeId(intakeId);
    const targetCard = refreshedCard || card;

    const questionInput = targetCard.querySelector(".admin-question");
    if (questionInput && !asString(questionInput.value)) {
      const parsedNotes = parseIntakeContextFromNotes(item.notes);
      questionInput.value =
        asString(parsedNotes.question) || `Should we choose one ${asString(item.decision_type) || "KPI"} option this cycle?`;
      setDraftField(intakeId, "question", questionInput.value, { card: targetCard });
    }
    const ownerInput = targetCard.querySelector(".admin-owner");
    if (ownerInput && !asString(ownerInput.value)) {
      ownerInput.value = "PM / Product Ops owner";
      setDraftField(intakeId, "owner", ownerInput.value, { card: targetCard });
    }
    const constraintsArea = targetCard.querySelector(".admin-constraints");
    if (constraintsArea && !asString(constraintsArea.value)) {
      constraintsArea.value = defaultConstraints(item).join("\n");
      setDraftField(intakeId, "constraints", constraintsArea.value, { card: targetCard });
    }
    void appendTimelineEvent(intakeId, "shaping_seeded", `Template ${TEMPLATE_LIBRARY[targetTemplate].label} seeded for option shaping.`, {
      card: targetCard,
      render: false,
    });
    return targetCard;
  }

  async function runShapingFlowForCard(card) {
    const intakeId = asString(card.dataset.intakeId);
    const item = findItem(intakeId);
    if (!item) return;
    const targetCard = (await seedShapingFields(card, item, intakeId)) || card;
    setResult(targetCard, "Option-shaping seed applied. Running decision...", "");
    await runDecisionForCard(targetCard);
  }

  async function confirmQualityReviewForCard(card) {
    const intakeId = asString(card.dataset.intakeId);
    const item = findItem(intakeId);
    const decisionRun = state.runByIntakeId[intakeId];
    if (!decisionRun || !decisionRun.ok) {
      setResult(card, "Quality confirm blocked: run decision first.", "warn");
      return;
    }
    const reviewState = qualityReviewState(decisionRun, intakeId);
    if (!reviewState.required) {
      setResult(card, "Quality review is already satisfied for this run.", "ok");
      return;
    }
    setReviewConfirmed(intakeId, true, { card, persist: false });
    const nextStatus = paymentAllowsExecution(item?.payment_status) ? "payment_confirmed" : "needs_attention";
    setQueueStatus(intakeId, nextStatus);
    await updateLifecycleViaApi(
      intakeId,
      {
        lifecycle_status: nextStatus,
        decision_snapshot: buildSnapshotForPersist(intakeId, decisionRun),
        timeline_event: { type: "quality_confirmed", detail: "Operator confirmed degraded/low-confidence run." },
        notify_customer: false,
      },
      {
        card,
        successMessage: "Quality review confirmed.",
      }
    );
  }

  async function deliverForCard(card) {
    const intakeId = asString(card.dataset.intakeId);
    const item = findItem(intakeId);
    if (!item) return;
    const decisionRun = state.runByIntakeId[intakeId];
    if (!decisionRun || !decisionRun.ok) {
      setResult(card, "One-click delivery blocked: run decision first.", "warn");
      return;
    }
    const reviewState = qualityReviewState(decisionRun, intakeId);
    if (reviewState.required) {
      setResult(card, `One-click delivery blocked: quality review required (${reviewState.reason}).`, "warn");
      return;
    }
    if (!paymentAllowsExecution(item.payment_status)) {
      setResult(card, "One-click delivery blocked: confirm payment before delivery.", "warn");
      return;
    }

    setResult(card, "Running one-click delivery: persist report + status update + client notice...", "");
    const persisted = await generatePersistedPdfForCard(card, { silent: true });
    if (!persisted?.ok) {
      setResult(card, "One-click delivery failed while preparing report output.", "fail");
      return;
    }

    const lifecycleResult = await updateLifecycleViaApi(
      intakeId,
      {
        lifecycle_status: "delivered",
        report_pdf_url: persisted.reportUrl || null,
        report_pdf_filename: persisted.fileName || null,
        decision_snapshot: buildSnapshotForPersist(intakeId, decisionRun),
        timeline_event: {
          type: "delivery_macro",
          detail: persisted.reportUrl
            ? "One-click delivery complete: status moved to delivered with signed report URL."
            : "One-click delivery complete: status moved to delivered (report URL managed by operator).",
        },
        notify_customer: true,
      },
      {
        card,
        pendingMessage: "Finalizing delivery and sending client update...",
        successMessage: "Delivery complete. Status moved to Delivered and lifecycle email sent.",
      }
    );
    if (!lifecycleResult.ok) {
      return;
    }

    const refreshed = getRenderedCardByIntakeId(intakeId) || card;
    const emailResult = await copyClientEmailForCard(refreshed, {
      silent: true,
      skipTimelineSync: true,
    });
    if (!emailResult?.ok) {
      setResult(refreshed, "Delivery complete, but local copy of client email failed in this browser.", "warn");
      return;
    }

    const finalCard = getRenderedCardByIntakeId(intakeId) || refreshed;
    setResult(
      finalCard,
      persisted.reportUrl
        ? `One-click delivery complete.\nReport: ${persisted.fileName}\nClient lifecycle email sent.\nReport URL: ${persisted.reportUrl}\nClient email draft copied to clipboard.`
        : `One-click delivery complete.\nReport: ${persisted.fileName}\nClient lifecycle email sent.\nClient email draft copied to clipboard.`,
      "ok"
    );
  }

  async function copyDecisionJson(card) {
    const intakeId = asString(card.dataset.intakeId);
    const decisionRun = state.runByIntakeId[intakeId];
    if (!decisionRun) {
      setResult(card, "Nothing to copy yet: run decision first.", "warn");
      return;
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(decisionRun, null, 2));
      await appendTimelineEvent(intakeId, "json_copied", "Decision response copied for handoff.", {
        card,
        render: false,
      });
      setResult(card, "Decision JSON copied to clipboard.", "ok");
    } catch {
      setResult(card, "Clipboard copy failed in this browser context.", "fail");
    }
  }

  async function loadQueue() {
    if (!state.token) {
      setBannerStatus("Enter admin token before loading queue.", "warn");
      return;
    }

    setBannerStatus("Loading decision queue...", "");
    refreshBtn.disabled = true;

    let response;
    let data;
    try {
      response = await fetch("/api/admin-intakes?limit=60", {
        method: "GET",
        headers: authHeaders(),
      });
      data = await response.json();
    } catch (err) {
      setBannerStatus(`Queue request failed: ${asString(err?.message) || "network error"}`, "fail");
      refreshBtn.disabled = false;
      return;
    }

    if (!response.ok || !data?.ok) {
      setBannerStatus(`Queue request failed: ${asString(data?.error) || `HTTP ${response.status}`}`, "fail");
      refreshBtn.disabled = false;
      return;
    }

    const remoteItems = Array.isArray(data.items) ? data.items : [];
    const localItems = state.items.filter((item) => isLocalOnlyItem(item));
    state.items = [...localItems, ...remoteItems];
    initializeQueueState();
    renderQueue();
    setBannerStatus(
      `Connected. Loaded ${remoteItems.length} live request${remoteItems.length === 1 ? "" : "s"}${localItems.length ? ` + ${localItems.length} local test scenario${localItems.length === 1 ? "" : "s"}` : ""}.`,
      "ok"
    );
    refreshBtn.disabled = false;
  }

  queueEl.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const card = event.target.closest(".admin-item");
    if (!card) return;

    if (button.classList.contains("admin-apply-template")) {
      void applyTemplateToCard(card);
      return;
    }
    if (button.classList.contains("admin-next-step-btn")) {
      const action = asString(button.dataset.nextAction);
      if (action === "scope") void confirmScopeForCard(card);
      else if (action === "payment") void markPaidForCard(card);
      else if (action === "run") void runDecisionForCard(card);
      else if (action === "review") void confirmQualityReviewForCard(card);
      else if (action === "execution") void startExecutionForCard(card);
      else if (action === "deliver") void deliverForCard(card);
      else if (action === "pdf") void generatePdfForCard(card);
      return;
    }
    if (button.classList.contains("admin-run")) {
      void runDecisionForCard(card);
      return;
    }
    if (button.classList.contains("admin-shape-run")) {
      void runShapingFlowForCard(card);
      return;
    }
    if (button.classList.contains("admin-confirm-review")) {
      void confirmQualityReviewForCard(card);
      return;
    }
    if (button.classList.contains("admin-scope-confirm")) {
      void confirmScopeForCard(card);
      return;
    }
    if (button.classList.contains("admin-mark-paid")) {
      void markPaidForCard(card);
      return;
    }
    if (button.classList.contains("admin-start-execution")) {
      void startExecutionForCard(card);
      return;
    }
    if (button.classList.contains("admin-pdf")) {
      void generatePdfForCard(card);
      return;
    }
    if (button.classList.contains("admin-deliver")) {
      void deliverForCard(card);
      return;
    }
    if (button.classList.contains("admin-close-intake")) {
      void closeIntakeForCard(card);
      return;
    }
    if (button.classList.contains("admin-remove-local")) {
      removeLocalScenario(asString(card.dataset.intakeId));
      return;
    }
    if (button.classList.contains("admin-copy")) {
      void copyDecisionJson(card);
      return;
    }
    if (button.classList.contains("admin-client-email")) {
      void copyClientEmailForCard(card);
    }
  });

  queueEl.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const card = target.closest(".admin-item");
    if (!card) return;
    const intakeId = asString(card.dataset.intakeId);
    if (!intakeId) return;

    if (target.classList.contains("admin-queue-status")) {
      const nextStatus = normalizeStatus(target.value);
      updateLifecycleViaApi(
        intakeId,
        {
          lifecycle_status: nextStatus,
          timeline_event: {
            type: "status_changed",
            detail: `Operator marked lifecycle status as ${STATUS_LABELS[nextStatus]}.`,
          },
          notify_customer: false,
        },
        {
          card,
          pendingMessage: "Updating lifecycle status...",
          successMessage: `Lifecycle status set to ${STATUS_LABELS[nextStatus]}.`,
        }
      );
      return;
    }

    if (target.classList.contains("admin-payment-status")) {
      const nextPayment = normalizePaymentStatus(target.value);
      updateLifecycleViaApi(
        intakeId,
        {
          payment_status: nextPayment,
          timeline_event: {
            type: "status_changed",
            detail: `Payment status set to ${PAYMENT_LABELS[nextPayment]}.`,
          },
          notify_customer: false,
        },
        {
          card,
          pendingMessage: "Updating payment status...",
          successMessage: `Payment status set to ${PAYMENT_LABELS[nextPayment]}.`,
        }
      );
      return;
    }

    if (target.classList.contains("admin-payment-link")) {
      const paymentLink = asString(target.value);
      updateLifecycleViaApi(
        intakeId,
        {
          payment_link: paymentLink || null,
          timeline_event: {
            type: "status_changed",
            detail: paymentLink ? "Payment link updated." : "Payment link cleared.",
          },
          notify_customer: false,
        },
        {
          card,
          pendingMessage: "Saving payment link...",
          successMessage: paymentLink ? "Payment link saved." : "Payment link cleared.",
        }
      );
      return;
    }

    if (target.classList.contains("admin-template")) {
      setDraftField(intakeId, "template", asString(target.value || "auto"), { card });
    }
  });

  queueEl.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const card = target.closest(".admin-item");
    if (!card) return;
    const intakeId = asString(card.dataset.intakeId);
    if (!intakeId) return;

    if (target.classList.contains("admin-goal")) {
      setDraftField(intakeId, "goal", target.value, { card });
      return;
    }
    if (target.classList.contains("admin-question")) {
      setDraftField(intakeId, "question", target.value, { card });
      return;
    }
    if (target.classList.contains("admin-owner")) {
      setDraftField(intakeId, "owner", target.value, { card });
      return;
    }
    if (target.classList.contains("admin-constraints")) {
      setDraftField(intakeId, "constraints", target.value, { card });
      return;
    }
    if (target.classList.contains("admin-options")) {
      setDraftField(intakeId, "options", target.value, { card });
    }
  });

  filterRowEl.addEventListener("click", (event) => {
    const button = event.target.closest(".admin-filter");
    if (!button) return;
    const nextFilter = asString(button.dataset.filter || "all");
    state.filter = nextFilter;
    renderQueue();
  });

  searchInput.addEventListener("input", () => {
    state.searchTerm = asString(searchInput.value || "");
    renderQueue();
  });

  addScenarioBtn.addEventListener("click", () => {
    const templateKey = asString(scenarioTemplateSelect.value || "pricing_anchor");
    addLocalScenario(templateKey);
  });

  creditLookupBtn.addEventListener("click", () => {
    void lookupCreditWallet();
  });

  creditApplyBtn.addEventListener("click", () => {
    void applyCreditAdjustment();
  });

  generateLiveCaseBtn.addEventListener("click", () => {
    void generateLiveCaseFromAdmin({ dryRun: false });
  });

  generateLiveCaseDryBtn.addEventListener("click", () => {
    void generateLiveCaseFromAdmin({ dryRun: true });
  });

  connectBtn.addEventListener("click", () => {
    const token = asString(tokenInput.value);
    if (!token) {
      setBannerStatus("Enter admin token to continue.", "warn");
      return;
    }
    state.token = token;
    try {
      window.sessionStorage.setItem(STORAGE_KEY, token);
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors and keep token only in memory.
    }
    loadQueue();
  });

  refreshBtn.addEventListener("click", () => {
    loadQueue();
  });

  tokenInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      connectBtn.click();
    }
  });

  [creditUserIdInput, creditEmailInput, creditAmountInput, creditReasonInput].forEach((input) => {
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      if (input === creditAmountInput || input === creditReasonInput) {
        creditApplyBtn.click();
        return;
      }
      creditLookupBtn.click();
    });
  });

  setLiveCaseLinks({});

  let saved = "";
  try {
    saved = asString(window.sessionStorage.getItem(STORAGE_KEY));
    if (!saved) {
      saved = asString(window.localStorage.getItem(STORAGE_KEY));
      if (saved) {
        window.sessionStorage.setItem(STORAGE_KEY, saved);
        window.localStorage.removeItem(STORAGE_KEY);
      }
    }
  } catch {
    saved = "";
  }
  if (saved) {
    tokenInput.value = saved;
    state.token = saved;
    loadQueue();
  } else {
    renderQueue();
  }
})();
