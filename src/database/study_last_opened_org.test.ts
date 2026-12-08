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
import { type Kysely, sql } from 'kysely'
import { backfillStudyLastOpenedOrg } from './migrations/1796756695429_study_last_opened_org'

type Stamp = { orgId: string; openedAt: string }

const byOrg = (stamps: Stamp[]) => [...stamps].sort((a, b) => a.orgId.localeCompare(b.orgId))

async function studyWithPreChangeStamp(status: 'DRAFT' | 'PENDING-REVIEW') {
    const lab = await insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })
    const partner = await insertTestOrg({ slug: faker.string.alpha(10), type: 'enclave' })
    const { user } = await insertTestUser({ org: lab })
    const { study } = await insertTestStudyOnly({ org: partner, submittedByOrg: lab, researcherId: user.id, status })
    return { lab, partner, studyId: study.id, userId: user.id, openedAt: '2026-11-01T10:00:00.000Z' }
}

// pg_temp comes first in the search path, so the backfill runs on this shadow table, whose org_id is
// still nullable as it is mid-migration, instead of altering the real one under parallel test workers.
async function withPreChangeStamp(
    { studyId, userId, openedAt }: { studyId: string; userId: string; openedAt: string },
    run: (trx: Kysely<unknown>, stamps: () => Promise<Stamp[]>) => Promise<void>,
) {
    await db.transaction().execute(async (trx) => {
        const raw = trx as unknown as Kysely<unknown>
        await sql`
            CREATE TEMPORARY TABLE study_last_opened (
                id uuid PRIMARY KEY DEFAULT v7uuid(),
                study_id uuid NOT NULL,
                user_id uuid NOT NULL,
                org_id uuid,
                opened_at timestamptz NOT NULL DEFAULT now(),
                UNIQUE (user_id, study_id, org_id)
            ) ON COMMIT DROP
        `.execute(raw)
        await sql`
            INSERT INTO study_last_opened (study_id, user_id, opened_at)
            VALUES (${studyId}::uuid, ${userId}::uuid, ${openedAt}::timestamptz)
        `.execute(raw)

        const stamps = async () => {
            const { rows } = await sql<{ orgId: string | null; openedAt: Date }>`
                SELECT org_id AS "orgId", opened_at AS "openedAt" FROM study_last_opened
            `.execute(raw)
            return byOrg(rows.map((row) => ({ orgId: String(row.orgId), openedAt: row.openedAt.toISOString() })))
        }
        await run(raw, stamps)
    })
}

describe('study_last_opened_org migration', () => {
    it('keeps an existing stamp for both the lab and the Data Partner', async () => {
        const fixture = await studyWithPreChangeStamp('PENDING-REVIEW')
        const { lab, partner, openedAt } = fixture

        await withPreChangeStamp(fixture, async (trx, stamps) => {
            await backfillStudyLastOpenedOrg(trx)

            expect(await stamps()).toEqual(
                byOrg([
                    { orgId: lab.id, openedAt },
                    { orgId: partner.id, openedAt },
                ]),
            )
        })
    })

    it('gives a draft only the lab stamp, since the Data Partner cannot see it', async () => {
        const fixture = await studyWithPreChangeStamp('DRAFT')

        await withPreChangeStamp(fixture, async (trx, stamps) => {
            await backfillStudyLastOpenedOrg(trx)

            expect(await stamps()).toEqual([{ orgId: fixture.lab.id, openedAt: fixture.openedAt }])
        })
    })

    it('is safe to run twice', async () => {
        const fixture = await studyWithPreChangeStamp('PENDING-REVIEW')

        await withPreChangeStamp(fixture, async (trx, stamps) => {
            await backfillStudyLastOpenedOrg(trx)
            const once = await stamps()
            await backfillStudyLastOpenedOrg(trx)

            expect(await stamps()).toEqual(once)
        })
    })
})
