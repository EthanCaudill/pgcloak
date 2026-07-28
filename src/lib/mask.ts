import type { Client } from "pg";
import { createWriteStream } from "node:fs";
import type { AnonymizeConfig, TableInfo } from "./types.js";
import { transformValue } from "../transformers/index.js";

const CURSOR_BATCH_SIZE = 1000;

export interface MaskTarget {
  /** Write masked rows into another live Postgres connection (e.g. a fresh empty clone). */
  targetClient?: Client;
  /** Or write masked rows as INSERT statements to a SQL file. */
  outFile?: string;
}

export interface MaskProgress {
  table: string;
  rowsWritten: number;
}

/**
 * Orders tables so a table is always masked after every other table its
 * foreign keys point to. Without this, inserting `orders` (which has a FK to
 * `users`) before `users` exists in the target throws a FK violation --
 * exactly what happens if tables are processed in, say, alphabetical order.
 *
 * Self-referencing FKs are ignored (they don't block ordering). A genuine
 * cycle between two tables can't be resolved by ordering alone; any tables
 * still unplaced once no more progress can be made are appended as-is, since
 * that's a schema property this tool can't fix, only surface.
 */
export function sortTablesByDependency(tables: TableInfo[]): TableInfo[] {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const dependsOn = new Map<string, Set<string>>();

  for (const table of tables) {
    const deps = new Set<string>();
    for (const column of table.columns) {
      const fkTable = column.foreignKey?.table;
      if (fkTable && fkTable !== table.name && byName.has(fkTable)) {
        deps.add(fkTable);
      }
    }
    dependsOn.set(table.name, deps);
  }

  const sorted: TableInfo[] = [];
  const placed = new Set<string>();
  const remaining = new Set(tables.map((t) => t.name));

  while (remaining.size > 0) {
    const ready = [...remaining].filter((name) => {
      const deps = dependsOn.get(name)!;
      return [...deps].every((dep) => placed.has(dep));
    });

    if (ready.length === 0) {
      // Circular FK dependency -- can't be topologically sorted. Append
      // whatever's left in its original order rather than looping forever.
      for (const name of remaining) sorted.push(byName.get(name)!);
      break;
    }

    for (const name of ready) {
      sorted.push(byName.get(name)!);
      placed.add(name);
      remaining.delete(name);
    }
  }

  return sorted;
}

/**
 * Streams every table through a server-side cursor (never loading a whole
 * table into memory), applies the configured transformer per column, and
 * writes the result to either a target database or a SQL dump file.
 */
export async function maskDatabase(
  sourceClient: Client,
  tables: TableInfo[],
  config: AnonymizeConfig,
  target: MaskTarget,
  onProgress?: (progress: MaskProgress) => void
): Promise<void> {
  const fileStream = target.outFile ? createWriteStream(target.outFile, { encoding: "utf8" }) : null;
  const orderedTables = sortTablesByDependency(tables);

  try {
    for (const table of orderedTables) {
      await maskTable(sourceClient, table, config, target, fileStream, onProgress);
    }
  } finally {
    if (fileStream) {
      await new Promise<void>((resolve, reject) => {
        fileStream.end((err?: Error | null) => (err ? reject(err) : resolve()));
      });
    }
  }
}

async function maskTable(
  sourceClient: Client,
  table: TableInfo,
  config: AnonymizeConfig,
  target: MaskTarget,
  fileStream: ReturnType<typeof createWriteStream> | null,
  onProgress?: (progress: MaskProgress) => void
): Promise<void> {
  const rules = config.tables[table.name]?.columns ?? {};
  const columnNames = table.columns.map((c) => c.name);
  const cursorName = `pgmask_cur_${table.name}`.replace(/[^a-zA-Z0-9_]/g, "_");

  await sourceClient.query("BEGIN");
  let rowsWritten = 0;
  try {
    await sourceClient.query(
      `DECLARE "${cursorName}" NO SCROLL CURSOR FOR SELECT * FROM "${table.schema}"."${table.name}"`
    );

    for (;;) {
      const batch = await sourceClient.query(
        `FETCH FORWARD ${CURSOR_BATCH_SIZE} FROM "${cursorName}"`
      );
      if (batch.rows.length === 0) break;

      const maskedRows = batch.rows.map((row) => maskRow(row, columnNames, rules, config.seedSecret));

      if (target.targetClient) {
        await insertBatch(target.targetClient, table, columnNames, maskedRows);
      }
      if (fileStream) {
        writeInsertStatements(fileStream, table, columnNames, maskedRows);
      }

      rowsWritten += maskedRows.length;
      onProgress?.({ table: table.name, rowsWritten });
    }

    await sourceClient.query(`CLOSE "${cursorName}"`);
    await sourceClient.query("COMMIT");
  } catch (err) {
    await sourceClient.query("ROLLBACK");
    throw err;
  }
}

function maskRow(
  row: Record<string, unknown>,
  columnNames: string[],
  rules: Record<string, { transformer: string }>,
  secret: string
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const column of columnNames) {
    const rule = rules[column];
    result[column] = rule
      ? transformValue(rule.transformer as Parameters<typeof transformValue>[0], row[column], secret)
      : row[column];
  }
  return result;
}

async function insertBatch(
  targetClient: Client,
  table: TableInfo,
  columnNames: string[],
  rows: Record<string, unknown>[]
): Promise<void> {
  if (rows.length === 0) return;

  const valuePlaceholders: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  for (const row of rows) {
    const rowPlaceholders = columnNames.map(() => `$${paramIndex++}`);
    valuePlaceholders.push(`(${rowPlaceholders.join(", ")})`);
    for (const column of columnNames) values.push(row[column]);
  }

  const columnList = columnNames.map((c) => `"${c}"`).join(", ");
  const sql = `INSERT INTO "${table.schema}"."${table.name}" (${columnList}) VALUES ${valuePlaceholders.join(", ")}`;
  await targetClient.query(sql, values);
}

function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value instanceof Date) return `'${value.toISOString()}'`;
  return `'${String(value).replace(/'/g, "''")}'`;
}

function writeInsertStatements(
  fileStream: ReturnType<typeof createWriteStream>,
  table: TableInfo,
  columnNames: string[],
  rows: Record<string, unknown>[]
): void {
  const columnList = columnNames.map((c) => `"${c}"`).join(", ");
  for (const row of rows) {
    const values = columnNames.map((c) => sqlLiteral(row[c])).join(", ");
    fileStream.write(
      `INSERT INTO "${table.schema}"."${table.name}" (${columnList}) VALUES (${values});\n`
    );
  }
}
