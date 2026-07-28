import { connect } from "../lib/db.js";
import { introspectDatabase } from "../lib/introspect.js";
import { detectPii } from "../lib/detect.js";
import { buildConfigFromFindings, writeConfig } from "../lib/config.js";

export interface InitOptions {
  connectionString: string;
  out: string;
}

export async function runInit(options: InitOptions): Promise<void> {
  const client = await connect(options.connectionString);
  try {
    console.log("Introspecting schema...");
    const tables = await introspectDatabase(client);
    console.log(`Found ${tables.length} table(s). Sampling for PII...`);

    const findings = await detectPii(client, tables);
    const config = buildConfigFromFindings(tables, findings);

    await writeConfig(config, options.out);

    console.log(`\nWrote ${options.out} with ${findings.length} suggested column rule(s).`);
    console.log("Review it before running `pgmask mask` -- especially anything below 80% confidence.");
  } finally {
    await client.end();
  }
}
