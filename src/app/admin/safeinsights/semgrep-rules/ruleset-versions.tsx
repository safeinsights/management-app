'use client'

import { useQuery, type FC } from '@/common'
import { ErrorAlert } from '@/components/errors'
import { formatInstant } from '@/lib/dates'
import { Routes } from '@/lib/routes'
import type { ActionSuccessType } from '@/lib/types'
import { semgrepRulesetQueryKeys } from '@/schema/semgrep-ruleset'
import { listSemgrepRulesetVersionsAction } from '@/server/actions/semgrep-ruleset.actions'
import { Anchor, Badge, Stack, Text } from '@mantine/core'
import { DataTable, type DataTableColumn } from 'mantine-datatable'
import Link from 'next/link'
import type { RulesetManifest } from '../../../../../services/semgrep-runner/protocol'

type VersionList = ActionSuccessType<typeof listSemgrepRulesetVersionsAction>

const NO_VERSIONS: RulesetManifest[] = []

export const StatusBadge: FC<{ isPublished: boolean }> = ({ isPublished }) => {
    if (!isPublished) return <Badge color="grey">Draft</Badge>
    return <Badge color="green">Published</Badge>
}

const columnsFor = (publishedVersion: string | null): DataTableColumn<RulesetManifest>[] => [
    {
        accessor: 'version',
        title: 'Version',
        render: ({ version }) => (
            <Anchor component={Link} href={Routes.adminSafeinsightsSemgrepRuleVersion({ version })}>
                {version}
            </Anchor>
        ),
    },
    {
        accessor: 'status',
        title: 'Status',
        render: ({ version }) => <StatusBadge isPublished={version === publishedVersion} />,
    },
    { accessor: 'author.name', title: 'Author' },
    { accessor: 'createdAt', title: 'Created', render: ({ createdAt }) => formatInstant(new Date(createdAt)) },
    { accessor: 'changeNote', title: 'Change note' },
]

const shownText = (data: VersionList) =>
    data.totalVersions > data.versions.length
        ? ` · Showing the newest ${data.versions.length} of ${data.totalVersions} versions`
        : ''

const environmentText = (data: VersionList) =>
    `Environment: ${data.env} · Published: ${data.published?.version ?? 'none'}${shownText(data)}`

export function useRulesetVersions() {
    return useQuery({
        queryKey: semgrepRulesetQueryKeys.versions(),
        queryFn: listSemgrepRulesetVersionsAction,
        retry: false,
    })
}

export const RulesetVersions: FC = () => {
    const { data, isLoading, error } = useRulesetVersions()

    if (error) return <ErrorAlert title="Could not load the Semgrep rules" error={error} />

    return (
        <Stack gap="md">
            <Text size="sm" c="dimmed">
                {data ? environmentText(data) : undefined}
            </Text>
            <DataTable
                records={data?.versions ?? NO_VERSIONS}
                columns={columnsFor(data?.published?.version ?? null)}
                idAccessor="version"
                fetching={isLoading}
                minHeight={160}
                noRecordsText="No versions yet."
            />
        </Stack>
    )
}
