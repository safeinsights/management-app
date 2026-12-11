import { redirect } from 'next/navigation'
import {
    actionResult,
    beforeEach,
    createTestProposalDraft,
    db,
    describe,
    expect,
    it,
    mockDualRoleSessionWithTestData,
    setTestStudyStatus,
    vi,
} from '@/tests/unit.helpers'
import { Routes } from '@/lib/routes'
import { onSaveDraftStudyAction } from '@/server/actions/study-proposal.actions'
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

    // A stale lab link keeping the lab slug would clear a dual-role user's lab dot on the Data
    // Partner's screen (OTTER-1078).
    it("sends a reviewer to the review screen under the Data Partner's slug", async () => {
        const { labOrg, enclaveOrg } = await mockDualRoleSessionWithTestData()
        const { studyId } = actionResult(
            await onSaveDraftStudyAction({
                orgSlug: enclaveOrg.slug,
                studyInfo: { title: 'Test draft', piName: 'PI', language: 'R' },
                submittingOrgSlug: labOrg.slug,
            }),
        )
        await setTestStudyStatus(studyId, 'APPROVED')

        await expect(renderRoute(labOrg.slug, studyId)).rejects.toThrow('NEXT_REDIRECT')

        expect(mockRedirect).toHaveBeenCalledWith(Routes.studyReview({ orgSlug: enclaveOrg.slug, studyId }))
    })

    // The org guard sends a non-member of the Data Partner to the dashboard, so a lab-only
    // researcher must stay on the lab's slug.
    it('sends a lab-only researcher to the study view under the lab slug', async () => {
        const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'proposal-route-approved' })
        await setTestStudyStatus(studyId, 'APPROVED')

        await expect(renderRoute(lab.slug, studyId)).rejects.toThrow('NEXT_REDIRECT')

        expect(mockRedirect).toHaveBeenCalledWith(Routes.studyView({ orgSlug: lab.slug, studyId }))
    })
})
