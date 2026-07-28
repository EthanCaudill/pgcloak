export { connect } from "./lib/db.js";
export { introspectDatabase } from "./lib/introspect.js";
export { detectPii } from "./lib/detect.js";
export type { DetectOptions } from "./lib/detect.js";
export { detectJsonPii } from "./lib/detectJson.js";
export type { DetectJsonOptions } from "./lib/detectJson.js";
export { buildConfigFromFindings, readConfig, writeConfig } from "./lib/config.js";
export { diffConfigAgainstSchema } from "./lib/check.js";
export type { CheckResult } from "./lib/check.js";
export {
  findNonEmptyTargetTables,
  maskDatabase,
  planTableQuery,
  sortTablesByDependency,
} from "./lib/mask.js";
export type { MaskProgress, MaskTarget, RowSample, TableQueryPlan } from "./lib/mask.js";
export { applyFindingDecisions, createLineReader } from "./lib/interactive.js";
export type { FindingDecision, LineReader } from "./lib/interactive.js";
export { buildAuditReport, sanitizeConnectionString } from "./lib/audit.js";
export type { AuditReport, AuditReportInput, AuditTarget, MaskedColumn } from "./lib/audit.js";
export { filterTables } from "./lib/tableFilter.js";
export type { TableFilterOptions, TableFilterResult } from "./lib/tableFilter.js";
export { transformValue } from "./transformers/index.js";
export type {
  AnonymizeConfig,
  ColumnInfo,
  ColumnRule,
  JsonPiiFinding,
  PiiFinding,
  SubsetSpec,
  TableInfo,
  TableRule,
  TransformerName,
} from "./lib/types.js";
