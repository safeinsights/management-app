'use client'

import { useCallback, useSyncExternalStore } from 'react'
import type { HocuspocusProvider } from '@hocuspocus/provider'

// Hocuspocus clears isSynced on close before it forwards the event, so these two cover both edges.
export function useProviderSynced(provider: HocuspocusProvider | null): boolean {
    const subscribe = useCallback(
        (onChange: () => void) => {
            if (!provider) return () => {}
            provider.on('synced', onChange)
            provider.on('close', onChange)
            return () => {
                provider.off('synced', onChange)
                provider.off('close', onChange)
            }
        },
        [provider],
    )
    const isSynced = () => provider?.isSynced ?? false
    return useSyncExternalStore(subscribe, isSynced, () => false)
}
