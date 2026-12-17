'use client'

import { useQuery, type FC } from '@/common'
import { ErrorAlert } from '@/components/errors'
import { formatInstant } from '@/lib/dates'
import { Routes } from '@/lib/routes'
import { semgrepRulesetQueryKeys } from '@/schema/semgrep-ruleset'
import {
    getSemgrepRulesetVersionAction,
    listSemgrepRulesetVersionsAction,
} from '@/server/actions/semgrep-ruleset.actions'
import { Anchor, Badge, Group, Loader, Stack, Text, Title } from '@mantine/core'
import Link from 'next/link'
import type { RulesetManifest } from '../../../../../../services/semgrep-runner/protocol'
import { RulesetWorkspace } from './ruleset-workspace'

function useRulesetVersion(version: string) {
    const versionQuery = useQuery({
        queryKey: semgrepRulesetQueryKeys.version(version),
        queryFn: () => getSemgrepRulesetVersionAction({ version }),
        retry: false,
    })
    const listQuery = useQuery({
        queryKey: semgrepRulesetQueryKeys.versions(),
        queryFn: listSemgrepRulesetVersionsAction,
        retry: false,
    })
    return {
        data: versionQuery.data,
        isLoading: versionQuery.isLoading || listQuery.isLoading,
        error: versionQuery.error ?? listQuery.error,
        isPublished: listQuery.data?.published?.version === version,
        canRunTests: listQuery.data?.canRunTests ?? false,
    }
}

const sourceText = (manifest: RulesetManifest) =>
    manifest.source ? ` · promoted from ${manifest.source.env} ${manifest.source.version}` : ''

const VersionHeader: FC<{ manifest: RulesetManifest; isPublished: boolean }> = ({ manifest, isPublished }) => (
    <Stack gap="xxs">
        <Anchor component={Link} href={Routes.adminSafeinsightsSemgrepRules} size="sm">
            All versions
        </Anchor>
        <Group gap="sm">
            <Title order={1}>Semgrep rules {manifest.version}</Title>
            <Badge color={isPublished ? 'green' : 'grey'}>{isPublished ? 'Published' : 'Draft'}</Badge>
        </Group>
        <Text size="sm" c="dimmed">
            {manifest.author.name} · {formatInstant(new Date(manifest.createdAt))}
            {sourceText(manifest)}
        </Text>
        <Text size="sm">{manifest.changeNote}</Text>
    </Stack>
)

export const RulesetVersionView: FC<{ version: string }> = ({ version }) => {
    const { data, isLoading, error, isPublished, canRunTests } = useRulesetVersion(version)

    if (isLoading) return <Loader />
    if (!data) return <ErrorAlert title="Could not load this version" error={error ?? 'Not found'} />

    return (
        <Stack gap="xl">
            <VersionHeader manifest={data.manifest} isPublished={isPublished} />
            <RulesetWorkspace key={version} initialFiles={data.files} canRunTests={canRunTests} />
        </Stack>
    )
}
