#!/usr/bin/env node
import { createRequire } from "node:module";
import { Command } from "commander";
import { runInit } from "./commands/init.js";
import { runScan } from "./commands/scan.js";
import { runMask } from "./commands/mask.js";
import { runCheck } from "./commands/check.js";
import { runDashboard } from "./commands/dashboard.js";

const require = createRequire(import.meta.url);
const { version } = require("../package.json") as { version: string };

const program = new Command();

function collectSample(value: string, previous: Record<string, number>): Record<string, number> {
  const match = value.match(/^([A-Za-z_][A-Za-z0-9_]*)=(\d+)$/);
  if (!match) {
    throw new Error(`Invalid --sample value "${value}", expected format table=count (e.g. users=500)`);
  }
  const [, table, count] = match;
  previous[table] = Number(count);
  return previous;
}

program
  .name("pgcloak")
  .description("Mask real PII in a Postgres database for safe local development and testing.")
  .version(version);

program
  .command("scan")
  .description("Read-only audit: report likely PII columns without changing anything")
  .requiredOption("-c, --connection-string <url>", "Postgres connection string to scan")
  .action(async (opts) => {
    await runScan({ connectionString: opts.connectionString });
  });

program
  .command("init")
  .description("Introspect the database and generate a reviewable anonymize.yaml config")
  .requiredOption("-c, --connection-string <url>", "Postgres connection string to introspect")
  .option("-o, --out <file>", "Path to write the config", "anonymize.yaml")
  .option("-i, --interactive", "Walk through each finding and accept/change/skip it instead of accepting every suggestion")
  .action(async (opts) => {
    await runInit({ connectionString: opts.connectionString, out: opts.out, interactive: opts.interactive });
  });

program
  .command("mask")
  .description("Apply anonymize.yaml and write masked data to a target database or SQL file")
  .requiredOption("-c, --connection-string <url>", "Source Postgres connection string (read-only)")
  .option("-f, --config <file>", "Path to the config file", "anonymize.yaml")
  .option("-t, --target <url>", "Target Postgres connection string to write masked rows into")
  .option("-o, --out <file>", "Write masked data as INSERT statements to this SQL file instead")
  .option(
    "-s, --sample <table=count>",
    "Subset: randomly sample N rows from a root table and cascade to every FK-dependent table (repeatable)",
    collectSample,
    {}
  )
  .option("--force", "Skip the safety check that refuses to write into a --target that already has data")
  .option("--dry-run", "Read real data and apply transforms, but write nothing -- preview before/after values instead")
  .option("--audit-log <file>", "Write a JSON report of what was masked (tables, row counts, columns touched) to this file")
  .action(async (opts) => {
    await runMask({
      connectionString: opts.connectionString,
      config: opts.config,
      targetConnectionString: opts.target,
      out: opts.out,
      sample: Object.keys(opts.sample).length > 0 ? opts.sample : undefined,
      force: opts.force,
      dryRun: opts.dryRun,
      auditLog: opts.auditLog,
      toolVersion: version,
    });
  });

program
  .command("check")
  .description("CI gate: exit non-zero if the schema has PII-shaped columns the config doesn't cover yet")
  .requiredOption("-c, --connection-string <url>", "Postgres connection string to check")
  .option("-f, --config <file>", "Path to the config file", "anonymize.yaml")
  .action(async (opts) => {
    const ok = await runCheck({ connectionString: opts.connectionString, config: opts.config });
    if (!ok) process.exitCode = 1;
  });

program
  .command("dashboard")
  .description("Serve a local web dashboard of --audit-log run history")
  .option("-d, --dir <path>", "Directory to scan for --audit-log JSON files", ".")
  .option("-p, --port <port>", "Port to serve the dashboard on", "4848")
  .option("--no-open", "Don't automatically open the dashboard in your browser")
  .action(async (opts) => {
    await runDashboard({ dir: opts.dir, port: Number(opts.port), open: opts.open });
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(`\nError: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
