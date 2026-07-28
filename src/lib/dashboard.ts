import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AuditReport, MaskedColumn } from "./audit.js";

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

// Tolerates audit-log files written before columnsMasked held per-column
// transformer info (plain string[] rather than {column, transformer}[]).
function normalizeColumnsMasked(columnsMasked: unknown[]): MaskedColumn[] {
  return columnsMasked.map((entry) =>
    typeof entry === "string" ? { column: entry, transformer: "" } : (entry as MaskedColumn)
  );
}

function normalizeReport(report: AuditReport): AuditReport {
  return {
    ...report,
    tables: report.tables.map((t) => ({
      ...t,
      columnsMasked: normalizeColumnsMasked(t.columnsMasked as unknown[]),
    })),
  };
}

// <details>/<summary> gives real click-to-expand/collapse behavior natively,
// with no client-side JS needed for that part. Each table row carries
// data-run-index/data-table-index so the click-for-detail script (see SCRIPT
// below) can look up the full column/transformer breakdown without
// re-parsing anything rendered here.
function renderRun(report: AuditReport, runIndex: number): string {
  const tableRows = report.tables
    .map((t, tableIndex) => {
      const columnNames = t.columnsMasked.map((c) => c.column).join(", ") || "<em>none</em>";
      return `
        <tr class="table-row" data-run-index="${runIndex}" data-table-index="${tableIndex}">
          <td>${escapeHtml(t.name)}</td>
          <td>${t.rowsWritten}</td>
          <td>${t.columnsMasked.length > 0 ? escapeHtml(columnNames) : columnNames}</td>
        </tr>`;
    })
    .join("");

  return `
    <details class="run" open data-started-at="${escapeHtml(report.startedAt)}" data-rows="${report.totalRowsWritten}" data-duration="${report.durationMs}">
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
  .toolbar { display: flex; align-items: center; gap: 0.6rem; margin: 1rem 0; font-size: 0.85rem; }
  .toolbar input[type="text"] { flex: 1; padding: 0.4rem 0.6rem; border: 1px solid #ccc; border-radius: 6px; font-size: 0.85rem; }
  .toolbar select, .toolbar button { padding: 0.4rem 0.6rem; border: 1px solid #ccc; border-radius: 6px; font-size: 0.85rem; background: #fafafa; cursor: pointer; }
  .empty, #no-matches { color: #666; padding: 2rem; text-align: center; border: 1px dashed #ccc; border-radius: 8px; }
  .run { border: 1px solid #ddd; border-radius: 8px; padding: 1rem 1.25rem; margin-bottom: 1rem; }
  .run summary { display: flex; align-items: center; gap: 0.5rem; cursor: pointer; font-weight: 600; font-size: 1rem; }
  .badge { font-size: 0.75rem; background: #eee; border-radius: 4px; padding: 0.15rem 0.5rem; font-weight: normal; }
  .badge-warn { background: #fde68a; }
  .meta { color: #444; font-size: 0.9rem; }
  table { width: 100%; border-collapse: collapse; margin-top: 0.5rem; font-size: 0.85rem; }
  th, td { text-align: left; padding: 0.35rem 0.5rem; border-bottom: 1px solid #eee; }
  .table-row { cursor: pointer; }
  .table-row:hover { background: #f5f7fa; }
  dialog { border: 1px solid #ccc; border-radius: 8px; padding: 1.25rem 1.5rem; max-width: 480px; width: 90%; }
  dialog::backdrop { background: rgba(0, 0, 0, 0.35); }
  dialog h2 { margin: 0 0 0.25rem; font-size: 1.05rem; }
  dialog .meta { margin-bottom: 0.75rem; }
  dialog table { margin-bottom: 1rem; }
  dialog button { padding: 0.4rem 0.9rem; border: 1px solid #ccc; border-radius: 6px; background: #fafafa; cursor: pointer; }
`;

// Filtering, sorting, manual refresh, and the click-for-detail modal are all
// plain DOM script against data already on the page (via data-* attributes)
// or a JSON blob embedded once (see reports-data below) -- no framework,
// no server round-trip beyond the initial page load.
const SCRIPT = `
(function () {
  var reportsData = JSON.parse(document.getElementById('reports-data').textContent);
  var runsContainer = document.getElementById('runs');
  var noMatches = document.getElementById('no-matches');

  function applyFilter() {
    var q = document.getElementById('filter').value.toLowerCase();
    var anyVisible = false;
    var runs = runsContainer.querySelectorAll('.run');
    runs.forEach(function (run) {
      var match = run.textContent.toLowerCase().indexOf(q) !== -1;
      run.style.display = match ? '' : 'none';
      if (match) anyVisible = true;
    });
    noMatches.hidden = runs.length === 0 || anyVisible;
  }
  document.getElementById('filter').addEventListener('input', applyFilter);

  function applySort() {
    var mode = document.getElementById('sort').value;
    var runs = Array.prototype.slice.call(runsContainer.querySelectorAll('.run'));
    runs.sort(function (a, b) {
      if (mode === 'oldest') return new Date(a.dataset.startedAt) - new Date(b.dataset.startedAt);
      if (mode === 'rows') return Number(b.dataset.rows) - Number(a.dataset.rows);
      if (mode === 'duration') return Number(b.dataset.duration) - Number(a.dataset.duration);
      return new Date(b.dataset.startedAt) - new Date(a.dataset.startedAt); // 'recent' (default)
    });
    runs.forEach(function (run) { runsContainer.appendChild(run); });
  }
  document.getElementById('sort').addEventListener('change', applySort);

  document.getElementById('refresh-btn').addEventListener('click', function () {
    location.reload();
  });

  var modal = document.getElementById('detail-modal');
  var detailTitle = document.getElementById('detail-title');
  var detailMeta = document.getElementById('detail-meta');
  var detailColumns = document.getElementById('detail-columns');

  runsContainer.querySelectorAll('.table-row').forEach(function (row) {
    row.addEventListener('click', function () {
      var run = reportsData[Number(row.dataset.runIndex)];
      var table = run.tables[Number(row.dataset.tableIndex)];

      detailTitle.textContent = table.name;
      detailMeta.textContent =
        'From run at ' + new Date(run.startedAt).toLocaleString() +
        ' -- source: ' + run.source + ' -- rows written: ' + table.rowsWritten;

      detailColumns.textContent = '';
      if (table.columnsMasked.length === 0) {
        var emptyRow = document.createElement('tr');
        var emptyCell = document.createElement('td');
        emptyCell.colSpan = 2;
        emptyCell.textContent = 'No columns masked in this table.';
        emptyRow.appendChild(emptyCell);
        detailColumns.appendChild(emptyRow);
      } else {
        table.columnsMasked.forEach(function (c) {
          var tr = document.createElement('tr');
          var colCell = document.createElement('td');
          colCell.textContent = c.column;
          var transformerCell = document.createElement('td');
          transformerCell.textContent = c.transformer || '(unknown)';
          tr.appendChild(colCell);
          tr.appendChild(transformerCell);
          detailColumns.appendChild(tr);
        });
      }

      modal.showModal();
    });
  });
})();
`;

/**
 * Renders the full dashboard page for a list of audit reports (already
 * sorted by the caller). Pure string generation -- no I/O -- so it's cheap
 * to unit test independent of the HTTP server or filesystem.
 */
export function renderDashboardHtml(reports: AuditReport[], dir: string): string {
  const normalized = reports.map(normalizeReport);

  const body =
    normalized.length === 0
      ? `<div class="empty">No audit reports found in <code>${escapeHtml(dir)}</code>.<br>Run <code>pgcloak mask --audit-log &lt;file&gt;.json</code> to generate one.</div>`
      : normalized.map((r, i) => renderRun(r, i)).join("");

  // Escaping "<" prevents a literal "</script>" inside any string field from
  // prematurely closing this script tag; JSON.parse handles the < escape fine.
  const reportsJson = JSON.stringify(normalized).replace(/</g, "\\u003c");

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>pgcloak dashboard</title>
  <style>${STYLE}</style>
</head>
<body>
  <h1>pgcloak dashboard</h1>
  <p class="meta">Watching <code>${escapeHtml(dir)}</code> -- ${normalized.length} run(s) found.</p>
  <div class="toolbar">
    <input type="text" id="filter" placeholder="Filter by source, target, table, or column...">
    <select id="sort">
      <option value="recent">Most recent</option>
      <option value="oldest">Oldest first</option>
      <option value="rows">Most rows</option>
      <option value="duration">Longest duration</option>
    </select>
    <button id="refresh-btn" type="button">Refresh</button>
  </div>
  <div id="runs">${body}</div>
  <p id="no-matches" hidden>No runs match your filter.</p>

  <dialog id="detail-modal">
    <form method="dialog">
      <h2 id="detail-title"></h2>
      <p class="meta" id="detail-meta"></p>
      <table>
        <thead><tr><th>Column</th><th>Transformer</th></tr></thead>
        <tbody id="detail-columns"></tbody>
      </table>
      <button type="submit">Close</button>
    </form>
  </dialog>

  <script type="application/json" id="reports-data">${reportsJson}</script>
  <script>${SCRIPT}</script>
</body>
</html>`;
}
