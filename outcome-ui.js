(function initKrafthausOutcomeUi(global) {
  function createOutcomeController(options = {}) {
    const decisionReasonCodes = options.decisionReasonCodes || new Set();
    const asString = typeof options.asString === "function" ? options.asString : (value) => String(value || "").trim();
    const setStatus = typeof options.setStatus === "function" ? options.setStatus : () => {};
    const classifyOutcome = typeof options.classifyOutcome === "function" ? options.classifyOutcome : () => "NEUTRAL";
    const getLocalOutcomes = typeof options.getLocalOutcomes === "function" ? options.getLocalOutcomes : () => [];
    const saveLocalOutcomes = typeof options.saveLocalOutcomes === "function" ? options.saveLocalOutcomes : () => {};
    const renderOutcomeSummary = typeof options.renderOutcomeSummary === "function" ? options.renderOutcomeSummary : () => {};
    const refreshStatusRail = typeof options.refreshStatusRail === "function" ? options.refreshStatusRail : () => {};

    function updateOutcomeReasonInputs() {
      const overridden = document.getElementById("outcome-overridden");
      const overrideReason = document.getElementById("outcome-override-reason");
      const reversed = document.getElementById("outcome-reversed");
      const reversalReason = document.getElementById("outcome-reversal-reason");
      if (!overridden || !overrideReason || !reversed || !reversalReason) return;

      const overriddenOn = overridden.value === "true";
      const reversedOn = reversed.value === "true";

      overrideReason.disabled = !overriddenOn;
      if (!overriddenOn) {
        overrideReason.value = "";
      }

      reversalReason.disabled = !reversedOn;
      if (!reversedOn) {
        reversalReason.value = "";
      }
    }

    function handleOutcomeSubmit(event) {
      event.preventDefault();

      const status = document.getElementById("outcome-status");
      const executedOptionCode = asString(document.getElementById("outcome-option-code")?.value).toUpperCase();
      const primaryKpiName = asString(document.getElementById("outcome-kpi-name")?.value);
      const baselineRaw = Number(document.getElementById("outcome-baseline")?.value);
      const observedRaw = Number(document.getElementById("outcome-observed")?.value);
      const windowDaysRaw = Number(document.getElementById("outcome-window")?.value);
      const wasOverridden = document.getElementById("outcome-overridden")?.value === "true";
      const overrideReasonCode = asString(document.getElementById("outcome-override-reason")?.value);
      const reversed = document.getElementById("outcome-reversed")?.value === "true";
      const reversalReasonCode = asString(document.getElementById("outcome-reversal-reason")?.value);

      if (!status) return;

      if (!executedOptionCode || !primaryKpiName || !Number.isFinite(baselineRaw) || !Number.isFinite(observedRaw)) {
        setStatus(status, "Fill option code and KPI fields before saving outcome.", "error");
        return;
      }

      if (!Number.isInteger(windowDaysRaw) || windowDaysRaw < 1) {
        setStatus(status, "Evaluation window must be a positive integer.", "error");
        return;
      }

      if (wasOverridden && !decisionReasonCodes.has(overrideReasonCode)) {
        setStatus(status, "Select a valid override reason when outcome was overridden.", "error");
        return;
      }

      if (reversed && !decisionReasonCodes.has(reversalReasonCode)) {
        setStatus(status, "Select a valid reversal reason when outcome was reversed.", "error");
        return;
      }

      const outcome = {
        id: `out-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        executed_option_code: executedOptionCode,
        primary_kpi_name: primaryKpiName,
        primary_kpi_baseline: baselineRaw,
        primary_kpi_observed: observedRaw,
        evaluation_window_days: windowDaysRaw,
        was_overridden: wasOverridden,
        override_reason_code: wasOverridden ? overrideReasonCode : "",
        reversed,
        reversal_reason_code: reversed ? reversalReasonCode : "",
        outcome_class: classifyOutcome({
          baseline: baselineRaw,
          observed: observedRaw,
          reversed,
        }),
        created_at: new Date().toISOString(),
      };

      const outcomes = getLocalOutcomes();
      outcomes.push(outcome);
      saveLocalOutcomes(outcomes);
      renderOutcomeSummary();
      refreshStatusRail();

      setStatus(status, `Outcome saved as ${outcome.outcome_class}.`, "success");
      event.target.reset();
      updateOutcomeReasonInputs();
    }

    return {
      updateOutcomeReasonInputs,
      handleOutcomeSubmit,
    };
  }

  global.KrafthausOutcomeUi = {
    createOutcomeController,
  };
})(window);
