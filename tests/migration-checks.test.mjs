import { describe, expect, it } from 'vitest'
import {
    addedMigrations,
    appendOnlyViolations,
    evaluateFindings,
    orderViolations,
    parseNameStatus,
    unloadedMigrations,
} from './migration-checks.mjs'

const dir = 'src/database/migrations'
const older = `${dir}/1700000000000_first.ts`
const newest = `${dir}/1790000000000_second.ts`
const added = `${dir}/1790000000001_third.ts`

describe('append-only', () => {
    it.each([
        ['no changes', ''],
        ['only new files', `A\t${added}\n`],
    ])('passes with %s', (_, diff) => {
        expect(appendOnlyViolations(parseNameStatus(diff))).toEqual([])
    })

    it.each([
        ['an edited file', `M\t${older}\nA\t${added}\n`],
        ['a deleted file', `D\t${older}\n`],
        ['a renamed file', `D\t${older}\nA\t${added}\n`],
    ])('fails with %s', (_, diff) => {
        expect(appendOnlyViolations(parseNameStatus(diff))).toEqual([older])
    })
})

describe('order', () => {
    const now = 1790000500000
    const check = (...files) => orderViolations({ baseFiles: [newest, older], added: files, now })
    const offenders = (...files) => check(...files).violations.map((v) => v.file)

    it('passes when every new file sorts after the newest base file', () => {
        expect(offenders()).toEqual([])
        expect(offenders(added)).toEqual([])
        expect(check(added).newest).toBe(1790000000000)
    })

    it.each([
        ['sorts before the newest', `${dir}/1780000000000_late.ts`],
        ['has the same timestamp as the newest', `${dir}/1790000000000_zzz.ts`],
        ['has no timestamp', `${dir}/add_column.ts`],
        ['is in a subfolder', `${dir}/later/1790000000002_nested.ts`],
        ['is dated in the future', `${dir}/1790000800001_future.ts`],
        ['has a rounded timestamp', `${dir}/1790000100000_rounded.ts`],
    ])('fails when a new file %s', (_, file) => {
        expect(offenders(file)).toEqual([file])
        expect(offenders(added, file)).toEqual([file])
    })

    it('fails both new files that share a timestamp, and names the other one', () => {
        const clash = `${dir}/1790000000001_fourth.ts`
        expect(check(added, clash).violations).toEqual([
            { file: added, problem: `has the same timestamp as ${clash}` },
            { file: clash, problem: `has the same timestamp as ${added}` },
        ])
    })

    it('accepts a clock that runs slightly ahead', () => {
        expect(offenders(`${dir}/1790000799999_skewed.ts`)).toEqual([])
    })

    it('ignores base files that the PR edits', () => {
        expect(addedMigrations(parseNameStatus(`M\t${older}\nA\t${added}\n`))).toEqual([added])
    })
})

describe('unloadedMigrations', () => {
    it('returns the new migrations that the provider skipped', () => {
        const loaded = { '1_first': {}, '2_second': {} }
        expect(unloadedMigrations(new Set(['2_second']), loaded)).toEqual([])
        expect(unloadedMigrations(new Set(['2_second', '3_no_up']), loaded)).toEqual(['3_no_up'])
    })
})

describe('evaluateFindings', () => {
    const drop = { rule_name: 'ban-drop-column' }
    const style = { rule_name: 'prefer-robust-stmts' }

    it('passes findings that are only style advice, but still returns them', () => {
        const result = evaluateFindings({ findings: [style], hasContractLabel: false })
        expect(result).toEqual({ ok: true, blocking: [], other: [style] })
    })

    it('fails a destructive finding, and only reports it with the contract label', () => {
        const findings = [drop, style]
        const expected = { blocking: [drop], other: [style] }
        expect(evaluateFindings({ findings, hasContractLabel: false })).toEqual({ ok: false, ...expected })
        expect(evaluateFindings({ findings, hasContractLabel: true })).toEqual({ ok: true, ...expected })
    })
})
