import { db } from '@/database'
import { wrapTunnelRoute } from '@/server/fusion/api'
import { apiRequestingOrg } from '@/server/request-context'
import {
    fusionRequest,
    insertTestFusionStudy,
    signFusionOrgJwt,
    type FusionFixture,
    type FusionSide,
} from '@/tests/fusion.helpers'
import { beforeEach, describe, expect, it, vi } from '@/tests/unit.helpers'

const now = () => Math.floor(Date.now() / 1000)

describe('tunnel route authentication', () => {
    const handler = vi.fn(async () => Response.json({ org: apiRequestingOrg().slug }))
    const route = wrapTunnelRoute('/tunnel/test', handler)
    let fusion: FusionFixture
    beforeEach(async () => {
        handler.mockClear()
        fusion = await insertTestFusionStudy()
    })

    const call = (token: string | null, side: FusionSide = fusion.source) =>
        route(fusionRequest('GET', '/tunnel/test', side, { token }))
    const expectRefused = async (token: string | null) => {
        const res = await call(token)
        expect(res.status).toBe(401)
        expect(await res.json()).toEqual({ error: 'Invalid or expired token' })
        expect(handler).not.toHaveBeenCalled()
    }

    it('runs the handler as the organization that signed the token', async () => {
        const res = await call(signFusionOrgJwt(fusion.source))
        expect(await res.json()).toEqual({ org: fusion.source.org.slug })
    })

    it.each([
        ['no audience', { aud: undefined }],
        ['another audience', { aud: 'safeinsights:fusion-relay' }],
        ['no expiry', { exp: undefined }],
        ['no issue time', { iat: undefined }],
        ['an expiry in the past', { iat: now() - 120, exp: now() - 60 }],
        ['an issue time over ten minutes ago', { iat: now() - 660, exp: now() + 3600 }],
        ['an unknown organization', { iss: 'nobody' }],
        ['no organization', { iss: undefined }],
    ])('refuses a token with %s', async (_, claims) => {
        await expectRefused(signFusionOrgJwt(fusion.source, claims))
    })

    it("refuses a token signed with another organization's key", async () => {
        await expectRefused(signFusionOrgJwt({ org: fusion.source.org, privateKey: fusion.destination.privateKey }))
    })

    it('refuses a missing or unreadable token', async () => {
        await expectRefused(null)
        await expectRefused('not-a-jwt')
    })

    it('refuses an organization with no registered key', async () => {
        await db.updateTable('org').set({ settings: {} }).where('id', '=', fusion.source.org.id).execute()
        await expectRefused(signFusionOrgJwt(fusion.source))
    })

    it('answers an unexpected failure without its cause', async () => {
        handler.mockRejectedValueOnce(new Error('relation "secret" does not exist'))
        const res = await call(signFusionOrgJwt(fusion.source))
        expect(res.status).toBe(500)
        expect(await res.json()).toEqual({ error: 'internal-error' })
    })
})
