const { asString } = require("./http");

const DELIVERY_WINDOW_MS = 60 * 60 * 1000;

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function parseTimestamp(value) {
  const date = new Date(asString(value));
  const time = date.getTime();
  return Number.isFinite(time) ? time : 0;
}

function getExecutionStartedMs(item = {}) {
  return (
    parseTimestamp(item.execution_started_at || item.executionStartedAt || item.startedAt) ||
    parseTimestamp(item.packet_last_compiled_at || item.packetLastCompiledAt) ||
    parseTimestamp(item.last_update_at || item.lastUpdateAt) ||
    parseTimestamp(item.packet_confirmed_at || item.packetConfirmedAt) ||
    0
  );
}

function getDeliveryEtaMs(item = {}) {
  const startedMs = getExecutionStartedMs(item);
  if (!startedMs) return 0;
  return startedMs + DELIVERY_WINDOW_MS;
}

function getDeliveryEtaIso(item = {}) {
  const etaMs = getDeliveryEtaMs(item);
  return etaMs ? new Date(etaMs).toISOString() : "";
}

function getRemainingDeliveryMs(item = {}, nowMs = Date.now()) {
  const etaMs = getDeliveryEtaMs(item);
  if (!etaMs) return 0;
  return etaMs - nowMs;
}

function isDeliveredItem(item = {}) {
  const lifecycle = asString(item.lifecycle_status || item.lifecycleStatus).toLowerCase();
  const packetStage = asString(item.packet_stage || item.packetStage).toLowerCase();
  return Boolean(
    lifecycle === "delivered" ||
      lifecycle === "closed" ||
      asString(item.delivered_at || item.deliveredAt) ||
      asString(item.report_pdf_url || item.reportPdfUrl) ||
      packetStage === "delivered"
  );
}

function hasDecisionRunOutput(item = {}) {
  const packetStage = asString(item.packet_stage || item.packetStage).toLowerCase();
  if (packetStage === "decided" || packetStage === "delivered") return true;
  const snapshot = asObject(item.decision_snapshot || item.decisionSnapshot);
  if (!snapshot) return false;
  if (asObject(snapshot.decision)) return true;
  if (asString(snapshot.status)) return true;
  if (Array.isArray(snapshot.scorecard) && snapshot.scorecard.length) return true;
  if (Array.isArray(snapshot.tradeoffs) && snapshot.tradeoffs.length) return true;
  if (Array.isArray(snapshot.next_actions) && snapshot.next_actions.length) return true;
  if (Array.isArray(snapshot.citations) && snapshot.citations.length) return true;
  return false;
}

function isDecisionDeliveryDue(item = {}, nowMs = Date.now()) {
  if (isDeliveredItem(item) || !hasDecisionRunOutput(item)) return false;
  const etaMs = getDeliveryEtaMs(item);
  return Boolean(etaMs && nowMs >= etaMs);
}

module.exports = {
  DELIVERY_WINDOW_MS,
  getDeliveryEtaIso,
  getDeliveryEtaMs,
  getExecutionStartedMs,
  getRemainingDeliveryMs,
  hasDecisionRunOutput,
  isDecisionDeliveryDue,
  isDeliveredItem,
  parseTimestamp,
};
