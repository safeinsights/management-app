import { describe, expect, it, mockSessionWithTestData, renderWithProviders, screen } from '@/tests/unit.helpers'
import { seedPublishedRuleset, stubRulesBucket } from '@/tests/semgrep-rules-s3.helpers'
import { RulesetVersionView } from './ruleset-version-view'

describe('RulesetVersionView', () => {
    it('shows the published version with its files', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesBucket()
        await seedPublishedRuleset()
        renderWithProviders(<RulesetVersionView version="v1" />)

        expect(await screen.findByRole('heading', { name: 'Semgrep rules v1' })).toBeInTheDocument()
        expect(screen.getByText('Published')).toBeInTheDocument()
        expect(screen.getByText('first rules')).toBeInTheDocument()
        expect(screen.getByText('rules/secrets.yaml')).toBeInTheDocument()
    })

    it('reports a version that does not exist', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesBucket()
        renderWithProviders(<RulesetVersionView version="v9" />)

        expect(await screen.findByText('Could not load this version')).toBeInTheDocument()
    })
})
