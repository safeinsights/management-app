'use client'

import { useQuery, type FC } from '@/common'
import { ErrorAlert } from '@/components/errors'
import { formatInstant } from '@/lib/dates'
import { Routes } from '@/lib/routes'
import { semgrepRulesetQueryKeys } from '@/schema/semgrep-ruleset'
import { getSemgrepRulesetVersionAction } from '@/server/actions/semgrep-ruleset.actions'
import { Anchor, Group, Loader, Stack, Text, Title } from '@mantine/core'
import Link from 'next/link'
import type { RulesetManifest } from '../../../../../../services/semgrep-runner/protocol'
import { StatusBadge } from '../ruleset-versions'
import { RulesetWorkspace } from './ruleset-workspace'

function useRulesetVersion(version: string) {
    return useQuery({
        queryKey: semgrepRulesetQueryKeys.version(version),
        queryFn: () => getSemgrepRulesetVersionAction({ version }),
        retry: false,
    })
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
            <StatusBadge isPublished={isPublished} />
        </Group>
        <Text size="sm" c="dimmed">
            {manifest.author.name} · {formatInstant(new Date(manifest.createdAt))}
            {sourceText(manifest)}
        </Text>
        <Text size="sm">{manifest.changeNote}</Text>
    </Stack>
)

export const RulesetVersionView: FC<{ version: string }> = ({ version }) => {
    const { data, isLoading, error } = useRulesetVersion(version)

    if (isLoading) return <Loader />
    if (!data) return <ErrorAlert title="Could not load this version" error={error ?? 'Not found'} />

    return (
        <Stack gap="xl">
            <VersionHeader manifest={data.manifest} isPublished={data.isPublished} />
            <RulesetWorkspace key={version} initialFiles={data.files} canRunTests={data.canRunTests} />
        </Stack>
    )
}
