import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import { detectPii } from "./detect.js";
import type { ColumnInfo, TableInfo } from "./types.js";

function col(name: string, dataType = "text"): ColumnInfo {
  return { name, dataType, isNullable: true, isPrimaryKey: false, isUnique: false, foreignKey: null };
}

function table(name: string, columns: ColumnInfo[], estimatedRowCount = 100): TableInfo {
  return { schema: "public", name, columns, estimatedRowCount };
}

/**
 * A fake pg Client that answers the one query shape detect.ts issues
 * (`select "<col>" as val from "<schema>"."<table>" where ... limit $1`)
 * with canned sample values keyed by "table.column".
 */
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

describe("detectPii name heuristics", () => {
  it("flags ip_address as fake_ip, not fake_address", async () => {
    // Regression test for the live-testing bug: the general "address"
    // pattern used to match "ip_address" first because .find() takes the
    // first matching pattern and "address" appears in "ip_address".
    const tables = [table("users", [col("ip_address")])];
    const findings = await detectPii(mockClient({}), tables);

    expect(findings).toHaveLength(1);
    expect(findings[0].suggestedTransformer).toBe("fake_ip");
  });

  it("still flags a plain address column as fake_address", async () => {
    const tables = [table("users", [col("billing_address")])];
    const findings = await detectPii(mockClient({}), tables);

    expect(findings[0].suggestedTransformer).toBe("fake_address");
  });

  it("flags common name/email/phone/ssn/card column names", async () => {
    const tables = [
      table("users", [
        col("email"),
        col("first_name"),
        col("last_name"),
        col("phone"),
        col("ssn"),
        col("card_number"),
        col("id"), // not PII, should not be flagged
      ]),
    ];
    const findings = await detectPii(mockClient({}), tables);
    const byColumn = Object.fromEntries(findings.map((f) => [f.column, f.suggestedTransformer]));

    expect(byColumn.email).toBe("fake_email");
    expect(byColumn.first_name).toBe("fake_first_name");
    expect(byColumn.last_name).toBe("fake_last_name");
    expect(byColumn.phone).toBe("fake_phone");
    expect(byColumn.ssn).toBe("redact");
    expect(byColumn.card_number).toBe("redact");
    expect(byColumn.id).toBeUndefined();
  });
});

describe("detectPii content sampling (no PII-suggestive column name)", () => {
  it("flags a column full of email-shaped values even with a generic name", async () => {
    const tables = [table("contacts", [col("primary_contact", "character varying")])];
    const samples = {
      "contacts.primary_contact": [
        "a@example.com",
        "b@example.com",
        "c@example.com",
        "d@example.com",
        "not-an-email",
      ],
    };

    const findings = await detectPii(mockClient(samples), tables);

    expect(findings).toHaveLength(1);
    expect(findings[0].suggestedTransformer).toBe("fake_email");
  });

  it("flags a column of Luhn-valid card numbers even with a generic name", async () => {
    const tables = [table("billing", [col("reference_code", "character varying")])];
    const samples = {
      "billing.reference_code": [
        "4530466893992655",
        "4531394050710703",
        "4532141348568297",
        "not-a-card",
      ],
    };

    const findings = await detectPii(mockClient(samples), tables);

    expect(findings).toHaveLength(1);
    expect(findings[0].suggestedTransformer).toBe("redact");
  });

  it("does not flag a column whose sampled values don't look like anything sensitive", async () => {
    const tables = [table("products", [col("description", "character varying")])];
    const samples = {
      "products.description": ["A sturdy chair", "Blue ceramic mug", "Wireless keyboard"],
    };

    const findings = await detectPii(mockClient(samples), tables);
    expect(findings).toHaveLength(0);
  });

  it("skips sampling for non-text columns and empty tables", async () => {
    const tables = [
      table("metrics", [col("count", "integer")]),
      table("empty_table", [col("notes", "character varying")], 0),
    ];
    const findings = await detectPii(mockClient({}), tables);
    expect(findings).toHaveLength(0);
  });
});
