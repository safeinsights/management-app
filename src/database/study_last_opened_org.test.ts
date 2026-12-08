import {
    db,
    describe,
    expect,
    faker,
    insertTestOrg,
    insertTestStudyOnly,
    insertTestUser,
    it,
} from '@/tests/unit.helpers'
import type { Kysely } from 'kysely'
import { backfillStudyLastOpenedOrg } from './migrations/1796756695429_study_last_opened_org'

const stampsOf = async (studyId: string) =>
    (await db.selectFrom('studyLastOpened').select(['orgId', 'openedAt']).where('studyId', '=', studyId).execute())
        .map((row) => ({ orgId: row.orgId, openedAt: row.openedAt.toISOString() }))
        .sort((a, b) => a.orgId.localeCompare(b.orgId))

async function studyWithPreChangeStamp(status: 'DRAFT' | 'PENDING-REVIEW') {
    const lab = await insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })
    const partner = await insertTestOrg({ slug: faker.string.alpha(10), type: 'enclave' })
    // Stands in for the NULL the column starts as: the backfill must overwrite it.
    const unrelated = await insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })
    const { user } = await insertTestUser({ org: lab })
    const { study } = await insertTestStudyOnly({ org: partner, submittedByOrg: lab, researcherId: user.id, status })
    const openedAt = new Date('2026-11-01T10:00:00Z')
    await db
        .insertInto('studyLastOpened')
        .values({ studyId: study.id, userId: user.id, orgId: unrelated.id, openedAt })
        .execute()
    return { lab, partner, study, openedAt: openedAt.toISOString() }
}

const backfill = (studyId: string) => backfillStudyLastOpenedOrg(db as unknown as Kysely<unknown>, studyId)

describe('study_last_opened_org migration', () => {
    it('keeps an existing stamp for both the lab and the Data Partner', async () => {
        const { lab, partner, study, openedAt } = await studyWithPreChangeStamp('PENDING-REVIEW')

        await backfill(study.id)

        expect(await stampsOf(study.id)).toEqual(
            [
                { orgId: lab.id, openedAt },
                { orgId: partner.id, openedAt },
            ].sort((a, b) => a.orgId.localeCompare(b.orgId)),
        )
    })

    it('gives a draft only the lab stamp, since the Data Partner cannot see it', async () => {
        const { lab, study, openedAt } = await studyWithPreChangeStamp('DRAFT')

        await backfill(study.id)

        expect(await stampsOf(study.id)).toEqual([{ orgId: lab.id, openedAt }])
    })

    it('is safe to run twice', async () => {
        const { study } = await studyWithPreChangeStamp('PENDING-REVIEW')

        await backfill(study.id)
        const once = await stampsOf(study.id)
        await backfill(study.id)

        expect(await stampsOf(study.id)).toEqual(once)
    })
})
