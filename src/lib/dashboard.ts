import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AuditReport } from "./audit.js";

function looksLikeAuditReport(value: unknown): value is AuditReport {
  if (typeof value !== "object" || value === null) return false;
  const report = value as Record<string, unknown>;
  return (
    typeof report.toolVersion === "string" &&
    typeof report.startedAt === "string" &&
    typeof report.finishedAt === "string" &&
    Array.isArray(report.tables)
  );
}

/**
 * Reads every *.json file in `dir` that looks like an --audit-log report
 * (silently skipping anything else -- the directory might hold other files
 * too) and returns them sorted most-recent-first.
 */
export async function readAuditReports(dir: string): Promise<AuditReport[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }

  const reports: AuditReport[] = [];
  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue;
    try {
      const raw = await readFile(join(dir, entry), "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (looksLikeAuditReport(parsed)) reports.push(parsed);
    } catch {
      // Not valid JSON, or not readable -- not this function's job to report on that.
    }
  }

  return reports.sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
}

// Audit reports can contain arbitrary schema-derived strings (column names,
// connection strings) that end up interpolated into HTML below -- escape
// everything user/schema-controlled so the dashboard can't be used to inject
// markup into its own page.
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatTarget(target: AuditReport["target"]): string {
  if (target.type === "dry-run") return "dry run (nothing written)";
  if (target.type === "file") return `file: ${escapeHtml(target.path)}`;
  return `database: ${escapeHtml(target.connection)}`;
}

function targetTag(target: AuditReport["target"]): { label: string; cssClass: string } {
  if (target.type === "dry-run") return { label: "dry run", cssClass: "tag-dry" };
  if (target.type === "file") return { label: "file", cssClass: "tag-file" };
  return { label: "database", cssClass: "tag-db" };
}

function renderRun(report: AuditReport): string {
  const tableRows = report.tables
    .map(
      (t) => `
        <tr>
          <td>${escapeHtml(t.name)}</td>
          <td>${t.rowsWritten}</td>
          <td>${t.columnsMasked.length > 0 ? escapeHtml(t.columnsMasked.join(", ")) : '<span class="dim">none</span>'}</td>
        </tr>`
    )
    .join("");

  const tag = targetTag(report.target);

  return `
    <article class="run">
      <div class="run-head">
        <div class="run-time">${escapeHtml(new Date(report.startedAt).toLocaleString())}</div>
        <div class="run-tags">
          <span class="tag ${tag.cssClass}">${tag.label}</span>
          <span class="tag tag-duration">${report.durationMs}ms</span>
          ${report.forced ? '<span class="tag tag-forced">--force</span>' : ""}
        </div>
      </div>
      <div class="run-meta">
        <div><span class="meta-label">source</span><code>${escapeHtml(report.source)}</code></div>
        <div><span class="meta-label">target</span><code>${formatTarget(report.target)}</code></div>
        ${report.subset ? `<div><span class="meta-label">subset</span><code>${escapeHtml(JSON.stringify(report.subset))}</code></div>` : ""}
        <div><span class="meta-label">rows written</span><strong>${report.totalRowsWritten}</strong></div>
      </div>
      <table>
        <thead><tr><th>Table</th><th>Rows</th><th>Columns masked</th></tr></thead>
        <tbody>${tableRows || '<tr><td colspan="3" class="dim">no tables processed</td></tr>'}</tbody>
      </table>
    </article>`;
}

const STYLE = `
  :root {
    --bg: #f5f6fa; --card: #ffffff; --border: #e4e6ef; --text: #1a1d29; --muted: #6b7280;
    --accent: #4f46e5; --accent-soft: #eef2ff;
    --tag-db-bg: #dbeafe; --tag-db-fg: #1e40af;
    --tag-file-bg: #ede9fe; --tag-file-fg: #5b21b6;
    --tag-dry-bg: #d1fae5; --tag-dry-fg: #065f46;
    --tag-forced-bg: #fef3c7; --tag-forced-fg: #92400e;
    --tag-duration-bg: #f1f2f6; --tag-duration-fg: #4b5563;
    --thead-bg: #fafafe;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0e0f14; --card: #171922; --border: #262936; --text: #e7e8ee; --muted: #8b90a3;
      --accent: #818cf8; --accent-soft: #1e2036;
      --tag-db-bg: #1e2f52; --tag-db-fg: #93c5fd;
      --tag-file-bg: #2f2352; --tag-file-fg: #c4b5fd;
      --tag-dry-bg: #113328; --tag-dry-fg: #6ee7b7;
      --tag-forced-bg: #3a2c0e; --tag-forced-fg: #fcd34d;
      --tag-duration-bg: #20232e; --tag-duration-fg: #a7abba;
      --thead-bg: #1b1e29;
    }
  }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg); color: var(--text);
    margin: 0; padding: 2.5rem 1.5rem 4rem;
  }
  .page { max-width: 880px; margin: 0 auto; }
  .topbar { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1.75rem; }
  .brand { font-size: 1.35rem; font-weight: 700; letter-spacing: -0.02em; display: flex; align-items: center; gap: 0.5rem; }
  .brand-mark { color: var(--accent); font-size: 1.1rem; }
  .watching { color: var(--muted); font-size: 0.85rem; }
  .watching code { color: var(--text); }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.85em; }

  .stats { display: flex; gap: 0.75rem; margin-bottom: 1.75rem; flex-wrap: wrap; }
  .stat {
    flex: 1; min-width: 140px; background: var(--card); border: 1px solid var(--border);
    border-radius: 12px; padding: 0.9rem 1.1rem;
  }
  .stat-value { display: block; font-size: 1.5rem; font-weight: 700; color: var(--accent); }
  .stat-label { display: block; font-size: 0.78rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; margin-top: 0.15rem; }

  .empty {
    color: var(--muted); padding: 3rem 1.5rem; text-align: center;
    border: 1.5px dashed var(--border); border-radius: 14px; background: var(--card);
  }
  .empty code { background: var(--accent-soft); padding: 0.15rem 0.4rem; border-radius: 5px; }

  .run {
    background: var(--card); border: 1px solid var(--border); border-radius: 14px;
    padding: 1.25rem 1.4rem; margin-bottom: 1rem;
    box-shadow: 0 1px 2px rgba(16, 24, 40, 0.04);
    transition: box-shadow 0.15s ease, transform 0.15s ease;
  }
  .run:hover { box-shadow: 0 4px 14px rgba(16, 24, 40, 0.08); transform: translateY(-1px); }
  .run-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 0.85rem; }
  .run-time { font-weight: 600; font-size: 0.95rem; }
  .run-tags { display: flex; gap: 0.4rem; flex-wrap: wrap; }
  .tag { font-size: 0.72rem; font-weight: 600; border-radius: 999px; padding: 0.2rem 0.6rem; letter-spacing: 0.01em; }
  .tag-db { background: var(--tag-db-bg); color: var(--tag-db-fg); }
  .tag-file { background: var(--tag-file-bg); color: var(--tag-file-fg); }
  .tag-dry { background: var(--tag-dry-bg); color: var(--tag-dry-fg); }
  .tag-forced { background: var(--tag-forced-bg); color: var(--tag-forced-fg); }
  .tag-duration { background: var(--tag-duration-bg); color: var(--tag-duration-fg); }

  .run-meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0.5rem 1.5rem; margin-bottom: 1rem; font-size: 0.85rem; }
  .meta-label { display: block; color: var(--muted); font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 0.15rem; }

  table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
  thead { background: var(--thead-bg); }
  th { text-align: left; padding: 0.5rem 0.6rem; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); font-weight: 600; }
  td { text-align: left; padding: 0.5rem 0.6rem; border-top: 1px solid var(--border); }
  .dim { color: var(--muted); font-style: italic; }
`;

/**
 * Renders the full dashboard page for a list of audit reports (already
 * sorted by the caller). Pure string generation -- no I/O -- so it's cheap
 * to unit test independent of the HTTP server or filesystem.
 */
export function renderDashboardHtml(reports: AuditReport[], dir: string): string {
  const stats =
    reports.length > 0
      ? `<div class="stats">
          <div class="stat"><span class="stat-value">${reports.length}</span><span class="stat-label">run${reports.length === 1 ? "" : "s"}</span></div>
          <div class="stat"><span class="stat-value">${reports.reduce((sum, r) => sum + r.totalRowsWritten, 0)}</span><span class="stat-label">rows masked</span></div>
          <div class="stat"><span class="stat-value">${escapeHtml(new Date(reports[0].startedAt).toLocaleString())}</span><span class="stat-label">last run</span></div>
        </div>`
      : "";

  const body =
    reports.length === 0
      ? `<div class="empty">No audit reports found in <code>${escapeHtml(dir)}</code>.<br>Run <code>pgcloak mask --audit-log &lt;file&gt;.json</code> to generate one.</div>`
      : `<div class="runs">${reports.map(renderRun).join("")}</div>`;

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>pgcloak dashboard</title>
  <style>${STYLE}</style>
</head>
<body>
  <div class="page">
    <div class="topbar">
      <div class="brand"><span class="brand-mark">&#9670;</span> pgcloak dashboard</div>
      <div class="watching">watching <code>${escapeHtml(dir)}</code></div>
    </div>
    ${stats}
    ${body}
  </div>
</body>
</html>`;
}
