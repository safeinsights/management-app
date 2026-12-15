'use client'

import { createContext, useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { useAuth } from '@clerk/nextjs'
import { HocuspocusProvider } from '@hocuspocus/provider'
import { Doc } from 'yjs'

import { useQueryClient } from '@/common'
import { parseStudyEvent, studyEventsDocName, type StudyEvent } from '@/lib/collaboration-documents'
import { queryKeys } from '@/lib/query-keys'
import { attachNextTick } from '@/lib/realtime/attach-next-tick'
import { parseAuthFailureReason } from '@/lib/realtime/auth-failure'
import { INFRA_RETRY_DELAY_MS, resendHandshake } from '@/lib/realtime/resend-handshake'
import { useYjsWebsocket } from '@/lib/realtime/yjs-websocket-context'

type StudyEventListener = (event: StudyEvent) => void

type StudyEvents = {
    /** One id per tab, stable across navigation within the study, sent as an action's originTabId. */
    tabId: string
    subscribe: (listener: StudyEventListener) => () => void
}

// For a component rendered without the study layout, such as a unit test of one screen.
const StudyEventsContext = createContext<StudyEvents>({
    tabId: crypto.randomUUID(),
    subscribe: () => () => {},
})

export const useStudyEvents = () => useContext(StudyEventsContext)

function useStudyEventsChannel(studyId: string): StudyEvents {
    const socket = useYjsWebsocket()
    const { getToken } = useAuth()
    const queryClient = useQueryClient()
    const router = useRouter()
    const [tabId] = useState(() => crypto.randomUUID())
    const listeners = useRef(new Set<StudyEventListener>())
    // Outside the effect: a bfcache restore swaps the socket and re-runs it on a page that is stale.
    const syncedStudyRef = useRef<string | null>(null)

    // Through a ref because Clerk hands back a fresh `getToken` identity on most renders, and a
    // rebuilt provider per render leaks a Y.Doc each time.
    const getTokenRef = useRef(getToken)
    useEffect(() => {
        getTokenRef.current = getToken
    }, [getToken])

    const refresh = (jobKey: readonly unknown[] | null) => {
        queryClient.invalidateQueries({ queryKey: queryKeys.study(studyId) })
        if (jobKey) queryClient.invalidateQueries({ queryKey: jobKey })
        router.refresh()
    }

    const refreshFor = (event: StudyEvent) => {
        if (event.change !== 'job-file-activity') return refresh(event.jobId ? queryKeys.job(event.jobId) : null)
        if (!event.jobId) return
        // File activity changes nothing a server component renders, so no page refresh. The cancel makes
        // a first load that is still in flight read again instead of keeping a read from before the write.
        const queryKey = queryKeys.jobFileActivityAll(event.jobId)
        void queryClient.cancelQueries({ queryKey }).then(() => queryClient.invalidateQueries({ queryKey }))
    }

    // Events can be missed while the room is not synced, and nothing says which job they named.
    const recover = useEffectEvent(() => refresh(queryKeys.jobAll()))

    const onEvent = useEffectEvent((event: StudyEvent) => {
        if (event.studyId !== studyId) return
        if (event.change === 'resync') recover()
        // This tab's own mutation already refreshed it, through its action response or navigation.
        else if (event.originTabId !== tabId) refreshFor(event)
        listeners.current.forEach((listener) => listener(event))
    })

    const notifyResync = useEffectEvent(() => {
        listeners.current.forEach((listener) => listener({ type: 'study-changed', studyId, change: 'resync' }))
    })

    useEffect(() => {
        if (!socket) return undefined
        let retryTimer: ReturnType<typeof setTimeout> | undefined
        const provider = new HocuspocusProvider({
            websocketProvider: socket,
            name: studyEventsDocName(studyId),
            document: new Doc(),
            token: async () => (await getTokenRef.current()) ?? '',
            // An editor that predates this channel refuses it; the page then works as it did before.
            onAuthenticationFailed: ({ reason }: { reason: string }) => {
                console.warn(`study events channel refused for study ${studyId}`)
                // Events were missed while refused, so a later sync must refetch like a reconnect.
                syncedStudyRef.current = studyId
                // The shared socket stays up, so nothing else would retry this one room.
                if (parseAuthFailureReason(reason).code !== 'INFRA_UNAVAILABLE') return
                clearTimeout(retryTimer)
                retryTimer = setTimeout(() => void resendHandshake(provider), INFRA_RETRY_DELAY_MS)
            },
        })
        const onStateless = ({ payload }: { payload: unknown }) => {
            const event = parseStudyEvent(payload)
            if (event) onEvent(event)
        }
        // Fires at the first handshake and after each reconnect. The page was just rendered at the
        // first one, so only a reconnect refetches; listeners hear both, for the kick-out check.
        const onSynced = () => {
            if (syncedStudyRef.current === studyId) recover()
            syncedStudyRef.current = studyId
            notifyResync()
        }
        provider.on('stateless', onStateless)
        provider.on('synced', onSynced)
        // A shared socket leaves manageSocket=false, so nothing attaches the room for us.
        const cancelAttach = attachNextTick(provider)
        return () => {
            cancelAttach()
            clearTimeout(retryTimer)
            provider.off('stateless', onStateless)
            provider.off('synced', onSynced)
            provider.destroy()
        }
    }, [socket, studyId])

    const subscribe = useCallback((listener: StudyEventListener) => {
        listeners.current.add(listener)
        return () => {
            listeners.current.delete(listener)
        }
    }, [])

    return useMemo(() => ({ tabId, subscribe }), [tabId, subscribe])
}

// One per study page, in the study layout, so it stays connected across in-study navigation.
export function StudyEventsProvider({ studyId, children }: { studyId: string; children: ReactNode }) {
    const value = useStudyEventsChannel(studyId)
    return <StudyEventsContext.Provider value={value}>{children}</StudyEventsContext.Provider>
}
