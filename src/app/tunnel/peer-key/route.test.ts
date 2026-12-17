import { db } from '@/database'
import {
    fusionRequest,
    insertTestFusionStudy,
    keyBlobFor,
    type FusionFixture,
    type FusionSide,
} from '@/tests/fusion.helpers'
import { beforeEach, describe, expect, it } from '@/tests/unit.helpers'
import { PUT } from '../keys/route'
import { GET } from './route'

describe('GET /tunnel/peer-key', () => {
    let fusion: FusionFixture
    beforeEach(async () => {
        fusion = await insertTestFusionStudy()
    })

    const publish = async (side: FusionSide) => {
        const body = keyBlobFor(fusion, side)
        expect((await PUT(fusionRequest('PUT', '/tunnel/keys', side, { body }))).status).toBe(201)
        return body
    }
    const peerKey = (side: FusionSide, query = { studyId: fusion.studyId, legId: fusion.legId }) =>
        GET(fusionRequest('GET', '/tunnel/peer-key', side, { query }))

    it("answers 204 until the peer publishes, even when the caller's own key is there", async () => {
        await publish(fusion.source)
        expect((await peerKey(fusion.source)).status).toBe(204)
    })

    it("returns the peer's newest key as it was signed", async () => {
        await publish(fusion.destination)
        const newest = await publish(fusion.destination)

        const res = await peerKey(fusion.source)
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ ...newest, orgSlug: fusion.destination.org.slug, generation: 2 })
    })

    it('refuses an organization that is not on the leg', async () => {
        const other = await insertTestFusionStudy()
        expect((await peerKey(other.source)).status).toBe(403)
    })

    it('refuses a settled run', async () => {
        await publish(fusion.destination)
        await db.updateTable('fusionLegRun').set({ status: 'FAILED' }).where('id', '=', fusion.legRun.id).execute()
        expect((await peerKey(fusion.source)).status).toBe(403)
    })

    it('answers 400 when the leg is not named', async () => {
        const res = await GET(
            fusionRequest('GET', '/tunnel/peer-key', fusion.source, { query: { studyId: fusion.studyId } }),
        )
        expect(res.status).toBe(400)
    })
})
