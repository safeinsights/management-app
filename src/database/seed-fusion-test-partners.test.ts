import { afterEach, db, describe, expect, it } from '@/tests/unit.helpers'
import { fusionEnabledEnclaves, isFusionEnabledOrg, setOrgFusionEnabled } from '@/server/db/fusion-flags'
import { seed as seedTestUsers } from './seeds/1743608138837_test_users'
import { HARNESS_ENCLAVES, seed } from './seeds/1797500000000_fusion_test_partners'

// Lives outside src/database/seeds because the deploy pipeline bundles every *.ts file there as a seed.
describe('fusion test partners seed', () => {
    afterEach(() => {
        delete process.env.ALLOW_TESTING_DATA
        delete process.env.ENVIRONMENT_ID
    })

    const SLUGS = HARNESS_ENCLAVES.map((org) => org.slug)

    const partners = () =>
        db.selectFrom('org').select(['id', 'slug', 'settings']).where('slug', 'in', SLUGS).orderBy('slug').execute()

    it('adds two Data Partners and a hub a fusion study can be proposed to, each with a key, code and a reviewer', async () => {
        process.env.ALLOW_TESTING_DATA = 'TRUE'
        await seedTestUsers(db)
        await seed(db)
        await seed(db)

        const orgs = await partners()
        expect(orgs.map((org) => org.settings)).toEqual(
            HARNESS_ENCLAVES.map(({ publicKey }) => ({ publicKey, fusionEnabled: true })),
        )
        // In name order, which is the order the proposal form lists them in.
        expect((await fusionEnabledEnclaves(db)).map((org) => org.slug)).toEqual([
            'safeinsights-fusion-hub',
            'dp-a',
            'dp-b',
        ])
        for (const { id: orgId } of orgs) {
            expect(await db.selectFrom('orgCodeEnv').select('id').where('orgId', '=', orgId).execute()).toHaveLength(2)
            // The two test reviewers and the two test admins.
            expect(await db.selectFrom('orgUser').select('id').where('orgId', '=', orgId).execute()).toHaveLength(4)
        }
        const lab = await db.selectFrom('org').select('id').where('slug', '=', 'openstax-lab').executeTakeFirstOrThrow()
        expect(await isFusionEnabledOrg(db, lab.id)).toBe(true)
    })

    it('restores the key and leaves fusion off where a tester switched it off', async () => {
        process.env.ALLOW_TESTING_DATA = 'TRUE'
        await seedTestUsers(db)
        await seed(db)
        const [first] = await partners()
        await setOrgFusionEnabled(db, { orgId: first.id, enabled: false })
        await db
            .updateTable('org')
            .set({ settings: { publicKey: 'other', fusionEnabled: false } })
            .where('id', '=', first.id)
            .execute()

        await seed(db)

        expect((await partners())[0].settings).toEqual({
            publicKey: HARNESS_ENCLAVES[0].publicKey,
            fusionEnabled: false,
        })
    })

    it('moves code environments seeded earlier to the image this file names', async () => {
        process.env.ALLOW_TESTING_DATA = 'TRUE'
        await seedTestUsers(db)
        await seed(db)
        const orgIds = (await partners()).map((org) => org.id)
        const python = () =>
            db
                .selectFrom('orgCodeEnv')
                .select('url')
                .where('orgId', 'in', orgIds)
                .where('identifier', '=', 'python-base')
                .distinct()
                .execute()
        const seeded = await python()
        expect(seeded).toHaveLength(1)
        await db.updateTable('orgCodeEnv').set({ url: 'example.org/old:1' }).where('orgId', 'in', orgIds).execute()

        await seed(db)

        expect(await python()).toEqual(seeded)
    })

    it('renames an organization that was seeded under an earlier slug', async () => {
        process.env.ALLOW_TESTING_DATA = 'TRUE'
        await seedTestUsers(db)
        await seed(db)
        const hub = HARNESS_ENCLAVES[2]
        await db.updateTable('org').set({ slug: 'si-hub' }).where('id', '=', hub.id).execute()

        await seed(db)

        const rows = await db.selectFrom('org').select('slug').where('id', '=', hub.id).execute()
        expect(rows).toEqual([{ slug: hub.slug }])
    })

    it.each([
        ['without the opt-in', undefined, 'qa'],
        ['in production', 'TRUE', 'production'],
        ['in prod', 'TRUE', 'PROD'],
    ])('writes nothing %s', async (_name, allow, environment) => {
        // A provisioned test database already holds the partners, so a changed key is the marker: a
        // seed that runs restores it.
        process.env.ALLOW_TESTING_DATA = 'TRUE'
        await seedTestUsers(db)
        await seed(db)
        const changed = { publicKey: 'other', fusionEnabled: true }
        await db.updateTable('org').set({ settings: changed }).where('slug', 'in', SLUGS).execute()
        delete process.env.ALLOW_TESTING_DATA
        if (allow) process.env.ALLOW_TESTING_DATA = allow
        process.env.ENVIRONMENT_ID = environment

        await seed(db)

        expect((await partners()).map((org) => org.settings)).toEqual(SLUGS.map(() => changed))
    })
})
