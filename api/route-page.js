const fs = require("fs");
const path = require("path");

const INDEX_HTML_PATH = path.join(__dirname, "..", "index.html");
const SITE_ORIGIN = "https://www.krafthaus.app";

const ROUTE_META = Object.freeze({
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
});

let cachedIndexHtml = "";

function asString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeRoute(value) {
  const raw = asString(value).split("?")[0].split("#")[0] || "/";
  const withLeadingSlash = raw.startsWith("/") ? raw : `/${raw}`;
  const withoutTrailingSlash = withLeadingSlash.replace(/\/+$/, "") || "/";
  if (withoutTrailingSlash === "/dashboard" || withoutTrailingSlash === "/pilot") return "/workspace";
  return ROUTE_META[withoutTrailingSlash] ? withoutTrailingSlash : "/";
}

function escapeHtml(value) {
  return asString(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function readIndexHtml() {
  if (!cachedIndexHtml) {
    cachedIndexHtml = fs.readFileSync(INDEX_HTML_PATH, "utf8");
  }
  return cachedIndexHtml;
}

function replaceMetaContent(html, selector, content) {
  const escaped = escapeHtml(content);
  const pattern = new RegExp(`(<meta\\\\s+${selector}\\\\s+content=)["'][^"']*["']`, "i");
  return html.replace(pattern, `$1"${escaped}"`);
}

function renderRouteHtml(route) {
  const normalizedRoute = normalizeRoute(route);
  const meta = ROUTE_META[normalizedRoute] || ROUTE_META["/"];
  const canonicalUrl = `${SITE_ORIGIN}${normalizedRoute === "/" ? "/" : normalizedRoute}`;
  let html = readIndexHtml();

  html = html.replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(meta.title)}</title>`);
  html = replaceMetaContent(html, 'name="description"', meta.description);
  html = replaceMetaContent(html, 'property="og:title"', meta.title);
  html = replaceMetaContent(html, 'property="og:description"', meta.description);
  html = replaceMetaContent(html, 'property="twitter:title"', meta.title);
  html = replaceMetaContent(html, 'property="twitter:description"', meta.description);
  html = replaceMetaContent(html, 'property="og:url"', canonicalUrl);
  html = html.replace(
    /<link\s+rel="canonical"\s+href="[^"]*"\s*\/>/i,
    `<link rel="canonical" href="${escapeHtml(canonicalUrl)}"/>`
  );

  return html;
}

module.exports = function routePageHandler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const route = normalizeRoute(req.query?.route || req.url || "/");
  const html = renderRouteHtml(route);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
  return res.status(200).send(req.method === "HEAD" ? "" : html);
};
