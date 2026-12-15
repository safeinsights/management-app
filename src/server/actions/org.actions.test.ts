import { describe, expect, it, beforeEach, vi } from 'vitest'
import { revalidatePath } from 'next/cache'
import { db } from '@/database'
import {
    enableClerkOrgSync,
    mockSessionWithTestData,
    insertTestOrg,
    insertTestUser,
    insertTestCodeEnv,
    insertTestDataSource,
    insertTestStudyOnly,
    faker,
    actionResult,
    installFakeClerkOrgs,
    insertClaimedInvite,
    testEmail,
    type MinimalTestOrg,
    NFD_E_ACUTE,
} from '@/tests/unit.helpers'
import { type Org } from '@/schema/org'
import {
    deleteOrgAction,
    fetchAdminOrgsWithStatsAction,
    getOrgFromSlugAction,
    updateOrgAction,
    getUsersForOrgAction,
    fetchUsersOrgsAction,
    insertOrgAction,
    updateOrgSettingsAction,
    getStudyCapableEnclaveOrgsAction,
    getLanguagesForOrgAction,
} from './org.actions'
import logger from '@/lib/logger'
import { isActionError } from '@/lib/errors'

beforeEach(enableClerkOrgSync)

vi.mock('@/server/aws', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/server/aws')>()
    return {
        ...actual,
        signedUrlForFile: vi.fn().mockResolvedValue('https://mock-signed-url.example.com/file'),
    }
})

describe('Org Actions', () => {
    let fake: ReturnType<typeof installFakeClerkOrgs>
    let newOrg: { slug: string; name: string; email: string; type: 'enclave'; settings: { publicKey: string } }

    beforeEach(async () => {
        newOrg = {
            slug: `test-org-${faker.string.uuid()}`,
            name: 'A Testing Org',
            email: 'new-org@example.com',
            type: 'enclave',
            settings: { publicKey: 'no-such-key' },
        }
        await mockSessionWithTestData({ isSiAdmin: true })
        fake = installFakeClerkOrgs()
        try {
            await insertOrgAction(newOrg)
        } catch (e) {
            console.error('Error inserting newOrg in beforeEach:', e)
            throw e
        }
    })

    describe('inserttOrgAction', () => {
        it('successfully inserts a new org', async () => {
            const org = await db.selectFrom('org').selectAll('org').where('slug', '=', newOrg.slug).executeTakeFirst()
            expect(org).toMatchObject(newOrg)
        })

        it('refuses a duplicate slug with copy the admin can act on', async () => {
            const result = await insertOrgAction(newOrg)
            expect(result).toEqual({ error: `An organization with the slug "${newOrg.slug}" already exists.` })
        })

        it('throws error with malformed input', async () => {
            const result = await insertOrgAction({ name: 'bob' } as unknown as Parameters<typeof insertOrgAction>[0])
            expect(result).toEqual({ error: expect.stringContaining('Validation error') })
        })
    })

    describe('deleteOrgAction', () => {
        it('deletes org by slug', async () => {
            const org = await db
                .selectFrom('org')
                .selectAll('org')
                .where('slug', '=', newOrg.slug)
                .executeTakeFirstOrThrow()
            // Kysely's DeleteResult is a class instance, which Next.js cannot send to the client.
            expect(await deleteOrgAction({ orgId: org.id })).toBeUndefined()
            const result = await fetchUsersOrgsAction()
            expect(result).not.toEqual(expect.arrayContaining([expect.objectContaining({ slug: newOrg.slug })]))
        })

        describe('an org with other records', () => {
            let org: MinimalTestOrg

            beforeEach(async () => {
                org = await db
                    .selectFrom('org')
                    .select(['id', 'slug', 'type'])
                    .where('slug', '=', newOrg.slug)
                    .executeTakeFirstOrThrow()
            })

            const orgExists = async () =>
                Boolean(await db.selectFrom('org').select('id').where('id', '=', org.id).executeTakeFirst())

            it('deletes its pending invites and members with it', async () => {
                const { user } = await insertTestUser({ org })
                await insertClaimedInvite({ userId: user.id, orgId: org.id })
                await db
                    .insertInto('pendingUser')
                    .values({ email: testEmail(), orgId: org.id, isAdmin: false })
                    .execute()

                actionResult(await deleteOrgAction({ orgId: org.id }))

                expect(await orgExists()).toBe(false)
                // Only the membership goes; the person keeps their account.
                expect(
                    await db.selectFrom('user').select('id').where('id', '=', user.id).executeTakeFirst(),
                ).toBeDefined()
            })

            it.each([
                ['studies on its data', () => insertTestStudyOnly({ org })],
                ['studies it submitted', () => insertTestStudyOnly({ submittedByOrg: org })],
                [
                    'legal documents',
                    () => db.insertInto('legalDocument').values({ orgId: org.id, type: 'DOPA' }).execute(),
                ],
                ['code environments', () => insertTestCodeEnv({ orgId: org.id })],
            ])('refuses while it has %s', async (_records, insertRecord) => {
                await insertRecord()

                const result = await deleteOrgAction({ orgId: org.id })

                expect(result).toEqual({
                    error: "This organization has studies, legal documents or code environments, so it can't be deleted.",
                })
                expect(await orgExists()).toBe(true)
            })
        })
    })

    describe('Clerk sync', () => {
        it('creates a Clerk org with no members on insert', async () => {
            const clerkOrg = [...fake.orgs.values()].find((o) => o.slug === newOrg.slug)
            expect(clerkOrg).toMatchObject({ name: newOrg.name, publicMetadata: { type: 'enclave' } })
            expect(fake.members.get(clerkOrg!.id)?.size).toBe(0)
        })

        it('renames the Clerk org on update and ignores a changed slug', async () => {
            const org = await db
                .selectFrom('org')
                .selectAll('org')
                .where('slug', '=', newOrg.slug)
                .executeTakeFirstOrThrow()
            actionResult(
                await updateOrgAction({
                    ...newOrg,
                    id: org.id,
                    slug: 'attempted-new-slug',
                    name: 'Renamed Org',
                } as Parameters<typeof updateOrgAction>[0]),
            )
            const after = await db.selectFrom('org').select('slug').where('id', '=', org.id).executeTakeFirstOrThrow()
            expect(after.slug).toBe(newOrg.slug)
            expect([...fake.orgs.values()].find((o) => o.slug === newOrg.slug)?.name).toBe('Renamed Org')
        })

        it('renames the Clerk org from the settings action', async () => {
            actionResult(await updateOrgSettingsAction({ orgSlug: newOrg.slug, name: 'Settings Name' }))
            expect([...fake.orgs.values()].find((o) => o.slug === newOrg.slug)?.name).toBe('Settings Name')
        })

        it('deletes the Clerk org on delete', async () => {
            const org = await db
                .selectFrom('org')
                .select('id')
                .where('slug', '=', newOrg.slug)
                .executeTakeFirstOrThrow()
            actionResult(await deleteOrgAction({ orgId: org.id }))
            expect(fake.orgs.size).toBe(0)
        })

        it('still creates the org when Clerk fails, and logs', async () => {
            const logError = vi.spyOn(logger, 'error').mockImplementation(() => undefined)
            fake.api.createOrganization.mockRejectedValueOnce(new Error('clerk down'))
            const slug = `fails-${faker.string.uuid()}`
            actionResult(await insertOrgAction({ ...newOrg, slug }))
            expect(await db.selectFrom('org').select('id').where('slug', '=', slug).executeTakeFirst()).toBeDefined()
            expect(logError).toHaveBeenCalledWith(
                'clerk-org-sync failed',
                expect.objectContaining({ error: expect.objectContaining({ message: 'clerk down' }) }),
            )
        })
    })

    describe('getOrgFromSlug', () => {
        it('returns org when found', async () => {
            const result = actionResult(await getOrgFromSlugAction({ orgSlug: newOrg.slug }))
            expect(result).toMatchObject({ slug: newOrg.slug, name: newOrg.name, type: newOrg.type })
        })

        it('omits settings and email from the org it returns', async () => {
            const result = actionResult(await getOrgFromSlugAction({ orgSlug: newOrg.slug }))
            expect(result).not.toHaveProperty('settings')
            expect(result).not.toHaveProperty('email')
            expect(JSON.stringify(result)).not.toContain(newOrg.settings.publicKey)
            expect(JSON.stringify(result)).not.toContain(newOrg.email)
        })

        it('leaks neither publicKey nor email when the org is not found', async () => {
            vi.spyOn(logger, 'error').mockImplementation(() => undefined)
            const result = await getOrgFromSlugAction({ orgSlug: 'non-existent' })
            expect(isActionError(result)).toBe(true)
            expect(JSON.stringify(result)).not.toContain(newOrg.settings.publicKey)
            expect(JSON.stringify(result)).not.toContain(newOrg.email)
        })

        // `view Org` is unconditioned by design, so this errors in the handler, not at the ability check.
        it('leaks nothing for a non-SI-admin when the org is not found', async () => {
            await mockSessionWithTestData({ isAdmin: true })
            vi.spyOn(logger, 'error').mockImplementation(() => undefined)

            const result = await getOrgFromSlugAction({ orgSlug: 'non-existent' })
            expect(isActionError(result)).toBe(true)
            expect(JSON.stringify(result)).not.toContain(newOrg.settings.publicKey)
            expect(JSON.stringify(result)).not.toContain(newOrg.email)
        })
    })

    describe('fetchAdminOrgsWithStatsAction', () => {
        it('denies an org admin who is not an SI admin', async () => {
            await mockSessionWithTestData({ isAdmin: true })
            vi.spyOn(logger, 'error').mockImplementation(() => undefined)

            const result = await fetchAdminOrgsWithStatsAction()
            expect(result).toEqual({ error: expect.objectContaining({ permission_denied: expect.any(String) }) })
            expect(JSON.stringify(result)).not.toContain(newOrg.settings.publicKey)
        })

        it('allows an SI admin', async () => {
            await mockSessionWithTestData({ isSiAdmin: true })
            const result = actionResult(await fetchAdminOrgsWithStatsAction())
            expect(result).toEqual(expect.arrayContaining([expect.objectContaining({ slug: newOrg.slug })]))
        })

        it('counts each related table once per org', async () => {
            await mockSessionWithTestData({ isSiAdmin: true })
            const org = await insertTestOrg({ slug: `stats-${faker.string.uuid()}` })
            const emptyOrg = await insertTestOrg({ slug: `stats-empty-${faker.string.uuid()}` })
            const [{ user: researcher }] = await Promise.all([
                insertTestUser({ org }),
                insertTestUser({ org }),
                insertTestUser({ org }),
            ])
            await insertTestStudyOnly({ org, researcherId: researcher.id })
            await insertTestStudyOnly({ org, researcherId: researcher.id })
            const { study: deletedStudy } = await insertTestStudyOnly({ org, researcherId: researcher.id })
            await db.updateTable('study').set({ deletedAt: new Date() }).where('id', '=', deletedStudy.id).execute()
            await insertTestCodeEnv({ orgId: org.id })
            await insertTestDataSource({ orgId: org.id })
            await insertTestDataSource({ orgId: org.id })

            const result = actionResult(await fetchAdminOrgsWithStatsAction())

            expect(result.find((row) => row.slug === org.slug)).toMatchObject({
                totalUsers: 3,
                totalStudies: 2,
                totalCodeEnvs: 1,
                totalDataSources: 2,
            })
            expect(result.find((row) => row.slug === emptyOrg.slug)).toMatchObject({
                totalUsers: 0,
                totalStudies: 0,
                totalCodeEnvs: 0,
                totalDataSources: 0,
            })
        })
    })

    describe('updateOrgAction', () => {
        // settings.publicKey is the RS256 key verifying that enclave's M2M API tokens (MA-5).
        it('denies an org admin changing type, slug, or settings.publicKey', async () => {
            const target = await db
                .selectFrom('org')
                .selectAll('org')
                .where('slug', '=', newOrg.slug)
                .executeTakeFirstOrThrow()

            await mockSessionWithTestData({ orgSlug: newOrg.slug, isAdmin: true })
            vi.spyOn(logger, 'error').mockImplementation(() => undefined)

            const result = await updateOrgAction({
                id: target.id,
                slug: 'attacker-controlled-slug',
                name: target.name,
                email: 'attacker@example.com',
                type: 'enclave',
                settings: { publicKey: 'attacker-supplied-public-key' },
            } as Parameters<typeof updateOrgAction>[0])

            expect(result).toEqual({ error: expect.objectContaining({ permission_denied: expect.any(String) }) })

            const unchanged = await db
                .selectFrom('org')
                .selectAll('org')
                .where('id', '=', target.id)
                .executeTakeFirstOrThrow()
            expect(unchanged.slug).toBe(newOrg.slug)
            expect(unchanged.type).toBe('enclave')
            expect(unchanged.settings).toEqual(target.settings)
        })
    })

    describe('updateOrgAction fusion setting', () => {
        it('lets an SI admin save fusionEnabled with the public key, for a lab too', async () => {
            await mockSessionWithTestData({ isSiAdmin: true })
            const enclave = await insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type: 'enclave' })
            const lab = await insertTestOrg({ slug: faker.string.alpha(10).toLowerCase(), type: 'lab' })

            await updateOrgAction({
                id: enclave.id,
                name: enclave.name,
                email: enclave.email,
                type: 'enclave',
                settings: { publicKey: 'kept-key', fusionEnabled: true },
            })
            await updateOrgAction({
                id: lab.id,
                name: lab.name,
                email: lab.email,
                type: 'lab',
                settings: { fusionEnabled: true },
            })

            const saved = await db
                .selectFrom('org')
                .select(['id', 'settings'])
                .where('id', 'in', [enclave.id, lab.id])
                .execute()
            const settingsById = Object.fromEntries(saved.map((org) => [org.id, org.settings]))
            expect(settingsById[enclave.id]).toEqual({ publicKey: 'kept-key', fusionEnabled: true })
            expect(settingsById[lab.id]).toEqual({ fusionEnabled: true })
        })
    })

    describe('updateOrgSettingsAction', () => {
        const targetOrgSlug = faker.string.alpha(10)
        const initialName = 'Initial Org Name for Settings Update'
        const initialDescription = 'Initial Org Description for Settings Update'
        let targetOrg: Org

        beforeEach(async () => {
            targetOrg = await insertTestOrg({ slug: targetOrgSlug, name: initialName, description: initialDescription })
            await mockSessionWithTestData({
                orgSlug: targetOrgSlug,
                isAdmin: true,
            })
            vi.mocked(revalidatePath).mockReset()
        })

        it('successfully updates org name and description in DB', async () => {
            const newName = 'Updated Org Name Successfully by Test'
            const newDescription = 'Updated Org Description Successfully by Test'

            const secondOrg = await insertTestOrg({
                slug: faker.string.alpha(10),
                name: initialName,
                description: initialDescription,
            })

            const result = actionResult(
                await updateOrgSettingsAction({
                    orgSlug: targetOrgSlug,
                    name: newName,
                    description: newDescription,
                }),
            )

            expect(result).toEqual({
                success: true,
                message: 'Organization settings updated successfully.',
            })

            const dbOrg = await db
                .selectFrom('org')
                .selectAll('org')
                .where('id', '=', targetOrg.id)
                .executeTakeFirstOrThrow()
            expect(dbOrg.name).toBe(newName)
            expect(dbOrg.description).toBe(newDescription)

            const db2ndOrg = await db
                .selectFrom('org')
                .selectAll('org')
                .where('id', '=', secondOrg.id)
                .executeTakeFirstOrThrow()
            expect(db2ndOrg.name).toBe(initialName)
            expect(db2ndOrg.description).toBe(initialDescription)

            expect(revalidatePath).toHaveBeenCalledWith(`/${targetOrgSlug}/admin/settings`)
            expect(revalidatePath).toHaveBeenCalledWith(`/${targetOrgSlug}/admin/team`)
            expect(revalidatePath).toHaveBeenCalledTimes(2)
        })

        it('throws ActionFailure if target org for update is not found in DB', async () => {
            const nonExistentOrgSlug = 'non-existent-org-for-update-action-test'
            await mockSessionWithTestData({ orgSlug: 'any-org', isAdmin: true })

            vi.spyOn(logger, 'error').mockImplementation(() => undefined)

            const result = await updateOrgSettingsAction({
                orgSlug: nonExistentOrgSlug,
                name: 'Any Name',
                description: 'Any Description',
            })
            expect(result).toEqual({ error: expect.objectContaining({ permission_denied: expect.any(String) }) })
        })

        it('throws AccessDeniedError if user is not an admin of the target org', async () => {
            await mockSessionWithTestData({ isAdmin: false })
            vi.spyOn(logger, 'error').mockImplementation(() => undefined)

            const result = await updateOrgSettingsAction({
                orgSlug: targetOrgSlug,
                name: 'New Name Attempt by Non-Admin',
                description: 'New Description by Non-Admin',
            })
            expect(result).toEqual({ error: expect.objectContaining({ permission_denied: expect.any(String) }) })
        })

        it('throws ActionFailure for invalid input (empty name)', async () => {
            const result = await updateOrgSettingsAction({
                orgSlug: targetOrgSlug,
                name: '',
                description: 'Valid Description',
            })
            expect(result).toEqual({ error: expect.stringContaining('Validation error') })
        })

        describe('limits counted like the on-screen counter', () => {
            const readOrg = () =>
                db
                    .selectFrom('org')
                    .select(['name', 'description'])
                    .where('id', '=', targetOrg.id)
                    .executeTakeFirstOrThrow()

            it('accepts a name and description exactly at their limits', async () => {
                const name = NFD_E_ACUTE.repeat(50)
                const description = NFD_E_ACUTE.repeat(250)

                actionResult(await updateOrgSettingsAction({ orgSlug: targetOrgSlug, name, description }))

                expect(await readOrg()).toEqual({ name, description })
            })

            it('rejects a name one character over the limit', async () => {
                const result = await updateOrgSettingsAction({
                    orgSlug: targetOrgSlug,
                    name: NFD_E_ACUTE.repeat(51),
                })

                expect(result).toEqual({ error: expect.stringContaining('Validation error') })
                expect((await readOrg()).name).toBe(initialName)
            })

            it('rejects a description one character over the limit', async () => {
                const result = await updateOrgSettingsAction({
                    orgSlug: targetOrgSlug,
                    name: 'Valid Name',
                    description: NFD_E_ACUTE.repeat(251),
                })

                expect(result).toEqual({ error: expect.stringContaining('Validation error') })
                expect((await readOrg()).description).toBe(initialDescription)
            })
        })
    })

    describe('getUsersForOrgAction', () => {
        it('allows an org admin to fetch users for their own org', async () => {
            const { org } = await mockSessionWithTestData({ isAdmin: true })
            const usersResult = actionResult(
                await getUsersForOrgAction({
                    orgSlug: org.slug,
                    sort: { columnAccessor: 'fullName', direction: 'asc' },
                }),
            )
            expect(Array.isArray(usersResult)).toBe(true)
            expect(usersResult.length).toBeGreaterThan(0)
            expect(usersResult[0]).toHaveProperty('fullName')
        })

        it('prevents an org admin from fetching users for another org', async () => {
            await mockSessionWithTestData({ isAdmin: true, orgSlug: 'a-regular-org' })
            const otherOrg = await insertTestOrg({ name: 'other-org', slug: 'other-org' })

            vi.spyOn(logger, 'error').mockImplementation(() => undefined)
            const result = await getUsersForOrgAction({
                orgSlug: otherOrg.slug,
                sort: { columnAccessor: 'fullName', direction: 'asc' },
            })
            expect(result).toEqual({ error: expect.objectContaining({ permission_denied: expect.any(String) }) })
        })

        it('allows an SI admin to fetch users for any org', async () => {
            const otherOrg = await insertTestOrg({ name: 'other-org-2', slug: 'other-org-2' })
            await insertTestUser({ org: otherOrg })
            await mockSessionWithTestData({ isSiAdmin: true })

            const usersResult = actionResult(
                await getUsersForOrgAction({
                    orgSlug: otherOrg.slug,
                    sort: { columnAccessor: 'fullName', direction: 'asc' },
                }),
            )
            expect(Array.isArray(usersResult)).toBe(true)
            expect(usersResult.length).toBeGreaterThan(0)
        })

        it('prevents a non-admin from fetching users for their org', async () => {
            const { org } = await mockSessionWithTestData({ isAdmin: false, orgType: 'lab' })
            vi.spyOn(logger, 'error').mockImplementation(() => undefined)

            const result = await getUsersForOrgAction({
                orgSlug: org.slug,
                sort: { columnAccessor: 'fullName', direction: 'asc' },
            })
            expect(result).toEqual({ error: expect.objectContaining({ permission_denied: expect.any(String) }) })
        })
    })

    describe('getStudyCapableEnclaveOrgsAction', () => {
        it('returns orgs with supportedLanguages from non-testing code environments', async () => {
            const testOrg = await insertTestOrg({
                slug: `lang-test-${faker.string.uuid()}`,
                name: 'Language Test Org',
                type: 'enclave',
            })

            await insertTestCodeEnv({
                orgId: testOrg.id,
                name: 'R Production Image',
                language: 'R',
                isTesting: false,
            })

            await insertTestCodeEnv({
                orgId: testOrg.id,
                name: 'Python Testing Image',
                language: 'PYTHON',
                isTesting: true,
            })

            const result = actionResult(await getStudyCapableEnclaveOrgsAction())

            const createdOrg = result.find((o: { slug: string }) => o.slug === testOrg.slug)
            expect(createdOrg).toBeDefined()

            const langs = actionResult(await getLanguagesForOrgAction({ orgSlug: testOrg.slug }))
            expect(langs.languages).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        label: 'R',
                        value: 'R',
                        starterCodeUrls: expect.any(Array),
                        commandLines: expect.any(Object),
                    }),
                ]),
            )
        })

        it('sorts Data Partners by name without regard to case', async () => {
            const suffix = faker.string.alpha(8).toLowerCase()
            for (const name of [`Gamma ${suffix}`, `beta ${suffix}`, `Alpha ${suffix}`]) {
                const org = await insertTestOrg({ slug: faker.string.alpha(10), name, type: 'enclave' })
                await insertTestCodeEnv({ orgId: org.id, language: 'R', isTesting: false })
            }

            const result = actionResult(await getStudyCapableEnclaveOrgsAction())

            expect(result.map((o) => o.name).filter((name) => name.endsWith(suffix))).toEqual([
                `Alpha ${suffix}`,
                `beta ${suffix}`,
                `Gamma ${suffix}`,
            ])
        })

        it('orders Data Partners whose names differ only in case by slug', async () => {
            const suffix = faker.string.alpha(8).toLowerCase()
            // The test database sorts "acme" before "Acme", so SQL ordering would fail this; the slug tie-break must win.
            for (const [slug, name] of [
                [`a-${suffix}`, `Acme ${suffix}`],
                [`b-${suffix}`, `acme ${suffix}`],
            ]) {
                const org = await insertTestOrg({ slug, name, type: 'enclave' })
                await insertTestCodeEnv({ orgId: org.id, language: 'R', isTesting: false })
            }

            const result = actionResult(await getStudyCapableEnclaveOrgsAction())

            expect(result.map((o) => o.slug).filter((slug) => slug.endsWith(suffix))).toEqual([
                `a-${suffix}`,
                `b-${suffix}`,
            ])
        })

        // A stale session can leave orgSlug empty; it must fail validation, not 500 the page.
        it('rejects an empty orgSlug with a validation error', async () => {
            const result = await getLanguagesForOrgAction({ orgSlug: '' })
            expect(result).toEqual({ error: expect.stringContaining('Validation error') })
        })

        // OTTER-724 narrowed the neighbouring config reads; pin that this catalog pair stayed open.
        it('stays readable cross-org for a lab researcher', async () => {
            const enclaveOrg = await insertTestOrg({ slug: faker.string.alpha(10), type: 'enclave' })
            await insertTestCodeEnv({ orgId: enclaveOrg.id, language: 'R', isTesting: false })

            await mockSessionWithTestData({ orgType: 'lab', isAdmin: false })

            const orgs = actionResult(await getStudyCapableEnclaveOrgsAction())
            expect(orgs).toEqual(expect.arrayContaining([expect.objectContaining({ slug: enclaveOrg.slug })]))

            const langs = actionResult(await getLanguagesForOrgAction({ orgSlug: enclaveOrg.slug }))
            expect(langs.languages).toEqual(expect.arrayContaining([expect.objectContaining({ value: 'R' })]))
        })
    })
})
