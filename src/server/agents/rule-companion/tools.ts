import type Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import {
    workingCopy,
    type CompanionToolResult,
    type CompanionToolUse,
    type CompanionTurn,
} from '@/lib/semgrep-rulesets/companion'
import { isScratchDirPath, type RulesetDraftFile } from '@/lib/semgrep-rulesets/schemas'
import { buildTestRequest, fixtureGateFailures, testRunTarget } from '@/lib/semgrep-rulesets/test-run'
import { runSemgrepRulesTestSchema } from '@/schema/semgrep-ruleset'
import { SemgrepRunnerFailed } from '@/server/semgrep-rulesets/runner'
import {
    distinctPaths,
    isRulesetFilePath,
    RULESET_TESTS_DIR,
    type SemgrepError,
    type SemgrepFinding,
    type TestRequest,
    type TestResponse,
} from '../../../../services/semgrep-runner/protocol'
import { SCRATCH_PREFIX } from './prompts'
import { REFERENCE_TOPICS, semgrepReference } from './reference'

export type RunTests = (request: TestRequest) => Promise<TestResponse>

type Draft = Pick<CompanionTurn, 'files' | 'scratchFiles' | 'proposedFiles'>
type ToolOutcome = { content: string; isError?: true; proposedFiles?: RulesetDraftFile[] }

// Caps on what one tool result adds to the chat, which is sent again with every later message.
const READ_MAX_CHARS = 60_000
const FINDINGS_SHOWN = 40
const ERRORS_SHOWN = 20
const FAILED_CHECKS_SHOWN = 40
const LINE_MAX_CHARS = 300

const failure = (content: string): ToolOutcome => ({ content, isError: true })

const clip = (text: string) => {
    const line = text.replace(/\s+/g, ' ').trim()
    return line.length > LINE_MAX_CHARS ? `${line.slice(0, LINE_MAX_CHARS)}…` : line
}

function fileContent(path: string, { files, scratchFiles, proposedFiles }: Draft): string | undefined {
    if (path.startsWith(SCRATCH_PREFIX)) {
        return scratchFiles.find((file) => file.name === path.slice(SCRATCH_PREFIX.length))?.content
    }
    return workingCopy(files, proposedFiles).find((file) => file.path === path)?.content
}

function readFile({ path }: { path: string }, draft: Draft): ToolOutcome {
    const content = fileContent(path, draft)
    if (content === undefined) return failure(`There is no file ${path}. Use a path from the list of files.`)
    if (content === '') return { content: '(the file is empty)' }
    if (content.length <= READ_MAX_CHARS) return { content }
    const rest = content.length - READ_MAX_CHARS
    return { content: `${content.slice(0, READ_MAX_CHARS)}\n[cut here: ${rest} more characters]` }
}

type Edit = { path: string; old_text: string; new_text: string }

function editedContent({ path, old_text, new_text }: Edit, current: string | undefined): string | ToolOutcome {
    if (current === undefined) {
        return old_text === '' ? new_text : failure(`${path} does not exist. To create it, give an empty old_text.`)
    }
    // A file the admin added is empty, and an empty old_text is the only way to fill it.
    if (old_text === '') {
        return current === '' ? new_text : failure(`${path} exists. Give the exact text to replace as old_text.`)
    }
    const places = current.split(old_text).length - 1
    if (places === 0) return failure(`old_text is not in ${path}. Read the file again: it can have changed.`)
    if (places > 1) return failure(`old_text is in ${path} ${places} times. Add lines around it to name one place.`)
    // A replacement function, so that "$X" or "$&" in a rule is not read as a replacement pattern.
    return current.replace(old_text, () => new_text)
}

function proposeEdit(edit: Edit, draft: Draft): ToolOutcome {
    const { path } = edit
    if (!isRulesetFilePath(path) || isScratchDirPath(path)) {
        return failure(`You cannot edit ${path}. Edit rules/<name>.yaml or a file under ${RULESET_TESTS_DIR}/.`)
    }
    const content = editedContent(edit, fileContent(path, draft))
    if (typeof content !== 'string') return content

    const others = draft.proposedFiles.filter((file) => file.path !== path)
    if (draft.files.find((file) => file.path === path)?.content === content) {
        return {
            content: `${path} is the same as in the editor again. Nothing is pending for it.`,
            proposedFiles: others,
        }
    }
    const proposedFiles = [...others, { path, content }]
    if (!distinctPaths(workingCopy(draft.files, proposedFiles))) {
        return failure(`${path} cannot be a file: a part of this path is already a file or a folder of the draft.`)
    }
    return { content: `${path} has the edit in your working copy. The admin can accept or reject it.`, proposedFiles }
}

// Findings and errors name a file as the runner stored it. This gives the path that read_file takes.
function draftPath(runnerPath: string): string {
    const target = testRunTarget(runnerPath)
    return target.kind === 'scratch' ? `${SCRATCH_PREFIX}${target.name}` : target.path
}

const ruleId = (checkId: string) => checkId.split('.').pop() ?? checkId

// Formats only the items it shows: a run can return thousands.
function listed<T>(title: string, items: T[], format: (item: T) => string, shown: number, omitted = 0): string {
    const total = items.length + omitted
    if (total === 0) return `${title}: none`
    const hidden = total - Math.min(items.length, shown)
    const more = hidden > 0 ? [`(${hidden} more are not shown)`] : []
    return [`${title} (${total}):`, ...items.slice(0, shown).map(format), ...more].join('\n')
}

function findingFormatter(draft: Draft) {
    const sourceLines = new Map<string, string[] | undefined>()
    const linesOf = (file: string) => {
        if (!sourceLines.has(file)) sourceLines.set(file, fileContent(file, draft)?.split('\n'))
        return sourceLines.get(file)
    }
    return ({ check_id, path, start, extra }: SemgrepFinding) => {
        const file = draftPath(path)
        const code = linesOf(file)?.[start.line - 1]?.trim()
        const head = `- ${file}:${start.line} ${ruleId(check_id)} (${extra.severity}): ${clip(extra.message)}`
        return code ? `${head}\n    > ${clip(code)}` : head
    }
}

const errorLine = ({ path, message, type }: SemgrepError) =>
    `- ${path ? `${draftPath(path)}: ` : ''}${clip(message ?? JSON.stringify(type) ?? 'unknown error')}`

const lineNumbers = (lines: number[]) => (lines.length ? lines.join(', ') : 'none')

// The lines of each failed check, with the paths that read_file takes.
function failedCheckDetails(tests: NonNullable<TestResponse['tests']>): string[] {
    return Object.entries(tests.results).flatMap(([ruleFile, result]) =>
        Object.entries(result.checks)
            .filter(([, check]) => !check.passed)
            .map(([id, { matches, errors }]) =>
                [
                    `- FAILED ${id} (${ruleFile})`,
                    ...Object.entries(matches).map(
                        ([file, { expected_lines, reported_lines }]) =>
                            `    ${draftPath(file)}: expected lines ${lineNumbers(expected_lines)}, reported lines ${lineNumbers(reported_lines)}`,
                    ),
                    ...(errors.length ? [`    errors: ${clip(JSON.stringify(errors))}`] : []),
                ].join('\n'),
            ),
    )
}

// The verdict comes from the publish gate's own checks, so the companion cannot stop on a pass that
// the gate refuses.
function fixtureChecksReport(response: TestResponse): string {
    const failures = fixtureGateFailures(response)
    const verdict = failures.length
        ? `Publish gate fixture checks: ${failures.length} failed`
        : 'Publish gate fixture checks: all passed'
    const details = response.tests ? failedCheckDetails(response.tests) : []
    return [
        verdict,
        ...failures.slice(0, FAILED_CHECKS_SHOWN).map((failure) => `- ${clip(failure)}`),
        ...(response.tests
            ? []
            : ['The usual cause is a rule file that Semgrep cannot load, or an annotation that it cannot read.']),
        ...(failures.includes('no fixture checks ran')
            ? ['No fixture is paired with a rule file: rules/<name>.yaml is tested with tests/<name>.<extension>.']
            : []),
        ...(details.length ? ['Failed checks by fixture:', ...details.slice(0, FAILED_CHECKS_SHOWN)] : []),
    ].join('\n')
}

function testRunReport(response: TestResponse, draft: Draft): string {
    return [
        `Outcome: ${response.outcome}${response.error ? `. The runner stopped with the error ${response.error}.` : ''}`,
        listed('Findings', response.findings, findingFormatter(draft), FINDINGS_SHOWN, response.findingsOmitted),
        listed('Semgrep errors', response.errors, errorLine, ERRORS_SHOWN, response.errorsOmitted),
        fixtureChecksReport(response),
    ].join('\n\n')
}

async function runTests(draft: Draft, run: RunTests | null): Promise<ToolOutcome> {
    if (!run) return failure('Tests cannot run in this environment. Tell the admin, and do not guess the result.')
    const files = workingCopy(draft.files, draft.proposedFiles)
    const runnable = runSemgrepRulesTestSchema.safeParse({ files, scratchFiles: draft.scratchFiles })
    if (!runnable.success) {
        const problems = runnable.error.issues.map((issue) => issue.message).join('; ')
        return failure(`Tests cannot run on this draft: ${problems}. Propose the missing file first.`)
    }
    try {
        const { data } = runnable
        return { content: testRunReport(await run(buildTestRequest(data.files, data.scratchFiles)), draft) }
    } catch (error) {
        if (error instanceof SemgrepRunnerFailed) {
            return failure(`The test run failed (${error.code}). You can try one more time, then tell the admin.`)
        }
        throw error
    }
}

type Handle<T> = (input: T, draft: Draft, run: RunTests | null) => ToolOutcome | Promise<ToolOutcome>

// One definition per tool: Claude gets the input schema, and the same schema checks the input. The
// chat comes back from the browser, so an input is not trusted.
function defineTool<S extends z.ZodObject>(name: string, description: string, input: S, handle: Handle<z.infer<S>>) {
    const { properties, required } = z.toJSONSchema(input)
    const checked: Handle<unknown> = (value, draft, run) => {
        const parsed = input.safeParse(value)
        return parsed.success
            ? handle(parsed.data, draft, run)
            : failure(`The input is not valid. ${z.prettifyError(parsed.error)}`)
    }
    const inputSchema = { type: 'object' as const, additionalProperties: false, properties, required }
    return { name, description, input_schema: inputSchema, handle: checked }
}

const TOOLS = [
    defineTool(
        'read_file',
        'Read one file of the draft: a rule file (rules/<name>.yaml), a fixture (tests/<path>) or a scratch test file of the admin (scratch/<name>). A rule file or fixture comes back with your pending edits in it.',
        z.object({ path: z.string().describe('A path from the list of files.') }),
        readFile,
    ),
    defineTool(
        'propose_edit',
        'Propose a change to a rule file or a fixture. The change goes to your working copy, where run_tests uses it, and the admin sees it as a diff to accept or reject. To change a file, give the exact text to replace (old_text) and its replacement (new_text): old_text must be in the file exactly one time, so include enough lines around the change. To create a file, give its path, an empty old_text and the whole content as new_text. Scratch files cannot be edited.',
        z.object({
            path: z.string().describe('rules/<name>.yaml, or a path under tests/.'),
            old_text: z.string().describe('The exact text to replace. Empty for a new file.'),
            new_text: z.string().describe('The text that replaces old_text.'),
        }),
        proposeEdit,
    ),
    defineTool(
        'run_tests',
        'Run every rule of your working copy on every fixture and scratch file, as the app scans a submission, and run the fixture test for the "# ruleid:" and "# ok:" comments. Returns the findings, the Semgrep errors and each failed fixture check. Call it one time per message.',
        z.object({}),
        (_input, draft, run) => runTests(draft, run),
    ),
    defineTool(
        'read_semgrep_reference',
        'Read one topic of the Semgrep reference: rule-structure (keys of a rule), pattern-syntax (ellipsis, metavariables), pattern-operators (patterns, pattern-not, metavariable-regex and the others), taint-mode, fixture-tests (ruleid and ok comments, how fixtures pair with rules), this-app (languages, severities, the publish gate), troubleshooting.',
        z.object({ topic: z.enum(REFERENCE_TOPICS) }),
        ({ topic }) => ({ content: semgrepReference(topic) }),
    ),
]

export const COMPANION_TOOLS: Anthropic.Messages.Tool[] = TOOLS.map(({ name, description, input_schema }) => ({
    name,
    description,
    input_schema,
}))

const HANDLERS = new Map(TOOLS.map((tool) => [tool.name, tool.handle]))

/**
 * Answers the tool calls of one message in order, so that a later call sees an earlier edit. Only one
 * test run: a run can take TEST_INVOKE_TIMEOUT_MS, and the app Lambda stops the request at 30 s.
 */
export async function runCompanionTools(calls: CompanionToolUse[], turn: Draft, run: RunTests | null) {
    let draft = turn
    let testRuns = 0
    const results: CompanionToolResult[] = []
    for (const call of calls) {
        const isExtraRun = call.name === 'run_tests' && testRuns++ > 0
        const outcome = isExtraRun
            ? failure('Only one test run per message. Call run_tests again in your next message.')
            : await (HANDLERS.get(call.name)?.(call.input, draft, run) ?? failure(`There is no tool ${call.name}.`))
        if (outcome.proposedFiles) draft = { ...draft, proposedFiles: outcome.proposedFiles }
        results.push({
            type: 'tool_result',
            tool_use_id: call.id,
            content: outcome.content,
            ...(outcome.isError && { is_error: true }),
        })
    }
    return { results, proposedFiles: draft.proposedFiles }
}
