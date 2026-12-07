import Anthropic from '@anthropic-ai/sdk'
import type { CompanionMessage, CompanionTurn } from '@/lib/semgrep-rulesets/companion'
import { testResponse } from '@/tests/semgrep-rules-s3.helpers'
import { describe, expect, it, vi } from '@/tests/unit.helpers'
import { advanceCompanion, CompanionFailed, MODEL_TIMEOUT_MS } from './agent'
import type { RunTests } from './tools'

const request: CompanionMessage = { role: 'user', content: [{ type: 'text', text: 'Flag calls to system()' }] }

const turn = (overrides: Partial<CompanionTurn> = {}): CompanionTurn => ({
    messages: [request],
    files: [{ path: 'rules/shell.yaml', content: 'rules: []' }],
    scratchFiles: [{ name: 'mine.r', content: 'system("whoami")' }],
    proposedFiles: [{ path: 'tests/shell.r', content: 'system("ls")' }],
    ...overrides,
})

const text = (value: string) => ({ type: 'text', text: value })
const toolUse = (id: string, name: string, input: unknown = {}) => ({ type: 'tool_use', id, name, input })

function makeClient(content: unknown[], stop_reason = 'end_turn') {
    const create = vi.fn().mockResolvedValue({ content, stop_reason })
    return { client: { messages: { create } } as unknown as Anthropic, create }
}

function failingClient(error: unknown) {
    const create = vi.fn().mockRejectedValue(error)
    return { messages: { create } } as unknown as Anthropic
}

const failureOf = (promise: Promise<unknown>) => promise.catch((error: unknown) => error)

describe('advanceCompanion', () => {
    it('asks the model for the next message and ends the request on an answer with no tool call', async () => {
        const { client, create } = makeClient([text('Which language?')])

        const result = await advanceCompanion({ client, model: 'claude-test', runTests: null }, turn())

        expect(result).toEqual({
            message: { role: 'assistant', content: [{ type: 'text', text: 'Which language?' }] },
            proposedFiles: turn().proposedFiles,
            done: true,
        })
        const [body, options] = create.mock.calls[0]
        expect(body.model).toBe('claude-test')
        expect(body.messages).toEqual([request])
        expect(body.tools.map((tool: Anthropic.Messages.Tool) => tool.name)).toEqual([
            'read_file',
            'propose_edit',
            'run_tests',
            'read_semgrep_reference',
        ])
        expect(options.signal).toBeInstanceOf(AbortSignal)
    })

    it('caches up to the end of the chat and lists the files of the draft without sizes', async () => {
        const { client, create } = makeClient([text('ok')])

        await advanceCompanion({ client, runTests: null }, turn())

        const body = create.mock.calls[0][0]
        const [instructions, files] = body.system
        expect(body.cache_control).toEqual({ type: 'ephemeral' })
        expect(instructions.cache_control).toBeUndefined()
        expect(instructions.text).toContain('Semgrep Registry')
        expect(files.cache_control).toBeUndefined()
        expect(files.text.split('\n').slice(2)).toEqual([
            '- rules/shell.yaml',
            '- tests/shell.r, with your pending edit',
            '- scratch/mine.r, read only',
        ])
    })

    it('says that an empty draft has no files', async () => {
        const { client, create } = makeClient([text('ok')])

        await advanceCompanion({ client, runTests: null }, turn({ files: [], scratchFiles: [], proposedFiles: [] }))

        expect(create.mock.calls[0][0].system[1].text).toContain('The draft has no files yet.')
    })

    it('keeps the request open when the model calls tools', async () => {
        const { client } = makeClient([
            text('  '),
            text('I will read the rule.'),
            toolUse('a', 'read_file', { path: 'rules/shell.yaml' }),
            toolUse('b', 'run_tests', 'not an object'),
        ])

        const result = await advanceCompanion({ client, runTests: null }, turn())

        expect(result.done).toBe(false)
        expect(result.message).toEqual({
            role: 'assistant',
            content: [
                { type: 'text', text: 'I will read the rule.' },
                { type: 'tool_use', id: 'a', name: 'read_file', input: { path: 'rules/shell.yaml' } },
                { type: 'tool_use', id: 'b', name: 'run_tests', input: {} },
            ],
        })
    })

    it('answers the tool calls of the last message without a model call', async () => {
        const { client, create } = makeClient([text('unused')])
        const runTests = vi.fn<RunTests>().mockResolvedValue(testResponse())
        const newFile = { path: 'tests/new.r', old_text: '', new_text: 'x' }
        const calls: CompanionMessage = {
            role: 'assistant',
            content: [
                { type: 'tool_use', id: 'a', name: 'propose_edit', input: newFile },
                { type: 'tool_use', id: 'b', name: 'run_tests', input: {} },
            ],
        }

        const result = await advanceCompanion({ client, runTests }, turn({ messages: [request, calls] }))

        expect(create).not.toHaveBeenCalled()
        expect(runTests).toHaveBeenCalledOnce()
        expect(result.done).toBe(false)
        expect(result.message.role).toBe('user')
        expect(result.message.content).toMatchObject([
            { type: 'tool_result', tool_use_id: 'a' },
            { type: 'tool_result', tool_use_id: 'b' },
        ])
        expect(result.proposedFiles).toEqual([...turn().proposedFiles, { path: 'tests/new.r', content: 'x' }])
    })

    it.each([
        ['refusal', 'model-refused'],
        ['max_tokens', 'reply-cut-off'],
        ['model_context_window_exceeded', 'chat-too-long'],
    ])('fails on the stop reason %s', async (stopReason, code) => {
        const { client } = makeClient([text('partial'), toolUse('a', 'run_tests')], stopReason)

        const error = await failureOf(advanceCompanion({ client, runTests: null }, turn()))

        expect(error).toBeInstanceOf(CompanionFailed)
        expect(error).toMatchObject({ code })
    })

    it('fails on a reply with no text and no tool call', async () => {
        const { client } = makeClient([text(' \n'), { type: 'thinking', thinking: 'hm', signature: 's' }])

        const error = await failureOf(advanceCompanion({ client, runTests: null }, turn()))

        expect(error).toMatchObject({ name: 'CompanionFailed', code: 'reply-empty' })
    })

    it('maps a call that hit the model timeout', async () => {
        const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
        const client = failingClient(Object.assign(new Error('Request was aborted.'), { name: 'AbortError' }))

        const error = await failureOf(advanceCompanion({ client, runTests: null }, turn()))

        expect(error).toMatchObject({ name: 'CompanionFailed', code: 'model-timeout' })
        expect(timeout).toHaveBeenCalledWith(MODEL_TIMEOUT_MS)
    })

    it.each([429, 500, 529])('maps the API status %i to an unavailable model', async (status) => {
        const client = failingClient(new Anthropic.APIError(status, undefined, 'busy', new Headers()))

        const error = await failureOf(advanceCompanion({ client, runTests: null }, turn()))

        expect(error).toMatchObject({ name: 'CompanionFailed', code: 'model-unavailable' })
    })

    it('does not hide another API error', async () => {
        const apiError = new Anthropic.APIError(400, undefined, 'bad request', new Headers())

        const error = await failureOf(advanceCompanion({ client: failingClient(apiError), runTests: null }, turn()))

        expect(error).toBe(apiError)
    })
})
