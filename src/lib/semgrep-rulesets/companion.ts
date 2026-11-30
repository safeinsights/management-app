import { z } from 'zod'
import { distinctPaths, rulesetFilePathSchema } from '../../../services/semgrep-runner/protocol'
import type { RulesetDraftFile } from './schemas'
import { scratchFileSchema } from './test-run'

// One message is one hop of the chat, so this also bounds how long Claude can work on a request.
export const COMPANION_MAX_MESSAGES = 80

const textBlockSchema = z.object({ type: z.literal('text'), text: z.string().min(1) })

const toolUseBlockSchema = z.object({
    type: z.literal('tool_use'),
    id: z.string().min(1),
    name: z.string().min(1),
    input: z.record(z.string(), z.unknown()),
})
export type CompanionToolUse = z.infer<typeof toolUseBlockSchema>

const toolResultBlockSchema = z.object({
    type: z.literal('tool_result'),
    tool_use_id: z.string().min(1),
    content: z.string().min(1),
    is_error: z.boolean().optional(),
})
export type CompanionToolResult = z.infer<typeof toolResultBlockSchema>

export const companionMessageSchema = z.discriminatedUnion('role', [
    z.object({
        role: z.literal('user'),
        content: z.array(z.discriminatedUnion('type', [textBlockSchema, toolResultBlockSchema])).min(1),
    }),
    z.object({
        role: z.literal('assistant'),
        content: z.array(z.discriminatedUnion('type', [textBlockSchema, toolUseBlockSchema])).min(1),
    }),
])
export type CompanionMessage = z.infer<typeof companionMessageSchema>

export const toolUses = (message: CompanionMessage): CompanionToolUse[] =>
    message.role === 'assistant' ? message.content.filter((block) => block.type === 'tool_use') : []

const toolResultIds = (message: CompanionMessage | undefined) =>
    message?.role === 'user'
        ? message.content.flatMap((block) => (block.type === 'tool_result' ? [block.tool_use_id] : []))
        : []

// The API refuses a chat where a tool call has no result. Only the last message may still wait for its results.
function everyToolCallIsAnswered(messages: CompanionMessage[]): boolean {
    return messages.slice(0, -1).every((message, i) => {
        const answered = toolResultIds(messages[i + 1])
        return toolUses(message).every((call) => answered.includes(call.id))
    })
}

const isWaitingForAnswer = (message: CompanionMessage) => message.role === 'user' || toolUses(message).length > 0

const draftFilesSchema = z
    .array(z.object({ path: rulesetFilePathSchema, content: z.string() }))
    .refine(distinctPaths, 'duplicate or conflicting paths')

export const companionTurnSchema = z.object({
    messages: z
        .array(companionMessageSchema)
        // Aborts, because the refinements below read the first and the last message.
        .min(1, { abort: true })
        .max(COMPANION_MAX_MESSAGES, 'this chat is too long: start a new one')
        .refine((messages) => messages[0].role === 'user', 'the chat starts with a request')
        .refine(everyToolCallIsAnswered, 'a tool call has no result')
        .refine((messages) => isWaitingForAnswer(messages.at(-1)!), 'nothing to answer'),
    // The editor's draft. It can be empty: the first request can be for the first rule.
    files: draftFilesSchema,
    scratchFiles: z.array(scratchFileSchema).max(20),
    // Claude's edits that the admin has not accepted or rejected yet, each as the whole file.
    proposedFiles: draftFilesSchema,
})
export type CompanionTurn = z.infer<typeof companionTurnSchema>

export type CompanionTurnResult = {
    message: CompanionMessage
    proposedFiles: RulesetDraftFile[]
    // False while Claude waits for tool results: append this result and send the turn again.
    done: boolean
}

// The draft as Claude reads and tests it: an undecided proposal stands in for the editor's file.
export function workingCopy(files: RulesetDraftFile[], proposedFiles: RulesetDraftFile[]): RulesetDraftFile[] {
    const proposed = new Map(proposedFiles.map((file) => [file.path, file.content]))
    const inEditor = new Set(files.map((file) => file.path))
    return [
        ...files.map((file) => ({ path: file.path, content: proposed.get(file.path) ?? file.content })),
        ...proposedFiles.filter((file) => !inEditor.has(file.path)),
    ]
}

export const appendCompanionResult = (turn: CompanionTurn, result: CompanionTurnResult): CompanionTurn => ({
    ...turn,
    messages: [...turn.messages, result.message],
    proposedFiles: result.proposedFiles,
})
