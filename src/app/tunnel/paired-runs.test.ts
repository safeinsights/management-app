import { db } from '@/database'
import { openStudyJob, writeJobStatus } from '@/database/job-status-writer'
import type { StudyJobStatus } from '@/database/types'
import { PUT as putJob } from '@/app/api/job/[jobId]/route'
import { GET as getJobStatus } from '@/app/api/job/[jobId]/status/route'
import { GET as getJobKeys } from '@/app/api/job/[jobId]/keys/route'
import { POST as postResults } from '@/app/api/job/[jobId]/results/route'
import { GET as getReady } from '@/app/api/studies/ready/route'
import { POST as postContainerizer } from '@/app/api/services/containerizer/route'
import { GET as getRelaySession } from '@/app/tunnel/relay-session/route'
import { submitCodeReviewDecisionAction } from '@/server/actions/code-review.actions'
import { getStudyAction } from '@/server/actions/study.actions'
import * as aws from '@/server/aws'
import { setOrgFusionEnabled } from '@/server/db/fusion-flags'
import { deliver } from '@/server/mailgun'
import { localStorageContext } from '@/server/request-context'
import { fusionRequest, insertTestFusionStudy, stubFusionConfig, TEST_RELAY_URL } from '@/tests/fusion.helpers'
import type { FusionFixture, FusionSide } from '@/tests/fusion.helpers'
import {
    actionResult,
    buildFeedback,
    faker,
    insertTestOrg,
    mockSessionWithTestData,
    seedAcknowledgedStudyAgreement,
    testUploadFile,
} from '@/tests/unit.helpers'
import { s3Available } from '@/tests/s3.helpers'
import { flushDeferred } from '@/tests/vitest.setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formFusionRuns, syncFusionRuns } from '@/server/fusion/runs'

vi.mock('@/server/aws', async () => ({
    ...(await vi.importActual('@/server/aws')),
    triggerBuildImageForJob: vi.fn(),
}))
vi.mock(import('@/server/mailgun'), async (importOriginal) => ({
    ...(await importOriginal()),
    deliver: vi.fn(),
}))

// Unit tests run with simulated builds; these cover the real ones, and one test switches back.
const simulated = vi.hoisted(() => ({ builds: false }))
vi.mock(import('@/server/config'), async (importOriginal) => {
    const config = await importOriginal()
    return Object.defineProperty({ ...config }, 'SIMULATE_CODE_BUILD', { get: () => simulated.builds })
})

const triggerBuild = vi.mocked(aws.triggerBuildImageForJob)
const WEBHOOK_SECRET = 'test-webhook-secret-value'

const CODE_ENV = {
    id: faker.string.uuid(),
    language: 'R' as const,
    url: 'registry.test/r:1',
    settings: { environment: [] },
    commandLines: { r: 'Rscript %f' },
}

const move = (jobId: string, ...statuses: StudyJobStatus[]) =>
    statuses.reduce<Promise<unknown>>(
        (done, status) => done.then(() => writeJobStatus(db, jobId, status, { actor: 'qa' })),
        Promise.resolve(),
    )

// Two approved participants with code submitted on both sides, and no run yet.
const submittedStudy = async () => {
    const fusion = await insertTestFusionStudy()
    await db.deleteFrom('fusionLegRun').where('legId', '=', fusion.legId).execute()
    for (const side of [fusion.source, fusion.destination]) {
        await setOrgFusionEnabled(db, { orgId: side.org.id, enabled: true })
        await db
            .updateTable('fusionStudyOrg')
            .set({
                pinnedPublicKeyPem: `pinned-${side.role}`,
                codeEnvSnapshot: CODE_ENV,
                containerLocation: `registry.test/${side.org.slug}`,
            })
            .where('studyId', '=', fusion.studyId)
            .where('orgId', '=', side.org.id)
            .execute()
        await db
            .insertInto('studyJobFile')
            .values({ studyJobId: side.jobId, name: `${side.role}.r`, fileType: 'MAIN-CODE', path: side.role })
            .execute()
        await move(side.jobId, 'CODE-SUBMITTED', 'CODE-SCANNED')
    }
    return fusion
}

const runsOf = (legId: string) =>
    db.selectFrom('fusionLegRun').selectAll('fusionLegRun').where('legId', '=', legId).orderBy('attempt').execute()
const latestRun = async (legId: string) => (await runsOf(legId)).at(-1)
const jobStatus = async ({ jobId }: FusionSide) =>
    (await db.selectFrom('studyJob').select('currentStatus').where('id', '=', jobId).executeTakeFirstOrThrow())
        .currentStatus
const failureMessage = async ({ jobId }: FusionSide) =>
    (
        await db
            .selectFrom('jobStatusChange')
            .select('message')
            .where('studyJobId', '=', jobId)
            .where('status', '=', 'JOB-ERRORED')
            .executeTakeFirst()
    )?.message

const formedStudy = async () => {
    const fusion = await submittedStudy()
    for (const side of [fusion.source, fusion.destination]) await move(side.jobId, 'CODE-APPROVED')
    await formFusionRuns(db, fusion.studyId)
    return fusion
}

const build = async (side: FusionSide, status: 'JOB-PACKAGING' | 'JOB-READY' | 'JOB-ERRORED') => {
    const response = await postContainerizer(
        new Request('http://app.test', {
            method: 'POST',
            headers: { Authorization: `Bearer ${WEBHOOK_SECRET}` },
            body: JSON.stringify({ jobId: side.jobId, status }),
        }),
    )
    expect(response.ok).toBe(true)
}

const readyStudy = async () => {
    const fusion = await formedStudy()
    for (const side of [fusion.source, fusion.destination]) await build(side, 'JOB-READY')
    return fusion
}

// The organization is put in the request context, as wrapApiOrgAction does once the token is verified.
const asOrg = <T>(side: FusionSide, call: () => Promise<T>) => localStorageContext.run({ org: side.org }, call)
const params = (side: FusionSide) => ({ params: Promise.resolve({ jobId: side.jobId }) })
const report = (side: FusionSide, status: string, as = side): Promise<Response> =>
    asOrg(as, () =>
        putJob(new Request('http://app.test', { method: 'PUT', body: JSON.stringify({ status }) }), params(side)),
    )
const poll = async (side: FusionSide, query = '?fusion=1') =>
    (await (await asOrg(side, () => getReady(new Request(`http://app.test/api/studies/ready${query}`)))).json()).jobs

const runningStudy = async () => {
    const fusion = await readyStudy()
    for (const side of [fusion.source, fusion.destination]) await report(side, 'JOB-RUNNING')
    return fusion
}

const closeLaunchWindow = (legId: string) =>
    db
        .updateTable('fusionLegRun')
        .set({ launchDeadlineAt: new Date(Date.now() - 1000) })
        .where('legId', '=', legId)
        .execute()

beforeEach(() => {
    stubFusionConfig()
    vi.stubEnv('CODEBUILD_WEBHOOK_SECRET', WEBHOOK_SECRET)
    triggerBuild.mockReset()
    vi.mocked(deliver).mockClear()
})
afterEach(() => {
    simulated.builds = false
    vi.unstubAllEnvs()
})

describe('approving the code of a fusion study', () => {
    const approveAs = async ({ studyId }: FusionFixture, side: FusionSide, decision = 'approve' as const) => {
        await mockSessionWithTestData({ orgSlug: side.org.slug, orgType: 'enclave' })
        await seedAcknowledgedStudyAgreement(studyId)
        return submitCodeReviewDecisionAction({
            studyId,
            orgSlug: side.org.slug,
            decision,
            feedback: buildFeedback(60),
            criteria: { proposalAlignment: 'yes', agreementCompliance: 'yes', privacyProtection: 'yes' },
        })
    }

    it('builds nothing until the last side approves, then builds every side from its own files', async () => {
        const fusion = await submittedStudy()

        actionResult(await approveAs(fusion, fusion.source))
        expect(await jobStatus(fusion.source)).toBe('CODE-APPROVED')
        expect(await jobStatus(fusion.destination)).toBe('CODE-SCANNED')
        expect(await runsOf(fusion.legId)).toEqual([])
        expect(triggerBuild).not.toHaveBeenCalled()

        actionResult(await approveAs(fusion, fusion.destination))
        expect(await runsOf(fusion.legId)).toMatchObject([
            {
                attempt: 1,
                status: 'PENDING',
                sourceJobId: fusion.source.jobId,
                destinationJobId: fusion.destination.jobId,
            },
        ])
        expect(triggerBuild).toHaveBeenCalledTimes(2)
        for (const side of [fusion.source, fusion.destination]) {
            expect(triggerBuild).toHaveBeenCalledWith({
                studyJobId: side.jobId,
                studyId: fusion.studyId,
                orgSlug: side.org.slug,
                containerLocation: `registry.test/${side.org.slug}`,
                codeEntryPointFileName: `${side.role}.r`,
                cmdLine: 'Rscript %f',
                codeEnvURL: 'registry.test/r:1',
            })
        }
    })

    it('refuses a reviewer who belongs to none of its Data Partners', async () => {
        const fusion = await submittedStudy()
        const other = await insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type: 'enclave' })
        expect(await approveAs(fusion, { ...fusion.source, org: other })).toHaveProperty('error')
        expect(await jobStatus(fusion.source)).toBe('CODE-SCANNED')
    })

    it("shows each reviewer their own organization's side", async () => {
        const fusion = await submittedStudy()
        const reviewedBy = async (side: FusionSide) => {
            await mockSessionWithTestData({ orgSlug: side.org.slug, orgType: 'enclave' })
            return actionResult(await getStudyAction({ studyId: fusion.studyId, orgSlug: side.org.slug }))
                .reviewedSourceOrgId
        }
        expect(await reviewedBy(fusion.source)).toBe(fusion.source.org.id)
        expect(await reviewedBy(fusion.destination)).toBeNull()
    })
})

describe('forming runs', () => {
    it('opens one attempt however often it is called', async () => {
        const fusion = await formedStudy()
        await formFusionRuns(db, fusion.studyId)
        expect(await runsOf(fusion.legId)).toHaveLength(1)
        expect(triggerBuild).toHaveBeenCalledTimes(2)
    })

    it('is ready at once where builds are simulated', async () => {
        simulated.builds = true
        const fusion = await formedStudy()
        expect((await latestRun(fusion.legId))?.status).toBe('READY')
        expect(await jobStatus(fusion.source)).toBe('JOB-READY')
        expect(triggerBuild).not.toHaveBeenCalled()
    })

    it('opens a new attempt with its own session once every side is approved again', async () => {
        const fusion = await readyStudy()
        await report(fusion.source, 'JOB-ERRORED')
        for (const side of [fusion.source, fusion.destination]) await move(side.jobId, 'CODE-APPROVED')
        await formFusionRuns(db, fusion.studyId)

        const [first, second] = await runsOf(fusion.legId)
        expect(first.status).toBe('FAILED')
        expect(second).toMatchObject({ attempt: 2, status: 'PENDING', sourceJobId: fusion.source.jobId })
        expect(second.relaySessionId).not.toBe(first.relaySessionId)
        expect(second.sessionNonce).not.toBe(first.sessionNonce)
    })

    it('fails the attempt when a build cannot be started', async () => {
        triggerBuild.mockRejectedValueOnce(new Error('no such project'))
        const fusion = await formedStudy()
        expect(await latestRun(fusion.legId)).toMatchObject({
            status: 'FAILED',
            failureCode: 'FUSION-BUILD-NOT-STARTED',
        })
        expect(await jobStatus(fusion.source)).toBe('JOB-ERRORED')
        expect(await jobStatus(fusion.destination)).toBe('JOB-ERRORED')
    })

    it('waits for every source of a study that has several', async () => {
        const fusion = await submittedStudy()
        const org = await insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type: 'enclave' })
        await db
            .insertInto('fusionStudyOrg')
            .values({
                studyId: fusion.studyId,
                orgId: org.id,
                role: 'source',
                codeEnvSnapshot: CODE_ENV,
                containerLocation: 'registry.test/second',
            })
            .execute()
        const leg = await db
            .insertInto('fusionLeg')
            .values({ studyId: fusion.studyId, sourceOrgId: org.id, destinationOrgId: fusion.destination.org.id })
            .returning('id')
            .executeTakeFirstOrThrow()
        const { id: jobId } = await openStudyJob(db, fusion.studyId, { actor: 'qa', sourceOrgId: org.id })
        await db
            .insertInto('studyJobFile')
            .values({ studyJobId: jobId, name: 'second.r', fileType: 'MAIN-CODE', path: 'second' })
            .execute()
        const second: FusionSide = { ...fusion.source, org, jobId }

        for (const side of [fusion.source, fusion.destination]) await move(side.jobId, 'CODE-APPROVED')
        await formFusionRuns(db, fusion.studyId)
        expect(await runsOf(fusion.legId)).toEqual([])

        await move(jobId, 'CODE-SUBMITTED', 'CODE-APPROVED')
        await formFusionRuns(db, fusion.studyId)
        for (const side of [fusion.source, fusion.destination]) await build(side, 'JOB-READY')
        // The first leg is built, but may not use up its launch window while the second is not.
        expect((await latestRun(fusion.legId))?.status).toBe('PENDING')
        await build(second, 'JOB-READY')
        expect((await latestRun(fusion.legId))?.status).toBe('READY')
        expect((await latestRun(leg.id))?.status).toBe('READY')

        await report(second, 'JOB-ERRORED')
        expect((await latestRun(fusion.legId))?.status).toBe('FAILED')
        expect(await jobStatus(fusion.source)).toBe('JOB-ERRORED')
    })
})

describe('a run', () => {
    it('is ready once both images are, launches with either side and runs with both', async () => {
        const fusion = await formedStudy()
        const status = async () => (await latestRun(fusion.legId))?.status

        await build(fusion.source, 'JOB-PACKAGING')
        await build(fusion.source, 'JOB-READY')
        expect(await status()).toBe('PENDING')
        await build(fusion.destination, 'JOB-READY')
        expect(await status()).toBe('READY')

        await report(fusion.destination, 'JOB-PROVISIONING')
        const launching = await latestRun(fusion.legId)
        expect(launching?.status).toBe('LAUNCHING')
        expect(launching!.launchDeadlineAt!.getTime() - launching!.launchWindowStartedAt!.getTime()).toBe(900_000)

        await report(fusion.destination, 'JOB-RUNNING')
        expect(await status()).toBe('LAUNCHING')
        await report(fusion.source, 'JOB-RUNNING')
        expect(await status()).toBe('RUNNING')
    })

    it('fails when an image cannot be built', async () => {
        const fusion = await formedStudy()
        await build(fusion.source, 'JOB-ERRORED')
        expect(await latestRun(fusion.legId)).toMatchObject({ status: 'FAILED', failureCode: 'FUSION-PEER-ERRORED' })
        expect(await failureMessage(fusion.destination)).toBe('FUSION-PEER-ERRORED')
    })

    it('completes with the destination, which closes the source job too', async () => {
        const fusion = await runningStudy()
        await report(fusion.source, 'RUN-COMPLETE')
        expect((await latestRun(fusion.legId))?.status).toBe('RUNNING')
        await report(fusion.destination, 'RUN-COMPLETE')
        expect(await latestRun(fusion.legId)).toMatchObject({ status: 'COMPLETE', settledAt: expect.any(Date) })
        expect(await jobStatus(fusion.source)).toBe('RUN-COMPLETE')
    })

    it('completes the source job when only the destination reports', async () => {
        const fusion = await runningStudy()
        await report(fusion.destination, 'RUN-COMPLETE')
        expect(await jobStatus(fusion.source)).toBe('RUN-COMPLETE')
    })

    const deliverLog = (side: FusionSide): Promise<Response> => {
        const body = new FormData()
        body.append('log', testUploadFile('run.log', 'text/plain'))
        return asOrg(side, () => postResults(new Request('http://app.test', { method: 'POST', body }), params(side)))
    }
    const runLogsOf = ({ jobId }: FusionSide) =>
        db
            .selectFrom('studyJobFile')
            .select('name')
            .where('studyJobId', '=', jobId)
            .where('fileType', '=', 'ENCRYPTED-CODE-RUN-LOG')
            .execute()

    it.skipIf(!s3Available)("keeps a source's log that arrives after the destination finished", async () => {
        const fusion = await runningStudy()
        await report(fusion.destination, 'RUN-COMPLETE')

        expect((await deliverLog(fusion.source)).status).toBe(200)
        expect(await runLogsOf(fusion.source)).toHaveLength(1)
        // A log with no results would otherwise read as an error.
        expect(await jobStatus(fusion.source)).toBe('RUN-COMPLETE')
    })

    it.skipIf(!s3Available)(
        "keeps the run going when a source's log arrives before the destination finished",
        async () => {
            const fusion = await runningStudy()

            expect((await deliverLog(fusion.source)).status).toBe(200)

            expect(await runLogsOf(fusion.source)).toHaveLength(1)
            expect(await jobStatus(fusion.source)).toBe('JOB-RUNNING')
            expect((await latestRun(fusion.legId))?.status).toBe('RUNNING')
            expect(await jobStatus(fusion.destination)).toBe('JOB-RUNNING')
        },
    )

    it.skipIf(!s3Available)("keeps a destination's log that arrives after its results", async () => {
        const fusion = await runningStudy()
        await report(fusion.destination, 'RUN-COMPLETE')

        expect((await deliverLog(fusion.destination)).status).toBe(200)
        expect(await runLogsOf(fusion.destination)).toHaveLength(1)
        expect(await jobStatus(fusion.destination)).toBe('RUN-COMPLETE')
    })

    it('still refuses results for a destination that is already complete', async () => {
        const fusion = await runningStudy()
        await report(fusion.destination, 'RUN-COMPLETE')
        const body = new FormData()
        body.append('log', testUploadFile('run.log', 'text/plain'))
        body.append('result', testUploadFile('results.zip', 'application/zip'))
        const { destination } = fusion
        const post = () => postResults(new Request('http://app.test', { method: 'POST', body }), params(destination))

        expect((await asOrg(destination, post)).status).toBe(422)
    })

    it('still refuses a delivery for a source that reported its own completion', async () => {
        const fusion = await runningStudy()
        await report(fusion.source, 'RUN-COMPLETE')
        await report(fusion.destination, 'RUN-COMPLETE')

        expect((await deliverLog(fusion.source)).status).toBe(422)
    })

    it('refuses a delivery once a Data Partner has begun to decide on the outputs', async () => {
        const fusion = await runningStudy()
        await report(fusion.destination, 'JOB-ERRORED')
        const { id: userId } = await db.selectFrom('user').select('id').limit(1).executeTakeFirstOrThrow()
        await db
            .insertInto('fusionReviewDecision')
            .values({
                studyId: fusion.studyId,
                studyJobId: fusion.destination.jobId,
                orgId: fusion.destination.org.id,
                stage: 'OUTPUTS',
                round: 1,
                decision: 'APPROVE',
                decidedByUserId: userId,
            })
            .execute()

        expect((await deliverLog(fusion.destination)).status).toBe(422)
        expect(await runLogsOf(fusion.destination)).toHaveLength(0)
    })

    it.each(['source', 'destination'] as const)('stops the other side when the %s fails', async (role) => {
        const fusion = await runningStudy()
        const peer = role === 'source' ? fusion.destination : fusion.source
        await report(fusion[role], 'JOB-ERRORED')

        expect(await latestRun(fusion.legId)).toMatchObject({ status: 'FAILED', failureCode: 'FUSION-PEER-ERRORED' })
        expect(await jobStatus(peer)).toBe('JOB-ERRORED')
        expect(await failureMessage(peer)).toBe('FUSION-PEER-ERRORED')
        // How the peer's Setup App learns to tear its side down.
        const response: Response = await asOrg(peer, () => getJobStatus(new Request('http://app.test'), params(peer)))
        expect(await response.json()).toEqual({ status: 'JOB-ERRORED' })
    })

    it('stops when the other side does not launch in time, and tells the Data Partner once', async () => {
        const fusion = await readyStudy()
        await report(fusion.source, 'JOB-RUNNING')
        await closeLaunchWindow(fusion.legId)
        vi.mocked(deliver).mockClear()

        // The late side launches into a run that has already been stopped.
        expect((await report(fusion.destination, 'JOB-RUNNING')).status).toBe(200)
        expect(await latestRun(fusion.legId)).toMatchObject({
            status: 'FAILED',
            failureCode: 'FUSION-LAUNCH-WINDOW-EXPIRED',
        })
        expect(await jobStatus(fusion.source)).toBe('JOB-ERRORED')
        expect(await jobStatus(fusion.destination)).toBe('JOB-ERRORED')
        expect(await failureMessage(fusion.destination)).toBe('FUSION-LAUNCH-WINDOW-EXPIRED')

        await flushDeferred()
        const sent = vi.mocked(deliver).mock.calls.length
        await syncFusionRuns(db, fusion.studyId)
        await report(fusion.source, 'JOB-ERRORED')
        await flushDeferred()
        expect(vi.mocked(deliver).mock.calls.length).toBe(sent)
    })

    it('settles an expired launch window when a tunnel asks for a relay session', async () => {
        const fusion = await readyStudy()
        await report(fusion.source, 'JOB-RUNNING')
        await closeLaunchWindow(fusion.legId)
        const query = {
            studyId: fusion.studyId,
            legId: fusion.legId,
            jobId: fusion.destination.jobId,
            role: 'destination',
        }
        const response = await getRelaySession(
            fusionRequest('GET', '/tunnel/relay-session', fusion.destination, { query }),
        )
        expect(response.status).toBe(403)
        expect((await latestRun(fusion.legId))?.status).toBe('FAILED')
    })
})

describe('the ready poll', () => {
    it('hands each side its own job, with the peer pinned at approval', async () => {
        const fusion = await readyStudy()
        const direction = `${fusion.source.org.slug}->${fusion.destination.org.slug}`

        expect(await poll(fusion.source)).toEqual([
            expect.objectContaining({
                jobId: fusion.source.jobId,
                studyId: fusion.studyId,
                status: 'JOB-READY',
                dataSources: [],
                containerLocation: `registry.test/${fusion.source.org.slug}:${fusion.source.jobId}`,
                fusion: {
                    relayEndpoint: TEST_RELAY_URL,
                    legs: [
                        {
                            legId: fusion.legId,
                            role: 'source',
                            peerOrgSlug: fusion.destination.org.slug,
                            peerOrgPublicKeyPem: 'pinned-destination',
                            direction,
                            caps: {},
                        },
                    ],
                },
            }),
        ])
        const [destinationJob] = await poll(fusion.destination)
        expect(destinationJob.jobId).toBe(fusion.destination.jobId)
        expect(destinationJob.fusion.legs).toMatchObject([
            { role: 'destination', peerOrgSlug: fusion.source.org.slug, peerOrgPublicKeyPem: 'pinned-source' },
        ])
    })

    it('leaves fusion jobs out unless the Setup App asks and the organization is enabled', async () => {
        const fusion = await readyStudy()
        expect(await poll(fusion.source, '')).toEqual([])
        await setOrgFusionEnabled(db, { orgId: fusion.source.org.id, enabled: false })
        expect(await poll(fusion.source)).toEqual([])
        expect(await poll(fusion.destination)).toHaveLength(1)
    })

    it('lists nothing before every image is built or after the run has ended', async () => {
        const fusion = await formedStudy()
        await build(fusion.source, 'JOB-READY')
        expect(await poll(fusion.source)).toEqual([])
        await build(fusion.destination, 'JOB-READY')
        expect(await poll(fusion.source)).toHaveLength(1)
        await report(fusion.destination, 'JOB-ERRORED')
        expect(await poll(fusion.source)).toEqual([])
    })

    it('holds back a job whose peer has no pinned key', async () => {
        const fusion = await readyStudy()
        await db
            .updateTable('fusionStudyOrg')
            .set({ pinnedPublicKeyPem: null })
            .where('studyId', '=', fusion.studyId)
            .where('orgId', '=', fusion.destination.org.id)
            .execute()
        expect(await poll(fusion.source)).toEqual([])
        expect(await poll(fusion.destination)).toHaveLength(1)
    })

    it('still answers when no relay is configured', async () => {
        const fusion = await readyStudy()
        vi.stubEnv('FUSION_RELAY_WS_URL', undefined)
        expect(await poll(fusion.source)).toEqual([])
    })
})

describe('the job routes', () => {
    it('answer only the organization the job belongs to', async () => {
        const { source, destination } = await readyStudy()
        expect((await report(source, 'JOB-RUNNING', destination)).status).toBe(404)
        expect((await report(destination, 'JOB-RUNNING', source)).status).toBe(404)

        const status: Response = await asOrg(destination, () =>
            getJobStatus(new Request('http://app.test'), params(source)),
        )
        expect(status.status).toBe(404)
        const keys: Response = await asOrg(destination, () =>
            getJobKeys(new Request('http://app.test'), params(source)),
        )
        expect(await keys.json()).toEqual({ keys: [] })
    })
})
