#!/usr/bin/env node

const { getLiveCaseStorageConfig } = require("../lib/live-case-storage");

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function withEnv(overrides, fn) {
  const keys = Object.keys(overrides);
  const backup = {};
  for (const key of keys) {
    backup[key] = process.env[key];
    const value = overrides[key];
    if (value == null) {
      delete process.env[key];
    } else {
      process.env[key] = String(value);
    }
  }

  try {
    return fn();
  } finally {
    for (const key of keys) {
      if (backup[key] == null) {
        delete process.env[key];
      } else {
        process.env[key] = backup[key];
      }
    }
  }
}

function runCase(name, overrides, check) {
  withEnv(overrides, () => {
    const config = getLiveCaseStorageConfig();
    check(config);
  });
  console.log(`PASS live-case-storage case=${name}`);
}

function main() {
  const base = {
    KRAFTHAUS_SUPABASE_URL: "https://example.supabase.co",
    KRAFTHAUS_SUPABASE_SERVICE_ROLE_KEY: "srk",
    KRAFTHAUS_LIVE_CASE_TABLE: null,
  };

  runCase("default-table", base, (config) => {
    assert(config.configured === true, "expected configured=true");
    assert(config.table === "live_case_snapshots", "expected default table");
    assert(config.tableValid === true, "expected default table to be valid");
  });

  runCase(
    "strip-quoted-url-and-key",
    {
      ...base,
      KRAFTHAUS_SUPABASE_URL: "'https://example.supabase.co/'",
      KRAFTHAUS_SUPABASE_SERVICE_ROLE_KEY: "\"srk\"",
    },
    (config) => {
      assert(config.supabaseUrl === "https://example.supabase.co", "expected normalized Supabase URL");
      assert(config.serviceRoleKey === "srk", "expected normalized service key");
    }
  );

  runCase(
    "schema-qualified-table",
    {
      ...base,
      KRAFTHAUS_LIVE_CASE_TABLE: "public.live_case_snapshots",
    },
    (config) => {
      assert(config.table === "live_case_snapshots", "expected schema-qualified table to normalize");
      assert(config.tableValid === true, "expected schema-qualified table to be valid");
    }
  );

  runCase(
    "quoted-schema-qualified-table",
    {
      ...base,
      KRAFTHAUS_LIVE_CASE_TABLE: "\"public\".\"live_case_snapshots\"",
    },
    (config) => {
      assert(config.table === "live_case_snapshots", "expected quoted schema-qualified table to normalize");
      assert(config.tableValid === true, "expected quoted schema-qualified table to be valid");
    }
  );

  runCase(
    "invalid-table-no-fallback",
    {
      ...base,
      KRAFTHAUS_LIVE_CASE_TABLE: "public.live-case-snapshots",
    },
    (config) => {
      assert(config.tableValid === false, "expected invalid table to be rejected");
      assert(config.table !== "live_case_snapshots", "expected no silent fallback for invalid explicit table");
    }
  );
}

try {
  main();
} catch (error) {
  console.error("FAIL live-case-storage regression", error?.message || error);
  process.exit(1);
}
