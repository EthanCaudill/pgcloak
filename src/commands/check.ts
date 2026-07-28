import { connect } from "../lib/db.js";
import { introspectDatabase } from "../lib/introspect.js";
import { detectPii } from "../lib/detect.js";
import { readConfig } from "../lib/config.js";
import { diffConfigAgainstSchema } from "../lib/check.js";

export interface CheckOptions {
  connectionString: string;
  config: string;
}

/**
 * CI gate: exits non-zero (via the returned boolean) if the live schema has
 * PII-shaped columns the config doesn't cover yet. Read-only, like `scan`.
 */
export async function runCheck(options: CheckOptions): Promise<boolean> {
  const client = await connect(options.connectionString);
  try {
    const config = await readConfig(options.config).catch(() => null);
    if (!config) {
      console.log(`No config found at ${options.config} -- run \`pgmask init\` first.`);
      return false;
    }

    const tables = await introspectDatabase(client);
    const findings = await detectPii(client, tables);
    const { uncovered, stale } = diffConfigAgainstSchema(tables, findings, config);

    if (stale.length > 0) {
      console.log(`Note: ${stale.length} config rule(s) reference column(s) no longer in the schema:`);
      for (const key of stale) console.log(`  ${key}`);
      console.log("");
    }

    if (uncovered.length === 0) {
      console.log("All likely-PII columns are covered by the config.");
      return true;
    }

    console.log(`${uncovered.length} likely-PII column(s) are NOT covered by ${options.config}:\n`);
    for (const f of uncovered) {
      const pct = Math.round(f.confidence * 100);
      console.log(
        `  ${f.table}.${f.column.padEnd(24)} -> suggests ${f.suggestedTransformer.padEnd(16)} (${pct}% confidence, ${f.reason})`
      );
    }
    console.log("\nRun `pgmask init` to refresh the config, or add these columns manually, then re-run `pgmask check`.");
    return false;
  } finally {
    await client.end();
  }
}
