import { describe, expect, it } from "vitest";
import { sortTablesByDependency } from "./mask.js";
import type { ColumnInfo, TableInfo } from "./types.js";

function col(name: string, foreignKey: ColumnInfo["foreignKey"] = null): ColumnInfo {
  return { name, dataType: "text", isNullable: true, isPrimaryKey: false, isUnique: false, foreignKey };
}

function table(name: string, columns: ColumnInfo[]): TableInfo {
  return { schema: "public", name, columns, estimatedRowCount: 0 };
}

describe("sortTablesByDependency", () => {
  it("orders a table after the table its foreign key points to", () => {
    // This is the exact shape that broke the first live mask run:
    // orders.user_id -> users.id, but alphabetical order puts orders first.
    const users = table("users", [col("id")]);
    const orders = table("orders", [col("id"), col("user_id", { table: "users", column: "id" })]);

    const sorted = sortTablesByDependency([orders, users]);

    expect(sorted.map((t) => t.name)).toEqual(["users", "orders"]);
  });

  it("handles a multi-level chain (payments -> orders -> users)", () => {
    const users = table("users", [col("id")]);
    const orders = table("orders", [col("id"), col("user_id", { table: "users", column: "id" })]);
    const payments = table("payments", [col("id"), col("order_id", { table: "orders", column: "id" })]);

    // Deliberately scrambled input order
    const sorted = sortTablesByDependency([payments, users, orders]);
    const positions = Object.fromEntries(sorted.map((t, i) => [t.name, i]));

    expect(positions.users).toBeLessThan(positions.orders);
    expect(positions.orders).toBeLessThan(positions.payments);
  });

  it("leaves independent tables in a valid order without error", () => {
    const a = table("a", [col("id")]);
    const b = table("b", [col("id")]);
    const sorted = sortTablesByDependency([b, a]);
    expect(sorted.map((t) => t.name).sort()).toEqual(["a", "b"]);
  });

  it("does not get stuck on a self-referencing foreign key", () => {
    const employees = table("employees", [col("id"), col("manager_id", { table: "employees", column: "id" })]);
    const sorted = sortTablesByDependency([employees]);
    expect(sorted.map((t) => t.name)).toEqual(["employees"]);
  });

  it("falls back to appending remaining tables instead of looping forever on a genuine cycle", () => {
    const a = table("a", [col("id"), col("b_id", { table: "b", column: "id" })]);
    const b = table("b", [col("id"), col("a_id", { table: "a", column: "id" })]);

    const sorted = sortTablesByDependency([a, b]);

    // Can't be topologically sorted -- just assert it terminates and
    // includes both tables exactly once, rather than hanging or dropping one.
    expect(sorted.map((t) => t.name).sort()).toEqual(["a", "b"]);
  });
});
