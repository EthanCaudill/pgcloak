import { describe, expect, it } from "vitest";
import { filterTables } from "./tableFilter.js";
import type { ColumnInfo, TableInfo } from "./types.js";

function col(name: string, foreignKey: ColumnInfo["foreignKey"] = null): ColumnInfo {
  return { name, dataType: "text", isNullable: true, isPrimaryKey: false, isUnique: false, foreignKey };
}

function table(name: string, columns: ColumnInfo[]): TableInfo {
  return { schema: "public", name, columns, estimatedRowCount: 0 };
}

// users <- orders <- payments (payments.order_id -> orders.id -> users via orders.user_id)
const users = table("users", [col("id")]);
const orders = table("orders", [col("id"), col("user_id", { table: "users", column: "id" })]);
const payments = table("payments", [col("id"), col("order_id", { table: "orders", column: "id" })]);
const lookup = table("status_types", [col("id")]); // no relation to anything

describe("filterTables", () => {
  it("returns every table unchanged when neither include nor exclude is given", () => {
    const result = filterTables([users, orders, payments, lookup], {});
    expect(result.tables.map((t) => t.name).sort()).toEqual(["orders", "payments", "status_types", "users"]);
    expect(result.autoIncluded).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("throws when both --include and --exclude are given", () => {
    expect(() => filterTables([users, orders], { include: ["orders"], exclude: ["users"] })).toThrow(
      /can't be used together/
    );
  });

  describe("--include", () => {
    it("auto-includes a single FK ancestor", () => {
      const result = filterTables([users, orders, payments, lookup], { include: ["orders"] });
      expect(result.tables.map((t) => t.name).sort()).toEqual(["orders", "users"]);
      expect(result.autoIncluded).toEqual(["users"]);
    });

    it("auto-includes ancestors transitively through a multi-level chain", () => {
      const result = filterTables([users, orders, payments, lookup], { include: ["payments"] });
      expect(result.tables.map((t) => t.name).sort()).toEqual(["orders", "payments", "users"]);
      expect(result.autoIncluded.sort()).toEqual(["orders", "users"]);
    });

    it("does not pull in unrelated tables", () => {
      const result = filterTables([users, orders, payments, lookup], { include: ["users"] });
      expect(result.tables.map((t) => t.name)).toEqual(["users"]);
      expect(result.autoIncluded).toEqual([]);
    });

    it("throws for an unknown table name", () => {
      expect(() => filterTables([users, orders], { include: ["nonexistent"] })).toThrow(
        /unknown table.*nonexistent/
      );
    });
  });

  describe("--exclude", () => {
    it("removes exactly the named tables and nothing else", () => {
      const result = filterTables([users, orders, payments, lookup], { exclude: ["payments"] });
      expect(result.tables.map((t) => t.name).sort()).toEqual(["orders", "status_types", "users"]);
    });

    it("warns when a remaining table's FK points at an excluded table", () => {
      const result = filterTables([users, orders, payments, lookup], { exclude: ["users"] });
      expect(result.tables.map((t) => t.name).sort()).toEqual(["orders", "payments", "status_types"]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/orders\.user_id references excluded table "users"/);
    });

    it("does not warn when the excluded table has no dependents", () => {
      const result = filterTables([users, orders, payments, lookup], { exclude: ["status_types"] });
      expect(result.warnings).toEqual([]);
    });

    it("throws for an unknown table name", () => {
      expect(() => filterTables([users, orders], { exclude: ["nonexistent"] })).toThrow(/unknown table.*nonexistent/);
    });
  });
});
