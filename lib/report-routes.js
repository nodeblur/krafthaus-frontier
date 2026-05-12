const { asString } = require("./http");

function normalizeKind(value = "") {
  return asString(value).toLowerCase() === "audit" ? "audit" : "memo";
}

function normalizeSnapshotId(value = "") {
  return asString(value).trim();
}

function appendQuery(basePath, params = []) {
  return params.length ? `${basePath}?${params.join("&")}` : basePath;
}

function buildPublicPdfPath(kind, { snapshotId = "", live = false } = {}) {
  const routeKind = normalizeKind(kind);
  const basePath = `/${routeKind}-pdf`;
  const normalizedSnapshotId = normalizeSnapshotId(snapshotId);
  if (normalizedSnapshotId) {
    return `${basePath}=${encodeURIComponent(normalizedSnapshotId)}`;
  }
  const params = [];
  if (live) params.push("live=1");
  return appendQuery(basePath, params);
}

function buildAbsolutePdfUrl(kind, { snapshotId = "", live = false, origin = "https://www.krafthaus.app" } = {}) {
  const cleanOrigin = asString(origin, "https://www.krafthaus.app").replace(/\/+$/g, "");
  return `${cleanOrigin}${buildPublicPdfPath(kind, { snapshotId, live })}`;
}

function buildMemoPdfPath(options = {}) {
  return buildPublicPdfPath("memo", options);
}

function buildAuditPdfPath(options = {}) {
  return buildPublicPdfPath("audit", options);
}

function extractSnapshotPublishStatus(snapshot = {}) {
  return asString(
    snapshot?.runtimeData?.pipeline?.publishStatus ||
      snapshot?.packetData?.pipeline?.publishStatus ||
      snapshot?.pdfPayload?.publishStatus
  ).toUpperCase();
}

function memoPublishedForSnapshot(snapshot = {}) {
  const publishStatus = extractSnapshotPublishStatus(snapshot);
  return !publishStatus || publishStatus === "PUBLISHED";
}

function resolveLiveCasePdfLinks({ snapshot = null, snapshotId = "", live = false, reportMode = "memo" } = {}) {
  const memoPdfUrl = buildMemoPdfPath({ snapshotId, live });
  const auditPdfUrl = buildAuditPdfPath({ snapshotId, live });
  const publishStatus = extractSnapshotPublishStatus(snapshot);
  const memoPublished = memoPublishedForSnapshot(snapshot);
  const latestPdfKind = normalizeKind(reportMode) === "audit" || !memoPublished ? "audit" : "memo";
  return {
    publishStatus,
    memoPublished,
    latestPdfKind,
    latestPdfUrl: latestPdfKind === "audit" ? auditPdfUrl : memoPdfUrl,
    latestMemoPdfUrl: memoPublished ? memoPdfUrl : "",
    latestAuditPdfUrl: auditPdfUrl,
  };
}

function buildAbsoluteMemoPdfUrl(options = {}) {
  return buildAbsolutePdfUrl("memo", options);
}

function buildAbsoluteAuditPdfUrl(options = {}) {
  return buildAbsolutePdfUrl("audit", options);
}

module.exports = {
  buildAuditPdfPath,
  buildAbsoluteAuditPdfUrl,
  buildAbsoluteMemoPdfUrl,
  buildMemoPdfPath,
  extractSnapshotPublishStatus,
  memoPublishedForSnapshot,
  resolveLiveCasePdfLinks,
};
