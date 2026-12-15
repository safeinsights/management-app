import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'

import {
    broadcastResync,
    LISTEN_PROBE_INTERVAL_MS,
    LISTEN_PROBE_TIMEOUT_MS,
    relayStudyEvent,
    startStudyEventsListener,
    type ListenClient,
} from './study-events.ts'

const STUDY_ID = '019ddb2a-5f38-74ea-b401-94fd79839071'
const OTHER_STUDY_ID = '019ddb2a-5f38-74ea-b401-94fd79839072'
const JOB_ID = '019ddb2a-5f38-74ea-b401-94fd798390ff'

class FakeClient extends EventEmitter {
    query = vi.fn(async (_text: string): Promise<unknown> => undefined)
    release = vi.fn()
}

const target = () => ({ broadcastStateless: vi.fn() })

// Resolves once the listener has had a chance to run its awaited steps.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const startWith = (clients: Array<FakeClient | Error>) => {
    const connect = vi.fn(async () => {
        const next = clients.shift()
        if (!next || next instanceof Error) throw next ?? new Error('no client left')
        return next as unknown as ListenClient
    })
    const onEvent = vi.fn()
    const onListening = vi.fn()
    const log = vi.fn()
    const listener = startStudyEventsListener({ connect, onEvent, onListening, log, sleep: async () => {} })
    return { connect, onEvent, onListening, log, listener }
}

describe('relayStudyEvent', () => {
    // Spacing JSON.stringify would not write, so a parse and re-encode in the relay fails the test.
    const payload = `{ "type": "study-changed", "studyId": "${STUDY_ID}", "change": "job-status", "jobId": "${JOB_ID}" }`

    it('sends the payload unchanged to the loaded document of its study only', () => {
        const mine = target()
        const other = target()
        const documents = new Map([
            [`study-events-${STUDY_ID}`, mine],
            [`study-events-${OTHER_STUDY_ID}`, other],
        ])

        relayStudyEvent(payload, documents, vi.fn())

        expect(mine.broadcastStateless).toHaveBeenCalledExactlyOnceWith(payload)
        expect(other.broadcastStateless).not.toHaveBeenCalled()
    })

    it('forwards a change type and a field it does not know', () => {
        const mine = target()
        const unknown = `{ "type": "study-changed", "studyId": "${STUDY_ID}", "change": "added-later", "extra": 1 }`

        relayStudyEvent(unknown, new Map([[`study-events-${STUDY_ID}`, mine]]), vi.fn())

        expect(mine.broadcastStateless).toHaveBeenCalledExactlyOnceWith(unknown)
    })

    it.each([
        ['not JSON', 'not json'],
        ['null', 'null'],
        ['a bad study id', JSON.stringify({ type: 'study-changed', studyId: 'nope', change: 'job-status' })],
        [
            'a resync, which only the editor may send',
            JSON.stringify({ type: 'study-changed', studyId: STUDY_ID, change: 'resync' }),
        ],
    ])('drops and logs %s', (_name, dropped) => {
        const mine = target()
        const log = vi.fn()

        expect(() => relayStudyEvent(dropped, new Map([[`study-events-${STUDY_ID}`, mine]]), log)).not.toThrow()

        expect(mine.broadcastStateless).not.toHaveBeenCalled()
        expect(log).toHaveBeenCalledExactlyOnceWith('study-events.relay.dropped')
    })

    it('sends nothing for a study with no open page', () => {
        const log = vi.fn()
        expect(() => relayStudyEvent(payload, new Map(), log)).not.toThrow()
        expect(log).not.toHaveBeenCalled()
    })
})

describe('broadcastResync', () => {
    it('tells each loaded study-events document to resync, and no other document', () => {
        const events = target()
        const proposal = target()
        broadcastResync(
            new Map([
                [`study-events-${STUDY_ID}`, events],
                [`proposal-${STUDY_ID}-fields`, proposal],
            ]),
        )

        expect(events.broadcastStateless).toHaveBeenCalledOnce()
        expect(JSON.parse(events.broadcastStateless.mock.calls[0][0])).toEqual({
            type: 'study-changed',
            studyId: STUDY_ID,
            change: 'resync',
        })
        expect(proposal.broadcastStateless).not.toHaveBeenCalled()
    })
})

describe('startStudyEventsListener', () => {
    afterEach(() => {
        vi.useRealTimers()
    })

    it('keeps a connection that answers its health check, and replaces one that stops answering', async () => {
        vi.useFakeTimers()
        const silent = new FakeClient()
        const next = new FakeClient()
        const { connect, onListening, log, listener } = startWith([silent, next])
        await vi.advanceTimersByTimeAsync(0)

        await vi.advanceTimersByTimeAsync(LISTEN_PROBE_INTERVAL_MS)
        expect(silent.query).toHaveBeenLastCalledWith('SELECT 1')
        expect(connect).toHaveBeenCalledOnce()

        // A connection that died without a close: pg reports nothing and the query never returns.
        silent.query.mockImplementation(() => new Promise(() => {}))
        await vi.advanceTimersByTimeAsync(LISTEN_PROBE_INTERVAL_MS + LISTEN_PROBE_TIMEOUT_MS)

        expect(silent.release).toHaveBeenCalledExactlyOnceWith(true)
        expect(log).toHaveBeenCalledWith('study-events.listen.lost', { message: 'health check timed out' })
        expect(connect).toHaveBeenCalledTimes(2)
        expect(onListening).toHaveBeenCalledTimes(2)
        listener.stop()
    })

    it('releases its connection once on stop, though pg then ends it', async () => {
        const client = new FakeClient()
        client.release.mockImplementation(() => client.emit('end'))
        const { connect, listener } = startWith([client])
        await settle()

        listener.stop()
        await settle()

        expect(client.release).toHaveBeenCalledExactlyOnceWith(true)
        expect(connect).toHaveBeenCalledOnce()
    })

    it('listens, passes on study events and reports that it is listening', async () => {
        const client = new FakeClient()
        const { onEvent, onListening, listener } = startWith([client])
        await settle()

        expect(client.query).toHaveBeenCalledWith('LISTEN study_events')
        expect(onListening).toHaveBeenCalledOnce()
        client.emit('notification', { channel: 'study_events', payload: '{"a":1}' })
        client.emit('notification', { channel: 'other', payload: '{"b":2}' })
        expect(onEvent).toHaveBeenCalledExactlyOnceWith('{"a":1}')
        listener.stop()
    })

    it('reconnects once and listens again when pg reports error and then end for one drop', async () => {
        const first = new FakeClient()
        const second = new FakeClient()
        const { connect, onListening, listener } = startWith([first, second])
        await settle()

        first.emit('error', new Error('Connection terminated unexpectedly'))
        first.emit('end')
        await settle()

        expect(first.release).toHaveBeenCalledExactlyOnceWith(true)
        expect(connect).toHaveBeenCalledTimes(2)
        expect(second.query).toHaveBeenCalledExactlyOnceWith('LISTEN study_events')
        expect(onListening).toHaveBeenCalledTimes(2)
        listener.stop()
    })

    it('retries a failing first connect instead of throwing', async () => {
        const client = new FakeClient()
        const { connect, onListening, listener } = startWith([new Error('database is starting'), client])
        await settle()
        await settle()

        expect(connect).toHaveBeenCalledTimes(2)
        expect(onListening).toHaveBeenCalledOnce()
        listener.stop()
    })

    it('releases a client whose LISTEN is refused, once, and retries once', async () => {
        const refused = new FakeClient()
        refused.query.mockRejectedValueOnce(new Error('LISTEN refused'))
        const next = new FakeClient()
        const { connect, onListening, listener } = startWith([refused, next])
        await settle()
        refused.emit('end')
        await settle()

        expect(refused.release).toHaveBeenCalledExactlyOnceWith(true)
        expect(connect).toHaveBeenCalledTimes(2)
        expect(onListening).toHaveBeenCalledOnce()
        listener.stop()
    })
})
