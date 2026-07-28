#!/usr/bin/env node
import { createRequire } from "node:module";
import { Command } from "commander";
import { runInit } from "./commands/init.js";
import { runScan } from "./commands/scan.js";
import { runMask } from "./commands/mask.js";
import { runCheck } from "./commands/check.js";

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

function collectList(value: string, previous: string[]): string[] {
  previous.push(value);
  return previous;
}

// -c/--connection-string falls back to $DATABASE_URL (the de facto standard
// env var basically every DB tool/ORM already reads) so it doesn't have to
// be re-typed/pasted on every invocation when it's already in the environment.
function resolveConnectionString(value: string | undefined): string {
  const connectionString = value ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "No connection string provided. Pass -c/--connection-string <url> or set the DATABASE_URL environment variable."
    );
  }
  return connectionString;
}

program
  .name("pgcloak")
  .description("Mask real PII in a Postgres database for safe local development and testing.")
  .version(version);

program
  .command("scan")
  .description("Read-only audit: report likely PII columns without changing anything")
  .option("-c, --connection-string <url>", "Postgres connection string to scan (or set DATABASE_URL)")
  .action(async (opts) => {
    await runScan({ connectionString: resolveConnectionString(opts.connectionString) });
  });

program
  .command("init")
  .description("Introspect the database and generate a reviewable anonymize.yaml config")
  .option("-c, --connection-string <url>", "Postgres connection string to introspect (or set DATABASE_URL)")
  .option("-o, --out <file>", "Path to write the config", "anonymize.yaml")
  .option("-i, --interactive", "Walk through each finding and accept/change/skip it instead of accepting every suggestion")
  .action(async (opts) => {
    await runInit({
      connectionString: resolveConnectionString(opts.connectionString),
      out: opts.out,
      interactive: opts.interactive,
    });
  });

program
  .command("mask")
  .description("Apply anonymize.yaml and write masked data to a target database or SQL file")
  .option("-c, --connection-string <url>", "Source Postgres connection string, read-only (or set DATABASE_URL)")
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
  .option(
    "--include <table>",
    "Only process this table (repeatable) -- FK dependencies are pulled in automatically",
    collectList,
    []
  )
  .option("--exclude <table>", "Skip this table entirely (repeatable)", collectList, [])
  .action(async (opts) => {
    await runMask({
      connectionString: resolveConnectionString(opts.connectionString),
      config: opts.config,
      targetConnectionString: opts.target,
      out: opts.out,
      sample: Object.keys(opts.sample).length > 0 ? opts.sample : undefined,
      force: opts.force,
      dryRun: opts.dryRun,
      auditLog: opts.auditLog,
      toolVersion: version,
      include: opts.include.length > 0 ? opts.include : undefined,
      exclude: opts.exclude.length > 0 ? opts.exclude : undefined,
    });
  });

program
  .command("check")
  .description("CI gate: exit non-zero if the schema has PII-shaped columns the config doesn't cover yet")
  .option("-c, --connection-string <url>", "Postgres connection string to check (or set DATABASE_URL)")
  .option("-f, --config <file>", "Path to the config file", "anonymize.yaml")
  .action(async (opts) => {
    const ok = await runCheck({ connectionString: resolveConnectionString(opts.connectionString), config: opts.config });
    if (!ok) process.exitCode = 1;
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(`\nError: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
