import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/database'
import { openStudyJob, writeJobStatus } from '@/database/job-status-writer'
import type { StudyJobStatus } from '@/database/types'
import { outputsReviewFeedbackDocName } from '@/lib/collaboration-documents'
import { extractTextFromLexical } from '@/lib/lexical'
import logger from '@/lib/logger'
import { projectStudyState, resolvePillId, resolveScreen } from '@/lib/study-screen'
import {
    fetchEncryptedJobFilesAction,
    fetchLabPublicKeysAction,
    submitOutputsDecisionAction,
} from '@/server/actions/study-job.actions'
import { getCodeReviewFeedbackAction } from '@/server/actions/review-feedback.actions'
import {
    fetchJobFileActivityAction,
    recordJobFileActivityAction,
} from '@/server/actions/study-job-file-activity.actions'
import { rowStudyState } from '@/lib/study-screen/dashboard-raw-state'
import type { StudyRow } from '@/lib/study-screen/dashboard-row.types'
import { fetchStudiesForOrgAction } from '@/server/actions/study-dashboard.actions'
import { isHeldBackFromOutputs, mayOpenOutputs } from '@/server/db/fusion-outputs'
import { getReviewerPublicKeysForJob } from '@/server/db/queries'
import { rawStudyStateForStudy } from '@/server/db/study-state-query'
import { resubmittableCode } from '@/server/study-code-gate'
import { insertTestFusionStudy, type FusionSide } from '@/tests/fusion.helpers'
import {
    actionResult,
    buildFeedback,
    faker,
    insertTestOrg,
    insertTestUser,
    mockSessionWithTestData,
    seedAcknowledgedStudyAgreement,
} from '@/tests/unit.helpers'
import { ensureFusionRoundJobs } from './code'
import { canRunFusionAgain } from './run-again'

const LAB_FINGERPRINT = 'lab-researcher-key'

beforeEach(() => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
    vi.restoreAllMocks()
})

type Side = Pick<FusionSide, 'org' | 'jobId' | 'role'>

const move = async ({ jobId }: Pick<Side, 'jobId'>, ...statuses: StudyJobStatus[]) => {
    for (const status of statuses) await writeJobStatus(db, jobId, status, { actor: 'qa' })
}

const addSource = async (studyId: string): Promise<Side> => {
    const org = await insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type: 'enclave' })
    await db.insertInto('fusionStudyOrg').values({ studyId, orgId: org.id, role: 'source' }).execute()
    const job = await openStudyJob(db, studyId, { actor: 'qa', sourceOrgId: org.id })
    return { org, jobId: job.id, role: 'source' }
}

const setFingerprint = (userId: string, fingerprint: string) =>
    db
        .insertInto('userPublicKey')
        .values({ userId, publicKey: Buffer.from(fingerprint), fingerprint })
        .onConflict((oc) => oc.column('userId').doUpdateSet({ fingerprint }))
        .execute()

// One destination and two sources, all of whose jobs ended with `outcome`. The lab holds one key.
const ranStudy = async (outcome: 'RUN-COMPLETE' | 'JOB-ERRORED' = 'RUN-COMPLETE') => {
    const { studyId, source, destination } = await insertTestFusionStudy()
    const other = await addSource(studyId)
    for (const side of [destination, source, other]) {
        await move(side, 'CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-READY', 'JOB-RUNNING', outcome)
    }
    const study = await db
        .selectFrom('study')
        .innerJoin('org', 'org.id', 'study.submittedByOrgId')
        .selectAll('org')
        .where('study.id', '=', studyId)
        .executeTakeFirstOrThrow()
    const { user: researcher } = await insertTestUser({ org: study })
    await setFingerprint(researcher.id, LAB_FINGERPRINT)
    const file = await db
        .insertInto('studyJobFile')
        .values({
            studyJobId: destination.jobId,
            name: 'encrypted-results.zip',
            path: `tests/${destination.jobId}/encrypted-results.zip`,
            fileType: 'ENCRYPTED-RESULT',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    return { studyId, source, other, destination, fileId: file.id }
}

type Fixture = Awaited<ReturnType<typeof ranStudy>>

const signInAs = async ({ studyId }: Pick<Fixture, 'studyId'>, side: Side) => {
    const session = await mockSessionWithTestData({ orgSlug: side.org.slug, orgType: 'enclave' })
    await seedAcknowledgedStudyAgreement(studyId)
    return session
}

const decide = async (fusion: Fixture, side: Side, decision: 'share-outputs' | 'share-feedback-only') => {
    await signInAs(fusion, side)
    return submitOutputsDecisionAction({
        orgSlug: side.org.slug,
        studyJobId: fusion.destination.jobId,
        decision,
        feedback: `${side.org.slug} says ${buildFeedback(5)}`,
        sharedFiles:
            decision === 'share-outputs'
                ? [
                      {
                          studyJobFileId: fusion.fileId,
                          filePath: 'results.csv',
                          keys: [{ fingerprint: LAB_FINGERPRINT, crypt: `wrapped-by-${side.org.slug}` }],
                      },
                  ]
                : [],
    })
}

const approve = async (fusion: Fixture, side: Side) => actionResult(await decide(fusion, side, 'share-outputs'))

const statusOf = async ({ jobId }: Side) =>
    (await db.selectFrom('studyJob').select('currentStatus').where('id', '=', jobId).executeTakeFirstOrThrow())
        .currentStatus

const labComments = ({ studyId }: Fixture) =>
    db
        .selectFrom('studyReviewComment')
        .select(['decision', 'studyJobId', 'body'])
        .where('studyId', '=', studyId)
        .where('reviewKind', '=', 'RESULTS')
        .execute()

const sharedKeys = ({ fileId }: Fixture) =>
    db.selectFrom('studyJobFileRecipientKey').select('crypt').where('studyJobFileId', '=', fileId).execute()

const screenFor = async ({ studyId }: Fixture, side: Side) => {
    const raw = await rawStudyStateForStudy(studyId, db, {
        sourceOrgId: side.role === 'source' ? side.org.id : null,
    })
    const state = projectStudyState(raw!)
    return { screen: resolveScreen('reviewer', state).screen, pill: resolvePillId('reviewer', state) }
}

const labPill = async ({ studyId }: Fixture) =>
    resolvePillId('researcher', projectStudyState((await rawStudyStateForStudy(studyId, db))!))

describe('deciding on the outputs of a fusion study', () => {
    it('shares them once the destination and then every source approved', async () => {
        const fusion = await ranStudy()
        const { destination, source, other } = fusion

        await approve(fusion, destination)
        await approve(fusion, other)
        expect(await labComments(fusion)).toEqual([])
        expect(await sharedKeys(fusion)).toEqual([])
        for (const side of [destination, source, other]) expect(await statusOf(side)).toBe('RUN-COMPLETE')
        expect(await labPill(fusion)).toBe('outputs-awaiting')

        await approve(fusion, source)
        for (const side of [destination, source, other]) expect(await statusOf(side)).toBe('FILES-APPROVED')
        // Only the last approver's keys reach the lab.
        expect(await sharedKeys(fusion)).toEqual([{ crypt: `wrapped-by-${source.org.slug}` }])
        const comments = await labComments(fusion)
        expect(comments).toMatchObject([{ decision: 'APPROVE', studyJobId: destination.jobId }])
        const text = extractTextFromLexical(JSON.stringify(comments[0].body))
        for (const side of [destination, source, other]) {
            expect(text).toContain(`${side.org.name} approved sharing the outputs`)
            expect(text).toContain(`${side.org.slug} says`)
        }
    })

    it('withholds them when the destination does, without asking the sources', async () => {
        const fusion = await ranStudy()
        actionResult(await decide(fusion, fusion.destination, 'share-feedback-only'))

        for (const side of [fusion.destination, fusion.source, fusion.other]) {
            expect(await statusOf(side)).toBe('FILES-REJECTED')
            expect(await screenFor(fusion, side)).toMatchObject({ screen: 'reviewer-outputs-decided' })
        }
        expect(await labComments(fusion)).toMatchObject([{ decision: 'NEEDS-CLARIFICATION' }])
        expect(await sharedKeys(fusion)).toEqual([])
    })

    it('withholds them when a source does, whoever approved before', async () => {
        const fusion = await ranStudy()
        await approve(fusion, fusion.destination)
        actionResult(await decide(fusion, fusion.source, 'share-feedback-only'))

        for (const side of [fusion.destination, fusion.source, fusion.other]) {
            expect(await statusOf(side)).toBe('FILES-REJECTED')
        }
        expect(await sharedKeys(fusion)).toEqual([])
        const [{ body }] = await labComments(fusion)
        const text = extractTextFromLexical(JSON.stringify(body))
        expect(text).toContain(`${fusion.source.org.name} did not approve sharing the outputs`)
        expect(text).not.toContain(fusion.other.org.name)
        expect(await decide(fusion, fusion.other, 'share-outputs')).toHaveProperty('error')
    })

    it('refuses a source before the destination, and a second decision by the same Data Partner', async () => {
        const fusion = await ranStudy()
        expect(JSON.stringify(await decide(fusion, fusion.source, 'share-outputs'))).toContain('first')
        await approve(fusion, fusion.destination)
        expect(JSON.stringify(await decide(fusion, fusion.destination, 'share-feedback-only'))).toContain('already')
        expect(await statusOf(fusion.destination)).toBe('RUN-COMPLETE')
    })

    it('refuses an organization outside the study and a job that has no outputs', async () => {
        const fusion = await ranStudy()
        await approve(fusion, fusion.destination)
        const outsider = await insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type: 'enclave' })
        expect(await decide(fusion, { org: outsider, jobId: '', role: 'source' }, 'share-outputs')).toHaveProperty(
            'error',
        )
        await signInAs(fusion, fusion.source)
        const onOwnJob = await submitOutputsDecisionAction({
            orgSlug: fusion.source.org.slug,
            studyJobId: fusion.source.jobId,
            decision: 'share-feedback-only',
            feedback: buildFeedback(5),
            sharedFiles: [],
        })
        expect(onOwnJob).toHaveProperty('error')
        expect(await statusOf(fusion.source)).toBe('RUN-COMPLETE')
    })

    it("deletes only the deciding Data Partner's feedback draft until the review is over", async () => {
        const fusion = await ranStudy()
        const names = [fusion.destination, fusion.source, fusion.other].map((side) =>
            outputsReviewFeedbackDocName(side.jobId),
        )
        await db
            .insertInto('yjsDocument')
            .values(names.map((name) => ({ name, studyId: fusion.studyId, data: Buffer.from('draft') })))
            .execute()
        const drafts = async () =>
            (await db.selectFrom('yjsDocument').select('name').where('name', 'in', names).execute()).map(
                ({ name }) => name,
            )

        await approve(fusion, fusion.destination)
        expect((await drafts()).sort()).toEqual(names.slice(1).sort())
        actionResult(await decide(fusion, fusion.source, 'share-feedback-only'))
        expect(await drafts()).toEqual([])
    })
})

describe('what each Data Partner sees', () => {
    it('the destination reviews first, then the sources', async () => {
        const fusion = await ranStudy()
        const waiting = { screen: 'reviewer-outputs-waiting', pill: 'outputs-in-review' }
        const open = { screen: 'reviewer-outputs-available', pill: 'outputs-need-review' }
        expect(await screenFor(fusion, fusion.destination)).toEqual(open)
        expect(await screenFor(fusion, fusion.source)).toEqual(waiting)

        await approve(fusion, fusion.destination)
        expect(await screenFor(fusion, fusion.destination)).toEqual(waiting)
        expect(await screenFor(fusion, fusion.source)).toEqual(open)

        await approve(fusion, fusion.source)
        expect(await screenFor(fusion, fusion.source)).toEqual(waiting)
        expect(await screenFor(fusion, fusion.other)).toEqual(open)
    })

    it('a failed run waits for the destination too', async () => {
        const fusion = await ranStudy('JOB-ERRORED')
        expect(await screenFor(fusion, fusion.source)).toMatchObject({ screen: 'reviewer-outputs-waiting' })
        await approve(fusion, fusion.destination)
        expect(await screenFor(fusion, fusion.source)).toMatchObject({ screen: 'reviewer-outputs-errored' })
        expect(await canRunFusionAgain(db, fusion.studyId)).toBe(false)
    })

    it('a source that finished before the destination still reads as running', async () => {
        const { studyId, source, destination } = await insertTestFusionStudy()
        await move(source, 'CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-READY', 'JOB-RUNNING', 'RUN-COMPLETE')
        await move(destination, 'CODE-SUBMITTED', 'CODE-APPROVED', 'JOB-READY', 'JOB-RUNNING')
        const state = projectStudyState((await rawStudyStateForStudy(studyId, db, { sourceOrgId: source.org.id }))!)
        expect(state).toMatchObject({ outputsReviewTurn: 'not-ready', hasResults: false })
        expect(resolvePillId('reviewer', state)).toBe('code-running')
    })
})

describe('the dashboards', () => {
    const rowOn = async ({ studyId }: Pick<Fixture, 'studyId'>, side: Side) => {
        await signInAs({ studyId }, side)
        const rows = actionResult(await fetchStudiesForOrgAction({ orgSlug: side.org.slug }))
        return rows.find((row) => row.id === studyId) as StudyRow
    }
    const pillOf = (row: StudyRow) => resolvePillId('reviewer', rowStudyState(row))

    it("follow the Data Partner's own job and its turn", async () => {
        const { studyId, source, destination } = await insertTestFusionStudy()
        await move(destination, 'CODE-SUBMITTED', 'CODE-APPROVED')
        await move(source, 'CODE-SUBMITTED')
        expect(pillOf(await rowOn({ studyId }, source))).toBe('code-needs-review')
        expect(pillOf(await rowOn({ studyId }, destination))).toBe('code-approved')
    })

    it('say whose turn the outputs review is', async () => {
        const fusion = await ranStudy()
        expect(pillOf(await rowOn(fusion, fusion.source))).toBe('outputs-in-review')
        expect(pillOf(await rowOn(fusion, fusion.destination))).toBe('outputs-need-review')
        await approve(fusion, fusion.destination)
        expect(pillOf(await rowOn(fusion, fusion.source))).toBe('outputs-need-review')
        expect(pillOf(await rowOn(fusion, fusion.destination))).toBe('outputs-in-review')
    })
})

describe('who can open the outputs', () => {
    const open = async (fusion: Fixture, side: Side) => {
        await signInAs(fusion, side)
        return fetchEncryptedJobFilesAction({ jobId: fusion.destination.jobId, type: 'reviewer' })
    }

    it('a source only once the destination approved them', async () => {
        vi.spyOn(await import('@/server/storage'), 'fetchFileContents').mockResolvedValue(new Blob())
        const fusion = await ranStudy()
        expect(await open(fusion, fusion.source)).toHaveProperty('error')
        expect(actionResult(await open(fusion, fusion.destination))).toHaveLength(1)
        await approve(fusion, fusion.destination)
        expect(actionResult(await open(fusion, fusion.source))).toHaveLength(1)
    })

    it('a source that may open them sees and records its own file activity on them', async () => {
        const fusion = await ranStudy()
        const { destination, source, fileId } = fusion
        const activity = { jobId: destination.jobId, orgSlug: source.org.slug }
        const viewed = {
            ...activity,
            files: [{ studyJobFileId: fileId, filePath: 'results.csv' }],
            action: 'VIEWED' as const,
        }

        await signInAs(fusion, source)
        expect(await fetchJobFileActivityAction(activity)).toMatchObject({ error: expect.anything() })

        await approve(fusion, destination)
        await signInAs(fusion, source)
        actionResult(await recordJobFileActivityAction(viewed))
        expect(actionResult(await fetchJobFileActivityAction(activity))).toMatchObject([{ action: 'VIEWED' }])

        // The destination's reviewers see their own side's activity, not the source's.
        await signInAs(fusion, destination)
        const own = { jobId: destination.jobId, orgSlug: destination.org.slug }
        expect(actionResult(await fetchJobFileActivityAction(own))).toEqual([])
    })

    it('no source, ever, when the destination withheld them', async () => {
        const fusion = await ranStudy()
        actionResult(await decide(fusion, fusion.destination, 'share-feedback-only'))
        expect(await open(fusion, fusion.source)).toHaveProperty('error')
        const outputs = { studyJobId: fusion.destination.jobId, orgId: fusion.source.org.id }
        expect(await mayOpenOutputs(db, outputs)).toBe(false)
    })

    it('someone in both the lab and a source waits for the destination like any source', async () => {
        const fusion = await ranStudy()
        const { submittedByOrgId: labId } = await db
            .selectFrom('study')
            .select('submittedByOrgId')
            .where('id', '=', fusion.studyId)
            .executeTakeFirstOrThrow()
        const heldBack = (studyJobId: string, memberOrgIds: string[]) =>
            isHeldBackFromOutputs(db, { studyJobId, memberOrgIds })
        const outputsJobId = fusion.destination.jobId

        expect(await heldBack(outputsJobId, [labId, fusion.source.org.id])).toBe(true)
        // The lab alone cannot decrypt them, and the destination holds them already.
        expect(await heldBack(outputsJobId, [labId])).toBe(false)
        expect(await heldBack(outputsJobId, [fusion.source.org.id, fusion.destination.org.id])).toBe(false)
        // A source's own job holds only its own files.
        expect(await heldBack(fusion.source.jobId, [labId, fusion.source.org.id])).toBe(false)

        await approve(fusion, fusion.destination)
        expect(await heldBack(outputsJobId, [labId, fusion.source.org.id])).toBe(false)
    })

    it('are the reviewers of every Data Partner the enclave encrypts them to', async () => {
        const fusion = await ranStudy()
        const addReviewer = async ({ org }: Side, fingerprint: string) => {
            const { user } = await insertTestUser({ org })
            await setFingerprint(user.id, fingerprint)
        }
        await addReviewer(fusion.destination, 'destination-key')
        await addReviewer(fusion.source, 'source-key')
        const recipients = async ({ jobId }: Side) =>
            (await getReviewerPublicKeysForJob(jobId)).map((key) => key.fingerprint)

        expect(await recipients(fusion.destination)).toEqual(expect.arrayContaining(['destination-key', 'source-key']))
        expect(await recipients(fusion.destination)).not.toContain(LAB_FINGERPRINT)
        expect(await recipients(fusion.source)).not.toContain('destination-key')
    })

    it("not the destination's reviewer, for a source's own job", async () => {
        const fusion = await ranStudy()
        const sourceJob = { studyJobId: fusion.source.jobId, orgId: fusion.destination.org.id }
        expect(await mayOpenOutputs(db, sourceJob)).toBe(false)

        await signInAs(fusion, fusion.destination)
        expect(await fetchEncryptedJobFilesAction({ jobId: fusion.source.jobId, type: 'reviewer' })).toHaveProperty(
            'error',
        )
    })

    it("a reviewer reads the code review of its own Data Partner, and the lab reads every one's", async () => {
        const fusion = await ranStudy()
        const thread = (sourceOrgId: string | null) =>
            getCodeReviewFeedbackAction({ studyId: fusion.studyId, sourceOrgId })

        await signInAs(fusion, fusion.source)
        expect(actionResult(await thread(fusion.source.org.id))).toEqual([])
        expect(await thread(null)).toHaveProperty('error')
        expect(await thread(fusion.other.org.id)).toHaveProperty('error')

        await signInAs(fusion, fusion.destination)
        expect(actionResult(await thread(null))).toEqual([])
        expect(await thread(fusion.source.org.id)).toHaveProperty('error')
    })

    it("a source's reviewer reads the lab's keys, to share the outputs with it", async () => {
        const fusion = await ranStudy()
        await signInAs(fusion, fusion.source)
        const keys = actionResult(await fetchLabPublicKeysAction({ studyId: fusion.studyId }))
        expect(keys.map((key) => key.fingerprint)).toEqual([LAB_FINGERPRINT])
    })
})

describe('the round after the outputs decision', () => {
    it('asks for the code of every side and opens a new job for each', async () => {
        const fusion = await ranStudy()
        actionResult(await decide(fusion, fusion.destination, 'share-feedback-only'))

        const resubmittable = await resubmittableCode(db, fusion.studyId)
        expect(resubmittable.ownCode).toBe(true)
        expect(resubmittable.sources.map((source) => source.orgId).sort()).toEqual(
            [fusion.source.org.id, fusion.other.org.id].sort(),
        )

        const { primary, sources } = await ensureFusionRoundJobs(db, fusion.studyId)
        const reused = [fusion.destination, fusion.source, fusion.other].map((side) => side.jobId)
        for (const job of [primary, ...sources.map((source) => source.job)]) {
            expect(job.created).toBe(true)
            expect(reused).not.toContain(job.id)
        }
    })
})
