// @vitest-environment node
// The Anthropic SDK does not build a client where it sees a browser, and happy-dom looks like one.
import { InvokeCommand } from '@aws-sdk/client-lambda'
import type { CompanionMessage } from '@/lib/semgrep-rulesets/companion'
import { RUNNER_FUNCTION, stubRulesetEnv, stubTestRunner, testResponse } from '@/tests/semgrep-rules-s3.helpers'
import { actionResult, describe, expect, it, mockSessionWithTestData, vi } from '@/tests/unit.helpers'
import { advanceSemgrepRuleCompanionAction } from './semgrep-rule-companion.actions'

const request: CompanionMessage = { role: 'user', content: [{ type: 'text', text: 'Flag calls to system()' }] }
const runTestsCall: CompanionMessage = {
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'call-1', name: 'run_tests', input: {} }],
}

const turn = (messages: CompanionMessage[] = [request]) => ({
    messages,
    files: [
        { path: 'rules/shell.yaml', content: 'rules: []' },
        { path: 'tests/shell.r', content: 'system("ls")' },
    ],
    scratchFiles: [],
    proposedFiles: [],
})

type ClaudeRequest = { url: string; credential: string; body: { messages: unknown[]; tools: { name: string }[] } }

// The Messages API behind the SDK: answers every call with one message, and keeps what was sent.
function stubClaude(content: unknown[] = [{ type: 'text', text: 'Which language?' }], stop_reason = 'end_turn') {
    const requests: ClaudeRequest[] = []
    vi.stubEnv('CLAUDE_API_KEY', 'test-key')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const headers = new Headers(init?.headers)
        requests.push({
            url: String(input instanceof Request ? input.url : input),
            credential: `${headers.get('x-api-key')} ${headers.get('authorization')}`,
            body: JSON.parse(String(init?.body)),
        })
        return Response.json({
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model: 'claude-test',
            content,
            stop_reason,
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 1 },
        })
    })
    return requests
}

describe('advanceSemgrepRuleCompanionAction', () => {
    it('refuses a user who is not an SI admin', async () => {
        await mockSessionWithTestData({ isSiAdmin: false })
        stubRulesetEnv({ env: 'dev' })
        const requests = stubClaude()

        expect(await advanceSemgrepRuleCompanionAction(turn())).toEqual({
            error: { permission_denied: expect.any(String) },
        })
        expect(requests).toEqual([])
    })

    it('sends the chat to the model and returns its message', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesetEnv({ env: 'dev' })
        const requests = stubClaude()

        expect(actionResult(await advanceSemgrepRuleCompanionAction(turn()))).toEqual({
            message: { role: 'assistant', content: [{ type: 'text', text: 'Which language?' }] },
            proposedFiles: [],
            done: true,
        })
        expect(requests).toHaveLength(1)
        expect(requests[0].url).toContain('/v1/messages')
        expect(requests[0].credential).toContain('test-key')
        expect(requests[0].body.messages).toEqual([request])
        expect(requests[0].body.tools.map((tool) => tool.name)).toContain('run_tests')
    })

    it('answers a test run call with the runner, without a model call', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesetEnv({ env: 'dev' })
        const requests = stubClaude()
        const lambda = stubTestRunner(() => testResponse({ outcome: 'NO-FINDINGS' }))

        const result = actionResult(await advanceSemgrepRuleCompanionAction(turn([request, runTestsCall])))

        expect(result.done).toBe(false)
        expect(result.message).toEqual({
            role: 'user',
            content: [
                {
                    type: 'tool_result',
                    tool_use_id: 'call-1',
                    content: expect.stringContaining('Outcome: NO-FINDINGS'),
                },
            ],
        })
        expect(lambda.commandCalls(InvokeCommand)[0].args[0].input.FunctionName).toBe(RUNNER_FUNCTION)
        expect(requests).toEqual([])
    })

    it('tells the model that tests cannot run where no runner is deployed', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesetEnv({ env: 'dev', runner: false })
        stubClaude()

        const result = actionResult(await advanceSemgrepRuleCompanionAction(turn([request, runTestsCall])))

        expect(result.message.content).toEqual([
            {
                type: 'tool_result',
                tool_use_id: 'call-1',
                content: expect.stringContaining('Tests cannot run in this environment'),
                is_error: true,
            },
        ])
    })

    it('reports a model failure by its code', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesetEnv({ env: 'dev' })
        stubClaude([], 'refusal')

        expect(await advanceSemgrepRuleCompanionAction(turn())).toEqual({
            error: { companion: 'could not answer (model-refused)' },
        })
    })

    it('reports an environment with no API key', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesetEnv({ env: 'dev' })
        const requests = stubClaude()
        vi.stubEnv('CLAUDE_API_KEY', '')

        expect(await advanceSemgrepRuleCompanionAction(turn())).toEqual({
            error: { companion: 'is not configured in this environment' },
        })
        expect(requests).toEqual([])
    })

    it('reports a store that is not configured', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })

        expect(await advanceSemgrepRuleCompanionAction(turn())).toEqual({
            error: { semgrepRuleset: 'is not configured in this environment' },
        })
    })

    it('refuses a chat that has nothing to answer', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesetEnv({ env: 'dev' })
        const requests = stubClaude()
        const answered: CompanionMessage = { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }

        expect(await advanceSemgrepRuleCompanionAction(turn([request, answered]))).toHaveProperty('error')
        expect(requests).toEqual([])
    })
})
