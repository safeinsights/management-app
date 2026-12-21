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

const partnersSelect = () => screen.findByTestId('fusion-partners-select')
const choosePartner = async (name: string) => {
    await userEvent.click(await partnersSelect())
    await userEvent.click(await screen.findByRole('option', { name }))
}

describe('FusionField', () => {
    it('is not shown to a lab that is not enabled for fusion', async () => {
        const { lab } = await setup({ isLabEnabled: false })
        renderStep(lab.slug)

        await screen.findByTestId('org-select')
        // The eligibility query has answered by the time the Data Partner list is enabled.
        await waitFor(() => expect(screen.getByTestId('org-select')).toBeEnabled())
        expect(screen.queryByRole('checkbox', { name: /^Fusion study/ })).toBeNull()
        expect(screen.queryByTestId('fusion-partners-select')).toBeNull()
    })

    it('replaces the single Data Partner with one list of the enabled Data Partners', async () => {
        const { lab, first, second, plain } = await setup({ isLabEnabled: true })
        renderStep(lab.slug)

        expect(screen.queryByTestId('fusion-partners-select')).toBeNull()
        await userEvent.click(await fusionCheckbox())
        expect(screen.queryByTestId('org-select')).toBeNull()
        await userEvent.click(await partnersSelect())

        expect(await screen.findByRole('option', { name: first.name })).toBeDefined()
        expect(screen.getByRole('option', { name: second.name })).toBeDefined()
        expect(screen.queryByRole('option', { name: plain.name })).toBeNull()
    })

    it('asks which Data Partner runs the analysis once two are chosen', async () => {
        const { lab, first, second, plain } = await setup({ isLabEnabled: true })
        renderStep(lab.slug)

        await userEvent.click(await fusionCheckbox())
        await choosePartner(second.name)
        expect(screen.queryByTestId('org-select')).toBeNull()
        await choosePartner(first.name)

        // The first one chosen runs the analysis until the researcher says otherwise.
        const analysis = await screen.findByTestId('org-select')
        expect(analysis).toHaveValue(second.name)
        await userEvent.click(analysis)
        expect(await screen.findByRole('option', { name: first.name })).toBeDefined()
        expect(screen.queryByRole('option', { name: plain.name })).toBeNull()
    })

    it('keeps every chosen Data Partner when the analysis moves to another one', async () => {
        const { lab, first, second } = await setup({ isLabEnabled: true })
        renderStep(lab.slug)

        await userEvent.click(await fusionCheckbox())
        await choosePartner(second.name)
        await choosePartner(first.name)
        await userEvent.keyboard('{Escape}')

        await userEvent.click(await screen.findByTestId('org-select'))
        await userEvent.click(await screen.findByRole('option', { name: first.name }))

        await waitFor(() => expect(screen.getByTestId('org-select')).toHaveValue(first.name))
        // Both are still pills in the Data Partners list.
        const pills = (await partnersSelect()).closest('.mantine-MultiSelect-root')?.textContent ?? ''
        expect(pills).toContain(first.name)
        expect(pills).toContain(second.name)
    })

    it('asks for two or more Data Partners before continuing', async () => {
        const { lab, first } = await setup({ isLabEnabled: true })
        renderStep(lab.slug)

        await userEvent.click(await fusionCheckbox())
        await choosePartner(first.name)
        await userEvent.keyboard('{Escape}')
        await userEvent.click(screen.getByRole('button', { name: 'Save & continue' }))

        expect(await screen.findByText(FUSION_SOURCES_REQUIRED_ERROR)).toBeDefined()
    })

    it('shows every Data Partner of a saved fusion study as one line of text', async () => {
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

        expect(await screen.findByText(`${first.name}, ${second.name}`)).toBeDefined()
        expect(screen.getByText('Runs the analysis')).toBeDefined()
        expect(screen.queryByRole('checkbox', { name: /^Fusion study/ })).toBeNull()
    })
})
