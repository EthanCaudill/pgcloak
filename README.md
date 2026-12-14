# pgcloak

[![npm version](https://img.shields.io/npm/v/pgcloak.svg)](https://www.npmjs.com/package/pgcloak)
[![CI](https://github.com/EthanCaudill/pgcloak/actions/workflows/ci.yml/badge.svg)](https://github.com/EthanCaudill/pgcloak/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/pgcloak.svg)](LICENSE)

Mask real PII in a Postgres database so local dev/test environments, CI,
and staging can use data shaped like production without ever exposing it.

## Why

Copying production data into local/staging/CI environments is the fastest
way to get realistic test data, and the fastest way to leak PII into
places it was never supposed to be. pgcloak sits between the two: it
introspects a real Postgres schema, figures out (with your review) which
columns actually hold sensitive data, and produces a masked copy that's
safe to hand to a developer, a CI pipeline, or a support engineer.

Everything is designed around one rule: **nothing gets masked without a
config you can read, diff, and approve in a PR.** pgcloak never silently
decides what's sensitive on your behalf.

## What it does

- **Detects PII** in plain columns (by name and by sampling real values) and
  inside `jsonb`/`json` columns (top-level keys).
- **Generates a reviewable config** (`anonymize.yaml`) instead of masking
  blindly: either all at once or walked through interactively, finding by
  finding.
- **Masks deterministically**: the same input always produces the same fake
  output, so a value repeated across tables (a shared email, say) stays
  consistent and joins in the masked copy don't silently break.
- **Subsets referentially**: instead of copying an entire database, sample
  N rows from a root table and cascade the same slice through every
  FK-dependent table, so the result is small *and* internally consistent.
- **Previews before writing anything** (`--dry-run`) and **refuses to
  clobber a target that already has data** unless you explicitly force it.
- **Gates CI** (`pgcloak check`) on newly-added PII-shaped columns that
  nobody's reviewed yet.
- **Writes audit reports** documenting exactly what a masking run touched,
  with credentials always redacted.
- **Works as a library**, not just a CLI. Every piece above is exported
  from the package root for programmatic use.

## Installation

```bash
npm install -g pgcloak
```

Requires Node.js 22 or newer.

Or build from source:

```bash
git clone https://github.com/EthanCaudill/pgcloak.git
cd pgcloak
npm install
npm run build
npm test        # optional, but a good way to confirm the build is sound
```

Every example below invokes the built CLI directly with `node dist/cli.js`.
If you `npm link` (or install globally as above), all the same commands
work as plain `pgcloak ...`.

## Quickstart

The `demo/` directory has a small two-database Docker setup: a seeded
"production" database and an empty clone with the same schema to mask into.

```bash
cd demo
docker compose up -d
cd ..

# 1. See what it finds, no changes made
node dist/cli.js scan -c postgres://demo:demo@localhost:5432/demo

# 2. Generate a reviewable config
node dist/cli.js init -c postgres://demo:demo@localhost:5432/demo
cat anonymize.yaml   # read it before continuing

# 3a. Mask into the empty target DB
node dist/cli.js mask \
  -c postgres://demo:demo@localhost:5432/demo \
  -t postgres://demo:demo@localhost:5433/demo

# 3b. ...or mask to a SQL file instead
node dist/cli.js mask \
  -c postgres://demo:demo@localhost:5432/demo \
  -o masked.sql

# verify: check the target DB has fake data but the same shape/row counts
docker exec -it demo-target_db-1 psql -U demo -d demo -c "select * from users;"
```

No Docker? Point `-c`/`-t` at any Postgres instance you already have.
pgcloak only needs a normal connection string and `SELECT`/`INSERT`
privileges (no superuser required).

## Commands

### `pgcloak scan`

Read-only PII audit. Introspects the schema, samples data, and prints what
it finds. It makes no changes and writes no file. Good first step, and safe to
run against production directly since it never writes anything.

```bash
node dist/cli.js scan -c <connection-string>
```

| Flag | Required | Description |
|---|---|---|
| `-c, --connection-string <url>` | no* | Postgres connection string to scan |

\* One of `-c` or the `DATABASE_URL` environment variable is required; `-c` wins if both are set.

### `pgcloak init`

Introspects the schema, samples data, and writes `anonymize.yaml`, the
config `mask` reads later. **Review this file before running `mask`.** It's
meant to be committed to git and reviewed in PRs like any other config.

```bash
node dist/cli.js init -c <connection-string> [options]
```

| Flag | Required | Default | Description |
|---|---|---|---|
| `-c, --connection-string <url>` | no* | | Postgres connection string to introspect |
| `-o, --out <file>` | no | `anonymize.yaml` | Path to write the config |
| `-i, --interactive` | no | off | Walk through each finding one at a time |

\* One of `-c` or the `DATABASE_URL` environment variable is required; `-c` wins if both are set.

With `--interactive`, every finding (plain column or json path) is
presented one at a time:

```
users.email
  suggests: fake_email (90% confidence -- column name matches email pattern)
  1. Accept (fake_email)
  2. Change transformer
  3. Skip -- exclude from config
Choice [1-3]:
```

- **Accept** keeps the suggested transformer.
- **Change transformer** lets you pick any of the [transformers](#transformers)
  instead.
- **Skip** excludes the finding from the config entirely (nothing masks it).

Without `--interactive`, every finding is accepted automatically. That is faster,
but you should still read the resulting file before trusting it.

### `pgcloak mask`

Reads the config, streams every table through a Postgres cursor (never
loading a whole table into memory), applies the configured transformer per
column, and writes the result somewhere: a target database, a SQL file, or
nowhere at all (`--dry-run`).

Progress is shown per table as it runs. When a total is knowable, it's a
real percentage and ETA, not just a counter -- `users: 250 / ~1000 rows
(25%, ~12s remaining)`. That total comes from `pg_class.reltuples` on a
full-copy run, or from the exact requested count on a `--sample` root
table; a cascaded (non-root) table during subsetting, or an un-ANALYZEd
table with no usable estimate, falls back to a plain row count instead of
guessing.

```bash
node dist/cli.js mask -c <connection-string> [options]
```

| Flag | Required | Default | Description |
|---|---|---|---|
| `-c, --connection-string <url>` | no* | | Source connection string, read-only |
| `-f, --config <file>` | no | `anonymize.yaml` | Path to the config file |
| `-t, --target <url>` | one of `-t`/`-o`/`--dry-run` | | Target connection string to write masked rows into |
| `-o, --out <file>` | one of `-t`/`-o`/`--dry-run` | | Write masked data as `INSERT` statements to this SQL file instead |
| `-s, --sample <table=count>` | no | | Subset: sample N rows from a root table and cascade to every FK-dependent table. Repeatable. |
| `--force` | no | off | Skip the safety check that refuses to write into a `--target` that already has data |
| `--dry-run` | one of `-t`/`-o`/`--dry-run` | | Apply every transform against real data and print before/after samples, but write nothing anywhere |
| `--audit-log <file>` | no | | Write a JSON report of what happened to this file |
| `--include <table>` | no | | Only process this table (repeatable) -- FK dependencies are pulled in automatically |
| `--exclude <table>` | no | | Skip this table entirely (repeatable) |

\* One of `-c` or the `DATABASE_URL` environment variable is required; `-c` wins if both are set. (`--target` has no such fallback -- it's always explicit.)

Exactly one of `--target`, `--out`, or `--dry-run` is required. `--include`
and `--exclude` can't be combined with each other -- pick one.

#### `--include`/`--exclude`

Scope a run to only some tables, instead of the whole schema:

```bash
# Only orders + whatever it depends on (users, automatically)
node dist/cli.js mask -c "$DATABASE_URL" --include orders --dry-run

# Everything except a huge/irrelevant table
node dist/cli.js mask -c "$DATABASE_URL" --exclude raw_events --dry-run
```

`--include` automatically pulls in every table an included table depends on
via foreign key, transitively -- there's no legitimate reason to want
`orders` without `users`, since inserting it into an empty target would
otherwise violate the FK. `--exclude` does **not** cascade the other
direction: if a remaining table still references an excluded one, that's
printed as a warning (not blocked), since you might have a valid reason --
e.g. excluding a static lookup table the target already has identically.

#### Safety guard on `--target`

`mask --target` refuses to write into a target that already has rows in
any table:

```
Error: Refusing to write into a target that already has data in: users.
This is almost always a wrong --target connection string, not intentional.
Pass --force if you really mean to write into it anyway.
```

This exists because the most damaging mistake this tool could make isn't a
bug in the masking logic. It's a typo'd connection string pointing
`--target` at a real database that already has data in it. Pass `--force`
if you genuinely mean to write into a non-empty target (e.g. a repeatable
nightly refresh job that truncates first).

#### `--dry-run`

Reads real data, applies every configured transform, and prints real
before/after values for a few rows per table. No target connection or
output file needed, and nothing is ever written:

```bash
node dist/cli.js mask --dry-run   # picks up $DATABASE_URL automatically
```

```
users:
  email: alice.johnson@example.com -> justice_moore88@yahoo.com
  ssn: 123-45-6789 -> [REDACTED]

  5 row(s) in users would be written
```

This is the way to sanity-check `anonymize.yaml` against real data before
ever pointing this tool at production. It composes with `--sample`, so you
can preview exactly what a subset run would produce.

#### `--audit-log`

Writes a JSON report after any run (real, `--out`, or `--dry-run`):

```json
{
  "toolVersion": "0.1.0",
  "startedAt": "2026-07-28T15:03:43.897Z",
  "finishedAt": "2026-07-28T15:03:43.912Z",
  "durationMs": 15,
  "source": "postgres://postgres:***@localhost:5432/pgcloak_demo",
  "target": { "type": "database", "connection": "postgres://postgres:***@localhost:5432/pgcloak_target" },
  "forced": false,
  "totalRowsWritten": 17,
  "tables": [
    {
      "name": "users", "rowsWritten": 5,
      "columnsMasked": [
        { "column": "email", "transformer": "fake_email" },
        { "column": "ssn", "transformer": "redact" }
      ]
    },
    { "name": "orders", "rowsWritten": 6, "columnsMasked": [{ "column": "customer_email", "transformer": "fake_email" }] }
  ]
}
```

`columnsMasked` records the transformer applied to each column (or json
path), not just the column name. That is real compliance evidence of what
actually happened to each column, not just that something did.

Connection string passwords are always redacted (`user:***@host:port/db`)
before they can touch the file, so the report itself is safe to hand to a
reviewer or attach to a compliance record. `target.type` is `"database"`,
`"file"`, or `"dry-run"` depending on how the run was invoked; `subset` is
present (and equal to whatever `--sample` flags were passed) only when
subsetting was used.

### `pgcloak check`

CI gate. Re-runs the same PII detection as `scan`, diffs it against
`anonymize.yaml`, and exits non-zero if the live schema has a PII-shaped
column (or json path) the config doesn't cover yet. For example, a migration just
added `users.date_of_birth` and nobody updated the config. Read-only, like
`scan`.

```bash
node dist/cli.js check -c <connection-string> [options]
```

| Flag | Required | Default | Description |
|---|---|---|---|
| `-c, --connection-string <url>` | no* | | Postgres connection string to check |
| `-f, --config <file>` | no | `anonymize.yaml` | Path to the config file |

\* One of `-c` or the `DATABASE_URL` environment variable is required; `-c` wins if both are set.

Wire it into CI right after migrations run, before anything masks or
copies data:

```bash
node dist/cli.js check || exit 1   # picks up $DATABASE_URL automatically
```

It also (non-fatally) flags stale config entries (rules referencing
columns or tables that no longer exist in the schema) as a note, so the
config doesn't quietly accumulate dead entries.

## The config file (`anonymize.yaml`)

Generated by `init`, meant to be committed and reviewed like any other
config. Full shape:

```yaml
version: 1
seedSecret: 92d18eb1409ce469ea50ec57a24a62ba   # keep this out of source control in real use
tables:
  users:
    columns:
      email:
        transformer: fake_email
        confidence: 0.9
        reason: column name matches email pattern
      ssn:
        transformer: redact
        confidence: 0.9
        reason: column name suggests a government ID
  orders:
    columns:
      metadata:
        transformer: none        # ignored once jsonPaths is set
        jsonPaths:
          email:
            transformer: fake_email
```

- **`seedSecret`** is the HMAC key behind [deterministic masking](#deterministic-masking).
  `init` generates a fresh random one each time. Treat it like a password:
  in real use, remove it from the file and set `PGCLOAK_SEED_SECRET` in the
  environment instead (see [Security model](#security-model)). It's checked
  into this repo's own `anonymize.yaml` only because that file is a local
  demo config, not a real one.
- **`tables.<name>.columns.<name>.transformer`**: one of the
  [transformers](#transformers) below.
- **`confidence`/`reason`** are informational (carried over from detection,
  or set to `"manually selected during interactive init"` when you changed
  a suggestion). Not read by `mask`, safe to edit or delete.
- **`jsonPaths`**: see [JSONB masking](#jsonb-path-level-masking).

Any column with no rule in the config is copied through unchanged.

## Transformers

| Transformer | Behavior |
|---|---|
| `fake_email` | Deterministic fake email address |
| `fake_full_name` | Deterministic fake full name |
| `fake_first_name` | Deterministic fake first name |
| `fake_last_name` | Deterministic fake last name |
| `fake_phone` | Deterministic fake phone number, fixed `###-###-####` format (12 chars, so it never overflows a typical `varchar(20)`-ish column) |
| `fake_address` | Deterministic fake street address |
| `fake_ip` | Deterministic fake IPv4 address |
| `redact` | Replaces the value with the literal string `[REDACTED]` |
| `null_out` | Replaces the value with `NULL` |
| `preserve_format` | Scrambles each character in place (letters -> letters, digits -> digits, everything else untouched). Keeps the shape/length of the original value, useful for things like formatted IDs where downstream code validates the shape |
| `partial_mask` | Masks every character except the last 4 (`4532015112830366` -> `************0366`), preserving length. Values at or under 4 characters are masked in full rather than left fully exposed. The "•••• 1234" convention for card numbers/SSNs/phone numbers where support or debugging needs to confirm *which* value it is without seeing the whole thing |
| `none` | Leaves the value untouched |

All `fake_*`/`preserve_format` transformers are deterministic via
`seedSecret`: the same input value under the same secret always produces
the same output. `partial_mask` is deterministic too, but doesn't need a
secret at all -- it's a pure function of the real value, not seeded fake
data, so the same input always reveals the same last 4 characters
regardless of `seedSecret`. `null` values always pass through as `null`,
regardless of transformer.

### Deterministic masking

Every non-trivial transformer works by hashing `(seedSecret, original
value)` with HMAC-SHA256 into a seed, then generating fake data from that
seed. This is what keeps `alice@example.com` mapping to the same fake email
everywhere it appears: `users.email` and `orders.customer_email` both come
out matching, so a join across the masked copy still works. It also gives
unique columns free uniqueness, since distinct inputs hash to distinct
seeds.

## PII detection

Detection runs in two passes, both used by `scan`, `init`, `mask` (to
decide what *would* be found, for `check`), and `check` itself:

1. **Column-name heuristics** (checked first, 90% confidence): patterns for
   email, first/last/full name, phone, IP address, physical address, SSN,
   payment card number, credential-shaped fields (`password`, `token`,
   `api_key`, ...), and date-of-birth-shaped fields.
2. **Content sampling** (for any remaining text-ish column): samples up to
   200 non-null values and checks what fraction look like an email, a
   phone number, or a Luhn-valid card number. A column clears the bar at
   60% by default.

The same two passes also run one level into `json`/`jsonb` columns, against
top-level object keys (see below).

## Referential subsetting

For a big production database, masking every row is often the wrong goal:
you want a small, FK-consistent slice, not a full copy. Pass `--sample` on
`mask` to get one:

```bash
node dist/cli.js mask \
  -c postgres://demo:demo@localhost:5432/demo \
  -t postgres://demo:demo@localhost:5433/demo \
  --sample users=500
```

This randomly samples 500 rows from `users`, then walks the foreign-key
graph so every table that (transitively) references `users` is filtered
down to just the rows that point at an included row: `orders` for those
500 users, `payments` for those orders, and so on. Tables with no FK path
back to a sampled root (lookup/reference tables) are copied in full, since
they're already complete and anything downstream can safely reference any
row in them. `--sample` can be repeated for multiple independent roots
(e.g. `--sample users=500 --sample audit_log=1000`). Masking still applies
on top, so the subset you get is both small and safe to share.

Current limitation: a table can only participate in subsetting if it has a
single-column primary key (composite/no-PK tables can still be copied in
full, just not sampled or filtered).

## JSONB path-level masking

PII often hides inside a `jsonb`/`json` column (`metadata: {"email": "..."}`),
invisible to plain column-level detection. `scan`/`init`/`check`/`mask` all
look one level into json/jsonb columns for top-level keys that look like PII
(by name or by sampling string values), and report/mask/gate on them the same
way as a normal column, reported as `column.path`, e.g. `metadata.email`.

In `anonymize.yaml` this shows up as a `jsonPaths` map on the column:

```yaml
orders:
  columns:
    metadata:
      transformer: none   # ignored once jsonPaths is set
      jsonPaths:
        email:
          transformer: fake_email
```

Only the listed keys are touched; every other key in the object passes
through untouched. Current limitation: top-level keys only, no recursion
into nested objects/arrays.

## Using it as a library

Everything the CLI does is also exported from the package root, in case you
want to build on top of it (a custom review UI, a different CLI wrapper, a
scheduled job) instead of shelling out:

```ts
import {
  connect,
  introspectDatabase,
  detectPii,
  detectJsonPii,
  buildConfigFromFindings,
  writeConfig,
  readConfig,
  maskDatabase,
  findNonEmptyTargetTables,
  diffConfigAgainstSchema,
  buildAuditReport,
  transformValue,
} from "pgcloak";

const client = await connect(process.env.DATABASE_URL!);
const tables = await introspectDatabase(client);
const findings = await detectPii(client, tables);
const config = buildConfigFromFindings(tables, findings);
await writeConfig(config, "anonymize.yaml");
```

See `src/index.ts` for the full export list, including types
(`AnonymizeConfig`, `ColumnRule`, `PiiFinding`, `JsonPiiFinding`,
`SubsetSpec`, `TransformerName`, ...) and the lower-level pieces behind
`mask` (`sortTablesByDependency`, `planTableQuery`) and interactive `init`
(`applyFindingDecisions`, `createLineReader`).

## Security model

pgcloak is usually pointed at production, so it's built to be safe even
when it's misused or the schema is hostile.

- **The source is read-only, enforced by Postgres.** Every source
  connection (`scan`, `init`, `check`, `mask`) sets
  `SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY`, and `mask` reads
  inside `BEGIN TRANSACTION READ ONLY`. Even a bug in pgcloak can't write
  to the source: the server rejects it. For defense in depth, also connect
  as a role that only has `SELECT`.
- **No SQL injection through data or names.** Row values are always sent
  as bound parameters (`$1, $2, ...`). Table, schema and column names,
  which can't be parameters, are quoted with Postgres's own escaping rule
  (embedded `"` doubled, like `quote_ident()`). A table named
  `x"; DROP TABLE users; --` is treated as a name, both in live queries and
  in `--out` dump files you replay later. Values in dump files are escaped
  the same way.
- **Masking can't be reversed without the secret.** Fake values are seeded
  by HMAC-SHA256 keyed with `seedSecret`, so someone holding the masked copy
  can't confirm a guessed email without the key. `mask` refuses to run
  without a secret of at least 16 characters. Set `PGCLOAK_SEED_SECRET` in
  the environment (it overrides the config file) to keep the key in a
  secrets manager instead of the repo. `check` doesn't need the secret, so
  CI can run it without one.
- **Wrong-target protection.** `mask --target` refuses to write into a
  database that already has rows unless you pass `--force`.
- **No credentials in audit logs.** `--audit-log` redacts passwords from
  connection strings, including `?password=` and `?sslpassword=` query
  parameters.
- **`--dry-run` shows real values.** It prints a few real before/after
  rows so you can check the rules, so don't run it where output is logged
  or shared, such as CI.
- **Dependencies are audited.** `npm audit` reports 0 known
  vulnerabilities, and CI runs the full test suite on every push.

Limits to know: detection is heuristic, so always review `anonymize.yaml`
before trusting it. `partial_mask` intentionally keeps the last 4
characters visible, and `preserve_format` keeps the length and shape of
the value.

## Current scope

Postgres only. Detection is heuristic (column-name patterns + content
sampling), not a full PII-classification model, so always review
`anonymize.yaml` before trusting it.

Not yet implemented: MySQL/other engines, nested/recursive JSON masking, a
hosted/team tier (scheduled syncs, SSO, multi-user auth).

## Tests

```bash
npm test
```

105+ tests covering: SQL identifier quoting against injection-style table/column names, seed-secret validation, deterministic masking (same input always -> same
output, keyed per secret) and `partial_mask` (same input always reveals
the same last 4 characters, with no secret needed at all), PII name-heuristic ordering, content-based
sampling detection with a mocked Postgres client, the config write/read
round trip, the FK-dependency table ordering used by `mask` (including
self-referencing and circular-FK edge cases), the subsetting query planner
(root sampling, FK-cascaded filtering, multi-parent AND conditions, and
falling back to a full copy for unrelated lookup tables), the `check`
CI-gate diff logic (newly-added uncovered PII columns/json paths, stale
config entries), JSONB path-level detection/masking, the `mask --target`
non-empty-target safety guard, `--dry-run` (proves no write ever happens
even if a target client is supplied), the interactive `init` decision logic
(accept/change/skip, with a missing decision defaulting to skip rather than
silently accepting), the `--audit-log` report builder (row counts,
per-column transformer info, and that connection string passwords never
leak into the report), `--include`/`--exclude` table filtering
(FK-ancestor auto-inclusion, transitively through a multi-level chain,
and the FK-dependency warning when excluding a table something else
still references), and the progress-line formatter (percentage/ETA math,
capping at 100% against a stale estimate, and falling back to a plain
count when no total is knowable).

Everything above has also been verified live against a real Postgres
instance, not just against mocks.

## License

MIT. See [LICENSE](LICENSE).
