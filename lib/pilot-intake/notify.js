const { asString } = require("../http");
const { RESEND_EMAIL_ENDPOINT } = require("./constants");
const { parseNotesContext } = require("./validation");

function getResendApiKey() {
  return asString(process.env.KRAFTHAUS_RESEND_API_KEY || process.env.RESEND_API_KEY);
}

function getNotifyConfig() {
  const resendApiKey = getResendApiKey();
  const from = asString(process.env.KRAFTHAUS_NOTIFY_EMAIL_FROM);
  const toRaw = asString(process.env.KRAFTHAUS_NOTIFY_EMAIL_TO);
  const recipients = toRaw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const subjectPrefix = asString(process.env.KRAFTHAUS_NOTIFY_EMAIL_SUBJECT_PREFIX) || "Krafthaus decision request";

  const configured = Boolean(resendApiKey && from && recipients.length);
  const partiallyConfigured = Boolean(resendApiKey || from || recipients.length) && !configured;
  return { resendApiKey, from, recipients, subjectPrefix, configured, partiallyConfigured };
}

function getLifecycleNotifyConfig() {
  const resendApiKey = getResendApiKey();
  const from = asString(process.env.KRAFTHAUS_CLIENT_EMAIL_FROM || process.env.KRAFTHAUS_NOTIFY_EMAIL_FROM);
  const replyTo = asString(process.env.KRAFTHAUS_CLIENT_EMAIL_REPLY_TO);
  const subjectPrefix = asString(process.env.KRAFTHAUS_CLIENT_EMAIL_SUBJECT_PREFIX) || "Krafthaus update";
  const configured = Boolean(resendApiKey && from);
  const partiallyConfigured = Boolean(resendApiKey || from) && !configured;
  return { resendApiKey, from, replyTo, subjectPrefix, configured, partiallyConfigured };
}

function splitIntakeContent(payload = {}) {
  const parsed = parseNotesContext(payload.notes);
  const question = asString(payload.decisionQuestion || parsed.question || payload.notes);
  const context = payload.context && typeof payload.context === "object" ? payload.context : parsed.context;
  return {
    question,
    context: context && typeof context === "object" ? context : null,
  };
}

function buildContextSummaryLines(payload = {}) {
  const content = splitIntakeContent(payload);
  const context = content.context;
  if (!context) return [];

  const options = Array.isArray(context.options) ? context.options : [];
  const optionLines = options.slice(0, 6).map((value, idx) => `  ${String.fromCharCode(65 + idx)}) ${asString(value)}`);
  const companyData = Array.isArray(context.company_data)
    ? context.company_data
    : asString(context.internal_data_notes || context.internal_data)
        .split(/\n+/)
        .map((line) => asString(line))
        .filter(Boolean);
  const companyDataLines = companyData.slice(0, 8).map((value, idx) => `  ${idx + 1}) ${asString(value)}`);
  return [
    context.kpi_metric ? `KPI metric: ${asString(context.kpi_metric)}` : "",
    context.kpi_baseline ? `KPI baseline: ${asString(context.kpi_baseline)}` : "",
    context.kpi_target ? `KPI target: ${asString(context.kpi_target)}` : "",
    context.constraint ? `Constraint: ${asString(context.constraint)}` : "",
    companyDataLines.length ? "Internal company data:" : "",
    ...companyDataLines,
    options.length ? "Options:" : "",
    ...optionLines,
  ].filter(Boolean);
}

function buildNotificationText({ intakeId, submittedAt, payload, storageResult }) {
  const { question } = splitIntakeContent(payload);
  const contextLines = buildContextSummaryLines(payload);
  return [
    "New Krafthaus decision request",
    "",
    `Decision ID: ${intakeId}`,
    `Submitted at: ${submittedAt}`,
    `Company: ${payload.company}`,
    `Email: ${payload.email}`,
    `Decision type: ${payload.decisionType}`,
    `Decision analyses requested: ${payload.kpiBriefCount}`,
    `Option readiness: ${payload.optionReadiness || "ready"}`,
    payload.targetDate ? `Target date: ${payload.targetDate}` : "",
    `Source: ${payload.source || "unknown"}`,
    `Stored: ${storageResult.stored ? "yes" : "no"} (${storageResult.mode})`,
    "",
    "Decision question:",
    question || "-",
    ...(contextLines.length ? [""] : []),
    ...contextLines,
  ].join("\n");
}

async function sendViaResend({ resendApiKey, from, to, subject, text, replyTo }) {
  const payload = {
    from,
    to: Array.isArray(to) ? to : [to],
    subject,
    text,
  };
  if (replyTo) {
    payload.reply_to = replyTo;
  }

  const response = await fetch(RESEND_EMAIL_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${resendApiKey}`,
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    return { ok: false, status: response.status, reason: await response.text() };
  }

  const json = await response.json().catch(() => ({}));
  return { ok: true, id: asString(json.id) };
}

async function notifyPilotIntake({ intakeId, submittedAt, payload, storageResult }) {
  const config = getNotifyConfig();

  if (!config.configured) {
    if (config.partiallyConfigured) {
      console.error(
        "[pilot-intake] notification misconfigured: set KRAFTHAUS_NOTIFY_EMAIL_TO, KRAFTHAUS_NOTIFY_EMAIL_FROM, and RESEND_API_KEY"
      );
    }
    return { notified: false, mode: "off" };
  }

  const subject = `${config.subjectPrefix}: ${payload.company} (${payload.decisionType}, ${payload.kpiBriefCount} decision${
    Number(payload.kpiBriefCount) === 1 ? "" : "s"
  })`;
  const text = buildNotificationText({ intakeId, submittedAt, payload, storageResult });

  try {
    const sendResult = await sendViaResend({
      resendApiKey: config.resendApiKey,
      from: config.from,
      to: config.recipients,
      subject,
      text,
    });
    if (!sendResult.ok) {
      console.error("[pilot-intake] notify failed", sendResult.status, sendResult.reason);
      return { notified: false, mode: "resend" };
    }
  } catch (error) {
    console.error("[pilot-intake] notify error", error?.message || error);
    return { notified: false, mode: "resend" };
  }

  return { notified: true, mode: "resend" };
}

function buildSubmitterConfirmationMessage({ intakeId, submittedAt, payload, workspaceUrl }) {
  const companyLabel = asString(payload?.company, "your team");
  const kpiLabel = Number.isFinite(Number(payload?.kpiBriefCount)) ? Number(payload.kpiBriefCount) : 1;
  const targetDate = asString(payload?.targetDate);
  const { question } = splitIntakeContent(payload || {});

  const lines = [
    `Hi ${companyLabel},`,
    "",
    `Your Krafthaus decision packet is ready in the workspace.`,
    "",
    `Decision ID: ${intakeId}`,
    `Submitted at: ${submittedAt}`,
    `Decision analyses requested: ${kpiLabel}`,
    targetDate ? `Target decision date: ${targetDate}` : "",
    "",
    workspaceUrl ? `Log in to workspace to review it: ${workspaceUrl}` : "Log in to workspace to review it.",
    "Once credits are confirmed, the run starts and the memo unlocks exactly 60 minutes later.",
    "",
    "Submitted decision question:",
    question || "-",
    "",
    "Krafthaus",
  ];

  return lines.filter(Boolean).join("\n");
}

async function notifyPilotSubmitter({ intakeId, submittedAt, payload, workspaceUrl }) {
  const recipient = asString(payload?.email);
  if (!recipient) {
    return { notified: false, mode: "off", skipped: "missing_email" };
  }

  const config = getLifecycleNotifyConfig();
  if (!config.configured) {
    if (config.partiallyConfigured) {
      console.error(
        "[pilot-intake] submitter notify misconfigured: set RESEND_API_KEY and KRAFTHAUS_CLIENT_EMAIL_FROM (or KRAFTHAUS_NOTIFY_EMAIL_FROM)"
      );
    }
    return { notified: false, mode: "off" };
  }

  const subject = `${config.subjectPrefix}: packet ready (${intakeId})`;
  const text = buildSubmitterConfirmationMessage({
    intakeId,
    submittedAt,
    payload,
    workspaceUrl,
  });

  try {
    const sendResult = await sendViaResend({
      resendApiKey: config.resendApiKey,
      from: config.from,
      to: [recipient],
      subject,
      text,
      replyTo: config.replyTo,
    });

    if (!sendResult.ok) {
      console.error("[pilot-intake] submitter notify failed", sendResult.status, sendResult.reason);
      return { notified: false, mode: "resend" };
    }
  } catch (error) {
    console.error("[pilot-intake] submitter notify error", error?.message || error);
    return { notified: false, mode: "resend" };
  }

  return { notified: true, mode: "resend" };
}

function buildLifecycleMessage({ lifecycleType, intakeId, company, kpiBriefCount, paymentLink, workspaceUrl }) {
  const companyLabel = asString(company, "your team");
  const intakeLabel = asString(intakeId, "pending");
  const kpiLabel = Number.isFinite(Number(kpiBriefCount)) ? Number(kpiBriefCount) : 1;
  const lifecycle = asString(lifecycleType).toLowerCase();

  if (lifecycle === "scope_confirmed") {
    return {
      subjectSuffix: `${companyLabel} · packet confirmed`,
      text: [
        `Hi ${companyLabel},`,
        "",
        `Your decision packet is confirmed for decision ${intakeLabel} (${kpiLabel} decision analys${kpiLabel === 1 ? "is" : "es"}).`,
        "",
        workspaceUrl
          ? `Log in to workspace to review it and continue the run: ${workspaceUrl}`
          : "Log in to workspace to review it and continue the run.",
        paymentLink ? `If needed, credit checkout is available here: ${paymentLink}` : "",
        "",
        "Once credits are confirmed, the run starts and the memo unlocks exactly 60 minutes later.",
        "",
        "Krafthaus",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  if (lifecycle === "payment_confirmed") {
    return {
      subjectSuffix: `${companyLabel} · credits confirmed`,
      text: [
        `Hi ${companyLabel},`,
        "",
        `Credits are confirmed for decision ${intakeLabel}.`,
        "The decision run is now live. Expect the memo and audit trace exactly 60 minutes after run start.",
        workspaceUrl
          ? `Log in to workspace to track the live run: ${workspaceUrl}`
          : "Log in to workspace to track the live run.",
        "",
        "Krafthaus",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  if (lifecycle === "delivered") {
    return {
      subjectSuffix: `${companyLabel} · memo ready`,
      text: [
        `Hi ${companyLabel},`,
        "",
        `Your decision memo for decision ${intakeLabel} is ready.`,
        workspaceUrl
          ? `Log in to workspace to review it: ${workspaceUrl}`
          : "Log in to workspace to review it.",
        "",
        "Reply directly if you want to queue the next decision analysis in this cycle.",
        "",
        "Krafthaus",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  return null;
}

async function notifyPilotLifecycle({
  lifecycleType,
  intakeId,
  company,
  kpiBriefCount,
  email,
  paymentLink,
  workspaceUrl,
}) {
  const recipient = asString(email);
  if (!recipient) {
    return { notified: false, mode: "off", skipped: "missing_email" };
  }

  const message = buildLifecycleMessage({
    lifecycleType,
    intakeId,
    company,
    kpiBriefCount,
    paymentLink,
    workspaceUrl,
  });
  if (!message) {
    return { notified: false, mode: "off", skipped: "unsupported_lifecycle_type" };
  }

  const config = getLifecycleNotifyConfig();
  if (!config.configured) {
    if (config.partiallyConfigured) {
      console.error(
        "[pilot-intake] lifecycle notify misconfigured: set RESEND_API_KEY and KRAFTHAUS_CLIENT_EMAIL_FROM (or KRAFTHAUS_NOTIFY_EMAIL_FROM)"
      );
    }
    return { notified: false, mode: "off" };
  }

  try {
    const sendResult = await sendViaResend({
      resendApiKey: config.resendApiKey,
      from: config.from,
      to: [recipient],
      subject: `${config.subjectPrefix}: ${message.subjectSuffix}`,
      text: message.text,
      replyTo: config.replyTo,
    });

    if (!sendResult.ok) {
      console.error("[pilot-intake] lifecycle notify failed", sendResult.status, sendResult.reason);
      return { notified: false, mode: "resend" };
    }
  } catch (error) {
    console.error("[pilot-intake] lifecycle notify error", error?.message || error);
    return { notified: false, mode: "resend" };
  }

  return { notified: true, mode: "resend" };
}

module.exports = {
  notifyPilotIntake,
  notifyPilotSubmitter,
  notifyPilotLifecycle,
};
