import { describe, it, expect, type Mock } from 'vitest'
import { db, insertTestOrg, insertTestUser, mockSessionWithTestData, faker, qaEmail } from '@/tests/unit.helpers'
import { verifyToken } from '@clerk/nextjs/server'
import { headers } from 'next/headers'
import { DELETE } from './route'

async function authenticate(options: { isSiAdmin: boolean; adminOf?: string } = { isSiAdmin: true }) {
    const mocks = await mockSessionWithTestData({
        isSiAdmin: options.isSiAdmin,
        isAdmin: Boolean(options.adminOf),
        orgSlug: options.adminOf,
    })
    if (!mocks.auth) throw new Error('expected a mocked clerk auth')
    const { userId, sessionClaims } = mocks.auth()
    ;(verifyToken as Mock).mockResolvedValue({ sub: userId, ...sessionClaims })
    ;(await headers()).set('Authorization', 'Bearer fake-clerk-session-token')
    return mocks
}

const insertOrg = () => insertTestOrg({ slug: faker.string.alpha(10), type: 'lab' })

const insertInvite = async (orgId: string, email: string, claimedByUserId: string | null = null) =>
    await db
        .insertInto('pendingUser')
        .values({ orgId, email, claimedByUserId })
        .returning('id')
        .executeTakeFirstOrThrow()

const inviteExists = async (id: string) =>
    Boolean(await db.selectFrom('pendingUser').select('id').where('id', '=', id).executeTakeFirst())

const deleteInvite = (idOrEmail: string) =>
    DELETE(new Request('http://localhost', { method: 'DELETE' }), {
        params: Promise.resolve({ inviteId: encodeURIComponent(idOrEmail) }),
    })

describe('DELETE /api/qa/invites/[inviteId]', () => {
    it('revokes an open invite by id', async () => {
        await authenticate()
        const org = await insertOrg()
        const invite = await insertInvite(org.id, qaEmail())

        const response = await deleteInvite(invite.id)

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ deleted: [invite.id] })
        expect(await inviteExists(invite.id)).toBe(false)
    })

    // A deleted QA account leaves its unaccepted invites behind; the caller knows only the address.
    it('revokes every open invite to an email, in every org, case-insensitively', async () => {
        await authenticate()
        const [orgA, orgB] = [await insertOrg(), await insertOrg()]
        const email = qaEmail()
        const a = await insertInvite(orgA.id, email)
        const b = await insertInvite(orgB.id, email)
        const unrelated = await insertInvite(orgA.id, qaEmail())

        const response = await deleteInvite(email.toUpperCase())

        expect(response.status).toBe(200)
        expect((await response.json()).deleted.sort()).toEqual([a.id, b.id].sort())
        expect(await inviteExists(a.id)).toBe(false)
        expect(await inviteExists(b.id)).toBe(false)
        expect(await inviteExists(unrelated.id)).toBe(true)
    })

    // A claimed row records an accepted membership, not a live link.
    it('leaves a claimed invite alone and answers 404', async () => {
        await authenticate()
        const org = await insertOrg()
        const { user } = await insertTestUser({ org, email: qaEmail() })
        const claimed = await insertInvite(org.id, user.email!, user.id)

        const response = await deleteInvite(claimed.id)

        expect(response.status).toBe(404)
        expect(await inviteExists(claimed.id)).toBe(true)
    })

    // qar cleanup reads a JSON 404 saying "not found" as already gone, so a repeat run stays green.
    it('answers 404 "not found" for an unknown id, email or malformed segment', async () => {
        await authenticate()

        for (const segment of [faker.string.uuid(), qaEmail(), 'not-an-id']) {
            const response = await deleteInvite(segment)
            expect(response.status).toBe(404)
            expect((await response.json()).error).toMatch(/not found/)
        }
    })

    // These routes run on production: an invite to a real person must never be reachable.
    it('refuses an invite that is not addressed to a qa- account', async () => {
        await authenticate()
        const org = await insertOrg()
        const invite = await insertInvite(org.id, 'real.person@corp.com')

        const response = await deleteInvite(invite.id)

        expect(response.status).toBe(403)
        expect(await inviteExists(invite.id)).toBe(true)
    })

    it('audits the revoke against the acting admin', async () => {
        const { user: admin } = await authenticate()
        const org = await insertOrg()
        const email = qaEmail()
        const invite = await insertInvite(org.id, email)

        await deleteInvite(invite.id)

        const rows = await db
            .selectFrom('audit')
            .select(['eventType', 'recordType', 'userId', 'metadata'])
            .where('recordId', '=', invite.id)
            .execute()
        const succeeded = rows.find((row) => (row.metadata as { outcome?: string }).outcome === 'succeeded')
        expect(succeeded).toMatchObject({ eventType: 'DELETED', recordType: 'USER', userId: admin.id })
        expect(succeeded?.metadata).toMatchObject({ email, orgSlug: org.slug, invite: true, via: 'qa-api' })
    })

    it('rejects an unauthenticated caller', async () => {
        const org = await insertOrg()
        const invite = await insertInvite(org.id, qaEmail())
        // Headers persist across tests in this environment, so drop any token a prior test set.
        ;(await headers()).delete('Authorization')

        const response = await deleteInvite(invite.id)

        expect(response.status).toBe(401)
        expect(await inviteExists(invite.id)).toBe(true)
    })

    it('rejects a caller who is neither an SI admin nor an admin of the org', async () => {
        await authenticate({ isSiAdmin: false })
        const org = await insertOrg()
        const invite = await insertInvite(org.id, qaEmail())

        const response = await deleteInvite(invite.id)

        expect(response.status).toBe(403)
        expect(await inviteExists(invite.id)).toBe(true)
    })

    it('lets an org admin revoke an invite into their own org', async () => {
        const { org } = await authenticate({ isSiAdmin: false, adminOf: faker.string.alpha(10) })
        const invite = await insertInvite(org.id, qaEmail())

        const response = await deleteInvite(invite.id)

        expect(response.status).toBe(200)
        expect(await inviteExists(invite.id)).toBe(false)
    })

    // Otherwise naming a shared address would reach into an org the caller does not administer.
    it('rejects an org admin when the email also has an invite in another org, revoking neither', async () => {
        const { org } = await authenticate({ isSiAdmin: false, adminOf: faker.string.alpha(10) })
        const other = await insertOrg()
        const email = qaEmail()
        const own = await insertInvite(org.id, email)
        const foreign = await insertInvite(other.id, email)

        const response = await deleteInvite(email)

        expect(response.status).toBe(403)
        expect(await inviteExists(own.id)).toBe(true)
        expect(await inviteExists(foreign.id)).toBe(true)
    })
})
