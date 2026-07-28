import type { AnonymizeConfig, PiiFinding, TableInfo } from "./types.js";

export interface CheckResult {
  /** Likely-PII columns the detector found that have no rule in the config at all. */
  uncovered: PiiFinding[];
  /** "table.column" config entries that no longer exist in the live schema. */
  stale: string[];
}

/**
 * Compares what the PII detector sees in the live schema right now against
 * what anonymize.yaml actually covers. This is the CI gate: a new column
 * that looks like PII but has no rule yet is exactly the kind of silent gap
 * that should fail a build, not get discovered in a leaked dev snapshot.
 *
 * Pure and DB-free so it's cheap to unit test against fixture data.
 */
export function diffConfigAgainstSchema(
  tables: TableInfo[],
  findings: PiiFinding[],
  config: AnonymizeConfig
): CheckResult {
  const uncovered = findings.filter((f) => !config.tables[f.table]?.columns?.[f.column]);

  const schemaColumns = new Set<string>();
  for (const table of tables) {
    for (const column of table.columns) schemaColumns.add(`${table.name}.${column.name}`);
  }

  const stale: string[] = [];
  for (const [tableName, rule] of Object.entries(config.tables)) {
    for (const columnName of Object.keys(rule.columns)) {
      const key = `${tableName}.${columnName}`;
      if (!schemaColumns.has(key)) stale.push(key);
    }
  }

  return { uncovered, stale };
}
