import Anthropic from '@anthropic-ai/sdk'
import {
    toolUses,
    type CompanionMessage,
    type CompanionTurn,
    type CompanionTurnResult,
} from '@/lib/semgrep-rulesets/companion'
import { env } from '@/server/config'
import { COMPANION_SYSTEM_PROMPT, describeDraft } from './prompts'
import { COMPANION_TOOLS, runCompanionTools, type RunTests } from './tools'

const DEFAULT_MODEL = env.ANTHROPIC_MODEL ?? 'claude-haiku-4-5'

// A model call answers a server action, and the app Lambda times out after 30 s.
export const MODEL_TIMEOUT_MS = 25_000
// About what the model can write inside that time. The prompt asks for small edits.
const MAX_TOKENS = 4096

export type CompanionFailure =
    | 'model-timeout'
    | 'model-unavailable'
    | 'model-refused'
    | 'reply-cut-off'
    | 'reply-empty'
    | 'chat-too-long'

export class CompanionFailed extends Error {
    name = 'CompanionFailed'
    readonly code: CompanionFailure

    constructor(code: CompanionFailure, options?: { cause?: unknown }) {
        super(code, options)
        this.code = code
    }
}

export type CompanionDeps = {
    client: Anthropic
    model?: string
    // Null where no Semgrep runner is deployed.
    runTests: RunTests | null
}

const STOP_FAILURES: Partial<Record<NonNullable<Anthropic.Messages.Message['stop_reason']>, CompanionFailure>> = {
    refusal: 'model-refused',
    max_tokens: 'reply-cut-off',
    model_context_window_exceeded: 'chat-too-long',
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)

type AssistantBlock = Extract<CompanionMessage, { role: 'assistant' }>['content'][number]

function assistantMessage(response: Anthropic.Messages.Message): CompanionMessage {
    const failure = response.stop_reason && STOP_FAILURES[response.stop_reason]
    if (failure) throw new CompanionFailed(failure)

    const content = response.content.flatMap((block): AssistantBlock[] => {
        if (block.type === 'text' && block.text.trim()) return [{ type: 'text', text: block.text }]
        if (block.type === 'tool_use') {
            const input = isRecord(block.input) ? block.input : {}
            return [{ type: 'tool_use', id: block.id, name: block.name, input }]
        }
        return []
    })
    if (!content.length) throw new CompanionFailed('reply-empty')
    return { role: 'assistant', content }
}

const isOverloaded = (error: unknown) =>
    error instanceof Anthropic.APIError && (error.status === 429 || (error.status ?? 0) >= 500)

async function askClaude({ client, model }: CompanionDeps, turn: CompanionTurn): Promise<CompanionTurnResult> {
    const signal = AbortSignal.timeout(MODEL_TIMEOUT_MS)
    let response
    try {
        response = await client.messages.create(
            {
                model: model ?? DEFAULT_MODEL,
                max_tokens: MAX_TOKENS,
                // Marks the last message: each hop resends the whole chat, and the prompt and tools
                // alone are too short for the model to cache.
                cache_control: { type: 'ephemeral' },
                system: [
                    { type: 'text', text: COMPANION_SYSTEM_PROMPT },
                    { type: 'text', text: describeDraft(turn) },
                ],
                tools: COMPANION_TOOLS,
                messages: turn.messages,
            },
            { signal },
        )
    } catch (error) {
        if (signal.aborted) throw new CompanionFailed('model-timeout', { cause: error })
        if (isOverloaded(error)) throw new CompanionFailed('model-unavailable', { cause: error })
        throw error
    }
    const message = assistantMessage(response)
    return { message, proposedFiles: turn.proposedFiles, done: toolUses(message).length === 0 }
}

/**
 * One hop of the chat, so that each request ends inside the Lambda timeout: when the last message
 * holds tool calls, their results; otherwise the model's next message. The browser keeps the chat and
 * calls again while `done` is false.
 */
export async function advanceCompanion(deps: CompanionDeps, turn: CompanionTurn): Promise<CompanionTurnResult> {
    const calls = toolUses(turn.messages.at(-1)!)
    if (!calls.length) return askClaude(deps, turn)

    const { results, proposedFiles } = await runCompanionTools(calls, turn, deps.runTests)
    return { message: { role: 'user', content: results }, proposedFiles, done: false }
}
