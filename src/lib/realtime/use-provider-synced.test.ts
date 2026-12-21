import { renderHook, act, describe, it, expect } from '@/tests/unit.helpers'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import { useProviderSynced } from './use-provider-synced'

type Listener = () => void

// The global Hocuspocus mock stubs provider.on/off as no-op spies, so a real emitter is needed.
function createFakeProvider({ isSynced = false }: { isSynced?: boolean } = {}) {
    const listeners: Record<string, Set<Listener>> = {}
    return {
        isSynced,
        on(event: string, fn: Listener) {
            if (!listeners[event]) listeners[event] = new Set()
            listeners[event].add(fn)
        },
        off(event: string, fn: Listener) {
            listeners[event]?.delete(fn)
        },
        emit(event: string) {
            listeners[event]?.forEach((fn) => fn())
        },
    }
}

const asProvider = (fake: ReturnType<typeof createFakeProvider>) => fake as unknown as HocuspocusProvider

describe('useProviderSynced', () => {
    it('is false without a provider', () => {
        const { result } = renderHook(() => useProviderSynced(null))
        expect(result.current).toBe(false)
    })

    it('turns true on sync and false again when the connection closes', () => {
        const provider = createFakeProvider()
        const { result } = renderHook(() => useProviderSynced(asProvider(provider)))
        expect(result.current).toBe(false)

        act(() => {
            provider.isSynced = true
            provider.emit('synced')
        })
        expect(result.current).toBe(true)

        act(() => {
            provider.isSynced = false
            provider.emit('close')
        })
        expect(result.current).toBe(false)
    })

    it('reads a provider that synced before it was passed in', () => {
        const provider = createFakeProvider({ isSynced: true })
        const { result } = renderHook(() => useProviderSynced(asProvider(provider)))
        expect(result.current).toBe(true)
    })
})
