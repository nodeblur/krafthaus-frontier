#!/usr/bin/env node

const assert = require("node:assert/strict");

const legacyApiPath = require.resolve("../api/pilot-report-pdf");
const memoApiPath = require.resolve("../api/memo-pdf");
const auditApiPath = require.resolve("../api/audit-pdf");
const renderPath = require.resolve("../lib/pilot-report-render");
const storagePath = require.resolve("../lib/live-case-storage");

const baseSnapshotPayload = {
  intakeId: "kh-live-unique",
  company: "Acme Billing Co",
  owner: "Revenue ops lead",
  decisionQuestion: "Unique snapshot decision question?",
  recommendedCall: "Ship snapshot-backed recommendation.",
  confidence: "83%",
  expectedImpact: "+$9,000 MRR",
  riskChecks: "All snapshot checks passed",
  reportMode: "audit",
  includeAuditAppendix: true,
  includeDiligenceAppendix: true,
  options: [
    {
      id: "option_a",
      label: "A",
      summary: "Snapshot option A",
      expectedImpact: "+$9,000",
      confidence: "83%",
      risk: "Low",
    },
    {
      id: "option_b",
      label: "B",
      summary: "Snapshot option B",
      expectedImpact: "+$5,000",
      confidence: "70%",
      risk: "Medium",
    },
  ],
  generatedAt: "2026-03-07T20:00:00.000Z",
  requestId: "req_snapshot_unique_001",
};

let capturedPayload = null;

require.cache[renderPath] = {
  id: renderPath,
  filename: renderPath,
  loaded: true,
  exports: {
    renderPilotReportPdf: async (payload) => {
      capturedPayload = payload;
      return {
        buffer: Buffer.from("%PDF-1.4\n%mock\n"),
        payload: {
          fileName: "mock-report.pdf",
          reportMode: payload.reportMode || "memo",
          qualityGates: null,
          intakeId: payload.intakeId || "mock",
          company: payload.company || "mock",
          generatedAt: payload.generatedAt || new Date().toISOString(),
        },
        renderer: "mock",
        warnings: [],
      };
    },
  },
};

require.cache[storagePath] = {
  id: storagePath,
  filename: storagePath,
  loaded: true,
  exports: {
    fetchLatestLiveCaseSnapshot: async () => ({
      ok: true,
      configured: true,
      found: true,
      snapshot: {
        snapshotId: "lcs_latest_mock",
        pdfPayload: { ...baseSnapshotPayload },
      },
    }),
    fetchLiveCaseSnapshotById: async (snapshotId) => ({
      ok: true,
      configured: true,
      found: true,
      snapshot: {
        snapshotId,
        pdfPayload: { ...baseSnapshotPayload },
      },
    }),
  },
};

delete require.cache[legacyApiPath];
delete require.cache[memoApiPath];
delete require.cache[auditApiPath];
const legacyHandler = require(legacyApiPath);
const memoHandler = require(memoApiPath);
const auditHandler = require(auditApiPath);

function createResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: Buffer.alloc(0),
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = String(value);
    },
    end(chunk) {
      this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk || ""));
      return this.body;
    },
  };
}

async function invoke(handler, query) {
  capturedPayload = null;
  const req = {
    method: "GET",
    query: query || {},
    headers: {},
  };
  const res = createResponse();
  await handler(req, res);
  assert.ok(capturedPayload && typeof capturedPayload === "object", "render payload should be captured");
  return { payload: capturedPayload, res };
}

async function invokeWithHeaders(handler, query, headers) {
  capturedPayload = null;
  const req = {
    method: "GET",
    query: query || {},
    headers: headers || {},
  };
  const res = createResponse();
  await handler(req, res);
  return { payload: capturedPayload, res };
}

async function main() {
  const case1 = await invoke(legacyHandler, {
    live: "1",
    snapshotId: "lcs_case_one",
    reportMode: "memo",
  });
  assert.equal(case1.payload.company, baseSnapshotPayload.company, "snapshot company should be preserved");
  assert.equal(
    case1.payload.decisionQuestion,
    baseSnapshotPayload.decisionQuestion,
    "snapshot question should not be replaced by defaults"
  );
  assert.equal(case1.payload.requestId, baseSnapshotPayload.requestId, "snapshot requestId should be preserved");
  assert.equal(
    Boolean(case1.payload.includeAuditAppendix),
    false,
    "memo mode should clear inherited audit appendix defaults"
  );
  assert.equal(
    Boolean(case1.payload.includeDiligenceAppendix),
    false,
    "memo mode should clear inherited diligence appendix defaults"
  );

  const case2 = await invoke(legacyHandler, {
    live: "1",
    snapshotId: "lcs_case_two",
    reportMode: "memo",
    company: "Override Billing Co",
  });
  assert.equal(case2.payload.company, "Override Billing Co", "explicit non-empty query override should win");
  assert.equal(
    case2.payload.decisionQuestion,
    baseSnapshotPayload.decisionQuestion,
    "other snapshot fields should remain intact"
  );

  const case3 = await invoke(legacyHandler, {
    live: "1",
    snapshotId: "lcs_case_three",
    reportMode: "memo",
    decisionQuestion: "",
  });
  assert.equal(
    case3.payload.decisionQuestion,
    baseSnapshotPayload.decisionQuestion,
    "empty query value should not wipe snapshot field"
  );

  const case4 = await invoke(legacyHandler, {
    live: "1",
    snapshotId: "lcs_case_four",
    reportMode: "audit",
  });
  assert.equal(
    Boolean(case4.payload.includeAuditAppendix),
    false,
    "legacy audit report mode should remain appendix-off unless explicitly requested"
  );
  assert.equal(
    Boolean(case4.payload.includeDiligenceAppendix),
    false,
    "legacy audit report mode should keep diligence appendix off unless explicitly requested"
  );

  const case5 = await invoke(legacyHandler, {
    live: "1",
    snapshotId: "lcs_case_five",
    reportMode: "audit",
    includeAuditAppendix: "1",
    includeDiligenceAppendix: "1",
  });
  assert.equal(
    Boolean(case5.payload.includeAuditAppendix),
    true,
    "legacy appendix content should enable only when explicitly requested"
  );
  assert.equal(
    Boolean(case5.payload.includeDiligenceAppendix),
    true,
    "legacy diligence appendix should enable only when explicitly requested"
  );

  const case6 = await invoke(memoHandler, {
    live: "1",
    snapshotId: "lcs_case_six",
    reportMode: "audit",
    includeAuditAppendix: "1",
    includeDiligenceAppendix: "1",
  });
  assert.equal(case6.payload.reportMode, "memo", "memo route should force memo mode");
  assert.equal(Boolean(case6.payload.includeAuditAppendix), false, "memo route should force audit appendix off");
  assert.equal(Boolean(case6.payload.includeDiligenceAppendix), false, "memo route should force diligence appendix off");

  const case7 = await invoke(auditHandler, {
    live: "1",
    snapshotId: "lcs_case_seven",
  });
  assert.equal(case7.payload.reportMode, "audit", "audit route should force audit mode");
  assert.equal(Boolean(case7.payload.includeAuditAppendix), true, "audit route should force audit appendix on");
  assert.equal(Boolean(case7.payload.includeDiligenceAppendix), true, "audit route should force diligence appendix on");

  const case8 = await invokeWithHeaders(
    memoHandler,
    { live: "1" },
    { referer: "https://www.krafthaus.app/solana/demo" }
  );
  assert.equal(case8.res.statusCode, 307, "stale Solana memo click should redirect");
  assert.equal(
    case8.res.headers.location,
    "/solana/demo#packet-title",
    "stale Solana memo click should redirect to packet artifact"
  );
  assert.equal(case8.payload, null, "stale Solana memo click should not render legacy memo PDF");

  console.log("PASS pilot-report-endpoint case=snapshot-fields-preserved");
  console.log("PASS pilot-report-endpoint case=explicit-overrides");
  console.log("PASS pilot-report-endpoint case=empty-query-no-clobber");
  console.log("PASS pilot-report-endpoint case=legacy-report-mode-clears-inherited-appendices");
  console.log("PASS pilot-report-endpoint case=route-forced-memo-and-audit-defaults");
  console.log("PASS pilot-report-endpoint case=stale-solana-memo-click-redirect");
}

main().catch((error) => {
  console.error(`FAIL pilot-report-endpoint error=${error?.message || error}`);
  process.exit(1);
});
