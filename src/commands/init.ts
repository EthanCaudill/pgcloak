import { connect } from "../lib/db.js";
import { introspectDatabase } from "../lib/introspect.js";
import { detectPii } from "../lib/detect.js";
import { detectJsonPii } from "../lib/detectJson.js";
import { buildConfigFromFindings, writeConfig } from "../lib/config.js";
import { applyFindingDecisions, createLineReader } from "../lib/interactive.js";
import type { FindingDecision, LineReader } from "../lib/interactive.js";
import { TRANSFORMER_NAMES } from "../lib/types.js";
import type { TransformerName } from "../lib/types.js";

export interface InitOptions {
  connectionString: string;
  out: string;
  interactive?: boolean;
}

interface Choice {
  label: string;
  value: string;
}

async function promptChoice(reader: LineReader, message: string, choices: Choice[]): Promise<string> {
  console.log(message);
  choices.forEach((c, i) => console.log(`  ${i + 1}. ${c.label}`));
  for (;;) {
    process.stdout.write(`Choice [1-${choices.length}]: `);
    const line = await reader.next();
    if (line === undefined) {
      throw new Error("Input ended before all findings were reviewed.");
    }
    const index = Number(line.trim()) - 1;
    if (Number.isInteger(index) && index >= 0 && index < choices.length) {
      return choices[index].value;
    }
    console.log(`Please enter a number between 1 and ${choices.length}.`);
  }
}

/** Walks the user through one finding at a time: accept the suggestion, pick a different
 *  transformer, or exclude it from the config entirely. Shared by both plain-column and
 *  json-path findings, which have the same suggestedTransformer/confidence/reason shape. */
async function collectDecisions<
  T extends { suggestedTransformer: TransformerName; confidence: number; reason: string }
>(reader: LineReader, items: T[], labelFor: (item: T) => string): Promise<FindingDecision[]> {
  const decisions: FindingDecision[] = [];

  for (const item of items) {
    const pct = Math.round(item.confidence * 100);
    const action = await promptChoice(
      reader,
      `\n${labelFor(item)}\n  suggests: ${item.suggestedTransformer} (${pct}% confidence -- ${item.reason})`,
      [
        { label: `Accept (${item.suggestedTransformer})`, value: "accept" },
        { label: "Change transformer", value: "change" },
        { label: "Skip -- exclude from config", value: "skip" },
      ]
    );

    if (action === "skip") {
      decisions.push({ action: "skip" });
      continue;
    }
    if (action === "accept") {
      decisions.push({ action: "accept" });
      continue;
    }

    const transformer = (await promptChoice(
      reader,
      `Choose a transformer for ${labelFor(item)}:`,
      TRANSFORMER_NAMES.map((t) => ({ label: t, value: t }))
    )) as TransformerName;
    decisions.push({ action: "change", transformer });
  }

  return decisions;
}

export async function runInit(options: InitOptions): Promise<void> {
  const client = await connect(options.connectionString, { readOnly: true });
  try {
    console.log("Introspecting schema...");
    const tables = await introspectDatabase(client);
    console.log(`Found ${tables.length} table(s). Sampling for PII...`);

    const findings = await detectPii(client, tables);
    const jsonFindings = await detectJsonPii(client, tables);

    let finalFindings = findings;
    let finalJsonFindings = jsonFindings;

    if (options.interactive && findings.length + jsonFindings.length > 0) {
      const reader = createLineReader();
      try {
        console.log(
          `\nReviewing ${findings.length + jsonFindings.length} finding(s) -- accept, change, or skip each one.`
        );
        const columnDecisions = await collectDecisions(reader, findings, (f) => `${f.table}.${f.column}`);
        const jsonDecisions = await collectDecisions(reader, jsonFindings, (f) => `${f.table}.${f.column}.${f.path}`);
        finalFindings = applyFindingDecisions(findings, columnDecisions);
        finalJsonFindings = applyFindingDecisions(jsonFindings, jsonDecisions);
      } finally {
        reader.close();
      }
    }

    const config = buildConfigFromFindings(tables, finalFindings, finalJsonFindings);
    await writeConfig(config, options.out);

    const total = finalFindings.length + finalJsonFindings.length;
    console.log(
      `\nWrote ${options.out} with ${total} column rule(s)${finalJsonFindings.length > 0 ? ` (including ${finalJsonFindings.length} json path rule(s))` : ""}.`
    );
    console.log("Review it before running `pgcloak mask` -- especially anything below 80% confidence.");
  } finally {
    await client.end();
  }
}
