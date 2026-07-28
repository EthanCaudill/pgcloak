import { createServer } from "node:http";
import { exec } from "node:child_process";
import { readAuditReports, renderDashboardHtml } from "../lib/dashboard.js";

export interface DashboardOptions {
  dir: string;
  port: number;
  open?: boolean;
}

function openBrowser(url: string): void {
  const command =
    process.platform === "win32"
      ? `start "" "${url}"`
      : process.platform === "darwin"
        ? `open "${url}"`
        : `xdg-open "${url}"`;
  // Best-effort -- if this fails (e.g. headless/CI), the printed URL still works.
  exec(command, () => {});
}

/**
 * Serves a local, read-only dashboard over the --audit-log JSON files in a
 * directory. Re-reads the directory on every request rather than caching,
 * so refreshing the page after a new `mask --audit-log` run picks it up
 * with no restart needed.
 */
export async function runDashboard(options: DashboardOptions): Promise<void> {
  const server = createServer((_req, res) => {
    readAuditReports(options.dir)
      .then((reports) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderDashboardHtml(reports, options.dir));
      })
      .catch((err) => {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end(`Failed to read audit reports: ${err instanceof Error ? err.message : String(err)}`);
      });
  });

  await new Promise<void>((resolve) => server.listen(options.port, resolve));

  const url = `http://localhost:${options.port}/`;
  console.log(`pgcloak dashboard running at ${url}`);
  console.log(`Watching ${options.dir} for --audit-log JSON files. Press Ctrl+C to stop.`);

  if (options.open) openBrowser(url);
}
