import type { Client } from "pg";
import type { ColumnInfo, TableInfo } from "./types.js";
import { qualifiedName } from "./sql.js";

/**
 * Pulls table/column/key metadata from information_schema + pg_catalog.
 * Read-only: never issues anything but SELECT.
 */
export async function introspectDatabase(client: Client): Promise<TableInfo[]> {
  const tablesResult = await client.query<{ table_schema: string; table_name: string }>(
    `select table_schema, table_name
     from information_schema.tables
     where table_type = 'BASE TABLE'
       and table_schema not in ('pg_catalog', 'information_schema')
     order by table_schema, table_name`
  );

  const tables: TableInfo[] = [];

  for (const { table_schema, table_name } of tablesResult.rows) {
    const columns = await introspectColumns(client, table_schema, table_name);
    const estimatedRowCount = await estimateRowCount(client, table_schema, table_name);
    tables.push({ schema: table_schema, name: table_name, columns, estimatedRowCount });
  }

  return tables;
}

async function introspectColumns(
  client: Client,
  schema: string,
  table: string
): Promise<ColumnInfo[]> {
  const columnsResult = await client.query<{
    column_name: string;
    data_type: string;
    is_nullable: string;
  }>(
    `select column_name, data_type, is_nullable
     from information_schema.columns
     where table_schema = $1 and table_name = $2
     order by ordinal_position`,
    [schema, table]
  );

  const pkColumns = await getPrimaryKeyColumns(client, schema, table);
  const uniqueColumns = await getUniqueColumns(client, schema, table);
  const foreignKeys = await getForeignKeys(client, schema, table);

  return columnsResult.rows.map((row) => ({
    name: row.column_name,
    dataType: row.data_type,
    isNullable: row.is_nullable === "YES",
    isPrimaryKey: pkColumns.has(row.column_name),
    isUnique: uniqueColumns.has(row.column_name),
    foreignKey: foreignKeys.get(row.column_name) ?? null,
  }));
}

async function getPrimaryKeyColumns(
  client: Client,
  schema: string,
  table: string
): Promise<Set<string>> {
  const result = await client.query<{ column_name: string }>(
    `select kcu.column_name
     from information_schema.table_constraints tc
     join information_schema.key_column_usage kcu
       on tc.constraint_name = kcu.constraint_name and tc.table_schema = kcu.table_schema
     where tc.constraint_type = 'PRIMARY KEY'
       and tc.table_schema = $1 and tc.table_name = $2`,
    [schema, table]
  );
  return new Set(result.rows.map((r) => r.column_name));
}

async function getUniqueColumns(
  client: Client,
  schema: string,
  table: string
): Promise<Set<string>> {
  const result = await client.query<{ column_name: string }>(
    `select kcu.column_name
     from information_schema.table_constraints tc
     join information_schema.key_column_usage kcu
       on tc.constraint_name = kcu.constraint_name and tc.table_schema = kcu.table_schema
     where tc.constraint_type = 'UNIQUE'
       and tc.table_schema = $1 and tc.table_name = $2`,
    [schema, table]
  );
  return new Set(result.rows.map((r) => r.column_name));
}

async function getForeignKeys(
  client: Client,
  schema: string,
  table: string
): Promise<Map<string, { table: string; column: string }>> {
  const result = await client.query<{
    column_name: string;
    foreign_table: string;
    foreign_column: string;
  }>(
    `select
       kcu.column_name,
       ccu.table_name as foreign_table,
       ccu.column_name as foreign_column
     from information_schema.table_constraints tc
     join information_schema.key_column_usage kcu
       on tc.constraint_name = kcu.constraint_name and tc.table_schema = kcu.table_schema
     join information_schema.constraint_column_usage ccu
       on tc.constraint_name = ccu.constraint_name and tc.table_schema = ccu.table_schema
     where tc.constraint_type = 'FOREIGN KEY'
       and tc.table_schema = $1 and tc.table_name = $2`,
    [schema, table]
  );

  const map = new Map<string, { table: string; column: string }>();
  for (const row of result.rows) {
    map.set(row.column_name, { table: row.foreign_table, column: row.foreign_column });
  }
  return map;
}

async function estimateRowCount(client: Client, schema: string, table: string): Promise<number> {
  // reltuples is a fast planner estimate, not an exact count -- exact counts on large
  // tables during introspection would be a needless full scan.
  const result = await client.query<{ estimate: string }>(
    `select reltuples::bigint as estimate
     from pg_class
     where oid = to_regclass($1)`,
    [qualifiedName(schema, table)]
  );
  const estimate = Number(result.rows[0]?.estimate ?? 0);
  return estimate < 0 ? 0 : estimate;
}
