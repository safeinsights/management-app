import { onTestFinished, vi } from 'vitest'

export type ClaudeRequest = {
    url: string
    credential: string
    body: { messages: { role: string; content: unknown }[]; tools: { name: string }[] }
}

export type ClaudeReply = { content: unknown[]; stop_reason?: string }

/**
 * The Messages API behind the Anthropic SDK: answers the nth call with the nth reply, and every later
 * call with the last one. Keeps what was sent.
 */
export function stubClaude(replies: ClaudeReply[] = [{ content: [{ type: 'text', text: 'Which language?' }] }]) {
    const requests: ClaudeRequest[] = []
    vi.stubEnv('CLAUDE_API_KEY', 'test-key')
    onTestFinished(() => {
        vi.unstubAllEnvs()
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const headers = new Headers(init?.headers)
        const { content, stop_reason = 'end_turn' } = replies[Math.min(requests.length, replies.length - 1)]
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
