(() => {
  const DEFAULT_CLERK_SCRIPT_SRC = "https://cdn.jsdelivr.net/npm/@clerk/clerk-js@5/dist/clerk.browser.js";
  const initialPublishableKey =
    typeof window !== "undefined" && typeof window.__KRAFTHAUS_CLERK_PUBLISHABLE_KEY__ === "string"
      ? window.__KRAFTHAUS_CLERK_PUBLISHABLE_KEY__
      : "";
  const initialClerkDomain =
    typeof window !== "undefined" && typeof window.__KRAFTHAUS_CLERK_DOMAIN__ === "string"
      ? window.__KRAFTHAUS_CLERK_DOMAIN__
      : "";
  const initialFrontendApiUrl =
    typeof window !== "undefined" && typeof window.__KRAFTHAUS_CLERK_FRONTEND_API_URL__ === "string"
      ? window.__KRAFTHAUS_CLERK_FRONTEND_API_URL__
      : "";
  const initialSignInUrl =
    typeof window !== "undefined" && typeof window.__KRAFTHAUS_CLERK_SIGNIN_URL__ === "string"
      ? window.__KRAFTHAUS_CLERK_SIGNIN_URL__
      : "";
  const BUY_CREDITS_PATH = "/pricing";
  const VIEW_DASHBOARD_PATH = "/workspace";
  const LEGACY_DASHBOARD_PATH = "/dashboard";
  const LEGACY_RUN_ROUTE_PATH = "/pilot";
  const RUN_DECISION_PATH = "/workspace?run=1";
  const SAMPLE_BRIEF_PATH = "/api/memo-pdf?live=1";
  const PAYMENT_RESULT_QUERY_PARAM = "payment";
  const CREDIT_CHECKOUT_QUERY_PARAM = "checkout";
  const RETURN_TO_QUERY_PARAM = "return_to";
  const PENDING_CHECKOUT_STORAGE_KEY = "krafthaus.pendingCreditCheckout";
  const AUTH_HINT_STORAGE_KEY = "krafthaus.authHint.v1";
  const DASHBOARD_SNAPSHOT_STORAGE_KEY = "krafthaus.dashboardSnapshot.v1";
  const PENDING_WORKSPACE_RUNS_STORAGE_KEY = "krafthaus.pendingWorkspaceRuns.v1";
  const PENDING_WORKSPACE_RUN_TTL_MS = 6 * 60 * 60 * 1000;
  const DASHBOARD_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;
  const CLERK_TOKEN_TIMEOUT_MS = 1800;
  const CLERK_LOAD_TIMEOUT_MS = 4500;
  const DASHBOARD_SUMMARY_TIMEOUT_MS = 10000;
  const CLERK_USER_RELOAD_TIMEOUT_MS = 2500;
  const CLERK_USER_RELOAD_COOLDOWN_MS = 15000;
  const CLERK_LISTENER_MUTE_WINDOW_MS = 1200;
  const CREDIT_PLAN_KEYS = Object.freeze(["one", "five", "ten"]);
  let clerkScriptPromise = null;
  let clerkConfigPromise = null;
  let clerkListenerBound = false;
  let pendingSyncRetryCount = 0;
  let pendingSyncRetryTimer = 0;
  let mountedDashboardSignIn = false;
  let mountedMarketingSignIn = false;
  let marketingSignInEventsBound = false;
  let routeChangeListenerBound = false;
  let clerkModalPresentationSnapshot = null;
  let checkoutRedirectInFlight = false;
  let signOutInFlight = false;
  let authListenerRefreshTimer = 0;
  let authResumeEventsBound = false;
  let dashboardLoadingFailsafeTimer = 0;
  let dashboardRelativeRefreshTimer = 0;
  let authRefreshGeneration = 0;
  let clerkUserHydrationPromise = null;
  let lastClerkUserHydrationAt = 0;
  let muteClerkListenerRefreshUntil = 0;
  let lastDashboardPayload = null;
  let creditCheckoutLinks = {
    one: "",
    five: "",
    ten: "",
  };
  let clerkRuntimeConfig = {
    publishableKey: initialPublishableKey,
    domain: initialClerkDomain,
    frontendApiUrl: initialFrontendApiUrl,
    signInUrl: initialSignInUrl,
  };
  let authState = {
    signedIn: false,
    userLabel: "",
    creditsRemaining: 0,
    hasCredits: false,
    decisions: [],
    decisionsThisMonth: 0,
    latestDecisionStatus: "--",
  };

  function asString(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function asObject(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  }

  function readClientPublicCredits(user) {
    const metadataSources = [
      asObject(user?.publicMetadata || user?.public_metadata),
      asObject(user?.privateMetadata || user?.private_metadata),
      asObject(user?.unsafeMetadata || user?.unsafe_metadata),
    ].filter(Boolean);

    for (const metadata of metadataSources) {
      const scoped = asObject(metadata?.krafthaus);
      const raw =
        metadata?.krafthaus_credits_remaining ??
        metadata?.krafthausCreditsRemaining ??
        scoped?.credits_remaining ??
        scoped?.creditsRemaining;
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return Math.round(parsed);
      }
    }

    return null;
  }

  function readClientCreditsFromClerkState() {
    if (typeof window === "undefined" || !window.Clerk) return null;
    const candidates = [window.Clerk.user, window.Clerk.session?.user, window.Clerk.client?.user];
    for (const candidate of candidates) {
      const credits = readClientPublicCredits(candidate);
      if (Number.isFinite(credits) && credits >= 0) {
        return credits;
      }
    }
    return null;
  }

  function countBillableDecisions(decisions = []) {
    if (!Array.isArray(decisions) || !decisions.length) return 0;
    return decisions.reduce((count, item) => {
      const statusToken = getDecisionStatusToken(item?.status);
      return ["loading", "delivered"].includes(statusToken) ? count + 1 : count;
    }, 0);
  }

  function resolveEffectiveCredits(creditsRemaining, decisions = []) {
    const payloadCredits = Number(creditsRemaining);
    const safePayloadCredits = Number.isFinite(payloadCredits) && payloadCredits >= 0 ? Math.round(payloadCredits) : 0;
    if (safePayloadCredits > 0) {
      return safePayloadCredits;
    }
    const clientCredits = readClientCreditsFromClerkState();
    if (Number.isFinite(clientCredits) && clientCredits >= 0) {
      return Math.round(clientCredits);
    }
    const hintedCredits = Number.isFinite(Number(authState.creditsRemaining)) ? Math.round(Number(authState.creditsRemaining)) : 0;
    if (hintedCredits > 0) {
      return hintedCredits;
    }
    return safePayloadCredits;
  }

  function getActiveClerkIdentity() {
    const persistedHint = readPersistedAuthHint();
    const clerkUser = typeof window !== "undefined" && window.Clerk && window.Clerk.user ? window.Clerk.user : null;
    return {
      clerkUserId: asString(clerkUser?.id) || asString(persistedHint?.clerkUserId),
      clerkEmail:
        asString(clerkUser?.primaryEmailAddress?.emailAddress) ||
        asString(clerkUser?.emailAddresses?.[0]?.emailAddress) ||
        asString(clerkUser?.primary_email_address?.email_address) ||
        asString(clerkUser?.email_addresses?.[0]?.email_address) ||
        asString(persistedHint?.clerkEmail),
    };
  }

  function readPersistedDashboardSnapshot(identity = {}) {
    if (typeof window === "undefined" || !window.localStorage) return null;
    try {
      const raw = window.localStorage.getItem(DASHBOARD_SNAPSHOT_STORAGE_KEY);
      const parsed = JSON.parse(raw || "null");
      if (!parsed || typeof parsed !== "object") return null;
      const savedAt = Number(parsed.savedAt);
      if (!Number.isFinite(savedAt) || Date.now() - savedAt > DASHBOARD_SNAPSHOT_TTL_MS) return null;
      const payload = parsed.payload && typeof parsed.payload === "object" ? parsed.payload : null;
      if (!payload) return null;
      const incomingUserId = asString(identity.clerkUserId);
      const incomingEmail = asString(identity.clerkEmail).toLowerCase();
      const storedUserId = asString(parsed.clerkUserId);
      const storedEmail = asString(parsed.clerkEmail).toLowerCase();
      if (incomingUserId && storedUserId && incomingUserId !== storedUserId) return null;
      if (incomingEmail && storedEmail && incomingEmail !== storedEmail) return null;
      return payload;
    } catch {
      return null;
    }
  }

  function persistDashboardSnapshot(identity = {}, payload = {}) {
    if (typeof window === "undefined" || !window.localStorage) return;
    try {
      const decisions = Array.isArray(payload.decisions) ? payload.decisions : [];
      const creditsRemaining = Number(payload.credits_remaining);
      const safeCredits = Number.isFinite(creditsRemaining) && creditsRemaining >= 0 ? Math.round(creditsRemaining) : 0;
      if (!decisions.length && safeCredits <= 0) return;
      const nextPayload = {
        ok: true,
        credits_remaining: safeCredits,
        decisions,
        decisions_this_month: Number.isFinite(Number(payload.decisions_this_month))
          ? Math.max(0, Math.round(Number(payload.decisions_this_month)))
          : countDecisionsThisMonth(decisions),
      };
      window.localStorage.setItem(
        DASHBOARD_SNAPSHOT_STORAGE_KEY,
        JSON.stringify({
          clerkUserId: asString(identity.clerkUserId),
          clerkEmail: asString(identity.clerkEmail),
          savedAt: Date.now(),
          payload: nextPayload,
        })
      );
    } catch {
      // Ignore storage failures.
    }
  }

  function shouldUseDashboardSnapshot(payload = {}, identity = {}) {
    const decisions = Array.isArray(payload?.decisions) ? payload.decisions : [];
    const creditsRemaining = Math.max(0, Number(payload?.credits_remaining) || 0);
    if (decisions.length || creditsRemaining > 0) return false;
    return Boolean(readPersistedDashboardSnapshot(identity));
  }

  function parseTimestamp(value) {
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : 0;
  }

  function resolveDecisionTimelineAnchor(item, options = {}) {
    const entry = asObject(item);
    if (!entry) return "";
    const status = asString(entry.status).toLowerCase();
    const includeMonthAnchor = Boolean(options.includeMonthAnchor);
    return asString(
      includeMonthAnchor
        ? entry.monthAnchorAt ||
            entry.statusAnchorAt ||
            entry.sortAt ||
            entry.deliveredAt ||
            entry.executionStartedAt ||
            entry.packetConfirmedAt ||
            entry.submittedAt ||
            entry.createdAt ||
            entry.date
        : status === "delivered"
          ? entry.statusAnchorAt ||
            entry.deliveredAt ||
            entry.executionStartedAt ||
            entry.packetConfirmedAt ||
            entry.submittedAt ||
            entry.createdAt ||
            entry.date
          : status === "analysis_running" ||
              status === "running" ||
              status === "decision_ready" ||
              status === "decided"
            ? entry.statusAnchorAt ||
              entry.executionStartedAt ||
              entry.packetConfirmedAt ||
              entry.submittedAt ||
              entry.createdAt ||
              entry.date
            : status === "analysis_queued" ||
                status === "queued" ||
                status === "payment_confirmed" ||
                status === "run_ready" ||
                status === "scope_confirmed"
              ? entry.statusAnchorAt ||
                entry.packetConfirmedAt ||
                entry.submittedAt ||
                entry.createdAt ||
                entry.date
              : entry.statusAnchorAt || entry.submittedAt || entry.createdAt || entry.date
    );
  }

  function readPendingWorkspaceRuns() {
    if (typeof window === "undefined" || !window.localStorage) return [];
    try {
      const raw = window.localStorage.getItem(PENDING_WORKSPACE_RUNS_STORAGE_KEY);
      const parsed = JSON.parse(raw || "[]");
      const now = Date.now();
      return (Array.isArray(parsed) ? parsed : []).filter((entry) => {
        const item = asObject(entry);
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
      window.localStorage.setItem(PENDING_WORKSPACE_RUNS_STORAGE_KEY, JSON.stringify(items.slice(0, 8)));
    } catch {
      // Ignore storage failures.
    }
  }

  function mergePendingWorkspaceRuns(decisions = []) {
    const liveDecisions = Array.isArray(decisions) ? decisions.filter(Boolean) : [];
    const liveIds = new Set(liveDecisions.map((item) => asString(item?.id)).filter(Boolean));
    const pendingItems = readPendingWorkspaceRuns();
    const unresolvedPending = pendingItems.filter((item) => !liveIds.has(asString(item?.id)));
    if (pendingItems.length !== unresolvedPending.length) {
      writePendingWorkspaceRuns(unresolvedPending);
    }
    return [...unresolvedPending, ...liveDecisions].sort((left, right) => {
      const leftMs = parseTimestamp(resolveDecisionTimelineAnchor(left, { includeMonthAnchor: true }));
      const rightMs = parseTimestamp(resolveDecisionTimelineAnchor(right, { includeMonthAnchor: true }));
      return rightMs - leftMs;
    });
  }

  function buildDashboardClientFallbackPayload() {
    const currentDecisions = Array.isArray(authState.decisions) ? authState.decisions : [];
    const mergedDecisions = mergePendingWorkspaceRuns(currentDecisions);
    const identity = getActiveClerkIdentity();
    return {
      ok: true,
      credits_remaining: resolveEffectiveCredits(authState.creditsRemaining, mergedDecisions),
      decisions: mergedDecisions,
      user: {
        clerk_user_id: asString(authState.clerkUserId) || asString(identity.clerkUserId),
        email: asString(authState.clerkEmail) || asString(identity.clerkEmail),
      },
      client_fallback: true,
    };
  }

  function applyDashboardFallbackNote(refs) {
    if (!refs || !refs.noteEl) return;
    refs.noteEl.hidden = false;
    refs.noteEl.textContent = "Showing the latest workspace snapshot while live sync reconnects.";
  }

  function cancelDashboardLoadingFailsafe() {
    if (dashboardLoadingFailsafeTimer) {
      window.clearTimeout(dashboardLoadingFailsafeTimer);
      dashboardLoadingFailsafeTimer = 0;
    }
  }

  function isDashboardHistoryLoading(refs) {
    return Boolean(refs?.decisionsEl?.querySelector(".dashboard-history-empty.is-loading"));
  }

  function setDashboardRouteReady(ready) {
    if (typeof document === "undefined" || !document.body || !isDashboardRoute()) return;
    document.body.dataset.dashboardReady = ready ? "1" : "0";
  }

  function scheduleDashboardLoadingFailsafe(userLabel = "") {
    if (typeof window === "undefined" || dashboardLoadingFailsafeTimer) return;
    dashboardLoadingFailsafeTimer = window.setTimeout(() => {
      dashboardLoadingFailsafeTimer = 0;
      const refs = getDashboardRefs();
      if (!refs.ready || !refs.decisionsEl) return;
      const stillLoading = Boolean(refs.decisionsEl.querySelector(".dashboard-history-empty.is-loading"));
      if (!stillLoading) return;
      if (refs.noteEl) {
        refs.noteEl.hidden = false;
        refs.noteEl.textContent = "Still loading your live workspace…";
      }
      void refreshAuthAndDashboard();
    }, 6500);
  }

  function scheduleClerkAuthRefresh() {
    if (typeof window === "undefined") return;
    if (signOutInFlight) return;
    if (Date.now() < muteClerkListenerRefreshUntil) return;
    if (authListenerRefreshTimer) {
      window.clearTimeout(authListenerRefreshTimer);
    }
    authListenerRefreshTimer = window.setTimeout(async () => {
      authListenerRefreshTimer = 0;
      if (isDashboardRoute()) {
        await refreshAuthAndDashboard();
        return;
      }
      await refreshAuthStateOnly();
    }, 120);
  }

  function bindAuthResumeRefresh() {
    if (typeof window === "undefined" || authResumeEventsBound) return;
    authResumeEventsBound = true;

    const refreshMarketingAuth = () => {
      if (isDashboardRoute()) return;
      if (!hasClerkSyncMarker()) return;
      scheduleClerkAuthRefresh();
    };

    window.addEventListener("pageshow", refreshMarketingAuth);
    window.addEventListener("focus", refreshMarketingAuth);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) return;
        refreshMarketingAuth();
      });
    }
  }

  function readPersistedAuthHint() {
    if (typeof window === "undefined") return null;
    const fromWindow = window.__KRAFTHAUS_AUTH_HINT__;
    if (fromWindow && typeof fromWindow === "object") {
      const creditsRemaining = Number(fromWindow.creditsRemaining);
      const safeCredits = Number.isFinite(creditsRemaining) && creditsRemaining >= 0 ? Math.round(creditsRemaining) : 0;
      return {
        signedIn: Boolean(fromWindow.signedIn),
        userLabel: asString(fromWindow.userLabel),
        creditsRemaining: safeCredits,
        hasCredits: safeCredits > 0 || Boolean(fromWindow.hasCredits),
        clerkUserId: asString(fromWindow.clerkUserId),
        clerkEmail: asString(fromWindow.clerkEmail),
      };
    }
    try {
      const raw = window.localStorage.getItem(AUTH_HINT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const creditsRemaining = Number(parsed.creditsRemaining);
      const safeCredits = Number.isFinite(creditsRemaining) && creditsRemaining >= 0 ? Math.round(creditsRemaining) : 0;
      return {
        signedIn: Boolean(parsed.signedIn),
        userLabel: asString(parsed.userLabel),
        creditsRemaining: safeCredits,
        hasCredits: safeCredits > 0 || Boolean(parsed.hasCredits),
        clerkUserId: asString(parsed.clerkUserId),
        clerkEmail: asString(parsed.clerkEmail),
      };
    } catch {
      return null;
    }
  }

  function persistAuthHint(state) {
    if (typeof window === "undefined" || !state || typeof state !== "object") return;
    const previousHint = readPersistedAuthHint();
    const creditsRemaining = Number(state.creditsRemaining);
    const safeCredits = Number.isFinite(creditsRemaining) && creditsRemaining >= 0 ? Math.round(creditsRemaining) : 0;
    const payload = {
      signedIn: Boolean(state.signedIn),
      userLabel: asString(state.userLabel),
      creditsRemaining: safeCredits,
      hasCredits: safeCredits > 0 || Boolean(state.hasCredits),
      clerkUserId: asString(state.clerkUserId) || asString(previousHint?.clerkUserId),
      clerkEmail: asString(state.clerkEmail) || asString(previousHint?.clerkEmail),
      updatedAt: Date.now(),
    };
    window.__KRAFTHAUS_AUTH_HINT__ = payload;
    try {
      window.localStorage.setItem(AUTH_HINT_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage access issues.
    }
  }

  function clearPersistedAuthHint() {
    if (typeof window === "undefined") return;
    const payload = {
      signedIn: false,
      userLabel: "",
      creditsRemaining: 0,
      hasCredits: false,
      clerkUserId: "",
      clerkEmail: "",
      updatedAt: Date.now(),
    };
    window.__KRAFTHAUS_AUTH_HINT__ = payload;
    try {
      window.localStorage.setItem(AUTH_HINT_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage access issues.
    }
  }

  function primeAuthUiFromHint() {
    const hint = readPersistedAuthHint();
    if (!hint || !hint.signedIn) return false;
    const hintedState = buildAuthState({
      signedIn: true,
      userLabel: hint.userLabel,
      creditsRemaining: hint.creditsRemaining,
      hasCredits: hint.hasCredits,
      clerkUserId: hint.clerkUserId,
      clerkEmail: hint.clerkEmail,
      decisions: authState.decisions,
    });
    authState = hintedState;
    window.__KRAFTHAUS_AUTH_STATE__ = hintedState;
    renderNavAuthState(hintedState);
    applyDynamicCtas(hintedState);
    updateDecisionRunSurface(hintedState);
    if (isDashboardRoute()) {
      const refs = getDashboardRefs();
      if (refs.ready) {
        renderDashboardLoadingState(refs, hint.userLabel);
      }
    }
    return true;
  }

  function updateClerkDebug(patch = {}) {
    if (typeof window === "undefined") return;
    const current =
      window.__KRAFTHAUS_CLERK_DEBUG__ && typeof window.__KRAFTHAUS_CLERK_DEBUG__ === "object"
        ? window.__KRAFTHAUS_CLERK_DEBUG__
        : {};
    const next = Object.assign({}, current, patch);
    window.__KRAFTHAUS_CLERK_DEBUG__ = next;
  }

  function resolveSignInFallback() {
    const configured = asString(clerkRuntimeConfig.signInUrl);
    if (configured) return configured;
    if (typeof window !== "undefined") {
      const host = asString(window.location.hostname).toLowerCase();
      if (host === "www.krafthaus.app" || host === "krafthaus.app") {
        return "https://accounts.krafthaus.app/sign-in";
      }
    }
    return "";
  }

  function resolveComparableSite(hostname = "") {
    const host = asString(hostname).toLowerCase().replace(/\.$/, "");
    if (!host || host === "localhost" || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":")) {
      return host;
    }
    const parts = host.split(".").filter(Boolean);
    if (parts.length <= 2) return host;
    return parts.slice(-2).join(".");
  }

  function isSatelliteClerkFlow() {
    const signInUrl = resolveSignInFallback();
    if (!signInUrl || typeof window === "undefined") return false;
    try {
      const signInHost = asString(new URL(signInUrl).hostname);
      const currentHost = asString(window.location.hostname);
      const signInSite = resolveComparableSite(signInHost);
      const currentSite = resolveComparableSite(currentHost);
      return Boolean(signInSite && currentSite && signInSite !== currentSite);
    } catch {
      return false;
    }
  }

  function deriveClerkDomainFromRuntime() {
    const explicit = asString(clerkRuntimeConfig.domain).toLowerCase();
    if (explicit) return explicit;

    const frontendApiUrl = asString(clerkRuntimeConfig.frontendApiUrl);
    if (frontendApiUrl) {
      try {
        const frontendHost = asString(new URL(frontendApiUrl).hostname).toLowerCase();
        if (frontendHost.startsWith("clerk.")) {
          return frontendHost.slice("clerk.".length);
        }
      } catch {
        // Keep trying other signals.
      }
    }

    const signInUrl = resolveSignInFallback();
    if (signInUrl) {
      try {
        const signInHost = asString(new URL(signInUrl).hostname).toLowerCase();
        if (signInHost.startsWith("accounts.")) {
          return signInHost.slice("accounts.".length);
        }
      } catch {
        // Keep trying other signals.
      }
    }

    if (typeof window !== "undefined") {
      const currentHost = asString(window.location.hostname).toLowerCase();
      if (currentHost.startsWith("www.")) {
        return currentHost.slice(4);
      }
      return currentHost;
    }

    return "";
  }

  function applyClerkConfig(payload) {
    if (!payload || typeof payload !== "object") return;
    const publishableKey = asString(payload.publishableKey || payload.publishable_key);
    const domain = asString(payload.domain || payload.clerkDomain || payload.clerk_domain);
    const frontendApiUrl = asString(payload.frontendApiUrl || payload.frontend_api_url);
    const signInUrl = asString(payload.signInUrl || payload.sign_in_url);
    if (publishableKey) {
      clerkRuntimeConfig.publishableKey = publishableKey;
    }
    if (domain) {
      clerkRuntimeConfig.domain = domain;
    }
    if (frontendApiUrl) {
      clerkRuntimeConfig.frontendApiUrl = frontendApiUrl.replace(/\/+$/, "");
    }
    if (signInUrl) {
      clerkRuntimeConfig.signInUrl = signInUrl;
    }
  }

  function resolveClerkScriptSrc() {
    const frontendApiUrl = asString(clerkRuntimeConfig.frontendApiUrl).replace(/\/+$/, "");
    if (frontendApiUrl) {
      return `${frontendApiUrl}/npm/@clerk/clerk-js@5/dist/clerk.browser.js`;
    }
    return DEFAULT_CLERK_SCRIPT_SRC;
  }

  function applyClerkScriptAttributes(script, publishableKey = asString(clerkRuntimeConfig.publishableKey)) {
    if (!(script instanceof HTMLScriptElement)) return;
    if (publishableKey) {
      script.setAttribute("data-clerk-publishable-key", publishableKey);
    }
    script.setAttribute("data-krafthaus-clerk-script", "1");

    if (isSatelliteClerkFlow()) {
      const clerkDomain = deriveClerkDomainFromRuntime();
      if (clerkDomain) {
        script.setAttribute("data-clerk-domain", clerkDomain);
      }
      script.setAttribute("data-clerk-is-satellite", "true");
    }

    const signInUrl = resolveSignInFallback();
    if (signInUrl) {
      script.setAttribute("data-clerk-sign-in-url", signInUrl);
      script.setAttribute("data-clerk-sign-up-url", resolveSignUpFallback() || signInUrl.replace(/\/sign-in\/?$/i, "/sign-up"));
    }
  }

  async function ensureClerkConfig() {
    updateClerkDebug({ stage: "config:start" });
    if (asString(clerkRuntimeConfig.publishableKey) && asString(clerkRuntimeConfig.signInUrl)) {
      updateClerkDebug({ stage: "config:inline" });
      return true;
    }
    if (!clerkConfigPromise) {
      clerkConfigPromise = (async () => {
        try {
          const response = await fetch("/api/clerk-config", { cache: "no-store" });
          if (!response.ok) return false;
          const payload = await response.json().catch(() => ({}));
          applyClerkConfig(payload);
          updateClerkDebug({
            stage: "config:fetched",
            signInUrl: clerkRuntimeConfig.signInUrl || "",
            hasPublishableKey: Boolean(asString(clerkRuntimeConfig.publishableKey)),
          });
          return Boolean(asString(clerkRuntimeConfig.publishableKey));
        } catch {
          updateClerkDebug({ stage: "config:error" });
          return false;
        }
      })();
    }
    await clerkConfigPromise;
    return Boolean(asString(clerkRuntimeConfig.publishableKey));
  }

  function normalizedPathname() {
    const raw = asString(window.location.pathname);
    if (!raw) return "/";
    if (raw === "/") return "/";
    return raw.replace(/\/+$/, "") || "/";
  }

  function isDashboardRoute() {
    const pathname = normalizedPathname();
    return pathname === VIEW_DASHBOARD_PATH || pathname === LEGACY_DASHBOARD_PATH;
  }

  function isLegacyRunRoute() {
    return normalizedPathname() === LEGACY_RUN_ROUTE_PATH;
  }

  function isRunWorkspaceRoute() {
    return isDashboardRoute() || isLegacyRunRoute();
  }

  function isPricingRoute() {
    return normalizedPathname() === BUY_CREDITS_PATH;
  }

  function isMarketingPage() {
    return document.body && document.body.classList.contains("page-marketing");
  }

  function normalizeCreditPlanKey(value) {
    const raw = asString(value).toLowerCase();
    return CREDIT_PLAN_KEYS.includes(raw) ? raw : "";
  }

  function getAppOrigin() {
    if (typeof window !== "undefined" && window.location && window.location.origin) {
      return window.location.origin;
    }
    return "https://www.krafthaus.app";
  }

  function parseSameOriginUrl(value) {
    const raw = asString(value);
    if (!raw) return "";
    try {
      const parsed = new URL(raw, getAppOrigin());
      return parsed.origin === getAppOrigin() ? parsed.toString() : "";
    } catch {
      return "";
    }
  }

  function buildAbsoluteAppUrl(path = "/") {
    try {
      return new URL(path, getAppOrigin()).toString();
    } catch {
      const normalized = path.startsWith("/") ? path : `/${path}`;
      return `${getAppOrigin()}${normalized}`;
    }
  }

  function buildDashboardEntryUrl({ checkoutPlan = "", returnUrl = "" } = {}) {
    const target = new URL(VIEW_DASHBOARD_PATH, getAppOrigin());
    const planKey = normalizeCreditPlanKey(checkoutPlan);
    const safeReturnUrl = parseSameOriginUrl(returnUrl);
    if (planKey) {
      target.searchParams.set(CREDIT_CHECKOUT_QUERY_PARAM, planKey);
    }
    if (safeReturnUrl && safeReturnUrl !== target.toString()) {
      target.searchParams.set(RETURN_TO_QUERY_PARAM, safeReturnUrl);
    }
    return target.toString();
  }

  function getPendingCheckoutPlanFromUrl() {
    if (typeof window === "undefined") return "";
    try {
      const current = new URL(window.location.href);
      return normalizeCreditPlanKey(current.searchParams.get(CREDIT_CHECKOUT_QUERY_PARAM));
    } catch {
      return "";
    }
  }

  function getRequestedReturnUrl() {
    const checkoutPlan = getPendingCheckoutPlanFromUrl();
    if (checkoutPlan) {
      return buildDashboardEntryUrl({ checkoutPlan });
    }
    if (typeof window === "undefined") return "";
    try {
      const current = new URL(window.location.href);
      return parseSameOriginUrl(current.searchParams.get(RETURN_TO_QUERY_PARAM));
    } catch {
      return "";
    }
  }

  function syncAuthIntent({ checkoutPlan = "", returnUrl = "" } = {}) {
    const planKey = normalizeCreditPlanKey(checkoutPlan);
    const safeReturnUrl = parseSameOriginUrl(returnUrl);

    if (typeof window !== "undefined") {
      try {
        if (planKey) {
          window.sessionStorage.setItem(PENDING_CHECKOUT_STORAGE_KEY, planKey);
        } else {
          window.sessionStorage.removeItem(PENDING_CHECKOUT_STORAGE_KEY);
        }
      } catch {
        // Ignore storage access issues and rely on URL state.
      }
    }

    if (!isDashboardRoute()) return;

    try {
      const current = new URL(window.location.href);
      if (planKey) {
        current.searchParams.set(CREDIT_CHECKOUT_QUERY_PARAM, planKey);
        current.searchParams.delete(RETURN_TO_QUERY_PARAM);
      } else if (safeReturnUrl) {
        current.searchParams.delete(CREDIT_CHECKOUT_QUERY_PARAM);
        current.searchParams.set(RETURN_TO_QUERY_PARAM, safeReturnUrl);
      } else {
        current.searchParams.delete(CREDIT_CHECKOUT_QUERY_PARAM);
        current.searchParams.delete(RETURN_TO_QUERY_PARAM);
      }
      window.history.replaceState(window.history.state || {}, "", `${current.pathname}${current.search}${current.hash}`);
    } catch {
      // Keep current URL when parsing fails.
    }
  }

  function clearAuthIntent() {
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage.removeItem(PENDING_CHECKOUT_STORAGE_KEY);
      } catch {
        // Ignore storage access issues.
      }
    }

    try {
      const current = new URL(window.location.href);
      if (
        !current.searchParams.has(CREDIT_CHECKOUT_QUERY_PARAM) &&
        !current.searchParams.has(RETURN_TO_QUERY_PARAM)
      ) {
        return;
      }
      current.searchParams.delete(CREDIT_CHECKOUT_QUERY_PARAM);
      current.searchParams.delete(RETURN_TO_QUERY_PARAM);
      window.history.replaceState(window.history.state || {}, "", `${current.pathname}${current.search}${current.hash}`);
    } catch {
      // Keep current URL when parsing fails.
    }
  }

  function getPendingCheckoutPlan() {
    const fromUrl = getPendingCheckoutPlanFromUrl();
    if (fromUrl) return fromUrl;
    if (typeof window === "undefined") return "";
    try {
      return normalizeCreditPlanKey(window.sessionStorage.getItem(PENDING_CHECKOUT_STORAGE_KEY));
    } catch {
      return "";
    }
  }

  function getPaymentResultFromUrl() {
    if (typeof window === "undefined") return "";
    try {
      const current = new URL(window.location.href);
      const value = asString(current.searchParams.get(PAYMENT_RESULT_QUERY_PARAM)).toLowerCase();
      return value === "success" || value === "complete" || value === "completed" ? "success" : "";
    } catch {
      return "";
    }
  }

  function renderPaymentResultBanner(refs) {
    const banner = refs && refs.paymentBannerEl;
    if (!banner) return;
    const shouldShow = isDashboardRoute() && getPaymentResultFromUrl() === "success";
    banner.hidden = !shouldShow;
  }

  function shouldAutoloadDashboardAuth() {
    return isDashboardRoute();
  }

  function clearPendingSyncRetry() {
    pendingSyncRetryCount = 0;
    if (pendingSyncRetryTimer) {
      window.clearTimeout(pendingSyncRetryTimer);
      pendingSyncRetryTimer = 0;
    }
  }

  function schedulePendingSyncRetry() {
    if (typeof window === "undefined" || signOutInFlight) return;
    if (pendingSyncRetryTimer || pendingSyncRetryCount >= 3) return;
    const delayMs = pendingSyncRetryCount === 0 ? 1800 : pendingSyncRetryCount === 1 ? 3200 : 5200;
    pendingSyncRetryCount += 1;
    pendingSyncRetryTimer = window.setTimeout(async () => {
      pendingSyncRetryTimer = 0;
      if (isDashboardRoute()) {
        await refreshAuthAndDashboard();
        return;
      }
      await refreshAuthStateOnly();
    }, delayMs);
  }

  function formatUserLabel(user) {
    if (!user || typeof user !== "object") return "Signed in";
    const firstName = asString(user.firstName);
    if (firstName) return firstName;
    const fullName = asString(user.fullName);
    if (fullName) return fullName.split(/\s+/)[0] || "Signed in";
    const email =
      asString(user?.primaryEmailAddress?.emailAddress) ||
      asString(user?.emailAddresses?.[0]?.emailAddress);
    if (email) return email;
    return "Signed in";
  }

  function toShortDate(value) {
    const raw = asString(value);
    if (!raw) return "";
    const date = new Date(raw);
    if (!Number.isFinite(date.getTime())) return "";
    try {
      return new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }).format(date);
    } catch {
      return raw.slice(0, 10);
    }
  }

  function formatRelativeElapsed(value) {
    const targetMs = parseTimestamp(value);
    if (!targetMs) return "";
    const diffMs = Math.max(0, Date.now() - targetMs);
    if (diffMs < 45 * 1000) return "just now";
    if (diffMs < 60 * 60 * 1000) {
      return `${Math.max(1, Math.round(diffMs / (60 * 1000)))}m ago`;
    }
    if (diffMs < 24 * 60 * 60 * 1000) {
      return `${Math.max(1, Math.round(diffMs / (60 * 60 * 1000)))}h ago`;
    }
    return `${Math.max(1, Math.round(diffMs / (24 * 60 * 60 * 1000)))}d ago`;
  }

  function formatElapsedPrefix(prefix, value) {
    const relative = formatRelativeElapsed(value);
    if (!relative) return "";
    if (relative === "just now") return `${prefix} just now.`;
    return `${prefix} ${relative}.`;
  }

  function getSignInReturnUrl() {
    const requestedReturnUrl = getRequestedReturnUrl();
    if (requestedReturnUrl) return requestedReturnUrl;
    const current = asString(window.location.href);
    if (!current) return "https://www.krafthaus.app/workspace";
    try {
      const parsed = new URL(current);
      if (parsed.hostname === "www.krafthaus.app" || parsed.hostname === "krafthaus.app") {
        return `${parsed.origin}${VIEW_DASHBOARD_PATH}`;
      }
    } catch {
      // Keep current URL fallback below.
    }
    return current;
  }

  function buildAllowedRedirectOrigins() {
    const origins = new Set();
    if (typeof window !== "undefined" && window.location && window.location.origin) {
      origins.add(window.location.origin);
    }
    origins.add("https://www.krafthaus.app");
    origins.add("https://krafthaus.app");
    return Array.from(origins);
  }

  function buildSignInOptions(returnUrl = getSignInReturnUrl()) {
    const readyReturnUrl = asString(returnUrl) || getSignInReturnUrl();
    return {
      returnUrl: readyReturnUrl,
      signInForceRedirectUrl: readyReturnUrl,
      signUpForceRedirectUrl: readyReturnUrl,
      signInFallbackRedirectUrl: readyReturnUrl,
      signUpFallbackRedirectUrl: readyReturnUrl,
      forceRedirectUrl: readyReturnUrl,
      fallbackRedirectUrl: readyReturnUrl,
    };
  }

  function buildClerkManagedSignInUrl(signInOptions = buildSignInOptions()) {
    if (!window.Clerk || typeof window.Clerk.buildSignInUrl !== "function") return "";
    const {
      returnUrl: _returnUrl,
      ...clerkSignInOptions
    } = signInOptions;
    try {
      const builtUrl = asString(window.Clerk.buildSignInUrl(clerkSignInOptions));
      if (!builtUrl) return "";
      return new URL(builtUrl, window.location.origin).toString();
    } catch {
      return "";
    }
  }

  function buildFallbackSignInUrl(currentHref = window.location.href) {
    const returnUrl = asString(currentHref) || getSignInReturnUrl();
    const signInOptions = buildSignInOptions(returnUrl);
    const clerkManagedUrl = buildClerkManagedSignInUrl(signInOptions);
    if (clerkManagedUrl) return clerkManagedUrl;

    const signInUrl = resolveSignInFallback();
    if (!signInUrl) return returnUrl;
    try {
      const redirectTarget = new URL(returnUrl, window.location.origin);
      if (isSatelliteClerkFlow() && !redirectTarget.searchParams.has("__clerk_synced")) {
        redirectTarget.searchParams.set("__clerk_synced", "false");
      }

      const target = new URL(signInUrl);
      target.searchParams.set("redirect_url", redirectTarget.toString());
      return target.toString();
    } catch {
      return signInUrl;
    }
  }

  function hasClerkSyncMarker() {
    if (typeof window === "undefined") return false;
    try {
      const current = new URL(window.location.href);
      return Array.from(current.searchParams.keys()).some((key) => asString(key).startsWith("__clerk"));
    } catch {
      return false;
    }
  }

  function resolveSignUpFallback() {
    const signInUrl = resolveSignInFallback();
    if (!signInUrl) return "";
    return signInUrl.replace(/\/sign-in\/?$/i, "/sign-up");
  }

  function buildClerkLoadOptions() {
    const publishableKey = asString(clerkRuntimeConfig.publishableKey);
    const signInUrl = resolveSignInFallback();
    const signUpUrl = resolveSignUpFallback();
    const options = {
      publishableKey,
      signInUrl,
      signUpUrl,
      allowedRedirectOrigins: buildAllowedRedirectOrigins(),
    };

    try {
      const clerkDomain = deriveClerkDomainFromRuntime();
      if (isSatelliteClerkFlow() && clerkDomain) {
        options.isSatellite = true;
        options.domain = clerkDomain;
        options.satelliteAutoSync = false;
      }
    } catch {
      // Keep base options only.
    }

    return options;
  }

  function bindClerkListener() {
    if (clerkListenerBound || !window.Clerk || typeof window.Clerk.addListener !== "function") return;
    clerkListenerBound = true;
    window.Clerk.addListener(() => {
      void scheduleClerkAuthRefresh();
    });
  }

  function unmountDashboardSignIn() {
    if (!mountedDashboardSignIn || !window.Clerk || typeof window.Clerk.unmountSignIn !== "function") return;
    try {
      window.Clerk.unmountSignIn(document.getElementById("dashboard-clerk-signin"));
    } catch {
      // Ignore cleanup errors.
    }
    mountedDashboardSignIn = false;
  }

  function unmountMarketingSignIn() {
    if (!mountedMarketingSignIn || !window.Clerk || typeof window.Clerk.unmountSignIn !== "function") return;
    try {
      window.Clerk.unmountSignIn(document.getElementById("marketing-clerk-signin"));
    } catch {
      // Ignore cleanup errors.
    }
    mountedMarketingSignIn = false;
  }

  function mountDashboardSignIn(signInOptions = buildSignInOptions()) {
    if (!isDashboardRoute() || !window.Clerk || typeof window.Clerk.mountSignIn !== "function") return false;
    const node = document.getElementById("dashboard-clerk-signin");
    if (!node) return false;
    try {
      node.innerHTML = "";
      window.Clerk.mountSignIn(node, signInOptions);
      mountedDashboardSignIn = true;
      updateClerkDebug({ mountStatus: "mounted", mountNodeChildren: node.childElementCount });
      return true;
    } catch (error) {
      mountedDashboardSignIn = false;
      updateClerkDebug({
        mountStatus: "error",
        mountError: error && error.message ? error.message : String(error || "unknown"),
      });
      return false;
    }
  }

  function renderDashboardSignInFallback() {
    const node = document.getElementById("dashboard-clerk-signin");
    if (!node || node.childElementCount || node.textContent.trim()) return false;
    node.innerHTML = `
      <div class="dashboard-signin-fallback">
        <strong>Secure sign-in is ready.</strong>
        <p>Continue sign in to load your workspace, credits, and decision history.</p>
        <button class="button primary" type="button" data-dashboard-signin-fallback="1">Continue sign in</button>
      </div>
    `;
    const button = node.querySelector("[data-dashboard-signin-fallback]");
    if (button) {
      button.addEventListener("click", async (event) => {
        event.preventDefault();
        await openSignIn();
      });
    }
    updateClerkDebug({ mountStatus: "fallback" });
    return true;
  }

  function mountDashboardSignInOrFallback(signInOptions = buildSignInOptions()) {
    const mounted = mountDashboardSignIn(signInOptions);
    window.setTimeout(
      () => {
        const refs = getDashboardRefs();
        const stillAuthOnly = Boolean(refs.cardEl && refs.cardEl.classList.contains("is-auth-only"));
        if (!isDashboardRoute() || !stillAuthOnly || authState.signedIn) return;
        renderDashboardSignInFallback();
      },
      mounted ? 1200 : 0
    );
    return mounted;
  }

  function ensureMarketingSignInModal() {
    if (typeof document === "undefined" || isDashboardRoute()) return null;
    let modal = document.getElementById("marketing-clerk-modal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "marketing-clerk-modal";
      modal.className = "marketing-clerk-modal";
      modal.hidden = true;
      modal.innerHTML = `
        <div class="marketing-clerk-modal-backdrop" data-clerk-modal-close="1"></div>
        <div class="marketing-clerk-modal-dialog" role="dialog" aria-modal="true" aria-label="Sign in">
          <button class="marketing-clerk-modal-close" type="button" aria-label="Close sign in" data-clerk-modal-close="1">&times;</button>
          <div id="marketing-clerk-signin" class="marketing-clerk-signin"></div>
        </div>
      `;
      document.body.appendChild(modal);
    }
    if (!marketingSignInEventsBound) {
      marketingSignInEventsBound = true;
      document.addEventListener("click", (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (!target.closest('[data-clerk-modal-close="1"]')) return;
        hideMarketingSignInModal();
      });
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          hideMarketingSignInModal();
        }
      });
    }
    return {
      modal,
      node: document.getElementById("marketing-clerk-signin"),
    };
  }

  function focusMarketingSignIn() {
    const node = document.getElementById("marketing-clerk-signin");
    if (!node) return false;
    const target = node.querySelector('input, button, [tabindex]:not([tabindex="-1"])');
    if (target && typeof target.focus === "function") {
      window.setTimeout(() => {
        target.focus();
      }, 60);
      return true;
    }
    return false;
  }

  function mountMarketingSignInModal(signInOptions = buildSignInOptions()) {
    if (isDashboardRoute() || !window.Clerk || typeof window.Clerk.mountSignIn !== "function") return false;
    const parts = ensureMarketingSignInModal();
    if (!parts || !parts.modal || !parts.node) return false;
    try {
      parts.node.innerHTML = "";
      applyClerkModalPresentation();
      parts.modal.hidden = false;
      window.Clerk.mountSignIn(parts.node, signInOptions);
      mountedMarketingSignIn = true;
      updateClerkDebug({ mountStatus: "marketing-mounted", mountNodeChildren: parts.node.childElementCount });
      focusMarketingSignIn();
      return true;
    } catch (error) {
      mountedMarketingSignIn = false;
      parts.modal.hidden = true;
      clearClerkModalPresentation();
      updateClerkDebug({
        mountStatus: "marketing-error",
        mountError: error && error.message ? error.message : String(error || "unknown"),
      });
      return false;
    }
  }

  function hideMarketingSignInModal() {
    const modal = document.getElementById("marketing-clerk-modal");
    const node = document.getElementById("marketing-clerk-signin");
    unmountMarketingSignIn();
    if (node) {
      node.innerHTML = "";
    }
    if (modal) {
      modal.hidden = true;
    }
    clearClerkModalPresentation();
  }

  function applyClerkModalPresentation() {
    if (typeof document === "undefined") return;
    const html = document.documentElement;
    const body = document.body;

    if (!clerkModalPresentationSnapshot) {
      clerkModalPresentationSnapshot = {
        htmlOverflow: html ? html.style.overflow : "",
        htmlBackground: html ? html.style.background : "",
        bodyOverflow: body ? body.style.overflow : "",
        bodyBackground: body ? body.style.background : "",
        bodyPaddingRight: body ? body.style.paddingRight : "",
        bodyMarginRight: body ? body.style.marginRight : "",
        bodyZoom: body ? body.style.zoom : "",
        bodyWidth: body ? body.style.width : "",
      };
    }

    if (html) {
      html.classList.add("clerk-modal-open");
      html.style.overflow = "hidden";
    }
    if (body) {
      body.classList.add("clerk-modal-open");
      body.style.overflow = "hidden";
      body.style.paddingRight = "0";
      body.style.marginRight = "0";
      if (body.classList.contains("page-marketing")) {
        body.style.zoom = "1";
        body.style.width = "100%";
      }
    }
  }

  function clearClerkModalPresentation() {
    if (typeof document === "undefined") return;
    const html = document.documentElement;
    const body = document.body;

    if (html) {
      html.classList.remove("clerk-modal-open");
    }
    if (body) {
      body.classList.remove("clerk-modal-open");
    }

    if (clerkModalPresentationSnapshot) {
      if (html) {
        html.style.overflow = clerkModalPresentationSnapshot.htmlOverflow;
        html.style.background = clerkModalPresentationSnapshot.htmlBackground;
      }
      if (body) {
        body.style.overflow = clerkModalPresentationSnapshot.bodyOverflow;
        body.style.background = clerkModalPresentationSnapshot.bodyBackground;
        body.style.paddingRight = clerkModalPresentationSnapshot.bodyPaddingRight;
        body.style.marginRight = clerkModalPresentationSnapshot.bodyMarginRight;
        body.style.zoom = clerkModalPresentationSnapshot.bodyZoom;
        body.style.width = clerkModalPresentationSnapshot.bodyWidth;
      }
      clerkModalPresentationSnapshot = null;
    } else if (html) {
      html.style.overflow = "";
      html.style.background = "";
      if (body) {
        body.style.overflow = "";
        body.style.background = "";
        body.style.paddingRight = "";
        body.style.marginRight = "";
        body.style.zoom = "";
        body.style.width = "";
      }
    }
  }

  function syncClerkModalPresentation() {
    if (typeof document === "undefined") {
      return false;
    }

    const hasStandaloneModal = Boolean(
      document.querySelector(
        [
          '#clerk-components .cl-rootBox',
          '#clerk-components [class*="cl-rootBox"]',
          '.cl-modalBackdrop',
          '[class*="cl-modalBackdrop"]',
          '.cl-modalContent',
          '[class*="cl-modalContent"]',
          '.cl-userProfile-root',
          '[class*="cl-userProfile-root"]',
          '.cl-userProfile-rootBox',
          '[class*="cl-userProfile-rootBox"]',
        ].join(", ")
      )
    );

    if (!hasStandaloneModal) {
      clearClerkModalPresentation();
      return false;
    }

    document.documentElement.classList.add("clerk-modal-open");
    if (document.body) {
      document.body.classList.add("clerk-modal-open");
    }
    return true;
  }

  function ensureClerkModalPresentationWatcher() {
    return;
  }

  function scheduleClerkModalPresentationSync() {
    if (typeof document === "undefined") return;
    applyClerkModalPresentation();
    [0, 100, 250, 500, 1200, 2400].forEach((delay) => {
      window.setTimeout(() => {
        syncClerkModalPresentation();
      }, delay);
    });
  }

  function focusDashboardSignIn() {
    const node = document.getElementById("dashboard-clerk-signin");
    if (!node) return false;
    if (typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    const target = node.querySelector('input, button, [tabindex]:not([tabindex="-1"])');
    if (target && typeof target.focus === "function") {
      window.setTimeout(() => {
        target.focus();
      }, 60);
      return true;
    }
    return false;
  }

  async function ensureClerkScript() {
    updateClerkDebug({ stage: "script:start" });
    if (window.Clerk) return true;
    const hasConfig = await ensureClerkConfig();
    const publishableKey = asString(clerkRuntimeConfig.publishableKey);
    const scriptSrc = resolveClerkScriptSrc();
    if (!hasConfig || !publishableKey) return false;
    if (!clerkScriptPromise) {
      clerkScriptPromise = new Promise((resolve) => {
        let settled = false;
        const finish = (ok) => {
          if (settled) return;
          settled = true;
          resolve(Boolean(ok));
        };
        const finishFromWindow = () => finish(Boolean(window.Clerk));
        const existing =
          document.querySelector('script[data-krafthaus-clerk-script="1"]') ||
          document.querySelector(`script[src="${scriptSrc}"]`);
        if (existing) {
          applyClerkScriptAttributes(existing, publishableKey);
          if (window.Clerk) {
            finish(true);
            return;
          }
          existing.addEventListener("load", finishFromWindow, { once: true });
          existing.addEventListener("error", () => finish(false), { once: true });
          window.setTimeout(() => finish(Boolean(window.Clerk)), 4500);
          return;
        }
        const script = document.createElement("script");
        script.src = scriptSrc;
        script.async = true;
        script.crossOrigin = "anonymous";
        applyClerkScriptAttributes(script, publishableKey);
        script.addEventListener("load", finishFromWindow, { once: true });
        script.addEventListener("error", () => finish(false), { once: true });
        document.head.appendChild(script);
        window.setTimeout(() => finish(Boolean(window.Clerk)), 4500);
      });
    }
    const loaded = await clerkScriptPromise;
    updateClerkDebug({ stage: loaded ? "script:loaded" : "script:missing", clerkPresent: Boolean(window.Clerk) });
    return Boolean(loaded && window.Clerk);
  }

  async function ensureClerkReady() {
    updateClerkDebug({ stage: "ready:start" });
    const hasScript = await ensureClerkScript();
    if (!hasScript || !window.Clerk) {
      updateClerkDebug({ stage: "ready:no-script", hasScript });
      return false;
    }
    const publishableKey = asString(clerkRuntimeConfig.publishableKey);
    if (!publishableKey) {
      updateClerkDebug({ stage: "ready:no-key" });
      return false;
    }
    if (!window.Clerk.loaded && typeof window.Clerk.load === "function") {
      let timeoutId = 0;
      try {
        await Promise.race([
          window.Clerk.load(buildClerkLoadOptions()),
          new Promise((_, reject) => {
            timeoutId = window.setTimeout(() => reject(new Error("clerk_load_timeout")), CLERK_LOAD_TIMEOUT_MS);
          }),
        ]);
      } catch (error) {
        updateClerkDebug({
          stage:
            error && error.message === "clerk_load_timeout"
              ? "ready:load-timeout"
              : "ready:load-error",
          loadError: error && error.message ? error.message : String(error || "unknown"),
        });
        return false;
      } finally {
        if (timeoutId) {
          window.clearTimeout(timeoutId);
        }
      }
    }
    bindClerkListener();
    updateClerkDebug({
      stage: "ready:done",
      clerkLoaded: Boolean(window.Clerk.loaded),
      hasUser: Boolean(window.Clerk.user),
      hasSession: Boolean(window.Clerk.session),
      mountSignInType: typeof window.Clerk.mountSignIn,
    });
    return Boolean(window.Clerk.loaded || window.Clerk.user || window.Clerk.session);
  }

  async function getClerkToken(timeoutMs = CLERK_TOKEN_TIMEOUT_MS) {
    if (!window.Clerk || !window.Clerk.session || typeof window.Clerk.session.getToken !== "function") {
      return "";
    }
    const cachedToken =
      asString(window.Clerk.session?.lastActiveToken?.jwt) ||
      asString(
        typeof window.Clerk.session?.lastActiveToken?.getRawString === "function"
          ? window.Clerk.session.lastActiveToken.getRawString()
          : ""
      ) ||
      asString(
        typeof window.Clerk.session?.lastActiveToken?.toString === "function"
          ? window.Clerk.session.lastActiveToken.toString()
          : ""
      );
    if (cachedToken) {
      return cachedToken;
    }
    let timeoutId = 0;
    try {
      const token = await Promise.race([
        window.Clerk.session.getToken(),
        new Promise((resolve) => {
          timeoutId = window.setTimeout(() => resolve(""), timeoutMs);
        }),
      ]);
      return asString(token);
    } catch {
      return "";
    } finally {
      if (timeoutId) {
        window.clearTimeout(timeoutId);
      }
    }
  }

  async function hydrateClerkUser(timeoutMs = CLERK_USER_RELOAD_TIMEOUT_MS) {
    const currentCredits = readClientCreditsFromClerkState();
    if (!window.Clerk || !window.Clerk.user || typeof window.Clerk.user.reload !== "function") {
      return currentCredits;
    }

    const now = Date.now();
    if (
      clerkUserHydrationPromise ||
      (Number.isFinite(currentCredits) &&
        currentCredits >= 0 &&
        now - lastClerkUserHydrationAt < CLERK_USER_RELOAD_COOLDOWN_MS)
    ) {
      return clerkUserHydrationPromise || currentCredits;
    }

    clerkUserHydrationPromise = (async () => {
      let timeoutId = 0;
      muteClerkListenerRefreshUntil = Date.now() + CLERK_LISTENER_MUTE_WINDOW_MS;
      try {
        await Promise.race([
          window.Clerk.user.reload(),
          new Promise((resolve) => {
            timeoutId = window.setTimeout(resolve, timeoutMs);
          }),
        ]);
      } catch {
        // Keep using whatever Clerk user payload is already available.
      } finally {
        if (timeoutId) {
          window.clearTimeout(timeoutId);
        }
        lastClerkUserHydrationAt = Date.now();
      }

      return readClientCreditsFromClerkState();
    })();

    try {
      return await clerkUserHydrationPromise;
    } finally {
      clerkUserHydrationPromise = null;
    }
  }

  async function fetchDashboardSummaryPayload(token) {
    const fallbackPayload = buildDashboardClientFallbackPayload();

    try {
      async function requestDashboardPayload(headers) {
        let timeoutId = 0;
        const controller = typeof AbortController === "function" ? new AbortController() : null;
        try {
          if (controller) {
            timeoutId = window.setTimeout(() => controller.abort(), DASHBOARD_SUMMARY_TIMEOUT_MS);
          }
          const response = await fetch("/api/dashboard-summary", {
            cache: "no-store",
            credentials: "same-origin",
            headers,
            signal: controller ? controller.signal : undefined,
          });
          if (!response.ok) return null;
          const payload = await response.json().catch(() => null);
          if (!payload || payload.ok === false) return null;
          payload.decisions = mergePendingWorkspaceRuns(payload.decisions);
          return payload;
        } catch {
          return null;
        } finally {
          if (timeoutId) {
            window.clearTimeout(timeoutId);
          }
        }
      }

      const headers = {};
      if (token) {
        headers.Authorization = `Bearer ${token}`;
        headers["x-clerk-session"] = token;
      }
      const payload = await requestDashboardPayload(headers);

      if (!payload) {
        return fallbackPayload;
      }

      payload.credits_remaining = resolveEffectiveCredits(payload.credits_remaining, payload.decisions);
      return payload;
    } catch {
      return fallbackPayload;
    }
  }

  function cacheCheckoutLinksFromDom() {
    document.querySelectorAll("[data-credit-checkout]").forEach((node) => {
      const planKey = normalizeCreditPlanKey(node.getAttribute("data-credit-checkout"));
      if (!planKey) return;
      const checkoutUrl = stripCheckoutIdentityParams(
        asString(node.dataset.checkoutUrl) || asString(node.getAttribute("href"))
      );
      if (!checkoutUrl) return;
      node.dataset.checkoutUrl = checkoutUrl;
      creditCheckoutLinks[planKey] = checkoutUrl;
    });
  }

  async function resolveCreditCheckoutUrl(planKey) {
    const normalizedPlan = normalizeCreditPlanKey(planKey);
    if (!normalizedPlan) return "";
    if (asString(creditCheckoutLinks[normalizedPlan])) {
      return creditCheckoutLinks[normalizedPlan];
    }
    cacheCheckoutLinksFromDom();
    if (asString(creditCheckoutLinks[normalizedPlan])) {
      return creditCheckoutLinks[normalizedPlan];
    }
    await applyCheckoutLinks();
    return asString(creditCheckoutLinks[normalizedPlan]);
  }

  async function openSignIn(options = {}) {
    const checkoutPlan = normalizeCreditPlanKey(options && options.checkoutPlan);
    const returnUrl = parseSameOriginUrl(options && options.returnUrl);
    const dashboardEntryUrl = buildDashboardEntryUrl({
      checkoutPlan,
      returnUrl: checkoutPlan ? "" : returnUrl,
    });
    const effectiveReturnUrl = checkoutPlan ? dashboardEntryUrl : returnUrl || buildDashboardEntryUrl();

    syncAuthIntent({ checkoutPlan, returnUrl: checkoutPlan ? "" : returnUrl });
    window.location.assign(buildFallbackSignInUrl(effectiveReturnUrl));
    return true;
  }

  async function openUserProfile() {
    const returnUrl = buildAbsoluteAppUrl(normalizedPathname() || VIEW_DASHBOARD_PATH);
    const ready = await ensureClerkReady();
    if (!ready || !window.Clerk) {
      await openSignIn({ returnUrl });
      return false;
    }
    if (!window.Clerk.user) {
      await openSignIn({ returnUrl });
      return false;
    }

    try {
      scheduleClerkModalPresentationSync();
      if (typeof window.Clerk.openUserProfile === "function") {
        const result = window.Clerk.openUserProfile();
        if (result && typeof result.then === "function") {
          await Promise.race([
            result,
            new Promise((_, reject) => {
              window.setTimeout(() => reject(new Error("clerk_profile_timeout")), 4000);
            }),
          ]);
        }
        await refreshAuthStateOnly();
        return true;
      }

      if (typeof window.Clerk.redirectToUserProfile === "function") {
        await window.Clerk.redirectToUserProfile();
        return true;
      }
    } catch (error) {
      console.error("Error opening Clerk profile:", error);
      try {
        if (typeof window.Clerk.redirectToUserProfile === "function") {
          await window.Clerk.redirectToUserProfile();
          return true;
        }
      } catch (redirectError) {
        console.error("Error redirecting to Clerk profile:", redirectError);
      }
    }

    await openSignIn({ returnUrl });
    return false;
  }

  async function signOutToApp(redirectUrl = buildAbsoluteAppUrl("/")) {
    const safeRedirectUrl = parseSameOriginUrl(redirectUrl) || buildAbsoluteAppUrl("/");
    const refs = getDashboardRefs();
    signOutInFlight = true;
    clearAuthIntent();
    try {
      const current = new URL(window.location.href);
      if (current.searchParams.has("run")) {
        current.searchParams.delete("run");
        window.history.replaceState(window.history.state || {}, "", `${current.pathname}${current.search}${current.hash}`);
      }
    } catch {
      // Keep the current URL when parsing fails.
    }
    clearPendingSyncRetry();
    clearPersistedAuthHint();
    emitAuthState(buildAuthState());

    if (refs.ready) {
      refs.authStatusEl.textContent = "Signing out...";
      renderSignedOutState(refs, { mountSignIn: false });
      clearDashboardAuthPending();
      setDashboardRouteReady(false);
    }

    let signOutToken = "";
    try {
      signOutToken = await getClerkToken();
    } catch (error) {
      console.error("Error resolving Clerk token for sign-out:", error);
    }

    try {
      const headers = {};
      if (signOutToken) {
        headers.Authorization = `Bearer ${signOutToken}`;
        headers["x-clerk-session"] = signOutToken;
      }
      await fetch("/api/sign-out", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers,
      });
    } catch (error) {
      console.error("Error signing out of app session:", error);
    }

    try {
      const clerkSessionId = asString(window.Clerk && window.Clerk.session && window.Clerk.session.id);
      const hasLiveClerkUser = Boolean(window.Clerk && window.Clerk.user && clerkSessionId);
      if (hasLiveClerkUser && typeof window.Clerk.signOut === "function") {
        await window.Clerk.signOut({
          sessionId: clerkSessionId,
          redirectUrl: safeRedirectUrl,
        });
        return true;
      }
    } catch (error) {
      console.error("Error signing out of Clerk session:", error);
    }

    clearPersistedAuthHint();
    emitAuthState(buildAuthState());

    try {
      const currentUrl = new URL(window.location.href);
      const targetUrl = new URL(safeRedirectUrl, getAppOrigin());
      if (currentUrl.origin !== targetUrl.origin || currentUrl.pathname !== targetUrl.pathname || currentUrl.search !== targetUrl.search) {
        window.location.assign(targetUrl.toString());
        return true;
      }
    } catch {
      window.location.assign(safeRedirectUrl);
      return true;
    }

    signOutInFlight = false;
    await refreshAuthAndDashboard();
    return true;
  }

  async function handlePrimaryNavSignIn(event) {
    if (event && event.defaultPrevented) return;
    if (event && event.button !== undefined && event.button !== 0) return;
    if (event && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;

    if (event) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }

    const hint = readPersistedAuthHint();
    if (authState.signedIn || (hint && hint.signedIn)) {
      if (!isDashboardRoute()) {
        window.location.assign(VIEW_DASHBOARD_PATH);
        return;
      }
      if (hasClerkSyncMarker()) {
        await refreshAuthAndDashboard();
      }
      return;
    }

    await openSignIn();
  }

  function handleInlineSignIn(event) {
    void handlePrimaryNavSignIn(event);
    return false;
  }

  function bindSignInTriggers() {
    document.querySelectorAll('[data-auth-nav-link="true"]').forEach((node) => {
      if (!node || node.dataset.signInTriggerBound === "1") return;
      node.dataset.signInTriggerBound = "1";
      node.addEventListener("click", handlePrimaryNavSignIn, true);
    });
  }

  function renderNavAuthState(state) {
    document.querySelectorAll('[data-auth-intent="signin"]').forEach((node) => {
      if (!node) return;
      if (!node.dataset.signedOutLabel) {
        node.dataset.signedOutLabel = asString(node.textContent) || "Sign in";
      }
      node.textContent = state.signedIn ? "Workspace" : node.dataset.signedOutLabel;
      node.setAttribute("href", VIEW_DASHBOARD_PATH);
      if (state.signedIn && state.userLabel) {
        node.setAttribute("aria-label", `Workspace for ${state.userLabel}`);
      } else {
        node.setAttribute("aria-label", node.dataset.signedOutLabel);
      }
    });
  }

  async function applyCheckoutLinks() {
    try {
      const response = await fetch("/api/credit-config", { cache: "no-store" });
      if (!response.ok) return;
      const payload = await response.json().catch(() => ({}));
      const plans = payload && payload.plans && typeof payload.plans === "object" ? payload.plans : {};
      const planMap = {
        one: plans.one && asString(plans.one.checkout_url),
        five: plans.five && asString(plans.five.checkout_url),
        ten: plans.ten && asString(plans.ten.checkout_url),
      };
      document.querySelectorAll("[data-credit-checkout]").forEach((node) => {
        const key = asString(node.getAttribute("data-credit-checkout"));
        const url = planMap[key];
        if (!url) return;
        const baseUrl = stripCheckoutIdentityParams(url);
        node.dataset.checkoutUrl = baseUrl;
        node.setAttribute("href", buildCreditCheckoutUrl(baseUrl, authState));
      });
    } catch {
      // Keep static checkout links.
    }
    cacheCheckoutLinksFromDom();
  }

  function stripCheckoutIdentityParams(rawUrl = "") {
    const url = asString(rawUrl);
    if (!url) return "";
    try {
      const parsed = new URL(url, window.location.href);
      if (parsed.hostname === "buy.stripe.com") {
        parsed.searchParams.delete("client_reference_id");
        parsed.searchParams.delete("prefilled_email");
      }
      return parsed.toString();
    } catch {
      return url;
    }
  }

  function buildCreditCheckoutUrl(rawUrl = "", state = authState) {
    const url = stripCheckoutIdentityParams(rawUrl);
    if (!url || !state || !state.signedIn) return url;
    try {
      const parsed = new URL(url, window.location.href);
      if (parsed.hostname !== "buy.stripe.com") return url;
      const userId = asString(state.clerkUserId);
      const email = asString(state.clerkEmail).toLowerCase();
      if (/^[A-Za-z0-9_-]{1,200}$/.test(userId)) {
        parsed.searchParams.set("client_reference_id", userId);
      }
      if (email.includes("@")) {
        parsed.searchParams.set("prefilled_email", email);
      }
      return parsed.toString();
    } catch {
      return url;
    }
  }

  function setAuthReturnUrl(id, returnUrl) {
    const el = document.getElementById(id);
    if (!el) return;
    const safeReturnUrl = parseSameOriginUrl(returnUrl);
    if (safeReturnUrl) {
      el.dataset.authReturnUrl = safeReturnUrl;
    } else {
      delete el.dataset.authReturnUrl;
    }
  }

  function setPricingCheckoutState(state) {
    document.querySelectorAll("[data-credit-checkout]").forEach((node) => {
      const planKey = normalizeCreditPlanKey(node.getAttribute("data-credit-checkout"));
      if (!planKey) return;
      if (!node.dataset.checkoutLabel) {
        node.dataset.checkoutLabel = asString(node.textContent) || "Buy credits";
      }
      const checkoutUrl = asString(node.dataset.checkoutUrl) || asString(creditCheckoutLinks[planKey]);
      if (checkoutUrl) {
        node.dataset.checkoutUrl = checkoutUrl;
        creditCheckoutLinks[planKey] = checkoutUrl;
      }

      if (state.signedIn) {
        node.textContent = node.dataset.checkoutLabel;
        if (checkoutUrl) {
          node.setAttribute("href", buildCreditCheckoutUrl(checkoutUrl, state));
        }
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
        return;
      }

      node.textContent = "Sign in to buy";
      node.setAttribute("href", buildDashboardEntryUrl({ checkoutPlan: planKey }));
      node.removeAttribute("target");
      node.removeAttribute("rel");
    });
  }

  async function handleCreditCheckoutClick(event) {
    if (event.defaultPrevented) return;
    if (event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const target = event.currentTarget;
    const planKey = normalizeCreditPlanKey(target && target.getAttribute("data-credit-checkout"));
    if (!planKey || authState.signedIn) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    await openSignIn({ checkoutPlan: planKey });
  }

  function bindCreditCheckoutCtas() {
    document.querySelectorAll("[data-credit-checkout]").forEach((node) => {
      if (!node || node.dataset.creditCheckoutBound === "1") return;
      node.dataset.creditCheckoutBound = "1";
      node.addEventListener("click", handleCreditCheckoutClick, true);
    });
  }

  async function consumePendingCheckoutIfNeeded(state) {
    if (!state || !state.signedIn || checkoutRedirectInFlight) return;
    const pendingPlan = getPendingCheckoutPlan();
    if (!pendingPlan) return;

    checkoutRedirectInFlight = true;
    const checkoutUrl = buildCreditCheckoutUrl(await resolveCreditCheckoutUrl(pendingPlan), state);
    clearAuthIntent();

    if (checkoutUrl) {
      window.location.assign(checkoutUrl);
      return;
    }

    window.location.assign(BUY_CREDITS_PATH);
  }

  function formatDecisionStatus(value) {
    const raw = asString(value).toLowerCase();
    if (!raw || raw === "submitted") return "Review";
    if (raw === "delivered") return "Ready";
    if (raw === "decision_ready" || raw === "decided") return "Awaiting delivery";
    if (raw === "queued" || raw === "analysis_queued" || raw === "payment_confirmed") return "Run starting";
    if (raw === "analysis_running" || raw === "running") return "Run live";
    if (raw === "review_required_stale") return "Action needed";
    if (raw === "review_required" || raw === "blocked") return "Review";
    if (raw === "run_ready" || raw === "scope_confirmed") return "Packet locked";
    if (raw === "payment_pending") return "Awaiting credits";
    if (raw === "needs_attention") return "Needs review";
    if (raw === "failed") return "Failed";
    return raw
      .split(/[^a-z0-9]+/i)
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");
  }

  function getDecisionStatusToken(value) {
    const raw = asString(value).toLowerCase();
    if (raw === "delivered") return "delivered";
    if (raw === "decision_ready" || raw === "decided") return "ready";
    if (raw === "analysis_running" || raw === "running") return "loading";
    if (raw === "run_ready" || raw === "payment_confirmed") return "loading";
    if (raw === "review_required_stale") return "review";
    if (raw === "review_required" || raw === "blocked") return "review";
    if (raw === "needs_attention") return "attention";
    if (raw === "analysis_queued" || raw === "queued" || raw === "scope_confirmed") return "loading";
    if (raw === "payment_pending") return "awaiting";
    if (raw === "failed") return "failed";
    return "review";
  }

  function isActiveDecisionStatusToken(statusToken) {
    return ["loading", "awaiting", "review"].includes(asString(statusToken).toLowerCase());
  }

  function formatDecisionSnippet(item) {
    const rawStatus = asString(item?.status).toLowerCase();
    const statusToken = getDecisionStatusToken(item?.status);
    const explicitSnippet =
      asString(item?.outcome_snippet) ||
      asString(item?.recommendation_snippet) ||
      asString(item?.summary);
    if (explicitSnippet) return explicitSnippet;

    if (rawStatus === "analysis_running" || rawStatus === "running") {
      return "Decision run live. The memo unlocks exactly 60 minutes after the run started.";
    }
    if (rawStatus === "decision_ready" || rawStatus === "decided") {
      return "Analysis finished. The memo stays locked until the 60-minute ETA expires.";
    }
    if (rawStatus === "needs_attention") {
      return "Analysis finished, but memo delivery needs review. Review this in workspace.";
    }
    if (rawStatus === "queued" || rawStatus === "analysis_queued" || rawStatus === "payment_confirmed") {
      return "Run accepted. Krafthaus is moving this decision into live analysis now.";
    }
    if (rawStatus === "run_ready" || rawStatus === "scope_confirmed") {
      return "Packet locked. Credit confirmation or execution handoff is next before the run starts.";
    }
    if (statusToken === "awaiting") return "Packet locked. Waiting for credits to clear before the run starts.";
    if (rawStatus === "review_required_stale") {
      return "Still not started. No credit used. Continue review to fix the packet and start the run.";
    }
    if (rawStatus === "submitted") {
      return "Request received. Review happens before the run starts. The 1-hour memo ETA starts after the run goes live.";
    }
    if (statusToken === "delivered") return "Memo delivered. Review the call and move to execution.";
    if (statusToken === "review") {
      return "Not started yet. No credit used. Continue review before the run starts.";
    }
    if (statusToken === "failed") return "Needs review. Re-run this decision with updated options or constraints.";
    return "Request received. Review is next before the run starts.";
  }

  function formatDecisionTimeLabel(item) {
    const statusToken = getDecisionStatusToken(item?.status);
    const anchorValue = resolveDecisionTimelineAnchor(item);
    if (isActiveDecisionStatusToken(statusToken)) {
      const relative = formatRelativeElapsed(anchorValue);
      if (relative === "just now") return "Just now";
      if (relative) return relative;
    }
    return asString(item?.date) || toShortDate(anchorValue) || "-";
  }

  function sanitizeDecisionTitle(value, fallback = "Decision request") {
    const cleaned = asString(value)
      .replace(/\[KRAFTHAUS_CONTEXT_V1\][\s\S]*?\[\/KRAFTHAUS_CONTEXT_V1\]/gi, "")
      .replace(/\[KRAFTHAUS_CONTEXT_V1\][\s\S]*$/gi, "")
      .split(/\n+/)[0]
      .replace(/\s+/g, " ")
      .replace(/\s+\[[^\]]*$/g, "")
      .trim();
    return cleaned || fallback;
  }

  function getDecisionMemoHref(item) {
    if (getDecisionStatusToken(item?.status) !== "delivered") return "";
    return asString(item?.memo_url) || asString(item?.memoUrl);
  }

  function getDecisionAuditHref(item) {
    if (getDecisionStatusToken(item?.status) !== "delivered") return "";
    return asString(item?.audit_url) || asString(item?.auditUrl);
  }

  function getDecisionStatusHref(item) {
    const intakeId = asString(item?.id || item?.intakeId);
    if (!intakeId) return "/workspace";
    return `/workspace?status=${encodeURIComponent(intakeId)}`;
  }

  function getDecisionReviewHref(item) {
    const intakeId = asString(item?.id || item?.intakeId);
    if (!intakeId) return "/workspace?run=1";
    return `/workspace?resume=${encodeURIComponent(intakeId)}`;
  }

  function formatDecisionEtaLabel(item) {
    const rawStatus = asString(item?.status).toLowerCase();
    if (
      rawStatus !== "analysis_running" &&
      rawStatus !== "running" &&
      rawStatus !== "decision_ready" &&
      rawStatus !== "decided"
    ) {
      return "";
    }
    const etaMs = parseTimestamp(item?.deliveryEtaAt);
    const anchorMs = parseTimestamp(item?.executionStartedAt || item?.startedAt);
    const resolvedEtaMs = etaMs || (anchorMs ? anchorMs + 60 * 60 * 1000 : 0);
    if (!resolvedEtaMs) return "";
    const remainingMs = resolvedEtaMs - Date.now();
    if (remainingMs <= 0) return "ETA finalizing";
    const remainingMinutes = Math.max(1, Math.ceil(remainingMs / (60 * 1000)));
    return `ETA ${remainingMinutes}m`;
  }

  function formatSyncTimestamp(value = Date.now()) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "";
    try {
      return new Intl.DateTimeFormat("en-US", {
        hour: "numeric",
        minute: "2-digit",
      }).format(date);
    } catch {
      return "";
    }
  }

  function countDecisionsThisMonth(decisions = []) {
    if (!Array.isArray(decisions) || !decisions.length) return 0;
    const now = new Date();
    const targetYear = now.getUTCFullYear();
    const targetMonth = now.getUTCMonth();
    let count = 0;
    decisions.forEach((item) => {
      if (!["loading", "delivered"].includes(getDecisionStatusToken(item?.status))) return;
      const raw = resolveDecisionTimelineAnchor(item, { includeMonthAnchor: true });
      if (!raw) return;
      const date = new Date(raw);
      if (!Number.isFinite(date.getTime())) return;
      if (date.getUTCFullYear() === targetYear && date.getUTCMonth() === targetMonth) {
        count += 1;
      }
    });
    return count;
  }

  function buildAuthState({
    signedIn = false,
    userLabel = "",
    creditsRemaining = 0,
    decisions = [],
    hasCredits = null,
    clerkUserId = "",
    clerkEmail = "",
  } = {}) {
    const rawCredits = Number.isFinite(Number(creditsRemaining)) ? Math.max(0, Math.round(Number(creditsRemaining))) : 0;
    const safeDecisions = Array.isArray(decisions) ? decisions : [];
    const safeCredits = signedIn ? resolveEffectiveCredits(rawCredits, safeDecisions) : rawCredits;
    const safeHasCredits =
      typeof hasCredits === "boolean" ? safeCredits > 0 || hasCredits : safeCredits > 0;
    const latestStatus = safeDecisions.length ? formatDecisionStatus(safeDecisions[0]?.status) : "No decisions yet";
    const thisMonth = countDecisionsThisMonth(safeDecisions);
    return {
      signedIn: Boolean(signedIn),
      userLabel: asString(userLabel),
      creditsRemaining: safeCredits,
      hasCredits: safeHasCredits,
      clerkUserId: asString(clerkUserId),
      clerkEmail: asString(clerkEmail),
      decisions: safeDecisions,
      decisionsThisMonth: thisMonth,
      latestDecisionStatus: latestStatus,
    };
  }

  function setLink(id, { label, href }) {
    const el = document.getElementById(id);
    if (!el) return;
    if (label) {
      el.textContent = label;
    }
    if (href) {
      el.setAttribute("href", href);
    }
  }

  function setButtonVariant(el, variant = "ghost") {
    if (!el || !el.classList) return;
    el.classList.remove("primary", "ghost");
    el.classList.add(variant === "primary" ? "primary" : "ghost");
  }

  function configureCtaLink(
    id,
    { label, href, intent = "link", returnUrl = "", targetBlank = false, variant = "", trackId = "", order = "" } = {}
  ) {
    const el = document.getElementById(id);
    if (!el) return;
    if (label) {
      el.textContent = label;
    }
    if (href) {
      el.setAttribute("href", href);
    }
    if (intent) {
      el.dataset.dynamicIntent = intent;
    } else {
      delete el.dataset.dynamicIntent;
    }
    if (returnUrl) {
      el.dataset.authReturnUrl = returnUrl;
    } else {
      delete el.dataset.authReturnUrl;
    }
    if (targetBlank) {
      el.setAttribute("target", "_blank");
      el.setAttribute("rel", "noopener");
    } else {
      el.removeAttribute("target");
      el.removeAttribute("rel");
    }
    if (trackId) {
      el.setAttribute("data-track-id", trackId);
    } else {
      el.removeAttribute("data-track-id");
    }
    if (order) {
      el.style.order = String(order);
    } else {
      el.style.removeProperty("order");
    }
    if (variant) {
      setButtonVariant(el, variant);
    }
  }

  function setDashboardAuthActionAppearance(button, signedIn) {
    if (!button) return;
    setButtonVariant(button, signedIn ? "ghost" : "primary");
  }

  function setHeroActionState(state) {
    if (!state.signedIn) {
      configureCtaLink("hero-primary-cta", {
        label: "See sample brief",
        href: SAMPLE_BRIEF_PATH,
        intent: "sample",
        targetBlank: true,
        variant: "primary",
        trackId: "hero_open_sample_brief",
      });
      configureCtaLink("hero-secondary-cta", {
        label: "Pricing",
        href: BUY_CREDITS_PATH,
        intent: "link",
        variant: "ghost",
        trackId: "hero_open_pricing",
      });
      return;
    }

    if (state.hasCredits) {
      configureCtaLink("hero-primary-cta", {
        label: "Run a decision",
        href: RUN_DECISION_PATH,
        intent: "run",
        variant: "primary",
        trackId: "hero_run_decision",
        order: 2,
      });
      configureCtaLink("hero-secondary-cta", {
        label: "Buy credits",
        href: BUY_CREDITS_PATH,
        intent: "buy",
        variant: "ghost",
        trackId: "hero_buy_credits",
        order: 1,
      });
      return;
    }

    configureCtaLink("hero-primary-cta", {
      label: "Buy credits",
      href: BUY_CREDITS_PATH,
      intent: "buy",
      variant: "primary",
      trackId: "hero_buy_credits",
    });
    configureCtaLink("hero-secondary-cta", {
      label: "Open workspace",
      href: VIEW_DASHBOARD_PATH,
      intent: "link",
      variant: "ghost",
      trackId: "hero_open_workspace",
    });
  }

  function setConversionActionState(primaryId, secondaryId, state) {
    const prefix = primaryId.indexOf("mobile-") === 0 ? "mobile" : "final";

    if (!state.signedIn) {
      configureCtaLink(primaryId, {
        label: "See sample brief",
        href: SAMPLE_BRIEF_PATH,
        intent: "sample",
        targetBlank: true,
        variant: "primary",
        trackId: `${prefix}_open_sample_brief`,
      });
      configureCtaLink(secondaryId, {
        label: "Pricing",
        href: BUY_CREDITS_PATH,
        intent: "link",
        variant: "ghost",
        trackId: `${prefix}_open_pricing`,
      });
      return;
    }

    if (state.hasCredits) {
      configureCtaLink(primaryId, {
        label: "Run a decision",
        href: RUN_DECISION_PATH,
        intent: "run",
        variant: "primary",
        trackId: `${prefix}_run_decision`,
        order: 2,
      });
      configureCtaLink(secondaryId, {
        label: "Buy credits",
        href: BUY_CREDITS_PATH,
        intent: "buy",
        variant: "ghost",
        trackId: `${prefix}_buy_credits`,
        order: 1,
      });
      return;
    }

    configureCtaLink(primaryId, {
      label: "Buy credits",
      href: BUY_CREDITS_PATH,
      intent: "buy",
      variant: "primary",
      trackId: `${prefix}_buy_credits`,
    });
    configureCtaLink(secondaryId, {
      label: "Open workspace",
      href: VIEW_DASHBOARD_PATH,
      intent: "link",
      variant: "ghost",
      trackId: `${prefix}_open_workspace`,
    });
  }

  function setMarketingCtaState(state) {
    setHeroActionState(state);
    setConversionActionState("final-primary-cta", "final-secondary-cta", state);
    setConversionActionState("mobile-primary-cta", "mobile-secondary-cta", state);
  }

  function setCtaIntent(id, intent) {
    const el = document.getElementById(id);
    if (!el) return;
    el.dataset.dynamicIntent = asString(intent).toLowerCase();
  }

  function setPricingBanner(state) {
    const banner = document.getElementById("pricing-credits-banner");
    const copyEl = document.getElementById("pricing-banner-balance-copy");
    const runCta = document.getElementById("pricing-banner-run-cta");
    if (!banner || !copyEl || !runCta) return;

    banner.hidden = false;
    banner.classList.remove("is-info-only");
    runCta.hidden = false;
    if (!state.signedIn) {
      copyEl.textContent = "Sign in to choose a credit pack and add it to your workspace.";
      runCta.textContent = "Sign in to buy";
      runCta.setAttribute("href", buildDashboardEntryUrl({ returnUrl: buildAbsoluteAppUrl(BUY_CREDITS_PATH) }));
      setCtaIntent("pricing-banner-run-cta", "signin");
      setAuthReturnUrl("pricing-banner-run-cta", buildAbsoluteAppUrl(BUY_CREDITS_PATH));
      return;
    }

    copyEl.textContent = state.hasCredits
      ? `You have ${state.creditsRemaining} credits available. Run your next decision today.`
      : "You're signed in. Add credits to run a decision.";
    if (state.hasCredits) {
      runCta.textContent = "Run a decision";
      runCta.setAttribute("href", RUN_DECISION_PATH);
      setCtaIntent("pricing-banner-run-cta", "run");
      setAuthReturnUrl("pricing-banner-run-cta", "");
      return;
    }
    runCta.textContent = "Add credits";
    runCta.setAttribute("href", BUY_CREDITS_PATH);
    setCtaIntent("pricing-banner-run-cta", "buy");
    setAuthReturnUrl("pricing-banner-run-cta", "");
  }

  function applyDynamicCtas(state) {
    setMarketingCtaState(state);
    setPricingCheckoutState(state);
    setPricingBanner(state);
    setDashboardActionState(state);
  }

  function setDashboardActionState(state) {
    const runButton = document.getElementById("dashboard-run-decision");
    const buyButton = document.getElementById("dashboard-buy-credits");
    if (!runButton || !buyButton) return;

    runButton.hidden = false;
    buyButton.hidden = false;
    runButton.classList.remove("is-disabled");
    runButton.removeAttribute("aria-disabled");
    runButton.removeAttribute("tabindex");

    if (!state.signedIn) {
      runButton.textContent = "Sign in";
      runButton.setAttribute("href", VIEW_DASHBOARD_PATH);
      setCtaIntent("dashboard-run-decision", "signin");
      setAuthReturnUrl("dashboard-run-decision", "");
      runButton.style.removeProperty("order");
      buyButton.textContent = "Sign in to buy";
      buyButton.setAttribute("href", buildDashboardEntryUrl({ returnUrl: buildAbsoluteAppUrl(BUY_CREDITS_PATH) }));
      setCtaIntent("dashboard-buy-credits", "signin");
      setAuthReturnUrl("dashboard-buy-credits", buildAbsoluteAppUrl(BUY_CREDITS_PATH));
      buyButton.style.removeProperty("order");
      return;
    }

    if (!state.hasCredits) {
      runButton.textContent = "Buy credits";
      runButton.setAttribute("href", BUY_CREDITS_PATH);
      setCtaIntent("dashboard-run-decision", "buy");
      setAuthReturnUrl("dashboard-run-decision", "");
      runButton.style.removeProperty("order");
      buyButton.hidden = true;
      buyButton.style.removeProperty("order");
      return;
    }

    runButton.textContent = "Run a decision";
    runButton.setAttribute("href", RUN_DECISION_PATH);
    setCtaIntent("dashboard-run-decision", "run");
    setAuthReturnUrl("dashboard-run-decision", "");
    runButton.style.order = "2";
    buyButton.textContent = "Buy credits";
    buyButton.setAttribute("href", BUY_CREDITS_PATH);
    setCtaIntent("dashboard-buy-credits", "buy");
    setAuthReturnUrl("dashboard-buy-credits", "");
    buyButton.style.order = "1";
  }

  function updateDecisionRunSurface(state) {
    const lockedStateEl = document.getElementById("decision-locked-state");
    const lockedHeadingEl = document.getElementById("decision-locked-heading");
    const lockedCopyEl = document.getElementById("decision-locked-copy");
    const lockedSignInEl = document.getElementById("decision-locked-signin");
    const lockedBuyEl = document.getElementById("decision-locked-buy");
    const gateActionEl = document.getElementById("decision-gate-action");
    const decisionGridEl = document.getElementById("decision-grid");
    const submitButtonEl = document.getElementById("decision-submit-button");
    const readinessEl = document.getElementById("decision-option-readiness");
    const statusEl = document.getElementById("decision-status");
    const formEl = document.getElementById("decision-form");
    const canRun = Boolean(state.signedIn && state.hasCredits);
    const readySubmitLabel = "Preview packet";

    if (lockedStateEl) {
      lockedStateEl.hidden = canRun;
    }

    if (decisionGridEl) {
      decisionGridEl.hidden = !canRun;
    }

    if (lockedHeadingEl) {
      lockedHeadingEl.textContent = state.signedIn ? "Add credits to unlock live runs" : "See how a decision run works";
    }

    if (lockedCopyEl) {
      lockedCopyEl.textContent = state.signedIn
        ? "Once credits are in your workspace, you can preview the packet, confirm it, and start a live decision here."
        : "Open the sample memo first, then buy credits when you have a live decision to run.";
    }

    if (lockedBuyEl) {
      if (!state.signedIn) {
        lockedBuyEl.textContent = "Pricing";
        lockedBuyEl.setAttribute("href", BUY_CREDITS_PATH);
        lockedBuyEl.dataset.dynamicIntent = "link";
        lockedBuyEl.setAttribute("data-track-id", "decision_locked_open_pricing");
        delete lockedBuyEl.dataset.authReturnUrl;
      } else {
        lockedBuyEl.textContent = "Buy credits";
        lockedBuyEl.setAttribute("href", BUY_CREDITS_PATH);
        lockedBuyEl.dataset.dynamicIntent = "buy";
        lockedBuyEl.setAttribute("data-track-id", "decision_locked_buy_credits");
        delete lockedBuyEl.dataset.authReturnUrl;
      }
    }

    if (lockedSignInEl) {
      lockedSignInEl.hidden = state.signedIn;
      if (state.signedIn) {
        lockedSignInEl.textContent = "Sign in";
        lockedSignInEl.setAttribute("href", VIEW_DASHBOARD_PATH);
        lockedSignInEl.dataset.dynamicIntent = "signin";
        lockedSignInEl.setAttribute("data-track-id", "decision_locked_sign_in");
        lockedSignInEl.removeAttribute("target");
        lockedSignInEl.removeAttribute("rel");
      } else {
        lockedSignInEl.textContent = "See sample brief";
        lockedSignInEl.setAttribute("href", SAMPLE_BRIEF_PATH);
        lockedSignInEl.dataset.dynamicIntent = "sample";
        lockedSignInEl.setAttribute("data-track-id", "decision_locked_open_sample_brief");
        lockedSignInEl.setAttribute("target", "_blank");
        lockedSignInEl.setAttribute("rel", "noopener");
      }
    }

    if (lockedSignInEl && !lockedSignInEl.dataset.bound) {
      lockedSignInEl.dataset.bound = "1";
      lockedSignInEl.addEventListener("click", async (event) => {
        if (asString(lockedSignInEl.dataset.dynamicIntent) !== "signin") return;
        event.preventDefault();
        await openSignIn();
      });
    }

    if (formEl && !formEl.dataset.authGuardBound) {
      formEl.dataset.authGuardBound = "1";
      formEl.addEventListener(
        "submit",
        async (event) => {
          const current = authState;
          if (current.signedIn && current.hasCredits) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          if (!current.signedIn) {
            if (statusEl) {
              statusEl.textContent = "Sign in to continue.";
            }
            await openSignIn();
            return;
          }
          if (statusEl) {
            statusEl.textContent = "Add credits to unlock this live decision run.";
          }
          window.location.assign(BUY_CREDITS_PATH);
        },
        true
      );
    }

    if (gateActionEl) {
      if (canRun) {
        gateActionEl.hidden = true;
      } else {
        gateActionEl.hidden = false;
        gateActionEl.textContent = state.signedIn ? "Add credits" : "Sign in to continue";
      }
    }

    if (submitButtonEl) {
      if (canRun) {
        submitButtonEl.disabled = false;
        submitButtonEl.textContent = readySubmitLabel;
      } else if (state.signedIn) {
        submitButtonEl.disabled = true;
        submitButtonEl.textContent = "Add credits to preview packet";
      } else {
        submitButtonEl.disabled = true;
        submitButtonEl.textContent = "Sign in to preview packet";
      }
    }

    if (statusEl) {
      if (!canRun) {
        statusEl.textContent = state.signedIn ? "Add credits to unlock this live decision run." : "Sign in to continue.";
      } else {
        const defaultMessage =
          asString(statusEl.dataset.defaultMessage) || "Question + goal + one non-negotiable + one source of context is enough to preview your packet.";
        const lockedMessages = new Set([
          "Add credits to unlock this live decision run.",
          "Add credits to unlock this live decision run.",
          "Sign in to continue.",
        ]);
        if (!asString(statusEl.textContent) || lockedMessages.has(asString(statusEl.textContent))) {
          statusEl.textContent = defaultMessage;
        }
      }
    }
  }

  function scrollToRunSurface() {
    const section = document.getElementById("decision-run");
    if (!section) return;
    section.scrollIntoView({ behavior: "smooth", block: "start" });
    window.setTimeout(() => {
      const firstField = document.getElementById("decision-notes");
      if (firstField && typeof firstField.focus === "function" && !firstField.disabled) {
        firstField.focus();
      }
    }, 120);
  }

  async function consumeRunQueryIfNeeded(state) {
    if (!isRunWorkspaceRoute()) return;
    let url;
    try {
      url = new URL(window.location.href);
    } catch {
      return;
    }
    if (url.searchParams.get("run") !== "1") return;

    if (!state.signedIn) {
      await openSignIn();
      return;
    }

    if (!state.hasCredits) {
      window.location.assign(BUY_CREDITS_PATH);
      return;
    }

    scrollToRunSurface();
    url.searchParams.delete("run");
    window.history.replaceState(window.history.state || {}, "", `${url.pathname}${url.search}${url.hash}`);
  }

  function emitAuthState(nextState) {
    authState = nextState;
    window.__KRAFTHAUS_AUTH_STATE__ = nextState;
    persistAuthHint(nextState);
    window.dispatchEvent(
      new CustomEvent("krafthaus:auth-state", {
        detail: nextState,
      })
    );
    renderNavAuthState(nextState);
    applyDynamicCtas(nextState);
    updateDecisionRunSurface(nextState);
    void consumePendingCheckoutIfNeeded(nextState);
    void consumeRunQueryIfNeeded(nextState);
  }

  function getDashboardRefs() {
    const sectionEl = document.getElementById("dashboard");
    const cardEl = document.querySelector(".dashboard-card");
    const authRowEl = document.querySelector(".dashboard-auth-row");
    const actionsRowEl = document.querySelector(".dashboard-actions-row");
    const decisionsEl = document.getElementById("dashboard-decisions");
    const creditsEl = document.getElementById("dashboard-credits");
    const authStatusEl = document.getElementById("dashboard-auth-status");
    const authActionEl = document.getElementById("dashboard-auth-action");
    const authBuyEl = document.getElementById("dashboard-auth-buy");
    const authProfileEl = document.getElementById("dashboard-profile-link");
    const identityEl = document.getElementById("dashboard-identity");
    const userIdEl = document.getElementById("dashboard-user-id");
    const userEmailEl = document.getElementById("dashboard-user-email");
    const copyUserIdEl = document.getElementById("dashboard-copy-user-id");
    const runDecisionEl = document.getElementById("dashboard-run-decision");
    const noteEl = document.getElementById("dashboard-note");
    const summaryRowEl = document.getElementById("dashboard-summary-row");
    const summaryCreditsEl = document.getElementById("dashboard-summary-credits");
    const summaryCountEl = document.getElementById("dashboard-summary-count");
    const summaryStatusEl = document.getElementById("dashboard-summary-status");
    const paymentBannerEl = document.getElementById("dashboard-payment-banner");
    const unlockPreviewEl = document.querySelector(".dashboard-unlock-grid");
    const sectionHeadingEl = sectionEl ? sectionEl.querySelector(".section-header h2") : null;
    const sectionCopyEl = sectionEl ? sectionEl.querySelector(".section-header p") : null;

    return {
      sectionEl,
      cardEl,
      authRowEl,
      actionsRowEl,
      decisionsEl,
      creditsEl,
      authStatusEl,
      authActionEl,
      authBuyEl,
      authProfileEl,
      identityEl,
      userIdEl,
      userEmailEl,
      copyUserIdEl,
      runDecisionEl,
      noteEl,
      summaryRowEl,
      summaryCreditsEl,
      summaryCountEl,
      summaryStatusEl,
      paymentBannerEl,
      sectionHeadingEl,
      sectionCopyEl,
      unlockPreviewEl,
      ready: Boolean(decisionsEl) && Boolean(authStatusEl) && Boolean(authActionEl) && Boolean(runDecisionEl),
    };
  }

  function normalizeDashboardRouteShell() {
    if (!isDashboardRoute()) return;
    const refs = getDashboardRefs();
    if (!refs.sectionEl || !refs.cardEl || !refs.decisionsEl) return;
    const hint = readPersistedAuthHint();

    if (hint && hint.signedIn) {
      authState = buildAuthState({
        signedIn: true,
        userLabel: hint.userLabel,
        creditsRemaining: hint.creditsRemaining,
        hasCredits: hint.hasCredits,
        clerkUserId: hint.clerkUserId,
        clerkEmail: hint.clerkEmail,
        decisions: authState.decisions,
      });
      window.__KRAFTHAUS_AUTH_STATE__ = authState;
      renderDashboardLoadingState(refs, hint.userLabel);
      return;
    }

    setDashboardRouteReady(false);

    refs.sectionEl.classList.add("is-auth-only");
    refs.cardEl.classList.add("is-auth-only");

    if (refs.authRowEl) refs.authRowEl.hidden = true;
    if (refs.summaryRowEl) refs.summaryRowEl.hidden = true;
    if (refs.actionsRowEl) refs.actionsRowEl.hidden = true;
    if (refs.noteEl) refs.noteEl.hidden = true;
    renderPaymentResultBanner(refs);
    if (refs.unlockPreviewEl) refs.unlockPreviewEl.hidden = true;

    if (!document.getElementById("dashboard-clerk-signin")) {
      refs.decisionsEl.innerHTML = `
        <div class="dashboard-auth-only-shell">
          <div id="dashboard-clerk-signin" class="dashboard-clerk-signin"></div>
        </div>
      `;
    }
  }

  function cancelDashboardRelativeRefresh() {
    if (!dashboardRelativeRefreshTimer || typeof window === "undefined") return;
    window.clearTimeout(dashboardRelativeRefreshTimer);
    dashboardRelativeRefreshTimer = 0;
  }

  function scheduleDashboardRelativeRefresh(refs, payload = {}) {
    cancelDashboardRelativeRefresh();
    const decisions = Array.isArray(payload?.decisions) ? payload.decisions : [];
    const hasActiveDecisions = decisions.some((item) => {
      const statusToken = getDecisionStatusToken(item?.status);
      return isActiveDecisionStatusToken(statusToken);
    });
    if (!hasActiveDecisions || typeof window === "undefined") return;
    dashboardRelativeRefreshTimer = window.setTimeout(() => {
      dashboardRelativeRefreshTimer = 0;
      if (!refs || !refs.ready) return;
      void refreshAuthAndDashboard();
    }, 30000);
  }

  function setSummaryValues(refs, { credits = "--", count = "--", status = "--" } = {}) {
    if (refs.summaryCreditsEl) refs.summaryCreditsEl.textContent = String(credits);
    if (refs.summaryCountEl) refs.summaryCountEl.textContent = String(count);
    if (refs.summaryStatusEl) refs.summaryStatusEl.textContent = String(status);
  }

  function setCreditsVisibility(creditsEl, visible) {
    if (!creditsEl) return;
    const wrapper = creditsEl.closest(".dashboard-credits");
    if (wrapper) {
      wrapper.hidden = !visible;
      return;
    }
    creditsEl.hidden = !visible;
  }

  function resolveDashboardIdentityPayload(payload = {}) {
    const payloadUser = asObject(payload?.user);
    const hasLiveSession = Boolean((typeof window !== "undefined" && window.Clerk && window.Clerk.user) || authState.signedIn);
    const activeIdentity = hasLiveSession ? getActiveClerkIdentity() : { clerkUserId: "", clerkEmail: "" };
    return {
      userId:
        asString(payloadUser?.clerk_user_id) ||
        asString(payloadUser?.user_id) ||
        asString(activeIdentity.clerkUserId) ||
        asString(authState.clerkUserId),
      email:
        asString(payloadUser?.email) ||
        asString(activeIdentity.clerkEmail) ||
        asString(authState.clerkEmail),
    };
  }

  function renderDashboardIdentity(refs, payload = {}, options = {}) {
    if (!refs || !refs.identityEl) return;
    const identity = resolveDashboardIdentityPayload(payload);
    const userId = asString(identity.userId);
    const email = asString(identity.email);
    const shouldShow = Boolean(options.forceVisible || userId || email);

    refs.identityEl.hidden = !shouldShow;
    if (!shouldShow) {
      if (refs.userIdEl) {
        refs.userIdEl.textContent = "--";
        delete refs.userIdEl.dataset.userId;
        refs.userIdEl.removeAttribute("title");
        refs.userIdEl.removeAttribute("aria-label");
      }
      if (refs.userEmailEl) refs.userEmailEl.textContent = "--";
      if (refs.copyUserIdEl) refs.copyUserIdEl.hidden = true;
      return;
    }

    if (refs.userIdEl) {
      refs.userIdEl.textContent = userId || "--";
      if (userId) {
        refs.userIdEl.dataset.userId = userId;
        refs.userIdEl.title = userId;
        refs.userIdEl.setAttribute("aria-label", `Full workspace user ID ${userId}`);
      } else {
        delete refs.userIdEl.dataset.userId;
        refs.userIdEl.removeAttribute("title");
        refs.userIdEl.removeAttribute("aria-label");
      }
    }
    if (refs.userEmailEl) refs.userEmailEl.textContent = email || "--";
    if (refs.copyUserIdEl) {
      refs.copyUserIdEl.hidden = !userId;
      refs.copyUserIdEl.disabled = !userId;
      refs.copyUserIdEl.dataset.userId = userId;
      refs.copyUserIdEl.dataset.defaultLabel = refs.copyUserIdEl.dataset.defaultLabel || refs.copyUserIdEl.textContent || "Copy user ID";
      if (!refs.copyUserIdEl.dataset.copyPending) {
        refs.copyUserIdEl.textContent = refs.copyUserIdEl.dataset.defaultLabel;
      }
    }
  }

  async function copyTextToClipboard(text = "") {
    const value = asString(text);
    if (!value) return false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch {
      // Fall through to textarea copy below.
    }

    try {
      const input = document.createElement("textarea");
      input.value = value;
      input.setAttribute("readonly", "readonly");
      input.style.position = "absolute";
      input.style.left = "-9999px";
      document.body.appendChild(input);
      input.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(input);
      return copied;
    } catch {
      return false;
    }
  }

  function setDashboardHeading(refs, title, copy) {
    if (refs.sectionHeadingEl) {
      if (!refs.sectionHeadingEl.dataset.defaultCopy) {
        refs.sectionHeadingEl.dataset.defaultCopy = refs.sectionHeadingEl.textContent || "";
      }
      refs.sectionHeadingEl.textContent = title || refs.sectionHeadingEl.dataset.defaultCopy;
    }
    if (refs.sectionCopyEl) {
      if (!refs.sectionCopyEl.dataset.defaultCopy) {
        refs.sectionCopyEl.dataset.defaultCopy = refs.sectionCopyEl.textContent || "";
      }
      refs.sectionCopyEl.textContent = copy || refs.sectionCopyEl.dataset.defaultCopy;
    }
  }

  function setDashboardAuthOnlyPresentation(refs, authOnly) {
    if (refs.sectionEl) {
      refs.sectionEl.classList.toggle("is-auth-only", authOnly);
    }
    if (refs.cardEl) {
      refs.cardEl.classList.toggle("is-auth-only", authOnly);
    }
    if (refs.authRowEl) {
      refs.authRowEl.hidden = authOnly;
    }
    if (refs.summaryRowEl) {
      refs.summaryRowEl.hidden = authOnly;
    }
    if (refs.actionsRowEl) {
      refs.actionsRowEl.hidden = authOnly;
    }
    if (refs.identityEl) {
      refs.identityEl.hidden = authOnly;
    }
    if (refs.noteEl) {
      refs.noteEl.hidden = authOnly;
    }

    if (authOnly) {
      setDashboardHeading(refs, "Sign in to your workspace", "Access your decision history, credit balance, and live runs.");
      if (refs.unlockPreviewEl) {
        refs.unlockPreviewEl.hidden = true;
      }
      return;
    }

    setDashboardHeading(refs);
  }

  function clearDashboardAuthPending() {
    if (typeof document === "undefined") return;
    document.documentElement.classList.remove("dashboard-auth-pending");
    if (document.body) {
      document.body.classList.remove("dashboard-auth-pending");
    }
  }

  function renderDashboardLoadingState(refs, userLabel = "") {
    clearClerkModalPresentation();
    cancelDashboardRelativeRefresh();
    const previewContextEl = document.getElementById("dashboard-preview-context");
    const hintedCredits = Math.max(0, Math.round(Number(authState.creditsRemaining) || 0));
    setDashboardRouteReady(true);

    setDashboardAuthOnlyPresentation(refs, false);

    if (refs.authStatusEl) {
      refs.authStatusEl.textContent = userLabel ? `Signed in as ${userLabel}` : "Signed in";
    }
    if (refs.authActionEl) {
      refs.authActionEl.textContent = "Sign out";
      refs.authActionEl.hidden = false;
      setDashboardAuthActionAppearance(refs.authActionEl, true);
    }
    if (refs.authProfileEl) {
      refs.authProfileEl.hidden = !isDashboardRoute();
    }
    if (refs.authBuyEl) {
      refs.authBuyEl.hidden = !isDashboardRoute();
      refs.authBuyEl.setAttribute("href", BUY_CREDITS_PATH);
      setButtonVariant(refs.authBuyEl, "primary");
    }
    renderDashboardIdentity(refs, {
      user: {
        clerk_user_id: asString(window.Clerk?.user?.id) || asString(authState.clerkUserId),
        email:
          asString(window.Clerk?.user?.primaryEmailAddress?.emailAddress) ||
          asString(window.Clerk?.user?.emailAddresses?.[0]?.emailAddress) ||
          asString(authState.clerkEmail),
      },
    });
    if (refs.actionsRowEl && isDashboardRoute()) {
      refs.actionsRowEl.hidden = true;
    }
    renderPaymentResultBanner(refs);
    if (refs.decisionsEl) {
      refs.decisionsEl.innerHTML = `\n        <article class="dashboard-history-empty is-loading">\n          <strong>Loading your workspace...</strong>\n        </article>\n      `;
    }
    if (refs.creditsEl) {
      refs.creditsEl.textContent = "";
      setCreditsVisibility(refs.creditsEl, false);
    }
    if (refs.noteEl) {
      refs.noteEl.hidden = true;
      refs.noteEl.textContent = "";
    }
    const clientCredits = readClientCreditsFromClerkState();
    setSummaryValues(refs, {
      credits:
        Number.isFinite(clientCredits) && clientCredits >= 0
          ? clientCredits
          : authState.hasCredits
            ? "..."
            : "--",
      count: "--",
      status: "Loading...",
    });
    if (refs.unlockPreviewEl) {
      refs.unlockPreviewEl.hidden = true;
    }
    if (previewContextEl) {
      previewContextEl.textContent = "Loading live workspace data.";
    }
  }

  function hasDashboardPayloadContent(payload = {}) {
    const decisions = Array.isArray(payload?.decisions) ? payload.decisions : [];
    return Boolean(
      decisions.length ||
        Math.max(0, Number(payload?.credits_remaining) || 0) > 0 ||
        Math.max(0, Number(payload?.decisions_this_month) || 0) > 0
    );
  }

  function renderSignedOutState(refs, options = {}) {
    clearClerkModalPresentation();
    cancelDashboardLoadingFailsafe();
    cancelDashboardRelativeRefresh();
    setDashboardRouteReady(false);
    const previewContextEl = document.getElementById("dashboard-preview-context");
    const authOnly = isDashboardRoute();
    setDashboardAuthOnlyPresentation(refs, authOnly);

    if (refs.decisionsEl) {
      if (authOnly) {
        refs.decisionsEl.innerHTML = `\n          <div class="dashboard-auth-only-shell">\n            <div id="dashboard-clerk-signin" class="dashboard-clerk-signin"></div>\n          </div>\n        `;
      } else {
        refs.decisionsEl.innerHTML = `\n          <div id="dashboard-clerk-signin" class="dashboard-clerk-signin"></div>\n          <article class="dashboard-history-card is-preview">\n            <div class="dashboard-history-preview-body">\n              <div class="dashboard-history-card-head">\n                <h4 class="dashboard-history-title">Sample: Pricing model update</h4>\n                <div class="dashboard-history-cluster">\n                  <span class="dashboard-history-date">Mar 8</span>\n                  <span class="dashboard-status-pill is-preview">Sample: ready</span>\n                </div>\n              </div>\n              <p class="dashboard-history-meta">Illustrative preview entry. Decision memo unlocks after sign in.</p>\n              <div class="dashboard-history-actions">\n                <span class="dashboard-history-link is-locked">Open memo</span>\n              </div>\n            </div>\n            <button class="dashboard-history-unlock" type="button">Unlock</button>\n          </article>\n          <article class="dashboard-history-card is-preview">\n            <div class="dashboard-history-preview-body">\n              <div class="dashboard-history-card-head">\n                <h4 class="dashboard-history-title">Sample: Free trial policy</h4>\n                <div class="dashboard-history-cluster">\n                  <span class="dashboard-history-date">Mar 5</span>\n                  <span class="dashboard-status-pill is-preview">Sample: decision run live</span>\n                </div>\n              </div>\n              <p class="dashboard-history-meta">Illustrative preview entry. Full memo history appears after sign in.</p>\n              <div class="dashboard-history-actions">\n                <span class="dashboard-history-link is-locked">View history</span>\n              </div>\n            </div>\n            <button class="dashboard-history-unlock" type="button">Unlock</button>\n          </article>\n        `;
        refs.decisionsEl.querySelectorAll(".dashboard-history-unlock").forEach((button) => {
          button.addEventListener("click", async () => {
            await openSignIn();
          });
        });
      }
    }
    if (refs.creditsEl) {
      refs.creditsEl.textContent = "";
      setCreditsVisibility(refs.creditsEl, false);
    }
    renderDashboardIdentity(refs);
    if (refs.noteEl && !authOnly) {
      refs.noteEl.textContent = "Sign in to unlock your workspace history, credit balance, and memo access.";
    }
    if (previewContextEl) {
      previewContextEl.textContent = authOnly
        ? "Secure sign-in required before your workspace loads."
        : "Illustrative workspace preview shown before sign-in.";
    }
    if (!authOnly) {
      if (refs.authActionEl) {
        refs.authActionEl.hidden = false;
        setDashboardAuthActionAppearance(refs.authActionEl, false);
      }
      if (refs.authProfileEl) {
        refs.authProfileEl.hidden = true;
      }
      if (refs.authBuyEl) {
        refs.authBuyEl.hidden = true;
      }
      if (refs.unlockPreviewEl) {
        refs.unlockPreviewEl.hidden = false;
      }
      setSummaryValues(refs, { credits: "Locked", count: "2 sample entries", status: "Sample ready" });
    }
    renderPaymentResultBanner(refs);

    if (options.mountSignIn !== false && authOnly) {
      window.setTimeout(() => {
        mountDashboardSignInOrFallback();
      }, 0);
    } else if (authOnly) {
      window.setTimeout(() => {
        renderDashboardSignInFallback();
      }, 0);
    }
  }

  function renderDashboardState(refs, payload = {}) {
    clearClerkModalPresentation();
    cancelDashboardLoadingFailsafe();
    setDashboardRouteReady(true);
    lastDashboardPayload = payload;
    const previewContextEl = document.getElementById("dashboard-preview-context");
    const decisions = Array.isArray(payload?.decisions) ? payload.decisions : [];
    const creditsRemaining = resolveEffectiveCredits(payload?.credits_remaining, decisions);
    persistDashboardSnapshot(getActiveClerkIdentity(), {
      ...payload,
      credits_remaining: creditsRemaining,
      decisions,
    });

    setDashboardAuthOnlyPresentation(refs, false);
    renderDashboardIdentity(refs, payload);
    if (refs.authProfileEl) {
      refs.authProfileEl.hidden = !isDashboardRoute();
    }
    if (refs.authBuyEl) {
      refs.authBuyEl.hidden = !isDashboardRoute();
      refs.authBuyEl.setAttribute("href", BUY_CREDITS_PATH);
      setButtonVariant(refs.authBuyEl, "primary");
    }
    if (refs.actionsRowEl && isDashboardRoute()) {
      refs.actionsRowEl.hidden = true;
    }
    renderPaymentResultBanner(refs);

    if (refs.decisionsEl) {
      refs.decisionsEl.innerHTML = "";
      if (!decisions.length) {
        const creditLabel = creditsRemaining === 1 ? "1 credit" : `${creditsRemaining} credits`;
        const emptyHeadline =
          creditsRemaining > 0
            ? `You have ${creditLabel}. Run your first real decision.`
            : "Your workspace is ready. Add credits when you have a live decision to run.";
        const emptyBody =
          creditsRemaining > 0
            ? "Start with one question, one KPI, and one non-negotiable. Krafthaus drafts the packet before anything runs."
            : "";
        const primaryLabel = creditsRemaining > 0 ? "Run a decision" : "";
        const primaryHref = creditsRemaining > 0 ? RUN_DECISION_PATH : "";
        const primaryTrackId = creditsRemaining > 0 ? "dashboard_empty_run_decision" : "";
        const primaryAction =
          creditsRemaining > 0
            ? `<a class="button primary" href="${primaryHref}" data-track-id="${primaryTrackId}">${primaryLabel}</a>`
            : "";
        refs.decisionsEl.innerHTML = `
          <article class="dashboard-history-empty dashboard-history-empty--starter">
            <strong>${emptyHeadline}</strong>
            ${emptyBody ? `<p>${emptyBody}</p>` : ""}
            <div class="dashboard-history-empty-actions">
              ${primaryAction}
              <a class="button ghost" href="${SAMPLE_BRIEF_PATH}" target="_blank" rel="noopener" data-track-id="dashboard_empty_open_sample_brief">See sample brief</a>
            </div>
          </article>
        `;
      } else {
        decisions.forEach((item) => {
          const title = sanitizeDecisionTitle(item?.title, "Decision request");
          const date = formatDecisionTimeLabel(item);
          const statusLabel = formatDecisionStatus(item?.status);
          const statusToken = getDecisionStatusToken(item?.status);
          const rawStatus = asString(item?.status).toLowerCase();
          const snippet = formatDecisionSnippet(item);
          const memoHref = getDecisionMemoHref(item);
          const auditHref = getDecisionAuditHref(item);
          const reviewHref = getDecisionReviewHref(item);
          const statusHref = getDecisionStatusHref(item);
          const etaLabel = formatDecisionEtaLabel(item);
          const showReviewLink =
            ["review_required", "review_required_stale", "blocked", "submitted"].includes(rawStatus) && Boolean(reviewHref);
          const showStatusLink = rawStatus === "needs_attention" && Boolean(statusHref);

          const card = document.createElement("article");
          card.className = "dashboard-history-card";

          const head = document.createElement("div");
          head.className = "dashboard-history-card-head";

          const titleNode = document.createElement("h4");
          titleNode.className = "dashboard-history-title";
          titleNode.textContent = title;

          const metaCluster = document.createElement("div");
          metaCluster.className = "dashboard-history-cluster";

          const dateNode = document.createElement("span");
          dateNode.className = "dashboard-history-date";
          dateNode.textContent = date;

          const statusNode = document.createElement("span");
          statusNode.className = `dashboard-status-pill dashboard-status-${statusToken}`;
          statusNode.textContent = statusLabel;

          metaCluster.appendChild(dateNode);
          metaCluster.appendChild(statusNode);
          head.appendChild(titleNode);
          head.appendChild(metaCluster);

          const meta = document.createElement("p");
          meta.className = "dashboard-history-meta";
          meta.textContent = snippet;

          card.appendChild(head);
          card.appendChild(meta);

          if (memoHref || auditHref || etaLabel || showReviewLink || showStatusLink) {
            const actions = document.createElement("div");
            actions.className = "dashboard-history-actions";

            if (memoHref) {
              const memoLink = document.createElement("a");
              memoLink.className = "dashboard-history-link";
              memoLink.href = memoHref;
              memoLink.textContent = "Memo PDF";
              memoLink.target = "_blank";
              memoLink.rel = "noopener";
              memoLink.setAttribute("data-track-id", "dashboard_open_memo_pdf");
              actions.appendChild(memoLink);
            }

            if (auditHref) {
              const auditLink = document.createElement("a");
              auditLink.className = "dashboard-history-link";
              auditLink.href = auditHref;
              auditLink.textContent = "Audit PDF";
              auditLink.target = "_blank";
              auditLink.rel = "noopener";
              auditLink.setAttribute("data-track-id", "dashboard_open_audit_pdf");
              actions.appendChild(auditLink);
            }

            if (showReviewLink) {
              const reviewLink = document.createElement("a");
              reviewLink.className = "dashboard-history-link";
              reviewLink.href = reviewHref;
              reviewLink.textContent = "Continue review";
              reviewLink.setAttribute("data-track-id", "dashboard_continue_review");
              actions.appendChild(reviewLink);
            }

            if (showStatusLink) {
              const statusLink = document.createElement("a");
              statusLink.className = "dashboard-history-link";
              statusLink.href = statusHref;
              statusLink.textContent = "Review in workspace";
              statusLink.setAttribute("data-track-id", "dashboard_review_in_workspace");
              actions.appendChild(statusLink);
            }

            if (etaLabel) {
              const etaNode = document.createElement("span");
              etaNode.className = "dashboard-history-timer";
              etaNode.textContent = etaLabel;
              actions.appendChild(etaNode);
            }

            card.appendChild(actions);
          }
          refs.decisionsEl.appendChild(card);
        });
      }
    }

    setCreditsVisibility(refs.creditsEl, false);

    const monthCount = Number.isFinite(Number(payload?.decisions_this_month))
      ? Math.max(0, Math.round(Number(payload.decisions_this_month)))
      : countDecisionsThisMonth(decisions);
    const latestStatus = decisions.length ? formatDecisionStatus(decisions[0]?.status) : "No decisions yet";
    setSummaryValues(refs, {
      credits: creditsRemaining,
      count: monthCount,
      status: latestStatus,
    });

    if (refs.noteEl) {
      const updatedAt = formatSyncTimestamp();
      refs.noteEl.textContent = payload.client_cached
        ? "Refreshing workspace..."
        : updatedAt
          ? `Updated ${updatedAt}.`
          : "";
      refs.noteEl.hidden = !asString(refs.noteEl.textContent);
    }
    if (previewContextEl) {
      previewContextEl.textContent = "Full decision history with status and memo access.";
    }
    if (refs.authActionEl) {
      refs.authActionEl.hidden = false;
      setDashboardAuthActionAppearance(refs.authActionEl, true);
    }
    if (refs.unlockPreviewEl) {
      refs.unlockPreviewEl.hidden = true;
    }

    scheduleDashboardRelativeRefresh(refs, payload);
  }

  async function handleRunDecisionClick(event) {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const target = event.currentTarget;
    const intent = asString(target?.dataset?.dynamicIntent).toLowerCase();
    if (intent === "link" || intent === "sample") {
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();

    if (target && target.classList && target.classList.contains("is-disabled")) {
      return;
    }

    if (intent === "buy") {
      window.location.assign(BUY_CREDITS_PATH);
      return;
    }
    if (intent === "signin") {
      const authReturnUrl = parseSameOriginUrl(target?.dataset?.authReturnUrl);
      await openSignIn(authReturnUrl ? { returnUrl: authReturnUrl } : {});
      return;
    }

    if (!authState.signedIn) {
      await openSignIn();
      return;
    }

    if (!authState.hasCredits) {
      window.location.assign(BUY_CREDITS_PATH);
      return;
    }

    if (isRunWorkspaceRoute()) {
      scrollToRunSurface();
      return;
    }

    window.location.assign(RUN_DECISION_PATH);
  }

  function bindRunDecisionCtas() {
    const ids = [
      "hero-primary-cta",
      "hero-secondary-cta",
      "final-primary-cta",
      "final-secondary-cta",
      "mobile-primary-cta",
      "mobile-secondary-cta",
      "pricing-preview-primary-cta",
      "workflow-primary-cta",
      "dashboard-run-decision",
      "dashboard-buy-credits",
      "pricing-banner-run-cta",
      "decision-locked-buy",
    ];

    ids.forEach((id) => {
      const node = document.getElementById(id);
      if (!node || node.dataset.runDecisionBound === "1") return;
      node.dataset.runDecisionBound = "1";
      node.addEventListener("click", handleRunDecisionClick, true);
    });
  }

  async function refreshAuthAndDashboard() {
    const runId = ++authRefreshGeneration;
    if (signOutInFlight) {
      emitAuthState(buildAuthState());
      return;
    }
    const refs = getDashboardRefs();
    const ready = await ensureClerkReady();
    if (runId !== authRefreshGeneration) return;

    if (ready && window.Clerk && window.Clerk.user) {
      unmountDashboardSignIn();
      hideMarketingSignInModal();
      clearPendingSyncRetry();
    }

    if (!ready || !window.Clerk || !window.Clerk.user) {
      updateClerkDebug({
        authBranch: "signed-out",
        clerkLoaded: Boolean(window.Clerk && window.Clerk.loaded),
        hasUser: Boolean(window.Clerk && window.Clerk.user),
        hasSession: Boolean(window.Clerk && window.Clerk.session),
      });
      if (refs.ready) {
        refs.authStatusEl.textContent = "Sign in required";
        refs.authActionEl.textContent = "Sign in";
        setDashboardAuthActionAppearance(refs.authActionEl, false);
        renderSignedOutState(refs, { mountSignIn: true });
      }
      clearDashboardAuthPending();

      emitAuthState(buildAuthState());
      return;
    }

    const userLabel = formatUserLabel(window.Clerk.user);
    const initialClientCredits = readClientCreditsFromClerkState();
    updateClerkDebug({
      authBranch: "signed-in",
      userLabel,
      clientCredits:
        Number.isFinite(initialClientCredits) && initialClientCredits >= 0 ? String(initialClientCredits) : "",
      hasSession: Boolean(window.Clerk && window.Clerk.session),
    });
    if (refs.ready) {
      refs.authStatusEl.textContent = `Signed in as ${userLabel}`;
      refs.authActionEl.textContent = "Sign out";
      refs.authActionEl.hidden = false;
      setDashboardAuthActionAppearance(refs.authActionEl, true);
      if (
        !hasDashboardPayloadContent(lastDashboardPayload) &&
        !hasDashboardPayloadContent({
          decisions: authState.decisions,
          credits_remaining: authState.creditsRemaining,
          decisions_this_month: authState.decisionsThisMonth,
        })
      ) {
        renderDashboardLoadingState(refs, userLabel);
        if (Number.isFinite(initialClientCredits) && initialClientCredits >= 0) {
          setSummaryValues(refs, {
            credits: initialClientCredits,
            count: "--",
            status: "Loading...",
          });
        }
        scheduleDashboardLoadingFailsafe(userLabel);
      } else if (refs.noteEl && !isDashboardHistoryLoading(refs)) {
        refs.noteEl.hidden = false;
        refs.noteEl.textContent = "Refreshing your workspace…";
      }
    }
    clearDashboardAuthPending();

    const token = await getClerkToken();
    if (runId !== authRefreshGeneration) return;
    let payload = await fetchDashboardSummaryPayload(token);
    const identity = getActiveClerkIdentity();
    if (shouldUseDashboardSnapshot(payload, identity)) {
      const snapshotPayload = readPersistedDashboardSnapshot(identity);
      if (snapshotPayload) {
        payload = { ...snapshotPayload, client_cached: true };
      }
    }
    if (runId !== authRefreshGeneration) return;
    if (refs.ready) {
      renderDashboardState(refs, payload);
      if (payload.client_fallback || payload.client_cached) {
        if (payload.client_fallback) {
          applyDashboardFallbackNote(refs);
        }
        schedulePendingSyncRetry();
      } else {
        clearPendingSyncRetry();
      }
    }

    emitAuthState(
      buildAuthState({
        signedIn: true,
        userLabel,
        creditsRemaining: payload.credits_remaining,
        clerkUserId: asString(window.Clerk?.user?.id),
        clerkEmail:
          asString(window.Clerk?.user?.primaryEmailAddress?.emailAddress) ||
          asString(window.Clerk?.user?.emailAddresses?.[0]?.emailAddress),
        decisions: payload.decisions,
      })
    );
  }

  async function refreshAuthStateOnly() {
    const runId = ++authRefreshGeneration;
    if (signOutInFlight) {
      emitAuthState(buildAuthState());
      return;
    }
    const ready = await ensureClerkReady();
    if (runId !== authRefreshGeneration) return;
    if (!ready || !window.Clerk || !window.Clerk.user) {
      emitAuthState(buildAuthState());
      return;
    }

    const userLabel = formatUserLabel(window.Clerk.user);
    const clerkUserId = asString(window.Clerk?.user?.id);
    const clerkEmail =
      asString(window.Clerk?.user?.primaryEmailAddress?.emailAddress) ||
      asString(window.Clerk?.user?.emailAddresses?.[0]?.emailAddress);
    const existingUserId = asString(authState.clerkUserId);
    const existingEmail = asString(authState.clerkEmail).toLowerCase();
    const sameKnownUser =
      (clerkUserId && existingUserId && clerkUserId === existingUserId) ||
      (clerkEmail && existingEmail && clerkEmail.toLowerCase() === existingEmail);
    const optimisticDecisions = sameKnownUser ? authState.decisions : [];
    const clientCredits = readClientCreditsFromClerkState();
    emitAuthState(
      buildAuthState({
        signedIn: true,
        userLabel,
        creditsRemaining:
          Number.isFinite(clientCredits) && clientCredits >= 0
            ? clientCredits
            : sameKnownUser
              ? resolveEffectiveCredits(authState.creditsRemaining, optimisticDecisions)
              : 0,
        clerkUserId,
        clerkEmail,
        decisions: optimisticDecisions,
      })
    );
    const token = await getClerkToken();
    if (runId !== authRefreshGeneration) return;
    let payload = await fetchDashboardSummaryPayload(token);
    const identity = getActiveClerkIdentity();
    if (shouldUseDashboardSnapshot(payload, identity)) {
      const snapshotPayload = readPersistedDashboardSnapshot(identity);
      if (snapshotPayload) {
        payload = { ...snapshotPayload, client_cached: true };
      }
    }
    if (runId !== authRefreshGeneration) return;
    if (payload.client_fallback || payload.client_cached) {
      schedulePendingSyncRetry();
    } else {
      clearPendingSyncRetry();
    }
    emitAuthState(
      buildAuthState({
        signedIn: true,
        userLabel,
        creditsRemaining: payload.credits_remaining,
        clerkUserId: asString(window.Clerk?.user?.id),
        clerkEmail:
          asString(window.Clerk?.user?.primaryEmailAddress?.emailAddress) ||
          asString(window.Clerk?.user?.emailAddresses?.[0]?.emailAddress),
        decisions: payload.decisions,
      })
    );
  }

  function bindDashboardProfileAction() {
    const refs = getDashboardRefs();
    if (!refs.ready || !refs.authProfileEl || refs.authProfileEl.dataset.bound === "1") return;
    refs.authProfileEl.dataset.bound = "1";
    refs.authProfileEl.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      await openUserProfile();
    });
  }

  function bindDashboardCopyUserIdAction() {
    const refs = getDashboardRefs();
    if (!refs.copyUserIdEl || refs.copyUserIdEl.dataset.bound === "1") return;
    refs.copyUserIdEl.dataset.bound = "1";
    refs.copyUserIdEl.addEventListener("click", async (event) => {
      event.preventDefault();
      const button = refs.copyUserIdEl;
      const userId = asString(button.dataset.userId || refs.userIdEl?.dataset.userId || refs.userIdEl?.textContent);
      if (!userId) return;
      const copied = await copyTextToClipboard(userId);
      const defaultLabel = button.dataset.defaultLabel || "Copy user ID";
      button.dataset.copyPending = "1";
      button.textContent = copied ? "Copied" : "Copy failed";
      window.setTimeout(() => {
        button.textContent = defaultLabel;
        delete button.dataset.copyPending;
      }, copied ? 1600 : 2200);
    });
  }

  function bindPendingWorkspaceRunRefresh() {
    if (typeof window === "undefined" || window.__KRAFTHAUS_PENDING_RUN_BOUND__) return;
    window.__KRAFTHAUS_PENDING_RUN_BOUND__ = true;
    window.addEventListener("krafthaus:decision-submitted", (event) => {
      const detail = asObject(event?.detail);
      if (!detail) return;
      const refs = getDashboardRefs();
      if (!refs.ready || !authState.signedIn) return;
      const nextPayload = {
        ok: true,
        credits_remaining: resolveEffectiveCredits(authState.creditsRemaining),
        decisions: mergePendingWorkspaceRuns(lastDashboardPayload?.decisions || authState.decisions || []),
      };
      renderDashboardState(refs, nextPayload);
      emitAuthState(
        buildAuthState({
          signedIn: true,
          userLabel: authState.userLabel,
          creditsRemaining: nextPayload.credits_remaining,
          decisions: nextPayload.decisions,
        })
      );
    });
  }

  function bindRouteChangeRefresh() {
    if (typeof window === "undefined" || routeChangeListenerBound) return;
    routeChangeListenerBound = true;
    window.addEventListener("krafthaus:routechange", () => {
      applyDynamicCtas(authState);
      updateDecisionRunSurface(authState);
      if (!isDashboardRoute() || !authState.signedIn) return;
      const refs = getDashboardRefs();
      if (!refs.ready || !refs.decisionsEl) return;
      if (refs.decisionsEl.querySelector(".dashboard-auth-only-shell")) {
        renderDashboardLoadingState(refs, authState.userLabel);
        void refreshAuthAndDashboard();
      }
    });
  }

  function bindDashboardAuthAction() {
    const refs = getDashboardRefs();
    if (!refs.ready || refs.authActionEl.dataset.bound === "1") return;
    refs.authActionEl.dataset.bound = "1";
    refs.authActionEl.onclick = null;
    refs.authActionEl.removeAttribute("onclick");

    refs.authActionEl.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const hint = readPersistedAuthHint();
      const hintedSignedIn = Boolean(hint && hint.signedIn);
      if (authState.signedIn || hintedSignedIn) {
        await signOutToApp(buildAbsoluteAppUrl("/"));
        return;
      }

      const ready = await ensureClerkReady();
      const shouldSignOut = Boolean(ready && window.Clerk && window.Clerk.user);
      if (shouldSignOut) {
        await signOutToApp(buildAbsoluteAppUrl("/"));
      } else {
        await openSignIn();
        await refreshAuthAndDashboard();
      }
    });
  }

  async function init() {
    if (!isMarketingPage()) return;

    normalizeDashboardRouteShell();

    window.KrafthausAuthUi = Object.assign(window.KrafthausAuthUi || {}, {
      openSignIn,
      openUserProfile,
      handleInlineSignIn,
    });

    await applyCheckoutLinks();
    bindRunDecisionCtas();
    bindCreditCheckoutCtas();
    bindSignInTriggers();
    bindDashboardAuthAction();
    bindDashboardProfileAction();
    bindDashboardCopyUserIdAction();
    bindPendingWorkspaceRunRefresh();
    bindRouteChangeRefresh();
    bindAuthResumeRefresh();
    const hasAuthHint = primeAuthUiFromHint();
    if (!hasAuthHint) {
      emitAuthState(buildAuthState());
    }

    const refs = getDashboardRefs();
    const shouldSyncAuth = hasClerkSyncMarker();

    if (!isDashboardRoute()) {
      if (shouldSyncAuth) {
        await refreshAuthStateOnly();
      }
      return;
    }

    if (!refs.ready) return;

    await refreshAuthAndDashboard();
  }

  document.addEventListener("DOMContentLoaded", () => {
    init();
  });
})();
