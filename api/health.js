const { json } = require("../lib/http");

module.exports = async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const commit = (process.env.VERCEL_GIT_COMMIT_SHA || "").slice(0, 7);
  const payload = {
    ok: true,
    status: "healthy",
    service: "krafthaus",
    now: new Date().toISOString(),
    uptime_sec: Math.floor(process.uptime()),
  };

  if (commit) {
    payload.commit = commit;
  }

  if (req.method === "HEAD") {
    res.statusCode = 200;
    res.setHeader("Cache-Control", "no-store");
    return res.end();
  }

  return json(res, 200, payload);
};
