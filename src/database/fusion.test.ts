import { db, describe, expect, faker, insertTestOrg, insertTestStudyJobData, it } from '@/tests/unit.helpers'
import type { FusionLegRunStatus } from './types'
import { openStudyJob } from './job-status-writer'

const insertEnclave = () => insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type: 'enclave' })

// A destination study with one source organization, its leg and a job for each side.
const insertFusionStudy = async () => {
    const source = await insertEnclave()
    const { study, job: destinationJob, org: destination } = await insertTestStudyJobData({})
    await db.updateTable('study').set({ isFusion: true }).where('id', '=', study.id).execute()
    await db
        .insertInto('fusionStudyOrg')
        .values([
            { studyId: study.id, orgId: destination.id, role: 'destination' },
            { studyId: study.id, orgId: source.id, role: 'source' },
        ])
        .execute()
    const leg = await db
        .insertInto('fusionLeg')
        .values({ studyId: study.id, sourceOrgId: source.id, destinationOrgId: destination.id })
        .returningAll()
        .executeTakeFirstOrThrow()
    const sourceJob = await openStudyJob(db, study.id, { actor: 'system', sourceOrgId: source.id })
    return { study, source, destination, leg, destinationJob, sourceJob }
}

type Fusion = Awaited<ReturnType<typeof insertFusionStudy>>

const insertRun = ({ leg, destinationJob, sourceJob }: Fusion, attempt: number, status?: FusionLegRunStatus) =>
    db
        .insertInto('fusionLegRun')
        .values({
            legId: leg.id,
            attempt,
            destinationJobId: destinationJob.id,
            sourceJobId: sourceJob.id,
            relaySessionId: faker.string.uuid(),
            sessionNonce: faker.string.alphanumeric(43),
            ...(status ? { status } : {}),
        })
        .returningAll()
        .executeTakeFirstOrThrow()

const insertKey = (fusion: Fusion, legRunId: string, generation: number) =>
    db
        .insertInto('fusionTunnelKey')
        .values({
            legRunId,
            orgId: fusion.source.id,
            jobId: fusion.sourceJob.id,
            generation,
            connectionId: faker.string.uuid(),
            publicKey: 'public',
            popKey: 'pop',
            fingerprint: 'fingerprint',
            keySignature: 'signature',
        })
        .execute()

describe('fusion migration', () => {
    // The migration backfills nothing, so this is what every study that predates it looks like.
    it('leaves an ordinary study and its job as they were', async () => {
        const { study, job } = await insertTestStudyJobData({})

        const studyRow = await db
            .selectFrom('study')
            .select('isFusion')
            .where('id', '=', study.id)
            .executeTakeFirstOrThrow()
        const jobRow = await db
            .selectFrom('studyJob')
            .select('sourceOrgId')
            .where('id', '=', job.id)
            .executeTakeFirstOrThrow()

        expect(studyRow.isFusion).toBe(false)
        expect(jobRow.sourceOrgId).toBeNull()
    })

    it('starts a leg with no caps', async () => {
        const { leg } = await insertFusionStudy()

        expect(leg.caps).toEqual({})
        expect(leg.guards).toBeNull()
    })

    // One refused statement per test: the test's transaction is aborted after the first.
    it('allows one destination per study', async () => {
        const { study } = await insertFusionStudy()
        const other = await insertEnclave()

        await expect(
            db
                .insertInto('fusionStudyOrg')
                .values({ studyId: study.id, orgId: other.id, role: 'destination' })
                .execute(),
        ).rejects.toThrow(/fusion_study_org_one_destination/)
    })

    it('lists an organization once per study', async () => {
        const { study, source } = await insertFusionStudy()

        await expect(
            db.insertInto('fusionStudyOrg').values({ studyId: study.id, orgId: source.id, role: 'source' }).execute(),
        ).rejects.toThrow(/fusion_study_org_study_org_unique/)
    })

    it('refuses a leg from an organization to itself', async () => {
        const { study, destination } = await insertFusionStudy()

        await expect(
            db
                .insertInto('fusionLeg')
                .values({ studyId: study.id, sourceOrgId: destination.id, destinationOrgId: destination.id })
                .execute(),
        ).rejects.toThrow(/fusion_leg_distinct_orgs/)
    })

    it('refuses a second leg for one source', async () => {
        const { study, source, destination } = await insertFusionStudy()

        await expect(
            db
                .insertInto('fusionLeg')
                .values({ studyId: study.id, sourceOrgId: source.id, destinationOrgId: destination.id })
                .execute(),
        ).rejects.toThrow(/fusion_leg_study_source_unique/)
    })

    it('allows one unsettled run per leg', async () => {
        const fusion = await insertFusionStudy()
        const first = await insertRun(fusion, 1)

        expect(first.status).toBe('PENDING')
        await expect(insertRun(fusion, 2)).rejects.toThrow(/fusion_leg_run_one_unsettled/)
    })

    it('allows a second attempt on the same two jobs once the first has failed', async () => {
        const fusion = await insertFusionStudy()
        const first = await insertRun(fusion, 1, 'RUNNING')
        await db.updateTable('fusionLegRun').set({ status: 'FAILED' }).where('id', '=', first.id).execute()

        const second = await insertRun(fusion, 2)

        expect(second.destinationJobId).toBe(first.destinationJobId)
        expect(second.sourceJobId).toBe(first.sourceJobId)
        expect(second.relaySessionId).not.toBe(first.relaySessionId)
    })

    it('refuses a repeated attempt number', async () => {
        const fusion = await insertFusionStudy()
        await insertRun(fusion, 1, 'COMPLETE')

        await expect(insertRun(fusion, 1)).rejects.toThrow(/fusion_leg_run_leg_attempt_unique/)
    })

    it('refuses a relay session an earlier attempt used', async () => {
        const fusion = await insertFusionStudy()
        const first = await insertRun(fusion, 1, 'COMPLETE')

        await expect(
            db
                .insertInto('fusionLegRun')
                .values({
                    legId: fusion.leg.id,
                    attempt: 2,
                    destinationJobId: fusion.destinationJob.id,
                    sourceJobId: fusion.sourceJob.id,
                    relaySessionId: first.relaySessionId,
                    sessionNonce: 'nonce',
                })
                .execute(),
        ).rejects.toThrow(/fusion_leg_run_relay_session_unique/)
    })

    it('keeps every key generation an organization publishes, each once', async () => {
        const fusion = await insertFusionStudy()
        const run = await insertRun(fusion, 1)
        await insertKey(fusion, run.id, 1)
        await insertKey(fusion, run.id, 2)

        await expect(insertKey(fusion, run.id, 2)).rejects.toThrow(/fusion_tunnel_key_generation_unique/)
    })

    it('records one decision per organization, stage and round', async () => {
        const { study, source } = await insertFusionStudy()
        const decision = {
            studyId: study.id,
            orgId: source.id,
            stage: 'PROPOSAL',
            round: 1,
            decision: 'APPROVE',
        } as const
        await db.insertInto('fusionReviewDecision').values(decision).execute()
        await db
            .insertInto('fusionReviewDecision')
            .values({ ...decision, stage: 'OUTPUTS' })
            .execute()

        await expect(db.insertInto('fusionReviewDecision').values(decision).execute()).rejects.toThrow(
            /fusion_review_decision_once_per_round/,
        )
    })

    it('removes a leg runs and keys with the leg', async () => {
        const fusion = await insertFusionStudy()
        const run = await insertRun(fusion, 1)
        await insertKey(fusion, run.id, 1)

        await db.deleteFrom('fusionLeg').where('id', '=', fusion.leg.id).execute()

        expect(await db.selectFrom('fusionLegRun').select('id').where('legId', '=', fusion.leg.id).execute()).toEqual(
            [],
        )
        expect(await db.selectFrom('fusionTunnelKey').select('id').where('legRunId', '=', run.id).execute()).toEqual([])
    })
})
