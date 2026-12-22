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

// The deployed migrator keys migrations by timestamp alone, so an equal timestamp is a clash. A name
// without a timestamp is NaN, which is never greater, so it is an offender too.
export function orderViolations({ baseFiles, added }) {
    const newest = Math.max(0, ...baseFiles.map(timestampOf).filter(Number.isFinite))
    return { newest, offenders: added.filter((file) => !(timestampOf(file) > newest)) }
}
