import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { db } from '@/database'
import {
    createFakeClerkOrgs,
    enableClerkOrgSync,
    faker,
    insertTestJobStatus,
    insertTestOrg,
    insertTestStudyJobData,
    insertTestStudyOnly,
    insertTestUser,
    stampStudyOpened,
    studyOpenedAt,
} from '@/tests/unit.helpers'
import { NotFoundError } from '@/lib/errors'
import { createClerkOrgSync } from '@/lib/clerk-org-sync-core'
import { withTransaction } from '@/server/request-context'
import type { StudyJobStatus } from '@/database/types'
import {
    ensureRoundJobForLaunch,
    ensureRoundJobForUpload,
    findOrCreateOrgMembership,
    getOrCreateCurrentRoundJob,
    markStudyOpened,
    markStudyUpdated,
    syncUserOrgsToClerk,
} from './mutations'

const jobsForStudy = (studyId: string) =>
    db.selectFrom('studyJob').select(['id', 'createdAt']).where('studyId', '=', studyId).orderBy('createdAt').execute()

const addStatus = (studyJobId: string, status: StudyJobStatus) => insertTestJobStatus(studyJobId, status)

const addFile = (studyJobId: string) =>
    db
        .insertInto('studyJobFile')
        .values({ studyJobId, name: 'main.r', path: `path/${studyJobId}/main.r`, fileType: 'MAIN-CODE' })
        .execute()

describe('getOrCreateCurrentRoundJob (OTTER-601)', () => {
    it('creates the first round job when the study has none', async () => {
        const org = await insertTestOrg()
        const { study } = await insertTestStudyOnly({ org })

        const job = await getOrCreateCurrentRoundJob(db, study.id)

        expect(job.created).toBe(true)
        expect(job.hasSubmission).toBe(false)
        expect(await jobsForStudy(study.id)).toHaveLength(1)
    })

    it('reuses the open round job rather than creating a second one', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({ org, studyStatus: 'APPROVED', jobStatus: 'INITIATED' })

        const result = await getOrCreateCurrentRoundJob(db, study.id)

        expect(result.created).toBe(false)
        expect(result.id).toBe(job.id)
        expect(await jobsForStudy(study.id)).toHaveLength(1)
    })

    it('reuses a submitted-but-undecided job (does not mask code under review)', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({
            org,
            studyStatus: 'PENDING-REVIEW',
            jobStatus: 'CODE-SUBMITTED',
        })

        const result = await getOrCreateCurrentRoundJob(db, study.id)

        expect(result.created).toBe(false)
        expect(result.id).toBe(job.id)
        expect(result.hasSubmission).toBe(true)
        expect(await jobsForStudy(study.id)).toHaveLength(1)
    })

    it('reuses the job after CODE-CHANGES-REQUESTED (revise in place, no new round)', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({
            org,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await addFile(job.id)
        await addStatus(job.id, 'CODE-CHANGES-REQUESTED')

        const result = await getOrCreateCurrentRoundJob(db, study.id)

        expect(result.created).toBe(false)
        expect(result.id).toBe(job.id)
        expect(await jobsForStudy(study.id)).toHaveLength(1)
    })

    it('reuses the job after JOB-ERRORED (awaiting files review, no new round)', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({
            org,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await addFile(job.id)
        await addStatus(job.id, 'CODE-APPROVED')
        await addStatus(job.id, 'JOB-ERRORED')

        const result = await getOrCreateCurrentRoundJob(db, study.id)

        expect(result.created).toBe(false)
        expect(result.id).toBe(job.id)
        expect(await jobsForStudy(study.id)).toHaveLength(1)
    })

    it('opens a new round after FILES-REJECTED', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({
            org,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await addFile(job.id)
        await addStatus(job.id, 'CODE-APPROVED')
        await addStatus(job.id, 'RUN-COMPLETE')
        await addStatus(job.id, 'FILES-REJECTED')

        const result = await getOrCreateCurrentRoundJob(db, study.id)

        expect(result.created).toBe(true)
        expect(result.id).not.toBe(job.id)
        expect(await jobsForStudy(study.id)).toHaveLength(2)
    })

    it('opens a new round after FILES-APPROVED', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({
            org,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await addFile(job.id)
        await addStatus(job.id, 'CODE-APPROVED')
        await addStatus(job.id, 'RUN-COMPLETE')
        await addStatus(job.id, 'FILES-APPROVED')

        const result = await getOrCreateCurrentRoundJob(db, study.id)

        expect(result.created).toBe(true)
        expect(result.id).not.toBe(job.id)
        expect(await jobsForStudy(study.id)).toHaveLength(2)
    })

    // createdAt is constant within a transaction and v7 ids are not monotonic inside a millisecond,
    // so a "latest status" lookup over tied rows is non-deterministic.
    it('deterministically opens a new round when round-closing and non-round-closing statuses share a createdAt', async () => {
        const org = await insertTestOrg()

        // Fresh study per iteration: an order-dependent implementation would flip the verdict.
        for (let i = 0; i < 8; i++) {
            const { study, job } = await insertTestStudyJobData({
                org,
                studyStatus: 'APPROVED',
                jobStatus: 'CODE-SUBMITTED',
            })
            await addFile(job.id)
            // Forces the createdAt tie the bug depended on.
            const tied = new Date()
            await insertTestJobStatus(job.id, 'RUN-COMPLETE', { at: tied })
            await insertTestJobStatus(job.id, 'FILES-REJECTED', { at: tied })

            const result = await getOrCreateCurrentRoundJob(db, study.id)
            expect(result.created).toBe(true)
            expect(result.id).not.toBe(job.id)
            expect(await jobsForStudy(study.id)).toHaveLength(2)
        }
    })

    it('does NOT open a new round after a terminal CODE-REJECTED (not resubmittable)', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({
            org,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await addFile(job.id)
        await addStatus(job.id, 'CODE-REJECTED')

        const result = await getOrCreateCurrentRoundJob(db, study.id)

        expect(result.created).toBe(false)
        expect(result.id).toBe(job.id)
        expect(await jobsForStudy(study.id)).toHaveLength(1)
    })
})

describe('ensureRoundJobForLaunch (OTTER-601)', () => {
    it('creates the first job and re-anchors createdAt on a fresh open round', async () => {
        const org = await insertTestOrg()
        const { study } = await insertTestStudyOnly({ org })

        await ensureRoundJobForLaunch(db, study.id)

        expect(await jobsForStudy(study.id)).toHaveLength(1)
    })

    it('reuses the open round job and refreshes its createdAt (no stacking)', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({ org, studyStatus: 'APPROVED', jobStatus: 'INITIATED' })
        const [before] = await jobsForStudy(study.id)

        const result = await ensureRoundJobForLaunch(db, study.id)

        const after = await jobsForStudy(study.id)
        expect(after).toHaveLength(1)
        expect(after[0].id).toBe(job.id)
        expect(result.id).toBe(job.id)
        expect(after[0].createdAt.getTime()).toBeGreaterThanOrEqual(before.createdAt.getTime())
    })

    it('does NOT refresh createdAt of a submitted job under review', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({
            org,
            studyStatus: 'PENDING-REVIEW',
            jobStatus: 'CODE-SUBMITTED',
        })
        const [before] = await jobsForStudy(study.id)

        await ensureRoundJobForLaunch(db, study.id)

        const after = await jobsForStudy(study.id)
        expect(after).toHaveLength(1)
        expect(after[0].id).toBe(job.id)
        expect(after[0].createdAt.getTime()).toBe(before.createdAt.getTime())
    })

    it('opens a new round when the latest job has a round-closing status', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({
            org,
            studyStatus: 'APPROVED',
            jobStatus: 'CODE-SUBMITTED',
        })
        await addFile(job.id)
        await addStatus(job.id, 'CODE-APPROVED')
        await addStatus(job.id, 'RUN-COMPLETE')
        await addStatus(job.id, 'FILES-APPROVED')

        await ensureRoundJobForLaunch(db, study.id)

        expect(await jobsForStudy(study.id)).toHaveLength(2)
    })

    it('does NOT refresh createdAt when the round already has files (OTTER-602)', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({ org, studyStatus: 'APPROVED', jobStatus: 'INITIATED' })
        const backdated = new Date(Date.now() - 60_000)
        await db.updateTable('studyJob').set({ createdAt: backdated }).where('id', '=', job.id).execute()

        const result = await ensureRoundJobForLaunch(db, study.id, { hasWorkspaceFiles: true })

        const after = await jobsForStudy(study.id)
        expect(after).toHaveLength(1)
        expect(after[0].id).toBe(job.id)
        expect(after[0].createdAt.getTime()).toBe(backdated.getTime())
        expect(result.createdAt.getTime()).toBe(backdated.getTime())
    })

    it('still refreshes createdAt when the round has no files yet', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({ org, studyStatus: 'APPROVED', jobStatus: 'INITIATED' })
        const backdated = new Date(Date.now() - 60_000)
        await db.updateTable('studyJob').set({ createdAt: backdated }).where('id', '=', job.id).execute()

        await ensureRoundJobForLaunch(db, study.id, { hasWorkspaceFiles: false })

        const after = await jobsForStudy(study.id)
        expect(after).toHaveLength(1)
        expect(after[0].id).toBe(job.id)
        expect(after[0].createdAt.getTime()).toBeGreaterThan(backdated.getTime())
    })
})

describe('ensureRoundJobForUpload (OTTER-601)', () => {
    it('creates a job when none exists', async () => {
        const org = await insertTestOrg()
        const { study } = await insertTestStudyOnly({ org })

        await ensureRoundJobForUpload(db, study.id)

        expect(await jobsForStudy(study.id)).toHaveLength(1)
    })

    it('reuses the open round job rather than stacking another', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({ org, studyStatus: 'APPROVED', jobStatus: 'INITIATED' })

        await ensureRoundJobForUpload(db, study.id)

        const after = await jobsForStudy(study.id)
        expect(after).toHaveLength(1)
        expect(after[0].id).toBe(job.id)
    })

    it('does not mask a submitted job under review', async () => {
        const org = await insertTestOrg()
        const { study, job } = await insertTestStudyJobData({
            org,
            studyStatus: 'PENDING-REVIEW',
            jobStatus: 'CODE-SUBMITTED',
        })

        await ensureRoundJobForUpload(db, study.id)

        const after = await jobsForStudy(study.id)
        expect(after).toHaveLength(1)
        expect(after[0].id).toBe(job.id)
    })
})

describe('findOrCreateOrgMembership', () => {
    const membershipsFor = (userId: string, orgId: string) =>
        db
            .selectFrom('orgUser')
            .select(['id', 'joinedAt', 'isAdmin'])
            .where('userId', '=', userId)
            .where('orgId', '=', orgId)
            .execute()

    it('creates the membership, then flips isAdmin on the same row', async () => {
        const { user } = await insertTestUser({ org: await insertTestOrg() })
        const target = await insertTestOrg()

        await findOrCreateOrgMembership({ userId: user.id, slug: target.slug, isAdmin: false })
        const [created] = await membershipsFor(user.id, target.id)

        const result = await findOrCreateOrgMembership({ userId: user.id, slug: target.slug, isAdmin: true })

        expect(result).toMatchObject({ id: target.id, slug: target.slug, isAdmin: true })
        expect(await membershipsFor(user.id, target.id)).toEqual([
            { id: created.id, joinedAt: created.joinedAt, isAdmin: true },
        ])
    })

    it('rejects an unknown slug and adds no membership', async () => {
        const { user } = await insertTestUser({ org: await insertTestOrg() })

        await expect(findOrCreateOrgMembership({ userId: user.id, slug: 'does-not-exist' })).rejects.toBeInstanceOf(
            NotFoundError,
        )

        const rows = await db.selectFrom('orgUser').select('id').where('userId', '=', user.id).execute()
        expect(rows).toHaveLength(1)
    })
})

describe('syncUserOrgsToClerk', () => {
    const fakeClerk = () => {
        const fake = createFakeClerkOrgs()
        const roleOf = async (slug: string, clerkId: string) => {
            const org = await fake.api.getOrganization({ slug })
            return fake.members.get(org.id)?.get(clerkId)
        }
        return { fake, roleOf, clerkSync: createClerkOrgSync(fake.api) }
    }

    it('mirrors every membership of the user into Clerk', async () => {
        enableClerkOrgSync()
        const home = await insertTestOrg()
        const { user } = await insertTestUser({ org: home, isAdmin: false })
        const target = await insertTestOrg()
        await findOrCreateOrgMembership({ userId: user.id, slug: target.slug, isAdmin: true })
        const { roleOf, clerkSync } = fakeClerk()

        await syncUserOrgsToClerk(user.id, clerkSync)

        expect(await roleOf(home.slug, user.clerkId)).toBe('org:member')
        expect(await roleOf(target.slug, user.clerkId)).toBe('org:admin')
    })

    it('makes no Clerk call where org sync is off', async () => {
        vi.stubEnv('ENVIRONMENT_ID', 'local')
        onTestFinished(() => {
            vi.unstubAllEnvs()
        })
        const { user } = await insertTestUser({ org: await insertTestOrg() })
        const { fake, clerkSync } = fakeClerk()

        await syncUserOrgsToClerk(user.id, clerkSync)

        expect(fake.api.getOrganization).not.toHaveBeenCalled()
    })

    it('throws when Clerk fails', async () => {
        enableClerkOrgSync()
        const { user } = await insertTestUser({ org: await insertTestOrg() })
        const { fake, clerkSync } = fakeClerk()
        fake.api.getOrganization.mockRejectedValueOnce(Object.assign(new Error('clerk down'), { status: 500 }))

        await expect(syncUserOrgsToClerk(user.id, clerkSync)).rejects.toThrow('clerk down')
    })

    it('refuses to sync Clerk from inside an open transaction', async () => {
        enableClerkOrgSync()
        const { user } = await insertTestUser({ org: await insertTestOrg() })
        const { fake, clerkSync } = fakeClerk()

        await expect(withTransaction(db, () => syncUserOrgsToClerk(user.id, clerkSync))).rejects.toThrow(
            'before they commit',
        )

        expect(fake.api.getOrganization).not.toHaveBeenCalled()
    })
})

describe('markStudyUpdated (OTTER-937)', () => {
    it('moves Last updated, applies the extra columns, and stamps only the actor as having seen it', async () => {
        const org = await insertTestOrg()
        const { user: actor } = await insertTestUser({ org })
        const { user: other } = await insertTestUser({ org })
        const { study } = await insertTestStudyOnly({ org, status: 'PENDING-REVIEW' })
        const earlier = new Date(Date.now() - 60_000)
        await stampStudyOpened(study.id, [actor.id, other.id], earlier)

        await markStudyUpdated(db, {
            studyId: study.id,
            userId: actor.id,
            audience: 'reviewer',
            set: { status: 'CHANGE-REQUESTED' },
        })

        const updated = await db
            .selectFrom('study')
            .select(['status', 'lastUpdatedAt'])
            .where('id', '=', study.id)
            .executeTakeFirstOrThrow()
        expect(updated.status).toBe('CHANGE-REQUESTED')
        expect(updated.lastUpdatedAt.getTime()).toBeGreaterThan(earlier.getTime())
        expect((await studyOpenedAt(study.id, actor.id, 'reviewer'))!.getTime()).toBeGreaterThanOrEqual(
            updated.lastUpdatedAt.getTime(),
        )
        expect(await studyOpenedAt(study.id, other.id, 'reviewer')).toEqual(earlier)
    })

    // OTTER-1078: a dual-role actor's change counts as seen on the side they acted for only.
    it("stamps only the actor's side of the study", async () => {
        const lab = await insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })
        const enclave = await insertTestOrg({ slug: faker.string.alpha(10), type: 'enclave' })
        const { user: actor } = await insertTestUser({ org: lab })
        const { study } = await insertTestStudyOnly({
            org: enclave,
            submittedByOrg: lab,
            researcherId: actor.id,
            status: 'PENDING-REVIEW',
        })
        const earlier = new Date(Date.now() - 60_000)
        await stampStudyOpened(study.id, [actor.id], earlier)

        await markStudyUpdated(db, { studyId: study.id, userId: actor.id, audience: 'reviewer' })

        expect((await studyOpenedAt(study.id, actor.id, 'reviewer'))!.getTime()).toBeGreaterThan(earlier.getTime())
        expect(await studyOpenedAt(study.id, actor.id, 'researcher')).toEqual(earlier)
    })
})

describe('markStudyOpened (OTTER-1078)', () => {
    it('never moves a side back, and leaves the other side alone', async () => {
        const lab = await insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })
        const enclave = await insertTestOrg({ slug: faker.string.alpha(10), type: 'enclave' })
        const { user } = await insertTestUser({ org: lab })
        const { study } = await insertTestStudyOnly({ org: enclave, submittedByOrg: lab, researcherId: user.id })
        const later = new Date(Date.now() + 60 * 60 * 1000)
        await stampStudyOpened(study.id, [user.id], later, ['researcher'])

        await markStudyOpened(db, { studyId: study.id, userId: user.id, audience: 'researcher' })

        expect(await studyOpenedAt(study.id, user.id, 'researcher')).toEqual(later)
        expect(await studyOpenedAt(study.id, user.id, 'reviewer')).toBeNull()
    })
})
