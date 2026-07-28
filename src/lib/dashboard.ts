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

// <details>/<summary> gives real click-to-expand/collapse behavior natively,
// with no client-side JS needed for that part.
function renderRun(report: AuditReport): string {
  const tableRows = report.tables
    .map(
      (t) => `
        <tr>
          <td>${escapeHtml(t.name)}</td>
          <td>${t.rowsWritten}</td>
          <td>${t.columnsMasked.length > 0 ? escapeHtml(t.columnsMasked.join(", ")) : "<em>none</em>"}</td>
        </tr>`
    )
    .join("");

  return `
    <details class="run" open>
      <summary>
        <span class="run-time">${escapeHtml(new Date(report.startedAt).toLocaleString())}</span>
        <span class="badge">${report.durationMs}ms</span>
        ${report.forced ? '<span class="badge badge-warn">--force</span>' : ""}
      </summary>
      <p class="meta">
        <strong>Source:</strong> ${escapeHtml(report.source)}<br>
        <strong>Target:</strong> ${formatTarget(report.target)}<br>
        <strong>Total rows written:</strong> ${report.totalRowsWritten}
        ${report.subset ? `<br><strong>Subset:</strong> ${escapeHtml(JSON.stringify(report.subset))}` : ""}
      </p>
      <table>
        <thead><tr><th>Table</th><th>Rows</th><th>Columns masked</th></tr></thead>
        <tbody>${tableRows || '<tr><td colspan="3"><em>no tables processed</em></td></tr>'}</tbody>
      </table>
    </details>`;
}

const STYLE = `
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 900px; margin: 2rem auto; padding: 0 1rem; color: #1a1a1a; }
  h1 { font-size: 1.5rem; }
  .toolbar { display: flex; align-items: center; gap: 0.75rem; margin: 1rem 0; font-size: 0.85rem; color: #444; }
  .toolbar input[type="text"] { flex: 1; padding: 0.4rem 0.6rem; border: 1px solid #ccc; border-radius: 6px; font-size: 0.85rem; }
  .empty { color: #666; padding: 2rem; text-align: center; border: 1px dashed #ccc; border-radius: 8px; }
  .run { border: 1px solid #ddd; border-radius: 8px; padding: 1rem 1.25rem; margin-bottom: 1rem; }
  .run summary { display: flex; align-items: center; gap: 0.5rem; cursor: pointer; font-weight: 600; font-size: 1rem; }
  .badge { font-size: 0.75rem; background: #eee; border-radius: 4px; padding: 0.15rem 0.5rem; font-weight: normal; }
  .badge-warn { background: #fde68a; }
  .meta { color: #444; font-size: 0.9rem; }
  table { width: 100%; border-collapse: collapse; margin-top: 0.5rem; font-size: 0.85rem; }
  th, td { text-align: left; padding: 0.35rem 0.5rem; border-bottom: 1px solid #eee; }
`;

// Filtering and auto-refresh are plain DOM/localStorage script -- no
// client-side re-render of report data, so there's no render logic
// duplicated between server and browser.
const SCRIPT = `
  document.getElementById('filter').addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    document.querySelectorAll('.run').forEach((run) => {
      run.style.display = run.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
  });

  const AUTO_REFRESH_KEY = 'pgcloak-dashboard-autorefresh';
  const REFRESH_SECONDS = 5;
  const checkbox = document.getElementById('autorefresh');
  const countdownEl = document.getElementById('countdown');
  let secondsLeft = REFRESH_SECONDS;

  checkbox.checked = localStorage.getItem(AUTO_REFRESH_KEY) !== 'off';
  checkbox.addEventListener('change', () => {
    localStorage.setItem(AUTO_REFRESH_KEY, checkbox.checked ? 'on' : 'off');
    secondsLeft = REFRESH_SECONDS;
  });

  setInterval(() => {
    if (!checkbox.checked) { countdownEl.textContent = 'paused'; return; }
    secondsLeft -= 1;
    if (secondsLeft <= 0) { location.reload(); return; }
    countdownEl.textContent = 'refreshing in ' + secondsLeft + 's';
  }, 1000);
`;

/**
 * Renders the full dashboard page for a list of audit reports (already
 * sorted by the caller). Pure string generation -- no I/O -- so it's cheap
 * to unit test independent of the HTTP server or filesystem.
 */
export function renderDashboardHtml(reports: AuditReport[], dir: string): string {
  const body =
    reports.length === 0
      ? `<div class="empty">No audit reports found in <code>${escapeHtml(dir)}</code>.<br>Run <code>pgcloak mask --audit-log &lt;file&gt;.json</code> to generate one.</div>`
      : reports.map(renderRun).join("");

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>pgcloak dashboard</title>
  <style>${STYLE}</style>
</head>
<body>
  <h1>pgcloak dashboard</h1>
  <p class="meta">Watching <code>${escapeHtml(dir)}</code> -- ${reports.length} run(s) found.</p>
  <div class="toolbar">
    <input type="text" id="filter" placeholder="Filter by source, target, table, or column...">
    <label><input type="checkbox" id="autorefresh"> auto-refresh</label>
    <span id="countdown"></span>
  </div>
  ${body}
  <script>${SCRIPT}</script>
</body>
</html>`;
}
