import { writeFile } from "node:fs/promises";
import { connect } from "../lib/db.js";
import { introspectDatabase } from "../lib/introspect.js";
import { readConfig } from "../lib/config.js";
import { findNonEmptyTargetTables, maskDatabase } from "../lib/mask.js";
import { buildAuditReport } from "../lib/audit.js";
import { filterTables } from "../lib/tableFilter.js";
import { computeExpectedTotals, formatProgressLine } from "../lib/progress.js";
import type { AuditTarget } from "../lib/audit.js";
import type { SubsetSpec } from "../lib/types.js";

export interface MaskOptions {
  connectionString: string;
  config: string;
  targetConnectionString?: string;
  out?: string;
  sample?: SubsetSpec;
  force?: boolean;
  dryRun?: boolean;
  auditLog?: string;
  toolVersion: string;
  include?: string[];
  exclude?: string[];
}

function formatPreviewValue(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export async function runMask(options: MaskOptions): Promise<void> {
  if (!options.targetConnectionString && !options.out && !options.dryRun) {
    throw new Error("Specify --target <connection-string>, --out <file.sql>, or --dry-run");
  }

  const sourceClient = await connect(options.connectionString, { readOnly: true });
  const targetClient =
    options.targetConnectionString && !options.dryRun
      ? await connect(options.targetConnectionString)
      : undefined;

  try {
    const config = await readConfig(options.config);
    const allTables = await introspectDatabase(sourceClient);

    const filterResult = filterTables(allTables, { include: options.include, exclude: options.exclude });
    const tables = filterResult.tables;
    if (filterResult.autoIncluded.length > 0) {
      console.log(`Also including (FK dependency of an --include'd table): ${filterResult.autoIncluded.join(", ")}`);
    }
    for (const warning of filterResult.warnings) {
      console.log(`Warning: ${warning}`);
    }

    if (targetClient && !options.force) {
      const nonEmpty = await findNonEmptyTargetTables(targetClient, tables);
      if (nonEmpty.length > 0) {
        throw new Error(
          `Refusing to write into a target that already has data in: ${nonEmpty.join(", ")}. ` +
            `This is almost always a wrong --target connection string, not intentional. ` +
            `Pass --force if you really mean to write into it anyway.`
        );
      }
    }

    if (options.dryRun) {
      console.log("Dry run -- reading real data, applying transforms, writing nothing.");
      console.log("Note: the preview below prints a few REAL values. Don't run --dry-run where output is logged or shared (e.g. CI).\n");
    } else {
      console.log(targetClient ? `Masking into target database...` : `Masking into ${options.out}...`);
    }
    if (options.sample) {
      const summary = Object.entries(options.sample).map(([t, n]) => `${t}=${n}`).join(", ");
      console.log(`Subsetting from root table(s): ${summary}`);
    }

    const rowsWrittenByTable = new Map<string, number>();
    const startedAt = new Date();
    const expectedTotals = computeExpectedTotals(tables, options.sample);
    const tableStartTimes = new Map<string, number>();

    await maskDatabase(
      sourceClient,
      tables,
      config,
      { targetClient, outFile: options.out, dryRun: options.dryRun },
      options.sample,
      (progress) => {
        rowsWrittenByTable.set(progress.table, progress.rowsWritten);

        if (!options.dryRun) {
          if (!tableStartTimes.has(progress.table)) tableStartTimes.set(progress.table, Date.now());
          const line = formatProgressLine({
            table: progress.table,
            rowsWritten: progress.rowsWritten,
            expectedTotal: expectedTotals.get(progress.table),
            elapsedMs: Date.now() - tableStartTimes.get(progress.table)!,
          });
          process.stdout.write(`\r  ${line}`.padEnd(70));
          return;
        }

        if (progress.sample) {
          console.log(`${progress.table}:`);
          for (const { before, after } of progress.sample) {
            const changedColumns = Object.keys(after).filter(
              (col) => JSON.stringify(before[col]) !== JSON.stringify(after[col])
            );
            if (changedColumns.length === 0) {
              console.log(`  (no configured rules changed this row)`);
              continue;
            }
            for (const col of changedColumns) {
              console.log(`  ${col}: ${formatPreviewValue(before[col])} -> ${formatPreviewValue(after[col])}`);
            }
            console.log("");
          }
        }
        console.log(`  ${progress.rowsWritten} row(s) in ${progress.table} would be written\n`);
      }
    );

    console.log(options.dryRun ? "Dry run complete -- no data was written." : "\nDone.");

    if (options.auditLog) {
      const target: AuditTarget = options.dryRun
        ? { type: "dry-run" }
        : targetClient
          ? { type: "database", connectionString: options.targetConnectionString! }
          : { type: "file", path: options.out! };

      const report = buildAuditReport({
        toolVersion: options.toolVersion,
        startedAt,
        finishedAt: new Date(),
        sourceConnectionString: options.connectionString,
        target,
        subset: options.sample,
        forced: Boolean(options.force),
        config,
        tableRowCounts: [...rowsWrittenByTable.entries()].map(([table, rowsWritten]) => ({ table, rowsWritten })),
      });

      await writeFile(options.auditLog, JSON.stringify(report, null, 2), "utf8");
      console.log(`Audit report written to ${options.auditLog}`);
    }
  } finally {
    await sourceClient.end();
    if (targetClient) await targetClient.end();
  }
}
