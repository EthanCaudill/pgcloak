import type { Client } from "pg";
import type { JsonPiiFinding, TableInfo } from "./types.js";
import { classifyStringSamples, matchNamePattern } from "./detect.js";
import { qualifiedName, quoteIdent } from "./sql.js";

const JSON_TYPES = new Set(["json", "jsonb"]);

export interface DetectJsonOptions {
  sampleSize?: number;
  sampleConfidenceThreshold?: number;
}

/**
 * Same idea as detectPii, but for PII hiding inside json/jsonb columns --
 * a `metadata jsonb` column with an `email` key is invisible to plain
 * column-name/content detection, but is exactly the kind of thing that
 * leaks in a masked copy if nobody notices.
 *
 * MVP scope: only top-level object keys are inspected (no recursion into
 * nested objects/arrays). Each row's JSON is already parsed into a JS object
 * by the pg driver, so no manual JSON.parse is needed here.
 */
export async function detectJsonPii(
  client: Client,
  tables: TableInfo[],
  options: DetectJsonOptions = {}
): Promise<JsonPiiFinding[]> {
  const sampleSize = options.sampleSize ?? 200;
  const threshold = options.sampleConfidenceThreshold ?? 0.6;
  const findings: JsonPiiFinding[] = [];

  for (const table of tables) {
    for (const column of table.columns) {
      // Not gating on estimatedRowCount -- see the comment on the equivalent
      // check in detect.ts; reltuples reads 0 for any un-ANALYZEd table.
      if (!JSON_TYPES.has(column.dataType)) continue;

      const result = await client.query(
        `select ${quoteIdent(column.name)} as val
         from ${qualifiedName(table.schema, table.name)}
         where ${quoteIdent(column.name)} is not null
         limit $1`,
        [sampleSize]
      );

      const valuesByKey = new Map<string, string[]>();
      for (const row of result.rows) {
        const obj = row.val;
        if (typeof obj !== "object" || obj === null || Array.isArray(obj)) continue;
        for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
          if (typeof value !== "string") continue;
          const list = valuesByKey.get(key) ?? [];
          list.push(value);
          valuesByKey.set(key, list);
        }
      }

      for (const [path, values] of valuesByKey) {
        const nameMatch = matchNamePattern(path);
        if (nameMatch) {
          findings.push({
            table: table.name,
            column: column.name,
            path,
            suggestedTransformer: nameMatch.transformer,
            confidence: 0.9,
            reason: `json key "${path}" -- ${nameMatch.reason}`,
          });
          continue;
        }

        const sample = classifyStringSamples(values);
        if (sample.nonNullSampled === 0) continue;

        if (sample.email >= threshold) {
          findings.push({
            table: table.name,
            column: column.name,
            path,
            suggestedTransformer: "fake_email",
            confidence: sample.email,
            reason: `${Math.round(sample.email * 100)}% of sampled "${path}" values look like emails`,
          });
        } else if (sample.cardLike >= threshold) {
          findings.push({
            table: table.name,
            column: column.name,
            path,
            suggestedTransformer: "redact",
            confidence: sample.cardLike,
            reason: `${Math.round(sample.cardLike * 100)}% of sampled "${path}" values pass a Luhn check (looks like payment card numbers)`,
          });
        } else if (sample.phone >= threshold) {
          findings.push({
            table: table.name,
            column: column.name,
            path,
            suggestedTransformer: "fake_phone",
            confidence: sample.phone,
            reason: `${Math.round(sample.phone * 100)}% of sampled "${path}" values look like phone numbers`,
          });
        }
      }
    }
  }

  return findings;
}
