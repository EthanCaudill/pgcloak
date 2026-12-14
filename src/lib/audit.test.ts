import { describe, expect, it } from "vitest";
import { buildAuditReport, sanitizeConnectionString } from "./audit.js";
import type { AnonymizeConfig } from "./types.js";

describe("sanitizeConnectionString", () => {
  it("redacts the password but keeps user/host/port/db name", () => {
    const result = sanitizeConnectionString("postgres://myuser:supersecret@localhost:5432/mydb");
    expect(result).not.toContain("supersecret");
    expect(result).toContain("myuser");
    expect(result).toContain("***");
    expect(result).toContain("localhost:5432");
    expect(result).toContain("mydb");
  });

  it("leaves a connection string with no credentials unchanged in substance", () => {
    const result = sanitizeConnectionString("postgres://localhost:5432/mydb");
    expect(result).not.toContain("***");
    expect(result).toContain("localhost:5432/mydb");
  });

  it("falls back to a redacted placeholder for an unparseable string rather than throwing", () => {
    expect(() => sanitizeConnectionString("not a url")).not.toThrow();
    expect(sanitizeConnectionString("not a url")).toMatch(/redacted/);
  });
});

describe("buildAuditReport", () => {
  const config: AnonymizeConfig = {
    version: 1,
    seedSecret: "top-secret-seed",
    tables: {
      users: { columns: { email: { transformer: "fake_email" }, ssn: { transformer: "redact" } } },
      orders: {
        columns: {
          metadata: {
            transformer: "none",
            jsonPaths: { email: { transformer: "fake_email" }, card: { transformer: "redact" } },
          },
        },
      },
      lookup_table: { columns: {} },
    },
  };

  it("lists each processed table with its row count and masked columns (including json paths)", () => {
    const report = buildAuditReport({
      toolVersion: "0.1.0",
      startedAt: new Date("2026-01-01T00:00:00.000Z"),
      finishedAt: new Date("2026-01-01T00:00:05.000Z"),
      sourceConnectionString: "postgres://user:pw@localhost:5432/prod",
      target: { type: "database", connectionString: "postgres://user:pw@localhost:5432/dev" },
      forced: false,
      config,
      tableRowCounts: [
        { table: "users", rowsWritten: 100 },
        { table: "orders", rowsWritten: 250 },
        { table: "lookup_table", rowsWritten: 5 },
      ],
    });

    expect(report.tables).toEqual([
      {
        name: "users",
        rowsWritten: 100,
        columnsMasked: [
          { column: "email", transformer: "fake_email" },
          { column: "ssn", transformer: "redact" },
        ],
      },
      {
        name: "orders",
        rowsWritten: 250,
        columnsMasked: [
          { column: "metadata.email", transformer: "fake_email" },
          { column: "metadata.card", transformer: "redact" },
        ],
      },
      { name: "lookup_table", rowsWritten: 5, columnsMasked: [] },
    ]);
    expect(report.totalRowsWritten).toBe(355);
  });

  it("never leaks the seedSecret or a connection string password into the report", () => {
    const report = buildAuditReport({
      toolVersion: "0.1.0",
      startedAt: new Date(),
      finishedAt: new Date(),
      sourceConnectionString: "postgres://user:pw@localhost:5432/prod",
      target: { type: "database", connectionString: "postgres://user:pw@localhost:5432/dev" },
      forced: false,
      config,
      tableRowCounts: [],
    });

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("pw@");
    expect(serialized).not.toContain("top-secret-seed");
  });

  it("computes durationMs from the start/finish timestamps", () => {
    const report = buildAuditReport({
      toolVersion: "0.1.0",
      startedAt: new Date("2026-01-01T00:00:00.000Z"),
      finishedAt: new Date("2026-01-01T00:00:03.500Z"),
      sourceConnectionString: "postgres://localhost/db",
      target: { type: "dry-run" },
      forced: false,
      config,
      tableRowCounts: [],
    });

    expect(report.durationMs).toBe(3500);
    expect(report.target).toEqual({ type: "dry-run" });
  });

  it("reports a file target with its path, and preserves the subset spec if given", () => {
    const report = buildAuditReport({
      toolVersion: "0.1.0",
      startedAt: new Date(),
      finishedAt: new Date(),
      sourceConnectionString: "postgres://localhost/db",
      target: { type: "file", path: "masked.sql" },
      subset: { users: 500 },
      forced: true,
      config,
      tableRowCounts: [],
    });

    expect(report.target).toEqual({ type: "file", path: "masked.sql" });
    expect(report.subset).toEqual({ users: 500 });
    expect(report.forced).toBe(true);
  });
});

describe("sanitizeConnectionString query-parameter secrets", () => {
  it("redacts password and sslpassword passed as query parameters", () => {
    const result = sanitizeConnectionString(
      "postgres://u@db:5432/app?password=hunter2&sslpassword=keypass&sslmode=require"
    );
    expect(result).not.toContain("hunter2");
    expect(result).not.toContain("keypass");
    expect(result).toContain("sslmode=require");
  });
});
