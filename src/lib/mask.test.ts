import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import {
  findNonEmptyTargetTables,
  maskDatabase,
  maskRow,
  planTableQuery,
  sortTablesByDependency,
  sqlLiteral,
} from "./mask.js";
import type { MaskProgress } from "./mask.js";
import type { AnonymizeConfig, ColumnInfo, ColumnRule, TableInfo } from "./types.js";

function col(
  name: string,
  foreignKey: ColumnInfo["foreignKey"] = null,
  isPrimaryKey = false
): ColumnInfo {
  return { name, dataType: "text", isNullable: true, isPrimaryKey, isUnique: false, foreignKey };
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

describe("planTableQuery", () => {
  it("copies every table in full when no subset is requested", () => {
    const users = table("users", [col("id", null, true)]);
    const plan = planTableQuery(users, undefined, new Map());

    expect(plan.sql).toBe('SELECT * FROM "public"."users"');
    expect(plan.params).toEqual([]);
    expect(plan.trackPkColumn).toBeNull();
  });

  it("samples a root table with ORDER BY random() LIMIT and tracks its PK", () => {
    const users = table("users", [col("id", null, true)]);
    const plan = planTableQuery(users, { users: 500 }, new Map());

    expect(plan.sql).toBe('SELECT * FROM "public"."users" ORDER BY random() LIMIT $1');
    expect(plan.params).toEqual([500]);
    expect(plan.trackPkColumn).toBe("id");
  });

  it("throws for a root table without a single-column primary key", () => {
    const noKey = table("users", [col("id")]); // isPrimaryKey defaults to false
    expect(() => planTableQuery(noKey, { users: 10 }, new Map())).toThrow(/single-column primary key/);

    const compositeKey = table("users", [col("a", null, true), col("b", null, true)]);
    expect(() => planTableQuery(compositeKey, { users: 10 }, new Map())).toThrow(/single-column primary key/);
  });

  it("filters a child table by its already-subsetted parent's tracked ids", () => {
    const orders = table("orders", [
      col("id", null, true),
      col("user_id", { table: "users", column: "id" }),
    ]);
    const includedIds = new Map([["users", new Set(["1", "2", "3"])]]);

    const plan = planTableQuery(orders, {}, includedIds);

    expect(plan.sql).toBe('SELECT * FROM "public"."orders" WHERE "user_id"::text = ANY($1::text[])');
    expect(plan.params).toEqual([["1", "2", "3"]]);
    expect(plan.trackPkColumn).toBe("id");
  });

  it("ANDs conditions when a table has FKs into two different tracked parents", () => {
    const orderItems = table("order_items", [
      col("id", null, true),
      col("order_id", { table: "orders", column: "id" }),
      col("product_id", { table: "products", column: "id" }),
    ]);
    const includedIds = new Map([
      ["orders", new Set(["10", "11"])],
      ["products", new Set(["a", "b"])],
    ]);

    const plan = planTableQuery(orderItems, {}, includedIds);

    expect(plan.sql).toBe(
      'SELECT * FROM "public"."order_items" WHERE "order_id"::text = ANY($1::text[]) AND "product_id"::text = ANY($2::text[])'
    );
    expect(plan.params).toEqual([["10", "11"], ["a", "b"]]);
  });

  it("copies an unrelated lookup table in full even when subsetting is active", () => {
    const statusTypes = table("status_types", [col("id", null, true), col("label")]);
    const includedIds = new Map([["users", new Set(["1"])]]);

    const plan = planTableQuery(statusTypes, { users: 500 }, includedIds);

    expect(plan.sql).toBe('SELECT * FROM "public"."status_types"');
    expect(plan.trackPkColumn).toBeNull();
  });

  it("ignores a self-referencing foreign key when deciding whether a table is subsetted", () => {
    const employees = table("employees", [
      col("id", null, true),
      col("manager_id", { table: "employees", column: "id" }),
    ]);

    // Even if "employees" were (nonsensically) its own tracked parent, the self-FK
    // must not be treated as an inbound edge from another table.
    const includedIds = new Map([["employees", new Set(["1"])]]);
    const plan = planTableQuery(employees, {}, includedIds);

    expect(plan.sql).toBe('SELECT * FROM "public"."employees"');
    expect(plan.trackPkColumn).toBeNull();
  });
});

describe("maskRow json path masking", () => {
  it("transforms only the configured json keys and leaves the rest of the object untouched", () => {
    const rules: Record<string, ColumnRule> = {
      metadata: {
        transformer: "none",
        jsonPaths: { email: { transformer: "redact" } },
      },
    };
    const row = { id: 1, metadata: { email: "alice@example.com", note: "vip customer" } };

    const result = maskRow(row, ["id", "metadata"], rules, "secret");

    expect(result.metadata).toEqual({ email: "[REDACTED]", note: "vip customer" });
    expect(result.id).toBe(1);
  });

  it("leaves a json column with no matching key untouched", () => {
    const rules: Record<string, ColumnRule> = {
      metadata: { transformer: "none", jsonPaths: { ssn: { transformer: "redact" } } },
    };
    const row = { metadata: { note: "nothing sensitive here" } };

    const result = maskRow(row, ["metadata"], rules, "secret");

    expect(result.metadata).toEqual({ note: "nothing sensitive here" });
  });

  it("passes through a null json column without throwing", () => {
    const rules: Record<string, ColumnRule> = {
      metadata: { transformer: "none", jsonPaths: { email: { transformer: "redact" } } },
    };
    const result = maskRow({ metadata: null }, ["metadata"], rules, "secret");
    expect(result.metadata).toBeNull();
  });

  it("still applies a plain column transformer when jsonPaths isn't set", () => {
    const rules: Record<string, ColumnRule> = { email: { transformer: "redact" } };
    const result = maskRow({ email: "alice@example.com" }, ["email"], rules, "secret");
    expect(result.email).toBe("[REDACTED]");
  });
});

describe("findNonEmptyTargetTables", () => {
  function mockTargetClient(hasRows: Record<string, boolean | "missing">): Client {
    return {
      query: async (sql: string) => {
        const match = sql.match(/FROM\s+"[^"]+"\."([^"]+)"/i);
        const tableName = match![1];
        const state = hasRows[tableName] ?? false;
        if (state === "missing") throw new Error(`relation "${tableName}" does not exist`);
        return { rows: state ? [{ "?column?": 1 }] : [] };
      },
    } as unknown as Client;
  }

  it("returns the names of tables that already have rows", async () => {
    const tables = [table("users", []), table("orders", [])];
    const client = mockTargetClient({ users: true, orders: false });

    const result = await findNonEmptyTargetTables(client, tables);

    expect(result).toEqual(["users"]);
  });

  it("returns an empty array when every target table is empty", async () => {
    const tables = [table("users", []), table("orders", [])];
    const client = mockTargetClient({ users: false, orders: false });

    expect(await findNonEmptyTargetTables(client, tables)).toEqual([]);
  });

  it("does not flag (or throw for) a table that doesn't exist in the target yet", async () => {
    const tables = [table("users", []), table("new_table", [])];
    const client = mockTargetClient({ users: false, new_table: "missing" });

    await expect(findNonEmptyTargetTables(client, tables)).resolves.toEqual([]);
  });
});

describe("maskDatabase dry run", () => {
  function mockSourceClient(fixtureRows: Record<string, unknown>[]): Client {
    let cursorRows: Record<string, unknown>[] = [];
    let fetched = false;
    return {
      query: async (sql: string) => {
        if (/^DECLARE/.test(sql)) {
          cursorRows = [...fixtureRows];
          fetched = false;
          return { rows: [] };
        }
        if (/^FETCH FORWARD/.test(sql)) {
          if (fetched) return { rows: [] };
          fetched = true;
          return { rows: cursorRows };
        }
        return { rows: [] }; // BEGIN / COMMIT / ROLLBACK / CLOSE
      },
    } as unknown as Client;
  }

  const usersTable: TableInfo = {
    schema: "public",
    name: "users",
    columns: [col("id", null, true), col("email")],
    estimatedRowCount: 2,
  };

  const config: AnonymizeConfig = {
    version: 1,
    seedSecret: "test-secret",
    tables: { users: { columns: { email: { transformer: "fake_email" } } } },
  };

  it("never issues a write, even when a target client is supplied", async () => {
    const insertCalls: string[] = [];
    const targetClient = {
      query: async (sql: string) => {
        insertCalls.push(sql);
        return { rows: [] };
      },
    } as unknown as Client;

    const sourceClient = mockSourceClient([
      { id: 1, email: "alice@example.com" },
      { id: 2, email: "bob@example.com" },
    ]);

    await maskDatabase(sourceClient, [usersTable], config, { targetClient, dryRun: true });

    expect(insertCalls).toEqual([]);
  });

  it("reports a before/after sample of real transformed rows on the first batch", async () => {
    const sourceClient = mockSourceClient([
      { id: 1, email: "alice@example.com" },
      { id: 2, email: "bob@example.com" },
    ]);

    const progresses: MaskProgress[] = [];
    await maskDatabase(sourceClient, [usersTable], config, { dryRun: true }, undefined, (p) =>
      progresses.push(p)
    );

    expect(progresses).toHaveLength(1);
    expect(progresses[0].rowsWritten).toBe(2);
    expect(progresses[0].sample).toHaveLength(2);
    expect(progresses[0].sample![0].before.email).toBe("alice@example.com");
    expect(progresses[0].sample![0].after.email).not.toBe("alice@example.com");
    expect(progresses[0].sample![0].before.id).toBe(1);
    expect(progresses[0].sample![0].after.id).toBe(1); // no rule on id -- untouched
  });
});

describe("sqlLiteral", () => {
  it("serializes a json object as JSON text rather than '[object Object]'", () => {
    expect(sqlLiteral({ email: "alice@example.com" })).toBe(`'{"email":"alice@example.com"}'`);
  });

  it("escapes single quotes inside serialized JSON", () => {
    expect(sqlLiteral({ note: "it's fine" })).toBe(`'{"note":"it''s fine"}'`);
  });

  it("still handles plain scalars as before", () => {
    expect(sqlLiteral(null)).toBe("NULL");
    expect(sqlLiteral(42)).toBe("42");
    expect(sqlLiteral(true)).toBe("TRUE");
    expect(sqlLiteral("O'Brien")).toBe("'O''Brien'");
  });
});
