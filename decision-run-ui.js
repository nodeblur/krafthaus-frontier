(function initKrafthausDecisionRunUi(global) {
  function createDecisionRunController(options = {}) {
    const endpoint = options.endpoint || "/api/pilot-intake";
    const confirmEndpoint = options.confirmEndpoint || "/api/pilot-packet-confirm";
    const asString = typeof options.asString === "function" ? options.asString : (value) => String(value || "").trim();
    const formatDateYmd = typeof options.formatDateYmd === "function" ? options.formatDateYmd : () => "-";
    const truncateText = typeof options.truncateText === "function" ? options.truncateText : (value) => String(value || "");
    const formatReplyByDate =
      typeof options.formatReplyByDate === "function" ? options.formatReplyByDate : () => "60m ETA";
    const formatOptionReadiness =
      typeof options.formatOptionReadiness === "function" ? options.formatOptionReadiness : (value) => asString(value) || "-";
    const setStatus = typeof options.setStatus === "function" ? options.setStatus : () => {};
    const trackEvent = typeof options.trackEvent === "function" ? options.trackEvent : () => {};
    const fetchIntake = typeof options.fetchIntake === "function" ? options.fetchIntake : fetch;
    const onValidationError = typeof options.onValidationError === "function" ? options.onValidationError : () => {};
    const onResetView = typeof options.onResetView === "function" ? options.onResetView : () => {};
    const CONTEXT_START = "[KRAFTHAUS_CONTEXT_V1]";
    const CONTEXT_END = "[/KRAFTHAUS_CONTEXT_V1]";
    const MAX_CONTEXT_TEXT_LEN = 220;
    const MAX_COMPANY_DATA_TEXT_LEN = 420;
    const MAX_COMPANY_DATA_POINT_LEN = 160;
    const MAX_COMPANY_DATA_POINT_COUNT = 8;
    const MAX_NOTES_PAYLOAD_LEN = 2000;
    const MIN_KPI_BASELINE_LEN = 2;
    const MIN_KPI_TARGET_LEN = 3;
    const MAX_KPI_TARGET_LEN = 120;
    const MAX_CONTEXT_FILE_COUNT = 8;
    const MAX_CONTEXT_FILE_BYTES = 12 * 1024 * 1024;
    const MAX_ATTACHMENT_REVIEW_ITEMS = 8;
    const PENDING_WORKSPACE_RUNS_STORAGE_KEY = "krafthaus.pendingWorkspaceRuns.v1";
    const PENDING_WORKSPACE_RUN_TTL_MS = 6 * 60 * 60 * 1000;
    const emailPattern = /^\S+@\S+\.\S+$/;
    const allowedReadiness = new Set(["ready", "partial", "needs_shaping"]);
    const freeEmailDomains = new Set([
      "gmail.com",
      "googlemail.com",
      "outlook.com",
      "hotmail.com",
      "live.com",
      "icloud.com",
      "me.com",
      "yahoo.com",
      "aol.com",
      "proton.me",
      "protonmail.com",
      "pm.me",
    ]);
    const fieldIds = [
      "decision-company",
      "decision-email",
      "decision-kpi-count",
      "decision-option-readiness",
      "decision-kpi-metric",
      "decision-kpi-baseline",
      "decision-kpi-target",
      "decision-notes",
      "decision-options",
      "decision-constraint",
      "decision-friction",
      "decision-company-data",
    ];
    let reviewState = null;
    let attachmentState = [];
    let attachmentSeq = 0;

    function asObject(value) {
      return value && typeof value === "object" && !Array.isArray(value) ? value : null;
    }

    function getFieldNode(id) {
      return document.getElementById(id);
    }

    function getDecisionSurfaceNodes() {
      return {
        layout: document.getElementById("decision-intake-layout"),
        form: document.getElementById("decision-form"),
        review: document.getElementById("decision-review"),
        thankYou: document.getElementById("decision-thankyou"),
        resumeLoading: document.getElementById("decision-resume-loading"),
        statusLoading: document.getElementById("decision-status-loading"),
        workspaceStatus: document.getElementById("decision-workspace-status"),
      };
    }

    function getFieldErrorNode(id) {
      return document.getElementById(`${id}-error`);
    }

    function clearFieldError(id) {
      const field = getFieldNode(id);
      const error = getFieldErrorNode(id);
      if (field) field.removeAttribute("aria-invalid");
      if (error) {
        error.textContent = "";
        error.hidden = true;
      }
    }

    function setFieldError(id, message) {
      const field = getFieldNode(id);
      const error = getFieldErrorNode(id);
      if (field) field.setAttribute("aria-invalid", "true");
      if (error) {
        error.textContent = message;
        error.hidden = false;
      }
    }

    function clearAllFieldErrors() {
      fieldIds.forEach((id) => clearFieldError(id));
    }

    function focusFirstInvalidField() {
      const firstInvalid = fieldIds.find((id) => getFieldNode(id)?.getAttribute("aria-invalid") === "true");
      if (!firstInvalid) return;
      const field = getFieldNode(firstInvalid);
      if (field && typeof field.focus === "function") {
        field.focus();
      }
    }

    function parseOptionsLines(value) {
      const unique = [];
      asString(value)
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .forEach((line) => {
          const normalized = line.replace(/^(?:option\s*)?([a-f])[\)\:\.\-]\s*/i, "").trim();
          if (!normalized) return;
          if (!unique.some((entry) => entry.toLowerCase() === normalized.toLowerCase())) {
            unique.push(normalized);
          }
        });
      return unique;
    }

    function parseCompanyDataLines(value) {
      return asString(value)
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, MAX_COMPANY_DATA_POINT_COUNT);
    }

    function capText(value, maxLen = MAX_CONTEXT_TEXT_LEN) {
      return asString(value).slice(0, maxLen);
    }

    function uniqueTextLines(values = [], maxCount = MAX_COMPANY_DATA_POINT_COUNT, maxLen = MAX_COMPANY_DATA_POINT_LEN) {
      const seen = new Set();
      const result = [];
      (Array.isArray(values) ? values : []).forEach((entry) => {
        const normalized = capText(entry, maxLen);
        const key = normalized.toLowerCase();
        if (!normalized || seen.has(key) || result.length >= maxCount) return;
        seen.add(key);
        result.push(normalized);
      });
      return result;
    }

    function getClerkUser() {
      if (typeof window === "undefined" || !window.Clerk) return null;
      return window.Clerk.user || window.Clerk.session?.user || window.Clerk.client?.user || null;
    }

    function getAuthState() {
      return asObject(window.__KRAFTHAUS_AUTH_STATE__) || null;
    }

    function getUserEmail(user) {
      return (
        asString(user?.primaryEmailAddress?.emailAddress) ||
        asString(user?.emailAddresses?.[0]?.emailAddress) ||
        asString(user?.primaryEmailAddress?.email_address) ||
        ""
      );
    }

    function readUserMetadataValue(user, keys = []) {
      const metadataSources = [
        asObject(user?.publicMetadata || user?.public_metadata),
        asObject(user?.privateMetadata || user?.private_metadata),
        asObject(user?.unsafeMetadata || user?.unsafe_metadata),
      ].filter(Boolean);

      for (const metadata of metadataSources) {
        const scoped = asObject(metadata?.krafthaus);
        for (const key of keys) {
          const direct = asString(metadata?.[key]);
          if (direct) return direct;
          const nested = asString(scoped?.[key]);
          if (nested) return nested;
        }
      }

      return "";
    }

    function titleizeTokenString(value) {
      const parts = asString(value)
        .replace(/[_\.]+/g, " ")
        .split(/[^a-z0-9]+/i)
        .map((part) => part.trim())
        .filter(Boolean);
      if (!parts.length) return "";
      return parts
        .slice(0, 4)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ");
    }

    function isFreeEmailDomain(domain) {
      return freeEmailDomains.has(asString(domain).toLowerCase());
    }

    function deriveWorkspaceCompanyLabel(user, authState, email) {
      const metadataCompany = readUserMetadataValue(user, [
        "company",
        "company_name",
        "companyName",
        "organization",
        "organization_name",
        "organizationName",
        "team",
        "team_name",
        "teamName",
        "workspace",
        "workspace_name",
        "workspaceName",
      ]);
      if (metadataCompany) return metadataCompany;

      const userLabel = asString(authState?.userLabel);
      if (userLabel && !/@/.test(userLabel) && userLabel.toLowerCase() !== "signed in") {
        return titleizeTokenString(userLabel) || userLabel;
      }

      const normalizedEmail = asString(email).toLowerCase();
      if (normalizedEmail && normalizedEmail.includes("@")) {
        const [localPart, domainPart] = normalizedEmail.split("@");
        const domainRoot = asString(domainPart).split(".")[0];
        if (domainRoot && !isFreeEmailDomain(domainPart)) {
          return titleizeTokenString(domainRoot);
        }
        if (localPart) {
          return titleizeTokenString(localPart);
        }
      }

      const firstName = asString(user?.firstName || user?.first_name);
      if (firstName) {
        return titleizeTokenString(firstName);
      }

      return "Workspace";
    }

    function updateWorkspaceNote(authState = getAuthState(), user = getClerkUser()) {
      const companyField = getFieldNode("decision-company");
      const emailField = getFieldNode("decision-email");
      const signedIn = Boolean(authState?.signedIn);
      const fallbackEmail = getUserEmail(user);
      const email = asString(emailField?.value) || (signedIn ? fallbackEmail : "");
      const note = document.getElementById("decision-workspace-note");
      if (!note) return;
      if (email) {
        note.textContent = email;
        return;
      }
      note.textContent = signedIn ? "Your workspace" : "Add delivery email";
    }

    function updateWorkspaceOverrideUi(authState = getAuthState(), user = getClerkUser()) {
      const companyLabel = document.getElementById("decision-company-label");
      const emailLabel = document.getElementById("decision-email-label");
      const companyField = getFieldNode("decision-company");
      const emailField = getFieldNode("decision-email");
      const signedIn = Boolean(authState?.signedIn);
      const fallbackEmail = getUserEmail(user);
      const fallbackCompany = deriveWorkspaceCompanyLabel(user, authState, fallbackEmail);

      if (companyLabel) {
        companyLabel.textContent = "Team label (optional)";
      }
      if (emailLabel) {
        emailLabel.textContent = "Email";
      }
      if (companyField && signedIn && !asString(companyField.placeholder)) {
        companyField.placeholder = fallbackCompany || "Optional: Acme Growth";
      }
      if (emailField && signedIn && fallbackEmail) {
        emailField.placeholder = fallbackEmail;
      }
    }

    function applyWorkspaceDefaults({ force = false } = {}) {
      const authState = getAuthState();
      const user = getClerkUser();
      const companyField = getFieldNode("decision-company");
      const emailField = getFieldNode("decision-email");
      const email = getUserEmail(user);
      const company = deriveWorkspaceCompanyLabel(user, authState, email);

      if (authState?.signedIn) {
        if (companyField && asString(companyField.value) === asString(company)) {
          companyField.value = "";
        }
        if (emailField && asString(emailField.value).toLowerCase() === asString(email).toLowerCase()) {
          emailField.value = "";
        }
      } else {
        if (companyField && force) {
          companyField.value = "";
        }
        if (emailField && force) {
          emailField.value = "";
        }
      }

      updateWorkspaceNote(authState, user);
      updateWorkspaceOverrideUi(authState, user);
    }

    function getDefaultStatusMessage() {
      const statusNode = document.getElementById("decision-status");
      return (
        asString(statusNode?.dataset?.defaultMessage) ||
        "Question + KPI + one non-negotiable is enough to preview your packet."
      );
    }

    function initInfoToggles() {
      Array.from(document.querySelectorAll("[data-info-toggle]")).forEach((button) => {
        const targetId = asString(button.getAttribute("data-info-toggle"));
        const target = targetId ? document.getElementById(targetId) : null;
        if (!target || button.dataset.infoToggleBound === "1") return;
        button.dataset.infoToggleBound = "1";
        button.setAttribute("aria-controls", targetId);
        button.setAttribute("aria-expanded", target.hidden ? "false" : "true");
        button.classList.toggle("is-open", !target.hidden);
        button.addEventListener("click", () => {
          const isExpanded = button.getAttribute("aria-expanded") === "true";
          target.hidden = isExpanded;
          button.setAttribute("aria-expanded", isExpanded ? "false" : "true");
          button.classList.toggle("is-open", !isExpanded);
        });
      });
    }

    function initDestinationControls() {
      const destinationFields = document.getElementById("decision-destination-fields");
      const openButton = document.getElementById("decision-open-advanced");
      const companyField = getFieldNode("decision-company");
      const emailField = getFieldNode("decision-email");

      if (openButton && destinationFields && openButton.dataset.destinationBound !== "1") {
        openButton.dataset.destinationBound = "1";
        openButton.setAttribute("aria-expanded", destinationFields.hidden ? "false" : "true");
        openButton.addEventListener("click", () => {
          const willOpen = destinationFields.hidden;
          destinationFields.hidden = !willOpen;
          openButton.setAttribute("aria-expanded", willOpen ? "true" : "false");
          if (willOpen) {
            const targetField = emailField || companyField;
            if (targetField && typeof targetField.focus === "function") {
              targetField.focus({ preventScroll: true });
            }
          }
        });
      }

      [companyField, emailField].forEach((field) => {
        if (!field || field.dataset.destinationBound === "1") return;
        field.dataset.destinationBound = "1";
        ["input", "change"].forEach((eventName) => {
          field.addEventListener(eventName, () => {
            updateWorkspaceNote();
          });
        });
      });
    }

    function sanitizeSnippet(value) {
      return asString(value).replace(/\s+/g, " ").replace(/[^\x20-\x7E]+/g, " ").trim();
    }

    function parseTimestamp(value) {
      const ms = new Date(value).getTime();
      return Number.isFinite(ms) ? ms : 0;
    }

    function toWorkspaceDecisionTitle(question = "") {
      const clean = asString(question).replace(/\s+/g, " ").replace(/^should\s+we\s+/i, "").replace(/[?!.]+$/, "").trim();
      if (!clean) return "Decision request";
      return clean.length > 54 ? `${clean.slice(0, 51).trimEnd()}...` : clean;
    }

    function readPendingWorkspaceRuns() {
      if (typeof window === "undefined" || !window.localStorage) return [];
      try {
        const raw = window.localStorage.getItem(PENDING_WORKSPACE_RUNS_STORAGE_KEY);
        const parsed = JSON.parse(raw || "[]");
        const now = Date.now();
        return (Array.isArray(parsed) ? parsed : []).filter((entry) => {
          const item = entry && typeof entry === "object" ? entry : null;
          if (!item || !asString(item.id)) return false;
          const createdAtMs = parseTimestamp(item.createdAt);
          if (!createdAtMs) return false;
          return now - createdAtMs < PENDING_WORKSPACE_RUN_TTL_MS;
        });
      } catch {
        return [];
      }
    }

    function writePendingWorkspaceRuns(items = []) {
      if (typeof window === "undefined" || !window.localStorage) return;
      try {
        window.localStorage.setItem(PENDING_WORKSPACE_RUNS_STORAGE_KEY, JSON.stringify(items.slice(0, 6)));
      } catch {
        // Ignore storage failures.
      }
    }

    function persistPendingWorkspaceRun(packet = null, intakeId = "", statusValue = "run_ready", meta = {}) {
      const safeIntakeId = asString(intakeId);
      if (!safeIntakeId || typeof window === "undefined") return;

      const question = asString(packet?.core?.question);
      const createdAt = new Date().toISOString();
      const entry = {
        id: safeIntakeId,
        title: toWorkspaceDecisionTitle(question),
        createdAt,
        status: asString(statusValue) || "run_ready",
        executionStartedAt: asString(meta.executionStartedAt),
        deliveryEtaAt: asString(meta.deliveryEtaAt),
        pending_local: true,
        summary: "",
      };

      const nextItems = [entry, ...readPendingWorkspaceRuns().filter((item) => asString(item.id) !== safeIntakeId)];
      writePendingWorkspaceRuns(nextItems);

      window.dispatchEvent(
        new CustomEvent("krafthaus:decision-submitted", {
          detail: entry,
        })
      );
    }

    function inferAttachmentKind(file) {
      const name = asString(file?.name).toLowerCase();
      const type = asString(file?.type).toLowerCase();
      if (type.startsWith("image/")) return "image";
      if (type === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
      if (
        type.includes("spreadsheet") ||
        /(?:\.csv|\.tsv|\.xlsx|\.xls)$/i.test(name)
      ) {
        return "spreadsheet";
      }
      if (
        type.includes("presentation") ||
        /(?:\.ppt|\.pptx|\.key)$/i.test(name)
      ) {
        return "slides";
      }
      if (
        type.includes("wordprocessingml") ||
        type.includes("msword") ||
        /(?:\.doc|\.docx)$/i.test(name)
      ) {
        return "doc";
      }
      if (
        type.startsWith("text/") ||
        type.includes("json") ||
        type.includes("xml") ||
        type.includes("yaml") ||
        /\.(?:txt|md|csv|tsv|json|html|htm|xml|yml|yaml)$/i.test(name)
      ) {
        return "text";
      }
      return "file";
    }

    function isTextLikeFile(file) {
      return inferAttachmentKind(file) === "text";
    }

    function formatFileSize(bytes) {
      const size = Number(bytes);
      if (!Number.isFinite(size) || size <= 0) return "";
      if (size < 1024) return `${size} B`;
      if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
      return `${(size / (1024 * 1024)).toFixed(1)} MB`;
    }

    async function readAttachmentSnippet(file) {
      if (!file || !isTextLikeFile(file) || typeof file.text !== "function") return "";
      try {
        const raw = await file.text();
        return sanitizeSnippet(raw).slice(0, 120);
      } catch {
        return "";
      }
    }

    async function createAttachmentEntry(file) {
      const kind = inferAttachmentKind(file);
      const snippet = await readAttachmentSnippet(file);
      const readableSize = formatFileSize(file?.size);
      const baseName = asString(file?.name) || `attachment-${attachmentSeq + 1}`;
      const contextLine = snippet
        ? `${baseName}: ${snippet}`.slice(0, MAX_COMPANY_DATA_POINT_LEN)
        : `${baseName} attached${readableSize ? ` (${readableSize})` : ""}`.slice(0, MAX_COMPANY_DATA_POINT_LEN);
      attachmentSeq += 1;
      return {
        id: `att_local_${Date.now().toString(36)}_${attachmentSeq}`,
        name: baseName,
        kind,
        status: "attached",
        sizeBytes: Number(file?.size) || 0,
        readableSize,
        mimeType: asString(file?.type),
        contextLine,
      };
    }

    function serializeAttachmentMeta(entry = {}) {
      return {
        id: asString(entry.id),
        name: asString(entry.name),
        kind: asString(entry.kind) || "file",
        status: asString(entry.status) || "attached",
        mime_type: asString(entry.mimeType),
        size_bytes: Number(entry.sizeBytes) || 0,
      };
    }

    function hydrateStoredAttachments(entries = []) {
      attachmentState = (Array.isArray(entries) ? entries : [])
        .map((entry, index) => {
          const item = asObject(entry) || {};
          const readableSize = formatFileSize(item.sizeBytes || item.size_bytes);
          const name = asString(item.name) || `attachment-${index + 1}`;
          return {
            id: asString(item.id) || `att_resume_${index + 1}`,
            name,
            kind: asString(item.kind || item.type) || "file",
            status: asString(item.status) || "attached",
            sizeBytes: Number(item.sizeBytes || item.size_bytes) || 0,
            readableSize,
            mimeType: asString(item.mimeType || item.mime_type),
            contextLine: `${name} attached${readableSize ? ` (${readableSize})` : ""}`.slice(0, MAX_COMPANY_DATA_POINT_LEN),
          };
        })
        .slice(0, MAX_CONTEXT_FILE_COUNT);
      renderAttachmentList();
    }

    function renderAttachmentList() {
      const list = document.getElementById("decision-context-file-list");
      if (!list) return;
      list.innerHTML = "";
      if (!attachmentState.length) {
        list.hidden = true;
        return;
      }

      attachmentState.forEach((entry) => {
        const item = document.createElement("li");
        item.className = "decision-file-item";

        const copy = document.createElement("div");
        copy.className = "decision-file-meta";

        const title = document.createElement("strong");
        title.textContent = entry.name;
        copy.appendChild(title);

        const meta = document.createElement("span");
        const metaParts = [entry.kind, entry.readableSize].filter(Boolean);
        meta.textContent = metaParts.join(" · ");
        copy.appendChild(meta);

        if (entry.contextLine) {
          const hint = document.createElement("p");
          hint.textContent = entry.contextLine;
          copy.appendChild(hint);
        }

        const removeButton = document.createElement("button");
        removeButton.className = "decision-file-remove";
        removeButton.type = "button";
        removeButton.textContent = "Remove";
        removeButton.addEventListener("click", () => {
          attachmentState = attachmentState.filter((itemEntry) => itemEntry.id !== entry.id);
          renderAttachmentList();
          clearFieldError("decision-company-data");
        });

        item.appendChild(copy);
        item.appendChild(removeButton);
        list.appendChild(item);
      });

      list.hidden = false;
    }

    async function addContextFiles(fileList) {
      const statusNode = document.getElementById("decision-status");
      const existingKeys = new Set(attachmentState.map((entry) => `${entry.name}|${entry.sizeBytes}|${entry.mimeType}`));
      const nextFiles = Array.from(fileList || []);
      if (!nextFiles.length) return;

      const accepted = [];
      const rejected = [];
      for (const file of nextFiles) {
        const dedupeKey = `${asString(file?.name)}|${Number(file?.size) || 0}|${asString(file?.type)}`;
        if (existingKeys.has(dedupeKey)) {
          rejected.push(`${asString(file?.name) || "file"} already added`);
          continue;
        }
        if (attachmentState.length + accepted.length >= MAX_CONTEXT_FILE_COUNT) {
          rejected.push(`Keep supporting files to ${MAX_CONTEXT_FILE_COUNT} per run`);
          continue;
        }
        if ((Number(file?.size) || 0) > MAX_CONTEXT_FILE_BYTES) {
          rejected.push(`${asString(file?.name) || "file"} exceeds ${formatFileSize(MAX_CONTEXT_FILE_BYTES)}`);
          continue;
        }
        accepted.push(file);
        existingKeys.add(dedupeKey);
      }

      if (!accepted.length) {
        if (statusNode && rejected.length) {
          setStatus(statusNode, rejected[0], "error");
        }
        return;
      }

      const builtEntries = [];
      for (const file of accepted) {
        builtEntries.push(await createAttachmentEntry(file));
      }
      attachmentState = attachmentState.concat(builtEntries).slice(0, MAX_CONTEXT_FILE_COUNT);
      renderAttachmentList();
      clearFieldError("decision-company-data");

      if (statusNode) {
        const message = rejected.length
          ? `Added ${builtEntries.length} supporting file${builtEntries.length === 1 ? "" : "s"}. ${rejected[0]}.`
          : `Added ${builtEntries.length} supporting file${builtEntries.length === 1 ? "" : "s"} for packet context.`;
        setStatus(statusNode, message, rejected.length ? "warning" : "");
      }

      trackEvent("decision_context_files_added", {
        attachmentCount: attachmentState.length,
      });
    }

    function clearAttachments() {
      attachmentState = [];
      renderAttachmentList();
      const fileInput = document.getElementById("decision-context-files");
      if (fileInput) {
        fileInput.value = "";
      }
      const dropzone = document.getElementById("decision-upload-dropzone");
      if (dropzone) {
        dropzone.classList.remove("is-dragover");
      }
    }

    function buildDecisionFrictionLine(value) {
      const friction = capText(value, MAX_CONTEXT_TEXT_LEN);
      return friction ? `Why this is hard: ${friction}` : "";
    }

    function collectContextSources(companyData, friction) {
      const frictionText = capText(friction, MAX_CONTEXT_TEXT_LEN);
      const rawNotes = asString(companyData);
      const typedNotes = [frictionText ? `Why this is hard:\n${frictionText}` : "", rawNotes].filter(Boolean).join("\n\n");
      const typedLines = uniqueTextLines(
        [buildDecisionFrictionLine(frictionText), ...parseCompanyDataLines(rawNotes)],
        MAX_COMPANY_DATA_POINT_COUNT,
        MAX_COMPANY_DATA_POINT_LEN
      );
      const attachmentLines = attachmentState.map((entry) => entry.contextLine).filter(Boolean);
      return {
        frictionText,
        typedNotes,
        typedLines,
        attachmentLines,
        combinedLines: uniqueTextLines([...typedLines, ...attachmentLines], MAX_COMPANY_DATA_POINT_COUNT, MAX_COMPANY_DATA_POINT_LEN),
      };
    }

    function buildNotesPayload(question, context = {}) {
      let typedNotes = capText(context.typedNotes, MAX_COMPANY_DATA_TEXT_LEN);
      let attachmentLines = Array.isArray(context.attachmentLines) ? context.attachmentLines.slice(0, MAX_COMPANY_DATA_POINT_COUNT) : [];

      while (true) {
        const companyDataPoints = uniqueTextLines(
          [...(Array.isArray(context.typedLines) ? context.typedLines : []), ...attachmentLines],
          MAX_COMPANY_DATA_POINT_COUNT,
          MAX_COMPANY_DATA_POINT_LEN
        );
        const companyDataNotes = capText(typedNotes || companyDataPoints.join("\n"), MAX_COMPANY_DATA_TEXT_LEN);
        const encoded = encodeNotesWithContext(question, {
          kpiMetric: context.kpiMetric,
          kpiBaseline: context.kpiBaseline,
          kpiTarget: context.kpiTarget,
          optionReadiness: context.optionReadiness,
          options: context.options,
          constraint: context.constraint,
          companyDataPoints,
          companyDataNotes,
        });
        if (encoded.length <= MAX_NOTES_PAYLOAD_LEN) {
          return {
            encoded,
            companyDataPoints,
            companyDataNotes,
            overflow: false,
          };
        }
        if (attachmentLines.length) {
          attachmentLines = attachmentLines.slice(0, attachmentLines.length - 1);
          continue;
        }
        if (typedNotes.length > 240) {
          typedNotes = typedNotes.slice(0, Math.max(240, typedNotes.length - 80)).trim();
          continue;
        }
        return {
          encoded,
          companyDataPoints,
          companyDataNotes,
          overflow: true,
        };
      }
    }

    function encodeNotesWithContext(question, context = {}) {
      const questionText = asString(question);
      const companyDataPoints = Array.isArray(context.companyDataPoints)
        ? context.companyDataPoints
            .map((entry) => capText(entry, MAX_COMPANY_DATA_POINT_LEN))
            .filter(Boolean)
            .slice(0, MAX_COMPANY_DATA_POINT_COUNT)
        : [];
      const payload = {
        decision_question: questionText,
        kpi_metric: capText(context.kpiMetric),
        kpi_baseline: capText(context.kpiBaseline),
        kpi_target: capText(context.kpiTarget),
        option_readiness: asString(context.optionReadiness) || "needs_shaping",
        options: Array.isArray(context.options)
          ? context.options
              .map((option) => capText(option, 180))
              .filter(Boolean)
              .slice(0, 6)
          : [],
        constraint: capText(context.constraint, 280),
        company_data: companyDataPoints,
        internal_data_notes: capText(context.companyDataNotes, MAX_COMPANY_DATA_TEXT_LEN),
      };
      return `${questionText}\n\n${CONTEXT_START}\n${JSON.stringify(payload)}\n${CONTEXT_END}`;
    }

    function validateDecisionRun(values = {}) {
      const errors = {};
      const optionReadiness = asString(values.optionReadiness) || "needs_shaping";
      const parsedOptions = parseOptionsLines(values.options);
      const companyDataNotes = asString(values.companyDataNotes);
      const companyDataPoints = Array.isArray(values.companyDataPoints) ? values.companyDataPoints : [];
      const friction = capText(values.friction, MAX_CONTEXT_TEXT_LEN);

      if (!values.email || !emailPattern.test(values.email)) {
        errors["decision-email"] = "Enter a valid delivery email.";
      }

      const kpiCount = Number(values.kpiBriefCount);
      if (!Number.isInteger(kpiCount) || kpiCount < 1 || kpiCount > 25) {
        errors["decision-kpi-count"] = "Select decision brief count.";
      }

      if (!allowedReadiness.has(optionReadiness)) {
        errors["decision-option-readiness"] = "Choose option readiness so analysis can run correctly.";
      }

      if (!values.notes || values.notes.length < 16) {
        errors["decision-notes"] = "Add one clear decision question.";
      }

      if (!values.kpiMetric || values.kpiMetric.length < 3) {
        errors["decision-kpi-metric"] = "Name what this decision should improve.";
      }

      if (values.kpiBaseline && values.kpiBaseline.length < MIN_KPI_BASELINE_LEN) {
        errors["decision-kpi-baseline"] = "Add a slightly clearer baseline or leave it blank.";
      } else if (values.kpiBaseline.length > 120) {
        errors["decision-kpi-baseline"] = "Keep baseline value concise (under 120 chars).";
      }

      if (values.kpiTarget && values.kpiTarget.length < MIN_KPI_TARGET_LEN) {
        errors["decision-kpi-target"] = "Add a clearer success signal or leave it blank.";
      } else if (values.kpiTarget.length > MAX_KPI_TARGET_LEN) {
        errors["decision-kpi-target"] = "Keep target value concise (under 120 chars).";
      }

      if (!values.constraint || values.constraint.length < 8) {
        errors["decision-constraint"] = "Add one non-negotiable guardrail.";
      }

      if (asString(values.friction).length > MAX_CONTEXT_TEXT_LEN) {
        errors["decision-friction"] = "Keep this concise (under 220 chars).";
      } else if (friction && friction.length < 12) {
        errors["decision-friction"] = "Add a bit more detail or leave it blank.";
      }

      if (companyDataNotes.length > MAX_COMPANY_DATA_TEXT_LEN) {
        errors["decision-company-data"] = "Keep context notes concise (under 420 chars).";
      } else if (companyDataPoints.some((entry) => entry.length > MAX_COMPANY_DATA_POINT_LEN)) {
        errors["decision-company-data"] = "Keep each context line concise (under 160 chars).";
      }

      if (parsedOptions.length > 6) {
        errors["decision-options"] = "List at most 6 options.";
      } else if (optionReadiness === "ready" && parsedOptions.length < 2) {
        errors["decision-options"] = "List at least 2 options when the option set is ready.";
      }

      return errors;
    }

    function initInlineFieldValidation() {
      fieldIds.forEach((id) => {
        const field = getFieldNode(id);
        if (!field) return;
        const clear = () => {
          clearFieldError(id);
        };
        field.addEventListener("input", clear);
        field.addEventListener("change", clear);
      });
    }

    function initDecisionFormStartTracking() {
      const form = document.getElementById("decision-form");
      if (!form) return;

      const startFieldIds = [
        "decision-notes",
        "decision-kpi-metric",
        "decision-constraint",
        "decision-friction",
        "decision-company-data",
      ];
      let tracked = false;
      const trackStart = (source) => {
        if (tracked) return;
        tracked = true;
        trackEvent("decision_intake_form_start", {
          source,
        });
      };

      startFieldIds.forEach((id) => {
        const field = getFieldNode(id);
        if (!field) return;
        field.addEventListener("focus", () => trackStart("focus"), { once: true });
        field.addEventListener("input", () => trackStart("input"), { once: true });
        field.addEventListener("change", () => trackStart("change"), { once: true });
      });

      const uploadButton = document.getElementById("decision-context-upload-button");
      const dropzone = document.getElementById("decision-upload-dropzone");
      [uploadButton, dropzone].forEach((node) => {
        if (!node) return;
        node.addEventListener("click", () => trackStart("context_file"), { once: true });
      });

      Array.from(document.querySelectorAll("[data-option-readiness-control]")).forEach((node) => {
        node.addEventListener("click", () => trackStart("option_mode"), { once: true });
      });
    }

    function formatReviewStatus(value) {
      const raw = asString(value).replace(/_/g, " ");
      if (!raw) return "-";
      return raw.charAt(0).toUpperCase() + raw.slice(1);
    }

    function renderReviewList(node, items = [], emptyLabel) {
      if (!node) return;
      const values = Array.isArray(items) ? items.filter(Boolean) : [];
      node.innerHTML = "";
      node.classList.toggle("is-empty", values.length === 0);
      if (!values.length) {
        const item = document.createElement("li");
        item.textContent = emptyLabel;
        node.appendChild(item);
        return;
      }
      values.forEach((value) => {
        const item = document.createElement("li");
        item.textContent = asString(value);
        node.appendChild(item);
      });
    }

    function setNodeText(id, value) {
      const node = document.getElementById(id);
      if (!node) return;
      node.textContent = asString(value);
    }

    function formatCountLabel(count, singular, plural = `${singular}s`) {
      const value = Number.isFinite(Number(count)) ? Number(count) : 0;
      return `${value} ${value === 1 ? singular : plural}`;
    }

    function toLineText(values = [], accessor) {
      if (!Array.isArray(values)) return "";
      return values
        .map((entry) => {
          if (typeof accessor === "function") return asString(accessor(entry));
          return asString(entry);
        })
        .filter(Boolean)
        .join("\n");
    }

    function deriveDecisionOwner() {
      const authState = getAuthState();
      const user = getClerkUser();
      const userLabel = asString(authState?.userLabel);
      if (userLabel && userLabel.toLowerCase() !== "signed in") return userLabel;
      return asString(user?.firstName || user?.first_name || user?.fullName || user?.full_name);
    }

    function getReviewOwnerValue(packet = null) {
      const derived = deriveDecisionOwner();
      if (derived) return derived;
      return asString(packet?.owner) || asString(packet?.core?.execution?.owner) || "Assigned KPI owner";
    }

    function formatAttachmentReviewLabel(entry = {}) {
      const name = asString(entry.name) || "Attachment";
      const kind = asString(entry.kind);
      const status = asString(entry.status);
      const readableSize = asString(entry.readableSize);
      const parts = [kind, readableSize, status].filter(Boolean);
      return parts.length ? `${name} (${parts.join(" · ")})` : name;
    }

    function renderReviewOptionCards(options = []) {
      const list = document.getElementById("decision-review-option-list");
      const template = document.getElementById("decision-review-option-template");
      const hiddenField = document.getElementById("decision-review-options");
      if (!list || !template) return;

      const rows = Array.isArray(options) ? options.filter(Boolean).slice(0, 6) : [];
      list.innerHTML = "";
      if (hiddenField) {
        hiddenField.value = toLineText(rows, (entry) => entry?.summary);
      }

      rows.forEach((entry, idx) => {
        const fragment = template.content ? template.content.cloneNode(true) : null;
        if (!fragment) return;
        const card = fragment.querySelector(".decision-review-option-card");
        const labelNode = fragment.querySelector(".decision-review-option-label");
        const badgeNode = fragment.querySelector(".decision-review-option-badge");
        const captionNode = fragment.querySelector(".decision-review-option-caption");
        const inputNode = fragment.querySelector(".decision-review-option-input");
        const source = asString(entry?.source).toLowerCase();
        const isSuggested = source === "inferred";

        if (card) {
          card.classList.toggle("is-suggested", isSuggested);
          card.classList.toggle("is-provided", !isSuggested);
        }
        if (labelNode) {
          labelNode.textContent = `Option ${String.fromCharCode(65 + idx)}`;
        }
        if (badgeNode) {
          badgeNode.textContent = isSuggested ? "Drafted" : "Provided";
          badgeNode.classList.toggle("is-suggested", isSuggested);
        }
        if (captionNode) {
          captionNode.textContent = isSuggested
            ? "Krafthaus drafted this from your packet."
            : "This came directly from your intake.";
        }
        if (inputNode) {
          inputNode.value = asString(entry?.summary);
          inputNode.dataset.optionId = asString(entry?.id) || `option_${String.fromCharCode(97 + idx)}`;
          inputNode.dataset.optionLabel = asString(entry?.label) || String.fromCharCode(65 + idx);
          inputNode.dataset.optionSource = asString(entry?.source) || "user_provided";
        }
        list.appendChild(fragment);
      });
    }

    function formatFieldOriginNote(key, value) {
      const source = asString(value);
      if (!source) return "";
      if (source === "uploaded_doc") return "Supporting file attached as packet context.";
      if (key === "core.measurement.window" && source === "inferred") {
        return "Measurement window was inferred from the success target.";
      }
      if (/^core\.options\[\d+\]\.summary$/.test(key) && source === "inferred") {
        return "One comparison option was drafted from your question and evidence.";
      }
      if (key === "owner" && source !== "user_provided") {
        return "Decision owner was drafted from workspace or intake details.";
      }
      return `${key.replace(/\[\d+\]/g, "").replace(/^core\./, "").replace(/^module\.fields\./, "").replace(/\./g, " ")}: ${source}`;
    }

    function showDecisionRunForm() {
      const { layout, form, review, thankYou, resumeLoading, statusLoading, workspaceStatus } = getDecisionSurfaceNodes();
      if (layout) layout.hidden = false;
      if (form) form.hidden = false;
      if (review) review.hidden = true;
      if (thankYou) thankYou.hidden = true;
      if (resumeLoading) resumeLoading.hidden = true;
      if (statusLoading) statusLoading.hidden = true;
      if (workspaceStatus) workspaceStatus.hidden = true;
    }

    function populateReviewForm(packet, review) {
      const visibleCompanyNotes = Array.isArray(packet?.module?.fields?.notes)
        ? packet.module.fields.notes
        : [];
      const blockerCount = Array.isArray(review?.blockers) ? review.blockers.filter(Boolean).length : 0;
      const warningCount = Array.isArray(review?.warnings) ? review.warnings.filter(Boolean).length : 0;
      const optionCount = Array.isArray(packet?.core?.options) ? packet.core.options.filter(Boolean).length : 0;
      const ownerField = document.getElementById("decision-review-owner");
      if (ownerField) {
        ownerField.value = getReviewOwnerValue(packet);
      }
      document.getElementById("decision-review-question").value = asString(packet?.core?.question);
      document.getElementById("decision-review-kpi-metric").value = asString(packet?.core?.measurement?.metric_name);
      document.getElementById("decision-review-kpi-baseline").value = asString(packet?.core?.measurement?.baseline);
      document.getElementById("decision-review-kpi-target").value = asString(packet?.core?.measurement?.target);
      document.getElementById("decision-review-kpi-window").value = asString(packet?.core?.measurement?.window);
      renderReviewOptionCards(packet?.core?.options);
      document.getElementById("decision-review-constraints").value = toLineText(packet?.core?.constraints, (entry) => entry?.text);
      document.getElementById("decision-review-company-data").value = toLineText(visibleCompanyNotes);

      const blockersNode = document.getElementById("decision-review-blockers");
      const blockersCard = document.getElementById("decision-review-blockers-card");
      const warningsNode = document.getElementById("decision-review-warnings");
      const blockerFact = document.getElementById("decision-review-blocker-fact");
      renderReviewList(blockersNode, review?.blockers, "No blockers.");
      renderReviewList(warningsNode, review?.warnings, "Nothing extra.");
      if (blockersCard) blockersCard.hidden = blockerCount === 0;
      if (blockerFact) blockerFact.hidden = blockerCount === 0;

      setNodeText("decision-review-blocker-count", formatCountLabel(blockerCount, "item"));
      setNodeText("decision-review-warning-count", formatCountLabel(warningCount, "item"));
      setNodeText("decision-review-option-count", formatCountLabel(optionCount, "option"));

      const detailParts = [];
      if (
        asString(packet?.core?.measurement?.baseline) ||
        asString(packet?.core?.measurement?.target) ||
        asString(packet?.core?.measurement?.window)
      ) {
        detailParts.push("success framing");
      }
      if (visibleCompanyNotes.length) detailParts.push("notes");
      detailParts.push("IDs");
      setNodeText("decision-review-details-summary", detailParts.slice(0, 4).join(" · "));

      const reviewPanel = document.getElementById("decision-review");
      if (reviewPanel) {
        reviewPanel.dataset.reviewState = blockerCount ? "blocked" : "ready";
      }
    }

    function showDecisionRunReview(packet, review, details = {}) {
      const { layout, form, review: reviewPanel, thankYou, resumeLoading, statusLoading, workspaceStatus } = getDecisionSurfaceNodes();
      const headingEl = document.getElementById("decision-review-heading");
      const intakeIdEl = document.getElementById("decision-review-intake-id");
      const packetIdEl = document.getElementById("decision-review-packet-id");
      const stageEl = document.getElementById("decision-review-stage");
      const statusEl = document.getElementById("decision-review-status-label");
      const statusMessage = document.getElementById("decision-review-status");
      const backButton = document.getElementById("decision-review-back");
      if (!form || !reviewPanel) return;

      reviewState = {
        intakeId: asString(details.intakeId),
        packet: packet && typeof packet === "object" ? packet : {},
        review: review && typeof review === "object" ? review : {},
        details,
      };

      if (intakeIdEl) intakeIdEl.textContent = asString(details.intakeId) || "pending";
      if (packetIdEl) packetIdEl.textContent = asString(packet?.packet_id) || "pending";
      if (stageEl) stageEl.textContent = asString(packet?.stage || "review_required");
      if (statusEl) statusEl.textContent = formatReviewStatus(review?.status || "review_required");
      if (backButton) {
        backButton.textContent = details?.resumed ? "Back to workspace" : "Back to intake";
      }
      if (statusMessage) {
        const defaultMessage =
          Array.isArray(review?.blockers) && review.blockers.length
            ? details?.resumed
              ? "Saved packet reopened. Fix the needs-edit items, then confirm the run."
              : "Fix the needs-edit items in the review rail, then confirm."
            : details?.resumed
              ? "Saved packet reopened. Confirm when you’re ready to start the run."
              : "Packet looks good. 1 credit is drawn when you confirm and the 60-minute run starts.";
        setStatus(statusMessage, defaultMessage, Array.isArray(review?.blockers) && review.blockers.length ? "error" : "");
      }

      populateReviewForm(packet, review);
      if (layout) layout.hidden = true;
      if (form) form.hidden = true;
      reviewPanel.hidden = false;
      if (thankYou) thankYou.hidden = true;
      if (resumeLoading) resumeLoading.hidden = true;
      if (statusLoading) statusLoading.hidden = true;
      if (workspaceStatus) workspaceStatus.hidden = true;
      setDecisionReviewFooterState("idle");
      reviewPanel.scrollIntoView({ behavior: "smooth", block: "start" });
      if (headingEl && typeof headingEl.focus === "function") {
        headingEl.focus({ preventScroll: true });
      }
    }

    function resumeStoredReview(payload = {}) {
      const packet = asObject(payload.packet) || {};
      const review = asObject(payload.review) || {};
      const details = {
        ...(asObject(payload.details) || {}),
        intakeId: asString(payload.intakeId) || asString(payload?.details?.intakeId),
        resumed: true,
      };
      hydrateStoredAttachments(payload.attachments);
      showDecisionRunReview(packet, review, details);
    }

    function hideDecisionRunReview() {
      const reviewPanel = document.getElementById("decision-review");
      if (reviewPanel) reviewPanel.hidden = true;
    }

    function readReviewedPacket() {
      if (!reviewState || !reviewState.packet) return null;
      const basePacket = reviewState.packet;
      const optionInputs = Array.from(document.querySelectorAll(".decision-review-option-input"));
      const optionRows = optionInputs.length
        ? optionInputs
            .map((node, idx) => ({
              summary: asString(node.value),
              id: asString(node.dataset.optionId) || `option_${String.fromCharCode(97 + idx)}`,
              label: asString(node.dataset.optionLabel) || String.fromCharCode(65 + idx),
              source: asString(node.dataset.optionSource) || "user_provided",
            }))
            .filter((entry) => entry.summary)
        : parseOptionsLines(document.getElementById("decision-review-options")?.value || "").map((summary, idx) => ({
            summary,
            id: asString(basePacket.core?.options?.[idx]?.id) || `option_${String.fromCharCode(97 + idx)}`,
            label: String.fromCharCode(65 + idx),
            source: asString(basePacket.core?.options?.[idx]?.source) || "user_provided",
          }));
      const constraintLines = parseCompanyDataLines(document.getElementById("decision-review-constraints")?.value || "");
      const companyDataLines = parseCompanyDataLines(document.getElementById("decision-review-company-data")?.value || "");
      const reviewOwner =
        document.getElementById("decision-review-owner")?.value.trim() ||
        asString(basePacket.owner) ||
        asString(basePacket.core?.execution?.owner) ||
        getReviewOwnerValue(basePacket);
      return {
        ...basePacket,
        stage: "run_ready",
        owner: reviewOwner,
        core: {
          ...(basePacket.core || {}),
          question: document.getElementById("decision-review-question")?.value.trim() || "",
          options: optionRows.map((entry, idx) => ({
            ...(basePacket.core?.options?.[idx] || {}),
            id: entry.id,
            label: entry.label,
            summary: entry.summary,
            source: entry.source,
          })),
          constraints: constraintLines.map((text, idx) => ({
            ...(basePacket.core?.constraints?.[idx] || {}),
            text,
            status: "pass",
            source: "user_provided",
          })),
          measurement: {
            ...(basePacket.core?.measurement || {}),
            metric_name: document.getElementById("decision-review-kpi-metric")?.value.trim() || "",
            baseline: document.getElementById("decision-review-kpi-baseline")?.value.trim() || "",
            target: document.getElementById("decision-review-kpi-target")?.value.trim() || "",
            window: document.getElementById("decision-review-kpi-window")?.value.trim() || "",
          },
          execution: {
            ...(basePacket.core?.execution || {}),
            owner: reviewOwner,
            steps: Array.isArray(basePacket.core?.execution?.steps) ? basePacket.core.execution.steps : [],
          },
        },
        module: {
          ...(basePacket.module || {}),
          fields: {
            ...(basePacket.module?.fields || {}),
            notes: companyDataLines,
          },
        },
        review: {
          ...(basePacket.review || {}),
        },
      };
    }

    function refreshReviewLocally() {
      const packet = readReviewedPacket();
      if (!packet || !reviewState) return;
      reviewState.packet = packet;
      populateReviewForm(packet, reviewState.review || {});
      const statusMessage = document.getElementById("decision-review-status");
      if (statusMessage) {
        setStatus(statusMessage, "Packet refreshed. Confirm when it looks right.", "");
      }
    }

    function setDecisionReviewFooterState(state = "idle", details = {}) {
      const footer = document.querySelector(".decision-review-footer");
      const feedback = document.getElementById("decision-review-feedback");
      const feedbackTitle = document.getElementById("decision-review-feedback-title");
      const feedbackDetail = document.getElementById("decision-review-feedback-detail");
      const backButton = document.getElementById("decision-review-back");
      const confirmButton = document.getElementById("decision-review-confirm");
      if (!footer || !confirmButton) return;

      const nextState = asString(state).toLowerCase() || "idle";
      footer.dataset.confirmState = nextState;

      if (backButton) {
        backButton.hidden = nextState === "confirmed";
        backButton.disabled = nextState === "submitting";
      }

      if (nextState === "submitting") {
        confirmButton.disabled = true;
        confirmButton.textContent = "Starting...";
      } else if (nextState === "confirmed") {
        confirmButton.disabled = true;
        confirmButton.textContent = "Confirmed";
      } else {
        confirmButton.disabled = false;
        confirmButton.textContent = "Confirm and start run";
      }

      if (feedback) {
        feedback.hidden = !(nextState === "submitting" || nextState === "confirmed");
      }

      if (feedbackTitle) {
        feedbackTitle.textContent =
          asString(details.title) ||
          (nextState === "confirmed" ? "Run confirmed" : nextState === "submitting" ? "Starting run" : "");
      }

      if (feedbackDetail) {
        feedbackDetail.textContent =
          asString(details.detail) ||
          (nextState === "confirmed"
            ? "Returning to workspace..."
            : nextState === "submitting"
              ? "Saving your review and drawing 1 credit now."
              : "");
      }
    }

    async function handleDecisionPacketConfirm() {
      if (!reviewState) return;
      const statusMessage = document.getElementById("decision-review-status");
      const confirmButton = document.getElementById("decision-review-confirm");
      const reviewedPacket = readReviewedPacket();
      if (!reviewedPacket) return;

      reviewState.packet = reviewedPacket;
      let keepFooterConfirmed = false;
      setDecisionReviewFooterState("submitting", {
        title: "Starting run",
        detail: "Saving your review and drawing 1 credit now.",
      });
      setStatus(statusMessage, "Starting the decision run and drawing 1 credit...", "");

      try {
        const response = await fetchIntake(confirmEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            intakeId: reviewState.intakeId,
            packet: reviewedPacket,
          }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.ok === false) {
          const nextReview = payload.review && typeof payload.review === "object" ? payload.review : null;
          if (nextReview) {
            reviewState.review = nextReview;
            reviewedPacket.review = nextReview;
            populateReviewForm(reviewedPacket, nextReview);
          }
          throw new Error(payload.error || "Packet still needs edits before it can run.");
        }

        const packetStage = asString(payload.packetStage).toLowerCase();
        const lifecycleStatus = asString(payload.lifecycleStatus).toLowerCase();
        const runLive =
          lifecycleStatus === "in_execution" || packetStage === "analysis_running" || packetStage === "running";
        const delivered = lifecycleStatus === "delivered" || packetStage === "delivered";
        const needsAttention = lifecycleStatus === "needs_attention";
        const awaitingCredits = lifecycleStatus === "payment_pending";
        const pendingRunStatus = delivered
          ? "delivered"
          : needsAttention
            ? "needs_attention"
            : runLive
              ? "analysis_running"
              : awaitingCredits
                ? "payment_pending"
                : "run_ready";
        persistPendingWorkspaceRun(
          reviewedPacket,
          payload.intakeId || reviewState.intakeId || "pending",
          pendingRunStatus,
          {
            executionStartedAt: asString(payload.executionStartedAt),
            deliveryEtaAt: asString(payload.deliveryEtaAt),
          }
        );

        const headingText = delivered
          ? "Ready"
          : needsAttention
            ? "Run needs review"
            : runLive
              ? "Decision run started"
              : awaitingCredits
                ? "Decision packet locked"
                : "Decision packet locked";
        const statusCurrentHtml = delivered
          ? "Current status: ready. Log in to workspace to review the memo and audit trace."
          : needsAttention
            ? "Current status: the run finished, but delivery needs review before the memo can be released."
            : runLive
              ? 'Current status: decision run live. Krafthaus finished the analysis, and the memo unlocks after the full <strong>60-minute ETA</strong> elapses.'
              : awaitingCredits
                ? 'Current status: packet locked. Add workspace credits to start the run. Once live, the memo unlocks after <strong>exactly 60 minutes</strong>.'
                : 'Current status: packet locked. Credit confirmation or execution handoff is next. Once the run starts, the memo unlocks after <strong>exactly 60 minutes</strong>.';

        if (reviewState?.details?.resumed) {
          const redirectMessage = delivered
            ? "Run finished. Returning to workspace..."
            : runLive
              ? "Run started. Returning to workspace..."
              : awaitingCredits
                ? "Packet confirmed. Returning to workspace while credit sync completes..."
                : "Packet confirmed. Returning to workspace...";
          keepFooterConfirmed = true;
          setStatus(statusMessage, redirectMessage, "success");
          setDecisionReviewFooterState("confirmed", {
            title: "Run confirmed",
            detail: redirectMessage,
          });
          reviewState = null;
          const targetUrl = "/workspace";
          window.setTimeout(() => {
            window.location.assign(targetUrl);
          }, 1000);
          return;
        }

        showDecisionRunThankYou(payload.intakeId || reviewState.intakeId || "pending", {
          ...(reviewState.details || {}),
          notes: reviewedPacket.core?.question || reviewState.details?.notes || "",
          runLive,
          delivered,
          needsAttention,
          headingText,
          replyByLabel: runLive ? "60m ETA" : awaitingCredits ? "60m after start" : "60m after start",
          statusCurrentHtml,
        });
        trackEvent("decision_packet_confirm_success", {
          intakeId: payload.intakeId || reviewState.intakeId || "pending",
          packetId: payload.packetId || reviewedPacket.packet_id || "pending",
        });
        const form = document.getElementById("decision-form");
        if (form) form.reset();
        clearAttachments();
        applyWorkspaceDefaults({ force: true });
        updateOptionFieldState();
        reviewState = null;
      } catch (error) {
        setDecisionReviewFooterState("idle");
        setStatus(statusMessage, error?.message || "Unable to confirm packet right now.", "error");
        trackEvent("decision_packet_confirm_error", {
          intakeId: reviewState.intakeId || "pending",
          packetId: reviewedPacket.packet_id || "pending",
          message: error?.message || "unknown",
        });
      } finally {
        if (!keepFooterConfirmed && confirmButton) {
          confirmButton.disabled = false;
        }
      }
    }

    function showDecisionRunThankYou(intakeId, details = {}) {
      const { layout, form, review, thankYou, resumeLoading, statusLoading, workspaceStatus } = getDecisionSurfaceNodes();
      const headingEl = document.getElementById("decision-thankyou-heading");
      const intakeIdEl = document.getElementById("decision-intake-id");
      const companyEl = document.getElementById("decision-summary-company");
      const emailEl = document.getElementById("decision-summary-email");
      const turnaroundEl = document.getElementById("decision-summary-turnaround");
      const optionReadinessEl = document.getElementById("decision-summary-option-readiness");
      const questionEl = document.getElementById("decision-summary-question");
      const replyByEl = document.getElementById("decision-reply-by");
      const statusCurrentEl = document.getElementById("decision-status-current");
      const nextMilestoneEl = document.getElementById("decision-next-milestone");
      const scopeStepEl = document.getElementById("decision-status-step-scope");
      const executionStepEl = document.getElementById("decision-status-step-execution");
      const deliveryStepEl = document.getElementById("decision-status-step-delivery");
      if (!form || !thankYou) return;

      const runLive = Boolean(details.runLive);
      const delivered = Boolean(details.delivered);
      const needsAttention = Boolean(details.needsAttention);
      const replyByLabel =
        asString(details.replyByLabel) ||
        (delivered ? "ready now" : needsAttention ? "review in progress" : formatReplyByDate(new Date()));
      const headingText = asString(details.headingText) || "Decision packet locked";
      const statusCurrentHtml =
        asString(details.statusCurrentHtml) ||
        `Current status: packet locked. Credit confirmation or execution handoff is next, then memo delivery usually completes <strong>${replyByLabel}</strong> once the run starts.`;
      if (intakeIdEl) intakeIdEl.textContent = intakeId || "pending";
      if (headingEl) headingEl.textContent = headingText;
      if (companyEl) companyEl.textContent = asString(details.company) || "-";
      if (emailEl) emailEl.textContent = asString(details.email) || "-";
      if (turnaroundEl) turnaroundEl.textContent = replyByLabel.charAt(0).toUpperCase() + replyByLabel.slice(1);
      if (optionReadinessEl) optionReadinessEl.textContent = formatOptionReadiness(details.optionReadiness);
      if (questionEl) questionEl.textContent = truncateText(details.notes, 220);
      if (replyByEl) replyByEl.textContent = replyByLabel;
      if (nextMilestoneEl) nextMilestoneEl.textContent = replyByLabel;
      if (statusCurrentEl) {
        statusCurrentEl.innerHTML = statusCurrentHtml;
      }
      if (scopeStepEl) {
        scopeStepEl.classList.toggle("is-complete", delivered || needsAttention || runLive);
        scopeStepEl.classList.toggle("is-next", !(delivered || needsAttention || runLive));
      }
      if (executionStepEl) {
        executionStepEl.classList.toggle("is-next", runLive);
        executionStepEl.classList.toggle("is-complete", delivered || needsAttention);
      }
      if (deliveryStepEl) {
        deliveryStepEl.classList.toggle("is-next", needsAttention);
        deliveryStepEl.classList.toggle("is-complete", delivered);
      }

      if (layout) layout.hidden = true;
      if (form) form.hidden = true;
      if (review) review.hidden = true;
      thankYou.hidden = false;
      if (resumeLoading) resumeLoading.hidden = true;
      if (statusLoading) statusLoading.hidden = true;
      if (workspaceStatus) workspaceStatus.hidden = true;

      const prefersReducedMotion =
        window.matchMedia && typeof window.matchMedia === "function"
          ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
          : false;
      thankYou.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
      if (headingEl && typeof headingEl.focus === "function") {
        headingEl.focus({ preventScroll: true });
      }
    }

    function resetDecisionRunView() {
      const { layout, form, review, thankYou, resumeLoading, statusLoading, workspaceStatus } = getDecisionSurfaceNodes();
      const status = document.getElementById("decision-status");
      const copyButton = document.getElementById("decision-copy-id");
      const statusCurrentEl = document.getElementById("decision-status-current");
      const nextMilestoneEl = document.getElementById("decision-next-milestone");
      const scopeStepEl = document.getElementById("decision-status-step-scope");
      const executionStepEl = document.getElementById("decision-status-step-execution");
      const deliveryStepEl = document.getElementById("decision-status-step-delivery");
      if (!form || !thankYou) return;

      form.reset();
      clearAttachments();
      clearAllFieldErrors();
      reviewState = null;
      const example = document.getElementById("decision-example-input");
      if (example) example.hidden = true;
      if (layout) layout.hidden = false;
      form.hidden = false;
      if (review) review.hidden = true;
      thankYou.hidden = true;
      if (resumeLoading) resumeLoading.hidden = true;
      if (statusLoading) statusLoading.hidden = true;
      if (workspaceStatus) workspaceStatus.hidden = true;
      setDecisionReviewFooterState("idle");
      if (copyButton) copyButton.textContent = "Copy ID";
      if (nextMilestoneEl) nextMilestoneEl.textContent = "exactly 60 minutes";
      if (statusCurrentEl) {
        statusCurrentEl.innerHTML =
          `Current status: packet locked. Credit confirmation or execution handoff is next. Once the run starts, the memo unlocks after <strong>exactly 60 minutes</strong>.`;
      }
      if (scopeStepEl) {
        scopeStepEl.classList.remove("is-complete");
        scopeStepEl.classList.add("is-next");
      }
      if (executionStepEl) {
        executionStepEl.classList.remove("is-next", "is-complete");
      }
      if (deliveryStepEl) {
        deliveryStepEl.classList.remove("is-next", "is-complete");
      }
      applyWorkspaceDefaults({ force: true });
      updateOptionFieldState();
      if (status) {
        setStatus(status, `Packet preview reset. ${getDefaultStatusMessage()}`, "");
      }
      onResetView();
      const notesField = document.getElementById("decision-notes");
      if (notesField && typeof notesField.focus === "function") {
        notesField.focus();
      }
    }

    function setOptionReadinessValue(nextValue, options = {}) {
      const readinessField = document.getElementById("decision-option-readiness");
      if (!readinessField) return;

      const rawValue = asString(nextValue);
      const normalized = allowedReadiness.has(rawValue) ? rawValue : "needs_shaping";
      const previous = asString(readinessField.value) || "needs_shaping";
      readinessField.value = normalized;

      if (options.emit === false) {
        updateOptionFieldState();
        return;
      }

      if (previous !== normalized || options.force === true) {
        readinessField.dispatchEvent(new Event("input", { bubbles: true }));
        readinessField.dispatchEvent(new Event("change", { bubbles: true }));
        return;
      }

      updateOptionFieldState();
    }

    function updateOptionFieldState() {
      const readinessField = document.getElementById("decision-option-readiness");
      const optionsBlock = document.getElementById("decision-options-block");
      const modeNote = document.getElementById("decision-option-mode-note");
      const label = document.getElementById("decision-options-label");
      const input = document.getElementById("decision-options");
      const hint = document.getElementById("decision-options-hint");
      const submitButton = document.getElementById("decision-submit-button");
      const pills = Array.from(document.querySelectorAll("[data-option-readiness-control]"));
      if (!readinessField || !label || !input || !hint) return;

      const rawReadiness = asString(readinessField.value);
      const readiness = allowedReadiness.has(rawReadiness) ? rawReadiness : "needs_shaping";
      if (readinessField.value !== readiness) {
        readinessField.value = readiness;
      }
      pills.forEach((pill) => {
        const isSelected = asString(pill.dataset.optionReadiness) === readiness;
        pill.classList.toggle("is-selected", isSelected);
        pill.setAttribute("aria-pressed", isSelected ? "true" : "false");
      });

      if (readiness === "ready") {
        if (optionsBlock) optionsBlock.hidden = false;
        if (modeNote) {
          modeNote.innerHTML =
            '<strong>Krafthaus will compare your exact option set.</strong><p class="microcopy">Enter the live options.</p>';
        }
        if (submitButton) submitButton.textContent = "Preview packet";
        label.textContent = "Options (2-6, one per line)";
        input.placeholder = "Option A: Burst packs only\nOption B: Automatic overage billing\nOption C: Hybrid with capped auto-overage";
        hint.textContent = "Enter the exact 2-6 options to compare.";
        return;
      }
      if (readiness === "partial") {
        if (optionsBlock) optionsBlock.hidden = false;
        if (modeNote) {
          modeNote.innerHTML =
            '<strong>Krafthaus will tighten your rough options.</strong><p class="microcopy">Add draft directions. Krafthaus fills the gaps.</p>';
        }
        if (submitButton) submitButton.textContent = "Preview packet";
        label.textContent = "Optional rough options";
        input.placeholder = "Option A: Self-serve only\nOption B: Sales-assisted upgrade path";
        hint.textContent = "Add rough directions if you have them.";
        return;
      }

      if (optionsBlock) optionsBlock.hidden = true;
      if (modeNote) {
        modeNote.innerHTML =
          '<strong>Krafthaus drafts the first option set.</strong><p class="microcopy">Leave this blank if you want the first comparison drafted for you.</p>';
      }
      if (submitButton) submitButton.textContent = "Preview packet";
      label.textContent = "Optional directions";
      input.placeholder = "Optional: status quo\nOptional: a higher-touch alternative";
      hint.textContent = "Leave this blank if you want Krafthaus to draft the first comparison.";
    }

    function initContextUploadControls() {
      const uploadButton = document.getElementById("decision-context-upload-button");
      const fileInput = document.getElementById("decision-context-files");
      const dropzone = document.getElementById("decision-upload-dropzone");
      if (!fileInput || !dropzone || !uploadButton) return;

      uploadButton.addEventListener("click", () => {
        fileInput.click();
      });

      fileInput.addEventListener("change", async () => {
        await addContextFiles(fileInput.files);
        fileInput.value = "";
      });

      dropzone.addEventListener("click", () => {
        fileInput.click();
      });

      dropzone.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        fileInput.click();
      });

      ["dragenter", "dragover"].forEach((eventName) => {
        dropzone.addEventListener(eventName, (event) => {
          event.preventDefault();
          dropzone.classList.add("is-dragover");
        });
      });

      ["dragleave", "dragend"].forEach((eventName) => {
        dropzone.addEventListener(eventName, () => {
          dropzone.classList.remove("is-dragover");
        });
      });

      dropzone.addEventListener("drop", async (event) => {
        event.preventDefault();
        dropzone.classList.remove("is-dragover");
        await addContextFiles(event.dataTransfer?.files);
      });
    }

    async function handleDecisionRunSubmit(event) {
      event.preventDefault();
      applyWorkspaceDefaults();

      const status = document.getElementById("decision-status");
      const submitButton = event.submitter;
      const authState = getAuthState();
      const user = getClerkUser();
      const companyOverride = document.getElementById("decision-company")?.value.trim() || "";
      const emailOverride = document.getElementById("decision-email")?.value.trim() || "";
      const fallbackEmail = getUserEmail(user);
      const resolvedEmail = emailOverride || fallbackEmail || "";
      const fallbackCompany = deriveWorkspaceCompanyLabel(user, authState, resolvedEmail);
      const company = companyOverride || fallbackCompany || "";
      const email = resolvedEmail;
      const decisionType = document.getElementById("decision-type")?.value.trim() || "";
      const kpiBriefCount = document.getElementById("decision-kpi-count")?.value.trim() || "";
      const optionReadiness = document.getElementById("decision-option-readiness")?.value.trim() || "needs_shaping";
      const kpiMetric = document.getElementById("decision-kpi-metric")?.value.trim() || "";
      const kpiBaseline = document.getElementById("decision-kpi-baseline")?.value.trim() || "";
      const kpiTarget = document.getElementById("decision-kpi-target")?.value.trim() || "";
      const notes = document.getElementById("decision-notes")?.value.trim() || "";
      const optionsText = document.getElementById("decision-options")?.value || "";
      const constraint = document.getElementById("decision-constraint")?.value.trim() || "";
      const friction = document.getElementById("decision-friction")?.value.trim() || "";
      const companyData = document.getElementById("decision-company-data")?.value || "";
      const website = document.getElementById("decision-website")?.value.trim() || "";
      const parsedOptions = parseOptionsLines(optionsText);
      const contextSources = collectContextSources(companyData, friction);
      const notesPayload = buildNotesPayload(notes, {
        typedNotes: contextSources.typedNotes,
        typedLines: contextSources.typedLines,
        attachmentLines: contextSources.attachmentLines,
        kpiMetric,
        kpiBaseline,
        kpiTarget,
        optionReadiness,
        options: parsedOptions,
        constraint,
      });
      const intakeQualityTier = asString(event.target?.dataset?.intakeQualityTier) || "unknown";
      const intakeQualityScoreRaw = Number(asString(event.target?.dataset?.intakeQualityScore));
      const intakeQualityMeta = { intakeQualityTier };
      if (Number.isFinite(intakeQualityScoreRaw)) {
        intakeQualityMeta.intakeQualityScore = intakeQualityScoreRaw;
      }

      if (website) {
        if (status) setStatus(status, "Submission blocked.", "error");
        return;
      }

      clearAllFieldErrors();
      const fieldErrors = validateDecisionRun({
        company,
        email,
        kpiBriefCount,
        optionReadiness,
        notes,
        options: optionsText,
        kpiMetric,
        kpiBaseline,
        kpiTarget,
        constraint,
        friction,
        companyDataNotes: notesPayload.companyDataNotes,
        companyDataPoints: notesPayload.companyDataPoints,
        attachmentCount: attachmentState.length,
      });
      const invalidFieldIds = Object.keys(fieldErrors);

      if (!decisionType || !status) {
        setStatus(status, "Form config issue. Refresh and try again.", "error");
        return;
      }

      if (invalidFieldIds.length) {
        invalidFieldIds.forEach((fieldId) => setFieldError(fieldId, fieldErrors[fieldId]));
        onValidationError(invalidFieldIds);
        setStatus(status, "Fix highlighted fields before previewing the packet.", "error");
        focusFirstInvalidField();
        trackEvent("decision_intake_validation_error", {
          fields: invalidFieldIds,
          attachmentCount: attachmentState.length,
          ...intakeQualityMeta,
        });
        return;
      }

      if (notesPayload.overflow) {
        setFieldError(companyData ? "decision-company-data" : friction ? "decision-friction" : "decision-company-data", "Brief is too long. Trim context before submit.");
        setStatus(status, "Fix highlighted fields before previewing the packet.", "error");
        focusFirstInvalidField();
        return;
      }

      if (submitButton) submitButton.disabled = true;
      setStatus(status, "Preparing packet preview...", "");

      try {
        const response = await fetchIntake(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            company,
            email,
            decisionType,
            kpiBriefCount,
            optionReadiness,
            notes: notesPayload.encoded,
            website,
            submittedAt: new Date().toISOString(),
            source: window.location.hostname || "unknown",
          }),
        });

        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.ok === false) {
          throw new Error(payload.error || `Decision request failed (${response.status}).`);
        }

        setStatus(status, "Packet preview ready. Confirm to start the run.", "success");
        showDecisionRunReview(payload.packet || {}, payload.review || {}, {
          intakeId: payload.intakeId || "pending",
            company,
            email,
            kpiBriefCount,
            optionReadiness,
            notes,
          });
        trackEvent("decision_intake_submit_success", {
          decisionType,
          kpiBriefCount,
          optionReadiness,
          optionCount: parsedOptions.length,
          attachmentCount: attachmentState.length,
          hasBaseline: Boolean(kpiBaseline),
          hasTarget: Boolean(kpiTarget),
          hasCompanyData: notesPayload.companyDataPoints.length > 0,
          intakeId: payload.intakeId || "pending",
          ...intakeQualityMeta,
        });
        trackEvent("intake_submit", {
          decisionType,
          kpiBriefCount,
          optionReadiness,
          optionCount: parsedOptions.length,
          attachmentCount: attachmentState.length,
          hasBaseline: Boolean(kpiBaseline),
          hasTarget: Boolean(kpiTarget),
          hasCompanyData: notesPayload.companyDataPoints.length > 0,
          intakeId: payload.intakeId || "pending",
          ...intakeQualityMeta,
        });
      } catch (error) {
        trackEvent("decision_intake_submit_error", {
          decisionType,
          kpiBriefCount,
          optionReadiness,
          optionCount: parsedOptions.length,
          attachmentCount: attachmentState.length,
          hasBaseline: Boolean(kpiBaseline),
          hasTarget: Boolean(kpiTarget),
          hasCompanyData: notesPayload.companyDataPoints.length > 0,
          message: error?.message || "unknown",
          ...intakeQualityMeta,
        });
        setStatus(status, error.message || "Decision request failed. Please retry.", "error");
      } finally {
        if (submitButton) submitButton.disabled = false;
      }
    }

    initInlineFieldValidation();
    initDecisionFormStartTracking();
    initContextUploadControls();
    initInfoToggles();
    initDestinationControls();
    Array.from(document.querySelectorAll("[data-option-readiness-control]")).forEach((button) => {
      button.addEventListener("click", () => {
        setOptionReadinessValue(button.dataset.optionReadiness, { force: true });
      });
    });
    updateOptionFieldState();
    applyWorkspaceDefaults();
    window.addEventListener("krafthaus:auth-state", () => applyWorkspaceDefaults());

    const readinessField = document.getElementById("decision-option-readiness");
    if (readinessField) {
      readinessField.addEventListener("change", updateOptionFieldState);
    }

    const reviewBackButton = document.getElementById("decision-review-back");
    if (reviewBackButton) {
      reviewBackButton.addEventListener("click", () => {
        if (reviewState?.details?.resumed) {
          window.location.assign("/workspace");
          return;
        }
        showDecisionRunForm();
        const statusMessage = document.getElementById("decision-review-status");
        if (statusMessage) {
          setStatus(statusMessage, "Back in form. Edit anything, then preview again.", "");
        }
      });
    }

    const reviewSaveButton = document.getElementById("decision-review-save");
    if (reviewSaveButton) {
      reviewSaveButton.addEventListener("click", refreshReviewLocally);
    }

    const reviewConfirmButton = document.getElementById("decision-review-confirm");
    if (reviewConfirmButton) {
      reviewConfirmButton.addEventListener("click", handleDecisionPacketConfirm);
    }

    return {
      showDecisionRunThankYou,
      showDecisionRunReview,
      resumeStoredReview,
      hideDecisionRunReview,
      resetDecisionRunView,
      handleDecisionRunSubmit,
      handleDecisionPacketConfirm,
    };
  }

  global.KrafthausDecisionRunUi = {
    createDecisionRunController,
  };
})(window);
