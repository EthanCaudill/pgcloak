import type { AnonymizeConfig, SubsetSpec, TableRule } from "./types.js";

export type AuditTarget =
  | { type: "database"; connectionString: string }
  | { type: "file"; path: string }
  | { type: "dry-run" };

export interface AuditReport {
  toolVersion: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  source: string;
  target: { type: "database"; connection: string } | { type: "file"; path: string } | { type: "dry-run" };
  subset?: SubsetSpec;
  forced: boolean;
  totalRowsWritten: number;
  tables: Array<{ name: string; rowsWritten: number; columnsMasked: MaskedColumn[] }>;
}

export interface MaskedColumn {
  column: string;
  transformer: string;
}

export interface AuditReportInput {
  toolVersion: string;
  startedAt: Date;
  finishedAt: Date;
  sourceConnectionString: string;
  target: AuditTarget;
  subset?: SubsetSpec;
  forced: boolean;
  config: AnonymizeConfig;
  /** Ordered (table, final row count) pairs -- one per table actually processed. */
  tableRowCounts: Array<{ table: string; rowsWritten: number }>;
}

/**
 * Redacts the password out of a Postgres connection string before it can
 * end up written to an audit report -- audit reports are meant to be shared
 * with reviewers/compliance, so a leaked credential here would defeat the
 * entire point of the feature. Everything else (user, host, port, db name)
 * is exactly the kind of thing an audit trail is supposed to record.
 */
export function sanitizeConnectionString(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    if (url.password) url.password = "***";
    // libpq also accepts secrets as query parameters (?password=..., ?sslpassword=...).
    for (const key of [...url.searchParams.keys()]) {
      if (/pass(word)?|secret|token|sslkey/i.test(key)) url.searchParams.set(key, "***");
    }
    return url.toString();
  } catch {
    return "[unparseable connection string -- redacted]";
  }
}

function columnsMaskedFor(tableRule: TableRule | undefined): MaskedColumn[] {
  if (!tableRule) return [];
  const result: MaskedColumn[] = [];
  for (const [column, rule] of Object.entries(tableRule.columns)) {
    if (rule.jsonPaths) {
      for (const [path, pathRule] of Object.entries(rule.jsonPaths)) {
        result.push({ column: `${column}.${path}`, transformer: pathRule.transformer });
      }
    } else {
      result.push({ column, transformer: rule.transformer });
    }
  }
  return result;
}

/**
 * Builds a JSON-serializable record of a mask run: what ran, against what,
 * how long it took, and exactly which columns (including json paths) were
 * masked in each table -- compliance evidence that a masking pass actually
 * happened, without needing to re-derive it from logs.
 *
 * Pure and I/O-free; the caller (commands/mask.ts) supplies everything,
 * including already-sanitized-at-the-source row counts collected from
 * maskDatabase's progress callback.
 */
export function buildAuditReport(input: AuditReportInput): AuditReport {
  const tables = input.tableRowCounts.map(({ table, rowsWritten }) => ({
    name: table,
    rowsWritten,
    columnsMasked: columnsMaskedFor(input.config.tables[table]),
  }));

  const target: AuditReport["target"] =
    input.target.type === "database"
      ? { type: "database", connection: sanitizeConnectionString(input.target.connectionString) }
      : input.target.type === "file"
        ? { type: "file", path: input.target.path }
        : { type: "dry-run" };

  return {
    toolVersion: input.toolVersion,
    startedAt: input.startedAt.toISOString(),
    finishedAt: input.finishedAt.toISOString(),
    durationMs: input.finishedAt.getTime() - input.startedAt.getTime(),
    source: sanitizeConnectionString(input.sourceConnectionString),
    target,
    subset: input.subset,
    forced: input.forced,
    totalRowsWritten: tables.reduce((sum, t) => sum + t.rowsWritten, 0),
    tables,
  };
}
