const { asString } = require("../http");

const DEFAULT_TARGET_DATE_OFFSET_DAYS = 7;

function toTargetDateYmd(baseValue = "", offsetDays = DEFAULT_TARGET_DATE_OFFSET_DAYS) {
  const parsedDate = new Date(asString(baseValue) || Date.now());
  const targetDate = Number.isFinite(parsedDate.getTime()) ? parsedDate : new Date();
  targetDate.setUTCDate(targetDate.getUTCDate() + Math.max(0, Math.round(Number(offsetDays) || 0)));
  return targetDate.toISOString().slice(0, 10);
}

function resolveTargetDate(value, baseValue = "") {
  const normalized = asString(value);
  if (normalized) return normalized;
  return toTargetDateYmd(baseValue);
}

module.exports = {
  DEFAULT_TARGET_DATE_OFFSET_DAYS,
  toTargetDateYmd,
  resolveTargetDate,
};
