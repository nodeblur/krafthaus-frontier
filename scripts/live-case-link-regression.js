#!/usr/bin/env node

const assert = require("node:assert/strict");

const { resolveLiveCasePdfLinks } = require("../lib/report-routes");

function assertPdfLinkResolution() {
  const publishedLinks = resolveLiveCasePdfLinks({
    snapshotId: "kh-published-001",
    live: true,
    reportMode: "memo",
    snapshot: {
      runtimeData: {
        pipeline: {
          publishStatus: "PUBLISHED",
        },
      },
    },
  });
  assert.equal(publishedLinks.latestPdfUrl, "/memo-pdf=kh-published-001");
  assert.equal(publishedLinks.latestMemoPdfUrl, "/memo-pdf=kh-published-001");
  assert.equal(publishedLinks.latestAuditPdfUrl, "/audit-pdf=kh-published-001");
  assert.equal(publishedLinks.latestPdfKind, "memo");
  assert.equal(publishedLinks.memoPublished, true);

  const dumpReadyLinks = resolveLiveCasePdfLinks({
    snapshotId: "kh-dump-001",
    live: true,
    reportMode: "memo",
    snapshot: {
      runtimeData: {
        pipeline: {
          publishStatus: "DUMP_READY",
        },
      },
    },
  });
  assert.equal(dumpReadyLinks.latestPdfUrl, "/audit-pdf=kh-dump-001");
  assert.equal(dumpReadyLinks.latestMemoPdfUrl, "");
  assert.equal(dumpReadyLinks.latestAuditPdfUrl, "/audit-pdf=kh-dump-001");
  assert.equal(dumpReadyLinks.latestPdfKind, "audit");
  assert.equal(dumpReadyLinks.memoPublished, false);

  const legacyAuditLinks = resolveLiveCasePdfLinks({
    snapshotId: "kh-legacy-001",
    live: true,
    reportMode: "audit",
    snapshot: {},
  });
  assert.equal(legacyAuditLinks.latestPdfUrl, "/audit-pdf=kh-legacy-001");
  assert.equal(legacyAuditLinks.latestMemoPdfUrl, "/memo-pdf=kh-legacy-001");
  assert.equal(legacyAuditLinks.latestAuditPdfUrl, "/audit-pdf=kh-legacy-001");
  assert.equal(legacyAuditLinks.latestPdfKind, "audit");
  assert.equal(legacyAuditLinks.memoPublished, true);
}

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

async function invokeSiteCaseWithDumpReadySnapshot() {
  const siteCasePath = require.resolve("../api/site-case");
  const liveCaseStoragePath = require.resolve("../lib/live-case-storage");
  const intakeStoragePath = require.resolve("../lib/pilot-intake/storage");

  require.cache[liveCaseStoragePath] = {
    id: liveCaseStoragePath,
    filename: liveCaseStoragePath,
    loaded: true,
    exports: {
      fetchLatestLiveCaseSnapshot: async () => ({
        ok: true,
        configured: true,
        found: true,
        snapshot: {
          snapshotId: "kh-dump-site-case",
          generatedAt: "2026-03-24T10:00:00.000Z",
          caseData: {
            title: "Dump-ready live case",
          },
          runtimeData: {
            pipeline: {
              publishStatus: "DUMP_READY",
            },
          },
          packetData: {},
          pdfPayload: {},
        },
      }),
    },
  };

  require.cache[intakeStoragePath] = {
    id: intakeStoragePath,
    filename: intakeStoragePath,
    loaded: true,
    exports: {
      fetchPilotIntakeStats: async () => ({
        ok: true,
        configured: false,
        count: 0,
        latestSubmittedAt: null,
        mode: "log-only",
      }),
    },
  };

  delete require.cache[siteCasePath];
  const handler = require(siteCasePath);
  const req = {
    method: "GET",
    query: {},
    headers: {},
  };
  const res = createResponse();
  await handler(req, res);
  const payload = JSON.parse(String(res.body || ""));
  assert.equal(payload.ok, true);
  assert.equal(payload.latestPdfUrl, "/audit-pdf=kh-dump-site-case");
  assert.equal(payload.latestMemoPdfUrl, "");
  assert.equal(payload.latestAuditPdfUrl, "/audit-pdf=kh-dump-site-case");
  assert.equal(payload.latestPdfKind, "audit");
  assert.equal(payload.memoPublished, false);
  assert.equal(payload.liveCase.publishStatus, "DUMP_READY");
  assert.equal(payload.liveCase.memoPublished, false);
}

async function invokeGenerateLiveCaseDumpOnly() {
  const handlerPath = require.resolve("../api/generate-live-case");
  const adminAuthPath = require.resolve("../lib/admin-auth");
  const generatorPath = require.resolve("../lib/live-case-generator");
  const storagePath = require.resolve("../lib/live-case-storage");
  const publishPath = require.resolve("../lib/live-case-publish");
  const decisionOutcomePath = require.resolve("../lib/decision-outcome-storage");

  require.cache[adminAuthPath] = {
    id: adminAuthPath,
    filename: adminAuthPath,
    loaded: true,
    exports: {
      authorizeAdminRequest: () => ({ ok: true }),
    },
  };

  require.cache[generatorPath] = {
    id: generatorPath,
    filename: generatorPath,
    loaded: true,
    exports: {
      generateLiveCaseSnapshot: async () => ({
        ok: true,
        diagnostics: {
          paidReady: false,
        },
        snapshot: {
          snapshotId: "kh-live-dump-only",
          packetData: {},
          pdfPayload: {
            intakeId: "kh-live-dump-only",
            company: "Krafthaus",
            owner: "Founder",
            decisionQuestion: "Should this stay audit only?",
            recommendedCall: "Hold memo publication.",
            confidence: "84%",
            expectedImpact: "Withheld pending contract",
          },
        },
      }),
    },
  };

  require.cache[storagePath] = {
    id: storagePath,
    filename: storagePath,
    loaded: true,
    exports: {
      insertLiveCaseSnapshot: async () => ({
        ok: true,
        snapshot: {
          snapshotId: "kh-live-dump-only",
          packetData: {
            pipeline: {
              publishStatus: "DUMP_READY",
            },
          },
          runtimeData: {
            pipeline: {
              publishStatus: "DUMP_READY",
            },
          },
          pdfPayload: {
            intakeId: "kh-live-dump-only",
          },
        },
      }),
      updateLiveCaseSnapshot: async () => ({ ok: false }),
    },
  };

  require.cache[publishPath] = {
    id: publishPath,
    filename: publishPath,
    loaded: true,
    exports: {
      buildCheckpointedArtifacts: () => ({
        checkpoint: {
          passed: true,
          failedCheckIds: [],
        },
        dumpHash: "dump-hash",
        executiveHash: "exec-hash",
        dumpPayload: {
          intakeId: "kh-live-dump-only",
        },
        executivePayload: {
          intakeId: "kh-live-dump-only",
        },
      }),
    },
  };

  require.cache[decisionOutcomePath] = {
    id: decisionOutcomePath,
    filename: decisionOutcomePath,
    loaded: true,
    exports: {
      upsertDecisionBrief: async () => ({
        ok: false,
        configured: false,
      }),
    },
  };

  delete require.cache[handlerPath];
  const handler = require(handlerPath);
  const req = {
    method: "GET",
    query: {
      dumpOnly: "1",
    },
    headers: {},
  };
  const res = createResponse();
  await handler(req, res);
  const payload = JSON.parse(String(res.body || ""));
  assert.equal(res.statusCode, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.latestPdfUrl, "/audit-pdf=kh-live-dump-only");
  assert.equal(payload.latestMemoPdfUrl, "");
  assert.equal(payload.latestAuditPdfUrl, "/audit-pdf=kh-live-dump-only");
  assert.equal(payload.latestPdfKind, "audit");
  assert.equal(payload.memoPublished, false);
  assert.equal(payload.diagnostics.publishStatus, "DUMP_READY");
}

async function main() {
  assertPdfLinkResolution();
  await invokeSiteCaseWithDumpReadySnapshot();
  await invokeGenerateLiveCaseDumpOnly();
  console.log("PASS live-case-links case=pdf-link-resolution");
  console.log("PASS live-case-links case=site-case-audit-only-when-memo-unpublished");
  console.log("PASS live-case-links case=generate-live-case-dump-only-audit-only");
}

main().catch((error) => {
  console.error(`FAIL live-case-links error=${error?.message || error}`);
  process.exit(1);
});
