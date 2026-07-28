import { connect } from "../lib/db.js";
import { introspectDatabase } from "../lib/introspect.js";
import { readConfig } from "../lib/config.js";
import { maskDatabase } from "../lib/mask.js";

export interface MaskOptions {
  connectionString: string;
  config: string;
  targetConnectionString?: string;
  out?: string;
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

    console.log(
      targetClient
        ? `Masking into target database...`
        : `Masking into ${options.out}...`
    );

    await maskDatabase(
      sourceClient,
      tables,
      config,
      { targetClient, outFile: options.out },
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
