import type { Client } from "pg";
import type { PiiFinding, TableInfo, TransformerName } from "./types.js";
import { qualifiedName, quoteIdent } from "./sql.js";

export interface NamePattern {
  regex: RegExp;
  transformer: TransformerName;
  reason: string;
}

// Column-name heuristics, checked in order. First match wins.
const NAME_PATTERNS: NamePattern[] = [
  { regex: /^(email|email_address|e_mail)$/i, transformer: "fake_email", reason: "column name matches email pattern" },
  { regex: /email/i, transformer: "fake_email", reason: "column name contains 'email'" },
  { regex: /^(first_?name|given_?name|fname)$/i, transformer: "fake_first_name", reason: "column name matches first-name pattern" },
  { regex: /^(last_?name|surname|family_?name|lname)$/i, transformer: "fake_last_name", reason: "column name matches last-name pattern" },
  { regex: /^(full_?name|display_?name|customer_?name)$/i, transformer: "fake_full_name", reason: "column name matches full-name pattern" },
  { regex: /^name$/i, transformer: "fake_full_name", reason: "column name is 'name'" },
  { regex: /(phone|mobile|cell)/i, transformer: "fake_phone", reason: "column name suggests a phone number" },
  // Checked before the general "address" pattern below, since "ip_address"
  // would otherwise match on the substring "address" first.
  { regex: /^ip_?address$/i, transformer: "fake_ip", reason: "column name matches IP address pattern" },
  { regex: /(address|street|city|zip|postal)/i, transformer: "fake_address", reason: "column name suggests a physical address" },
  { regex: /^(ssn|social_security)/i, transformer: "redact", reason: "column name suggests a government ID" },
  { regex: /(card_?number|credit_?card|cc_number)/i, transformer: "redact", reason: "column name suggests a payment card number" },
  { regex: /(password|password_hash|secret|token|api_key)/i, transformer: "redact", reason: "column name suggests a credential" },
  { regex: /(dob|date_of_birth|birth_?date)/i, transformer: "redact", reason: "column name suggests a birth date" },
];

/** First name pattern that matches `name`, if any -- exported so JSON key detection can reuse it. */
export function matchNamePattern(name: string): NamePattern | undefined {
  return NAME_PATTERNS.find((p) => p.regex.test(name));
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^[+]?[\d\s().-]{7,20}$/;

function luhnCheck(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (shouldDouble) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    shouldDouble = !shouldDouble;
  }
  return digits.length >= 12 && sum % 10 === 0;
}

/**
 * Given a batch of already-fetched values, returns the fraction that match
 * each candidate validator, e.g. { email: 0.94 }. Decoupled from the query
 * itself so both plain-column sampling and JSON-path sampling (which fetch
 * their candidate values very differently) can share the same classification.
 */
export function classifyStringSamples(
  rawValues: unknown[]
): { email: number; phone: number; cardLike: number; nonNullSampled: number } {
  const nonNullSampled = rawValues.length;
  if (nonNullSampled === 0) {
    return { email: 0, phone: 0, cardLike: 0, nonNullSampled: 0 };
  }

  let emailMatches = 0;
  let phoneMatches = 0;
  let cardMatches = 0;

  for (const value of rawValues) {
    const str = String(value).trim();
    if (EMAIL_REGEX.test(str)) emailMatches++;
    if (PHONE_REGEX.test(str) && str.replace(/\D/g, "").length >= 7) phoneMatches++;

    const digitsOnly = str.replace(/\D/g, "");
    if (digitsOnly.length >= 13 && digitsOnly.length <= 19 && luhnCheck(digitsOnly)) {
      cardMatches++;
    }
  }

  return {
    email: emailMatches / nonNullSampled,
    phone: phoneMatches / nonNullSampled,
    cardLike: cardMatches / nonNullSampled,
    nonNullSampled,
  };
}

/** Scans up to `sampleSize` rows for one text column and classifies the values. */
async function sampleColumn(
  client: Client,
  schema: string,
  table: string,
  column: string,
  sampleSize: number
): Promise<{ email: number; phone: number; cardLike: number; nonNullSampled: number }> {
  const result = await client.query(
    `select ${quoteIdent(column)} as val
     from ${qualifiedName(schema, table)}
     where ${quoteIdent(column)} is not null
     limit $1`,
    [sampleSize]
  );

  return classifyStringSamples(result.rows.map((r) => r.val));
}

const SAMPLEABLE_TYPES = new Set([
  "character varying",
  "text",
  "character",
  "varchar",
  "bpchar",
]);

export interface DetectOptions {
  sampleSize?: number;
  sampleConfidenceThreshold?: number;
}

export async function detectPii(
  client: Client,
  tables: TableInfo[],
  options: DetectOptions = {}
): Promise<PiiFinding[]> {
  const sampleSize = options.sampleSize ?? 200;
  const threshold = options.sampleConfidenceThreshold ?? 0.6;
  const findings: PiiFinding[] = [];

  for (const table of tables) {
    for (const column of table.columns) {
      const nameMatch = matchNamePattern(column.name);
      if (nameMatch) {
        findings.push({
          table: table.name,
          column: column.name,
          suggestedTransformer: nameMatch.transformer,
          confidence: 0.9,
          reason: nameMatch.reason,
        });
        continue;
      }

      // Only sample text-ish columns; skip if the name already told us plainly.
      // Note: deliberately not gating on estimatedRowCount here -- it comes from
      // pg_class.reltuples, a planner statistic that reads 0 for any table that
      // hasn't been ANALYZEd yet (common for freshly seeded dev/staging data,
      // exactly what this tool is usually pointed at). The sampling query below
      // already costs nothing extra on a genuinely empty table.
      if (!SAMPLEABLE_TYPES.has(column.dataType)) {
        continue;
      }

      const sample = await sampleColumn(client, table.schema, table.name, column.name, sampleSize);
      if (sample.nonNullSampled === 0) continue;

      if (sample.email >= threshold) {
        findings.push({
          table: table.name,
          column: column.name,
          suggestedTransformer: "fake_email",
          confidence: sample.email,
          reason: `${Math.round(sample.email * 100)}% of sampled values look like emails`,
        });
      } else if (sample.cardLike >= threshold) {
        findings.push({
          table: table.name,
          column: column.name,
          suggestedTransformer: "redact",
          confidence: sample.cardLike,
          reason: `${Math.round(sample.cardLike * 100)}% of sampled values pass a Luhn check (looks like payment card numbers)`,
        });
      } else if (sample.phone >= threshold) {
        findings.push({
          table: table.name,
          column: column.name,
          suggestedTransformer: "fake_phone",
          confidence: sample.phone,
          reason: `${Math.round(sample.phone * 100)}% of sampled values look like phone numbers`,
        });
      }
    }
  }

  return findings;
}
