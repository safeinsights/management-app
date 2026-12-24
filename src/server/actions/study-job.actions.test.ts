import { beforeEach, describe, expect, test, vi } from 'vitest'
import { SendMessageCommand } from '@aws-sdk/client-sqs'
import type { StudyJobStatus } from '@/database/types'
import {
    actionResult,
    db,
    insertTestJob,
    insertTestJobStatus,
    insertTestJobStatuses,
    insertTestOrg,
    insertTestLaterJob,
    insertTestStudyJobData,
    insertTestUser,
    isUnreadOnOrgDashboard,
    mockClerkSession,
    mockDualRoleSessionWithTestData,
    mockSessionWithTestData,
    createTestProposalDraft,
    flushDeferred,
    postHogCaptures,
    setTestStudyStatus,
    stampStudyOpened,
    studyOpenedAt,
    captureStudyEvents,
} from '@/tests/unit.helpers'
import { stubJobQueue } from '@/tests/job-queue.helpers'
import { outputsReviewFeedbackDocName } from '@/lib/collaboration-documents'
import { OUTPUTS_FEEDBACK_MAX_CHARACTERS } from '@/lib/outputs-review'
import {
    fetchEncryptedJobFilesAction,
    fetchLabPublicKeysAction,
    fetchStudyJobCodeFileAction,
    getJobAnalysisAction,
    markOutputsDecisionViewedAction,
    regenerateStudyReviewAction,
    submitOutputsDecisionAction,
} from './study-job.actions'
import { jobRound } from '@/server/db/queries'
import { sendLabCodeErroredEmail, sendLabOutputsNeedReviewEmail } from '@/server/mailer'
import { fetchStudiesForOrgAction } from './study-dashboard.actions'
import { dashboardRawStateFromRow } from '@/lib/study-screen/dashboard-raw-state'
import type { StudyRow } from '@/lib/study-screen/dashboard-row.types'
import { projectStudyState, resolvePillId } from '@/lib/study-screen'
import logger from '@/lib/logger'

vi.mock('@/server/storage', () => ({
    fetchCodeManifest: vi.fn(() => ({})),
    fetchFileContents: vi.fn(() => new Blob()),
}))

vi.mock('@/server/mailer', () => ({
    sendLabOutputsNeedReviewEmail: vi.fn(),
    sendLabCodeErroredEmail: vi.fn(),
}))

async function setupResultApprovalFixture({ jobStatus = 'RUN-COMPLETE' as StudyJobStatus } = {}) {
    const { user: reviewer, org: enclave } = await mockSessionWithTestData({ orgType: 'enclave' })
    const lab = await insertTestOrg({ slug: 'otter-635-lab', type: 'lab' })
    const { user: researcher } = await insertTestUser({ org: lab })
    const fingerprint = 'otter-635-researcher-key'

    await db
        .insertInto('userPublicKey')
        .values({ userId: researcher.id, publicKey: Buffer.from('labPublicKey'), fingerprint })
        .executeTakeFirstOrThrow()

    const { job, study } = await insertTestStudyJobData({
        org: enclave,
        researcherId: researcher.id,
        jobStatus,
    })
    await db.updateTable('study').set({ submittedByOrgId: lab.id }).where('id', '=', study.id).execute()
    const file = await db
        .insertInto('studyJobFile')
        .values({
            path: 'results/encrypted-results.zip',
            name: 'encrypted-results.zip',
            studyJobId: job.id,
            fileType: 'ENCRYPTED-RESULT',
        })
        .returning('id')
        .executeTakeFirstOrThrow()

    return {
        enclave,
        file,
        job,
        lab,
        researcher,
        reviewer,
        sharedFiles: [
            {
                studyJobFileId: file.id,
                filePath: 'results.csv',
                keys: [{ fingerprint, crypt: 'wrapped-for-researcher' }],
            },
        ],
        study,
    }
}

describe('Study Job Actions', () => {
    test('fetchEncryptedJobFilesAction returns the whole-zip artifacts to an enclave reviewer', async () => {
        const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { job } = await insertTestStudyJobData({ org })

        const file = await db
            .insertInto('studyJobFile')
            .values({
                path: 'results/encrypted-results.zip',
                name: 'encrypted-results.zip',
                studyJobId: job.id,
                fileType: 'ENCRYPTED-CODE-RUN-LOG',
            })
            .returning('id')
            .executeTakeFirstOrThrow()

        const result = actionResult(await fetchEncryptedJobFilesAction({ jobId: job.id, type: 'reviewer' }))

        expect(result).toHaveLength(1)
        expect(result[0].fileType).toBe('ENCRYPTED-CODE-RUN-LOG')
        expect(result[0].studyJobFileId).toBe(file.id)
        expect(result[0].recipientKeys).toEqual({})
    })

    // OTTER-882: the code run card decrypts the latest run alone; earlier runs belong to the history.
    test('fetchEncryptedJobFilesAction returns only the requested run when the study has earlier runs', async () => {
        const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study, job: earlierJob } = await insertTestStudyJobData({ org, jobStatus: 'RUN-COMPLETE' })
        await db
            .insertInto('studyJobFile')
            .values({
                path: 'earlier/encrypted-results.zip',
                name: 'encrypted-results.zip',
                studyJobId: earlierJob.id,
                fileType: 'ENCRYPTED-RESULT',
            })
            .execute()
        const latestJob = await insertTestLaterJob(study.id, ['CODE-SUBMITTED', 'CODE-APPROVED', 'RUN-COMPLETE'])
        const latestFile = await db
            .insertInto('studyJobFile')
            .values({
                path: 'latest/encrypted-results.zip',
                name: 'encrypted-results.zip',
                studyJobId: latestJob.id,
                fileType: 'ENCRYPTED-RESULT',
            })
            .returning('id')
            .executeTakeFirstOrThrow()

        const result = actionResult(await fetchEncryptedJobFilesAction({ jobId: latestJob.id, type: 'reviewer' }))

        expect(result.map((file) => file.studyJobFileId)).toEqual([latestFile.id])
    })

    test("fetchEncryptedJobFilesAction leaves out an archive stored under another job's folder", async () => {
        const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
        const { study, job: earlierJob } = await insertTestStudyJobData({ org, jobStatus: 'RUN-COMPLETE' })
        const latestJob = await insertTestLaterJob(study.id, ['CODE-SUBMITTED', 'CODE-APPROVED', 'RUN-COMPLETE'])
        const folder = (jobId: string) => `studies/${org.slug}/${study.id}/jobs/${jobId}/results`
        const [, own] = await db
            .insertInto('studyJobFile')
            .values([
                {
                    path: `${folder(earlierJob.id)}/scan.zip`,
                    name: 'scan.zip',
                    studyJobId: latestJob.id,
                    fileType: 'ENCRYPTED-SECURITY-SCAN-LOG',
                },
                {
                    path: `${folder(latestJob.id)}/encrypted-results.zip`,
                    name: 'encrypted-results.zip',
                    studyJobId: latestJob.id,
                    fileType: 'ENCRYPTED-RESULT',
                },
            ])
            .returning('id')
            .execute()

        const result = actionResult(await fetchEncryptedJobFilesAction({ jobId: latestJob.id, type: 'reviewer' }))

        expect(result.map((file) => file.studyJobFileId)).toEqual([own.id])
    })

    test('fetchEncryptedJobFilesAction returns researcher keys for shared files', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { job } = await insertTestStudyJobData({ org })

        await db
            .insertInto('userPublicKey')
            .values({ userId: user.id, publicKey: Buffer.from('labPublicKey'), fingerprint: 'labFingerprint1' })
            .executeTakeFirstOrThrow()

        const file = await db
            .insertInto('studyJobFile')
            .values({
                path: 'results/encrypted-results.zip',
                name: 'encrypted-results.zip',
                studyJobId: job.id,
                fileType: 'ENCRYPTED-RESULT',
            })
            .returning('id')
            .executeTakeFirstOrThrow()

        await db
            .insertInto('studyJobFileRecipientKey')
            .values({
                studyJobFileId: file.id,
                filePath: 'results.csv',
                fingerprint: 'labFingerprint1',
                crypt: 'wrapped-for-researcher',
            })
            .executeTakeFirstOrThrow()

        const result = actionResult(await fetchEncryptedJobFilesAction({ jobId: job.id, type: 'researcher' }))

        expect(result).toHaveLength(1)
        expect(result[0].recipientKeys).toEqual({ 'results.csv': 'wrapped-for-researcher' })
    })

    test('fetchEncryptedJobFilesAction returns nothing to a researcher with no shared keys', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { job } = await insertTestStudyJobData({ org })

        await db
            .insertInto('userPublicKey')
            .values({ userId: user.id, publicKey: Buffer.from('labPublicKey'), fingerprint: 'labFingerprint1' })
            .executeTakeFirstOrThrow()

        await db
            .insertInto('studyJobFile')
            .values({
                path: 'results/encrypted-results.zip',
                name: 'encrypted-results.zip',
                studyJobId: job.id,
                fileType: 'ENCRYPTED-RESULT',
            })
            .executeTakeFirstOrThrow()

        const result = actionResult(await fetchEncryptedJobFilesAction({ jobId: job.id, type: 'researcher' }))
        expect(result).toHaveLength(0)
    })

    // A run shared before the researcher replaced their key is wrapped for the old key only.
    describe('fetchEncryptedJobFilesAction with an earlier key fingerprint', () => {
        const insertEncryptedFile = (jobId: string) =>
            db
                .insertInto('studyJobFile')
                .values({
                    path: `results/${jobId}/encrypted-results.zip`,
                    name: 'encrypted-results.zip',
                    studyJobId: jobId,
                    fileType: 'ENCRYPTED-RESULT',
                })
                .returning('id')
                .executeTakeFirstOrThrow()

        const wrapFor = (studyJobFileId: string, fingerprint: string, crypt: string) =>
            db
                .insertInto('studyJobFileRecipientKey')
                .values({ studyJobFileId, filePath: 'results.csv', fingerprint, crypt })
                .executeTakeFirstOrThrow()

        const setup = async ({ withCurrentKey = true } = {}) => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { job, study } = await insertTestStudyJobData({ org })
            if (withCurrentKey) {
                await db
                    .insertInto('userPublicKey')
                    .values({ userId: user.id, publicKey: Buffer.from('current'), fingerprint: 'currentFingerprint' })
                    .executeTakeFirstOrThrow()
            }
            const file = await insertEncryptedFile(job.id)
            await wrapFor(file.id, 'oldFingerprint', 'wrapped-for-old-key')
            await wrapFor(file.id, 'currentFingerprint', 'wrapped-for-current-key')
            return { job, study }
        }

        test('returns only the wraps for the named fingerprint', async () => {
            const { job } = await setup()

            const result = actionResult(
                await fetchEncryptedJobFilesAction({
                    jobId: job.id,
                    type: 'researcher',
                    fingerprint: 'oldFingerprint',
                }),
            )

            expect(result).toHaveLength(1)
            expect(result[0].recipientKeys).toEqual({ 'results.csv': 'wrapped-for-old-key' })
        })

        test('returns the current key wraps when no fingerprint is named', async () => {
            const { job } = await setup()

            const result = actionResult(await fetchEncryptedJobFilesAction({ jobId: job.id, type: 'researcher' }))

            expect(result[0].recipientKeys).toEqual({ 'results.csv': 'wrapped-for-current-key' })
        })

        test('ignores the fingerprint for a reviewer, who decrypts from the manifest', async () => {
            const { job } = await setup()

            const result = actionResult(
                await fetchEncryptedJobFilesAction({ jobId: job.id, type: 'reviewer', fingerprint: 'oldFingerprint' }),
            )

            expect(result).toHaveLength(1)
            expect(result[0].recipientKeys).toEqual({})
        })

        test('returns nothing for a fingerprint with no wraps on this job', async () => {
            const { job } = await setup()

            const result = actionResult(
                await fetchEncryptedJobFilesAction({ jobId: job.id, type: 'researcher', fingerprint: 'unknown' }),
            )

            expect(result).toEqual([])
        })

        test("never returns the same fingerprint's wraps from another job", async () => {
            const { job, study } = await setup()
            const otherJob = await insertTestJob(study.id)
            const otherFile = await insertEncryptedFile(otherJob.id)
            await wrapFor(otherFile.id, 'oldFingerprint', 'wrapped-on-another-job')

            const result = actionResult(
                await fetchEncryptedJobFilesAction({
                    jobId: job.id,
                    type: 'researcher',
                    fingerprint: 'oldFingerprint',
                }),
            )

            expect(result.map((file) => file.recipientKeys)).toEqual([{ 'results.csv': 'wrapped-for-old-key' }])
        })

        test('refuses a user who cannot view the job, even with a valid fingerprint', async () => {
            const { job } = await setup()
            await mockSessionWithTestData({ orgType: 'lab' })

            const result = await fetchEncryptedJobFilesAction({
                jobId: job.id,
                type: 'researcher',
                fingerprint: 'oldFingerprint',
            })

            expect(result).toEqual({ error: expect.anything() })
        })

        test('returns the wraps to a researcher with no current key who names an earlier one', async () => {
            const { job } = await setup({ withCurrentKey: false })

            const result = actionResult(
                await fetchEncryptedJobFilesAction({
                    jobId: job.id,
                    type: 'researcher',
                    fingerprint: 'oldFingerprint',
                }),
            )

            expect(result[0].recipientKeys).toEqual({ 'results.csv': 'wrapped-for-old-key' })
        })
    })

    describe('dual-role and stale org claims', () => {
        async function setupDualRoleFixture() {
            const { user, labOrg, enclaveOrg } = await mockDualRoleSessionWithTestData()

            await db
                .insertInto('userPublicKey')
                .values({
                    userId: user.id,
                    publicKey: Buffer.from('dualRolePublicKey'),
                    fingerprint: 'dualRoleFingerprint',
                })
                .executeTakeFirstOrThrow()

            const { job, study } = await insertTestStudyJobData({ org: enclaveOrg, researcherId: user.id })
            await db.updateTable('study').set({ submittedByOrgId: labOrg.id }).where('id', '=', study.id).execute()

            const file = await db
                .insertInto('studyJobFile')
                .values({
                    path: 'results/encrypted-results.zip',
                    name: 'encrypted-results.zip',
                    studyJobId: job.id,
                    fileType: 'ENCRYPTED-RESULT',
                })
                .returning('id')
                .executeTakeFirstOrThrow()

            return { enclaveOrg, file, job, labOrg, user }
        }

        test('fetchEncryptedJobFilesAction returns wrapped keys to a dual-role user asking as researcher', async () => {
            const { file, job } = await setupDualRoleFixture()

            await db
                .insertInto('studyJobFileRecipientKey')
                .values({
                    studyJobFileId: file.id,
                    filePath: 'results.csv',
                    fingerprint: 'dualRoleFingerprint',
                    crypt: 'wrapped-for-dual-role',
                })
                .executeTakeFirstOrThrow()

            const result = actionResult(await fetchEncryptedJobFilesAction({ jobId: job.id, type: 'researcher' }))

            expect(result).toHaveLength(1)
            expect(result[0].recipientKeys).toEqual({ 'results.csv': 'wrapped-for-dual-role' })
        })

        test('fetchEncryptedJobFilesAction returns manifest artifacts to a dual-role user asking as reviewer', async () => {
            const { file, job } = await setupDualRoleFixture()

            const result = actionResult(await fetchEncryptedJobFilesAction({ jobId: job.id, type: 'reviewer' }))

            expect(result).toHaveLength(1)
            expect(result[0].studyJobFileId).toBe(file.id)
            expect(result[0].recipientKeys).toEqual({})
        })

        test('fetchEncryptedJobFilesAction ignores a stale enclave claim when asked as researcher', async () => {
            const { org: lab, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const enclave = await insertTestOrg({ slug: 'otter-stale-claim-enclave', type: 'enclave' })

            const { job, study } = await insertTestStudyJobData({ org: enclave, researcherId: user.id })
            await db.updateTable('study').set({ submittedByOrgId: lab.id }).where('id', '=', study.id).execute()

            await db
                .insertInto('userPublicKey')
                .values({
                    userId: user.id,
                    publicKey: Buffer.from('labPublicKey'),
                    fingerprint: 'staleClaimFingerprint',
                })
                .executeTakeFirstOrThrow()

            const file = await db
                .insertInto('studyJobFile')
                .values({
                    path: 'results/encrypted-results.zip',
                    name: 'encrypted-results.zip',
                    studyJobId: job.id,
                    fileType: 'ENCRYPTED-RESULT',
                })
                .returning('id')
                .executeTakeFirstOrThrow()

            await db
                .insertInto('studyJobFileRecipientKey')
                .values({
                    studyJobFileId: file.id,
                    filePath: 'results.csv',
                    fingerprint: 'staleClaimFingerprint',
                    crypt: 'wrapped-for-stale-claim-user',
                })
                .executeTakeFirstOrThrow()

            mockClerkSession({
                clerkUserId: user.clerkId,
                userId: user.id,
                orgSlug: lab.slug,
                orgId: lab.id,
                orgType: 'lab',
                extraOrgs: [{ slug: enclave.slug, id: enclave.id, type: 'enclave' }],
            })

            const result = actionResult(await fetchEncryptedJobFilesAction({ jobId: job.id, type: 'researcher' }))

            expect(result).toHaveLength(1)
            expect(result[0].recipientKeys).toEqual({ 'results.csv': 'wrapped-for-stale-claim-user' })
        })
    })

    describe('markOutputsDecisionViewedAction', () => {
        type Fixture = Awaited<ReturnType<typeof setupResultApprovalFixture>>

        const viewedRows = (jobId: string) =>
            db
                .selectFrom('jobStatusChange')
                .select(['status', 'userId'])
                .where('studyJobId', '=', jobId)
                .where('status', '=', 'RESULTS-VIEWED')
                .execute()

        const approve = async ({ enclave, job, sharedFiles }: Fixture) =>
            actionResult(
                await submitOutputsDecisionAction({
                    orgSlug: enclave.slug,
                    studyJobId: job.id,
                    decision: 'share-outputs',
                    feedback: 'Ready to share.',
                    sharedFiles,
                }),
            )

        const signInAsResearcher = ({ researcher, lab }: Fixture) =>
            mockClerkSession({
                clerkUserId: researcher.clerkId,
                orgSlug: lab.slug,
                userId: researcher.id,
                orgId: lab.id,
                orgType: 'lab',
            })

        const withholdOutputs = async ({ enclave, job }: Fixture) =>
            actionResult(
                await submitOutputsDecisionAction({
                    orgSlug: enclave.slug,
                    studyJobId: job.id,
                    decision: 'share-feedback-only',
                    feedback: 'Outputs withheld.',
                    sharedFiles: [],
                }),
            )

        // Sequentially, which is the guard the action actually provides; see the race documented on
        // the insert for what two overlapping visits do.
        test('records the lab decrypting shared outputs once, on the decided job', async () => {
            const fixture = await setupResultApprovalFixture()
            await approve(fixture)
            signInAsResearcher(fixture)

            actionResult(await markOutputsDecisionViewedAction({ studyId: fixture.study.id, decrypted: true }))
            actionResult(await markOutputsDecisionViewedAction({ studyId: fixture.study.id, decrypted: true }))

            expect(await viewedRows(fixture.job.id)).toEqual([
                { status: 'RESULTS-VIEWED', userId: fixture.researcher.id },
            ])
        })

        test('the decision publishes one outputs event; the first decrypted visit publishes job-status', async () => {
            const fixture = await setupResultApprovalFixture()
            const events = captureStudyEvents()
            await approve(fixture)
            signInAsResearcher(fixture)
            actionResult(
                await markOutputsDecisionViewedAction({
                    studyId: fixture.study.id,
                    decrypted: true,
                    originTabId: 'tab-1',
                }),
            )

            expect(events.events).toEqual([
                expect.objectContaining({
                    studyId: fixture.study.id,
                    jobId: fixture.job.id,
                    change: 'outputs-review-submitted',
                    submittedBy: { name: expect.stringMatching(/.+/) },
                }),
                { studyId: fixture.study.id, jobId: fixture.job.id, change: 'job-status', originTabId: 'tab-1' },
            ])
        })

        test('does not count a visit to shared outputs that are still encrypted', async () => {
            const fixture = await setupResultApprovalFixture()
            await approve(fixture)
            signInAsResearcher(fixture)

            actionResult(await markOutputsDecisionViewedAction({ studyId: fixture.study.id }))

            expect(await viewedRows(fixture.job.id)).toHaveLength(0)
        })

        test('counts a visit to feedback-only, where there is nothing to decrypt', async () => {
            const fixture = await setupResultApprovalFixture()
            await withholdOutputs(fixture)
            signInAsResearcher(fixture)

            actionResult(await markOutputsDecisionViewedAction({ studyId: fixture.study.id }))

            expect(await viewedRows(fixture.job.id)).toHaveLength(1)
        })

        test.each([
            ['shared outputs', approve],
            ['feedback only', withholdOutputs],
        ])('never marks an errored run reviewed: %s', async (_, decide) => {
            const fixture = await setupResultApprovalFixture({ jobStatus: 'JOB-ERRORED' })
            await decide(fixture)
            signInAsResearcher(fixture)

            actionResult(await markOutputsDecisionViewedAction({ studyId: fixture.study.id, decrypted: true }))

            expect(await viewedRows(fixture.job.id)).toHaveLength(0)
        })

        // OTTER-937: viewing moves the researcher's badge, so the view itself must count as the visit.
        test('leaves the study read for the researcher who viewed it, not for a co-author', async () => {
            const fixture = await setupResultApprovalFixture()
            await approve(fixture)
            const { user: coAuthor } = await insertTestUser({ org: fixture.lab })
            const earlier = new Date(Date.now() - 60 * 60 * 1000)
            await stampStudyOpened(fixture.study.id, [fixture.researcher.id, coAuthor.id], earlier)
            signInAsResearcher(fixture)

            actionResult(await markOutputsDecisionViewedAction({ studyId: fixture.study.id, decrypted: true }))

            expect(await isUnreadOnOrgDashboard(fixture.lab.slug, fixture.study.id, 'researcher')).toBe(false)
            expect(await studyOpenedAt(fixture.study.id, coAuthor.id, 'researcher')).toEqual(earlier)
        })

        test('writes nothing while the reviewer has not decided', async () => {
            const fixture = await setupResultApprovalFixture()
            signInAsResearcher(fixture)

            actionResult(await markOutputsDecisionViewedAction({ studyId: fixture.study.id }))

            expect(await viewedRows(fixture.job.id)).toHaveLength(0)
        })

        // Silently, not as a failure: a reviewer holds `view Study` on the lab's own outputs page, so
        // reporting would file an error for a page the lab's own leaf fires on every render.
        test('ignores a data partner member, whose visit is not the lab reading the decision', async () => {
            const fixture = await setupResultApprovalFixture()
            await approve(fixture)

            actionResult(await markOutputsDecisionViewedAction({ studyId: fixture.study.id, decrypted: true }))

            expect(await viewedRows(fixture.job.id)).toHaveLength(0)
        })
    })

    describe('submitOutputsDecisionAction', () => {
        const jobStatuses = (jobId: string) =>
            db.selectFrom('jobStatusChange').select('status').where('studyJobId', '=', jobId).execute()

        const resultsComment = (studyId: string) =>
            db
                .selectFrom('studyReviewComment')
                .selectAll('studyReviewComment')
                .where('studyId', '=', studyId)
                .where('reviewKind', '=', 'RESULTS')
                .executeTakeFirst()

        // OTTER-937: no leave stamp follows a reload, so the decision itself must count as the visit.
        test.each(['share-outputs', 'share-feedback-only'] as const)(
            '%s leaves the study read for the deciding reviewer, not for another reviewer',
            async (decision) => {
                const { enclave, job, reviewer, sharedFiles, study } = await setupResultApprovalFixture()
                const { user: otherReviewer } = await insertTestUser({ org: enclave })
                const earlier = new Date(Date.now() - 60 * 60 * 1000)
                await stampStudyOpened(study.id, [reviewer.id, otherReviewer.id], earlier)

                actionResult(
                    await submitOutputsDecisionAction({
                        orgSlug: enclave.slug,
                        studyJobId: job.id,
                        decision,
                        feedback: 'The outputs look clean and contain no PII.',
                        sharedFiles: decision === 'share-outputs' ? sharedFiles : [],
                    }),
                )

                expect(await isUnreadOnOrgDashboard(enclave.slug, study.id, 'reviewer')).toBe(false)
                expect(await studyOpenedAt(study.id, otherReviewer.id, 'reviewer')).toEqual(earlier)
                expect(await studyOpenedAt(study.id, reviewer.id, 'researcher')).toEqual(earlier)
            },
        )

        // The name reaches the other reviewers' tabs, so it has to come from the server rather
        // than from the submitting client (OTTER-726).
        test('names the reviewer who decided', async () => {
            const { enclave, job, sharedFiles, reviewer } = await setupResultApprovalFixture()
            const events = captureStudyEvents()

            actionResult(
                await submitOutputsDecisionAction({
                    orgSlug: enclave.slug,
                    studyJobId: job.id,
                    decision: 'share-outputs',
                    feedback: 'The outputs look clean and contain no PII.',
                    sharedFiles,
                }),
            )

            expect(events.events).toEqual([
                expect.objectContaining({
                    jobId: job.id,
                    change: 'outputs-review-submitted',
                    submittedBy: { name: reviewer.fullName },
                }),
            ])
        })

        test('sharing the outputs approves the files, records the keys and stores the feedback', async () => {
            const { enclave, file, job, reviewer, sharedFiles, study } = await setupResultApprovalFixture()

            actionResult(
                await submitOutputsDecisionAction({
                    orgSlug: enclave.slug,
                    studyJobId: job.id,
                    decision: 'share-outputs',
                    feedback: 'The outputs look clean and contain no PII.',
                    sharedFiles,
                }),
            )

            expect((await jobStatuses(job.id)).map((s) => s.status)).toContain('FILES-APPROVED')

            const comment = await resultsComment(study.id)
            expect(comment).toMatchObject({
                decision: 'APPROVE',
                entryType: 'DECISION',
                studyJobId: job.id,
                authorId: reviewer.id,
            })
            expect(JSON.stringify(comment!.body)).toContain('The outputs look clean and contain no PII.')

            const keys = await db
                .selectFrom('studyJobFileRecipientKey')
                .selectAll('studyJobFileRecipientKey')
                .where('studyJobFileId', '=', file.id)
                .execute()
            expect(keys).toHaveLength(1)

            await flushDeferred()
            expect(postHogCaptures()).toContainEqual({
                distinctId: reviewer.id,
                event: 'study_results_outputs_shared',
                properties: expect.objectContaining({
                    study_id: study.id,
                    study_job_id: job.id,
                    user_role: 'reviewer',
                }),
            })
        })

        test('OTTER-635: approval makes results ready and accessible to the researcher', async () => {
            const { enclave, file, job, lab, researcher, reviewer, sharedFiles, study } =
                await setupResultApprovalFixture()

            actionResult(
                await submitOutputsDecisionAction({
                    orgSlug: enclave.slug,
                    studyJobId: job.id,
                    decision: 'share-outputs',
                    feedback: 'The outputs look clean and contain no PII.',
                    sharedFiles,
                }),
            )

            const updatedStudy = await db
                .selectFrom('study')
                .select('reviewerId')
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(updatedStudy.reviewerId).toBe(reviewer.id)

            mockClerkSession({
                clerkUserId: researcher.clerkId,
                orgSlug: lab.slug,
                userId: researcher.id,
                orgId: lab.id,
                orgType: 'lab',
            })
            const studies = actionResult(await fetchStudiesForOrgAction({ orgSlug: lab.slug }))
            const dashboardStudy = studies.find((candidate) => candidate.id === study.id)!
            const state = projectStudyState(dashboardRawStateFromRow(dashboardStudy as StudyRow))
            expect(state.resultsApproved).toBe(true)
            expect(resolvePillId('researcher', state)).toBe('outputs-need-review')

            const files = actionResult(await fetchEncryptedJobFilesAction({ jobId: job.id, type: 'researcher' }))
            expect(files).toHaveLength(1)
            expect(files[0]).toMatchObject({
                studyJobFileId: file.id,
                recipientKeys: { 'results.csv': 'wrapped-for-researcher' },
            })
        })

        test('sharing feedback only rejects the files and shares no keys', async () => {
            const { enclave, file, job, reviewer, study } = await setupResultApprovalFixture()

            actionResult(
                await submitOutputsDecisionAction({
                    orgSlug: enclave.slug,
                    studyJobId: job.id,
                    decision: 'share-feedback-only',
                    feedback: 'The log leaks a participant identifier, please remove it.',
                    sharedFiles: [],
                }),
            )

            expect((await jobStatuses(job.id)).map((s) => s.status)).toContain('FILES-REJECTED')
            expect(await resultsComment(study.id)).toMatchObject({ decision: 'NEEDS-CLARIFICATION' })

            const keys = await db
                .selectFrom('studyJobFileRecipientKey')
                .selectAll('studyJobFileRecipientKey')
                .where('studyJobFileId', '=', file.id)
                .execute()
            expect(keys).toHaveLength(0)

            await flushDeferred()
            expect(postHogCaptures()).toContainEqual(
                expect.objectContaining({
                    event: 'study_results_outputs_not_shared',
                    properties: expect.objectContaining({ study_id: study.id, study_job_id: job.id }),
                }),
            )
            expect(sendLabOutputsNeedReviewEmail).toHaveBeenCalledWith(study.id)

            const decided = await db
                .selectFrom('study')
                .select('reviewerId')
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(decided.reviewerId).toBe(reviewer.id)
        })

        test.each(['share-outputs', 'share-feedback-only'] as const)(
            'a %s decision on an errored run tells the lab its code errored',
            async (decision) => {
                const { enclave, job, sharedFiles } = await setupResultApprovalFixture({ jobStatus: 'JOB-ERRORED' })

                actionResult(
                    await submitOutputsDecisionAction({
                        orgSlug: enclave.slug,
                        studyJobId: job.id,
                        decision,
                        feedback: 'The run failed before writing any outputs.',
                        sharedFiles: decision === 'share-outputs' ? sharedFiles : [],
                    }),
                )
                await flushDeferred()

                expect(sendLabCodeErroredEmail).toHaveBeenCalledTimes(1)
                expect(sendLabOutputsNeedReviewEmail).not.toHaveBeenCalled()
            },
        )

        test.each(['share-outputs', 'share-feedback-only'] as const)(
            'a %s decision on a completed run tells the lab its outputs need review',
            async (decision) => {
                const { enclave, job, sharedFiles } = await setupResultApprovalFixture()

                actionResult(
                    await submitOutputsDecisionAction({
                        orgSlug: enclave.slug,
                        studyJobId: job.id,
                        decision,
                        feedback: 'The outputs look clean and contain no PII.',
                        sharedFiles: decision === 'share-outputs' ? sharedFiles : [],
                    }),
                )
                await flushDeferred()

                expect(sendLabOutputsNeedReviewEmail).toHaveBeenCalledTimes(1)
                expect(sendLabCodeErroredEmail).not.toHaveBeenCalled()
            },
        )

        // OTTER-766: the decision used to inherit the code submission round, so a study on its first
        // outputs decision showed "Reviewer feedback (v2.0)" after one code resubmit.
        test('the first outputs decision is round 1 however far the code rounds have climbed', async () => {
            const { enclave, job, study } = await setupResultApprovalFixture()
            // The run completes after the resubmitted code is approved, so the job is ready for a decision.
            await insertTestJobStatuses(job.id, [
                'CODE-SUBMITTED',
                'CODE-CHANGES-REQUESTED',
                'CODE-SUBMITTED',
                'CODE-APPROVED',
                'RUN-COMPLETE',
            ])
            expect(await jobRound(job.id, db)).toBe(2)

            actionResult(
                await submitOutputsDecisionAction({
                    orgSlug: enclave.slug,
                    studyJobId: job.id,
                    decision: 'share-feedback-only',
                    feedback: 'The totals still disclose a small cell count.',
                    sharedFiles: [],
                }),
            )

            expect(await resultsComment(study.id)).toMatchObject({ round: 1 })
        })

        test('a second outputs decision on a later job is round 2', async () => {
            const { enclave, job, study } = await setupResultApprovalFixture()
            actionResult(
                await submitOutputsDecisionAction({
                    orgSlug: enclave.slug,
                    studyJobId: job.id,
                    decision: 'share-feedback-only',
                    feedback: 'The totals still disclose a small cell count.',
                    sharedFiles: [],
                }),
            )

            const secondJob = await insertTestJob(study.id)
            await insertTestJobStatuses(secondJob.id, ['CODE-SUBMITTED', 'CODE-APPROVED', 'RUN-COMPLETE'])

            actionResult(
                await submitOutputsDecisionAction({
                    orgSlug: enclave.slug,
                    studyJobId: secondJob.id,
                    decision: 'share-feedback-only',
                    feedback: 'Closer, but the log still names a participant.',
                    sharedFiles: [],
                }),
            )

            const rounds = await db
                .selectFrom('studyReviewComment')
                .select(['studyJobId', 'round'])
                .where('studyId', '=', study.id)
                .where('reviewKind', '=', 'RESULTS')
                .orderBy('round')
                .execute()
            expect(rounds).toEqual([
                { studyJobId: job.id, round: 1 },
                { studyJobId: secondJob.id, round: 2 },
            ])
        })

        test('rejects empty feedback without touching the job status', async () => {
            const { enclave, job, study } = await setupResultApprovalFixture()

            const result = await submitOutputsDecisionAction({
                orgSlug: enclave.slug,
                studyJobId: job.id,
                decision: 'share-outputs',
                feedback: '   ',
                sharedFiles: [],
            })

            expect(result).toEqual({ error: expect.objectContaining({ feedback: expect.any(String) }) })
            expect((await jobStatuses(job.id)).map((s) => s.status)).not.toContain('FILES-APPROVED')
            expect(await resultsComment(study.id)).toBeUndefined()
        })

        test('rejects feedback over 1800 characters on an errored run', async () => {
            const { enclave, job, study } = await setupResultApprovalFixture({ jobStatus: 'JOB-ERRORED' })

            const result = await submitOutputsDecisionAction({
                orgSlug: enclave.slug,
                studyJobId: job.id,
                decision: 'share-feedback-only',
                feedback: 'x'.repeat(OUTPUTS_FEEDBACK_MAX_CHARACTERS + 1),
                sharedFiles: [],
            })

            expect(result).toEqual({ error: expect.objectContaining({ feedback: expect.any(String) }) })
            expect((await jobStatuses(job.id)).map((s) => s.status)).not.toContain('FILES-REJECTED')
            expect(await resultsComment(study.id)).toBeUndefined()
        })

        test('rejects the same length on a completed run', async () => {
            const { enclave, job } = await setupResultApprovalFixture()

            const result = await submitOutputsDecisionAction({
                orgSlug: enclave.slug,
                studyJobId: job.id,
                decision: 'share-feedback-only',
                feedback: 'x'.repeat(OUTPUTS_FEEDBACK_MAX_CHARACTERS + 1),
                sharedFiles: [],
            })

            expect(result).toEqual({ error: expect.objectContaining({ feedback: expect.any(String) }) })
            expect((await jobStatuses(job.id)).map((s) => s.status)).not.toContain('FILES-REJECTED')
        })

        test('accepts feedback at exactly 1800 characters', async () => {
            const { enclave, job, study } = await setupResultApprovalFixture()

            actionResult(
                await submitOutputsDecisionAction({
                    orgSlug: enclave.slug,
                    studyJobId: job.id,
                    decision: 'share-feedback-only',
                    feedback: 'x'.repeat(OUTPUTS_FEEDBACK_MAX_CHARACTERS),
                    sharedFiles: [],
                }),
            )

            expect((await jobStatuses(job.id)).map((s) => s.status)).toContain('FILES-REJECTED')
            expect(await resultsComment(study.id)).toBeDefined()
        })

        test('rejects whitespace-only feedback', async () => {
            const { enclave, job } = await setupResultApprovalFixture()

            const result = await submitOutputsDecisionAction({
                orgSlug: enclave.slug,
                studyJobId: job.id,
                decision: 'share-feedback-only',
                feedback: '   ',
                sharedFiles: [],
            })

            expect(result).toEqual({ error: expect.objectContaining({ feedback: expect.any(String) }) })
        })

        test('permission denied when the job belongs to another org', async () => {
            const { job } = await setupResultApprovalFixture()
            const { org: otherEnclave } = await mockSessionWithTestData({ orgType: 'enclave' })

            const result = await submitOutputsDecisionAction({
                orgSlug: otherEnclave.slug,
                studyJobId: job.id,
                decision: 'share-feedback-only',
                feedback: 'Not my study.',
                sharedFiles: [],
            })

            expect(result).toEqual({ error: expect.objectContaining({ permission_denied: expect.any(String) }) })
            expect((await jobStatuses(job.id)).map((s) => s.status)).not.toContain('FILES-REJECTED')
        })

        test('refuses a job that has not reached a terminal result', async () => {
            const { enclave, job, study } = await setupResultApprovalFixture({ jobStatus: 'JOB-RUNNING' })

            const result = await submitOutputsDecisionAction({
                orgSlug: enclave.slug,
                studyJobId: job.id,
                decision: 'share-feedback-only',
                feedback: 'Too early to decide.',
                sharedFiles: [],
            })

            expect(result).toEqual({ error: expect.objectContaining({ study: expect.stringContaining('no outputs') }) })
            expect(await resultsComment(study.id)).toBeUndefined()
        })

        test('refuses to approve while sharing no files', async () => {
            const { enclave, job, study } = await setupResultApprovalFixture()

            const result = await submitOutputsDecisionAction({
                orgSlug: enclave.slug,
                studyJobId: job.id,
                decision: 'share-outputs',
                feedback: 'Looks fine.',
                sharedFiles: [],
            })

            expect(result).toEqual({ error: expect.objectContaining({ files: expect.any(String) }) })
            expect((await jobStatuses(job.id)).map((s) => s.status)).not.toContain('FILES-APPROVED')
            expect(await resultsComment(study.id)).toBeUndefined()
        })

        test('refuses to approve when the entries carry no usable keys', async () => {
            const { enclave, file, job, study } = await setupResultApprovalFixture()

            const result = await submitOutputsDecisionAction({
                orgSlug: enclave.slug,
                studyJobId: job.id,
                decision: 'share-outputs',
                feedback: 'Looks fine.',
                sharedFiles: [{ studyJobFileId: file.id, filePath: 'results.csv', keys: [] }],
            })

            expect(result).toEqual({ error: expect.objectContaining({ files: expect.any(String) }) })
            expect((await jobStatuses(job.id)).map((s) => s.status)).not.toContain('FILES-APPROVED')
            expect(await resultsComment(study.id)).toBeUndefined()
        })

        test('refuses to approve when an artifact is left out', async () => {
            const { enclave, job, study, sharedFiles } = await setupResultApprovalFixture()

            await db
                .insertInto('studyJobFile')
                .values({
                    path: 'results/encrypted-logs.zip',
                    name: 'encrypted-logs.zip',
                    studyJobId: job.id,
                    fileType: 'ENCRYPTED-CODE-RUN-LOG',
                })
                .executeTakeFirstOrThrow()

            const result = await submitOutputsDecisionAction({
                orgSlug: enclave.slug,
                studyJobId: job.id,
                decision: 'share-outputs',
                feedback: 'Sharing only part of it.',
                sharedFiles,
            })

            expect(result).toEqual({ error: expect.objectContaining({ files: expect.any(String) }) })
            expect((await jobStatuses(job.id)).map((s) => s.status)).not.toContain('FILES-APPROVED')
            expect(await resultsComment(study.id)).toBeUndefined()
        })

        test('refuses a second decision on the same outputs', async () => {
            const { enclave, job, sharedFiles } = await setupResultApprovalFixture()
            const params = {
                orgSlug: enclave.slug,
                studyJobId: job.id,
                decision: 'share-outputs' as const,
                feedback: 'Looks good to share.',
                sharedFiles,
            }

            actionResult(await submitOutputsDecisionAction(params))
            const second = await submitOutputsDecisionAction(params)

            expect(second).toEqual({ error: expect.objectContaining({ study: expect.stringContaining('already') }) })
        })

        test('clears the collaborative feedback draft once submitted', async () => {
            const { enclave, job, study, sharedFiles } = await setupResultApprovalFixture()
            const docName = outputsReviewFeedbackDocName(job.id)
            await db
                .insertInto('yjsDocument')
                .values({ name: docName, studyId: study.id, data: Buffer.from('draft-state') })
                .execute()

            actionResult(
                await submitOutputsDecisionAction({
                    orgSlug: enclave.slug,
                    studyJobId: job.id,
                    decision: 'share-outputs',
                    feedback: 'Ready to share.',
                    sharedFiles,
                }),
            )

            const draft = await db
                .selectFrom('yjsDocument')
                .select('name')
                .where('name', '=', docName)
                .executeTakeFirst()
            expect(draft).toBeUndefined()
        })

        test('permission denied for a lab user', async () => {
            const { org } = await mockSessionWithTestData({ orgType: 'lab' })
            const { job } = await insertTestStudyJobData({ org, jobStatus: 'JOB-ERRORED' })

            const result = await submitOutputsDecisionAction({
                orgSlug: org.slug,
                studyJobId: job.id,
                decision: 'share-feedback-only',
                feedback: 'Not allowed.',
                sharedFiles: [],
            })

            expect(result).toEqual({ error: expect.objectContaining({ permission_denied: expect.any(String) }) })
        })
    })

    describe('getJobAnalysisAction', () => {
        const insertReview = async (studyJobId: string, codeExplanation: string, round = 1) =>
            await db
                .insertInto('studyReview')
                .values({ studyJobId, round, report: JSON.stringify({ codeExplanation }) })
                .execute()

        // Submitted, changes requested, submitted again: the job now carries round 2's code, with
        // round 1's summary still beside it.
        const resubmit = async (studyJobId: string) =>
            await insertTestJobStatuses(studyJobId, ['CODE-CHANGES-REQUESTED', 'CODE-SUBMITTED'])

        test('returns the scan alongside the review', async () => {
            const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
            const { job } = await insertTestStudyJobData({ org, jobStatus: 'CODE-SUBMITTED' })
            await insertReview(job.id, 'Summary of this round')

            const analysis = actionResult(await getJobAnalysisAction({ studyJobId: job.id }))

            expect(analysis.review?.report?.codeExplanation).toBe('Summary of this round')
            expect(analysis.scan).toEqual({ semgrep: null, details: null, logFile: null, rulesetVersion: null })
        })

        // A change-requested resubmit reuses the job, so the previous round's row is still there
        // under the same id (OTTER-779).
        test('drops a review that belongs to the previous round', async () => {
            const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
            const { job } = await insertTestStudyJobData({ org, jobStatus: 'CODE-SUBMITTED' })
            await insertReview(job.id, 'Summary of the code submitted last round', 1)
            await resubmit(job.id)

            const analysis = actionResult(await getJobAnalysisAction({ studyJobId: job.id }))

            expect(analysis.review).toBeNull()
        })

        test('keeps the review written for the current round', async () => {
            const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
            const { job } = await insertTestStudyJobData({ org, jobStatus: 'CODE-SUBMITTED' })
            await insertReview(job.id, 'Summary of the code submitted last round', 1)
            await resubmit(job.id)
            await insertReview(job.id, 'Summary of the resubmitted code', 2)

            const analysis = actionResult(await getJobAnalysisAction({ studyJobId: job.id }))

            expect(analysis.review?.report?.codeExplanation).toBe('Summary of the resubmitted code')
        })

        // The panel tells a failed generation from one still running, so a failure row for this
        // round has to reach it.
        test('keeps a failure row written for the current round', async () => {
            const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
            const { job } = await insertTestStudyJobData({ org, jobStatus: 'CODE-SUBMITTED' })
            await resubmit(job.id)
            await db
                .insertInto('studyReview')
                .values({ studyJobId: job.id, round: 2, report: null, summaryFailedAt: new Date() })
                .execute()

            const analysis = actionResult(await getJobAnalysisAction({ studyJobId: job.id }))

            expect(analysis.review?.summaryFailedAt).not.toBeNull()
        })
    })

    describe('regenerateStudyReviewAction', () => {
        // With a queue configured, generation is requested rather than run in-process against the model.
        let queue: ReturnType<typeof stubJobQueue>
        const enqueuedJobs = () =>
            queue.commandCalls(SendMessageCommand).map((call) => JSON.parse(call.args[0].input.MessageBody!))

        beforeEach(() => {
            queue = stubJobQueue()
        })

        test('clears a failed review row and re-fires generation', async () => {
            const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
            const { job } = await insertTestStudyJobData({ org, jobStatus: 'CODE-SUBMITTED' })
            await db
                .insertInto('studyReview')
                .values({ studyJobId: job.id, report: null, summaryFailedAt: new Date() })
                .execute()

            actionResult(await regenerateStudyReviewAction({ studyJobId: job.id }))

            const remaining = await db
                .selectFrom('studyReview')
                .select('id')
                .where('studyJobId', '=', job.id)
                .executeTakeFirst()
            expect(remaining).toBeUndefined()
            expect(enqueuedJobs()).toEqual([{ job: 'study-review', payload: { studyJobId: job.id, round: 1 } }])
        })

        // An earlier round's failure is that round's own history, so regenerating this round must
        // not reach back and delete it (OTTER-779).
        test('clears only the current round and re-fires generation for it', async () => {
            const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
            const { job } = await insertTestStudyJobData({ org, jobStatus: 'CODE-SUBMITTED' })
            await insertTestJobStatus(job.id, 'CODE-CHANGES-REQUESTED', { at: new Date(Date.now() + 1000) })
            await insertTestJobStatus(job.id, 'CODE-SUBMITTED', { at: new Date(Date.now() + 2000) })
            await db
                .insertInto('studyReview')
                .values([
                    { studyJobId: job.id, round: 1, report: null, summaryFailedAt: new Date() },
                    { studyJobId: job.id, round: 2, report: null, summaryFailedAt: new Date() },
                ])
                .execute()

            actionResult(await regenerateStudyReviewAction({ studyJobId: job.id }))

            const remaining = await db
                .selectFrom('studyReview')
                .select('round')
                .where('studyJobId', '=', job.id)
                .execute()
            expect(remaining.map((row) => row.round)).toEqual([1])
            expect(enqueuedJobs()).toEqual([{ job: 'study-review', payload: { studyJobId: job.id, round: 2 } }])
        })

        test('leaves a successful review row untouched and starts nothing', async () => {
            const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
            const { job } = await insertTestStudyJobData({ org, jobStatus: 'CODE-SUBMITTED' })
            await db
                .insertInto('studyReview')
                .values({ studyJobId: job.id, report: JSON.stringify({ codeExplanation: 'ok' }) })
                .execute()

            const result = actionResult(await regenerateStudyReviewAction({ studyJobId: job.id }))

            expect(result.status).toBe('ready')
            const remaining = await db
                .selectFrom('studyReview')
                .select('id')
                .where('studyJobId', '=', job.id)
                .executeTakeFirst()
            expect(remaining).toBeDefined()
            expect(enqueuedJobs()).toEqual([])
        })

        // Retry used to start a run whatever was happening, which is how one reviewer could pay
        // for the same report several times over (OTTER-799).
        test('refuses to start a second run while the current one is still alive', async () => {
            const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
            const { job } = await insertTestStudyJobData({ org, jobStatus: 'CODE-SUBMITTED' })
            const startedAt = new Date()
            await db
                .insertInto('studyReview')
                .values({ studyJobId: job.id, report: null, summaryStartedAt: startedAt })
                .execute()

            const result = actionResult(await regenerateStudyReviewAction({ studyJobId: job.id }))

            expect(result.status).toBe('in-progress')
            expect(enqueuedJobs()).toEqual([])
            const remaining = await db
                .selectFrom('studyReview')
                .select('summaryStartedAt')
                .where('studyJobId', '=', job.id)
                .executeTakeFirst()
            expect(remaining?.summaryStartedAt).toEqual(startedAt)
        })

        test('restarts a run that is old enough to have died', async () => {
            const { org } = await mockSessionWithTestData({ orgType: 'enclave' })
            const { job } = await insertTestStudyJobData({ org, jobStatus: 'CODE-SUBMITTED' })
            await db
                .insertInto('studyReview')
                .values({
                    studyJobId: job.id,
                    report: null,
                    summaryStartedAt: new Date(Date.now() - 15 * 60_000),
                })
                .execute()

            const result = actionResult(await regenerateStudyReviewAction({ studyJobId: job.id }))

            expect(result.status).toBe('restarted')
            expect(enqueuedJobs()).toEqual([{ job: 'study-review', payload: { studyJobId: job.id, round: 1 } }])
            const remaining = await db
                .selectFrom('studyReview')
                .select('id')
                .where('studyJobId', '=', job.id)
                .executeTakeFirst()
            expect(remaining).toBeUndefined()
        })
    })
})

describe('draft code files are private to the Research Lab (OTTER-596)', () => {
    const seedCodeFile = async (studyId: string) => {
        const job = await insertTestJob(studyId)
        await db
            .insertInto('studyJobFile')
            .values({ studyJobId: job.id, name: 'main.r', path: `code/${studyId}/main.r`, fileType: 'MAIN-CODE' })
            .execute()
        return job.id
    }

    test('data-org member cannot fetch a code file for an unsubmitted draft', async () => {
        const { enclave, studyId } = await createTestProposalDraft({ enclaveSlug: 'otter596-code-draft-enclave' })
        const studyJobId = await seedCodeFile(studyId)

        await mockSessionWithTestData({ orgSlug: enclave.slug, orgType: 'enclave' })
        vi.spyOn(logger, 'error').mockImplementation(() => undefined)

        const result = await fetchStudyJobCodeFileAction({ studyJobId, fileName: 'main.r' })
        expect(result).toMatchObject({
            error: expect.objectContaining({ permission_denied: expect.any(String) }),
        })
    })

    test('data-org member can fetch a code file once the study is submitted', async () => {
        const { enclave, studyId } = await createTestProposalDraft({ enclaveSlug: 'otter596-code-submitted-enclave' })
        const studyJobId = await seedCodeFile(studyId)
        await setTestStudyStatus(studyId, 'PENDING-REVIEW')

        await mockSessionWithTestData({ orgSlug: enclave.slug, orgType: 'enclave' })
        const result = actionResult(await fetchStudyJobCodeFileAction({ studyJobId, fileName: 'main.r' }))
        expect(result).toMatchObject({ fileName: 'main.r' })
    })
})

describe('job subjects carry ids only (MA-6)', () => {
    const permissionDenied = (result: unknown) =>
        (result as { error: { permission_denied: string } }).error.permission_denied

    const seedCodeJob = async () => {
        const enclave = await insertTestOrg({ slug: 'ma6-enclave', type: 'enclave' })
        const lab = await insertTestOrg({ slug: 'ma6-lab', type: 'lab' })
        const { study, job } = await insertTestStudyJobData({
            org: enclave,
            submittedByOrg: lab,
            title: 'Confidential cohort study',
            jobStatus: 'CODE-SUBMITTED',
        })
        const path = `code/${study.id}/confidential-main.r`
        await db
            .insertInto('studyJobFile')
            .values({ studyJobId: job.id, name: 'main.r', path, fileType: 'MAIN-CODE' })
            .execute()
        return { enclave, lab, study, job, path }
    }

    test('a refused caller of fetchStudyJobCodeFileAction gets no title or file path', async () => {
        const { study, job, path } = await seedCodeJob()
        await mockSessionWithTestData({ orgType: 'lab' })
        vi.spyOn(logger, 'warn').mockImplementation(() => undefined)

        const denied = permissionDenied(await fetchStudyJobCodeFileAction({ studyJobId: job.id, fileName: 'main.r' }))

        expect(denied).not.toContain(job.id)
        expect(denied).not.toContain(study.title)
        expect(denied).not.toContain(path)

        const warning = String(vi.mocked(logger.warn).mock.calls[0][0])
        expect(warning).toContain(job.id)
        expect(warning).not.toContain(study.title)
        expect(warning).not.toContain(path)
    })

    test('an SI admin outside both orgs can still fetch a code file', async () => {
        const { job } = await seedCodeJob()
        await mockSessionWithTestData({ isSiAdmin: true })

        expect(
            actionResult(await fetchStudyJobCodeFileAction({ studyJobId: job.id, fileName: 'main.r' })),
        ).toMatchObject({ fileName: 'main.r' })
    })

    test('an unknown job keeps its not-found text', async () => {
        await mockSessionWithTestData({ orgType: 'enclave' })
        const studyJobId = '00000000-0000-7000-8000-000000000000'

        expect(await fetchStudyJobCodeFileAction({ studyJobId, fileName: 'main.r' })).toEqual({
            error: { user: `job for study job id ${studyJobId} was not found` },
        })
    })

    test('an unknown study on fetchLabPublicKeysAction is not found', async () => {
        await mockSessionWithTestData({ orgType: 'enclave' })

        expect(await fetchLabPublicKeysAction({ studyId: '00000000-0000-7000-8000-000000000000' })).toEqual({
            error: { user: 'study was not found' },
        })
    })
})
