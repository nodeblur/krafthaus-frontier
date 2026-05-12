#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const katex = require("katex");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, "..");
const SOURCE = path.join(ROOT, "docs", "decision-packets-kpi-critical-product-decisions.md");
const OUTPUT = path.join(
  ROOT,
  "research",
  "decision-packets-kpi-critical-product-decisions",
  "krafthaus-decision-packets-research-paper.pdf"
);

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function slugify(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function renderInline(value) {
  const input = String(value || "");
  const parts = [];
  const mathPattern = /\\\((.+?)\\\)/g;
  let lastIndex = 0;
  let match;

  while ((match = mathPattern.exec(input))) {
    parts.push(renderTextInline(input.slice(lastIndex, match.index)));
    parts.push(renderMath(match[1], false));
    lastIndex = mathPattern.lastIndex;
  }

  parts.push(renderTextInline(input.slice(lastIndex)));
  return parts.join("");
}

function renderTextInline(value) {
  let html = escapeHtml(value);
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  return html;
}

function renderMath(source, displayMode) {
  try {
    return katex.renderToString(source, {
      displayMode,
      throwOnError: false,
      strict: "ignore",
      trust: false,
      output: "htmlAndMathml",
    });
  } catch (error) {
    return displayMode
      ? `<pre>${escapeHtml(source)}</pre>`
      : `<span class="math-inline">${escapeHtml(source)}</span>`;
  }
}

function parseMarkdown(markdown) {
  const rawLines = markdown.replace(/\r/g, "").split("\n");
  const title = rawLines.find((line) => line.startsWith("# "))?.replace(/^#\s+/, "").trim() || "Krafthaus Thesis";
  const metadata = [];
  const bodyLines = [];
  let reachedBody = false;

  rawLines.forEach((line) => {
    if (line.startsWith("# ")) return;
    if (!reachedBody) {
      const match = line.match(/^\*\*([^:]+):\*\*\s*(.+)$/);
      if (match) {
        metadata.push({ label: match[1], value: match[2] });
        return;
      }
      if (line.trim().startsWith("## ")) reachedBody = true;
      if (!line.trim()) return;
    }
    bodyLines.push(line);
  });

  const html = [];
  const headings = [];
  let paragraph = [];
  let listType = "";
  let inMath = false;
  let mathLines = [];
  let blockquote = [];

  function closeList() {
    if (!listType) return;
    html.push(`</${listType}>`);
    listType = "";
  }

  function flushParagraph() {
    if (!paragraph.length) return;
    closeList();
    html.push(`<p>${renderInline(paragraph.join(" "))}</p>`);
    paragraph = [];
  }

  function flushBlockquote() {
    if (!blockquote.length) return;
    flushParagraph();
    closeList();
    const text = blockquote.join(" ");
    const proposition = /^Proposition\s+\d+/i.test(text);
    html.push(`<blockquote${proposition ? ' class="proposition"' : ""}>${renderInline(text)}</blockquote>`);
    blockquote = [];
  }

  function flushMath() {
    if (!mathLines.length) return;
    flushParagraph();
    closeList();
    html.push(`<figure class="equation">${renderMath(mathLines.join("\n"), true)}</figure>`);
    mathLines = [];
  }

  bodyLines.forEach((raw) => {
    const line = raw.trim();

    if (line === "$$") {
      if (inMath) {
        inMath = false;
        flushMath();
        return;
      }
      flushParagraph();
      flushBlockquote();
      closeList();
      inMath = true;
      mathLines = [];
      return;
    }

    if (inMath) {
      mathLines.push(raw);
      return;
    }

    if (!line) {
      flushParagraph();
      flushBlockquote();
      closeList();
      return;
    }

    if (line === "---") {
      flushParagraph();
      flushBlockquote();
      closeList();
      html.push("<hr />");
      return;
    }

    if (line.startsWith("> ")) {
      flushParagraph();
      blockquote.push(line.replace(/^>\s+/, ""));
      return;
    }

    const headingMatch = line.match(/^(#{2,4})\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      flushBlockquote();
      closeList();
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      const id = slugify(text);
      if (level === 2) headings.push({ id, text });
      html.push(`<h${level} id="${id}">${renderInline(text)}</h${level}>`);
      return;
    }

    const bulletMatch = line.match(/^-\s+(.+)$/);
    if (bulletMatch) {
      flushParagraph();
      flushBlockquote();
      if (listType && listType !== "ul") closeList();
      if (!listType) {
        listType = "ul";
        html.push("<ul>");
      }
      html.push(`<li>${renderInline(bulletMatch[1])}</li>`);
      return;
    }

    const numberMatch = line.match(/^(\d+)\.\s+(.+)$/);
    if (numberMatch) {
      flushParagraph();
      flushBlockquote();
      if (listType && listType !== "ol") closeList();
      if (!listType) {
        listType = "ol";
        html.push("<ol>");
      }
      html.push(`<li>${renderInline(numberMatch[2])}</li>`);
      return;
    }

    paragraph.push(line);
  });

  flushParagraph();
  flushBlockquote();
  closeList();

  return { title, metadata, headings, body: html.join("\n") };
}

function buildHtml({ title, metadata, headings, body }) {
  const katexCss = fs.readFileSync(require.resolve("katex/dist/katex.min.css"), "utf8");
  const metadataHtml = metadata
    .map((item) => `<div><dt>${escapeHtml(item.label)}</dt><dd>${renderInline(item.value)}</dd></div>`)
    .join("\n");
  const toc = headings
    .filter((item) => !/^references$/i.test(item.text))
    .map((item) => `<li><a href="#${item.id}">${escapeHtml(item.text)}</a></li>`)
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    ${katexCss}

    @page {
      size: A4;
      margin: 20mm 20mm 21mm;
    }

    * {
      box-sizing: border-box;
    }

    html {
      color: #171a20;
      font-family: Georgia, "Times New Roman", serif;
      font-size: 10.8pt;
      line-height: 1.46;
    }

    body {
      margin: 0;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    a {
      color: inherit;
      text-decoration: none;
    }

    .title-page {
      break-after: page;
      min-height: 247mm;
      padding-top: 16mm;
      position: relative;
    }

    .kicker {
      color: #6b7280;
      font-family: "Helvetica Neue", Arial, sans-serif;
      font-size: 8.5pt;
      font-weight: 700;
      letter-spacing: 0.18em;
      margin-bottom: 28mm;
      text-transform: uppercase;
    }

    h1 {
      color: #0e172a;
      font-size: 28pt;
      font-weight: 700;
      letter-spacing: -0.03em;
      line-height: 1.08;
      margin: 0 0 10mm;
      max-width: 160mm;
    }

    .title-rule {
      background: linear-gradient(90deg, #10264d, #e8601c 45%, rgba(16, 38, 77, 0));
      height: 2.5pt;
      margin: 0 0 10mm;
      width: 96mm;
    }

    .title-thesis {
      color: #374151;
      font-size: 13.5pt;
      line-height: 1.55;
      max-width: 154mm;
    }

    .meta-grid {
      border-top: 0.75pt solid #d9dee8;
      bottom: 10mm;
      display: grid;
      gap: 4mm 9mm;
      grid-template-columns: 1fr 1fr;
      left: 0;
      padding-top: 7mm;
      position: absolute;
      right: 0;
    }

    .meta-grid div {
      break-inside: avoid;
    }

    .meta-grid dt {
      color: #667085;
      font-family: "Helvetica Neue", Arial, sans-serif;
      font-size: 7.6pt;
      font-weight: 700;
      letter-spacing: 0.12em;
      margin-bottom: 1.5mm;
      text-transform: uppercase;
    }

    .meta-grid dd {
      color: #111827;
      font-size: 10.2pt;
      margin: 0;
    }

    .toc {
      break-after: page;
      padding-top: 8mm;
    }

    .toc h2 {
      border: 0;
      font-size: 16pt;
      margin-top: 0;
      padding-top: 0;
    }

    .toc ol {
      columns: 2;
      column-gap: 15mm;
      counter-reset: toc;
      list-style: none;
      margin: 8mm 0 0;
      padding: 0;
    }

    .toc li {
      break-inside: avoid;
      color: #24324a;
      margin: 0 0 2.8mm;
      padding-left: 8mm;
      position: relative;
    }

    .toc li::before {
      color: #8b94a7;
      content: counter(toc, decimal-leading-zero);
      counter-increment: toc;
      font-family: "Helvetica Neue", Arial, sans-serif;
      font-size: 7.5pt;
      font-weight: 700;
      left: 0;
      position: absolute;
      top: 0.8mm;
    }

    h2 {
      border-top: 0.75pt solid #d9dee8;
      color: #0e172a;
      font-size: 16.5pt;
      letter-spacing: -0.015em;
      line-height: 1.18;
      margin: 12mm 0 4mm;
      padding-top: 6mm;
    }

    .paper-body > h2:first-child {
      border-top: 0;
      margin-top: 0;
      padding-top: 0;
    }

    #references {
      border-top: 0;
      break-before: page;
      margin-top: 0;
      padding-top: 0;
      page-break-before: always;
    }

    h3 {
      color: #1f2937;
      font-size: 12.5pt;
      line-height: 1.25;
      margin: 6mm 0 2.5mm;
    }

    p {
      hyphens: auto;
      margin: 0 0 3.8mm;
      orphans: 3;
      text-align: justify;
      widows: 3;
    }

    ul,
    ol {
      margin: 0 0 4.2mm 7mm;
      padding: 0;
    }

    li {
      margin-bottom: 1.5mm;
      padding-left: 1.5mm;
    }

    strong {
      color: #0f172a;
      font-weight: 700;
    }

    code,
    .math-inline {
      background: #f4f6f8;
      border: 0.5pt solid #e5e9f0;
      border-radius: 3pt;
      color: #10264d;
      font-family: "SFMono-Regular", Menlo, Consolas, monospace;
      font-size: 0.88em;
      padding: 0 2.2pt;
    }

    .katex {
      color: #10264d;
      font-size: 1.02em;
    }

    .equation {
      background: #f8fafc;
      border: 0.75pt solid #dce3ef;
      border-left: 3pt solid #10264d;
      break-inside: avoid;
      margin: 5mm 0 6mm;
      padding: 4mm 5mm;
    }

    .equation .katex-display {
      margin: 0;
      overflow: visible;
      padding: 0;
    }

    blockquote {
      background: #fffaf6;
      border-left: 3pt solid #e8601c;
      break-inside: avoid;
      color: #233044;
      margin: 5mm 0;
      padding: 3.5mm 5mm;
    }

    blockquote.proposition {
      background: #f5f9ff;
      border-left-color: #10264d;
    }

    hr {
      border: 0;
      border-top: 0.75pt solid #d9dee8;
      margin: 7mm 0;
    }

    h2 + p,
    h3 + p {
      break-before: avoid;
    }

    h2,
    h3,
    .equation,
    blockquote {
      break-inside: avoid;
    }

    .paper-body {
      counter-reset: section;
    }

    .paper-body h2:not(#references)::before {
      color: #8b94a7;
      content: "";
    }
  </style>
</head>
<body>
  <section class="title-page">
    <div class="kicker">Krafthaus Public Thesis</div>
    <h1>${escapeHtml(title)}</h1>
    <div class="title-rule"></div>
    <p class="title-thesis">A formal design-science account of how Krafthaus converts ambiguous product deliberation into accountable decision packets, decision memos, and audit traces.</p>
    <dl class="meta-grid">${metadataHtml}</dl>
  </section>
  <section class="toc">
    <h2>Contents</h2>
    <ol>${toc}</ol>
  </section>
  <main class="paper-body">
    ${body}
  </main>
</body>
</html>`;
}

async function main() {
  const markdown = fs.readFileSync(SOURCE, "utf8");
  const parsed = parseMarkdown(markdown);
  const html = buildHtml(parsed);

  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1240, height: 1754 } });
    await page.setContent(html, { waitUntil: "networkidle" });
    await page.pdf({
      path: OUTPUT,
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: `<div></div>`,
      footerTemplate: `
        <div style="font-family: Helvetica, Arial, sans-serif; font-size: 7.5px; color: #8b94a7; width: 100%; padding: 0 20mm; display: flex; justify-content: space-between;">
          <span>Krafthaus Thesis</span>
          <span><span class="pageNumber"></span> / <span class="totalPages"></span></span>
        </div>
      `,
      margin: { top: "20mm", right: "20mm", bottom: "21mm", left: "20mm" },
    });
  } finally {
    await browser.close();
  }

  console.log(`Generated ${path.relative(ROOT, OUTPUT)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
