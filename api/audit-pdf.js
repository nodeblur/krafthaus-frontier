const { createPilotReportPdfHandler } = require("./pilot-report-pdf");

module.exports = createPilotReportPdfHandler({
  reportMode: "audit",
  includeAuditAppendix: true,
  includeDiligenceAppendix: true,
  forceMode: true,
  forceAppendixDefaults: true,
});
