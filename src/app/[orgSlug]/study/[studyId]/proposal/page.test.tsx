import { redirect } from 'next/navigation'
import {
    beforeEach,
    createTestProposalDraft,
    db,
    describe,
    expect,
    insertTestStudyJobData,
    it,
    mockDualRoleSessionWithTestData,
    setTestStudyStatus,
    vi,
} from '@/tests/unit.helpers'
import { Routes } from '@/lib/routes'
import { STUDY_TITLE_MAX_CHARACTERS } from '@/schema/study-request'
import StudyProposalRoute from './page'

const mockRedirect = vi.mocked(redirect)

beforeEach(() => {
    mockRedirect.mockImplementation(() => {
        throw new Error('NEXT_REDIRECT')
    })
})

const renderRoute = (orgSlug: string, studyId: string) =>
    StudyProposalRoute({ params: Promise.resolve({ orgSlug, studyId }) })

// ProposalProvider is built for a DRAFT (its kick-out statuses, its submit action); a
// CHANGE-REQUESTED study has its own page and provider, so this redirect keeps them apart
// (OTTER-690).
describe('StudyProposalRoute status routing', () => {
    it('renders the Step 2 editor for a DRAFT', async () => {
        const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'proposal-route-draft' })

        await renderRoute(lab.slug, studyId)

        expect(mockRedirect).not.toHaveBeenCalled()
    })

    it('sends a CHANGE-REQUESTED study to the page built for it', async () => {
        const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'proposal-route-cr' })
        await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')

        await expect(renderRoute(lab.slug, studyId)).rejects.toThrow('NEXT_REDIRECT')

        expect(mockRedirect).toHaveBeenCalledWith(Routes.studyEditAndResubmit({ orgSlug: lab.slug, studyId }))
    })

    // This page has no title field, so a NULL-titled draft can only be fixed on Step 1.
    it('sends a DRAFT with no title back to Step 1', async () => {
        const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'proposal-route-untitled' })
        await db.updateTable('study').set({ title: null }).where('id', '=', studyId).execute()

        await expect(renderRoute(lab.slug, studyId)).rejects.toThrow('NEXT_REDIRECT')

        expect(mockRedirect).toHaveBeenCalledWith(Routes.studyEdit({ orgSlug: lab.slug, studyId }))
    })

    // A draft predating the OTTER-737 cap can hold an over-long title Step 2 cannot shorten, so
    // the submit would be rejected against a field that is not on the page.
    it('sends a DRAFT whose stored title is over the cap back to Step 1', async () => {
        const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'proposal-route-long-title' })
        await db
            .updateTable('study')
            .set({ title: 'x'.repeat(STUDY_TITLE_MAX_CHARACTERS + 10) })
            .where('id', '=', studyId)
            .execute()

        await expect(renderRoute(lab.slug, studyId)).rejects.toThrow('NEXT_REDIRECT')

        expect(mockRedirect).toHaveBeenCalledWith(Routes.studyEdit({ orgSlug: lab.slug, studyId }))
    })

    it('renders the Step 2 editor for a title exactly at the cap', async () => {
        const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'proposal-route-cap-title' })
        await db
            .updateTable('study')
            .set({ title: 'x'.repeat(STUDY_TITLE_MAX_CHARACTERS) })
            .where('id', '=', studyId)
            .execute()

        await renderRoute(lab.slug, studyId)

        expect(mockRedirect).not.toHaveBeenCalled()
    })

    it('sends a submitted study to the review screen', async () => {
        const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'proposal-route-approved' })
        await setTestStudyStatus(studyId, 'APPROVED')

        await expect(renderRoute(lab.slug, studyId)).rejects.toThrow('NEXT_REDIRECT')

        expect(mockRedirect).toHaveBeenCalledWith(Routes.studyReview({ orgSlug: lab.slug, studyId }))
    })

    // The stamp for leaving lands after the submit, so on the Data Partner's slug it would clear that
    // side's dot for the study just submitted (OTTER-1078).
    it("moves a dual-role user's DRAFT to the lab's slug", async () => {
        const { user, labOrg, enclaveOrg } = await mockDualRoleSessionWithTestData()
        const { study } = await insertTestStudyJobData({
            org: enclaveOrg,
            submittedByOrg: labOrg,
            researcherId: user.id,
            studyStatus: 'DRAFT',
        })

        await expect(renderRoute(enclaveOrg.slug, study.id)).rejects.toThrow('NEXT_REDIRECT')

        expect(mockRedirect).toHaveBeenCalledWith(Routes.studyProposal({ orgSlug: labOrg.slug, studyId: study.id }))
    })
})
