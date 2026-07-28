// The array is the source of truth; TransformerName is derived from it so a
// list of "every valid transformer" (e.g. for an interactive picker) can
// never drift out of sync with the type.
export const TRANSFORMER_NAMES = [
  "fake_email",
  "fake_full_name",
  "fake_first_name",
  "fake_last_name",
  "fake_phone",
  "fake_address",
  "fake_ip",
  "redact",
  "null_out",
  "preserve_format",
  "partial_mask",
  "none",
] as const;

export type TransformerName = (typeof TRANSFORMER_NAMES)[number];

export interface ColumnInfo {
  name: string;
  dataType: string;
  isNullable: boolean;
  isPrimaryKey: boolean;
  isUnique: boolean;
  foreignKey: { table: string; column: string } | null;
}

export interface TableInfo {
  schema: string;
  name: string;
  columns: ColumnInfo[];
  estimatedRowCount: number;
}

export interface PiiFinding {
  table: string;
  column: string;
  suggestedTransformer: TransformerName;
  confidence: number;
  reason: string;
}

/** Same shape as PiiFinding, but for a single top-level key inside a json/jsonb column. */
export interface JsonPiiFinding {
  table: string;
  column: string;
  path: string;
  suggestedTransformer: TransformerName;
  confidence: number;
  reason: string;
}

export interface ColumnRule {
  transformer: TransformerName;
  confidence?: number;
  reason?: string;
  /** Top-level JSON object keys to transform individually (json/jsonb columns only).
   *  When present, only these keys are touched -- the top-level `transformer` is
   *  ignored for this column and every other key in the object passes through as-is. */
  jsonPaths?: Record<string, ColumnRule>;
}

export interface TableRule {
  columns: Record<string, ColumnRule>;
}

export interface AnonymizeConfig {
  version: 1;
  seedSecret: string;
  tables: Record<string, TableRule>;
}

/** Root table name -> number of rows to sample as the seed of a referential subset. */
export type SubsetSpec = Record<string, number>;
