import type { Client } from "pg";
import { createWriteStream } from "node:fs";
import type { AnonymizeConfig, SubsetSpec, TableInfo } from "./types.js";
import { transformValue } from "../transformers/index.js";
import { qualifiedName, quoteIdent } from "./sql.js";

const CURSOR_BATCH_SIZE = 1000;

export interface MaskTarget {
  /** Write masked rows into another live Postgres connection (e.g. a fresh empty clone). */
  targetClient?: Client;
  /** Or write masked rows as INSERT statements to a SQL file. */
  outFile?: string;
  /** Or don't write anything at all -- just stream through real data and report what would happen. */
  dryRun?: boolean;
}

export interface RowSample {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export interface MaskProgress {
  table: string;
  rowsWritten: number;
  /** Populated only for dry runs, only on each table's first batch: a few real before/after rows. */
  sample?: RowSample[];
}

const DRY_RUN_SAMPLE_SIZE = 3;

/**
 * Pre-flight safety check for `mask --target`: returns the names of tables
 * that already have at least one row in the target connection.
 *
 * This exists because the most damaging mistake this tool could make isn't
 * a bug in the masking logic -- it's a typo'd connection string pointing
 * `--target` at a real database that already has data in it, silently
 * duplicating or colliding with it. A table missing entirely in the target
 * is not flagged here; that fails loudly and clearly on the insert itself.
 */
export async function findNonEmptyTargetTables(
  targetClient: Client,
  tables: TableInfo[]
): Promise<string[]> {
  const nonEmpty: string[] = [];
  for (const table of tables) {
    try {
      const result = await targetClient.query(
        `SELECT 1 FROM ${qualifiedName(table.schema, table.name)} LIMIT 1`
      );
      if (result.rows.length > 0) nonEmpty.push(table.name);
    } catch {
      // Table doesn't exist yet (or isn't queryable) in the target -- not this
      // check's job; the insert itself will fail with a clear error if so.
    }
  }
  return nonEmpty;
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

export interface TableQueryPlan {
  sql: string;
  params: unknown[];
  /** Set when this table is part of the subset closure and its PK values must be
   *  tracked so dependent tables can filter against them. Null for a plain full copy. */
  trackPkColumn: string | null;
}

/**
 * Decides how to select rows for a table when subsetting is requested.
 *
 * A table is part of the subset closure if it's an explicit root (named in
 * `subset`) or has a foreign key pointing at a table already in `includedIds`
 * (i.e. a parent that was itself subsetted, since tables are processed in
 * dependency order). Anything else -- lookup/reference tables with no path
 * back to a root -- is copied in full, which is also what keeps the closure
 * correct: an unfiltered parent already contains every id a child could
 * reference, so no filter is needed on that edge.
 *
 * Exported standalone (rather than folded into maskTable) so the query-planning
 * logic can be unit tested without mocking a live cursor/transaction.
 */
export function planTableQuery(
  table: TableInfo,
  subset: SubsetSpec | undefined,
  includedIds: Map<string, Set<string>>
): TableQueryPlan {
  const tableSql = qualifiedName(table.schema, table.name);
  const fullCopy: TableQueryPlan = { sql: `SELECT * FROM ${tableSql}`, params: [], trackPkColumn: null };

  if (!subset) return fullCopy;

  const isRoot = Object.prototype.hasOwnProperty.call(subset, table.name);
  const trackedParentFKs = table.columns.filter(
    (c) => c.foreignKey && c.foreignKey.table !== table.name && includedIds.has(c.foreignKey.table)
  );

  if (!isRoot && trackedParentFKs.length === 0) return fullCopy;

  const pkColumns = table.columns.filter((c) => c.isPrimaryKey);
  if (pkColumns.length !== 1) {
    throw new Error(
      `Cannot subset "${table.name}": subsetting requires a single-column primary key, found ${pkColumns.length}.`
    );
  }
  const trackPkColumn = pkColumns[0].name;

  if (isRoot) {
    return {
      sql: `SELECT * FROM ${tableSql} ORDER BY random() LIMIT $1`,
      params: [subset[table.name]],
      trackPkColumn,
    };
  }

  const conditions: string[] = [];
  const params: unknown[] = [];
  for (const column of trackedParentFKs) {
    params.push([...includedIds.get(column.foreignKey!.table)!]);
    conditions.push(`${quoteIdent(column.name)}::text = ANY($${params.length}::text[])`);
  }

  return {
    sql: `SELECT * FROM ${tableSql} WHERE ${conditions.join(" AND ")}`,
    params,
    trackPkColumn,
  };
}

/**
 * Streams every table through a server-side cursor (never loading a whole
 * table into memory), applies the configured transformer per column, and
 * writes the result to either a target database or a SQL dump file.
 *
 * When `subset` is given, only a coherent slice of the database is copied:
 * each root table is randomly sampled down to the requested row count, and
 * every table that depends on a root (directly or transitively, via FK) is
 * filtered down to just the rows that reference an included parent row --
 * so the result is small but never violates a foreign key.
 */
export async function maskDatabase(
  sourceClient: Client,
  tables: TableInfo[],
  config: AnonymizeConfig,
  target: MaskTarget,
  subset?: SubsetSpec,
  onProgress?: (progress: MaskProgress) => void
): Promise<void> {
  if (subset) {
    const tableNames = new Set(tables.map((t) => t.name));
    for (const name of Object.keys(subset)) {
      if (!tableNames.has(name)) {
        throw new Error(`--sample references unknown table "${name}"`);
      }
    }
  }

  const fileStream =
    target.outFile && !target.dryRun ? createWriteStream(target.outFile, { encoding: "utf8" }) : null;
  const orderedTables = sortTablesByDependency(tables);
  const includedIds = new Map<string, Set<string>>();

  try {
    for (const table of orderedTables) {
      await maskTable(sourceClient, table, config, target, fileStream, subset, includedIds, onProgress);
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
  subset: SubsetSpec | undefined,
  includedIds: Map<string, Set<string>>,
  onProgress?: (progress: MaskProgress) => void
): Promise<void> {
  const rules = config.tables[table.name]?.columns ?? {};
  const columnNames = table.columns.map((c) => c.name);
  const cursorName = `pgcloak_cur_${table.name}`.replace(/[^a-zA-Z0-9_]/g, "_");
  const plan = planTableQuery(table, subset, includedIds);
  const trackedIds = plan.trackPkColumn ? new Set<string>() : null;

  // READ ONLY: Postgres itself refuses any write to the source inside this transaction.
  await sourceClient.query("BEGIN TRANSACTION READ ONLY");
  let rowsWritten = 0;
  let firstBatch = true;
  try {
    await sourceClient.query(`DECLARE ${quoteIdent(cursorName)} NO SCROLL CURSOR FOR ${plan.sql}`, plan.params);

    for (;;) {
      const batch = await sourceClient.query(
        `FETCH FORWARD ${CURSOR_BATCH_SIZE} FROM ${quoteIdent(cursorName)}`
      );
      if (batch.rows.length === 0) break;

      if (trackedIds && plan.trackPkColumn) {
        for (const row of batch.rows) trackedIds.add(String(row[plan.trackPkColumn]));
      }

      const maskedRows = batch.rows.map((row) => maskRow(row, columnNames, rules, config.seedSecret));

      if (!target.dryRun) {
        if (target.targetClient) {
          await insertBatch(target.targetClient, table, columnNames, maskedRows);
        }
        if (fileStream) {
          writeInsertStatements(fileStream, table, columnNames, maskedRows);
        }
      }

      rowsWritten += maskedRows.length;
      const sample =
        target.dryRun && firstBatch
          ? batch.rows
              .slice(0, DRY_RUN_SAMPLE_SIZE)
              .map((row, i) => ({ before: row, after: maskedRows[i] }))
          : undefined;
      firstBatch = false;
      onProgress?.({ table: table.name, rowsWritten, sample });
    }

    await sourceClient.query(`CLOSE ${quoteIdent(cursorName)}`);
    await sourceClient.query("COMMIT");
    if (trackedIds) includedIds.set(table.name, trackedIds);
  } catch (err) {
    await sourceClient.query("ROLLBACK");
    throw err;
  }
}

export function maskRow(
  row: Record<string, unknown>,
  columnNames: string[],
  rules: AnonymizeConfig["tables"][string]["columns"],
  secret: string
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const column of columnNames) {
    const rule = rules[column];
    if (!rule) {
      result[column] = row[column];
      continue;
    }

    const value = row[column];
    if (rule.jsonPaths && typeof value === "object" && value !== null && !Array.isArray(value)) {
      const updated: Record<string, unknown> = { ...(value as Record<string, unknown>) };
      for (const [path, pathRule] of Object.entries(rule.jsonPaths)) {
        if (typeof updated[path] === "string") {
          updated[path] = transformValue(pathRule.transformer, updated[path], secret);
        }
      }
      result[column] = updated;
      continue;
    }

    result[column] = transformValue(rule.transformer, value, secret);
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

  const columnList = columnNames.map((c) => quoteIdent(c)).join(", ");
  const sql = `INSERT INTO ${qualifiedName(table.schema, table.name)} (${columnList}) VALUES ${valuePlaceholders.join(", ")}`;
  await targetClient.query(sql, values);
}

export function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value instanceof Date) return `'${value.toISOString()}'`;
  // json/jsonb columns come back from pg as parsed objects/arrays -- stringify
  // them back to JSON text rather than falling through to `String(value)`,
  // which would otherwise produce the literal text "[object Object]".
  if (typeof value === "object") return `'${JSON.stringify(value).replace(/'/g, "''")}'`;
  return `'${String(value).replace(/'/g, "''")}'`;
}

function writeInsertStatements(
  fileStream: ReturnType<typeof createWriteStream>,
  table: TableInfo,
  columnNames: string[],
  rows: Record<string, unknown>[]
): void {
  const columnList = columnNames.map((c) => quoteIdent(c)).join(", ");
  for (const row of rows) {
    const values = columnNames.map((c) => sqlLiteral(row[c])).join(", ");
    fileStream.write(
      `INSERT INTO ${qualifiedName(table.schema, table.name)} (${columnList}) VALUES (${values});\n`
    );
  }
}
