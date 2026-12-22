#!/usr/bin/env node
// Usage: node bin/check-migration-files.mjs <append-only|order> [base ref, default HEAD^1]
import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { addedMigrations, appendOnlyViolations, orderViolations, parseNameStatus } from '../tests/migration-checks.mjs'
import { MIGRATIONS_PREFIX } from '../tests/pr-description.mjs'

const DOCS = '(docs/migration-checks.md)'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })

function fail(title, violations) {
    for (const { file, message } of violations) {
        process.stdout.write(`::error file=${file},title=${title}::${message} ${DOCS}\n`)
    }
    process.exitCode = 1
}

function checkAppendOnly(changes) {
    const violations = appendOnlyViolations(changes)
    if (violations.length === 0) {
        process.stdout.write(`Append-only: ${changes.length} new, none changed.\n`)
        return
    }
    fail(
        'Migration files are append-only',
        violations.map((file) => ({
            file,
            message: `${file} exists on the base branch and this PR changes, renames or deletes it. Restore it and put the change in a new migration.`,
        })),
    )
}

function checkOrder(changes, baseRef) {
    const added = addedMigrations(changes)
    const baseFiles = git('ls-tree', '--name-only', baseRef, MIGRATIONS_PREFIX).split('\n').filter(Boolean)
    const { newest, offenders } = orderViolations({ baseFiles, added })
    if (offenders.length === 0) {
        process.stdout.write(`Order: ${added.length} new, all after ${newest}.\n`)
        return
    }
    fail(
        'Migration is out of order',
        offenders.map((file) => ({
            file,
            message: `${file} does not sort after ${newest}, the newest migration on the base branch. Run "pnpm exec kysely migrate:make <name>" and git mv this file to the generated name.`,
        })),
    )
}

const CHECKS = { 'append-only': checkAppendOnly, order: checkOrder }
const [mode, baseRef = 'HEAD^1'] = process.argv.slice(2)

if (Object.hasOwn(CHECKS, mode ?? '')) {
    const changes = parseNameStatus(
        git('diff', '--no-renames', '--name-status', `${baseRef}...HEAD`, '--', MIGRATIONS_PREFIX),
    )
    if (changes.length === 0) process.stdout.write('No migration changes.\n')
    else CHECKS[mode](changes, baseRef)
} else {
    process.stderr.write('Usage: node bin/check-migration-files.mjs <append-only|order> [base ref]\n')
    process.exitCode = 2
}
