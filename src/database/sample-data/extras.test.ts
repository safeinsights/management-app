import { db, describe, expect, insertTestOrg, it } from '@/tests/unit.helpers'
import { resolveRefs } from './refs'
import { FAKE_PEOPLE, PENDING_INVITES, RETIRED_INVITES, seedCodeEnvScans, seedExtras } from './extras'
import { TEST_CODE_ENVS } from '../seeds/1743608138837_test_users'

const refsOrThrow = async () => {
    const result = await resolveRefs(db)
    if (!('refs' in result)) throw new Error(`missing ${result.missing}`)
    return result.refs
}

describe('seedExtras', () => {
    it('adds the fake people to their orgs once', async () => {
        const refs = await refsOrThrow()
        await seedExtras(db, refs)
        await seedExtras(db, refs)

        const memberships = await db
            .selectFrom('orgUser')
            .select(['userId', 'orgId'])
            .where(
                'userId',
                'in',
                FAKE_PEOPLE.map((p) => p.id),
            )
            .execute()
        expect(memberships).toHaveLength(FAKE_PEOPLE.length)
    })

    it('does not replace a researcher profile that already exists', async () => {
        const refs = await refsOrThrow()
        await seedExtras(db, refs)
        await db
            .updateTable('researcherProfile')
            .set({ educationDegree: 'Kept by QA' })
            .where('userId', '=', refs.researcherId)
            .execute()
        await seedExtras(db, refs)

        const profile = await db
            .selectFrom('researcherProfile')
            .select('educationDegree')
            .where('userId', '=', refs.researcherId)
            .executeTakeFirstOrThrow()
        expect(profile.educationDegree).toBe('Kept by QA')
    })

    it.each([
        ['another org', async () => (await insertTestOrg()).id],
        ['a test org, added by QA', async () => (await refsOrThrow()).enclave.id],
    ])('leaves a code env in %s unscanned', async (_, orgIdFor) => {
        const codeEnv = await db
            .insertInto('orgCodeEnv')
            .values({
                orgId: await orgIdFor(),
                name: 'QA env',
                language: 'PYTHON',
                url: 'public.ecr.aws/docker/library/python:latest',
                commandLines: { py: 'python main.py' },
                isTesting: true,
            })
            .returning('id')
            .executeTakeFirstOrThrow()

        await seedCodeEnvScans(db)

        expect(await db.selectFrom('codeScan').select('id').where('codeEnvId', '=', codeEnv.id).execute()).toEqual([])
    })

    it('gives each code env of the test-users seed a completed scan', async () => {
        await seedCodeEnvScans(db)
        const envs = await db
            .selectFrom('orgCodeEnv')
            .innerJoin('org', 'org.id', 'orgCodeEnv.orgId')
            .select('orgCodeEnv.id')
            .where((eb) =>
                eb.or(TEST_CODE_ENVS.map((env) => eb.and({ 'org.slug': env.orgSlug, 'orgCodeEnv.name': env.name }))),
            )
            .execute()
        const scanned = await db
            .selectFrom('codeScan')
            .select('codeEnvId')
            .distinct()
            .where('status', '=', 'SCAN-COMPLETE')
            .where(
                'codeEnvId',
                'in',
                envs.map((e) => e.id),
            )
            .execute()
        expect(envs.length).toBeGreaterThan(0)
        expect(scanned).toHaveLength(envs.length)
    })

    it('uses addresses of our own mailbox, so no mail reaches a public inbox', () => {
        const ours = /^qa-review\+sample-[a-z-]+@safeinsights\.org$/
        for (const person of FAKE_PEOPLE) expect(person.email).toMatch(ours)
        for (const email of PENDING_INVITES) expect(email).toMatch(ours)
    })

    it('replaces the public addresses that an earlier seed wrote', async () => {
        const refs = await refsOrThrow()
        await seedExtras(db, refs)
        const [wanda] = FAKE_PEOPLE
        await db
            .updateTable('user')
            .set({ email: 'si-sample-wanda-dbfyq3@mailinator.com' })
            .where('id', '=', wanda.id)
            .execute()
        await db
            .insertInto('pendingUser')
            .values(RETIRED_INVITES.map((email) => ({ email, orgId: refs.enclave.id, isAdmin: false })))
            .execute()

        await seedExtras(db, refs)

        const user = await db.selectFrom('user').select('email').where('id', '=', wanda.id).executeTakeFirstOrThrow()
        expect(user.email).toBe(wanda.email)
        const invites = await db
            .selectFrom('pendingUser')
            .select('email')
            .where('email', 'in', [...RETIRED_INVITES, ...PENDING_INVITES])
            .execute()
        expect(invites.map((invite) => invite.email).sort()).toEqual([...PENDING_INVITES].sort())
    })
})
