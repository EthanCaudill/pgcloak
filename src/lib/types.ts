export type TransformerName =
  | "fake_email"
  | "fake_full_name"
  | "fake_first_name"
  | "fake_last_name"
  | "fake_phone"
  | "fake_address"
  | "fake_ip"
  | "redact"
  | "null_out"
  | "preserve_format"
  | "none";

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

export interface ColumnRule {
  transformer: TransformerName;
  confidence?: number;
  reason?: string;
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
