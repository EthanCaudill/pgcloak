import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import { detectJsonPii } from "./detectJson.js";
import type { ColumnInfo, TableInfo } from "./types.js";

function col(name: string, dataType = "jsonb"): ColumnInfo {
  return { name, dataType, isNullable: true, isPrimaryKey: false, isUnique: false, foreignKey: null };
}

function table(name: string, columns: ColumnInfo[], estimatedRowCount = 100): TableInfo {
  return { schema: "public", name, columns, estimatedRowCount };
}

/** pg already parses json/jsonb columns into JS objects -- the mock returns objects, not strings. */
function mockClient(samples: Record<string, unknown[]>): Client {
  return {
    query: async (sql: string) => {
      const match = sql.match(/select\s+"([^"]+)"\s+as val\s+from\s+"[^"]+"\."([^"]+)"/i);
      if (!match) return { rows: [] };
      const [, column, tableName] = match;
      const values = samples[`${tableName}.${column}`] ?? [];
      return { rows: values.map((val) => ({ val })) };
    },
  } as unknown as Client;
}

describe("detectJsonPii", () => {
  it("flags a json key that matches a PII name pattern", async () => {
    const tables = [table("orders", [col("metadata")])];
    const samples = {
      "orders.metadata": [
        { email: "a@example.com", note: "leave alone" },
        { email: "b@example.com", note: "leave alone" },
      ],
    };

    const findings = await detectJsonPii(mockClient(samples), tables);

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ table: "orders", column: "metadata", path: "email", suggestedTransformer: "fake_email" });
  });

  it("flags a json key via content sampling even with a generic key name", async () => {
    const tables = [table("orders", [col("metadata")])];
    const samples = {
      "orders.metadata": [
        { contact: "a@example.com" },
        { contact: "b@example.com" },
        { contact: "c@example.com" },
        { contact: "not-an-email" },
      ],
    };

    const findings = await detectJsonPii(mockClient(samples), tables);

    expect(findings).toHaveLength(1);
    expect(findings[0].path).toBe("contact");
    expect(findings[0].suggestedTransformer).toBe("fake_email");
  });

  it("does not flag keys whose values never look sensitive", async () => {
    const tables = [table("orders", [col("metadata")])];
    const samples = {
      "orders.metadata": [{ status: "shipped" }, { status: "pending" }],
    };

    const findings = await detectJsonPii(mockClient(samples), tables);
    expect(findings).toHaveLength(0);
  });

  it("skips non-json columns and empty tables", async () => {
    const tables = [
      table("orders", [col("total", "numeric")]),
      table("empty", [col("metadata")], 0),
    ];
    const findings = await detectJsonPii(mockClient({}), tables);
    expect(findings).toHaveLength(0);
  });

  it("ignores rows where the sampled value isn't a plain object", async () => {
    const tables = [table("orders", [col("metadata")])];
    const samples = { "orders.metadata": [["not", "an", "object"], "also not an object", 42] };

    const findings = await detectJsonPii(mockClient(samples), tables);
    expect(findings).toHaveLength(0);
  });
});
