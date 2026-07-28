import type { AnonymizeConfig, JsonPiiFinding, PiiFinding, TableInfo } from "./types.js";

export interface CheckResult {
  /** Likely-PII columns the detector found that have no rule in the config at all. */
  uncovered: PiiFinding[];
  /** Likely-PII json paths the detector found that have no jsonPaths rule in the config. */
  uncoveredJsonPaths: JsonPiiFinding[];
  /** "table.column" config entries that no longer exist in the live schema. */
  stale: string[];
}

/**
 * Compares what the PII detector sees in the live schema right now against
 * what anonymize.yaml actually covers. This is the CI gate: a new column
 * (or new json key) that looks like PII but has no rule yet is exactly the
 * kind of silent gap that should fail a build, not get discovered in a
 * leaked dev snapshot.
 *
 * Note: json keys aren't schema-enforced, so unlike `stale` for columns,
 * there's no reliable way to detect a jsonPaths rule that's gone stale --
 * a key just not appearing in the current sample doesn't mean it's gone.
 *
 * Pure and DB-free so it's cheap to unit test against fixture data.
 */
export function diffConfigAgainstSchema(
  tables: TableInfo[],
  findings: PiiFinding[],
  config: AnonymizeConfig,
  jsonFindings: JsonPiiFinding[] = []
): CheckResult {
  const uncovered = findings.filter((f) => !config.tables[f.table]?.columns?.[f.column]);
  const uncoveredJsonPaths = jsonFindings.filter(
    (f) => !config.tables[f.table]?.columns?.[f.column]?.jsonPaths?.[f.path]
  );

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

  return { uncovered, uncoveredJsonPaths, stale };
}
