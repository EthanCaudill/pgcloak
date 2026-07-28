import type { TableInfo } from "./types.js";

export interface TableFilterOptions {
  include?: string[];
  exclude?: string[];
}

export interface TableFilterResult {
  tables: TableInfo[];
  /** Tables not explicitly named in --include but pulled in because an included table depends on them via FK. */
  autoIncluded: string[];
  /** Non-fatal warnings -- e.g. a remaining table's FK points at an excluded table. */
  warnings: string[];
}

function collectAncestors(table: TableInfo, byName: Map<string, TableInfo>, selected: Set<string>): void {
  for (const column of table.columns) {
    const fkTable = column.foreignKey?.table;
    if (!fkTable || fkTable === table.name || selected.has(fkTable)) continue;
    const parent = byName.get(fkTable);
    if (!parent) continue;
    selected.add(fkTable);
    collectAncestors(parent, byName, selected);
  }
}

/**
 * Scopes a `mask` run to a subset of tables -- --include to work with just
 * a handful of tables, --exclude to skip ones that are huge/irrelevant/not
 * meant to be shared.
 *
 * --include auto-pulls in every table an included table depends on via FK
 * (transitively), since processing "orders" without "users" would violate
 * the foreign key on insert -- there's no legitimate reason to want the
 * child without its parent, so this happens silently rather than erroring.
 *
 * --exclude does NOT cascade the other direction: excluding a parent that a
 * remaining table still references is a real FK-integrity risk (unless the
 * target already has matching rows, e.g. a shared static lookup table), so
 * it's surfaced as a warning rather than silently dropped or hard-blocked.
 */
export function filterTables(tables: TableInfo[], options: TableFilterOptions): TableFilterResult {
  const include = options.include ?? [];
  const exclude = options.exclude ?? [];

  if (include.length > 0 && exclude.length > 0) {
    throw new Error("--include and --exclude can't be used together -- pick one.");
  }

  const byName = new Map(tables.map((t) => [t.name, t]));
  const allNames = new Set(tables.map((t) => t.name));

  if (include.length > 0) {
    const unknown = include.filter((name) => !allNames.has(name));
    if (unknown.length > 0) {
      throw new Error(`--include references unknown table(s): ${unknown.join(", ")}`);
    }

    const selected = new Set(include);
    for (const name of include) {
      collectAncestors(byName.get(name)!, byName, selected);
    }

    return {
      tables: tables.filter((t) => selected.has(t.name)),
      autoIncluded: [...selected].filter((name) => !include.includes(name)),
      warnings: [],
    };
  }

  if (exclude.length > 0) {
    const unknown = exclude.filter((name) => !allNames.has(name));
    if (unknown.length > 0) {
      throw new Error(`--exclude references unknown table(s): ${unknown.join(", ")}`);
    }

    const excludedSet = new Set(exclude);
    const remaining = tables.filter((t) => !excludedSet.has(t.name));

    const warnings: string[] = [];
    for (const table of remaining) {
      for (const column of table.columns) {
        const fkTable = column.foreignKey?.table;
        if (fkTable && excludedSet.has(fkTable)) {
          warnings.push(
            `${table.name}.${column.name} references excluded table "${fkTable}" -- inserting may fail unless the target already has matching rows.`
          );
        }
      }
    }

    return { tables: remaining, autoIncluded: [], warnings };
  }

  return { tables, autoIncluded: [], warnings: [] };
}
