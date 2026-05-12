(function initKrafthausAppUtils(global) {
  function asString(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function safeParse(json) {
    try {
      return JSON.parse(json);
    } catch {
      return null;
    }
  }

  function parseTimestamp(ts) {
    const ms = new Date(ts).getTime();
    return Number.isFinite(ms) ? ms : null;
  }

  function formatTimestamp(ts) {
    if (!ts) return "";
    const date = new Date(ts);
    return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  function formatDateYmd(value) {
    const raw = asString(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return "-";
    const date = new Date(`${raw}T00:00:00`);
    if (!Number.isFinite(date.getTime())) return raw;
    return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  }

  function formatReplyByDate() {
    return "60m ETA";
  }

  function truncateText(value, maxLen) {
    const text = asString(value);
    if (!text) return "-";
    if (text.length <= maxLen) return text;
    return `${text.slice(0, Math.max(0, maxLen - 1)).trimEnd()}...`;
  }

  function formatDuration(hours) {
    if (hours == null || !Number.isFinite(hours)) return "--";
    if (hours < 48) {
      const roundedHours = Math.max(1, Math.round(hours));
      return `${roundedHours} hour${roundedHours === 1 ? "" : "s"}`;
    }
    const days = hours / 24;
    const roundedDays = days < 10 ? Math.round(days * 10) / 10 : Math.round(days);
    return `${roundedDays} day${roundedDays === 1 ? "" : "s"}`;
  }

  function formatSignedPercent(value) {
    if (value == null || !Number.isFinite(value)) return "--";
    const rounded = Math.round(value);
    if (rounded === 0) return "0%";
    return `${rounded > 0 ? "+" : ""}${rounded}%`;
  }

  function formatPointDelta(value) {
    if (value == null || !Number.isFinite(value)) return "--";
    const rounded = Math.round(value);
    return `${rounded > 0 ? "+" : ""}${rounded} pts`;
  }

  global.KrafthausAppUtils = {
    asString,
    safeParse,
    parseTimestamp,
    formatTimestamp,
    formatDateYmd,
    formatReplyByDate,
    truncateText,
    formatDuration,
    formatSignedPercent,
    formatPointDelta,
  };
})(window);
