# Migration checks

**Rule:** a migration that is on the base branch is never edited, renamed or deleted. The schema only
goes forward, and the build that is live must keep working while a migration runs. (OTTER-1161)

The `Migration checks` workflow runs three jobs on every PR. They pass at once when a PR has no
migration changes.

| Job                      | Fails when                                                                                          | Why                                                                                                                                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `migrations-append-only` | the PR changes, renames or deletes a migration that is on the base branch, comments included        | Deployed databases have already run it. An edit never reaches them, and a missing file stops the migrator with `corrupted migrations: previously executed migration <name> is missing`. |
| `migrations-order`       | a new migration does not sort after the newest one on the base branch                               | Every database must apply migrations in the same order. The deployed migrator identifies a migration by its timestamp alone, so an equal timestamp fails too.                           |
| `migrations-squawk`      | the SQL of a new migration is destructive or takes a heavy lock, and the PR has no `contract` label | The live build still uses the old schema while the new one rolls out.                                                                                                                   |

## Fixing a failure

- **Append-only:** restore the file from the base branch and put the change in a new migration.
- **Order:** run `pnpm exec kysely migrate:make <name>` and `git mv` your migration to the generated
  name. This happens when another PR with a later migration merges first. Do the same on a feature
  branch before its final merge to `main`.
- **Squawk:** make the migration additive, or see [the contract label](#the-contract-label).

Run the first two locally with `node bin/check-migration-files.mjs append-only origin/main` and
`node bin/check-migration-files.mjs order origin/main`.

## What Squawk blocks

The job runs the new migrations on an empty Postgres 16, records the SQL that each `up()` executes, and
lints it with [Squawk](https://squawkhq.com/docs/rules). These fail:

- `DROP` of anything, including constraints, indexes, triggers, defaults and `DROP NOT NULL`
- `RENAME` of anything, including enum values
- `ALTER COLUMN ... TYPE`
- `SET NOT NULL`, and `ADD COLUMN ... NOT NULL` without a default
- `CREATE INDEX` on a table that the same migration did not create
- SQL that Squawk cannot parse

Other findings are printed in the job log and do not fail it. A `squawk-ignore` comment has no effect.

**Indexes:** Squawk usually suggests `CREATE INDEX CONCURRENTLY`. That does not work here, because the
migrator runs all pending migrations in one transaction and Postgres refuses it there. Create the index
in the migration that creates the table. For an existing table, use the `contract` label if the table
is small enough that blocked writes during the build are acceptable.

**Not covered:** SQL inside `DO $$ ... $$` blocks and function bodies, and statements that run only when
rows exist, because the tables are empty.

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
