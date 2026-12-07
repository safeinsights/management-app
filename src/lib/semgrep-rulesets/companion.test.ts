import { describe, expect, it } from '@/tests/unit.helpers'
import {
    appendCompanionResult,
    COMPANION_MAX_MESSAGES,
    companionTurnSchema,
    workingCopy,
    type CompanionMessage,
} from './companion'

const ask = (text = 'Flag calls to system()'): CompanionMessage => ({ role: 'user', content: [{ type: 'text', text }] })
const say = (text = 'Done.'): CompanionMessage => ({ role: 'assistant', content: [{ type: 'text', text }] })
const callTool = (id: string): CompanionMessage => ({
    role: 'assistant',
    content: [{ type: 'tool_use', id, name: 'run_tests', input: {} }],
})
const answerTool = (id: string): CompanionMessage => ({
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: id, content: 'Outcome: NO-FINDINGS' }],
})

const turn = (messages: CompanionMessage[], overrides: Record<string, unknown> = {}) => ({
    messages,
    files: [{ path: 'rules/shell.yaml', content: 'rules: []' }],
    scratchFiles: [],
    proposedFiles: [],
    ...overrides,
})

const problems = (input: unknown) => {
    const parsed = companionTurnSchema.safeParse(input)
    return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)
}

describe('companionTurnSchema', () => {
    it('accepts a first request on an empty draft', () => {
        expect(problems(turn([ask()], { files: [] }))).toEqual([])
    })

    it('accepts a chat that waits for tool results', () => {
        expect(problems(turn([ask(), callTool('a'), answerTool('a'), callTool('b')]))).toEqual([])
    })

    it('rejects a chat with no message', () => {
        expect(problems(turn([]))).toHaveLength(1)
    })

    it('rejects a chat that does not start with a request', () => {
        expect(problems(turn([say(), ask()]))).toContain('the chat starts with a request')
    })

    it('rejects a tool call that the next message does not answer', () => {
        expect(problems(turn([ask(), callTool('a'), ask('never mind')]))).toContain('a tool call has no result')
        expect(problems(turn([ask(), callTool('a'), answerTool('other')]))).toContain('a tool call has no result')
    })

    it('rejects a chat that ends with a finished answer', () => {
        expect(problems(turn([ask(), say()]))).toContain('nothing to answer')
    })

    it('rejects a chat past the message cap', () => {
        const messages = Array.from({ length: COMPANION_MAX_MESSAGES + 1 }, (_, i) => (i % 2 ? say() : ask()))

        expect(problems(turn(messages))).toContain('this chat is too long: start a new one')
        expect(problems(turn(messages.slice(0, COMPANION_MAX_MESSAGES - 1)))).toEqual([])
    })

    it('rejects files that are not ruleset files or that share a path', () => {
        const rule = { path: 'rules/shell.yaml', content: 'rules: []' }

        expect(problems(turn([ask()], { files: [rule, rule] }))).toContain('duplicate or conflicting paths')
        expect(problems(turn([ask()], { proposedFiles: [{ path: 'scratch/mine.r', content: '' }] }))).toContain(
            'not a ruleset file path',
        )
    })

    it('rejects two scratch files with one name', () => {
        const scratch = { name: 'mine.r', content: '' }

        expect(problems(turn([ask()], { scratchFiles: [scratch, scratch] }))).toContain('duplicate test file names')
    })
})

describe('workingCopy', () => {
    it('puts a pending edit in place of the file in the editor and adds new files at the end', () => {
        const files = [
            { path: 'rules/shell.yaml', content: 'in editor' },
            { path: 'tests/shell.r', content: 'fixture' },
        ]
        const proposedFiles = [
            { path: 'tests/new.r', content: 'new' },
            { path: 'rules/shell.yaml', content: 'proposed' },
        ]

        expect(workingCopy(files, proposedFiles)).toEqual([
            { path: 'rules/shell.yaml', content: 'proposed' },
            { path: 'tests/shell.r', content: 'fixture' },
            { path: 'tests/new.r', content: 'new' },
        ])
    })

    it('keeps a pending edit that empties a file', () => {
        const files = [{ path: 'tests/shell.r', content: 'fixture' }]

        expect(workingCopy(files, [{ path: 'tests/shell.r', content: '' }])).toEqual([
            { path: 'tests/shell.r', content: '' },
        ])
    })
})

describe('appendCompanionResult', () => {
    it('adds the message and takes the pending edits of the result', () => {
        const before = companionTurnSchema.parse(turn([ask(), callTool('a')]))
        const proposedFiles = [{ path: 'tests/shell.r', content: 'system("ls")' }]

        const after = appendCompanionResult(before, { message: answerTool('a'), proposedFiles, done: false })

        expect(after.messages).toEqual([...before.messages, answerTool('a')])
        expect(after.proposedFiles).toEqual(proposedFiles)
        expect(after.files).toEqual(before.files)
        expect(problems(after)).toEqual([])
    })
})
