const fs = require("fs");
const { asString } = require("./http");

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_COMPETITORS = 6;
const MAX_TEXT_LENGTH = 180000;
const MAX_FETCH_ATTEMPTS = 2;
const MIN_ELIGIBLE_COMPETITOR_PEERS = 2;
const MIN_ELIGIBLE_QUALITY_SCORE = 45;
const MIN_ELIGIBLE_RELEVANCE_SCORE = 24;
const MIN_STRONG_QUALITY_SCORE = 60;
const MIN_STRONG_RELEVANCE_SCORE = 34;

const DEFAULT_API_MODEL_COMPETITOR_URLS = [
  "https://openai.com/pricing",
  "https://www.anthropic.com/pricing",
  "https://cohere.com/pricing",
  "https://www.replicate.com/pricing",
  "https://www.together.ai/pricing",
];

const DEFAULT_USAGE_BILLING_COMPETITOR_URLS = [
  "https://stripe.com/billing/pricing",
  "https://aws.amazon.com/api-gateway/pricing/",
  "https://www.chargebee.com/pricing/",
  "https://www.recurly.com/pricing/",
  "https://stigg.io/pricing",
  "https://metronome.com/pricing",
  "https://www.zuora.com/pricing/",
];

const DEFAULT_USAGE_BILLING_MARKET_SIGNAL_URLS = [
  "https://docs.stripe.com/billing/subscriptions/usage-based",
  "https://www.zuora.com/guides/ultimate-guide-to-usage-based-pricing/",
  "https://recurly.com/blog/usage-based-pricing/",
  "https://www.maxio.com/blog/benefits-of-a-usage-based-pricing-model",
  "https://metronome.com/blog",
];

const DEFAULT_SUPPORT_POLICY_COMPETITOR_URLS = [
  "https://www.zendesk.com/pricing/",
  "https://www.intercom.com/pricing",
  "https://www.freshworks.com/freshdesk/pricing/",
  "https://front.com/pricing",
  "https://www.atlassian.com/software/jira/service-management/pricing",
];

const DEFAULT_PRICING_PACKAGING_COMPETITOR_URLS = [
  "https://www.notion.so/pricing",
  "https://slack.com/pricing",
  "https://asana.com/pricing",
  "https://www.airtable.com/pricing",
  "https://zoom.us/pricing",
];

const OPERATOR_BENCHMARK_FALLBACK_URLS = {
  usage_billing_policy: [
    "https://www.cloudflare.com/plans/developer-platform/",
    "https://www.twilio.com/en-us/pricing",
    "https://vercel.com/pricing",
  ],
  support_policy: [
    "https://www.intercom.com/pricing",
    "https://www.zendesk.com/pricing/",
    "https://www.freshworks.com/freshdesk/pricing/",
  ],
  pricing_packaging: [
    "https://www.notion.so/pricing",
    "https://slack.com/pricing",
    "https://www.airtable.com/pricing",
  ],
  api_model_pricing: [
    "https://openai.com/pricing",
    "https://www.anthropic.com/pricing",
    "https://cohere.com/pricing",
  ],
};

const DEMAND_PATTERNS = {
  usage: [
    /\busage[- ]based\b/g,
    /\bpay[- ]as[- ]you[- ]go\b/g,
    /\boverage\b/g,
    /\bmetered\b/g,
    /\bapi usage\b/g,
    /\bper token\b/g,
    /\bcredits?\b/g,
  ],
  burst: [
    /\bburst\b/g,
    /\btop[- ]?up\b/g,
    /\bpack(s|age)?\b/g,
    /\bprepaid\b/g,
    /\badd[- ]on\b/g,
  ],
  trust: [
    /\bspend cap(s)?\b/g,
    /\busage alert(s)?\b/g,
    /\bno surprise\b/g,
    /\bguardrail(s)?\b/g,
    /\bcap(ped|s)?\b/g,
    /\bcontrol(s|led)?\b/g,
  ],
  demand: [
    /\bgrowing\b/g,
    /\bdemand\b/g,
    /\bscale\b/g,
    /\bdeveloper(s)?\b/g,
    /\bapi\b/g,
    /\bself[- ]serve\b/g,
  ],
};

const EVIDENCE_SIGNAL_PATTERNS = [
  /\b(pricing|plan|plans|tier|tiers)\b/i,
  /\b(usage|billing|overage|metered|top[- ]?up|burst|prepaid)\b/i,
  /\b(spend cap|usage alert|guardrail|no surprise|predictable)\b/i,
  /\b(per month|monthly|annually|per seat|per agent|included|includes)\b/i,
  /\$\s?\d{1,4}(?:,\d{3})*(?:\.\d{1,2})?/i,
];

const NAVIGATION_TEXT_PATTERNS = [
  /\b(sign in|log in|login)\b/i,
  /\bcontact sales\b/i,
  /\bstart free trial\b/i,
  /\bview demo\b/i,
  /\bbook demo\b/i,
  /\brequest demo\b/i,
];

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "your",
  "our",
  "their",
  "you",
  "are",
  "was",
  "were",
  "will",
  "would",
  "should",
  "could",
  "have",
  "has",
  "had",
  "about",
  "more",
  "than",
  "also",
  "when",
  "where",
  "which",
  "what",
  "how",
  "why",
  "per",
  "month",
  "annual",
  "annually",
  "year",
  "years",
  "days",
  "week",
  "weeks",
  "must",
  "stay",
  "over",
  "under",
  "within",
  "after",
  "before",
  "can",
  "not",
  "only",
  "use",
  "using",
  "used",
  "extra",
  "api",
  "policy",
]);

const SOFT_404_PATTERNS = [
  /\b404\b/i,
  /\bpage not found\b/i,
  /\bnot found\b/i,
  /\bdoesn't exist\b/i,
  /\bdoes not exist\b/i,
  /\bwe can't find\b/i,
  /\bcould not find\b/i,
  /\berror 404\b/i,
];

function asNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function normalizeUrl(rawValue = "") {
  const raw = asString(rawValue);
  if (!raw) return "";
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const parsed = new URL(withScheme);
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function labelFromUrl(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, "");
    const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
    return `${host}${path}`;
  } catch {
    return asString(url);
  }
}

function dedupeUrls(urls = [], limit = MAX_COMPETITORS) {
  const seen = new Set();
  const out = [];
  for (const value of urls) {
    const url = normalizeUrl(value);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
    if (out.length >= limit) break;
  }
  return out;
}

function inferPricingUrl(companyUrl = "") {
  const normalized = normalizeUrl(companyUrl);
  if (!normalized) return "";
  try {
    const parsed = new URL(normalized);
    const path = parsed.pathname.replace(/\/+$/, "");
    if (/\/pricing$/i.test(path)) return parsed.toString();
    parsed.pathname = "/pricing";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function stripHtml(html = "") {
  return String(html || "")
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\b(?:href|rel|hreflang|class|id|content|name|property|itemprop|itemtype|itemscope)\s*=\s*["'][^"']*["']/gi, " ")
    .replace(/\bdata-[a-z0-9_-]+\s*=\s*["'][^"']*["']/gi, " ")
    .replace(/=\s*["'][^"']*["']/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTitle(html = "") {
  const match = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return "";
  return asString(match[1].replace(/\s+/g, " "));
}

function isSoft404Page({ url = "", title = "", text = "" } = {}) {
  const normalizedTitle = asString(title).replace(/\s+/g, " ").trim().toLowerCase();
  const normalizedText = asString(text).replace(/\s+/g, " ").trim().toLowerCase();
  if (!normalizedTitle && !normalizedText) return false;

  const probe = `${normalizedTitle} ${normalizedText.slice(0, 2000)}`.trim();
  const patternHits = SOFT_404_PATTERNS.reduce((count, pattern) => (pattern.test(probe) ? count + 1 : count), 0);
  const titleHit = SOFT_404_PATTERNS.some((pattern) => pattern.test(normalizedTitle));
  const urlHint = /\/404(?:\/|$)|[?&](?:error|status)=404\b/i.test(asString(url));

  if (titleHit && patternHits >= 1) return true;
  if (urlHint && patternHits >= 1) return true;
  if (patternHits >= 2 && normalizedText.length < 12000) return true;
  return false;
}

function countPatternMatches(text = "", patterns = []) {
  const source = String(text || "").toLowerCase();
  let total = 0;
  patterns.forEach((pattern) => {
    const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    const matches = source.match(re);
    total += matches ? matches.length : 0;
  });
  return total;
}

function extractPricePoints(text = "") {
  const source = String(text || "");
  const matches = source.match(/\$\s?\d{1,4}(?:,\d{3})*(?:\.\d{1,2})?/g) || [];
  const deduped = [];
  const seen = new Set();
  matches.forEach((entry) => {
    const normalized = entry.replace(/\s+/g, "");
    if (seen.has(normalized)) return;
    seen.add(normalized);
    deduped.push(normalized);
  });
  return deduped.slice(0, 8);
}

function extractSignals(text = "") {
  return {
    usageMentions: countPatternMatches(text, DEMAND_PATTERNS.usage),
    burstMentions: countPatternMatches(text, DEMAND_PATTERNS.burst),
    trustMentions: countPatternMatches(text, DEMAND_PATTERNS.trust),
    demandMentions: countPatternMatches(text, DEMAND_PATTERNS.demand),
    pricePoints: extractPricePoints(text),
  };
}

function sentenceCandidates(text = "") {
  const compact = String(text || "").replace(/\s+/g, " ").trim();
  if (!compact) return [];
  return compact
    .split(/(?<=[.!?])\s+/)
    .map((entry) => asString(entry))
    .filter((entry) => entry.length >= 40 && entry.length <= 320)
    .filter((entry) => !isNavigationNoise(entry))
    .slice(0, 180);
}

function tokenizeLoose(value = "") {
  return asString(value)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function tokenizeDecisionTerms(value = "") {
  return tokenizeLoose(value)
    .filter((token) => token.length >= 4)
    .filter((token) => !STOPWORDS.has(token))
    .slice(0, 200);
}

function buildDecisionContextTerms({ question = "", options = [], constraints = [], decisionType = "" } = {}) {
  const raw = [asString(decisionType), asString(question), ...(Array.isArray(options) ? options : []), ...(Array.isArray(constraints) ? constraints : [])]
    .map((entry) => asString(entry))
    .join(" ");
  const terms = Array.from(new Set(tokenizeDecisionTerms(raw)));
  return terms.slice(0, 80);
}

function decisionOverlapCount(text = "", decisionTerms = []) {
  const haystack = new Set(tokenizeDecisionTerms(text));
  if (!haystack.size) return 0;
  return (Array.isArray(decisionTerms) ? decisionTerms : []).reduce((count, term) => {
    if (!term) return count;
    return haystack.has(term) ? count + 1 : count;
  }, 0);
}

function asUniqueSnippets(values = [], maxItems = 24) {
  const seen = new Set();
  const out = [];
  (Array.isArray(values) ? values : []).forEach((entry) => {
    const text = compactQuote(entry, 240);
    if (!text) return;
    const key = text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(text);
  });
  return out.slice(0, maxItems);
}

function extractSignalWindowsFromText(text = "", patterns = [], limit = 20) {
  const source = asString(text).replace(/\s+/g, " ").trim();
  if (!source) return [];
  const windows = [];
  const activePatterns = Array.isArray(patterns) && patterns.length ? patterns : EVIDENCE_SIGNAL_PATTERNS;
  activePatterns.forEach((pattern) => {
    const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    let match;
    while ((match = re.exec(source)) && windows.length < limit) {
      if (typeof match.index !== "number") continue;
      const start = Math.max(0, match.index - 90);
      const end = Math.min(source.length, match.index + 220);
      const snippet = compactQuote(source.slice(start, end), 240);
      if (!snippet || isNavigationNoise(snippet)) continue;
      windows.push(snippet);
    }
  });
  return asUniqueSnippets(windows, limit);
}

function extractSignalWindowsFromHtml(html = "", limit = 20) {
  const raw = asString(html).replace(/\s+/g, " ");
  if (!raw) return [];
  const snippets = [];
  EVIDENCE_SIGNAL_PATTERNS.forEach((pattern) => {
    const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    let match;
    while ((match = re.exec(raw)) && snippets.length < limit) {
      if (typeof match.index !== "number") continue;
      const start = Math.max(0, match.index - 220);
      const end = Math.min(raw.length, match.index + 420);
      const stripped = stripHtml(raw.slice(start, end));
      const snippet = compactQuote(stripped, 240);
      if (!snippet || isNavigationNoise(snippet)) continue;
      snippets.push(snippet);
    }
  });
  return asUniqueSnippets(snippets, limit);
}

function collectJsonLdBodies(html = "") {
  const source = asString(html);
  if (!source) return [];
  const bodies = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(source))) {
    const body = asString(match[1]).trim();
    if (!body) continue;
    bodies.push(body);
    if (bodies.length >= 12) break;
  }
  return bodies;
}

function extractJsonLdSignalSnippets(html = "", limit = 16) {
  const bodies = collectJsonLdBodies(html);
  if (!bodies.length) return [];
  const snippets = [];
  bodies.forEach((body) => {
    if (snippets.length >= limit) return;
    let parsed = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = null;
    }
    const candidateText = parsed ? JSON.stringify(parsed) : body;
    const cleaned = stripHtml(candidateText);
    extractSignalWindowsFromText(cleaned, EVIDENCE_SIGNAL_PATTERNS, 8).forEach((snippet) => {
      if (snippets.length < limit) snippets.push(snippet);
    });
  });
  return asUniqueSnippets(snippets, limit);
}

function stripCssFragments(text = "") {
  let value = asString(text).replace(/\s+/g, " ").trim();
  if (!value) return "";
  value = value
    .replace(/\.[a-z0-9_-]{2,}\s*\{[^}]{0,320}\}/gi, " ")
    .replace(
      /\b(?:display|font(?:-family|-size|-weight)?|color|background(?:-color)?|margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|line-height|letter-spacing|transition(?:-[a-z]+)?|-webkit-[a-z-]+|border(?:-[a-z]+)?|width|height|min-width|max-width|min-height|max-height|position|top|left|right|bottom|opacity|transform|z-index)\s*:\s*[^;]{1,120};/gi,
      " "
    )
    .replace(/@media[^{}]*\{[^}]{0,320}\}/gi, " ")
    .replace(/@supports[^{}]*\{[^}]{0,320}\}/gi, " ");
  return value.replace(/\s+/g, " ").trim();
}

function isMarkupOrCssJunk(text = "") {
  const value = asString(text).replace(/\s+/g, " ").trim();
  if (!value) return true;
  if (/[<>]/.test(value)) return true;
  if (
    /@font-face|font-family:|src:local|\.woff2|\.woff|\.ttf|var\(--|@media|@supports|-webkit-|\.([a-z0-9_-]{2,})\s*\{/i.test(
      value
    )
  )
    return true;
  if (
    /\b(?:display|font(?:-family|-size|-weight)?|color|background(?:-color)?|margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|line-height|letter-spacing|transition(?:-[a-z]+)?|border(?:-[a-z]+)?|width|height|min-width|max-width|min-height|max-height|position|top|left|right|bottom|opacity|transform|z-index)\s*:\s*[^;]{1,120};/i.test(
      value
    )
  )
    return true;
  if (/\{[^}]{0,240}\}/.test(value) && /:/.test(value) && /;/.test(value)) return true;
  const cssPunctuation = (value.match(/[{};]/g) || []).length;
  if (cssPunctuation >= 3 && cssPunctuation >= Math.max(3, Math.floor(value.length / 30))) return true;
  if (/\b(?:href|rel|hreflang|itemprop|itemtype|itemscope)\s*=|="[^"]*"/i.test(value)) return true;
  return false;
}

function scoreEvidenceCandidate(candidate = "", { decisionTerms = [], kind = "competitor", pass = "" } = {}) {
  const text = stripCssFragments(asString(candidate).replace(/\s+/g, " ").trim());
  if (!text) {
    return {
      qualityScore: 0,
      relevanceScore: 0,
      overlapCount: 0,
    };
  }

  const overlap = decisionOverlapCount(text, decisionTerms);
  const tokenCount = tokenizeLoose(text).length;
  let quality = 0;
  if (hasEvidenceSignal(text)) quality += 34;
  if (/\$\s?\d{1,4}(?:,\d{3})*(?:\.\d{1,2})?/.test(text)) quality += 10;
  if (/\b(plan|tier|pricing|usage|billing|overage|burst|pack|top[- ]?up|cap|alert|guardrail)\b/i.test(text)) quality += 12;
  if (tokenCount >= 10) quality += 8;
  if (tokenCount >= 18) quality += 6;
  if (text.length >= 70 && text.length <= 230) quality += 10;
  if (/^[A-Z][^.!?]{25,}[.!?]$/.test(text)) quality += 6;
  if (asString(pass).includes("sentences")) quality += 8;
  if (asString(pass).includes("windows")) quality -= 4;
  if (/^[a-z]/.test(text)) quality -= 4;
  if (isMarkupOrCssJunk(text)) quality -= 70;
  if (isNavigationNoise(text)) quality -= 50;
  if (kind === "competitor" && /\b(customer service|help desk|support)\b/i.test(text)) quality += 4;

  const relevance = clamp(Math.round(overlap * 15 + (hasEvidenceSignal(text) ? 8 : 0)), 0, 100);
  return {
    qualityScore: clamp(Math.round(quality), 0, 100),
    relevanceScore: relevance,
    overlapCount: overlap,
  };
}

function buildEvidenceCandidates({ page = {}, kind = "competitor" } = {}) {
  const text = asString(page.text);
  const html = asString(page.html);
  const renderedText = asString(page.renderedText);
  const candidates = [];
  sentenceCandidates(text).forEach((quote) => candidates.push({ quote, pass: "static_sentences" }));
  extractSignalWindowsFromText(text, EVIDENCE_SIGNAL_PATTERNS, 12).forEach((quote) =>
    candidates.push({ quote, pass: "static_windows" })
  );
  extractSignalWindowsFromHtml(html, 12).forEach((quote) => candidates.push({ quote, pass: "html_windows" }));
  extractJsonLdSignalSnippets(html, 8).forEach((quote) => candidates.push({ quote, pass: "jsonld" }));
  if (renderedText) {
    sentenceCandidates(renderedText).forEach((quote) => candidates.push({ quote, pass: "rendered_sentences" }));
    extractSignalWindowsFromText(renderedText, EVIDENCE_SIGNAL_PATTERNS, 10).forEach((quote) =>
      candidates.push({ quote, pass: "rendered_windows" })
    );
  }
  const fallbackQuote = pickEvidenceQuote(text || renderedText, kind);
  if (fallbackQuote) candidates.push({ quote: fallbackQuote, pass: renderedText ? "rendered_fallback" : "static_fallback" });
  return candidates
    .map((entry) => {
      const quote = compactQuote(stripCssFragments(stripHtml(entry.quote)), 240);
      return {
        quote,
        pass: asString(entry.pass),
      };
    })
    .filter((entry) => Boolean(entry.quote))
    .filter((entry) => !isNavigationNoise(entry.quote))
    .filter((entry) => !isMarkupOrCssJunk(entry.quote))
    .filter((entry) => !/[<>]/.test(entry.quote))
    .filter((entry) => !/\b(?:href|rel|hreflang|itemprop|itemtype|itemscope)\s*=|="[^"]*"/i.test(entry.quote));
}

function evaluatePageEvidence(page = {}, { decisionTerms = [], kind = "competitor" } = {}) {
  const candidates = buildEvidenceCandidates({ page, kind });
  const scored = candidates
    .map((entry) => {
      const scores = scoreEvidenceCandidate(entry.quote, { decisionTerms, kind, pass: entry.pass });
      return {
        ...entry,
        ...scores,
        combined: Number((scores.qualityScore * 0.62 + scores.relevanceScore * 0.38).toFixed(2)),
      };
    })
    .sort((left, right) => right.combined - left.combined);
  const best = scored[0] || null;
  const qualityScore = best ? asNumber(best.qualityScore, 0) : 0;
  const relevanceScore = best ? asNumber(best.relevanceScore, 0) : 0;
  const eligible = Boolean(
    best && qualityScore >= MIN_ELIGIBLE_QUALITY_SCORE && relevanceScore >= MIN_ELIGIBLE_RELEVANCE_SCORE
  );
  const strong = Boolean(best && eligible && qualityScore >= MIN_STRONG_QUALITY_SCORE && relevanceScore >= MIN_STRONG_RELEVANCE_SCORE);
  const gap = !best
    ? "no_candidate_quote"
    : qualityScore < MIN_ELIGIBLE_QUALITY_SCORE
      ? "low_quality_quote"
      : relevanceScore < MIN_ELIGIBLE_RELEVANCE_SCORE
        ? "low_relevance_quote"
        : strong
          ? ""
          : "quality_or_relevance_below_strong_threshold";

  return {
    ...page,
    evidenceQuote: best ? best.quote : "",
    evidencePasses: asUniqueSnippets(scored.map((entry) => entry.pass), 8),
    evidenceQualityScore: qualityScore,
    evidenceRelevanceScore: relevanceScore,
    evidenceOverlapCount: best ? asNumber(best.overlapCount, 0) : 0,
    evidenceEligible: eligible,
    evidenceStrong: strong,
    evidenceGap: gap,
  };
}

function hasEvidenceSignal(text = "") {
  const value = asString(text);
  if (!value) return false;
  return EVIDENCE_SIGNAL_PATTERNS.some((pattern) => pattern.test(value));
}

function isNavigationNoise(text = "") {
  const value = asString(text).replace(/\s+/g, " ").trim();
  if (!value) return true;
  if (NAVIGATION_TEXT_PATTERNS.some((pattern) => pattern.test(value))) return true;
  const tokens = tokenizeLoose(value);
  if (!tokens.length) return true;
  const navTokens = new Set([
    "home",
    "product",
    "products",
    "customers",
    "resources",
    "pricing",
    "contact",
    "sales",
    "sign",
    "in",
    "view",
    "demo",
    "start",
    "free",
    "trial",
  ]);
  const navHitCount = tokens.filter((token) => navTokens.has(token)).length;
  const navDensity = tokens.length ? navHitCount / tokens.length : 0;
  return navHitCount >= 6 || navDensity >= 0.45;
}

function compactQuote(value = "", maxChars = 220) {
  const text = asString(value).replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 3)).replace(/\s+\S*$/, "").trim()}...`;
}

function snippetAroundSignal(text = "", patterns = []) {
  const source = asString(text).replace(/\s+/g, " ").trim();
  if (!source) return "";
  const signalPatterns = Array.isArray(patterns) && patterns.length ? patterns : EVIDENCE_SIGNAL_PATTERNS;
  for (const pattern of signalPatterns) {
    const match = source.match(pattern);
    if (!match || typeof match.index !== "number") continue;
    const start = Math.max(0, match.index - 70);
    const end = Math.min(source.length, match.index + 180);
    const snippet = compactQuote(source.slice(start, end), 220);
    if (!snippet || isNavigationNoise(snippet) || !hasEvidenceSignal(snippet)) continue;
    return snippet;
  }
  return "";
}

function scoreEvidenceSentence(sentence = "", preferredPatterns = []) {
  const text = asString(sentence);
  if (!text || isNavigationNoise(text)) return -1;
  let score = hasEvidenceSignal(text) ? 4 : 0;
  preferredPatterns.forEach((pattern) => {
    if (pattern.test(text)) score += 3;
  });
  if (/\$\s?\d{1,4}(?:,\d{3})*(?:\.\d{1,2})?/.test(text)) score += 2;
  if (/\b(includes?|included|per month|monthly|annually|usage|overage|top[- ]?up|burst|cap|alert)\b/i.test(text)) score += 2;
  const tokenCount = tokenizeLoose(text).length;
  if (tokenCount >= 10) score += 1;
  return score;
}

function pickEvidenceQuote(text = "", kind = "competitor") {
  const preferred =
    kind === "company"
      ? [/\b(pricing|usage|billing|overage|guardrail|cap|alert|sla|churn|support)\b/i]
      : [/\b(pricing|usage|billing|overage|metered|pay[- ]as[- ]you[- ]go|credit|token|burst|top[- ]?up)\b/i];
  const sentences = sentenceCandidates(text);
  if (sentences.length) {
    const ranked = sentences
      .map((sentence) => ({
        sentence,
        score: scoreEvidenceSentence(sentence, preferred),
      }))
      .filter((entry) => entry.score >= 4)
      .sort((left, right) => right.score - left.score);
    if (ranked.length) {
      return compactQuote(ranked[0].sentence, 220);
    }
  }
  return snippetAroundSignal(text, [...preferred, ...EVIDENCE_SIGNAL_PATTERNS]);
}

function requestHeadersForAttempt(attempt = 1) {
  const browserLikeUa =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
  if (attempt >= 2) {
    return {
      "User-Agent": browserLikeUa,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
      Connection: "keep-alive",
    };
  }
  return {
    "User-Agent": "KrafthausLiveCase/1.0 (+https://www.krafthaus.app)",
    Accept: "text/html,application/xhtml+xml",
  };
}

function isServerlessRuntime() {
  const vercel = asString(process.env.VERCEL);
  const vercelEnv = asString(process.env.VERCEL_ENV);
  const awsExecutionEnv = asString(process.env.AWS_EXECUTION_ENV).toLowerCase();
  const lambdaTaskRoot = asString(process.env.LAMBDA_TASK_ROOT);
  return vercel === "1" || Boolean(vercelEnv) || awsExecutionEnv.includes("aws_lambda") || Boolean(lambdaTaskRoot);
}

function resolveRenderPassMode() {
  const raw = asString(process.env.KRAFTHAUS_LIVE_CASE_RENDER_PASS, "auto").toLowerCase();
  if (["false", "0", "off", "no"].includes(raw)) return "off";
  if (["true", "1", "on", "yes"].includes(raw)) return "on";
  return "auto";
}

function renderPassState() {
  const mode = resolveRenderPassMode();
  if (mode === "off") {
    return {
      enabled: false,
      reason: "render_pass_disabled",
    };
  }
  if (mode === "auto" && isServerlessRuntime()) {
    return {
      enabled: false,
      reason: "render_pass_auto_disabled_serverless",
    };
  }
  return {
    enabled: true,
    reason: "",
  };
}

function chromiumExecutableInfo(chromium) {
  if (!chromium || typeof chromium.executablePath !== "function") {
    return {
      executablePath: "",
      executableExists: false,
    };
  }
  let executablePath = "";
  try {
    executablePath = asString(chromium.executablePath());
  } catch {
    executablePath = "";
  }
  return {
    executablePath,
    executableExists: executablePath ? fs.existsSync(executablePath) : false,
  };
}

function isMissingExecutableError(message = "") {
  const text = asString(message);
  if (!text) return false;
  return (
    text.includes("Executable doesn't exist") ||
    text.includes("browser executable missing") ||
    text.includes("Failed to launch")
  );
}

let cachedPlaywright = null;
let attemptedPlaywrightLoad = false;

function loadPlaywrightChromium() {
  if (attemptedPlaywrightLoad) return cachedPlaywright;
  attemptedPlaywrightLoad = true;
  try {
    // Lazy import to avoid hard dependency on runtime environments that omit browser binaries.
    const playwright = require("playwright");
    cachedPlaywright = playwright?.chromium || null;
  } catch {
    cachedPlaywright = null;
  }
  return cachedPlaywright;
}

async function fetchRenderedDomSnapshot(url, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const renderState = renderPassState();
  if (!renderState.enabled) {
    return {
      ok: false,
      attempted: false,
      error: renderState.reason,
      title: "",
      text: "",
      html: "",
    };
  }
  const chromium = loadPlaywrightChromium();
  if (!chromium) {
    return {
      ok: false,
      attempted: false,
      error: "playwright_unavailable",
      title: "",
      text: "",
      html: "",
    };
  }
  const executable = chromiumExecutableInfo(chromium);
  if (executable.executablePath && !executable.executableExists) {
    return {
      ok: false,
      attempted: false,
      error: "playwright_executable_missing",
      title: "",
      text: "",
      html: "",
    };
  }

  let browser = null;
  let context = null;
  let page = null;
  try {
    browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });
    context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      viewport: { width: 1366, height: 900 },
    });
    page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: Math.max(2500, asNumber(timeoutMs, DEFAULT_TIMEOUT_MS)) });
    await page.waitForTimeout(650);
    const title = asString(await page.title());
    const html = asString(await page.content()).slice(0, MAX_TEXT_LENGTH);
    const text = asString(
      await page.evaluate(() => {
        const body = document?.body;
        return body ? body.innerText || "" : "";
      })
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_TEXT_LENGTH);
    return {
      ok: Boolean(text),
      attempted: true,
      error: text ? "" : "render_empty_text",
      title,
      text,
      html,
    };
  } catch (error) {
    const errorMessage = asString(error?.message, "render_failed");
    return {
      ok: false,
      attempted: true,
      error: isMissingExecutableError(errorMessage) ? "playwright_executable_missing" : "render_failed",
      title: "",
      text: "",
      html: "",
    };
  } finally {
    try {
      if (page) await page.close();
    } catch {}
    try {
      if (context) await context.close();
    } catch {}
    try {
      if (browser) await browser.close();
    } catch {}
  }
}

async function fetchPageSnapshotAttempt(url, timeoutMs = DEFAULT_TIMEOUT_MS, attempt = 1) {
  const normalizedUrl = normalizeUrl(url);
  if (!normalizedUrl) {
    return {
      ok: false,
      url: "",
      status: 0,
      error: "invalid_url",
      title: "",
      html: "",
      text: "",
      signals: extractSignals(""),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(400, asNumber(timeoutMs, DEFAULT_TIMEOUT_MS)));
  try {
    const response = await fetch(normalizedUrl, {
      method: "GET",
      signal: controller.signal,
      headers: requestHeadersForAttempt(attempt),
      redirect: "follow",
    });
    const raw = await response.text();
    const html = String(raw || "").slice(0, MAX_TEXT_LENGTH);
    const text = stripHtml(html);
    const finalUrl = normalizeUrl(response.url || normalizedUrl) || normalizedUrl;
    const title = extractTitle(html);
    const soft404 = response.ok && isSoft404Page({ url: finalUrl, title, text });
    const fetchOk = response.ok && !soft404;
    const statusCode = soft404 ? 404 : response.status;
    return {
      ok: fetchOk,
      url: finalUrl,
      status: statusCode,
      error: fetchOk ? "" : soft404 ? "soft_404" : `http_${response.status}`,
      title,
      html,
      text,
      signals: extractSignals(text),
    };
  } catch (error) {
    const isAbort = error && error.name === "AbortError";
    return {
      ok: false,
      url: normalizedUrl,
      status: 0,
      error: isAbort ? "timeout" : asString(error?.message, "network_error"),
      title: "",
      html: "",
      text: "",
      signals: extractSignals(""),
    };
  } finally {
    clearTimeout(timer);
  }
}

function shouldRetryFetchResult(result, attempt, maxAttempts) {
  if (!result || attempt >= maxAttempts) return false;
  if (result.ok) return false;
  if (result.status === 0 || result.error === "timeout") return true;
  if (result.status === 403 || result.status === 408 || result.status === 425 || result.status === 429) return true;
  if (result.status >= 500) return true;
  return false;
}

async function fetchPageSnapshot(url, timeoutMs = DEFAULT_TIMEOUT_MS, maxAttempts = MAX_FETCH_ATTEMPTS) {
  const attempts = Math.max(1, asNumber(maxAttempts, MAX_FETCH_ATTEMPTS));
  let attempt = 1;
  let lastResult = null;
  while (attempt <= attempts) {
    const attemptTimeout = attempt === 1 ? timeoutMs : Math.max(timeoutMs, DEFAULT_TIMEOUT_MS + 1800);
    const result = await fetchPageSnapshotAttempt(url, attemptTimeout, attempt);
    lastResult = result;
    if (!shouldRetryFetchResult(result, attempt, attempts)) {
      return result;
    }
    attempt += 1;
  }
  return (
    lastResult || {
      ok: false,
      url: normalizeUrl(url),
      status: 0,
      error: "network_error",
      title: "",
      html: "",
      text: "",
      signals: extractSignals(""),
    }
  );
}

function addSignals(base, next) {
  return {
    usageMentions: asNumber(base.usageMentions) + asNumber(next.usageMentions),
    burstMentions: asNumber(base.burstMentions) + asNumber(next.burstMentions),
    trustMentions: asNumber(base.trustMentions) + asNumber(next.trustMentions),
    demandMentions: asNumber(base.demandMentions) + asNumber(next.demandMentions),
    pricePoints: [...(Array.isArray(base.pricePoints) ? base.pricePoints : []), ...(next.pricePoints || [])].slice(0, 12),
  };
}

function emptySignals() {
  return {
    usageMentions: 0,
    burstMentions: 0,
    trustMentions: 0,
    demandMentions: 0,
    pricePoints: [],
  };
}

function inferDecisionMarketLens({ decisionType = "", question = "", options = [], constraints = [] }) {
  const source = [decisionType, question, ...(Array.isArray(options) ? options : []), ...(Array.isArray(constraints) ? constraints : [])]
    .join(" ")
    .toLowerCase();
  if (
    /(usage_billing_policy|overage|burst|top[- ]?up|spend cap|billing|metered|pay[- ]as[- ]you[- ]go|usage alert|invoice|credit pack)/.test(
      source
    )
  ) {
    return "usage_billing_policy";
  }
  if (
    /(pricing_policy|pricing_packaging|pricing|price point|discount|subscription|annual|monthly|quarterly|billing cadence|plan|plans|tier|tiers|package|packaging|seat-based|per seat|per user|upgrade|downgrade|commitment|onboarding fee|migration fee|setup fee)/.test(
      source
    )
  ) {
    return "pricing_packaging";
  }
  if (/(support|ticket|help ?desk|service desk|sla|incident|policy infrastructure|policy ops|workflow)/.test(source)) {
    return "support_policy";
  }
  if (/(llm|model|inference|token|completion|embedding|prompt|api model|context window)/.test(source)) {
    return "api_model_pricing";
  }
  return "unknown";
}

function defaultCompetitorsForLens(lens = "unknown") {
  if (lens === "usage_billing_policy") return [...DEFAULT_USAGE_BILLING_COMPETITOR_URLS];
  if (lens === "support_policy") return [...DEFAULT_SUPPORT_POLICY_COMPETITOR_URLS];
  if (lens === "pricing_packaging") return [...DEFAULT_PRICING_PACKAGING_COMPETITOR_URLS];
  if (lens === "api_model_pricing") return [...DEFAULT_API_MODEL_COMPETITOR_URLS];
  return [];
}

function inferDefaultCompetitorUrls({ decisionType = "", question = "", options = [], constraints = [], companySegment = "unknown" }) {
  const marketLens = inferDecisionMarketLens({ decisionType, question, options, constraints });
  const lensDefaults = defaultCompetitorsForLens(marketLens);
  if (lensDefaults.length) return lensDefaults;
  if (companySegment === "support_policy") return [...DEFAULT_SUPPORT_POLICY_COMPETITOR_URLS];
  if (companySegment === "api_usage") return [...DEFAULT_API_MODEL_COMPETITOR_URLS];
  return [];
}

function defaultMarketSignalUrlsForLens(lens = "unknown") {
  if (lens === "usage_billing_policy") return [...DEFAULT_USAGE_BILLING_MARKET_SIGNAL_URLS];
  return [];
}

function fallbackOperatorBenchmarksForLens(lens = "unknown", segment = "unknown") {
  if (OPERATOR_BENCHMARK_FALLBACK_URLS[lens]) return [...OPERATOR_BENCHMARK_FALLBACK_URLS[lens]];
  if (segment === "support_policy") return [...OPERATOR_BENCHMARK_FALLBACK_URLS.support_policy];
  if (segment === "api_usage") return [...OPERATOR_BENCHMARK_FALLBACK_URLS.api_model_pricing];
  return [...OPERATOR_BENCHMARK_FALLBACK_URLS.pricing_packaging];
}

function isLikelyOperatorBenchmarkUrl(url = "") {
  const normalized = normalizeUrl(url);
  if (!normalized) return false;
  const host = hostOf(normalized);
  if (!host) return false;
  const path = (() => {
    try {
      return new URL(normalized).pathname.toLowerCase();
    } catch {
      return "";
    }
  })();
  const hostLower = host.toLowerCase();
  const isDocLikePath = /(\/docs?\/|\/doc\/|\/blog\/|\/guides?\/|\/guide\/|\/learn\/|\/resources?\/|\/help\/)/.test(path);
  const isDocLikeHost = /^docs\./.test(hostLower);
  const isProductPricingPath = /\b(pricing|plans?)\b/.test(path) || /api-gateway\/pricing/.test(path);
  return isProductPricingPath && !isDocLikePath && !isDocLikeHost;
}

function ensureOperatorBenchmarkCoverage(urls = [], { lens = "unknown", segment = "unknown", minCount = 1, companyHost = "" } = {}) {
  const deduped = dedupeUrls(urls, MAX_COMPETITORS).filter((url) => !companyHost || hostOf(url) !== companyHost);
  let operatorCount = deduped.filter((url) => isLikelyOperatorBenchmarkUrl(url)).length;
  if (operatorCount >= minCount) return deduped;
  const fallbacks = fallbackOperatorBenchmarksForLens(lens, segment);
  for (const fallbackUrl of fallbacks) {
    if (deduped.length >= MAX_COMPETITORS || operatorCount >= minCount) break;
    const normalized = normalizeUrl(fallbackUrl);
    if (!normalized) continue;
    if (companyHost && hostOf(normalized) === companyHost) continue;
    if (deduped.includes(normalized)) continue;
    deduped.push(normalized);
    if (isLikelyOperatorBenchmarkUrl(normalized)) operatorCount += 1;
  }
  return dedupeUrls(deduped, MAX_COMPETITORS);
}

function competitorEvidenceStats(pages = []) {
  const rows = Array.isArray(pages) ? pages.filter((page) => page && typeof page === "object") : [];
  const successful = rows.filter((page) => page.ok === true);
  const eligible = successful.filter((page) => page.evidenceEligible === true);
  const strong = eligible.filter((page) => page.evidenceStrong === true);
  const weakEligible = eligible.filter((page) => page.evidenceStrong !== true);
  return {
    successful,
    eligible,
    strong,
    weakEligible,
  };
}

function competitorPageStrengthScore(page = {}) {
  const quality = Math.round(asNumber(page.evidenceQualityScore, 0));
  const relevance = Math.round(asNumber(page.evidenceRelevanceScore, 0));
  const overlap = Math.round(asNumber(page.evidenceOverlapCount, 0));
  return (
    (page.ok === true ? 1000 : 0) +
    (page.evidenceEligible === true ? 450 : 0) +
    (page.evidenceStrong === true ? 650 : 0) +
    quality * 2 +
    relevance +
    overlap * 6
  );
}

function mergeCompetitorPages(currentPages = [], incomingPages = []) {
  const byUrl = new Map();
  [...(Array.isArray(currentPages) ? currentPages : []), ...(Array.isArray(incomingPages) ? incomingPages : [])].forEach((page) => {
    const url = normalizeUrl(page?.url);
    if (!url) return;
    const normalized = { ...page, url };
    const existing = byUrl.get(url);
    if (!existing || competitorPageStrengthScore(normalized) >= competitorPageStrengthScore(existing)) {
      byUrl.set(url, normalized);
    }
  });
  return [...byUrl.values()];
}

function competitorRotationPool({ lens = "unknown", segment = "unknown", companyHost = "", exclude = [] } = {}) {
  const candidates = [
    ...fallbackOperatorBenchmarksForLens(lens, segment),
    ...defaultCompetitorsForLens(lens),
    ...DEFAULT_USAGE_BILLING_COMPETITOR_URLS,
    ...DEFAULT_SUPPORT_POLICY_COMPETITOR_URLS,
    ...DEFAULT_API_MODEL_COMPETITOR_URLS,
  ];
  const excluded = new Set((Array.isArray(exclude) ? exclude : []).map((entry) => normalizeUrl(entry)).filter(Boolean));
  return dedupeUrls(candidates, MAX_COMPETITORS * 4).filter((url) => {
    if (!url) return false;
    if (excluded.has(url)) return false;
    if (companyHost && hostOf(url) === companyHost) return false;
    return true;
  });
}

async function fetchEvaluatedCompetitorPages(urls = [], { decisionTerms = [], timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const targets = dedupeUrls(urls, MAX_COMPETITORS * 2);
  if (!targets.length) return [];
  const rawPages = await Promise.all(
    targets.map((url) => fetchPageSnapshot(url, Math.max(timeoutMs, 4500), MAX_FETCH_ATTEMPTS + 1))
  );
  return Promise.all(
    rawPages.map((page) =>
      enrichPageEvidenceWithFallback(page, {
        kind: "competitor",
        decisionTerms,
        timeoutMs: Math.max(timeoutMs, 4500),
      })
    )
  );
}

async function improveCompetitorEvidencePages({
  pages = [],
  competitorTargets = [],
  lens = "unknown",
  segment = "unknown",
  companyHost = "",
  decisionTerms = [],
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  let workingPages = Array.isArray(pages) ? pages.slice() : [];
  let attemptedTargets = dedupeUrls(competitorTargets, MAX_COMPETITORS * 2);
  let retriedCount = 0;
  let rotatedCount = 0;

  const initial = competitorEvidenceStats(workingPages);
  const needsRecheck =
    initial.strong.length < MIN_ELIGIBLE_COMPETITOR_PEERS ||
    initial.weakEligible.length > 0;

  if (needsRecheck) {
    const retryUrls = dedupeUrls(
      [
        ...initial.weakEligible.map((page) => page.url),
        ...initial.successful.filter((page) => page.evidenceEligible !== true).map((page) => page.url),
      ],
      MAX_COMPETITORS
    );
    if (retryUrls.length) {
      const retriedPages = await fetchEvaluatedCompetitorPages(retryUrls, { decisionTerms, timeoutMs: Math.round(timeoutMs * 1.2) });
      retriedCount = retriedPages.length;
      workingPages = mergeCompetitorPages(workingPages, retriedPages);
      attemptedTargets = dedupeUrls([...attemptedTargets, ...retryUrls], MAX_COMPETITORS * 3);
    }
  }

  const afterRetry = competitorEvidenceStats(workingPages);
  const stillNeedsCoverage =
    afterRetry.strong.length < MIN_ELIGIBLE_COMPETITOR_PEERS ||
    afterRetry.weakEligible.length > 0;

  if (stillNeedsCoverage) {
    const pool = competitorRotationPool({
      lens,
      segment,
      companyHost,
      exclude: attemptedTargets,
    });
    const neededStrong = Math.max(0, MIN_ELIGIBLE_COMPETITOR_PEERS - afterRetry.strong.length);
    const rotationTargets = pool.slice(0, Math.min(Math.max(neededStrong + 2, 2), 4));
    if (rotationTargets.length) {
      const rotatedPages = await fetchEvaluatedCompetitorPages(rotationTargets, { decisionTerms, timeoutMs: Math.round(timeoutMs * 1.2) });
      rotatedCount = rotatedPages.length;
      workingPages = mergeCompetitorPages(workingPages, rotatedPages);
      attemptedTargets = dedupeUrls([...attemptedTargets, ...rotationTargets], MAX_COMPETITORS * 3);
    }
  }

  const finalStats = competitorEvidenceStats(workingPages);
  let filteredPages = workingPages.slice();
  if (finalStats.strong.length >= MIN_ELIGIBLE_COMPETITOR_PEERS) {
    filteredPages = filteredPages.filter((page) => !(page.ok === true && page.evidenceEligible === true && page.evidenceStrong !== true));
  }
  filteredPages.sort((left, right) => competitorPageStrengthScore(right) - competitorPageStrengthScore(left));
  const finalPages = filteredPages.slice(0, MAX_COMPETITORS);
  const finalQuality = competitorEvidenceStats(finalPages);

  return {
    pages: finalPages,
    attemptedTargets,
    diagnostics: {
      retriedCount,
      rotatedCount,
      strongBefore: initial.strong.length,
      strongAfter: finalQuality.strong.length,
      weakEligibleBefore: initial.weakEligible.length,
      weakEligibleAfter: finalQuality.weakEligible.length,
    },
  };
}

function countKeywordHits(text = "", patterns = []) {
  const source = asString(text).toLowerCase();
  if (!source) return 0;
  return (Array.isArray(patterns) ? patterns : []).reduce((total, pattern) => {
    const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    const matches = source.match(re);
    return total + (matches ? matches.length : 0);
  }, 0);
}

function inferCompanySegmentFromPages(companyPages = [], contextText = "", companyUrl = "") {
  const combined = `${contextText} ${(Array.isArray(companyPages) ? companyPages : [])
    .map((page) => asString(page?.title) + " " + asString(page?.text).slice(0, 2500))
    .join(" ")}`
    .toLowerCase();
  const host = hostOf(companyUrl);
  const pricingScore = countKeywordHits(combined, [
    /\bpricing\b/g,
    /\bdiscount\b/g,
    /\bsubscription(s)?\b/g,
    /\bannual\b/g,
    /\bmonthly\b/g,
    /\bquarterly\b/g,
    /\bplan(s)?\b/g,
    /\btier(s)?\b/g,
    /\bpackage(s|d)?\b/g,
    /\bcommitment(s)?\b/g,
    /\bfee(s)?\b/g,
    /\bmigration(s)?\b/g,
  ]);
  const supportScore = countKeywordHits(combined, [
    /\bsupport\b/g,
    /\bticket(s)?\b/g,
    /\bhelp ?desk\b/g,
    /\bservice desk\b/g,
    /\bcustomer support\b/g,
    /\bsla\b/g,
    /\bincident\b/g,
    /\bpolicy infrastructure\b/g,
    /\bpolicy ops\b/g,
    /\bworkflow\b/g,
  ]);
  const apiScore = countKeywordHits(combined, [
    /\bapi\b/g,
    /\btoken(s)?\b/g,
    /\binference\b/g,
    /\busage[- ]based\b/g,
    /\bmetered\b/g,
    /\boverage\b/g,
    /\bdeveloper(s)?\b/g,
  ]);

  if (/decide\.fyi/.test(host)) {
    return "support_policy";
  }
  if (supportScore >= 2 && supportScore >= apiScore && supportScore > pricingScore) {
    return "support_policy";
  }
  if (apiScore >= 2 && apiScore > supportScore) {
    return "api_usage";
  }
  return "unknown";
}

function looksLikeApiModelCompetitorSet(urls = []) {
  const normalized = dedupeUrls(urls, MAX_COMPETITORS);
  if (!normalized.length) return false;
  const defaultHosts = new Set(DEFAULT_API_MODEL_COMPETITOR_URLS.map((url) => hostOf(url)));
  return normalized.every((url) => defaultHosts.has(hostOf(url)));
}

function competitorSetForSegment(segment = "unknown", marketLens = "unknown") {
  if (marketLens === "usage_billing_policy") return [...DEFAULT_USAGE_BILLING_COMPETITOR_URLS];
  if (marketLens === "pricing_packaging") return [...DEFAULT_PRICING_PACKAGING_COMPETITOR_URLS];
  if (marketLens === "api_model_pricing") return [...DEFAULT_API_MODEL_COMPETITOR_URLS];
  if (segment === "support_policy") return [...DEFAULT_SUPPORT_POLICY_COMPETITOR_URLS];
  if (segment === "api_usage") return [...DEFAULT_API_MODEL_COMPETITOR_URLS];
  return [];
}

function countConstraintTrustHints(constraints = []) {
  return (Array.isArray(constraints) ? constraints : []).reduce((total, constraint) => {
    const text = asString(constraint).toLowerCase();
    if (!text) return total;
    return total + (/\b(cap|alert|no surprise|guardrail|sla|churn|trust)\b/.test(text) ? 1 : 0);
  }, 0);
}

function buildOptionAdjustment(optionSummary, rollup = {}) {
  const text = asString(optionSummary).toLowerCase();
  const usageBias = asNumber(rollup.usageBias, 0);
  const trustPressure = asNumber(rollup.trustPressure, 0);
  const isHybrid = /\bhybrid\b|\bopt[- ]?in\b|\bcap(?:ped|s)?\b|\bgrace\b/.test(text);
  const isOverage = /\boverage\b|\bautomatic\b|\bpay[- ]as[- ]you[- ]go\b|\bmetered\b/.test(text);
  const isBurst = /\bburst\b|\bpack\b|\btop[- ]?up\b|\bprepaid\b/.test(text);
  const mentionsGuardrail = /\bcap|alert|guardrail|limit\b/.test(text);

  let scoreDelta = 0;
  let confidenceDelta = 0;
  const reasons = [];

  if (isHybrid) {
    scoreDelta += 2;
    confidenceDelta += 2;
    reasons.push("hybrid guardrails map well to trust constraints");
  }
  if (isOverage) {
    if (usageBias >= 2) {
      scoreDelta += 2;
      reasons.push("competitor pricing pages show usage-based monetization prevalence");
    } else if (usageBias <= -1) {
      scoreDelta -= 1;
    }
    if (trustPressure >= 3 && !mentionsGuardrail) {
      scoreDelta -= 2;
      confidenceDelta -= 2;
      reasons.push("trust constraints penalize uncapped automatic overage paths");
    }
    if (mentionsGuardrail) {
      scoreDelta += 1;
      confidenceDelta += 1;
      reasons.push("option includes explicit guardrail language");
    }
  }
  if (isBurst) {
    if (usageBias <= -1) {
      scoreDelta += 2;
      reasons.push("market language favors prepaid burst mechanics");
    } else if (usageBias >= 3) {
      scoreDelta -= 1;
      reasons.push("market language leans toward usage-based charging");
    }
    if (trustPressure >= 2) {
      scoreDelta += 1;
      confidenceDelta += 1;
      reasons.push("burst pattern aligns with no-surprise billing constraints");
    }
  }

  scoreDelta = clamp(scoreDelta, -4, 4);
  confidenceDelta = clamp(confidenceDelta, -4, 4);
  const reason = reasons.slice(0, 2).join("; ");
  return {
    scoreDelta,
    confidenceDelta,
    reason,
  };
}

function toOptionKey(value = "") {
  return asString(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function buildCitationFromPage(page, kind, fetchedAtIso, hint = "") {
  if (!page || !page.ok || !page.url) return null;
  const signals = page.signals || emptySignals();
  const label = page.title || labelFromUrl(page.url);
  const normalizedKind = asString(kind).toLowerCase();
  const sourceCategory =
    normalizedKind === "competitor" ? "external_benchmark" : normalizedKind === "company" ? "market_signal" : "market_signal";
  const sourceType =
    normalizedKind === "competitor" ? "external_benchmark" : normalizedKind === "company" ? "company_site" : "market_signal";
  const reasoningLines = [];
  if (hint) reasoningLines.push(hint);
  const qualityScore = Math.round(asNumber(page.evidenceQualityScore, 0));
  const relevanceScore = Math.round(asNumber(page.evidenceRelevanceScore, 0));
  const evidencePasses = Array.isArray(page.evidencePasses) ? page.evidencePasses.map((entry) => asString(entry)).filter(Boolean) : [];
  const eligibilityLine = `Evidence quality ${qualityScore}/100, relevance ${relevanceScore}/100, eligible=${Boolean(
    page.evidenceEligible
  )}, strong=${Boolean(page.evidenceStrong)}.`;
  reasoningLines.push(eligibilityLine);
  if (evidencePasses.length) {
    reasoningLines.push(`Extraction passes: ${evidencePasses.slice(0, 3).join(", ")}.`);
  }
  if (asString(page.evidenceGap)) {
    reasoningLines.push(`Coverage gap: ${asString(page.evidenceGap)}.`);
  }
  if (signals.usageMentions || signals.burstMentions) {
    reasoningLines.push(
      `Detected pricing language (usage=${signals.usageMentions}, burst=${signals.burstMentions}, trust=${signals.trustMentions}).`
    );
  }
  if (signals.pricePoints && signals.pricePoints.length) {
    reasoningLines.push(`Observed public price points: ${signals.pricePoints.slice(0, 3).join(", ")}.`);
  }
  const sanitizeQuote = (value = "") => compactQuote(stripCssFragments(stripHtml(asString(value))), 220);
  let quote = sanitizeQuote(asString(page.evidenceQuote));
  if (!quote || isMarkupOrCssJunk(quote)) {
    quote = sanitizeQuote(pickEvidenceQuote(page.text || page.renderedText, kind));
  }
  if (!quote || isMarkupOrCssJunk(quote)) {
    quote = "";
  }
  if (isNavigationNoise(quote)) quote = "";
  return {
    name: `${kind}:${labelFromUrl(page.url)}`,
    title: label,
    url: page.url,
    fetchedAt: fetchedAtIso,
    fetchOk: page.ok === true,
    fetchStatus: asNumber(page.status, 0),
    fetchError: asString(page.error),
    sourceType,
    sourceCategory,
    quote,
    reasoningLines: reasoningLines.slice(0, 3),
  };
}

async function enrichPageEvidenceWithFallback(page, { kind = "competitor", decisionTerms = [], timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const base = page && typeof page === "object" ? page : {};
  if (!base.ok || !base.url) {
    return evaluatePageEvidence(base, { decisionTerms, kind });
  }

  let evaluated = evaluatePageEvidence(base, { decisionTerms, kind });
  const needsRenderFallback =
    (kind === "competitor" || kind === "market_signal") && (!evaluated.evidenceEligible || !evaluated.evidenceStrong);
  if (!needsRenderFallback) {
    return evaluated;
  }

  const rendered = await fetchRenderedDomSnapshot(base.url, timeoutMs);
  if (!rendered.ok) {
    const renderAttempted = rendered.attempted === true;
    return {
      ...evaluated,
      renderAttempted,
      renderOk: false,
      renderError: renderAttempted ? asString(rendered.error) : "",
    };
  }

  const mergedText = [asString(base.text), asString(rendered.text)].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  const mergedPage = {
    ...base,
    title: asString(base.title || rendered.title),
    html: asString(base.html || rendered.html),
    renderedText: asString(rendered.text),
    text: mergedText || asString(base.text),
    signals: extractSignals(mergedText || asString(base.text)),
    renderAttempted: true,
    renderOk: true,
    renderError: "",
  };
  evaluated = evaluatePageEvidence(mergedPage, { decisionTerms, kind });
  return evaluated;
}

function compactPageForOutput(page = {}) {
  const item = page && typeof page === "object" ? page : {};
  const signals = item.signals && typeof item.signals === "object" ? item.signals : emptySignals();
  return {
    ok: item.ok === true,
    url: asString(item.url),
    status: asNumber(item.status, 0),
    error: asString(item.error),
    title: asString(item.title),
    signals: {
      usageMentions: asNumber(signals.usageMentions, 0),
      burstMentions: asNumber(signals.burstMentions, 0),
      trustMentions: asNumber(signals.trustMentions, 0),
      demandMentions: asNumber(signals.demandMentions, 0),
      pricePoints: Array.isArray(signals.pricePoints) ? signals.pricePoints.slice(0, 8) : [],
    },
    evidenceQuote: compactQuote(asString(item.evidenceQuote), 220),
    evidencePasses: Array.isArray(item.evidencePasses) ? item.evidencePasses.map((entry) => asString(entry)).filter(Boolean).slice(0, 6) : [],
    evidenceQualityScore: Math.round(asNumber(item.evidenceQualityScore, 0)),
    evidenceRelevanceScore: Math.round(asNumber(item.evidenceRelevanceScore, 0)),
    evidenceOverlapCount: Math.round(asNumber(item.evidenceOverlapCount, 0)),
    evidenceEligible: item.evidenceEligible === true,
    evidenceStrong: item.evidenceStrong === true,
    evidenceGap: asString(item.evidenceGap),
    renderAttempted: item.renderAttempted === true,
    renderOk: item.renderOk === true,
    renderError: asString(item.renderError),
  };
}

async function collectLiveMarketEvidence(input = {}) {
  const fetchedAt = asString(input.generatedAt) || new Date().toISOString();
  const question = asString(input.question);
  const decisionType = asString(input.decisionType);
  const constraints = Array.isArray(input.constraints) ? input.constraints : [];
  const options = Array.isArray(input.options) ? input.options.map((entry) => asString(entry)).filter(Boolean).slice(0, 6) : [];
  const decisionTerms = buildDecisionContextTerms({
    decisionType,
    question,
    options,
    constraints,
  });
  const timeoutMs = asNumber(input.timeoutMs, DEFAULT_TIMEOUT_MS);
  const requestedCompanyUrl = normalizeUrl(input.companyUrl || input.company_url || "");
  const requestedCompetitors = dedupeUrls(input.competitorUrls || input.competitors || [], MAX_COMPETITORS);
  const requestedMarketSignalUrls = dedupeUrls(input.marketSignalUrls || input.market_signal_urls || [], MAX_COMPETITORS);

  const companyTargets = [];
  if (requestedCompanyUrl) {
    companyTargets.push(requestedCompanyUrl);
    const pricingUrl = inferPricingUrl(requestedCompanyUrl);
    if (pricingUrl && pricingUrl !== requestedCompanyUrl) {
      companyTargets.push(pricingUrl);
    }
  }
  const uniqueCompanyTargets = dedupeUrls(companyTargets, 2);
  const companyHost = requestedCompanyUrl ? hostOf(requestedCompanyUrl) : "";

  const shouldFetchCompany = uniqueCompanyTargets.length > 0;
  const rawCompanyPages = shouldFetchCompany
    ? await Promise.all(uniqueCompanyTargets.map((url) => fetchPageSnapshot(url, timeoutMs)))
    : [];
  const companyPages = rawCompanyPages.length
    ? await Promise.all(
        rawCompanyPages.map((page) =>
          enrichPageEvidenceWithFallback(page, {
            kind: "company",
            decisionTerms,
            timeoutMs,
          })
        )
      )
    : [];
  const companySegment = inferCompanySegmentFromPages(
    companyPages,
    [decisionType, question, ...options, ...constraints].join(" "),
    requestedCompanyUrl
  );
  const marketLens = inferDecisionMarketLens({ decisionType, question, options, constraints });

  const contextDefaultCompetitors = inferDefaultCompetitorUrls({
    decisionType,
    question,
    options,
    constraints,
    companySegment,
  });
  const segmentCompetitors = competitorSetForSegment(companySegment, marketLens);
  const useLensOverrides =
    requestedCompetitors.length > 0 &&
    marketLens !== "api_model_pricing" &&
    looksLikeApiModelCompetitorSet(requestedCompetitors);
  const overrideTargets = segmentCompetitors.length ? segmentCompetitors : contextDefaultCompetitors;
  const competitorCandidates = requestedCompetitors.length
    ? useLensOverrides
      ? overrideTargets
      : requestedCompetitors
    : segmentCompetitors.length
      ? segmentCompetitors
      : contextDefaultCompetitors;
  let competitorTargets = ensureOperatorBenchmarkCoverage(competitorCandidates, {
    lens: marketLens,
    segment: companySegment,
    minCount: 2,
    companyHost,
  });
  let competitorTargetsAttempted = competitorTargets.slice();
  const marketSignalCandidates = requestedMarketSignalUrls.length
    ? requestedMarketSignalUrls
    : defaultMarketSignalUrlsForLens(marketLens);
  let marketSignalTargets = ensureOperatorBenchmarkCoverage(marketSignalCandidates, {
    lens: marketLens,
    segment: companySegment,
    minCount: 1,
    companyHost,
  });
  const nonDuplicateMarketSignals = marketSignalTargets.filter((url) => !competitorTargets.includes(url));
  if (nonDuplicateMarketSignals.length) {
    marketSignalTargets = nonDuplicateMarketSignals;
  }

  const shouldFetch = companyPages.length > 0 || competitorTargets.length > 0 || marketSignalTargets.length > 0;
  if (!shouldFetch) {
    return {
      enabled: false,
      reason: "no_research_targets",
      companyUrl: "",
      companyPages: [],
      competitorPages: [],
      marketPages: [],
      rollup: {
        companySignals: emptySignals(),
        competitorSignals: emptySignals(),
        usageBias: 0,
        trustPressure: 0,
        signalDirection: "insufficient_data",
      },
      adjustments: [],
      citations: [],
      summaryLines: [],
      stats: {
        fetchedPages: 0,
        successfulPages: 0,
        competitorCount: 0,
        marketSignalCount: 0,
        successfulMarketSignalPages: 0,
        competitorEligiblePages: 0,
        competitorStrongPages: 0,
        competitorRequiredEligiblePeers: MIN_ELIGIBLE_COMPETITOR_PEERS,
      },
      researchPlan: {
        companySegment: "unknown",
        marketLens: "unknown",
        competitorStrategy: "none",
        competitorTargets: [],
        marketSignalTargets: [],
        minEligiblePeers: MIN_ELIGIBLE_COMPETITOR_PEERS,
      },
    };
  }

  const rawCompetitorPages = competitorTargets.length
    ? await Promise.all(competitorTargets.map((url) => fetchPageSnapshot(url, timeoutMs)))
    : [];
  let competitorPages = rawCompetitorPages.length
    ? await Promise.all(
        rawCompetitorPages.map((page) =>
          enrichPageEvidenceWithFallback(page, {
            kind: "competitor",
            decisionTerms,
            timeoutMs,
          })
        )
      )
    : [];
  const competitorImprovement = await improveCompetitorEvidencePages({
    pages: competitorPages,
    competitorTargets,
    lens: marketLens,
    segment: companySegment,
    companyHost,
    decisionTerms,
    timeoutMs,
  });
  if (Array.isArray(competitorImprovement?.pages) && competitorImprovement.pages.length) {
    competitorPages = competitorImprovement.pages;
  }
  if (Array.isArray(competitorImprovement?.attemptedTargets) && competitorImprovement.attemptedTargets.length) {
    competitorTargetsAttempted = dedupeUrls(competitorImprovement.attemptedTargets, MAX_COMPETITORS * 3);
  }
  const rawMarketPages = marketSignalTargets.length
    ? await Promise.all(marketSignalTargets.map((url) => fetchPageSnapshot(url, timeoutMs)))
    : [];
  const marketPages = rawMarketPages.length
    ? await Promise.all(
        rawMarketPages.map((page) =>
          enrichPageEvidenceWithFallback(page, {
            kind: "market_signal",
            decisionTerms,
            timeoutMs,
          })
        )
      )
    : [];

  const companySignals = companyPages.reduce((acc, page) => addSignals(acc, page.signals || emptySignals()), emptySignals());
  const competitorSignals = competitorPages.reduce((acc, page) => addSignals(acc, page.signals || emptySignals()), emptySignals());
  const marketSignals = marketPages.reduce((acc, page) => addSignals(acc, page.signals || emptySignals()), emptySignals());
  const successfulCompanyPages = companyPages.filter((page) => page.ok).length;
  const successfulCompetitorPages = competitorPages.filter((page) => page.ok).length;
  const successfulMarketPages = marketPages.filter((page) => page.ok).length;
  const eligibleCompetitorPages = competitorPages.filter((page) => page.ok && page.evidenceEligible === true);
  const strongCompetitorPages = eligibleCompetitorPages.filter((page) => page.evidenceStrong === true);
  const usageBias = asNumber(competitorSignals.usageMentions, 0) - asNumber(competitorSignals.burstMentions, 0);
  const trustPressure = asNumber(companySignals.trustMentions, 0) + countConstraintTrustHints(constraints);
  const signalDirection =
    successfulCompetitorPages === 0
      ? "insufficient_data"
      : usageBias >= 3
        ? "usage_based_dominant"
        : usageBias <= -2
          ? "burst_pack_dominant"
          : "mixed_signals";

  const adjustments = options.map((optionText) => {
    const adjustment = buildOptionAdjustment(optionText, { usageBias, trustPressure });
    return {
      optionKey: toOptionKey(optionText),
      optionText,
      scoreDelta: adjustment.scoreDelta,
      confidenceDelta: adjustment.confidenceDelta,
      reason: adjustment.reason,
    };
  });

  const citations = [];
  companyPages.forEach((page) => {
    const citation = buildCitationFromPage(
      page,
      "company",
      fetchedAt,
      "Company pricing/policy evidence mapped to the submitter decision context."
    );
    if (citation) citations.push(citation);
  });
  competitorPages.forEach((page) => {
    const citation = buildCitationFromPage(
      page,
      "competitor",
      fetchedAt,
      "Peer pricing-policy evidence used for option-level competitive differential analysis."
    );
    if (citation) citations.push(citation);
  });
  marketPages.forEach((page) => {
    const citation = buildCitationFromPage(
      page,
      "market_signal",
      fetchedAt,
      "External market signal used to calibrate demand and billing-behavior assumptions."
    );
    if (citation) citations.push(citation);
  });

  const fetchedPages = companyPages.length + competitorPages.length + marketPages.length;
  const successfulPages = successfulCompanyPages + successfulCompetitorPages + successfulMarketPages;
  const summaryLines = [];
  if (requestedCompanyUrl) {
    summaryLines.push(
      `Company source scan: ${companySignals.usageMentions} usage-pricing terms, ${companySignals.trustMentions} trust/guardrail terms (captured ${successfulCompanyPages}/${companyPages.length} pages).`
    );
  }
  summaryLines.push(
    `Competitor scan: usage=${competitorSignals.usageMentions}, burst=${competitorSignals.burstMentions}, trust=${competitorSignals.trustMentions} (captured ${successfulCompetitorPages}/${competitorTargets.length} pages).`
  );
  summaryLines.push(
    `Competitor evidence quality: eligible=${eligibleCompetitorPages.length}/${successfulCompetitorPages}, strong=${strongCompetitorPages.length}/${eligibleCompetitorPages.length}, required_eligible>=${MIN_ELIGIBLE_COMPETITOR_PEERS}.`
  );
  if (competitorImprovement?.diagnostics) {
    const diag = competitorImprovement.diagnostics;
    const retried = Math.round(asNumber(diag.retriedCount, 0));
    const rotated = Math.round(asNumber(diag.rotatedCount, 0));
    if (retried > 0 || rotated > 0) {
      summaryLines.push(
        `Competitor quality retry: retried=${retried}, rotated=${rotated}, strong_before=${Math.round(
          asNumber(diag.strongBefore, 0)
        )}, strong_after=${Math.round(asNumber(diag.strongAfter, 0))}.`
      );
    }
  }
  const operatorBenchmarks = competitorPages.filter(
    (page) => page.ok && isLikelyOperatorBenchmarkUrl(page.url)
  ).length;
  summaryLines.push(
    `Operator benchmark coverage: ${operatorBenchmarks}/${successfulCompetitorPages} competitor pages are live product pricing references.`
  );
  summaryLines.push(
    `Market signal scan: usage=${marketSignals.usageMentions}, burst=${marketSignals.burstMentions}, trust=${marketSignals.trustMentions} (captured ${successfulMarketPages}/${marketSignalTargets.length} pages).`
  );
  const competitorEvidenceGaps = competitorPages
    .filter((page) => page.ok && page.evidenceEligible !== true)
    .map((page) => `${labelFromUrl(page.url)}:${asString(page.evidenceGap || "insufficient_evidence")}`)
    .slice(0, 4);
  if (competitorEvidenceGaps.length) {
    summaryLines.push(`Competitor evidence gaps: ${competitorEvidenceGaps.join(", ")}.`);
  }
  const strategyLabel = useLensOverrides
    ? `requested peers overridden because they looked like generic model-pricing peers for lens=${marketLens || "unknown"}`
    : requestedCompetitors.length
      ? "operator-provided peer set"
      : segmentCompetitors.length
        ? `auto-selected peers for segment=${companySegment || "unknown"} and lens=${marketLens || "unknown"}`
        : `context-derived defaults for lens=${marketLens || "unknown"}`;
  summaryLines.push(
    `Competitor strategy: ${strategyLabel}.`
  );
  summaryLines.push(
    signalDirection === "usage_based_dominant"
      ? "Market language currently favors usage-based monetization; trust controls remain necessary."
      : signalDirection === "burst_pack_dominant"
        ? "Market language currently favors prepaid/burst framing with stronger predictability."
        : signalDirection === "insufficient_data"
          ? "Insufficient live market pages captured; fall back to constraints-first recommendation logic."
          : "Market language is mixed; emphasize guardrails and reversible rollout."
  );

  return {
    enabled: true,
    reason: "",
    companyUrl: requestedCompanyUrl,
    companyPages: companyPages.map((page) => compactPageForOutput(page)),
    competitorPages: competitorPages.map((page) => compactPageForOutput(page)),
    marketPages: marketPages.map((page) => compactPageForOutput(page)),
    rollup: {
      companySignals,
      competitorSignals,
      marketSignals,
      usageBias,
      trustPressure,
      signalDirection,
    },
    adjustments,
    citations,
    summaryLines,
    stats: {
      fetchedPages,
      successfulPages,
      competitorCount: competitorTargetsAttempted.length,
      marketSignalCount: marketSignalTargets.length,
      successfulMarketSignalPages: successfulMarketPages,
      competitorEligiblePages: eligibleCompetitorPages.length,
      competitorStrongPages: strongCompetitorPages.length,
      competitorRequiredEligiblePeers: MIN_ELIGIBLE_COMPETITOR_PEERS,
    },
    researchPlan: {
      companySegment,
      marketLens,
      competitorStrategy: useLensOverrides
        ? "lens_override_generic_model_pricing_peers"
        : requestedCompetitors.length
          ? "requested_peers"
          : segmentCompetitors.length
            ? `auto_${companySegment || "unknown"}_${marketLens || "unknown"}_peers`
            : contextDefaultCompetitors.length
              ? `context_default_${marketLens || "unknown"}`
              : "context_defaults",
      competitorTargets: competitorTargetsAttempted,
      marketSignalTargets,
      minEligiblePeers: MIN_ELIGIBLE_COMPETITOR_PEERS,
      competitorRetry: competitorImprovement?.diagnostics || null,
    },
  };
}

module.exports = {
  collectLiveMarketEvidence,
  inferCompanySegmentFromPages,
  inferDecisionMarketLens,
  inferDefaultCompetitorUrls,
  normalizeUrl,
  toOptionKey,
};
