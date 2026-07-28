# pgmask

Mask real PII in a Postgres database so local dev/test environments can use
data shaped like production without exposing it.

Working name only — check npm availability before publishing.

## How it works

1. `pgmask scan` — read-only audit. Reports likely-PII columns, does nothing else.
2. `pgmask init` — introspects the schema, samples data, and writes `anonymize.yaml`.
   **Review this file before running `mask`** — it's the whole contract, and it's
   meant to be committed to git and reviewed in PRs like any other config.
   Pass `-i`/`--interactive` to walk through each finding one at a time instead
   of accepting every suggestion: accept it, pick a different transformer from
   a list, or skip it (excluding it from the config entirely).
3. `pgmask mask` — reads the config, streams every table through a Postgres
   cursor, applies the configured transformer per column, and writes the
   result either into a target database (`--target`) or a `.sql` file (`--out`).
   Optionally pass `--sample table=count` to subset instead of copying
   everything -- see below. Refuses to write into a `--target` that already
   has data in it (a typo'd connection string is the classic way a tool like
   this causes real damage) unless you pass `--force`. Pass `--dry-run`
   instead of `--target`/`--out` to read real data, apply every configured
   transform, and print real before/after values for a few rows per table --
   writes nothing anywhere. This is the way to sanity-check `anonymize.yaml`
   before ever pointing this at production:

   ```bash
   node dist/cli.js mask -c "$DATABASE_URL" --dry-run
   ```

   Pass `--audit-log <file>` to write a JSON report of what happened --
   which tables, how many rows, exactly which columns/json paths were
   masked, timing, and whether it was a dry run -- compliance evidence that
   a masking pass actually happened. Connection strings in the report always
   have their password redacted (`postgres://user:***@host:5432/db`), so the
   report itself is safe to hand to a reviewer.
4. `pgmask check` — CI gate. Re-runs the same PII detection as `scan`, diffs
   it against `anonymize.yaml`, and exits non-zero if the live schema has a
   PII-shaped column the config doesn't cover -- e.g. a migration just added
   `users.date_of_birth` and nobody updated the config yet. Read-only, like
   `scan`. Wire it into CI right after migrations run:

   ```bash
   node dist/cli.js check -c "$DATABASE_URL"
   ```

The masking is deterministic: the same input value always produces the same
fake output, keyed off an HMAC of `seedSecret` + the original value. That's
what keeps `alice@example.com` mapping to the same fake email in both
`users.email` and `orders.customer_email` — without it, cross-table joins in
the masked copy would silently break.

## Quickstart (needs Docker)

```bash
cd demo
docker compose up -d
cd ..

npm install
npm run build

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

## Referential subsetting

For a big production database, masking every row is often the wrong goal --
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
down to just the rows that point at an included row -- `orders` for those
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
way as a normal column -- reported as `column.path`, e.g. `metadata.email`.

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

## Current scope (v0.1)

Postgres only. Text-column PII detection via column-name heuristics plus
row sampling (email regex, phone pattern, Luhn check for card numbers).
Transformers: fake email/name/phone/address/IP, redact, null-out,
format-preserving scramble.

Not yet implemented: MySQL/other engines, nested/recursive JSON masking, a
hosted/team tier (scheduled syncs, SSO, audit log).

## Tests

```bash
npm test
```

Covers the deterministic masking (same input always -> same output, keyed
per secret), PII name-heuristic ordering, content-based sampling detection
with a mocked Postgres client, the config write/read round trip, the
FK-dependency table ordering used by `mask` (including the self-referencing
and circular-FK edge cases), the subsetting query planner (root sampling,
FK-cascaded filtering, multi-parent AND conditions, and falling back to a
full copy for unrelated lookup tables), the `check` CI-gate diff logic
(newly-added uncovered PII columns/json paths, stale config entries for
dropped tables/columns), JSONB path-level detection/masking (name and
content-based key detection, leaving non-matching keys untouched), the
`mask --target` non-empty-target safety guard, `--dry-run` (proves no write
ever happens even if a target client is supplied, and that the before/after
sample reflects real transformed data), the interactive `init` decision
logic (accept/change/skip, including a missing decision defaulting to skip
rather than silently accepting), and the `--audit-log` report builder (row
counts and masked columns/json paths per table, and that connection string
passwords never leak into the report).
