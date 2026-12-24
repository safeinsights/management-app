// OTTER-556: a late CODE-SCANNED webhook can land as statusChanges[0], so reading the topmost row
// would wrongly turn away a resubmittable study. The page gates on canResearcherResubmitCode instead.
import { afterEach, describe, it, expect, vi } from 'vitest'
import { redirect } from 'next/navigation'
import { db } from '@/database'
import type { StudyJobStatus } from '@/database/types'
import {
    cleanupWorkspaceDirs,
    createWorkspaceDir,
    insertTestJob,
    insertTestJobStatus,
    insertTestStudyJobData,
    mockDataPartnerSessionWithLabStudy,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
    userEvent,
    within,
} from '@/tests/unit.helpers'
import { Routes } from '@/lib/routes'
import { insertTestFusionStudy } from '@/tests/fusion.helpers'
import StudyView from '../view/page'
import ResubmitStudyCodePage from './page'

const insertStatus = (studyJobId: string, status: StudyJobStatus) => insertTestJobStatus(studyJobId, status)

describe('ResubmitStudyCodePage', () => {
    it('renders when CODE-CHANGES-REQUESTED is present even if a later CODE-SCANNED row sorts first', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study, job } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'CHANGE-REQUESTED',
            jobStatus: 'CODE-SUBMITTED',
        })

        // The decision, then a late CODE-SCANNED webhook that lands as statusChanges[0].
        await insertStatus(job.id, 'CODE-CHANGES-REQUESTED')
        await insertStatus(job.id, 'CODE-SCANNED')

        const page = await ResubmitStudyCodePage({
            params: Promise.resolve({ orgSlug: org.slug, studyId: study.id }),
        })

        expect(page).toBeDefined()
    })

    it('renders the STEP 3 "Edit code" section header without the study title', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study, job } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'CHANGE-REQUESTED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await insertStatus(job.id, 'CODE-CHANGES-REQUESTED')

        const page = await ResubmitStudyCodePage({
            params: Promise.resolve({ orgSlug: org.slug, studyId: study.id }),
        })

        renderWithProviders(page!)
        const header = screen.getByTestId('proposal-section-header')
        expect(header).toHaveTextContent('Step 3')
        expect(header).toHaveTextContent('Edit code')
        expect(header).not.toHaveTextContent(study.title!)
    })

    it('renders the Files section with the secondary text unique to this page', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study, job } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'CHANGE-REQUESTED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await insertStatus(job.id, 'CODE-CHANGES-REQUESTED')

        const page = await ResubmitStudyCodePage({
            params: Promise.resolve({ orgSlug: org.slug, studyId: study.id }),
        })

        renderWithProviders(page!)
        // Nested in the step header's card rather than a card of its own, per the design.
        const section = within(screen.getByTestId('proposal-section-header')).getByTestId('your-files-section')
        expect(within(section).getByRole('heading', { name: 'Files' })).toBeInTheDocument()
        expect(section).toHaveTextContent(
            'View and manage your code files. You can update files, delete them, or upload new ones.',
        )
        expect(within(section).queryByTestId('your-files-divider')).not.toBeInTheDocument()
    })

    it('offers View outputs when Edit code reopens the round from the outputs step', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study, job } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            jobStatus: 'CODE-SUBMITTED',
        })
        await insertStatus(job.id, 'CODE-APPROVED')
        await insertStatus(job.id, 'RUN-COMPLETE')
        await insertStatus(job.id, 'FILES-REJECTED')

        const page = await ResubmitStudyCodePage({
            params: Promise.resolve({ orgSlug: org.slug, studyId: study.id }),
        })

        renderWithProviders(page!)
        expect(screen.getByRole('button', { name: 'View outputs' })).toBeInTheDocument()
    })

    it('hides View outputs when Edit code follows a code revision request', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study, job } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'CHANGE-REQUESTED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await insertStatus(job.id, 'CODE-CHANGES-REQUESTED')

        const page = await ResubmitStudyCodePage({
            params: Promise.resolve({ orgSlug: org.slug, studyId: study.id }),
        })

        renderWithProviders(page!)
        expect(screen.getByRole('button', { name: 'Resubmit code for review' })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'View outputs' })).not.toBeInTheDocument()
    })

    it('hides View outputs when a newer round asks for code changes after an outputs decision', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study, job } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            jobStatus: 'CODE-SUBMITTED',
        })
        const second = await insertTestJob(study.id)
        await insertStatus(second.id, 'CODE-SUBMITTED')

        // The projection reads the round with the highest id. Two inserts can share a v7
        // millisecond, so order the rounds by id instead of by insertion.
        const [olderRound, newerRound] = [job.id, second.id].sort()
        await insertStatus(olderRound, 'CODE-APPROVED')
        await insertStatus(olderRound, 'RUN-COMPLETE')
        await insertStatus(olderRound, 'FILES-REJECTED')
        await insertStatus(newerRound, 'CODE-CHANGES-REQUESTED')

        const page = await ResubmitStudyCodePage({
            params: Promise.resolve({ orgSlug: org.slug, studyId: study.id }),
        })

        renderWithProviders(page!)
        expect(screen.getByRole('button', { name: 'Resubmit code for review' })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'View outputs' })).not.toBeInTheDocument()
    })

    it('sends the researcher to the study page when no resubmittable status exists in the job history', async () => {
        vi.mocked(redirect).mockImplementation(() => {
            throw new Error('NEXT_REDIRECT')
        })
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study, job } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            jobStatus: 'CODE-SUBMITTED',
        })
        await insertStatus(job.id, 'CODE-SCANNED')

        await expect(
            ResubmitStudyCodePage({ params: Promise.resolve({ orgSlug: org.slug, studyId: study.id }) }),
        ).rejects.toThrow('NEXT_REDIRECT')
        expect(redirect).toHaveBeenCalledWith(Routes.studyView({ orgSlug: org.slug, studyId: study.id }))
    })
})

// OTTER-768: `view Study` lets a Data Partner member read the study, but this is a Research Lab page.
describe('/resubmit for a Data Partner member (OTTER-768)', () => {
    it('sends the member to the review page', async () => {
        vi.mocked(redirect).mockImplementation(() => {
            throw new Error('NEXT_REDIRECT')
        })
        const { enclave, study } = await mockDataPartnerSessionWithLabStudy({ studyStatus: 'APPROVED' })

        await expect(
            ResubmitStudyCodePage({ params: Promise.resolve({ orgSlug: enclave.slug, studyId: study.id }) }),
        ).rejects.toThrow('NEXT_REDIRECT')
        expect(redirect).toHaveBeenCalledWith(Routes.studyReview({ orgSlug: enclave.slug, studyId: study.id }))
    })
})

describe('/resubmit for a fusion study', () => {
    const workspaceRoots: string[] = []
    afterEach(() => cleanupWorkspaceDirs(workspaceRoots))

    const setup = async (destinationStatus: StudyJobStatus) => {
        workspaceRoots.push(await createWorkspaceDir('resubmit-page'))
        const fusion = await insertTestFusionStudy()
        for (const side of [fusion.source, fusion.destination]) await insertStatus(side.jobId, 'CODE-SUBMITTED')
        await insertStatus(fusion.source.jobId, 'CODE-CHANGES-REQUESTED')
        await insertStatus(fusion.destination.jobId, destinationStatus)
        const lab = await db
            .selectFrom('study')
            .innerJoin('org', 'org.id', 'study.submittedByOrgId')
            .select('org.slug')
            .where('study.id', '=', fusion.studyId)
            .executeTakeFirstOrThrow()
        await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
        return { ...fusion, params: Promise.resolve({ orgSlug: lab.slug, studyId: fusion.studyId }) }
    }

    it('asks only for the code of the source that wants changes', async () => {
        const { params, source, destination } = await setup('CODE-APPROVED')
        // Without a shared note draft to wait for, so the button can be pressed.
        renderWithProviders(await ResubmitStudyCodePage({ params }), { singleUserEditing: true })

        expect(await screen.findByRole('tab', { name: source.org.name })).toBeInTheDocument()
        expect(screen.queryByTestId('your-files-section')).not.toBeInTheDocument()
        const note = screen.getByTestId('resubmission-note-section')
        expect(note).toHaveTextContent(`feedback from ${source.org.name},`)
        expect(note).not.toHaveTextContent(destination.org.name)

        await userEvent.click(screen.getByRole('button', { name: 'Resubmit code for review' }))
        expect(await screen.findByText(`Add the code that will run at ${source.org.name}`)).toBeInTheDocument()
    })

    it('asks for both when both want changes', async () => {
        const { params, source, destination } = await setup('CODE-CHANGES-REQUESTED')
        renderWithProviders(await ResubmitStudyCodePage({ params }))

        expect(await screen.findByRole('tab', { name: source.org.name })).toBeInTheDocument()
        expect(screen.getByTestId('your-files-section')).toBeInTheDocument()
        expect(screen.getByTestId('resubmission-note-section')).toHaveTextContent(
            `feedback from ${destination.org.name} and ${source.org.name}`,
        )
    })

    it('is reached from the study page, which shows what the source asked for', async () => {
        const { params, source } = await setup('CODE-APPROVED')
        renderWithProviders(await StudyView({ params }))

        expect(screen.getByTestId('status-alert')).toHaveTextContent(source.org.name)
        expect(screen.getByTestId('cta-edit-code')).toBeInTheDocument()
    })
})
