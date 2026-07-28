import { describe, expect, it } from "vitest";
import { diffConfigAgainstSchema } from "./check.js";
import type { AnonymizeConfig, ColumnInfo, JsonPiiFinding, PiiFinding, TableInfo } from "./types.js";

function col(name: string, dataType = "text"): ColumnInfo {
  return { name, dataType, isNullable: true, isPrimaryKey: false, isUnique: false, foreignKey: null };
}

function table(name: string, columns: ColumnInfo[]): TableInfo {
  return { schema: "public", name, columns, estimatedRowCount: 0 };
}

function finding(table: string, column: string): PiiFinding {
  return { table, column, suggestedTransformer: "fake_email", confidence: 0.9, reason: "test" };
}

function jsonFinding(table: string, column: string, path: string): JsonPiiFinding {
  return { table, column, path, suggestedTransformer: "fake_email", confidence: 0.9, reason: "test" };
}

function config(tables: AnonymizeConfig["tables"]): AnonymizeConfig {
  return { version: 1, seedSecret: "secret", tables };
}

describe("diffConfigAgainstSchema", () => {
  it("reports no uncovered or stale entries when the config matches the schema exactly", () => {
    const tables = [table("users", [col("id"), col("email")])];
    const findings = [finding("users", "email")];
    const cfg = config({ users: { columns: { email: { transformer: "fake_email" } } } });

    const result = diffConfigAgainstSchema(tables, findings, cfg);

    expect(result.uncovered).toEqual([]);
    expect(result.stale).toEqual([]);
  });

  it("flags a newly-added PII-shaped column that the config doesn't mention", () => {
    // Simulates the real scenario: a migration adds users.ssn, the config
    // was never regenerated, and this should be exactly what fails CI.
    const tables = [table("users", [col("id"), col("email"), col("ssn")])];
    const findings = [finding("users", "email"), finding("users", "ssn")];
    const cfg = config({ users: { columns: { email: { transformer: "fake_email" } } } });

    const result = diffConfigAgainstSchema(tables, findings, cfg);

    expect(result.uncovered).toHaveLength(1);
    expect(result.uncovered[0].column).toBe("ssn");
  });

  it("flags a config rule for a table that isn't in the config's tables map at all", () => {
    const tables = [table("users", [col("id")])];
    const findings = [finding("orders", "customer_email")];
    const cfg = config({});

    const result = diffConfigAgainstSchema(tables, findings, cfg);

    expect(result.uncovered).toHaveLength(1);
    expect(result.uncovered[0].table).toBe("orders");
  });

  it("flags a stale config rule referencing a column dropped from the schema", () => {
    const tables = [table("users", [col("id"), col("email")])];
    const cfg = config({
      users: {
        columns: {
          email: { transformer: "fake_email" },
          legacy_ssn: { transformer: "redact" },
        },
      },
    });

    const result = diffConfigAgainstSchema(tables, [], cfg);

    expect(result.stale).toEqual(["users.legacy_ssn"]);
  });

  it("flags a stale config rule for a table that was dropped entirely", () => {
    const tables = [table("users", [col("id")])];
    const cfg = config({ old_customers: { columns: { email: { transformer: "fake_email" } } } });

    const result = diffConfigAgainstSchema(tables, [], cfg);

    expect(result.stale).toEqual(["old_customers.email"]);
  });

  it("flags an uncovered json path even when the column itself has a rule", () => {
    const tables = [table("orders", [col("metadata", "jsonb")])];
    const cfg = config({
      orders: {
        columns: {
          metadata: { transformer: "none", jsonPaths: { email: { transformer: "fake_email" } } },
        },
      },
    });
    const jsonFindings = [jsonFinding("orders", "metadata", "email"), jsonFinding("orders", "metadata", "ssn")];

    const result = diffConfigAgainstSchema(tables, [], cfg, jsonFindings);

    expect(result.uncoveredJsonPaths).toHaveLength(1);
    expect(result.uncoveredJsonPaths[0].path).toBe("ssn");
  });

  it("does not flag a json path that's already covered", () => {
    const tables = [table("orders", [col("metadata", "jsonb")])];
    const cfg = config({
      orders: {
        columns: {
          metadata: { transformer: "none", jsonPaths: { email: { transformer: "fake_email" } } },
        },
      },
    });

    const result = diffConfigAgainstSchema(tables, [], cfg, [jsonFinding("orders", "metadata", "email")]);

    expect(result.uncoveredJsonPaths).toEqual([]);
  });
});
