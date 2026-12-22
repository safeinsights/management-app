import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LogEvent } from 'kysely'
import type { Migration } from 'kysely/migration'

export type SquawkFinding = {
    file: string
    message: string
    help: string | null
    rule_name: string
}

// Only queries that a wrapped up() runs are kept, so the migrator's own bookkeeping stays out.
export function createSqlRecorder() {
    const statements = new Map<string, string[]>()
    let current: string[] | undefined

    return {
        statements,
        log(event: LogEvent) {
            if (event.level === 'query') current?.push(event.query.sql)
        },
        wrap(name: string, migration: Migration): Migration {
            return {
                ...migration,
                up: async (db) => {
                    current = []
                    statements.set(name, current)
                    try {
                        await migration.up(db)
                    } finally {
                        current = undefined
                    }
                },
            }
        },
    }
}

// The terminator goes on its own line so that a trailing `--` comment cannot swallow it. Squawk's own
// directives are disarmed because the contract label, which reviewers see, must be the only bypass.
export function toSqlFile(statements: string[]) {
    return statements
        .map((statement) => `${statement.trim().replace(/;+$/, '')}\n;\n`)
        .join('')
        .replace(/squawk-(?=ignore|disable)/gi, 'squawk_')
}

const QUOTED_OR_COMMENT = /'(?:[^']|'')*'|"[^"]*"|\$([a-z_]\w*)?\$[\s\S]*?\$\1\$|--.*|\/\*[\s\S]*?\*\//gi

// Squawk has no rule for a plain TRUNCATE, which deletes every row under an exclusive lock.
function findTruncates(statementsByMigration: Map<string, string[]>): SquawkFinding[] {
    return [...statementsByMigration]
        .filter(([, statements]) =>
            statements.some((statement) => /(?:^|;)\s*truncate\b/i.test(statement.replace(QUOTED_OR_COMMENT, ' '))),
        )
        .map(([file]) => ({
            file,
            rule_name: 'truncate-table',
            message: 'truncating a table deletes all of its rows',
            help: null,
        }))
}

function parseFindings(stdout: string): SquawkFinding[] | undefined {
    try {
        const parsed: unknown = JSON.parse(stdout)
        return Array.isArray(parsed) ? parsed : undefined
    } catch {
        return undefined
    }
}

// Returns findings whose `file` is the migration name.
export function runSquawk(statementsByMigration: Map<string, string[]>): SquawkFinding[] {
    const withSql = [...statementsByMigration].filter(([, statements]) => statements.length > 0)
    if (withSql.length === 0) return []

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-sql-'))
    try {
        const files = withSql.map(([name, statements]) => {
            const file = path.join(dir, `${name}.sql`)
            fs.writeFileSync(file, toSqlFile(statements))
            return file
        })
        const { status, stdout, stderr, error } = spawnSync(
            'node_modules/.bin/squawk',
            ['--config', '.squawk.toml', '--reporter', 'json', ...files],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
        )
        // Exit code 1 means findings or a configuration error, so only parsed output counts as a result.
        const findings = status === 0 || status === 1 ? parseFindings(stdout) : undefined
        if (!findings) throw new Error(`Squawk did not run: ${error?.message ?? (stderr || stdout)}`)
        return [
            ...findings.map((finding) => ({ ...finding, file: path.basename(finding.file, '.sql') })),
            ...findTruncates(statementsByMigration),
        ]
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
}
