#!/usr/bin/env node
import { Command } from "commander";
import { runInit } from "./commands/init.js";
import { runScan } from "./commands/scan.js";
import { runMask } from "./commands/mask.js";

const program = new Command();

program
  .name("pgmask")
  .description("Mask real PII in a Postgres database for safe local development and testing.")
  .version("0.1.0");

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
  .action(async (opts) => {
    await runInit({ connectionString: opts.connectionString, out: opts.out });
  });

program
  .command("mask")
  .description("Apply anonymize.yaml and write masked data to a target database or SQL file")
  .requiredOption("-c, --connection-string <url>", "Source Postgres connection string (read-only)")
  .option("-f, --config <file>", "Path to the config file", "anonymize.yaml")
  .option("-t, --target <url>", "Target Postgres connection string to write masked rows into")
  .option("-o, --out <file>", "Write masked data as INSERT statements to this SQL file instead")
  .action(async (opts) => {
    await runMask({
      connectionString: opts.connectionString,
      config: opts.config,
      targetConnectionString: opts.target,
      out: opts.out,
    });
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(`\nError: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
