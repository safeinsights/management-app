import { randomUUID } from 'node:crypto'
import {
    CapsConsumedSchema,
    PeerKeyResponseSchema,
    PublishKeyResponseSchema,
    RelaySessionResponseSchema,
    type StatusReport,
} from '@/server/fusion/schemas'
import { verifyKeyBlobSignature } from '@/server/fusion/key-blob'
import {
    consumedCaps,
    fusionRequest,
    insertTestFusionStudy,
    keyBlobFor,
    statusReportFor,
    stubFusionConfig,
    type FusionFixture,
    type FusionSide,
} from '@/tests/fusion.helpers'
import { afterEach, beforeEach, describe, expect, it, vi } from '@/tests/unit.helpers'
import { GET as consumedRoute } from './consumed/route'
import { PUT as keysRoute } from './keys/route'
import { GET as peerKeyRoute } from './peer-key/route'
import { GET as relaySessionRoute } from './relay-session/route'
import { POST as statusRoute } from './status/route'

// The calls a Setup App makes over a study, in the order of fusion-tunnel-app/testing/fake-setup-app.ts,
// with each response parsed by the schema that driver parses it with.
const setupApp = (fusion: FusionFixture, side: FusionSide, peer: FusionSide) => {
    const leg = { studyId: fusion.studyId, legId: fusion.legId }
    let connectionId = ''
    const relaySession = async () => {
        const query = { ...leg, jobId: side.jobId, role: side.role, peerOrgSlug: peer.org.slug }
        const res = await relaySessionRoute(fusionRequest('GET', '/tunnel/relay-session', side, { query }))
        expect(res.status).toBe(200)
        return RelaySessionResponseSchema.parse(await res.json())
    }
    return {
        relaySession,
        provision: async () => {
            connectionId = randomUUID()
            const body = keyBlobFor(fusion, side, connectionId)
            const published = await keysRoute(fusionRequest('PUT', '/tunnel/keys', side, { body }))
            expect(published.status).toBe(201)
            const { generation } = PublishKeyResponseSchema.parse(await published.json())
            return { generation, session: await relaySession() }
        },
        consumed: async () => {
            const res = await consumedRoute(fusionRequest('GET', '/tunnel/consumed', side, { query: leg }))
            return res.status === 204 ? null : CapsConsumedSchema.parse(await res.json())
        },
        peerKey: async () => {
            const res = await peerKeyRoute(fusionRequest('GET', '/tunnel/peer-key', side, { query: leg }))
            return res.status === 204 ? null : PeerKeyResponseSchema.parse(await res.json())
        },
        report: async (overrides: Partial<StatusReport>) => {
            const body = statusReportFor(fusion, side, connectionId, overrides)
            const res = await statusRoute(fusionRequest('POST', '/tunnel/status', side, { body }))
            expect(res.status).toBe(204)
        },
    }
}

describe('the Setup App sequence', () => {
    beforeEach(() => {
        stubFusionConfig()
    })
    afterEach(() => {
        vi.unstubAllEnvs()
    })

    it('runs from provisioning, through a source restart, to the last report', async () => {
        const fusion = await insertTestFusionStudy({ status: 'LAUNCHING' })
        const source = setupApp(fusion, fusion.source, fusion.destination)
        const destination = setupApp(fusion, fusion.destination, fusion.source)

        const first = await source.provision()
        expect(first.generation).toBe(1)
        expect(await source.consumed()).toBeNull()
        expect(await source.peerKey()).toBeNull()

        await destination.provision()
        expect(await source.peerKey()).toMatchObject({ generation: 1, orgSlug: fusion.destination.org.slug })
        expect(await destination.peerKey()).toMatchObject({ generation: 1, orgSlug: fusion.source.org.slug })

        await source.report({ reason: 'transition' })
        await source.report({ reason: 'near_limit', roundsCompleted: 1, caps: consumedCaps(1) })
        expect((await source.relaySession()).relaySessionId).toBe(first.session.relaySessionId)

        // The source's tunnel restarts with new keys, inside the same session.
        const second = await source.provision()
        expect(second.generation).toBe(2)
        expect(second.session.sessionNonce).toBe(first.session.sessionNonce)
        expect(await source.consumed()).toEqual(consumedCaps(1)!.consumed)

        const blob = (await destination.peerKey())!
        expect(blob.generation).toBe(2)
        const signed = {
            ...blob,
            publicKey: Buffer.from(blob.publicKey, 'base64url'),
            popKey: Buffer.from(blob.popKey, 'base64url'),
        }
        // The check the destination's tunnel makes against the source's pinned key.
        const { publicKey } = fusion.source.org.settings as { publicKey: string }
        expect(verifyKeyBlobSignature(publicKey, signed, Buffer.from(blob.keySignature, 'base64url'))).toBe(true)

        const done = { state: 'CLOSED', reason: 'terminal', terminal: { code: 'STUDY_COMPLETE', reason: '' } } as const
        await destination.report(done)
        await source.report(done)
    })
})
