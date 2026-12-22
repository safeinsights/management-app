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

// The deployed migrator does not unwrap a default export, but Kysely's file provider does.
export const importNamedExports = async (file: string) => namedExports(await import(file))

export const namedExports = (module: Record<string, unknown>) => ({ ...module, default: undefined })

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

// Quoted names stay in quotes, so that a column named "check" does not look like the keyword.
const withoutLiterals = (statement: string) =>
    statement.replace(QUOTED_OR_COMMENT, (match) =>
        match.startsWith('"') ? `"${match.slice(1, -1).replace(/\W/g, '_')}"` : ' ',
    )

function withoutParentheses(statement: string) {
    let result = statement
    while (/\([^()]*\)/.test(result)) result = result.replace(/\([^()]*\)/g, ' ')
    return result
}

const CREATE_TABLE = /^\s*create\s+(?:(?:temp|temporary|unlogged)\s+)?table\s+(?:if\s+not\s+exists\s+)?([^\s(]+)/i
const ALTER_TABLE = /^\s*alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?([^\s(]+)\s([\s\S]*)$/i
const ADD_COLUMN = /^\s*add\s+(?!(?:constraint|check|foreign|unique|primary|exclude)\b)/i
const CHECK = /(?<!")\bcheck\b/i
const REFERENCES = /(?<!")\breferences\b/i
const DEFAULT = /(?<!"|\bset\s+)\bdefault\b/i

const tableKey = (name: string) =>
    name
        .replaceAll('"', '')
        .toLowerCase()
        .replace(/^public\./, '')

// Postgres skips the scan for a new foreign key column only when the column has no default.
const scansTable = (action: string) =>
    ADD_COLUMN.test(action) && (CHECK.test(action) || (REFERENCES.test(action) && DEFAULT.test(action)))

// Squawk has no blocking rule for a plain TRUNCATE, or for a constraint inside ADD COLUMN.
function findMissedBySquawk(statementsByMigration: Map<string, string[]>): SquawkFinding[] {
    const findings: SquawkFinding[] = []
    const created = new Set<string>()

    for (const [file, recorded] of statementsByMigration) {
        const statements = recorded.flatMap((sql) => withoutParentheses(withoutLiterals(sql)).split(';'))
        for (const statement of statements) {
            const newTable = CREATE_TABLE.exec(statement)?.[1]
            if (newTable) created.add(tableKey(newTable))

            if (/^\s*truncate\b/i.test(statement)) {
                findings.push({
                    file,
                    rule_name: 'truncate-table',
                    message: 'truncating a table deletes all of its rows',
                    help: null,
                })
            }

            const [, table, actions] = ALTER_TABLE.exec(statement) ?? []
            if (table && !created.has(tableKey(table)) && actions.split(',').some(scansTable)) {
                findings.push({
                    file,
                    rule_name: 'adding-column-with-constraint',
                    message: 'a constraint on a new column scans the whole table while reads and writes are blocked',
                    help: 'Add the column without the constraint, then add the constraint as NOT VALID.',
                })
            }
        }
    }
    return findings
}

function parseFindings(stdout: string): (SquawkFinding & { line: number })[] | undefined {
    try {
        const parsed: unknown = JSON.parse(stdout)
        return Array.isArray(parsed) ? parsed : undefined
    } catch {
        return undefined
    }
}

// Returns findings whose `file` is the migration name. All migrations go into one file because the
// migrator runs them in one transaction, so a lock that one of them takes is held during the next.
export function runSquawk(statementsByMigration: Map<string, string[]>): SquawkFinding[] {
    const withSql = [...statementsByMigration].filter(([, statements]) => statements.length > 0)
    if (withSql.length === 0) return []

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-sql-'))
    try {
        const starts: { name: string; line: number }[] = []
        let content = ''
        for (const [name, statements] of withSql) {
            starts.push({ name, line: content.split('\n').length - 1 })
            content += toSqlFile(statements)
        }
        const migrationAt = (line: number) => starts.findLast((start) => start.line <= line)?.name ?? starts[0].name

        const file = path.join(dir, 'migrations.sql')
        fs.writeFileSync(file, content)
        const { status, stdout, stderr, error } = spawnSync(
            'node_modules/.bin/squawk',
            ['--config', '.squawk.toml', '--reporter', 'json', file],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
        )
        // Exit code 1 means findings or a configuration error, so only parsed output counts as a result.
        const findings = status === 0 || status === 1 ? parseFindings(stdout) : undefined
        if (!findings) throw new Error(`Squawk did not run: ${error?.message ?? (stderr || stdout)}`)
        return [
            ...findings.map((finding) => ({ ...finding, file: migrationAt(finding.line) })),
            ...findMissedBySquawk(statementsByMigration),
        ]
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
}
