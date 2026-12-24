import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/database'
import { openStudyJob, writeJobStatus } from '@/database/job-status-writer'
import type { StudyJobFileType, StudyJobStatus } from '@/database/types'
import logger from '@/lib/logger'
import { projectStudyState } from '@/lib/study-screen'
import { runFusionAgainAction, submitOutputsDecisionAction } from '@/server/actions/study-job.actions'
import { storeS3File } from '@/server/aws'
import { setOrgFusionEnabled } from '@/server/db/fusion-flags'
import { priorCodeRunsForStudy } from '@/server/db/queries'
import { rawStudyStateForStudy } from '@/server/db/study-state-query'
import { formFusionRuns, syncFusionRuns } from '@/server/fusion/runs'
import { fetchFileContents } from '@/server/storage'
import { insertTestFusionStudy, insertTestLegRun, type FusionFixture, type FusionSide } from '@/tests/fusion.helpers'
import {
    actionResult,
    buildFeedback,
    faker,
    insertTestOrg,
    mockSessionWithTestData,
    seedAcknowledgedStudyAgreement,
} from '@/tests/unit.helpers'
import { canRunFusionAgain } from './run-again'

beforeEach(() => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
    vi.restoreAllMocks()
})

const move = async ({ jobId }: Pick<FusionSide, 'jobId'>, ...statuses: StudyJobStatus[]) => {
    for (const status of statuses) await writeJobStatus(db, jobId, status, { actor: 'qa' })
}

const addFile = async ({ jobId, org }: FusionSide, studyId: string, fileType: StudyJobFileType, name: string) => {
    const path = `tests/${jobId}/${name}`
    await storeS3File({ orgSlug: org.slug, studyId }, new Blob([`${jobId} ${name}`]).stream(), path)
    await db.insertInto('studyJobFile').values({ studyJobId: jobId, name, fileType, path }).execute()
}

// Every side approved its code and the run was formed; builds are simulated, so both are ready.
const startedStudy = async () => {
    const fusion = await insertTestFusionStudy()
    await db.deleteFrom('fusionLegRun').where('legId', '=', fusion.legId).execute()
    const study = await db
        .selectFrom('study')
        .select('submittedByOrgId')
        .where('id', '=', fusion.studyId)
        .executeTakeFirstOrThrow()
    for (const orgId of [study.submittedByOrgId, fusion.source.org.id, fusion.destination.org.id]) {
        await setOrgFusionEnabled(db, { orgId, enabled: true })
    }
    for (const side of [fusion.source, fusion.destination]) {
        await addFile(side, fusion.studyId, 'MAIN-CODE', 'main.r')
        await addFile(side, fusion.studyId, 'SUPPLEMENTAL-CODE', 'helper.r')
        await addFile(side, fusion.studyId, 'SECURITY-SCAN-LOG', 'scan.log')
        // Bound to this job by its manifest, so a rerun must not carry it over.
        await addFile(side, fusion.studyId, 'ENCRYPTED-SECURITY-SCAN-LOG', 'scan.zip')
        await move(side, 'CODE-SUBMITTED', 'CODE-CHANGES-REQUESTED', 'CODE-SUBMITTED', 'CODE-SCANNED', 'CODE-APPROVED')
    }
    await formFusionRuns(db, fusion.studyId)
    return fusion
}

const failedStudy = async () => {
    const fusion = await startedStudy()
    await move(fusion.source, 'JOB-RUNNING', 'JOB-ERRORED')
    await syncFusionRuns(db, fusion.studyId)
    await addFile(fusion.destination, fusion.studyId, 'ENCRYPTED-CODE-RUN-LOG', 'run.log')
    return fusion
}

const signInAs = async ({ studyId }: FusionFixture, side: FusionSide) => {
    await mockSessionWithTestData({ orgSlug: side.org.slug, orgType: 'enclave' })
    await seedAcknowledgedStudyAgreement(studyId)
}

const runAgain = async (fusion: FusionFixture) => {
    await signInAs(fusion, fusion.destination)
    return runFusionAgainAction({ studyJobId: fusion.destination.jobId })
}

const jobsOf = ({ studyId }: FusionFixture, { role, org }: FusionSide) =>
    db
        .selectFrom('studyJob')
        .selectAll('studyJob')
        .where('studyId', '=', studyId)
        .where('sourceOrgId', 'is not distinct from', role === 'source' ? org.id : null)
        .orderBy('id')
        .execute()

const historyOf = (jobId: string, statuses: StudyJobStatus[]) =>
    db
        .selectFrom('jobStatusChange')
        .select(['status', 'userId', 'createdAt'])
        .where('studyJobId', '=', jobId)
        .where('status', 'in', statuses)
        .orderBy('createdAt', 'desc')
        .execute()

const runsOf = ({ legId }: FusionFixture) =>
    db.selectFrom('fusionLegRun').selectAll('fusionLegRun').where('legId', '=', legId).orderBy('attempt').execute()

describe('running a failed fusion study again', () => {
    it('starts a new attempt on new jobs with the approval of every side', async () => {
        const fusion = await failedStudy()
        expect(await canRunFusionAgain(db, fusion.studyId)).toBe(true)
        actionResult(await runAgain(fusion))

        for (const side of [fusion.source, fusion.destination]) {
            const [failed, current, ...others] = await jobsOf(fusion, side)
            expect(others).toEqual([])
            expect(failed).toMatchObject({ id: side.jobId, currentStatus: 'JOB-ERRORED' })
            expect(current).toMatchObject({ currentStatus: 'JOB-READY', round: failed.round })
            // The approval as it was given, not one made up for the new run.
            expect(await historyOf(current.id, ['CODE-APPROVED'])).toEqual(
                await historyOf(side.jobId, ['CODE-APPROVED']),
            )
            expect(await historyOf(current.id, ['CODE-CHANGES-REQUESTED', 'JOB-ERRORED'])).toEqual([])
        }

        const [first, second] = await runsOf(fusion)
        expect(first.status).toBe('FAILED')
        expect(second).toMatchObject({ attempt: 2, status: 'READY' })
        expect(second.relaySessionId).not.toBe(first.relaySessionId)
        expect(second.destinationJobId).toBe((await jobsOf(fusion, fusion.destination))[1].id)
        expect(second.sourceJobId).toBe((await jobsOf(fusion, fusion.source))[1].id)
        expect(await canRunFusionAgain(db, fusion.studyId)).toBe(false)
    })

    it('copies the approved code to the new job and leaves the failed run its own logs', async () => {
        const fusion = await failedStudy()
        actionResult(await runAgain(fusion))

        for (const side of [fusion.source, fusion.destination]) {
            const { id } = (await jobsOf(fusion, side))[1]
            const files = await db
                .selectFrom('studyJobFile')
                .select(['name', 'fileType', 'path'])
                .where('studyJobId', '=', id)
                .orderBy('name')
                .execute()
            expect(files).toMatchObject([
                { name: 'helper.r', fileType: 'SUPPLEMENTAL-CODE' },
                { name: 'main.r', fileType: 'MAIN-CODE' },
                { name: 'scan.log', fileType: 'SECURITY-SCAN-LOG' },
            ])
            const main = files[1].path
            expect(main).toBe(`studies/${side.org.slug}/${fusion.studyId}/jobs/${id}/code/main.r`)
            expect(await (await fetchFileContents(main)).text()).toBe(`${side.jobId} main.r`)
        }
    })

    it('shows the new run as under way and the failed one in the history', async () => {
        const fusion = await failedStudy()
        actionResult(await runAgain(fusion))

        const state = projectStudyState((await rawStudyStateForStudy(fusion.studyId, db))!)
        expect(state).toMatchObject({ codeDecision: 'CODE-APPROVED', hasResults: false, resultsErrored: false })
        const current = (await jobsOf(fusion, fusion.destination))[1]
        expect((await priorCodeRunsForStudy(fusion.studyId, current.id)).map((run) => run.id)).toEqual([
            fusion.destination.jobId,
        ])
    })

    it('can be repeated when the new run fails too', async () => {
        const fusion = await failedStudy()
        actionResult(await runAgain(fusion))
        const second = (await jobsOf(fusion, fusion.destination))[1]
        await move({ jobId: second.id }, 'JOB-ERRORED')
        await syncFusionRuns(db, fusion.studyId)

        actionResult(await runFusionAgainAction({ studyJobId: second.id }))
        expect((await runsOf(fusion)).map((run) => run.status)).toEqual(['FAILED', 'FAILED', 'READY'])
    })

    it('records who started it', async () => {
        const fusion = await failedStudy()
        actionResult(await runAgain(fusion))
        const rows = await db
            .selectFrom('audit')
            .select(['eventType', 'metadata'])
            .where('recordId', '=', fusion.studyId)
            .where('eventType', '=', 'UPDATED')
            .execute()
        expect(rows).toEqual([
            {
                eventType: 'UPDATED',
                metadata: {
                    action: 'fusion-run-again',
                    studyJobId: (await jobsOf(fusion, fusion.destination))[1].id,
                },
            },
        ])
    })

    it('starts one attempt for two clicks', async () => {
        const fusion = await failedStudy()
        actionResult(await runAgain(fusion))
        expect(await runFusionAgainAction({ studyJobId: fusion.destination.jobId })).toHaveProperty('error')
        expect(await runsOf(fusion)).toHaveLength(2)
    })

    it('refuses a decision on the failed run once it was run again', async () => {
        const fusion = await failedStudy()
        actionResult(await runAgain(fusion))
        const result = await submitOutputsDecisionAction({
            orgSlug: fusion.destination.org.slug,
            studyJobId: fusion.destination.jobId,
            decision: 'share-feedback-only',
            feedback: buildFeedback(20),
            sharedFiles: [],
        })
        expect(JSON.stringify(result)).toContain('run again')
        expect((await jobsOf(fusion, fusion.destination))[0].currentStatus).toBe('JOB-ERRORED')
    })
})

describe('a study with several sources', () => {
    // A second source whose leg completed before the first one failed.
    const addCompletedSource = async (fusion: FusionFixture) => {
        const org = await insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type: 'enclave' })
        await setOrgFusionEnabled(db, { orgId: org.id, enabled: true })
        await db
            .insertInto('fusionStudyOrg')
            .values({ studyId: fusion.studyId, orgId: org.id, role: 'source' })
            .execute()
        const { id: legId } = await db
            .insertInto('fusionLeg')
            .values({ studyId: fusion.studyId, sourceOrgId: org.id, destinationOrgId: fusion.destination.org.id })
            .returning('id')
            .executeTakeFirstOrThrow()
        const { id: jobId } = await openStudyJob(db, fusion.studyId, { actor: 'qa', sourceOrgId: org.id })
        const second: FusionSide = { ...fusion.source, org, jobId }
        await addFile(second, fusion.studyId, 'MAIN-CODE', 'main.r')
        await move(second, 'CODE-SUBMITTED', 'CODE-SCANNED', 'CODE-APPROVED', 'JOB-RUNNING', 'RUN-COMPLETE')
        await insertTestLegRun({ legId, source: second, destination: fusion.destination }, { status: 'COMPLETE' })
        return second
    }

    it('is run again when one source completed before another failed', async () => {
        const fusion = await failedStudy()
        const second = await addCompletedSource(fusion)
        expect(await canRunFusionAgain(db, fusion.studyId)).toBe(true)

        actionResult(await runAgain(fusion))

        expect(await jobsOf(fusion, second)).toHaveLength(2)
        expect(await jobsOf(fusion, fusion.source)).toHaveLength(2)
    })

    it('is run again when the exchange completed and the destination then failed', async () => {
        const fusion = await failedStudy()
        await db.updateTable('fusionLegRun').set({ status: 'COMPLETE' }).where('legId', '=', fusion.legId).execute()
        expect(await canRunFusionAgain(db, fusion.studyId)).toBe(true)

        actionResult(await runAgain(fusion))

        expect(await jobsOf(fusion, fusion.destination)).toHaveLength(2)
    })
})

describe('what cannot be run again', () => {
    const expectRefused = async (fusion: FusionFixture) => {
        const before = await runsOf(fusion)
        expect(await runAgain(fusion)).toHaveProperty('error')
        expect(await runsOf(fusion)).toHaveLength(before.length)
        expect(await jobsOf(fusion, fusion.destination)).toHaveLength(1)
        expect(await jobsOf(fusion, fusion.source)).toHaveLength(1)
    }

    it('a run that is still going', async () => {
        const fusion = await startedStudy()
        expect(await canRunFusionAgain(db, fusion.studyId)).toBe(false)
        await expectRefused(fusion)
    })

    it('a run whose outputs were decided on', async () => {
        const fusion = await failedStudy()
        await move(fusion.destination, 'FILES-REJECTED')
        expect(await canRunFusionAgain(db, fusion.studyId)).toBe(false)
        await expectRefused(fusion)
    })

    it('code that errored before every side approved it', async () => {
        const fusion = await insertTestFusionStudy()
        await db.deleteFrom('fusionLegRun').where('legId', '=', fusion.legId).execute()
        for (const side of [fusion.source, fusion.destination]) await move(side, 'CODE-SUBMITTED', 'JOB-ERRORED')
        expect(await canRunFusionAgain(db, fusion.studyId)).toBe(false)
        await expectRefused(fusion)
    })

    it('code a source has asked to change since', async () => {
        const fusion = await failedStudy()
        await move(fusion.source, 'CODE-CHANGES-REQUESTED')
        expect(await canRunFusionAgain(db, fusion.studyId)).toBe(false)
        await expectRefused(fusion)
    })

    it('a study with an organization that fusion was switched off for', async () => {
        const fusion = await failedStudy()
        await setOrgFusionEnabled(db, { orgId: fusion.source.org.id, enabled: false })
        await expectRefused(fusion)
    })

    it("anything, for a source's reviewer", async () => {
        const fusion = await failedStudy()
        await signInAs(fusion, fusion.source)
        for (const { jobId } of [fusion.destination, fusion.source]) {
            expect(await runFusionAgainAction({ studyJobId: jobId })).toHaveProperty('error')
        }
        expect(await runsOf(fusion)).toHaveLength(1)
    })
})
