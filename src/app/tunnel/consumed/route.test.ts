import { db } from '@/database'
import {
    consumedCaps,
    fusionRequest,
    insertTestFusionStudy,
    insertTestLegRun,
    keyBlobFor,
    statusReportFor,
    type FusionFixture,
    type FusionSide,
} from '@/tests/fusion.helpers'
import { beforeEach, describe, expect, it } from '@/tests/unit.helpers'
import { PUT } from '../keys/route'
import { POST } from '../status/route'
import { GET } from './route'

describe('GET /tunnel/consumed', () => {
    let fusion: FusionFixture
    beforeEach(async () => {
        fusion = await insertTestFusionStudy()
    })

    const publish = async (side: FusionSide) => {
        const body = keyBlobFor(fusion, side)
        expect((await PUT(fusionRequest('PUT', '/tunnel/keys', side, { body }))).status).toBe(201)
        return body.connectionId
    }
    const report = async (side: FusionSide, connectionId: string, rounds?: number) => {
        const caps = rounds === undefined ? undefined : consumedCaps(rounds)
        const body = statusReportFor(fusion, side, connectionId, { caps })
        expect((await POST(fusionRequest('POST', '/tunnel/status', side, { body }))).status).toBe(204)
    }
    const consumed = (side: FusionSide) =>
        GET(
            fusionRequest('GET', '/tunnel/consumed', side, {
                query: { studyId: fusion.studyId, legId: fusion.legId },
            }),
        )

    it('answers 204 until the source reports its counters', async () => {
        await report(fusion.source, await publish(fusion.source))
        await report(fusion.destination, await publish(fusion.destination), 9)
        expect((await consumed(fusion.source)).status).toBe(204)
    })

    it('never goes back when an older report arrives late', async () => {
        const connectionId = await publish(fusion.source)
        await report(fusion.source, connectionId, 1)
        await report(fusion.source, connectionId, 3)
        await report(fusion.source, connectionId, 2)

        const res = await consumed(fusion.source)
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual(consumedCaps(3)!.consumed)
    })

    it('carries over to the next attempt', async () => {
        await report(fusion.source, await publish(fusion.source), 4)
        await db.updateTable('fusionLegRun').set({ status: 'FAILED' }).where('id', '=', fusion.legRun.id).execute()
        await insertTestLegRun(fusion, { attempt: 2 })
        expect(await (await consumed(fusion.source)).json()).toEqual(consumedCaps(4)!.consumed)
    })

    it('refuses an organization that is not on the leg', async () => {
        expect((await consumed((await insertTestFusionStudy()).source)).status).toBe(403)
    })
})
