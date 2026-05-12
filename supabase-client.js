(function initKrafthausSupabase(global) {
  function asString(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function normalizeUrl(value) {
    return asString(value).replace(/\/$/, "");
  }

  function createClient(options = {}) {
    const url = normalizeUrl(options.url);
    const anonKey = asString(options.anonKey);
    const configured = Boolean(url && anonKey && !url.includes("YOUR_PROJECT") && !anonKey.includes("YOUR_ANON_KEY"));

    function headers() {
      return {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      };
    }

    async function get(path) {
      const response = await fetch(`${url}/rest/v1/${path}`, {
        headers: headers(),
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      return response.json();
    }

    async function insert(table, payload) {
      const response = await fetch(`${url}/rest/v1/${table}`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      return response.json();
    }

    return {
      isConfigured: () => configured,
      headers,
      get,
      insert,
    };
  }

  global.KrafthausSupabase = {
    createClient,
  };
})(window);
