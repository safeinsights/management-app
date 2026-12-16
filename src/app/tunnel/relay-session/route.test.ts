import jwt from 'jsonwebtoken'
import { db } from '@/database'
import { RelaySessionResponseSchema, RelayTokenClaimsSchema } from '@/server/fusion/schemas'
import {
    fusionRequest,
    insertTestFusionStudy,
    insertTestLegRun,
    keyBlobFor,
    stubFusionConfig,
    TEST_RELAY_URL,
    type FusionFixture,
    type FusionSide,
} from '@/tests/fusion.helpers'
import { afterEach, beforeEach, describe, expect, it, vi } from '@/tests/unit.helpers'
import { PUT } from '../keys/route'
import { GET } from './route'

describe('GET /tunnel/relay-session', () => {
    let fusion: FusionFixture
    let relayKeyPem: string
    beforeEach(async () => {
        relayKeyPem = stubFusionConfig()
        fusion = await insertTestFusionStudy()
    })
    afterEach(() => {
        vi.unstubAllEnvs()
    })

    const publish = async (side: FusionSide) => {
        const body = keyBlobFor(fusion, side)
        expect((await PUT(fusionRequest('PUT', '/tunnel/keys', side, { body }))).status).toBe(201)
        return body
    }
    const request = (side: FusionSide, overrides: Record<string, string> = {}) =>
        GET(
            fusionRequest('GET', '/tunnel/relay-session', side, {
                query: {
                    studyId: fusion.studyId,
                    legId: fusion.legId,
                    jobId: side.jobId,
                    role: side.role,
                    ...overrides,
                },
            }),
        )
    const session = async (side: FusionSide) => {
        const res = await request(side)
        expect(res.status).toBe(200)
        return RelaySessionResponseSchema.parse(await res.json())
    }

    it('answers 409 until the caller has published its key', async () => {
        await publish(fusion.destination)
        expect((await request(fusion.source)).status).toBe(409)
    })

    it('gives both sides the same session and nonce', async () => {
        const { source, destination } = fusion
        await publish(source)
        await publish(destination)
        const [forSource, forDestination] = [await session(source), await session(destination)]

        const shared = {
            relayEndpoint: TEST_RELAY_URL,
            relaySessionId: fusion.legRun.relaySessionId,
            sessionNonce: fusion.legRun.sessionNonce,
            direction: `${source.org.slug}->${destination.org.slug}`,
        }
        expect(forSource).toMatchObject({ ...shared, role: 'source', peerOrgSlug: destination.org.slug })
        expect(forDestination).toMatchObject({ ...shared, role: 'destination', peerOrgSlug: source.org.slug })
    })

    it("mints a token for the caller's newest key that expires when the response says", async () => {
        await publish(fusion.source)
        const newest = await publish(fusion.source)
        const { relayToken, relayTokenExpiresAt } = await session(fusion.source)

        const claims = RelayTokenClaimsSchema.parse(jwt.verify(relayToken, relayKeyPem, { algorithms: ['RS256'] }))
        expect(claims).toMatchObject({
            fingerprint: newest.fingerprint,
            popKey: newest.popKey,
            relaySessionId: fusion.legRun.relaySessionId,
            role: 'source',
            studyId: fusion.studyId,
            jobId: fusion.source.jobId,
            legId: fusion.legId,
        })
        expect(claims.exp - claims.iat).toBe(900)
        expect(Date.parse(relayTokenExpiresAt)).toBe(claims.exp * 1000)
    })

    it.each([
        ['300', 300],
        ['3600', 900],
        ['soon', 900],
    ])('turns a configured lifetime of %s into %i seconds', async (configured, expected) => {
        vi.stubEnv('FUSION_RELAY_TOKEN_TTL_S', configured)
        await publish(fusion.source)
        const { exp, iat } = jwt.decode((await session(fusion.source)).relayToken) as jwt.JwtPayload
        expect(exp! - iat!).toBe(expected)
    })

    it('never lets the response be cached', async () => {
        await publish(fusion.source)
        expect((await request(fusion.source)).headers.get('cache-control')).toBe('no-store')
    })

    it("refuses the other side's role or job", async () => {
        await publish(fusion.source)
        expect((await request(fusion.source, { role: 'destination' })).status).toBe(403)
        expect((await request(fusion.source, { jobId: fusion.destination.jobId })).status).toBe(403)
    })

    it('takes the peer from the leg, not from the caller', async () => {
        await publish(fusion.source)
        const res = await request(fusion.source, { peerOrgSlug: 'somebody-else' })
        expect((await res.json()).peerOrgSlug).toBe(fusion.destination.org.slug)
    })

    it('gives a second attempt a new session and asks for a new key', async () => {
        await publish(fusion.source)
        await db.updateTable('fusionLegRun').set({ status: 'FAILED' }).where('id', '=', fusion.legRun.id).execute()
        const second = await insertTestLegRun(fusion, { attempt: 2 })

        expect((await request(fusion.source)).status).toBe(409)
        await publish(fusion.source)
        const { relaySessionId, sessionNonce } = await session(fusion.source)
        expect({ relaySessionId, sessionNonce }).toEqual({
            relaySessionId: second.relaySessionId,
            sessionNonce: second.sessionNonce,
        })
        expect(relaySessionId).not.toBe(fusion.legRun.relaySessionId)
    })

    it('fails a run whose launch window has closed, and refuses it', async () => {
        await publish(fusion.source)
        await db
            .updateTable('fusionLegRun')
            .set({ status: 'LAUNCHING', launchDeadlineAt: new Date(Date.now() - 1000) })
            .where('id', '=', fusion.legRun.id)
            .execute()

        expect((await request(fusion.source)).status).toBe(403)
        const run = await db
            .selectFrom('fusionLegRun')
            .select(['status', 'failureCode', 'settledAt'])
            .where('id', '=', fusion.legRun.id)
            .executeTakeFirstOrThrow()
        expect(run).toEqual({
            status: 'FAILED',
            failureCode: 'FUSION-LAUNCH-WINDOW-EXPIRED',
            settledAt: expect.any(Date),
        })
    })
})
