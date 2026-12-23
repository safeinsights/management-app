import type { CompanionToolUse, CompanionTurn } from '@/lib/semgrep-rulesets/companion'
import { SemgrepRunnerFailed } from '@/server/semgrep-rulesets/runner'
import { testResponse } from '@/tests/semgrep-rules-s3.helpers'
import { describe, expect, it, vi } from '@/tests/unit.helpers'
import type { SemgrepFinding } from '../../../../services/semgrep-runner/protocol'
import { REFERENCE_TOPICS } from './reference'
import { COMPANION_TOOLS, runCompanionTools, type RunTests } from './tools'

const RULE = `rules:
  - id: shell-command
    message: The code runs a shell command.
    severity: WARNING
    languages: [r]
    pattern: system(...)
`
const FIXTURE = '# ruleid: shell-command\nsystem("ls")\n'

type Draft = Pick<CompanionTurn, 'files' | 'scratchFiles' | 'proposedFiles'>

const draft = (overrides: Partial<Draft> = {}): Draft => ({
    files: [
        { path: 'rules/shell.yaml', content: RULE },
        { path: 'tests/shell.r', content: FIXTURE },
    ],
    scratchFiles: [{ name: 'mine.r', content: 'system("whoami")\n' }],
    proposedFiles: [],
    ...overrides,
})

const call = (name: string, input: Record<string, unknown> = {}, id = 'call-1'): CompanionToolUse => ({
    type: 'tool_use',
    id,
    name,
    input,
})

const finding = (path: string, line: number): SemgrepFinding => ({
    check_id: 'rules.shell-command',
    path,
    start: { line },
    extra: { severity: 'WARNING', message: 'The code runs a\n    shell command.' },
})

async function runOne(toolCall: CompanionToolUse, turn = draft(), run: RunTests | null = null) {
    const { results, proposedFiles } = await runCompanionTools([toolCall], turn, run)
    return { result: results[0], proposedFiles }
}

describe('COMPANION_TOOLS', () => {
    it('gives Claude the input schema that checks the input', () => {
        const schemas = Object.fromEntries(COMPANION_TOOLS.map((tool) => [tool.name, tool.input_schema]))

        expect(schemas.propose_edit).toEqual({
            type: 'object',
            additionalProperties: false,
            properties: {
                path: { type: 'string', description: 'rules/<name>.yaml, or a path under tests/.' },
                old_text: { type: 'string', description: 'The exact text to replace. Empty for a new file.' },
                new_text: { type: 'string', description: 'The text that replaces old_text.' },
            },
            required: ['path', 'old_text', 'new_text'],
        })
        expect(schemas.run_tests).toEqual({ type: 'object', additionalProperties: false, properties: {} })
        expect(schemas.read_semgrep_reference.properties).toEqual({
            topic: { type: 'string', enum: [...REFERENCE_TOPICS] },
        })
    })
})

describe('read_file', () => {
    it('returns a file of the draft', async () => {
        const { result } = await runOne(call('read_file', { path: 'rules/shell.yaml' }))

        expect(result).toEqual({ type: 'tool_result', tool_use_id: 'call-1', content: RULE })
    })

    it('returns a scratch file by its scratch/ path', async () => {
        const { result } = await runOne(call('read_file', { path: 'scratch/mine.r' }))

        expect(result.content).toBe('system("whoami")\n')
    })

    it('returns the pending edit, not the file in the editor', async () => {
        const turn = draft({ proposedFiles: [{ path: 'tests/shell.r', content: 'pending' }] })

        const { result } = await runOne(call('read_file', { path: 'tests/shell.r' }), turn)

        expect(result.content).toBe('pending')
    })

    it('says that a file is empty, because a tool result cannot be empty', async () => {
        const turn = draft({ scratchFiles: [{ name: 'empty.r', content: '' }] })

        const { result } = await runOne(call('read_file', { path: 'scratch/empty.r' }), turn)

        expect(result).toEqual({ type: 'tool_result', tool_use_id: 'call-1', content: '(the file is empty)' })
    })

    it('cuts a long file and says how much is left', async () => {
        const turn = draft({ scratchFiles: [{ name: 'long.r', content: 'x'.repeat(60_010) }] })

        const { result } = await runOne(call('read_file', { path: 'scratch/long.r' }), turn)

        expect(result.content).toBe(`${'x'.repeat(60_000)}\n[cut here: 10 more characters]`)
    })

    it('fails for a path that is not in the draft', async () => {
        const { result } = await runOne(call('read_file', { path: 'tests/missing.r' }))

        expect(result.is_error).toBe(true)
        expect(result.content).toContain('There is no file tests/missing.r')
    })
})

describe('propose_edit', () => {
    const edit = (path: string, old_text: string, new_text: string) =>
        call('propose_edit', { path, old_text, new_text })

    it('replaces the one place and keeps the whole file as the pending edit', async () => {
        const { result, proposedFiles } = await runOne(edit('rules/shell.yaml', 'system(...)', 'system2(...)'))

        expect(result.is_error).toBeUndefined()
        expect(proposedFiles).toEqual([{ path: 'rules/shell.yaml', content: RULE.replace('system(', 'system2(') }])
    })

    it('creates a file from an empty old_text', async () => {
        const { result, proposedFiles } = await runOne(edit('tests/shell/extra.r', '', 'system("id")\n'))

        expect(result.is_error).toBeUndefined()
        expect(proposedFiles).toEqual([{ path: 'tests/shell/extra.r', content: 'system("id")\n' }])
    })

    it('fills an empty file that the admin added, from an empty old_text', async () => {
        const turn = draft({ files: [...draft().files, { path: 'rules/new.yaml', content: '' }] })

        const { result, proposedFiles } = await runOne(edit('rules/new.yaml', '', RULE), turn)

        expect(result.is_error).toBeUndefined()
        expect(proposedFiles).toEqual([{ path: 'rules/new.yaml', content: RULE }])
    })

    it('edits on top of an earlier pending edit of the same file', async () => {
        const turn = draft({ proposedFiles: [{ path: 'tests/shell.r', content: 'system("a")\n' }] })

        const { proposedFiles } = await runOne(edit('tests/shell.r', '"a"', '"b"'), turn)

        expect(proposedFiles).toEqual([{ path: 'tests/shell.r', content: 'system("b")\n' }])
    })

    it('keeps "$" sequences of the new text as they are', async () => {
        const { proposedFiles } = await runOne(edit('rules/shell.yaml', 'system(...)', "$FUNC($&, $1, $')"))

        expect(proposedFiles[0].content).toContain("pattern: $FUNC($&, $1, $')\n")
    })

    it('drops the pending edit when an edit makes the file the same as in the editor', async () => {
        const turn = draft({
            proposedFiles: [
                { path: 'tests/other.r', content: 'kept' },
                { path: 'tests/shell.r', content: FIXTURE.replace('"ls"', '"id"') },
            ],
        })

        const { result, proposedFiles } = await runOne(edit('tests/shell.r', '"id"', '"ls"'), turn)

        expect(result.content).toContain('Nothing is pending')
        expect(proposedFiles).toEqual([{ path: 'tests/other.r', content: 'kept' }])
    })

    it.each([
        ['a file that does not exist', edit('tests/missing.r', 'a', 'b'), 'tests/missing.r does not exist'],
        ['an empty old_text for a file that exists', edit('tests/shell.r', '', 'b'), 'tests/shell.r exists'],
        ['an old_text that is not in the file', edit('tests/shell.r', 'nope', 'b'), 'old_text is not in tests/shell.r'],
        [
            'an old_text that is in the file twice',
            edit('tests/shell.r', '"', "'"),
            'old_text is in tests/shell.r 2 times',
        ],
        ['a scratch file', edit('scratch/mine.r', 'whoami', 'id'), 'You cannot edit scratch/mine.r'],
        ['a path outside rules/ and tests/', edit('../etc/passwd', '', 'x'), 'You cannot edit ../etc/passwd'],
        ['a rule file that is not YAML', edit('rules/shell.txt', '', 'x'), 'You cannot edit rules/shell.txt'],
        ['a path in the test files folder', edit('tests/_scratch/a.r', '', 'x'), 'You cannot edit tests/_scratch/a.r'],
        ['a path under a file of the draft', edit('tests/shell.r/extra.r', '', 'x'), 'cannot be a file'],
    ])('fails for %s and leaves the pending edits alone', async (_case, toolCall, message) => {
        const pending = [{ path: 'tests/other.r', content: 'kept' }]

        const { result, proposedFiles } = await runOne(toolCall, draft({ proposedFiles: pending }))

        expect(result.is_error).toBe(true)
        expect(result.content).toContain(message)
        expect(proposedFiles).toEqual(pending)
    })
})

describe('run_tests', () => {
    it('scans the working copy with the scratch files, laid out as the runner expects', async () => {
        const run = vi.fn<RunTests>().mockResolvedValue(testResponse())
        const turn = draft({ proposedFiles: [{ path: 'tests/shell.r', content: 'pending' }] })

        const { result } = await runOne(call('run_tests'), turn, run)

        expect(result.is_error).toBeUndefined()
        expect(run).toHaveBeenCalledExactlyOnceWith({
            mode: 'test',
            rules: [{ path: 'shell.yaml', content: RULE }],
            files: [
                { path: 'shell.r', content: 'pending' },
                { path: '_scratch/mine.r', content: 'system("whoami")\n' },
            ],
        })
    })

    it('reports findings, errors and failed fixture checks with the paths that read_file takes', async () => {
        const run = vi.fn<RunTests>().mockResolvedValue(
            testResponse({
                outcome: 'FINDINGS-FOUND',
                findings: [finding('src/shell.r', 2), finding('src/_scratch/mine.r', 1)],
                findingsOmitted: 3,
                errors: [{ path: 'src/shell.r', message: 'Syntax error\n  at line 4' }, { type: ['PartialParsing'] }],
                tests: {
                    results: {
                        'rules/shell.yaml': {
                            checks: {
                                'shell-command': {
                                    passed: false,
                                    matches: { 'src/shell.r': { expected_lines: [2], reported_lines: [] } },
                                    errors: [],
                                },
                                'other-rule': { passed: true, matches: {}, errors: [] },
                            },
                        },
                    },
                    fixtest_results: {},
                    config_missing_tests: ['rules/lonely.yaml'],
                    config_missing_fixtests: [],
                    config_with_errors: [{ filename: 'rules/bad.yaml', error: 'invalid YAML', output: null }],
                },
            }),
        )

        const { result } = await runOne(call('run_tests'), draft(), run)

        expect(result.content).toBe(
            [
                'Outcome: FINDINGS-FOUND',
                '',
                'Findings (5):',
                '- tests/shell.r:2 shell-command (WARNING): The code runs a shell command.',
                '    > system("ls")',
                '- scratch/mine.r:1 shell-command (WARNING): The code runs a shell command.',
                '    > system("whoami")',
                '(3 more are not shown)',
                '',
                'Semgrep errors (2):',
                '- tests/shell.r: Syntax error at line 4',
                '- ["PartialParsing"]',
                '',
                'Publish gate fixture checks: 3 failed',
                '- rules/shell.yaml: shell-command failed (expected lines 2, reported none)',
                '- rules/lonely.yaml: rule file has no test file',
                '- rules/bad.yaml: invalid YAML',
                'Failed checks by fixture:',
                '- FAILED shell-command (rules/shell.yaml)',
                '    tests/shell.r: expected lines 2, reported lines none',
            ].join('\n'),
        )
    })

    it('shows the first 40 findings and counts the rest', async () => {
        const findings = Array.from({ length: 45 }, (_, i) => finding('src/shell.r', i + 1))
        const run = vi.fn<RunTests>().mockResolvedValue(testResponse({ outcome: 'FINDINGS-FOUND', findings }))

        const { result } = await runOne(call('run_tests'), draft(), run)

        expect(result.content).toContain('Findings (45):')
        expect(result.content).toContain('- tests/shell.r:40 ')
        expect(result.content).not.toContain('- tests/shell.r:41 ')
        expect(result.content).toContain('(5 more are not shown)')
    })

    it('splits a source file once, however many findings it has', async () => {
        const big = 'system("id")\n'.repeat(5000)
        const turn = draft({ scratchFiles: [{ name: 'big.r', content: big }] })
        const findings = Array.from({ length: 5000 }, (_, i) => finding('src/_scratch/big.r', i + 1))
        const run = vi.fn<RunTests>().mockResolvedValue(testResponse({ outcome: 'FINDINGS-FOUND', findings }))
        const split = vi.spyOn(String.prototype, 'split')

        const { result } = await runOne(call('run_tests'), turn, run)

        expect(split.mock.contexts.filter((text) => String(text) === big)).toHaveLength(1)
        expect(result.content).toContain('Findings (5000):')
        expect(result.content).toContain(
            '- scratch/big.r:40 shell-command (WARNING): The code runs a shell command.\n    > system("id")',
        )
        expect(result.content).toContain('(4960 more are not shown)')
    })

    it('reports a run that did not complete and a fixture test that gave no result', async () => {
        const run = vi.fn<RunTests>().mockResolvedValue(
            testResponse({
                outcome: 'DID-NOT-COMPLETE',
                error: 'semgrep-failed',
                testsError: 'unparseable-output',
            }),
        )

        const { result } = await runOne(call('run_tests'), draft(), run)

        expect(result.content).toContain('Outcome: DID-NOT-COMPLETE. The runner stopped with the error semgrep-failed.')
        expect(result.content).toContain('Findings: none')
        expect(result.content).toContain('Semgrep errors: none')
        expect(result.content).toContain(
            'Publish gate fixture checks: 1 failed\n- fixture test output unavailable (unparseable-output)',
        )
    })

    it('fails on an autofix test that fails, as the publish gate does', async () => {
        const tests = {
            results: {
                'rules/shell.yaml': {
                    checks: {
                        'shell-command': {
                            passed: true,
                            matches: { 'src/shell.r': { expected_lines: [2], reported_lines: [2] } },
                            errors: [],
                        },
                    },
                },
            },
            fixtest_results: { 'src/shell.r': { passed: false } },
            config_missing_tests: [],
            config_missing_fixtests: [],
            config_with_errors: [],
        }
        const run = vi.fn<RunTests>().mockResolvedValue(testResponse({ tests }))

        const { result } = await runOne(call('run_tests'), draft(), run)

        expect(result.content).toContain('Publish gate fixture checks: 1 failed\n- src/shell.r: autofix test failed')
    })

    it('says when no fixture is paired with a rule file', async () => {
        const tests = {
            results: {},
            fixtest_results: {},
            config_missing_tests: [],
            config_missing_fixtests: [],
            config_with_errors: [],
        }
        const run = vi.fn<RunTests>().mockResolvedValue(testResponse({ tests }))

        const { result } = await runOne(call('run_tests'), draft(), run)

        expect(result.content).toContain(
            'Publish gate fixture checks: 1 failed\n- no fixture checks ran\nNo fixture is paired with a rule file',
        )
    })

    it('fails where no runner is deployed', async () => {
        const { result } = await runOne(call('run_tests'), draft(), null)

        expect(result.is_error).toBe(true)
        expect(result.content).toContain('Tests cannot run in this environment')
    })

    it.each([
        ['no rule file', draft({ files: [{ path: 'tests/shell.r', content: FIXTURE }] }), 'this draft: no rule file'],
        [
            'no fixture and no scratch file',
            draft({ files: [{ path: 'rules/shell.yaml', content: RULE }], scratchFiles: [] }),
            'this draft: nothing to scan',
        ],
    ])('fails without a run for a draft with %s', async (_case, turn, message) => {
        const run = vi.fn<RunTests>()

        const { result } = await runOne(call('run_tests'), turn, run)

        expect(result.is_error).toBe(true)
        expect(result.content).toContain(message)
        expect(run).not.toHaveBeenCalled()
    })

    it('reports a runner failure as a tool error', async () => {
        const run = vi.fn<RunTests>().mockRejectedValue(new SemgrepRunnerFailed('runner-timeout'))

        const { result } = await runOne(call('run_tests'), draft(), run)

        expect(result.is_error).toBe(true)
        expect(result.content).toContain('The test run failed (runner-timeout)')
    })

    it('does not hide an unexpected error', async () => {
        const run = vi.fn<RunTests>().mockRejectedValue(new Error('boom'))

        await expect(runOne(call('run_tests'), draft(), run)).rejects.toThrow('boom')
    })
})

describe('read_semgrep_reference', () => {
    it('returns the topic', async () => {
        const { result } = await runOne(call('read_semgrep_reference', { topic: 'rule-structure' }))

        expect(result.is_error).toBeUndefined()
        expect(result.content).toContain('# Rule structure')
    })

    it('fails for a topic that the reference does not have', async () => {
        const { result } = await runOne(call('read_semgrep_reference', { topic: 'registry-rules' }))

        expect(result.is_error).toBe(true)
        expect(result.content).toContain('The input is not valid.')
    })
})

describe('runCompanionTools', () => {
    it('answers every call in order, and a later call sees an earlier edit', async () => {
        const run = vi.fn<RunTests>().mockResolvedValue(testResponse())
        const calls = [
            call('propose_edit', { path: 'tests/shell.r', old_text: '"ls"', new_text: '"id"' }, 'a'),
            call('read_file', { path: 'tests/shell.r' }, 'b'),
            call('run_tests', {}, 'c'),
        ]

        const { results, proposedFiles } = await runCompanionTools(calls, draft(), run)

        const edited = FIXTURE.replace('"ls"', '"id"')
        expect(results.map((result) => result.tool_use_id)).toEqual(['a', 'b', 'c'])
        expect(results[1].content).toBe(edited)
        expect(run.mock.calls[0][0].files[0]).toEqual({ path: 'shell.r', content: edited })
        expect(proposedFiles).toEqual([{ path: 'tests/shell.r', content: edited }])
    })

    it('runs the tests one time per message', async () => {
        const run = vi.fn<RunTests>().mockResolvedValue(testResponse())

        const { results } = await runCompanionTools(
            [call('run_tests', {}, 'a'), call('run_tests', {}, 'b')],
            draft(),
            run,
        )

        expect(run).toHaveBeenCalledOnce()
        expect(results[0].is_error).toBeUndefined()
        expect(results[1]).toMatchObject({ tool_use_id: 'b', is_error: true })
        expect(results[1].content).toContain('Only one test run per message')
    })

    it('fails for a tool that does not exist', async () => {
        const { result } = await runOne(call('publish_ruleset'))

        expect(result).toEqual({
            type: 'tool_result',
            tool_use_id: 'call-1',
            content: 'There is no tool publish_ruleset.',
            is_error: true,
        })
    })

    it('fails for an input that does not fit the tool, without an edit', async () => {
        const { result, proposedFiles } = await runOne(call('propose_edit', { path: 'tests/shell.r', new_text: 7 }))

        expect(result.is_error).toBe(true)
        expect(result.content).toContain('The input is not valid.')
        expect(proposedFiles).toEqual([])
    })
})
