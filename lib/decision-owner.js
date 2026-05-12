const { asString } = require("./http");

const PLACEHOLDER_OWNERS = new Set(["decision owner", "pm / product ops owner", "assigned kpi owner"]);
const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "yahoo.com",
  "proton.me",
  "protonmail.com",
]);

function collapseWhitespace(value = "") {
  return asString(value).replace(/\s+/g, " ").trim();
}

function titleizeTokenString(value = "") {
  return collapseWhitespace(value)
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((token) => token.charAt(0).toUpperCase() + token.slice(1))
    .join(" ");
}

function isPlaceholderOwner(value = "") {
  return PLACEHOLDER_OWNERS.has(collapseWhitespace(value).toLowerCase());
}

function normalizeOwnerCandidate(value = "") {
  const normalized = collapseWhitespace(value);
  if (!normalized || isPlaceholderOwner(normalized)) return "";
  return normalized;
}

function inferOwnerRole({ decisionType = "", metricName = "" } = {}) {
  const combined = `${collapseWhitespace(decisionType)} ${collapseWhitespace(metricName)}`.toLowerCase();
  if (/(pricing|price|billing|revenue|mrr|arr|arpu|monetization|usage|overage|packaging|subscription|plan)/.test(combined)) {
    return "Pricing lead";
  }
  if (/(feature|roadmap|product|ship|delivery|backlog|activation|engagement|retention|churn|adoption|onboarding|nps)/.test(combined)) {
    return "Product lead";
  }
  if (/(growth|gtm|go[- ]?to[- ]?market|pipeline|signup|acquisition|conversion|campaign|sales|marketing)/.test(combined)) {
    return "Growth lead";
  }
  if (/(ops|operation|support|policy|sla|incident|risk|compliance|governance|cost|margin|utilization|throughput)/.test(combined)) {
    return "Operations lead";
  }
  return "";
}

function normalizeTeamLabel(value = "") {
  const normalized = collapseWhitespace(value);
  if (!normalized) return "";
  return titleizeTokenString(normalized);
}

function isFunctionalTeamLabel(value = "") {
  return /(pricing|growth|revenue|product|ops|operations|support|billing|marketing|sales|success|retention|acquisition|activation|onboarding|finance)/i.test(
    collapseWhitespace(value)
  );
}

function endsWithOwnerLikeRole(value = "") {
  return /(lead|owner|ops|operations|growth|pricing|product|support|marketing|sales)$/i.test(collapseWhitespace(value));
}

function deriveLabelFromEmail(email = "") {
  const normalized = collapseWhitespace(email).toLowerCase();
  if (!normalized || !normalized.includes("@")) return "";
  const [localPart, domainPart] = normalized.split("@");
  const domainRoot = asString(domainPart).split(".")[0];
  if (domainRoot && !FREE_EMAIL_DOMAINS.has(domainPart)) {
    return titleizeTokenString(domainRoot);
  }
  if (localPart) {
    return titleizeTokenString(localPart);
  }
  return "";
}

function deriveDecisionOwner(input = {}) {
  const explicitCandidates = [
    input.owner,
    input.executionOwner,
    input.context?.owner,
    input.context?.decision_owner,
    input.context?.decisionOwner,
  ];
  for (const candidate of explicitCandidates) {
    const normalized = normalizeOwnerCandidate(candidate);
    if (normalized) return normalized;
  }

  const teamLabel = normalizeTeamLabel(
    input.teamLabel || input.context?.team_label || input.context?.teamLabel || input.company
  );
  if (teamLabel && isFunctionalTeamLabel(teamLabel)) {
    return teamLabel;
  }

  const role = inferOwnerRole({
    decisionType: input.decisionType,
    metricName: input.metricName || input.context?.kpi_metric,
  });
  if (role) {
    return role;
  }

  if (teamLabel) {
    return endsWithOwnerLikeRole(teamLabel) ? teamLabel : `${teamLabel} lead`;
  }

  const emailLabel = deriveLabelFromEmail(input.email);
  if (emailLabel) {
    return `${emailLabel} lead`;
  }

  return "Assigned KPI owner";
}

function applyDerivedDecisionOwner(packet = {}, input = {}) {
  const basePacket = packet && typeof packet === "object" ? packet : {};
  const baseCore = basePacket.core && typeof basePacket.core === "object" ? basePacket.core : {};
  const baseExecution = baseCore.execution && typeof baseCore.execution === "object" ? baseCore.execution : {};
  const owner = deriveDecisionOwner({
    owner: basePacket.owner,
    executionOwner: baseExecution.owner,
    company: basePacket.company || input.company,
    email: input.email,
    teamLabel: input.teamLabel,
    decisionType: basePacket.decision_type || input.decisionType,
    metricName: baseCore.measurement?.metric_name || input.metricName,
    context: input.context,
  });

  return {
    ...basePacket,
    owner,
    core: {
      ...baseCore,
      execution: {
        ...baseExecution,
        owner,
      },
    },
  };
}

module.exports = {
  applyDerivedDecisionOwner,
  deriveDecisionOwner,
  inferOwnerRole,
};
