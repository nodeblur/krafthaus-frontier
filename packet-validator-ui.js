(function initKrafthausPacketValidatorUi(global) {
  function createPacketValidatorController(options = {}) {
    const validateEndpoint = options.validateEndpoint || "/api/decision-packet-validate";
    const setStatus = typeof options.setStatus === "function" ? options.setStatus : () => {};
    const buildDecisionPacketSample =
      typeof options.buildDecisionPacketSample === "function" ? options.buildDecisionPacketSample : () => ({});
    const fetchValidate = typeof options.fetchValidate === "function" ? options.fetchValidate : fetch;

    function setPacketValidatorOutput(payload) {
      const output = document.getElementById("packet-validator-output");
      if (!output) return;
      output.textContent = JSON.stringify(payload, null, 2);
    }

    async function handlePacketValidatorRun() {
      const status = document.getElementById("packet-validator-status");
      const input = document.getElementById("packet-validator-input");
      if (!status || !input) return;

      const raw = input.value.trim();
      if (!raw) {
        setStatus(status, "Paste packet JSON or load sample packet first.", "error");
        return;
      }

      let packet;
      try {
        packet = JSON.parse(raw);
      } catch {
        setStatus(status, "Invalid JSON payload. Fix syntax and retry.", "error");
        return;
      }

      setStatus(status, "Validating packet...", "");
      try {
        const response = await fetchValidate(validateEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ packet }),
        });
        const payload = await response.json().catch(() => ({}));
        setPacketValidatorOutput(payload);

        if (!response.ok || payload.ok === false || payload.valid === false) {
          const count = Number(payload.error_count || (Array.isArray(payload.errors) ? payload.errors.length : 0));
          setStatus(status, `Packet failed validation with ${count || "one or more"} issues.`, "error");
          return;
        }

        setStatus(status, "Packet valid. Ready for runtime handoff.", "success");
      } catch (error) {
        setStatus(status, error?.message || "Validator endpoint unavailable.", "error");
      }
    }

    function initPacketValidator() {
      const input = document.getElementById("packet-validator-input");
      const runButton = document.getElementById("packet-validator-run");
      const sampleButton = document.getElementById("packet-load-sample");
      const clearButton = document.getElementById("packet-clear");
      const copyButton = document.getElementById("packet-copy");
      const downloadButton = document.getElementById("packet-download");
      const status = document.getElementById("packet-validator-status");

      if (!input || !runButton || !sampleButton || !clearButton || !copyButton || !downloadButton || !status) {
        return;
      }

      sampleButton.addEventListener("click", () => {
        input.value = JSON.stringify(buildDecisionPacketSample(), null, 2);
        setStatus(status, "Loaded canonical sample packet.", "");
      });

      clearButton.addEventListener("click", () => {
        input.value = "";
        setPacketValidatorOutput({ ok: true, note: "Validation output appears here." });
        setStatus(status, "Packet input cleared.", "");
      });

      copyButton.addEventListener("click", async () => {
        const text = input.value.trim();
        if (!text) {
          setStatus(status, "No packet JSON to copy.", "error");
          return;
        }
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
          } else {
            input.select();
            document.execCommand("copy");
          }
          setStatus(status, "Packet JSON copied to clipboard.", "success");
        } catch {
          setStatus(status, "Unable to copy packet JSON.", "error");
        }
      });

      downloadButton.addEventListener("click", () => {
        const text = input.value.trim();
        if (!text) {
          setStatus(status, "No packet JSON to download.", "error");
          return;
        }
        const blob = new Blob([text], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `decision-packet-${Date.now()}.json`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
        setStatus(status, "Packet JSON downloaded.", "success");
      });

      runButton.addEventListener("click", handlePacketValidatorRun);
    }

    return {
      setPacketValidatorOutput,
      handlePacketValidatorRun,
      initPacketValidator,
    };
  }

  global.KrafthausPacketValidatorUi = {
    createPacketValidatorController,
  };
})(window);
