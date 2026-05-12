const { json, asString, parseJsonBody } = require("../lib/http");

const MAX_EVENT_LEN = 80;
const MAX_PATH_LEN = 200;
const MAX_META_LEN = 2000;

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const body = parseJsonBody(req, res);
  if (body == null) return;

  const eventName = asString(body.event).slice(0, MAX_EVENT_LEN) || "unknown";
  const path = asString(body.path).slice(0, MAX_PATH_LEN) || "/";
  const ts = asString(body.ts) || new Date().toISOString();
  const metaRaw = body.meta && typeof body.meta === "object" ? body.meta : {};
  const metaString = JSON.stringify(metaRaw).slice(0, MAX_META_LEN);

  console.log("[track-event]", JSON.stringify({ event: eventName, path, ts, meta: metaString }));
  return json(res, 200, { ok: true });
};
