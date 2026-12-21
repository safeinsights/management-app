import { InvokeCommand } from '@aws-sdk/client-lambda'
import { memoryRouter } from 'next-router-mock'
import {
    act,
    describe,
    expect,
    it,
    mockSessionWithTestData,
    renderHook,
    renderWithProviders,
    screen,
    userEvent,
    vi,
    waitFor,
} from '@/tests/unit.helpers'
import { stubRulesBucket, stubTestRunner, testResponse } from '@/tests/semgrep-rules-s3.helpers'
import { createVersion } from '@/server/semgrep-rulesets/store'
import { RulesetWorkspace } from './ruleset-workspace'
import { rulesetFilesSchema } from '@/lib/semgrep-rulesets/schemas'
import { newFilePathError, useRulesetFiles } from './use-ruleset-workspace'

const rule = `rules:
  - id: hardcoded-token
    message: A token is hardcoded
    severity: ERROR
    languages: [r]
    pattern: token <- "..."
`
const files = [
    { path: 'rules/secrets.yaml', content: rule },
    { path: 'tests/secrets.r', content: '# ruleid: hardcoded-token\ntoken <- "a"\n' },
]

const lintMarkers = (severity: string) => document.querySelectorAll(`.cm-lint-marker-${severity}`)

describe('RulesetWorkspace', () => {
    it('runs the rules on a pasted test file and shows the findings at their lines', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesBucket()
        const lambda = stubTestRunner(() =>
            testResponse({
                outcome: 'FINDINGS-FOUND',
                findings: [
                    {
                        check_id: 'hardcoded-token',
                        path: 'src/_scratch/mine.R',
                        start: { line: 2 },
                        extra: { severity: 'ERROR', message: 'A token is hardcoded' },
                    },
                ],
                tests: {
                    results: {
                        'rules/secrets.yaml': {
                            checks: {
                                'hardcoded-token': {
                                    passed: false,
                                    errors: [],
                                    matches: { 'src/secrets.r': { expected_lines: [2], reported_lines: [] } },
                                },
                            },
                        },
                    },
                    fixtest_results: {},
                    config_missing_tests: [],
                    config_missing_fixtests: [],
                    config_with_errors: [],
                },
            }),
        )
        renderWithProviders(<RulesetWorkspace initialFiles={files} canRunTests />)
        expect(lintMarkers('error')).toHaveLength(0)

        await userEvent.type(screen.getByLabelText('File name'), 'mine.R')
        await userEvent.type(screen.getByLabelText('Code'), 'x <- 1{enter}token <- "b"')
        await userEvent.click(screen.getByRole('button', { name: 'Add pasted file' }))
        await userEvent.click(screen.getByRole('button', { name: 'Run tests' }))

        expect(await screen.findByText('FINDINGS-FOUND')).toBeInTheDocument()
        expect(screen.getByText('1 findings')).toBeInTheDocument()
        await waitFor(() => expect(lintMarkers('error')).toHaveLength(1))
        const sent = JSON.parse(String(lambda.commandCalls(InvokeCommand)[0].args[0].input.Payload))
        expect(sent.files).toContainEqual({ path: '_scratch/mine.R', content: 'x <- 1\ntoken <- "b"' })

        await userEvent.click(screen.getByRole('tab', { name: 'Fixture results' }))
        expect(await screen.findByText('1 fixture checks fail')).toBeInTheDocument()
        expect(screen.getByText(/secrets\.yaml: hardcoded-token failed/)).toBeInTheDocument()
        expect(screen.getByText('Missed')).toBeInTheDocument()
    })

    it('drops the last run when a file changes, so no result describes files that were not run', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesBucket()
        stubTestRunner(() => testResponse({ outcome: 'NO-FINDINGS' }))
        renderWithProviders(<RulesetWorkspace initialFiles={files} canRunTests />)

        await userEvent.click(screen.getByRole('button', { name: 'Run tests' }))
        expect(await screen.findByText('NO-FINDINGS')).toBeInTheDocument()

        await userEvent.click(screen.getByRole('button', { name: 'Remove tests/secrets.r' }))

        expect(screen.queryByText('NO-FINDINGS')).not.toBeInTheDocument()
        await userEvent.click(screen.getByRole('tab', { name: 'Fixture results' }))
        expect(screen.getByText('Run the tests to see the fixture results.')).toBeInTheDocument()
    })

    it('shows the gate failure when no fixture check ran, not a pass', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesBucket()
        const noChecks = {
            results: {},
            fixtest_results: {},
            config_missing_tests: [],
            config_missing_fixtests: [],
            config_with_errors: [],
        }
        stubTestRunner(() => testResponse({ outcome: 'NO-FINDINGS', tests: noChecks }))
        renderWithProviders(<RulesetWorkspace initialFiles={files} canRunTests />)

        await userEvent.click(screen.getByRole('button', { name: 'Run tests' }))
        await screen.findByText('NO-FINDINGS')
        await userEvent.click(screen.getByRole('tab', { name: 'Fixture results' }))

        expect(screen.queryByText(/All .* fixture lines pass/)).not.toBeInTheDocument()
        expect(screen.getByText('no fixture checks ran')).toBeInTheDocument()
    })

    it('marks invalid YAML in the rule editor', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        renderWithProviders(
            <RulesetWorkspace initialFiles={[{ path: 'rules/bad.yaml', content: 'rules: [x\n' }]} canRunTests />,
        )

        await waitFor(() => expect(lintMarkers('error')).toHaveLength(1))
    })

    it('saves the edited files as the next version and opens it', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        memoryRouter.setCurrentUrl('/')
        const bucket = stubRulesBucket()
        await createVersion({
            env: 'dev',
            files,
            changeNote: 'first',
            author: { userId: null, name: 'Seed' },
            source: null,
        })
        renderWithProviders(<RulesetWorkspace initialFiles={files} canRunTests />)

        const save = screen.getByRole('button', { name: 'Save as new version' })
        expect(save).toBeDisabled()

        await userEvent.type(screen.getByLabelText('New file path'), 'tests/new.r')
        await userEvent.click(screen.getByRole('button', { name: 'Add' }))
        await userEvent.type(screen.getByLabelText('Change note'), 'add a fixture')
        await userEvent.click(save)

        await waitFor(() => expect(memoryRouter.asPath).toBe('/admin/safeinsights/semgrep-rules/v2'))
        expect(bucket.keys('rulesets/dev/v2/')).toEqual([
            'rulesets/dev/v2/rules/secrets.yaml',
            'rulesets/dev/v2/tests/new.r',
            'rulesets/dev/v2/tests/secrets.r',
            'rulesets/dev/v2/version.json',
        ])
        expect(bucket.readJson('rulesets/dev/v2/version.json')).toMatchObject({ changeNote: 'add a fixture' })
    })

    it('refuses a new file path outside rules/ and tests/', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        renderWithProviders(<RulesetWorkspace initialFiles={files} canRunTests />)

        await userEvent.type(screen.getByLabelText('New file path'), 'notes.txt')
        await userEvent.click(screen.getByRole('button', { name: 'Add' }))

        expect(screen.getByText('Use rules/<name>.yaml for a rule or tests/<path> for a fixture')).toBeInTheDocument()
    })
})

describe('newFilePathError', () => {
    it.each([
        ['tests/example.R/nested.R', [{ path: 'tests/example.R', content: '' }]],
        ['tests/example', [{ path: 'tests/example/input.R', content: '' }]],
    ])('refuses %s, which conflicts with a file of the draft', (path, existing) => {
        expect(newFilePathError(path, existing)).toBe('A folder in this path is a file, or this path is a folder')
        expect(rulesetFilesSchema.safeParse([...existing, { path, content: '' }]).success).toBe(false)
    })

    it('accepts a new file next to the others', () => {
        expect(newFilePathError('tests/example/other.R', [{ path: 'tests/example/input.R', content: '' }])).toBeNull()
    })
})

describe('useRulesetFiles', () => {
    it('reports every change to the files, so the caller can drop a stale run', () => {
        const onChange = vi.fn()
        const { result } = renderHook(() => useRulesetFiles(files, onChange))

        act(() => result.current.updateSelected('rules: []'))
        act(() => result.current.putFile({ path: 'tests/secrets.r', content: 'token <- "b"\n' }))
        act(() => result.current.removeFile('tests/secrets.r'))

        expect(onChange).toHaveBeenCalledTimes(3)
    })

    it('tracks unsaved edits to the selected file', () => {
        const { result } = renderHook(() => useRulesetFiles(files, () => {}))
        expect(result.current.selected?.path).toBe('rules/secrets.yaml')
        expect(result.current.isDirty).toBe(false)

        act(() => result.current.updateSelected('rules: []'))
        expect(result.current.isDirty).toBe(true)

        act(() => result.current.updateSelected(rule))
        expect(result.current.isDirty).toBe(false)

        act(() => result.current.removeFile('tests/secrets.r'))
        expect(result.current.files.map((file) => file.path)).toEqual(['rules/secrets.yaml'])
        expect(result.current.isDirty).toBe(true)
    })
})
