const { json, asString } = require("../lib/http");
const { fetchPilotIntakeQueue } = require("../lib/pilot-intake/storage");
const { authorizeAdminRequest } = require("../lib/admin-auth");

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

  const auth = authorizeAdminRequest(req);
  if (!auth.ok) {
    return json(res, auth.status, {
      ok: false,
      error: auth.error,
      code: auth.code,
    });
  }

  const limitRaw = asString(req?.query?.limit || "40");
  const limit = Number.parseInt(limitRaw, 10);
  const queue = await fetchPilotIntakeQueue({ limit });

  if (!queue.ok) {
    return json(res, queue.status || 502, {
      ok: false,
      error: queue.error || "Unable to load intake queue",
    });
  }

  return json(res, 200, {
    ok: true,
    mode: queue.mode,
    configured: queue.configured,
    count: Array.isArray(queue.items) ? queue.items.length : 0,
    items: queue.items || [],
  });
};

