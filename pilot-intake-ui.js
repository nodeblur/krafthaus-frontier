(function initKrafthausPilotIntakeUiShim(global, doc) {
  function attachLegacyAlias() {
    if (!global.KrafthausDecisionRunUi) return false;
    global.KrafthausPilotIntakeUi = global.KrafthausDecisionRunUi;
    return true;
  }

  if (attachLegacyAlias()) return;

  const script = doc.createElement("script");
  script.defer = true;
  script.src = "/decision-run-ui.js?v=20260410b";
  script.addEventListener("load", () => {
    attachLegacyAlias();
  });
  doc.head.appendChild(script);
})(window, document);
