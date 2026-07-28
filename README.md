# pgmask

Mask real PII in a Postgres database so local dev/test environments can use
data shaped like production without exposing it.

Working name only — check npm availability before publishing.

## How it works

1. `pgmask scan` — read-only audit. Reports likely-PII columns, does nothing else.
2. `pgmask init` — introspects the schema, samples data, and writes `anonymize.yaml`.
   **Review this file before running `mask`** — it's the whole contract, and it's
   meant to be committed to git and reviewed in PRs like any other config.
3. `pgmask mask` — reads the config, streams every table through a Postgres
   cursor, applies the configured transformer per column, and writes the
   result either into a target database (`--target`) or a `.sql` file (`--out`).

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

## Current scope (v0.1)

Postgres only. Text-column PII detection via column-name heuristics plus
row sampling (email regex, phone pattern, Luhn check for card numbers).
Transformers: fake email/name/phone/address/IP, redact, null-out,
format-preserving scramble.

Not yet implemented: MySQL/other engines, referential subsetting (shrinking
a huge DB to a coherent slice), JSONB path-level masking, a hosted/team
tier (scheduled syncs, SSO, audit log).

## Tests

```bash
npm test
```

Covers the deterministic masking (same input always -> same output, keyed
per secret), PII name-heuristic ordering, content-based sampling detection
with a mocked Postgres client, the config write/read round trip, and the
FK-dependency table ordering used by `mask` (including the self-referencing
and circular-FK edge cases).
