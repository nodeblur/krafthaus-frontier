#!/usr/bin/env node

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

function routePath(urlPath) {
  if (urlPath === "/" || urlPath === "/workspace" || urlPath === "/dashboard" || urlPath === "/pilot") {
    return "/index.html";
  }
  return urlPath;
}

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const routedPath = routePath(decodeURIComponent(url.pathname));
    const filePath = path.resolve(root, routedPath.replace(/^\/+/, ""));
    if (!filePath.startsWith(root) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    res.writeHead(200, {
      "cache-control": "no-store",
      "content-type": mimeTypes[path.extname(filePath)] || "application/octet-stream",
    });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ server, origin: `http://127.0.0.1:${address.port}` });
    });
  });
}

function fakeClerkScript({ signedIn }) {
  return `
    window.Clerk = {
      loaded: false,
      user: ${signedIn ? `{
        id: "user_dashboard_regression",
        fullName: "Dashboard Regression",
        firstName: "Dashboard",
        primaryEmailAddress: { emailAddress: "dashboard-regression@krafthaus.app" },
        emailAddresses: [{ emailAddress: "dashboard-regression@krafthaus.app" }],
        publicMetadata: { krafthaus: { credits_remaining: 3 } }
      }` : "null"},
      session: ${signedIn ? `{
        lastActiveToken: { jwt: "test-clerk-token" },
        getToken: async () => "test-clerk-token"
      }` : "null"},
      load: async function (options) {
        window.__FAKE_CLERK_LOAD_OPTIONS__ = options || {};
        this.loaded = true;
      },
      addListener: function () {},
      mountSignIn: function (node) {
        node.innerHTML = '<div data-fake-clerk-signin>Mounted sign in</div>';
      },
      unmountSignIn: function (node) {
        if (node) node.innerHTML = "";
      },
      buildSignInUrl: function () {
        return "https://accounts.krafthaus.app/sign-in?test=1";
      }
    };
  `;
}

async function installRoutes(page, { signedIn = true, failScript = false } = {}) {
  await page.route("**/api/clerk-config", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        configured: true,
        publishableKey: "pk_test_ZG9tYWluLmNsZXJrLmFwcCQ",
        frontendApiUrl: "https://clerk.test",
        signInUrl: "https://accounts.krafthaus.app/sign-in",
      }),
    });
  });
  await page.route("https://clerk.test/npm/@clerk/clerk-js@5/dist/clerk.browser.js", async (route) => {
    if (failScript) {
      await route.abort();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: fakeClerkScript({ signedIn }),
    });
  });
  await page.route("**/api/dashboard-summary", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        credits_remaining: 3,
        decisions_this_month: 0,
        decisions: [],
        user: {
          clerk_user_id: "user_dashboard_regression",
          email: "dashboard-regression@krafthaus.app",
        },
      }),
    });
  });
  await page.route("**/api/track-event", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
  });
}

async function installProductionWorkspaceRoutes(page, { signedIn = false } = {}) {
  const syncRequests = [];
  const fulfillLocalFile = async (route, urlPath) => {
    const routedPath = routePath(decodeURIComponent(urlPath));
    const filePath = path.resolve(root, routedPath.replace(/^\/+/, ""));
    if (!filePath.startsWith(root) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      await route.fulfill({ status: 404, contentType: "text/plain; charset=utf-8", body: "not found" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: mimeTypes[path.extname(filePath)] || "application/octet-stream",
      body: fs.readFileSync(filePath),
    });
  };

  await page.route("https://www.krafthaus.app/api/clerk-config", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        configured: true,
        publishableKey: "pk_live_Y2xlcmsua3JhZnRoYXVzLmFwcCQ",
        frontendApiUrl: "https://clerk.krafthaus.app",
        signInUrl: "https://accounts.krafthaus.app/sign-in",
      }),
    });
  });
  await page.route("https://clerk.krafthaus.app/npm/@clerk/clerk-js@5/dist/clerk.browser.js", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: fakeClerkScript({ signedIn }),
    });
  });
  await page.route("https://clerk.krafthaus.app/v1/client/sync**", async (route) => {
    syncRequests.push(route.request().url());
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "unexpected sync redirect" }),
    });
  });
  await page.route("https://www.krafthaus.app/api/dashboard-summary", async (route) => {
    await route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "Unauthorized" }),
    });
  });
  await page.route("https://www.krafthaus.app/api/track-event", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
  });
  await page.route("https://www.krafthaus.app/**", async (route) => {
    const url = new URL(route.request().url());
    await fulfillLocalFile(route, url.pathname);
  });

  return { syncRequests };
}

async function assertNoForeverLoader(page) {
  const bodyText = await page.locator("body").innerText();
  assert.equal(
    bodyText.includes("Loading secure sign-in and current credits..."),
    false,
    "workspace should not leave the empty Clerk mount loading placeholder visible"
  );
}

async function run() {
  const { server, origin } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });
  try {
    {
      const page = await browser.newPage();
      await installRoutes(page, { signedIn: true });
      await page.goto(`${origin}/workspace`, { waitUntil: "networkidle" });
      await page.waitForFunction(() => document.body.dataset.dashboardReady === "1", null, { timeout: 7000 });
      const bodyText = await page.locator("body").innerText();
      assert.match(bodyText, /Signed in as Dashboard/);
      assert.match(bodyText, /CREDITS REMAINING\s+3/);
      await assertNoForeverLoader(page);
      await page.close();
    }

    {
      const page = await browser.newPage();
      await installRoutes(page, { signedIn: false, failScript: true });
      await page.goto(`${origin}/workspace`, { waitUntil: "networkidle" });
      await page.waitForSelector("[data-dashboard-signin-fallback]", { timeout: 7000 });
      const bodyText = await page.locator("body").innerText();
      assert.match(bodyText, /Continue sign in/);
      await assertNoForeverLoader(page);
      await page.close();
    }

    {
      const page = await browser.newPage();
      const { syncRequests } = await installProductionWorkspaceRoutes(page, { signedIn: false });
      await page.goto("https://www.krafthaus.app/workspace", { waitUntil: "networkidle" });
      await page.waitForSelector("[data-fake-clerk-signin]", { timeout: 7000 });
      const loadOptions = await page.evaluate(() => window.__FAKE_CLERK_LOAD_OPTIONS__ || {});
      assert.equal(loadOptions.isSatellite, undefined, "same-site Clerk subdomains must not initialize as satellite");
      assert.equal(loadOptions.domain, undefined, "same-site Clerk subdomains must not pass satellite domain");
      assert.deepEqual(syncRequests, [], "same-site workspace load must not redirect to Clerk client sync");
      await assertNoForeverLoader(page);
      await page.close();
    }

    console.log("PASS dashboard-auth-regression cases=signed-in-reconcile,clerk-fallback,same-site-no-sync");
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
