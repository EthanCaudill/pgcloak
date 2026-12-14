import { describe, expect, it } from "vitest";
import { qualifiedName, quoteIdent } from "./sql.js";
import { planTableQuery, sqlLiteral } from "./mask.js";
import type { TableInfo } from "./types.js";

describe("quoteIdent", () => {
  it("wraps a plain name in double quotes", () => {
    expect(quoteIdent("users")).toBe('"users"');
  });

  it("doubles embedded double quotes so a name can't break out of the identifier", () => {
    const hostile = 'users"; DROP TABLE accounts; --';
    expect(quoteIdent(hostile)).toBe('"users""; DROP TABLE accounts; --"');
  });

  it("rejects NUL bytes", () => {
    expect(() => quoteIdent("a\0b")).toThrow(/NUL/);
  });

  it("quotes schema and table separately", () => {
    expect(qualifiedName('pub"lic', "users")).toBe('"pub""lic"."users"');
  });
});

describe("hostile identifiers in generated SQL", () => {
  const hostileTable: TableInfo = {
    schema: "public",
    name: 'x"; DROP TABLE users; --',
    columns: [{ name: 'id"; DELETE FROM users; --', dataType: "integer", isPrimaryKey: true } as TableInfo["columns"][number]],
    estimatedRows: 0,
  } as TableInfo;

  it("keeps a hostile table name inside the identifier in the SELECT plan", () => {
    const plan = planTableQuery(hostileTable, undefined, new Map());
    expect(plan.sql).toBe('SELECT * FROM "public"."x""; DROP TABLE users; --"');
  });

  it("escapes single quotes in dumped values", () => {
    expect(sqlLiteral("O'Brien'); DROP TABLE users; --")).toBe("'O''Brien''); DROP TABLE users; --'");
  });
});
