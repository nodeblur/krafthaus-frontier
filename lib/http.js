function json(res, statusCode, payload, options = {}) {
  const { noStore = true } = options;
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (noStore) {
    res.setHeader("Cache-Control", "no-store");
  }
  res.end(JSON.stringify(payload));
}

function asString(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function hasEnv(name) {
  return Boolean(asString(process.env[name]));
}

function parseJsonBody(req, res, options = {}) {
  const { emptyValue = {}, invalidMessage = "Invalid JSON body", invalidStatusCode = 400 } = options;

  if (req.body == null || req.body === "") {
    return emptyValue;
  }

  if (typeof req.body === "object") {
    return req.body;
  }

  if (typeof req.body === "string") {
    try {
      return JSON.parse(req.body);
    } catch {
      json(res, invalidStatusCode, { ok: false, error: invalidMessage });
      return null;
    }
  }

  return emptyValue;
}

module.exports = {
  json,
  asString,
  hasEnv,
  parseJsonBody,
};
