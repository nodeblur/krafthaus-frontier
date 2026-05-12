const projectList = [
  {
    name: "Launch dark mode first",
    visualTitle: "Dark Mode",
    visualTag: "Feature Priority",
    visualGradient: "linear-gradient(145deg, #172742 0%, #22375d 56%, #2f4d7e 100%)",
  },
  {
    name: "Ship calendar integration first",
    visualTitle: "Calendar",
    visualTag: "Feature Priority",
    visualGradient: "linear-gradient(145deg, #1c2943 0%, #2a3c5f 55%, #3b5482 100%)",
  },
  {
    name: "Use $15 starter plan",
    visualTitle: "$15 Starter",
    visualTag: "Pricing",
    visualGradient: "linear-gradient(145deg, #2a2239 0%, #3d2f57 56%, #54427a 100%)",
  },
  {
    name: "Use $20 starter plan",
    visualTitle: "$20 Starter",
    visualTag: "Pricing",
    visualGradient: "linear-gradient(145deg, #322436 0%, #4a3450 55%, #62466b 100%)",
  },
  {
    name: "Promote annual billing",
    visualTitle: "Annual Plan",
    visualTag: "Monetization",
    visualGradient: "linear-gradient(145deg, #17313a 0%, #244653 56%, #316272 100%)",
  },
  {
    name: "Promote monthly billing",
    visualTitle: "Monthly Plan",
    visualTag: "Monetization",
    visualGradient: "linear-gradient(145deg, #1f3038 0%, #2e4651 54%, #3f6172 100%)",
  },
  {
    name: "Prioritize onboarding revamp",
    visualTitle: "Onboarding",
    visualTag: "Experience",
    visualGradient: "linear-gradient(145deg, #273040 0%, #3f4f68 56%, #607394 100%)",
  },
  {
    name: "Prioritize analytics export",
    visualTitle: "Analytics",
    visualTag: "Product Ops",
    visualGradient: "linear-gradient(145deg, #1b2c3d 0%, #2d4a66 56%, #3f6b91 100%)",
  },
  {
    name: "Default to conservative policy",
    visualTitle: "Conservative",
    visualTag: "Policy",
    visualGradient: "linear-gradient(145deg, #3b3529 0%, #5a533a 57%, #887a4c 100%)",
  },
  {
    name: "Default to aggressive policy",
    visualTitle: "Aggressive",
    visualTag: "Policy",
    visualGradient: "linear-gradient(145deg, #3a2a2a 0%, #513a38 56%, #6b4d49 100%)",
  },
  {
    name: "Roll out to US first",
    visualTitle: "US First",
    visualTag: "Launch Strategy",
    visualGradient: "linear-gradient(145deg, #232d45 0%, #31436b 56%, #4a649a 100%)",
  },
  {
    name: "Roll out to EU first",
    visualTitle: "EU First",
    visualTag: "Launch Strategy",
    visualGradient: "linear-gradient(145deg, #2b2f47 0%, #434a76 56%, #696fa5 100%)",
  }
];

const SUPABASE_URL = "https://YOUR_PROJECT.supabase.co";
const SUPABASE_ANON_KEY = "YOUR_ANON_KEY";
const DECISION_EVAL_ENDPOINT =
  (window.__KRAFTHAUS_DECISION_EVAL_ENDPOINT__ || "/api/decision-evaluate").replace(/\/$/, "");
const DECISION_INTAKE_ENDPOINT =
  (window.__KRAFTHAUS_DECISION_INTAKE_ENDPOINT__ || window.__KRAFTHAUS_PILOT_ENDPOINT__ || "/api/pilot-intake").replace(/\/$/, "");
const PACKET_VALIDATE_ENDPOINT =
  (window.__KRAFTHAUS_PACKET_VALIDATE_ENDPOINT__ || "/api/decision-packet-validate").replace(/\/$/, "");
const TRACK_EVENT_ENDPOINT =
  (window.__KRAFTHAUS_TRACK_ENDPOINT__ || "/api/track-event").replace(/\/$/, "");
const SITE_ORIGIN = window.location.origin || "https://www.krafthaus.app";
const WORKSPACE_ROUTE_PATH = "/workspace";
const LEGACY_DASHBOARD_ROUTE_PATH = "/dashboard";
const LEGACY_RUN_ROUTE_PATH = "/pilot";
const DECISION_MODAL_QUERY_PARAM = "intake";
const SECTION_ROUTE_MAP = {
  product: "/product",
  workflow: "/workflow",
  pricing: "/pricing",
  dashboard: WORKSPACE_ROUTE_PATH,
};
const ROUTE_VIEW_MAP = Object.freeze({
  "/": "home",
  "/product": "product",
  "/workflow": "workflow",
  "/pricing": "pricing",
  "/workspace": "dashboard",
  "/pilot": "dashboard",
  "/dashboard": "dashboard",
});
const ROUTE_VIEW_CLASSES = Object.freeze(
  Array.from(new Set(Object.values(ROUTE_VIEW_MAP))).map((view) => `route-view-${view}`)
);
const DECISION_PREFILL_QUERY_KEYS = Object.freeze({
  decisionType: ["decisionType", "decision_type", "pack"],
  kpiBriefCount: ["kpiBriefCount", "kpi_brief_count", "briefs", "kpiCount"],
  optionReadiness: ["optionReadiness", "option_readiness"],
  targetDate: ["targetDate", "target_date"],
  kpiMetric: ["kpiMetric", "kpi_metric", "metric"],
  kpiBaseline: ["kpiBaseline", "kpi_baseline", "baseline"],
  kpiTarget: ["kpiTarget", "kpi_target"],
  optionList: ["options", "option_list"],
  constraint: ["constraint", "guardrail"],
  companyData: ["companyData", "company_data", "internalData", "internal_data"],
  notes: ["notes", "question", "brief"],
  source: ["prefillSource", "prefill_source", "prefill", "source"],
});
const ROUTE_SEO_META = Object.freeze({
  "/": Object.freeze({
    title: "Krafthaus | Decision Memos",
    description:
      "Turn product debate into a decision with one clear call, guardrails, rollback triggers, and audit trace.",
  }),
  "/product": Object.freeze({
    title: "Product | Krafthaus Decision Packets",
    description:
      "See how Krafthaus structures a KPI decision packet: owner, options, recommendation, risk gates, and runtime handoff.",
  }),
  "/workflow": Object.freeze({
    title: "How It Works | Krafthaus",
    description:
      "Frame the decision, review the packet, and receive one clear brief.",
  }),
  "/pricing": Object.freeze({
    title: "Pricing | Krafthaus",
    description:
      "Buy credits when you have a real call to make and receive one clear brief with guardrails, rollback triggers, and audit trace.",
  }),
  "/workspace": Object.freeze({
    title: "Workspace | Krafthaus",
    description:
      "Track credits, packet status, decision memos, and new runs from one workspace.",
  }),
  "/pilot": Object.freeze({
    title: "Workspace | Krafthaus",
    description:
      "Track credits, packet status, decision memos, and new runs from one workspace.",
  }),
  "/dashboard": Object.freeze({
    title: "Workspace | Krafthaus",
    description:
      "Track credits, packet status, decision memos, and new runs from one workspace.",
  }),
});
const MARKETING_FUNNEL_STEPS = ["hero", "product", "workflow", "pricing", "run"];
const MARKETING_STEP_ORDER = {
  hero: 0,
  product: 1,
  workflow: 2,
  pricing: 3,
  run: 4,
};
const MARKETING_SECTION_VIEW_EVENTS = Object.freeze({
  hero: "hero_view",
  pricing: "pricing_view",
  run: "decision_run_view",
});
const MARKETING_VISITOR_KEY = "krafthaus_marketing_visitor_id_v1";
const HERO_COPY_EXPERIMENT = Object.freeze({
  id: "hero_copy_v1",
  storageKey: "krafthaus_ab_hero_copy_v1",
  queryParam: "ab_hero_copy",
  variants: Object.freeze({
    control: Object.freeze({
      headline: "One KPI. One owner. One written call.",
      subhead:
        "Submit one pricing, onboarding, or growth decision. Krafthaus compares options and returns the memo that names the winner, why it wins, and what to do next.",
    }),
    execution: Object.freeze({
      headline: "One KPI. One owner. One written call.",
      subhead:
        "Submit one pricing, onboarding, or growth decision. Krafthaus compares options and returns the memo that names the winner, why it wins, and what to do next.",
    }),
  }),
});
const DECISION_FREE_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "icloud.com",
  "yahoo.com",
  "proton.me",
  "protonmail.com",
  "aol.com",
]);
const WORKFLOW_ROLE_LENS_PRESETS = Object.freeze({
  pm: Object.freeze({
    title: "PM example: starter pricing anchor",
    subtitle:
      "One pricing call tied to self-serve conversion, with a single owner and clear launch guardrails.",
    note: "PM lens: frame one KPI movement call, lock options, and route one execution-ready decision packet.",
    kpi: "Self-serve conversion: choose the Q2 starter price anchor.",
    options: "Option A: $15 anchor, Option B: $20 anchor, Option C: $15 with annual default.",
    decision: "Recommended call: Option A, policy-safe, launch-capacity confirmed.",
    artifact: "Packet JSON + audit trace + operator summary for weekly review.",
    outcome: "Outcome feedback: first-window uplift and reversal checks are logged into the next brief.",
    packQuestion:
      "PM lens: Self-serve conversion KPI. Which option should we ship now: $15 anchor, $20 anchor, or $15 + annual default?",
  }),
  marketing: Object.freeze({
    title: "Marketing example: activation channel spend split",
    subtitle:
      "Weekly spend routing decision tied to activation-rate KPI while protecting CAC and creative capacity.",
    note: "Marketing lens: choose one focused campaign action, not a broad strategy deck.",
    kpi: "Activation rate: choose this week's spend split across paid social options.",
    options:
      "Option A: 60% creator ads, Option B: 40% creator + 20% search, Option C: search-heavy retargeting.",
    decision: "Recommended call: Option B, CAC ceiling respected, creative load within team capacity.",
    artifact: "Packet JSON with spend guardrails, confidence spread, and owner-ready next actions.",
    outcome: "Outcome feedback: channel-level lift and payback signal are fed into next week's brief.",
    packQuestion:
      "Marketing lens: Activation KPI. Which spend split should we run now across creator ads, search, and retargeting?",
  }),
  finance: Object.freeze({
    title: "Finance example: retention offer policy",
    subtitle:
      "One operating decision tied to net revenue retention while honoring margin floor and support load caps.",
    note: "Finance lens: convert tradeoff debates into one policy-safe call with explicit constraints.",
    kpi: "Net revenue retention: choose one renewal offer policy for at-risk accounts this cycle.",
    options:
      "Option A: 10% annual incentive, Option B: 15% annual incentive, Option C: service-credit based retention.",
    decision: "Recommended call: Option A, gross margin floor passed, downside exposure contained.",
    artifact: "Decision packet + audit trace showing constraints, policy checks, and runtime verdict.",
    outcome: "Outcome feedback: retention lift vs margin impact updates the next review cycle.",
    packQuestion:
      "Finance lens: NRR KPI. Which renewal offer policy should we run this cycle: 10% annual incentive, 15% annual incentive, or service credits?",
  }),
});
const DECISION_RUN_REAL_EXAMPLE_PREFILL = Object.freeze({
  decisionType: "pricing-anchor",
  kpiBriefCount: "1",
  optionReadiness: "ready",
  kpiMetric: "Expansion MRR from paid API accounts near monthly usage limits",
  kpiBaseline: "$8,700 expansion MRR (last 30 days; 42 accounts above 90% capacity)",
  kpiTarget: ">= $12,000 expansion MRR within 45 days while keeping churn stable",
  notes: "KPI 1: Should decide use automatic overage billing or burst packs for extra API usage?",
  options: [
    "Option A: Burst packs only (manual top-up, no automatic overage billing)",
    "Option B: Automatic overage billing above monthly plan capacity",
    "Option C: Hybrid (burst packs default + optional capped automatic overage)",
  ].join("\n"),
  constraint:
    "No surprise billing is allowed: customers must have explicit spend caps and usage alerts, logo churn must stay <= 2.0%, and support SLA attainment must stay >= 95%.",
  companyData: [
    "Current logo churn: 1.8%",
    "Support SLA attainment: 96.4%",
    "Near-capacity paid API accounts: 42",
    "Expansion MRR baseline (30d): $8,700",
  ].join("\n"),
  source: "decide_real_example",
});

const voteStorageKey = "krafthausVotes";
const alphaSubmissionStorageKey = "krafthausAlphaSubmissions";
const alphaVoteStorageKey = "krafthausAlphaVotes";
const sentimentVoteStorageKey = "krafthausSentimentVotes";
const runtimeStateStorageKey = "krafthausRuntimeState";
const outcomeStorageKey = "krafthausDecisionOutcomes";
const validPairwiseNames = new Set(projectList.map((project) => project.name));
const proofBaselines = {
  cycleHours: 12,
  signalHours: 5,
  confidencePct: 9,
  actionRatePct: 22,
};
const proofSeedDefaults = {
  cycleHours: 6,
  signalHours: 2,
  confidencePct: 42,
  actionRatePct: 42,
};
const caseSeedDefaults = {
  sample: true,
  title: "Illustrative usage-billing decision snapshot",
  summary:
    "De-identified illustrative case showing one decision from question to recommendation.",
  problem: "Should we use automatic overage billing or burst packs for extra API usage this cycle?",
  options: "A) Burst packs only, B) Automatic overage billing, C) Hybrid (burst default + capped opt-in overage)",
  recommendation: "Ship hybrid usage policy (policy-safe).",
  outcome: "Estimated +2% to +5% directional lift in target metric versus baseline (illustrative).",
  votes: "Sample",
  lead: "Directional",
  verdict: "Illustrative",
  date: "Sample",
};
const decisionReasonCodes = new Set([
  "EVIDENCE_LOW_VOLUME",
  "EVIDENCE_LOW_SEPARATION",
  "EVIDENCE_SEGMENT_CONFLICT",
  "EVIDENCE_STALE",
  "CONSTRAINT_MARGIN_FLOOR",
  "CONSTRAINT_SUPPORT_LOAD",
  "CONSTRAINT_DELIVERY_CAPACITY",
  "CONSTRAINT_REGULATORY",
  "STRATEGIC_OVERRIDE",
  "RUNTIME_CONFLICT",
  "INTEGRATION_DATA_ERROR",
  "POST_LAUNCH_REGRET",
]);
const demoSeedTemplate = [
  {
    alpha: "Use $15 monthly starter as primary pricing anchor",
    rationale: "Test conversion and retention mix for new self-serve cohort.",
  },
  {
    alpha: "Use $20 monthly starter as primary pricing anchor",
    rationale: "Prioritize higher ARPU for lower-touch acquisition channels.",
  },
  {
    alpha: "Ship dark mode before calendar integration",
    rationale: "Reduce churn on existing users asking for readability updates.",
  },
  {
    alpha: "Launch in US first, then EU rollout",
    rationale: "Start where support coverage and policy clarity are strongest.",
  },
];

let latestAlphaCode = "";
let supabaseClient = null;
let pairwiseVoteController = null;
let proofController = null;
let runtimeController = null;
let decisionRunController = null;
let decisionRunModalController = null;
let decisionRunStepperController = null;
let packetValidatorController = null;
let outcomeController = null;
let marketingFunnelState = null;

function normalizeVoteState(state) {
  const normalizedCounts = {};
  let normalizedTotal = 0;
  let changed = false;

  Object.entries(state.counts || {}).forEach(([name, count]) => {
    const numeric = Number(count);
    if (!validPairwiseNames.has(name) || !Number.isFinite(numeric) || numeric <= 0) {
      changed = true;
      return;
    }
    const safeCount = Math.floor(numeric);
    normalizedCounts[name] = safeCount;
    normalizedTotal += safeCount;
    if (safeCount !== count) {
      changed = true;
    }
  });

  const hasValidLast =
    state.last &&
    typeof state.last === "object" &&
    validPairwiseNames.has(state.last.name) &&
    Number.isFinite(Number(state.last.ts));

  if (!hasValidLast && state.last) {
    changed = true;
  }

  if (normalizedTotal !== Number(state.total || 0)) {
    changed = true;
  }

  return {
    changed,
    value: {
      total: normalizedTotal,
      counts: normalizedCounts,
      last: hasValidLast ? state.last : null,
    },
  };
}

function safeParse(json) {
  const appUtils = window.KrafthausAppUtils;
  if (appUtils && typeof appUtils.safeParse === "function") {
    return appUtils.safeParse(json);
  }
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function trackEvent(eventName, meta = {}) {
  markMarketingFunnelFromEvent(eventName, meta);

  const payload = {
    event: asString(eventName) || "unknown",
    path: window.location.pathname,
    ts: new Date().toISOString(),
    meta,
  };

  const body = JSON.stringify(payload);
  const blob = new Blob([body], { type: "application/json" });

  if (navigator.sendBeacon) {
    navigator.sendBeacon(TRACK_EVENT_ENDPOINT, blob);
    return;
  }

  fetch(TRACK_EVENT_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: true,
  }).catch(() => {});
}

function asString(value) {
  const appUtils = window.KrafthausAppUtils;
  if (appUtils && typeof appUtils.asString === "function") {
    return appUtils.asString(value);
  }
  return typeof value === "string" ? value.trim() : "";
}

function normalizePathname(pathname) {
  const path = asString(pathname) || "/";
  if (path === "/") return "/";
  return path.endsWith("/") ? path.slice(0, -1) || "/" : path;
}

function getCanonicalRoutePath(pathname) {
  const normalizedPath = normalizePathname(pathname || window.location.pathname);
  if (normalizedPath === LEGACY_DASHBOARD_ROUTE_PATH || normalizedPath === LEGACY_RUN_ROUTE_PATH) {
    return WORKSPACE_ROUTE_PATH;
  }
  return normalizedPath;
}

function isRunWorkspacePath(pathname) {
  const normalizedPath = normalizePathname(pathname || window.location.pathname);
  return (
    normalizedPath === WORKSPACE_ROUTE_PATH ||
    normalizedPath === LEGACY_DASHBOARD_ROUTE_PATH ||
    normalizedPath === LEGACY_RUN_ROUTE_PATH
  );
}

function setMetaContent(selector, content) {
  if (!content) return;
  const node = document.head.querySelector(selector);
  if (!node) return;
  node.setAttribute("content", content);
}

function setCanonicalHref(url) {
  if (!url) return;
  const node = document.head.querySelector("link[rel='canonical']");
  if (!node) return;
  node.setAttribute("href", url);
}

function updateRouteSeoMetadata(pathname) {
  if (!isMarketingPage()) return;
  const normalizedPath = normalizePathname(pathname || window.location.pathname);
  const canonicalPath = getCanonicalRoutePath(normalizedPath);
  const fallback = ROUTE_SEO_META["/"];
  const routeMeta = ROUTE_SEO_META[canonicalPath] || ROUTE_SEO_META[normalizedPath] || fallback;
  if (!routeMeta) return;

  const canonicalUrl = `${SITE_ORIGIN}${canonicalPath}`;

  document.title = routeMeta.title;
  setMetaContent("meta[name='description']", routeMeta.description);
  setMetaContent("meta[property='og:title']", routeMeta.title);
  setMetaContent("meta[property='og:description']", routeMeta.description);
  setMetaContent("meta[property='twitter:title']", routeMeta.title);
  setMetaContent("meta[property='twitter:description']", routeMeta.description);
  setMetaContent("meta[property='og:url']", canonicalUrl);
  setCanonicalHref(canonicalUrl);
}

function initRouteSeoMetadata() {
  if (!isMarketingPage()) return;
  updateRouteSeoMetadata(window.location.pathname);

  window.addEventListener("krafthaus:routechange", (event) => {
    const pathFromEvent = event && event.detail ? event.detail.pathname : "";
    updateRouteSeoMetadata(pathFromEvent || window.location.pathname);
  });

  window.addEventListener("popstate", () => {
    updateRouteSeoMetadata(window.location.pathname);
  });
}

function getRouteView(pathname) {
  const normalizedPath = normalizePathname(pathname || window.location.pathname);
  return ROUTE_VIEW_MAP[normalizedPath] || "home";
}

function applyRouteView(pathname) {
  if (!isMarketingPage() || !document.body) return;
  const viewClass = `route-view-${getRouteView(pathname)}`;
  ROUTE_VIEW_CLASSES.forEach((name) => document.body.classList.remove(name));
  document.body.classList.add(viewClass);
}

function initRouteViewMode() {
  if (!isMarketingPage()) return;
  applyRouteView(window.location.pathname);

  window.addEventListener("krafthaus:routechange", (event) => {
    const pathFromEvent = event && event.detail ? event.detail.pathname : "";
    applyRouteView(pathFromEvent || window.location.pathname);
  });

  window.addEventListener("popstate", () => {
    applyRouteView(window.location.pathname);
  });
}

function bindEventById(id, eventName, handler) {
  const node = document.getElementById(id);
  if (!node) return null;
  node.addEventListener(eventName, handler);
  return node;
}

function bindEvents(bindings) {
  bindings.forEach(([id, eventName, handler]) => {
    bindEventById(id, eventName, handler);
  });
}

function getVoteState() {
  const raw = localStorage.getItem(voteStorageKey);
  const stored = raw ? safeParse(raw) : null;
  if (!stored || typeof stored !== "object") {
    return { total: 0, counts: {}, last: null };
  }
  const normalized = normalizeVoteState({
    total: stored.total || 0,
    counts: stored.counts || {},
    last: stored.last || null,
  });
  if (normalized.changed) {
    saveVoteState(normalized.value);
  }
  return normalized.value;
}

function saveVoteState(state) {
  localStorage.setItem(voteStorageKey, JSON.stringify(state));
}

function getLocalArray(key) {
  const raw = localStorage.getItem(key);
  const parsed = raw ? safeParse(raw) : null;
  return Array.isArray(parsed) ? parsed : [];
}

function saveLocalArray(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function getLocalSubmissions() {
  return getLocalArray(alphaSubmissionStorageKey);
}

function saveLocalSubmissions(value) {
  saveLocalArray(alphaSubmissionStorageKey, value);
}

function getLocalAlphaVotes() {
  return getLocalArray(alphaVoteStorageKey);
}

function saveLocalAlphaVotes(value) {
  saveLocalArray(alphaVoteStorageKey, value);
}

function getLocalSentimentVotes() {
  return getLocalArray(sentimentVoteStorageKey);
}

function saveLocalSentimentVotes(value) {
  saveLocalArray(sentimentVoteStorageKey, value);
}

function getLocalOutcomes() {
  return getLocalArray(outcomeStorageKey);
}

function saveLocalOutcomes(value) {
  saveLocalArray(outcomeStorageKey, value);
}

function getRuntimeState() {
  const raw = localStorage.getItem(runtimeStateStorageKey);
  const parsed = raw ? safeParse(raw) : null;
  if (!parsed || typeof parsed !== "object") {
    return null;
  }
  if (!parsed.sentAt || !parsed.payload || !parsed.result) {
    return null;
  }
  return parsed;
}

function saveRuntimeState(state) {
  localStorage.setItem(runtimeStateStorageKey, JSON.stringify(state));
}

function nextLocalCode(submissions) {
  const max = submissions.reduce((highest, item) => {
    const match = String(item.code || "").match(/^X(\d+)$/i);
    if (!match) return highest;
    return Math.max(highest, Number(match[1]));
  }, 0);
  return `X${max + 1}`;
}

function createLocalSubmission(alpha, rationale) {
  const submissions = getLocalSubmissions();
  const record = {
    id: Date.now() + Math.floor(Math.random() * 1000),
    alpha,
    rationale,
    code: nextLocalCode(submissions),
    created_at: new Date().toISOString(),
  };
  submissions.unshift(record);
  saveLocalSubmissions(submissions);
  return record;
}

function clearLocalDemoData() {
  localStorage.removeItem(alphaSubmissionStorageKey);
  localStorage.removeItem(alphaVoteStorageKey);
  localStorage.removeItem(sentimentVoteStorageKey);
  localStorage.removeItem(voteStorageKey);
  localStorage.removeItem(runtimeStateStorageKey);
  localStorage.removeItem(outcomeStorageKey);
  latestAlphaCode = "";
}

function seedLocalDemoData() {
  const existing = getLocalSubmissions();
  if (existing.length) {
    return { seeded: false, reason: "existing" };
  }

  const created = demoSeedTemplate.map((item) => createLocalSubmission(item.alpha, item.rationale));

  const votes = [];
  const voteWeights = [10, 6, 4, 3];
  created.forEach((submission, index) => {
    const weight = voteWeights[index] || 1;
    for (let i = 0; i < weight; i += 1) {
      votes.push({ alpha_id: submission.id, created_at: new Date().toISOString() });
    }
  });
  saveLocalAlphaVotes(votes);

  const sentimentVotes = [
    { direction: "bullish", created_at: new Date().toISOString() },
    { direction: "bullish", created_at: new Date().toISOString() },
    { direction: "bullish", created_at: new Date().toISOString() },
    { direction: "bearish", created_at: new Date().toISOString() },
  ];
  saveLocalSentimentVotes(sentimentVotes);

  // Keep pairwise lab aligned with current product scenarios in demo mode.
  saveVoteState({
    total: 6,
    counts: {
      "Launch dark mode first": 3,
      "Use $15 starter plan": 2,
      "Roll out to US first": 1,
    },
    last: { name: "Launch dark mode first", ts: Date.now() },
  });

  saveLocalOutcomes([
    {
      id: `out-${Date.now()}-1`,
      executed_option_code: "X1",
      primary_kpi_name: "trial_to_paid_rate",
      primary_kpi_baseline: 0.052,
      primary_kpi_observed: 0.061,
      evaluation_window_days: 14,
      was_overridden: false,
      override_reason_code: "",
      reversed: false,
      reversal_reason_code: "",
      outcome_class: "SUCCESS",
      created_at: new Date().toISOString(),
    },
    {
      id: `out-${Date.now()}-2`,
      executed_option_code: "X2",
      primary_kpi_name: "conversion_rate",
      primary_kpi_baseline: 0.04,
      primary_kpi_observed: 0.039,
      evaluation_window_days: 10,
      was_overridden: false,
      override_reason_code: "",
      reversed: true,
      reversal_reason_code: "POST_LAUNCH_REGRET",
      outcome_class: "REVERSED",
      created_at: new Date().toISOString(),
    },
  ]);

  return { seeded: true, count: created.length };
}

function formatTimestamp(ts) {
  const appUtils = window.KrafthausAppUtils;
  if (appUtils && typeof appUtils.formatTimestamp === "function") {
    return appUtils.formatTimestamp(ts);
  }
  if (!ts) return "";
  const date = new Date(ts);
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function formatDateYmd(value) {
  const appUtils = window.KrafthausAppUtils;
  if (appUtils && typeof appUtils.formatDateYmd === "function") {
    return appUtils.formatDateYmd(value);
  }
  const raw = asString(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return "-";
  const date = new Date(`${raw}T00:00:00`);
  if (!Number.isFinite(date.getTime())) return raw;
  return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

function formatReplyByDate(fromDate = new Date()) {
  const appUtils = window.KrafthausAppUtils;
  if (appUtils && typeof appUtils.formatReplyByDate === "function") {
    return appUtils.formatReplyByDate(fromDate);
  }
  return "about 1 hour";
}

function formatOptionReadiness(value) {
  const normalized = asString(value).toLowerCase();
  if (normalized === "ready") return "Compare my exact options";
  if (normalized === "partial") return "Clean up rough options I already have";
  if (normalized === "needs_shaping") return "Draft from what I provide";
  return "-";
}

function buildDateOffsetYmd(daysOffset = 14) {
  const target = new Date();
  target.setDate(target.getDate() + daysOffset);
  const year = target.getFullYear();
  const month = String(target.getMonth() + 1).padStart(2, "0");
  const day = String(target.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function setDecisionTargetDateDefault(dateInput) {
  if (!dateInput || asString(dateInput.value)) return;
  dateInput.value = buildDateOffsetYmd(14);
}

function setFieldValue(field, value) {
  if (!field || !asString(value)) return false;

  if (field instanceof HTMLSelectElement) {
    const hasOption = Array.from(field.options).some((option) => option.value === value);
    if (!hasOption) return false;
    field.value = value;
    return true;
  }

  field.value = value;
  return true;
}

function emitFieldEvents(field) {
  if (!field || typeof field.dispatchEvent !== "function") return;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
}

function truncateText(value, maxLen) {
  const appUtils = window.KrafthausAppUtils;
  if (appUtils && typeof appUtils.truncateText === "function") {
    return appUtils.truncateText(value, maxLen);
  }
  const text = asString(value);
  if (!text) return "-";
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(0, maxLen - 1)).trimEnd()}...`;
}

function parseTimestamp(ts) {
  const appUtils = window.KrafthausAppUtils;
  if (appUtils && typeof appUtils.parseTimestamp === "function") {
    return appUtils.parseTimestamp(ts);
  }
  const ms = new Date(ts).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function isMarketingPage() {
  return document.body.classList.contains("page-marketing");
}

function readLocalStorageValue(key) {
  if (!key) return "";
  try {
    return asString(localStorage.getItem(key));
  } catch {
    return "";
  }
}

function writeLocalStorageValue(key, value) {
  if (!key) return false;
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function hashString(value) {
  const text = asString(value);
  if (!text) return 0;
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash << 5) - hash + text.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

function getMarketingVisitorId() {
  if (!isMarketingPage()) return "";

  const existing = readLocalStorageValue(MARKETING_VISITOR_KEY);
  if (existing) return existing;

  const generated = `khv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  writeLocalStorageValue(MARKETING_VISITOR_KEY, generated);
  return generated;
}

function resolveExperimentVariant(experiment) {
  if (!experiment || typeof experiment !== "object") return "control";

  const variants = Object.keys(experiment.variants || {});
  if (!variants.length) return "control";

  const search = new URLSearchParams(window.location.search);
  const forced = asString(search.get(experiment.queryParam)).toLowerCase();
  if (forced && variants.includes(forced)) {
    writeLocalStorageValue(experiment.storageKey, forced);
    return forced;
  }

  const stored = readLocalStorageValue(experiment.storageKey).toLowerCase();
  if (stored && variants.includes(stored)) {
    return stored;
  }

  const visitorId = getMarketingVisitorId() || "anon";
  const seed = `${visitorId}:${experiment.id}`;
  const index = hashString(seed) % variants.length;
  const picked = variants[index] || "control";
  writeLocalStorageValue(experiment.storageKey, picked);
  return picked;
}

function initHeroCopyExperiment() {
  if (!isMarketingPage()) return;

  const headlineEl = document.getElementById("hero-headline");
  const subheadEl = document.getElementById("hero-subhead");
  if (!headlineEl || !subheadEl) return;

  const variantKey = resolveExperimentVariant(HERO_COPY_EXPERIMENT);
  const variant =
    HERO_COPY_EXPERIMENT.variants[variantKey] || HERO_COPY_EXPERIMENT.variants.control;
  if (!variant) return;

  if (variant.headline === "One KPI. One owner. One written call.") {
    headlineEl.innerHTML =
      '<span class="hero-headline-line">One KPI. One owner.</span><br><span class="hero-headline-line">One written call.</span>';
  } else {
    headlineEl.textContent = variant.headline;
  }
  subheadEl.textContent = variant.subhead;
  document.body.dataset.heroCopyVariant = variantKey;

  trackEvent("marketing_ab_variant_exposed", {
    experiment: HERO_COPY_EXPERIMENT.id,
    variant: variantKey,
    slot: "hero_copy",
  });
}

function getMarketingFunnelState() {
  if (!isMarketingPage()) return null;
  if (marketingFunnelState) return marketingFunnelState;

  marketingFunnelState = {
    highestStep: "hero",
    maxScrollDepth: 0,
    viewedSteps: {},
    clickedDecisionCta: false,
    decisionSubmitClicked: false,
    decisionSubmitSuccess: false,
    dropoffSent: false,
  };
  return marketingFunnelState;
}

function promoteMarketingFunnelStep(stepId) {
  const state = getMarketingFunnelState();
  if (!state) return;
  const step = asString(stepId);
  const stepOrder = MARKETING_STEP_ORDER[step];
  const currentOrder = MARKETING_STEP_ORDER[state.highestStep] ?? 0;
  if (stepOrder != null && stepOrder > currentOrder) {
    state.highestStep = step;
  }
}

function markMarketingFunnelFromTrackId(trackId) {
  const state = getMarketingFunnelState();
  if (!state) return;
  const id = asString(trackId);
  if (!id) return;

  if (id.includes("start_krafthaus_decision") || id.includes("start_batch") || id.includes("start_single_kpi")) {
    state.clickedDecisionCta = true;
  }

  if (id.includes("decision_submit_intake")) {
    state.decisionSubmitClicked = true;
    promoteMarketingFunnelStep("run");
  }

  if (id.startsWith("pricing_")) {
    promoteMarketingFunnelStep("pricing");
  } else if (id.startsWith("workflow_")) {
    promoteMarketingFunnelStep("workflow");
  } else if (id.startsWith("hero_")) {
    promoteMarketingFunnelStep("product");
  } else if (id.startsWith("decision_")) {
    promoteMarketingFunnelStep("run");
  } else if (id.startsWith("mobile_")) {
    promoteMarketingFunnelStep("run");
  }
}

function markMarketingFunnelFromEvent(eventName, meta = {}) {
  const state = getMarketingFunnelState();
  if (!state) return;

  const name = asString(eventName);
  if (!name) return;

  if (name === "decision_intake_submit_success") {
    state.decisionSubmitSuccess = true;
    state.decisionSubmitClicked = true;
    promoteMarketingFunnelStep("run");
    return;
  }

  if (name === "intake_submit") {
    state.decisionSubmitSuccess = true;
    state.decisionSubmitClicked = true;
    promoteMarketingFunnelStep("run");
    return;
  }

  if (name === "decision_intake_form_start") {
    promoteMarketingFunnelStep("run");
    return;
  }

  if (name === "hero_view") {
    promoteMarketingFunnelStep("hero");
    return;
  }

  if (name === "pricing_view") {
    promoteMarketingFunnelStep("pricing");
    return;
  }

  if (name === "decision_run_view") {
    promoteMarketingFunnelStep("run");
    return;
  }

  if (name === "pack_cta_click") {
    state.clickedDecisionCta = true;
    return;
  }

  if (name === "workflow_role_lens_select") {
    promoteMarketingFunnelStep("workflow");
    return;
  }

  if (name === "faq_item_open") {
    promoteMarketingFunnelStep("pricing");
    return;
  }

  if (name === "decision_option_readiness_select") {
    promoteMarketingFunnelStep("run");
    return;
  }

  if (name === "cta_click") {
    markMarketingFunnelFromTrackId(meta.id);
  }
}

function initMarketingScrollDepthTracking() {
  if (!isMarketingPage()) return;
  const state = getMarketingFunnelState();
  if (!state) return;

  const depthMarks = [25, 50, 75, 90];
  const fired = new Set();
  let rafId = null;

  const computeDepth = () => {
    const scrollTop = window.scrollY || window.pageYOffset || 0;
    const doc = document.documentElement;
    const maxScrollable = Math.max(1, doc.scrollHeight - window.innerHeight);
    return Math.min(100, Math.max(0, Math.round((scrollTop / maxScrollable) * 100)));
  };

  const syncDepth = () => {
    rafId = null;
    const depth = computeDepth();
    if (depth > state.maxScrollDepth) {
      state.maxScrollDepth = depth;
    }

    depthMarks.forEach((mark) => {
      if (depth >= mark && !fired.has(mark)) {
        fired.add(mark);
        trackEvent("marketing_scroll_depth", { depth_pct: mark });
      }
    });
  };

  const scheduleDepthSync = () => {
    if (rafId != null) return;
    rafId = window.requestAnimationFrame(syncDepth);
  };

  syncDepth();
  window.addEventListener("scroll", scheduleDepthSync, { passive: true });
  window.addEventListener("resize", scheduleDepthSync);
}

function initMarketingFunnelStepTracking() {
  if (!isMarketingPage()) return;
  const state = getMarketingFunnelState();
  if (!state) return;

  const sections = MARKETING_FUNNEL_STEPS.map((step) => ({ step, node: document.getElementById(step) })).filter(
    (item) => item.node
  );
  if (!sections.length) return;

  const markStepViewed = (step) => {
    if (state.viewedSteps[step]) return;
    state.viewedSteps[step] = true;
    promoteMarketingFunnelStep(step);
    trackEvent("marketing_funnel_step_view", { step });
    const sectionEvent = MARKETING_SECTION_VIEW_EVENTS[step];
    if (sectionEvent) {
      trackEvent(sectionEvent, { step, source: "section_observer" });
    }
  };

  if (!("IntersectionObserver" in window)) {
    sections.forEach((item) => markStepViewed(item.step));
    return;
  }

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const step = entry.target.getAttribute("id");
        if (!step) return;
        markStepViewed(step);
      });
    },
    { threshold: 0.35, rootMargin: "0px 0px -20% 0px" }
  );

  sections.forEach((item) => observer.observe(item.node));
}

function flushMarketingDropoff(reason = "pagehide") {
  const state = getMarketingFunnelState();
  if (!state || state.dropoffSent) return;
  state.dropoffSent = true;

  const payload = {
    reason,
    highest_step: state.highestStep,
    max_scroll_depth: state.maxScrollDepth,
    clicked_decision_cta: state.clickedDecisionCta,
    decision_submit_clicked: state.decisionSubmitClicked,
    decision_submit_success: state.decisionSubmitSuccess,
  };

  if (state.decisionSubmitSuccess) {
    trackEvent("marketing_funnel_complete", payload);
    return;
  }

  trackEvent("marketing_funnel_dropoff", payload);
}

function initMarketingDropoffTracking() {
  if (!isMarketingPage()) return;
  window.addEventListener("pagehide", () => flushMarketingDropoff("pagehide"));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushMarketingDropoff("visibility_hidden");
    }
  });
}

function initSectionRoutes() {
  const navApi = window.KrafthausMarketingNav;
  if (!navApi || typeof navApi.initSectionRoutes !== "function") return;
  navApi.initSectionRoutes({ sectionRouteMap: SECTION_ROUTE_MAP });
}

async function initLaunchHealthIndicator() {
  if (!isMarketingPage()) return;
  const indicator = document.getElementById("launch-health-indicator");
  const textNode = indicator?.querySelector("[data-launch-health-text]");
  if (!indicator || !textNode) return;

  const setIndicator = (state, message) => {
    indicator.dataset.state = state;
    textNode.textContent = message;
  };

  setIndicator("checking", "Checking system status...");

  try {
    const response = await fetch("/api/health", { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`Health endpoint returned ${response.status}`);
    }

    const payload = await response.json().catch(() => null);
    const healthy = Boolean(payload?.ok && asString(payload?.status).toLowerCase() === "healthy");
    if (healthy) {
      setIndicator("ok", "All systems operational");
      return;
    }
    setIndicator("warn", "Partial service disruption");
  } catch {
    setIndicator("warn", "Status unavailable");
  }
}

function formatDuration(hours) {
  const appUtils = window.KrafthausAppUtils;
  if (appUtils && typeof appUtils.formatDuration === "function") {
    return appUtils.formatDuration(hours);
  }
  if (hours == null || !Number.isFinite(hours)) return "--";
  if (hours < 48) {
    const roundedHours = Math.max(1, Math.round(hours));
    return `${roundedHours} hour${roundedHours === 1 ? "" : "s"}`;
  }
  const days = hours / 24;
  const roundedDays = days < 10 ? Math.round(days * 10) / 10 : Math.round(days);
  return `${roundedDays} day${roundedDays === 1 ? "" : "s"}`;
}

function formatSignedPercent(value) {
  const appUtils = window.KrafthausAppUtils;
  if (appUtils && typeof appUtils.formatSignedPercent === "function") {
    return appUtils.formatSignedPercent(value);
  }
  if (value == null || !Number.isFinite(value)) return "--";
  const rounded = Math.round(value);
  if (rounded === 0) return "0%";
  return `${rounded > 0 ? "+" : ""}${rounded}%`;
}

function formatPointDelta(value) {
  const appUtils = window.KrafthausAppUtils;
  if (appUtils && typeof appUtils.formatPointDelta === "function") {
    return appUtils.formatPointDelta(value);
  }
  if (value == null || !Number.isFinite(value)) return "--";
  const rounded = Math.round(value);
  return `${rounded > 0 ? "+" : ""}${rounded} pts`;
}

function isSupabaseConfigured() {
  const client = getSupabaseClient();
  if (client && typeof client.isConfigured === "function") {
    return client.isConfigured();
  }
  return Boolean(
    SUPABASE_URL &&
      SUPABASE_ANON_KEY &&
      !SUPABASE_URL.includes("YOUR_PROJECT") &&
      !SUPABASE_ANON_KEY.includes("YOUR_ANON_KEY")
  );
}

function getSupabaseClient() {
  if (supabaseClient) return supabaseClient;
  const supabaseApi = window.KrafthausSupabase;
  if (!supabaseApi || typeof supabaseApi.createClient !== "function") {
    return null;
  }
  supabaseClient = supabaseApi.createClient({
    url: SUPABASE_URL,
    anonKey: SUPABASE_ANON_KEY,
  });
  return supabaseClient;
}

function supabaseHeaders() {
  const client = getSupabaseClient();
  if (client && typeof client.headers === "function") {
    return client.headers();
  }
  return {
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    "Content-Type": "application/json",
    Prefer: "return=representation",
  };
}

async function supabaseGet(path) {
  const client = getSupabaseClient();
  if (client && typeof client.get === "function") {
    return client.get(path);
  }
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: supabaseHeaders(),
  });
  if (!response.ok) {
    throw new Error(await response.text());
  }
  return response.json();
}

async function supabaseInsert(table, payload) {
  const client = getSupabaseClient();
  if (client && typeof client.insert === "function") {
    return client.insert(table, payload);
  }
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: supabaseHeaders(),
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(await response.text());
  }
  return response.json();
}

function setStatus(element, message, type) {
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("success", type === "success");
  element.classList.toggle("error", type === "error");
}

function fillTable(tableId, rows, columns, emptyMessage) {
  const table = document.getElementById(tableId);
  if (!table) return;
  const tbody = table.querySelector("tbody");
  if (!tbody) return;
  tbody.innerHTML = "";

  if (!rows.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = columns;
    td.className = "table-empty";
    td.textContent = emptyMessage;
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  rows.forEach((cells) => {
    const tr = document.createElement("tr");
    cells.forEach((cell) => {
      const td = document.createElement("td");
      td.textContent = cell;
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
}

function wireFeedCodePicker() {
  const table = document.getElementById("alpha-feed");
  const codeInput = document.getElementById("alpha-vote-code");
  const status = document.getElementById("alpha-vote-status");
  if (!table || !codeInput) return;

  const rows = table.querySelectorAll("tbody tr");
  rows.forEach((row) => {
    if (row.querySelector(".table-empty")) return;
    const codeCell = row.querySelector("td:last-child");
    if (!codeCell) return;
    const code = codeCell.textContent.trim();
    if (!code) return;

    row.classList.add("row-actionable");
    row.title = `Use ${code} in the vote form`;
    row.addEventListener("click", () => {
      codeInput.value = code;
      setStatus(status, `Loaded ${code} from option feed.`, "");
    });
  });
}

function computeActionRate(sentimentVotes) {
  if (!sentimentVotes.length) return null;
  const byDay = {};

  sentimentVotes.forEach((vote) => {
    const ts = parseTimestamp(vote.created_at);
    if (ts == null) return;
    const day = new Date(ts).toISOString().slice(0, 10);
    if (!byDay[day]) {
      byDay[day] = { bullish: 0, bearish: 0, total: 0 };
    }
    if (vote.direction === "bullish") byDay[day].bullish += 1;
    if (vote.direction === "bearish") byDay[day].bearish += 1;
    byDay[day].total += 1;
  });

  const days = Object.values(byDay);
  if (!days.length) return null;

  const readyDays = days.filter((day) => {
    if (day.total < 4) return false;
    const pdi = Math.round((Math.abs(day.bullish - day.bearish) / day.total) * 100);
    return pdi >= 20;
  }).length;

  return Math.round((readyDays / days.length) * 100);
}

function summarizeSentimentVotes(votes) {
  const bullish = votes.filter((vote) => vote.direction === "bullish").length;
  const bearish = votes.filter((vote) => vote.direction === "bearish").length;
  const total = bullish + bearish;
  const pdi = total ? Math.round((Math.abs(bullish - bearish) / total) * 100) : 0;
  return { bullish, bearish, total, pdi };
}

function classifyOutcome({ baseline, observed, reversed }) {
  if (reversed) return "REVERSED";
  if (observed > baseline) return "SUCCESS";
  if (observed < baseline) return "FAILURE";
  return "NEUTRAL";
}

function summarizeOutcomes(outcomes) {
  const total = outcomes.length;
  if (!total) {
    return {
      total: 0,
      successRatePct: 0,
      reversalRatePct: 0,
    };
  }

  const successCount = outcomes.filter((item) => item.outcome_class === "SUCCESS").length;
  const reversalCount = outcomes.filter((item) => item.reversed === true).length;

  return {
    total,
    successRatePct: Math.round((successCount / total) * 100),
    reversalRatePct: Math.round((reversalCount / total) * 100),
  };
}

function renderOutcomeSummary() {
  const totalEl = document.getElementById("outcome-total");
  const successRateEl = document.getElementById("outcome-success-rate");
  const reversalRateEl = document.getElementById("outcome-reversal-rate");
  const table = document.getElementById("outcome-table");

  if (!totalEl || !successRateEl || !reversalRateEl || !table) {
    return;
  }

  const outcomes = getLocalOutcomes()
    .slice()
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const summary = summarizeOutcomes(outcomes);

  totalEl.textContent = String(summary.total);
  successRateEl.textContent = `${summary.successRatePct}%`;
  reversalRateEl.textContent = `${summary.reversalRatePct}%`;

  const rows = outcomes.slice(0, 10).map((row) => {
    const delta = Number(row.primary_kpi_observed) - Number(row.primary_kpi_baseline);
    const deltaText = Number.isFinite(delta) ? `${delta > 0 ? "+" : ""}${delta.toFixed(4)}` : "--";
    return [
      formatTimestamp(row.created_at),
      row.executed_option_code || "-",
      row.outcome_class || "-",
      deltaText,
    ];
  });
  fillTable("outcome-table", rows, 4, "No outcomes closed yet.");
}

function setStatusNode(id, isActive) {
  const node = document.getElementById(id);
  if (!node) return;
  node.classList.toggle("is-active", Boolean(isActive));
}

function renderRuntimeState(state) {
  const runtimeStatus = document.getElementById("runtime-status");
  const runtimeResponse = document.getElementById("runtime-response");
  if (!runtimeStatus || !runtimeResponse) return;

  if (!state) {
    setStatus(runtimeStatus, "No runtime request sent yet.", "");
    runtimeResponse.textContent = "Runtime response appears here.";
    return;
  }

  const sentAt = formatTimestamp(state.sentAt);
  const label = state.result?.source === "fallback" ? "Fallback decision packet" : "Runtime response";
  setStatus(runtimeStatus, `${label} captured ${sentAt}.`, "success");
  runtimeResponse.textContent = JSON.stringify(state.result, null, 2);
}

async function refreshStatusRail() {
  if (!document.getElementById("status-rail")) {
    return;
  }

  const runtimeState = getRuntimeState();
  let hasBrief = false;
  let hasVotes = false;
  let confidenceReady = false;
  const hasOutcome = getLocalOutcomes().length > 0;

  if (isSupabaseConfigured()) {
    try {
      const [briefRows, voteRows, sentimentSummaryRows] = await Promise.all([
        supabaseGet("alpha_submissions?select=id&limit=1"),
        supabaseGet("alpha_votes?select=id&limit=1"),
        supabaseGet("sentiment_summary?select=bullish,bearish,total&limit=1"),
      ]);
      hasBrief = briefRows.length > 0;
      hasVotes = voteRows.length > 0;
      const summary = sentimentSummaryRows[0] || { bullish: 0, bearish: 0, total: 0 };
      const bullish = Number(summary.bullish || 0);
      const bearish = Number(summary.bearish || 0);
      const total = Number(summary.total || 0);
      const pdi = total ? Math.round((Math.abs(bullish - bearish) / total) * 100) : 0;
      confidenceReady = total >= 4 && pdi >= 20;
    } catch {
      hasBrief = false;
      hasVotes = false;
      confidenceReady = false;
    }
  } else {
    hasBrief = getLocalSubmissions().length > 0;
    hasVotes = getLocalAlphaVotes().length > 0;
    const sentiment = summarizeSentimentVotes(getLocalSentimentVotes());
    confidenceReady = sentiment.total >= 4 && sentiment.pdi >= 20;
  }

  setStatusNode("status-brief", hasBrief);
  setStatusNode("status-votes", hasVotes);
  setStatusNode("status-confidence", confidenceReady);
  setStatusNode("status-runtime", Boolean(runtimeState));
  setStatusNode("status-outcome", hasOutcome);
}

function getProofController() {
  if (proofController) return proofController;
  const proofApi = window.KrafthausProofUi;
  if (!proofApi || typeof proofApi.createProofController !== "function") {
    return null;
  }
  proofController = proofApi.createProofController({
    proofBaselines,
    proofSeedDefaults,
    caseSeedDefaults,
    isMarketingPage,
    isSupabaseConfigured,
    supabaseGet,
    getLocalSubmissions,
    getLocalAlphaVotes,
    getLocalSentimentVotes,
    computeActionRate,
    parseTimestamp,
    formatDuration,
    formatSignedPercent,
    formatPointDelta,
    formatTimestamp,
    asString,
    fetchDecisionMetrics: fetch,
  });
  return proofController;
}

async function loadCaseStudy() {
  const controller = getProofController();
  if (!controller || typeof controller.loadCaseStudy !== "function") return;
  await controller.loadCaseStudy();
}

async function loadProofMetrics() {
  const controller = getProofController();
  if (!controller || typeof controller.loadProofMetrics !== "function") return;
  await controller.loadProofMetrics();
}

async function loadDecisionEngineMetrics() {
  const controller = getProofController();
  if (!controller || typeof controller.loadDecisionMetrics !== "function") return;
  await controller.loadDecisionMetrics();
}

async function loadAlphaFeed() {
  if (isSupabaseConfigured()) {
    try {
      const rows = await supabaseGet(
        "alpha_submissions?select=created_at,alpha,code&order=created_at.desc&limit=20"
      );
      latestAlphaCode = rows.length ? rows[0].code : "";
      const formatted = rows.map((row) => [
        formatTimestamp(row.created_at),
        row.alpha,
        row.code,
      ]);
      fillTable("alpha-feed", formatted, 3, "No brief options yet.");
      wireFeedCodePicker();
    } catch (error) {
      fillTable("alpha-feed", [], 3, "Unable to load feed.");
    }
    refreshStatusRail();
    return;
  }

  const rows = getLocalSubmissions()
    .slice()
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 20);
  latestAlphaCode = rows.length ? rows[0].code : "";
  const formatted = rows.map((row) => [
    formatTimestamp(row.created_at),
    row.alpha,
    row.code,
  ]);
  fillTable("alpha-feed", formatted, 3, "No brief options yet.");
  wireFeedCodePicker();
  refreshStatusRail();
}

async function loadAlphaLeaderboard() {
  if (isSupabaseConfigured()) {
    try {
      const rows = await supabaseGet(
        "alpha_leaderboard?select=code,alpha,votes&order=votes.desc&limit=12"
      );
      const formatted = rows.map((row) => [row.code, row.alpha, row.votes]);
      fillTable("alpha-leaderboard", formatted, 3, "No ranked options yet.");
    } catch (error) {
      fillTable("alpha-leaderboard", [], 3, "Unable to load leaderboard.");
    }
    refreshStatusRail();
    return;
  }

  const submissions = getLocalSubmissions();
  const votes = getLocalAlphaVotes();
  const voteCount = {};
  votes.forEach((vote) => {
    voteCount[vote.alpha_id] = (voteCount[vote.alpha_id] || 0) + 1;
  });

  const rows = submissions
    .map((submission) => ({
      code: submission.code,
      alpha: submission.alpha,
      votes: voteCount[submission.id] || 0,
    }))
    .sort((a, b) => b.votes - a.votes)
    .slice(0, 12);
  const formatted = rows.map((row) => [row.code, row.alpha, row.votes]);
  fillTable("alpha-leaderboard", formatted, 3, "No ranked options yet.");
  refreshStatusRail();
}

async function loadSentimentSummary() {
  try {
    let bullish = 0;
    let bearish = 0;
    let total = 0;

    if (isSupabaseConfigured()) {
      const rows = await supabaseGet("sentiment_summary?select=bullish,bearish,total");
      const summary = rows[0] || { bullish: 0, bearish: 0, total: 0 };
      bullish = Number(summary.bullish || 0);
      bearish = Number(summary.bearish || 0);
      total = Number(summary.total || 0);
    } else {
      const summary = summarizeSentimentVotes(getLocalSentimentVotes());
      bullish = summary.bullish;
      bearish = summary.bearish;
      total = summary.total;
    }

    const pdi = total ? Math.round((Math.abs(bullish - bearish) / total) * 100) : 0;
    const bullishEl = document.getElementById("sentiment-bullish");
    const bearishEl = document.getElementById("sentiment-bearish");
    const pdiEl = document.getElementById("sentiment-pdi");
    const fillEl = document.getElementById("sentiment-fill");

    if (bullishEl) bullishEl.textContent = bullish.toString();
    if (bearishEl) bearishEl.textContent = bearish.toString();
    if (pdiEl) pdiEl.textContent = `${pdi}%`;
    if (fillEl) {
      const bullishShare = total ? Math.round((bullish / total) * 100) : 50;
      fillEl.style.width = `${bullishShare}%`;
    }

    const recommendationEl = document.getElementById("decision-recommendation");
    if (recommendationEl) {
      if (total < 4) {
        recommendationEl.textContent = "Recommendation: collect more gate votes before runtime handoff.";
      } else if (pdi < 20) {
        recommendationEl.textContent = "Recommendation: low separation. gather more evidence or reframe options.";
      } else if (bullish > bearish) {
        recommendationEl.textContent = "Recommendation: YES-leaning packet. ready for decide.fyi checkpoint.";
      } else if (bearish > bullish) {
        recommendationEl.textContent = "Recommendation: NO-leaning packet. hold rollout and re-evaluate.";
      } else {
        recommendationEl.textContent = "Recommendation: split signal. gather additional evidence.";
      }
    }
    refreshStatusRail();
  } catch (error) {
    setStatus(document.getElementById("sentiment-status"), "Unable to load decision confidence.", "error");
    refreshStatusRail();
  }
}

function refreshCoreDataViews() {
  loadAlphaFeed();
  loadAlphaLeaderboard();
  loadSentimentSummary();
  loadProofMetrics();
  loadDecisionEngineMetrics();
}

function refreshAlphaDataViews() {
  loadAlphaFeed();
  loadAlphaLeaderboard();
  loadProofMetrics();
}

function refreshAlphaVoteViews() {
  loadAlphaLeaderboard();
  loadProofMetrics();
}

function refreshSentimentDataViews() {
  loadSentimentSummary();
  loadProofMetrics();
}

function getRuntimeController() {
  if (runtimeController) return runtimeController;
  const runtimeApi = window.KrafthausRuntimeUi;
  if (!runtimeApi || typeof runtimeApi.createRuntimeController !== "function") {
    return null;
  }
  runtimeController = runtimeApi.createRuntimeController({
    runtimeEndpoint: DECISION_EVAL_ENDPOINT,
    isSupabaseConfigured,
    supabaseGet,
    getLocalSubmissions,
    getLocalAlphaVotes,
    getLocalSentimentVotes,
    summarizeSentimentVotes,
    parseTimestamp,
    setStatus,
    saveRuntimeState,
    renderRuntimeState,
    refreshStatusRail,
    onDecisionEvaluated: loadDecisionEngineMetrics,
    trackEvent,
  });
  return runtimeController;
}

function inferRuntimeVerdict(responsePayload, fallbackDecision) {
  const controller = getRuntimeController();
  if (!controller || typeof controller.inferRuntimeVerdict !== "function") {
    return fallbackDecision ? "YES" : "NO";
  }
  return controller.inferRuntimeVerdict(responsePayload, fallbackDecision);
}

function buildLocalLeaderboardRows(submissions, votes) {
  const controller = getRuntimeController();
  if (!controller || typeof controller.buildLocalLeaderboardRows !== "function") {
    return [];
  }
  return controller.buildLocalLeaderboardRows(submissions, votes);
}

async function buildRuntimePacket() {
  const controller = getRuntimeController();
  if (!controller || typeof controller.buildRuntimePacket !== "function") {
    throw new Error("Runtime controller unavailable.");
  }
  return controller.buildRuntimePacket();
}

function buildSignalQualitySample(evaluatedAt = new Date().toISOString()) {
  const packetApi = window.KrafthausPacketSchema;
  if (packetApi && typeof packetApi.buildSignalQualitySample === "function") {
    return packetApi.buildSignalQualitySample(evaluatedAt);
  }

  return {
    score: 0.84,
    components: {
      reliability: 0.87,
      freshness: 0.79,
      noise: 0.9,
      consistency: 0.8,
    },
    method_version: "sqs-v1",
    evaluated_at: evaluatedAt,
  };
}

function buildContractPacketSchemaSample() {
  const packetApi = window.KrafthausPacketSchema;
  if (packetApi && typeof packetApi.buildContractPacketSchemaSample === "function") {
    return packetApi.buildContractPacketSchemaSample();
  }

  return {
    pack_type: "pricing_anchor",
    evidence_inputs: ["operator_input", "market_evidence"],
    evidence_weights: {
      operator_input: 0.64,
      market_evidence: 0.36,
    },
    evidence_quality: {
      label: "Evidence Quality Score",
      components: ["reliability", "freshness", "noise", "consistency"],
    },
    candidate_option_id: "opt_a",
    lead_margin_pp: 24.2,
    gate_passed: true,
    runtime_provider: "decidefyi",
  };
}

function renderContractPacketSchemaSample() {
  const packetApi = window.KrafthausPacketSchema;
  if (packetApi && typeof packetApi.renderContractPacketSchemaSample === "function") {
    packetApi.renderContractPacketSchemaSample({ elementId: "contract-schema-code" });
    return;
  }

  const node = document.getElementById("contract-schema-code");
  if (!node) return;
  node.textContent = JSON.stringify(buildContractPacketSchemaSample(), null, 2);
}

function buildDecisionPacketSample() {
  const nowIso = new Date().toISOString();
  const signalQuality = buildSignalQualitySample(nowIso);

  return {
    packet_id: "dpk_2026_0001",
    schema_version: "1.0.0",
    created_at: nowIso,
    pack_type: "pricing_anchor",
    risk_tier: "medium",
    owner_team: "growth",
    operator_id: "op_123",
    question: "Should we anchor starter at $15 for Q2 self-serve?",
    decision_mode: "single_winner_yes_no",
    decision_deadline: "2026-03-31",
    options: [
      { id: "opt_a", label: "$15 starter" },
      { id: "opt_b", label: "$20 starter" },
    ],
    evidence: {
      votes_total: 124,
      votes_by_option: {
        opt_a: 77,
        opt_b: 47,
      },
      lead_margin_pp: 24.2,
      segment_count: 4,
      segment_consistency_ratio: 0.75,
      freshness_hours: 36,
    },
    signal_quality: signalQuality,
    gates: {
      min_votes_total: 120,
      min_lead_margin_pp: 12,
      min_segment_consistency_ratio: 0.7,
      max_freshness_hours: 120,
    },
    constraints: {
      expected_gross_margin_pct: 68,
      gross_margin_floor_pct: 60,
    },
    decision: {
      candidate_option_id: "opt_a",
      gate_passed: true,
      state: "gate_ready",
    },
    runtime: {
      provider: "decidefyi",
      request: {
        question: "Approve option opt_a for packet dpk_2026_0001 now?",
        mode: "single",
        context: {
          packet_id: "dpk_2026_0001",
          pack_type: "pricing_anchor",
          candidate_option_id: "opt_a",
          evidence: {
            votes_total: 124,
            lead_margin_pp: 24.2,
            segment_consistency_ratio: 0.75,
            freshness_hours: 36,
          },
          signal_quality: {
            score: signalQuality.score,
            components: {
              ...signalQuality.components,
            },
          },
          gates: {
            min_votes_total: 120,
            min_lead_margin_pp: 12,
            min_segment_consistency_ratio: 0.7,
            max_freshness_hours: 120,
          },
        },
      },
      response: {
        verdict: "yes",
        request_id: "mlqq9g6e-mdge2tba",
        decided_at: nowIso,
      },
    },
    execution: {
      status: "actioned",
      actioned_at: nowIso,
    },
    outcome: {
      status: "closed",
      outcome_class: "SUCCESS",
      was_overridden: false,
      override_reason_code: null,
      reversed: false,
      reversal_reason_code: null,
      primary_kpi_name: "self_serve_conversion_rate",
      primary_kpi_baseline: 0.052,
      primary_kpi_observed: 0.061,
      evaluation_window_days: 14,
      closed_at: nowIso,
    },
  };
}

function getPacketValidatorController() {
  if (packetValidatorController) return packetValidatorController;
  const validatorApi = window.KrafthausPacketValidatorUi;
  if (!validatorApi || typeof validatorApi.createPacketValidatorController !== "function") {
    return null;
  }
  packetValidatorController = validatorApi.createPacketValidatorController({
    validateEndpoint: PACKET_VALIDATE_ENDPOINT,
    setStatus,
    buildDecisionPacketSample,
  });
  return packetValidatorController;
}

function initPacketValidator() {
  const controller = getPacketValidatorController();
  if (!controller || typeof controller.initPacketValidator !== "function") return;
  controller.initPacketValidator();
}

function initPackDecisionCtas() {
  const ctas = document.querySelectorAll("[data-pack-cta]");
  if (!ctas.length) return;

  ctas.forEach((cta) => {
    cta.addEventListener("click", () => {
      const packType = asString(cta.dataset.packCta);
      const packQuestion = asString(cta.dataset.packQuestion);
      const packKpiCount = asString(cta.dataset.packKpiCount);
      const packOptionReadiness = asString(cta.dataset.packOptionReadiness);
      const packRoleLens = asString(cta.dataset.packRoleLens);
      applyDecisionRunPrefill(
        {
          decisionType: packType,
          kpiBriefCount: packKpiCount,
          optionReadiness: packOptionReadiness,
          notes: packQuestion,
        },
        { statusMessage: `Prefilled decision request for ${packType || "selected"} pack.` }
      );

      trackEvent("pack_cta_click", {
        packType: packType || "unknown",
        kpiBriefCount: packKpiCount || "unknown",
        optionReadiness: packOptionReadiness || "default",
        roleLens: packRoleLens || "default",
      });
    });
  });
}

function createDecisionRunModalController() {
  if (!isMarketingPage()) return null;

  const modal = document.getElementById("decision-intake-modal");
  const modalBody = document.getElementById("decision-intake-modal-body");
  const intakeCard = document.getElementById("decision-intake-card");
  if (!modal || !modalBody || !intakeCard || !intakeCard.parentNode) {
    return null;
  }

  const homeAnchor = document.createComment("decision-intake-card-anchor");
  intakeCard.parentNode.insertBefore(homeAnchor, intakeCard);

  let isOpen = false;
  let pushedHistoryEntry = false;
  let returnFocusNode = null;

  const buildPrefill = (value) => {
    if (!value || typeof value !== "object") return null;
    const prefill = {
      decisionType: asString(value.decisionType),
      kpiBriefCount: asString(value.kpiBriefCount),
      optionReadiness: asString(value.optionReadiness),
      kpiMetric: asString(value.kpiMetric),
      kpiBaseline: asString(value.kpiBaseline),
      kpiTarget: asString(value.kpiTarget),
      options: asString(value.options),
      constraint: asString(value.constraint),
      notes: asString(value.notes),
      source: asString(value.source),
    };
    return Object.values(prefill).some(Boolean) ? prefill : null;
  };

  const hasModalQueryFlag = () => {
    try {
      const url = new URL(window.location.href);
      return asString(url.searchParams.get(DECISION_MODAL_QUERY_PARAM)) === "1";
    } catch {
      return false;
    }
  };

  const updateModalQueryFlag = (enabled, mode = "push") => {
    const url = new URL(window.location.href);
    if (enabled) {
      url.searchParams.set(DECISION_MODAL_QUERY_PARAM, "1");
    } else {
      url.searchParams.delete(DECISION_MODAL_QUERY_PARAM);
    }
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    const nextState = { ...(window.history.state || {}), krafthausDecisionModal: enabled ? 1 : 0 };
    if (mode === "replace") {
      window.history.replaceState(nextState, "", nextUrl);
      return;
    }
    window.history.pushState(nextState, "", nextUrl);
  };

  const moveCardIntoModal = () => {
    if (intakeCard.parentNode === modalBody) return;
    modalBody.appendChild(intakeCard);
  };

  const moveCardHome = () => {
    if (!homeAnchor.parentNode) return;
    homeAnchor.parentNode.insertBefore(intakeCard, homeAnchor.nextSibling);
  };

  const open = ({ prefill = null, statusMessage = "", syncHistory = true, source = "trigger" } = {}) => {
    const currentPath = normalizePathname(window.location.pathname);
    if (isRunWorkspacePath(currentPath) || currentPath === "/pricing") {
      const decisionRunSection = document.getElementById("decision-run");
      if (decisionRunSection) {
        decisionRunSection.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      if (prefill) {
        applyDecisionRunPrefill(prefill, {
          statusMessage: asString(statusMessage) || "Prefilled decision request. Review details and build the packet when ready.",
        });
      }
      return;
    }

    if (!isOpen) {
      returnFocusNode = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      moveCardIntoModal();
      modal.hidden = false;
      modal.setAttribute("aria-hidden", "false");
      document.body.classList.add("modal-open");
      isOpen = true;
    }

    if (prefill) {
      applyDecisionRunPrefill(prefill, {
        statusMessage: asString(statusMessage) || "Prefilled decision request. Review details and build the packet when ready.",
      });
    }

    if (syncHistory && !hasModalQueryFlag()) {
      updateModalQueryFlag(true, "push");
      pushedHistoryEntry = true;
    }

    const heading = intakeCard.querySelector("h3");
    if (heading) {
      heading.setAttribute("tabindex", "-1");
      heading.focus();
    }

    trackEvent("decision_modal_open", { source: asString(source) || "trigger" });
  };

  const close = ({ syncHistory = true, source = "close_button" } = {}) => {
    if (!isOpen) return;

    moveCardHome();
    modal.hidden = true;
    modal.setAttribute("aria-hidden", "true");
    document.body.classList.remove("modal-open");
    isOpen = false;

    if (returnFocusNode && document.contains(returnFocusNode)) {
      returnFocusNode.focus();
    }

    trackEvent("decision_modal_close", { source: asString(source) || "close_button" });

    if (syncHistory && hasModalQueryFlag()) {
      if (pushedHistoryEntry) {
        pushedHistoryEntry = false;
        window.history.back();
        return;
      }
      updateModalQueryFlag(false, "replace");
    }
  };

  const syncFromLocation = () => {
    const isRunWorkspace = isRunWorkspacePath(window.location.pathname);
    const shouldOpen = hasModalQueryFlag() && !isRunWorkspace;
    if (shouldOpen && !isOpen) {
      open({ syncHistory: false, source: "url_state" });
      return;
    }
    if (!shouldOpen && isOpen) {
      close({ syncHistory: false, source: "url_state" });
    }
  };

  modal.querySelectorAll("[data-decision-modal-close]").forEach((node) => {
    node.addEventListener("click", () => {
      close({ source: "close_button" });
    });
  });

  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !isOpen) return;
    event.preventDefault();
    close({ source: "escape_key" });
  });

  window.addEventListener("krafthaus:open-intake-modal", (event) => {
    const detail = event && event.detail && typeof event.detail === "object" ? event.detail : {};
    const prefill = buildPrefill(detail.prefill);
    open({
      prefill,
      statusMessage: prefill ? "Prefilled decision request. Review details and build the packet when ready." : "",
      source: asString(detail.source) || "modal_event",
    });
  });

  window.addEventListener("popstate", syncFromLocation);
  syncFromLocation();

  return {
    open,
    close,
    syncFromLocation,
    isOpen: () => isOpen,
  };
}

function initDecisionRunModal() {
  if (decisionRunModalController) return decisionRunModalController;
  decisionRunModalController = createDecisionRunModalController();
  return decisionRunModalController;
}

function readFirstSearchParam(search, keys = []) {
  for (const key of keys) {
    const value = asString(search.get(key));
    if (value) return value;
  }
  return "";
}

const DECISION_CONTEXT_BLOCK_START = "[KRAFTHAUS_CONTEXT_V1]";
const DECISION_CONTEXT_BLOCK_END = "[/KRAFTHAUS_CONTEXT_V1]";

function parseDecisionOptionsList(value) {
  const unique = [];
  asString(value)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .forEach((line) => {
      const normalized = line.replace(/^(?:option\s*)?([a-f])[\)\:\.\-]\s*/i, "").trim();
      if (!normalized) return;
      if (!unique.some((entry) => entry.toLowerCase() === normalized.toLowerCase())) unique.push(normalized);
    });
  return unique.slice(0, 6);
}

function parseDecisionContextFromNotes(notesValue) {
  const raw = asString(notesValue);
  const startIdx = raw.indexOf(DECISION_CONTEXT_BLOCK_START);
  const endIdx = raw.indexOf(DECISION_CONTEXT_BLOCK_END);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    return {
      question: raw,
      context: null,
    };
  }

  const question = raw.slice(0, startIdx).trim();
  const jsonRaw = raw.slice(startIdx + DECISION_CONTEXT_BLOCK_START.length, endIdx).trim();
  try {
    const parsed = JSON.parse(jsonRaw);
    return {
      question: asString(parsed?.decision_question) || question,
      context: parsed && typeof parsed === "object" ? parsed : null,
    };
  } catch {
    return {
      question: question || raw,
      context: null,
    };
  }
}

function buildDecisionPrefillFromQuery(search = new URLSearchParams(window.location.search)) {
  if (!search || typeof search.get !== "function") return null;

  const decisionType = readFirstSearchParam(search, DECISION_PREFILL_QUERY_KEYS.decisionType);
  const kpiBriefCount = readFirstSearchParam(search, DECISION_PREFILL_QUERY_KEYS.kpiBriefCount);
  const optionReadiness = readFirstSearchParam(search, DECISION_PREFILL_QUERY_KEYS.optionReadiness);
  const kpiMetric = readFirstSearchParam(search, DECISION_PREFILL_QUERY_KEYS.kpiMetric);
  const kpiBaseline = readFirstSearchParam(search, DECISION_PREFILL_QUERY_KEYS.kpiBaseline);
  const kpiTarget = readFirstSearchParam(search, DECISION_PREFILL_QUERY_KEYS.kpiTarget);
  const optionsRaw = readFirstSearchParam(search, DECISION_PREFILL_QUERY_KEYS.optionList);
  const constraint = readFirstSearchParam(search, DECISION_PREFILL_QUERY_KEYS.constraint);
  const companyData = readFirstSearchParam(search, DECISION_PREFILL_QUERY_KEYS.companyData);
  const notes = readFirstSearchParam(search, DECISION_PREFILL_QUERY_KEYS.notes);
  const source = readFirstSearchParam(search, DECISION_PREFILL_QUERY_KEYS.source);

  if (
    !decisionType &&
    !kpiBriefCount &&
    !optionReadiness &&
    !kpiMetric &&
    !kpiBaseline &&
    !kpiTarget &&
    !optionsRaw &&
    !constraint &&
    !companyData &&
    !notes
  ) {
    return null;
  }

  const parsedNotes = parseDecisionContextFromNotes(notes);
  return {
    decisionType,
    kpiBriefCount,
    optionReadiness: optionReadiness || asString(parsedNotes.context?.option_readiness),
    kpiMetric: kpiMetric || asString(parsedNotes.context?.kpi_metric),
    kpiBaseline: kpiBaseline || asString(parsedNotes.context?.kpi_baseline),
    kpiTarget: kpiTarget || asString(parsedNotes.context?.kpi_target),
    options: optionsRaw || (Array.isArray(parsedNotes.context?.options) ? parsedNotes.context.options.join("\n") : ""),
    constraint: constraint || asString(parsedNotes.context?.constraint),
    companyData:
      companyData ||
      (Array.isArray(parsedNotes.context?.company_data)
        ? parsedNotes.context.company_data.join("\n")
        : asString(parsedNotes.context?.internal_data_notes || parsedNotes.context?.internal_data)),
    notes: parsedNotes.question,
    source,
  };
}

function applyDecisionRunPrefill(prefill = {}, options = {}) {
  const form = document.getElementById("decision-form");
  const thankYou = document.getElementById("decision-thankyou");
  const review = document.getElementById("decision-review");
  if (!form) return false;

  if ((thankYou || review) && form.hidden) {
    resetDecisionRunView();
  }

  const companyInput = document.getElementById("decision-company");
  const emailInput = document.getElementById("decision-email");
  const typeInput = document.getElementById("decision-type");
  const kpiCountSelect = document.getElementById("decision-kpi-count");
  const optionReadinessSelect = document.getElementById("decision-option-readiness");
  const kpiMetricInput = document.getElementById("decision-kpi-metric");
  const kpiBaselineInput = document.getElementById("decision-kpi-baseline");
  const kpiTargetInput = document.getElementById("decision-kpi-target");
  const optionsInput = document.getElementById("decision-options");
  const constraintInput = document.getElementById("decision-constraint");
  const frictionInput = document.getElementById("decision-friction");
  const companyDataInput = document.getElementById("decision-company-data");
  const notesInput = document.getElementById("decision-notes");
  const status = document.getElementById("decision-status");

  const didSetCompany = setFieldValue(companyInput, asString(prefill.company));
  const didSetEmail = setFieldValue(emailInput, asString(prefill.email));
  const didSetType = setFieldValue(typeInput, asString(prefill.decisionType));
  const didSetCount = setFieldValue(kpiCountSelect, asString(prefill.kpiBriefCount));
  const didSetReadiness = setFieldValue(optionReadinessSelect, asString(prefill.optionReadiness));
  const didSetKpiMetric = setFieldValue(kpiMetricInput, asString(prefill.kpiMetric));
  const didSetKpiBaseline = setFieldValue(kpiBaselineInput, asString(prefill.kpiBaseline));
  const didSetKpiTarget = setFieldValue(kpiTargetInput, asString(prefill.kpiTarget));
  const didSetOptions = setFieldValue(optionsInput, asString(prefill.options));
  const didSetConstraint = setFieldValue(constraintInput, asString(prefill.constraint));
  const didSetFriction = setFieldValue(frictionInput, asString(prefill.friction));
  const didSetCompanyData = setFieldValue(companyDataInput, asString(prefill.companyData));
  const didSetNotes = setFieldValue(notesInput, asString(prefill.notes));

  [
    companyInput,
    emailInput,
    kpiCountSelect,
    optionReadinessSelect,
    kpiMetricInput,
    kpiBaselineInput,
    kpiTargetInput,
    optionsInput,
    constraintInput,
    frictionInput,
    companyDataInput,
    notesInput,
  ].forEach((field) => emitFieldEvents(field));

  if (status) {
    const message =
      asString(options.statusMessage) || "Prefilled decision request. Review details and build the packet when ready.";
    setStatus(status, message, "");
  }

  if (asString(options.trackEventName)) {
    trackEvent(options.trackEventName, {
      decisionType: asString(prefill.decisionType) || "pricing-anchor",
      kpiBriefCount: asString(prefill.kpiBriefCount) || "1",
      optionReadiness: asString(prefill.optionReadiness) || "needs_shaping",
      optionCount: parseDecisionOptionsList(asString(prefill.options)).length,
      hasCompanyData: Boolean(asString(prefill.companyData)),
      source: asString(prefill.source) || "query",
    });
  }

  return (
    didSetCompany ||
    didSetEmail ||
    didSetType ||
    didSetCount ||
    didSetReadiness ||
    didSetKpiMetric ||
    didSetKpiBaseline ||
    didSetKpiTarget ||
    didSetOptions ||
    didSetConstraint ||
    didSetFriction ||
    didSetCompanyData ||
    didSetNotes
  );
}

function initDecisionRunQueryPrefill() {
  const prefill = buildDecisionPrefillFromQuery();
  if (!prefill) return;

  applyDecisionRunPrefill(prefill, {
    statusMessage: "Prefilled from a shared brief link. Add any missing context, then build the packet.",
    trackEventName: "decision_prefill_query_applied",
  });
}

async function initDecisionRunResumeFlow() {
  const search = new URLSearchParams(window.location.search);
  const intakeId = readFirstSearchParam(search, ["resume", "resumeId", "resume_id"]);
  if (!intakeId) return;

  const controller = getDecisionRunController();
  if (!controller || typeof controller.resumeStoredReview !== "function") return;

  const status = document.getElementById("decision-status");
  const layout = document.getElementById("decision-intake-layout");
  const review = document.getElementById("decision-review");
  const thankYou = document.getElementById("decision-thankyou");
  const resumeLoading = document.getElementById("decision-resume-loading");
  const form = document.getElementById("decision-form");
  if (layout) layout.hidden = true;
  if (form) form.hidden = true;
  if (review) review.hidden = true;
  if (thankYou) thankYou.hidden = true;
  if (resumeLoading) resumeLoading.hidden = false;
  if (status) {
    setStatus(status, "Loading saved packet review...", "");
  }

  try {
    const response = await fetch(`/api/workspace-resume-intake?intakeId=${encodeURIComponent(intakeId)}`, {
      cache: "no-store",
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload?.ok) {
      throw new Error(asString(payload?.error) || "Unable to reopen this saved packet.");
    }

    controller.resumeStoredReview(payload);
    trackEvent("decision_resume_loaded", {
      intakeId,
      source: "workspace_query",
    });
  } catch (error) {
    if (layout) layout.hidden = false;
    if (form) form.hidden = false;
    if (resumeLoading) resumeLoading.hidden = true;
    if (status) {
      setStatus(status, asString(error?.message) || "Unable to reopen this saved packet.", "error");
    }
    trackEvent("decision_resume_error", {
      intakeId,
      message: asString(error?.message) || "unknown",
    });
  }
}

function getDecisionWorkspaceStatusNodes() {
  return {
    layout: document.getElementById("decision-intake-layout"),
    form: document.getElementById("decision-form"),
    review: document.getElementById("decision-review"),
    thankYou: document.getElementById("decision-thankyou"),
    resumeLoading: document.getElementById("decision-resume-loading"),
    statusLoading: document.getElementById("decision-status-loading"),
    panel: document.getElementById("decision-workspace-status"),
  };
}

function showDecisionWorkspaceStatusLoading(message = "Loading the latest review state in workspace.") {
  const nodes = getDecisionWorkspaceStatusNodes();
  if (nodes.layout) nodes.layout.hidden = true;
  if (nodes.form) nodes.form.hidden = true;
  if (nodes.review) nodes.review.hidden = true;
  if (nodes.thankYou) nodes.thankYou.hidden = true;
  if (nodes.resumeLoading) nodes.resumeLoading.hidden = true;
  if (nodes.panel) nodes.panel.hidden = true;
  if (nodes.statusLoading) nodes.statusLoading.hidden = false;
  const status = document.getElementById("decision-status");
  if (status) {
    setStatus(status, message, "");
  }
}

function showDecisionWorkspaceStatusPanel() {
  const nodes = getDecisionWorkspaceStatusNodes();
  if (nodes.layout) nodes.layout.hidden = true;
  if (nodes.form) nodes.form.hidden = true;
  if (nodes.review) nodes.review.hidden = true;
  if (nodes.thankYou) nodes.thankYou.hidden = true;
  if (nodes.resumeLoading) nodes.resumeLoading.hidden = true;
  if (nodes.statusLoading) nodes.statusLoading.hidden = true;
  if (nodes.panel) nodes.panel.hidden = false;
}

function readDecisionWorkspaceStatusId(search = new URLSearchParams(window.location.search)) {
  return readFirstSearchParam(search, ["status", "statusId", "status_id", "reviewState", "review_state"]);
}

function humanizeDecisionWorkspaceToken(value) {
  return asString(value)
    .split(/[^a-z0-9]+/i)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function formatDecisionWorkspaceStatusTimestamp(value) {
  return asString(value) ? formatTimestamp(value) : "--";
}

function isDecisionWorkspaceActionNeeded(intake = {}) {
  const submittedAt = parseTimestamp(intake?.submitted_at);
  const lastUpdatedAt = parseTimestamp(intake?.last_update_at);
  const anchor = lastUpdatedAt || submittedAt;
  if (!anchor) return false;
  if (
    asString(intake?.execution_started_at) ||
    asString(intake?.delivered_at) ||
    asString(intake?.scope_confirmed_at) ||
    asString(intake?.payment_confirmed_at)
  ) {
    return false;
  }
  return Date.now() - anchor >= 12 * 60 * 60 * 1000;
}

function deriveDecisionWorkspaceStatusMeta(intake = {}) {
  const lifecycle = asString(intake.lifecycle_status).toLowerCase();
  const packet = intake?.packet && typeof intake.packet === "object" ? intake.packet : {};
  const packetStage = asString(packet.stage).toLowerCase();
  const reviewStatus = asString(packet.review_status).toLowerCase();
  const delivered = lifecycle === "delivered" || lifecycle === "closed" || Boolean(asString(intake.delivered_at));
  const failed = lifecycle === "failed";
  const needsReview = lifecycle === "needs_attention";
  const live = lifecycle === "in_execution" || Boolean(asString(intake.execution_started_at));
  const confirmed =
    Boolean(asString(intake.scope_confirmed_at)) ||
    Boolean(asString(intake.payment_confirmed_at)) ||
    packetStage === "run_ready" ||
    reviewStatus === "validated";

  if (delivered) return { label: "Ready", tone: "ok" };
  if (needsReview) return { label: "Needs review", tone: "warn" };
  if (failed) return { label: "Failed", tone: "err" };
  if (live) return { label: "Run live", tone: "warn" };
  if (confirmed) return { label: "Confirmed", tone: "warn" };
  if (reviewStatus === "blocked" || isDecisionWorkspaceActionNeeded(intake)) {
    return { label: "Action needed", tone: "warn" };
  }
  return { label: "Review", tone: "warn" };
}

function summarizeDecisionWorkspaceMissingField(field) {
  const normalized = asString(field).toLowerCase();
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
  if (normalized === "core.constraints[0].text" || normalized === "core.constraints.non_negotiable") {
    return {
      title: "Add the hard line",
      detail: "Spell out the non-negotiable guardrail before the run starts.",
    };
  }
  return {
    title: `Review ${humanizeDecisionWorkspaceToken(normalized.split(".").slice(-1)[0] || normalized)}`,
    detail: humanizeDecisionWorkspaceToken(normalized) || "Review the packet details before the run starts.",
  };
}

function summarizeDecisionWorkspaceWarning(warning) {
  const normalized = asString(warning).toLowerCase();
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
    detail: asString(warning),
  };
}

function buildDecisionWorkspaceFixItems(intake, statusMeta) {
  const packet = intake?.packet && typeof intake.packet === "object" ? intake.packet : {};
  const items = [];

  const blockers = Array.isArray(packet.blockers) ? packet.blockers : [];
  blockers.forEach((blocker) => {
    items.push({
      title: "Blocker",
      detail: asString(blocker),
    });
  });

  const missingFields = Array.isArray(packet.missing_fields) ? packet.missing_fields : [];
  missingFields.forEach((field) => items.push(summarizeDecisionWorkspaceMissingField(field)));

  const warnings = Array.isArray(packet.warnings) ? packet.warnings : [];
  warnings.slice(0, 4).forEach((warning) => items.push(summarizeDecisionWorkspaceWarning(warning)));

  if (!items.length) {
    if (statusMeta.label === "Review" || statusMeta.label === "Action needed") {
      items.push({
        title: "Continue review in workspace",
        detail: "This packet has not started yet. Reopen the saved packet and fix the checklist items here in workspace.",
      });
    } else if (statusMeta.label === "Needs review") {
      items.push({
        title: "Review the delivery state",
        detail: "The run already happened. Use the details below to inspect what needs attention without leaving workspace.",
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

function buildDecisionWorkspaceDetailItems(intake, statusMeta) {
  const packet = intake?.packet && typeof intake.packet === "object" ? intake.packet : {};
  const items = [
    { title: "Question", detail: asString(packet.question) || "Decision request" },
    { title: "Decision ID", detail: asString(intake.intake_id) || "--" },
    { title: "Packet ID", detail: asString(packet.packet_id) || "--" },
    { title: "Owner", detail: asString(packet.owner) || "--" },
    { title: "Packet stage", detail: asString(humanizeDecisionWorkspaceToken(packet.stage), "--") },
    { title: "Review status", detail: asString(humanizeDecisionWorkspaceToken(packet.review_status), "--") },
    { title: "Current state", detail: statusMeta.label },
    { title: "Target by", detail: asString(intake.target_date) || "--" },
    { title: "Submitted", detail: formatDecisionWorkspaceStatusTimestamp(intake.submitted_at) },
    { title: "Last updated", detail: formatDecisionWorkspaceStatusTimestamp(intake.last_update_at || intake.submitted_at) },
  ];

  if (asString(intake.execution_started_at)) {
    items.push({ title: "Run started", detail: formatDecisionWorkspaceStatusTimestamp(intake.execution_started_at) });
  }
  if (asString(intake.delivered_at)) {
    items.push({ title: "Delivered", detail: formatDecisionWorkspaceStatusTimestamp(intake.delivered_at) });
  }
  return items;
}

function buildDecisionWorkspaceTimelineItems(intake) {
  const timeline = Array.isArray(intake?.lifecycle_timeline) ? intake.lifecycle_timeline : [];
  return timeline
    .slice(-8)
    .reverse()
    .map((entry) => ({
      title: asString(entry?.type) || "Status update",
      detail: [formatDecisionWorkspaceStatusTimestamp(entry?.ts), asString(entry?.detail)].filter(Boolean).join(" · "),
    }))
    .filter((item) => item.title || item.detail);
}

function renderDecisionWorkspaceStatusList(node, items, emptyTitle, emptyDetail = "") {
  if (!node) return;
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  const escapeDecisionWorkspaceHtml = (value) =>
    String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;");
  if (!list.length) {
    node.innerHTML = `<li><strong>${escapeDecisionWorkspaceHtml(emptyTitle)}</strong><span>${escapeDecisionWorkspaceHtml(emptyDetail || "Nothing to show.")}</span></li>`;
    return;
  }
  node.innerHTML = list
    .map((item) => {
      const title = asString(item?.title) || "Update";
      const detail = asString(item?.detail);
      return `<li><strong>${escapeDecisionWorkspaceHtml(title)}</strong><span>${escapeDecisionWorkspaceHtml(detail)}</span></li>`;
    })
    .join("");
}

function setDecisionWorkspaceStepState(node, state) {
  if (!node) return;
  node.classList.remove("is-complete", "is-current");
  if (state === "complete") node.classList.add("is-complete");
  if (state === "current") node.classList.add("is-current");
}

function updateDecisionWorkspaceProgress(intake, statusMeta) {
  const delivered = statusMeta.label === "Ready";
  const live = statusMeta.label === "Run live";
  const confirmed = statusMeta.label === "Confirmed" || live || delivered;
  const inReview = statusMeta.label === "Review" || statusMeta.label === "Action needed" || statusMeta.label === "Needs review";

  setDecisionWorkspaceStepState(document.getElementById("decision-workspace-progress-submitted"), "complete");
  setDecisionWorkspaceStepState(
    document.getElementById("decision-workspace-progress-review"),
    confirmed ? "complete" : inReview ? "current" : ""
  );
  setDecisionWorkspaceStepState(
    document.getElementById("decision-workspace-progress-confirmed"),
    delivered || live ? "complete" : confirmed ? "current" : ""
  );
  setDecisionWorkspaceStepState(
    document.getElementById("decision-workspace-progress-execution"),
    delivered ? "complete" : live ? "current" : ""
  );
  setDecisionWorkspaceStepState(document.getElementById("decision-workspace-progress-ready"), delivered ? "current" : "");
}

function buildDecisionWorkspacePrimaryMessage(intake, statusMeta) {
  if (statusMeta.label === "Action needed") {
    return "This packet has not started. No credit was used. Fix the review items below before the run can start.";
  }
  if (statusMeta.label === "Review") {
    return "This packet is still in review. No credit was used yet.";
  }
  if (statusMeta.label === "Needs review") {
    return asString(intake.current_message) || "Analysis finished, but delivery needs review before the memo can be released.";
  }
  if (statusMeta.label === "Confirmed") {
    return "This packet is confirmed. Credits and execution handoff happen before the run goes live.";
  }
  if (statusMeta.label === "Run live") {
    return asString(intake.current_message) || "Decision run live. The memo unlocks after the 60-minute ETA.";
  }
  if (statusMeta.label === "Ready") {
    return "Ready. The memo and audit trace are available now.";
  }
  if (statusMeta.label === "Failed") {
    return asString(intake.current_message) || "This decision needs manual attention before it can continue.";
  }
  return asString(intake.current_message) || "Status is updating.";
}

function buildDecisionWorkspaceNextStep(intake, statusMeta) {
  if (statusMeta.label === "Action needed" || statusMeta.label === "Review") {
    return "Continue review in workspace to reopen this saved packet and finish the checklist.";
  }
  if (statusMeta.label === "Needs review") {
    return "Stay in workspace for the latest state of this run. If delivery unlocks, the memo and audit links will appear here.";
  }
  if (statusMeta.label === "Confirmed") {
    return "Stay in workspace while the packet moves into the run handoff.";
  }
  if (statusMeta.label === "Run live") {
    return asString(intake.delivery_eta_at)
      ? `The run is live. Memo unlock is scheduled for ${formatDecisionWorkspaceStatusTimestamp(intake.delivery_eta_at)}.`
      : "The run is live. Memo unlock happens after the 60-minute ETA.";
  }
  if (statusMeta.label === "Ready") {
    return "Open the memo or audit trace below, or jump back to your workspace list.";
  }
  return "Open workspace to continue.";
}

function renderDecisionWorkspaceStatus(payload, intakeId) {
  const intake = payload?.intake && typeof payload.intake === "object" ? payload.intake : {};
  const statusMeta = deriveDecisionWorkspaceStatusMeta(intake);
  const question = asString(intake?.packet?.question) || "Decision request";
  const timelineItems = buildDecisionWorkspaceTimelineItems(intake);
  const message = buildDecisionWorkspacePrimaryMessage(intake, statusMeta);

  const title = document.getElementById("decision-workspace-status-title");
  const lead = document.getElementById("decision-workspace-status-lead");
  const messageNode = document.getElementById("decision-workspace-status-message");
  const summaryId = document.getElementById("decision-workspace-status-summary-id");
  const summaryState = document.getElementById("decision-workspace-status-summary-state");
  const summaryUpdated = document.getElementById("decision-workspace-status-summary-updated");
  const fixesTitle = document.getElementById("decision-workspace-status-fixes-title");
  const fixesCopy = document.getElementById("decision-workspace-status-fixes-copy");
  const fixesList = document.getElementById("decision-workspace-status-fixes-list");
  const detailsList = document.getElementById("decision-workspace-status-details-list");
  const nextStep = document.getElementById("decision-workspace-status-next-step");
  const primaryLink = document.getElementById("decision-workspace-status-primary-link");
  const memoLink = document.getElementById("decision-workspace-status-memo-link");
  const auditLink = document.getElementById("decision-workspace-status-audit-link");
  const timelinePanel = document.getElementById("decision-workspace-status-timeline-panel");
  const timelineList = document.getElementById("decision-workspace-status-timeline");

  if (title) title.textContent = statusMeta.label;
  if (lead) lead.textContent = question;
  if (messageNode) {
    messageNode.className = "status-message";
    if (statusMeta.tone === "ok") messageNode.classList.add("ok");
    else if (statusMeta.tone === "err") messageNode.classList.add("fail");
    else messageNode.classList.add("warn");
    messageNode.textContent = message;
  }
  if (summaryId) summaryId.textContent = asString(intake.intake_id, intakeId);
  if (summaryState) summaryState.textContent = statusMeta.label;
  if (summaryUpdated) summaryUpdated.textContent = formatDecisionWorkspaceStatusTimestamp(intake.last_update_at || intake.submitted_at);
  if (fixesTitle) fixesTitle.textContent = statusMeta.label === "Ready" ? "What happened" : "What to fix now";
  if (fixesCopy) {
    fixesCopy.textContent =
      statusMeta.label === "Ready"
        ? "This run is complete."
        : "These are the next things to review before the run can continue.";
  }
  renderDecisionWorkspaceStatusList(
    fixesList,
    buildDecisionWorkspaceFixItems(intake, statusMeta),
    "Nothing blocking this packet",
    "No current fixes."
  );
  renderDecisionWorkspaceStatusList(
    detailsList,
    buildDecisionWorkspaceDetailItems(intake, statusMeta),
    "Packet details unavailable",
    ""
  );
  if (nextStep) nextStep.textContent = buildDecisionWorkspaceNextStep(intake, statusMeta);

  if (primaryLink) {
    if ((statusMeta.label === "Action needed" || statusMeta.label === "Review") && intakeId) {
      primaryLink.href = `/workspace?resume=${encodeURIComponent(intakeId)}`;
      primaryLink.textContent = "Continue review";
    } else {
      primaryLink.href = "/workspace";
      primaryLink.textContent = "Back to workspace list";
    }
  }

  if (memoLink) {
    const href = asString(intake.report_pdf_url);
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
      renderDecisionWorkspaceStatusList(timelineList, timelineItems, "No updates yet", "");
    }
  }

  updateDecisionWorkspaceProgress(intake, statusMeta);
  showDecisionWorkspaceStatusPanel();
  const panel = document.getElementById("decision-workspace-status");
  const prefersReducedMotion =
    window.matchMedia && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false;
  if (panel) {
    panel.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
  }
  if (title && typeof title.focus === "function") {
    title.focus({ preventScroll: true });
  }
}

function renderDecisionWorkspaceStatusError(intakeId, errorMessage) {
  const title = document.getElementById("decision-workspace-status-title");
  const lead = document.getElementById("decision-workspace-status-lead");
  const messageNode = document.getElementById("decision-workspace-status-message");
  const summaryId = document.getElementById("decision-workspace-status-summary-id");
  const summaryState = document.getElementById("decision-workspace-status-summary-state");
  const summaryUpdated = document.getElementById("decision-workspace-status-summary-updated");
  const fixesList = document.getElementById("decision-workspace-status-fixes-list");
  const detailsList = document.getElementById("decision-workspace-status-details-list");
  const nextStep = document.getElementById("decision-workspace-status-next-step");
  const primaryLink = document.getElementById("decision-workspace-status-primary-link");
  const timelinePanel = document.getElementById("decision-workspace-status-timeline-panel");

  if (title) title.textContent = "Decision not found";
  if (lead) lead.textContent = `We couldn’t load decision ${asString(intakeId) || "status"}.`;
  if (messageNode) {
    messageNode.className = "status-message fail";
    messageNode.textContent = asString(errorMessage) || "Unable to load this decision status right now.";
  }
  if (summaryId) summaryId.textContent = asString(intakeId) || "--";
  if (summaryState) summaryState.textContent = "Unavailable";
  if (summaryUpdated) summaryUpdated.textContent = "--";
  renderDecisionWorkspaceStatusList(
    fixesList,
    [{ title: "Try again", detail: "Reload the page or go back to workspace to confirm the decision still exists." }],
    "",
    ""
  );
  renderDecisionWorkspaceStatusList(detailsList, [{ title: "Decision ID", detail: asString(intakeId) || "--" }], "", "");
  if (nextStep) nextStep.textContent = "Open workspace to go back to your decision list.";
  if (primaryLink) {
    primaryLink.href = "/workspace";
    primaryLink.textContent = "Back to workspace list";
  }
  if (timelinePanel) timelinePanel.hidden = true;
  updateDecisionWorkspaceProgress({}, { label: "Review" });
  showDecisionWorkspaceStatusPanel();
}

async function initDecisionRunWorkspaceStatusFlow() {
  const search = new URLSearchParams(window.location.search);
  const intakeId = readDecisionWorkspaceStatusId(search);
  if (!intakeId) return;
  if (readFirstSearchParam(search, ["resume", "resumeId", "resume_id"])) return;

  showDecisionWorkspaceStatusLoading("Loading the latest review state in workspace...");

  try {
    const response = await fetch(`/api/intake-status?intakeId=${encodeURIComponent(intakeId)}`, {
      cache: "no-store",
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload?.ok || !payload?.intake) {
      throw new Error(asString(payload?.error) || "Unable to load this decision in workspace.");
    }

    renderDecisionWorkspaceStatus(payload, intakeId);
    trackEvent("decision_workspace_status_loaded", {
      intakeId,
      source: "workspace_query",
    });
  } catch (error) {
    renderDecisionWorkspaceStatusError(intakeId, error?.message);
    trackEvent("decision_workspace_status_error", {
      intakeId,
      message: asString(error?.message) || "unknown",
    });
  }
}

function initDecisionRunHelpers() {
  const notesInput = document.getElementById("decision-notes");
  const templateButtons = document.querySelectorAll("[data-decision-template]");
  if (!notesInput || !templateButtons.length) return;

  templateButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const template = asString(button.getAttribute("data-decision-template"));
      if (!template) return;
      notesInput.value = template;
      notesInput.focus();
      const cursorPos = template.length;
      if (typeof notesInput.setSelectionRange === "function") {
        notesInput.setSelectionRange(cursorPos, cursorPos);
      }
      const status = document.getElementById("decision-status");
      if (status) {
        setStatus(status, "Template loaded. Edit details for your case, then build the packet.", "");
      }
    });
  });
}

function readDecisionRunFields() {
  return {
    company: asString(document.getElementById("decision-company")?.value),
    email: asString(document.getElementById("decision-email")?.value),
    kpiBriefCount: asString(document.getElementById("decision-kpi-count")?.value),
    optionReadiness: asString(document.getElementById("decision-option-readiness")?.value || "needs_shaping"),
    kpiMetric: asString(document.getElementById("decision-kpi-metric")?.value),
    kpiBaseline: asString(document.getElementById("decision-kpi-baseline")?.value),
    kpiTarget: asString(document.getElementById("decision-kpi-target")?.value),
    notes: asString(document.getElementById("decision-notes")?.value),
    options: asString(document.getElementById("decision-options")?.value),
    constraint: asString(document.getElementById("decision-constraint")?.value),
    companyData: asString(document.getElementById("decision-company-data")?.value),
  };
}

function evaluateDecisionRunChecklist(fields = readDecisionRunFields()) {
  const optionReadiness = asString(fields.optionReadiness) || "needs_shaping";
  const optionList = parseDecisionOptionsList(fields.options);
  const emailValid = /^\S+@\S+\.\S+$/.test(fields.email);

  const checks = {
    decision_core: fields.kpiMetric.length >= 3,
    question: fields.notes.length >= 16,
    options: optionList.length <= 6 && (optionReadiness !== "ready" || optionList.length >= 2),
    constraint: fields.constraint.length >= 8,
    operator: fields.company.length >= 2 && emailValid,
    company_data: fields.companyData.length >= 8,
  };

  const completeCount = Object.values(checks).filter(Boolean).length;
  return {
    checks,
    completeCount,
    totalCount: Object.keys(checks).length,
  };
}

function createDecisionRunStepperController() {
  const form = document.getElementById("decision-form");
  const panelNodes = Array.from(document.querySelectorAll("[data-decision-step]"));
  const stepNavNodes = Array.from(document.querySelectorAll("[data-decision-step-nav]"));
  const nextButton = document.getElementById("decision-step-next");
  const backButton = document.getElementById("decision-step-back");
  if (!form || !panelNodes.length || !stepNavNodes.length) return null;

  const stepFieldMap = {
    1: [
      "decision-kpi-metric",
      "decision-kpi-baseline",
      "decision-kpi-target",
      "decision-notes",
      "decision-options",
      "decision-constraint",
      "decision-company-data",
    ],
    2: ["decision-company", "decision-email", "decision-kpi-count", "decision-option-readiness"],
  };
  let activeStep = 1;

  const focusStepField = (step) => {
    const firstField = stepFieldMap[step]?.find((id) => document.getElementById(id));
    const node = firstField ? document.getElementById(firstField) : null;
    if (node && typeof node.focus === "function") node.focus();
  };

  const setStep = (nextStep, options = {}) => {
    const normalizedStep = Number(nextStep) === 2 ? 2 : 1;
    const source = asString(options.source) || "manual";
    const previousStep = activeStep;
    activeStep = normalizedStep;

    panelNodes.forEach((node) => {
      const step = Number(asString(node.dataset.decisionStep) || "1") === 2 ? 2 : 1;
      node.hidden = step !== normalizedStep;
    });

    stepNavNodes.forEach((node) => {
      const step = Number(asString(node.dataset.decisionStepNav) || "1") === 2 ? 2 : 1;
      const isActive = step === normalizedStep;
      node.classList.toggle("is-active", isActive);
      node.setAttribute("aria-current", isActive ? "step" : "false");
    });

    if (options.focus) {
      focusStepField(normalizedStep);
    }

    if (source !== "init" && previousStep !== normalizedStep) {
      trackEvent("decision_intake_step_change", {
        step: normalizedStep,
        source,
      });
    }
  };

  const revealForInvalidFields = (fieldIds = []) => {
    if (!Array.isArray(fieldIds) || !fieldIds.length) return;
    const shouldShowStepOne = fieldIds.some((id) => stepFieldMap[1].includes(id));
    setStep(shouldShowStepOne ? 1 : 2, {
      source: "validation",
    });
  };

  stepNavNodes.forEach((node) => {
    node.addEventListener("click", () => {
      setStep(node.dataset.decisionStepNav, {
        source: "nav_click",
        focus: true,
      });
    });
  });

  if (nextButton) {
    nextButton.addEventListener("click", () => {
      setStep(2, {
        source: "next_click",
        focus: true,
      });
      const status = document.getElementById("decision-status");
      if (status) {
        setStatus(status, "Finalize operator details and build the packet.", "");
      }
    });
  }

  if (backButton) {
    backButton.addEventListener("click", () => {
      setStep(1, {
        source: "back_click",
        focus: true,
      });
    });
  }

  setStep(1, { source: "init" });

  return {
    setStep,
    revealForInvalidFields,
    getActiveStep: () => activeStep,
  };
}

function initDecisionRunStepper() {
  if (decisionRunStepperController) return decisionRunStepperController;
  decisionRunStepperController = createDecisionRunStepperController();
  return decisionRunStepperController;
}

function initDecisionRunChecklist() {
  const checklist = document.getElementById("decision-intake-checklist");
  const summary = document.getElementById("decision-checklist-summary");
  if (!checklist || !summary) return;

  const itemNodes = new Map(
    Array.from(checklist.querySelectorAll("[data-decision-check]")).map((node) => [asString(node.dataset.decisionCheck), node])
  );

  const updateChecklist = (source = "input") => {
    const result = evaluateDecisionRunChecklist();
    Object.entries(result.checks).forEach(([key, passed]) => {
      const node = itemNodes.get(key);
      if (!node) return;
      node.classList.toggle("is-complete", Boolean(passed));
      node.setAttribute("aria-checked", passed ? "true" : "false");
    });
    summary.textContent = `${result.completeCount}/${result.totalCount} complete`;

    if (source === "submit") {
      trackEvent("decision_intake_checklist_submit_state", {
        complete: result.completeCount,
        total: result.totalCount,
      });
    }
  };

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
    "decision-company-data",
  ];

  fieldIds.forEach((id) => {
    const field = document.getElementById(id);
    if (!field) return;
    field.addEventListener("input", () => updateChecklist("input"));
    field.addEventListener("change", () => updateChecklist("change"));
  });

  const form = document.getElementById("decision-form");
  if (form) {
    form.addEventListener("submit", () => updateChecklist("submit"));
    form.addEventListener("reset", () => window.setTimeout(() => updateChecklist("reset"), 0));
  }

  updateChecklist("init");
}

function initDecisionRunExampleFill() {
  const fillButton = document.getElementById("decision-fill-decide-example");
  if (!fillButton) return;

  fillButton.addEventListener("click", () => {
    const examplePanel = document.getElementById("decision-example-input");
    if (examplePanel) {
      examplePanel.hidden = false;
    }
    applyDecisionRunPrefill(DECISION_RUN_REAL_EXAMPLE_PREFILL, {
      statusMessage: "Loaded decide.fyi real example. Replace details with your own case and submit.",
      trackEventName: "decision_real_example_prefill_applied",
    });

    const stepper = initDecisionRunStepper();
    if (stepper) {
      stepper.setStep(1, { source: "real_example", focus: true });
    }
  });
}

function initSampleDecisionCtas() {
  const ctas = document.querySelectorAll("[data-load-decision-example]");
  if (!ctas.length) return;

  ctas.forEach((cta) => {
    cta.addEventListener("click", (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const modalController = initDecisionRunModal();
      if (!modalController || typeof modalController.open !== "function") return;

      event.preventDefault();

      modalController.open({
        prefill: DECISION_RUN_REAL_EXAMPLE_PREFILL,
        statusMessage: "Loaded a sample decision. Replace the details with your own case and submit.",
        source: asString(cta.getAttribute("data-track-id")) || "sample_decision_cta",
      });

      trackEvent("decision_real_example_prefill_applied", {
        source: asString(cta.getAttribute("data-track-id")) || "sample_decision_cta",
      });
    });
  });
}

function scoreDecisionRunQuality(fields = {}) {
  let score = 0;
  const improvements = [];

  const company = asString(fields.company);
  if (company.length >= 2) {
    score += 10;
  } else {
    improvements.push("add company name");
  }

  const email = asString(fields.email).toLowerCase();
  const emailValid = /^\S+@\S+\.\S+$/.test(email);
  const emailDomain = emailValid ? asString(email.split("@")[1]).toLowerCase() : "";
  if (emailValid) {
    score += 16;
    if (emailDomain && !DECISION_FREE_EMAIL_DOMAINS.has(emailDomain)) {
      score += 10;
    } else {
      score += 4;
      improvements.push("use a work email domain");
    }
  } else {
    improvements.push("use a valid work email");
  }

  const kpiBriefCount = Number(asString(fields.kpiBriefCount));
  if (Number.isInteger(kpiBriefCount) && kpiBriefCount >= 1 && kpiBriefCount <= 10) {
    score += 6;
  } else {
    improvements.push("pick decision brief count");
  }

  const optionReadiness = asString(fields.optionReadiness) || "needs_shaping";
  if (optionReadiness === "ready") {
    score += 12;
  } else if (optionReadiness === "partial") {
    score += 8;
  } else {
    score += 6;
  }

  const notes = asString(fields.notes);
  if (notes.length >= 120) {
    score += 18;
  } else if (notes.length >= 80) {
    score += 14;
  } else if (notes.length >= 40) {
    score += 8;
    improvements.push("add decision context");
  } else {
    score += 3;
    improvements.push("add one clear decision question");
  }

  const kpiMetric = asString(fields.kpiMetric);
  if (kpiMetric.length >= 3) {
    score += 14;
  } else {
    improvements.push("name what should improve");
  }

  const kpiBaseline = asString(fields.kpiBaseline);
  if (kpiBaseline) {
    score += 6;
  }

  const kpiTarget = asString(fields.kpiTarget);
  if (kpiTarget.length >= 3) {
    score += 10;
  }

  const options = parseDecisionOptionsList(asString(fields.options));
  if (options.length > 6) {
    improvements.push("keep options to 2-6");
  } else if (optionReadiness === "ready" && options.length >= 2) {
    score += 16;
  } else if (optionReadiness === "partial" && options.length >= 1) {
    score += 14;
  } else if (optionReadiness === "partial") {
    score += 10;
  } else if (optionReadiness === "needs_shaping" && options.length >= 1) {
    score += 12;
  } else if (optionReadiness === "needs_shaping") {
    score += 10;
  } else {
    improvements.push("list 2-6 options");
  }

  const constraint = asString(fields.constraint);
  if (constraint.length >= 8) {
    score += 10;
  } else {
    improvements.push("add one key constraint");
  }

  const companyData = asString(fields.companyData);
  if (companyData.length >= 8) {
    score += 8;
  } else {
    improvements.push("add internal churn/MRR/usage data");
  }

  const normalizedScore = Math.max(0, Math.min(100, Math.round(score)));
  const tier = normalizedScore >= 80 ? "ready" : normalizedScore >= 60 ? "reviewable" : "needs_work";
  const tierLabel = tier === "ready" ? "Ready to run" : tier === "reviewable" ? "Reviewable" : "Needs work";

  const uniqueImprovements = Array.from(new Set(improvements)).slice(0, 2);
  let note = "";
  if (tier === "ready") {
    note = "Strong brief quality. Intake should move quickly into brief confirmation.";
  } else if (tier === "reviewable") {
    note = uniqueImprovements.length
      ? `Almost ready. Improve: ${uniqueImprovements.join(" + ")}.`
      : "Almost ready. Add one more detail before submit.";
  } else {
    note = uniqueImprovements.length
      ? `Before submit: ${uniqueImprovements.join(" + ")}.`
      : "Before submit: add core decision details.";
  }

  return {
    score: normalizedScore,
    tier,
    tierLabel,
    note,
  };
}

function initDecisionRunQualityScore() {
  const form = document.getElementById("decision-form");
  const qualityRoot = document.getElementById("decision-quality");
  const scoreEl = document.getElementById("decision-quality-score");
  const tierEl = document.getElementById("decision-quality-tier");
  const noteEl = document.getElementById("decision-quality-note");
  const fillEl = document.getElementById("decision-quality-fill");
  if (!form || !qualityRoot || !scoreEl || !tierEl || !noteEl || !fillEl) return;

  const readFormState = () => ({
    company: document.getElementById("decision-company")?.value,
    email: document.getElementById("decision-email")?.value,
    kpiBriefCount: document.getElementById("decision-kpi-count")?.value,
    optionReadiness: document.getElementById("decision-option-readiness")?.value,
    kpiMetric: document.getElementById("decision-kpi-metric")?.value,
    kpiBaseline: document.getElementById("decision-kpi-baseline")?.value,
    kpiTarget: document.getElementById("decision-kpi-target")?.value,
    notes: document.getElementById("decision-notes")?.value,
    options: document.getElementById("decision-options")?.value,
    constraint: document.getElementById("decision-constraint")?.value,
    companyData: document.getElementById("decision-company-data")?.value,
  });

  let lastTier = "";
  const update = (source = "input") => {
    const quality = scoreDecisionRunQuality(readFormState());
    scoreEl.textContent = String(quality.score);
    tierEl.textContent = quality.tierLabel;
    noteEl.textContent = quality.note;
    fillEl.style.width = `${quality.score}%`;
    qualityRoot.dataset.tier = quality.tier;
    form.dataset.intakeQualityScore = String(quality.score);
    form.dataset.intakeQualityTier = quality.tier;

    if (quality.tier !== lastTier) {
      trackEvent("decision_intake_quality_tier", {
        tier: quality.tier,
        score: quality.score,
        source,
      });
      lastTier = quality.tier;
    }
  };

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
    "decision-company-data",
  ];

  fieldIds.forEach((id) => {
    const field = document.getElementById(id);
    if (!field) return;
    field.addEventListener("input", () => update("input"));
    field.addEventListener("change", () => update("change"));
  });

  const templateButtons = document.querySelectorAll("[data-decision-template]");
  templateButtons.forEach((button) => {
    button.addEventListener("click", () => {
      window.setTimeout(() => update("template"), 0);
    });
  });

  form.addEventListener("reset", () => {
    window.setTimeout(() => update("reset"), 0);
  });

  update("init");
}

function initDecisionOptionReadinessTracking() {
  const readinessSelect = document.getElementById("decision-option-readiness");
  if (!readinessSelect) return;

  readinessSelect.addEventListener("change", () => {
    const optionReadiness = asString(readinessSelect.value) || "needs_shaping";
    const status = document.getElementById("decision-status");
    if (status) {
      if (optionReadiness === "ready") {
        setStatus(status, "Compare my exact options selected. We will evaluate this option set directly.", "");
      } else if (optionReadiness === "partial") {
        setStatus(status, "Clean up rough options selected. Add them if you have them, or let Krafthaus fill the missing paths in review.", "");
      } else if (optionReadiness === "needs_shaping") {
        setStatus(status, "Draft from what I provide selected. Question plus context is enough. Krafthaus will draft the first option set for review.", "");
      }
    }

    trackEvent("decision_option_readiness_select", { optionReadiness });
  });
}

function initWorkflowRoleLens() {
  const roleButtons = Array.from(document.querySelectorAll("[data-workflow-role]"));
  if (!roleButtons.length) return;

  const noteEl = document.getElementById("workflow-role-note");
  const titleEl = document.getElementById("workflow-example-title");
  const subtitleEl = document.getElementById("workflow-example-subtitle");
  const kpiEl = document.getElementById("workflow-example-kpi");
  const optionsEl = document.getElementById("workflow-example-options");
  const decisionEl = document.getElementById("workflow-example-decision");
  const artifactEl = document.getElementById("workflow-example-artifact");
  const outcomeEl = document.getElementById("workflow-example-outcome");
  const ctaEl = document.getElementById("workflow-example-start");

  const setRole = (roleKey, source = "click") => {
    const normalizedRole = asString(roleKey).toLowerCase();
    const preset = WORKFLOW_ROLE_LENS_PRESETS[normalizedRole] || WORKFLOW_ROLE_LENS_PRESETS.pm;

    roleButtons.forEach((button) => {
      const active = asString(button.dataset.workflowRole) === normalizedRole;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });

    if (noteEl) noteEl.textContent = preset.note;
    if (titleEl) titleEl.textContent = preset.title;
    if (subtitleEl) subtitleEl.textContent = preset.subtitle;
    if (kpiEl) kpiEl.textContent = preset.kpi;
    if (optionsEl) optionsEl.textContent = preset.options;
    if (decisionEl) decisionEl.textContent = preset.decision;
    if (artifactEl) artifactEl.textContent = preset.artifact;
    if (outcomeEl) outcomeEl.textContent = preset.outcome;

    if (ctaEl) {
      ctaEl.dataset.packQuestion = preset.packQuestion;
      ctaEl.dataset.packRoleLens = normalizedRole || "pm";
    }

    if (source !== "init") {
      trackEvent("workflow_role_lens_select", { role: normalizedRole || "pm" });
    }
  };

  roleButtons.forEach((button) => {
    button.addEventListener("click", () => {
      setRole(button.dataset.workflowRole, "click");
    });
  });

  const initialButton = roleButtons.find((button) => button.classList.contains("is-active")) || roleButtons[0];
  setRole(initialButton?.dataset.workflowRole || "pm", "init");
}

function initFaqTracking() {
  const faqItems = document.querySelectorAll("[data-faq-item]");
  if (!faqItems.length) return;

  faqItems.forEach((item) => {
    item.addEventListener("toggle", () => {
      if (!item.open) return;
      const question = asString(item.getAttribute("data-faq-item")) || "unknown";
      trackEvent("faq_item_open", { question });
    });
  });
}

function initMarketingTracking() {
  const nodes = document.querySelectorAll("[data-track-id]");
  if (!nodes.length) return;

  nodes.forEach((node) => {
    node.addEventListener("click", () => {
      const trackId = asString(node.getAttribute("data-track-id"));
      if (!trackId) return;
      trackEvent("cta_click", { id: trackId });

      if (trackId === "hero_start_krafthaus_decision") {
        trackEvent("decision_funnel_hero_cta_click", {
          id: trackId,
          section: "hero",
        });
      }
    });
  });
}

function initNavSectionState() {
  const navApi = window.KrafthausMarketingNav;
  if (!navApi || typeof navApi.initNavSectionState !== "function") return;
  navApi.initNavSectionState({ sectionRouteMap: SECTION_ROUTE_MAP });
}

async function handleRuntimeSend() {
  const controller = getRuntimeController();
  if (!controller || typeof controller.handleRuntimeSend !== "function") return;
  await controller.handleRuntimeSend();
}

async function handleAlphaSubmit(event) {
  event.preventDefault();
  const status = document.getElementById("alpha-status");
  const alphaInput = document.getElementById("alpha-input");
  const rationaleInput = document.getElementById("alpha-rationale");
  const alpha = alphaInput ? alphaInput.value.trim() : "";
  const rationale = rationaleInput ? rationaleInput.value.trim() : "";
  if (!alpha) {
    setStatus(status, "Add a concise option statement.", "error");
    return;
  }

  if (!isSupabaseConfigured()) {
    const record = createLocalSubmission(alpha, rationale);
    if (alphaInput) alphaInput.value = "";
    if (rationaleInput) rationaleInput.value = "";
    setStatus(status, `Saved in demo mode as ${record.code}.`, "success");
    refreshAlphaDataViews();
    return;
  }

  try {
    setStatus(status, "Submitting...", "");
    await supabaseInsert("alpha_submissions", { alpha, rationale });
    if (alphaInput) alphaInput.value = "";
    if (rationaleInput) rationaleInput.value = "";
    setStatus(status, "Option saved. It is now live.", "success");
    refreshAlphaDataViews();
  } catch (error) {
    setStatus(status, "Option save failed. Please try again.", "error");
  }
}

async function handleAlphaVote(event) {
  event.preventDefault();
  const status = document.getElementById("alpha-vote-status");
  const codeInput = document.getElementById("alpha-vote-code");
  const code = codeInput ? codeInput.value.trim().toUpperCase() : "";
  if (!code) {
    setStatus(status, "Enter a valid option code (e.g. X12).", "error");
    return;
  }

  if (!isSupabaseConfigured()) {
    const submission = getLocalSubmissions().find((item) => item.code === code);
    if (!submission) {
      setStatus(status, "Code not found. Check the option feed.", "error");
      return;
    }
    const votes = getLocalAlphaVotes();
    votes.push({ alpha_id: submission.id, created_at: new Date().toISOString() });
    saveLocalAlphaVotes(votes);
    setStatus(status, `Recorded in demo mode for ${code}.`, "success");
    if (codeInput) codeInput.value = "";
    refreshAlphaVoteViews();
    return;
  }

  try {
    setStatus(status, "Recording vote...", "");
    const rows = await supabaseGet(
      `alpha_submissions?select=id,code&code=eq.${encodeURIComponent(code)}&limit=1`
    );
    if (!rows.length) {
      setStatus(status, "Code not found. Check the brief feed.", "error");
      return;
    }
    await supabaseInsert("alpha_votes", { alpha_id: rows[0].id });
    setStatus(status, `Preference vote recorded for ${code}.`, "success");
    if (codeInput) codeInput.value = "";
    refreshAlphaVoteViews();
  } catch (error) {
    setStatus(status, "Vote failed. Please try again.", "error");
  }
}

async function handleSentimentVote(direction) {
  const status = document.getElementById("sentiment-status");
  if (!isSupabaseConfigured()) {
    const votes = getLocalSentimentVotes();
    votes.push({ direction, created_at: new Date().toISOString() });
    saveLocalSentimentVotes(votes);
    setStatus(status, "Recorded in demo mode.", "success");
    refreshSentimentDataViews();
    return;
  }

  try {
    setStatus(status, "Recording vote...", "");
    await supabaseInsert("sentiment_votes", { direction });
    setStatus(status, "Decision vote recorded.", "success");
    refreshSentimentDataViews();
  } catch (error) {
    setStatus(status, "Vote failed. Please try again.", "error");
  }
}

function getOutcomeController() {
  if (outcomeController) return outcomeController;
  const outcomeApi = window.KrafthausOutcomeUi;
  if (!outcomeApi || typeof outcomeApi.createOutcomeController !== "function") {
    return null;
  }
  outcomeController = outcomeApi.createOutcomeController({
    decisionReasonCodes,
    asString,
    setStatus,
    classifyOutcome,
    getLocalOutcomes,
    saveLocalOutcomes,
    renderOutcomeSummary,
    refreshStatusRail,
  });
  return outcomeController;
}

function updateOutcomeReasonInputs() {
  const controller = getOutcomeController();
  if (!controller || typeof controller.updateOutcomeReasonInputs !== "function") return;
  controller.updateOutcomeReasonInputs();
}

function handleOutcomeSubmit(event) {
  const controller = getOutcomeController();
  if (!controller || typeof controller.handleOutcomeSubmit !== "function") return;
  controller.handleOutcomeSubmit(event);
}

async function copyDecisionReferenceId() {
  const intakeIdEl = document.getElementById("decision-intake-id");
  const copyButton = document.getElementById("decision-copy-id");
  if (!intakeIdEl || !copyButton) return;
  const intakeId = asString(intakeIdEl.textContent);
  if (!intakeId) return;

  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(intakeId);
    } else {
      const input = document.createElement("textarea");
      input.value = intakeId;
      input.setAttribute("readonly", "");
      input.style.position = "absolute";
      input.style.left = "-9999px";
      document.body.appendChild(input);
      input.select();
      document.execCommand("copy");
      input.remove();
    }
    const originalLabel = copyButton.textContent;
    copyButton.textContent = "Copied";
    window.setTimeout(() => {
      copyButton.textContent = originalLabel;
    }, 1200);
  } catch {
    const originalLabel = copyButton.textContent;
    copyButton.textContent = "Copy failed";
    window.setTimeout(() => {
      copyButton.textContent = originalLabel;
    }, 1400);
  }
}

function getDecisionRunController() {
  if (decisionRunController) return decisionRunController;
  const decisionRunApi = window.KrafthausDecisionRunUi;
  if (!decisionRunApi || typeof decisionRunApi.createDecisionRunController !== "function") {
    return null;
  }
  decisionRunController = decisionRunApi.createDecisionRunController({
    endpoint: DECISION_INTAKE_ENDPOINT,
    asString,
    formatDateYmd,
    truncateText,
    formatReplyByDate,
    formatOptionReadiness,
    setStatus,
    trackEvent,
    onValidationError: (invalidFieldIds) => {
      const stepper = initDecisionRunStepper();
      if (!stepper || typeof stepper.revealForInvalidFields !== "function") return;
      stepper.revealForInvalidFields(invalidFieldIds);
    },
    onResetView: () => {
      const stepper = initDecisionRunStepper();
      if (stepper && typeof stepper.setStep === "function") {
        stepper.setStep(1, { source: "reset" });
      }
      window.setTimeout(() => {
        const notesField = document.getElementById("decision-notes");
        if (notesField && typeof notesField.focus === "function") {
          notesField.focus();
        }
      }, 0);
    },
  });
  return decisionRunController;
}

function showDecisionRunThankYou(intakeId, details = {}) {
  const controller = getDecisionRunController();
  if (!controller || typeof controller.showDecisionRunThankYou !== "function") return;
  controller.showDecisionRunThankYou(intakeId, details);
}

function resetDecisionRunView() {
  const controller = getDecisionRunController();
  if (!controller || typeof controller.resetDecisionRunView !== "function") return;
  controller.resetDecisionRunView();
}

async function handleDecisionRunSubmit(event) {
  const controller = getDecisionRunController();
  if (!controller || typeof controller.handleDecisionRunSubmit !== "function") return;
  await controller.handleDecisionRunSubmit(event);
}

function getPairwiseVoteController() {
  if (pairwiseVoteController) return pairwiseVoteController;
  const pairwiseApi = window.KrafthausPairwiseVoteUi;
  if (!pairwiseApi || typeof pairwiseApi.createPairwiseVoteController !== "function") {
    return null;
  }
  pairwiseVoteController = pairwiseApi.createPairwiseVoteController({
    projectList,
    voteStorageKey,
    getVoteState,
    saveVoteState,
    formatTimestamp,
  });
  return pairwiseVoteController;
}

function updateVoteUI() {
  const controller = getPairwiseVoteController();
  if (!controller || typeof controller.updateVoteUI !== "function") return;
  controller.updateVoteUI();
}

function showRandomProjects() {
  const controller = getPairwiseVoteController();
  if (!controller || typeof controller.showRandomProjects !== "function") return;
  controller.showRandomProjects();
}

function vote(side) {
  const controller = getPairwiseVoteController();
  if (!controller || typeof controller.vote !== "function") return;
  controller.vote(side);
}

function resetVotes() {
  const controller = getPairwiseVoteController();
  if (!controller || typeof controller.resetVotes !== "function") return;
  controller.resetVotes();
}

function initReveal() {
  const workflowApi = window.KrafthausWorkflowUi;
  if (!workflowApi || typeof workflowApi.initReveal !== "function") return;
  workflowApi.initReveal();
}

function initWorkflowProgress() {
  const workflowApi = window.KrafthausWorkflowUi;
  if (!workflowApi || typeof workflowApi.initWorkflowProgress !== "function") return;
  workflowApi.initWorkflowProgress();
}

document.addEventListener("DOMContentLoaded", () => {
  initRouteViewMode();
  initReveal();
  initWorkflowProgress();
  initPacketValidator();
  initPackDecisionCtas();
  getDecisionRunController();
  initDecisionRunModal();
  initDecisionRunStepper();
  initDecisionRunHelpers();
  initDecisionRunChecklist();
  initDecisionRunQualityScore();
  initDecisionRunQueryPrefill();
  initDecisionRunResumeFlow();
  initDecisionRunWorkspaceStatusFlow();
  initDecisionRunExampleFill();
  initSampleDecisionCtas();
  initDecisionOptionReadinessTracking();
  initWorkflowRoleLens();
  initFaqTracking();
  initRouteSeoMetadata();
  initSectionRoutes();
  initLaunchHealthIndicator();
  initHeroCopyExperiment();
  initMarketingTracking();
  initMarketingFunnelStepTracking();
  initMarketingScrollDepthTracking();
  initMarketingDropoffTracking();
  initNavSectionState();
  renderContractPacketSchemaSample();
  const liveMode = isSupabaseConfigured();

  const modePill = document.getElementById("mode-pill");
  const consoleDataScopeNote = document.getElementById("console-data-scope-note");
  if (modePill) {
    if (liveMode) {
      modePill.textContent = "Mode: Live Supabase";
      modePill.classList.add("live");
      if (consoleDataScopeNote) {
        consoleDataScopeNote.textContent =
          "Live mode: steps 1 and 2 write to Supabase; step 4 outcomes stay local unless you export. Step 3 is still the only decision-engine call.";
      }
    } else {
      modePill.textContent = "Mode: Local demo";
      modePill.classList.add("demo");
      if (consoleDataScopeNote) {
        consoleDataScopeNote.textContent =
          "Local demo mode: steps 1, 2, and 4 stay in this browser. Nothing is sent to the decision engine until Step 3.";
      }
    }
  }

  const demoTools = document.getElementById("demo-tools");
  if (demoTools && !liveMode) {
    demoTools.hidden = false;
  }

  bindEvents([
    ["alpha-form", "submit", handleAlphaSubmit],
    ["alpha-vote-form", "submit", handleAlphaVote],
    ["decision-form", "submit", handleDecisionRunSubmit],
    ["decision-another", "click", resetDecisionRunView],
    ["decision-copy-id", "click", copyDecisionReferenceId],
    ["outcome-form", "submit", handleOutcomeSubmit],
    ["outcome-overridden", "change", updateOutcomeReasonInputs],
    ["outcome-reversed", "change", updateOutcomeReasonInputs],
    ["runtime-send", "click", handleRuntimeSend],
    ["vote-reset", "click", resetVotes],
  ]);

  const sentimentButtons = document.querySelectorAll("[data-sentiment]");
  sentimentButtons.forEach((button) => {
    button.addEventListener("click", () => handleSentimentVote(button.dataset.sentiment));
  });

  const templateButtons = document.querySelectorAll("[data-option-template]");
  templateButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const alphaInput = document.getElementById("alpha-input");
      if (!alphaInput) return;
      alphaInput.value = button.dataset.optionTemplate || "";
      alphaInput.focus();
      setStatus(document.getElementById("alpha-status"), "Template loaded. Edit before saving if needed.", "");
    });
  });

  const fillLatestButton = document.getElementById("alpha-fill-latest");
  if (fillLatestButton) {
    fillLatestButton.addEventListener("click", () => {
      const codeInput = document.getElementById("alpha-vote-code");
      if (!codeInput) return;
      if (!latestAlphaCode) {
        setStatus(document.getElementById("alpha-vote-status"), "No option code available yet.", "error");
        return;
      }
      codeInput.value = latestAlphaCode;
      setStatus(document.getElementById("alpha-vote-status"), `Loaded ${latestAlphaCode}.`, "");
    });
  }

  const advancedToggleButton = document.getElementById("advanced-toggle");
  const advancedSteps = document.getElementById("advanced-steps");
  if (advancedToggleButton && advancedSteps) {
    advancedToggleButton.addEventListener("click", () => {
      const isHidden = advancedSteps.hasAttribute("hidden");
      if (isHidden) {
        advancedSteps.removeAttribute("hidden");
        advancedToggleButton.textContent = "Hide advanced tools";
        advancedToggleButton.setAttribute("aria-expanded", "true");
      } else {
        advancedSteps.setAttribute("hidden", "");
        advancedToggleButton.textContent = "Show advanced tools";
        advancedToggleButton.setAttribute("aria-expanded", "false");
      }
    });
  }

  refreshCoreDataViews();
  loadCaseStudy();
  renderOutcomeSummary();
  updateOutcomeReasonInputs();
  renderRuntimeState(getRuntimeState());
  refreshStatusRail();

  if (liveMode) {
    setStatus(document.getElementById("alpha-status"), "Connected to shared live data.", "success");
    setStatus(document.getElementById("alpha-vote-status"), "Connected to shared live data.", "success");
    setStatus(document.getElementById("sentiment-status"), "Connected to shared live data.", "success");
  } else {
    setStatus(document.getElementById("alpha-status"), "Demo mode active. Connect Supabase for shared live data.", "");
    setStatus(document.getElementById("alpha-vote-status"), "Demo mode active. Votes are saved in this browser.", "");
    setStatus(document.getElementById("sentiment-status"), "Demo mode active. Sentiment votes stay local.", "");
  }

  const demoSeedButton = document.getElementById("demo-seed");
  if (demoSeedButton) {
    demoSeedButton.addEventListener("click", () => {
      const result = seedLocalDemoData();
      if (!result.seeded) {
        setStatus(document.getElementById("alpha-status"), "Demo data already exists. Clear it first to reload samples.", "");
        return;
      }
      refreshCoreDataViews();
      renderOutcomeSummary();
      updateVoteUI();
      setStatus(document.getElementById("alpha-status"), `Loaded ${result.count} sample options.`, "success");
      setStatus(document.getElementById("alpha-vote-status"), "Sample leaderboard ready for voting.", "");
      setStatus(document.getElementById("sentiment-status"), "Sample yes/no data loaded.", "");
    });
  }

  const demoClearButton = document.getElementById("demo-clear");
  if (demoClearButton) {
    demoClearButton.addEventListener("click", () => {
      if (!window.confirm("Clear all local demo data in this browser?")) {
        return;
      }
      clearLocalDemoData();
      refreshCoreDataViews();
      renderOutcomeSummary();
      renderRuntimeState(getRuntimeState());
      updateVoteUI();
      setStatus(document.getElementById("alpha-status"), "Local demo data cleared.", "success");
      setStatus(document.getElementById("alpha-vote-status"), "No local votes currently stored.", "");
      setStatus(document.getElementById("sentiment-status"), "No local sentiment data currently stored.", "");
    });
  }

  showRandomProjects();
  updateVoteUI();
});
