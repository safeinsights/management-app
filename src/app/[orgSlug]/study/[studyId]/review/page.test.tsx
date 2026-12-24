import type React from 'react'
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { faker } from '@faker-js/faker'
import { redirect } from 'next/navigation'
import {
    db,
    insertTestJobStatus,
    insertTestOrg,
    insertTestStudyJobData,
    insertTestStudyOnly,
    mockDualRoleSessionWithTestData,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
    setTestStudyStatus,
} from '@/tests/unit.helpers'
import type { StudyJobStatus } from '@/database/types'
import { AccessDeniedAlert, AlertNotFound } from '@/components/errors'
import { OutputsReviewPanel } from '@/components/study/outputs-review-panel'
import { writeJobStatus } from '@/database/job-status-writer'
import { insertTestFusionStudy, type FusionFixture } from '@/tests/fusion.helpers'
import { Routes } from '@/lib/routes'
import StudyReviewPage from './page'
import StudyReviewCodePage from './code/page'
import ReviewProposalPage from './proposal/page'
import { ProposalReviewView } from './proposal-review-view'
import { PostFeedbackView } from './post-feedback-view'
import { CodeReview } from './code-review'
import { SecondaryAnalysisView } from './secondary-analysis-view'
import { ReviewerOutputsDecided } from './reviewer-outputs-decided'

const mockRedirect = vi.mocked(redirect)

beforeEach(() => {
    mockRedirect.mockImplementation(() => {
        throw new Error('NEXT_REDIRECT')
    })
})

// Append strictly after the latest existing status so multi-status histories keep a stable order.
const addJobStatus = async (studyId: string, status: StudyJobStatus) => {
    const job = await db.selectFrom('studyJob').select('id').where('studyId', '=', studyId).executeTakeFirstOrThrow()
    const last = await db
        .selectFrom('jobStatusChange')
        .select('createdAt')
        .where('studyJobId', '=', job.id)
        .orderBy('createdAt', 'desc')
        .executeTakeFirst()
    const base = last?.createdAt ? new Date(last.createdAt).getTime() : Date.now()
    await insertTestJobStatus(job.id, status, { at: new Date(base + 1000) })
}

const ackReviewerAgreements = (studyId: string) =>
    db.updateTable('study').set({ reviewerAgreementsAckedAt: new Date() }).where('id', '=', studyId).execute()

// The page returns a ReactNode union, so narrow to an element to read `.type`.
const callPage = async (orgSlug: string, studyId: string) =>
    (await StudyReviewPage({
        params: Promise.resolve({ orgSlug, studyId }),
    })) as React.ReactElement<Record<string, unknown>>

describe('StudyReviewPage', () => {
    it('redirects a lab org to the researcher /view', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study } = await insertTestStudyJobData({ org, researcherId: user.id, studyStatus: 'PENDING-REVIEW' })

        await expect(callPage(org.slug, study.id)).rejects.toThrow('NEXT_REDIRECT')
        expect(mockRedirect).toHaveBeenCalledWith(expect.stringContaining('/view'))
    })

    // reviewerPageGuard keys off the review ability, not org membership, so an SI admin can
    // review any org's study.
    it('lets an SI admin review a study for an enclave org they do not belong to', async () => {
        const { user: siAdmin } = await mockSessionWithTestData({ isSiAdmin: true })
        const reviewingOrg = await insertTestOrg({ slug: faker.string.alpha(10), type: 'enclave' })
        const { study } = await insertTestStudyOnly({ org: reviewingOrg, researcherId: siAdmin.id })
        await setTestStudyStatus(study.id, 'PENDING-REVIEW')

        const page = await callPage(reviewingOrg.slug, study.id)

        expect(page?.type).toBe(ProposalReviewView)
        expect(page?.type).not.toBe(AccessDeniedAlert)
        expect(mockRedirect).not.toHaveBeenCalled()
    })

    // OTTER-768: the URL picks the persona, so the researcher guard leaves a dual-role user's /review alone.
    it('lets a dual-role user review a study their own lab submitted', async () => {
        const { user, labOrg, enclaveOrg } = await mockDualRoleSessionWithTestData()
        const { study } = await insertTestStudyJobData({
            org: enclaveOrg,
            submittedByOrg: labOrg,
            researcherId: user.id,
            studyStatus: 'PENDING-REVIEW',
        })

        const page = await callPage(enclaveOrg.slug, study.id)

        expect(page?.type).toBe(ProposalReviewView)
        expect(mockRedirect).not.toHaveBeenCalled()
    })

    // Keeping the lab slug would clear the lab's unread dot from the Data Partner's screen (OTTER-1078).
    it.each([
        { name: '/review', Page: StudyReviewPage, route: Routes.studyReview },
        { name: '/review/code', Page: StudyReviewCodePage, route: Routes.studyReviewCode },
        { name: '/review/proposal', Page: ReviewProposalPage, route: Routes.studyReviewProposal },
    ])("moves a dual-role user on $name from the lab's slug to the Data Partner's", async ({ Page, route }) => {
        const { user, labOrg, enclaveOrg } = await mockDualRoleSessionWithTestData()
        const { study } = await insertTestStudyJobData({
            org: enclaveOrg,
            submittedByOrg: labOrg,
            researcherId: user.id,
            studyStatus: 'PENDING-REVIEW',
        })

        await expect(Page({ params: Promise.resolve({ orgSlug: labOrg.slug, studyId: study.id }) })).rejects.toThrow(
            'NEXT_REDIRECT',
        )
        expect(mockRedirect).toHaveBeenCalledWith(route({ orgSlug: enclaveOrg.slug, studyId: study.id }))
    })

    it('does not let a non-member, non-SI user reach the review flow for another org', async () => {
        // A reviewer from a different org has no view access, so the guard's view gate denies
        // first with AlertNotFound.
        await mockSessionWithTestData({ orgType: 'enclave' })
        const otherOrg = await insertTestOrg({ slug: faker.string.alpha(10), type: 'enclave' })
        const { study } = await insertTestStudyJobData({
            org: otherOrg,
            studyStatus: 'PENDING-REVIEW',
        })

        const page = await callPage(otherOrg.slug, study.id)

        expect(page?.type).not.toBe(ProposalReviewView)
        expect(page?.type).not.toBe(CodeReview)
        expect(mockRedirect).not.toHaveBeenCalled()
    })

    it('renders AlertNotFound for a non-submitted (DRAFT) study', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
        await setTestStudyStatus(study.id, 'DRAFT')

        const page = await callPage(org.slug, study.id)

        expect(page?.type).toBe(AlertNotFound)
    })

    it('renders ProposalReviewView for a PENDING-REVIEW proposal with no code', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
        await setTestStudyStatus(study.id, 'PENDING-REVIEW')

        const page = await callPage(org.slug, study.id)

        expect(page?.type).toBe(ProposalReviewView)
    })

    it('renders PostFeedbackView for a decided proposal with no code', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
        await setTestStudyStatus(study.id, 'CHANGE-REQUESTED')

        const page = await callPage(org.slug, study.id)

        expect(page?.type).toBe(PostFeedbackView)
        expect(page?.props.kind).not.toBe('CODE')
    })

    // OTTER-727 hid the agreements gate, so an unacked reviewer goes straight to the editor.
    it('renders CodeReview when code is submitted even though agreements are not acked', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
        })

        const page = await callPage(org.slug, study.id)

        expect(page?.type).toBe(CodeReview)
    })

    it('renders CodeReview when code is submitted and agreements are acked', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await ackReviewerAgreements(study.id)

        const page = await callPage(org.slug, study.id)

        expect(page?.type).toBe(CodeReview)
    })

    it('renders PostFeedbackView (CODE) once a code revision is requested', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await addJobStatus(study.id, 'CODE-CHANGES-REQUESTED')

        const page = await callPage(org.slug, study.id)

        // Both feedback screens render PostFeedbackView, so kind="CODE" is what distinguishes them.
        expect(page?.type).toBe(PostFeedbackView)
        expect(page?.props.kind).toBe('CODE')
    })

    // The approved-code screen is only reached by walking back (/review/code); /review moves on to
    // the outputs step from the moment of approval, before the enclave reports a stage (OTTER-673).
    it('renders the outputs-pending screen as soon as the code is approved, with no stage yet', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await addJobStatus(study.id, 'CODE-APPROVED')

        const page = await callPage(org.slug, study.id)

        expect(page?.type).toBe(SecondaryAnalysisView)
        expect(page?.props.stageStatus).toBe('CODE-APPROVED')
    })

    it('renders the outputs-pending screen once the approved code is executing (no results yet)', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await addJobStatus(study.id, 'CODE-APPROVED')
        await addJobStatus(study.id, 'JOB-READY')

        const page = await callPage(org.slug, study.id)

        expect(page?.type).toBe(SecondaryAnalysisView)
    })

    it('renders ReviewerOutputsDecided when a files decision is present', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await addJobStatus(study.id, 'CODE-APPROVED')
        await addJobStatus(study.id, 'FILES-APPROVED')

        const page = await callPage(org.slug, study.id)

        expect(page?.type).toBe(ReviewerOutputsDecided)
    })

    it('renders ReviewerOutputsDecided for a rejected files decision', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study } = await insertTestStudyJobData({
            org,
            researcherId: user.id,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await addJobStatus(study.id, 'CODE-APPROVED')
        await addJobStatus(study.id, 'FILES-REJECTED')

        const page = await callPage(org.slug, study.id)

        expect(page?.type).toBe(ReviewerOutputsDecided)
    })
})

describe('/review of a fusion study that has outputs', () => {
    const setup = async (outcome: 'RUN-COMPLETE' | 'JOB-ERRORED') => {
        const fusion = await insertTestFusionStudy()
        for (const { jobId } of [fusion.destination, fusion.source]) {
            for (const status of ['CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-RUNNING', outcome] as const) {
                await writeJobStatus(db, jobId, status, { actor: 'qa' })
            }
        }
        await mockSessionWithTestData({ orgSlug: fusion.source.org.slug, orgType: 'enclave' })
        return fusion
    }
    const decide = ({ studyId, destination, source }: FusionFixture, role: 'destination' | 'source') =>
        db
            .insertInto('fusionReviewDecision')
            .values({
                studyId,
                studyJobId: destination.jobId,
                orgId: { destination, source }[role].org.id,
                stage: 'OUTPUTS',
                round: 1,
                decision: 'APPROVE',
            })
            .execute()

    it.each([
        ['RUN-COMPLETE', 'Outputs are in review'],
        ['JOB-ERRORED', 'Code errored'],
    ] as const)('has a source wait for the destination (%s)', async (outcome, title) => {
        const { studyId, source, destination } = await setup(outcome)
        renderWithProviders(await callPage(source.org.slug, studyId))

        const banner = screen.getByTestId('status-alert')
        expect(banner).toHaveTextContent(title)
        expect(banner).toHaveTextContent(`${destination.org.name} reviews the outputs first`)
        expect(screen.getByRole('link', { name: 'Back to my studies' })).toBeInTheDocument()
    })

    it("gives a source the destination's outputs once the destination approved, and its own draft", async () => {
        const fusion = await setup('RUN-COMPLETE')
        await decide(fusion, 'destination')

        const page = await callPage(fusion.source.org.slug, fusion.studyId)
        expect(page.type).toBe(OutputsReviewPanel)
        expect(page.props).toMatchObject({
            job: { id: fusion.destination.jobId },
            reviewJobId: fusion.source.jobId,
        })
    })

    it('says who still has to decide after its own decision', async () => {
        const fusion = await setup('RUN-COMPLETE')
        await decide(fusion, 'destination')
        await mockSessionWithTestData({ orgSlug: fusion.destination.org.slug, orgType: 'enclave' })
        renderWithProviders(await callPage(fusion.destination.org.slug, fusion.studyId))

        const banner = screen.getByTestId('status-alert')
        expect(banner).toHaveTextContent('Your decision was submitted')
        expect(banner).toHaveTextContent(`Waiting for ${fusion.source.org.name}`)
    })
})
