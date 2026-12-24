import { db } from '@/database'
import type { FusionLegRunStatus } from '@/database/types'
import type { StatusReport } from '@/server/fusion/schemas'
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
import { POST } from './route'

const terminal = (code: NonNullable<StatusReport['terminal']>['code']): Partial<StatusReport> => ({
    state: code === 'STUDY_COMPLETE' ? 'CLOSED' : 'ERRORED',
    reason: 'terminal',
    terminal: { code, reason: 'test' },
})

describe('POST /tunnel/status', () => {
    let fusion: FusionFixture
    beforeEach(async () => {
        fusion = await insertTestFusionStudy({ status: 'RUNNING' })
    })

    // Returns the connection id of the tunnel the key belongs to.
    const publish = async (side: FusionSide) => {
        const body = keyBlobFor(fusion, side)
        expect((await PUT(fusionRequest('PUT', '/tunnel/keys', side, { body }))).status).toBe(201)
        return body.connectionId
    }
    const post = (side: FusionSide, body: unknown) => POST(fusionRequest('POST', '/tunnel/status', side, { body }))
    const send = async (side: FusionSide, connectionId: string, overrides: Partial<StatusReport> = {}) => {
        const report = statusReportFor(fusion, side, connectionId, overrides)
        expect((await post(side, report)).status).toBe(204)
        return report
    }
    const stored = (legRunId = fusion.legRun.id) =>
        db
            .selectFrom('fusionTunnelStatus')
            .selectAll('fusionTunnelStatus')
            .where('legRunId', '=', legRunId)
            .orderBy('id')
            .execute()
    const run = (id = fusion.legRun.id) =>
        db
            .selectFrom('fusionLegRun')
            .select(['status', 'failureCode', 'settledAt'])
            .where('id', '=', id)
            .executeTakeFirstOrThrow()
    const setStatus = (status: FusionLegRunStatus) =>
        db.updateTable('fusionLegRun').set({ status }).where('id', '=', fusion.legRun.id).execute()

    it('stores the report as received', async () => {
        const connectionId = await publish(fusion.source)
        const report = await send(fusion.source, connectionId, { roundsCompleted: 2, caps: consumedCaps(2) })

        const [row] = await stored()
        expect(row).toMatchObject({
            orgId: fusion.source.org.id,
            jobId: fusion.source.jobId,
            role: 'source',
            state: 'CHANNEL_UP',
            reason: 'interval',
            terminalCode: null,
            roundsCompleted: 2,
            capsConsumed: report.caps!.consumed,
            report,
        })
    })

    it('stores a report that is sent again only once', async () => {
        const report = statusReportFor(fusion, fusion.source, await publish(fusion.source), { reason: 'near_limit' })
        expect((await post(fusion.source, report)).status).toBe(204)
        expect((await post(fusion.source, report)).status).toBe(204)
        expect(await stored()).toHaveLength(1)
    })

    it('refuses a field the contract does not have', async () => {
        const report = statusReportFor(fusion, fusion.source, await publish(fusion.source))
        expect((await post(fusion.source, { ...report, payload: 'patient data' })).status).toBe(400)
        expect(await stored()).toEqual([])
    })

    it('refuses a report that names the other side', async () => {
        const connectionId = await publish(fusion.source)
        const { destination, source } = fusion
        const overrides = [{ orgSlug: destination.org.slug }, { role: destination.role }, { jobId: destination.jobId }]
        for (const override of overrides) {
            const report = statusReportFor(fusion, source, connectionId, override)
            expect((await post(source, report)).status).toBe(403)
        }
        expect(await stored()).toEqual([])
    })

    it("refuses a report from a tunnel that is not the caller's", async () => {
        const peerConnection = await publish(fusion.destination)
        await publish(fusion.source)
        const report = statusReportFor(fusion, fusion.source, peerConnection)
        expect((await post(fusion.source, report)).status).toBe(403)
    })

    it.each(['source', 'destination'] as const)('fails the run when the %s reports an error', async (role) => {
        await send(fusion[role], await publish(fusion[role]), terminal('SESSION_ERRORED'))
        expect(await run()).toEqual({
            status: 'FAILED',
            failureCode: 'FUSION-SESSION-ERRORED',
            settledAt: expect.any(Date),
        })
    })

    it('fails the run when a cap is exceeded', async () => {
        await send(fusion.source, await publish(fusion.source), terminal('LIMIT_EXCEEDED'))
        expect(await run()).toMatchObject({ status: 'FAILED', failureCode: 'FUSION-LIMIT-EXCEEDED' })
    })

    it('completes the run on the destination, and still takes the last report of the source', async () => {
        const [source, destination] = [await publish(fusion.source), await publish(fusion.destination)]

        await send(fusion.source, source, { state: 'CLOSING', reason: 'transition' })
        await send(fusion.destination, destination, terminal('STUDY_COMPLETE'))
        const completed = await run()
        expect(completed).toMatchObject({ status: 'COMPLETE', failureCode: null })

        await send(fusion.source, source, terminal('STUDY_COMPLETE'))
        expect(await run()).toEqual(completed)
        expect(await stored()).toHaveLength(3)
    })

    it('does not complete the run on the word of the source', async () => {
        await send(fusion.source, await publish(fusion.source), terminal('STUDY_COMPLETE'))
        expect((await run()).status).toBe('RUNNING')
    })

    it('does not complete a run that was never launched', async () => {
        await setStatus('READY')
        await send(fusion.destination, await publish(fusion.destination), terminal('STUDY_COMPLETE'))
        expect((await run()).status).toBe('READY')
    })

    it('keeps a completed run completed when an error is reported afterwards', async () => {
        const connectionId = await publish(fusion.source)
        await setStatus('COMPLETE')
        await send(fusion.source, connectionId, terminal('SESSION_ERRORED'))
        expect((await run()).status).toBe('COMPLETE')
    })

    it('does not treat a shutdown as the end of the run', async () => {
        await send(fusion.source, await publish(fusion.source), { reason: 'shutdown' })
        expect((await run()).status).toBe('RUNNING')
        expect(await stored()).toHaveLength(1)
    })

    it('stores an error from a tunnel that has been replaced without failing the run', async () => {
        const replaced = await publish(fusion.source)
        await publish(fusion.source)
        await send(fusion.source, replaced, terminal('SESSION_ERRORED'))
        expect((await run()).status).toBe('RUNNING')
        expect(await stored()).toHaveLength(1)
    })

    it('counts a late report against the attempt it came from, not the one running now', async () => {
        const connectionId = await publish(fusion.source)
        await setStatus('FAILED')
        const second = await insertTestLegRun(fusion, { attempt: 2, status: 'RUNNING' })

        await send(fusion.source, connectionId, terminal('SESSION_ERRORED'))
        expect((await run(second.id)).status).toBe('RUNNING')
        expect(await stored(second.id)).toEqual([])
        expect(await stored()).toHaveLength(1)
    })
})
