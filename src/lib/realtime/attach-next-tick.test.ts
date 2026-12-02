// @vitest-environment node
// Runs the real client against a real server: the suite's Hocuspocus stub cannot replay a CLOSE.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Server } from '@hocuspocus/server'
import type * as HocuspocusClient from '@hocuspocus/provider'
import { Doc } from 'yjs'
import { attachNextTick } from './attach-next-tick'

const { HocuspocusProvider, HocuspocusProviderWebsocket } =
    await vi.importActual<typeof HocuspocusClient>('@hocuspocus/provider')

type Provider = HocuspocusClient.HocuspocusProvider

const DOCUMENT_NAME = 'doc-1'

const attachAtOnce = (provider: Provider) => {
    provider.attach()
    return () => {}
}

describe('attachNextTick against a Hocuspocus server', () => {
    let server: Server | undefined
    let socket: HocuspocusClient.HocuspocusProviderWebsocket | undefined

    afterEach(async () => {
        socket?.destroy()
        await server?.destroy()
    })

    // Mount, cleanup and mount again in one commit, as Strict Mode runs an effect in dev.
    const mountUnderStrictMode = async (attach: (provider: Provider) => () => void) => {
        const closedRooms = vi.fn()
        server = new Server({
            port: 0,
            quiet: true,
            stopOnSignals: false,
            // The real editor reads the database here, so the CLOSE arrives while auth is pending.
            onAuthenticate: () => new Promise((resolve) => setTimeout(resolve, 50)),
            onDisconnect: async () => closedRooms(),
        })
        await server.listen()
        socket = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${server.address.port}` })
        await vi.waitFor(() => expect(socket?.status).toBe('connected'))

        const create = () =>
            new HocuspocusProvider({
                websocketProvider: socket!,
                name: DOCUMENT_NAME,
                document: new Doc(),
                token: async () => 'token',
            })
        const throwaway = create()
        const cancel = attach(throwaway)
        cancel()
        throwaway.destroy()
        const kept = create()
        attach(kept)
        return { kept, closedRooms }
    }

    const broadcastReaches = async (kept: Provider) => {
        const received = vi.fn()
        kept.on('stateless', received)
        await vi.waitFor(() => expect(kept.isSynced).toBe(true))
        // Let the server drain whatever the client queued before the room was opened.
        await new Promise((resolve) => setTimeout(resolve, 300))
        server?.hocuspocus.documents.get(DOCUMENT_NAME)?.broadcastStateless('ping')
        await new Promise((resolve) => setTimeout(resolve, 200))
        return received.mock.calls.length > 0
    }

    // The kept provider still reports synced, so nothing on the page shows the room is gone.
    it('loses the room when each mount attaches at once', async () => {
        const { kept, closedRooms } = await mountUnderStrictMode(attachAtOnce)

        expect(await broadcastReaches(kept)).toBe(false)
        expect(closedRooms).toHaveBeenCalled()
    })

    it('keeps the room when the throwaway provider never attached', async () => {
        const { kept, closedRooms } = await mountUnderStrictMode(attachNextTick)

        expect(await broadcastReaches(kept)).toBe(true)
        expect(closedRooms).not.toHaveBeenCalled()
    })
})
