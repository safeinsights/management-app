'use client'

import { useEffect, useForm, useMemo, type FC } from '@/common'
import { ErrorAlert } from '@/components/errors'
import type { CompanionMessage } from '@/lib/semgrep-rulesets/companion'
import type { RulesetDraftFile } from '@/lib/semgrep-rulesets/schemas'
import type { ScratchFile } from '@/lib/semgrep-rulesets/test-run'
import { fontWeight, semanticColor } from '@/theme/tokens'
import {
    Badge,
    Button,
    Group,
    Loader,
    Paper,
    rem,
    ScrollArea,
    Stack,
    Text,
    Textarea,
    Title,
    Typography,
} from '@mantine/core'
import { useRef } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useRuleCompanion } from './use-rule-companion'

type ChatEntry = { key: string; from: 'you' | 'claude' | 'activity'; text: string }

const TOOL_ACTIVITY: Record<string, (input: Record<string, unknown>) => string> = {
    read_file: ({ path }) => `Read ${String(path)}`,
    propose_edit: ({ path }) => `Proposed an edit to ${String(path)}`,
    run_tests: () => 'Ran the tests',
    read_semgrep_reference: ({ topic }) => `Read the Semgrep reference on ${String(topic)}`,
}

// What the admin reads of the chat: a tool call is one line, and tool results are for Claude only.
export function chatEntries(messages: CompanionMessage[]): ChatEntry[] {
    return messages.flatMap((message, m) => {
        const blocks: CompanionMessage['content'][number][] = message.content
        return blocks.flatMap((block, b): ChatEntry[] => {
            const key = `${m}-${b}`
            if (block.type === 'text')
                return [{ key, from: message.role === 'user' ? 'you' : 'claude', text: block.text }]
            if (block.type !== 'tool_use') return []
            return [{ key, from: 'activity', text: TOOL_ACTIVITY[block.name]?.(block.input) ?? `Used ${block.name}` }]
        })
    })
}

export type DiffRow = { key: number; kind: 'same' | 'added' | 'removed' | 'gap'; text: string }

// Without the last line break, which would show as one more, empty line.
const lines = (content: string) => (content === '' ? [] : content.replace(/\n$/, '').split('\n'))

// The table is built during render, so it has a size limit: past it, two edits far apart in a long
// fixture would freeze the tab and lose the unsaved draft.
export const MAX_DIFF_CELLS = 1_000_000

type ChangedRow = Omit<DiffRow, 'key'>

// A line diff by longest common subsequence.
function commonSubsequenceRows(oldLines: string[], newLines: string[]): ChangedRow[] {
    const common = Array.from({ length: oldLines.length + 1 }, () => new Array<number>(newLines.length + 1).fill(0))
    for (let i = oldLines.length - 1; i >= 0; i--) {
        for (let j = newLines.length - 1; j >= 0; j--) {
            common[i][j] =
                oldLines[i] === newLines[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1])
        }
    }

    const rows: ChangedRow[] = []
    let i = 0
    let j = 0
    while (i < oldLines.length || j < newLines.length) {
        if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
            rows.push({ kind: 'same', text: oldLines[i] })
            i++
            j++
        } else if (j < newLines.length && (i === oldLines.length || common[i][j + 1] > common[i + 1][j])) {
            rows.push({ kind: 'added', text: newLines[j++] })
        } else {
            rows.push({ kind: 'removed', text: oldLines[i++] })
        }
    }
    return rows
}

export function lineDiff(before: string, after: string): DiffRow[] {
    const a = lines(before)
    const b = lines(after)
    let start = 0
    while (start < a.length && start < b.length && a[start] === b[start]) start++
    let end = 0
    while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++
    const oldLines = a.slice(start, a.length - end)
    const newLines = b.slice(start, b.length - end)

    const changed: ChangedRow[] =
        oldLines.length * newLines.length > MAX_DIFF_CELLS
            ? [
                  ...oldLines.map((text) => ({ kind: 'removed' as const, text })),
                  ...newLines.map((text) => ({ kind: 'added' as const, text })),
              ]
            : commonSubsequenceRows(oldLines, newLines)
    const rows: ChangedRow[] = [
        ...a.slice(0, start).map((text) => ({ kind: 'same' as const, text })),
        ...changed,
        ...a.slice(a.length - end).map((text) => ({ kind: 'same' as const, text })),
    ]
    return rows.map((row, key) => ({ ...row, key }))
}

const CONTEXT_LINES = 2

// The changed rows with a few rows around them, and one gap row for each run of rows left out.
function nearChanges(rows: DiffRow[]): DiffRow[] {
    const isNear = rows.map((_, i) =>
        rows.slice(Math.max(0, i - CONTEXT_LINES), i + CONTEXT_LINES + 1).some((row) => row.kind !== 'same'),
    )
    return rows.flatMap((row, i): DiffRow[] => {
        if (isNear[i]) return [row]
        return i === 0 || isNear[i - 1] ? [{ key: row.key, kind: 'gap', text: '' }] : []
    })
}

// The sign says what the colour says, for a reader who does not see the colour.
const DIFF_SIGNS = { same: ' ', added: '+', removed: '-', gap: '⋯' }
const DIFF_BACKGROUNDS = {
    same: undefined,
    added: semanticColor('success.bg.light'),
    removed: semanticColor('error.bg.light'),
    gap: undefined,
}

const DiffLine: FC<{ row: DiffRow }> = ({ row }) => (
    <Text size="xs" ff="monospace" bg={DIFF_BACKGROUNDS[row.kind]} className="pre-wrap">
        {DIFF_SIGNS[row.kind]} {row.text}
    </Text>
)

// The diff is against the editor as it is now, so it shows what Accept would change.
function useProposedDiff(file: RulesetDraftFile, files: RulesetDraftFile[]) {
    const current = files.find((existing) => existing.path === file.path)?.content
    const rows = useMemo(() => nearChanges(lineDiff(current ?? '', file.content)), [current, file.content])
    return { rows, isNew: current === undefined }
}

const ProposedEdit: FC<{
    file: RulesetDraftFile
    files: RulesetDraftFile[]
    acceptError: string | undefined
    isBusy: boolean
    onAccept: (file: RulesetDraftFile) => void
    onReject: (path: string) => void
}> = ({ file, files, acceptError, isBusy, onAccept, onReject }) => {
    const { rows, isNew } = useProposedDiff(file, files)

    return (
        <Paper withBorder p="xs">
            <Stack gap="xs">
                <Group gap="xs">
                    <Text size="sm" fw={fontWeight.semibold}>
                        {file.path}
                    </Text>
                    <Badge color="grey">{isNew ? 'New file' : 'Edit'}</Badge>
                </Group>
                <Stack gap={0} role="group" aria-label={`Changes to ${file.path}`}>
                    {rows.map((row) => (
                        <DiffLine key={row.key} row={row} />
                    ))}
                </Stack>
                <ErrorAlert title="This edit cannot be accepted" error={acceptError} />
                <Group gap="xs">
                    <Button
                        size="xs"
                        disabled={isBusy}
                        aria-label={`Accept the edit to ${file.path}`}
                        onClick={() => onAccept(file)}
                    >
                        Accept
                    </Button>
                    <Button
                        size="xs"
                        variant="outline"
                        disabled={isBusy}
                        aria-label={`Reject the edit to ${file.path}`}
                        onClick={() => onReject(file.path)}
                    >
                        Reject
                    </Button>
                </Group>
            </Stack>
        </Paper>
    )
}

// Hoisted so react-markdown does not rebuild its processor on every render.
const REMARK_PLUGINS = [remarkGfm]

const ChatEntryRow: FC<{ entry: ChatEntry }> = ({ entry }) => {
    if (entry.from === 'activity') {
        return (
            <Text size="xs" c="dimmed">
                {entry.text}
            </Text>
        )
    }
    if (entry.from === 'you') {
        return (
            <Stack gap={0}>
                <Text size="xs" fw={fontWeight.semibold}>
                    You
                </Text>
                <Text size="sm" className="pre-wrap">
                    {entry.text}
                </Text>
            </Stack>
        )
    }

    return (
        <Stack gap={0}>
            <Text size="xs" fw={fontWeight.semibold}>
                Claude
            </Text>
            {/* A reply can repeat text from a test file. So embedded HTML stays escaped (no rehype-raw), and
                images are dropped: the browser would load one with no click, and its URL can carry file text. */}
            <Typography fz="sm">
                <Markdown remarkPlugins={REMARK_PLUGINS} disallowedElements={['img']} unwrapDisallowed>
                    {entry.text}
                </Markdown>
            </Typography>
        </Stack>
    )
}

const WorkingNotice: FC<{ isVisible: boolean }> = ({ isVisible }) => {
    if (!isVisible) return null

    return (
        <Group gap="xs">
            <Loader size="xs" />
            <Text size="sm" c="dimmed">
                Claude is working…
            </Text>
        </Group>
    )
}

// Keeps the newest message in view without moving the page, as scrollIntoView would.
function useScrollToEnd(length: number, isPending: boolean) {
    const viewport = useRef<HTMLDivElement>(null)
    useEffect(() => {
        viewport.current?.scrollTo({ top: viewport.current.scrollHeight })
    }, [length, isPending])
    return viewport
}

const ChatLog: FC<{ messages: CompanionMessage[]; isPending: boolean }> = ({ messages, isPending }) => {
    const entries = useMemo(() => chatEntries(messages), [messages])
    const viewport = useScrollToEnd(entries.length, isPending)

    if (entries.length === 0) return null

    return (
        <ScrollArea.Autosize
            mah={rem(360)}
            type="auto"
            offsetScrollbars="present"
            viewportRef={viewport}
            role="log"
            aria-label="Chat with Claude"
            tabIndex={0}
        >
            <Stack gap="sm">
                {entries.map((entry) => (
                    <ChatEntryRow key={entry.key} entry={entry} />
                ))}
                <WorkingNotice isVisible={isPending} />
            </Stack>
        </ScrollArea.Autosize>
    )
}

const RetryButton: FC<{ isVisible: boolean; onRetry: () => void }> = ({ isVisible, onRetry }) => {
    if (!isVisible) return null

    return (
        <Group>
            <Button size="xs" variant="light" onClick={onRetry}>
                Try again
            </Button>
        </Group>
    )
}

function useRequestForm(onSend: (text: string) => void) {
    const form = useForm({
        initialValues: { request: '' },
        validate: { request: (text) => (text.trim() ? null : 'Say what the rule should do') },
    })
    const onSubmit = form.onSubmit(({ request }) => {
        onSend(request.trim())
        form.reset()
    })
    return { form, onSubmit }
}

const RequestForm: FC<{ isDisabled: boolean; onSend: (text: string) => void }> = ({ isDisabled, onSend }) => {
    const { form, onSubmit } = useRequestForm(onSend)

    return (
        <form onSubmit={onSubmit}>
            <Stack gap="xs">
                <Textarea
                    label="Your request"
                    placeholder="Flag calls to system() in R code"
                    rows={3}
                    disabled={isDisabled}
                    {...form.getInputProps('request')}
                />
                <Group justify="flex-end">
                    <Button type="submit" size="xs" disabled={isDisabled}>
                        Send
                    </Button>
                </Group>
            </Stack>
        </form>
    )
}

export const RuleCompanion: FC<{
    files: RulesetDraftFile[]
    scratchFiles: ScratchFile[]
    onAccept: (file: RulesetDraftFile) => void
}> = ({ files, scratchFiles, onAccept }) => {
    const companion = useRuleCompanion({ files, scratchFiles }, onAccept)

    return (
        <Paper withBorder p="md">
            <Stack gap="sm">
                <Group justify="space-between">
                    <Title order={2} size="h4">
                        Ask Claude
                    </Title>
                    <Button
                        size="xs"
                        variant="subtle"
                        disabled={companion.isPending || companion.messages.length === 0}
                        onClick={companion.newChat}
                    >
                        New chat
                    </Button>
                </Group>
                <Text size="xs" c="dimmed">
                    Claude reads the rules, fixtures and test files on this page and can run the tests. Its edits wait
                    here until you accept or reject them.
                </Text>
                <ChatLog messages={companion.messages} isPending={companion.isPending} />
                {companion.proposedFiles.map((file) => (
                    <ProposedEdit
                        key={file.path}
                        file={file}
                        files={files}
                        acceptError={companion.acceptErrors[file.path]}
                        isBusy={companion.isPending}
                        onAccept={companion.accept}
                        onReject={companion.reject}
                    />
                ))}
                <ErrorAlert title="The chat stopped" error={companion.error} />
                <RetryButton isVisible={companion.isStalled} onRetry={companion.retry} />
                <RequestForm isDisabled={companion.isPending || companion.isStalled} onSend={companion.send} />
            </Stack>
        </Paper>
    )
}
