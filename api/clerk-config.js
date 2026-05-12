const { json } = require("../lib/http");
const { resolveClerkRuntimeConfig } = require("../lib/clerk-config");

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "GET, OPTIONS");
    res.statusCode = 204;
    return res.end();
  }

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const config = resolveClerkRuntimeConfig(process.env);

  return json(res, 200, {
    ok: true,
    configured: Boolean(config.publishableKey && config.signInUrl),
    publishableKey: config.publishableKey || "",
    signInUrl: config.signInUrl || "",
    frontendApiUrl: config.frontendApiUrl || "",
  });
};
