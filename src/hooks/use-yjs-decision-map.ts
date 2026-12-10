'use client'

import { useCallback, useEffect, useMemo, useRef } from 'react'
import { HocuspocusProvider } from '@hocuspocus/provider'
import type * as Y from 'yjs'
import { useYjsMapSync } from '@/hooks/use-yjs-map-sync'

// A restored value is a remembered choice, not a submitted decision.
const DECISION_KEY = 'decision'

type Args<D extends string> = {
    provider: HocuspocusProvider | null
    mapName: string
    decisions: readonly D[]
    selected: D | null
    onRestore: (decision: D | null) => void
}

type Return<D extends string> = {
    isSynced: boolean
    pushDecision: (decision: D | null) => void
}

export function useYjsDecisionMap<D extends string>({
    provider,
    mapName,
    decisions,
    selected,
    onRestore,
}: Args<D>): Return<D> {
    const selectedRef = useRef(selected)
    const onRestoreRef = useRef(onRestore)
    const decisionsRef = useRef(decisions)
    useEffect(() => {
        selectedRef.current = selected
        onRestoreRef.current = onRestore
        decisionsRef.current = decisions
    }, [selected, onRestore, decisions])

    // Set by the click itself: the effect above runs a commit later, so a click before the sync read back as null.
    const pendingDecision = useRef<D | null | undefined>(undefined)
    // A choice this reviewer clicked, as opposed to one restored from the document.
    const hasLocalChoice = useRef(false)

    const seed = useCallback((map: Y.Map<unknown>) => {
        const local = pendingDecision.current !== undefined ? pendingDecision.current : selectedRef.current
        pendingDecision.current = undefined
        if (local === null) return
        // Hocuspocus emits `synced` again after a reconnect, and this reviewer's click must survive it.
        if (hasLocalChoice.current || map.get(DECISION_KEY) === undefined) map.set(DECISION_KEY, local)
    }, [])

    const applyRemote = useCallback((map: Y.Map<unknown>) => {
        const stored = map.get(DECISION_KEY)
        const isDecision = typeof stored === 'string' && (decisionsRef.current as readonly string[]).includes(stored)
        // An unreadable value selects nothing rather than a phantom option.
        onRestoreRef.current(isDecision ? (stored as D) : null)
    }, [])

    // A peer's later choice does not move a radio this reviewer clicked: the next click is Submit, which cannot
    // be undone. Until someone clicks, the reviewers track each other.
    const shouldApplyRemote = useCallback(() => !hasLocalChoice.current, [])

    const { isSynced, transactLocal } = useYjsMapSync({
        provider,
        mapName,
        seed,
        applyRemote,
        shouldApplyRemote,
    })

    const pushDecision = useCallback(
        (decision: D | null) => {
            const written = transactLocal((map) => {
                // Delete, not set(null), so a concurrent set and unset resolve as unselected.
                if (decision === null) {
                    map.delete(DECISION_KEY)
                } else {
                    map.set(DECISION_KEY, decision)
                }
            })
            hasLocalChoice.current = true
            // Held for the sync rather than dropped, so a click is not lost to a slow connection.
            pendingDecision.current = written ? undefined : decision
        },
        [transactLocal],
    )

    return useMemo<Return<D>>(() => ({ isSynced, pushDecision }), [isSynced, pushDecision])
}
