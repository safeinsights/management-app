'use client'

import type { FC } from '@/common'
import { Alert, Badge, Code, Group, List, Spoiler, Stack, Text } from '@mantine/core'
import type { SemgrepOutcome, TestResponse } from '../../../../../../services/semgrep-runner/protocol'

const OUTCOME_COLORS: Record<SemgrepOutcome, string> = {
    'FINDINGS-FOUND': 'orange',
    'NO-FINDINGS': 'green',
    'PARTIALLY-SCANNED': 'yellow',
    'NOTHING-SCANNED': 'gray',
    'DID-NOT-COMPLETE': 'red',
}

function runNotes(result: TestResponse): string[] {
    return [
        result.error ? `The runner stopped: ${result.error}` : null,
        result.findingsOmitted ? `${result.findingsOmitted} findings were left out to fit the response` : null,
        result.errorsOmitted ? `${result.errorsOmitted} errors were left out to fit the response` : null,
        result.logTruncated ? 'The log was shortened to fit the response' : null,
    ].filter((note) => note !== null)
}

// Errors with no file to show them on, such as a rule that failed to load.
const unplacedErrors = (result: TestResponse) =>
    result.errors.filter((error) => !error.path).map((error) => error.message ?? 'Semgrep error')

const NoteList: FC<{ title: string; items: string[] }> = ({ title, items }) => {
    if (items.length === 0) return null

    return (
        <Alert color="yellow" title={title}>
            <List size="sm">
                {items.map((item) => (
                    <List.Item key={item}>{item}</List.Item>
                ))}
            </List>
        </Alert>
    )
}

export const RunSummary: FC<{ result: TestResponse | null }> = ({ result }) => {
    if (!result) return null

    return (
        <Stack gap="sm">
            <Group gap="sm">
                <Badge color={OUTCOME_COLORS[result.outcome]}>{result.outcome}</Badge>
                <Text size="sm">{result.findings.length} findings</Text>
            </Group>
            <NoteList title="Run notes" items={runNotes(result)} />
            <NoteList title="Semgrep errors" items={unplacedErrors(result)} />
            <Spoiler maxHeight={60} showLabel="Show log" hideLabel="Hide log">
                <Code block>{result.log}</Code>
            </Spoiler>
        </Stack>
    )
}
