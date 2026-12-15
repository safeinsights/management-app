'use client'

import { useMemo, type FC } from '@/common'
import type { RulesetDraftFile } from '@/lib/semgrep-rulesets/schemas'
import { Alert, Badge, Stack, Text } from '@mantine/core'
import { DataTable, type DataTableColumn } from 'mantine-datatable'
import { fontWeight } from '@/theme/tokens'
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

function useFixtureResults(result: TestResponse | null, files: RulesetDraftFile[]) {
    return useMemo(() => {
        const rows = fixtureLineResults(result?.tests ?? null, files)
        const failed = rows.filter((row) => row.status !== 'passed').length
        const missingTests = result?.tests?.config_missing_tests ?? []
        const summary =
            failed === 0 ? `All ${rows.length} fixture lines pass` : `${failed} of ${rows.length} fixture lines fail`
        return { rows, summary, missingTests }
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
    const { rows, summary, missingTests } = useFixtureResults(result, files)

    if (!result) return <Text c="dimmed">Run the tests to see the fixture results.</Text>

    return (
        <Stack gap="md">
            <Text fw={fontWeight.semibold}>{summary}</Text>
            <Notice isVisible={Boolean(result.testsError)} title="Fixture test output unavailable">
                The runner could not return the fixture results ({result.testsError}).
            </Notice>
            <Notice isVisible={missingTests.length > 0} title="Rules without fixtures">
                {missingTests.join(', ')}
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
