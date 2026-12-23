// OTTER-1161: docs/migration-checks.md, enforced by .github/workflows/migration-checks.yml
import { MIGRATIONS_PREFIX } from './pr-description.mjs'

const FILE_NAME = /^(\d{13})_.+\.ts$/

const timestampOf = (file) => Number(FILE_NAME.exec(file.slice(MIGRATIONS_PREFIX.length))?.[1])

// Expects `git diff --no-renames --name-status`, so a rename arrives as a deletion plus an addition.
export function parseNameStatus(output) {
    return output
        .split('\n')
        .filter(Boolean)
        .map((line) => {
            const [status, file] = line.split('\t')
            return { status, file }
        })
}

export const addedMigrations = (changes) => changes.filter((c) => c.status === 'A').map((c) => c.file)

export const appendOnlyViolations = (changes) => changes.filter((c) => c.status !== 'A').map((c) => c.file)

// Allows for a laptop clock that runs ahead of the CI runner's.
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000

// The deployed migrator keys migrations by timestamp alone, so an equal timestamp is a clash.
// A future timestamp would block every correctly generated migration until that time has passed.
export function orderViolations({ baseFiles, added, now }) {
    const newest = Math.max(0, ...baseFiles.map(timestampOf).filter(Number.isFinite))

    const problemWith = (file) => {
        const timestamp = timestampOf(file)
        if (Number.isNaN(timestamp)) return 'is not named <13-digit timestamp>_<name>.ts'
        if (timestamp <= newest) return `does not sort after ${newest}, the newest migration on the base branch`
        const clash = added.find((other) => other !== file && timestampOf(other) === timestamp)
        if (clash) return `has the same timestamp as ${clash}`
        if (timestamp > now + CLOCK_TOLERANCE_MS) return 'has a timestamp in the future'
        if (timestamp % 1000 === 0) return 'has a rounded timestamp, which looks written by hand'
        return undefined
    }

    const violations = added.map((file) => ({ file, problem: problemWith(file) })).filter((v) => v.problem)
    return { newest, violations }
}

// Kysely's provider skips a file without a named up() export, but the deployed migrator fails on it.
export const unloadedMigrations = (expected, loaded) => [...expected].filter((name) => !Object.hasOwn(loaded, name))

// Squawk also reports rules that ordinary additive migrations break, such as
// adding-foreign-key-constraint on a new nullable column. Only these fail a PR.
const BLOCKING_RULES = new Set([
    'ban-alter-identity',
    'ban-drop-column',
    'ban-drop-constraint',
    'ban-drop-database',
    'ban-drop-default',
    'ban-drop-domain',
    'ban-drop-extension',
    'ban-drop-function',
    'ban-drop-generated-expression',
    'ban-drop-index',
    'ban-drop-not-null',
    'ban-drop-policy',
    'ban-drop-schema',
    'ban-drop-sequence',
    'ban-drop-table',
    'ban-drop-trigger',
    'ban-drop-type',
    'ban-drop-view',
    'ban-set-schema',
    'truncate-table',
    'create-table-if-not-exists',
    'renaming-column',
    'renaming-object',
    'renaming-table',
    'changing-column-type',
    'adding-not-nullable-field',
    'set-not-null',
    'adding-required-field',
    'adding-field-with-default',
    'adding-column-with-constraint',
    'adding-serial-primary-key-field',
    'constraint-missing-not-valid',
    'disallowed-unique-constraint',
    'require-concurrent-index-creation',
    'require-concurrent-reindex',
    'ban-alter-domain-with-add-constraint',
    // COMMIT ends the migrator's transaction, so a later failure would not roll back.
    'transaction-nesting',
    // Squawk skips the rest of a file that it cannot parse.
    'syntax-error',
])

export function evaluateFindings({ findings, hasContractLabel }) {
    const blocking = findings.filter((f) => BLOCKING_RULES.has(f.rule_name))
    const other = findings.filter((f) => !BLOCKING_RULES.has(f.rule_name))
    return { ok: hasContractLabel || blocking.length === 0, blocking, other }
}
