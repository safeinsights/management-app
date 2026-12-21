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
import { createVersion, VERSIONS_LISTED } from '@/server/semgrep-rulesets/store'
import { RulesetVersions } from './ruleset-versions'

const files = [
    { path: 'rules/secrets.yaml', content: 'rules: []' },
    { path: 'tests/secrets.r', content: '' },
]
const author = { userId: null, name: 'Seed' }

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

    it('says when it shows only the newest versions', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        stubRulesBucket()
        for (let i = 0; i <= VERSIONS_LISTED; i++) {
            await createVersion({ env: 'dev', files, changeNote: `note ${i}`, author, source: null })
        }
        renderWithProviders(<RulesetVersions />)

        expect(
            await screen.findByText(
                `Environment: dev · Published: none · Showing the newest ${VERSIONS_LISTED} of ${VERSIONS_LISTED + 1} versions`,
            ),
        ).toBeInTheDocument()
        expect(screen.queryByRole('link', { name: 'v1' })).not.toBeInTheDocument()
    })

    it('reports a store that is not configured', async () => {
        await mockSessionWithTestData({ isSiAdmin: true })
        renderWithProviders(<RulesetVersions />)

        expect(await screen.findByText('Could not load the Semgrep rules')).toBeInTheDocument()
    })
})
