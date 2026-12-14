/**
 * Quotes a Postgres identifier (table, schema, column or cursor name).
 *
 * Identifiers can't be sent as query parameters, so they have to be put
 * into the SQL text. Wrapping a name in double quotes isn't enough on its
 * own: Postgres allows `"` inside an identifier, so a table created as
 * `users"; DROP TABLE accounts; --` would break out of naive "${name}"
 * quoting -- in queries against the source, in inserts into the target, and
 * in every .sql dump file a teammate later replays. Doubling the embedded
 * quotes is Postgres's own escaping rule (the same as quote_ident()).
 */
export function quoteIdent(name: string): string {
  if (name.includes("\0")) {
    throw new Error("Identifier contains a NUL byte");
  }
  return `"${name.replace(/"/g, '""')}"`;
}

/** `"schema"."table"`, each part safely quoted. */
export function qualifiedName(schema: string, table: string): string {
  return `${quoteIdent(schema)}.${quoteIdent(table)}`;
}
