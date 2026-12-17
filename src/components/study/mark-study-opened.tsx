'use client'

import { type FC, useEffect, useRef } from 'react'
import { useParams } from 'next/navigation'
import { captureException } from '@sentry/nextjs'
import { useMutation } from '@/common'
import { queryKeys } from '@/lib/query-keys'
import { isPermissionDenied } from '@/lib/errors'
import { markStudyOpenedAction } from '@/server/actions/study.actions'

type Stamp = { studyId: string; orgSlug: string; isEnter: boolean }

// Stamped on leaving too, so a change made during the visit never marks the study unread (OTTER-838).
// The server stamps when the write arrives, so it is never retried or held offline: a late stamp
// would hide changes made after the person left, while a lost one only leaves a dot.
function useMarkStudyOpened(studyId: string | undefined, orgSlug: string | undefined) {
    const { mutate } = useMutation({
        mutationFn: ({ studyId: id, orgSlug: slug }: Stamp) => markStudyOpenedAction({ studyId: id, orgSlug: slug }),
        // The dashboard refetches on mount and can read the rows before the leave stamp lands. Only
        // entering refetches the nav: a dashboard reached on leaving patches its own dot.
        invalidates: ({ isEnter }) => [queryKeys.studyTables(), ...(isEnter ? [queryKeys.navUnreadAll()] : [])],
        // A stamp that keeps failing leaves every dot lit, and the reader cannot act on it. A refusal
        // is a study the user cannot see, which the page already answers with "Study was not found".
        onError: (error) => {
            if (!isPermissionDenied(error)) captureException(error)
        },
        networkMode: 'always',
    })
    const markedOnEnter = useRef<string | null>(null)

    useEffect(() => {
        if (!studyId || !orgSlug) return
        // The ref stops StrictMode's remount from writing the enter stamp twice. Keyed on the org too, so
        // switching to the study's other side stamps leaving one side and entering the other (OTTER-1078).
        const visit = `${orgSlug}/${studyId}`
        if (markedOnEnter.current !== visit) {
            markedOnEnter.current = visit
            mutate({ studyId, orgSlug, isEnter: true })
        }
        return () => mutate({ studyId, orgSlug, isEnter: false })
    }, [studyId, orgSlug, mutate])
}

// Renders nothing. A client leaf, because a write during the server render would also fire on prefetch.
// Mounted in the app shell: the leave stamp is posted from the page the person moves to, and a page
// whose bundle lacks the action drops it.
export const MarkStudyOpened: FC = () => {
    const { studyId, orgSlug } = useParams<{ studyId?: string; orgSlug?: string }>()
    useMarkStudyOpened(studyId, orgSlug)
    return null
}
