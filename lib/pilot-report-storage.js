const { asString } = require("./http");

function getStorageConfig() {
  const url = asString(process.env.KRAFTHAUS_SUPABASE_URL || process.env.SUPABASE_URL);
  const serviceRoleKey = asString(
    process.env.KRAFTHAUS_SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  );
  const bucket = asString(process.env.KRAFTHAUS_REPORT_BUCKET || "pilot-reports");

  const hasAny = Boolean(url || serviceRoleKey || bucket);
  const configured = Boolean(url && serviceRoleKey && bucket);
  const partial = hasAny && !configured;

  return {
    url,
    serviceRoleKey,
    bucket,
    configured,
    partial,
  };
}

function fileSafe(value, fallback = "report") {
  const clean = asString(value, fallback).replace(/[^a-zA-Z0-9\-_\.]/g, "-");
  return clean || fallback;
}

function buildObjectPath(payload) {
  const timestamp = new Date().toISOString().slice(0, 10);
  const [year, month, day] = timestamp.split("-");
  const base = fileSafe(payload.fileName || "krafthaus-report.pdf", "krafthaus-report.pdf");
  return `krafthaus/${year}/${month}/${day}/${base}`;
}

async function uploadReportPdf(buffer, payload, options = {}) {
  const config = getStorageConfig();
  if (!config.configured) {
    return {
      ok: false,
      configured: false,
      partial: config.partial,
      error: "Storage not configured",
    };
  }

  const objectPath = asString(options.objectPath) || buildObjectPath(payload);
  const uploadUrl = `${config.url}/storage/v1/object/${config.bucket}/${objectPath}`;

  const uploadResponse = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      apikey: config.serviceRoleKey,
      Authorization: `Bearer ${config.serviceRoleKey}`,
      "Content-Type": "application/pdf",
      "x-upsert": "true",
      "Cache-Control": "private, max-age=0, no-store",
    },
    body: buffer,
  });

  if (!uploadResponse.ok) {
    const reason = await uploadResponse.text().catch(() => "upload failed");
    return {
      ok: false,
      configured: true,
      partial: false,
      error: `Upload failed (${uploadResponse.status}): ${reason}`,
    };
  }

  const expiresIn = Number.isFinite(Number(options.expiresIn)) ? Number(options.expiresIn) : 7 * 24 * 3600;
  const signUrl = `${config.url}/storage/v1/object/sign/${config.bucket}/${objectPath}`;

  const signResponse = await fetch(signUrl, {
    method: "POST",
    headers: {
      apikey: config.serviceRoleKey,
      Authorization: `Bearer ${config.serviceRoleKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ expiresIn }),
  });

  if (!signResponse.ok) {
    const reason = await signResponse.text().catch(() => "sign failed");
    return {
      ok: false,
      configured: true,
      partial: false,
      bucket: config.bucket,
      objectPath,
      error: `Sign URL failed (${signResponse.status}): ${reason}`,
    };
  }

  const signedPayload = await signResponse.json().catch(() => ({}));
  const signedPath = asString(signedPayload.signedURL || signedPayload.signedUrl);
  const signedUrl = signedPath ? `${config.url}/storage/v1${signedPath}` : "";

  return {
    ok: true,
    configured: true,
    partial: false,
    bucket: config.bucket,
    objectPath,
    signedUrl,
    expiresIn,
  };
}

module.exports = {
  getStorageConfig,
  uploadReportPdf,
};
