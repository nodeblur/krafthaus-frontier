const { createPilotReportPdfHandler } = require("./pilot-report-pdf");

const memoHandler = createPilotReportPdfHandler({
  reportMode: "memo",
  includeAuditAppendix: false,
  includeDiligenceAppendix: false,
  forceMode: true,
  forceAppendixDefaults: true,
});

function readHeader(req, name) {
  if (!req || !req.headers) return "";
  return String(req.headers[name] || req.headers[String(name).toLowerCase()] || "");
}

function isSolanaDemoReferer(value = "") {
  if (!value) return false;
  try {
    const url = new URL(value);
    return ["/solana/demo", "/solana", "/demo"].includes(url.pathname);
  } catch {
    return false;
  }
}

function redirectStaleSolanaMemoClick(req, res) {
  if (req.method !== "GET") return false;
  if (!isSolanaDemoReferer(readHeader(req, "referer"))) return false;

  res.statusCode = 307;
  res.setHeader("Location", "/solana/demo#packet-title");
  res.setHeader("Cache-Control", "no-store");
  res.end();
  return true;
}

module.exports = async function handler(req, res) {
  if (redirectStaleSolanaMemoClick(req, res)) return;
  return memoHandler(req, res);
};

module.exports._private = {
  isSolanaDemoReferer,
  redirectStaleSolanaMemoClick,
};
