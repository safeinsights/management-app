#!/usr/bin/env -S pnpm exec tsx
// Runs the PR's new migrations on an empty Postgres and lints the SQL that they execute.
// Usage: DATABASE_URL=<empty database> [HAS_CONTRACT_LABEL=true] pnpm exec tsx bin/check-migration-sql.ts [base ref, default HEAD^1]
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { CamelCasePlugin, Kysely, PostgresDialect } from 'kysely'
import { FileMigrationProvider, Migrator, type Migration } from 'kysely/migration'
import pg from 'pg'
import { addedMigrations, evaluateFindings, parseNameStatus, unloadedMigrations } from '../tests/migration-checks.mjs'
import { createSqlRecorder, importNamedExports, runSquawk, toSqlFile, type SquawkFinding } from '../tests/migration-sql'
import { MIGRATIONS_PREFIX } from '../tests/pr-description.mjs'

const DOCS = '(docs/migration-checks.md)'
const INDEX_HELP =
    "The migrator runs in one transaction, so CONCURRENTLY is not possible. Create the index or constraint in the migration that creates the table, or add the contract label if the lock is acceptable for this table's size."

// Squawk's own advice for these does not work in the migrator's single transaction.
const HELP_OVERRIDES = new Map([
    ['require-concurrent-index-creation', INDEX_HELP],
    ['disallowed-unique-constraint', INDEX_HELP],
    [
        'require-concurrent-reindex',
        'The migrator runs in one transaction, so CONCURRENTLY is not possible. Reindex outside of a migration, or add the contract label if the lock is acceptable.',
    ],
])

const print = (line: string) => process.stdout.write(`${line}\n`)

const annotate = (level: 'error' | 'warning', name: string, title: string, message: string) =>
    print(
        `::${level} file=${MIGRATIONS_PREFIX}${name}.ts,title=${title}::${message.replaceAll('%', '%25').replaceAll('\n', '%0A')}`,
    )

function printGroup(title: string, lines: string[]) {
    if (lines.length === 0) return
    print(`::group::${title}`)
    lines.forEach(print)
    print('::endgroup::')
}

function describeFinding({ rule_name, message, help }: SquawkFinding) {
    const advice = HELP_OVERRIDES.get(rule_name) ?? help
    return advice ? `${message}. ${advice}` : message
}

function findNewMigrations(baseRef: string) {
    const diff = execFileSync(
        'git',
        ['diff', '--no-renames', '--name-status', `${baseRef}...HEAD`, '--', MIGRATIONS_PREFIX],
        { encoding: 'utf8' },
    )
    return new Set(addedMigrations(parseNameStatus(diff)).map((file: string) => path.basename(file, '.ts')))
}

async function migrate(db: Kysely<unknown>, migrations: Record<string, Migration>) {
    const migrator = new Migrator({
        db,
        allowUnorderedMigrations: true,
        provider: { getMigrations: async () => migrations },
    })
    const { error, results } = await migrator.migrateToLatest()
    if (!error) return true
    const failed = results?.find((result) => result.status === 'Error')?.migrationName ?? 'unknown'
    annotate('error', failed, 'Migration failed', error instanceof Error ? error.message : String(error))
    return false
}

async function captureSql(connectionString: string, newNames: Set<string>) {
    const recorder = createSqlRecorder()
    const db = new Kysely<unknown>({
        dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString, max: 1 }) }),
        plugins: [new CamelCasePlugin()],
        log: recorder.log,
    })
    try {
        const all = await new FileMigrationProvider({
            fs,
            path,
            migrationFolder: path.resolve(MIGRATIONS_PREFIX),
            import: importNamedExports,
        }).getMigrations()
        const unloaded = unloadedMigrations(newNames, all)
        for (const name of unloaded) {
            annotate('error', name, 'Migration not loaded', `${name} does not have a named export up(). ${DOCS}`)
        }
        if (unloaded.length > 0) return undefined

        const existing = Object.entries(all).filter(([name]) => !newNames.has(name))
        const added = Object.entries(all)
            .filter(([name]) => newNames.has(name))
            .map(([name, migration]) => [name, recorder.wrap(name, migration)] as const)

        // Two runs: Postgres refuses to use an enum value in the transaction that added it, so the
        // existing migrations are committed first. A release that ships both together still fails.
        const migrated =
            (await migrate(db, Object.fromEntries(existing))) &&
            (await migrate(db, Object.fromEntries([...existing, ...added])))
        return migrated ? recorder.statements : undefined
    } finally {
        await db.destroy()
    }
}

function report(statements: Map<string, string[]>, hasContractLabel: boolean) {
    for (const [name, sql] of statements) printGroup(`SQL of ${name}`, sql.length ? [toSqlFile(sql)] : [])

    const { ok, blocking, other } = evaluateFindings({ findings: runSquawk(statements), hasContractLabel })
    printGroup(
        'Other Squawk findings (not blocking)',
        other.map((finding: SquawkFinding) => `${finding.file}: ${finding.rule_name}: ${finding.message}`),
    )
    for (const finding of blocking) {
        annotate(ok ? 'warning' : 'error', finding.file, `Squawk ${finding.rule_name}`, describeFinding(finding))
    }

    if (!ok) {
        print(`Destructive or lock-heavy SQL needs the "contract" label ${DOCS}.`)
        process.exitCode = 1
    } else if (blocking.length > 0) {
        print('Allowed by the "contract" label.')
    } else {
        print(`Squawk: ${statements.size} new, nothing destructive or lock-heavy.`)
    }
}

async function main() {
    const newNames = findNewMigrations(process.argv[2] ?? 'HEAD^1')
    if (newNames.size === 0) {
        print('No new migrations.')
        return
    }
    const connectionString = process.env.DATABASE_URL
    if (!connectionString) throw new Error('DATABASE_URL must point to an empty database')

    const statements = await captureSql(connectionString, newNames)
    if (statements) report(statements, process.env.HAS_CONTRACT_LABEL === 'true')
    else process.exitCode = 1
}

main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`)
    process.exitCode = 1
})
