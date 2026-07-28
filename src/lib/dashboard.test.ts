import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAuditReports, renderDashboardHtml } from "./dashboard.js";
import type { AuditReport } from "./audit.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pgcloak-dashboard-test-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function sampleReport(overrides: Partial<AuditReport> = {}): AuditReport {
  return {
    toolVersion: "0.1.0",
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:05.000Z",
    durationMs: 5000,
    source: "postgres://user:***@localhost:5432/demo",
    target: { type: "dry-run" },
    forced: false,
    totalRowsWritten: 10,
    tables: [{ name: "users", rowsWritten: 10, columnsMasked: [{ column: "email", transformer: "fake_email" }] }],
    ...overrides,
  };
}

describe("readAuditReports", () => {
  it("reads valid audit report json files and ignores everything else", async () => {
    writeFileSync(join(dir, "run1.json"), JSON.stringify(sampleReport()));
    writeFileSync(join(dir, "not-a-report.json"), JSON.stringify({ foo: "bar" }));
    writeFileSync(join(dir, "notes.txt"), "hello");
    writeFileSync(join(dir, "broken.json"), "{ not valid json");

    const reports = await readAuditReports(dir);

    expect(reports).toHaveLength(1);
    expect(reports[0].totalRowsWritten).toBe(10);
  });

  it("sorts reports most-recent-first", async () => {
    writeFileSync(join(dir, "older.json"), JSON.stringify(sampleReport({ startedAt: "2026-01-01T00:00:00.000Z" })));
    writeFileSync(join(dir, "newer.json"), JSON.stringify(sampleReport({ startedAt: "2026-01-02T00:00:00.000Z" })));

    const reports = await readAuditReports(dir);

    expect(reports.map((r) => r.startedAt)).toEqual(["2026-01-02T00:00:00.000Z", "2026-01-01T00:00:00.000Z"]);
  });

  it("returns an empty array for a directory that doesn't exist", async () => {
    const reports = await readAuditReports(join(dir, "does-not-exist"));
    expect(reports).toEqual([]);
  });
});

describe("renderDashboardHtml", () => {
  it("renders an empty state when there are no reports", () => {
    const html = renderDashboardHtml([], "/some/dir");
    expect(html).toContain("No audit reports found");
    expect(html).toContain("/some/dir");
  });

  it("renders each report's table breakdown", () => {
    const html = renderDashboardHtml([sampleReport()], "/some/dir");
    expect(html).toContain("users");
    expect(html).toContain("email");
    expect(html).toContain("10");
  });

  it("shows a --force badge only when the run was forced", () => {
    expect(renderDashboardHtml([sampleReport({ forced: true })], "/d")).toContain("--force");
    expect(renderDashboardHtml([sampleReport({ forced: false })], "/d")).not.toContain("--force");
  });

  it("escapes HTML special characters in schema-derived fields", () => {
    const malicious = sampleReport({
      source: "postgres://<script>alert(1)</script>@localhost/db",
      tables: [
        { name: "<img src=x>", rowsWritten: 1, columnsMasked: [{ column: "</td><b>evil</b>", transformer: "redact" }] },
      ],
    });

    const html = renderDashboardHtml([malicious], "/some/dir");

    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x>");
    expect(html).not.toContain("</td><b>evil</b>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("embeds each run's data with data-run-index/data-table-index on its table rows", () => {
    const html = renderDashboardHtml([sampleReport(), sampleReport({ startedAt: "2026-01-02T00:00:00.000Z" })], "/d");

    expect(html).toContain('data-run-index="0"');
    expect(html).toContain('data-run-index="1"');
    expect(html).toContain('data-table-index="0"');
  });

  it("embeds the reports as JSON with per-column transformer info, safe from a </script> breakout", () => {
    const withClosingScript = sampleReport({
      tables: [
        {
          name: "users",
          rowsWritten: 1,
          columnsMasked: [{ column: "</script><script>alert(1)</script>", transformer: "redact" }],
        },
      ],
    });

    const html = renderDashboardHtml([withClosingScript], "/d");

    expect(html).not.toMatch(/<\/script>\s*<script>alert/);
    expect(html).toContain('"transformer":"redact"');
  });

  it("normalizes a legacy columnsMasked string[] (pre-transformer-tracking audit logs) instead of crashing", () => {
    const legacy = sampleReport({
      tables: [{ name: "users", rowsWritten: 1, columnsMasked: ["email", "ssn"] as unknown as AuditReport["tables"][number]["columnsMasked"] }],
    });

    expect(() => renderDashboardHtml([legacy], "/d")).not.toThrow();
    const html = renderDashboardHtml([legacy], "/d");
    expect(html).toContain("email");
    expect(html).toContain("ssn");
  });
});
