const { asString } = require("./http");
const { updatePilotIntakeLifecycle, updatePilotIntakePacket } = require("./pilot-intake/storage");
const { notifyPilotLifecycle } = require("./pilot-intake/notify");
const { isDecisionDeliveryDue, isDeliveredItem } = require("./decision-delivery-window");

function appendTimelineEvent(item = {}, type, detail) {
  const timeline = Array.isArray(item.lifecycle_timeline) ? item.lifecycle_timeline.slice(-39) : [];
  timeline.push({
    ts: new Date().toISOString(),
    type: asString(type) || "status_changed",
    detail: asString(detail),
  });
  return timeline.slice(-40);
}

async function finalizeDeferredDecisionDelivery({
  intakeId = "",
  item = {},
  actor = "system",
  workspaceUrl = "",
} = {}) {
  const normalizedIntakeId = asString(intakeId || item.intake_id);
  if (!normalizedIntakeId) {
    return {
      ok: false,
      finalized: false,
      status: 400,
      error: "Missing intake id for deferred delivery finalization.",
    };
  }

  if (isDeliveredItem(item) || !isDecisionDeliveryDue(item)) {
    return {
      ok: true,
      finalized: false,
      item,
    };
  }

  const nowIso = new Date().toISOString();
  const lifecycleResult = await updatePilotIntakeLifecycle({
    intakeId: normalizedIntakeId,
    actor,
    patch: {
      lifecycle_status: "delivered",
      payment_status: asString(item.payment_status) || "paid",
      delivered_at: asString(item.delivered_at) || nowIso,
      lifecycle_timeline: appendTimelineEvent(
        item,
        "delivery_released",
        "Memo released after the full 60-minute workspace ETA elapsed."
      ),
    },
  });

  if (!lifecycleResult.ok) {
    return {
      ok: false,
      finalized: false,
      status: lifecycleResult.status || 502,
      error: lifecycleResult.error || "Unable to finalize deferred delivery.",
    };
  }

  const mergedItem = {
    ...item,
    ...(lifecycleResult.item || {}),
  };

  const packetResult = await updatePilotIntakePacket({
    intakeId: normalizedIntakeId,
    actor,
    currentItem: mergedItem,
    patch: {
      packet_stage: "delivered",
      packet_last_compiled_at: nowIso,
    },
  }).catch(() => null);

  const finalItem =
    packetResult && packetResult.ok && packetResult.item
      ? {
          ...mergedItem,
          ...packetResult.item,
        }
      : mergedItem;

  await notifyPilotLifecycle({
    lifecycleType: "delivered",
    intakeId: normalizedIntakeId,
    company: asString(finalItem.company),
    kpiBriefCount: Number.isFinite(Number(finalItem.kpi_brief_count)) ? Number(finalItem.kpi_brief_count) : 1,
    email: asString(finalItem.email),
    workspaceUrl,
  }).catch(() => null);

  return {
    ok: true,
    finalized: true,
    item: finalItem,
  };
}

module.exports = {
  finalizeDeferredDecisionDelivery,
};
