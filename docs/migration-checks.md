# Migration checks

**Rule:** a migration that is on the base branch is never edited, renamed or deleted. The one exception is
[a merged migration that fails on real data](#a-merged-migration-that-fails-on-real-data). The schema
only goes forward, and the build that is live must keep working while a migration runs. (OTTER-1161)

The `Migration checks` workflow runs three jobs on every PR. They pass at once when a PR has no
migration changes.

| Job                      | Fails when                                                                                                                                    | Why                                                                                                                                                                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `migrations-append-only` | the PR changes, renames or deletes a migration that is on the base branch, comments included                                                  | Deployed databases have already run it. An edit never reaches them, and a missing file stops the migrator with `corrupted migrations: previously executed migration <name> is missing`.                                                         |
| `migrations-order`       | the timestamp of a new migration is not after the newest one on the base branch, is used by two new files, is in the future, or ends in `000` | Every database must apply migrations in the same order. The deployed migrator identifies a migration by its timestamp alone, so of two equal ones only one runs. A future timestamp blocks every correctly generated migration until that time. |
| `migrations-squawk`      | the SQL of a new migration is destructive or takes a heavy lock, and the PR has no `contract` label                                           | The live build still uses the old schema while the new one rolls out.                                                                                                                                                                           |

## Fixing a failure

- **Append-only:** restore the file from the base branch and put the change in a new migration.
- **Order:** run `pnpm exec kysely migrate:make <name>` and `git mv` your migration to the generated
  name. This happens when another PR with a later migration merges first. Always let the script choose
  the timestamp: it uses the current time, so one that ends in `000` was almost certainly typed by hand.
- **Squawk:** make the migration additive, or see [the contract label](#the-contract-label).

### A merged migration that fails on real data

A migration can pass on the empty CI database and then fail in an environment, for example `SET NOT NULL`
on a column that still holds nulls. A new migration cannot repair this: the migrator runs all pending
migrations in one transaction, oldest first, so the broken one fails again and nothing is committed.

This is the only case in which a merged migration is edited:

1. Make sure that the migration never committed in the environment that fails: `kysely_migration` has no
   row for it.
2. Open a PR that edits only that file, and say in the description where it failed and where it already
   ran. Keep the file name. The append-only job fails, as it should.
3. Databases that already ran the migration do not run the edit, so both versions must end in the same
   schema. A backfill before the failing statement is safe. For a different schema, also add a new
   migration.
4. After a review, a repository admin merges the PR past the failed check.

### Feature branches

Before a feature branch merges to `main`, give its migrations new timestamps in the same way. Push that
rename, and any merge of `main`, directly to the feature branch. A PR into the feature branch would
fail: its base already has the old names, and migrations from `main` can be older than its newest one.
For the same reason, make the three jobs required checks only on `main`.

### Running the checks locally

Run the first two locally with `node bin/check-migration-files.mjs append-only origin/main` and
`node bin/check-migration-files.mjs order origin/main`.

## What Squawk blocks

The job runs the new migrations on an empty Postgres 16, records the SQL that each `up()` executes, and
lints it with [Squawk](https://squawkhq.com/docs/rules). These fail:

- `DROP` of tables, columns, constraints, indexes, views, types, functions, triggers, policies,
  sequences, schemas, defaults, `NOT NULL` and identity
- `TRUNCATE`
- `RENAME` of anything, including enum values, and `SET SCHEMA`
- `ALTER COLUMN ... TYPE`
- `SET NOT NULL` on a table that the same PR did not create, also after a validated `CHECK` constraint, and
  `ADD COLUMN ... NOT NULL` without a default
- `ADD COLUMN` with a volatile default such as `v7uuid()`, or with a serial type, because it rewrites
  the table. Constants and `now()` are fine.
- `CREATE INDEX`, or a new `UNIQUE` constraint, on a table that the same PR did not create
- a new `CHECK` or foreign key constraint without `NOT VALID` on such a table, also inside `ADD COLUMN`.
  `ADD COLUMN ... REFERENCES` without a default is fine.
- `CREATE TABLE IF NOT EXISTS`. The table can already exist, but the lint would treat it as new and miss the
  locks on it. Use a plain `CREATE TABLE`.
- `VALIDATE CONSTRAINT` in the same PR that adds the constraint as `NOT VALID`. Validate it in a later
  release, because the migrator runs all pending migrations in one transaction.
- `REINDEX` without `CONCURRENTLY`, and a new constraint on a domain
- `BEGIN`, `COMMIT` and `ROLLBACK`, because they break the single transaction of the migrator
- SQL that Squawk cannot parse

The job also fails when a new migration does not have a named export `up()`; the deployed migrator does
not read a default export. Other findings are printed in
the job log and do not fail it. A `squawk-ignore` comment has no effect.

**Indexes and unique constraints:** Squawk usually suggests `CREATE INDEX CONCURRENTLY`. That does not
work here, because the migrator runs all pending migrations in one transaction and Postgres refuses it
there. Create them in the migration that creates the table. For an existing table, use the `contract`
label if the table is small enough for the lock to be acceptable: an index build blocks writes, and a
unique constraint blocks reads too.

**Not covered:** the lint is a guardrail against common mistakes. It does not prove that a migration is
safe, so a reviewer must still read the SQL. It does not find:

- `DROP` of roles, statistics and event triggers, and `DROP OWNED`
- SQL inside `DO $$ ... $$` blocks and function bodies
- statements that run only when rows exist, because the tables are empty
- `EXCLUDE` constraints, `LOCK TABLE`, `CLUSTER`, `SET UNLOGGED` and `DETACH PARTITION`
- two PRs that pass alone but ship in the same release, where all of their migrations run in one
  transaction: a `NOT VALID` and `VALIDATE CONSTRAINT` pair, or an `ALTER TYPE ... ADD VALUE` and a
  migration that uses the new value. The second one fails the release with `unsafe use of new value`, so
  use a new enum value only in a later release.

## The contract label

The `contract` label on a PR turns the Squawk failures into warnings. It does not affect the other two
jobs. Adding or removing it starts a new run. "Re-run jobs" does not pick up a label change.

Remove or change a part of the schema in three steps, each in its own release:

1. **Expand:** add the new column or table. Additive only, no label.
2. **Migrate:** switch the code to the new shape and backfill (`docs/retroactive-changes.md`).
3. **Contract:** after two or more releases that no longer use the old shape, remove it in a separate
   PR with the `contract` label. Take a manual cluster snapshot before it runs. Do not roll the app back
   across this step.

## Reverting a PR that has a migration

Revert the code but keep the migration file. If the schema has to change back, add a new migration that
does it.
