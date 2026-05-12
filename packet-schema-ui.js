(function initKrafthausPacketSchema(global) {
  const signalQualityComponentKeys = ["reliability", "freshness", "noise", "consistency"];
  const signalQualitySampleSeed = Object.freeze({
    score: 0.84,
    components: Object.freeze({
      reliability: 0.87,
      freshness: 0.79,
      noise: 0.9,
      consistency: 0.8,
    }),
    method_version: "sqs-v1",
  });
  const contractPacketSchemaSeed = Object.freeze({
    pack_type: "pricing_anchor",
    evidence_inputs: Object.freeze(["operator_input", "market_evidence"]),
    evidence_weights: Object.freeze({ operator_input: 0.64, market_evidence: 0.36 }),
    candidate_option_id: "opt_a",
    lead_margin_pp: 24.2,
    gate_passed: true,
    runtime_provider: "decidefyi",
  });

  function buildSignalQualitySample(evaluatedAt) {
    return {
      score: signalQualitySampleSeed.score,
      components: {
        ...signalQualitySampleSeed.components,
      },
      method_version: signalQualitySampleSeed.method_version,
      evaluated_at: evaluatedAt || new Date().toISOString(),
    };
  }

  function buildContractPacketSchemaSample() {
    return {
      pack_type: contractPacketSchemaSeed.pack_type,
      evidence_inputs: [...contractPacketSchemaSeed.evidence_inputs],
      evidence_weights: {
        ...contractPacketSchemaSeed.evidence_weights,
      },
      evidence_quality: {
        label: "Evidence Quality Score",
        components: [...signalQualityComponentKeys],
      },
      candidate_option_id: contractPacketSchemaSeed.candidate_option_id,
      lead_margin_pp: contractPacketSchemaSeed.lead_margin_pp,
      gate_passed: contractPacketSchemaSeed.gate_passed,
      runtime_provider: contractPacketSchemaSeed.runtime_provider,
    };
  }

  function renderContractPacketSchemaSample(options = {}) {
    const elementId = options.elementId || "contract-schema-code";
    const node = document.getElementById(elementId);
    if (!node) return;
    const schema = options.schema || buildContractPacketSchemaSample();
    node.textContent = JSON.stringify(schema, null, 2);
  }

  global.KrafthausPacketSchema = {
    signalQualityComponentKeys,
    buildSignalQualitySample,
    buildContractPacketSchemaSample,
    renderContractPacketSchemaSample,
  };
})(window);
