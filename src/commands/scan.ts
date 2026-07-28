import { connect } from "../lib/db.js";
import { introspectDatabase } from "../lib/introspect.js";
import { detectPii } from "../lib/detect.js";

export interface ScanOptions {
  connectionString: string;
}

/** Read-only PII audit -- makes no changes, writes no config. Doubles as a demo. */
export async function runScan(options: ScanOptions): Promise<void> {
  const client = await connect(options.connectionString);
  try {
    const tables = await introspectDatabase(client);
    const findings = await detectPii(client, tables);

    if (findings.length === 0) {
      console.log("No likely PII columns detected.");
      return;
    }

    console.log(`Found ${findings.length} likely PII column(s):\n`);

    const byTable = new Map<string, typeof findings>();
    for (const finding of findings) {
      const list = byTable.get(finding.table) ?? [];
      list.push(finding);
      byTable.set(finding.table, list);
    }

    for (const [table, tableFindings] of byTable) {
      console.log(`  ${table}`);
      for (const f of tableFindings) {
        const pct = Math.round(f.confidence * 100);
        console.log(`    ${f.column.padEnd(24)} -> ${f.suggestedTransformer.padEnd(16)} (${pct}% confidence, ${f.reason})`);
      }
      console.log("");
    }

    console.log("Run `pgmask init` to generate a reviewable config for these findings.");
  } finally {
    await client.end();
  }
}
