import type { Metadata } from 'next'
import { Stack, Title } from '@mantine/core'
import { RulesetVersions } from './ruleset-versions'

export const metadata: Metadata = { title: 'Semgrep rules' }

export default async function SemgrepRulesPage() {
    return (
        <Stack gap="xl">
            <Title order={1}>Semgrep rules</Title>
            <RulesetVersions />
        </Stack>
    )
}
