import { connect } from "../lib/db.js";
import { introspectDatabase } from "../lib/introspect.js";
import { detectPii } from "../lib/detect.js";
import { detectJsonPii } from "../lib/detectJson.js";

export interface ScanOptions {
  connectionString: string;
}

/** Read-only PII audit -- makes no changes, writes no config. Doubles as a demo. */
export async function runScan(options: ScanOptions): Promise<void> {
  const client = await connect(options.connectionString, { readOnly: true });
  try {
    const tables = await introspectDatabase(client);
    const findings = await detectPii(client, tables);
    const jsonFindings = await detectJsonPii(client, tables);

    if (findings.length === 0 && jsonFindings.length === 0) {
      console.log("No likely PII columns detected.");
      return;
    }

    console.log(`Found ${findings.length + jsonFindings.length} likely PII column(s)/json path(s):\n`);

    const byTable = new Map<string, string[]>();
    for (const f of findings) {
      const pct = Math.round(f.confidence * 100);
      const list = byTable.get(f.table) ?? [];
      list.push(`${f.column.padEnd(24)} -> ${f.suggestedTransformer.padEnd(16)} (${pct}% confidence, ${f.reason})`);
      byTable.set(f.table, list);
    }
    for (const f of jsonFindings) {
      const pct = Math.round(f.confidence * 100);
      const list = byTable.get(f.table) ?? [];
      list.push(`${(f.column + "." + f.path).padEnd(24)} -> ${f.suggestedTransformer.padEnd(16)} (${pct}% confidence, ${f.reason})`);
      byTable.set(f.table, list);
    }

    for (const [table, lines] of byTable) {
      console.log(`  ${table}`);
      for (const line of lines) console.log(`    ${line}`);
      console.log("");
    }

    console.log("Run `pgcloak init` to generate a reviewable config for these findings.");
  } finally {
    await client.end();
  }
}
