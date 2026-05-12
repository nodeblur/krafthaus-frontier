import {
  Connection,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "https://esm.sh/@solana/web3.js@1.98.4?bundle";

const DEVNET_RPC_URL = "https://api.devnet.solana.com";
const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const DEFAULTS = Object.freeze({
  proposalName: "Release milestone grant to Firedancer analytics contributor",
  daoName: "Helios DAO Treasury",
  solAmount: "48",
  riskLevel: "medium",
  evidenceLevel: "strong",
  quorumSigned: true,
  budgetWithinPolicy: true,
  recipientVerified: true,
});

const form = document.getElementById("gate-form");
const demoSection = document.getElementById("demo");
const resultPanel = document.querySelector(".result-panel");
const resetButton = document.getElementById("reset-demo");
const scenarioButtons = Array.from(document.querySelectorAll("[data-scenario]"));
const verdictLabel = document.getElementById("verdict-label");
const confidenceLabel = document.getElementById("confidence-label");
const edgeLabel = document.getElementById("edge-label");
const hashLabel = document.getElementById("hash-label");
const memoLabel = document.getElementById("memo-label");
const reasonList = document.getElementById("reason-list");
const packetOutput = document.getElementById("packet-output");
const packetSection = document.querySelector(".packet-section");
const anchorButton = document.getElementById("anchor-button");
const copyButton = document.getElementById("copy-packet");
const walletStatus = document.getElementById("wallet-status");
const explorerLink = document.getElementById("explorer-link");
const formStatus = document.getElementById("gate-form-status");
const validatedFields = {
  proposalName: document.getElementById("proposal-name"),
  daoName: document.getElementById("dao-name"),
  solAmount: document.getElementById("sol-amount"),
};
const fieldFeedback = {
  proposalName: document.getElementById("proposal-name-feedback"),
  daoName: document.getElementById("dao-name-feedback"),
  solAmount: document.getElementById("sol-amount-feedback"),
};

const connection = new Connection(DEVNET_RPC_URL, "confirmed");
let currentPacket = null;

const ACTION_RELEVANCE_TERMS = [
  "agent",
  "anchor",
  "dao",
  "devnet",
  "execution",
  "firedancer",
  "governance",
  "grant",
  "memo",
  "multisig",
  "payout",
  "proposal",
  "quorum",
  "refund",
  "sol",
  "solana",
  "stake",
  "treasury",
  "validator",
  "wallet",
];

const SCENARIOS = Object.freeze({
  approve: {
    ...DEFAULTS,
  },
  defer: {
    ...DEFAULTS,
    evidenceLevel: "usable",
    quorumSigned: false,
  },
  block: {
    ...DEFAULTS,
    solAmount: "250",
    riskLevel: "high",
    evidenceLevel: "thin",
    recipientVerified: false,
  },
});

function asText(value, fallback = "") {
  const text = typeof value === "string" ? value.trim() : "";
  return text || fallback;
}

function wordCount(value) {
  return value.split(/\s+/).filter(Boolean).length;
}

function looksExecutionRelevant(value) {
  const lowerValue = value.toLowerCase();
  return ACTION_RELEVANCE_TERMS.some((term) => lowerValue.includes(term));
}

function formatSolAmount(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return "";
  return Number.isInteger(parsed) ? String(parsed) : String(parsed).replace(/\.?0+$/, "");
}

function stableCopy(value) {
  if (Array.isArray(value)) return value.map(stableCopy);
  if (!value || typeof value !== "object") return value;
  return Object.keys(value)
    .sort()
    .reduce((result, key) => {
      result[key] = stableCopy(value[key]);
      return result;
    }, {});
}

function stableStringify(value) {
  return JSON.stringify(stableCopy(value));
}

async function sha256Hex(value) {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function readRawForm() {
  const data = new FormData(form);
  return {
    proposalName: asText(data.get("proposalName")),
    daoName: asText(data.get("daoName")),
    solAmount: asText(data.get("solAmount")),
    riskLevel: asText(data.get("riskLevel"), DEFAULTS.riskLevel),
    evidenceLevel: asText(data.get("evidenceLevel"), DEFAULTS.evidenceLevel),
    quorumSigned: data.get("quorumSigned") === "on",
    budgetWithinPolicy: data.get("budgetWithinPolicy") === "on",
    recipientVerified: data.get("recipientVerified") === "on",
  };
}

function normalizeInput(input) {
  return {
    ...input,
    solAmount: formatSolAmount(input.solAmount),
  };
}

function validateInput(input) {
  const errors = {};
  const warnings = {};
  const amount = Number(input.solAmount);

  if (!input.proposalName) {
    errors.proposalName = "Add the action this gate is approving, deferring, or blocking.";
  } else if (wordCount(input.proposalName) < 3) {
    errors.proposalName = "Describe a concrete execution action, not a placeholder.";
  } else if (!looksExecutionRelevant(input.proposalName)) {
    warnings.proposalName =
      "This action looks generic. The packet will run, but review whether it is a Solana execution request.";
  }

  if (!input.daoName) {
    errors.daoName = "Add the owner or DAO responsible for this action.";
  }

  if (!input.solAmount) {
    errors.solAmount = "Add the SOL amount for this gated action.";
  } else if (!Number.isFinite(amount)) {
    errors.solAmount = "Enter a numeric SOL amount.";
  } else if (amount <= 0) {
    errors.solAmount = "Enter a SOL amount greater than 0.";
  }

  return { errors, warnings };
}

function hasMessages(messages) {
  return Object.keys(messages).length > 0;
}

function renderValidation(validation, { focusInvalid = false } = {}) {
  const { errors, warnings } = validation;
  let firstInvalidField = null;

  Object.entries(validatedFields).forEach(([name, field]) => {
    const fieldGroup = field?.closest(".field-group");
    const feedback = fieldFeedback[name];
    const error = errors[name];
    const warning = warnings[name];

    field?.setAttribute("aria-invalid", error ? "true" : "false");
    fieldGroup?.classList.toggle("is-invalid", Boolean(error));
    fieldGroup?.classList.toggle("is-warning", !error && Boolean(warning));

    if (feedback) {
      feedback.textContent = error || warning || "";
      feedback.hidden = !error && !warning;
      feedback.classList.toggle("is-error", Boolean(error));
      feedback.classList.toggle("is-warning", !error && Boolean(warning));
    }

    if (error && !firstInvalidField) firstInvalidField = field;
  });

  if (formStatus) {
    const hasErrors = hasMessages(errors);
    const hasWarnings = hasMessages(warnings);
    formStatus.hidden = !hasErrors && !hasWarnings;
    formStatus.classList.toggle("is-error", hasErrors);
    formStatus.classList.toggle("is-warning", !hasErrors && hasWarnings);
    formStatus.textContent = hasErrors
      ? "Fix the highlighted fields before generating a new packet."
      : hasWarnings
        ? "Packet generated. Review the highlighted warning before treating it as submission-ready."
        : "";
  }

  if (focusInvalid && firstInvalidField) {
    firstInvalidField.focus({ preventScroll: false });
  }
}

function validateForm(options = {}) {
  const rawInput = readRawForm();
  const validation = validateInput(rawInput);
  renderValidation(validation, options);
  return {
    input: normalizeInput(rawInput),
    isValid: !hasMessages(validation.errors),
    validation,
  };
}

function scoreInput(input) {
  const riskPenalty = { low: 6, medium: 16, high: 32 }[input.riskLevel] ?? 16;
  const evidenceScore = { thin: 28, usable: 52, strong: 74 }[input.evidenceLevel] ?? 52;
  const policyScore =
    (input.quorumSigned ? 13 : -24) +
    (input.budgetWithinPolicy ? 13 : -24) +
    (input.recipientVerified ? 12 : -28);
  const amountPenalty = Math.min(18, Math.round(Number(input.solAmount) / 18));
  const rawScore = 48 + evidenceScore + policyScore - riskPenalty - amountPenalty;
  const normalizedScore = Math.max(0, Math.min(100, Math.round(rawScore / 1.55)));
  const decisionEdge = Math.round(normalizedScore - 57);

  let verdict = "APPROVE";
  if (normalizedScore < 50 || !input.recipientVerified) verdict = "BLOCK";
  else if (normalizedScore < 70 || !input.quorumSigned || !input.budgetWithinPolicy) verdict = "DEFER";

  const confidence = Math.max(38, Math.min(94, normalizedScore + (input.evidenceLevel === "strong" ? 4 : -2)));
  return { normalizedScore, decisionEdge, verdict, confidence };
}

function buildReasons(input, score) {
  const reasons = [];
  if (input.quorumSigned) reasons.push("Governance approval is present before execution.");
  else reasons.push("Missing quorum creates an execution blocker.");

  if (input.budgetWithinPolicy) reasons.push("Treasury amount fits the configured policy window.");
  else reasons.push("Amount needs policy-owner review before wallet signing.");

  if (input.recipientVerified) reasons.push("Recipient identity and wallet verification passed.");
  else reasons.push("Recipient verification failed, so the gate blocks execution.");

  if (input.evidenceLevel === "strong") reasons.push("Evidence quality supports an auditable decision packet.");
  if (input.riskLevel === "high") reasons.push("High execution risk lowers confidence and requires rollback planning.");
  if (score.verdict === "APPROVE") reasons.push("The action can proceed with the decision hash attached to the Solana memo.");
  return reasons;
}

async function buildPacket(input) {
  const score = scoreInput(input);
  const reasons = buildReasons(input, score);
  const deterministicPacket = {
    packet_version: "frontier_solana_gate_v1",
    project: "Krafthaus + Decide",
    chain_context: {
      chain: "solana",
      cluster: "devnet",
      anchor_program: "spl_memo",
      memo_program_id: MEMO_PROGRAM_ID.toBase58(),
    },
    decision_request: {
      owner: input.daoName,
      action: input.proposalName,
      value: `${input.solAmount} SOL`,
      requested_execution: "treasury_payout",
    },
    policy_checks: {
      quorum_signed: input.quorumSigned,
      budget_within_policy: input.budgetWithinPolicy,
      recipient_verified: input.recipientVerified,
      evidence_quality: input.evidenceLevel,
      execution_risk: input.riskLevel,
    },
    decide_runtime: {
      verdict: score.verdict,
      confidence_pct: score.confidence,
      decision_score: score.normalizedScore,
      decision_edge_points: score.decisionEdge,
      reasons,
    },
    krafthaus_operator_output: {
      memo_type: "execution_gate",
      operator_call:
        score.verdict === "APPROVE"
          ? "Proceed only with packet hash anchored in transaction memo."
          : score.verdict === "DEFER"
            ? "Pause and resolve failed policy checks before wallet signing."
            : "Block execution until a new packet clears the gate.",
      rollback_trigger: "Freeze follow-on payouts if post-execution evidence contradicts packet assumptions.",
    },
  };
  const hash = await sha256Hex(stableStringify(deterministicPacket));
  const memo = `decide-krafthaus:frontier:v1:${score.verdict}:${hash.slice(0, 32)}`;
  return {
    ...deterministicPacket,
    generated_at: new Date().toISOString(),
    packet_hash_sha256: hash,
    solana_anchor: {
      cluster: "devnet",
      memo,
      explorer_url_template: "https://explorer.solana.com/tx/{signature}?cluster=devnet",
    },
  };
}

function shortHash(hash) {
  if (!hash || hash.length < 16) return "pending";
  return `${hash.slice(0, 8)}...${hash.slice(-8)}`;
}

function setWalletStatus(message, variant = "") {
  walletStatus.textContent = message;
  walletStatus.hidden = !message;
  walletStatus.classList.remove("is-error", "is-ok");
  if (variant) walletStatus.classList.add(variant);
}

function renderPacket(packet) {
  currentPacket = packet;
  resultPanel.dataset.verdict = packet.decide_runtime.verdict;
  verdictLabel.textContent = packet.decide_runtime.verdict;
  confidenceLabel.textContent = `${packet.decide_runtime.confidence_pct}% confidence`;
  edgeLabel.textContent =
    packet.decide_runtime.decision_edge_points >= 0
      ? `+${packet.decide_runtime.decision_edge_points} pts`
      : `${packet.decide_runtime.decision_edge_points} pts`;
  hashLabel.textContent = shortHash(packet.packet_hash_sha256);
  memoLabel.textContent = packet.solana_anchor.memo;
  reasonList.innerHTML = "";
  packet.decide_runtime.reasons.forEach((reason) => {
    const item = document.createElement("div");
    item.className = "reason-item";
    item.textContent = reason;
    reasonList.appendChild(item);
  });
  packetOutput.textContent = JSON.stringify(packet, null, 2);
  explorerLink.hidden = true;
  explorerLink.href = "#";
  setWalletStatus("");
}

async function runGate(options = {}) {
  const { input, isValid } = validateForm(options);
  if (!isValid) {
    setWalletStatus("Packet not generated. Fix the highlighted fields and run the gate again.", "is-error");
    return false;
  }

  const packet = await buildPacket(input);
  renderPacket(packet);
  renderValidation(validateInput(readRawForm()));
  return true;
}

function getSolanaProvider() {
  const provider = window.solana;
  if (provider && provider.isPhantom) return provider;
  return null;
}

async function anchorCurrentPacket() {
  if (!(await runGate({ focusInvalid: true }))) return;
  const provider = getSolanaProvider();
  if (!provider) {
    setWalletStatus("Phantom wallet was not detected. Packet JSON is still ready to submit or inspect.", "is-error");
    return;
  }

  anchorButton.disabled = true;
  setWalletStatus("Opening wallet and preparing devnet Memo transaction...");

  try {
    const connectResult = await provider.connect();
    const publicKey = connectResult.publicKey || provider.publicKey;
    const latestBlockhash = await connection.getLatestBlockhash("confirmed");
    const instruction = new TransactionInstruction({
      keys: [],
      programId: MEMO_PROGRAM_ID,
      data: new TextEncoder().encode(currentPacket.solana_anchor.memo),
    });
    const transaction = new Transaction().add(instruction);
    transaction.feePayer = publicKey;
    transaction.recentBlockhash = latestBlockhash.blockhash;

    let signature = "";
    if (typeof provider.signAndSendTransaction === "function") {
      const result = await provider.signAndSendTransaction(transaction);
      signature = typeof result === "string" ? result : result?.signature;
    } else {
      const signed = await provider.signTransaction(transaction);
      signature = await connection.sendRawTransaction(signed.serialize());
    }

    if (!signature) throw new Error("Wallet did not return a transaction signature.");
    await connection.confirmTransaction(
      {
        signature,
        blockhash: latestBlockhash.blockhash,
        lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
      },
      "confirmed"
    );

    const explorerUrl = currentPacket.solana_anchor.explorer_url_template.replace("{signature}", signature);
    explorerLink.href = explorerUrl;
    explorerLink.hidden = false;
    setWalletStatus(`Anchored by ${publicKey.toBase58().slice(0, 4)}...${publicKey.toBase58().slice(-4)} on devnet.`, "is-ok");
  } catch (error) {
    const message = error && error.message ? error.message : "Devnet anchor failed.";
    setWalletStatus(message, "is-error");
  } finally {
    anchorButton.disabled = false;
  }
}

async function copyPacket() {
  if (!(await runGate({ focusInvalid: true }))) return;
  const packetJson = JSON.stringify(currentPacket, null, 2);
  try {
    await writeClipboardText(packetJson);
    setWalletStatus("Packet JSON copied.", "is-ok");
  } catch (error) {
    selectPacketOutput();
    setWalletStatus("Copy was blocked, so the JSON artifact is selected. Press Command+C or Ctrl+C to copy.", "is-error");
  }
}

async function writeClipboardText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch (error) {
      void error;
    }
  }

  const textArea = document.createElement("textarea");
  textArea.value = text;
  textArea.setAttribute("readonly", "");
  textArea.style.position = "fixed";
  textArea.style.left = "-9999px";
  textArea.style.top = "0";
  document.body.appendChild(textArea);
  textArea.focus();
  textArea.select();

  try {
    if (!document.execCommand("copy")) {
      throw new Error("Copy command was blocked.");
    }
  } finally {
    textArea.remove();
  }
}

function selectPacketOutput() {
  const selection = window.getSelection();
  if (!selection) return;

  const range = document.createRange();
  range.selectNodeContents(packetOutput);
  selection.removeAllRanges();
  selection.addRange(range);
  packetOutput.focus({ preventScroll: true });
}

function resetForm() {
  applyScenarioValues(DEFAULTS);
  setActiveScenario("approve");
  runGate();
}

function applyScenarioValues(values) {
  Object.entries(values).forEach(([key, value]) => {
    const field = form.elements[key];
    if (!field) return;
    if (field.type === "checkbox") field.checked = Boolean(value);
    else field.value = value;
  });
}

function setActiveScenario(name = "") {
  scenarioButtons.forEach((button) => {
    button.classList.toggle("is-active", button.dataset.scenario === name);
  });
}

function applyScenario(name) {
  const scenario = SCENARIOS[name];
  if (!scenario) return;
  applyScenarioValues(scenario);
  setActiveScenario(name);
  runGate();
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  runGate({ focusInvalid: true });
});

form.addEventListener("change", (event) => {
  setActiveScenario("");
  const target = event.target;
  if (target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && target.type === "checkbox")) {
    runGate();
  } else {
    validateForm();
  }
});

form.addEventListener("input", () => {
  setActiveScenario("");
  const { isValid } = validateForm();
  if (isValid && walletStatus.textContent.startsWith("Packet not generated.")) {
    setWalletStatus("");
  }
});

resetButton.addEventListener("click", resetForm);
anchorButton.addEventListener("click", anchorCurrentPacket);
copyButton.addEventListener("click", copyPacket);
scenarioButtons.forEach((button) => {
  button.addEventListener("click", () => {
    applyScenario(button.dataset.scenario);
  });
});

document.querySelectorAll("[data-scroll-demo]").forEach((control) => {
  control.addEventListener("click", () => {
    demoSection?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
});

document.querySelectorAll("[data-scroll-packet]").forEach((control) => {
  control.addEventListener("click", () => {
    packetSection?.scrollIntoView({ behavior: "smooth", block: "start" });
    packetOutput?.focus({ preventScroll: true });
  });
});

runGate();
