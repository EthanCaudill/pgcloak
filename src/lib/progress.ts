import type { SubsetSpec, TableInfo } from "./types.js";

/**
 * Decides the "expected total" rows for a table, if one is knowable, so the
 * progress display can show a percentage instead of just a running count.
 *
 * - Subsetted root table (named in `subset`): the exact requested sample
 *   size -- we know precisely how many rows the query will try to return.
 * - Full-copy run (no subsetting) with a usable estimate: `estimatedRowCount`
 *   (from pg_class.reltuples). Deliberately not used during a subset run
 *   even for non-root tables, since the full-table estimate has nothing to
 *   do with how many rows a FK-cascaded filter will actually match.
 * - Anything else (cascaded subset table, or an un-ANALYZEd table whose
 *   estimate reads 0): no known total, caller falls back to a plain count.
 */
export function computeExpectedTotals(tables: TableInfo[], subset?: SubsetSpec): Map<string, number> {
  const totals = new Map<string, number>();
  for (const table of tables) {
    if (subset && Object.prototype.hasOwnProperty.call(subset, table.name)) {
      totals.set(table.name, subset[table.name]);
    } else if (!subset && table.estimatedRowCount > 0) {
      totals.set(table.name, table.estimatedRowCount);
    }
  }
  return totals;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return "<1s";
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m${seconds}s`;
}

export interface ProgressLineParams {
  table: string;
  rowsWritten: number;
  expectedTotal?: number;
  /** Time elapsed for this table so far, for an ETA. Omit (or leave too small) to skip the ETA. */
  elapsedMs?: number;
}

/**
 * Builds the one-line progress display for a table, e.g.
 * "users: 1,234 / ~5,000 rows (25%, ~12s remaining)" when a total is known,
 * or "users: 1,234 rows" when it isn't. Pure and time-independent (the
 * caller supplies elapsedMs) so it's cheap to unit test exact output
 * without waiting on a real clock.
 */
export function formatProgressLine(params: ProgressLineParams): string {
  const { table, rowsWritten, expectedTotal, elapsedMs } = params;

  if (!expectedTotal || expectedTotal <= 0) {
    return `${table}: ${rowsWritten} rows`;
  }

  const percent = Math.min(100, Math.round((rowsWritten / expectedTotal) * 100));
  let line = `${table}: ${rowsWritten} / ~${expectedTotal} rows (${percent}%`;

  if (elapsedMs !== undefined && elapsedMs > 500 && rowsWritten > 0 && rowsWritten < expectedTotal) {
    const rate = rowsWritten / elapsedMs;
    const remainingMs = (expectedTotal - rowsWritten) / rate;
    line += `, ~${formatDuration(remainingMs)} remaining`;
  }

  return line + ")";
}
