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

function renderRun(report: AuditReport): string {
  const tableRows = report.tables
    .map(
      (t) => `
        <tr>
          <td>${escapeHtml(t.name)}</td>
          <td>${t.rowsWritten}</td>
          <td>${t.columnsMasked.length > 0 ? escapeHtml(t.columnsMasked.join(", ")) : "none"}</td>
        </tr>`
    )
    .join("");

  const flags = [report.target.type, report.forced ? "--force" : null].filter(Boolean).join(", ");

  return `
    <div class="run">
      <div class="run-head">${escapeHtml(new Date(report.startedAt).toLocaleString())} (${report.durationMs}ms, ${flags})</div>
      <table class="meta-table">
        <tr><td>source</td><td>${escapeHtml(report.source)}</td></tr>
        <tr><td>target</td><td>${formatTarget(report.target)}</td></tr>
        ${report.subset ? `<tr><td>subset</td><td>${escapeHtml(JSON.stringify(report.subset))}</td></tr>` : ""}
        <tr><td>rows written</td><td>${report.totalRowsWritten}</td></tr>
      </table>
      <table>
        <thead><tr><th>table</th><th>rows</th><th>columns masked</th></tr></thead>
        <tbody>${tableRows || '<tr><td colspan="3">no tables processed</td></tr>'}</tbody>
      </table>
    </div>`;
}

const STYLE = `
  body { font-family: Verdana, Geneva, sans-serif; background: #fff; color: #222; margin: 0; padding: 1.5rem; font-size: 13px; }
  @media (prefers-color-scheme: dark) {
    body { background: #1e1e1e; color: #ccc; }
    a { color: #8ab4f8; }
    table, .run { border-color: #444 !important; }
    thead { background: #2a2a2a !important; }
  }
  h1 { font-size: 1.1rem; font-weight: bold; margin: 0 0 0.25rem; }
  .watching { color: #666; margin: 0 0 1rem; }
  .empty { color: #666; padding: 1rem; border: 1px solid #ccc; }
  .run { border: 1px solid #ccc; padding: 0.6rem 0.8rem; margin-bottom: 0.75rem; }
  .run-head { font-weight: bold; margin-bottom: 0.5rem; }
  table { border-collapse: collapse; width: 100%; margin-bottom: 0.5rem; }
  .meta-table td:first-child { color: #666; width: 1%; white-space: nowrap; padding-right: 1rem; }
  th, td { text-align: left; padding: 0.2rem 0.4rem; border: 1px solid #ddd; vertical-align: top; }
  thead { background: #f0f0f0; }
`;

/**
 * Renders the full dashboard page for a list of audit reports (already
 * sorted by the caller). Pure string generation -- no I/O -- so it's cheap
 * to unit test independent of the HTTP server or filesystem.
 */
export function renderDashboardHtml(reports: AuditReport[], dir: string): string {
  const summary =
    reports.length > 0
      ? `<p class="watching">${reports.length} run(s), ${reports.reduce((sum, r) => sum + r.totalRowsWritten, 0)} total rows masked, last run ${escapeHtml(new Date(reports[0].startedAt).toLocaleString())}</p>`
      : "";

  const body =
    reports.length === 0
      ? `<div class="empty">No audit reports found in <code>${escapeHtml(dir)}</code>.<br>Run <code>pgcloak mask --audit-log &lt;file&gt;.json</code> to generate one.</div>`
      : reports.map(renderRun).join("");

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>pgcloak dashboard</title>
  <style>${STYLE}</style>
</head>
<body>
  <h1>pgcloak dashboard</h1>
  <p class="watching">watching ${escapeHtml(dir)}</p>
  ${summary}
  ${body}
</body>
</html>`;
}
