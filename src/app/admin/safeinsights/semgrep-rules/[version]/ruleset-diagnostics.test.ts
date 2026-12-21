import { describe, expect, it } from '@/tests/unit.helpers'
import { testResponse } from '@/tests/semgrep-rules-s3.helpers'
import { testResponseSchema } from '../../../../../../services/semgrep-runner/protocol'
import { fixtureLineResults, runDiagnostics, yamlDiagnostics } from './ruleset-diagnostics'

const validRule = `rules:
  - id: hardcoded-token
    message: A token is hardcoded
    severity: ERROR
    languages: [r]
    pattern: token <- "..."
`

describe('yamlDiagnostics', () => {
    it('accepts a valid rule file', () => {
        expect(yamlDiagnostics(validRule)).toEqual([])
    })

    it('reports a syntax error at its line', () => {
        expect(yamlDiagnostics('rules:\n  - id: a\n    message: [x\n')).toEqual([
            expect.objectContaining({ line: 4, severity: 'error' }),
        ])
    })

    it('reports a missing rules list and rules missing required keys', () => {
        expect(yamlDiagnostics('other: 1\n')).toEqual([
            { line: 1, severity: 'error', message: 'A rule file needs a top-level "rules:" list' },
        ])
        expect(yamlDiagnostics(`${validRule}  - id: second\n    severity: INFO\n`)).toEqual([
            { line: 7, severity: 'error', message: 'Rule is missing message, languages, a pattern' },
        ])
    })
})

describe('runDiagnostics', () => {
    it('puts a Semgrep error on the line its span names, after the reply is parsed', () => {
        const reply = testResponse({
            errors: [{ path: 'src/secrets.r', message: 'Syntax error', spans: [{ start: { line: 12 } }] }],
        })

        expect(runDiagnostics(testResponseSchema.parse(reply), { kind: 'ruleset', path: 'tests/secrets.r' })).toEqual([
            { line: 12, severity: 'error', message: 'Syntax error' },
        ])
    })
    it('puts findings and errors on the file they came from', () => {
        const result = testResponse({
            findings: [
                {
                    check_id: 'hardcoded-token',
                    path: 'src/_scratch/mine.R',
                    start: { line: 3 },
                    extra: { severity: 'WARNING', message: 'token' },
                },
                {
                    check_id: 'hardcoded-token',
                    path: 'src/secrets.r',
                    start: { line: 5 },
                    extra: { severity: 'ERROR', message: 'token' },
                },
            ],
            errors: [{ path: 'rules/secrets.yaml', message: 'bad pattern' }],
        })

        expect(runDiagnostics(result, { kind: 'scratch', name: 'mine.R' })).toEqual([
            { line: 3, severity: 'warning', message: 'hardcoded-token: token' },
        ])
        expect(runDiagnostics(result, { kind: 'ruleset', path: 'tests/secrets.r' })).toEqual([
            { line: 5, severity: 'error', message: 'hardcoded-token: token' },
        ])
        expect(runDiagnostics(result, { kind: 'ruleset', path: 'rules/secrets.yaml' })).toEqual([
            { line: 1, severity: 'error', message: 'bad pattern' },
        ])
        expect(runDiagnostics(null, { kind: 'scratch', name: 'mine.R' })).toEqual([])
    })
})

describe('fixtureLineResults', () => {
    it('gives each ruleid and ok line a result, and flags findings no annotation expects', () => {
        const fixture = [
            '# ruleid: hardcoded-token', // 1
            'token <- "a"', // 2
            '# ruleid: hardcoded-token', // 3
            'token <- "b"', // 4
            '# ok: hardcoded-token', // 5
            'token <- Sys.getenv("T")', // 6
            '# ok: hardcoded-token', // 7
            'token <- "c"', // 8
            'x <- 1', // 9
        ].join('\n')
        const tests = testResponse({
            tests: {
                results: {
                    'rules/secrets.yaml': {
                        checks: {
                            'rules.hardcoded-token': {
                                passed: false,
                                errors: [],
                                matches: { 'src/secrets.r': { expected_lines: [2, 4], reported_lines: [2, 8, 9] } },
                            },
                        },
                    },
                },
                fixtest_results: {},
                config_missing_tests: [],
                config_missing_fixtests: [],
                config_with_errors: [],
            },
        }).tests

        const rows = fixtureLineResults(tests, [{ path: 'tests/secrets.r', content: fixture }])

        expect(rows.map(({ line, status, annotation }) => [line, status, annotation])).toEqual([
            [2, 'passed', 'ruleid'],
            [4, 'missed', 'ruleid'],
            [6, 'passed', 'ok'],
            [8, 'unexpected', 'ok'],
            [9, 'unexpected', null],
        ])
        expect(rows[0]).toMatchObject({ ruleFile: 'rules/secrets.yaml', testFile: 'tests/secrets.r' })
    })
})
