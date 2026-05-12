const { asString } = require("./http");
const fs = require("fs");
const { buildPilotReportPdf, buildReportPayload } = require("./pilot-report-pdf");
const { buildPilotReportHtml } = require("./pilot-report-html");

function resolveRendererPreference(requestedRenderer) {
  const requested = asString(requestedRenderer).toLowerCase();
  if (requested) return requested;
  const envRenderer = asString(process.env.KRAFTHAUS_PDF_RENDERER).toLowerCase();
  return envRenderer || "auto";
}

function resolvePlaywrightTimeoutMs(options = {}) {
  const optionValue = Number(options.playwrightTimeoutMs);
  if (Number.isFinite(optionValue) && optionValue > 0) {
    return Math.round(optionValue);
  }
  const envValue = Number(asString(process.env.KRAFTHAUS_PDF_PLAYWRIGHT_TIMEOUT_MS));
  if (Number.isFinite(envValue) && envValue > 0) {
    return Math.round(envValue);
  }
  return 8000;
}

async function withTimeout(promise, timeoutMs, timeoutMessage) {
  let timeout = null;
  const timeoutPromise = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timeout);
  }
}

function loadPlaywright() {
  try {
    // eslint-disable-next-line global-require
    return require("playwright");
  } catch {
    try {
      // eslint-disable-next-line global-require
      return require("playwright-core");
    } catch {
      return null;
    }
  }
}

function getPlaywrightExecutableInfo(playwrightModule = loadPlaywright()) {
  if (!playwrightModule || !playwrightModule.chromium) {
    return {
      available: false,
      executablePath: "",
      executableExists: false,
    };
  }

  let executablePath = "";
  try {
    executablePath = asString(playwrightModule.chromium.executablePath?.());
  } catch {
    executablePath = "";
  }

  return {
    available: true,
    executablePath,
    executableExists: executablePath ? fs.existsSync(executablePath) : false,
  };
}

function isStrictPlaywrightMode(options = {}) {
  const explicit = asString(String(options.strictPlaywright || "")).toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(explicit)) return true;
  if (["0", "false", "no", "n", "off"].includes(explicit)) return false;

  const env = asString(process.env.KRAFTHAUS_PDF_RENDERER_STRICT).toLowerCase();
  return ["1", "true", "yes", "y", "on"].includes(env);
}

function countPdfPagesInBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return 0;
  const matches = buffer.toString("latin1").match(/\/Type\s*\/Page\b/g);
  return Array.isArray(matches) ? matches.length : 0;
}

async function renderWithPlaywright(payload, options = {}) {
  const playwright = loadPlaywright();
  if (!playwright || !playwright.chromium) {
    throw new Error("Playwright renderer unavailable (install playwright or playwright-core).");
  }

  const executable = getPlaywrightExecutableInfo(playwright);
  if (executable.executablePath && !executable.executableExists) {
    throw new Error(
      `Playwright browser executable missing at ${executable.executablePath}. Install browsers during build or use KRAFTHAUS_PDF_RENDERER=auto.`
    );
  }

  const timeoutMs = resolvePlaywrightTimeoutMs(options);
  const browser = await playwright.chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 1700 },
    });

    const html = buildPilotReportHtml(payload);
    await withTimeout(
      page.setContent(html, {
        waitUntil: "domcontentloaded",
      }),
      timeoutMs,
      `Playwright HTML render timed out after ${timeoutMs}ms.`
    );

    const pdfBuffer = await withTimeout(
      page.pdf({
        format: "A4",
        printBackground: true,
        margin: {
          top: "14mm",
          right: "12mm",
          bottom: "14mm",
          left: "12mm",
        },
        preferCSSPageSize: true,
      }),
      timeoutMs,
      `Playwright PDF render timed out after ${timeoutMs}ms.`
    );

    return Buffer.isBuffer(pdfBuffer) ? pdfBuffer : Buffer.from(pdfBuffer);
  } finally {
    await browser.close().catch(() => {});
  }
}

async function hydrateMemoAuditPageCount(payload, renderer, options = {}) {
  if (asString(payload?.reportMode).toLowerCase() !== "memo") return;
  if (Number.isFinite(payload?.__auditPageCount) && payload.__auditPageCount > 0) return;

  const auditPayload = buildReportPayload({
    ...payload,
    reportMode: "audit",
    includeAuditAppendix: true,
    includeDiligenceAppendix: true,
  });

  if (renderer === "playwright" || renderer === "auto") {
    try {
      const buffer = await renderWithPlaywright(auditPayload, options);
      const pageCount = countPdfPagesInBuffer(buffer);
      if (pageCount > 0) {
        payload.__auditPageCount = pageCount;
        return;
      }
    } catch {
      // Fall back to the lightweight renderer below if Playwright is unavailable.
    }
  }

  const fallback = buildPilotReportPdf(auditPayload);
  const fallbackPageCount = countPdfPagesInBuffer(fallback.buffer);
  if (fallbackPageCount > 0) {
    payload.__auditPageCount = fallbackPageCount;
  }
}

async function renderPilotReportPdf(payloadInput = {}, options = {}) {
  const payload = buildReportPayload(payloadInput);
  const renderer = resolveRendererPreference(options.renderer);
  const warnings = [];
  const strictPlaywright = isStrictPlaywrightMode(options);
  const reportMode = asString(payload.reportMode).toLowerCase();

  await hydrateMemoAuditPageCount(payload, renderer, options);

  const shouldTryPlaywright = (renderer === "playwright" || renderer === "auto") && reportMode === "audit";
  if (shouldTryPlaywright) {
    try {
      const buffer = await renderWithPlaywright(payload, options);
      return {
        buffer,
        payload,
        renderer: "playwright",
        warnings,
      };
    } catch (error) {
      if (renderer === "playwright" && strictPlaywright) {
        throw error;
      }
      warnings.push(error?.message || "Playwright render failed; using fallback renderer.");
      if (renderer === "playwright" && !strictPlaywright) {
        warnings.push("Renderer requested 'playwright', but fallback was used.");
      }
    }
  }

  const fallback = buildPilotReportPdf(payload);
  return {
    buffer: fallback.buffer,
    payload: fallback.payload,
    renderer: "lightweight",
    warnings,
  };
}

function getRendererReadiness() {
  const configured = resolveRendererPreference("");
  const executable = getPlaywrightExecutableInfo();
  const playwrightAvailable = executable.available;
  return {
    preferredRenderer: configured,
    playwrightAvailable,
    playwrightExecutablePath: executable.executablePath,
    playwrightExecutableExists: executable.executableExists,
  };
}

module.exports = {
  renderPilotReportPdf,
  getRendererReadiness,
};
