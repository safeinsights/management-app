import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { SemgrepRulesetVersionParams } from '@/lib/routes/definitions'
import { RulesetVersionView } from './ruleset-version-view'

export const metadata: Metadata = { title: 'Semgrep rules' }

export default async function SemgrepRulesetVersionPage(props: { params: Promise<{ version: string }> }) {
    const params = SemgrepRulesetVersionParams.safeParse(await props.params)
    if (!params.success) return notFound()

    return <RulesetVersionView version={params.data.version} />
}
