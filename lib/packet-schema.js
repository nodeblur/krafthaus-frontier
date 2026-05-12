const SIGNAL_COMPONENT_KEYS = ["reliability", "freshness", "noise", "consistency"];

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizePacketForValidation(packet) {
  if (!isObject(packet)) return packet;

  const normalized = {
    ...packet,
  };

  // Accept marketing-facing aliases while preserving canonical validator keys.
  if (!isObject(normalized.signal_quality) && isObject(normalized.evidence_quality)) {
    normalized.signal_quality = normalized.evidence_quality;
  }
  if (!Array.isArray(normalized.signal_lanes) && Array.isArray(normalized.evidence_inputs)) {
    normalized.signal_lanes = normalized.evidence_inputs;
  }
  if (!isObject(normalized.lane_weights) && isObject(normalized.evidence_weights)) {
    normalized.lane_weights = normalized.evidence_weights;
  }

  if (isObject(normalized.runtime) && isObject(normalized.runtime.request) && isObject(normalized.runtime.request.context)) {
    const runtimeContext = { ...normalized.runtime.request.context };
    if (!isObject(runtimeContext.signal_quality) && isObject(runtimeContext.evidence_quality)) {
      runtimeContext.signal_quality = runtimeContext.evidence_quality;
    }
    normalized.runtime = {
      ...normalized.runtime,
      request: {
        ...normalized.runtime.request,
        context: runtimeContext,
      },
    };
  }

  if (!isObject(normalized.review) && isObject(normalized.packet_review)) {
    normalized.review = normalized.packet_review;
  }

  if (!Array.isArray(normalized.provenance?.attachments) && Array.isArray(normalized.attachments)) {
    normalized.provenance = {
      ...(isObject(normalized.provenance) ? normalized.provenance : {}),
      attachments: normalized.attachments,
    };
  }

  return normalized;
}

function getSignalQuality(packet) {
  if (!isObject(packet)) return null;
  if (isObject(packet.signal_quality)) return packet.signal_quality;
  if (isObject(packet.evidence_quality)) return packet.evidence_quality;
  return null;
}

function getPacketStage(packet) {
  if (!isObject(packet)) return "";
  return typeof packet.stage === "string" ? packet.stage.trim() : "";
}

module.exports = {
  SIGNAL_COMPONENT_KEYS,
  normalizePacketForValidation,
  getSignalQuality,
  getPacketStage,
};
