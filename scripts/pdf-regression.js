#!/usr/bin/env node

const fs = require("fs");
const path = require("path");

const { buildReportPayload, buildReportPages } = require("../lib/pilot-report-pdf");
const { renderPilotReportPdf } = require("../lib/pilot-report-render");

const FIXTURE_DIR = path.join(__dirname, "fixtures", "decision");

function asString(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function toOptionObjects(options = []) {
  const safeOptions = Array.isArray(options) ? options.filter((entry) => asString(entry)) : [];
  if (!safeOptions.length) {
    return [
      { id: "option_a", label: "A", summary: "Option A", expectedImpact: "+1.0pp", confidence: "70%", risk: "Medium" },
      { id: "option_b", label: "B", summary: "Option B", expectedImpact: "+0.7pp", confidence: "62%", risk: "Medium" },
    ];
  }

  return safeOptions.slice(0, 4).map((option, idx) => {
    const label = String.fromCharCode(65 + idx);
    const id = `option_${label.toLowerCase()}`;
    return {
      id,
      label,
      summary: option.replace(/_/g, " ").slice(0, 40),
      expectedImpact: `${idx === 0 ? "+" : "+"}${Math.max(0.4, 2 - idx * 0.3).toFixed(1)}pp`,
      confidence: `${Math.max(52, 78 - idx * 5)}%`,
      risk: idx === 0 ? "Low" : "Medium",
      decision: idx === 0 ? "Recommended" : "Not selected",
    };
  });
}

function buildPdfInputFromFixture(fixture) {
  const request = fixture && typeof fixture.request === "object" ? fixture.request : {};
  const context = request && typeof request.context === "object" ? request.context : {};
  const options = toOptionObjects(context.options);
  const recommended = options[0];

  return {
    intakeId: asString(request.request_id, `fx-${Date.now().toString(36)}`),
    company: `${asString(fixture.id, "fixture")} company`,
    owner: "PM / Product Ops owner",
    impactEstimateBacked: true,
    decisionQuestion: asString(request.prompt, "Should we execute the selected option this sprint?"),
    options,
    recommendedOptionId: recommended.id,
    recommendedCall: `Ship ${recommended.summary}.`,
    confidence: recommended.confidence,
    expectedImpact: `${recommended.expectedImpact} conversion uplift`,
    riskChecks: "Margin floor passed, support load within cap, launch capacity confirmed",
    whyChosen: [
      `Highest projected KPI movement (${recommended.expectedImpact}).`,
      "Confidence margin cleared threshold versus next-best option.",
      "Risk gates passed for margin, support load, and launch readiness.",
    ],
    whyNotChosen: options.slice(1, 3).map((option) => `${option.label}: lower combined score (${option.expectedImpact}, ${option.risk} risk).`),
    assumptions: [
      "Acquisition mix remains close to baseline this cycle.",
      "No major checkout changes outside the selected option.",
    ],
    confidenceDrivers: [
      "Signal quality checks passed for reliability.",
      "Confidence margin exceeded decision threshold.",
    ],
    implementationSteps: [
      "PM lead: ship selected option in self-serve checkout.",
      "Growth analyst: track trial and paid conversion checkpoints.",
      "Product ops: publish packet and review KPI readout.",
    ],
    riskRegister: [
      "Conversion uplift underperforms forecast; monitor daily and trigger rollback threshold.",
      "Support ticket volume rises; pre-brief support playbook and escalation path.",
    ],
  };
}

function estimateTextWidth(text, size, font) {
  const factor = font === "F3" ? 0.56 : 0.52;
  return String(text || "").length * Number(size || 0) * factor;
}

function bboxFromText(node) {
  const size = Number(node.size || 11);
  const width = estimateTextWidth(node.text, size, node.font);
  return {
    left: Number(node.x || 0),
    right: Number(node.x || 0) + width,
    top: Number(node.y || 0) + size * 0.12,
    bottom: Number(node.y || 0) - size * 0.78,
  };
}

function boxesOverlap(a, b) {
  const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const overlapY = Math.min(a.top, b.top) - Math.max(a.bottom, b.bottom);
  return overlapX > 2 && overlapY > 2;
}

function loadFixtures() {
  const entries = fs
    .readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();
  return entries.map((name) => {
    const fullPath = path.join(FIXTURE_DIR, name);
    const fixture = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    return fixture;
  });
}

function evaluateFixture(fixture) {
  const input = buildPdfInputFromFixture(fixture);
  const payload = buildReportPayload(input);
  const pages = buildReportPages(payload);
  const truncations = [];
  const overlaps = [];
  const contractErrors = [];

  const verdict = asString(payload.verdict).toLowerCase();
  if (!["ship", "defer", "no_go"].includes(verdict)) {
    contractErrors.push(`invalid verdict: ${payload.verdict}`);
  }
  const margin = Number(payload.decision_margin_points ?? payload.decisionMarginPoints);
  if (!Number.isFinite(margin)) {
    contractErrors.push("missing decision margin");
  }
  const forecast = payload.forecast && typeof payload.forecast === "object" ? payload.forecast : {};
  const p10 = Number(forecast.p10 ?? payload.forecast_p10);
  const p50 = Number(forecast.p50 ?? payload.forecast_p50);
  const p90 = Number(forecast.p90 ?? payload.forecast_p90);
  if (![p10, p50, p90].every(Number.isFinite)) {
    contractErrors.push("missing forecast p10/p50/p90");
  }
  const memoValidation = payload.memo_validation || payload.memoValidation;
  if (!memoValidation || !asString(memoValidation.status)) {
    contractErrors.push("missing memo validation status");
  }
  const nextAction = payload.next_action || payload.nextAction || {};
  if (!asString(nextAction.action) || !asString(nextAction.owner) || !asString(nextAction.due_date || nextAction.dueDate)) {
    contractErrors.push("missing next action fields");
  }

  pages.forEach((page, pageIndex) => {
    const texts = page.filter((entry) => entry.type === "text");
    texts.forEach((entry) => {
      if (String(entry.text).includes("...")) {
        truncations.push({ page: pageIndex + 1, text: entry.text });
      }
    });

    for (let i = 0; i < texts.length; i += 1) {
      const a = texts[i];
      const bboxA = bboxFromText(a);
      for (let j = i + 1; j < texts.length; j += 1) {
        const b = texts[j];
        const bboxB = bboxFromText(b);
        if (boxesOverlap(bboxA, bboxB)) {
          overlaps.push({
            page: pageIndex + 1,
            a: a.text,
            b: b.text,
          });
        }
      }
    }
  });

  return {
    fixtureId: asString(fixture.id, "unknown"),
    pageCount: pages.length,
    truncations,
    overlaps,
    contractErrors,
  };
}

function runExplicitMarginContractCase() {
  const payload = buildReportPayload({
    intakeId: "kh-margin-contract",
    company: "Decide",
    owner: "Revenue ops lead",
    impactEstimateBacked: true,
    decisionQuestion: "Should we use overage or burst packs for extra API usage?",
    recommendedOptionId: "option_c",
    verdict: "ship",
    decisionMarginPoints: 20,
    riskChecks: "No-surprise billing checks passed, churn ceiling intact, support SLA intact",
    options: [
      {
        id: "option_a",
        label: "A",
        summary: "Burst packs only",
        expectedImpact: "$2,133",
        confidence: "78%",
        risk: "Low",
      },
      {
        id: "option_b",
        label: "B",
        summary: "Automatic overage above monthly capacity",
        expectedImpact: "$4,267",
        confidence: "64%",
        risk: "High",
      },
      {
        id: "option_c",
        label: "C",
        summary: "Hybrid policy (burst default + capped opt-in overage)",
        expectedImpact: "$3,378",
        confidence: "83%",
        risk: "Low",
        decision: "Recommended",
      },
    ],
    assumptions: ["Guardrails remain enabled during rollout."],
    whyNow: ["Decision needed this sprint to avoid billing ambiguity."],
    guardrails: ["Churn must stay <= 2.0%.", "Support SLA must stay >= 95%."],
    uncertainties: ["Adoption of capped opt-in overage may vary by segment."],
    nextAction: {
      action: "Finalize policy and ship controlled rollout.",
      owner: "Revenue ops lead",
      dueDate: "2026-03-10",
    },
    forecast: {
      p10: 1520,
      p50: 3378,
      p90: 5236,
      windowDays: 45,
    },
  });

  if (asString(payload.verdict).toLowerCase() !== "ship") {
    throw new Error(`expected ship verdict, got ${payload.verdict}`);
  }
  if (Number(payload.decisionMarginPoints) !== 20) {
    throw new Error(`expected decision margin 20, got ${payload.decisionMarginPoints}`);
  }
  if (asString(payload.executionStatus?.status) !== "AUTHORIZED") {
    throw new Error(`expected execution status AUTHORIZED, got ${payload.executionStatus?.status}`);
  }
  console.log("PASS pdf-regression case=explicit-margin-preserved");
}

function runAuditPageCountPreservedCase() {
  const payload = buildReportPayload({
    intakeId: "kh-page-count-preserved",
    company: "Preserve Co",
    owner: "Ops",
    decisionQuestion: "Should we preserve audit page count?",
    __auditPageCount: 21,
  });

  if (Number(payload.__auditPageCount) !== 21) {
    throw new Error(`expected preserved audit page count 21, got ${payload.__auditPageCount}`);
  }

  console.log("PASS pdf-regression case=audit-page-count-preserved");
}

function runMemoFooterStrictContractsConsistencyCase() {
  const payload = buildReportPayload({
    intakeId: "kh-footer-strict-contracts",
    company: "Footer Co",
    owner: "Ops",
    decisionQuestion: "Should we keep memo footer consistent?",
    reportMode: "memo",
    __auditPageCount: 21,
    sourceDigests: [
      { title: "Stripe Billing pricing", url: "https://stripe.com/billing/pricing", sourceCategory: "external_benchmark" },
      { title: "AWS API Gateway pricing", url: "https://aws.amazon.com/api-gateway/pricing/", sourceCategory: "market_signal" },
      { title: "Usage billing controls", url: "https://example.com/company/billing-controls", sourceCategory: "company_data" },
    ],
    claimEvidenceLedger: [
      {
        claim: "Supported claim one",
        sourceTitle: "Stripe Billing pricing",
        sourceUrl: "https://stripe.com/billing/pricing",
        quote: "Usage-based billing supports metered growth.",
        relevance: "External pricing benchmark supports the packet recommendation.",
        sourceCategory: "external_benchmark",
      },
      {
        claim: "Supported claim two",
        sourceTitle: "AWS API Gateway pricing",
        sourceUrl: "https://aws.amazon.com/api-gateway/pricing/",
        quote: "Overage and request pricing are explicit in the public schedule.",
        relevance: "Market signal validates monetization precedent.",
        sourceCategory: "market_signal",
      },
    ],
    decisionWorkflow: {
      contracts: {
        allPassed: false,
        checks: [{ id: "peer_relevance" }, { id: "runtime_evidence" }],
        failedIds: ["peer_relevance"],
      },
    },
  });
  const pages = buildReportPages(payload);
  const footerTexts = (pages[0] || [])
    .filter((entry) => entry && entry.type === "text")
    .map((entry) => String(entry.text || ""));
  const footerLine = footerTexts.find((line) => line.includes("audit packet")) || "";

  if (!footerLine.includes("21-page audit packet")) {
    throw new Error(`expected audit page count in footer, got "${footerLine}"`);
  }
  if (!/\d+\/\d+\s+supported claims/i.test(footerLine)) {
    throw new Error(`expected supported claims summary in footer, got "${footerLine}"`);
  }
  if (!footerLine.includes("1/2 strict contract checks: FAILED")) {
    throw new Error(`expected strict contract failure summary in footer, got "${footerLine}"`);
  }
  if (/strict contracts:\s*pass/i.test(footerLine)) {
    throw new Error(`footer should not claim pass wording on failure: "${footerLine}"`);
  }

  console.log("PASS pdf-regression case=memo-footer-strict-contracts-consistent");
}

function runMemoOptionRankingWrapCase() {
  const payload = buildReportPayload({
    intakeId: "kh-option-ranking-wrap",
    company: "Wrap Co",
    owner: "Revenue Ops",
    reportMode: "memo",
    decisionQuestion: "Should we keep the first-page option ranking untruncated?",
    recommendedOptionId: "option_c",
    verdict: "ship",
    recommendedCall: "Ship the controlled hybrid rollout.",
    confidence: "82%",
    expectedImpact: "+$190 / $1,000",
    riskChecks: "No-surprise billing checks passed, churn ceiling intact, support SLA intact",
    options: [
      {
        id: "option_c",
        label: "C",
        summary: "Use prepaid burst packs by default and offer capped opt-in overage for enterprise-heavy workloads",
        expectedImpact: "+$190 / $1,000",
        confidence: "82%",
        risk: "Low",
        decision: "Recommended",
      },
      {
        id: "option_b",
        label: "B",
        summary: "Sell prepaid burst packs only for extra usage",
        expectedImpact: "+$150 / $1,000",
        confidence: "74%",
        risk: "Low",
      },
      {
        id: "option_a",
        label: "A",
        summary: "Charge overage by default above included monthly usage",
        expectedImpact: "+$240 / $1,000",
        confidence: "63%",
        risk: "High",
      },
    ],
    whyChosen: ["Hybrid controls preserve trust while capturing more upside from heavy users."],
    whyNotChosen: ["Pure burst packs leave upside uncaptured.", "Default overage creates too much billing surprise risk."],
    assumptions: ["Usage alerts and caps ship before rollout."],
    confidenceDrivers: ["Trust guardrails remain explicit.", "Upside is stronger in heavy-usage cohorts."],
    implementationSteps: ["Ship the hybrid policy to the heavy-usage cohort first."],
    riskRegister: ["Monitor churn and support load after rollout."],
    nextAction: {
      action: "Finalize the capped opt-in overage policy.",
      owner: "Revenue Ops",
      dueDate: "2026-04-10",
    },
    forecast: {
      p10: 110,
      p50: 190,
      p90: 280,
      windowDays: 45,
    },
  });
  const pages = buildReportPages(payload);
  const firstPage = pages[0] || [];
  const firstPageText = firstPage
    .filter((entry) => entry && entry.type === "text")
    .map((entry) => String(entry.text || ""))
    .join(" ");
  const wrappedLines = firstPage.filter(
    (entry) =>
      entry &&
      entry.type === "text" &&
      typeof entry.text === "string" &&
      (/^C\. Use prepaid burst packs by default/.test(entry.text) || /enterprise-heavy workloads/.test(entry.text))
  );
  const optionRow = firstPage.find(
    (entry) => entry && entry.type === "rect" && Number(entry.height) >= 30 && Number(entry.width) > 430
  );

  if (!firstPageText.includes("enterprise-heavy workloads")) {
    throw new Error(`expected long option summary to wrap on page 1, got "${firstPageText}"`);
  }
  if (wrappedLines.length < 2) {
    throw new Error(`expected wrapped option row to render across multiple lines, got ${wrappedLines.length}`);
  }
  if (!optionRow) {
    throw new Error("expected wrapped option row to use the taller multi-line row height");
  }

  console.log("PASS pdf-regression case=memo-option-ranking-wrap");
}

function runMemoOptionRankingRowHeightCase() {
  const payload = buildReportPayload({
    intakeId: "kh-option-ranking-row-height",
    company: "Row Height Co",
    owner: "Growth PM",
    reportMode: "memo",
    decisionQuestion:
      "Should Resend keep pure pay-as-you-go email volume, offer prepaid burst packs, or include monthly volume with capped overage on Teams?",
    recommendedOptionId: "option_c",
    verdict: "ship",
    recommendedCall: "Ship Include monthly volume on Teams, then charge capped overage above the cap.",
    confidence: "82%",
    expectedImpact: "+$720 / $1,000",
    options: [
      {
        id: "option_c",
        label: "C",
        summary: "Include monthly volume on Teams, then charge capped overage above the cap",
        expectedImpact: "+$720 / $1,000",
        confidence: "82%",
        risk: "Low",
        decision: "Recommended",
      },
      {
        id: "option_b",
        label: "B",
        summary: "Offer prepaid burst packs for high-volume senders",
        expectedImpact: "+$574 / $1,000",
        confidence: "79%",
        risk: "Medium",
      },
      {
        id: "option_a",
        label: "A",
        summary: "Keep pure pay-as-you-go email volume",
        expectedImpact: "+$405 / $1,000",
        confidence: "71%",
        risk: "Medium",
      },
    ],
    whyChosen: ["Hybrid controls preserve trust while capturing more upside from heavy users."],
    whyNotChosen: ["Pure burst packs leave upside uncaptured.", "Default overage creates too much billing surprise risk."],
    assumptions: ["Usage alerts and caps ship before rollout."],
    confidenceDrivers: ["Trust guardrails remain explicit.", "Upside is stronger in heavy-usage cohorts."],
    implementationSteps: ["Ship the hybrid policy to the heavy-usage cohort first."],
    riskRegister: ["Monitor churn and support load after rollout."],
    nextAction: {
      action: "Finalize the capped opt-in overage policy.",
      owner: "Revenue Ops",
      dueDate: "2026-04-10",
    },
    forecast: {
      p10: 349,
      p50: 720,
      p90: 1102,
      windowDays: 45,
    },
  });

  const firstPage = buildReportPages(payload)[0] || [];
  const rowHeights = firstPage
    .filter(
      (entry) =>
        entry &&
        entry.type === "rect" &&
        Number(entry.x) === 58 &&
        Number(entry.width) === 479 &&
        Number(entry.height) >= 20 &&
        Number(entry.height) <= 50
    )
    .map((entry) => Number(entry.height));

  if (rowHeights.join(",") !== "36,36,36") {
    throw new Error(`expected uniform ranking row heights 36,36,36, got "${rowHeights.join(",")}"`);
  }

  console.log("PASS pdf-regression case=memo-option-ranking-row-height");
}

function runMemoOptionRankingFiveRowsCase() {
  const payload = buildReportPayload({
    intakeId: "kh-option-ranking-five-rows",
    company: "Five Rows Co",
    owner: "Growth PM",
    reportMode: "memo",
    decisionQuestion: "Should we show more than three ranked options on memo page one?",
    recommendedOptionId: "option_d",
    verdict: "ship",
    recommendedCall: "Ship Hybrid single decision plus refill bundles.",
    confidence: "73%",
    expectedImpact: "+$380 / $1,000",
    options: [
      {
        id: "option_d",
        label: "D",
        summary: "Hybrid single decision plus refill bundles",
        expectedImpact: "+$380 / $1,000",
        confidence: "73%",
        risk: "Low",
        decision: "Recommended",
      },
      {
        id: "option_a",
        label: "A",
        summary: "Subscription only monthly plans",
        expectedImpact: "+$340 / $1,000",
        confidence: "71%",
        risk: "Medium",
      },
      {
        id: "option_b",
        label: "B",
        summary: "Pay per decision",
        expectedImpact: "+$300 / $1,000",
        confidence: "71%",
        risk: "Medium",
      },
      {
        id: "option_c",
        label: "C",
        summary: "Decision credits only",
        expectedImpact: "+$260 / $1,000",
        confidence: "71%",
        risk: "Medium",
      },
      {
        id: "option_e",
        label: "E",
        summary: "Annual membership with refill credits",
        expectedImpact: "+$180 / $1,000",
        confidence: "68%",
        risk: "Medium",
      },
    ],
    whyChosen: ["Hybrid keeps repeat buying simple while preserving trust."],
    whyNotChosen: ["Other paths score lower on combined upside and usability."],
    assumptions: ["Usage alerts and refill prompts ship before launch."],
    confidenceDrivers: ["The tradeoff is explicit and runtime-supported."],
    implementationSteps: ["Ship the hybrid policy to early accounts first."],
    riskRegister: ["Monitor churn and support load after rollout."],
    nextAction: {
      action: "Finalize the five-option pricing review.",
      owner: "Growth PM",
      dueDate: "2026-04-10",
    },
    forecast: {
      p10: 312,
      p50: 380,
      p90: 448,
      windowDays: 45,
    },
  });

  const firstPage = buildReportPages(payload)[0] || [];
  const rowHeights = firstPage
    .filter(
      (entry) =>
        entry &&
        entry.type === "rect" &&
        Number(entry.x) === 58 &&
        Number(entry.width) === 479 &&
        Number(entry.height) >= 20 &&
        Number(entry.height) <= 50
    )
    .map((entry) => Number(entry.height));
  const firstPageText = firstPage
    .filter((entry) => entry && entry.type === "text")
    .map((entry) => String(entry.text || ""))
    .join(" ");

  if (rowHeights.length !== 5 || new Set(rowHeights).size !== 1 || rowHeights[0] < 26) {
    throw new Error(`expected five uniform ranking rows on memo page one, got "${rowHeights.join(",")}"`);
  }
  if (!firstPageText.includes("C. Decision credits only") || !firstPageText.includes("E. Annual membership with refill credits")) {
    throw new Error(`expected 4th and 5th ranked options on memo page one, got "${firstPageText}"`);
  }

  console.log("PASS pdf-regression case=memo-option-ranking-five-rows");
}

function runMemoOptionRankingTextDownshiftCase() {
  const payload = buildReportPayload({
    intakeId: "kh-option-ranking-badge-center",
    company: "Badge Center Co",
    owner: "Growth PM",
    reportMode: "memo",
    decisionQuestion:
      "Should Resend keep pure pay-as-you-go email volume, offer prepaid burst packs, or include monthly volume with capped overage on Teams?",
    recommendedOptionId: "option_c",
    verdict: "ship",
    recommendedCall: "Ship Include monthly volume on Teams, then charge capped overage above the cap.",
    confidence: "82%",
    expectedImpact: "+$720 / $1,000",
    options: [
      {
        id: "option_c",
        label: "C",
        summary: "Include monthly volume on Teams, then charge capped overage above the cap",
        expectedImpact: "+$720 / $1,000",
        confidence: "82%",
        risk: "Low",
        decision: "Recommended",
      },
      {
        id: "option_b",
        label: "B",
        summary: "Offer prepaid burst packs for high-volume senders",
        expectedImpact: "+$574 / $1,000",
        confidence: "79%",
        risk: "Medium",
      },
      {
        id: "option_a",
        label: "A",
        summary: "Keep pure pay-as-you-go email volume",
        expectedImpact: "+$405 / $1,000",
        confidence: "71%",
        risk: "Medium",
      },
    ],
    whyChosen: ["Hybrid controls preserve trust while capturing more upside from heavy users."],
    whyNotChosen: ["Pure burst packs leave upside uncaptured.", "Default overage creates too much billing surprise risk."],
    assumptions: ["Usage alerts and caps ship before rollout."],
    confidenceDrivers: ["Trust guardrails remain explicit.", "Upside is stronger in heavy-usage cohorts."],
    implementationSteps: ["Ship the hybrid policy to the heavy-usage cohort first."],
    riskRegister: ["Monitor churn and support load after rollout."],
    nextAction: {
      action: "Finalize the capped opt-in overage policy.",
      owner: "Revenue Ops",
      dueDate: "2026-04-10",
    },
    forecast: {
      p10: 349,
      p50: 720,
      p90: 1102,
      windowDays: 45,
    },
  });

  const firstPage = buildReportPages(payload)[0] || [];
  const rowRects = firstPage.filter(
    (entry) =>
      entry &&
      entry.type === "rect" &&
      Number(entry.x) === 58 &&
      Number(entry.width) === 479 &&
      Number(entry.height) >= 20 &&
      Number(entry.height) <= 50
  );
  const candidateTexts = firstPage.filter(
    (entry) =>
      entry &&
      entry.type === "text" &&
      typeof entry.text === "string" &&
      (/^C\./.test(entry.text) || /^for enterprise-heavy workloads$/.test(entry.text) || /^B\./.test(entry.text) || /^A\./.test(entry.text))
  );
  const textVisualCenter = (entry) => {
    const size = Number(entry.size || 0);
    const ascent = size * 0.12;
    const descent = size * 0.82;
    return Number(entry.y || 0) + (ascent - descent) / 2;
  };
  const nearestRowCenterDistance = (entry) => {
    const centerY = textVisualCenter(entry);
    const distances = rowRects.map((rect) => Math.abs(centerY - (Number(rect.y || 0) + Number(rect.height || 0) / 2)));
    return Math.min(...distances);
  };

  const drifts = candidateTexts.map((entry) => nearestRowCenterDistance(entry));
  const winnerDrift = drifts[0];
  const alternateDrifts = drifts.slice(1);
  const altMin = Math.min(...alternateDrifts);
  const altMax = Math.max(...alternateDrifts);
  if (winnerDrift > 0.6 || altMin < 4.0 || altMax > 4.4) {
    throw new Error(
      `expected candidate row text to be pushed down, got drifts "${drifts.map((value) => value.toFixed(2)).join(",")}"`
    );
  }

  console.log("PASS pdf-regression case=memo-option-ranking-text-downshift");
}

function runMemoOptionRankingBadgeCenterCase() {
  const payload = buildReportPayload({
    intakeId: "kh-option-ranking-badge-center-2",
    company: "Badge Center Co",
    owner: "Growth PM",
    reportMode: "memo",
    decisionQuestion:
      "Should Resend keep pure pay-as-you-go email volume, offer prepaid burst packs, or include monthly volume with capped overage on Teams?",
    recommendedOptionId: "option_c",
    verdict: "ship",
    recommendedCall: "Ship Include monthly volume on Teams, then charge capped overage above the cap.",
    confidence: "82%",
    expectedImpact: "+$720 / $1,000",
    options: [
      {
        id: "option_c",
        label: "C",
        summary: "Include monthly volume on Teams, then charge capped overage above the cap",
        expectedImpact: "+$720 / $1,000",
        confidence: "82%",
        risk: "Low",
        decision: "Recommended",
      },
      {
        id: "option_b",
        label: "B",
        summary: "Offer prepaid burst packs for high-volume senders",
        expectedImpact: "+$574 / $1,000",
        confidence: "79%",
        risk: "Medium",
      },
      {
        id: "option_a",
        label: "A",
        summary: "Keep pure pay-as-you-go email volume",
        expectedImpact: "+$405 / $1,000",
        confidence: "71%",
        risk: "Medium",
      },
    ],
    whyChosen: ["Hybrid controls preserve trust while capturing more upside from heavy users."],
    whyNotChosen: ["Pure burst packs leave upside uncaptured.", "Default overage creates too much billing surprise risk."],
    assumptions: ["Usage alerts and caps ship before rollout."],
    confidenceDrivers: ["Trust guardrails remain explicit.", "Upside is stronger in heavy-usage cohorts."],
    implementationSteps: ["Ship the hybrid policy to the heavy-usage cohort first."],
    riskRegister: ["Monitor churn and support load after rollout."],
    nextAction: {
      action: "Finalize the capped opt-in overage policy.",
      owner: "Revenue Ops",
      dueDate: "2026-04-10",
    },
    forecast: {
      p10: 349,
      p50: 720,
      p90: 1102,
      windowDays: 45,
    },
  });

  const firstPage = buildReportPages(payload)[0] || [];
  const rankRects = firstPage.filter(
    (entry) => entry && entry.type === "rect" && Number(entry.width) === 18 && Number(entry.height) === 12
  );
  const callRects = firstPage.filter(
    (entry) => entry && entry.type === "rect" && Number(entry.width) === 28 && Number(entry.height) === 14
  );
  const badgeTexts = firstPage.filter(
    (entry) =>
      entry &&
      entry.type === "text" &&
      typeof entry.text === "string" &&
      (/^[123]$/.test(entry.text) || /^(WIN|ALT)$/.test(entry.text))
  );
  const textVisualCenter = (entry) => {
    const size = Number(entry.size || 0);
    const ascent = size * 0.12;
    const descent = size * 0.82;
    return Number(entry.y || 0) + (ascent - descent) / 2;
  };
  const nearestCenterDistance = (entry, rects) => {
    const centerY = textVisualCenter(entry);
    const distances = rects.map((rect) => Math.abs(centerY - (Number(rect.y || 0) + Number(rect.height || 0) / 2)));
    return Math.min(...distances);
  };
  const rankCenterDrifts = badgeTexts
    .filter((entry) => /^[123]$/.test(entry.text))
    .map((entry) => nearestCenterDistance(entry, rankRects));
  const callCenterDrifts = badgeTexts
    .filter((entry) => /^(WIN|ALT)$/.test(entry.text))
    .map((entry) => nearestCenterDistance(entry, callRects));

  if (
    rankCenterDrifts.some((distance) => distance < 5.2 || distance > 5.9) ||
    callCenterDrifts.some((distance) => distance < 5.0 || distance > 5.7)
  ) {
    throw new Error(
      `expected centered badge labels, got rank drifts "${rankCenterDrifts
        .map((value) => value.toFixed(2))
        .join(",")}" and call drifts "${callCenterDrifts.map((value) => value.toFixed(2)).join(",")}"`
    );
  }

  console.log("PASS pdf-regression case=memo-option-ranking-badge-center");
}

function runMemoExecutiveActionFrameCase() {
  const payload = buildReportPayload({
    intakeId: "kh-executive-action-frame",
    company: "Action Frame Co",
    owner: "Lifecycle PM",
    reportMode: "memo",
    decisionQuestion: "Should we sell export credit packs or keep exports Pro-only?",
    recommendedOptionId: "option_b",
    verdict: "ship",
    recommendedCall: "Ship Sell AI report export credit packs to all paid plans.",
    confidence: "67%",
    options: [
      {
        id: "option_a",
        label: "A",
        summary: "Keep AI report exports Pro-only",
        expectedImpact: "+$159 / $1,000",
        confidence: "59%",
        risk: "Medium",
        decisionScore: 72,
      },
      {
        id: "option_b",
        label: "B",
        summary: "Sell AI report export credit packs to all paid plans",
        expectedImpact: "+$245 / $1,000",
        confidence: "67%",
        risk: "Low",
        decisionScore: 92,
        decision: "Recommended",
      },
      {
        id: "option_c",
        label: "C",
        summary: "Include exports in Starter and unlimited exports in Pro",
        expectedImpact: "+$218 / $1,000",
        confidence: "61%",
        risk: "Medium",
        decisionScore: 71,
      },
    ],
    whyChosen: [
      "Selected option stays ahead of the next-best path while preserving trust and support guardrails.",
    ],
    rollbackTriggers: [
      "Expansion uplift under target; define rollback threshold and revert-to-burst path.",
    ],
    nextAction: {
      action: "Execute policy rollout plan and hold the day-45 KPI readout.",
      owner: "Lifecycle PM",
      dueDate: "2026-03-30",
    },
    forecast: {
      p10: 110,
      p50: 245,
      p90: 373,
      windowDays: 45,
    },
  });

  const pages = buildReportPages(payload);
  const firstPageText = (pages[0] || [])
    .filter((entry) => entry && entry.type === "text")
    .map((entry) => String(entry.text || ""));
  const combined = firstPageText.join(" | ");
  const allText = pages
    .flat()
    .filter((entry) => entry && entry.type === "text")
    .map((entry) => String(entry.text || ""))
    .join(" | ");

  if (!combined.includes("Option ranking") || !combined.includes("Impact normalized per $1,000 baseline revenue")) {
    throw new Error(`expected Option ranking contract on page 1, got "${combined}"`);
  }
  if (!combined.includes("DECISION SIGNAL")) {
    throw new Error(`expected DECISION SIGNAL on page 1, got "${combined}"`);
  }
  if (!combined.includes("RISK-ADJUSTED IMPACT")) {
    throw new Error(`expected RISK-ADJUSTED IMPACT on page 1, got "${combined}"`);
  }
  if (!combined.includes("DECISION CONTROLS") || !combined.includes("Pts")) {
    throw new Error(`expected decision controls score strip on page 1, got "${combined}"`);
  }
  if (combined.includes("STRATEGIC CASE")) {
    throw new Error(`did not expect standalone STRATEGIC CASE heading on page 1, got "${combined}"`);
  }
  if (combined.includes("Option scorecard") || combined.includes("EXECUTION FRAME")) {
    throw new Error(`did not expect newer page-one framing, got "${combined}"`);
  }
  if (!allText.includes("Why this call wins") || !allText.includes("Why alternatives lose")) {
    throw new Error(`expected strategic case narrative in report, got "${allText}"`);
  }

  console.log("PASS pdf-regression case=memo-ranked-controls-first-page");
}

function runMemoOptionRankingSubtitleBaselineCase() {
  const payload = buildReportPayload({
    intakeId: "kh-memo-option-ranking-baseline-subtitle",
    company: "Baseline Co",
    owner: "Growth lead",
    reportMode: "memo",
    decisionQuestion: "Should we raise Starter pricing or keep the current anchor?",
    recommendedOptionId: "option_a",
    verdict: "ship",
    confidence: "71%",
    metricName: "Expansion MRR",
    metricBaseline: "$8,700 over the last 30 days",
    metricTarget: ">= +$3,300 within 45 days",
    options: [
      {
        id: "option_a",
        label: "A",
        summary: "Raise Starter pricing to strengthen the entry anchor",
        expectedImpact: "+$3,300 within 45 days",
        confidence: "71%",
        risk: "Low",
        decisionScore: 91,
      },
      {
        id: "option_b",
        label: "B",
        summary: "Keep pricing flat and improve positioning only",
        expectedImpact: "+$1,400 within 45 days",
        confidence: "63%",
        risk: "Medium",
        decisionScore: 77,
      },
      {
        id: "option_c",
        label: "C",
        summary: "Introduce a higher anchor and keep pay-as-you-go visible",
        expectedImpact: "+$2,600 within 45 days",
        confidence: "66%",
        risk: "Medium",
        decisionScore: 83,
      },
    ],
  });

  const firstPageText = (buildReportPages(payload)[0] || [])
    .filter((entry) => entry && entry.type === "text")
    .map((entry) => String(entry.text || ""));
  const combined = firstPageText.join(" | ");

  if (!combined.includes("Option ranking")) {
    throw new Error(`expected option ranking heading, got "${combined}"`);
  }
  if (
    !combined.includes("Impact shown against the stated KPI baseline") &&
    !combined.includes("Ranked on score, confidence, and guardrails")
  ) {
    throw new Error(`expected data-aware option ranking subtitle, got "${combined}"`);
  }
  if (combined.includes("Price change estimate based on $1,000 baseline revenue")) {
    throw new Error(`did not expect hardcoded normalized pricing subtitle, got "${combined}"`);
  }

  console.log("PASS pdf-regression case=memo-option-ranking-subtitle-baseline");
}

function runDecisionControlsTopThreeDisclosureCase() {
  const overThreePayload = buildReportPayload({
    intakeId: "kh-decision-controls-top-three-disclosure",
    company: "Disclosure Co",
    owner: "Lifecycle PM",
    reportMode: "memo",
    decisionQuestion: "Which pricing path should we ship next?",
    recommendedOptionId: "option_d",
    verdict: "ship",
    confidence: "73%",
    options: [
      {
        id: "option_d",
        label: "D",
        summary: "Hybrid policy with a paid bundle path",
        expectedImpact: "+$380 / $1,000",
        confidence: "73%",
        risk: "Low",
        decisionScore: 94,
        decision: "Recommended",
      },
      {
        id: "option_a",
        label: "A",
        summary: "Single one-time decision fee",
        expectedImpact: "+$290 / $1,000",
        confidence: "66%",
        risk: "Medium",
        decisionScore: 83,
      },
      {
        id: "option_b",
        label: "B",
        summary: "Retainer plus support package",
        expectedImpact: "+$241 / $1,000",
        confidence: "61%",
        risk: "Medium",
        decisionScore: 77,
      },
      {
        id: "option_c",
        label: "C",
        summary: "Unlimited monthly access tier",
        expectedImpact: "+$188 / $1,000",
        confidence: "58%",
        risk: "Medium",
        decisionScore: 71,
      },
    ],
    whyChosen: ["Hybrid package produces the strongest upside while keeping activation friction manageable."],
    whyNotChosen: [
      "A: Monetizes well but caps expansion upside.",
      "B: Improves predictability but slows entry conversion.",
      "C: Simpler story, but lower monetization and weaker confidence spread.",
    ],
    nextAction: {
      action: "Publish the pricing packet and hold the 30-day readout.",
      owner: "Lifecycle PM",
      dueDate: "2026-03-31",
    },
    forecast: {
      p10: 312,
      p50: 380,
      p90: 448,
      windowDays: 30,
    },
  });
  const overThreeText = (buildReportPages(overThreePayload)[0] || [])
    .filter((entry) => entry && entry.type === "text")
    .map((entry) => String(entry.text || ""))
    .join(" | ");
  if (!overThreeText.includes("DECISION CONTROLS | TOP 3 OF 4 OPTIONS SHOWN")) {
    throw new Error(`expected top-three disclosure when more than 3 options exist, got "${overThreeText}"`);
  }

  const threeOptionPayload = buildReportPayload({
    intakeId: "kh-decision-controls-standard-label",
    company: "Disclosure Co",
    owner: "Lifecycle PM",
    reportMode: "memo",
    decisionQuestion: "Which pricing path should we ship next?",
    recommendedOptionId: "option_c",
    verdict: "ship",
    confidence: "71%",
    options: [
      {
        id: "option_c",
        label: "C",
        summary: "Hybrid policy with a paid bundle path",
        expectedImpact: "+$380 / $1,000",
        confidence: "71%",
        risk: "Low",
        decisionScore: 92,
        decision: "Recommended",
      },
      {
        id: "option_a",
        label: "A",
        summary: "Single one-time decision fee",
        expectedImpact: "+$290 / $1,000",
        confidence: "66%",
        risk: "Medium",
        decisionScore: 82,
      },
      {
        id: "option_b",
        label: "B",
        summary: "Retainer plus support package",
        expectedImpact: "+$241 / $1,000",
        confidence: "61%",
        risk: "Medium",
        decisionScore: 76,
      },
    ],
    whyChosen: ["Hybrid package produces the strongest upside while keeping activation friction manageable."],
    whyNotChosen: [
      "A: Monetizes well but caps expansion upside.",
      "B: Improves predictability but slows entry conversion.",
    ],
    nextAction: {
      action: "Publish the pricing packet and hold the 30-day readout.",
      owner: "Lifecycle PM",
      dueDate: "2026-03-31",
    },
    forecast: {
      p10: 312,
      p50: 380,
      p90: 448,
      windowDays: 30,
    },
  });
  const threeOptionText = (buildReportPages(threeOptionPayload)[0] || [])
    .filter((entry) => entry && entry.type === "text")
    .map((entry) => String(entry.text || ""))
    .join(" | ");
  if (threeOptionText.includes("TOP 3 OF")) {
    throw new Error(`did not expect top-three disclosure when only 3 options exist, got "${threeOptionText}"`);
  }

  console.log("PASS pdf-regression case=decision-controls-top-three-disclosure");
}

function runComplexityBasedTimeSavedCase() {
  const lowPayload = buildReportPayload({
    intakeId: "kh-time-low",
    company: "Time Low Co",
    owner: "Ops",
    decisionQuestion: "Should we keep the low-complexity estimate honest?",
    sourceDigests: [{ title: "S1" }, { title: "S2" }],
    claimEvidenceStats: {
      totalClaims: 3,
      fullySupportedClaims: 3,
      missingRequiredFields: 0,
    },
    decisionWorkflow: {
      metrics: {
        stageCount: 4,
        completedStages: 4,
        evidenceCardCount: 4,
        contradictionOpenCount: 0,
      },
    },
  });
  if (lowPayload.analysisTimeSaved !== "4 hours") {
    throw new Error(`expected low complexity time estimate 4 hours, got "${lowPayload.analysisTimeSaved}"`);
  }

  const mediumPayload = buildReportPayload({
    intakeId: "kh-time-medium",
    company: "Time Medium Co",
    owner: "Ops",
    decisionQuestion: "Should we keep the medium-complexity estimate honest?",
    sourceDigests: new Array(7).fill(null).map((_, idx) => ({ title: `S${idx + 1}` })),
    claimEvidenceStats: {
      totalClaims: 7,
      fullySupportedClaims: 7,
      missingRequiredFields: 0,
    },
    decisionWorkflow: {
      metrics: {
        stageCount: 8,
        completedStages: 8,
        evidenceCardCount: 10,
        contradictionOpenCount: 0,
      },
    },
  });
  if (mediumPayload.analysisTimeSaved !== "6 hours") {
    throw new Error(`expected medium complexity time estimate 6 hours, got "${mediumPayload.analysisTimeSaved}"`);
  }

  const highPayload = buildReportPayload({
    intakeId: "kh-time-high",
    company: "Time High Co",
    owner: "Ops",
    decisionQuestion: "Should we keep the high-complexity estimate honest?",
    sourceDigests: new Array(14).fill(null).map((_, idx) => ({ title: `S${idx + 1}` })),
    claimEvidenceStats: {
      totalClaims: 14,
      fullySupportedClaims: 14,
      missingRequiredFields: 0,
    },
    decisionWorkflow: {
      metrics: {
        stageCount: 12,
        completedStages: 12,
        evidenceCardCount: 20,
        contradictionOpenCount: 1,
      },
    },
  });
  if (highPayload.analysisTimeSaved !== "8 hours") {
    throw new Error(`expected high complexity time estimate 8 hours, got "${highPayload.analysisTimeSaved}"`);
  }

  console.log("PASS pdf-regression case=complexity-based-time-saved");
}

function runProvidedDecisionScoresPreservedCase() {
  const payload = buildReportPayload({
    intakeId: "kh-runtime-score-preserved",
    company: "Score Preserve Co",
    owner: "Ops",
    impactEstimateBacked: true,
    decisionQuestion: "Should runtime score rows survive into the report payload?",
    recommendedOptionId: "option_a",
    options: [
      {
        id: "option_a",
        label: "A",
        summary: "Recommended option",
        expectedImpact: "+$340 / $1,000",
        confidence: "81%",
        risk: "Medium",
        decisionScore: 100,
        decision: "Recommended",
      },
      {
        id: "option_b",
        label: "B",
        summary: "Runner up",
        expectedImpact: "+$260 / $1,000",
        confidence: "68%",
        risk: "Medium",
        decisionScore: 80,
      },
      {
        id: "option_c",
        label: "C",
        summary: "Third option",
        expectedImpact: "+$150 / $1,000",
        confidence: "57%",
        risk: "High",
        decisionScore: 60,
      },
    ],
  });

  const scores = (Array.isArray(payload.options) ? payload.options : []).map((option) => Number(option.decisionScore || 0));
  if (scores.join(",") !== "100,80,60") {
    throw new Error(`expected provided decision scores 100,80,60 to persist, got "${scores.join(",")}"`);
  }
  if (Number(payload.decisionMarginPoints) !== 20) {
    throw new Error(`expected computed decision margin 20 from provided scores, got ${payload.decisionMarginPoints}`);
  }

  console.log("PASS pdf-regression case=provided-decision-scores-preserved");
}

function runWinningOptionConfidenceDrivesExecutiveConfidenceCase() {
  const payload = buildReportPayload({
    intakeId: "kh-confidence-unified",
    company: "Confidence Co",
    owner: "Ops",
    impactEstimateBacked: true,
    decisionQuestion: "Should the first-page confidence match the winning option confidence?",
    confidence: "67%",
    recommendedOptionId: "option_c",
    options: [
      {
        id: "option_a",
        label: "A",
        summary: "Option A",
        expectedImpact: "+$120 / $1,000",
        confidence: "55%",
        risk: "High",
        decisionScore: 44,
      },
      {
        id: "option_b",
        label: "B",
        summary: "Option B",
        expectedImpact: "+$180 / $1,000",
        confidence: "61%",
        risk: "Medium",
        decisionScore: 62,
      },
      {
        id: "option_c",
        label: "C",
        summary: "Option C",
        expectedImpact: "+$240 / $1,000",
        confidence: "78%",
        confidencePct: 78,
        risk: "Low",
        decisionScore: 81,
        decision: "Recommended",
      },
    ],
  });

  if (Math.round(Number(payload.decisionConfidence?.percent || 0)) !== 78) {
    throw new Error(
      `expected executive confidence to match winning option (78), got ${payload.decisionConfidence?.percent || "none"}`
    );
  }
  if (String(payload.confidence || "").trim() !== "67%") {
    throw new Error(`expected raw packet confidence to remain 67%, got "${payload.confidence}"`);
  }

  console.log("PASS pdf-regression case=winning-option-confidence-drives-executive-confidence");
}

function runTiedWinnerRanksFirstCase() {
  const payload = buildReportPayload({
    intakeId: "kh-tied-winner-first",
    company: "Tie Co",
    owner: "Ops",
    impactEstimateBacked: true,
    decisionQuestion: "Should tied scores still show the winner first?",
    recommendedOptionId: "option_c",
    options: [
      {
        id: "option_a",
        label: "A",
        summary: "Option A",
        expectedImpact: "+$340 / $1,000",
        confidence: "50%",
        risk: "Medium",
        decisionScore: 80,
      },
      {
        id: "option_b",
        label: "B",
        summary: "Option B",
        expectedImpact: "+$300 / $1,000",
        confidence: "60%",
        risk: "Low",
        decisionScore: 80,
      },
      {
        id: "option_c",
        label: "C",
        summary: "Option C",
        expectedImpact: "+$260 / $1,000",
        confidence: "80%",
        risk: "Low",
        decisionScore: 80,
        decision: "Recommended",
      },
    ],
  });

  if (payload.options?.[0]?.id !== "option_c") {
    throw new Error(`expected tied recommended option to rank first, got ${payload.options?.[0]?.id || "none"}`);
  }

  console.log("PASS pdf-regression case=tied-winner-ranks-first");
}

function runLiveGeneratorImpactWithheldCase() {
  const payload = buildReportPayload({
    intakeId: "kh-impact-withheld",
    company: "Heuristic Co",
    owner: "Ops",
    decisionQuestion: "Should we publish heuristic impact as if it were a forecast?",
    expectedImpact: "+$340 / $1,000 over 45 days",
    recommendedOptionId: "option_b",
    options: [
      {
        id: "option_a",
        label: "A",
        summary: "Keep current pricing",
        expectedImpact: "+$150 / $1,000",
        confidence: "62%",
        risk: "Low",
        decisionScore: 60,
      },
      {
        id: "option_b",
        label: "B",
        summary: "Introduce annual migration fee",
        expectedImpact: "+$340 / $1,000",
        confidence: "74%",
        risk: "Medium",
        decisionScore: 100,
        decision: "Recommended",
      },
    ],
    forecast: {
      p10: 153,
      p50: 340,
      p90: 527,
      windowDays: 45,
    },
    packetV2: {
      packet_id: "dpk_impact_withheld",
      schema_version: "2.0.0",
      created_at: "2026-03-21T09:00:00.000Z",
      decision_type: "pricing_policy",
      company: "Heuristic Co",
      owner: "Ops",
      core: {
        question: "Should we publish heuristic impact as if it were a forecast?",
        options: [],
        recommendation: {
          option_id: "option_b",
          confidence_pct: 74,
          expected_delta_usd_45d: 340,
        },
        constraints: [],
        measurement: {},
        execution: { owner: "Ops", steps: [] },
        counterfactuals: [],
      },
      provenance: {
        runtime: { provider: "decidefyi", request_id: "req_impact_withheld", decided_at: "2026-03-21T09:00:00.000Z" },
        sources: [],
        generated_by: "krafthaus/live-case-generator",
      },
    },
  });

  if (payload.impactEstimateBacked !== false) {
    throw new Error(`expected live-generator payload to default to non-backed impact, got ${payload.impactEstimateBacked}`);
  }
  if (
    payload.expectedImpact !==
    "No numeric impact forecast attached. Recommendation is based on runtime score, confidence, and guardrails."
  ) {
    throw new Error(`expected unbacked impact summary, got "${payload.expectedImpact}"`);
  }
  if (payload.forecast?.p50 !== null) {
    throw new Error(`expected forecast p50 to be null when no numeric forecast is attached, got ${payload.forecast?.p50}`);
  }
  if (payload.options?.some((option) => option.expectedImpact !== "No forecast")) {
    throw new Error("expected option impact labels to show no numeric forecast for live-generator heuristic packets");
  }
  const firstPageText = (buildReportPages(payload)[0] || [])
    .filter((entry) => entry && entry.type === "text")
    .map((entry) => String(entry.text || ""));
  const firstPageCombined = firstPageText.join(" | ");
  if (firstPageCombined.includes("No forecast")) {
    throw new Error(`expected visible memo ranking to hide unbacked forecast labels, got "${firstPageCombined}"`);
  }
  if (payload.memoValidation?.status !== "ok") {
    throw new Error(`expected unbacked-impact memo validation to stay ok, got ${payload.memoValidation?.status}`);
  }

  console.log("PASS pdf-regression case=live-generator-impact-withheld");
}

function runPacketBackedForecastHydrationCase() {
  const payload = buildReportPayload({
    intakeId: "kh-packet-backed-forecast",
    company: "Forecast Co",
    owner: "Ops",
    decisionQuestion: "Should packet-backed forecast hydrate into the report payload?",
    recommendedOptionId: "option_b",
    options: [
      {
        id: "option_a",
        label: "A",
        summary: "Keep current migration policy",
        expectedImpact: "No forecast",
        expectedImpactUsd: 210,
        impactEstimateBacked: true,
        impactEstimateSource: "warehouse_forecast",
        confidence: "61%",
        risk: "Low",
        decisionScore: 60,
      },
      {
        id: "option_b",
        label: "B",
        summary: "Add assisted onboarding fee",
        expectedImpact: "+$340 / $1,000",
        expectedImpactUsd: 340,
        impactEstimateBacked: true,
        impactEstimateSource: "warehouse_forecast",
        confidence: "74%",
        risk: "Medium",
        decisionScore: 100,
        decision: "Recommended",
      },
      {
        id: "option_c",
        label: "C",
        summary: "Limit free onboarding to annual plans",
        expectedImpact: "+$280 / $1,000",
        expectedImpactUsd: 280,
        impactEstimateBacked: true,
        impactEstimateSource: "warehouse_forecast",
        confidence: "69%",
        risk: "Medium",
        decisionScore: 82,
      },
    ],
    packetV2: {
      packet_id: "dpk_packet_backed_forecast",
      schema_version: "2.0.0",
      created_at: "2026-03-21T11:00:00.000Z",
      decision_type: "pricing_policy",
      company: "Forecast Co",
      owner: "Ops",
      core: {
        question: "Should packet-backed forecast hydrate into the report payload?",
        options: [],
        recommendation: {
          option_id: "option_b",
          confidence_pct: 74,
          expected_delta_usd_45d: 340,
          expected_delta_backed: true,
          expected_delta_source: "warehouse_forecast",
          forecast: {
            p10: 210,
            p50: 340,
            p90: 470,
            window_days: 45,
            unit: "usd_per_1000_baseline",
          },
        },
        constraints: [],
        measurement: {},
        execution: { owner: "Ops", steps: [] },
        counterfactuals: [],
      },
      provenance: {
        runtime: { provider: "decidefyi", request_id: "req_packet_backed", decided_at: "2026-03-21T11:00:00.000Z" },
        sources: [],
        generated_by: "krafthaus/live-case-generator",
      },
    },
  });

  if (payload.impactEstimateBacked !== true) {
    throw new Error(`expected packet-backed impact flag to hydrate, got ${payload.impactEstimateBacked}`);
  }
  if (Number(payload.forecast?.p50) !== 340 || Number(payload.forecast?.p10) !== 210 || Number(payload.forecast?.p90) !== 470) {
    throw new Error(`expected packet-backed forecast 210/340/470, got ${payload.forecast?.p10}/${payload.forecast?.p50}/${payload.forecast?.p90}`);
  }

  console.log("PASS pdf-regression case=packet-backed-forecast-hydration");
}

function runNormalizedOptionRankingScaleCase() {
  const payload = buildReportPayload({
    intakeId: "kh-normalized-option-scale",
    company: "Scale Co",
    owner: "Growth PM",
    decisionQuestion: "Should we keep Starter at $19, raise it to $24, or default checkout to annual?",
    metricBaseline: "$1,000 baseline revenue reference",
    expectedImpact: "+$190 / $1,000 baseline revenue over 45 days",
    recommendedOptionId: "option_a",
    options: [
      {
        id: "option_a",
        label: "A",
        summary: "Keep Starter at $19 per month",
        expectedImpact: "+$1,690",
        expectedImpactUsd: 1690,
        impactEstimateBacked: true,
        confidence: "71%",
        risk: "Moderate",
        decisionScore: 100,
        decision: "Recommended",
      },
      {
        id: "option_b",
        label: "B",
        summary: "Raise Starter to $24 per month",
        expectedImpact: "+$2,140",
        expectedImpactUsd: 2140,
        impactEstimateBacked: true,
        confidence: "67%",
        risk: "Medium",
        decisionScore: 84,
      },
      {
        id: "option_c",
        label: "C",
        summary: "Keep $19 monthly starter and default checkout to annual",
        expectedImpact: "+$3,020",
        expectedImpactUsd: 3020,
        impactEstimateBacked: true,
        confidence: "63%",
        risk: "Medium",
        decisionScore: 77,
      },
    ],
    packetV2: {
      packet_id: "dpk_normalized_option_scale",
      schema_version: "2.1.0",
      created_at: "2026-03-24T12:00:00.000Z",
      decision_type: "pricing_policy",
      company: "Scale Co",
      owner: "Growth PM",
      core: {
        question: "Should we keep Starter at $19, raise it to $24, or default checkout to annual?",
        options: [],
        recommendation: {
          option_id: "option_a",
          confidence_pct: 71,
          expected_delta_usd_45d: 190,
          expected_delta_backed: true,
          expected_delta_source: "warehouse_forecast",
          forecast: {
            p10: 92,
            p50: 190,
            p90: 279,
            window_days: 45,
            unit: "usd_per_1000_baseline",
          },
        },
        constraints: [],
        measurement: {
          baseline: "$1,000 baseline revenue reference",
        },
        execution: { owner: "Growth PM", steps: [] },
        counterfactuals: [],
      },
      provenance: {
        runtime: { provider: "decidefyi", request_id: "req_normalized_scale", decided_at: "2026-03-24T12:00:00.000Z" },
        sources: [],
        generated_by: "krafthaus/live-case-generator",
      },
    },
  });

  const optionImpactLabels = payload.options.map((option) => String(option.impactLabel || option.expectedImpact || ""));
  if (optionImpactLabels.some((label) => label.includes("+$1,690") || label.includes("+$2,140") || label.includes("+$3,020"))) {
    throw new Error(`expected normalized option labels, got ${optionImpactLabels.join(" | ")}`);
  }
  if (!optionImpactLabels.includes("+$190 per $1,000 baseline revenue")) {
    throw new Error(`expected normalized winning option label, got ${optionImpactLabels.join(" | ")}`);
  }

  const pages = buildReportPages(payload);
  const firstPageText = (pages[0] || [])
    .filter((entry) => entry && entry.type === "text")
    .map((entry) => String(entry.text || ""));
  const combined = firstPageText.join(" | ");
  if (combined.includes("+$1,690") || combined.includes("+$2,140") || combined.includes("+$3,020")) {
    throw new Error(`expected memo option ranking to avoid absolute-impact labels on normalized brief, got "${combined}"`);
  }

  console.log("PASS pdf-regression case=normalized-option-ranking-scale");
}

function runPacketV21PrecedenceCase() {
  const payload = buildReportPayload({
    intakeId: "kh-packet-v21-precedence",
    company: "Loose Company",
    owner: "Loose Owner",
    decisionQuestion: "Should loose form fields override the packet?",
    recommendedOptionId: "option_a",
    recommendedCall: "Ship the loose option.",
    confidence: "41%",
    metricName: "Loose KPI",
    metricBaseline: "1.2%",
    metricTarget: ">= 1.5%",
    metricWindow: "14 days",
    metricSuccessThreshold: "Loose threshold",
    options: [
      {
        id: "option_a",
        label: "A",
        summary: "Loose option A",
        expectedImpact: "+$90 / $1,000",
        confidence: "41%",
        risk: "High",
        decisionScore: 60,
        decision: "Recommended",
      },
      {
        id: "option_b",
        label: "B",
        summary: "Loose option B",
        expectedImpact: "+$120 / $1,000",
        confidence: "55%",
        risk: "Medium",
        decisionScore: 72,
      },
    ],
    packetV2: {
      packet_id: "dpk_packet_v21_precedence",
      schema_version: "2.1.0",
      created_at: "2026-03-23T08:00:00.000Z",
      stage: "decided",
      decision_type: "pricing_policy",
      company: "Packet Company",
      owner: "Packet Owner",
      core: {
        question: "Should packet-backed fields win inside the report payload?",
        options: [
          {
            id: "option_a",
            label: "A",
            summary: "Keep current starter price",
            expected_delta_usd_45d: 210,
            expected_delta_backed: true,
            expected_delta_source: "warehouse_forecast",
            confidence_pct: 61,
            risk: "Low",
            score: 68,
          },
          {
            id: "option_b",
            label: "B",
            summary: "Raise starter price with annual default checkout",
            expected_delta_usd_45d: 340,
            expected_delta_backed: true,
            expected_delta_source: "warehouse_forecast",
            confidence_pct: 74,
            risk: "Medium",
            score: 92,
            forecast: {
              p10: 210,
              p50: 340,
              p90: 470,
              window_days: 45,
              unit: "usd_per_1000_baseline",
            },
          },
        ],
        recommendation: {
          option_id: "option_b",
          option_label: "B",
          call: "Ship the packet-backed pricing change.",
          confidence_pct: 74,
          expected_delta_usd_45d: 340,
          expected_delta_backed: true,
          expected_delta_source: "warehouse_forecast",
          forecast: {
            p10: 210,
            p50: 340,
            p90: 470,
            window_days: 45,
            unit: "usd_per_1000_baseline",
          },
        },
        constraints: [{ text: "Gross margin must stay above 80%." }],
        measurement: {
          metric_name: "Trial-to-paid conversion",
          baseline: "6.8%",
          target: ">= 7.4%",
          window: "45 days",
          success_threshold: ">= 7.4% with churn <= 2.0%",
        },
        execution: {
          owner: "Packet Owner",
          steps: ["Growth PM: launch the packet-backed pricing test this sprint."],
        },
        counterfactuals: [],
      },
      provenance: {
        runtime: {
          provider: "decidefyi",
          request_id: "req_packet_v21_precedence",
          decided_at: "2026-03-23T08:00:00.000Z",
        },
        sources: [],
        generated_by: "krafthaus/pilot-packet-compiler",
      },
    },
  });

  if (payload.company !== "Packet Company") {
    throw new Error(`expected packet company, got ${payload.company}`);
  }
  if (payload.owner !== "Packet Owner") {
    throw new Error(`expected packet owner, got ${payload.owner}`);
  }
  if (payload.decisionQuestion !== "Should packet-backed fields win inside the report payload?") {
    throw new Error(`expected packet question, got ${payload.decisionQuestion}`);
  }
  if (payload.recommendedOptionId !== "option_b") {
    throw new Error(`expected packet recommended option, got ${payload.recommendedOptionId}`);
  }
  if (payload.recommendedCall !== "Ship the packet-backed pricing change.") {
    throw new Error(`expected packet recommendation call, got ${payload.recommendedCall}`);
  }
  if (payload.measurementSpec?.metric !== "Trial-to-paid conversion") {
    throw new Error(`expected packet measurement metric, got ${payload.measurementSpec?.metric}`);
  }
  if (payload.measurementSpec?.baseline !== "6.8%") {
    throw new Error(`expected packet baseline, got ${payload.measurementSpec?.baseline}`);
  }
  if (payload.options?.[0]?.id !== "option_b") {
    throw new Error(`expected packet winning option first, got ${payload.options?.[0]?.id}`);
  }
  if (payload.packetV2?.schema_version !== "2.1.0") {
    throw new Error(`expected packet schema 2.1.0, got ${payload.packetV2?.schema_version}`);
  }
  if (payload.packetV2?.core?.recommendation?.option_id !== "option_b") {
    throw new Error(`expected packet recommendation hydration, got ${payload.packetV2?.core?.recommendation?.option_id}`);
  }

  console.log("PASS pdf-regression case=packet-v21-precedence");
}

function countPdfPagesInBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return 0;
  const matches = buffer.toString("latin1").match(/\/Type\s*\/Page\b/g);
  return Array.isArray(matches) ? matches.length : 0;
}

async function runMemoAuditPageCountCase() {
  const memoPayload = {
    intakeId: "kh-audit-page-count",
    company: "Signal Harbor",
    owner: "Revenue Strategy Lead",
    impactEstimateBacked: true,
    decisionQuestion: "Should we switch enterprise support to annual prepaid plans?",
    options: [
      {
        id: "option_a",
        label: "A",
        summary: "Keep monthly support billing",
        expectedImpact: "+$190 / $1,000",
        confidence: "62%",
        risk: "Medium",
      },
      {
        id: "option_b",
        label: "B",
        summary: "Move enterprise support to annual prepaid plans",
        expectedImpact: "+$340 / $1,000",
        confidence: "74%",
        risk: "Moderate",
        decision: "Recommended",
      },
      {
        id: "option_c",
        label: "C",
        summary: "Annual prepaid only for high-usage customers",
        expectedImpact: "+$280 / $1,000",
        confidence: "69%",
        risk: "Moderate",
      },
    ],
    recommendedOptionId: "option_b",
    verdict: "ship",
    recommendedCall: "Ship annual prepaid support for enterprise plans.",
    confidence: "74%",
    riskChecks: "No hard churn guardrail violation, SLA intact, margin floor passed",
    generatedAt: "2026-03-20 09:40 UTC",
    requestId: "req_audit_page_count_001",
    snapshotId: "lcs_regression_page_count",
    sourceDigests: new Array(14).fill(0).map((_, index) => `source-${index + 1}`),
    memoProofSnapshot: {
      lines: ["Strict contracts: PASS (5 checks, failed=none)."],
    },
    forecast: {
      p10: 153,
      p50: 340,
      p90: 527,
      windowDays: 45,
    },
    nextAction: {
      action: "Review annual prepaid support pilot results.",
      owner: "Revenue Strategy Lead",
      dueDate: "2026-05-04",
    },
    whyNow: ["Enterprise support margin is compressing under monthly invoicing."],
    guardrails: ["Churn must stay below 2.0%.", "SLA must remain above 95%."],
    uncertainties: ["Large customers may resist a full annual prepay change."],
  };

  const memoRender = await renderPilotReportPdf({
    ...memoPayload,
    reportMode: "memo",
  });
  const auditRender = await renderPilotReportPdf({
    ...memoPayload,
    reportMode: "audit",
    includeAuditAppendix: true,
    includeDiligenceAppendix: true,
  });

  const memoAuditPageCount = Number(memoRender.payload.__auditPageCount || 0);
  const actualAuditPageCount = countPdfPagesInBuffer(auditRender.buffer);

  if (!memoAuditPageCount) {
    throw new Error("expected memo payload to include hydrated audit page count");
  }
  if (memoAuditPageCount !== actualAuditPageCount) {
    throw new Error(`expected memo audit page count ${actualAuditPageCount}, got ${memoAuditPageCount}`);
  }

  console.log(`PASS pdf-regression case=memo-audit-page-count pages=${actualAuditPageCount}`);
}

async function main() {
  runExplicitMarginContractCase();
  runAuditPageCountPreservedCase();
  runMemoFooterStrictContractsConsistencyCase();
  runMemoOptionRankingWrapCase();
  runMemoOptionRankingRowHeightCase();
  runMemoOptionRankingFiveRowsCase();
  runMemoOptionRankingTextDownshiftCase();
  runMemoOptionRankingBadgeCenterCase();
  runMemoExecutiveActionFrameCase();
  runMemoOptionRankingSubtitleBaselineCase();
  runDecisionControlsTopThreeDisclosureCase();
  runComplexityBasedTimeSavedCase();
  runProvidedDecisionScoresPreservedCase();
  runWinningOptionConfidenceDrivesExecutiveConfidenceCase();
  runTiedWinnerRanksFirstCase();
  runLiveGeneratorImpactWithheldCase();
  runPacketBackedForecastHydrationCase();
  runNormalizedOptionRankingScaleCase();
  runPacketV21PrecedenceCase();
  await runMemoAuditPageCountCase();
  const fixtures = loadFixtures();
  const maxAllowedPages = Number.parseInt(process.env.PDF_REGRESSION_MAX_PAGES || "8", 10);
  let passed = 0;
  let failed = 0;
  let maxPagesObserved = 0;
  const failures = [];
  let overlapIssueCount = 0;
  let truncationIssueCount = 0;

  fixtures.forEach((fixture) => {
    const result = evaluateFixture(fixture);
    maxPagesObserved = Math.max(maxPagesObserved, result.pageCount);

    const pageOk = result.pageCount <= maxAllowedPages;
    const noTruncation = result.truncations.length === 0;
    const noOverlap = result.overlaps.length === 0;
    const contractOk = result.contractErrors.length === 0;

    if (pageOk && noTruncation && noOverlap && contractOk) {
      passed += 1;
      console.log(`PASS fixture=${result.fixtureId} pages=${result.pageCount}`);
      return;
    }

    failed += 1;
    overlapIssueCount += result.overlaps.length;
    truncationIssueCount += result.truncations.length;
    failures.push(result);
    console.error(`FAIL fixture=${result.fixtureId} pages=${result.pageCount} truncations=${result.truncations.length} overlaps=${result.overlaps.length} contract_errors=${result.contractErrors.length} max_allowed_pages=${maxAllowedPages}`);
  });

  console.log("");
  console.log(
    `PDF regression summary: total=${fixtures.length} passed=${passed} failed=${failed} max_pages_observed=${maxPagesObserved} overlap_issues=${overlapIssueCount} truncation_issues=${truncationIssueCount}`
  );

  if (failures.length) {
    failures.forEach((failure) => {
      failure.truncations.forEach((entry) => {
        console.error(`- ${failure.fixtureId} truncation page=${entry.page} text="${entry.text}"`);
      });
      failure.overlaps.slice(0, 5).forEach((entry) => {
        console.error(`- ${failure.fixtureId} overlap page=${entry.page} a="${entry.a}" b="${entry.b}"`);
      });
      failure.contractErrors.forEach((entry) => {
        console.error(`- ${failure.fixtureId} contract error: ${entry}`);
      });
    });
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`FAIL pdf-regression error=${error?.message || error}`);
  process.exit(1);
});
