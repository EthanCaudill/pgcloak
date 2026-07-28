import { connect } from "../lib/db.js";
import { introspectDatabase } from "../lib/introspect.js";
import { readConfig } from "../lib/config.js";
import { findNonEmptyTargetTables, maskDatabase } from "../lib/mask.js";
import type { SubsetSpec } from "../lib/types.js";

export interface MaskOptions {
  connectionString: string;
  config: string;
  targetConnectionString?: string;
  out?: string;
  sample?: SubsetSpec;
  force?: boolean;
}

export async function runMask(options: MaskOptions): Promise<void> {
  if (!options.targetConnectionString && !options.out) {
    throw new Error("Specify either --target <connection-string> or --out <file.sql>");
  }

  const sourceClient = await connect(options.connectionString);
  const targetClient = options.targetConnectionString
    ? await connect(options.targetConnectionString)
    : undefined;

  try {
    const config = await readConfig(options.config);
    const tables = await introspectDatabase(sourceClient);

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

    console.log(
      targetClient
        ? `Masking into target database...`
        : `Masking into ${options.out}...`
    );
    if (options.sample) {
      const summary = Object.entries(options.sample).map(([t, n]) => `${t}=${n}`).join(", ");
      console.log(`Subsetting from root table(s): ${summary}`);
    }

    await maskDatabase(
      sourceClient,
      tables,
      config,
      { targetClient, outFile: options.out },
      options.sample,
      (progress) => {
        process.stdout.write(`\r  ${progress.table}: ${progress.rowsWritten} rows`.padEnd(60));
      }
    );

    console.log("\nDone.");
  } finally {
    await sourceClient.end();
    if (targetClient) await targetClient.end();
  }
}
