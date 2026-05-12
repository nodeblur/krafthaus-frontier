#!/usr/bin/env node

const fs = require("fs");
const http = require("http");
const path = require("path");
const { chromium } = require("playwright");

const REPO_ROOT = path.join(__dirname, "..");
const PROVIDED_URL = process.env.SOLANA_DEMO_URL || "";
const FORBIDDEN_TEXT = [
  "Open sample memo",
  "memo-pdf",
  "Resend",
  "pricing decision",
  "pay-as-you-go email",
  "Wallet idle. Packet ready for local review.",
];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function printPass(message) {
  console.log(`PASS: ${message}`);
}

function readContentType(filePath) {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".mjs") || filePath.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  if (filePath.endsWith(".png")) return "image/png";
  if (filePath.endsWith(".pdf")) return "application/pdf";
  return "application/octet-stream";
}

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const rawUrl = new URL(req.url || "/", "http://127.0.0.1");
    let pathname = decodeURIComponent(rawUrl.pathname);
    if (pathname === "/solana/demo" || pathname === "/demo" || pathname === "/solana") {
      pathname = "/solana/index.html";
    } else if (pathname.endsWith("/")) {
      pathname = `${pathname}index.html`;
    }

    const resolved = path.resolve(REPO_ROOT, pathname.replace(/^\/+/, ""));
    if (!resolved.startsWith(REPO_ROOT)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    res.writeHead(200, { "content-type": readContentType(resolved) });
    fs.createReadStream(resolved).pipe(res);
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        close: () => new Promise((done) => server.close(done)),
        url: `http://127.0.0.1:${address.port}/solana/demo`,
      });
    });
  });
}

async function count(page, selector) {
  return page.locator(selector).count();
}

async function readPacket(page) {
  return JSON.parse(await page.locator("#packet-output").innerText());
}

async function expectOne(page, label, locator) {
  const matches = await locator.count();
  assert(matches === 1, `${label} expected exactly one match, found ${matches}`);
  printPass(`${label} is present once`);
  return locator;
}

async function expectButton(page, name) {
  return expectOne(page, `button "${name}"`, page.getByRole("button", { name, exact: true }));
}

async function expectLink(page, label, selector, expectedHref) {
  const link = await expectOne(page, label, page.locator(selector));
  const href = await link.getAttribute("href");
  assert(href === expectedHref, `${label} expected href ${expectedHref}, got ${href}`);
  printPass(`${label} points to ${expectedHref}`);
  return link;
}

async function main() {
  let server = null;
  const targetUrl = PROVIDED_URL || (server = await startStaticServer()).url;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await page.goto(targetUrl, { waitUntil: "load", timeout: 20000 });
    assert((await page.title()) === "Solana Execution Gate | Krafthaus", "page title should match Solana demo");
    printPass("page title matches Solana demo");

    const visibleText = await page.locator("body").innerText();
    [
      "Solana execution gates for agents and DAOs.",
      "Gate a Solana treasury action",
      "Decision packet JSON",
      "A packet every executor can verify",
      "Optional devnet Memo anchor via Phantom",
    ].forEach((copy) => {
      assert(visibleText.includes(copy), `missing Solana demo copy: ${copy}`);
      printPass(`copy is on-story: ${copy}`);
    });

    FORBIDDEN_TEXT.forEach((copy) => {
      assert(!visibleText.includes(copy), `off-story Solana demo copy found: ${copy}`);
      printPass(`off-story copy absent: ${copy}`);
    });

    assert((await count(page, 'a[href*="memo-pdf"]')) === 0, "Solana demo must not link to memo PDF artifacts");
    assert((await count(page, 'a[href*="/pricing"]')) === 0, "Solana demo must not link to pricing routes");
    printPass("legacy memo/pricing links are absent");

    await expectLink(page, "header Krafthaus nav", 'header nav a[href="/"]', "/");
    await expectLink(page, "header Decide API nav", 'header nav a[href="https://www.decide.fyi/"]', "https://www.decide.fyi/");
    assert((await count(page, 'header nav a[href="/solana/demo"]')) === 0, "current-page Demo nav should not be present");
    printPass("redundant current-page Demo nav is absent");
    assert((await count(page, 'button[data-info-control="execution-risk"]')) === 1, "execution risk info control should be present");
    assert((await count(page, 'button[data-info-control="evidence-quality"]')) === 1, "evidence quality info control should be present");
    printPass("risk and evidence info controls are present");

    await (await expectButton(page, "Run gate")).click();
    await page.waitForFunction(() => window.scrollY > 300, null, { timeout: 5000 });
    assert(await page.locator("#demo-title").isVisible(), "Run gate should reveal live packet builder");
    assert(page.url() === targetUrl, "Run gate should not navigate away");
    printPass("Run gate keeps user on-page and reveals builder");

    await page.evaluate(() => window.scrollTo(0, 0));
    await (await expectButton(page, "View packet JSON")).click();
    await page.waitForFunction(() => window.scrollY > 500, null, { timeout: 5000 });
    assert(await page.locator("#packet-output").isVisible(), "View packet JSON should reveal packet output");
    assert(await page.locator("#packet-output").evaluate((node) => document.activeElement === node), "View packet JSON should focus packet output");
    assert(page.url() === targetUrl, "View packet JSON should not navigate away");
    printPass("View packet JSON keeps user on-page and reveals artifact");

    await (await expectButton(page, "Defer")).click();
    assert((await page.locator("#verdict-label").innerText()) === "DEFER", "Defer preset should render DEFER");
    assert((await readPacket(page)).decide_runtime.verdict === "DEFER", "Defer preset should update packet verdict");
    printPass("Defer preset updates visible and JSON verdict");

    await (await expectButton(page, "Block")).click();
    assert((await page.locator("#verdict-label").innerText()) === "BLOCK", "Block preset should render BLOCK");
    assert((await readPacket(page)).decide_runtime.verdict === "BLOCK", "Block preset should update packet verdict");
    printPass("Block preset updates visible and JSON verdict");

    await (await expectButton(page, "Approve")).click();
    assert((await page.locator("#verdict-label").innerText()) === "APPROVE", "Approve preset should render APPROVE");
    assert((await readPacket(page)).decide_runtime.verdict === "APPROVE", "Approve preset should update packet verdict");
    printPass("Approve preset updates visible and JSON verdict");

    const packetBeforeValidation = await page.locator("#packet-output").innerText();
    await page.locator("#proposal-name").fill("");
    await (await expectButton(page, "Run decision gate")).click();
    assert((await page.locator("#proposal-name").getAttribute("aria-invalid")) === "true", "empty action should mark action input invalid");
    assert((await page.locator("#proposal-name-feedback").innerText()).includes("Add the action"), "empty action should explain the required field");
    assert((await page.locator("#wallet-status").innerText()).includes("Packet not generated"), "empty action should stop packet generation");
    assert((await page.locator("#packet-output").innerText()) === packetBeforeValidation, "empty action should not reuse a stale default packet");
    printPass("empty action is blocked with visible field feedback");

    await page.locator("#proposal-name").fill("Release 12 SOL bug bounty after audit quorum");
    await page.locator("#dao-name").fill("");
    await (await expectButton(page, "Run decision gate")).click();
    assert((await page.locator("#dao-name").getAttribute("aria-invalid")) === "true", "empty owner should mark owner input invalid");
    assert((await page.locator("#dao-name-feedback").innerText()).includes("owner or DAO"), "empty owner should explain the required field");
    assert((await page.locator("#packet-output").innerText()) === packetBeforeValidation, "empty owner should not generate a new packet");
    printPass("empty owner is blocked with visible field feedback");

    await page.locator("#dao-name").fill("Helios DAO Treasury");
    await page.locator("#sol-amount").fill("");
    await (await expectButton(page, "Run decision gate")).click();
    assert((await page.locator("#sol-amount").getAttribute("aria-invalid")) === "true", "empty SOL amount should mark amount input invalid");
    assert((await page.locator("#sol-amount-feedback").innerText()).includes("SOL amount"), "empty SOL amount should explain the required field");
    assert((await page.locator("#packet-output").innerText()) === packetBeforeValidation, "empty SOL amount should not generate a new packet");
    printPass("empty SOL amount is blocked with visible field feedback");

    await page.locator("#sol-amount").fill("0");
    await (await expectButton(page, "Run decision gate")).click();
    assert((await page.locator("#sol-amount").getAttribute("aria-invalid")) === "true", "zero SOL amount should mark amount input invalid");
    assert((await page.locator("#sol-amount-feedback").innerText()).includes("greater than 0"), "zero SOL amount should explain the minimum");
    assert((await page.locator("#packet-output").innerText()) === packetBeforeValidation, "zero SOL amount should not generate a new packet");
    printPass("zero SOL amount is blocked with visible field feedback");

    await page.locator("#sol-amount").fill("48");
    await page.locator("#proposal-name").fill("Lunch");
    await (await expectButton(page, "Run decision gate")).click();
    assert((await page.locator("#proposal-name").getAttribute("aria-invalid")) === "true", "placeholder action should mark action input invalid");
    assert((await page.locator("#proposal-name-feedback").innerText()).includes("concrete execution action"), "placeholder action should explain concreteness");
    assert((await page.locator("#packet-output").innerText()) === packetBeforeValidation, "placeholder action should not generate a new packet");
    printPass("placeholder action is blocked with visible field feedback");

    await page.locator("#proposal-name").fill("Choose lunch menu for internal offsite");
    await (await expectButton(page, "Run decision gate")).click();
    assert((await page.locator("#proposal-name").getAttribute("aria-invalid")) === "false", "generic action should not be a hard validation error");
    assert((await page.locator("#proposal-name-feedback").innerText()).includes("looks generic"), "generic action should show a relevance warning");
    assert((await page.locator("#gate-form-status").innerText()).includes("Packet generated"), "generic action should produce a review warning");
    assert((await readPacket(page)).decision_request.action === "Choose lunch menu for internal offsite", "generic action should still generate the exact packet action");
    printPass("generic action generates with a visible relevance warning");

    const beforeHash = await page.locator("#hash-label").innerText();
    await page.locator("#proposal-name").fill("Release 12 SOL bug bounty after audit quorum");
    await (await expectButton(page, "Run decision gate")).click();
    const packetAfterCustomAction = await readPacket(page);
    const afterHash = await page.locator("#hash-label").innerText();
    assert(packetAfterCustomAction.decision_request.action === "Release 12 SOL bug bounty after audit quorum", "Run decision gate should use custom action text");
    assert(afterHash !== beforeHash, "Run decision gate should update packet hash after custom action");
    assert(await page.locator("#proposal-name-feedback").isHidden(), "Solana-flavored action should clear relevance warning");
    printPass("Run decision gate updates custom action and hash");

    await (await expectButton(page, "Reset")).click();
    const resetPacket = await readPacket(page);
    assert(resetPacket.decision_request.action.includes("Firedancer analytics contributor"), "Reset should restore Solana-flavored default action");
    assert(resetPacket.decide_runtime.verdict === "APPROVE", "Reset should restore APPROVE verdict");
    printPass("Reset restores default Solana demo packet");

    await (await expectButton(page, "Copy packet JSON")).click();
    await page.waitForFunction(
      () => {
        const status = document.querySelector("#wallet-status")?.textContent || "";
        return status.includes("Packet JSON copied") || status.includes("JSON artifact is selected");
      },
      null,
      { timeout: 5000 },
    );
    const copyStatus = await page.locator("#wallet-status").innerText();
    assert(
      copyStatus.includes("Packet JSON copied") || copyStatus.includes("JSON artifact is selected"),
      `Copy packet JSON should either copy or select fallback, got: ${copyStatus}`,
    );
    printPass("Copy packet JSON reports success or fallback");

    await (await expectButton(page, "Anchor on devnet")).click();
    await page.waitForFunction(
      () => /Phantom|devnet|wallet/i.test(document.querySelector("#wallet-status")?.textContent || ""),
      null,
      { timeout: 5000 },
    ).catch(() => {});
    const anchorStatus = await page.locator("#wallet-status").innerText();
    assert(/Phantom|devnet|wallet/i.test(anchorStatus), `Anchor on devnet should produce wallet/devnet status, got: ${anchorStatus}`);
    printPass("Anchor on devnet produces wallet/devnet status");

    const schemaLink = await expectLink(page, "packet schema link", 'a[href="/solana/packet-schema.json"]', "/solana/packet-schema.json");
    const schemaUrl = new URL(await schemaLink.getAttribute("href"), targetUrl).toString();
    const schemaResponse = await page.request.get(schemaUrl);
    assert(schemaResponse.ok(), `packet schema should load, got ${schemaResponse.status()}`);
    const schema = await schemaResponse.json();
    assert(schema.title === "Krafthaus Solana Execution Gate Packet", "packet schema title should match Solana primitive");
    assert(schema.properties && schema.properties.packet_hash_sha256, "packet schema should expose packet_hash_sha256");
    printPass("packet schema link loads Solana packet schema");

    if (PROVIDED_URL) {
      const staleMemoResponse = await fetch(new URL("/api/memo-pdf?live=1", targetUrl), {
        headers: { referer: targetUrl },
        redirect: "manual",
      });
      assert(
        staleMemoResponse.status === 307,
        `stale Solana memo click should redirect, got ${staleMemoResponse.status}`,
      );
      assert(
        staleMemoResponse.headers.get("location") === "/solana/demo#packet-title",
        `stale Solana memo click should redirect to packet artifact, got ${staleMemoResponse.headers.get("location")}`,
      );
      printPass("stale sample memo URL redirects to Solana packet artifact");
    }

    await expectLink(page, "footer Decide API link", 'footer a[href="https://www.decide.fyi/"]', "https://www.decide.fyi/");
    await expectLink(page, "footer Signalnio stack link", 'footer a[href="https://signalnio.com/stack"]', "https://signalnio.com/stack");

    console.log("Solana demo coherence regression passed.");
  } finally {
    await browser.close();
    if (server) await server.close();
  }
}

main().catch((error) => {
  console.error(`Solana demo coherence regression failed: ${error.message}`);
  process.exit(1);
});
