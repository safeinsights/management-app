'use client'

import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useUser } from '@clerk/nextjs'
import { HocuspocusProvider } from '@hocuspocus/provider'
import type * as Y from 'yjs'
import { useYjsMapSync } from '@/hooks/use-yjs-map-sync'

// A restored value is a remembered choice, not a submitted decision.
const DECISION_KEY = 'decision'
// Each reviewer's own pick, so a reload restores it even after a peer chose the other option.
const ownKeyFor = (userId: string) => `${DECISION_KEY}:${userId}`

const writeDecision = (map: Y.Map<unknown>, ownKey: string | null, decision: string) => {
    map.set(DECISION_KEY, decision)
    if (ownKey) map.set(ownKey, decision)
}

type Args<D extends string> = {
    provider: HocuspocusProvider | null
    mapName: string
    decisions: readonly D[]
    selected: D | null
    onSelect: (decision: D) => void
    onRestore: (decision: D | null) => void
}

type Return<D extends string> = {
    isSynced: boolean
    /** Sets the local value and writes the document in one call, so a screen cannot do one without the other. */
    select: (decision: D) => void
}

export function useYjsDecisionMap<D extends string>({
    provider,
    mapName,
    decisions,
    selected,
    onSelect,
    onRestore,
}: Args<D>): Return<D> {
    const { user } = useUser()
    const ownKey = user?.id ? ownKeyFor(user.id) : null
    const selectedRef = useRef(selected)
    const onSelectRef = useRef(onSelect)
    const onRestoreRef = useRef(onRestore)
    const decisionsRef = useRef(decisions)
    const ownKeyRef = useRef(ownKey)
    useEffect(() => {
        selectedRef.current = selected
        onSelectRef.current = onSelect
        onRestoreRef.current = onRestore
        decisionsRef.current = decisions
        ownKeyRef.current = ownKey
    }, [selected, onSelect, onRestore, decisions, ownKey])

    // Set by the click itself: the effect above runs a commit later, so a click before the sync read back as null.
    const pendingDecision = useRef<D | null>(null)
    // A choice this reviewer clicked, as opposed to one restored from the document.
    const hasLocalChoice = useRef(false)

    const isDecision = useCallback(
        (value: unknown): value is D =>
            typeof value === 'string' && (decisionsRef.current as readonly string[]).includes(value),
        [],
    )

    const seed = useCallback((map: Y.Map<unknown>) => {
        const pending = pendingDecision.current
        pendingDecision.current = null
        if (pending !== null) {
            writeDecision(map, ownKeyRef.current, pending)
            return
        }
        // Hocuspocus emits `synced` again after a reconnect: a choice the document already has is not written
        // again, or it would replace a peer's newer pick in the shared draft.
        const local = selectedRef.current
        if (local !== null && map.get(DECISION_KEY) === undefined) map.set(DECISION_KEY, local)
    }, [])

    const applyRemote = useCallback(
        (map: Y.Map<unknown>) => {
            const own = ownKeyRef.current ? map.get(ownKeyRef.current) : undefined
            if (isDecision(own)) {
                hasLocalChoice.current = true
                onRestoreRef.current(own)
                return
            }
            // A re-sync runs this without asking shouldApplyRemote.
            if (hasLocalChoice.current) return
            const stored = map.get(DECISION_KEY)
            // An unreadable value selects nothing rather than a phantom option.
            onRestoreRef.current(isDecision(stored) ? stored : null)
        },
        [isDecision],
    )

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

    const select = useCallback(
        (decision: D) => {
            onSelectRef.current(decision)
            const written = transactLocal((map) => writeDecision(map, ownKeyRef.current, decision))
            hasLocalChoice.current = true
            // Held for the sync rather than dropped, so a click is not lost to a slow connection.
            pendingDecision.current = written ? null : decision
        },
        [transactLocal],
    )

    return useMemo<Return<D>>(() => ({ isSynced, select }), [isSynced, select])
}
