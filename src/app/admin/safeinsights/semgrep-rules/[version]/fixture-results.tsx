'use client'

import { useMemo, type FC } from '@/common'
import type { RulesetDraftFile } from '@/lib/semgrep-rulesets/schemas'
import { Alert, Badge, List, Stack, Text } from '@mantine/core'
import { DataTable, type DataTableColumn } from 'mantine-datatable'
import { fontWeight } from '@/theme/tokens'
import { evaluateFixtures } from '../../../../../../services/semgrep-runner/gate-checks'
import type { TestResponse } from '../../../../../../services/semgrep-runner/protocol'
import { fixtureLineResults, type FixtureLineResult, type FixtureLineStatus } from './ruleset-diagnostics'

const STATUS_BADGES: Record<FixtureLineStatus, { label: string; color: string }> = {
    passed: { label: 'Pass', color: 'green' },
    missed: { label: 'Missed', color: 'red' },
    unexpected: { label: 'Unexpected finding', color: 'red' },
}

const COLUMNS: DataTableColumn<FixtureLineResult>[] = [
    { accessor: 'testFile', title: 'Fixture' },
    { accessor: 'line', title: 'Line' },
    { accessor: 'ruleId', title: 'Rule' },
    { accessor: 'annotation', title: 'Annotation', render: (row) => (row.annotation ? `${row.annotation}:` : '—') },
    {
        accessor: 'status',
        title: 'Result',
        render: (row) => <Badge color={STATUS_BADGES[row.status].color}>{STATUS_BADGES[row.status].label}</Badge>,
    },
]

const rowId = (row: FixtureLineResult) => `${row.ruleFile}:${row.ruleId}:${row.testFile}:${row.line}`

// The same checks as the publish gate, so the editor cannot show a pass that the gate then refuses. A
// rule that does not load fails the gate's rules check, so it counts here too.
export function fixtureGateFailures(result: TestResponse): string[] {
    const configErrors = (result.tests?.config_with_errors ?? []).map((config) => `${config.filename}: ${config.error}`)
    return [...evaluateFixtures(result.tests, result.testsError).failures, ...configErrors]
}

function useFixtureResults(result: TestResponse | null, files: RulesetDraftFile[]) {
    return useMemo(() => {
        const rows = fixtureLineResults(result?.tests ?? null, files)
        const failures = result ? fixtureGateFailures(result) : []
        const summary =
            failures.length === 0 ? `All ${rows.length} fixture lines pass` : `${failures.length} fixture checks fail`
        return { rows, summary, failures }
    }, [result, files])
}

const Notice: FC<{ isVisible: boolean; title: string; children: React.ReactNode }> = ({
    isVisible,
    title,
    children,
}) => {
    if (!isVisible) return null

    return (
        <Alert color="yellow" title={title}>
            {children}
        </Alert>
    )
}

export const FixtureResults: FC<{ result: TestResponse | null; files: RulesetDraftFile[] }> = ({ result, files }) => {
    const { rows, summary, failures } = useFixtureResults(result, files)

    if (!result) return <Text c="dimmed">Run the tests to see the fixture results.</Text>

    return (
        <Stack gap="md">
            <Text fw={fontWeight.semibold}>{summary}</Text>
            <Notice isVisible={failures.length > 0} title="The publish gate would refuse this ruleset">
                <List size="sm">
                    {failures.map((failure) => (
                        <List.Item key={failure}>{failure}</List.Item>
                    ))}
                </List>
            </Notice>
            <DataTable
                records={rows}
                columns={COLUMNS}
                idAccessor={rowId}
                minHeight={120}
                noRecordsText="No fixture lines were checked."
            />
        </Stack>
    )
}
