'use client'

import { useEffect } from 'react'

// Readiness signal for e2e (goto in tests/e2e.helpers.ts). It renders after the page so it hydrates
// with it; a segment's loading.tsx adds a nested boundary that hydrates in a later pass.
export function HydrationMarker() {
    useEffect(() => {
        window.isReactHydrated = true
    }, [])

    return null
}
