import {
    db,
    describe,
    expect,
    faker,
    insertTestCodeEnv,
    insertTestOrg,
    it,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
    userEvent,
    vi,
    waitFor,
} from '@/tests/unit.helpers'
import { StudyRequestProvider, type DraftStudyData } from '@/contexts/study-request'
import { FUSION_SOURCES_REQUIRED_ERROR } from '@/schema/study-request'
import { setOrgFusionEnabled } from '@/server/db/fusion-flags'
import { StudyProposal } from '../proposal'

// focusFirstInvalid scrolls before it focuses, and the test DOM has no layout to scroll.
Element.prototype.scrollIntoView = vi.fn()

const insertPartner = async (name: string, { fusion }: { fusion: boolean }) => {
    const org = await insertTestOrg({ type: 'enclave', slug: faker.string.alpha(10).toLowerCase(), name })
    await insertTestCodeEnv({ orgId: org.id, language: 'R' })
    if (fusion) await setOrgFusionEnabled(db, { orgId: org.id, enabled: true })
    return org
}

const setup = async ({ isLabEnabled }: { isLabEnabled: boolean }) => {
    const suffix = faker.string.alpha(6)
    const partners = {
        first: await insertPartner(`Fusion Partner One ${suffix}`, { fusion: true }),
        second: await insertPartner(`Fusion Partner Two ${suffix}`, { fusion: true }),
        plain: await insertPartner(`Plain Partner ${suffix}`, { fusion: false }),
    }
    const { org: lab } = await mockSessionWithTestData({ orgType: 'lab' })
    if (isLabEnabled) await setOrgFusionEnabled(db, { orgId: lab.id, enabled: true })
    return { lab, ...partners }
}

const renderStep = (labSlug: string, draftData?: DraftStudyData) =>
    renderWithProviders(
        <StudyRequestProvider submittingOrgSlug={labSlug}>
            <StudyProposal studyId={draftData?.id} draftData={draftData} />
        </StudyRequestProvider>,
    )

const fusionCheckbox = () => screen.findByRole('checkbox', { name: /^Fusion study/ })

describe('FusionField', () => {
    it('is not shown to a lab that is not enabled for fusion', async () => {
        const { lab } = await setup({ isLabEnabled: false })
        renderStep(lab.slug)

        await screen.findByTestId('org-select')
        // The eligibility query has answered by the time the Data Partner list is enabled.
        await waitFor(() => expect(screen.getByTestId('org-select')).toBeEnabled())
        expect(screen.queryByRole('checkbox', { name: /^Fusion study/ })).toBeNull()
        expect(screen.queryByTestId('fusion-sources-select')).toBeNull()
    })

    it('offers the other enabled Data Partners once the box is checked', async () => {
        const { lab, first, second, plain } = await setup({ isLabEnabled: true })
        renderStep(lab.slug)

        expect(screen.queryByTestId('fusion-sources-select')).toBeNull()
        await userEvent.click(await fusionCheckbox())
        await userEvent.click(await screen.findByTestId('fusion-sources-select'))

        expect(await screen.findByRole('option', { name: first.name })).toBeDefined()
        expect(screen.getByRole('option', { name: second.name })).toBeDefined()
        expect(screen.queryByRole('option', { name: plain.name })).toBeNull()
    })

    it('asks for at least one more Data Partner before continuing', async () => {
        const { lab } = await setup({ isLabEnabled: true })
        renderStep(lab.slug)

        await userEvent.click(await fusionCheckbox())
        await userEvent.click(screen.getByRole('button', { name: 'Save & continue' }))

        expect(await screen.findByText(FUSION_SOURCES_REQUIRED_ERROR)).toBeDefined()
    })

    it('shows the other Data Partners of a saved fusion study as text', async () => {
        const { lab, first, second } = await setup({ isLabEnabled: true })
        renderStep(lab.slug, {
            id: faker.string.uuid(),
            orgSlug: first.slug,
            orgName: first.name,
            language: 'R',
            status: 'PENDING-REVIEW',
            title: 'A saved fusion study',
            fusionSourceNames: [second.name],
        })

        expect(await screen.findByText(second.name)).toBeDefined()
        expect(screen.queryByRole('checkbox', { name: /^Fusion study/ })).toBeNull()
    })
})
