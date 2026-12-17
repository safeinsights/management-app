import * as aws from '@/server/aws'
import {
    actionResult,
    buildFeedback,
    captureStudyEvents,
    cleanupWorkspaceDirs,
    createTestProposalDraft,
    createWorkspaceDir,
    db,
    expectStudyJobRecords,
    getAuditEntries,
    insertTestCodeEnv,
    type InsertTestCodeEnvOptions,
    insertTestJobStatus,
    insertTestOrg,
    insertTestCodeResubmissionNote,
    insertTestStudyAgreement,
    insertTestBaselineJob,
    insertTestStudyJobData,
    seedAcknowledgedStudyAgreement,
    insertTestStudyOnly,
    isUnreadOnMyStudies,
    isUnreadOnOrgDashboard,
    mockSessionWithTestData,
    postHogCaptures,
    renameTestOrg,
    setTestStudyStatus,
    stampStudyOpened,
    studyOpenedAt,
    writeWorkspaceFiles,
    insertTestUser,
} from '@/tests/unit.helpers'
import { RESUBMIT_NOTE_MAX_CHARACTERS } from '@/schema/resubmission-note'
import { submitCodeReviewDecisionAction } from '@/server/actions/code-review.actions'
import { submitProposalReviewAction } from '@/server/actions/proposal-review.actions'
import { fetchNavUnreadAction } from '@/server/actions/study-dashboard.actions'
import type { StudyJobStatus } from '@/database/types'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { SendMessageCommand } from '@aws-sdk/client-sqs'
import { deliver } from '@/server/mailgun'
import { CLERK_ADMIN_ORG_SLUG } from '@/lib/types'
import logger from '@/lib/logger'
import {
    getDraftStudyAction,
    onSaveDraftStudyAction,
    onUpdateDraftStudyAction,
    finalizeStudySubmissionAction,
} from '@/server/actions/study-proposal.actions'
import {
    resubmitProposalAction,
    saveProposalResubmissionNoteDraftAction,
} from '@/server/actions/proposal-resubmission.actions'
import {
    resubmitStudyCodeAction,
    saveCodeResubmissionNoteDraftAction,
    submitStudyCodeAction,
} from '@/server/actions/study-code.actions'
import { STUDY_TITLE_BLANK_ERROR, STUDY_TITLE_OVER_LIMIT_ERROR } from '@/schema/study-request'
import { purgeProposalYjsDocsBeforeAt } from '@/server/db/yjs-cleanup'
import {
    fetchCodeEnvForStudyId,
    fetchCodeEnvForStudyIdOrNull,
    getStudyReviewForJob,
    latestJobForStudy,
} from '@/server/db/queries'
import { ensureRoundJobForLaunch, ensureRoundJobForUpload } from '@/server/db/mutations'
import { studyCodeStateFor } from '@/server/study-code-gate'
import { resolvePillId } from '@/lib/study-screen'
import { lexicalJson, lexicalToText } from '@/lib/lexical'
import { codeResubmissionNoteDocNameForVersion, codeReviewFeedbackDocName } from '@/lib/collaboration-documents'
import { pathForStudyJobCodeFile } from '@/lib/paths'
import { flushDeferred } from '@/tests/vitest.setup'
import { stubJobQueue } from '@/tests/job-queue.helpers'

vi.mock('@/server/aws', async () => {
    const actual = await vi.importActual('@/server/aws')
    return {
        ...actual,
        createSignedUploadUrl: vi.fn().mockResolvedValue('test-signed-url'),
        deleteFolderContents: vi.fn(),
        storeS3File: vi.fn(),
    }
})

// Spread the real module: mailer reads SI_EMAIL from it, and a bare `deliver` mock makes that throw.
vi.mock(import('@/server/mailgun'), async (importOriginal) => ({
    ...(await importOriginal()),
    deliver: vi.fn(),
}))

const deliverMock = deliver as unknown as Mock

const workspaceRoots: string[] = []

const insertStatus = (studyJobId: string, status: StudyJobStatus) => insertTestJobStatus(studyJobId, status)

// The code-round gate refuses with an ActionFailure keyed 'code', so the message arrives as an
// object rather than the plain string most of these actions return.
const expectCodeLocked = (result: unknown) =>
    expect(result).toMatchObject({ error: { code: expect.stringContaining('submitted for review') } })

describe('Request Study Actions', () => {
    beforeEach(() => {
        delete process.env.CODER_FILES
    })

    afterEach(async () => {
        await cleanupWorkspaceDirs(workspaceRoots)
    })

    it('onSaveDraftStudyAction creates a draft study', async () => {
        const enclave = await insertTestOrg({ type: 'enclave', slug: 'test-draft' })

        const lab = await insertTestOrg({ slug: `${enclave.slug}-lab`, type: 'lab' })
        const { user } = await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

        const studyInfo = {
            title: 'Test Draft Study',
            piName: 'Test PI',
            language: 'R' as const,
        }

        const result = actionResult(
            await onSaveDraftStudyAction({
                orgSlug: enclave.slug,
                studyInfo,
                submittingOrgSlug: lab.slug,
            }),
        )

        expect(result.studyId).toBeDefined()

        const study = await db
            .selectFrom('study')
            .selectAll('study')
            .where('id', '=', result.studyId)
            .executeTakeFirst()
        expect(study).toBeDefined()
        expect(study?.title).toEqual(studyInfo.title)
        expect(study?.status).toEqual('DRAFT')

        await flushDeferred()
        expect(postHogCaptures()).toContainEqual({
            distinctId: user.id,
            event: 'study_created',
            properties: expect.objectContaining({
                study_id: result.studyId,
                do_id: enclave.id,
                lab_id: lab.id,
                is_test_study: false,
                user_role: 'researcher',
                programming_language: 'R',
            }),
        })
    })

    it('onSaveDraftStudyAction rejects a submitting lab the caller does not belong to', async () => {
        const enclave = await insertTestOrg({ type: 'enclave', slug: 'foreign-submit' })
        const victimLab = await insertTestOrg({ slug: `${enclave.slug}-lab`, type: 'lab' })
        const callersLab = await insertTestOrg({ slug: 'foreign-submit-callers-lab', type: 'lab' })
        await mockSessionWithTestData({ orgSlug: callersLab.slug, orgType: 'lab' })

        const result = await onSaveDraftStudyAction({
            orgSlug: enclave.slug,
            studyInfo: { title: 'Smuggled', piName: 'PI', language: 'R' as const },
            submittingOrgSlug: victimLab.slug,
        })

        expect(result).toMatchObject({
            error: expect.objectContaining({ permission_denied: expect.any(String) }),
        })

        const smuggled = await db
            .selectFrom('study')
            .selectAll('study')
            .where('submittedByOrgId', '=', victimLab.id)
            .executeTakeFirst()
        expect(smuggled).toBeUndefined()
    })

    describe('code env snapshot', () => {
        const studySnapshot = async (studyId: string) =>
            (await db.selectFrom('study').select('codeEnvSnapshot').where('id', '=', studyId).executeTakeFirstOrThrow())
                .codeEnvSnapshot

        // Every insert in a test shares one transaction and so one now(); backdating gives an order.
        const insertOlderCodeEnv = async (options: InsertTestCodeEnvOptions) => {
            const codeEnv = await insertTestCodeEnv(options)
            await db
                .updateTable('orgCodeEnv')
                .set({ createdAt: new Date(Date.now() - 60_000) })
                .where('id', '=', codeEnv.id)
                .execute()
            return codeEnv
        }

        const saveDraft = async (enclaveSlug: string, labSlug: string, language: 'R' | 'PYTHON') =>
            actionResult(
                await onSaveDraftStudyAction({
                    orgSlug: enclaveSlug,
                    studyInfo: { title: 'Snapshot Study', piName: 'PI', language },
                    submittingOrgSlug: labSlug,
                }),
            ).studyId

        it('freezes the newest non-testing code env for the language, image included, when the study is created', async () => {
            const enclave = await insertTestOrg({ type: 'enclave', slug: 'snapshot-create' })
            const lab = await insertTestOrg({ slug: `${enclave.slug}-lab`, type: 'lab' })
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            const older = await insertOlderCodeEnv({ orgId: enclave.id, language: 'R', url: 'example.com/r:older' })
            const chosen = await insertTestCodeEnv({
                orgId: enclave.id,
                language: 'R',
                url: 'example.com/r:chosen',
                commandLines: { r: 'Rscript --chosen %f' },
                environment: [{ name: 'K', value: 'chosen' }],
            })
            await insertTestCodeEnv({ orgId: enclave.id, language: 'R', isTesting: true, url: 'example.com/r:testing' })
            await insertTestCodeEnv({ orgId: enclave.id, language: 'PYTHON', url: 'example.com/python:1' })

            const studyId = await saveDraft(enclave.slug, lab.slug, 'R')
            expect(await studySnapshot(studyId)).toEqual({
                id: chosen.id,
                language: 'R',
                url: 'example.com/r:chosen',
                settings: { environment: [{ name: 'K', value: 'chosen' }] },
                commandLines: { r: 'Rscript --chosen %f' },
            })
            expect(older.id).not.toBe(chosen.id)

            // The data partner edits the chosen env in place, then adds a newer one that replaces it.
            await db
                .updateTable('orgCodeEnv')
                .set({
                    url: 'example.com/r:edited',
                    commandLines: { r: 'Rscript --edited %f' },
                    settings: { environment: [{ name: 'K', value: 'edited' }] },
                    identifier: 'renamed',
                    starterCodeFileNames: ['edited.R'],
                })
                .where('id', '=', chosen.id)
                .execute()
            await db
                .updateTable('orgCodeEnv')
                .set({ createdAt: new Date(Date.now() - 30_000) })
                .where('id', '=', chosen.id)
                .execute()
            await insertTestCodeEnv({ orgId: enclave.id, language: 'R', url: 'example.com/r:replacement' })

            const codeEnv = await fetchCodeEnvForStudyId(studyId, db)
            expect(codeEnv).toMatchObject({
                id: chosen.id,
                url: 'example.com/r:chosen',
                commandLines: { r: 'Rscript --chosen %f' },
                settings: { environment: [{ name: 'K', value: 'chosen' }] },
                // Not frozen: read as they are now, because the edit replaced the starter code files in S3.
                identifier: 'renamed',
                starterCodeFileNames: ['edited.R'],
                slug: enclave.slug,
                orgId: enclave.id,
            })
        })

        it('stores null when the data partner has no code env for the language, and then reads the live env', async () => {
            const enclave = await insertTestOrg({ type: 'enclave', slug: 'snapshot-none' })
            const lab = await insertTestOrg({ slug: `${enclave.slug}-lab`, type: 'lab' })
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
            await insertTestCodeEnv({ orgId: enclave.id, language: 'R' })

            const studyId = await saveDraft(enclave.slug, lab.slug, 'PYTHON')
            expect(await studySnapshot(studyId)).toBeNull()
            expect(await fetchCodeEnvForStudyIdOrNull(studyId, db)).toBeNull()

            const added = await insertTestCodeEnv({
                orgId: enclave.id,
                language: 'PYTHON',
                url: 'example.com/python:added',
            })
            expect(await fetchCodeEnvForStudyId(studyId, db)).toMatchObject({
                id: added.id,
                url: 'example.com/python:added',
            })
        })

        it('falls back to the current code env once the frozen one is deleted', async () => {
            const enclave = await insertTestOrg({ type: 'enclave', slug: 'snapshot-deleted' })
            const lab = await insertTestOrg({ slug: `${enclave.slug}-lab`, type: 'lab' })
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
            const frozen = await insertOlderCodeEnv({ orgId: enclave.id, language: 'R', url: 'example.com/r:frozen' })

            const studyId = await saveDraft(enclave.slug, lab.slug, 'R')
            const current = await insertTestCodeEnv({ orgId: enclave.id, language: 'R', url: 'example.com/r:current' })
            await db.deleteFrom('orgCodeEnv').where('id', '=', frozen.id).execute()

            expect((await studySnapshot(studyId))?.id).toBe(frozen.id)
            expect(await fetchCodeEnvForStudyId(studyId, db)).toMatchObject({
                id: current.id,
                url: 'example.com/r:current',
                identifier: current.identifier,
            })
        })

        it('re-snapshots only when a draft changes language', async () => {
            const enclave = await insertTestOrg({ type: 'enclave', slug: 'snapshot-language' })
            const lab = await insertTestOrg({ slug: `${enclave.slug}-lab`, type: 'lab' })
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
            const rEnv = await insertTestCodeEnv({ orgId: enclave.id, language: 'R', url: 'example.com/r:1' })
            await insertTestCodeEnv({ orgId: enclave.id, language: 'PYTHON', url: 'example.com/python:1' })

            const studyId = await saveDraft(enclave.slug, lab.slug, 'R')
            await db.updateTable('orgCodeEnv').set({ url: 'example.com/r:2' }).where('id', '=', rEnv.id).execute()

            actionResult(await onUpdateDraftStudyAction({ studyId, studyInfo: { title: 'Renamed', language: 'R' } }))
            expect((await studySnapshot(studyId))?.url).toBe('example.com/r:1')

            actionResult(await onUpdateDraftStudyAction({ studyId, studyInfo: { language: 'PYTHON' } }))
            expect((await studySnapshot(studyId))?.url).toBe('example.com/python:1')

            actionResult(await onUpdateDraftStudyAction({ studyId, studyInfo: { language: 'R' } }))
            expect((await studySnapshot(studyId))?.url).toBe('example.com/r:2')
        })
    })

    it('finalizeStudySubmissionAction converts a draft to PENDING-REVIEW', async () => {
        const enclave = await insertTestOrg({ type: 'enclave', slug: 'test-submit' })

        const lab = await insertTestOrg({ slug: `${enclave.slug}-lab`, type: 'lab' })
        await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

        const draftResult = actionResult(
            await onSaveDraftStudyAction({
                orgSlug: enclave.slug,
                studyInfo: {
                    title: 'Test Study',
                    piName: 'Test PI',
                    language: 'R' as const,
                },
                submittingOrgSlug: lab.slug,
            }),
        )

        let study = await db
            .selectFrom('study')
            .selectAll('study')
            .where('id', '=', draftResult.studyId)
            .executeTakeFirst()
        expect(study?.status).toEqual('DRAFT')

        await insertTestBaselineJob(draftResult.studyId)

        actionResult(await finalizeStudySubmissionAction({ studyId: draftResult.studyId }))

        study = await db.selectFrom('study').selectAll('study').where('id', '=', draftResult.studyId).executeTakeFirst()
        expect(study?.status).toEqual('PENDING-REVIEW')
    })

    // The worker reads the round from its own connection, so a message sent from inside the
    // transaction names code that is not visible yet and the round is discarded (OTTER-799).
    it('finalizeStudySubmissionAction queues the review only once the submission has committed', async () => {
        const enclave = await insertTestOrg({ type: 'enclave', slug: 'test-review-after-commit' })
        const lab = await insertTestOrg({ slug: `${enclave.slug}-lab`, type: 'lab' })
        await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
        const draft = actionResult(
            await onSaveDraftStudyAction({
                orgSlug: enclave.slug,
                studyInfo: { title: 'Queued after commit', piName: 'PI', language: 'R' as const },
                submittingOrgSlug: lab.slug,
            }),
        )
        const { id: studyJobId } = await insertTestBaselineJob(draft.studyId)
        // Code uploaded with the proposal, the old way, which is the only code that goes to review with it.
        await db
            .insertInto('studyJobFile')
            .values({ studyJobId, name: 'main.R', path: `test/${studyJobId}/code/main.R`, fileType: 'MAIN-CODE' })
            .execute()

        const visibleWhenSent: boolean[] = []
        const queue = stubJobQueue()
        queue.on(SendMessageCommand).callsFake(async () => {
            const submitted = await db
                .selectFrom('jobStatusChange')
                .select('id')
                .where('studyJobId', '=', studyJobId)
                .where('status', '=', 'CODE-SUBMITTED')
                .executeTakeFirst()
            visibleWhenSent.push(submitted != null)
            return {}
        })

        actionResult(await finalizeStudySubmissionAction({ studyId: draft.studyId }))

        // The review and the two proposal emails (OTTER-855) all leave after the commit.
        expect(visibleWhenSent).toEqual([true, true, true])
    })

    it('finalizeStudySubmissionAction leaves a job from exploring example data as a draft round', async () => {
        const enclave = await insertTestOrg({ type: 'enclave', slug: 'test-explored-draft' })
        const lab = await insertTestOrg({ slug: `${enclave.slug}-lab`, type: 'lab' })
        await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
        const draft = actionResult(
            await onSaveDraftStudyAction({
                orgSlug: enclave.slug,
                studyInfo: { title: 'Explored before submitting', piName: 'PI', language: 'R' as const },
                submittingOrgSlug: lab.slug,
            }),
        )
        // What launching the IDE from Explore example data leaves behind: a round job, no code files.
        const { id: studyJobId } = await insertTestBaselineJob(draft.studyId)

        actionResult(await finalizeStudySubmissionAction({ studyId: draft.studyId }))

        const statuses = await db
            .selectFrom('jobStatusChange')
            .select('status')
            .where('studyJobId', '=', studyJobId)
            .execute()
        expect(statuses.map((s) => s.status)).toEqual(['INITIATED'])
    })

    it('submission flow works with Python language', async () => {
        const enclave = await insertTestOrg({ type: 'enclave', slug: 'test-python' })
        const lab = await insertTestOrg({ slug: `${enclave.slug}-lab`, type: 'lab' })
        await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

        const draftResult = actionResult(
            await onSaveDraftStudyAction({
                orgSlug: enclave.slug,
                studyInfo: {
                    title: 'Python Study',
                    piName: 'Test PI',
                    language: 'PYTHON' as const,
                },
                submittingOrgSlug: lab.slug,
            }),
        )

        await insertTestBaselineJob(draftResult.studyId)

        actionResult(await finalizeStudySubmissionAction({ studyId: draftResult.studyId }))

        const study = await db
            .selectFrom('study')
            .selectAll('study')
            .where('id', '=', draftResult.studyId)
            .executeTakeFirst()
        expect(study?.language).toEqual('PYTHON')
        expect(study?.status).toEqual('PENDING-REVIEW')
    })

    const submitDraftProposal = async (slugPrefix: string) => {
        const siOrg = await insertTestOrg({ slug: CLERK_ADMIN_ORG_SLUG, type: 'enclave' })
        await insertTestUser({ org: { id: siOrg.id, slug: siOrg.slug, type: 'enclave' }, isAdmin: true })
        const enclave = await insertTestOrg({ type: 'enclave', slug: slugPrefix })
        await insertTestUser({ org: { id: enclave.id, slug: enclave.slug, type: 'enclave' } })
        const lab = await insertTestOrg({ slug: `${slugPrefix}-lab`, type: 'lab' })
        await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

        const draft = actionResult(
            await onSaveDraftStudyAction({
                orgSlug: enclave.slug,
                studyInfo: { title: 'Agreement Email Test', piName: 'PI', language: 'R' as const },
                submittingOrgSlug: lab.slug,
            }),
        )
        return draft.studyId
    }

    const SLA_NOTICE = expect.objectContaining({ template: 'vb - sla notice' })

    // SHRMP-328: submission, not approval, is when SafeInsights is asked to draw the agreement up.
    it('finalizeStudySubmissionAction asks SafeInsights to prepare the Study Agreement', async () => {
        const studyId = await submitDraftProposal('sla-on-submit')

        actionResult(await finalizeStudySubmissionAction({ studyId }))
        await flushDeferred()

        expect(deliverMock).toHaveBeenCalledWith(SLA_NOTICE)
    })

    // Resubmission after CHANGE-REQUESTED comes back through this same action.
    it('finalizeStudySubmissionAction asks for the Study Agreement once, not again on resubmission', async () => {
        const studyId = await submitDraftProposal('sla-once')

        actionResult(await finalizeStudySubmissionAction({ studyId }))
        await flushDeferred()
        expect(deliverMock).toHaveBeenCalledWith(SLA_NOTICE)

        deliverMock.mockClear()
        await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
        actionResult(await finalizeStudySubmissionAction({ studyId }))
        await flushDeferred()

        expect(deliverMock).toHaveBeenCalledWith(expect.objectContaining({ template: 'vb - new research proposal' }))
        expect(deliverMock).not.toHaveBeenCalledWith(SLA_NOTICE)
    })

    // The worker reads the audit rows the app writes in after(), so the resubmission is decided here.
    it('finalizeStudySubmissionAction queues no Study Agreement request on resubmission', async () => {
        const studyId = await submitDraftProposal('sla-once-queued')
        const queue = stubJobQueue()

        actionResult(await finalizeStudySubmissionAction({ studyId }))
        await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
        actionResult(await finalizeStudySubmissionAction({ studyId }))

        const emails = queue
            .commandCalls(SendMessageCommand)
            .map((call) => JSON.parse(call.args[0].input.MessageBody!))
            .filter((message) => message.job === 'study-email')
            .map((message) => message.payload.email)
        expect(emails).toEqual([
            'sendStudyProposalEmails',
            'sendStudyAgreementPreparationEmail',
            'sendStudyProposalEmails',
        ])
    })

    it('finalizeStudySubmissionAction asks for no Study Agreement once one has been drafted', async () => {
        const studyId = await submitDraftProposal('sla-already-drafted')
        await insertTestStudyAgreement({ studyId, published: false })

        actionResult(await finalizeStudySubmissionAction({ studyId }))
        await flushDeferred()

        expect(deliverMock).toHaveBeenCalledWith(expect.objectContaining({ template: 'vb - new research proposal' }))
        expect(deliverMock).not.toHaveBeenCalledWith(SLA_NOTICE)
    })

    it('finalizeStudySubmissionAction asks for no Study Agreement on a test study', async () => {
        const studyId = await submitDraftProposal('sla-on-submit-test')
        await db.updateTable('study').set({ isTestStudy: true }).where('id', '=', studyId).execute()

        actionResult(await finalizeStudySubmissionAction({ studyId }))
        await flushDeferred()

        expect(deliverMock).toHaveBeenCalledWith(expect.objectContaining({ template: 'vb - new research proposal' }))
        expect(deliverMock).not.toHaveBeenCalledWith(SLA_NOTICE)
    })

    it('finalizeStudySubmissionAction records a first submission for DRAFT studies', async () => {
        const enclave = await insertTestOrg({ type: 'enclave', slug: 'test-evt-draft' })
        const lab = await insertTestOrg({ slug: `${enclave.slug}-lab`, type: 'lab' })
        const { user } = await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

        const draftResult = actionResult(
            await onSaveDraftStudyAction({
                orgSlug: enclave.slug,
                studyInfo: { title: 'Draft Event Test', piName: 'PI', language: 'R' as const },
                submittingOrgSlug: lab.slug,
            }),
        )

        actionResult(await finalizeStudySubmissionAction({ studyId: draftResult.studyId }))

        const auditEntries = await getAuditEntries(draftResult.studyId, 'STUDY')

        expect(auditEntries).toContainEqual({
            eventType: 'CREATED',
            recordType: 'STUDY',
            recordId: draftResult.studyId,
            userId: user.id,
        })
        expect(auditEntries).not.toContainEqual(
            expect.objectContaining({
                eventType: 'UPDATED',
                recordId: draftResult.studyId,
            }),
        )

        await flushDeferred()
        expect(postHogCaptures()).toContainEqual({
            distinctId: user.id,
            event: 'study_proposal_submitted',
            properties: expect.objectContaining({ study_id: draftResult.studyId, is_resubmission: false }),
        })
    })

    it('finalizeStudySubmissionAction rejects APPROVED studies', async () => {
        const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
        const { study } = await insertTestStudyJobData({ org, researcherId: user.id, studyStatus: 'APPROVED' })

        const result = await finalizeStudySubmissionAction({ studyId: study.id })

        expect(result).toEqual({ error: { submission: 'Proposal has already been submitted' } })

        const unchanged = await db
            .selectFrom('study')
            .select(['status'])
            .where('id', '=', study.id)
            .executeTakeFirstOrThrow()
        expect(unchanged.status).toBe('APPROVED')
    })

    it('finalizeStudySubmissionAction rejects a DRAFT whose title was never set', async () => {
        const { studyId } = await createTestProposalDraft({ enclaveSlug: 'finalize-untitled' })
        await db.updateTable('study').set({ title: null }).where('id', '=', studyId).execute()

        const result = await finalizeStudySubmissionAction({ studyId })

        expect(result).toEqual({ error: { title: STUDY_TITLE_BLANK_ERROR } })

        const unchanged = await db
            .selectFrom('study')
            .select(['status'])
            .where('id', '=', studyId)
            .executeTakeFirstOrThrow()
        expect(unchanged.status).toBe('DRAFT')
    })

    describe('OpenStax Proposal Flow (Step 2)', () => {
        it('creates draft with step 1 fields, updates with proposal fields, and submits', async () => {
            const enclave = await insertTestOrg({ type: 'enclave', slug: 'test-openstax-flow' })
            const lab = await insertTestOrg({ slug: `${enclave.slug}-lab`, type: 'lab' })
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            const draftResult = actionResult(
                await onSaveDraftStudyAction({
                    orgSlug: enclave.slug,
                    studyInfo: {
                        title: 'Set on Step 1',
                        language: 'PYTHON' as const,
                    },
                    submittingOrgSlug: lab.slug,
                }),
            )

            expect(draftResult.studyId).toBeDefined()

            let study = await db
                .selectFrom('study')
                .selectAll('study')
                .where('id', '=', draftResult.studyId)
                .executeTakeFirst()
            expect(study?.status).toEqual('DRAFT')
            expect(study?.language).toEqual('PYTHON')
            expect(study?.title).toEqual('Set on Step 1')

            const proposalFields = {
                title: 'Impact of Highlighting on Learning',
                piName: 'Dr. Research Lead',
                datasets: ['openstax-calculus', 'openstax-physics'],
                researchQuestions: lexicalJson('How does highlighting affect retention?'),
                projectSummary: lexicalJson('This study examines highlighting patterns.'),
                impact: lexicalJson('Findings will inform textbook design.'),
                additionalNotes: lexicalJson('Timeline is Q1 2025.'),
            }

            actionResult(
                await onUpdateDraftStudyAction({
                    studyId: draftResult.studyId,
                    studyInfo: proposalFields,
                }),
            )

            study = await db
                .selectFrom('study')
                .selectAll('study')
                .where('id', '=', draftResult.studyId)
                .executeTakeFirst()
            expect(study?.title).toEqual(proposalFields.title)
            expect(study?.piName).toEqual(proposalFields.piName)
            expect(study?.datasets).toEqual(proposalFields.datasets)
            expect(study?.researchQuestions).toEqual(JSON.parse(proposalFields.researchQuestions))
            expect(study?.projectSummary).toEqual(JSON.parse(proposalFields.projectSummary))
            expect(study?.impact).toEqual(JSON.parse(proposalFields.impact))
            expect(study?.additionalNotes).toEqual(JSON.parse(proposalFields.additionalNotes))
            expect(study?.status).toEqual('DRAFT')

            actionResult(await finalizeStudySubmissionAction({ studyId: draftResult.studyId }))

            study = await db
                .selectFrom('study')
                .selectAll('study')
                .where('id', '=', draftResult.studyId)
                .executeTakeFirst()
            expect(study?.status).toEqual('PENDING-REVIEW')
        })
    })

    describe('Multi-user proposal collaboration (OTTER-497)', () => {
        it('finalizeStudySubmissionAction names the submitter and the DO org on its event', async () => {
            const { enclave, studyId } = await createTestProposalDraft({
                enclaveSlug: 'test-otter-497-meta',
                studyInfo: { title: 'Meta' },
            })
            const events = captureStudyEvents()

            actionResult(await finalizeStudySubmissionAction({ studyId }))

            expect(events.events).toContainEqual(
                expect.objectContaining({
                    change: 'proposal-submitted',
                    orgName: enclave.name,
                    submittedBy: { name: expect.stringMatching(/.+/) },
                }),
            )
        })

        it('finalizeStudySubmissionAction is first-submit-wins: second concurrent caller fails', async () => {
            const { studyId } = await createTestProposalDraft({
                enclaveSlug: 'test-otter-497-race',
                studyInfo: { title: 'Race' },
            })

            const [first, second] = await Promise.all([
                finalizeStudySubmissionAction({ studyId }),
                finalizeStudySubmissionAction({ studyId }),
            ])

            const successes = [first, second].filter((r) => !('error' in r))
            const failures = [first, second].filter((r) => 'error' in r)

            expect(successes).toHaveLength(1)
            expect(failures).toHaveLength(1)
            expect((failures[0] as { error: unknown }).error).toMatchObject({
                submission: expect.stringMatching(/already been submitted/i),
            })

            const study = await db
                .selectFrom('study')
                .selectAll('study')
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(study.status).toBe('PENDING-REVIEW')
        })

        it('finalizeStudySubmissionAction transitions CHANGE-REQUESTED → PENDING-REVIEW', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org })

            await setTestStudyStatus(study.id, 'CHANGE-REQUESTED')

            const result = actionResult(await finalizeStudySubmissionAction({ studyId: study.id }))
            expect(result.studyId).toBe(study.id)

            const updated = await db
                .selectFrom('study')
                .select(['status'])
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(updated.status).toBe('PENDING-REVIEW')

            await flushDeferred()
            expect(postHogCaptures()).toContainEqual({
                distinctId: user.id,
                event: 'study_proposal_submitted',
                properties: expect.objectContaining({ study_id: study.id, is_resubmission: true }),
            })
        })

        it('finalizeStudySubmissionAction rejects callers outside the submitting lab', async () => {
            const enclave = await insertTestOrg({ type: 'enclave', slug: 'test-otter-497-cross-lab' })
            const labA = await insertTestOrg({ slug: `${enclave.slug}-lab-a`, type: 'lab' })
            const labB = await insertTestOrg({ slug: `${enclave.slug}-lab-b`, type: 'lab' })

            await mockSessionWithTestData({ orgSlug: labA.slug, orgType: 'lab' })
            const draftResult = actionResult(
                await onSaveDraftStudyAction({
                    orgSlug: enclave.slug,
                    studyInfo: { title: 'Cross-lab', piName: 'PI', language: 'R' as const },
                    submittingOrgSlug: labA.slug,
                }),
            )

            await mockSessionWithTestData({ orgSlug: labB.slug, orgType: 'lab' })
            const result = await finalizeStudySubmissionAction({ studyId: draftResult.studyId })

            expect(result).toHaveProperty('error')
            const study = await db
                .selectFrom('study')
                .select(['status'])
                .where('id', '=', draftResult.studyId)
                .executeTakeFirstOrThrow()
            expect(study.status).toBe('DRAFT')
        })

        it('finalizeStudySubmissionAction deletes proposal-* yjs_document rows so re-edit reseeds from study columns', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            await setTestStudyStatus(study.id, 'DRAFT')

            await db
                .insertInto('yjsDocument')
                .values([
                    {
                        name: `proposal-${study.id}-fields`,
                        studyId: study.id,
                        data: Buffer.from([0]),
                    },
                    {
                        name: `proposal-${study.id}-research-questions`,
                        studyId: study.id,
                        data: Buffer.from([0]),
                    },
                    {
                        name: `review-feedback-${study.id}-v1`,
                        studyId: study.id,
                        data: Buffer.from([0]),
                    },
                ])
                .execute()

            actionResult(await finalizeStudySubmissionAction({ studyId: study.id }))

            const remaining = await db
                .selectFrom('yjsDocument')
                .select(['name'])
                .where('studyId', '=', study.id)
                .execute()
            const remainingNames = remaining.map((r) => r.name).sort()
            expect(remainingNames).toEqual([`review-feedback-${study.id}-v1`])
        })

        it('purgeProposalYjsDocsBeforeAt deletes only rows whose updatedAt predates the bound', async () => {
            const { org } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org })

            const before = new Date('2026-01-01T00:00:00Z')
            const after = new Date('2026-01-01T00:00:10Z')

            await db
                .insertInto('yjsDocument')
                .values({
                    name: `proposal-${study.id}-fields`,
                    studyId: study.id,
                    data: Buffer.from([0]),
                    updatedAt: before,
                })
                .execute()

            await db
                .insertInto('yjsDocument')
                .values({
                    name: `proposal-${study.id}-research-questions`,
                    studyId: study.id,
                    data: Buffer.from([0]),
                    updatedAt: after,
                })
                .execute()

            await purgeProposalYjsDocsBeforeAt(db, { studyId: study.id, beforeAt: before })

            const remaining = await db
                .selectFrom('yjsDocument')
                .select(['name'])
                .where('studyId', '=', study.id)
                .execute()
            expect(remaining.map((r) => r.name)).toEqual([`proposal-${study.id}-research-questions`])
        })

        it('onUpdateDraftStudyAction allows another lab member to edit a CHANGE-REQUESTED draft', async () => {
            const { lab, studyId } = await createTestProposalDraft({
                enclaveSlug: 'test-otter-497-coauthor',
                studyInfo: { title: 'Original' },
            })

            await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')

            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            actionResult(
                await onUpdateDraftStudyAction({
                    studyId,
                    studyInfo: { title: 'Coauthored', piName: 'PI', language: 'R' as const },
                }),
            )

            const updated = await db
                .selectFrom('study')
                .select(['title', 'status'])
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(updated.title).toBe('Coauthored')
            expect(updated.status).toBe('CHANGE-REQUESTED')
        })

        it('onUpdateDraftStudyAction allows another lab member to edit a DRAFT', async () => {
            const { lab, studyId } = await createTestProposalDraft({
                enclaveSlug: 'test-otter-497-draft-coauthor',
                studyInfo: { title: 'Original DRAFT' },
            })

            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
            actionResult(
                await onUpdateDraftStudyAction({
                    studyId,
                    studyInfo: { title: 'Coauthored DRAFT', piName: 'PI', language: 'R' as const },
                }),
            )

            const updated = await db
                .selectFrom('study')
                .select(['title', 'status'])
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(updated.title).toBe('Coauthored DRAFT')
            expect(updated.status).toBe('DRAFT')
        })

        it('onUpdateDraftStudyAction rejects a cross-lab user on DRAFT', async () => {
            const { enclave, studyId } = await createTestProposalDraft({
                enclaveSlug: 'test-otter-497-update-cross-draft',
                studyInfo: { title: 'LabA Draft' },
            })
            const labB = await insertTestOrg({ slug: `${enclave.slug}-lab-b`, type: 'lab' })

            await mockSessionWithTestData({ orgSlug: labB.slug, orgType: 'lab' })
            const result = await onUpdateDraftStudyAction({
                studyId,
                studyInfo: { title: 'Hijacked', piName: 'PI', language: 'R' as const },
            })
            expect(result).toHaveProperty('error')

            const after = await db
                .selectFrom('study')
                .select(['title'])
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(after.title).toBe('LabA Draft')
        })

        it('onUpdateDraftStudyAction rejects a cross-lab user on CHANGE-REQUESTED', async () => {
            const { enclave, studyId } = await createTestProposalDraft({
                enclaveSlug: 'test-otter-497-update-cross-cr',
                studyInfo: { title: 'LabA Draft' },
            })
            const labB = await insertTestOrg({ slug: `${enclave.slug}-lab-b`, type: 'lab' })
            await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')

            await mockSessionWithTestData({ orgSlug: labB.slug, orgType: 'lab' })
            const result = await onUpdateDraftStudyAction({
                studyId,
                studyInfo: { title: 'Hijacked', piName: 'PI', language: 'R' as const },
            })
            expect(result).toHaveProperty('error')

            const after = await db
                .selectFrom('study')
                .select(['title', 'status'])
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(after.title).toBe('LabA Draft')
            expect(after.status).toBe('CHANGE-REQUESTED')
        })
    })

    describe('study title length rules (OTTER-690, OTTER-737)', () => {
        const OVER_LIMIT = 'a'.repeat(61)

        it('onSaveDraftStudyAction rejects a title over 60 characters', async () => {
            const enclave = await insertTestOrg({ type: 'enclave', slug: 'title-cap-create-enclave' })
            const lab = await insertTestOrg({ slug: 'title-cap-create-lab', type: 'lab' })
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            const result = await onSaveDraftStudyAction({
                orgSlug: enclave.slug,
                submittingOrgSlug: lab.slug,
                studyInfo: { title: OVER_LIMIT, language: 'R' as const },
            })

            expect('error' in result).toBe(true)
        })

        it('onSaveDraftStudyAction rejects a create with no usable title', async () => {
            const enclave = await insertTestOrg({ type: 'enclave', slug: 'title-required-enclave' })
            const lab = await insertTestOrg({ slug: 'title-required-lab', type: 'lab' })
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            const blank = await onSaveDraftStudyAction({
                orgSlug: enclave.slug,
                submittingOrgSlug: lab.slug,
                studyInfo: { title: '   ', language: 'R' as const },
            })
            expect('error' in blank).toBe(true)

            const untitled = await db
                .selectFrom('study')
                .select('id')
                .where('submittedByOrgId', '=', lab.id)
                .executeTakeFirst()
            expect(untitled).toBeUndefined()
        })

        it('onUpdateDraftStudyAction rejects a cross-lab update without disclosing the stored title', async () => {
            const { enclave, studyId } = await createTestProposalDraft({
                enclaveSlug: 'title-cap-cross-lab',
                studyInfo: { title: 'LabA Draft' },
            })
            const labB = await insertTestOrg({ slug: `${enclave.slug}-lab-b`, type: 'lab' })
            await mockSessionWithTestData({ orgSlug: labB.slug, orgType: 'lab' })

            const result = await onUpdateDraftStudyAction({ studyId, studyInfo: { title: OVER_LIMIT } })

            expect(result).toHaveProperty('error')
            expect(result).not.toMatchObject({ error: expect.objectContaining({ title: expect.any(String) }) })
            expect(JSON.stringify(result)).not.toContain('LabA Draft')

            const after = await db
                .selectFrom('study')
                .select(['title'])
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(after.title).toBe('LabA Draft')
        })

        it('onSaveDraftStudyAction accepts a title at exactly 60 characters', async () => {
            const enclave = await insertTestOrg({ type: 'enclave', slug: 'title-cap-ok-enclave' })
            const lab = await insertTestOrg({ slug: 'title-cap-ok-lab', type: 'lab' })
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            const { studyId } = actionResult(
                await onSaveDraftStudyAction({
                    orgSlug: enclave.slug,
                    submittingOrgSlug: lab.slug,
                    studyInfo: { title: 'b'.repeat(60), language: 'R' as const },
                }),
            )

            const study = await db
                .selectFrom('study')
                .select('title')
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(study.title).toBe('b'.repeat(60))
        })

        it('onUpdateDraftStudyAction rejects an over-limit title on a DRAFT row', async () => {
            const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'title-cap-update-draft' })
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            const result = await onUpdateDraftStudyAction({ studyId, studyInfo: { title: OVER_LIMIT } })

            expect('error' in result).toBe(true)
            const study = await db
                .selectFrom('study')
                .select('title')
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(study.title).toBe('Test draft')
        })

        it('onUpdateDraftStudyAction accepts an over-limit title on a CHANGE-REQUESTED row', async () => {
            const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'title-cap-update-cr' })
            await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            actionResult(await onUpdateDraftStudyAction({ studyId, studyInfo: { title: OVER_LIMIT } }))

            const study = await db
                .selectFrom('study')
                .select('title')
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(study.title).toBe(OVER_LIMIT)
        })

        it('onUpdateDraftStudyAction saves other fields on a row whose stored title predates the cap', async () => {
            const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'title-cap-legacy-row' })
            await db.updateTable('study').set({ title: OVER_LIMIT }).where('id', '=', studyId).execute()
            await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            actionResult(
                await onUpdateDraftStudyAction({
                    studyId,
                    studyInfo: { title: OVER_LIMIT, projectSummary: lexicalJson('Revised summary') },
                }),
            )

            const study = await db
                .selectFrom('study')
                .select(['title', 'projectSummary'])
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(study.projectSummary).toEqual(JSON.parse(lexicalJson('Revised summary')))
            expect(study.title).toBe(OVER_LIMIT)
        })

        it('resubmitProposalAction rejects an over-limit title', async () => {
            const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'title-cap-resubmit' })
            await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
            const { user } = await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            const result = await resubmitProposalAction({
                studyId,
                studyInfo: { title: OVER_LIMIT, piName: 'PI', piUserId: user.id },
                resubmissionNote: buildFeedback(20),
            })

            expect('error' in result).toBe(true)
        })

        it('finalizeStudySubmissionAction rejects an over-limit title', async () => {
            const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'title-cap-finalize' })
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            const result = await finalizeStudySubmissionAction({ studyId, studyInfo: { title: OVER_LIMIT } })

            expect('error' in result).toBe(true)
            const study = await db
                .selectFrom('study')
                .select('status')
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(study.status).toBe('DRAFT')
        })

        it('finalizeStudySubmissionAction rejects an over-limit stored title when none is submitted', async () => {
            const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'title-cap-finalize-omit' })
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
            await db.updateTable('study').set({ title: OVER_LIMIT }).where('id', '=', studyId).execute()

            const result = await finalizeStudySubmissionAction({ studyId })

            expect(result).toEqual({ error: { title: STUDY_TITLE_OVER_LIMIT_ERROR } })
            const study = await db
                .selectFrom('study')
                .select('status')
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(study.status).toBe('DRAFT')
        })

        it('accepts a title only pushed over the cap by whitespace at its ends', async () => {
            const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'title-cap-whitespace' })
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            actionResult(await onUpdateDraftStudyAction({ studyId, studyInfo: { title: `  ${'d'.repeat(60)}  ` } }))

            const study = await db
                .selectFrom('study')
                .select('title')
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(study.title).toBe('d'.repeat(60))
        })

        it('resubmitProposalAction rejects a resubmission note over the cap', async () => {
            const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'note-cap-resubmit' })
            await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
            const { user } = await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            const result = await resubmitProposalAction({
                studyId,
                studyInfo: { title: 'Fine title', piName: 'PI', piUserId: user.id },
                resubmissionNote: 'x'.repeat(RESUBMIT_NOTE_MAX_CHARACTERS + 1),
            })

            expect('error' in result).toBe(true)
            const study = await db
                .selectFrom('study')
                .select('status')
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(study.status).toBe('CHANGE-REQUESTED')
        })

        it('resubmitProposalAction accepts a resubmission note at exactly the cap', async () => {
            const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'note-cap-resubmit-ok' })
            await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
            const { user } = await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })

            actionResult(
                await resubmitProposalAction({
                    studyId,
                    studyInfo: { title: 'Fine title', piName: 'PI', piUserId: user.id },
                    resubmissionNote: `  ${'x'.repeat(RESUBMIT_NOTE_MAX_CHARACTERS)}  `,
                }),
            )

            const study = await db
                .selectFrom('study')
                .select('status')
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(study.status).toBe('PENDING-REVIEW')

            await flushDeferred()
            expect(postHogCaptures()).toContainEqual({
                distinctId: user.id,
                event: 'study_proposal_submitted',
                properties: expect.objectContaining({ study_id: studyId, is_resubmission: true }),
            })
            expect(await getAuditEntries(studyId, 'STUDY')).toContainEqual({
                eventType: 'UPDATED',
                recordType: 'STUDY',
                recordId: studyId,
                userId: user.id,
            })
        })

        it('resubmitProposalAction accepts a title at exactly 60 characters', async () => {
            const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'title-cap-resubmit-ok' })
            await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
            const { user } = await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
            const atLimit = 'c'.repeat(60)

            actionResult(
                await resubmitProposalAction({
                    studyId,
                    studyInfo: { title: atLimit, piName: 'PI', piUserId: user.id },
                    resubmissionNote: buildFeedback(20),
                }),
            )

            const study = await db
                .selectFrom('study')
                .select('title')
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()
            expect(study.title).toBe(atLimit)
        })
    })

    describe('getDraftStudyAction (OTTER-497)', () => {
        it('returns the draft for the original creator on DRAFT and CHANGE-REQUESTED', async () => {
            const { lab, studyId } = await createTestProposalDraft({
                enclaveSlug: 'getdraft-creator-enclave',
                studyInfo: { title: 'Creator Draft', piName: 'Dr. PI' },
            })

            const onDraft = actionResult(await getDraftStudyAction({ studyId }))
            expect(onDraft.id).toBe(studyId)
            expect(onDraft.title).toBe('Creator Draft')
            expect(onDraft.status).toBe('DRAFT')
            expect(onDraft.submittedByOrgId).toBe(lab.id)
            expect(typeof onDraft.researcherName).toBe('string')

            await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')

            const onChangeRequested = actionResult(await getDraftStudyAction({ studyId }))
            expect(onChangeRequested.id).toBe(studyId)
            expect(onChangeRequested.status).toBe('CHANGE-REQUESTED')
        })

        it('returns the draft for a different lab teammate', async () => {
            const { lab, studyId } = await createTestProposalDraft({
                enclaveSlug: 'getdraft-teammate-enclave',
                studyInfo: { title: 'Teammate Draft' },
            })

            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
            const onDraft = actionResult(await getDraftStudyAction({ studyId }))
            expect(onDraft.id).toBe(studyId)
            expect(onDraft.status).toBe('DRAFT')

            await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')

            const onChangeRequested = actionResult(await getDraftStudyAction({ studyId }))
            expect(onChangeRequested.id).toBe(studyId)
            expect(onChangeRequested.status).toBe('CHANGE-REQUESTED')
        })

        it('rejects a user outside the submitting lab', async () => {
            const { enclave, studyId } = await createTestProposalDraft({
                enclaveSlug: 'getdraft-cross-enclave',
                studyInfo: { title: 'LabA Draft' },
            })
            const labB = await insertTestOrg({ slug: `${enclave.slug}-lab-b`, type: 'lab' })

            await mockSessionWithTestData({ orgSlug: labB.slug, orgType: 'lab' })
            const result = await getDraftStudyAction({ studyId })
            const permissionDenied = (result as { error: { permission_denied: string } }).error.permission_denied
            expect(permissionDenied).toBe('in getDraftStudyAction action; cannot view Study.')
        })

        // The page header eyebrow reads submittingLabName. Before OTTER-619 this select carried the
        // Data Partner's name, which is a different organization on the same row.
        it('names the submitting lab, never the Data Partner', async () => {
            const { enclave, lab, studyId } = await createTestProposalDraft({
                enclaveSlug: 'getdraft-lab-name-enclave',
            })
            await renameTestOrg(lab.id, 'Genius Lab')
            await renameTestOrg(enclave.id, 'Mars University')

            const draft = actionResult(await getDraftStudyAction({ studyId }))

            expect(draft.submittingLabName).toBe('Genius Lab')
            expect(draft.submittedByOrgSlug).toBe(lab.slug)
            expect(draft.orgName).toBe('Mars University')
        })

        it('keeps two labs apart, so no draft reads another lab name', async () => {
            const first = await createTestProposalDraft({ enclaveSlug: 'getdraft-lab-one-enclave' })
            await renameTestOrg(first.lab.id, 'Genius Lab')
            const firstDraft = actionResult(await getDraftStudyAction({ studyId: first.studyId }))

            // Creating the second draft re-mocks the session onto its own lab, so each draft is read
            // by a member of the lab that submitted it.
            const second = await createTestProposalDraft({ enclaveSlug: 'getdraft-lab-two-enclave' })
            await renameTestOrg(second.lab.id, 'Aurora Lab')
            const secondDraft = actionResult(await getDraftStudyAction({ studyId: second.studyId }))

            expect(firstDraft.submittingLabName).toBe('Genius Lab')
            expect(secondDraft.submittingLabName).toBe('Aurora Lab')
            expect(firstDraft.submittedByOrgSlug).toBe(first.lab.slug)
            expect(secondDraft.submittedByOrgSlug).toBe(second.lab.slug)
        })

        it('rejects studies whose status is not in DRAFT/CHANGE-REQUESTED/APPROVED', async () => {
            const { studyId } = await createTestProposalDraft({
                enclaveSlug: 'getdraft-pending-enclave',
                studyInfo: { title: 'Soon-PR' },
            })

            await setTestStudyStatus(studyId, 'PENDING-REVIEW')

            const result = await getDraftStudyAction({ studyId })
            expect(result).toEqual({ error: { user: 'Draft study was not found' } })
        })
    })

    describe('submitStudyCodeAction', () => {
        it('creates job files, uploads workspace files, and leaves the study APPROVED', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            await ensureRoundJobForLaunch(db, study.id)
            const root = await createWorkspaceDir('submit-ide')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, {
                'main.R': 'print("main")',
                'helper.R': 'print("helper")',
            })

            const result = actionResult(
                await submitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R', 'helper.R'],
                }),
            )

            expect(result.studyJobId).toBeDefined()

            const updatedStudy = await db
                .selectFrom('study')
                .select(['status', 'submittedAt'])
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(updatedStudy.status).toBe('APPROVED')
            expect(updatedStudy.submittedAt).toEqual(study.submittedAt)

            await expectStudyJobRecords(study.id, [
                { name: 'main.R', fileType: 'MAIN-CODE' },
                { name: 'helper.R', fileType: 'SUPPLEMENTAL-CODE' },
            ])

            expect(aws.storeS3File).toHaveBeenCalledTimes(2)

            await flushDeferred()
            expect(postHogCaptures()).toContainEqual({
                distinctId: user.id,
                event: 'study_code_submitted',
                properties: expect.objectContaining({
                    study_id: study.id,
                    study_job_id: result.studyJobId,
                    user_role: 'researcher',
                    is_resubmission: false,
                }),
            })
        })

        it('writes a row for the main file and every supplemental file', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            await ensureRoundJobForLaunch(db, study.id)
            const root = await createWorkspaceDir('submit-ide-many')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, {
                'main.R': 'print("main")',
                'helper.R': 'print("helper")',
                'plots.R': 'print("plots")',
            })

            const { studyJobId } = actionResult(
                await submitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R', 'helper.R', 'plots.R'],
                }),
            )

            const rows = await db
                .selectFrom('studyJobFile')
                .select(['name', 'fileType', 'path'])
                .where('studyJobId', '=', studyJobId)
                .orderBy('name')
                .execute()
            const jobPath = { orgSlug: org.slug, studyId: study.id, studyJobId }
            expect(rows).toEqual([
                { name: 'helper.R', fileType: 'SUPPLEMENTAL-CODE', path: pathForStudyJobCodeFile(jobPath, 'helper.R') },
                { name: 'main.R', fileType: 'MAIN-CODE', path: pathForStudyJobCodeFile(jobPath, 'main.R') },
                { name: 'plots.R', fileType: 'SUPPLEMENTAL-CODE', path: pathForStudyJobCodeFile(jobPath, 'plots.R') },
            ])
        })

        it('drops CLAUDE.md from the submitted files (OTTER-1126)', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            await ensureRoundJobForLaunch(db, study.id)
            const root = await createWorkspaceDir('submit-ide-claude-md')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, {
                'main.R': 'print("main")',
                'CLAUDE.md': '# assistant context',
                'helper.R': 'print("helper")',
            })

            actionResult(
                await submitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R', 'CLAUDE.md', 'helper.R'],
                }),
            )

            await expectStudyJobRecords(study.id, [
                { name: 'main.R', fileType: 'MAIN-CODE' },
                { name: 'helper.R', fileType: 'SUPPLEMENTAL-CODE' },
            ])
            expect(aws.storeS3File).toHaveBeenCalledTimes(2)
        })

        it('refuses CLAUDE.md as the main file (OTTER-1126)', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const job = await ensureRoundJobForLaunch(db, study.id)
            const root = await createWorkspaceDir('submit-ide-claude-md-main')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, {
                'main.R': 'print("main")',
                'CLAUDE.md': '# assistant context',
            })

            const result = await submitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'CLAUDE.md',
                fileNames: ['main.R', 'CLAUDE.md'],
            })

            expect((result as { error: string }).error).toContain('Main file not in file list')
            const rows = await db.selectFrom('studyJobFile').select('name').where('studyJobId', '=', job.id).execute()
            expect(rows).toEqual([])
            expect(aws.storeS3File).not.toHaveBeenCalled()
        })

        it('rejects a main file that is not in the workspace file list', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            await ensureRoundJobForLaunch(db, study.id)
            const root = await createWorkspaceDir('submit-ide-reject')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, {
                'helper.R': 'print("helper")',
            })

            const result = await submitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'main.R',
                fileNames: ['helper.R'],
            })

            expect(result).toHaveProperty('error')
            expect((result as { error: string }).error).toContain('Main file not in file list')
        })

        // A main file the code env cannot run only failed later, when the reviewer approved it (MANAGEMENT-APP-FPS).
        it('rejects a main file whose extension the code environment has no command line for', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            await insertTestCodeEnv({ orgId: org.id, language: 'R', commandLines: { r: 'Rscript %f' } })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            await ensureRoundJobForLaunch(db, study.id)
            const root = await createWorkspaceDir('submit-ide-bad-ext')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { 'README.md': '# notes', 'main.R': 'print("main")' })

            const result = await submitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'README.md',
                fileNames: ['README.md', 'main.R'],
            })

            expect(result).toMatchObject({ error: { 'main file': expect.stringContaining('".md"') } })
            expect(aws.storeS3File).not.toHaveBeenCalled()
        })

        it('says a main file without an extension has none, not that ".makefile" files cannot run', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            await insertTestCodeEnv({ orgId: org.id, language: 'R', commandLines: { r: 'Rscript %f' } })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            await ensureRoundJobForLaunch(db, study.id)
            const root = await createWorkspaceDir('submit-ide-no-ext')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { Makefile: 'all:', 'main.R': 'print("main")' })

            const result = await submitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'Makefile',
                fileNames: ['Makefile', 'main.R'],
            })

            expect(result).toMatchObject({ error: { 'main file': expect.stringContaining('has no file extension') } })
            expect(aws.storeS3File).not.toHaveBeenCalled()
        })

        // QA's reproduction: reopening /code after submitting and clicking Submit again completed a
        // second submission and reported success (OTTER-693).
        it('refuses a second submission on a round already under review', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            await ensureRoundJobForLaunch(db, study.id)
            const root = await createWorkspaceDir('submit-ide-twice')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { 'main.R': 'print("main")' })

            actionResult(
                await submitStudyCodeAction({ studyId: study.id, mainFileName: 'main.R', fileNames: ['main.R'] }),
            )
            vi.mocked(aws.storeS3File).mockClear()

            const second = await submitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'main.R',
                fileNames: ['main.R'],
            })

            expectCodeLocked(second)
            expect(aws.storeS3File).not.toHaveBeenCalled()
        })

        // Spec rows 8 and 9: the pre-loaded template sits in the workspace before any round exists,
        // and only a launch or an upload may open one (OTTER-698).
        it('refuses to submit before a launch or an upload has opened the round', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const root = await createWorkspaceDir('submit-ide-unopened')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { 'Main.R': 'print("template")' })

            const result = await submitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'Main.R',
                fileNames: ['Main.R'],
            })

            expect(result).toMatchObject({ error: { code: expect.stringContaining('has not been started') } })
            expect(aws.storeS3File).not.toHaveBeenCalled()
            const jobs = await db.selectFrom('studyJob').select('id').where('studyId', '=', study.id).execute()
            expect(jobs).toHaveLength(0)
            const state = (await studyCodeStateFor(db, study.id))!
            expect(resolvePillId('researcher', state)).toBe('proposal-approved')
            expect(resolvePillId('reviewer', state)).toBe('proposal-approved')
        })

        // Postgres reads a hyphenless UUID as the same row, but Routes.studyReview throws on it.
        it('rejects a study id that is not a canonical UUID before it writes or uploads anything', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            await ensureRoundJobForLaunch(db, study.id)
            const studyId = study.id.replaceAll('-', '')
            const root = await createWorkspaceDir('submit-ide-hyphenless')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, studyId, { 'main.R': 'print("main")' })

            const result = await submitStudyCodeAction({ studyId, mainFileName: 'main.R', fileNames: ['main.R'] })

            expect(result).toMatchObject({ error: expect.stringContaining('studyId') })
            expect(aws.storeS3File).not.toHaveBeenCalled()
            const files = await db
                .selectFrom('studyJobFile')
                .innerJoin('studyJob', 'studyJob.id', 'studyJobFile.studyJobId')
                .select('studyJobFile.id')
                .where('studyJob.studyId', '=', study.id)
                .execute()
            expect(files).toHaveLength(0)
        })
    })

    describe('one-job-per-round (OTTER-601)', () => {
        const jobCount = (studyId: string) =>
            db
                .selectFrom('studyJob')
                .select((eb) => eb.fn.countAll<number>().as('n'))
                .where('studyId', '=', studyId)
                .executeTakeFirstOrThrow()
                .then((r) => Number(r.n))

        const codeFilesFor = async (studyId: string) => {
            const job = await db
                .selectFrom('studyJob')
                .select('id')
                .where('studyId', '=', studyId)
                .orderBy('createdAt', 'desc')
                .orderBy('id', 'desc')
                .executeTakeFirstOrThrow()
            return db
                .selectFrom('studyJobFile')
                .select(['name', 'fileType'])
                .where('studyJobId', '=', job.id)
                .where('fileType', 'in', ['MAIN-CODE', 'SUPPLEMENTAL-CODE'])
                .orderBy('name')
                .execute()
        }

        const submittedStatusCount = (studyId: string) =>
            db
                .selectFrom('studyJob')
                .innerJoin('jobStatusChange', 'jobStatusChange.studyJobId', 'studyJob.id')
                .select((eb) => eb.fn.countAll<number>().as('n'))
                .where('studyJob.studyId', '=', studyId)
                .where('jobStatusChange.status', '=', 'CODE-SUBMITTED')
                .executeTakeFirstOrThrow()
                .then((r) => Number(r.n))

        const summariesFor = (studyJobId: string) =>
            db
                .selectFrom('studyReview')
                .select(['round', 'report'])
                .where('studyJobId', '=', studyJobId)
                .orderBy('round')
                .execute()

        const resubmissionNotesFor = (studyJobId: string) =>
            db
                .selectFrom('studyReviewComment')
                .select(['round', 'authorId', 'body'])
                .where('studyJobId', '=', studyJobId)
                .where('reviewKind', '=', 'CODE')
                .where('entryType', '=', 'RESUBMISSION-NOTE')
                .orderBy('round')
                .execute()
                .then((rows) =>
                    rows.map(({ round, authorId, body }) => ({
                        round,
                        authorId,
                        text: lexicalToText(JSON.stringify(body)),
                    })),
                )

        const submitCode = (studyId: string, root: string, files: Record<string, string>, mainFileName: string) =>
            writeWorkspaceFiles(root, studyId, files).then(() =>
                actionResult(submitStudyCodeAction({ studyId, mainFileName, fileNames: Object.keys(files) })),
            )

        it('submit fills in the launch job instead of creating a second job', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const root = await createWorkspaceDir('reuse-fill')
            workspaceRoots.push(root)

            await ensureRoundJobForLaunch(db, study.id)
            expect(await jobCount(study.id)).toBe(1)
            const launchJob = await db
                .selectFrom('studyJob')
                .select('id')
                .where('studyId', '=', study.id)
                .executeTakeFirstOrThrow()

            await submitCode(study.id, root, { 'main.R': 'print(1)', 'helper.R': 'print(2)' }, 'main.R')

            expect(await jobCount(study.id)).toBe(1)
            const afterJob = await db
                .selectFrom('studyJob')
                .select('id')
                .where('studyId', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(afterJob.id).toBe(launchJob.id)
            expect(await codeFilesFor(study.id)).toEqual([
                { name: 'helper.R', fileType: 'SUPPLEMENTAL-CODE' },
                { name: 'main.R', fileType: 'MAIN-CODE' },
            ])
            expect(await submittedStatusCount(study.id)).toBe(1)
        })

        // OTTER-601 made a replacement overwrite the round's files in place rather than stack a
        // second job. OTTER-693 closes the round instead: the confirmation modal promises no
        // changes after submitting, and a researcher who reopened /code could submit again.
        it('refuses a second submission before review and leaves the round untouched', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const root = await createWorkspaceDir('reuse-overwrite')
            workspaceRoots.push(root)

            await ensureRoundJobForLaunch(db, study.id)
            await submitCode(study.id, root, { 'main.R': 'v1', 'helper.R': 'v1' }, 'main.R')
            vi.mocked(aws.deleteFolderContents).mockClear()

            expectCodeLocked(await submitCode(study.id, root, { 'main.R': 'v2', 'extra.R': 'v2' }, 'main.R'))

            expect(await jobCount(study.id)).toBe(1)
            expect(await codeFilesFor(study.id)).toEqual([
                { name: 'helper.R', fileType: 'SUPPLEMENTAL-CODE' },
                { name: 'main.R', fileType: 'MAIN-CODE' },
            ])
            expect(aws.deleteFolderContents).not.toHaveBeenCalled()
            expect(await submittedStatusCount(study.id)).toBe(1)
        })

        // The summary is keyed by (job, round). It used to be dropped when a replacement landed
        // before the reviewer decided; now no replacement can land, so it must survive the attempt
        // rather than being cleared by a refused submission (SHRMP-263, OTTER-779, OTTER-693).
        it('keeps the round summary when a second submission is refused', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const root = await createWorkspaceDir('reuse-summary-replaced')
            workspaceRoots.push(root)

            await ensureRoundJobForLaunch(db, study.id)
            await submitCode(study.id, root, { 'main.R': 'v1' }, 'main.R')
            await flushDeferred()
            const job = await db
                .selectFrom('studyJob')
                .select('id')
                .where('studyId', '=', study.id)
                .executeTakeFirstOrThrow()
            await db
                .updateTable('studyReview')
                .set({ report: JSON.stringify({ codeExplanation: 'describes v1' }) })
                .where('studyJobId', '=', job.id)
                .execute()

            expectCodeLocked(await submitCode(study.id, root, { 'main.R': 'v2' }, 'main.R'))

            expect(await summariesFor(job.id)).toEqual([{ round: 1, report: { codeExplanation: 'describes v1' } }])
        })

        it('keeps the earlier round summary when a change request opens the next round', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const root = await createWorkspaceDir('reuse-summary-kept')
            workspaceRoots.push(root)

            await ensureRoundJobForLaunch(db, study.id)
            await submitCode(study.id, root, { 'main.R': 'round1' }, 'main.R')
            await flushDeferred()
            const job = await db
                .selectFrom('studyJob')
                .select('id')
                .where('studyId', '=', study.id)
                .executeTakeFirstOrThrow()
            await db
                .updateTable('studyReview')
                .set({ report: JSON.stringify({ codeExplanation: 'describes round 1' }) })
                .where('studyJobId', '=', job.id)
                .execute()
            await insertTestJobStatus(job.id, 'CODE-CHANGES-REQUESTED')

            await writeWorkspaceFiles(root, study.id, { 'main.R': 'round2' })
            actionResult(
                await resubmitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R'],
                    resubmissionNote: 'addressed the feedback and updated the code',
                }),
            )

            expect(await summariesFor(job.id)).toEqual([{ round: 1, report: { codeExplanation: 'describes round 1' } }])
        })

        it('resubmitting after change-requested REUSES the round job (same job, second submission)', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const root = await createWorkspaceDir('reuse-resubmit')
            workspaceRoots.push(root)

            await ensureRoundJobForLaunch(db, study.id)
            await submitCode(study.id, root, { 'main.R': 'round1' }, 'main.R')
            // Drain the deferred CODE-SCANNED insert first, or it races in and becomes the latest status.
            await flushDeferred()
            const round1Job = await db
                .selectFrom('studyJob')
                .select('id')
                .where('studyId', '=', study.id)
                .executeTakeFirstOrThrow()
            await insertTestJobStatus(round1Job.id, 'CODE-CHANGES-REQUESTED')

            await writeWorkspaceFiles(root, study.id, { 'main.R': 'round2' })
            actionResult(
                await resubmitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R'],
                    resubmissionNote: 'addressed the feedback and updated the code',
                }),
            )

            expect(await jobCount(study.id)).toBe(1)
            expect(await submittedStatusCount(study.id)).toBe(2)

            expect(await resubmissionNotesFor(round1Job.id)).toEqual([
                { round: 2, authorId: user.id, text: 'addressed the feedback and updated the code' },
            ])
        })

        // The job stays the same across change requests, and the single study_job column it used
        // to carry lost every note but the latest (OTTER-802).
        it('keeps the note of every round when the same job is resubmitted again', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const root = await createWorkspaceDir('reuse-resubmit-notes')
            workspaceRoots.push(root)

            await ensureRoundJobForLaunch(db, study.id)
            await submitCode(study.id, root, { 'main.R': 'round1' }, 'main.R')
            await flushDeferred()
            const job = await db
                .selectFrom('studyJob')
                .select('id')
                .where('studyId', '=', study.id)
                .executeTakeFirstOrThrow()

            for (const [round, note] of [
                [2, 'second round'],
                [3, 'third round'],
            ] as const) {
                await insertTestJobStatus(job.id, 'CODE-CHANGES-REQUESTED')
                await writeWorkspaceFiles(root, study.id, { 'main.R': `round${round}` })
                actionResult(
                    await resubmitStudyCodeAction({
                        studyId: study.id,
                        mainFileName: 'main.R',
                        fileNames: ['main.R'],
                        resubmissionNote: note,
                    }),
                )
                await flushDeferred()
            }

            expect(await jobCount(study.id)).toBe(1)
            expect(await resubmissionNotesFor(job.id)).toEqual([
                { round: 2, authorId: user.id, text: 'second round' },
                { round: 3, authorId: user.id, text: 'third round' },
            ])
        })

        // A co-author who commits first leaves a CODE-SUBMITTED status; the loser reads it after the
        // study-row lock and stops before touching the job's files.
        it('refuses a second resubmit of a round that is already submitted', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const root = await createWorkspaceDir('reuse-resubmit-race')
            workspaceRoots.push(root)

            await ensureRoundJobForLaunch(db, study.id)
            await submitCode(study.id, root, { 'main.R': 'round1' }, 'main.R')
            await flushDeferred()
            const job = await db
                .selectFrom('studyJob')
                .select('id')
                .where('studyId', '=', study.id)
                .executeTakeFirstOrThrow()
            await insertTestJobStatus(job.id, 'CODE-CHANGES-REQUESTED')
            await insertTestJobStatus(job.id, 'CODE-SUBMITTED', { userId: user.id })
            await insertTestCodeResubmissionNote({ studyId: study.id, studyJobId: job.id, authorId: user.id, round: 2 })
            const filesBefore = await codeFilesFor(study.id)
            vi.mocked(aws.deleteFolderContents).mockClear()

            await writeWorkspaceFiles(root, study.id, { 'main.R': 'round2', 'helper.R': 'mine' })
            const result = await resubmitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'main.R',
                fileNames: ['main.R', 'helper.R'],
                resubmissionNote: 'my copy of the fix',
            })

            expect(result).toEqual({
                error: { code: 'has already been submitted for review and can no longer be changed' },
            })
            expect(aws.deleteFolderContents).not.toHaveBeenCalled()
            expect(await codeFilesFor(study.id)).toEqual(filesBefore)
            expect((await resubmissionNotesFor(job.id)).map((n) => n.text)).toEqual(['addressed the feedback'])
        })

        // The unique key behind the lock: a note already on the round rolls the whole resubmit back.
        it('rolls back a resubmit whose round already has a note', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const root = await createWorkspaceDir('reuse-resubmit-note-key')
            workspaceRoots.push(root)

            await ensureRoundJobForLaunch(db, study.id)
            await submitCode(study.id, root, { 'main.R': 'round1' }, 'main.R')
            await flushDeferred()
            const job = await db
                .selectFrom('studyJob')
                .select('id')
                .where('studyId', '=', study.id)
                .executeTakeFirstOrThrow()
            await insertTestJobStatus(job.id, 'CODE-CHANGES-REQUESTED')
            await insertTestCodeResubmissionNote({ studyId: study.id, studyJobId: job.id, authorId: user.id, round: 2 })

            await writeWorkspaceFiles(root, study.id, { 'main.R': 'round2' })
            const result = await resubmitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'main.R',
                fileNames: ['main.R'],
                resubmissionNote: 'my copy of the fix',
            })

            expect(result).toEqual({ error: { submission: 'This code has already been resubmitted' } })
            expect(await submittedStatusCount(study.id)).toBe(1)
            expect((await resubmissionNotesFor(job.id)).map((n) => n.text)).toEqual(['addressed the feedback'])
        })

        it('resubmit succeeds after a file upload reuses the round job (no new job on CR upload)', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const root = await createWorkspaceDir('reuse-resubmit-upload')
            workspaceRoots.push(root)

            await ensureRoundJobForLaunch(db, study.id)
            await submitCode(study.id, root, { 'main.R': 'round1' }, 'main.R')
            // Drain the deferred CODE-SCANNED insert first, or it races in and becomes the latest status.
            await flushDeferred()
            const round1Job = await db
                .selectFrom('studyJob')
                .select('id')
                .where('studyId', '=', study.id)
                .executeTakeFirstOrThrow()
            await insertTestJobStatus(round1Job.id, 'CODE-CHANGES-REQUESTED')

            await ensureRoundJobForUpload(db, study.id)
            expect(await jobCount(study.id)).toBe(1)

            await writeWorkspaceFiles(root, study.id, { 'main.R': 'round2' })
            const result = await resubmitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'main.R',
                fileNames: ['main.R'],
                resubmissionNote: 'addressed the feedback and updated the code',
            })

            expect(result).not.toHaveProperty('error')
            expect(await jobCount(study.id)).toBe(1)
            expect(await submittedStatusCount(study.id)).toBe(2)
        })

        // Each reopened round is still one submission. OTTER-693 makes that a refusal rather than a
        // silent no-op, and splits the two doors: /code's action never serves a reopened round, and
        // /resubmit's serves it exactly once.
        it('re-submitting again within the SAME change-requested round does not append a third CODE-SUBMITTED', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            const root = await createWorkspaceDir('reuse-resubmit-twice')
            workspaceRoots.push(root)

            await ensureRoundJobForLaunch(db, study.id)
            await submitCode(study.id, root, { 'main.R': 'round1' }, 'main.R')
            await flushDeferred()
            const round1Job = await db
                .selectFrom('studyJob')
                .select('id')
                .where('studyId', '=', study.id)
                .executeTakeFirstOrThrow()
            await insertTestJobStatus(round1Job.id, 'CODE-CHANGES-REQUESTED')

            // A change request reopens the round for /resubmit, never for /code.
            expectCodeLocked(await submitCode(study.id, root, { 'main.R': 'round2a' }, 'main.R'))

            const resubmit = (note: string) =>
                resubmitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R'],
                    resubmissionNote: note,
                })

            await writeWorkspaceFiles(root, study.id, { 'main.R': 'round2a' })
            expect(await resubmit('addressed the feedback and updated the code')).not.toHaveProperty('error')
            expect(await submittedStatusCount(study.id)).toBe(2)

            await writeWorkspaceFiles(root, study.id, { 'main.R': 'round2b' })
            expect(await resubmit('changed my mind about the code')).toHaveProperty('error')
            expect(await jobCount(study.id)).toBe(1)
            expect(await submittedStatusCount(study.id)).toBe(2)
        })
    })

    describe('lab edit stamp (OTTER-617)', () => {
        const stamps = (studyId: string) =>
            db
                .selectFrom('study')
                .select(['labEditedAt', 'lastUpdatedAt'])
                .where('id', '=', studyId)
                .executeTakeFirstOrThrow()

        it.each(['DRAFT', 'CHANGE-REQUESTED'] as const)(
            'a %s field save stamps lab_edited_at and leaves last_updated_at alone',
            async (status) => {
                const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: `test-otter-617-${status}` })
                await setTestStudyStatus(studyId, status)
                await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
                const before = await stamps(studyId)

                actionResult(await onUpdateDraftStudyAction({ studyId, studyInfo: { piName: 'PI' } }))

                const after = await stamps(studyId)
                expect(after.labEditedAt).not.toBeNull()
                expect(after.lastUpdatedAt).toEqual(before.lastUpdatedAt)
            },
        )

        it('a code resubmission note draft stamps lab_edited_at only', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-CHANGES-REQUESTED',
            })
            const before = await stamps(study.id)

            actionResult(await saveCodeResubmissionNoteDraftAction({ studyId: study.id, note: 'A draft note' }))

            const after = await stamps(study.id)
            expect(after.labEditedAt).not.toBeNull()
            expect(after.lastUpdatedAt).toEqual(before.lastUpdatedAt)
        })

        it('a proposal resubmission note draft stamps lab_edited_at only', async () => {
            const { lab, studyId } = await createTestProposalDraft({ enclaveSlug: 'test-otter-617-note' })
            await setTestStudyStatus(studyId, 'CHANGE-REQUESTED')
            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
            const before = await stamps(studyId)

            actionResult(await saveProposalResubmissionNoteDraftAction({ studyId, note: lexicalJson('draft') }))

            const after = await stamps(studyId)
            expect(after.labEditedAt).not.toBeNull()
            expect(after.lastUpdatedAt).toEqual(before.lastUpdatedAt)
        })
    })

    describe('saveCodeResubmissionNoteDraftAction', () => {
        it('persists the draft note while the study stays APPROVED for a same-lab user', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-CHANGES-REQUESTED',
            })

            const result = actionResult(
                await saveCodeResubmissionNoteDraftAction({ studyId: study.id, note: 'A draft note' }),
            )
            expect(result.studyId).toBe(study.id)

            const row = await db
                .selectFrom('study')
                .select(['codeResubmissionNoteDraft'])
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(row.codeResubmissionNoteDraft).toBe('A draft note')
        })

        it('rejects payloads larger than 100kb', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-CHANGES-REQUESTED',
            })

            const tooLong = 'x'.repeat(100_001)
            const result = await saveCodeResubmissionNoteDraftAction({ studyId: study.id, note: tooLong })
            expect(result).toHaveProperty('error')
        })

        it('rejects a cross-lab save attempt instead of silently no-op (OTTER-607)', async () => {
            const { org: labA, user: ownerA } = await mockSessionWithTestData({
                orgSlug: 'lab-code-note-cross-A',
                orgType: 'lab',
            })
            const { study } = await insertTestStudyJobData({
                org: labA,
                researcherId: ownerA.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-CHANGES-REQUESTED',
            })

            await mockSessionWithTestData({ orgSlug: 'lab-code-note-cross-B', orgType: 'lab' })
            const result = await saveCodeResubmissionNoteDraftAction({
                studyId: study.id,
                note: 'cross-lab attempt',
            })
            expect('error' in result).toBe(true)

            const row = await db
                .selectFrom('study')
                .select('codeResubmissionNoteDraft')
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(row.codeResubmissionNoteDraft).toBeNull()
        })

        it('rejects a save attempt when the latest job is not resubmittable', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'JOB-READY',
            })

            const result = await saveCodeResubmissionNoteDraftAction({
                studyId: study.id,
                note: 'wrong-status attempt',
            })
            expect('error' in result).toBe(true)

            const row = await db
                .selectFrom('study')
                .select('codeResubmissionNoteDraft')
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(row.codeResubmissionNoteDraft).toBeNull()
        })

        it('persists the draft when FILES-APPROVED exists but a later CODE-SCANNED sorts first', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-SUBMITTED',
            })
            await insertStatus(job.id, 'CODE-APPROVED')
            await insertStatus(job.id, 'RUN-COMPLETE')
            await insertStatus(job.id, 'FILES-APPROVED')
            await insertStatus(job.id, 'CODE-SCANNED')

            const result = actionResult(
                await saveCodeResubmissionNoteDraftAction({ studyId: study.id, note: 'A draft note' }),
            )
            expect(result.studyId).toBe(study.id)

            const row = await db
                .selectFrom('study')
                .select('codeResubmissionNoteDraft')
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(row.codeResubmissionNoteDraft).toBe('A draft note')
        })

        it('persists the draft for a results-rejected study (FILES-REJECTED)', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-SUBMITTED',
            })
            await insertStatus(job.id, 'CODE-APPROVED')
            await insertStatus(job.id, 'RUN-COMPLETE')
            await insertStatus(job.id, 'FILES-REJECTED')

            const result = actionResult(
                await saveCodeResubmissionNoteDraftAction({ studyId: study.id, note: 'reworking after rejection' }),
            )
            expect(result.studyId).toBe(study.id)

            const row = await db
                .selectFrom('study')
                .select('codeResubmissionNoteDraft')
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(row.codeResubmissionNoteDraft).toBe('reworking after rejection')
        })

        it('rejects when a CODE-CHANGES-REQUESTED is stale (a fresh CODE-SUBMITTED was appended)', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-SUBMITTED',
            })
            await insertStatus(job.id, 'CODE-CHANGES-REQUESTED')
            await insertStatus(job.id, 'CODE-SUBMITTED')

            const result = await saveCodeResubmissionNoteDraftAction({ studyId: study.id, note: 'stale attempt' })
            expect('error' in result).toBe(true)

            const row = await db
                .selectFrom('study')
                .select('codeResubmissionNoteDraft')
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(row.codeResubmissionNoteDraft).toBeNull()
        })
    })

    describe('resubmitStudyCodeAction', () => {
        const wordsString = (count: number) => Array.from({ length: count }, (_, i) => `word${i}`).join(' ')

        it('rejects a main file whose extension the code environment has no command line for', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            await insertTestCodeEnv({ orgId: org.id, language: 'R', commandLines: { r: 'Rscript %f' } })
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-SUBMITTED',
            })
            await insertStatus(job.id, 'CODE-CHANGES-REQUESTED')
            const root = await createWorkspaceDir('resubmit-ide-bad-ext')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { 'analysis.Rmd': 'x', 'main.R': 'print("main")' })
            vi.mocked(aws.storeS3File).mockClear()

            const result = await resubmitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'analysis.Rmd',
                fileNames: ['analysis.Rmd', 'main.R'],
                resubmissionNote: wordsString(10),
            })

            expect(result).toMatchObject({ error: { 'main file': expect.stringContaining('".rmd"') } })
            expect(aws.storeS3File).not.toHaveBeenCalled()
        })

        it('creates a new job, records the resubmission note, clears the draft, and leaves the study APPROVED', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-SUBMITTED',
            })
            await insertStatus(job.id, 'CODE-CHANGES-REQUESTED')
            await db
                .updateTable('study')
                .set({ codeResubmissionNoteDraft: 'work in progress' })
                .where('id', '=', study.id)
                .execute()

            const root = await createWorkspaceDir('resubmit-ide')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, {
                'main.R': 'print("main")',
                'helper.R': 'print("helper")',
            })

            const result = actionResult(
                await resubmitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R', 'helper.R'],
                    resubmissionNote: wordsString(10),
                }),
            )
            expect(result.studyJobId).toBeDefined()

            const updatedStudy = await db
                .selectFrom('study')
                .select(['status', 'submittedAt', 'codeResubmissionNoteDraft'])
                .where('id', '=', study.id)
                .executeTakeFirstOrThrow()
            expect(updatedStudy.status).toBe('APPROVED')
            expect(updatedStudy.submittedAt).toEqual(study.submittedAt)
            expect(updatedStudy.codeResubmissionNoteDraft).toBeNull()

            const note = await db
                .selectFrom('studyReviewComment')
                .select(['authorId', 'round', 'body'])
                .where('studyJobId', '=', result.studyJobId)
                .where('entryType', '=', 'RESUBMISSION-NOTE')
                .executeTakeFirstOrThrow()
            expect(note.authorId).toBe(user.id)
            expect(note.round).toBe(2)
            expect(lexicalToText(JSON.stringify(note.body))).toBe(wordsString(10))

            await flushDeferred()
            expect(postHogCaptures()).toContainEqual({
                distinctId: user.id,
                event: 'study_code_submitted',
                properties: expect.objectContaining({
                    study_id: study.id,
                    study_job_id: result.studyJobId,
                    is_resubmission: true,
                }),
            })
        })

        it('drops CLAUDE.md from the resubmitted files (OTTER-1126)', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-SUBMITTED',
            })
            await insertStatus(job.id, 'CODE-CHANGES-REQUESTED')

            const root = await createWorkspaceDir('resubmit-ide-claude-md')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, {
                'main.R': 'print("main")',
                'CLAUDE.md': '# assistant context',
            })

            const { studyJobId } = actionResult(
                await resubmitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R', 'CLAUDE.md'],
                    resubmissionNote: wordsString(10),
                }),
            )

            const rows = await db
                .selectFrom('studyJobFile')
                .select(['name', 'fileType'])
                .where('studyJobId', '=', studyJobId)
                .where('fileType', 'in', ['MAIN-CODE', 'SUPPLEMENTAL-CODE'])
                .execute()
            expect(rows).toEqual([{ name: 'main.R', fileType: 'MAIN-CODE' }])
            expect(aws.storeS3File).toHaveBeenCalledTimes(1)
        })

        it("deletes the round's shared note document and keeps the study's other documents (OTTER-1147)", async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-SUBMITTED',
            })
            await insertStatus(job.id, 'CODE-CHANGES-REQUESTED')
            const noteDoc = codeResubmissionNoteDocNameForVersion(study.id, 1)
            const reviewDoc = codeReviewFeedbackDocName(job.id)
            await db
                .insertInto('yjsDocument')
                .values([
                    { name: noteDoc, studyId: study.id, data: Buffer.from([0]) },
                    { name: reviewDoc, studyId: study.id, data: Buffer.from([0]) },
                ])
                .execute()

            const root = await createWorkspaceDir('resubmit-yjs-note')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { 'main.R': 'print("main")' })

            actionResult(
                await resubmitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R'],
                    resubmissionNote: wordsString(10),
                }),
            )

            const names = await db.selectFrom('yjsDocument').select('name').where('studyId', '=', study.id).execute()
            expect(names.map((r) => r.name)).toEqual([reviewDoc])
        })

        it('generates a fresh AI review for the resubmitted code and keeps the previous round (OTTER-779)', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-SUBMITTED',
            })
            // A change request on round 1, so the resubmit opens round 2.
            await insertStatus(job.id, 'CODE-CHANGES-REQUESTED')
            const staleExplanation = 'Summary of the previously submitted code'
            await db
                .insertInto('studyReview')
                .values({
                    studyJobId: job.id,
                    report: {
                        proposalSummary: 'old proposal summary',
                        codeExplanation: staleExplanation,
                        alignmentCheck: { isAligned: true, findings: [] },
                        complianceCheck: { isCompliant: true, findings: [] },
                    },
                })
                .execute()

            const root = await createWorkspaceDir('resubmit-regen-review')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { 'main.R': 'print("new code")' })

            const result = actionResult(
                await resubmitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R'],
                    resubmissionNote: wordsString(10),
                }),
            )
            expect(result.studyJobId).toBe(job.id)

            await flushDeferred()

            const review = await getStudyReviewForJob(await latestJobForStudy(study.id))
            expect(review?.report?.codeExplanation).not.toBe(staleExplanation)

            // The previous round keeps its own row rather than being destroyed to make room, which
            // is what lets a late write be told from the current one.
            const rounds = await db
                .selectFrom('studyReview')
                .select('round')
                .where('studyJobId', '=', job.id)
                .orderBy('round')
                .execute()
            expect(rounds.map((row) => row.round)).toEqual([1, 2])
        })

        it('rejects an empty note', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-CHANGES-REQUESTED',
            })

            const root = await createWorkspaceDir('resubmit-empty-note')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { 'main.R': 'print("main")' })

            const result = await resubmitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'main.R',
                fileNames: ['main.R'],
                resubmissionNote: '',
            })
            expect(result).toHaveProperty('error')
        })

        it('rejects a note one character over the cap and accepts one at exactly the cap', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-CHANGES-REQUESTED',
            })

            const root = await createWorkspaceDir('resubmit-note-cap')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { 'main.R': 'print("main")' })

            const over = await resubmitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'main.R',
                fileNames: ['main.R'],
                resubmissionNote: 'x'.repeat(RESUBMIT_NOTE_MAX_CHARACTERS + 1),
            })
            expect(over).toHaveProperty('error')

            actionResult(
                await resubmitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R'],
                    resubmissionNote: `  ${'x'.repeat(RESUBMIT_NOTE_MAX_CHARACTERS)}  `,
                }),
            )
        })

        it('rejects when latest job status is not in the allowed set', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-SUBMITTED',
            })

            const root = await createWorkspaceDir('resubmit-wrong-status')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { 'main.R': 'print("main")' })

            const result = await resubmitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'main.R',
                fileNames: ['main.R'],
                resubmissionNote: wordsString(10),
            })
            expect(result).toHaveProperty('error')
        })

        it('resubmits when CODE-CHANGES-REQUESTED exists but a later CODE-SCANNED sorts first', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-SUBMITTED',
            })
            await insertStatus(job.id, 'CODE-CHANGES-REQUESTED')
            await insertStatus(job.id, 'CODE-SCANNED')

            const root = await createWorkspaceDir('resubmit-late-scan')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { 'main.R': 'print("main")' })

            const result = actionResult(
                await resubmitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R'],
                    resubmissionNote: wordsString(10),
                }),
            )
            expect(result.studyJobId).toBeDefined()
        })

        it('resubmits a results-ready study when FILES-APPROVED is buried under a later CODE-SCANNED', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-SUBMITTED',
            })
            await insertStatus(job.id, 'CODE-APPROVED')
            await insertStatus(job.id, 'RUN-COMPLETE')
            await insertStatus(job.id, 'FILES-APPROVED')
            await insertStatus(job.id, 'CODE-SCANNED')

            const root = await createWorkspaceDir('resubmit-results-ready')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { 'main.R': 'print("main")' })

            const result = actionResult(
                await resubmitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R'],
                    resubmissionNote: wordsString(10),
                }),
            )
            expect(result.studyJobId).toBeDefined()
        })

        it('rejects the final submit when a CODE-CHANGES-REQUESTED is stale (fresh CODE-SUBMITTED appended)', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { study, job } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-SUBMITTED',
            })
            await insertStatus(job.id, 'CODE-CHANGES-REQUESTED')
            await insertStatus(job.id, 'CODE-SUBMITTED')

            const result = await resubmitStudyCodeAction({
                studyId: study.id,
                mainFileName: 'main.R',
                fileNames: ['main.R'],
                resubmissionNote: wordsString(10),
            })
            expect(result).toHaveProperty('error')
        })
    })

    // OTTER-937: the actor reads their own change as seen even when no leave stamp follows it.
    describe('own changes are not unread for their author', () => {
        const anHourAgo = () => new Date(Date.now() - 60 * 60 * 1000)

        it('creating a draft leaves it read for its creator only', async () => {
            const { lab, studyId, user } = await createTestProposalDraft({ enclaveSlug: 'otter-937-create' })
            const { user: teammate } = await insertTestUser({ org: lab })

            expect(await isUnreadOnOrgDashboard(lab.slug, studyId, 'researcher')).toBe(false)
            expect(await studyOpenedAt(studyId, user.id)).not.toBeNull()
            expect(await studyOpenedAt(studyId, teammate.id)).toBeNull()
        })

        it('submitting a proposal leaves it read for the submitter, not for a co-author', async () => {
            const { lab, studyId, user } = await createTestProposalDraft({ enclaveSlug: 'otter-937-submit' })
            const { user: coAuthor } = await insertTestUser({ org: lab })
            const earlier = anHourAgo()
            await stampStudyOpened(studyId, [user.id, coAuthor.id], earlier)

            actionResult(await finalizeStudySubmissionAction({ studyId }))

            expect(await isUnreadOnOrgDashboard(lab.slug, studyId, 'researcher')).toBe(false)
            expect(await isUnreadOnMyStudies(studyId)).toBe(false)
            expect(actionResult(await fetchNavUnreadAction())).toEqual({
                myStudies: { researcher: false, reviewer: false },
                orgSlugs: [],
            })
            expect(await studyOpenedAt(studyId, coAuthor.id)).toEqual(earlier)
        })

        it('submitting code leaves the study read for the submitter, not for a co-author', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { user: coAuthor } = await insertTestUser({ org })
            const { study } = await insertTestStudyOnly({ org, researcherId: user.id })
            await ensureRoundJobForLaunch(db, study.id)
            const root = await createWorkspaceDir('otter-937-submit-code')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { 'main.R': 'print("main")' })
            const earlier = anHourAgo()
            await stampStudyOpened(study.id, [user.id, coAuthor.id], earlier)

            actionResult(
                await submitStudyCodeAction({ studyId: study.id, mainFileName: 'main.R', fileNames: ['main.R'] }),
            )

            expect(await isUnreadOnOrgDashboard(org.slug, study.id, 'researcher')).toBe(false)
            expect(await studyOpenedAt(study.id, coAuthor.id)).toEqual(earlier)
        })

        it('resubmitting code leaves the study read for the resubmitter, not for a co-author', async () => {
            const { org, user } = await mockSessionWithTestData({ orgType: 'lab' })
            const { user: coAuthor } = await insertTestUser({ org })
            const { study } = await insertTestStudyJobData({
                org,
                researcherId: user.id,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-CHANGES-REQUESTED',
            })
            const root = await createWorkspaceDir('otter-937-resubmit-code')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, study.id, { 'main.R': 'print("main")' })
            const earlier = anHourAgo()
            await stampStudyOpened(study.id, [user.id, coAuthor.id], earlier)

            actionResult(
                await resubmitStudyCodeAction({
                    studyId: study.id,
                    mainFileName: 'main.R',
                    fileNames: ['main.R'],
                    resubmissionNote: buildFeedback(10),
                }),
            )

            expect(await isUnreadOnOrgDashboard(org.slug, study.id, 'researcher')).toBe(false)
            expect(await studyOpenedAt(study.id, coAuthor.id)).toEqual(earlier)
        })
    })

    describe('proposal status across code rounds', () => {
        it('stays APPROVED with a stable submittedAt through submit, clarification, and resubmit', async () => {
            const enclave = await insertTestOrg({ type: 'enclave', slug: 'test-status-roundtrip' })
            const lab = await insertTestOrg({ slug: `${enclave.slug}-lab`, type: 'lab' })

            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
            const draft = actionResult(
                await onSaveDraftStudyAction({
                    orgSlug: enclave.slug,
                    studyInfo: { title: 'Status round trip', piName: 'PI', language: 'R' as const },
                    submittingOrgSlug: lab.slug,
                }),
            )
            actionResult(await finalizeStudySubmissionAction({ studyId: draft.studyId }))

            const studyRow = () =>
                db
                    .selectFrom('study')
                    .select(['status', 'approvedAt', 'submittedAt'])
                    .where('id', '=', draft.studyId)
                    .executeTakeFirstOrThrow()

            await mockSessionWithTestData({ orgSlug: enclave.slug, orgType: 'enclave' })
            actionResult(
                await submitProposalReviewAction({
                    studyId: draft.studyId,
                    orgSlug: enclave.slug,
                    decision: 'approve',
                    feedback: buildFeedback(60),
                    reviewVersion: 1,
                }),
            )

            const approved = await studyRow()
            expect(approved.status).toBe('APPROVED')
            expect(approved.approvedAt).not.toBeNull()

            const { user: researcher } = await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
            await seedAcknowledgedStudyAgreement(draft.studyId)
            await ensureRoundJobForLaunch(db, draft.studyId)
            const root = await createWorkspaceDir('roundtrip-ide')
            workspaceRoots.push(root)
            await writeWorkspaceFiles(root, draft.studyId, { 'main.R': 'print("main")' })
            actionResult(
                await submitStudyCodeAction({
                    studyId: draft.studyId,
                    mainFileName: 'main.R',
                    fileNames: ['main.R'],
                }),
            )

            const afterSubmit = await studyRow()
            expect(afterSubmit.status).toBe('APPROVED')
            expect(afterSubmit.submittedAt).toEqual(approved.submittedAt)

            await flushDeferred()
            const auditEntries = await getAuditEntries(draft.studyId, 'STUDY')
            expect(auditEntries).toContainEqual({
                eventType: 'UPDATED',
                recordType: 'STUDY',
                recordId: draft.studyId,
                userId: researcher.id,
            })

            await mockSessionWithTestData({ orgSlug: enclave.slug, orgType: 'enclave' })
            await seedAcknowledgedStudyAgreement(draft.studyId)
            actionResult(
                await submitCodeReviewDecisionAction({
                    studyId: draft.studyId,
                    orgSlug: enclave.slug,
                    decision: 'needs-clarification',
                    feedback: buildFeedback(60),
                    criteria: {
                        proposalAlignment: 'yes',
                        agreementCompliance: 'yes',
                        privacyProtection: 'yes',
                    },
                }),
            )

            const afterDecision = await studyRow()
            expect(afterDecision.status).toBe('APPROVED')

            await mockSessionWithTestData({ orgSlug: lab.slug, orgType: 'lab' })
            await seedAcknowledgedStudyAgreement(draft.studyId)
            await writeWorkspaceFiles(root, draft.studyId, { 'main.R': 'print("revised")' })
            actionResult(
                await resubmitStudyCodeAction({
                    studyId: draft.studyId,
                    mainFileName: 'main.R',
                    fileNames: ['main.R'],
                    resubmissionNote: buildFeedback(10),
                }),
            )

            const afterResubmit = await studyRow()
            expect(afterResubmit.status).toBe('APPROVED')
            expect(afterResubmit.submittedAt).toEqual(approved.submittedAt)
        })
    })
})

describe('getDraftStudyAction subject (MA-6)', () => {
    // OTTER-596: the Data Partner may not read an unsubmitted proposal, not even through the error.
    it('gives a reviewer of the study enclave no draft content on a DRAFT', async () => {
        const { enclave, studyId } = await createTestProposalDraft({
            enclaveSlug: 'ma6-draft-enclave',
            studyInfo: { title: 'Confidential draft title' },
        })
        await db
            .updateTable('study')
            .set({ researchQuestions: lexicalJson('Confidential research question') })
            .where('id', '=', studyId)
            .execute()
        await mockSessionWithTestData({ orgSlug: enclave.slug, orgType: 'enclave' })
        vi.spyOn(logger, 'warn').mockImplementation(() => undefined)

        const result = await getDraftStudyAction({ studyId })
        const denied = (result as { error: { permission_denied: string } }).error.permission_denied

        expect(denied).not.toContain(studyId)
        expect(denied).not.toContain('Confidential draft title')
        expect(denied).not.toContain('Confidential research question')

        const warning = String(vi.mocked(logger.warn).mock.calls[0][0])
        expect(warning).toContain(studyId)
        expect(warning).not.toContain('Confidential draft title')
        expect(warning).not.toContain('Confidential research question')
    })
})
