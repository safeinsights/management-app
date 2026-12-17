import { randomUUID } from 'node:crypto'
import { db } from '@/database'
import {
    fusionRequest,
    insertTestFusionStudy,
    insertTestLegRun,
    keyBlobFor,
    type FusionFixture,
    type FusionSide,
} from '@/tests/fusion.helpers'
import { beforeEach, describe, expect, it } from '@/tests/unit.helpers'
import { PUT } from './route'

const publish = (side: FusionSide, body: unknown) => PUT(fusionRequest('PUT', '/tunnel/keys', side, { body }))

describe('PUT /tunnel/keys', () => {
    let fusion: FusionFixture
    beforeEach(async () => {
        fusion = await insertTestFusionStudy()
    })

    const storedKeys = () =>
        db.selectFrom('fusionTunnelKey').selectAll('fusionTunnelKey').where('legRunId', '=', fusion.legRun.id).execute()

    it('numbers each organization its own generations, starting at 1', async () => {
        const { source, destination } = fusion
        const generations = []
        for (const side of [source, source, destination]) {
            const res = await publish(side, keyBlobFor(fusion, side))
            expect(res.status).toBe(201)
            generations.push((await res.json()).generation)
        }
        expect(generations).toEqual([1, 2, 1])
    })

    it('starts again at 1 for a new attempt', async () => {
        await publish(fusion.source, keyBlobFor(fusion, fusion.source))
        await db.updateTable('fusionLegRun').set({ status: 'FAILED' }).where('id', '=', fusion.legRun.id).execute()
        await insertTestLegRun(fusion, { attempt: 2 })

        const res = await publish(fusion.source, keyBlobFor(fusion, fusion.source))
        expect(await res.json()).toEqual({ generation: 1 })
    })

    it('refuses a key the other organization signed', async () => {
        const forged = keyBlobFor(fusion, { ...fusion.source, privateKey: fusion.destination.privateKey })

        expect((await publish(fusion.source, forged)).status).toBe(400)
        expect(await storedKeys()).toEqual([])
    })

    it('refuses a fingerprint that does not match the keys', async () => {
        const { fingerprint } = keyBlobFor(fusion, fusion.source)

        expect((await publish(fusion.source, { ...keyBlobFor(fusion, fusion.source), fingerprint })).status).toBe(400)
        expect(await storedKeys()).toEqual([])
    })

    it("refuses the other side's job", async () => {
        const asPeer = keyBlobFor(fusion, { ...fusion.source, jobId: fusion.destination.jobId })
        expect((await publish(fusion.source, asPeer)).status).toBe(403)
    })

    it('refuses an organization that is not on the leg', async () => {
        const other = await insertTestFusionStudy()
        const blob = keyBlobFor(fusion, { ...other.source, jobId: fusion.source.jobId })
        expect((await publish(other.source, blob)).status).toBe(403)
    })

    it('refuses a leg of another study', async () => {
        const other = await insertTestFusionStudy()
        const blob = keyBlobFor({ studyId: fusion.studyId, legId: other.legId }, fusion.source)
        expect((await publish(fusion.source, blob)).status).toBe(403)
    })

    it.each(['PENDING', 'COMPLETE', 'FAILED'] as const)('refuses a %s run', async (status) => {
        await db.updateTable('fusionLegRun').set({ status }).where('id', '=', fusion.legRun.id).execute()
        expect((await publish(fusion.source, keyBlobFor(fusion, fusion.source))).status).toBe(403)
    })

    it('answers 403, not an error, for ids that are not uuids', async () => {
        const blob = keyBlobFor({ studyId: 'study-1', legId: 'leg-a' }, fusion.source)
        expect((await publish(fusion.source, blob)).status).toBe(403)
    })

    it('answers 400 for a malformed body', async () => {
        const invalid = await publish(fusion.source, { ...keyBlobFor(fusion, fusion.source), publicKey: 'short' })
        expect(invalid.status).toBe(400)
        expect((await invalid.json()).issues[0].path).toEqual(['publicKey'])

        expect((await publish(fusion.source, '{not json')).status).toBe(400)
    })

    it('refuses a connection id the signature does not cover as stored', async () => {
        const blob = keyBlobFor(fusion, fusion.source, randomUUID().replace(/^./, 'a').toUpperCase())
        expect((await publish(fusion.source, blob)).status).toBe(400)
    })
})
