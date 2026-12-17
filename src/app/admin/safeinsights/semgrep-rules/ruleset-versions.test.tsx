import {
    describe,
    expect,
    it,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
    within,
} from '@/tests/unit.helpers'
import { seedPublishedRuleset, stubRulesBucket } from '@/tests/semgrep-rules-s3.helpers'
import { Routes } from '@/lib/routes'
import { RulesetVersions } from './ruleset-versions'

describe('RulesetVersions', () => {
    it('lists each version with its status and a link to it', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesBucket()
        await seedPublishedRuleset()
        renderWithProviders(<RulesetVersions />)

        expect(await screen.findByText('Environment: dev · Published: v1')).toBeInTheDocument()
        const draftRow = screen.getByText('second rules').closest('tr')!
        expect(within(draftRow).getByText('Draft')).toBeInTheDocument()
        expect(within(draftRow).getByRole('link', { name: 'v2' })).toHaveAttribute(
            'href',
            Routes.adminSafeinsightsSemgrepRuleVersion({ version: 'v2' }),
        )
        expect(within(screen.getByText('first rules').closest('tr')!).getByText('Published')).toBeInTheDocument()
    })

    it('reports a store that is not configured', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        renderWithProviders(<RulesetVersions />)

        expect(await screen.findByText('Could not load the Semgrep rules')).toBeInTheDocument()
    })
})
