const { randomBytes } = require("crypto");

const ALPHA = "abcdefghijklmnopqrstuvwxyz";

function toDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  const parsed = new Date(value || Date.now());
  if (!Number.isNaN(parsed.getTime())) return parsed;
  return new Date();
}

function compactDate(value) {
  const date = toDate(value);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function randomLetters(length = 5) {
  const size = Math.max(1, Number(length) || 5);
  const bytes = randomBytes(size);
  let out = "";
  for (let i = 0; i < size; i += 1) out += ALPHA[bytes[i] % ALPHA.length];
  return out;
}

function makeReportId(value) {
  return `kh${compactDate(value)}${randomLetters(5)}`;
}

function makeSnapshotId(value) {
  return `sn${compactDate(value)}${randomLetters(5)}`;
}

module.exports = {
  compactDate,
  makeReportId,
  makeSnapshotId,
  randomLetters,
};
