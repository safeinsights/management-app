import { InvokeCommand } from '@aws-sdk/client-lambda'
import { stubClaude, type ClaudeReply } from '@/tests/claude.helpers'
import { stubRulesetEnv, stubTestRunner, testResponse } from '@/tests/semgrep-rules-s3.helpers'
import {
    describe,
    expect,
    it,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
    userEvent,
    waitFor,
} from '@/tests/unit.helpers'
import { vi } from 'vitest'
import type { TestRequest } from '../../../../../../services/semgrep-runner/protocol'
import { lineDiff, MAX_DIFF_CELLS } from './rule-companion'
import { RulesetWorkspace } from './ruleset-workspace'

// The SDK does not build a client where it sees a browser, and happy-dom looks like one. The action
// that builds it runs on the server.
vi.mock(import('@anthropic-ai/sdk'), async (importOriginal) => {
    const sdk = await importOriginal()
    class ServerSideAnthropic extends sdk.default {
        constructor(options: ConstructorParameters<typeof sdk.default>[0]) {
            super({ ...options, dangerouslyAllowBrowser: true })
        }
    }
    return { ...sdk, default: ServerSideAnthropic }
})

const files = [
    { path: 'rules/secrets.yaml', content: 'rules: []\n' },
    { path: 'tests/secrets.r', content: 'token <- "a"\n' },
]

const NARROW_PATTERN = 'pattern: system("...")'
const WIDE_PATTERN = 'pattern: system(...)'
const shellRule = `rules:
  - id: r-system-call
    message: system() runs a shell command
    severity: ERROR
    languages: [r]
    ${NARROW_PATTERN}
`
const shellFixture = '# ruleid: r-system-call\nsystem("ls")\n# ruleid: r-system-call\nsystem(cmd)\n'

let calls = 0
const toolCall = (name: string, input: Record<string, string> = {}): ClaudeReply['content'][number] => ({
    type: 'tool_use',
    id: `call-${++calls}`,
    name,
    input,
})

// A model that writes a rule, sees one fixture line fail, widens the pattern and sees the run pass.
const writesAndFixesARule = (): ClaudeReply[] => [
    {
        content: [
            toolCall('propose_edit', { path: 'rules/shell.yaml', old_text: '', new_text: shellRule }),
            toolCall('propose_edit', { path: 'tests/shell.r', old_text: '', new_text: shellFixture }),
        ],
        stop_reason: 'tool_use',
    },
    { content: [toolCall('run_tests')], stop_reason: 'tool_use' },
    {
        content: [
            toolCall('propose_edit', { path: 'rules/shell.yaml', old_text: NARROW_PATTERN, new_text: WIDE_PATTERN }),
        ],
        stop_reason: 'tool_use',
    },
    { content: [toolCall('run_tests')], stop_reason: 'tool_use' },
    { content: [{ type: 'text', text: 'The rule now flags **every** call to system().' }] },
]

// Semgrep, as far as this rule goes: the narrow pattern misses the call on line 4.
function runShellRule({ rules }: TestRequest) {
    const isWide = rules.some((rule) => rule.content.includes(WIDE_PATTERN))
    const reported = isWide ? [2, 4] : [2]
    return testResponse({
        outcome: 'FINDINGS-FOUND',
        tests: {
            results: {
                'rules/shell.yaml': {
                    checks: {
                        'r-system-call': {
                            passed: isWide,
                            errors: [],
                            matches: { 'src/shell.r': { expected_lines: [2, 4], reported_lines: reported } },
                        },
                    },
                },
            },
            fixtest_results: {},
            config_missing_tests: [],
            config_missing_fixtests: [],
            config_with_errors: [],
        },
    })
}

const sentToRunner = (lambda: ReturnType<typeof stubTestRunner>, call: number) =>
    JSON.parse(String(lambda.commandCalls(InvokeCommand)[call].args[0].input.Payload)) as TestRequest

// Keeps the model's answers back until the returned function is called.
function holdClaude() {
    const answer = vi.mocked(fetch).getMockImplementation()!
    const { promise, resolve } = Promise.withResolvers<void>()
    vi.mocked(fetch).mockImplementation(async (...args) => {
        await promise
        return answer(...args)
    })
    return resolve
}

async function ask(text: string) {
    await userEvent.type(screen.getByLabelText('Your request'), text)
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
}

describe('RuleCompanion', () => {
    it('writes a rule from a request, fixes it until the tests pass, and leaves the edits to the admin', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesetEnv({ env: 'dev' })
        const requests = stubClaude(writesAndFixesARule())
        const lambda = stubTestRunner(runShellRule)
        renderWithProviders(<RulesetWorkspace initialFiles={files} canRunTests />)

        await ask('Flag calls to system() in R')

        expect(await screen.findByText('every')).toBeInTheDocument()
        expect(screen.getByText('Flag calls to system() in R')).toBeInTheDocument()
        expect(screen.getAllByText('Ran the tests')).toHaveLength(2)
        expect(requests).toHaveLength(5)
        expect(JSON.stringify(requests[2].body.messages.at(-1))).toContain('FAILED r-system-call')
        expect(lambda.commandCalls(InvokeCommand)).toHaveLength(2)
        expect(sentToRunner(lambda, 1).rules).toContainEqual({
            path: 'shell.yaml',
            content: shellRule.replace(NARROW_PATTERN, WIDE_PATTERN),
        })

        // Nothing is in the draft until the admin accepts it.
        expect(screen.getByRole('button', { name: 'Save as new version' })).toBeDisabled()
        expect(screen.getByRole('group', { name: 'Changes to rules/shell.yaml' })).toHaveTextContent(WIDE_PATTERN)

        await userEvent.click(screen.getByRole('button', { name: 'Accept the edit to rules/shell.yaml' }))
        expect(screen.getByLabelText('Edit rules/shell.yaml')).toHaveTextContent(WIDE_PATTERN)
        expect(screen.getByRole('button', { name: 'Save as new version' })).toBeEnabled()
        expect(screen.queryByRole('group', { name: 'Changes to rules/shell.yaml' })).not.toBeInTheDocument()

        await userEvent.click(screen.getByRole('button', { name: 'Reject the edit to tests/shell.r' }))
        expect(screen.queryByText('tests/shell.r')).not.toBeInTheDocument()
    })

    it('sends each hop the files as the admin has them then', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesetEnv({ env: 'dev' })
        stubClaude([
            { content: [toolCall('run_tests')], stop_reason: 'tool_use' },
            { content: [{ type: 'text', text: 'Done.' }] },
        ])
        const letClaudeAnswer = holdClaude()
        const lambda = stubTestRunner()
        renderWithProviders(<RulesetWorkspace initialFiles={files} canRunTests />)

        await ask('Run the tests')
        await userEvent.type(screen.getByLabelText('File name'), 'mine.R')
        await userEvent.type(screen.getByLabelText('Code'), 'x <- 1')
        await userEvent.click(screen.getByRole('button', { name: 'Add pasted file' }))
        letClaudeAnswer()

        expect(await screen.findByText('Done.')).toBeInTheDocument()
        expect(sentToRunner(lambda, 0).files).toContainEqual({ path: '_scratch/mine.R', content: 'x <- 1' })
    })

    it('drops an image from a reply, so its URL is never loaded', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesetEnv({ env: 'dev' })
        stubClaude([{ content: [{ type: 'text', text: 'Here: ![leak](https://example.com/?d=token) done.' }] }])
        const { container } = renderWithProviders(<RulesetWorkspace initialFiles={files} canRunTests />)

        await ask('Summarize the test file')

        expect(await screen.findByText(/done\./)).toBeInTheDocument()
        expect(container.querySelector('img')).toBeNull()
    })

    it('refuses an edit of a file the admin changed, then accepts the edit Claude proposes again', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesetEnv({ env: 'dev' })
        const edit = (old_text: string, new_text: string) =>
            toolCall('propose_edit', { path: 'tests/secrets.r', old_text, new_text })
        stubClaude([
            { content: [edit('token <- "a"', 'token <- "b"')], stop_reason: 'tool_use' },
            { content: [{ type: 'text', text: 'Proposed.' }] },
            { content: [edit('', 'token <- "c"\n')], stop_reason: 'tool_use' },
            { content: [{ type: 'text', text: 'Proposed again.' }] },
        ])
        renderWithProviders(<RulesetWorkspace initialFiles={files} canRunTests />)

        await ask('Change the token')
        expect(await screen.findByText('Proposed.')).toBeInTheDocument()
        await userEvent.click(screen.getByRole('button', { name: 'Remove tests/secrets.r' }))
        await userEvent.click(screen.getByRole('button', { name: 'Accept the edit to tests/secrets.r' }))

        expect(screen.getByText(/tests\/secrets.r changed after Claude proposed this edit/)).toBeInTheDocument()
        expect(screen.getByRole('group', { name: 'Changes to tests/secrets.r' })).toBeInTheDocument()

        await ask('Propose it again')
        expect(await screen.findByText('Proposed again.')).toBeInTheDocument()
        await userEvent.click(screen.getByRole('button', { name: 'Accept the edit to tests/secrets.r' }))

        expect(screen.queryByText(/changed after Claude proposed this edit/)).not.toBeInTheDocument()
        expect(screen.getByLabelText('Edit tests/secrets.r')).toHaveTextContent('token <- "c"')
    })

    it('clears the pending edits on a new chat', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesetEnv({ env: 'dev' })
        stubClaude([
            {
                content: [toolCall('propose_edit', { path: 'tests/new.r', old_text: '', new_text: 'x <- 1\n' })],
                stop_reason: 'tool_use',
            },
            { content: [{ type: 'text', text: 'Proposed.' }] },
        ])
        renderWithProviders(<RulesetWorkspace initialFiles={files} canRunTests />)

        await ask('Add a fixture')
        expect(await screen.findByRole('group', { name: 'Changes to tests/new.r' })).toBeInTheDocument()
        await userEvent.click(screen.getByRole('button', { name: 'New chat' }))

        expect(screen.queryByRole('group', { name: 'Changes to tests/new.r' })).not.toBeInTheDocument()
    })

    it('shows a failed hop and takes the chat up again', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesetEnv({ env: 'dev' })
        stubClaude([{ content: [], stop_reason: 'refusal' }, { content: [{ type: 'text', text: 'Which language?' }] }])
        renderWithProviders(<RulesetWorkspace initialFiles={files} canRunTests />)

        await ask('Flag calls to system()')

        expect(await screen.findByText(/model-refused/)).toBeInTheDocument()
        expect(screen.getByLabelText('Your request')).toBeDisabled()

        await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

        expect(await screen.findByText('Which language?')).toBeInTheDocument()
        expect(screen.queryByText(/model-refused/)).not.toBeInTheDocument()
        await waitFor(() => expect(screen.getByLabelText('Your request')).toBeEnabled())

        await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
        expect(screen.queryByText('Which language?')).not.toBeInTheDocument()
    })
})

describe('lineDiff', () => {
    const kinds = (before: string, after: string) => lineDiff(before, after).map((row) => `${row.kind} ${row.text}`)

    it('marks the lines that an edit removes and adds', () => {
        expect(kinds('a\nb\nc\nd', 'a\nB\nc\nd\ne')).toEqual([
            'same a',
            'removed b',
            'added B',
            'same c',
            'same d',
            'added e',
        ])
    })

    it('adds every line of a new file', () => {
        expect(kinds('', 'a\nb')).toEqual(['added a', 'added b'])
    })

    it('keeps a line that only moved past an insertion', () => {
        expect(kinds('a\nc', 'a\nb\nc\nb')).toEqual(['same a', 'added b', 'same c', 'added b'])
    })

    it('shows a block too large to compare as removed lines, then added lines', () => {
        const middle = Array.from({ length: Math.sqrt(MAX_DIFF_CELLS) + 1 }, (_, n) => `line ${n}`)
        const before = ['first', ...middle, 'last'].join('\n')
        const after = ['FIRST', ...middle, 'LAST'].join('\n')

        const rows = kinds(before, after)

        expect(rows[0]).toBe('removed first')
        expect(rows.at(-1)).toBe('added LAST')
        expect(rows.filter((row) => row.startsWith('same'))).toEqual([])
        expect(rows).toHaveLength(2 * (middle.length + 2))
    })
})
